import * as fs from 'node:fs'
import { createServerFn } from '@tanstack/react-start'
import { scanAllSessionsWithPaths } from '@/lib/scanner/session-scanner'
import type { SessionSummaryWithPath } from '@/lib/scanner/session-scanner'
import { parseSessionErrors } from '@/lib/parsers/error-parser'
import { discoverSubagentFiles } from '@/lib/parsers/subagent-discovery'
import { timeRangeSchema, resolveTimeRange } from '@/lib/filters/time-range'
import type { ResolvedTimeRange } from '@/lib/filters/time-range'
import type { SessionError } from '@/lib/parsers/types'
import { classifyError } from './error-classifier'
import type { ErrorCategory } from './error-classifier'

export interface ErrorRecord {
  timestamp: string
  sessionId: string
  projectPath: string
  projectName: string
  /** Parent repo for worktree sessions, else the project (DECISIONS #23) */
  repoName: string
  worktree: string | null
  toolName?: string
  /** At most 500 chars; ends with "…" when cut */
  message: string
  category: ErrorCategory
  /** API retry episodes: how many times the request was retried */
  retries?: number
}

export interface ErrorAnalyticsResult {
  errors: ErrorRecord[]
}

type SessionRef = Pick<SessionSummaryWithPath, 'sessionId' | 'projectPath' | 'projectName' | 'repoName' | 'worktree' | 'filePath' | 'startedAt'>

const MAX_MESSAGE = 500

// filePath (main or subagent transcript) -> { mtimeMs, raw parsed errors with ids }
const errorCache = new Map<string, { mtimeMs: number; errors: SessionError[] }>()

function toErrorRecord(error: SessionError, session: SessionRef): ErrorRecord {
  const raw = typeof error.message === 'string' ? error.message : 'Unknown error'
  const message =
    raw.length > MAX_MESSAGE ? `${raw.slice(0, MAX_MESSAGE - 1)}…` : raw
  return {
    timestamp: error.timestamp,
    sessionId: session.sessionId,
    projectPath: session.projectPath,
    projectName: session.projectName,
    repoName: session.repoName,
    worktree: session.worktree,
    toolName: error.toolName,
    message,
    category: error.type === 'api_error' ? 'API Error' : classifyError(raw),
    retries: error.retries,
  }
}

/** Parsed errors of one file, mtime-cached. Missing file => []. */
async function fileErrors(filePath: string, live: Set<string>): Promise<SessionError[]> {
  const stat = await fs.promises.stat(filePath).catch(() => null)
  if (!stat) return []
  live.add(filePath)
  const cached = errorCache.get(filePath)
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.errors
  const errors = await parseSessionErrors(filePath)
  errorCache.set(filePath, { mtimeMs: stat.mtimeMs, errors })
  return errors
}

/**
 * Exported for tests. Sequential per file (no fd burst), mtime-cached.
 * Forked/resumed sessions copy earlier lines (and subagent files) with the same ids,
 * so each error is counted once by `toolUseId ?? uuid`, owned by the earliest session.
 */
export async function collectErrorRecords(sessions: SessionRef[]): Promise<ErrorRecord[]> {
  const all: ErrorRecord[] = []
  const seen = new Set<string>()
  const live = new Set<string>()
  const ordered = [...sessions].sort(
    (a, b) => a.startedAt.localeCompare(b.startedAt) || a.sessionId.localeCompare(b.sessionId),
  )

  for (const session of ordered) {
    const subagents = await discoverSubagentFiles(session.filePath.replace(/\.jsonl$/, ''))
    const files = [session.filePath, ...[...subagents.values()].sort()]
    for (const file of files) {
      for (const error of await fileErrors(file, live)) {
        // Tool errors: tool_use_id only (one user record can hold several results under one uuid).
        const key = error.type === 'tool_result' ? error.toolUseId : error.uuid
        if (key !== undefined) {
          if (seen.has(key)) continue
          seen.add(key)
        }
        all.push(toErrorRecord(error, session))
      }
    }
  }

  // Drop entries for files that disappeared from the scan.
  for (const key of errorCache.keys()) {
    if (!live.has(key)) errorCache.delete(key)
  }

  return all.sort((a, b) => b.timestamp.localeCompare(a.timestamp))
}

/** Keeps errors whose timestamp falls in [startMs, endMs]; null range keeps all. */
export function filterErrorsByRange(
  records: ErrorRecord[],
  range: ResolvedTimeRange | null,
): ErrorRecord[] {
  if (!range) return records
  return records.filter((r) => {
    const ms = Date.parse(r.timestamp)
    return ms >= range.startMs && ms <= range.endMs
  })
}

export const getErrorAnalytics = createServerFn({ method: 'GET' })
  .validator((input: unknown) => timeRangeSchema.parse(input ?? {}))
  .handler(async ({ data }): Promise<ErrorAnalyticsResult> => {
    const sessions = await scanAllSessionsWithPaths()
    // Dedup runs over all sessions first so ownership doesn't depend on the range.
    const errors = await collectErrorRecords(sessions)
    return { errors: filterErrorsByRange(errors, resolveTimeRange(data)) }
  })
