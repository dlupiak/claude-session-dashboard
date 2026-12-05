import { describe, it, expect } from 'vitest'
import { buildModelBreakdown, computeCacheEfficiency, computeTokenTotals } from './model-breakdown'
import type { ModelUsage, StatsCache } from '@/lib/parsers/types'

function stats(modelUsage: ModelUsage): StatsCache {
  return {
    version: 1,
    lastComputedDate: '2026-12-01',
    dailyActivity: [],
    dailyModelTokens: [],
    modelUsage,
    totalSessions: 0,
    totalMessages: 0,
    longestSession: { sessionId: '', duration: 0, messageCount: 0, timestamp: '' },
    firstSessionDate: '2026-01-01',
    hourCounts: {},
  }
}

function usage(input: number, output: number, read: number, write: number, apiCalls?: number) {
  return {
    inputTokens: input,
    outputTokens: output,
    cacheReadInputTokens: read,
    cacheCreationInputTokens: write,
    ...(apiCalls !== undefined ? { apiCalls } : {}),
  }
}

describe('buildModelBreakdown', () => {
  it('merges dated and undated ids into one labeled row with summed fields', () => {
    const rows = buildModelBreakdown(
      stats({
        'claude-opus-4-5-20251101': usage(1, 2, 3, 4, 5),
        'claude-opus-4-5': usage(10, 20, 30, 40, 50),
      }),
    )
    expect(rows).toEqual([
      {
        modelId: 'claude-opus-4-5',
        label: 'Claude Opus 4.5',
        inputTokens: 11,
        outputTokens: 22,
        cacheReadInputTokens: 33,
        cacheCreationInputTokens: 44,
        apiCalls: 55,
      },
    ])
  })

  it('labels claude-opus-5-5 as Claude Opus 5.5', () => {
    const [row] = buildModelBreakdown(stats({ 'claude-opus-5-5': usage(1, 1, 1, 1, 1) }))
    expect(row.label).toBe('Claude Opus 5.5')
  })

  it('keeps the raw id as label for unknown models', () => {
    const [row] = buildModelBreakdown(stats({ 'gpt-x': usage(1, 1, 1, 1, 1) }))
    expect(row.label).toBe('gpt-x')
  })

  it('gives null apiCalls when missing or when a group mixes known and unknown', () => {
    const rows = buildModelBreakdown(
      stats({
        'claude-opus-5-5': usage(1, 2, 0, 0),
        'claude-opus-4-5-20251101': usage(1, 1, 0, 0, 3),
        'claude-opus-4-5': usage(1, 1, 0, 0),
      }),
    )
    expect(rows.map((r) => r.apiCalls)).toEqual([null, null])
  })

  it('excludes <synthetic>', () => {
    const rows = buildModelBreakdown(
      stats({ '<synthetic>': usage(1, 1, 1, 1), 'claude-opus-5-5': usage(1, 1, 1, 1) }),
    )
    expect(rows.map((r) => r.modelId)).toEqual(['claude-opus-5-5'])
  })

  it('sorts rows by output tokens descending', () => {
    const rows = buildModelBreakdown(
      stats({
        'claude-haiku-4-5': usage(0, 5, 0, 0),
        'claude-opus-5-5': usage(0, 50, 0, 0),
        'claude-sonnet-4-5': usage(0, 20, 0, 0),
      }),
    )
    expect(rows.map((r) => r.modelId)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-4-5',
      'claude-haiku-4-5',
    ])
  })

  it('returns [] for empty modelUsage', () => {
    expect(buildModelBreakdown(stats({}))).toEqual([])
  })
})

describe('computeCacheEfficiency', () => {
  it('computes hit ratio as read / (read + input + write) across models', () => {
    const result = computeCacheEfficiency(
      stats({ a: usage(60, 0, 200, 70), b: usage(40, 0, 100, 30) }),
    )
    expect(result).toEqual({ cacheReadTokens: 300, cacheWriteTokens: 100, hitRatio: 0.6 })
  })

  it('returns null ratio (not NaN) when read, input and write are all 0', () => {
    const result = computeCacheEfficiency(stats({ a: usage(0, 10, 0, 0) }))
    expect(result.hitRatio).toBeNull()
  })

  it('returns all zeros and null ratio for empty modelUsage', () => {
    expect(computeCacheEfficiency(stats({}))).toEqual({
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      hitRatio: null,
    })
  })
})

describe('computeTokenTotals', () => {
  it('all-time: sums modelUsage input+output; includingCache adds read+write', () => {
    const result = computeTokenTotals(
      stats({ a: usage(1, 2, 30, 40), b: usage(10, 20, 300, 400) }),
    )
    expect(result).toEqual({ inputOutput: 33, includingCache: 33 + 330 + 440 })
  })

  it('ranged: uses dailyModelTokens for inputOutput and adds modelUsage cache', () => {
    const result = computeTokenTotals({
      ...stats({ a: usage(1, 2, 30, 40) }),
      dailyModelTokens: [
        { date: '2026-11-01', tokensByModel: { a: 100, b: 50 } },
        { date: '2026-11-02', tokensByModel: { a: 3 } },
      ],
      rangeCoverage: { activeDays: 2, daysWithModelBreakdown: 1, tokensWithoutBreakdown: 150 },
    })
    expect(result).toEqual({ inputOutput: 153, includingCache: 153 + 70 })
  })
})
