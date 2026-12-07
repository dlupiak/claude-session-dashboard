import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { formatDateTime } from '@/lib/utils/format'
import { usePrivacy } from '@/features/privacy/PrivacyContext'
import { globalInventoryQuery } from './inventory.queries'
import { FilterBar, ScopeBadge, StateBadge, Warnings } from './ui'
import { anonymizeInventoryText, itemSource, matchesFilter, type InventoryFilter } from './inventory.types'

const TH = 'px-3 py-2 text-left text-[11px] font-medium text-gray-400'
const TD = 'px-3 py-1.5 text-xs text-gray-300'

export function GlobalInventoryView({ onSelectProject }: { onSelectProject: (projectPath: string) => void }) {
  const { data, isLoading, error } = useQuery(globalInventoryQuery)
  const { privacyMode, anonymizeProjectName } = usePrivacy()
  const [filter, setFilter] = useState<InventoryFilter>({ kind: 'all', hiddenScopes: [] })

  if (isLoading) return <div className="h-64 animate-pulse rounded-xl bg-gray-900/50" />
  if (error || !data) return <p className="text-sm text-red-400">Failed to load inventory: {error?.message ?? 'no data'}</p>

  const anon = (text: string) => (privacyMode ? anonymizeInventoryText(text, '', '') : text)
  const items = data.items.filter((i) => matchesFilter(i, filter))

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-gray-400">
            User, managed and user-enabled plugin items. Configured now: read {formatDateTime(data.resolvedAt)}.
            Usage from the last 20 sessions of the 30 most recent projects.
          </p>
          <label className="flex items-center gap-2 text-xs text-gray-400">
            Project
            <select
              value=""
              onChange={(e) => e.target.value && onSelectProject(e.target.value)}
              className="rounded border border-gray-800 bg-gray-950 px-2 py-1 text-xs text-gray-200 focus:border-brand-500 focus:ring-brand-500"
            >
              <option value="">Select a project…</option>
              {data.projects.map((p) => (
                <option key={p.projectPath} value={p.projectPath}>
                  {anonymizeProjectName(p.projectName)} ({p.sessionCount})
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="mt-3">
          <FilterBar scopes={[...new Set(data.items.map((i) => i.scope))]} filter={filter} onChange={setFilter} />
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-gray-800 bg-gray-900/50 p-4">
        <table aria-label="Global inventory" className="w-full">
          <thead>
            <tr className="border-b border-gray-800">
              {['Name', 'Kind', 'Scope', 'State', 'Source', 'Used in projects'].map((h) => (
                <th key={h} className={TH}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((it, i) => (
              // same kind/name/source can repeat (e.g. a plugin skill and command of one name)
              <tr key={`${it.kind}:${it.name}:${it.source}:${i}`} className="border-b border-gray-800/50">
                <td className={`${TD} font-mono text-gray-100`} title={it.description}>{it.name}</td>
                <td className={TD}>{it.kind}</td>
                <td className={TD}><ScopeBadge scope={it.scope} pluginId={it.plugin?.id} /></td>
                <td className={TD}><StateBadge item={it} /></td>
                <td className={`${TD} max-w-56 truncate font-mono text-[10px] text-gray-500`} title={itemSource(it, anon)}>
                  {itemSource(it, anon)}
                </td>
                <td className={TD}>
                  {it.usedInProjects.length === 0 ? (
                    <span className="text-gray-500">{'—'}</span>
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      {it.usedInProjects.map((p) => (
                        <button
                          key={p.projectPath}
                          type="button"
                          onClick={() => onSelectProject(p.projectPath)}
                          className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] font-mono text-gray-300 hover:text-brand-400"
                        >
                          {anonymizeProjectName(p.projectName)} ×{p.count}
                        </button>
                      ))}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Warnings warnings={data.warnings} anonymize={anon} />
    </div>
  )
}
