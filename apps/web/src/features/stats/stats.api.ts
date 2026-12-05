import { createServerFn } from '@tanstack/react-start'
import { computeStats, readStatsCacheFile } from '@/lib/parsers/stats-parser'
import { loadLedgerOrEmpty } from '@/lib/parsers/request-ledger'
import { aggregateAttribution, type AttributionUsage } from '@/lib/parsers/attribution-usage'
import { aggregateByMonth, type MonthlyUsage } from '@/lib/parsers/monthly-usage'
import { timeRangeSchema, resolveTimeRange, toLocalDay } from '@/lib/filters/time-range'
import type { RangedStats } from './stats-range'

export const getStats = createServerFn({ method: 'GET' })
  .validator((input: unknown) => timeRangeSchema.parse(input ?? {}))
  .handler(async ({ data }): Promise<RangedStats | null> => {
    const [base, ledger] = await Promise.all([readStatsCacheFile(), loadLedgerOrEmpty()])
    return computeStats(base, ledger, resolveTimeRange(data))
  })

export const getAttributionUsage = createServerFn({ method: 'GET' })
  .validator((input: unknown) => timeRangeSchema.parse(input ?? {}))
  .handler(async ({ data }): Promise<AttributionUsage> => {
    const ledger = await loadLedgerOrEmpty()
    return aggregateAttribution(ledger.requests, resolveTimeRange(data))
  })

/** Every calendar month, not clipped by the time range (a partial month vs a monthly price would mislead). */
export const getMonthlyUsage = createServerFn({ method: 'GET' }).handler(
  async (): Promise<{ currentMonth: string; months: MonthlyUsage[] }> => {
    const ledger = await loadLedgerOrEmpty()
    // Server local time, same as aggregateByMonth's buckets
    return { currentMonth: toLocalDay(Date.now()).slice(0, 7), months: aggregateByMonth(ledger.requests) }
  },
)
