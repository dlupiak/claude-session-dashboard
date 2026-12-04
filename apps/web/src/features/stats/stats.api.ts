import { createServerFn } from '@tanstack/react-start'
import { parseStats } from '@/lib/parsers/stats-parser'
import { scanAllSessions } from '@/lib/scanner/session-scanner'
import { timeRangeSchema, resolveTimeRange } from '@/lib/filters/time-range'
import { filterStatsByRange } from './stats-range'
import type { RangedStats } from './stats-range'

export const getStats = createServerFn({ method: 'GET' })
  .validator((input: unknown) => timeRangeSchema.parse(input ?? {}))
  .handler(async ({ data }): Promise<RangedStats | null> => {
    const stats = await parseStats()
    const range = resolveTimeRange(data)
    // Unranged: return parseStats() output unchanged.
    if (!stats || !range) return stats
    return filterStatsByRange(stats, range, await scanAllSessions())
  })
