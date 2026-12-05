import { describe, it, expect } from 'vitest'
import { errorAnalyticsQuery } from './error-analytics.queries'

describe('errorAnalyticsQuery', () => {
  it('includes the time range in the query key', () => {
    const range = { range: '7d' as const }
    expect(errorAnalyticsQuery(range).queryKey).toContainEqual(range)
  })

  it('gives different keys for different ranges', () => {
    expect(errorAnalyticsQuery({ range: '7d' }).queryKey).not.toEqual(
      errorAnalyticsQuery({ range: '30d' }).queryKey,
    )
    expect(errorAnalyticsQuery({ from: '2026-01-01', to: '2026-01-02' }).queryKey).not.toEqual(
      errorAnalyticsQuery({ from: '2026-01-01', to: '2026-01-03' }).queryKey,
    )
  })
})
