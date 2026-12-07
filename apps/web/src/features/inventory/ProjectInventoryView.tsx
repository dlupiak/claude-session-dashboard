import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { format } from 'date-fns'
import { formatDateTime } from '@/lib/utils/format'
import { usePrivacy } from '@/features/privacy/PrivacyContext'
import { projectInventoryQuery } from './inventory.queries'
import { anonymizeInventoryText, matchesFilter, rowKey, type InventoryFilter, type MatrixCell } from './inventory.types'
import { FilterBar, ScopeBadge, ToggleButton, Warnings } from './ui'

const N_OPTIONS = [10, 20, 50] as const

const CELL: Record<MatrixCell, { glyph: string; className: string; title: string }> = {
  used: { glyph: '●', className: 'text-brand-400', title: 'used' },
  listed: { glyph: '○', className: 'text-gray-400', title: 'listed at some point in session, not used' },
  none: { glyph: '·', className: 'text-gray-600', title: 'not listed' },
  unknown: { glyph: '?', className: 'text-gray-600', title: 'not recorded' },
}

export function ProjectInventoryView({
  projectPath,
  n,
  onChangeN,
}: {
  projectPath: string
  n: number
  onChangeN: (n: number) => void
}) {
  const { data, isLoading, error } = useQuery(projectInventoryQuery(projectPath, n))
  const { privacyMode, anonymizeProjectName } = usePrivacy()
  const [filter, setFilter] = useState<InventoryFilter>({ kind: 'all', hiddenScopes: [] })

  if (isLoading) return <div className="h-64 animate-pulse rounded-xl bg-gray-900/50" />
  if (error || !data) return <p className="text-sm text-red-400">Failed to load inventory: {error?.message ?? 'no data'}</p>

  const rows = data.rows.filter((r) => matchesFilter(r, filter))
  const unused = data.unused.filter((r) => matchesFilter(r, filter))
  const anon = (text: string) => (privacyMode ? anonymizeInventoryText(text, data.configPath, anonymizeProjectName(data.projectName)) : text)

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
        <h2 className="text-sm font-semibold text-gray-300">{anonymizeProjectName(data.projectName)}</h2>
        {data.projectResolved ? (
          <p className="mt-0.5 font-mono text-[10px] text-gray-500">{anon(data.configPath)}</p>
        ) : (
          <p className="mt-0.5 text-xs text-amber-400">Project directory not recorded in transcripts; showing user/global config only</p>
        )}
        <p className="mt-1 text-xs text-gray-400">
          Configured now: read {formatDateTime(data.resolvedAt)}. Usage and listings from each session transcript.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1">
            <span className="mr-1 text-[10px] text-gray-500">Sessions</span>
            {N_OPTIONS.map((o) => (
              <ToggleButton key={o} active={n === o} onClick={() => onChangeN(o)}>
                {String(o)}
              </ToggleButton>
            ))}
          </div>
          <FilterBar scopes={[...new Set(data.rows.map((r) => r.scope))]} filter={filter} onChange={setFilter} />
        </div>
        <p className="mt-2 text-[10px] text-gray-500">
          {Object.values(CELL).map((c) => (
            <span key={c.title} className="mr-3">
              <span className={c.className}>{c.glyph}</span> {c.title}
            </span>
          ))}
        </p>
      </div>

      <div className="overflow-x-auto rounded-xl border border-gray-800 bg-gray-900/50 p-4">
        <table aria-label="Inventory by session" className="text-xs">
          <thead>
            <tr className="border-b border-gray-800">
              <th className="px-2 py-2 text-left text-[11px] font-medium text-gray-400">Item</th>
              <th className="px-2 py-2 text-left text-[11px] font-medium text-gray-400">Scope (now)</th>
              {data.sessions.map((s) => (
                <th key={s.sessionId} className="px-1 py-2 text-[10px] font-normal text-gray-500">
                  <Link
                    to="/sessions/$sessionId"
                    params={{ sessionId: s.sessionId }}
                    search={{ project: s.projectPath, tab: 'inventory' }}
                    title={`${formatDateTime(s.startedAt)} · ${s.sessionId.slice(0, 8)}`}
                    className="hover:text-brand-400"
                  >
                    {format(new Date(s.startedAt), 'M/d')}
                  </Link>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={rowKey(r)} className="border-b border-gray-800/50">
                <td className="whitespace-nowrap px-2 py-1 font-mono text-gray-100">
                  <span className="mr-1 text-[10px] text-gray-500">{r.kind}</span>
                  {r.name}
                </td>
                <td className="px-2 py-1"><ScopeBadge scope={r.scope} pluginId={r.configured?.plugin?.id} /></td>
                {(data.matrix[rowKey(r)] ?? []).map((cell, i) => (
                  <td key={data.sessions[i].sessionId} title={CELL[cell].title} className={`px-1 py-1 text-center ${CELL[cell].className}`}>
                    {CELL[cell].glyph}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
        <h3 className="text-sm font-semibold text-gray-300">Unused but loaded ({unused.length})</h3>
        <p className="mt-0.5 text-[10px] text-gray-500">
          Listed at some point in at least one of these sessions (or, when no session recorded listings, enabled now), and
          used by none of them.
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {unused.map((r) => (
            <span key={rowKey(r)} className="inline-flex items-center gap-1 rounded bg-gray-800 px-1.5 py-0.5 text-[10px] font-mono text-gray-300">
              {r.kind} {r.name} <ScopeBadge scope={r.scope} pluginId={r.configured?.plugin?.id} />
            </span>
          ))}
        </div>
      </div>

      <Warnings warnings={data.warnings} anonymize={anon} />
    </div>
  )
}
