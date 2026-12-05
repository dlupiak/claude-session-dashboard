import { describe, it, expect } from 'vitest'
import {
  calculateRequestsCost,
  calculateSessionCost,
  getMergedPricing,
  resolvePricing,
} from './cost-calculator'
import { DEFAULT_PRICING, DEFAULT_SETTINGS, SettingsSchema } from '@/features/settings/settings.types'
import type { RequestRecord, RequestUsage, TokenUsage } from '@/lib/parsers/types'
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
      webSearchCost: 0,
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
      webSearchCost: 0,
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
      webSearchCost: 0,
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
      cacheWrite1hPerMTok: 6,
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
      cacheWrite1hPerMTok: 10, // derived: override has no 1h rate -> 2x overridden input
    })

    // Non-overridden model should use defaults
    expect(result['claude-opus-4-6']).toEqual({
      modelId: 'claude-opus-4-6',
      displayName: 'Claude Opus 4.6',
      inputPerMTok: 5.0,
      outputPerMTok: 25.0,
      cacheReadPerMTok: 0.5,
      cacheWritePerMTok: 6.25,
      cacheWrite1hPerMTok: 10,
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
    const extras: Record<string, object> = {
      'claude-fable-5-2': { fastInputPerMTok: 16, fastOutputPerMTok: 80 },
      'claude-opus-5-5': { fastInputPerMTok: 8, fastOutputPerMTok: 40 },
      'claude-opus-5': { fastInputPerMTok: 10, fastOutputPerMTok: 50 },
      'claude-haiku-5-5': { longPromptThresholdTokens: 100_000, longPromptMultiplier: 5 },
    }
    for (const [id, name, input, output, cacheRead, cacheWrite] of expected) {
      expect(byId[id], id).toEqual({
        modelId: id,
        displayName: name,
        inputPerMTok: input,
        outputPerMTok: output,
        cacheReadPerMTok: cacheRead,
        cacheWritePerMTok: cacheWrite,
        cacheWrite1hPerMTok: input * 2,
        ...extras[id],
      })
    }
  })

  it('prices every 1h cache write at 2x base input', () => {
    for (const p of DEFAULT_PRICING) expect(p.cacheWrite1hPerMTok, p.modelId).toBe(2 * p.inputPerMTok)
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

describe('resolvePricing id mapping', () => {
  const table = getMergedPricing(DEFAULT_SETTINGS)

  it('maps Mythos versions to their own Fable row', () => {
    expect(resolvePricing('claude-mythos-5-2', table)?.modelId).toBe('claude-fable-5-2')
    expect(resolvePricing('claude-mythos-5-1', table)?.modelId).toBe('claude-fable-5-1')
    expect(resolvePricing('claude-mythos-5', table)?.modelId).toBe('claude-fable-5')
    expect(resolvePricing('claude-mythos-5-1-20260101', table)?.modelId).toBe('claude-fable-5-1')
  })

  it('maps legacy claude-<version>-<family> ids exactly, never to the newest family model', () => {
    expect(resolvePricing('claude-3-5-haiku-20241022', table)?.modelId).toBe('claude-haiku-3-5')
    expect(resolvePricing('claude-3-haiku-20240307', table)?.modelId).toBe('claude-haiku-3')
    expect(resolvePricing('claude-3-opus-20240229', table)).toBeUndefined()
    expect(resolvePricing('claude-3-7-sonnet-20250219', table)).toBeUndefined()
  })
})

describe('calculateRequestsCost (per-request modifiers)', () => {
  const table = getMergedPricing(DEFAULT_SETTINGS)
  let seq = 0
  function req(model: string, usage: Partial<RequestUsage>): RequestRecord {
    return {
      requestId: `req-${++seq}`,
      timestamp: '2026-01-01T00:00:00.000Z',
      model,
      source: 'main',
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        cacheCreation5mInputTokens: 0,
        cacheCreation1hInputTokens: 0,
        webSearchRequests: 0,
        webFetchRequests: 0,
        ...usage,
      },
    }
  }
  const M = 1_000_000

  it('prices a standard request like the aggregate path', () => {
    const usage = { inputTokens: M, outputTokens: M, cacheReadInputTokens: M, cacheCreationInputTokens: 2 * M, cacheCreation5mInputTokens: M, cacheCreation1hInputTokens: M }
    const result = calculateRequestsCost([req('claude-opus-5-5', usage)], table)
    // 4 + 20 + 0.2 + 5 + 8
    expect(result.totalUSD).toBeCloseTo(37.2, 10)
    expect(result.byModel['claude-opus-5-5'].tokens.apiCalls).toBe(1)
  })

  it('applies fast rates on Opus 5.5, scaling cache rates by fastInput/input', () => {
    const result = calculateRequestsCost(
      [req('claude-opus-5-5', { speed: 'fast', inputTokens: M, outputTokens: M, cacheReadInputTokens: M, cacheCreationInputTokens: 2 * M, cacheCreation5mInputTokens: M, cacheCreation1hInputTokens: M })],
      table,
    )
    expect(result.byCategory.input).toBeCloseTo(8, 10)
    expect(result.byCategory.output).toBeCloseTo(40, 10)
    expect(result.byCategory.cacheRead).toBeCloseTo(0.4, 10)
    expect(result.byCategory.cacheWrite).toBeCloseTo(10 + 16, 10)
    expect(result.totalUSD).toBeCloseTo(74.4, 10)
  })

  it('prices fast requests on a model without fast rates at standard rates', () => {
    const result = calculateRequestsCost([req('claude-sonnet-5-5', { speed: 'fast', inputTokens: M, outputTokens: M })], table)
    expect(result.totalUSD).toBeCloseTo(12, 10)
  })

  it('uses the Fable 5.2 fast rates for Mythos 5.2', () => {
    const result = calculateRequestsCost([req('claude-mythos-5-2', { speed: 'fast', inputTokens: M, outputTokens: M })], table)
    expect(result.totalUSD).toBeCloseTo(96, 10)
  })

  describe('Haiku 5.5 long-prompt tier', () => {
    const haiku = (inputTokens: number) =>
      req('claude-haiku-5-5', { inputTokens, outputTokens: 1_000, cacheReadInputTokens: 30_000, cacheCreationInputTokens: 20_000, cacheCreation5mInputTokens: 20_000 })

    it('stays at standard rates at exactly 100,000 prompt tokens (cache counted)', () => {
      // (50k*0.1 + 1k*0.5 + 30k*0.01 + 20k*0.125) / 1M
      expect(calculateRequestsCost([haiku(50_000)], table).totalUSD).toBeCloseTo(0.0083, 12)
    })

    it('bills every rate at 5x above 100,000 prompt tokens', () => {
      // (50,001*0.1 + 1k*0.5 + 30k*0.01 + 20k*0.125) * 5 / 1M
      expect(calculateRequestsCost([haiku(50_001)], table).totalUSD).toBeCloseTo(0.0415005, 12)
    })

    it('applies 5x to the 1h cache write rate too', () => {
      const r = req('claude-haiku-5-5', { inputTokens: 100_001, cacheCreationInputTokens: M, cacheCreation1hInputTokens: M })
      // 1M * $1 + 100,001 * $0.5/M
      expect(calculateRequestsCost([r], table).byCategory.cacheWrite).toBeCloseTo(1, 10)
    })
  })

  it('charges $10 per 1,000 web searches, flat (no US multiplier)', () => {
    const result = calculateRequestsCost([req('claude-sonnet-5-5', { webSearchRequests: 3, inferenceGeo: 'us' })], table)
    expect(result.byCategory.webSearch).toBeCloseTo(0.03, 12)
    expect(result.byModel['claude-sonnet-5-5'].webSearchCost).toBeCloseTo(0.03, 12)
    expect(result.totalUSD).toBeCloseTo(0.03, 12)
  })

  it('multiplies token rates by 1.1 for US-only inference', () => {
    const result = calculateRequestsCost([req('claude-sonnet-5-5', { inferenceGeo: 'us', inputTokens: M, outputTokens: M })], table)
    expect(result.totalUSD).toBeCloseTo(13.2, 10)
  })

  it('stacks fast and US-only multiplicatively', () => {
    const result = calculateRequestsCost(
      [req('claude-opus-5-5', { speed: 'fast', inferenceGeo: 'us', inputTokens: M, outputTokens: M })],
      table,
    )
    expect(result.totalUSD).toBeCloseTo(52.8, 10)
  })

  it('honors overridden 1h cache write and fast rates', () => {
    const overridden = getMergedPricing({
      ...DEFAULT_SETTINGS,
      pricingOverrides: {
        'claude-opus-5-5': {
          inputPerMTok: 4,
          outputPerMTok: 20,
          cacheReadPerMTok: 0.2,
          cacheWritePerMTok: 5,
          cacheWrite1hPerMTok: 3,
          fastInputPerMTok: 1,
          fastOutputPerMTok: 2,
        },
      },
    })
    const oneHour = { cacheCreationInputTokens: M, cacheCreation1hInputTokens: M }
    expect(calculateRequestsCost([req('claude-opus-5-5', oneHour)], overridden).totalUSD).toBeCloseTo(3, 10)
    expect(
      calculateSessionCost(
        { 'claude-opus-5-5': { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, ...oneHour } },
        overridden,
      ).totalUSD,
    ).toBeCloseTo(3, 10)
    const fast = calculateRequestsCost(
      [req('claude-opus-5-5', { speed: 'fast', inputTokens: M, outputTokens: M, cacheReadInputTokens: M })],
      overridden,
    )
    // 1 + 2 + 0.2 * (1/4)
    expect(fast.totalUSD).toBeCloseTo(3.05, 10)
  })

  it('accumulates requests per normalized model and skips <synthetic>/unknown', () => {
    const result = calculateRequestsCost(
      [
        req('claude-sonnet-5-5', { inputTokens: 100, cacheCreationInputTokens: 10, cacheCreation1hInputTokens: 4 }),
        req('claude-sonnet-5-5-20261101', { inputTokens: 200, cacheCreationInputTokens: 20, cacheCreation1hInputTokens: 6 }),
        req('<synthetic>', { inputTokens: M }),
        req('unknown', { inputTokens: M }),
      ],
      table,
    )
    expect(Object.keys(result.byModel)).toEqual(['claude-sonnet-5-5'])
    expect(result.byModel['claude-sonnet-5-5'].tokens).toEqual({
      inputTokens: 300,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 30,
      cacheCreation1hInputTokens: 10,
      apiCalls: 2,
    })
  })

  it('applies fast rates on Fable 5.2 and Opus 5', () => {
    const fable = calculateRequestsCost([req('claude-fable-5-2', { speed: 'fast', inputTokens: M, outputTokens: M, cacheReadInputTokens: M })], table)
    // 16 + 80 + 0.2 * 2
    expect(fable.totalUSD).toBeCloseTo(96.4, 10)
    const opus5 = calculateRequestsCost(
      [req('claude-opus-5', { speed: 'fast', inputTokens: M, outputTokens: M, cacheCreationInputTokens: M, cacheCreation5mInputTokens: M })],
      table,
    )
    // 10 + 50 + 6.25 * 2
    expect(opus5.totalUSD).toBeCloseTo(72.5, 10)
  })

  it('applies US-only 1.1x to cache read and both cache write rates', () => {
    const result = calculateRequestsCost(
      [req('claude-sonnet-5-5', { inferenceGeo: 'us', cacheReadInputTokens: M, cacheCreationInputTokens: 2 * M, cacheCreation5mInputTokens: M, cacheCreation1hInputTokens: M })],
      table,
    )
    expect(result.byCategory.cacheRead).toBeCloseTo(0.11, 10)
    expect(result.byCategory.cacheWrite).toBeCloseTo((2.5 + 4) * 1.1, 10)
  })

  it('counts cache writes but not output toward the Haiku 5.5 threshold', () => {
    const haiku = (cacheWrite: number) =>
      req('claude-haiku-5-5', { inputTokens: 10_000, outputTokens: 500_000, cacheCreationInputTokens: cacheWrite, cacheCreation5mInputTokens: cacheWrite })
    // prompt 100,000 (output ignored): (10k*0.1 + 90k*0.125 + 500k*0.5) / 1M
    expect(calculateRequestsCost([haiku(90_000)], table).totalUSD).toBeCloseTo(0.26225, 12)
    // prompt 100,001 via cache write: everything 5x
    expect(calculateRequestsCost([haiku(90_001)], table).totalUSD).toBeCloseTo(1.311250625, 12)
  })

  it('scales default fast rates for an override saved without them', () => {
    const legacy = getMergedPricing({
      ...DEFAULT_SETTINGS,
      pricingOverrides: {
        'claude-opus-5-5': { inputPerMTok: 2, outputPerMTok: 40, cacheReadPerMTok: 0.2, cacheWritePerMTok: 5 },
      },
    })
    // default 4/20 with fast 8/40 -> input halved, output doubled
    expect(legacy['claude-opus-5-5'].fastInputPerMTok).toBeCloseTo(4, 10)
    expect(legacy['claude-opus-5-5'].fastOutputPerMTok).toBeCloseTo(80, 10)
    // fast cache read stays above standard: 0.2 * (4 / 2)
    const fast = calculateRequestsCost([req('claude-opus-5-5', { speed: 'fast', cacheReadInputTokens: M })], legacy)
    expect(fast.totalUSD).toBeCloseTo(0.4, 10)
    expect(legacy['claude-sonnet-5-5'].fastInputPerMTok).toBeUndefined()
  })

  it('prices a legacy claude-3-5-haiku request at Haiku 3.5 rates', () => {
    const result = calculateSessionCost([req('claude-3-5-haiku-20241022', { inputTokens: M, outputTokens: M })], table)
    expect(result.totalUSD).toBeCloseTo(4.8, 10)
    expect(result.byModel['claude-3-5-haiku'].displayName).toBe('Claude Haiku 3.5')
  })

  it('calculateSessionCost dispatches a requests array to calculateRequestsCost', () => {
    const requests = [
      req('claude-opus-5-5', { speed: 'fast', inputTokens: 1_234, outputTokens: 567, webSearchRequests: 2 }),
      req('claude-haiku-5-5', { inputTokens: 150_000, inferenceGeo: 'us' }),
    ]
    expect(calculateSessionCost(requests, table)).toEqual(calculateRequestsCost(requests, table))
  })
})

describe('aggregate path ignores per-request modifiers', () => {
  it('prices a >100k Haiku 5.5 aggregate at standard rates with no web search cost', () => {
    const result = calculateSessionCost(
      { 'claude-haiku-5-5': { inputTokens: 200_000, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
      getMergedPricing(DEFAULT_SETTINGS),
    )
    expect(result.totalUSD).toBeCloseTo(0.02, 12)
    expect(result.byCategory.webSearch).toBe(0)
  })

  it('prices Opus 5.5 aggregates at standard (not fast, not US) rates', () => {
    const result = calculateSessionCost(
      { 'claude-opus-5-5': { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
      getMergedPricing(DEFAULT_SETTINGS),
    )
    expect(result.totalUSD).toBeCloseTo(24, 10)
  })
})

describe('SettingsSchema pricing overrides', () => {
  const base = { inputPerMTok: 1, outputPerMTok: 2, cacheReadPerMTok: 0.1, cacheWritePerMTok: 1.25 }

  it('parses an old override with only the four base rates', () => {
    const parsed = SettingsSchema.parse({ version: 1, pricingOverrides: { 'claude-opus-5-5': base } })
    expect(parsed.pricingOverrides['claude-opus-5-5']).toEqual(base)
  })

  it('parses an override with the 1h and fast rates', () => {
    const full = { ...base, cacheWrite1hPerMTok: 2, fastInputPerMTok: 3, fastOutputPerMTok: 4 }
    const parsed = SettingsSchema.parse({ version: 1, pricingOverrides: { 'claude-opus-5-5': full } })
    expect(parsed.pricingOverrides['claude-opus-5-5']).toEqual(full)
  })
})
