import { queryOptions, keepPreviousData } from '@tanstack/react-query'
import type { TimeRangeParams } from '@/lib/filters/time-range'
import { getErrorAnalytics } from './error-analytics.api'

export function errorAnalyticsQuery(timeRange: TimeRangeParams) {
  return queryOptions({
    queryKey: ['errors', 'analytics', timeRange],
    queryFn: () => getErrorAnalytics({ data: timeRange }),
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  })
}
