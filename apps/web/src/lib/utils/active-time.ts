import type { ResolvedTimeRange } from '@/lib/filters/time-range'
import type { Ledger, LedgerEntryMessage, LedgerRequest } from '@/lib/parsers/request-ledger'

// ponytail: fixed 5-min idle cap is a heuristic — a think/read pause over 5 min is
// undercounted, up to 5 min of idling is counted. Make it configurable if users ask.
export const IDLE_GAP_CAP_MS = 5 * 60_000

export const ACTIVE_TIME_HINT = 'Active time: idle gaps over 5 min count as 5 min'

/** Sum of gaps between consecutive timestamps (sorted), each capped at capMs. Pure. */
export function activeDurationMs(timestampsMs: number[], capMs: number = IDLE_GAP_CAP_MS): number {
  const ts = timestampsMs.filter(Number.isFinite).sort((a, b) => a - b)
  let total = 0
  for (let i = 1; i < ts.length; i++) total += Math.min(ts[i] - ts[i - 1], capMs)
  return total
}

/**
 * Active time of a ledger session from its main-transcript messages and its requests
 * (incl. subagents, so subagent work while the main transcript waits counts).
 * Only timestamps inside the range are used when ranged; a gap crossing a range boundary
 * is dropped, not clipped. Pass owned records (groupOwnedBySession) to avoid fork double counts.
 */
export function sessionActiveMs(
  s: { messages: { ts: number }[]; requests: { timestamp: string }[] },
  range: ResolvedTimeRange | null,
): number {
  const ts = [...s.messages.map((m) => m.ts), ...s.requests.map((r) => Date.parse(r.timestamp))]
  return activeDurationMs(range ? ts.filter((t) => range.startMs <= t && t <= range.endMs) : ts)
}

export interface OwnedRecords {
  messages: LedgerEntryMessage[]
  requests: LedgerRequest[]
}

/** Deduped ledger messages/requests grouped by owner sessionId (copied fork/resume lines excluded). */
export function groupOwnedBySession(ledger: Ledger): Map<string, OwnedRecords> {
  const owned = new Map<string, OwnedRecords>()
  const get = (id: string) => {
    let o = owned.get(id)
    if (!o) owned.set(id, (o = { messages: [], requests: [] }))
    return o
  }
  for (const m of ledger.messages) get(m.sessionId).messages.push(m)
  for (const r of ledger.requests) get(r.sessionId).requests.push(r)
  return owned
}
