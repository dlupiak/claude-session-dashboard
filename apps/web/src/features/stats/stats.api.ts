import { createServerFn } from '@tanstack/react-start'
import { computeStats, readStatsCacheFile } from '@/lib/parsers/stats-parser'
import { loadLedgerOrEmpty } from '@/lib/parsers/request-ledger'
import { timeRangeSchema, resolveTimeRange } from '@/lib/filters/time-range'
import type { RangedStats } from './stats-range'

export const getStats = createServerFn({ method: 'GET' })
  .validator((input: unknown) => timeRangeSchema.parse(input ?? {}))
  .handler(async ({ data }): Promise<RangedStats | null> => {
    const [base, ledger] = await Promise.all([readStatsCacheFile(), loadLedgerOrEmpty()])
    return computeStats(base, ledger, resolveTimeRange(data))
  })
