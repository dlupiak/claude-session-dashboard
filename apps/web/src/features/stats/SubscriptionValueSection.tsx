import { useQuery } from '@tanstack/react-query'
import { formatUSD } from '@/lib/utils/format'
import { lastMonths } from '@/lib/parsers/monthly-usage'
import { detectedTierQuery, settingsQuery } from '@/features/settings/settings.queries'
import { SUBSCRIPTION_TIERS } from '@/features/settings/settings.types'
import { resolveTier } from '@/features/settings/plan-detection'
import { calculateSessionCost, getMergedPricing } from '@/features/cost-estimation/cost-calculator'
import { monthlyUsageQuery } from './stats.queries'

const MAX_MONTHS = 12

export function SubscriptionValueSection() {
  const { data } = useQuery(monthlyUsageQuery())
  const { data: settings } = useQuery(settingsQuery)

  const { data: detected, isPending: detecting } = useQuery(detectedTierQuery)

  // Wait for detection in auto mode so the label doesn't flash "default"
  const resolved = settings && !(settings.subscriptionTier === 'auto' && detecting)
    ? resolveTier(settings.subscriptionTier, detected?.tier)
    : undefined
  const tier = resolved ? SUBSCRIPTION_TIERS.find((t) => t.id === resolved.tier) : undefined
  const price = tier?.monthlyUSD || null // null or 0 = no comparable price
  const table = settings ? getMergedPricing(settings) : null
  const byMonth = new Map(data?.months.map((m) => [m.month, m]))
  // Last 12 calendar months ending now; months without usage cost $0
  const rows = data
    ? lastMonths(data.currentMonth, MAX_MONTHS).map((month) => {
        const usage = byMonth.get(month)
        const costUSD = !table ? null : usage ? calculateSessionCost(usage.tokensByModel, table).totalUSD : 0
        return { month, costUSD }
      })
    : []

  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-gray-300">Subscription Value</h3>
        <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] font-mono text-gray-400">Estimate</span>
        {tier && resolved && (
          <span className="text-xs text-gray-400">
            Plan: {tier.displayName}
            {resolved.source !== 'manual' && ` (${resolved.source})`}
          </span>
        )}
      </div>
      <p className="mt-1 text-xs text-gray-500">
        API list prices applied to recorded tokens, compared with your plan&apos;s monthly price. Your actual bill is the
        plan price. Calendar months (billing day unknown), last {MAX_MONTHS} months, not affected by the time range filter.
      </p>
      {tier?.monthlyUSD === 0 && (
        <p className="mt-1 text-xs text-amber-400/80">Free plan: no monthly price to compare.</p>
      )}
      {tier && tier.monthlyUSD === null && (
        <p className="mt-1 text-xs text-amber-400/80">
          {tier.displayName} has no fixed monthly price, so there is nothing to compare against.
        </p>
      )}

      {!data ? (
        <div className="mt-4 h-16 animate-pulse rounded bg-gray-800/40" />
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-xs">
            <caption className="sr-only">Estimated API-equivalent cost per calendar month compared with the plan price</caption>
            <thead>
              <tr className="border-b border-gray-800 text-gray-500">
                <th scope="col" className="py-2 pr-4 text-left font-medium">Month</th>
                <th scope="col" className="py-2 pl-4 text-right font-medium">API-equivalent Cost</th>
                <th scope="col" className="py-2 pl-4 text-right font-medium">Plan Price</th>
                <th scope="col" className="py-2 pl-4 text-right font-medium">Ratio</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.month} className="border-b border-gray-800/50 last:border-0">
                  <td className="py-2 pr-4 font-mono text-gray-300">
                    {r.month}
                    {r.month === data?.currentMonth && <span className="ml-2 text-[10px] text-gray-500">to date</span>}
                  </td>
                  <td className="py-2 pl-4 text-right font-mono text-gray-100">
                    {r.costUSD === null ? '—' : r.costUSD === 0 ? '$0.00' : `~${formatUSD(r.costUSD)}`}
                  </td>
                  <td className="py-2 pl-4 text-right font-mono text-gray-300">{price ? formatUSD(price) : '—'}</td>
                  <td className="py-2 pl-4 text-right font-mono text-brand-400">
                    {price && r.costUSD !== null ? `${(r.costUSD / price).toFixed(1)}×` : '—'}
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
