import type { StatsCache } from '@/lib/parsers/types'

export interface DateSpan {
  from: string
  to: string
}

export interface DataCoverage {
  /** Days that come only from Claude Code's stats-cache.json (<= lastComputedDate) */
  statsCache: DateSpan | null
  /** Days booked from session transcripts (> lastComputedDate) */
  transcripts: DateSpan | null
  /** Days with no data between the two segments */
  gap: DateSpan | null
  lastComputedDate: string
}

/** Shift a YYYY-MM-DD date by whole days in UTC (time-zone independent). */
function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

function span(dates: string[]): DateSpan | null {
  return dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null
}

/** Returns null when stats contain no dated entries. Dates are YYYY-MM-DD. */
export function computeDataCoverage(stats: StatsCache): DataCoverage | null {
  const cacheEnd = stats.lastComputedDate.split('T')[0]
  const dates = [
    ...new Set([...stats.dailyActivity, ...stats.dailyModelTokens].map((d) => d.date)),
  ].sort()
  if (dates.length === 0) return null

  // Claude Code's stats-cache.json has no per-type daily split, and transcripts
  // are merged only for days after lastComputedDate. A split on or before the
  // cutoff means the stats were computed from transcripts (no stats-cache.json).
  const fromTranscriptsOnly = (stats.dailyModelUsage ?? []).some((d) => d.date <= cacheEnd)
  const statsCache = fromTranscriptsOnly ? null : span(dates.filter((d) => d <= cacheEnd))
  const transcripts = span(dates.filter((d) => d > cacheEnd))
  let gap: DateSpan | null = null
  if (statsCache && transcripts) {
    const from = addDays(cacheEnd, 1)
    const to = addDays(transcripts.from, -1)
    if (from <= to) gap = { from, to }
  }
  return { statsCache, transcripts, gap, lastComputedDate: cacheEnd }
}
