import { DEFAULT_PRICING, normalizeModelId } from '@/features/settings/settings.types'
import type { StatsCache } from '@/lib/parsers/types'
import type { RangedStats } from './stats-range'

export interface ModelBreakdownRow {
  modelId: string
  label: string
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  /** null = unknown for at least one contributor (renders "—") */
  apiCalls: number | null
}

export interface CacheEfficiency {
  cacheReadTokens: number
  cacheWriteTokens: number
  /** 0..1 = cacheRead / (cacheRead + input + cacheWrite); null when that sum is 0 */
  hitRatio: number | null
}

export function buildModelBreakdown(stats: StatsCache): ModelBreakdownRow[] {
  const rows = new Map<string, ModelBreakdownRow>()
  for (const [rawId, usage] of Object.entries(stats.modelUsage)) {
    if (rawId === '<synthetic>') continue
    const modelId = normalizeModelId(rawId)
    let row = rows.get(modelId)
    if (!row) {
      row = {
        modelId,
        label: DEFAULT_PRICING.find((p) => p.modelId === modelId)?.displayName ?? modelId,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        apiCalls: 0,
      }
      rows.set(modelId, row)
    }
    row.inputTokens += usage.inputTokens
    row.outputTokens += usage.outputTokens
    row.cacheReadInputTokens += usage.cacheReadInputTokens
    row.cacheCreationInputTokens += usage.cacheCreationInputTokens
    row.apiCalls =
      row.apiCalls === null || usage.apiCalls === undefined ? null : row.apiCalls + usage.apiCalls
  }
  return [...rows.values()].sort((a, b) => b.outputTokens - a.outputTokens)
}

export function computeCacheEfficiency(stats: StatsCache): CacheEfficiency {
  let input = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  for (const usage of Object.values(stats.modelUsage)) {
    input += usage.inputTokens
    cacheReadTokens += usage.cacheReadInputTokens
    cacheWriteTokens += usage.cacheCreationInputTokens
  }
  const denominator = cacheReadTokens + input + cacheWriteTokens
  return {
    cacheReadTokens,
    cacheWriteTokens,
    hitRatio: denominator === 0 ? null : cacheReadTokens / denominator,
  }
}

export interface TokenTotals {
  inputOutput: number
  includingCache: number
}

export function computeTokenTotals(stats: RangedStats): TokenTotals {
  let inputOutput = 0
  let cache = 0
  for (const m of Object.values(stats.modelUsage)) {
    inputOutput += m.inputTokens + m.outputTokens
    cache += m.cacheReadInputTokens + m.cacheCreationInputTokens
  }
  // Ranged: modelUsage only covers days with a per-type split, but
  // dailyModelTokens (input+output) is complete for every day.
  if (stats.rangeCoverage) {
    inputOutput = stats.dailyModelTokens.reduce(
      (sum, d) => sum + Object.values(d.tokensByModel).reduce((a, b) => a + b, 0),
      0,
    )
  }
  return { inputOutput, includingCache: inputOutput + cache }
}
