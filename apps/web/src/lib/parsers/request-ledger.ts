import * as fs from 'node:fs'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { readDiskCache, writeDiskCache } from '@/lib/cache/disk-cache'
import { scanAllSessionsWithPaths, type SessionSummaryWithPath } from '@/lib/scanner/session-scanner'
import { parseDetail } from './session-parser'
import { discoverSubagentFiles } from './subagent-discovery'
import type { RequestRecord } from './types'

export interface LedgerMessage {
  uuid: string
  /** epoch ms */
  ts: number
  toolCalls: number
}

export interface LedgerSession {
  sessionId: string
  projectPath: string
  projectName: string
  repoPath: string
  repoName: string
  worktree: string | null
  startedAt: string
  lastActiveAt: string
  isActive: boolean
  /** detail.requests (main + subagent transcripts) */
  requests: RequestRecord[]
  /** Main-transcript user/assistant/system turns with a parsable timestamp */
  messages: LedgerMessage[]
}

export interface LedgerRequest extends RequestRecord {
  sessionId: string
  projectPath: string
}

export interface LedgerEntryMessage extends LedgerMessage {
  sessionId: string
  projectPath: string
}

export interface Ledger {
  /** Sorted by startedAt */
  sessions: LedgerSession[]
  /** Distinct by requestId across all sessions; owner = earliest-started session */
  requests: LedgerRequest[]
  /** Distinct by uuid across sessions (empty uuid always kept); owner = earliest-started session */
  messages: LedgerEntryMessage[]
}

/**
 * One entry per request/message across all sessions. Forked/resumed sessions copy
 * earlier lines (same requestId/uuid) into a new JSONL; the earliest session owns them.
 * Pure: does not mutate input.
 */
export function buildLedger(sessions: LedgerSession[]): Ledger {
  const sorted = [...sessions].sort((a, b) =>
    a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0,
  )
  const seenRequests = new Set<string>()
  const seenMessages = new Set<string>()
  const requests: LedgerRequest[] = []
  const messages: LedgerEntryMessage[] = []

  for (const s of sorted) {
    const owner = { sessionId: s.sessionId, projectPath: s.projectPath }
    for (const r of s.requests) {
      if (seenRequests.has(r.requestId)) continue
      seenRequests.add(r.requestId)
      requests.push({ ...r, ...owner })
    }
    for (const m of s.messages) {
      if (m.uuid) {
        if (seenMessages.has(m.uuid)) continue
        seenMessages.add(m.uuid)
      }
      messages.push({ ...m, ...owner })
    }
  }

  return { sessions: sorted, requests, messages }
}

// --- Per-session cache ---

export const RequestRecordSchema = z.object({
  requestId: z.string(),
  timestamp: z.string(),
  model: z.string(),
  source: z.enum(['main', 'subagent']),
  agentId: z.string().optional(),
  usage: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cacheReadInputTokens: z.number(),
    cacheCreationInputTokens: z.number(),
    cacheCreation5mInputTokens: z.number(),
    cacheCreation1hInputTokens: z.number(),
    webSearchRequests: z.number(),
    webFetchRequests: z.number(),
    speed: z.string().optional(),
    serviceTier: z.string().optional(),
    inferenceGeo: z.string().optional(),
  }),
  attributionSkill: z.string().optional(),
  attributionPlugin: z.string().optional(),
  attributionMcpServer: z.string().optional(),
  attributionMcpTool: z.string().optional(),
}) satisfies z.ZodType<RequestRecord>

const LedgerCacheSchema = z.object({
  /** Subagent file count at parse time; a mismatch is a miss */
  files: z.number(),
  requests: z.array(RequestRecordSchema),
  messages: z.array(z.object({ uuid: z.string(), ts: z.number(), toolCalls: z.number() })),
})
type LedgerCacheData = z.infer<typeof LedgerCacheSchema>

interface Fingerprint {
  mtimeMs: number
  files: number
}

const memoryCache = new Map<string, Fingerprint & { data: LedgerCacheData }>()

/** Max mtime of the main JSONL and every subagent file, plus the subagent file count. */
async function fingerprint(filePath: string): Promise<Fingerprint | null> {
  const main = await fs.promises.stat(filePath).catch(() => null)
  if (!main) return null
  const subagentFiles = [...(await discoverSubagentFiles(filePath.replace(/\.jsonl$/, ''))).values()]
  const mtimes = await Promise.all(
    subagentFiles.map((p) => fs.promises.stat(p).then((st) => st.mtimeMs, () => 0)),
  )
  return { mtimeMs: Math.max(main.mtimeMs, ...mtimes), files: subagentFiles.length }
}

async function parseLedgerData(s: SessionSummaryWithPath, files: number): Promise<LedgerCacheData> {
  const detail = await parseDetail(s.filePath, s.sessionId, s.projectPath, s.projectName)
  const messages: LedgerMessage[] = []
  for (const t of detail.turns) {
    if (t.type === 'progress') continue
    const ts = Date.parse(t.timestamp)
    if (Number.isNaN(ts)) continue
    messages.push({ uuid: t.uuid, ts, toolCalls: t.toolCalls.length })
  }
  return { files, requests: detail.requests, messages }
}

/** Bump when parseLedgerData / parseDetail output changes so cached entries are re-parsed. */
const PARSER_VERSION = 2

async function loadSessionData(s: SessionSummaryWithPath, fp: Fingerprint): Promise<LedgerCacheData> {
  // Tier 1: in-memory
  const mem = memoryCache.get(s.filePath)
  if (mem && mem.mtimeMs === fp.mtimeMs && mem.files === fp.files) return mem.data

  // Tier 2: disk
  const hash = createHash('sha1').update(s.filePath).digest('hex').slice(0, 16)
  const cacheKey = `ledger-v${PARSER_VERSION}-${hash}`
  let data = readDiskCache(cacheKey, fp.mtimeMs, LedgerCacheSchema)
  if (!data || data.files !== fp.files) {
    // Tier 3: full parse
    data = await parseLedgerData(s, fp.files)
    writeDiskCache(cacheKey, s.filePath, fp.mtimeMs, data)
  }
  memoryCache.set(s.filePath, { ...fp, data })
  return data
}

const BATCH_SIZE = 10

/** Last built ledger, keyed by every session's fingerprint + summary fields it copies. */
let builtLedger: { key: string; ledger: Ledger } | null = null
/** Shared by concurrent callers (e.g. getStats + getProjectAnalytics). */
let inFlight: Promise<Ledger> | null = null

async function loadLedgerUncached(): Promise<Ledger> {
  const summaries = await scanAllSessionsWithPaths()
  const sessions: LedgerSession[] = []
  const keyParts: string[] = []

  for (let i = 0; i < summaries.length; i += BATCH_SIZE) {
    const batch = summaries.slice(i, i + BATCH_SIZE)
    const fps = await Promise.all(batch.map((s) => fingerprint(s.filePath).catch(() => null)))
    const results = await Promise.all(
      batch.map((s, j) => {
        const fp = fps[j]
        return fp ? loadSessionData(s, fp).catch(() => null) : null // unparsable session = skipped
      }),
    )
    results.forEach((data, j) => {
      const s = batch[j]
      const fp = fps[j]
      keyParts.push(
        [s.filePath, fp?.mtimeMs, fp?.files, data ? 1 : 0, s.startedAt, s.lastActiveAt, s.isActive, s.projectName].join('|'),
      )
      if (!data) return
      sessions.push({
        sessionId: s.sessionId,
        projectPath: s.projectPath,
        projectName: s.projectName,
        repoPath: s.repoPath,
        repoName: s.repoName,
        worktree: s.worktree,
        startedAt: s.startedAt,
        lastActiveAt: s.lastActiveAt,
        isActive: s.isActive,
        requests: data.requests,
        messages: data.messages,
      })
    })
  }

  // Drop cache entries for files that no longer exist
  const scanned = new Set(summaries.map((s) => s.filePath))
  for (const filePath of memoryCache.keys()) {
    if (!scanned.has(filePath)) memoryCache.delete(filePath)
  }

  const key = keyParts.join('\n')
  if (builtLedger?.key !== key) builtLedger = { key, ledger: buildLedger(sessions) }
  return builtLedger.ledger
}

/** Scan all sessions and build the request/message ledger (cached per session file). */
export function loadLedger(): Promise<Ledger> {
  inFlight ??= loadLedgerUncached().finally(() => {
    inFlight = null
  })
  return inFlight
}

/** loadLedger, or an empty ledger if scanning fails (stats then fall back to stats-cache.json alone). */
export async function loadLedgerOrEmpty(): Promise<Ledger> {
  try {
    return await loadLedger()
  } catch {
    return buildLedger([])
  }
}
