import { z } from 'zod'

// --- Zod Schemas ---

export const ModelPricingOverrideSchema = z.object({
  inputPerMTok: z.number().min(0),
  outputPerMTok: z.number().min(0),
  cacheReadPerMTok: z.number().min(0),
  cacheWritePerMTok: z.number().min(0),
  // Optional so settings saved before these rates existed still parse
  cacheWrite1hPerMTok: z.number().min(0).optional(),
  fastInputPerMTok: z.number().min(0).optional(),
  fastOutputPerMTok: z.number().min(0).optional(),
})

export const SettingsSchema = z.object({
  version: z.literal(1),
  subscriptionTier: z
    .enum(['auto', 'free', 'pro', 'max-5x', 'max-20x', 'teams', 'enterprise', 'api'])
    .default('auto'),
  pricingOverrides: z
    .record(z.string(), ModelPricingOverrideSchema)
    .default({}),
  dataSources: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        path: z.string(),
        enabled: z.boolean().default(true),
      }),
    )
    .default([]),
  updatedAt: z.string().datetime().optional(),
})

// --- TypeScript Types ---

export type ModelPricingOverride = z.infer<typeof ModelPricingOverrideSchema>
export type Settings = z.infer<typeof SettingsSchema>
/** A concrete plan; the 'auto' setting resolves to one of these. */
export type SubscriptionTierId = Exclude<Settings['subscriptionTier'], 'auto'>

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

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  subscriptionTier: 'auto',
  pricingOverrides: {},
  dataSources: [],
}

// --- Helpers ---

/**
 * Strip bracketed and date suffixes from model IDs:
 * claude-sonnet-4-20250514 -> claude-sonnet-4, claude-opus-4-6[1m] -> claude-opus-4-6
 */
export function normalizeModelId(raw: string): string {
  return raw.replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '')
}
