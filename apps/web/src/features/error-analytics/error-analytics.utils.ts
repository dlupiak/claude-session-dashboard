import { toLocalDay } from '@/lib/filters/time-range'
import { ERROR_CATEGORIES } from './error-classifier'
import type { ErrorCategory } from './error-classifier'

export interface ErrorAggregates {
  byCategory: Array<{ category: ErrorCategory; count: number }>
  byDay: Array<{ date: string; count: number }>
}

export function aggregateErrors(
  records: ReadonlyArray<{ timestamp: string; category: ErrorCategory }>,
): ErrorAggregates {
  const categoryCounts = new Map<ErrorCategory, number>()
  const dayCounts = new Map<string, number>()

  for (const r of records) {
    categoryCounts.set(r.category, (categoryCounts.get(r.category) ?? 0) + 1)
    const ms = Date.parse(r.timestamp)
    if (Number.isNaN(ms)) continue
    const day = toLocalDay(ms)
    dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1)
  }

  return {
    byCategory: ERROR_CATEGORIES.map((category) => ({ category, count: categoryCounts.get(category) ?? 0 })),
    byDay: [...dayCounts]
      .map(([date, count]) => ({ date, count }))
      .sort((a, b) => a.date.localeCompare(b.date)),
  }
}
