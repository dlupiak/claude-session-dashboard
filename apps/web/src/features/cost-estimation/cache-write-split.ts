import type { TokenUsage } from '@/lib/parsers/types'
import type { ModelPricing } from '@/features/settings/settings.types'
import { calculateSessionCost } from './cost-calculator'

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
