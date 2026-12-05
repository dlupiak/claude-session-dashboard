import { queryOptions, keepPreviousData } from '@tanstack/react-query'
import type { TimeRangeParams } from '@/lib/filters/time-range'
import { getAttributionUsage, getMonthlyUsage, getStats } from './stats.api'

export function statsQuery(timeRange: TimeRangeParams) {
  return queryOptions({
    queryKey: ['stats', timeRange],
    queryFn: () => getStats({ data: timeRange }),
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  })
}

export function attributionUsageQuery(timeRange: TimeRangeParams) {
  return queryOptions({
    queryKey: ['stats', 'attribution', timeRange],
    queryFn: () => getAttributionUsage({ data: timeRange }),
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  })
}

export function monthlyUsageQuery() {
  return queryOptions({
    queryKey: ['stats', 'monthly'],
    queryFn: () => getMonthlyUsage(),
    refetchInterval: 60_000,
  })
}
