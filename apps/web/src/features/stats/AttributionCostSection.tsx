import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { formatTokenCount, formatUSD } from '@/lib/utils/format'
import type { TimeRangeParams } from '@/lib/filters/time-range'
import type { AttributionKind } from '@/lib/parsers/attribution-usage'
import type { TokenUsage } from '@/lib/parsers/types'
import { settingsQuery } from '@/features/settings/settings.queries'
import { calculateSessionCost, getMergedPricing } from '@/features/cost-estimation/cost-calculator'
import { attributionUsageQuery } from './stats.queries'

const KINDS: { kind: AttributionKind; label: string; column: string }[] = [
  { kind: 'skill', label: 'Skills', column: 'Skill' },
  { kind: 'plugin', label: 'Plugins', column: 'Plugin' },
  { kind: 'mcpServer', label: 'MCP servers', column: 'MCP server' },
]

function sumTokens(t: TokenUsage): number {
  return t.inputTokens + t.outputTokens + t.cacheReadInputTokens + t.cacheCreationInputTokens
}

export function AttributionCostSection({ timeRange }: { timeRange: TimeRangeParams }) {
  const [kind, setKind] = useState<AttributionKind>('skill')
  const { data } = useQuery(attributionUsageQuery(timeRange))
  const { data: settings } = useQuery(settingsQuery)
  const active = KINDS.find((k) => k.kind === kind) ?? KINDS[0]

  // Rows with estimated cost (null while settings load), sorted by cost desc
  const table = settings ? getMergedPricing(settings) : null
  const rows = (data?.[kind] ?? [])
    .map((g) => ({ ...g, costUSD: table ? calculateSessionCost(g.tokensByModel, table).totalUSD : null }))
    .sort((a, b) => (b.costUSD ?? 0) - (a.costUSD ?? 0))

  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-gray-300">Cost by Skill, Plugin and MCP Server</h3>
          <p className="mt-1 text-xs text-gray-500">
            Estimated API-equivalent cost of requests Claude Code attributed to each source
            {data && ` · ${data.attributedRequests[kind].toLocaleString()} of ${data.totalRequests.toLocaleString()} requests attributed`}
          </p>
        </div>
        <div className="flex gap-1" role="group" aria-label="Attribution kind">
          {KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              aria-pressed={k.kind === kind}
              onClick={() => setKind(k.kind)}
              className={`rounded px-2 py-1 text-xs transition-colors ${
                k.kind === kind ? 'bg-brand-600 text-white' : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200'
              }`}
            >
              {k.label}
            </button>
          ))}
        </div>
      </div>

      {!data ? (
        <div className="mt-4 h-16 animate-pulse rounded bg-gray-800/40" />
      ) : rows.length === 0 ? (
        <p className="mt-4 text-xs text-gray-500">
          No {active.label.toLowerCase()} usage in this range. Only recent Claude Code versions record attribution.
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-xs">
            <caption className="sr-only">Requests, tokens and estimated cost per {active.column}</caption>
            <thead>
              <tr className="border-b border-gray-800 text-gray-500">
                <th scope="col" className="py-2 pr-4 text-left font-medium">{active.column}</th>
                <th scope="col" className="py-2 pl-4 text-right font-medium">Requests</th>
                <th scope="col" className="py-2 pl-4 text-right font-medium">Tokens</th>
                <th scope="col" className="py-2 pl-4 text-right font-medium">Est. Cost</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name} className="border-b border-gray-800/50 last:border-0">
                  <td className="py-2 pr-4 font-mono text-gray-300">{r.name}</td>
                  <td className="py-2 pl-4 text-right font-mono text-gray-300">{r.requests.toLocaleString()}</td>
                  <td className="py-2 pl-4 text-right font-mono text-gray-300">{formatTokenCount(sumTokens(r.tokens))}</td>
                  <td className="py-2 pl-4 text-right font-mono text-gray-100">
                    {r.costUSD === null ? '—' : `~${formatUSD(r.costUSD)}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
