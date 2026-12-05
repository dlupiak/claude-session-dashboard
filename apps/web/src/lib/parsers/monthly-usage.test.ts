import { describe, it, expect } from 'vitest'
import { aggregateByMonth, lastMonths } from './monthly-usage'
import { local, req } from '@/test/ledger-fixtures'

describe('aggregateByMonth', () => {
  it('buckets by local calendar month across a month boundary', () => {
    const result = aggregateByMonth([
      req('a', local(2026, 1, 31, 23, 59), 10, 1),
      req('b', local(2026, 2, 1, 0, 0), 20, 2),
      req('c', local(2026, 2, 28, 12), 30, 3),
    ])
    expect(result.map((m) => [m.month, m.requests])).toEqual([
      ['2026-02', 2],
      ['2026-01', 1],
    ])
  })

  it('sorts newest first across years', () => {
    const result = aggregateByMonth([
      req('a', local(2025, 12, 5), 1, 1),
      req('b', local(2026, 3, 5), 1, 1),
      req('c', local(2026, 1, 5), 1, 1),
    ])
    expect(result.map((m) => m.month)).toEqual(['2026-03', '2026-01', '2025-12'])
  })

  it('sums tokens and tokensByModel per month', () => {
    const [m] = aggregateByMonth([
      req('a', local(2026, 4, 1), 100, 10),
      req('b', local(2026, 4, 2), 50, 5, { model: 'haiku' }),
      req('c', local(2026, 4, 3), 1, 1),
    ])
    expect(m.tokens).toMatchObject({ inputTokens: 151, outputTokens: 16 })
    expect(m.tokensByModel.opus).toMatchObject({ inputTokens: 101, outputTokens: 11 })
    expect(m.tokensByModel.haiku).toMatchObject({ inputTokens: 50, outputTokens: 5 })
  })

  it('skips requests without a parsable timestamp', () => {
    expect(aggregateByMonth([req('a', '', 1, 1)])).toEqual([])
  })
})

describe('lastMonths', () => {
  it('lists n calendar months ending at the given month, newest first, across a year boundary', () => {
    expect(lastMonths('2026-02', 4)).toEqual(['2026-02', '2026-01', '2025-12', '2025-11'])
  })
})
