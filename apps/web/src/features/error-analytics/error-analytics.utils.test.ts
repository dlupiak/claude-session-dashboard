import { describe, it, expect } from 'vitest'
import { aggregateErrors } from './error-analytics.utils'
import { ERROR_CATEGORIES } from './error-classifier'
import type { ErrorCategory } from './error-classifier'

function rec(timestamp: string, category: ErrorCategory) {
  return { timestamp, category }
}

describe('aggregateErrors', () => {
  it('counts every category in fixed order, zeros included', () => {
    const { byCategory } = aggregateErrors([
      rec('2026-01-01T10:00:00Z', 'Timeout'),
      rec('2026-01-01T11:00:00Z', 'Timeout'),
      rec('2026-01-02T10:00:00Z', 'Other'),
    ])
    expect(byCategory.map((c) => c.category)).toEqual([...ERROR_CATEGORIES])
    expect(byCategory.find((c) => c.category === 'Timeout')?.count).toBe(2)
    expect(byCategory.find((c) => c.category === 'Other')?.count).toBe(1)
    expect(byCategory.find((c) => c.category === 'Rejected')?.count).toBe(0)
  })

  it('groups by UTC date, sorted ascending', () => {
    const { byDay } = aggregateErrors([
      rec('2026-01-03T23:59:00Z', 'Other'),
      rec('2026-01-01T10:00:00Z', 'Other'),
      rec('2026-01-03T00:00:00Z', 'Timeout'),
    ])
    expect(byDay).toEqual([
      { date: '2026-01-01', count: 1 },
      { date: '2026-01-03', count: 2 },
    ])
  })

  it('returns zeroed categories and no days for empty input', () => {
    const { byCategory, byDay } = aggregateErrors([])
    expect(byCategory).toHaveLength(ERROR_CATEGORIES.length)
    expect(byCategory.every((c) => c.count === 0)).toBe(true)
    expect(byDay).toEqual([])
  })
  it('skips records whose timestamp is not a date in byDay', () => {
    const { byDay, byCategory } = aggregateErrors([
      rec('', 'Other'),
      rec('garbage', 'Other'),
      rec('2026-01-01T10:00:00Z', 'Other'),
    ])
    expect(byDay).toEqual([{ date: '2026-01-01', count: 1 }])
    expect(byCategory.find((c) => c.category === 'Other')?.count).toBe(3)
  })
})
