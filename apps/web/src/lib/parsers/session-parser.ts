import * as fs from 'node:fs'
import * as readline from 'node:readline'
import type { SessionSummary, SessionDetail, RawJsonlMessage } from './types'
import {
  detectInteractive,
  parseDetailWithIO,
  safeParse,
  HEAD_LINES,
  TAIL_LINES,
  SYNTHETIC_MODEL,
  type SessionIO,
} from '@core/session-parser'
import { repoOf } from '@core/worktree'
import { activeDurationMs } from '@/lib/utils/active-time'

// Pure parsing lives in packages/core (shared with the Claude Code mod); this module adds Node file IO.
export {
  buildContextWindowData,
  buildClaudeCodeCost,
  extractToolResultText,
  foreignSessionId,
  safeParse,
  sumRequestTokens,
  sumRequestTokensByModel,
  toSessionEvent,
} from '@core/session-parser'

/** SessionIO over node:fs; readLines streams with readline (CRLF-safe). */
export const nodeSessionIO: SessionIO = {
  async *readLines(filePath) {
    const stream = fs.createReadStream(filePath, { encoding: 'utf-8' })
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })
    try {
      yield* rl
    } finally {
      rl.close()
      stream.destroy()
    }
  },
  readText: (filePath) => fs.promises.readFile(filePath, 'utf-8').catch(() => null),
  list: (dir) => fs.promises.readdir(dir).catch(() => []),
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
    ...(cwd ? repoOf(cwd) : { repoPath: projectPath, repoName: projectName, worktree: null }),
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
  return parseDetailWithIO(nodeSessionIO, filePath, sessionId, projectPath, projectName, isInteractive)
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
