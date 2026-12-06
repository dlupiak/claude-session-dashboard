import { useState, useMemo } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { formatDuration, formatRelativeTime, formatTokenCount, formatUSD } from '@/lib/utils/format'
import { ACTIVE_TIME_HINT } from '@/lib/utils/active-time'
import { usePrivacy } from '@/features/privacy/PrivacyContext'
import { settingsQuery } from '@/features/settings/settings.queries'
import { calculateSessionCost, getMergedPricing } from '@/features/cost-estimation/cost-calculator'
import type { ProjectAnalytics } from './project-analytics.api'

type SortField = 'projectName' | 'totalSessions' | 'totalMessages' | 'outputTokens' | 'estCost' | 'totalActiveMs' | 'lastSessionAt'
type SortDir = 'asc' | 'desc'

interface ProjectTableProps {
  projects: ProjectAnalytics[]
}

const COLUMNS: { key: SortField; label: string; align?: 'right'; title?: string }[] = [
  { key: 'projectName', label: 'Project' },
  { key: 'totalSessions', label: 'Sessions', align: 'right' },
  { key: 'totalMessages', label: 'Messages', align: 'right' },
  { key: 'outputTokens', label: 'Output Tokens', align: 'right' },
  { key: 'estCost', label: 'Est. Cost', align: 'right' },
  { key: 'totalActiveMs', label: 'Active time', align: 'right', title: ACTIVE_TIME_HINT },
  { key: 'lastSessionAt', label: 'Last Active', align: 'right' },
]

export function ProjectTable({ projects }: ProjectTableProps) {
  const { anonymizeProjectName } = usePrivacy()
  const [sortField, setSortField] = useState<SortField>('lastSessionAt')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const { data: settings } = useQuery(settingsQuery)

  // projectPath -> estimated USD; null while settings load
  const costs = useMemo(() => {
    if (!settings) return null
    const table = getMergedPricing(settings)
    return new Map(projects.map((p) => [p.projectPath, calculateSessionCost(p.tokensByModel, table).totalUSD]))
  }, [projects, settings])

  const sorted = useMemo(() => {
    const copy = [...projects]
    copy.sort((a, b) => {
      let cmp = 0
      switch (sortField) {
        case 'projectName':
          cmp = a.projectName.localeCompare(b.projectName)
          break
        case 'totalSessions':
          cmp = a.totalSessions - b.totalSessions
          break
        case 'totalMessages':
          cmp = a.totalMessages - b.totalMessages
          break
        case 'outputTokens':
          cmp = a.outputTokens - b.outputTokens
          break
        case 'estCost':
          cmp = (costs?.get(a.projectPath) ?? 0) - (costs?.get(b.projectPath) ?? 0)
          break
        case 'totalActiveMs':
          cmp = a.totalActiveMs - b.totalActiveMs
          break
        case 'lastSessionAt':
          cmp = a.lastSessionAt.localeCompare(b.lastSessionAt)
          break
      }
      return sortDir === 'asc' ? cmp : -cmp
    })
    return copy
  }, [projects, sortField, sortDir, costs])

  function handleSort(field: SortField) {
    if (field === sortField) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortField(field)
      setSortDir('desc')
    }
  }

  function renderSortIndicator(field: SortField) {
    if (field !== sortField) return null
    return <span className="ml-1">{sortDir === 'asc' ? '\u25B2' : '\u25BC'}</span>
  }

  return (
    <div className="overflow-x-auto rounded-xl border border-gray-800 bg-gray-900/50">
      <table className="w-full">
        <thead>
          <tr className="border-b border-gray-800">
            {COLUMNS.map((col) => (
              <th
                key={col.key}
                onClick={() => handleSort(col.key)}
                title={col.title}
                className={`cursor-pointer px-4 py-3 text-xs font-medium text-gray-400 hover:text-gray-200 ${
                  col.align === 'right' ? 'text-right' : 'text-left'
                }`}
              >
                {col.label}
                {renderSortIndicator(col.key)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((project) => (
            <tr
              key={project.projectPath}
              className="border-b border-gray-800/50 transition-colors hover:bg-gray-800/30"
            >
              <td className="px-4 py-3">
                <Link
                  to="/sessions"
                  search={{ project: project.projectName }}
                  className="text-sm text-brand-500 hover:underline"
                >
                  {anonymizeProjectName(project.projectName)}
                </Link>
                {project.worktrees > 0 && (
                  <span title="Git worktree sessions grouped under this repo" className="ml-2 text-[10px] text-gray-500">
                    +{project.worktrees} {project.worktrees === 1 ? 'worktree' : 'worktrees'}
                  </span>
                )}
                {project.activeSessions > 0 && (
                  <span className="ml-2 rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
                    {project.activeSessions} active
                  </span>
                )}
              </td>
              <td className="px-4 py-3 text-right font-mono text-sm text-gray-300">
                {project.totalSessions}
              </td>
              <td className="px-4 py-3 text-right font-mono text-sm text-gray-300">
                {project.totalMessages.toLocaleString()}
              </td>
              <td className="px-4 py-3 text-right font-mono text-sm text-gray-300">
                {formatTokenCount(project.outputTokens)}
              </td>
              <td className="px-4 py-3 text-right font-mono text-sm text-gray-300">
                {costs ? `~${formatUSD(costs.get(project.projectPath) ?? 0)}` : '\u2014'}
              </td>
              <td className="px-4 py-3 text-right font-mono text-sm text-gray-300">
                {formatDuration(project.totalActiveMs)}
              </td>
              <td className="px-4 py-3 text-right text-sm text-gray-400">
                {formatRelativeTime(project.lastSessionAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
