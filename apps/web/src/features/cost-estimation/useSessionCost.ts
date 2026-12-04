import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { TokenUsage } from '@/lib/parsers/types'
import { settingsQuery } from '@/features/settings/settings.queries'
import { calculateSessionCost, getMergedPricing } from './cost-calculator'
import { splitCacheWriteCost } from './cache-write-split'
import type { CostBreakdown } from './cost-estimation.types'

export function useSessionCost(tokensByModel: Record<string, TokenUsage>): {
  cost: CostBreakdown | null
  /** 1-hour TTL part of cost.byCategory.cacheWrite (the rest is 5-minute). */
  cacheWrite1h: number
  isLoading: boolean
} {
  const { data: settings, isLoading } = useQuery(settingsQuery)

  const { cost, cacheWrite1h } = useMemo(() => {
    if (!settings) return { cost: null, cacheWrite1h: 0 }
    if (Object.keys(tokensByModel).length === 0) return { cost: null, cacheWrite1h: 0 }

    const pricingTable = getMergedPricing(settings)
    const breakdown = calculateSessionCost(tokensByModel, pricingTable)
    const split = splitCacheWriteCost(tokensByModel, pricingTable, breakdown.byCategory.cacheWrite)
    return { cost: breakdown, cacheWrite1h: split.oneHour }
  }, [settings, tokensByModel])

  return { cost, cacheWrite1h, isLoading }
}
