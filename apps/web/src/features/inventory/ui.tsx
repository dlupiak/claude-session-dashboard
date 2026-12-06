import type { InventoryItem, InventoryScope } from '@core/inventory'
import { KINDS, SCOPES, type InventoryFilter } from './inventory.types'

const SCOPE_STYLES: Record<InventoryScope, string> = {
  builtin: 'bg-gray-800 text-gray-300 border-gray-700',
  managed: 'bg-red-500/10 text-red-400 border-red-500/30',
  user: 'bg-brand-500/10 text-brand-400 border-brand-500/30',
  project: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30',
  local: 'bg-amber-500/10 text-amber-500 border-amber-500/30',
  plugin: 'bg-purple-500/10 text-purple-400 border-purple-500/30',
  unknown: 'bg-transparent text-gray-500 border-dashed border-gray-600',
}

const STATE_STYLES: Record<InventoryItem['state'], string> = {
  enabled: 'text-emerald-400',
  disabled: 'text-gray-500',
  pending: 'text-amber-400',
  shadowed: 'text-gray-500 line-through',
}

export function ScopeBadge({ scope, pluginId }: { scope: InventoryScope; pluginId?: string }) {
  return (
    <span
      title={pluginId ? `plugin ${pluginId}` : scope === 'unknown' ? 'not configured now' : undefined}
      className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-mono ${SCOPE_STYLES[scope]}`}
    >
      {scope}
    </span>
  )
}

export function StateBadge({ item }: { item: InventoryItem }) {
  const reason = item.shadowedBy ? `overridden by ${item.shadowedBy.scope}` : item.stateReason
  return (
    <span className="text-[10px] font-mono" title={item.stateReason}>
      <span className={STATE_STYLES[item.state]}>{item.state}</span>
      {item.state !== 'enabled' && reason && <span className="ml-1 text-gray-500">({reason})</span>}
    </span>
  )
}

export function ToggleButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded px-2 py-0.5 text-[11px] font-mono transition-colors ${
        active ? 'bg-brand-600 text-white hover:bg-brand-500' : 'bg-gray-800 text-gray-400 hover:text-gray-200'
      }`}
    >
      {children}
    </button>
  )
}

export function FilterBar({
  scopes,
  filter,
  onChange,
}: {
  scopes: InventoryScope[]
  filter: InventoryFilter
  onChange: (f: InventoryFilter) => void
}) {
  const toggleScope = (s: InventoryScope) =>
    onChange({
      ...filter,
      hiddenScopes: filter.hiddenScopes.includes(s) ? filter.hiddenScopes.filter((x) => x !== s) : [...filter.hiddenScopes, s],
    })
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="flex items-center gap-1">
        <span className="mr-1 text-[10px] text-gray-500">Kind</span>
        {(['all', ...KINDS] as const).map((k) => (
          <ToggleButton key={k} active={filter.kind === k} onClick={() => onChange({ ...filter, kind: k })}>
            {k}
          </ToggleButton>
        ))}
      </div>
      <div className="flex items-center gap-1">
        <span className="mr-1 text-[10px] text-gray-500">Scope</span>
        {SCOPES.filter((s) => scopes.includes(s)).map((s) => (
          <ToggleButton key={s} active={!filter.hiddenScopes.includes(s)} onClick={() => toggleScope(s)}>
            {s}
          </ToggleButton>
        ))}
      </div>
    </div>
  )
}

/** Warnings embed paths mid-string; anonymize each home segment. */
export function Warnings({ warnings, anonymizePath }: { warnings: string[]; anonymizePath: (p: string) => string }) {
  if (warnings.length === 0) return null
  return (
    <details className="mt-4 text-xs text-gray-500">
      <summary className="cursor-pointer hover:text-gray-300">
        {warnings.length} config warning{warnings.length === 1 ? '' : 's'}
      </summary>
      <ul className="mt-2 space-y-1 font-mono text-[11px]">
        {warnings.map((w) => (
          <li key={w}>{w.replace(/\/(?:Users|home)\/[^/\s]+/g, (m) => anonymizePath(m))}</li>
        ))}
      </ul>
    </details>
  )
}
