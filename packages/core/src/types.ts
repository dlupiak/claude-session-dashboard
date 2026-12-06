// Shared session types. Core rule: no npm, node:* or alias imports in packages/core/src.

// --- Session summary (timestamps/metadata from head/tail lines of JSONL; counts from one full streaming pass) ---

export interface SessionSummary {
  sessionId: string
  projectPath: string
  projectName: string
  /** Parent repo for a git worktree session (`<repo>/.claude/worktrees/<name>`), else the cwd; projectPath without a cwd */
  repoPath: string
  repoName: string
  /** Worktree name, or null when the session did not run in a worktree */
  worktree: string | null
  branch: string | null
  cwd: string | null
  startedAt: string
  lastActiveAt: string
  /** Wall-clock: first to last record */
  durationMs: number
  /** Active time: record gaps summed, each capped at IDLE_GAP_CAP_MS */
  activeDurationMs: number
  messageCount: number
  userMessageCount: number
  assistantMessageCount: number
  isActive: boolean
  toolCallCount: number
  model: string | null
  version: string | null
  fileSizeBytes: number
  /** Total output tokens from assistant messages (lightweight streaming parse) */
  outputTokens?: number
  /** Which DataSource this came from, e.g. 'primary', 'wsl-ubuntu-user' */
  sourceId?: string
  /** Display label for the source, e.g. 'Windows', 'WSL - Ubuntu' */
  sourceLabel?: string
  /** Platform of the DataSource this came from */
  sourcePlatform?: 'windows' | 'wsl' | 'macos' | 'linux'
  /** Whether this is an interactive (human-driven) session vs a task/subagent session */
  isInteractive: boolean
  /** User-set session title (custom-title.json, else last `custom-title` transcript record) */
  title?: string | null
}

// --- Session detail (full streaming parse) ---

export interface Turn {
  uuid: string
  type: 'user' | 'assistant' | 'system' | 'progress'
  timestamp: string
  message?: string
  model?: string
  toolCalls: ToolCall[]
  tokens?: TokenUsage
  stopReason?: string
  /** API request id (assistant turns); used to dedup requests copied across forked/resumed sessions. */
  requestId?: string
}

export interface ToolCall {
  toolName: string
  toolUseId: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw JSONL tool input has arbitrary shape
  input?: Record<string, any>
}

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  /** Subset of cacheCreationInputTokens written with 1h TTL (billed at 2x base input). Absent = 0. */
  cacheCreation1hInputTokens?: number
  /** Subset of outputTokens spent on thinking. Absent = not recorded or 0. */
  thinkingTokens?: number
  /** Number of distinct API requests (deduped by requestId). Absent = unknown. */
  apiCalls?: number
}

export interface AgentInvocation {
  subagentType: string
  description: string
  timestamp: string
  toolUseId: string
  tokens?: TokenUsage
  totalTokens?: number
  totalToolUseCount?: number
  durationMs?: number
  model?: string
  toolCalls?: Record<string, number>
  agentId?: string
  skills?: SkillInvocation[]
  /** The dispatch's tool_result came back with is_error. */
  isError?: boolean
}

export interface SkillInvocation {
  skill: string
  args: string | null
  timestamp: string
  toolUseId: string
  /** How the skill was loaded: 'injected' = from agent frontmatter via <command-name>, 'invoked' = explicit Skill tool call */
  source?: 'injected' | 'invoked'
}

export interface TaskItem {
  taskId: string
  subject: string
  description?: string
  activeForm?: string
  status: 'pending' | 'in_progress' | 'completed' | 'deleted'
  timestamp: string
}

export interface ContextWindowSnapshot {
  turnIndex: number
  timestamp: string
  contextSize: number
  outputTokens: number
}

export interface CompactionEvent {
  timestamp: string
  turnIndex: number
  trigger: string
  preTokens: number
  postTokens: number
}

export interface ContextWindowData {
  contextLimit: number
  modelName: string
  /** Context size of the first request: system prompt, tools and the first user message */
  firstRequestSize: number
  currentContextSize: number
  messagesEstimate: number
  freeSpace: number
  usagePercent: number
  snapshots: ContextWindowSnapshot[]
  compactions: CompactionEvent[]
  /** modelSettings.<model>.autoCompactWindow from Claude Code's settings.json; absent when not set */
  autoCompactWindow?: number
  /** Exact breakdown from the last /context run */
  reported?: ContextUsageReport
}

export type ContextCategoryGroup = 'used' | 'deferred' | 'free' | 'buffer'

export interface ContextUsageItem {
  label: string
  tokens: number
}

/** Parsed `/context` output (structured `contextUsage` or the markdown table). */
export interface ContextUsageReport {
  timestamp: string
  model?: string
  totalTokens: number
  maxTokens: number
  percentage: number
  categories: Array<{ name: string; tokens: number; group: ContextCategoryGroup }>
  memoryFiles?: ContextUsageItem[]
  skills?: ContextUsageItem[]
}

/*
 * Request ledger: one entry per distinct API request; add optional fields, never rename or remove.
 * This is a stable contract that later work builds on.
 */

export interface RequestUsage {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  /** All cache-write tokens (5m + 1h). */
  cacheCreationInputTokens: number
  /** usage.cache_creation.ephemeral_5m_input_tokens; when the split is missing: cacheCreationInputTokens - cacheCreation1hInputTokens. */
  cacheCreation5mInputTokens: number
  /** usage.cache_creation.ephemeral_1h_input_tokens; 0 when missing. */
  cacheCreation1hInputTokens: number
  /** usage.server_tool_use.web_search_requests; 0 when missing. */
  webSearchRequests: number
  /** usage.server_tool_use.web_fetch_requests; 0 when missing. */
  webFetchRequests: number
  /** usage.speed ('standard' | 'fast'); absent when not recorded. */
  speed?: string
  /** usage.service_tier; absent when not recorded. */
  serviceTier?: string
  /** usage.inference_geo (e.g. 'global', 'us', 'not_available'); absent when not recorded. */
  inferenceGeo?: string
  /** usage.output_tokens_details.thinking_tokens, a subset of outputTokens; absent when not recorded. */
  thinkingTokens?: number
}

export interface RequestRecord {
  /** API request id. Fallback when a line has none: message.id, else `line:<file>:<lineNo>` (never merged). */
  requestId: string
  /** ISO timestamp of the first transcript line seen for this request. */
  timestamp: string
  /** Model id; 'unknown' for legacy progress lines without one. Never '<synthetic>'. */
  model: string
  source: 'main' | 'subagent'
  /** Subagent id (agent-<id>.jsonl, or progress data.agentId) when source is 'subagent'. */
  agentId?: string
  usage: RequestUsage
  /** Top-level `effort` of the assistant record; absent when not recorded. */
  effort?: string
  /** Session the transcript line came from when it differs from the session being parsed (history copied by a fork/resume); absent for this session's own requests. */
  originSessionId?: string
  /** What Claude Code attributes the request to (top-level JSONL fields, non-empty only). */
  attributionSkill?: string
  attributionPlugin?: string
  attributionMcpServer?: string
  attributionMcpTool?: string
}

export interface SessionEvent {
  kind: 'pull-request' | 'compaction' | 'refusal' | 'hook-failure'
  timestamp: string
  /** Short display text without transcript content, e.g. "PR #262 (o/r)", "Auto compaction 394K → 40K", "Refusal (cyber): opus-5-5 → opus-4-8", "Hook failed: PreToolUse:Bash (exit 2)" */
  label: string
  /** Pull request URL (http/https only) */
  url?: string
}

export interface SessionDetail {
  sessionId: string
  projectPath: string
  projectName: string
  branch: string | null
  /** Working directory of the first transcript line that records one (the project path the session ran in). */
  cwd?: string
  /** Whether this is an interactive (human-driven) session vs a task/subagent session */
  isInteractive: boolean
  turns: Turn[]
  totalTokens: TokenUsage
  tokensByModel: Record<string, TokenUsage>
  toolFrequency: Record<string, number>
  errors: SessionError[]
  models: string[]
  agents: AgentInvocation[]
  skills: SkillInvocation[]
  tasks: TaskItem[]
  contextWindow: ContextWindowData | null
  /** Pull requests, compactions, refusal fallbacks and hook failures of this session, sorted by timestamp. */
  events: SessionEvent[]
  /** Distinct requests from main and subagent transcripts, sorted by timestamp; tokensByModel and totalTokens are derived from it. */
  requests: RequestRecord[]
  /** Per-model tokens excluding history inherited from the parent session; absent when nothing was inherited. */
  ownTokensByModel?: Record<string, TokenUsage>
  /** Sum of ownTokensByModel; absent when nothing is inherited (use totalTokens). */
  ownTokens?: TokenUsage
  /**
   * Session this one was forked/resumed/launched from. From the `derived-from` record when present
   * (via = its `via`, e.g. 'launch' | 'compact'), else the sessionId of the last copied history line (via 'history').
   */
  parentSession?: { sessionId: string; via: string }
  /** Claude Code's own reported cost; absent when the transcript has no own cost-state record. */
  claudeCodeCost?: ClaudeCodeCost
  /** approx., Edit/Write/MultiEdit results incl. subagents; `estimated` when any count came from tool_use inputs (no toolUseResult); absent when no edit result matched */
  linesChanged?: { added: number; removed: number; estimated?: boolean }
  /** What the session offered the model (listing attachments); absent when the transcript has no such records. */
  availability?: SessionAvailability
  /** Slash commands typed in the main transcript (`<command-name>/x</command-name>`), name without '/'; absent when none. */
  typedCommands?: { name: string; timestamp: string }[]
}

/**
 * Names offered to the model during a session, from listing attachments (sorted, unique).
 * "Listed" = listed at some point in the session: a union over the whole transcript; later removals
 * (removedNames/removedTypes) are not subtracted.
 */
export interface SessionAvailability {
  /** Union of skill_listing.names */
  skills: string[]
  /** agent_listing_delta addedTypes ∪ builtInTypes ∪ builtInPluginTypes */
  agents: string[]
  /** builtInTypes ∪ builtInPluginTypes */
  builtInAgents: string[]
  /** mcp_instructions_delta names and server segments of mcp__ tool names */
  mcpServers: string[]
  /** deferred_tools_delta pending/needsAuth/failed servers: reported but not connected, so not counted as listed */
  mcpServersNotConnected?: string[]
  /** mcp__* tool names from deferred_tools_delta and api-request-shape */
  mcpTools: string[]
  /** invoked_skills entries whose path starts with 'bundled:' */
  bundledSkills: string[]
  firstRecordedAt: string
  /** First non-empty transcript `entrypoint` (`cli`, `claude-desktop`, ...); absent when none recorded. */
  entrypoint?: string
}

/** Claude Code's own cost (`cost-state` records): last record per process, summed over processes. */
export interface ClaudeCodeCost {
  totalUSD: number
  /** Number of Claude Code processes (distinct startTime) that wrote this session's records. */
  processCount: number
  byModel: Record<
    string,
    {
      costUSD: number
      inputTokens: number
      outputTokens: number
      thinkingTokens: number
      cacheReadInputTokens: number
      cacheCreation5mInputTokens: number
      cacheCreation1hInputTokens: number
      webSearchRequests: number
    }
  >
  /** A process that wrote this session's figure also ran another session (copied cost-state with the same startTime), so the figure may include that session's cost. */
  sharedProcess: boolean
}

export interface SessionError {
  timestamp: string
  message: string
  type: string
  /** Tool that produced the error (tool_result errors only) */
  toolName?: string
  /** JSONL record uuid; for an API retry episode, the first attempt's uuid */
  uuid?: string
  /** tool_use_id of the failed tool call (tool_result errors only) */
  toolUseId?: string
  /** API retry episodes: last retryAttempt in the chain (times the request was retried) */
  retries?: number
}

// --- JSONL message types (raw file format) ---

/**
 * Raw JSONL message from Claude Code session files.
 *
 * Format changes by version:
 * - <= 2.1.63: Agent dispatch via "Task" tool, progress messages with agent data
 * - >= 2.1.68: Agent dispatch via "Agent" tool, NO progress messages for agents,
 *              subagent JSONL files are the only source of agent token/tool data.
 *              agentId still appears in tool_result text and toolUseResult.
 */
export interface RawJsonlMessage {
  type:
    | 'user'
    | 'assistant'
    | 'system'
    | 'progress'
    | 'file-history-snapshot'
    | 'derived-from'
    | 'cost-state'
    | 'pr-link'
    | 'attachment'
    | 'api-request-shape'
  uuid?: string
  parentUuid?: string
  sessionId?: string
  timestamp?: string
  cwd?: string
  gitBranch?: string
  version?: string
  /** 2.1.x+: how the session was started (`cli`, `claude-desktop`, `sdk-ts`, ...) */
  entrypoint?: string
  message?: {
    id?: string
    model?: string
    role?: string
    content?: Array<{
      type: string
      text?: string
      name?: string
      id?: string
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw JSONL content has arbitrary shape
      input?: Record<string, any>
      // tool_result fields
      tool_use_id?: string
      content?: string | Array<{ type: string; text?: string }>
      is_error?: boolean
    }>
    usage?: {
      input_tokens?: number
      output_tokens?: number
      cache_read_input_tokens?: number
      cache_creation_input_tokens?: number
      cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number }
      server_tool_use?: { web_search_requests?: number; web_fetch_requests?: number }
      speed?: string
      service_tier?: string
      inference_geo?: string
      output_tokens_details?: { thinking_tokens?: number }
    }
    stop_reason?: string
  }
  data?: {
    type?: string
    agentId?: string
    message?: {
      type?: string
      message?: {
        id?: string
        model?: string
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw JSONL content has arbitrary shape
        content?: Array<{ type: string; name?: string; id?: string; input?: Record<string, any> }>
        usage?: {
          input_tokens?: number
          output_tokens?: number
          cache_read_input_tokens?: number
          cache_creation_input_tokens?: number
          cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number }
          server_tool_use?: { web_search_requests?: number; web_fetch_requests?: number }
          speed?: string
          service_tier?: string
          inference_geo?: string
          output_tokens_details?: { thinking_tokens?: number }
        }
      }
    }
  }
  requestId?: string
  /** Reasoning effort of an assistant record (e.g. 'xhigh', 'high', 'medium', 'low'). */
  effort?: string
  /** Optional request attribution written by recent Claude Code versions */
  attributionSkill?: string
  attributionPlugin?: string
  attributionMcpServer?: string
  attributionMcpTool?: string
  parentToolUseID?: string
  toolUseResult?: {
    totalTokens?: number
    totalToolUseCount?: number
    totalDurationMs?: number
    agentId?: string
    isAsync?: boolean
    status?: string
    retrieval_status?: string
    task?: {
      task_id?: string
      status?: string
    }
    /** Edit/Write results */
    structuredPatch?: unknown
    type?: string
    content?: unknown
  }
  /** system local_command lines: raw `/context` data */
  contextUsage?: unknown
  /** system lines: content string */
  content?: string
  slug?: string
  subtype?: string
  level?: string
  /** system compact_boundary lines */
  compactMetadata?: { trigger?: string; preTokens?: number; postTokens?: number; durationMs?: number }
  /** derived-from lines: sessions this one was derived from */
  sessions?: Array<{ type?: string; id?: string; via?: string }>
  /** pr-link lines */
  prNumber?: number
  prUrl?: string
  prRepository?: string
  /** system model_refusal_fallback lines */
  originalModel?: string
  fallbackModel?: string
  apiRefusalCategory?: string
  /** attachment lines (hook runs) */
  attachment?: {
    type?: string
    hookName?: string
    hookEvent?: string
    exitCode?: number
    durationMs?: number
    /** Listing attachments (skill_listing, agent_listing_delta, deferred_tools_delta, mcp_instructions_delta, invoked_skills); shapes vary, read defensively */
    names?: unknown
    addedTypes?: unknown
    builtInTypes?: unknown
    builtInPluginTypes?: unknown
    addedNames?: unknown
    pendingMcpServers?: unknown
    needsAuthMcpServers?: unknown
    failedMcpServers?: unknown
    skills?: unknown
  }
  /** api-request-shape lines: tool list sent to the API */
  shape?: { tools?: unknown }
  /** system api_error lines */
  error?: { message?: string; formatted?: string }
  /** cost-state lines: cumulative cost of the Claude Code process identified by startTime */
  totalCostUSD?: number
  startTime?: number
  modelUsage?: Record<
    string,
    {
      inputTokens?: number
      outputTokens?: number
      thinkingTokens?: number
      cacheReadInputTokens?: number
      cacheCreationInputTokens?: number
      cacheCreationEphemeral5mInputTokens?: number
      cacheCreationEphemeral1hInputTokens?: number
      webSearchRequests?: number
      costUSD?: number
    }
  >
}
