// Pricing and cost estimation. Core rule: no npm, node:* or alias imports in packages/core/src.
import type { RequestRecord, RequestUsage, TokenUsage } from './types'

// --- Settings shape pricing needs (apps/web SettingsSchema output must stay assignable to it) ---

export const SUBSCRIPTION_TIER_SETTINGS = ['auto', 'free', 'pro', 'max-5x', 'max-20x', 'teams', 'enterprise', 'api'] as const
export type SubscriptionTierSetting = (typeof SUBSCRIPTION_TIER_SETTINGS)[number]
/** A concrete plan; the 'auto' setting resolves to one of these. */
export type SubscriptionTierId = Exclude<SubscriptionTierSetting, 'auto'>

export interface ModelPricingOverride {
  inputPerMTok: number
  outputPerMTok: number
  cacheReadPerMTok: number
  cacheWritePerMTok: number
  cacheWrite1hPerMTok?: number
  fastInputPerMTok?: number
  fastOutputPerMTok?: number
}

export interface PricingSettings {
  subscriptionTier: SubscriptionTierSetting
  pricingOverrides: Record<string, ModelPricingOverride>
}

const REQUIRED_RATE_KEYS = ['inputPerMTok', 'outputPerMTok', 'cacheReadPerMTok', 'cacheWritePerMTok'] as const
const OPTIONAL_RATE_KEYS = ['cacheWrite1hPerMTok', 'fastInputPerMTok', 'fastOutputPerMTok'] as const
const isRate = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/**
 * Pricing settings from parsed `~/.claude-dashboard/settings.json` contents, leniently: an invalid
 * tier falls back to 'auto', an override without all four base rates is dropped, invalid optional
 * rates are ignored. Anything that isn't an object yields the defaults.
 */
export function pricingSettingsFrom(json: unknown): PricingSettings {
  const obj = isObject(json) ? json : {}
  const tier = obj.subscriptionTier
  const subscriptionTier = SUBSCRIPTION_TIER_SETTINGS.find((t) => t === tier) ?? 'auto'
  const pricingOverrides: Record<string, ModelPricingOverride> = {}
  if (isObject(obj.pricingOverrides)) {
    for (const [modelId, raw] of Object.entries(obj.pricingOverrides)) {
      if (!isObject(raw) || !REQUIRED_RATE_KEYS.every((k) => isRate(raw[k]))) continue
      const override = {} as ModelPricingOverride
      for (const k of [...REQUIRED_RATE_KEYS, ...OPTIONAL_RATE_KEYS]) {
        const v = raw[k]
        if (isRate(v)) override[k] = v
      }
      pricingOverrides[modelId] = override
    }
  }
  return { subscriptionTier, pricingOverrides }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

// --- Pricing table ---

export interface ModelPricing {
  modelId: string
  displayName: string
  inputPerMTok: number
  outputPerMTok: number
  cacheReadPerMTok: number
  cacheWritePerMTok: number
  cacheWrite1hPerMTok: number
  /** Fast mode (usage.speed === 'fast') rates; cache rates scale by fastInput/input. */
  fastInputPerMTok?: number
  fastOutputPerMTok?: number
  /** Requests whose prompt (input + cache read + cache write) exceeds this bill every token rate × longPromptMultiplier. */
  longPromptThresholdTokens?: number
  longPromptMultiplier?: number
}

export interface SubscriptionTier {
  id: SubscriptionTierId
  displayName: string
  monthlyUSD: number | null
}

// --- Constants ---

// USD per MTok (cacheWrite = 5m TTL, cacheWrite1h = 1h TTL), verified against
// https://platform.claude.com/docs/en/about-claude/pricing on 2026-12-04.
// Newest first within each family — cost fallback relies on this order.
export const DEFAULT_PRICING: ModelPricing[] = [
  {
    modelId: 'claude-fable-5-2',
    displayName: 'Claude Fable 5.2',
    inputPerMTok: 8.0,
    outputPerMTok: 40.0,
    cacheReadPerMTok: 0.2,
    cacheWritePerMTok: 10.0,
    cacheWrite1hPerMTok: 16,
    fastInputPerMTok: 16,
    fastOutputPerMTok: 80,
  },
  {
    modelId: 'claude-fable-5-1',
    displayName: 'Claude Fable 5.1',
    inputPerMTok: 10.0,
    outputPerMTok: 50.0,
    cacheReadPerMTok: 0.25,
    cacheWritePerMTok: 12.5,
    cacheWrite1hPerMTok: 20,
  },
  {
    modelId: 'claude-fable-5',
    displayName: 'Claude Fable 5',
    inputPerMTok: 10.0,
    outputPerMTok: 50.0,
    cacheReadPerMTok: 1.0,
    cacheWritePerMTok: 12.5,
    cacheWrite1hPerMTok: 20,
  },
  {
    modelId: 'claude-opus-5-5',
    displayName: 'Claude Opus 5.5',
    inputPerMTok: 4.0,
    outputPerMTok: 20.0,
    cacheReadPerMTok: 0.2,
    cacheWritePerMTok: 5.0,
    cacheWrite1hPerMTok: 8,
    fastInputPerMTok: 8,
    fastOutputPerMTok: 40,
  },
  {
    modelId: 'claude-opus-5',
    displayName: 'Claude Opus 5',
    inputPerMTok: 5.0,
    outputPerMTok: 25.0,
    cacheReadPerMTok: 0.5,
    cacheWritePerMTok: 6.25,
    cacheWrite1hPerMTok: 10,
    fastInputPerMTok: 10,
    fastOutputPerMTok: 50,
  },
  {
    modelId: 'claude-opus-4-8',
    displayName: 'Claude Opus 4.8',
    inputPerMTok: 5.0,
    outputPerMTok: 25.0,
    cacheReadPerMTok: 0.5,
    cacheWritePerMTok: 6.25,
    cacheWrite1hPerMTok: 10,
  },
  {
    modelId: 'claude-opus-4-7',
    displayName: 'Claude Opus 4.7',
    inputPerMTok: 5.0,
    outputPerMTok: 25.0,
    cacheReadPerMTok: 0.5,
    cacheWritePerMTok: 6.25,
    cacheWrite1hPerMTok: 10,
  },
  {
    modelId: 'claude-opus-4-6',
    displayName: 'Claude Opus 4.6',
    inputPerMTok: 5.0,
    outputPerMTok: 25.0,
    cacheReadPerMTok: 0.5,
    cacheWritePerMTok: 6.25,
    cacheWrite1hPerMTok: 10,
  },
  {
    modelId: 'claude-opus-4-5',
    displayName: 'Claude Opus 4.5',
    inputPerMTok: 5.0,
    outputPerMTok: 25.0,
    cacheReadPerMTok: 0.5,
    cacheWritePerMTok: 6.25,
    cacheWrite1hPerMTok: 10,
  },
  {
    modelId: 'claude-opus-4-1',
    displayName: 'Claude Opus 4.1',
    inputPerMTok: 15.0,
    outputPerMTok: 75.0,
    cacheReadPerMTok: 1.5,
    cacheWritePerMTok: 18.75,
    cacheWrite1hPerMTok: 30,
  },
  {
    modelId: 'claude-opus-4',
    displayName: 'Claude Opus 4',
    inputPerMTok: 15.0,
    outputPerMTok: 75.0,
    cacheReadPerMTok: 1.5,
    cacheWritePerMTok: 18.75,
    cacheWrite1hPerMTok: 30,
  },
  {
    modelId: 'claude-sonnet-5-5',
    displayName: 'Claude Sonnet 5.5',
    inputPerMTok: 2.0,
    outputPerMTok: 10.0,
    cacheReadPerMTok: 0.1,
    cacheWritePerMTok: 2.5,
    cacheWrite1hPerMTok: 4,
  },
  {
    modelId: 'claude-sonnet-5',
    displayName: 'Claude Sonnet 5',
    inputPerMTok: 2.0,
    outputPerMTok: 10.0,
    cacheReadPerMTok: 0.2,
    cacheWritePerMTok: 2.5,
    cacheWrite1hPerMTok: 4,
  },
  {
    modelId: 'claude-sonnet-4-6',
    displayName: 'Claude Sonnet 4.6',
    inputPerMTok: 3.0,
    outputPerMTok: 15.0,
    cacheReadPerMTok: 0.3,
    cacheWritePerMTok: 3.75,
    cacheWrite1hPerMTok: 6,
  },
  {
    modelId: 'claude-sonnet-4-5',
    displayName: 'Claude Sonnet 4.5',
    inputPerMTok: 3.0,
    outputPerMTok: 15.0,
    cacheReadPerMTok: 0.3,
    cacheWritePerMTok: 3.75,
    cacheWrite1hPerMTok: 6,
  },
  {
    modelId: 'claude-sonnet-4',
    displayName: 'Claude Sonnet 4',
    inputPerMTok: 3.0,
    outputPerMTok: 15.0,
    cacheReadPerMTok: 0.3,
    cacheWritePerMTok: 3.75,
    cacheWrite1hPerMTok: 6,
  },
  {
    modelId: 'claude-haiku-5-5',
    displayName: 'Claude Haiku 5.5',
    inputPerMTok: 0.1,
    outputPerMTok: 0.5,
    cacheReadPerMTok: 0.01,
    cacheWritePerMTok: 0.125,
    cacheWrite1hPerMTok: 0.2,
    longPromptThresholdTokens: 100_000,
    longPromptMultiplier: 5,
  },
  {
    modelId: 'claude-haiku-4-5',
    displayName: 'Claude Haiku 4.5',
    inputPerMTok: 1.0,
    outputPerMTok: 5.0,
    cacheReadPerMTok: 0.1,
    cacheWritePerMTok: 1.25,
    cacheWrite1hPerMTok: 2,
  },
  {
    modelId: 'claude-haiku-3-5',
    displayName: 'Claude Haiku 3.5',
    inputPerMTok: 0.8,
    outputPerMTok: 4.0,
    cacheReadPerMTok: 0.08,
    cacheWritePerMTok: 1.0,
    cacheWrite1hPerMTok: 1.6,
  },
  {
    modelId: 'claude-haiku-3',
    displayName: 'Claude Haiku 3',
    inputPerMTok: 0.25,
    outputPerMTok: 1.25,
    cacheReadPerMTok: 0.03,
    cacheWritePerMTok: 0.3,
    cacheWrite1hPerMTok: 0.5,
  },
]

export const SUBSCRIPTION_TIERS: SubscriptionTier[] = [
  { id: 'free', displayName: 'Free', monthlyUSD: 0 },
  { id: 'pro', displayName: 'Pro', monthlyUSD: 20 },
  { id: 'max-5x', displayName: 'Max 5x', monthlyUSD: 100 },
  { id: 'max-20x', displayName: 'Max 20x', monthlyUSD: 200 },
  { id: 'teams', displayName: 'Teams', monthlyUSD: 150 },
  { id: 'enterprise', displayName: 'Enterprise', monthlyUSD: null },
  { id: 'api', displayName: 'API Only', monthlyUSD: null },
]

/**
 * Strip bracketed and date suffixes from model IDs:
 * claude-sonnet-4-20250514 -> claude-sonnet-4, claude-opus-4-6[1m] -> claude-opus-4-6
 */
export function normalizeModelId(raw: string): string {
  return raw.replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '')
}

// --- Cost estimation types ---

export interface ModelCostBreakdown {
  modelId: string
  displayName: string
  inputCost: number
  outputCost: number
  cacheReadCost: number
  cacheWriteCost: number
  webSearchCost: number
  totalCost: number
  tokens: TokenUsage
}

export interface CategoryCosts {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  webSearch: number
}

export interface CostBreakdown {
  totalUSD: number
  byModel: Record<string, ModelCostBreakdown>
  byCategory: CategoryCosts
}

// --- Cost calculator ---

/** Build a complete pricing lookup from defaults + user overrides. */
export function getMergedPricing(settings: Pick<PricingSettings, 'pricingOverrides'>): Record<string, ModelPricing> {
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

// --- Cache write split ---

/** Split a cache-write cost into its 5-minute and 1-hour parts by pricing only the 1h writes. */
export function splitCacheWriteCost(
  tokensByModel: Record<string, TokenUsage>,
  pricingTable: Record<string, ModelPricing>,
  cacheWriteTotal: number,
): { fiveMinute: number; oneHour: number } {
  const oneHourTokens: Record<string, TokenUsage> = {}
  for (const [model, t] of Object.entries(tokensByModel)) {
    const oneHour = t.cacheCreation1hInputTokens ?? 0
    oneHourTokens[model] = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: oneHour,
      cacheCreation1hInputTokens: oneHour,
    }
  }
  const oneHour = calculateSessionCost(oneHourTokens, pricingTable).byCategory.cacheWrite
  return { fiveMinute: cacheWriteTotal - oneHour, oneHour }
}

// --- Usage stats ---

export interface CategoryTokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite5m: number
  cacheWrite1h: number
}

export function sumCategoryTokens(byModel: Record<string, TokenUsage>): CategoryTokens {
  const sum: CategoryTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 }
  for (const u of Object.values(byModel)) {
    const oneHour = u.cacheCreation1hInputTokens ?? 0
    sum.input += u.inputTokens
    sum.output += u.outputTokens
    sum.cacheRead += u.cacheReadInputTokens
    sum.cacheWrite5m += u.cacheCreationInputTokens - oneHour
    sum.cacheWrite1h += oneHour
  }
  return sum
}

/** Integer percent of input-side tokens served from cache (D3); null when there are none. */
export function cacheHitPercent(t: CategoryTokens): number | null {
  const denominator = t.input + t.cacheRead + t.cacheWrite5m + t.cacheWrite1h
  return denominator > 0 ? Math.round((t.cacheRead / denominator) * 100) : null
}
