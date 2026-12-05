import type { RequestRecord } from '@/lib/parsers/types'

/** Request count per effort level, most frequent first; requests without effort are skipped. */
export function countByEffort(requests: RequestRecord[]): Array<{ effort: string; count: number }> {
  const counts = new Map<string, number>()
  for (const r of requests) {
    if (r.effort) counts.set(r.effort, (counts.get(r.effort) ?? 0) + 1)
  }
  return [...counts].map(([effort, count]) => ({ effort, count })).sort((a, b) => b.count - a.count)
}
