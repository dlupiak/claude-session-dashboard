import type { TokenUsage } from '@/lib/parsers/types'
import type { ModelPricing, Settings } from '@/features/settings/settings.types'
import { DEFAULT_PRICING, normalizeModelId } from '@/features/settings/settings.types'
import type { CostBreakdown, ModelCostBreakdown, CategoryCosts } from './cost-estimation.types'

/** Build a complete pricing lookup from defaults + user overrides. */
export function getMergedPricing(settings: Settings): Record<string, ModelPricing> {
  const table: Record<string, ModelPricing> = {}

  for (const model of DEFAULT_PRICING) {
    const override = settings.pricingOverrides[model.modelId]
    table[model.modelId] = override
      ? { ...model, ...override }
      : { ...model }
  }

  return table
}

/** Fallback when a raw model ID matches neither an entry nor a known family. */
const DEFAULT_FALLBACK_MODEL_ID = 'claude-sonnet-5-5'
const SYNTHETIC_MODEL = '<synthetic>'
const MODEL_FAMILIES = ['opus', 'sonnet', 'haiku', 'fable', 'mythos'] as const

/**
 * Resolve pricing for a raw model ID: exact normalized match → newest DEFAULT_PRICING
 * entry of the same family (mythos uses fable pricing) → claude-sonnet-5-5.
 */
export function resolvePricing(
  rawModelId: string,
  table: Record<string, ModelPricing>,
): ModelPricing | undefined {
  const normalized = normalizeModelId(rawModelId)
  if (table[normalized]) return table[normalized]

  const family = MODEL_FAMILIES.find((f) => normalized.includes(f))
  if (family) {
    const prefix = `claude-${family === 'mythos' ? 'fable' : family}-`
    const newest = DEFAULT_PRICING.find((p) => p.modelId.startsWith(prefix))
    if (newest && table[newest.modelId]) return table[newest.modelId]
  }

  // Non-Claude ids (e.g. via a gateway) get no invented price
  return normalized.startsWith('claude-') ? table[DEFAULT_FALLBACK_MODEL_ID] : undefined
}

/**
 * Calculate estimated USD cost for a session based on per-model token usage and pricing.
 *
 * Model IDs from JSONL files include date suffixes (e.g. claude-sonnet-4-20250514).
 * This function normalizes them to match the pricing table.
 */
export function calculateSessionCost(
  tokensByModel: Record<string, TokenUsage>,
  pricingTable: Record<string, ModelPricing>,
): CostBreakdown {
  const byModel: Record<string, ModelCostBreakdown> = {}
  const byCategory: CategoryCosts = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  }

  for (const [rawModelId, tokens] of Object.entries(tokensByModel)) {
    if (rawModelId === SYNTHETIC_MODEL) continue

    const normalized = normalizeModelId(rawModelId)
    const pricing = resolvePricing(rawModelId, pricingTable)

    if (!pricing) continue

    const inputCost = (tokens.inputTokens / 1_000_000) * pricing.inputPerMTok
    const outputCost = (tokens.outputTokens / 1_000_000) * pricing.outputPerMTok
    const cacheReadCost =
      (tokens.cacheReadInputTokens / 1_000_000) * pricing.cacheReadPerMTok
    // 1h-TTL cache writes bill at 2x base input; the rest at the 5m write rate
    const cacheWrite1h = tokens.cacheCreation1hInputTokens ?? 0
    const cacheWriteCost =
      ((tokens.cacheCreationInputTokens - cacheWrite1h) / 1_000_000) * pricing.cacheWritePerMTok +
      (cacheWrite1h / 1_000_000) * 2 * pricing.inputPerMTok
    const totalCost = inputCost + outputCost + cacheReadCost + cacheWriteCost

    // If the same normalized model appears under different raw IDs, accumulate
    const existing = byModel[normalized]
    if (existing) {
      existing.inputCost += inputCost
      existing.outputCost += outputCost
      existing.cacheReadCost += cacheReadCost
      existing.cacheWriteCost += cacheWriteCost
      existing.totalCost += totalCost
      existing.tokens.inputTokens += tokens.inputTokens
      existing.tokens.outputTokens += tokens.outputTokens
      existing.tokens.cacheReadInputTokens += tokens.cacheReadInputTokens
      existing.tokens.cacheCreationInputTokens += tokens.cacheCreationInputTokens
      if (cacheWrite1h) {
        existing.tokens.cacheCreation1hInputTokens =
          (existing.tokens.cacheCreation1hInputTokens ?? 0) + cacheWrite1h
      }
    } else {
      byModel[normalized] = {
        modelId: normalized,
        displayName: pricing.displayName,
        inputCost,
        outputCost,
        cacheReadCost,
        cacheWriteCost,
        totalCost,
        tokens: { ...tokens },
      }
    }

    byCategory.input += inputCost
    byCategory.output += outputCost
    byCategory.cacheRead += cacheReadCost
    byCategory.cacheWrite += cacheWriteCost
  }

  const totalUSD =
    byCategory.input + byCategory.output + byCategory.cacheRead + byCategory.cacheWrite

  return { totalUSD, byModel, byCategory }
}
