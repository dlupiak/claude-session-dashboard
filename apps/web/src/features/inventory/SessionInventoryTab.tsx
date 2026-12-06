import { useQuery } from '@tanstack/react-query'
import { sessionInventoryQuery } from './inventory.queries'
import { InventoryPanel } from './InventoryPanel'

export function SessionInventoryTab({ sessionId, projectPath }: { sessionId: string; projectPath: string }) {
  const { data, isLoading, error } = useQuery(sessionInventoryQuery(sessionId, projectPath))
  if (isLoading) return <div className="h-64 animate-pulse rounded-xl bg-gray-900/50" />
  if (error || !data) return <p className="text-sm text-red-400">Failed to load inventory: {error?.message ?? 'no data'}</p>
  return <InventoryPanel data={data} />
}
