import type { RequestRecord, RequestUsage } from '@/lib/parsers/types'
import type { LedgerMessage, LedgerSession } from '@/lib/parsers/request-ledger'

/** Local-time ISO string (month is 1-based). */
export function local(y: number, mo: number, d: number, h = 0, min = 0): string {
  return new Date(y, mo - 1, d, h, min).toISOString()
}

export function usage(input: number, output: number, extra: Partial<RequestUsage> = {}): RequestUsage {
  return {
    inputTokens: input,
    outputTokens: output,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheCreation5mInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    webSearchRequests: 0,
    webFetchRequests: 0,
    ...extra,
  }
}

export function req(
  requestId: string,
  timestamp: string,
  input: number,
  output: number,
  overrides: Partial<RequestRecord> = {},
): RequestRecord {
  return {
    requestId,
    timestamp,
    model: 'opus',
    source: 'main',
    usage: usage(input, output),
    ...overrides,
  }
}

export function msg(uuid: string, iso: string, toolCalls = 0): LedgerMessage {
  return { uuid, ts: Date.parse(iso), toolCalls }
}

export function ledgerSession(
  sessionId: string,
  startedAt: string,
  lastActiveAt: string,
  overrides: Partial<LedgerSession> = {},
): LedgerSession {
  const projectPath = overrides.projectPath ?? '/p'
  const projectName = overrides.projectName ?? 'p'
  return {
    sessionId,
    projectPath,
    projectName,
    // a plain checkout unless overridden: repo = project
    repoPath: projectPath,
    repoName: projectName,
    worktree: null,
    startedAt,
    lastActiveAt,
    isActive: false,
    requests: [],
    messages: [],
    ...overrides,
  }
}
