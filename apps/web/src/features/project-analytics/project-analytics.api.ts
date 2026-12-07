import { createServerFn } from '@tanstack/react-start'
import { loadLedger } from '@/lib/parsers/request-ledger'
import type { Ledger, LedgerRequest, LedgerSession } from '@/lib/parsers/request-ledger'
import { sumRequestTokensByModel } from '@/lib/parsers/session-parser'
import type { TokenUsage } from '@/lib/parsers/types'
import {
  timeRangeSchema,
  resolveTimeRange,
  isSessionInRange,
} from '@/lib/filters/time-range'
import type { ResolvedTimeRange } from '@/lib/filters/time-range'
import { groupOwnedBySession, sessionActiveMs } from '@/lib/utils/active-time'

/** One row per repo: git worktree sessions are grouped under their parent repo. */
export interface ProjectAnalytics {
  /** Repo path (LedgerSession.repoPath) */
  projectPath: string
  /** Repo name (LedgerSession.repoName) */
  projectName: string
  /** Distinct worktrees among the repo's sessions in range */
  worktrees: number
  totalSessions: number
  activeSessions: number
  totalMessages: number
  outputTokens: number
  /** Summed per-session active time (idle gaps capped), in range when ranged */
  totalActiveMs: number
  firstSessionAt: string
  lastSessionAt: string
  /** Per-model usage of the project's ledger requests in range (for cost estimates) */
  tokensByModel: Record<string, TokenUsage>
}

export interface ProjectAnalyticsResult {
  projects: ProjectAnalytics[]
}

interface ProjectBucket {
  sessions: LedgerSession[]
  messages: number
  requests: LedgerRequest[]
}

/**
 * Pure business logic for aggregating project analytics from the request ledger.
 * A project appears if it has a session in range; messages and requests are counted
 * once (owned by the earliest-started session) and only when their timestamp is in range.
 */
export function aggregateProjectAnalytics(
  ledger: Ledger,
  range: ResolvedTimeRange | null = null,
): ProjectAnalyticsResult {
  const inRange = (ts: number) => !range || (range.startMs <= ts && ts <= range.endMs)
  const buckets = new Map<string, ProjectBucket>()
  const owned = groupOwnedBySession(ledger)
  const activeMs = (s: LedgerSession) => {
    const o = owned.get(s.sessionId)
    return o ? sessionActiveMs(o, range) : 0
  }

  // Owned messages/requests go to their owning session's repo, even when that session is out of range
  const repoOf = new Map(ledger.sessions.map((s) => [s.sessionId, s.repoPath]))
  const bucketOf = (sessionId: string) => buckets.get(repoOf.get(sessionId) ?? '')

  for (const s of ledger.sessions) {
    if (range && !isSessionInRange(s, range)) continue
    const b = buckets.get(s.repoPath) ?? { sessions: [], messages: 0, requests: [] }
    b.sessions.push(s)
    buckets.set(s.repoPath, b)
  }
  for (const m of ledger.messages) {
    const b = bucketOf(m.sessionId)
    if (b && inRange(m.ts)) b.messages += 1
  }
  for (const r of ledger.requests) {
    const b = bucketOf(r.sessionId)
    if (b && inRange(Date.parse(r.timestamp))) b.requests.push(r)
  }

  const projects: ProjectAnalytics[] = []
  for (const [projectPath, { sessions, messages, requests }] of buckets) {
    const first = sessions[0]
    projects.push({
      projectPath,
      projectName: first.repoName,
      worktrees: new Set(sessions.flatMap((s) => (s.worktree ? [s.worktree] : []))).size,
      totalSessions: sessions.length,
      activeSessions: sessions.filter((s) => s.isActive).length,
      totalMessages: messages,
      outputTokens: requests.reduce((sum, r) => sum + r.usage.outputTokens, 0),
      totalActiveMs: sessions.reduce((sum, s) => sum + activeMs(s), 0),
      firstSessionAt: sessions.reduce((min, s) => (s.startedAt < min ? s.startedAt : min), first.startedAt),
      lastSessionAt: sessions.reduce((max, s) => (s.lastActiveAt > max ? s.lastActiveAt : max), first.lastActiveAt),
      tokensByModel: sumRequestTokensByModel(requests),
    })
  }

  // Sort by most recently active first
  projects.sort((a, b) => b.lastSessionAt.localeCompare(a.lastSessionAt))

  return { projects }
}

export const getProjectAnalytics = createServerFn({ method: 'GET' })
  .validator((input: unknown) => timeRangeSchema.parse(input ?? {}))
  .handler(async ({ data }): Promise<ProjectAnalyticsResult> => {
    return aggregateProjectAnalytics(await loadLedger(), resolveTimeRange(data))
  })
