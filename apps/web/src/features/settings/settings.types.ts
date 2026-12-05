import { z } from 'zod'
import { SUBSCRIPTION_TIER_SETTINGS, type PricingSettings } from '@core/pricing'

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
  subscriptionTier: z.enum(SUBSCRIPTION_TIER_SETTINGS).default('auto'),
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

// Pricing types/constants live in packages/core (shared with the Claude Code mod)
export type { ModelPricing, SubscriptionTier, SubscriptionTierId, PricingSettings } from '@core/pricing'
export { DEFAULT_PRICING, SUBSCRIPTION_TIERS, normalizeModelId } from '@core/pricing'

// Compile-time check: what the schema parses must be usable wherever core expects pricing settings
type _SettingsFitsCore = Settings extends PricingSettings ? true : never
const _settingsFitsCore: _SettingsFitsCore = true
void _settingsFitsCore

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  subscriptionTier: 'auto',
  pricingOverrides: {},
  dataSources: [],
}
