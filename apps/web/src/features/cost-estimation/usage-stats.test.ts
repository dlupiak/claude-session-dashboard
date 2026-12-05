import { describe, it, expect } from 'vitest'
import { sumCategoryTokens, cacheHitPercent } from './usage-stats'

describe('sumCategoryTokens', () => {
  it('splits cache write by TTL', () => {
    expect(
      sumCategoryTokens({
        a: { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 100, cacheCreationInputTokens: 50, cacheCreation1hInputTokens: 30 },
        b: { inputTokens: 5, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 10 },
      }),
    ).toEqual({ input: 15, output: 25, cacheRead: 100, cacheWrite5m: 30, cacheWrite1h: 30 })
  })
})

describe('cacheHitPercent', () => {
  it('returns cacheRead share of all input-side tokens as an integer percent', () => {
    expect(cacheHitPercent({ input: 15, output: 25, cacheRead: 100, cacheWrite5m: 30, cacheWrite1h: 30 })).toBe(57)
  })

  it('returns null when there are no input-side tokens', () => {
    expect(cacheHitPercent({ input: 0, output: 9, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 })).toBeNull()
  })
})
