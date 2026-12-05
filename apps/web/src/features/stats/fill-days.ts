import { eachDayOfInterval, format, parseISO } from 'date-fns'

/**
 * One entry per calendar day from the earliest to the latest date (local time).
 * Days missing from `data` are filled with `empty(date)`. Input need not be sorted.
 * If a date appears more than once, the last entry wins.
 */
export function fillMissingDays<T extends { date: string }>(
  data: T[],
  empty: (date: string) => T,
): T[] {
  if (data.length === 0) return []
  const byDate = new Map(data.map((d) => [d.date, d]))
  const dates = [...byDate.keys()].sort()
  return eachDayOfInterval({
    start: parseISO(dates[0]),
    end: parseISO(dates[dates.length - 1]),
  }).map((day) => {
    const date = format(day, 'yyyy-MM-dd')
    return byDate.get(date) ?? empty(date)
  })
}
