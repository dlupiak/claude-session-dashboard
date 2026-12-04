import { createServerFn } from '@tanstack/react-start'
import {
  parseStats,
  emptyModelUsage,
  addModelUsage,
  updateHourCounts,
} from '@/lib/parsers/stats-parser'
import { scanAllSessions } from '@/lib/scanner/session-scanner'
import {
  timeRangeSchema,
  resolveTimeRange,
  isSessionInRange,
  isDayInRange,
} from '@/lib/filters/time-range'
import type { ResolvedTimeRange } from '@/lib/filters/time-range'
import type { ModelUsage, SessionSummary, StatsCache } from '@/lib/parsers/types'

export interface RangeCoverage {
  /** Distinct in-range dates present in dailyActivity ∪ dailyModelTokens */
  activeDays: number
  /** Of activeDays, dates present in dailyModelUsage */
  daysWithModelBreakdown: number
  /** Σ dailyModelTokens totals on in-range dates lacking dailyModelUsage */
  tokensWithoutBreakdown: number
}

export type RangedStats = StatsCache & { rangeCoverage?: RangeCoverage }

/**
 * Scope stats to a time range. Day-bucketed fields are filtered by date;
 * modelUsage is rebuilt only from in-range dailyModelUsage (days without a
 * per-type split are excluded, never estimated); session-derived fields use
 * in-range sessions. Pure: does not mutate input.
 */
export function filterStatsByRange(
  stats: StatsCache,
  range: ResolvedTimeRange,
  sessions: SessionSummary[],
): RangedStats {
  const inRange = <T extends { date: string }>(items: T[]) =>
    items.filter((d) => isDayInRange(d.date, range))

  const dailyActivity = inRange(stats.dailyActivity)
  const dailyModelTokens = inRange(stats.dailyModelTokens)
  const dailyModelUsage = inRange(stats.dailyModelUsage ?? [])

  const modelUsage: ModelUsage = {}
  for (const day of dailyModelUsage) {
    for (const [model, usage] of Object.entries(day.usageByModel)) {
      addModelUsage((modelUsage[model] ??= emptyModelUsage()), usage)
    }
  }

  const breakdownDays = new Set(dailyModelUsage.map((d) => d.date))
  const activeDays = new Set([...dailyActivity, ...dailyModelTokens].map((d) => d.date))
  const tokensWithoutBreakdown = dailyModelTokens
    .filter((d) => !breakdownDays.has(d.date))
    .reduce((sum, d) => sum + Object.values(d.tokensByModel).reduce((a, b) => a + b, 0), 0)

  const hourCounts: Record<string, number> = {}
  let longestSession: StatsCache['longestSession'] = {
    sessionId: '',
    duration: 0,
    messageCount: 0,
    timestamp: '',
  }
  for (const s of sessions) {
    if (!isSessionInRange(s, range)) continue
    updateHourCounts(hourCounts, s)
    if (s.durationMs > longestSession.duration) {
      longestSession = {
        sessionId: s.sessionId,
        duration: s.durationMs,
        messageCount: s.messageCount,
        timestamp: s.lastActiveAt,
      }
    }
  }

  return {
    version: stats.version,
    lastComputedDate: stats.lastComputedDate,
    firstSessionDate: stats.firstSessionDate,
    dailyActivity,
    dailyModelTokens,
    dailyModelUsage,
    modelUsage,
    totalSessions: dailyActivity.reduce((sum, d) => sum + d.sessionCount, 0),
    totalMessages: dailyActivity.reduce((sum, d) => sum + d.messageCount, 0),
    longestSession,
    hourCounts,
    rangeCoverage: {
      activeDays: activeDays.size,
      daysWithModelBreakdown: [...activeDays].filter((d) => breakdownDays.has(d)).length,
      tokensWithoutBreakdown,
    },
  }
}

export const getStats = createServerFn({ method: 'GET' })
  .validator((input: unknown) => timeRangeSchema.parse(input ?? {}))
  .handler(async ({ data }): Promise<RangedStats | null> => {
    const stats = await parseStats()
    const range = resolveTimeRange(data)
    // Unranged: return parseStats() output unchanged.
    if (!stats || !range) return stats
    return filterStatsByRange(stats, range, await scanAllSessions())
  })
