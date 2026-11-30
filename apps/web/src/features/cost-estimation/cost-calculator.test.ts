import { describe, it, expect } from 'vitest'
import { calculateSessionCost, getMergedPricing, resolvePricing } from './cost-calculator'
import { DEFAULT_PRICING, DEFAULT_SETTINGS } from '@/features/settings/settings.types'
import type { TokenUsage } from '@/lib/parsers/types'
import type { Settings } from '@/features/settings/settings.types'

describe('calculateSessionCost', () => {
  it('calculates cost for single model with known pricing', () => {
    const tokensByModel: Record<string, TokenUsage> = {
      'claude-sonnet-4': {
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    }

    const pricingTable = getMergedPricing(DEFAULT_SETTINGS)
    const result = calculateSessionCost(tokensByModel, pricingTable)

    // claude-sonnet-4: input $3/MTok, output $15/MTok
    // 1M input = $3, 0.5M output = $7.50, total = $10.50
    expect(result.totalUSD).toBe(10.5)
    expect(result.byCategory.input).toBe(3.0)
    expect(result.byCategory.output).toBe(7.5)
    expect(result.byCategory.cacheRead).toBe(0)
    expect(result.byCategory.cacheWrite).toBe(0)

    expect(result.byModel['claude-sonnet-4']).toEqual({
      modelId: 'claude-sonnet-4',
      displayName: 'Claude Sonnet 4',
      inputCost: 3.0,
      outputCost: 7.5,
      cacheReadCost: 0,
      cacheWriteCost: 0,
      totalCost: 10.5,
      tokens: tokensByModel['claude-sonnet-4'],
    })
  })

  it('calculates cost for multiple models', () => {
    const tokensByModel: Record<string, TokenUsage> = {
      'claude-sonnet-4': {
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
      'claude-opus-4-6': {
        inputTokens: 500_000,
        outputTokens: 200_000,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    }

    const pricingTable = getMergedPricing(DEFAULT_SETTINGS)
    const result = calculateSessionCost(tokensByModel, pricingTable)

    // sonnet-4: 1M input ($3) + 0.5M output ($7.50) = $10.50
    // opus-4-6: 0.5M input ($2.50) + 0.2M output ($5.00) = $7.50
    // total: $18.00
    expect(result.totalUSD).toBe(18.0)
    expect(result.byCategory.input).toBe(5.5)
    expect(result.byCategory.output).toBe(12.5)

    expect(Object.keys(result.byModel)).toHaveLength(2)
    expect(result.byModel['claude-sonnet-4']).toBeDefined()
    expect(result.byModel['claude-opus-4-6']).toBeDefined()
  })

  it('handles zero tokens (empty tokensByModel)', () => {
    const tokensByModel: Record<string, TokenUsage> = {}
    const pricingTable = getMergedPricing(DEFAULT_SETTINGS)
    const result = calculateSessionCost(tokensByModel, pricingTable)

    expect(result.totalUSD).toBe(0)
    expect(result.byCategory.input).toBe(0)
    expect(result.byCategory.output).toBe(0)
    expect(result.byCategory.cacheRead).toBe(0)
    expect(result.byCategory.cacheWrite).toBe(0)
    expect(Object.keys(result.byModel)).toHaveLength(0)
  })

  it('falls back to sonnet-5-5 for unknown model', () => {
    const tokensByModel: Record<string, TokenUsage> = {
      'claude-unknown-xyz': {
        inputTokens: 1_000_000,
        outputTokens: 0,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    }

    const pricingTable = getMergedPricing(DEFAULT_SETTINGS)
    const result = calculateSessionCost(tokensByModel, pricingTable)

    // Falls back to claude-sonnet-5-5 pricing: $2/MTok input
    expect(result.totalUSD).toBe(2.0)
    expect(result.byModel['claude-unknown-xyz']).toEqual({
      modelId: 'claude-unknown-xyz',
      displayName: 'Claude Sonnet 5.5', // uses fallback display name
      inputCost: 2.0,
      outputCost: 0,
      cacheReadCost: 0,
      cacheWriteCost: 0,
      totalCost: 2.0,
      tokens: tokensByModel['claude-unknown-xyz'],
    })
  })

  it('skips <synthetic> model entirely', () => {
    const result = calculateSessionCost(
      {
        '<synthetic>': {
          inputTokens: 1_000_000,
          outputTokens: 0,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      },
      getMergedPricing(DEFAULT_SETTINGS),
    )
    expect(result.totalUSD).toBe(0)
    expect(Object.keys(result.byModel)).toHaveLength(0)
  })

  it('prices claude-opus-5-5 with [1m] suffix at Opus 5.5 rates', () => {
    const tokensByModel: Record<string, TokenUsage> = {
      'claude-opus-5-5[1m]': {
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cacheReadInputTokens: 1_000_000,
        cacheCreationInputTokens: 1_000_000,
      },
    }
    const result = calculateSessionCost(tokensByModel, getMergedPricing(DEFAULT_SETTINGS))
    // 4 + 20 + 0.20 + 5
    expect(result.totalUSD).toBeCloseTo(29.2, 10)
    expect(result.byModel['claude-opus-5-5'].displayName).toBe('Claude Opus 5.5')
  })

  describe('1h cache writes (2x base input)', () => {
    const pricing = getMergedPricing(DEFAULT_SETTINGS)
    const opus = (cacheCreationInputTokens: number, cacheCreation1hInputTokens?: number) => ({
      'claude-opus-5-5': {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens,
        ...(cacheCreation1hInputTokens !== undefined ? { cacheCreation1hInputTokens } : {}),
      },
    })

    it('prices 1M 1h-cache tokens on claude-opus-5-5 at $8', () => {
      expect(calculateSessionCost(opus(1_000_000, 1_000_000), pricing).byCategory.cacheWrite).toBeCloseTo(8, 10)
    })

    it('prices 1M 5m-cache tokens on claude-opus-5-5 at $5', () => {
      expect(calculateSessionCost(opus(1_000_000, 0), pricing).byCategory.cacheWrite).toBeCloseTo(5, 10)
    })

    it('prices a mixed 5m/1h split', () => {
      // 0.5M * $5 + 0.5M * $8
      const result = calculateSessionCost(opus(1_000_000, 500_000), pricing)
      expect(result.byCategory.cacheWrite).toBeCloseTo(6.5, 10)
      expect(result.totalUSD).toBeCloseTo(6.5, 10)
    })

    it('treats legacy usage without the 1h field as 5m', () => {
      expect(calculateSessionCost(opus(1_000_000), pricing).byCategory.cacheWrite).toBeCloseTo(5, 10)
    })

    it('derives the 1h rate from overridden input price', () => {
      const overridden = getMergedPricing({
        ...DEFAULT_SETTINGS,
        pricingOverrides: {
          'claude-opus-5-5': { inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 1, cacheWritePerMTok: 12.5 },
        },
      })
      expect(calculateSessionCost(opus(1_000_000, 1_000_000), overridden).byCategory.cacheWrite).toBeCloseTo(20, 10)
    })

    it('accumulates the 1h field when merging raw IDs into one model', () => {
      const result = calculateSessionCost(
        {
          ...opus(1_000, 400),
          'claude-opus-5-5-20261101': {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 1_000,
            cacheCreation1hInputTokens: 300,
          },
        },
        pricing,
      )
      expect(result.byModel['claude-opus-5-5'].tokens.cacheCreation1hInputTokens).toBe(700)
    })
  })

  it('normalizes model IDs with date suffixes', () => {
    const tokensByModel: Record<string, TokenUsage> = {
      'claude-sonnet-4-20250514': {
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    }

    const pricingTable = getMergedPricing(DEFAULT_SETTINGS)
    const result = calculateSessionCost(tokensByModel, pricingTable)

    // Should normalize to claude-sonnet-4 and match pricing
    expect(result.totalUSD).toBe(10.5)
    expect(result.byModel['claude-sonnet-4']).toBeDefined()
    expect(result.byModel['claude-sonnet-4-20250514']).toBeUndefined()
  })

  it('accumulates tokens for same normalized model from different raw IDs', () => {
    const tokensByModel: Record<string, TokenUsage> = {
      'claude-sonnet-4-20250514': {
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
      'claude-sonnet-4-20250601': {
        inputTokens: 500_000,
        outputTokens: 250_000,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    }

    const pricingTable = getMergedPricing(DEFAULT_SETTINGS)
    const result = calculateSessionCost(tokensByModel, pricingTable)

    // Both normalize to claude-sonnet-4 and should accumulate
    // 1.5M input ($4.50) + 0.75M output ($11.25) = $15.75
    expect(result.totalUSD).toBe(15.75)
    expect(result.byModel['claude-sonnet-4']).toEqual({
      modelId: 'claude-sonnet-4',
      displayName: 'Claude Sonnet 4',
      inputCost: 4.5,
      outputCost: 11.25,
      cacheReadCost: 0,
      cacheWriteCost: 0,
      totalCost: 15.75,
      tokens: {
        inputTokens: 1_500_000,
        outputTokens: 750_000,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    })
  })

  it('calculates cache read and cache write costs', () => {
    const tokensByModel: Record<string, TokenUsage> = {
      'claude-sonnet-4': {
        inputTokens: 1_000_000,
        outputTokens: 0,
        cacheReadInputTokens: 2_000_000,
        cacheCreationInputTokens: 500_000,
      },
    }

    const pricingTable = getMergedPricing(DEFAULT_SETTINGS)
    const result = calculateSessionCost(tokensByModel, pricingTable)

    // claude-sonnet-4: input $3/MTok, cacheRead $0.3/MTok, cacheWrite $3.75/MTok
    // 1M input ($3) + 2M cacheRead ($0.60) + 0.5M cacheWrite ($1.875) = $5.475
    expect(result.totalUSD).toBe(5.475)
    expect(result.byCategory.input).toBe(3.0)
    expect(result.byCategory.output).toBe(0)
    expect(result.byCategory.cacheRead).toBe(0.6)
    expect(result.byCategory.cacheWrite).toBe(1.875)
  })
})

describe('getMergedPricing', () => {
  it('returns default pricing when no overrides', () => {
    const settings: Settings = DEFAULT_SETTINGS
    const result = getMergedPricing(settings)

    expect(Object.keys(result).length).toBe(DEFAULT_PRICING.length)
    expect(result['claude-sonnet-4']).toEqual({
      modelId: 'claude-sonnet-4',
      displayName: 'Claude Sonnet 4',
      inputPerMTok: 3.0,
      outputPerMTok: 15.0,
      cacheReadPerMTok: 0.3,
      cacheWritePerMTok: 3.75,
    })
  })

  it('merges partial overrides correctly', () => {
    const settings: Settings = {
      version: 1,
      subscriptionTier: 'pro',
      dataSources: [],
      pricingOverrides: {
        'claude-sonnet-4': {
          inputPerMTok: 5.0,
          outputPerMTok: 20.0,
          cacheReadPerMTok: 0.5,
          cacheWritePerMTok: 6.0,
        },
      },
    }

    const result = getMergedPricing(settings)

    // Overridden model
    expect(result['claude-sonnet-4']).toEqual({
      modelId: 'claude-sonnet-4',
      displayName: 'Claude Sonnet 4',
      inputPerMTok: 5.0,
      outputPerMTok: 20.0,
      cacheReadPerMTok: 0.5,
      cacheWritePerMTok: 6.0,
    })

    // Non-overridden model should use defaults
    expect(result['claude-opus-4-6']).toEqual({
      modelId: 'claude-opus-4-6',
      displayName: 'Claude Opus 4.6',
      inputPerMTok: 5.0,
      outputPerMTok: 25.0,
      cacheReadPerMTok: 0.5,
      cacheWritePerMTok: 6.25,
    })
  })

  it('handles full overrides for all models', () => {
    const overrides: Settings['pricingOverrides'] = {}
    for (const model of DEFAULT_PRICING) {
      overrides[model.modelId] = {
        inputPerMTok: 10.0,
        outputPerMTok: 50.0,
        cacheReadPerMTok: 1.0,
        cacheWritePerMTok: 12.5,
      }
    }

    const settings: Settings = {
      version: 1,
      subscriptionTier: 'pro',
      pricingOverrides: overrides,
      dataSources: [],
    }

    const result = getMergedPricing(settings)

    // All models should have overridden pricing
    for (const modelId of Object.keys(result)) {
      expect(result[modelId].inputPerMTok).toBe(10.0)
      expect(result[modelId].outputPerMTok).toBe(50.0)
      expect(result[modelId].cacheReadPerMTok).toBe(1.0)
      expect(result[modelId].cacheWritePerMTok).toBe(12.5)
    }
  })
})

describe('DEFAULT_PRICING', () => {
  it('contains the current model lineup with verified prices', () => {
    const byId = Object.fromEntries(DEFAULT_PRICING.map((p) => [p.modelId, p]))
    const expected: Array<[string, string, number, number, number, number]> = [
      ['claude-fable-5-2', 'Claude Fable 5.2', 8, 40, 0.2, 10],
      ['claude-fable-5-1', 'Claude Fable 5.1', 10, 50, 0.25, 12.5],
      ['claude-fable-5', 'Claude Fable 5', 10, 50, 1, 12.5],
      ['claude-opus-5-5', 'Claude Opus 5.5', 4, 20, 0.2, 5],
      ['claude-opus-5', 'Claude Opus 5', 5, 25, 0.5, 6.25],
      ['claude-opus-4-8', 'Claude Opus 4.8', 5, 25, 0.5, 6.25],
      ['claude-opus-4-7', 'Claude Opus 4.7', 5, 25, 0.5, 6.25],
      ['claude-sonnet-5-5', 'Claude Sonnet 5.5', 2, 10, 0.1, 2.5],
      ['claude-sonnet-5', 'Claude Sonnet 5', 2, 10, 0.2, 2.5],
      ['claude-sonnet-4-6', 'Claude Sonnet 4.6', 3, 15, 0.3, 3.75],
      ['claude-haiku-5-5', 'Claude Haiku 5.5', 0.1, 0.5, 0.01, 0.125],
    ]
    for (const [id, name, input, output, cacheRead, cacheWrite] of expected) {
      expect(byId[id], id).toEqual({
        modelId: id,
        displayName: name,
        inputPerMTok: input,
        outputPerMTok: output,
        cacheReadPerMTok: cacheRead,
        cacheWritePerMTok: cacheWrite,
      })
    }
  })
})

describe('resolvePricing', () => {
  const table = getMergedPricing(DEFAULT_SETTINGS)

  it('uses exact normalized match', () => {
    expect(resolvePricing('claude-opus-4-6-20260101', table)?.modelId).toBe('claude-opus-4-6')
    expect(resolvePricing('claude-sonnet-4', table)?.modelId).toBe('claude-sonnet-4')
  })

  it('falls back to the newest entry of the same family', () => {
    expect(resolvePricing('claude-opus-6-0', table)?.modelId).toBe('claude-opus-5-5')
    expect(resolvePricing('claude-haiku-9', table)?.modelId).toBe('claude-haiku-5-5')
    expect(resolvePricing('claude-fable-6', table)?.modelId).toBe('claude-fable-5-2')
    expect(resolvePricing('claude-mythos-preview', table)?.modelId).toBe('claude-fable-5-2')
  })

  it('resolves bare aliases used as Agent model input', () => {
    expect(resolvePricing('sonnet', table)?.modelId).toBe('claude-sonnet-5-5')
    expect(resolvePricing('opus', table)?.modelId).toBe('claude-opus-5-5')
    expect(resolvePricing('haiku', table)?.modelId).toBe('claude-haiku-5-5')
  })

  it('falls back to claude-sonnet-5-5 for unrecognized claude ids', () => {
    expect(resolvePricing('claude-whatever', table)?.modelId).toBe('claude-sonnet-5-5')
  })

  it('returns no pricing for non-Claude ids', () => {
    expect(resolvePricing('gpt-whatever', table)).toBeUndefined()
  })

  it('respects user overrides on the resolved entry', () => {
    const overridden = getMergedPricing({
      ...DEFAULT_SETTINGS,
      pricingOverrides: {
        'claude-opus-5-5': {
          inputPerMTok: 1,
          outputPerMTok: 1,
          cacheReadPerMTok: 1,
          cacheWritePerMTok: 1,
        },
      },
    })
    expect(resolvePricing('opus', overridden)?.inputPerMTok).toBe(1)
  })
})
