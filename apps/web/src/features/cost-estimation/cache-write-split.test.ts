import { describe, it, expect } from 'vitest'
import type { TokenUsage } from '@/lib/parsers/types'
import { DEFAULT_SETTINGS } from '@/features/settings/settings.types'
import { calculateSessionCost, getMergedPricing } from './cost-calculator'
import { splitCacheWriteCost } from './cache-write-split'

const pricing = getMergedPricing(DEFAULT_SETTINGS)
const OPUS = 'claude-opus-5-5'
const FABLE = 'claude-fable-5-2'

function usage(cacheWrite: number, oneHour?: number): TokenUsage {
  return {
    inputTokens: 1_000,
    outputTokens: 1_000,
    cacheReadInputTokens: 1_000,
    cacheCreationInputTokens: cacheWrite,
    ...(oneHour !== undefined && { cacheCreation1hInputTokens: oneHour }),
  }
}

function split(tokens: Record<string, TokenUsage>) {
  const total = calculateSessionCost(tokens, pricing).byCategory.cacheWrite
  return { total, ...splitCacheWriteCost(tokens, pricing, total) }
}

describe('splitCacheWriteCost', () => {
  it('puts everything in fiveMinute when there are no 1h writes', () => {
    const { total, fiveMinute, oneHour } = split({ [OPUS]: usage(2_000_000) })
    expect(total).toBeGreaterThan(0)
    expect(oneHour).toBe(0)
    expect(fiveMinute).toBeCloseTo(total, 10)
  })

  it('treats an explicit zero 1h count like an absent one', () => {
    const { fiveMinute, oneHour, total } = split({ [OPUS]: usage(2_000_000, 0) })
    expect(oneHour).toBe(0)
    expect(fiveMinute).toBeCloseTo(total, 10)
  })

  it('leaves fiveMinute at ~0 when all writes are 1h', () => {
    const { total, fiveMinute, oneHour } = split({ [OPUS]: usage(1_000_000, 1_000_000) })
    expect(fiveMinute).toBeCloseTo(0, 10)
    expect(oneHour).toBeCloseTo(total, 10)
    expect(oneHour).toBeCloseTo(2 * pricing[OPUS].inputPerMTok, 10)
  })

  it('sums to the total and prices 1h at 2x input across mixed models', () => {
    const tokens = {
      [OPUS]: usage(3_000_000, 1_000_000),
      [FABLE]: usage(2_000_000, 500_000),
    }
    const { total, fiveMinute, oneHour } = split(tokens)
    const expectedOneHour =
      (1_000_000 / 1e6) * 2 * pricing[OPUS].inputPerMTok +
      (500_000 / 1e6) * 2 * pricing[FABLE].inputPerMTok
    expect(oneHour).toBeCloseTo(expectedOneHour, 10)
    expect(fiveMinute + oneHour).toBeCloseTo(total, 10)
    expect(fiveMinute).toBeGreaterThan(0)
  })
})
