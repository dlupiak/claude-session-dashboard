import type { RequestRecord, RequestUsage, TokenUsage } from '@/lib/parsers/types'
import type { ModelPricing, Settings } from '@/features/settings/settings.types'
import { DEFAULT_PRICING, normalizeModelId } from '@/features/settings/settings.types'
import type { CostBreakdown, ModelCostBreakdown } from './cost-estimation.types'

/** Build a complete pricing lookup from defaults + user overrides. */
export function getMergedPricing(settings: Settings): Record<string, ModelPricing> {
  const table: Record<string, ModelPricing> = {}

  for (const model of DEFAULT_PRICING) {
    const override = settings.pricingOverrides[model.modelId]
    if (!override) {
      table[model.modelId] = { ...model }
      continue
    }
    const merged = { ...model, ...override }
    // Overrides saved before the 1h rate existed keep the old 2x-input behavior
    merged.cacheWrite1hPerMTok = override.cacheWrite1hPerMTok ?? 2 * merged.inputPerMTok
    // ...and their fast rates track the overridden base rates proportionally
    if (model.fastInputPerMTok !== undefined && model.inputPerMTok > 0) {
      merged.fastInputPerMTok =
        override.fastInputPerMTok ?? model.fastInputPerMTok * (merged.inputPerMTok / model.inputPerMTok)
    }
    if (model.fastOutputPerMTok !== undefined && model.outputPerMTok > 0) {
      merged.fastOutputPerMTok =
        override.fastOutputPerMTok ?? model.fastOutputPerMTok * (merged.outputPerMTok / model.outputPerMTok)
    }
    table[model.modelId] = merged
  }

  return table
}

/** Fallback when a raw model ID matches neither an entry nor a known family. */
const DEFAULT_FALLBACK_MODEL_ID = 'claude-sonnet-5-5'
const SKIPPED_MODELS = new Set(['<synthetic>', 'unknown'])
const MODEL_FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'] as const
/** Legacy ids put the version first: claude-3-5-haiku-20241022 → claude-haiku-3-5. */
const LEGACY_ID = /^claude-(\d+(?:-\d+)?)-(opus|sonnet|haiku)\b/
const WEB_SEARCH_USD_EACH = 10 / 1000
const US_INFERENCE_MULTIPLIER = 1.1

/**
 * Resolve pricing for a raw model ID: exact normalized match (mythos uses its Fable row) →
 * legacy version-first ids exactly or nothing → newest DEFAULT_PRICING entry of the same family
 * → claude-sonnet-5-5.
 */
export function resolvePricing(
  rawModelId: string,
  table: Record<string, ModelPricing>,
): ModelPricing | undefined {
  const normalized = normalizeModelId(rawModelId).replace('mythos', 'fable')
  if (table[normalized]) return table[normalized]

  const legacy = LEGACY_ID.exec(normalized)
  if (legacy) return table[`claude-${legacy[2]}-${legacy[1]}`]

  const family = MODEL_FAMILIES.find((f) => normalized.includes(f))
  if (family) {
    const newest = DEFAULT_PRICING.find((p) => p.modelId.startsWith(`claude-${family}-`))
    if (newest && table[newest.modelId]) return table[newest.modelId]
  }

  // Non-Claude ids (e.g. via a gateway) get no invented price
  return normalized.startsWith('claude-') ? table[DEFAULT_FALLBACK_MODEL_ID] : undefined
}

type UsageCosts = Pick<
  ModelCostBreakdown,
  'inputCost' | 'outputCost' | 'cacheReadCost' | 'cacheWriteCost' | 'webSearchCost'
>

/**
 * Price token usage. With `request` (one API call) the per-request modifiers apply:
 * fast mode, long-prompt tier, US-only inference, web search. Aggregates get standard rates.
 */
function priceUsage(pricing: ModelPricing, tokens: TokenUsage, request?: RequestUsage): UsageCosts {
  const fast =
    request?.speed === 'fast' &&
    pricing.fastInputPerMTok !== undefined &&
    pricing.fastOutputPerMTok !== undefined
  const prompt = tokens.inputTokens + tokens.cacheReadInputTokens + tokens.cacheCreationInputTokens
  const longPrompt =
    request !== undefined &&
    pricing.longPromptThresholdTokens !== undefined &&
    prompt > pricing.longPromptThresholdTokens
  const multiplier =
    (longPrompt ? (pricing.longPromptMultiplier ?? 1) : 1) *
    (request?.inferenceGeo === 'us' ? US_INFERENCE_MULTIPLIER : 1)

  const inputRate = fast ? pricing.fastInputPerMTok! : pricing.inputPerMTok
  const outputRate = fast ? pricing.fastOutputPerMTok! : pricing.outputPerMTok
  // Cache multipliers apply on top of the fast input rate
  const cacheScale = fast && pricing.inputPerMTok > 0 ? inputRate / pricing.inputPerMTok : 1
  const perTok = (rate: number) => (rate * multiplier) / 1_000_000

  const cacheWrite1h = tokens.cacheCreation1hInputTokens ?? 0
  return {
    inputCost: tokens.inputTokens * perTok(inputRate),
    outputCost: tokens.outputTokens * perTok(outputRate),
    cacheReadCost: tokens.cacheReadInputTokens * perTok(pricing.cacheReadPerMTok * cacheScale),
    cacheWriteCost:
      (tokens.cacheCreationInputTokens - cacheWrite1h) * perTok(pricing.cacheWritePerMTok * cacheScale) +
      cacheWrite1h * perTok(pricing.cacheWrite1hPerMTok * cacheScale),
    webSearchCost: (request?.webSearchRequests ?? 0) * WEB_SEARCH_USD_EACH,
  }
}

const COST_KEYS = ['inputCost', 'outputCost', 'cacheReadCost', 'cacheWriteCost', 'webSearchCost'] as const

/** Price one model's usage and fold it into the breakdown, keyed by normalized model id. */
function addUsage(
  result: CostBreakdown,
  rawModelId: string,
  tokens: TokenUsage,
  pricingTable: Record<string, ModelPricing>,
  request?: RequestUsage,
): void {
  if (SKIPPED_MODELS.has(rawModelId)) return
  const pricing = resolvePricing(rawModelId, pricingTable)
  if (!pricing) return

  const costs = priceUsage(pricing, tokens, request)
  const totalCost = COST_KEYS.reduce((sum, k) => sum + costs[k], 0)

  // If the same normalized model appears under different raw IDs, accumulate
  const normalized = normalizeModelId(rawModelId)
  const existing = result.byModel[normalized]
  if (existing) {
    for (const k of COST_KEYS) existing[k] += costs[k]
    existing.totalCost += totalCost
    const t = existing.tokens
    t.inputTokens += tokens.inputTokens
    t.outputTokens += tokens.outputTokens
    t.cacheReadInputTokens += tokens.cacheReadInputTokens
    t.cacheCreationInputTokens += tokens.cacheCreationInputTokens
    if (tokens.cacheCreation1hInputTokens) {
      t.cacheCreation1hInputTokens = (t.cacheCreation1hInputTokens ?? 0) + tokens.cacheCreation1hInputTokens
    }
    if (tokens.apiCalls) t.apiCalls = (t.apiCalls ?? 0) + tokens.apiCalls
  } else {
    result.byModel[normalized] = {
      modelId: normalized,
      displayName: pricing.displayName,
      ...costs,
      totalCost,
      tokens: { ...tokens },
    }
  }

  result.byCategory.input += costs.inputCost
  result.byCategory.output += costs.outputCost
  result.byCategory.cacheRead += costs.cacheReadCost
  result.byCategory.cacheWrite += costs.cacheWriteCost
  result.byCategory.webSearch += costs.webSearchCost
  result.totalUSD += totalCost
}

function emptyBreakdown(): CostBreakdown {
  return {
    totalUSD: 0,
    byModel: {},
    byCategory: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, webSearch: 0 },
  }
}

/**
 * Price each API request individually so per-request modifiers apply
 * (fast mode, Haiku 5.5 long-prompt tier, US-only inference, web search).
 */
export function calculateRequestsCost(
  requests: RequestRecord[],
  pricingTable: Record<string, ModelPricing>,
): CostBreakdown {
  const result = emptyBreakdown()
  for (const { model, usage } of requests) {
    const tokens: TokenUsage = {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadInputTokens: usage.cacheReadInputTokens,
      cacheCreationInputTokens: usage.cacheCreationInputTokens,
      cacheCreation1hInputTokens: usage.cacheCreation1hInputTokens,
      apiCalls: 1,
    }
    addUsage(result, model, tokens, pricingTable, usage)
  }
  return result
}

/**
 * Calculate estimated USD cost for a session. Accepts per-request records (modifiers applied)
 * or per-model token aggregates (standard rates — aggregates carry no modifiers).
 *
 * Model IDs from JSONL files include date suffixes (e.g. claude-sonnet-4-20250514).
 * This function normalizes them to match the pricing table.
 */
export function calculateSessionCost(
  usage: Record<string, TokenUsage> | RequestRecord[],
  pricingTable: Record<string, ModelPricing>,
): CostBreakdown {
  if (Array.isArray(usage)) return calculateRequestsCost(usage, pricingTable)
  const result = emptyBreakdown()
  for (const [rawModelId, tokens] of Object.entries(usage)) {
    addUsage(result, rawModelId, tokens, pricingTable)
  }
  return result
}
