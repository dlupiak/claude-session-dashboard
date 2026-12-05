import { useQuery } from '@tanstack/react-query'
import { projectAnalyticsQuery } from './project-analytics.queries'
import { ProjectTable } from './ProjectTable'
import { formatDuration } from '@/lib/utils/format'
import { usePrivacy } from '@/features/privacy/PrivacyContext'
import type { TimeRangeParams } from '@/lib/filters/time-range'

export function ProjectAnalytics({ timeRange }: { timeRange: TimeRangeParams }) {
  const { anonymizeProjectName } = usePrivacy()
  const { data, isLoading } = useQuery(projectAnalyticsQuery(timeRange))

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div
              key={i}
              className="h-20 animate-pulse rounded-xl bg-gray-900/50"
            />
          ))}
        </div>
        <div className="h-64 animate-pulse rounded-xl bg-gray-900/50" />
      </div>
    )
  }

  const projects = data?.projects ?? []

  if (projects.length === 0) {
    return (
      <div className="py-12 text-center text-sm text-gray-500">
        No projects found. Sessions will appear here once scanned.
      </div>
    )
  }

  const totalSessions = projects.reduce((sum, p) => sum + p.totalSessions, 0)
  const totalActiveMs = projects.reduce((sum, p) => sum + p.totalActiveMs, 0)

  // Most active project by session count
  const mostActive = projects.reduce((max, p) =>
    p.totalSessions > max.totalSessions ? p : max,
  )

  return (
    <div className="space-y-6">
      {/* Summary cards */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <SummaryCard label="Total Projects" value={String(projects.length)} />
        <SummaryCard
          label="Total Sessions"
          value={totalSessions.toLocaleString()}
        />
        <SummaryCard
          label="Active Time"
          value={formatDuration(totalActiveMs)}
          sub="idle gaps capped at 5 min"
        />
        <SummaryCard
          label="Most Active"
          value={anonymizeProjectName(mostActive.projectName)}
          sub={`${mostActive.totalSessions} sessions`}
        />
      </div>

      {/* Project table */}
      <ProjectTable projects={projects} />
    </div>
  )
}

function SummaryCard({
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
      <p className="mt-1 truncate text-xl font-bold text-gray-100">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-gray-500">{sub}</p>}
    </div>
  )
}
