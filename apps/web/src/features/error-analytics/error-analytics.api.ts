import * as fs from 'node:fs'
import { createServerFn } from '@tanstack/react-start'
import { scanAllSessionsWithPaths } from '@/lib/scanner/session-scanner'
import type { SessionSummaryWithPath } from '@/lib/scanner/session-scanner'
import { parseSessionErrors } from '@/lib/parsers/error-parser'
import type { SessionError } from '@/lib/parsers/types'
import { classifyError } from './error-classifier'
import type { ErrorCategory } from './error-classifier'

export interface ErrorRecord {
  timestamp: string
  sessionId: string
  projectPath: string
  projectName: string
  toolName?: string
  /** At most 500 chars; ends with "…" when cut */
  message: string
  category: ErrorCategory
}

export interface ErrorAnalyticsResult {
  errors: ErrorRecord[]
}

type SessionRef = Pick<SessionSummaryWithPath, 'sessionId' | 'projectPath' | 'projectName' | 'filePath'>

const MAX_MESSAGE = 500

// filePath -> { mtimeMs, records }. ponytail: never evicts; fine for ~100s of files.
const errorCache = new Map<string, { mtimeMs: number; records: ErrorRecord[] }>()

function toErrorRecord(error: SessionError, session: SessionRef): ErrorRecord {
  const raw = typeof error.message === 'string' ? error.message : 'Unknown error'
  const message =
    raw.length > MAX_MESSAGE ? `${raw.slice(0, MAX_MESSAGE - 1)}…` : raw
  return {
    timestamp: error.timestamp,
    sessionId: session.sessionId,
    projectPath: session.projectPath,
    projectName: session.projectName,
    toolName: error.toolName,
    message,
    category: error.type === 'api_error' ? 'API Error' : classifyError(raw),
  }
}

/** Exported for tests. Sequential per file (no fd burst), mtime-cached. */
export async function collectErrorRecords(sessions: SessionRef[]): Promise<ErrorRecord[]> {
  let all: ErrorRecord[] = []

  for (const session of sessions) {
    const stat = await fs.promises.stat(session.filePath).catch(() => null)
    if (!stat) continue

    const cached = errorCache.get(session.filePath)
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      all = all.concat(cached.records)
      continue
    }

    const errors = await parseSessionErrors(session.filePath)
    const records = errors.map((e) => toErrorRecord(e, session))
    errorCache.set(session.filePath, { mtimeMs: stat.mtimeMs, records })
    all = all.concat(records)
  }

  // Drop entries for files that disappeared from the scan.
  const live = new Set(sessions.map((s) => s.filePath))
  for (const key of errorCache.keys()) {
    if (!live.has(key)) errorCache.delete(key)
  }

  return all.sort((a, b) => b.timestamp.localeCompare(a.timestamp))
}

export const getErrorAnalytics = createServerFn({ method: 'GET' }).handler(
  async (): Promise<ErrorAnalyticsResult> => {
    const sessions = await scanAllSessionsWithPaths()
    return { errors: await collectErrorRecords(sessions) }
  },
)
