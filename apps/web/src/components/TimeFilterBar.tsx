import { useNavigate, useSearch } from '@tanstack/react-router'
import { TIME_RANGE_PRESETS, buildFilterSearch, localTimeZone } from '@/lib/filters/time-range'
import type { TimeFilterSearch, TimeRangePreset } from '@/lib/filters/time-range'

const PRESET_LABELS: Record<TimeRangePreset, string> = {
  '24h': '24h',
  '7d': '7d',
  '30d': '30d',
  all: 'All time',
}

const DATE_INPUT_CLASS =
  'rounded-lg border border-gray-700 bg-gray-800/50 px-2 py-1 text-xs text-gray-200 outline-none [color-scheme:dark] focus:border-brand-500'

export function TimeFilterBar({ showHideEmpty }: { showHideEmpty: boolean }) {
  const { range, from, to, hideEmpty } = useSearch({ from: '/_dashboard' })
  const navigate = useNavigate()
  const hasCustom = Boolean(from || to)

  function update(patch: Partial<TimeFilterSearch>) {
    navigate({
      to: '.',
      search: (prev) => buildFilterSearch(prev, patch),
    })
  }

  return (
    <div
      data-testid="time-filter-bar"
      className="sticky top-0 z-10 -mx-6 -mt-6 mb-6 flex flex-wrap items-center gap-3 border-b border-gray-800 bg-gray-950/95 px-6 py-3 backdrop-blur"
    >
      <div role="group" aria-label="Time range" className="flex rounded-lg border border-gray-700 text-xs">
        {TIME_RANGE_PRESETS.map((p, i) => {
          const active = !hasCustom && (range === p || (p === 'all' && range === undefined))
          return (
            <button
              key={p}
              type="button"
              aria-pressed={active}
              onClick={() => update({ range: p })}
              className={`px-3 py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand-500 ${
                active ? 'bg-gray-700 text-gray-100' : 'text-gray-400 hover:text-gray-200'
              } ${i === 0 ? 'rounded-l-lg' : ''} ${i === TIME_RANGE_PRESETS.length - 1 ? 'rounded-r-lg' : ''}`}
            >
              {PRESET_LABELS[p]}
            </button>
          )
        })}
      </div>

      <label className="flex items-center gap-1.5 text-xs text-gray-400">
        From
        <input
          type="date"
          aria-label="From date"
          key={from ?? ''}
          defaultValue={from ?? ''}
          onChange={(e) => {
            if (e.currentTarget.validity.badInput) return
            update({ from: e.currentTarget.value || undefined })
          }}
          className={DATE_INPUT_CLASS}
        />
      </label>
      <label className="flex items-center gap-1.5 text-xs text-gray-400">
        To
        <input
          type="date"
          aria-label="To date"
          key={to ?? ''}
          defaultValue={to ?? ''}
          onChange={(e) => {
            if (e.currentTarget.validity.badInput) return
            update({ to: e.currentTarget.value || undefined })
          }}
          className={DATE_INPUT_CLASS}
        />
      </label>

      <span suppressHydrationWarning className="text-[10px] text-gray-500">Times in {localTimeZone()}</span>

      {showHideEmpty && (
        <label className="ml-auto flex items-center gap-1.5 text-xs text-gray-400">
          <input
            type="checkbox"
            checked={hideEmpty ?? false}
            onChange={(e) => update({ hideEmpty: e.target.checked })}
            className="accent-brand-600"
          />
          Hide empty sessions
        </label>
      )}
    </div>
  )
}
