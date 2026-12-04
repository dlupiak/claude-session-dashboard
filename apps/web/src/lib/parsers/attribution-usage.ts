import type { ResolvedTimeRange } from '@/lib/filters/time-range'
import { sumRequestTokens, sumRequestTokensByModel } from './session-parser'
import type { RequestRecord, TokenUsage } from './types'

export const ATTRIBUTION_KINDS = ['skill', 'plugin', 'mcpServer'] as const
export type AttributionKind = (typeof ATTRIBUTION_KINDS)[number]

const FIELD = {
  skill: 'attributionSkill',
  plugin: 'attributionPlugin',
  mcpServer: 'attributionMcpServer',
} as const satisfies Record<AttributionKind, keyof RequestRecord>

export interface AttributionGroup {
  kind: AttributionKind
  name: string
  requests: number
  tokens: TokenUsage
  tokensByModel: Record<string, TokenUsage>
}

export type AttributionUsage = Record<AttributionKind, AttributionGroup[]> & {
  /** Requests in range, attributed or not */
  totalRequests: number
  /** Requests in range carrying each kind's attribution */
  attributedRequests: Record<AttributionKind, number>
}

function totalTokens(t: TokenUsage): number {
  return t.inputTokens + t.outputTokens + t.cacheReadInputTokens + t.cacheCreationInputTokens
}

/**
 * Per-kind usage of requests by skill, plugin and MCP server, filtered by request timestamp.
 * Kinds are independent lists: a request with several attributions counts once in each.
 * Each list is sorted by total tokens desc.
 */
export function aggregateAttribution(
  requests: RequestRecord[],
  range: ResolvedTimeRange | null,
): AttributionUsage {
  const inRange = requests.filter((r) => {
    const ts = Date.parse(r.timestamp)
    return !Number.isNaN(ts) && (!range || (range.startMs <= ts && ts <= range.endMs))
  })

  const result: AttributionUsage = {
    skill: [],
    plugin: [],
    mcpServer: [],
    totalRequests: inRange.length,
    attributedRequests: { skill: 0, plugin: 0, mcpServer: 0 },
  }
  for (const kind of ATTRIBUTION_KINDS) {
    const byName = new Map<string, RequestRecord[]>()
    for (const r of inRange) {
      const name = r[FIELD[kind]]
      if (!name) continue
      let list = byName.get(name)
      if (!list) byName.set(name, (list = []))
      list.push(r)
      result.attributedRequests[kind]++
    }
    result[kind] = [...byName].map(([name, records]) => ({
      kind,
      name,
      requests: records.length,
      tokens: sumRequestTokens(records),
      tokensByModel: sumRequestTokensByModel(records),
    }))
    result[kind].sort((a, b) => totalTokens(b.tokens) - totalTokens(a.tokens))
  }
  return result
}
