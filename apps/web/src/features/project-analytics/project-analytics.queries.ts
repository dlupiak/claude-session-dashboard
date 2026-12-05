import { queryOptions, keepPreviousData } from '@tanstack/react-query'
import type { TimeRangeParams } from '@/lib/filters/time-range'
import { getProjectAnalytics } from './project-analytics.api'

export function projectAnalyticsQuery(timeRange: TimeRangeParams) {
  return queryOptions({
    queryKey: ['projects', 'analytics', timeRange],
    queryFn: () => getProjectAnalytics({ data: timeRange }),
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
  })
}
