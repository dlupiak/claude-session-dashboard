import { useMemo } from 'react'
import { format, parseISO } from 'date-fns'
import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'
import { statsQuery } from '@/features/stats/stats.queries'
import type { RangedStats } from '@/features/stats/stats-range'
import { projectAnalyticsQuery } from '@/features/project-analytics/project-analytics.queries'
import { ActivityChart } from '@/features/stats/ActivityChart'
import { ContributionHeatmap } from '@/features/stats/ContributionHeatmap'
import { TokenTrendChart } from '@/features/stats/TokenTrendChart'
import { ModelUsageChart } from '@/features/stats/ModelUsageChart'
import { HourlyDistribution } from '@/features/stats/HourlyDistribution'
import { ModelDetailTable } from '@/features/stats/ModelDetailTable'
import { AttributionCostSection } from '@/features/stats/AttributionCostSection'
import { SubscriptionValueSection } from '@/features/stats/SubscriptionValueSection'
import {
  buildModelBreakdown,
  computeCacheEfficiency,
  computeTokenTotals,
} from '@/features/stats/model-breakdown'
import { computeDataCoverage } from '@/features/stats/data-coverage'
import { ProjectAnalytics } from '@/features/project-analytics/ProjectAnalytics'
import { formatDuration, formatTokenCount, formatUSD } from '@/lib/utils/format'
import {
  dailyActivityToCSV,
  dailyTokensToCSV,
  modelUsageToCSV,
  statsToJSON,
  downloadFile,
} from '@/lib/utils/export-utils'
import { ExportDropdown } from '@/components/ExportDropdown'
import { useSessionCost } from '@/features/cost-estimation/useSessionCost'
import type { TokenUsage } from '@/lib/parsers/types'
import { pickTimeRange } from '@/lib/filters/time-range'
import type { TimeRangeParams } from '@/lib/filters/time-range'

const statsSearchSchema = z.object({
  tab: z.enum(['overview', 'projects']).default('overview').catch('overview'),
})

export const Route = createFileRoute('/_dashboard/stats')({
  validateSearch: statsSearchSchema,
  component: StatsPage,
})

const EMPTY_TOKENS_BY_MODEL: Record<string, TokenUsage> = {}

function StatsPage() {
  const search = Route.useSearch()
  const { tab } = search
  const timeRange = pickTimeRange(search)
  const navigate = Route.useNavigate()
  const { data: stats, isLoading } = useQuery(statsQuery(timeRange))

  // Convert stats.modelUsage to Record<string, TokenUsage> for cost calculation
  // All hooks must be called before any early returns
  const tokensByModel = useMemo(() => {
    if (!stats) return EMPTY_TOKENS_BY_MODEL
    const result: Record<string, TokenUsage> = {}
    for (const [model, usage] of Object.entries(stats.modelUsage)) {
      result[model] = {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadInputTokens: usage.cacheReadInputTokens,
        cacheCreationInputTokens: usage.cacheCreationInputTokens,
        cacheCreation1hInputTokens: usage.cacheCreation1hInputTokens,
      }
    }
    return result
  }, [stats])

  const { cost } = useSessionCost(tokensByModel)

  return (
    <div>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-100">Stats</h1>
          <p className="mt-1 text-sm text-gray-400">
            Usage analytics and project insights
          </p>
        </div>
        {tab === 'overview' && stats && (
          <ExportDropdown
            options={[
              {
                label: 'Daily Activity (CSV)',
                onClick: () =>
                  downloadFile(
                    dailyActivityToCSV(stats),
                    'daily-activity.csv',
                    'text/csv',
                  ),
              },
              {
                label: 'Token Usage (CSV)',
                onClick: () =>
                  downloadFile(
                    dailyTokensToCSV(stats),
                    'daily-tokens.csv',
                    'text/csv',
                  ),
              },
              {
                label: 'Model Usage (CSV)',
                onClick: () =>
                  downloadFile(
                    modelUsageToCSV(stats),
                    'model-usage.csv',
                    'text/csv',
                  ),
              },
              {
                label: 'Full Stats (JSON)',
                onClick: () =>
                  downloadFile(
                    statsToJSON(stats),
                    'stats.json',
                    'application/json',
                  ),
              },
            ]}
          />
        )}
      </div>

      {/* Tab bar */}
      <div className="mt-4 flex gap-1 border-b border-gray-800">
        <button
          onClick={() => navigate({ search: (prev) => ({ ...prev, tab: 'overview' }) })}
          className={`px-4 py-2 text-sm border-b-2 transition-colors ${
            tab === 'overview'
              ? 'border-brand-500 text-gray-100'
              : 'border-transparent text-gray-400 hover:text-gray-200'
          }`}
        >
          Overview
        </button>
        <button
          onClick={() => navigate({ search: (prev) => ({ ...prev, tab: 'projects' }) })}
          className={`px-4 py-2 text-sm border-b-2 transition-colors ${
            tab === 'projects'
              ? 'border-brand-500 text-gray-100'
              : 'border-transparent text-gray-400 hover:text-gray-200'
          }`}
        >
          Projects
        </button>
      </div>

      {/* Tab content */}
      {tab === 'overview' ? (
        <StatsOverview stats={stats} isLoading={isLoading} cost={cost} timeRange={timeRange} />
      ) : (
        <div className="mt-6">
          <ProjectAnalytics timeRange={timeRange} />
        </div>
      )}
    </div>
  )
}

function StatsOverview({
  stats,
  isLoading,
  cost,
  timeRange,
}: {
  stats: RangedStats | null | undefined
  isLoading: boolean
  cost: { totalUSD: number } | null
  timeRange: TimeRangeParams
}) {
  const { data: projectData } = useQuery(projectAnalyticsQuery(timeRange))

  if (isLoading) {
    return (
      <div className="mt-6 space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <div
              key={i}
              className="h-20 animate-pulse rounded-xl bg-gray-900/50"
            />
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <div
              key={i}
              className="h-20 animate-pulse rounded-xl bg-gray-900/50"
            />
          ))}
        </div>
        {Array.from({ length: 3 }).map((_, i) => (
          <div
            key={i}
            className="h-64 animate-pulse rounded-xl bg-gray-900/50"
          />
        ))}
      </div>
    )
  }

  if (!stats) {
    return (
      <div className="py-12 text-center text-sm text-gray-500">
        No stats data found. Check ~/.claude/stats-cache.json
      </div>
    )
  }

  const coverage = stats.rangeCoverage
  const tokenTotals = computeTokenTotals(stats)
  const coverageNote =
    coverage && coverage.daysWithModelBreakdown < coverage.activeDays
      ? `Model breakdown, cache figures and cost cover ${coverage.daysWithModelBreakdown} of ${coverage.activeDays} days in this range (${formatTokenCount(coverage.tokensWithoutBreakdown)} tokens from older days have no per-type split).`
      : undefined
  const totalToolCalls = stats.dailyActivity.reduce(
    (sum, d) => sum + d.toolCallCount,
    0,
  )
  const totalActiveMs =
    projectData?.projects.reduce((sum, p) => sum + p.totalActiveMs, 0) ?? 0
  const projectCount = projectData?.projects.length ?? 0
  const cache = computeCacheEfficiency(stats)
  const dataCoverageNote = buildDataCoverageNote(stats)

  return (
    <>
      {/* Row 1 — Key totals */}
      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <StatCard label="Total Sessions" value={String(stats.totalSessions)} />
        <StatCard
          label="Total Messages"
          value={stats.totalMessages.toLocaleString()}
        />
        <StatCard label="Projects" value={String(projectCount)} />
        <StatCard
          label="Active Time"
          value={formatDuration(totalActiveMs)}
          sub="idle gaps capped at 5 min"
        />
        <StatCard
          label="Longest Session"
          value={formatDuration(stats.longestSession.duration)}
          sub={`${stats.longestSession.messageCount} messages, active time`}
        />
      </div>

      {/* Row 2 — Tokens, cache and cost */}
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <StatCard
          label="Tokens (input + output)"
          value={formatTokenCount(tokenTotals.inputOutput)}
        />
        <StatCard
          label="Tokens (incl. cache)"
          value={formatTokenCount(tokenTotals.includingCache)}
        />
        <StatCard
          label="Cache Hit Ratio"
          value={cache.hitRatio === null ? '—' : `${(cache.hitRatio * 100).toFixed(1)}%`}
          sub={`Read ${formatTokenCount(cache.cacheReadTokens)} · Write ${formatTokenCount(cache.cacheWriteTokens)}`}
        />
        <StatCard
          label="Estimated Cost"
          value={cost ? `~${formatUSD(cost.totalUSD)}` : 'N/A'}
        />
        <StatCard
          label="Tool Calls"
          value={totalToolCalls.toLocaleString()}
        />
      </div>
      {coverageNote && <p className="mt-2 text-xs text-amber-400/80">{coverageNote}</p>}
      {dataCoverageNote && <p className="mt-2 text-xs text-gray-500">{dataCoverageNote}</p>}

      {/* Contribution heatmap */}
      <div className="mt-6">
        <ContributionHeatmap
          dailyActivity={stats.dailyActivity}
          dailyModelTokens={stats.dailyModelTokens}
        />
      </div>

      {/* Charts */}
      <div className="mt-4">
        <ActivityChart data={stats.dailyActivity} />
      </div>

      <div className="mt-4">
        <TokenTrendChart data={stats.dailyModelTokens} />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
        <ModelUsageChart data={stats.modelUsage} />
        <HourlyDistribution hourCounts={stats.hourCounts} />
      </div>

      <div className="mt-4">
        <ModelDetailTable rows={buildModelBreakdown(stats)} note={coverageNote} />
      </div>
      <div className="mt-4"><AttributionCostSection timeRange={timeRange} /></div>
      <div className="mt-4"><SubscriptionValueSection /></div>
    </>
  )
}

function formatDay(date: string): string {
  return format(parseISO(date), 'd MMM yyyy')
}

function buildDataCoverageNote(stats: RangedStats): string | undefined {
  const c = computeDataCoverage(stats)
  if (!c?.statsCache) return undefined
  const parts = [
    `${formatDay(c.statsCache.from)} – ${formatDay(c.statsCache.to)} from Claude Code's stats-cache.json (last updated ${formatDay(c.lastComputedDate)})`,
  ]
  if (c.transcripts) {
    parts.push(
      `${formatDay(c.transcripts.from)} – ${formatDay(c.transcripts.to)} from session transcripts`,
    )
  }
  if (c.gap) parts.push(`no data ${formatDay(c.gap.from)} – ${formatDay(c.gap.to)}`)
  let note = `Data: ${parts.join(' · ')}.`
  if (!stats.rangeCoverage) {
    note +=
      ' Cache writes from stats-cache.json have no 5-minute/1-hour split and are priced at the 5-minute rate.'
  }
  return note
}

function StatCard({
  label,
  value,
  sub,
}: {
  label: string
  value: string
  sub?: string
}) {
  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
      <p className="text-xs text-gray-400">{label}</p>
      <p className="mt-1 text-xl font-bold text-gray-100">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-gray-500">{sub}</p>}
    </div>
  )
}
