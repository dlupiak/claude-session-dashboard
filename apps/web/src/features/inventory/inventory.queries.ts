import { queryOptions } from '@tanstack/react-query'
import { getGlobalInventory, getProjectInventory, getSessionInventory } from './inventory.api'

export function sessionInventoryQuery(sessionId: string, projectPath: string) {
  return queryOptions({
    queryKey: ['inventory', 'session', sessionId],
    queryFn: () => getSessionInventory({ data: { sessionId, projectPath } }),
    staleTime: 30_000,
  })
}

export function projectInventoryQuery(projectPath: string, n: number) {
  return queryOptions({
    queryKey: ['inventory', 'project', projectPath, n],
    queryFn: () => getProjectInventory({ data: { projectPath, n } }),
    staleTime: 30_000,
  })
}

export const globalInventoryQuery = queryOptions({
  queryKey: ['inventory', 'global'],
  queryFn: () => getGlobalInventory(),
  staleTime: 60_000,
})
