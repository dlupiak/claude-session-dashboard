import { toLocalDay } from '@/lib/filters/time-range'
import { sumRequestTokens, sumRequestTokensByModel } from './session-parser'
import type { RequestRecord, TokenUsage } from './types'

export interface MonthlyUsage {
  /** Local calendar month, YYYY-MM */
  month: string
  requests: number
  tokens: TokenUsage
  tokensByModel: Record<string, TokenUsage>
}

/** Requests grouped by local calendar month of their timestamp, newest first. */
export function aggregateByMonth(requests: RequestRecord[]): MonthlyUsage[] {
  const byMonth = new Map<string, RequestRecord[]>()
  for (const r of requests) {
    const ts = Date.parse(r.timestamp)
    if (Number.isNaN(ts)) continue
    const month = toLocalDay(ts).slice(0, 7)
    let list = byMonth.get(month)
    if (!list) byMonth.set(month, (list = []))
    list.push(r)
  }
  return [...byMonth]
    .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
    .map(([month, records]) => ({
      month,
      requests: records.length,
      tokens: sumRequestTokens(records),
      tokensByModel: sumRequestTokensByModel(records),
    }))
}

/** n calendar months (YYYY-MM) ending at `month`, newest first. */
export function lastMonths(month: string, n: number): string[] {
  const [y, m] = month.split('-').map(Number)
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(y, m - 1 - i, 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  })
}
