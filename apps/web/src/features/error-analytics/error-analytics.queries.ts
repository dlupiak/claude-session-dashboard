import { queryOptions } from '@tanstack/react-query'
import { getErrorAnalytics } from './error-analytics.api'

export const errorAnalyticsQuery = queryOptions({
  queryKey: ['errors', 'analytics'],
  queryFn: () => getErrorAnalytics(),
  refetchInterval: 60_000,
})
