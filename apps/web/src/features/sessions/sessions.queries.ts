import { queryOptions, keepPreviousData } from '@tanstack/react-query'
import type { TimeRangePreset } from '@/lib/filters/time-range'
import { getSessionList, getActiveSessionList, getPaginatedSessions } from './sessions.api'

export const sessionListQuery = queryOptions({
  queryKey: ['sessions', 'list'],
  queryFn: () => getSessionList(),
  refetchInterval: 30_000,
})

export const activeSessionsQuery = queryOptions({
  queryKey: ['sessions', 'active'],
  queryFn: () => getActiveSessionList(),
  refetchInterval: 3_000,
})

interface PaginatedSessionParams {
  page: number
  pageSize: number
  search: string
  status: 'all' | 'active' | 'completed'
  project: string
  sort: 'lastActive' | 'started' | 'duration' | 'messages'
  sortDir: 'asc' | 'desc'
  range?: TimeRangePreset
  from?: string
  to?: string
  hideEmpty: boolean
}

export function paginatedSessionListQuery(params: PaginatedSessionParams) {
  return queryOptions({
    queryKey: ['sessions', 'paginated', params],
    queryFn: () => getPaginatedSessions({ data: params }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  })
}
