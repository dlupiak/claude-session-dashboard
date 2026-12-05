import * as fs from 'node:fs'
import * as readline from 'node:readline'
import type {
  SessionSummary,
  SessionDetail,
  Turn,
  ToolCall,
  TokenUsage,
  SessionError,
  AgentInvocation,
  SkillInvocation,
  TaskItem,
  RawJsonlMessage,
  ContextWindowSnapshot,
  CompactionEvent,
  ContextWindowData,
  RequestRecord,
  RequestUsage,
  ClaudeCodeCost,
  SessionEvent,
  ContextUsageReport,
} from './types'
import { parseContextSnapshotWithSource, countPatchLines, estimateEditLines } from './usage-extract'
import type { ParsedSnapshot } from './usage-extract'
import { discoverSubagentFiles, readSubagentMeta } from './subagent-discovery'
import type { SubagentMeta } from './subagent-discovery'
import { formatTokenCount } from '@/lib/utils/format'
import { activeDurationMs } from '@/lib/utils/active-time'

/** Tool names that dispatch a subagent (Task = legacy, Agent = 2.1.68+) */
const AGENT_DISPATCH_TOOL_NAMES = new Set(['Task', 'Agent'])

const HEAD_LINES = 15
const TAIL_LINES = 15

/** Model id Claude Code writes for locally generated (non-API) assistant messages */
const SYNTHETIC_MODEL = '<synthetic>'

/**
 * Interactive iff the `entrypoint` field (2.1.x+) is not an SDK one (`sdk-*`).
 * Legacy files without `entrypoint`: non-interactive iff a queue-operation line exists.
 */
function detectInteractive(lines: string[]): boolean {
  let hasQueueOperation = false
  for (const line of lines) {
    const raw = safeParse(line)
    if (!raw) continue
    if (typeof raw.entrypoint === 'string') return !raw.entrypoint.startsWith('sdk-')
    if ((raw as { type: string }).type === 'queue-operation') hasQueueOperation = true
  }
  return !hasQueueOperation
}

/**
 * Parse a session summary by reading only the first and last N lines.
 * This keeps memory usage minimal even for 500MB+ files.
 */
export async function parseSummary(
  filePath: string,
  sessionId: string,
  projectPath: string,
  projectName: string,
  fileSizeBytes: number,
): Promise<SessionSummary | null> {
  const headLines = await readHeadLines(filePath, HEAD_LINES)
  const tailLines = await readTailLines(filePath, TAIL_LINES)
  const seen = new Set<string>()
  const allLines: string[] = []
  for (const line of [...headLines, ...tailLines]) {
    if (!seen.has(line)) {
      seen.add(line)
      allLines.push(line)
    }
  }

  if (allLines.length === 0) return null

  const isInteractive = detectInteractive(allLines)

  let startedAt: string | null = null
  let lastActiveAt: string | null = null
  let branch: string | null = null
  let cwd: string | null = null
  let model: string | null = null
  let version: string | null = null
  let userMessageCount = 0
  let assistantMessageCount = 0
  let totalMessageCount = 0
  let toolCallCount = 0
  const timestampsMs: number[] = []

  for (const line of allLines) {
    const msg = safeParse(line)
    if (!msg) continue
    if (msg.type === 'file-history-snapshot') continue

    const ts = msg.timestamp
    if (ts) {
      timestampsMs.push(Date.parse(ts))
      if (!startedAt || ts < startedAt) startedAt = ts
      if (!lastActiveAt || ts > lastActiveAt) lastActiveAt = ts
    }

    if (msg.gitBranch && !branch) branch = msg.gitBranch
    if (msg.cwd && !cwd) cwd = msg.cwd
    if (msg.version && !version) version = msg.version

    if (msg.type === 'user') userMessageCount++
    if (msg.type === 'assistant') {
      assistantMessageCount++
      const msgModel = msg.message?.model
      if (msgModel && msgModel !== SYNTHETIC_MODEL && !model) model = msgModel
      const content = msg.message?.content
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === 'tool_use') toolCallCount++
        }
      }
    }
    if (msg.type === 'user' || msg.type === 'assistant' || msg.type === 'system') {
      totalMessageCount++
    }
  }

  if (!startedAt) return null

  const durationMs =
    startedAt && lastActiveAt
      ? new Date(lastActiveAt).getTime() - new Date(startedAt).getTime()
      : 0

  return {
    sessionId,
    projectPath,
    projectName,
    branch,
    cwd,
    startedAt,
    lastActiveAt: lastActiveAt ?? startedAt,
    durationMs,
    // head/tail sample only; the scanner replaces it with countSessionFile's full-file value
    activeDurationMs: activeDurationMs(timestampsMs),
    messageCount: totalMessageCount,
    userMessageCount,
    assistantMessageCount,
    isActive: false, // Will be set by caller
    toolCallCount,
    model,
    version,
    fileSizeBytes,
    isInteractive,
  }
}

/**
 * Stream-parse the full session file for detail view.
 * Processes line-by-line to handle large files.
 */
export async function parseDetail(
  filePath: string,
  sessionId: string,
  projectPath: string,
  projectName: string,
): Promise<SessionDetail> {
  const isInteractive = detectInteractive([
    ...(await readHeadLines(filePath, HEAD_LINES)),
    ...(await readTailLines(filePath, TAIL_LINES)),
  ])

  const turns: Turn[] = []
  const toolFrequency: Record<string, number> = {}
  const errors: SessionError[] = []
  const agents: AgentInvocation[] = []
  const skills: SkillInvocation[] = []
  const tasks: TaskItem[] = []
  const modelsSet = new Set<string>()
  let contextModelName = 'unknown'
  let branch: string | null = null
  // One record per distinct API request, shared by the main and all subagent transcripts
  const requestMap: RequestMap = new Map()

  // Maps for linking agent stats
  const agentByToolUseId = new Map<string, AgentInvocation>()
  const agentProgressTokens = new Map<string, TokenUsage>()
  const agentProgressToolCalls = new Map<string, Record<string, number>>()
  const agentProgressModel = new Map<string, string>()
  const agentIdByToolUseId = new Map<string, string>()
  // Progress-line requests per dispatching tool_use id; dropped later if the agent has a subagent file
  const progressRequestsByToolUseId = new Map<string, RequestRecord[]>()

  // Map for linking TaskCreate tool_use_id to pending task
  const pendingTaskByToolUseId = new Map<string, TaskItem>()
  const taskById = new Map<string, TaskItem>()

  // Context window tracking
  const contextSnapshots: ContextWindowSnapshot[] = []
  const compactions: CompactionEvent[] = []
  let assistantTurnIndex = 0

  // Timeline events of this session; each PR once, at its first pr-link line
  const events: SessionEvent[] = []
  const seenPrKeys = new Set<string>()

  // Dedup for turn.tokens and agent progress tokens (first line per requestId)
  const seenRequestIds = new Set<string>()

  // Fork/resume lineage: derived-from record, else the last line carrying another session's id
  let derivedFrom: { sessionId: string; via: string } | undefined
  let lastForeignSessionId: string | undefined

  // Claude Code's own cost: last cost-state per process (startTime); foreign ones only mark shared processes
  const ownCostStates = new Map<number | string, RawJsonlMessage>()
  const foreignStartTimes = new Set<number | string>()

  // Last parsed /context snapshot of this session; lines changed by own edit results
  let heldSnapshot: ParsedSnapshot | null = null
  const lines = createLineTally()

  const stream = fs.createReadStream(filePath, { encoding: 'utf-8' })
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })
  let lineNo = 0

  for await (const line of rl) {
    lineNo++
    const msg = safeParse(line)
    if (!msg || msg.type === 'file-history-snapshot') continue

    if (msg.gitBranch && !branch) branch = msg.gitBranch

    const originSessionId = foreignSessionId(msg, sessionId)
    if (originSessionId) lastForeignSessionId = originSessionId
    if (msg.type === 'cost-state') {
      const key = msg.startTime ?? 'unknown'
      if (originSessionId) {
        if (typeof msg.startTime === 'number') foreignStartTimes.add(msg.startTime)
      } else ownCostStates.set(key, msg)
      continue
    }
    if (msg.type === 'derived-from' && !derivedFrom) {
      const parent = msg.sessions?.[0]
      if (typeof parent?.id === 'string' && parent.id && parent.id !== sessionId) {
        derivedFrom = { sessionId: parent.id, via: parent.via ?? 'unknown' }
      }
    }

    // Not a `continue`: the /context record still becomes a turn below
    const contextText = originSessionId ? null : contextCommandText(msg)
    if (contextText) heldSnapshot = keepSnapshot(heldSnapshot, parseContextSnapshotWithSource(msg, contextText))

    // Legacy progress lines carry subagent API usage
    const progressMessage = msg.type === 'progress' ? msg.data?.message?.message : undefined
    if (progressMessage?.usage && progressMessage.model !== SYNTHETIC_MODEL) {
      const record: RequestRecord = {
        requestId: msg.requestId ?? progressMessage.id ?? `line:${filePath}:${lineNo}`,
        timestamp: msg.timestamp ?? '',
        model: progressMessage.model ?? 'unknown',
        source: 'subagent',
        agentId: msg.data?.agentId,
        usage: toRequestUsage(progressMessage.usage),
      }
      if (originSessionId) record.originSessionId = originSessionId
      if (msg.parentToolUseID) {
        const group = progressRequestsByToolUseId.get(msg.parentToolUseID) ?? []
        group.push(record)
        progressRequestsByToolUseId.set(msg.parentToolUseID, group)
      } else {
        upsertRequest(requestMap, record)
      }
    }

    // Track agent progress messages
    if (msg.type === 'progress' && msg.parentToolUseID) {
      const parentId = msg.parentToolUseID

      // Track the agentId from progress messages
      const progressAgentId = msg.data?.agentId
      if (progressAgentId && parentId) {
        agentIdByToolUseId.set(parentId, progressAgentId)
      }

      // Track the model used by each agent
      const progressModel = msg.data?.message?.message?.model
      if (progressModel && parentId) {
        agentProgressModel.set(parentId, progressModel)
      }

      // Deduplicate progress messages by requestId — same API call can appear multiple times
      const progressRequestId = msg.requestId
      const isNewProgressRequest = !progressRequestId || !seenRequestIds.has(progressRequestId)
      if (progressRequestId) seenRequestIds.add(progressRequestId)

      const usage = msg.data?.message?.message?.usage
      if (usage && isNewProgressRequest) {
        const tokens = toTokenUsage(usage)
        const existing = agentProgressTokens.get(parentId) ?? createEmptyTokenUsage()
        addTokens(existing, tokens)
        agentProgressTokens.set(parentId, existing)
      }

      // Track tool calls within agent progress
      const content = msg.data?.message?.message?.content
      if (Array.isArray(content)) {
        const toolMap = agentProgressToolCalls.get(parentId) ?? {}
        for (const block of content) {
          if (block.type === 'tool_use' && block.name) {
            toolMap[block.name] = (toolMap[block.name] ?? 0) + 1
          }
        }
        agentProgressToolCalls.set(parentId, toolMap)
      }
      continue
    }

    const toolCalls: ToolCall[] = []

    if (msg.type === 'assistant' && msg.message) {
      const content = msg.message.content ?? []
      for (const block of content) {
        if (block.type === 'tool_use' && block.name) {
          toolCalls.push({
            toolName: block.name,
            toolUseId: block.id ?? '',
            input: block.input,
          })
          toolFrequency[block.name] = (toolFrequency[block.name] ?? 0) + 1
          noteEditInput(lines, block.id, block.name, block.input)

          // Extract agent invocations from Task/Agent tool calls
          if (AGENT_DISPATCH_TOOL_NAMES.has(block.name) && block.input) {
            const inp = block.input as Record<string, unknown>
            const subagentType = inp.subagent_type ?? inp.agent_type
            if (subagentType) {
              const agent: AgentInvocation = {
                subagentType: String(subagentType),
                description: String(inp.description ?? inp.prompt ?? ''),
                timestamp: msg.timestamp ?? '',
                toolUseId: block.id ?? '',
                model: inp.model ? String(inp.model) : undefined,
              }
              agents.push(agent)
              if (block.id) agentByToolUseId.set(block.id, agent)
            }
          }

          // Extract skill invocations from Skill tool calls
          if (block.name === 'Skill' && block.input) {
            const inp = block.input as Record<string, unknown>
            if (inp.skill) {
              skills.push({
                skill: String(inp.skill),
                args: inp.args ? String(inp.args) : null,
                timestamp: msg.timestamp ?? '',
                toolUseId: block.id ?? '',
              })
            }
          }

          // Extract TaskCreate
          if (block.name === 'TaskCreate' && block.input) {
            const inp = block.input as Record<string, unknown>
            const task: TaskItem = {
              taskId: '',
              subject: String(inp.subject ?? ''),
              description: inp.description ? String(inp.description) : undefined,
              activeForm: inp.activeForm ? String(inp.activeForm) : undefined,
              status: 'pending',
              timestamp: msg.timestamp ?? '',
            }
            tasks.push(task)
            if (block.id) pendingTaskByToolUseId.set(block.id, task)
          }

          // Extract TaskUpdate
          if (block.name === 'TaskUpdate' && block.input) {
            const inp = block.input as Record<string, unknown>
            const taskId = String(inp.taskId ?? '')
            const existing = taskById.get(taskId)
            if (existing && inp.status) {
              existing.status = String(inp.status) as TaskItem['status']
            }
          }
        }
      }

      const isSynthetic = msg.message.model === SYNTHETIC_MODEL
      if (msg.message.model && !isSynthetic) modelsSet.add(msg.message.model)

      if (msg.message.usage) {
        const tokens = toTokenUsage(msg.message.usage)

        // Deduplicate by requestId — same API call can appear in multiple JSONL lines
        const requestId = msg.requestId
        const isNewRequest = !requestId || !seenRequestIds.has(requestId)
        if (requestId) seenRequestIds.add(requestId)

        if (!isSynthetic) {
          upsertRequest(requestMap, {
            requestId: requestId ?? msg.message.id ?? `line:${filePath}:${lineNo}`,
            timestamp: msg.timestamp ?? '',
            model: msg.message.model ?? 'unknown',
            source: 'main',
            usage: toRequestUsage(msg.message.usage),
            ...(typeof msg.effort === 'string' && { effort: msg.effort }),
            ...(originSessionId && { originSessionId }),
            ...pickAttribution(msg),
          })
        }

        // Track context window snapshot (always — tracks what was sent to the API, not billing)
        const contextSize =
          tokens.inputTokens +
          tokens.cacheReadInputTokens +
          tokens.cacheCreationInputTokens
        const lastSnapshot = contextSnapshots[contextSnapshots.length - 1]
        if (msg.message.model && !isSynthetic) contextModelName = msg.message.model
        // Synthetic (local error) messages carry zero usage — not a real context size
        if (!isSynthetic && (!lastSnapshot || lastSnapshot.contextSize !== contextSize)) {
          contextSnapshots.push({
            turnIndex: assistantTurnIndex,
            timestamp: msg.timestamp ?? '',
            contextSize,
            outputTokens: tokens.outputTokens,
          })
        }
        assistantTurnIndex++

        turns.push({
          uuid: msg.uuid ?? '',
          type: msg.type,
          timestamp: msg.timestamp ?? '',
          model: msg.message.model,
          toolCalls,
          tokens: isNewRequest ? tokens : undefined,
          stopReason: msg.message.stop_reason,
          requestId,
        })
        continue
      }
    }

    // Handle tool_result messages (user type with tool results)
    if (msg.type === 'user' && msg.message?.content) {
      const content = msg.message.content
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type !== 'tool_result') continue
          const toolUseId = block.tool_use_id ?? block.id
          if (!originSessionId && toolUseId) tallyLines(lines, String(toolUseId), msg.toolUseResult, block.is_error)
          // Extract text from tool_result content (can be string or array)
          const resultText = extractToolResultText(block)

          // Extract task ID from TaskCreate results
          if (resultText) {
            const taskMatch = resultText.match(/Task #(\S+) created successfully/)
            if (taskMatch && toolUseId) {
              const pending = pendingTaskByToolUseId.get(String(toolUseId))
              if (pending) {
                pending.taskId = taskMatch[1]
                taskById.set(pending.taskId, pending)
              }
            }
          }

          // Extract agentId from background agent launch text
          // Background agents (run_in_background: true) emit NO progress messages.
          // Their agentId appears in the tool_result text content like:
          //   "agentId: aa1bbed (internal ID - do not mention to user...)"
          if (resultText && toolUseId) {
            const agentIdMatch = resultText.match(/agentId:\s*([\w-]+)/)
            if (agentIdMatch) {
              agentIdByToolUseId.set(String(toolUseId), agentIdMatch[1])
            }
          }

          // Extract agentId and agent stats from toolUseResult
          if (msg.toolUseResult && toolUseId) {
            const result = msg.toolUseResult

            // Always extract agentId regardless of matching agent dispatch
            if (result.agentId) {
              agentIdByToolUseId.set(String(toolUseId), result.agentId)
            }

            // TaskOutput results may also contain an agentId via task.task_id
            if (result.retrieval_status && result.task?.task_id) {
              agentIdByToolUseId.set(String(toolUseId), result.task.task_id)
            }

            // Extract agent completion stats if we have a matching agent dispatch
            const agent = agentByToolUseId.get(String(toolUseId))
            if (agent) {
              if (result.totalTokens) agent.totalTokens = result.totalTokens
              if (result.totalToolUseCount) agent.totalToolUseCount = result.totalToolUseCount
              if (result.totalDurationMs) agent.durationMs = result.totalDurationMs
            }
          }
        }
      }
    }

    if (
      !originSessionId &&
      msg.type === 'system' &&
      msg.subtype === 'compact_boundary' &&
      msg.compactMetadata
    ) {
      const meta = msg.compactMetadata
      compactions.push({
        timestamp: msg.timestamp ?? '',
        turnIndex: assistantTurnIndex,
        trigger: meta.trigger ?? 'unknown',
        preTokens: meta.preTokens ?? 0,
        postTokens: meta.postTokens ?? 0,
      })
    }

    const event = originSessionId ? null : toSessionEvent(msg)
    if (event) {
      const prKey = msg.type === 'pr-link' ? (msg.prUrl ?? `${msg.prRepository ?? ''}#${msg.prNumber}`) : undefined
      if (!prKey || !seenPrKeys.has(prKey)) events.push(event)
      if (prKey) seenPrKeys.add(prKey)
    }

    // Collect errors from system messages
    if (msg.type === 'system' && msg.level === 'error') {
      errors.push({
        timestamp: msg.timestamp ?? '',
        message: msg.slug ?? msg.subtype ?? 'Unknown error',
        type: msg.subtype ?? 'system',
      })
    }

    if (msg.type === 'user' || msg.type === 'assistant' || msg.type === 'system') {
      const textContent = extractTextContent(msg)
      turns.push({
        uuid: msg.uuid ?? '',
        type: msg.type,
        timestamp: msg.timestamp ?? '',
        message: textContent,
        toolCalls,
      })
    }
  }

  // Merge accumulated progress stats into agents
  for (const agent of agents) {
    const progressTokens = agentProgressTokens.get(agent.toolUseId)
    if (progressTokens && !agent.tokens) {
      agent.tokens = progressTokens
    }
    const progressTools = agentProgressToolCalls.get(agent.toolUseId)
    if (progressTools && !agent.toolCalls) {
      agent.toolCalls = progressTools
    }
    // Set actual model from progress data (overrides the requested model from Task input)
    const actualModel = agentProgressModel.get(agent.toolUseId)
    if (actualModel) {
      agent.model = actualModel
    }
  }

  // Discover all subagent files via filesystem scan
  const sessionDir = filePath.replace(/\.jsonl$/, '')
  const subagentFileMap = await discoverSubagentFiles(sessionDir)

  // Parse every subagent file once (matched and orphan) and add its requests to the ledger
  const subagentDetails = new Map<string, SubagentDetail>()
  const subagentMetas = new Map<string, SubagentMeta>()
  await Promise.all(
    Array.from(subagentFileMap, async ([agentId, subagentFilePath]) => {
      const meta = await readSubagentMeta(subagentFilePath)
      if (meta) subagentMetas.set(agentId, meta)
      try {
        subagentDetails.set(agentId, await parseSubagentDetail(subagentFilePath, agentId, sessionId))
      } catch {
        // Subagent file is not readable — skip
      }
    }),
  )
  // agent-<id>.meta.json names its dispatching tool_use: link dispatches the transcript left unlinked
  for (const [agentId, meta] of subagentMetas) {
    if (meta.toolUseId && !agentIdByToolUseId.has(meta.toolUseId)) {
      agentIdByToolUseId.set(meta.toolUseId, agentId)
    }
  }
  for (const agentId of subagentFileMap.keys()) {
    const detail = subagentDetails.get(agentId)
    for (const record of detail?.requests ?? []) {
      upsertRequest(requestMap, record)
    }
    if (detail?.lines.matched) {
      lines.added += detail.lines.added
      lines.removed += detail.lines.removed
      lines.matched = true
      lines.estimated ||= detail.lines.estimated
    }
  }
  // A readable subagent file is the complete source: progress records only count for agents without one
  for (const [toolUseId, group] of progressRequestsByToolUseId) {
    const agentId = agentIdByToolUseId.get(toolUseId) ?? group.find((r) => r.agentId)?.agentId
    if (agentId && subagentDetails.has(agentId)) continue
    for (const record of group) upsertRequest(requestMap, { ...record, agentId })
  }

  // Track which agentIds have been matched to a known agent dispatch
  const matchedAgentIds = new Set<string>()

  // Enrich agents with agentId and subagent detail (skills, tokens, tools, model)
  for (const agent of agents) {
    const agentId = agentIdByToolUseId.get(agent.toolUseId)
    if (!agentId) continue

    agent.agentId = agentId
    matchedAgentIds.add(agentId)

    const detail = subagentDetails.get(agentId)
    if (detail) mergeSubagentData(agent, detail)
  }

  // Handle orphan subagent files (files not matched to any agent dispatch)
  for (const agentId of subagentFileMap.keys()) {
    const detail = subagentDetails.get(agentId)
    if (!detail || matchedAgentIds.has(agentId)) continue

    const hasTokens = detail.tokens.inputTokens > 0 || detail.tokens.outputTokens > 0
    const hasActivity = hasTokens || detail.skills.length > 0 || detail.totalToolUseCount > 0

    // Merge tool calls into session-level tool frequency
    for (const [toolName, count] of Object.entries(detail.toolCalls)) {
      toolFrequency[toolName] = (toolFrequency[toolName] ?? 0) + count
    }

    // Push a synthetic AgentInvocation for this orphan subagent only if meaningful
    if (hasActivity) {
      agents.push({
        subagentType: subagentMetas.get(agentId)?.agentType ?? 'unknown',
        description: subagentMetas.get(agentId)?.description ?? '',
        timestamp: '',
        toolUseId: `orphan-${agentId}`,
        agentId,
        tokens: detail.tokens,
        toolCalls: detail.toolCalls,
        model: detail.model,
        totalToolUseCount: detail.totalToolUseCount,
        skills: detail.skills,
      })
    }
  }

  // Totals are derived from the request ledger
  const requests = Array.from(requestMap.values()).sort((a, b) =>
    a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0,
  )
  const totalTokens = sumRequestTokens(requests)
  const tokensByModel = sumRequestTokensByModel(requests)
  const hasInherited = requests.some((r) => r.originSessionId)
  const ownRequests = hasInherited ? requests.filter((r) => !r.originSessionId) : undefined
  const ownTokensByModel = ownRequests && sumRequestTokensByModel(ownRequests)
  const ownTokens = ownRequests && sumRequestTokens(ownRequests)
  const parentSession =
    derivedFrom ??
    (lastForeignSessionId ? { sessionId: lastForeignSessionId, via: 'history' } : undefined)
  const claudeCodeCost = buildClaudeCodeCost([...ownCostStates.values()], foreignStartTimes)

  // Build context window data
  const contextWindow = withReportedContext(
    buildContextWindowData(contextSnapshots, contextModelName, compactions),
    heldSnapshot?.report ?? null,
    contextModelName,
  )

  return {
    sessionId,
    projectPath,
    projectName,
    branch,
    isInteractive,
    turns,
    totalTokens,
    tokensByModel,
    toolFrequency,
    errors,
    models: Array.from(modelsSet),
    agents,
    skills,
    tasks,
    contextWindow,
    events: events.sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
    requests,
    ...(ownTokensByModel && { ownTokensByModel }),
    ...(ownTokens && { ownTokens }),
    ...(parentSession && { parentSession }),
    ...(claudeCodeCost && { claudeCodeCost }),
    ...(lines.matched && {
      linesChanged: { added: lines.added, removed: lines.removed, ...(lines.estimated && { estimated: true }) },
    }),
  }
}

// --- Usage parity helpers (/context snapshot, lines changed) ---

interface LineTally {
  added: number
  removed: number
  /** At least one edit result was counted */
  matched: boolean
  /** At least one count came from a tool_use input estimate (no toolUseResult) */
  estimated: boolean
  seen: Set<string>
  /** Edit/MultiEdit/Write tool_use inputs by id, for results without toolUseResult */
  editInputs: Map<string, { name: string; input: unknown }>
}

const EDIT_TOOL_NAMES = new Set(['Edit', 'MultiEdit', 'Write'])

function createLineTally(): LineTally {
  return { added: 0, removed: 0, matched: false, estimated: false, seen: new Set(), editInputs: new Map() }
}

function noteEditInput(tally: LineTally, id: string | undefined, name: string, input: unknown): void {
  if (id && EDIT_TOOL_NAMES.has(name)) tally.editInputs.set(id, { name, input })
}

/**
 * Adds an edit result's lines once per tool_use id: exact counts from `toolUseResult`, else (when it
 * is absent, as in subagent transcripts) an estimate from the matching tool_use input. Errors never count.
 */
function tallyLines(tally: LineTally, toolUseId: string, toolUseResult: unknown, isError?: boolean): void {
  if (tally.seen.has(toolUseId)) return
  tally.seen.add(toolUseId)
  if (isError) return
  let r = countPatchLines(toolUseResult)
  if (!r && toolUseResult == null) {
    const use = tally.editInputs.get(toolUseId)
    r = use ? estimateEditLines(use.name, use.input) : null
    if (r) tally.estimated = true
  }
  if (!r) return
  tally.added += r.added
  tally.removed += r.removed
  tally.matched = true
}

/**
 * Output text of a `/context` command record: a system local_command record, or a legacy user
 * record whose string content holds <local-command-stdout>. Null for anything else
 * (api-request-blob echoes, assistant text quoting the heading).
 */
/**
 * Later snapshot wins, except a markdown-derived one never replaces a structured one
 * unless its timestamp is strictly newer (same /context echoed as a markdown record).
 */
function keepSnapshot(held: ParsedSnapshot | null, next: ParsedSnapshot | null): ParsedSnapshot | null {
  if (!next) return held
  if (!held?.structured || next.structured) return next
  return Date.parse(next.report.timestamp) > Date.parse(held.report.timestamp) ? next : held
}

function contextCommandText(msg: RawJsonlMessage): string | null {
  let text: unknown
  if (msg.type === 'system' && msg.subtype === 'local_command') text = msg.content
  else if (msg.type === 'user') {
    const content: unknown = msg.message?.content
    if (typeof content === 'string' && content.includes('<local-command-stdout>')) text = content
  }
  return typeof text === 'string' && text.includes('## Context Usage') ? text : null
}

/** Attaches the /context snapshot; builds a minimal window from it when no assistant usage exists. */
function withReportedContext(
  contextWindow: ContextWindowData | null,
  reported: ContextUsageReport | null,
  modelName: string,
): ContextWindowData | null {
  if (!reported) return contextWindow
  if (contextWindow) return { ...contextWindow, reported }
  return {
    contextLimit: reported.maxTokens,
    modelName: reported.model ?? modelName,
    firstRequestSize: 0,
    currentContextSize: reported.totalTokens,
    messagesEstimate: 0,
    freeSpace: Math.max(0, reported.maxTokens - reported.totalTokens),
    usagePercent: reported.percentage,
    snapshots: [],
    compactions: [],
    reported,
  }
}

/**
 * Read paginated raw messages from a session file.
 */
export async function readSessionMessages(
  filePath: string,
  offset: number,
  limit: number,
): Promise<{ messages: RawJsonlMessage[]; total: number }> {
  const messages: RawJsonlMessage[] = []
  let lineIndex = 0
  let total = 0

  const stream = fs.createReadStream(filePath, { encoding: 'utf-8' })
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })

  for await (const line of rl) {
    const msg = safeParse(line)
    if (!msg || msg.type === 'file-history-snapshot') continue
    total++

    if (lineIndex >= offset && lineIndex < offset + limit) {
      messages.push(msg)
    }
    lineIndex++

    // Early exit if we have enough
    if (lineIndex >= offset + limit + 1000) {
      // Keep counting for total estimate but don't parse
    }
  }

  return { messages, total }
}

// --- Subagent detail parsing ---

/** Regex to extract skill name from <command-name>SKILL_NAME</command-name> */
const COMMAND_NAME_RE = /<command-name>([^<]+)<\/command-name>/

interface SubagentDetail {
  skills: SkillInvocation[]
  tokens: TokenUsage
  toolCalls: Record<string, number>
  model?: string
  totalToolUseCount: number
  /** Distinct requests in this file (source 'subagent'). */
  requests: RequestRecord[]
  lines: LineTally
}

/**
 * Full single-pass parser that reads a subagent JSONL file and extracts
 * skills, token usage, tool call frequency, and model info.
 *
 * Skills detection has two patterns:
 *
 * 1. **Injected skills** (from agent frontmatter): user messages where
 *    content[0].text contains `<command-name>SKILL_NAME</command-name>`.
 *    These appear in the first ~20 messages of the subagent JSONL.
 *
 * 2. **Invoked skills** (legacy): assistant messages with `Skill` tool_use blocks.
 *
 * Token usage, tool calls, and model are extracted from assistant messages
 * that contain `usage` and `content` fields (same structure as main session).
 */
async function parseSubagentDetail(
  subagentFilePath: string,
  agentId: string,
  sessionId: string,
): Promise<SubagentDetail> {
  const skills: SkillInvocation[] = []
  const toolCalls: Record<string, number> = {}
  let model: string | undefined
  let totalToolUseCount = 0
  const requestMap: RequestMap = new Map()
  const lines = createLineTally()

  const stream = fs.createReadStream(subagentFilePath, { encoding: 'utf-8' })
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })

  let lineCount = 0
  const MAX_LINES_FOR_INJECTED = 20

  let lineNo = 0
  for await (const line of rl) {
    lineNo++
    const msg = safeParse(line)
    if (!msg) continue
    lineCount++

    // Pattern 1: Injected skills from agent frontmatter (user messages with <command-name>)
    if (lineCount <= MAX_LINES_FOR_INJECTED && msg.type === 'user' && msg.message?.content) {
      const content = msg.message.content
      if (Array.isArray(content) && content.length >= 1) {
        const firstBlock = content[0]
        if (firstBlock.type === 'text' && firstBlock.text) {
          const match = COMMAND_NAME_RE.exec(firstBlock.text)
          if (match) {
            const skillName = match[1].trim()
            if (skillName) {
              skills.push({
                skill: skillName,
                args: null,
                timestamp: msg.timestamp ?? '',
                toolUseId: `injected-${skillName}-${lineCount}`,
                source: 'injected',
              })
            }
          }
        }
      }
    }

    // Lines changed by this subagent's own edit results
    if (msg.type === 'user' && Array.isArray(msg.message?.content) && !foreignSessionId(msg, sessionId)) {
      for (const block of msg.message.content) {
        const toolUseId = block.tool_use_id ?? block.id
        if (block.type === 'tool_result' && toolUseId) {
          tallyLines(lines, String(toolUseId), msg.toolUseResult, block.is_error)
        }
      }
    }

    // Extract data from assistant messages
    if (msg.type === 'assistant' && msg.message) {
      // Extract model (use the first one found, which is the actual model)
      if (msg.message.model && msg.message.model !== SYNTHETIC_MODEL && !model) {
        model = msg.message.model
      }

      // One record per API request (largest output_tokens wins across repeated lines)
      if (msg.message.usage && msg.message.model !== SYNTHETIC_MODEL) {
        const originSessionId = foreignSessionId(msg, sessionId)
        upsertRequest(requestMap, {
          requestId: msg.requestId ?? msg.message.id ?? `line:${subagentFilePath}:${lineNo}`,
          timestamp: msg.timestamp ?? '',
          model: msg.message.model ?? 'unknown',
          source: 'subagent',
          agentId,
          usage: toRequestUsage(msg.message.usage),
          ...(typeof msg.effort === 'string' && { effort: msg.effort }),
          ...(originSessionId && { originSessionId }),
          ...pickAttribution(msg),
        })
      }

      // Extract tool calls and skills from content blocks
      if (msg.message.content) {
        for (const block of msg.message.content) {
          if (block.type === 'tool_use' && block.name) {
            toolCalls[block.name] = (toolCalls[block.name] ?? 0) + 1
            totalToolUseCount++
            noteEditInput(lines, block.id, block.name, block.input)

            // Legacy Skill tool_use blocks
            if (block.name === 'Skill') {
              const inp = block.input as Record<string, unknown> | undefined
              if (inp?.skill) {
                skills.push({
                  skill: String(inp.skill),
                  args: inp.args ? String(inp.args) : null,
                  timestamp: msg.timestamp ?? '',
                  toolUseId: block.id ?? '',
                  source: 'invoked',
                })
              }
            }
          }
        }
      }
    }
  }

  const requests = Array.from(requestMap.values())
  return { skills, tokens: sumRequestTokens(requests), toolCalls, model, totalToolUseCount, requests, lines }
}

// --- Context window helpers ---

const DEFAULT_CONTEXT_LIMIT = 200_000
const LARGE_CONTEXT_LIMIT = 1_000_000

/**
 * Context window by model id. Claude 4.6+ (and every 5.x, fable, mythos) = 1M;
 * Haiku 4.5 and older = 200k. `[1m]` suffix forces 1M. Unknown ids = 200k.
 */
function getContextLimit(modelName: string): number {
  if (/\[1m\]$/i.test(modelName)) return LARGE_CONTEXT_LIMIT
  const id = modelName.replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '')
  const m = id.match(/^claude-([a-z]+)(?:-(\d{1,2})(?:-(\d{1,2}))?)?(?:-|$)/)
  if (!m) return DEFAULT_CONTEXT_LIMIT
  const [, family, majorStr, minorStr] = m
  if (family === 'fable' || family === 'mythos') return LARGE_CONTEXT_LIMIT
  if (!majorStr) return DEFAULT_CONTEXT_LIMIT
  const major = Number(majorStr)
  const minor = Number(minorStr ?? 0)
  return major >= 5 || (major === 4 && minor >= 6) ? LARGE_CONTEXT_LIMIT : DEFAULT_CONTEXT_LIMIT
}

export function buildContextWindowData(
  snapshots: ContextWindowSnapshot[],
  modelName: string,
  compactions: CompactionEvent[] = [],
): ContextWindowData | null {
  if (snapshots.length === 0) return null

  const maxObserved = snapshots.reduce((max, s) => Math.max(max, s.contextSize), 0)
  const lookedUpLimit = getContextLimit(modelName)
  // Observed usage beyond the looked-up limit proves the larger window
  const contextLimit = maxObserved > lookedUpLimit ? LARGE_CONTEXT_LIMIT : lookedUpLimit
  const firstRequestSize = snapshots[0].contextSize
  const currentContextSize = snapshots[snapshots.length - 1].contextSize
  const messagesEstimate = Math.max(0, currentContextSize - firstRequestSize)
  const freeSpace = Math.max(0, contextLimit - currentContextSize)
  const usagePercent = Math.round((currentContextSize / contextLimit) * 100)

  return {
    contextLimit,
    modelName,
    firstRequestSize,
    currentContextSize,
    messagesEstimate,
    freeSpace,
    usagePercent,
    snapshots,
    compactions,
  }
}

// --- Token merge helpers ---

function createEmptyTokenUsage(): TokenUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  }
}

type RawUsage = NonNullable<NonNullable<RawJsonlMessage['message']>['usage']>

type RequestMap = Map<string, RequestRecord>

function toRequestUsage(u: RawUsage): RequestUsage {
  const cacheCreationInputTokens = u.cache_creation_input_tokens ?? 0
  const cacheCreation1hInputTokens = u.cache_creation?.ephemeral_1h_input_tokens ?? 0
  const usage: RequestUsage = {
    inputTokens: u.input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
    cacheReadInputTokens: u.cache_read_input_tokens ?? 0,
    cacheCreationInputTokens,
    cacheCreation5mInputTokens:
      u.cache_creation?.ephemeral_5m_input_tokens ?? cacheCreationInputTokens - cacheCreation1hInputTokens,
    cacheCreation1hInputTokens,
    webSearchRequests: u.server_tool_use?.web_search_requests ?? 0,
    webFetchRequests: u.server_tool_use?.web_fetch_requests ?? 0,
  }
  if (u.speed !== undefined) usage.speed = u.speed
  if (u.service_tier !== undefined) usage.serviceTier = u.service_tier
  if (u.inference_geo !== undefined) usage.inferenceGeo = u.inference_geo
  const thinking = u.output_tokens_details?.thinking_tokens
  if (typeof thinking === 'number') usage.thinkingTokens = thinking
  return usage
}

const HOOK_FAILURE_TYPE = /error|fail|block|cancel|timeout/i

/** Timeline event for a pr-link, compact_boundary, model_refusal_fallback or failed hook line; null otherwise. Never copies transcript text. */
export function toSessionEvent(msg: RawJsonlMessage): SessionEvent | null {
  const timestamp = msg.timestamp ?? ''
  if (msg.type === 'pr-link' && (msg.prUrl || msg.prNumber !== undefined)) {
    const label = `PR #${msg.prNumber ?? '?'}${msg.prRepository ? ` (${msg.prRepository})` : ''}`
    const url = msg.prUrl && /^https?:\/\//.test(msg.prUrl) ? msg.prUrl : undefined
    return { kind: 'pull-request', timestamp, label, ...(url && { url }) }
  }
  if (msg.type === 'system' && msg.subtype === 'compact_boundary' && msg.compactMetadata) {
    const { trigger = 'unknown', preTokens = 0, postTokens = 0 } = msg.compactMetadata
    const label = `${trigger.charAt(0).toUpperCase()}${trigger.slice(1)} compaction ${formatTokenCount(preTokens)} → ${formatTokenCount(postTokens)}`
    return { kind: 'compaction', timestamp, label }
  }
  if (msg.type === 'system' && msg.subtype === 'model_refusal_fallback') {
    const short = (m?: string): string => (m ?? 'unknown').replace(/^claude-/, '')
    const category = msg.apiRefusalCategory ? ` (${msg.apiRefusalCategory})` : ''
    const label = `Refusal${category}: ${short(msg.originalModel)} → ${short(msg.fallbackModel)}`
    return { kind: 'refusal', timestamp, label }
  }
  const a = msg.attachment
  if (msg.type === 'attachment' && a?.type?.startsWith('hook_')) {
    const exitFailed = typeof a.exitCode === 'number' && a.exitCode !== 0
    if (!exitFailed && !HOOK_FAILURE_TYPE.test(a.type)) return null
    const reason = exitFailed ? `exit ${a.exitCode}` : a.type
    return { kind: 'hook-failure', timestamp, label: `Hook failed: ${a.hookName ?? a.hookEvent ?? 'unknown'} (${reason})` }
  }
  return null
}

/** The line's sessionId when it is a non-empty id other than `ownSessionId` (history copied by a fork/resume). */
export function foreignSessionId(msg: RawJsonlMessage, ownSessionId: string): string | undefined {
  return typeof msg.sessionId === 'string' && msg.sessionId && msg.sessionId !== ownSessionId
    ? msg.sessionId
    : undefined
}

/** Sums the final cost-state record of each process (one entry per startTime in `own`); undefined when `own` is empty. */
export function buildClaudeCodeCost(
  own: RawJsonlMessage[],
  foreignStartTimes: Set<number | string>,
): ClaudeCodeCost | undefined {
  if (own.length === 0) return undefined
  const cost: ClaudeCodeCost = { totalUSD: 0, processCount: own.length, byModel: {}, sharedProcess: false }
  for (const msg of own) {
    cost.totalUSD += msg.totalCostUSD ?? 0
    if (foreignStartTimes.has(msg.startTime ?? 'unknown')) cost.sharedProcess = true
    for (const [model, u] of Object.entries(msg.modelUsage ?? {})) {
      const m = (cost.byModel[model] ??= {
        costUSD: 0,
        inputTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        cacheReadInputTokens: 0,
        cacheCreation5mInputTokens: 0,
        cacheCreation1hInputTokens: 0,
        webSearchRequests: 0,
      })
      m.costUSD += u.costUSD ?? 0
      m.inputTokens += u.inputTokens ?? 0
      m.outputTokens += u.outputTokens ?? 0
      m.thinkingTokens += u.thinkingTokens ?? 0
      m.cacheReadInputTokens += u.cacheReadInputTokens ?? 0
      m.cacheCreation5mInputTokens += u.cacheCreationEphemeral5mInputTokens ?? 0
      m.cacheCreation1hInputTokens += u.cacheCreationEphemeral1hInputTokens ?? 0
      m.webSearchRequests += u.webSearchRequests ?? 0
    }
  }
  return cost
}

/** First line creates the record; a later line replaces usage only when its output_tokens is strictly larger. Effort keeps the first value seen. */
function upsertRequest(map: RequestMap, record: RequestRecord): void {
  const existing = map.get(record.requestId)
  if (!existing) {
    // Copy so later replacements never mutate the caller's record (e.g. SubagentDetail.requests)
    map.set(record.requestId, { ...record, usage: { ...record.usage } })
    return
  }
  if (record.usage.outputTokens > existing.usage.outputTokens) {
    existing.usage = record.usage
    if (existing.model === 'unknown') existing.model = record.model
  }
  if (existing.effort === undefined && record.effort !== undefined) existing.effort = record.effort
  for (const key of ATTRIBUTION_KEYS) {
    if (!existing[key] && record[key]) existing[key] = record[key]
  }
}

const ATTRIBUTION_KEYS = ['attributionSkill', 'attributionPlugin', 'attributionMcpServer', 'attributionMcpTool'] as const

/** Attribution fields of a raw line that are non-empty strings. */
function pickAttribution(msg: RawJsonlMessage): Partial<Pick<RequestRecord, (typeof ATTRIBUTION_KEYS)[number]>> {
  const out: Partial<Pick<RequestRecord, (typeof ATTRIBUTION_KEYS)[number]>> = {}
  for (const key of ATTRIBUTION_KEYS) {
    const v = msg[key]
    if (typeof v === 'string' && v) out[key] = v
  }
  return out
}

/** One request's usage as TokenUsage (apiCalls 1); the 1h and thinking fields are only set when non-zero. */
function usageToTokens(u: RequestUsage): TokenUsage {
  const tokens: TokenUsage = {
    inputTokens: u.inputTokens,
    outputTokens: u.outputTokens,
    cacheReadInputTokens: u.cacheReadInputTokens,
    cacheCreationInputTokens: u.cacheCreationInputTokens,
    apiCalls: 1,
  }
  if (u.cacheCreation1hInputTokens) tokens.cacheCreation1hInputTokens = u.cacheCreation1hInputTokens
  if (u.thinkingTokens) tokens.thinkingTokens = u.thinkingTokens
  return tokens
}

/** Convert raw API usage to TokenUsage; the 1h field is only set when non-zero. */
function toTokenUsage(u: RawUsage): TokenUsage {
  return usageToTokens(toRequestUsage(u))
}

/** Sum of all records; apiCalls = record count (absent when empty). */
export function sumRequestTokens(records: RequestRecord[]): TokenUsage {
  const total = createEmptyTokenUsage()
  for (const r of records) addTokens(total, usageToTokens(r.usage))
  return total
}

/** Per-model sums of records, excluding model 'unknown'. */
export function sumRequestTokensByModel(records: RequestRecord[]): Record<string, TokenUsage> {
  const byModel: Record<string, TokenUsage> = {}
  for (const r of records) {
    if (r.model === 'unknown') continue
    addTokens((byModel[r.model] ??= createEmptyTokenUsage()), usageToTokens(r.usage))
  }
  return byModel
}

function addTokens(target: TokenUsage, source: TokenUsage): void {
  target.inputTokens += source.inputTokens
  target.outputTokens += source.outputTokens
  target.cacheReadInputTokens += source.cacheReadInputTokens
  target.cacheCreationInputTokens += source.cacheCreationInputTokens
  if (source.cacheCreation1hInputTokens) {
    target.cacheCreation1hInputTokens =
      (target.cacheCreation1hInputTokens ?? 0) + source.cacheCreation1hInputTokens
  }
  if (source.thinkingTokens) target.thinkingTokens = (target.thinkingTokens ?? 0) + source.thinkingTokens
  if (source.apiCalls) target.apiCalls = (target.apiCalls ?? 0) + source.apiCalls
}

/**
 * Merge subagent detail data into an agent invocation.
 *
 * - Always sets skills from subagent detail (most complete source).
 * - Uses subagent file tokens when present; otherwise keeps progress tokens.
 * - Merges tool calls and totalToolUseCount.
 * - Model: the transcript's actual model wins over the alias requested in the
 *   Agent tool input (e.g. 'sonnet'); the alias stays only when no transcript model exists.
 * Session totals are not touched here: they come from the request ledger.
 */
function mergeSubagentData(agent: AgentInvocation, detail: SubagentDetail): void {
  // Always set skills from subagent JSONL (most complete source)
  agent.skills = detail.skills

  if (detail.tokens.inputTokens > 0 || detail.tokens.outputTokens > 0) {
    agent.tokens = detail.tokens
  }

  // Merge tool calls (prefer subagent detail, fallback to progress)
  if (!agent.toolCalls && Object.keys(detail.toolCalls).length > 0) {
    agent.toolCalls = detail.toolCalls
  }

  // NOTE: We do NOT merge subagent tool calls into session-level toolFrequency here.
  // Session-level toolFrequency already contains the dispatch tool call (Task/Agent).
  // Adding subagent-internal tool calls would double-count when the main session's
  // assistant messages already track tool_use blocks. Orphan handling has its own
  // toolFrequency merge because orphan agents have no main-session dispatch.

  if (detail.model) {
    agent.model = detail.model
  }

  if (!agent.totalToolUseCount && detail.totalToolUseCount > 0) {
    agent.totalToolUseCount = detail.totalToolUseCount
  }
}

// --- Helpers ---

async function readHeadLines(
  filePath: string,
  count: number,
): Promise<string[]> {
  const lines: string[] = []
  const stream = fs.createReadStream(filePath, { encoding: 'utf-8' })
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })

  for await (const line of rl) {
    lines.push(line)
    if (lines.length >= count) break
  }

  stream.destroy()
  rl.close()
  return lines
}

async function readTailLines(
  filePath: string,
  count: number,
): Promise<string[]> {
  // Read the last ~64KB to get tail lines (enough for any reasonable line length)
  const stat = await fs.promises.stat(filePath)
  const readSize = Math.min(stat.size, 65536)
  const buffer = Buffer.alloc(readSize)

  const fd = await fs.promises.open(filePath, 'r')
  try {
    await fd.read(buffer, 0, readSize, Math.max(0, stat.size - readSize))
  } finally {
    await fd.close()
  }

  const text = buffer.toString('utf-8')
  const lines = text.split('\n').filter(Boolean)
  return lines.slice(-count)
}

export function safeParse(line: string): RawJsonlMessage | null {
  try {
    return JSON.parse(line) as RawJsonlMessage
  } catch {
    return null
  }
}

export function extractToolResultText(block: {
  text?: string
  content?: string | Array<{ type: string; text?: string }>
}): string | undefined {
  // tool_result text can be in block.text (legacy) or block.content (actual format)
  if (block.text) return block.text
  if (typeof block.content === 'string') return block.content
  if (Array.isArray(block.content)) {
    const texts = block.content
      .filter((b) => b.type === 'text' && b.text)
      .map((b) => b.text!)
    return texts.length > 0 ? texts.join('\n') : undefined
  }
  return undefined
}

/**
 * Lightweight streaming counter that extracts only output tokens from a session JSONL.
 *
 * Counts only `assistant` message `usage.output_tokens`. Progress messages are
 * excluded to prevent double-counting subagent API calls.
 *
 * Deduplicates by `requestId` to avoid double-counting repeated API responses.
 * Much cheaper than `parseDetail()` -- no turn/tool/agent tracking.
 */
export async function parseOutputTokens(filePath: string): Promise<number> {
  let total = 0
  const seenRequestIds = new Set<string>()

  const stream = fs.createReadStream(filePath, { encoding: 'utf-8' })
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })

  for await (const line of rl) {
    const msg = safeParse(line)
    if (!msg) continue

    const requestId = msg.requestId
    if (requestId && seenRequestIds.has(requestId)) continue
    if (requestId) seenRequestIds.add(requestId)

    // Only count direct assistant message output tokens.
    // Progress messages are intentionally excluded to avoid double-counting
    // subagent API calls that also appear in their own session JSONL files.
    if (msg.type === 'assistant' && msg.message?.usage?.output_tokens) {
      total += msg.message.usage.output_tokens
    }
  }

  return total
}

function extractTextContent(msg: RawJsonlMessage): string | undefined {
  if (!msg.message) return undefined
  const content = msg.message.content
  if (!Array.isArray(content)) return undefined

  const texts = content
    .filter((b) => b.type === 'text' && b.text)
    .map((b) => b.text!)

  return texts.length > 0 ? texts.join('\n').slice(0, 500) : undefined
}
