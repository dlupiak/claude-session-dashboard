import type { TokenUsage } from '@/lib/parsers/types'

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
