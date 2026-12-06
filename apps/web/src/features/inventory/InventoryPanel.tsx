import { useState } from 'react'
import type { InventoryRow } from '@core/inventory'
import { formatDateTime, formatTokenCount, formatUSD } from '@/lib/utils/format'
import { usePrivacy } from '@/features/privacy/PrivacyContext'
import type { SessionInventory } from './inventory.server'
import { FilterBar, ScopeBadge, StateBadge, Warnings } from './ui'
import { anonymizeInventoryText, itemSource, matchesFilter, type InventoryFilter } from './inventory.types'

const TH = 'px-3 py-2 text-left text-[11px] font-medium text-gray-400'
const TD = 'px-3 py-1.5 text-xs text-gray-300'

function time(iso: string | null): string {
  return iso ? formatDateTime(iso) : '—'
}

function UsedTable({ rows }: { rows: InventoryRow[] }) {
  return (
    <table aria-label="Used in session" className="w-full">
      <thead>
        <tr className="border-b border-gray-800">
          {['Name', 'Kind', 'Scope (now)', 'Count', 'First use', 'Last use', 'Tokens in attributed requests', 'Cost'].map((h) => (
            <th key={h} className={TH}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.kind}:${r.name}`} className="border-b border-gray-800/50">
            <td className={`${TD} font-mono text-gray-100`}>{r.name}</td>
            <td className={TD}>{r.kind}</td>
            <td className={TD}><ScopeBadge scope={r.scope} pluginId={r.configured?.plugin?.id} /></td>
            <td className={`${TD} font-mono`}>
              {r.used?.count}
              {r.used?.typed ? <span className="ml-1 text-gray-500" title="typed as slash command">({r.used.typed} typed)</span> : null}
            </td>
            <td className={`${TD} text-gray-400`}>{time(r.used?.firstUse ?? null)}</td>
            <td className={`${TD} text-gray-400`}>{time(r.used?.lastUse ?? null)}</td>
            <td className={`${TD} font-mono`}>{r.used?.tokens != null ? formatTokenCount(r.used.tokens) : '—'}</td>
            <td className={`${TD} font-mono`}>{r.used?.costUsd != null ? `~${formatUSD(r.used.costUsd)}` : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function AvailableTable({ label, rows, anonymizePath }: { label: string; rows: InventoryRow[]; anonymizePath: (p: string) => string }) {
  return (
    <table aria-label={label} className="w-full">
      <thead>
        <tr className="border-b border-gray-800">
          {['Name', 'Kind', 'Scope (now)', 'State (now)', 'Source', 'MCP', 'Tools used'].map((h) => (
            <th key={h} className={TH}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const c = r.configured
          const tools = Object.entries(r.used?.tools ?? {})
          return (
            <tr key={`${r.kind}:${r.name}`} className="border-b border-gray-800/50">
              <td className={`${TD} font-mono text-gray-100`} title={c?.description}>{r.name}</td>
              <td className={TD}>{r.kind}</td>
              <td className={TD}><ScopeBadge scope={r.scope} pluginId={c?.plugin?.id} /></td>
              <td className={TD}>{c ? <StateBadge item={c} /> : <span className="whitespace-nowrap text-[10px] text-gray-500">not configured now</span>}</td>
              <td className={`${TD} max-w-56 truncate font-mono text-[10px] text-gray-500`} title={c ? itemSource(c, anonymizePath) : r.sourceNote}>
                {c ? itemSource(c, anonymizePath) : (r.sourceNote ?? '—')}
              </td>
              <td className={`${TD} font-mono text-[10px]`}>
                {c?.mcp ? (
                  <>
                    <span className="text-gray-500">{c.mcp.transport}</span> <span>{c.mcp.endpoint}</span>
                  </>
                ) : null}
              </td>
              <td className={`${TD} font-mono text-[10px] text-gray-400`}>
                {tools.map(([t, n]) => `${c?.mcp && t.startsWith(c.mcp.toolPrefix) ? t.slice(c.mcp.toolPrefix.length) : t} ×${n}`).join(', ')}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function AvailableSection({ title, note, rows, anonymize }: { title: string; note?: string; rows: InventoryRow[]; anonymize: (p: string) => string }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-gray-800 bg-gray-900/50 p-4">
      <h3 className="text-sm font-semibold text-gray-300">
        {title} ({rows.length})
      </h3>
      {note && <p className="mt-0.5 text-[10px] text-gray-500">{note}</p>}
      <div className="mt-2">
        <AvailableTable label={title} rows={rows} anonymizePath={anonymize} />
      </div>
    </div>
  )
}

export function InventoryPanel({ data }: { data: SessionInventory }) {
  const { privacyMode, anonymizeProjectName, anonymizeBranch } = usePrivacy()
  const [filter, setFilter] = useState<InventoryFilter>({ kind: 'all', hiddenScopes: [] })
  const scopes = [...new Set(data.rows.map((r) => r.scope))]
  const visible = data.rows.filter((r) => matchesFilter(r, filter))
  const used = visible.filter((r) => r.used).sort((a, b) => (b.used?.count ?? 0) - (a.used?.count ?? 0))
  const anon = (text: string) => (privacyMode ? anonymizeInventoryText(text, data.projectPath, anonymizeProjectName(data.projectName)) : text)

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
        <p className="text-xs text-gray-400">
          <span className="text-gray-300">Used in session:</span> from the transcript
        </p>
        <p className="mt-0.5 text-xs text-gray-400">
          <span className="text-gray-300">Configured now:</span> read {formatDateTime(data.resolvedAt)}; may differ from when
          this session ran
        </p>
        {data.worktree && (
          <p className="mt-0.5 text-xs text-gray-400">
            {`Worktree ${anonymizeBranch(data.worktree.name)} of ${anonymizeProjectName(data.worktree.repoName)}; configured now is read from the worktree checkout`}
          </p>
        )}
        {!data.projectResolved && (
          <p className="mt-2 text-xs text-amber-400">Project directory not recorded in transcript; showing user/global config only</p>
        )}
        {!data.availabilityRecorded && (
          <p className="mt-2 text-xs text-amber-400">
            This transcript does not record what was available at session start; Available shows today's config.
          </p>
        )}
        <div className="mt-3">
          <FilterBar scopes={scopes} filter={filter} onChange={setFilter} />
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-gray-800 bg-gray-900/50 p-4">
        <h3 className="text-sm font-semibold text-gray-300">Used ({used.length})</h3>
        {used.length === 0 ? (
          <p className="mt-2 text-xs text-gray-500">No skills, agents or MCP servers used.</p>
        ) : (
          <div className="mt-2">
            <UsedTable rows={used} />
          </div>
        )}
      </div>

      {data.availabilityRecorded ? (
        <>
          <AvailableSection
            title="Listed in session"
            note="Listed to the model at some point in the session (later removals not subtracted)."
            rows={visible.filter((r) => r.listedInSession)}
            anonymize={anon}
          />
          <AvailableSection
            title="Configured now, not listed in session"
            rows={visible.filter((r) => r.configured && r.listedInSession === false)}
            anonymize={anon}
          />
        </>
      ) : (
        <AvailableSection title="Available" rows={visible.filter((r) => r.configured)} anonymize={anon} />
      )}

      <Warnings warnings={data.warnings} anonymize={anon} />
    </div>
  )
}
