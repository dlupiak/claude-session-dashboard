import { createServerFn } from '@tanstack/react-start'
import { computeStats, readStatsCacheFile } from '@/lib/parsers/stats-parser'
import { loadLedgerOrEmpty } from '@/lib/parsers/request-ledger'
import { aggregateAttribution, type AttributionUsage } from '@/lib/parsers/attribution-usage'
import { timeRangeSchema, resolveTimeRange } from '@/lib/filters/time-range'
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
