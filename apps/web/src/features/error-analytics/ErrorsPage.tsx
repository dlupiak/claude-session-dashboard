import { useEffect, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts'
import { format, isValid } from 'date-fns'
import { usePrivacy } from '@/features/privacy/PrivacyContext'
import { errorAnalyticsQuery } from './error-analytics.queries'
import { aggregateErrors } from './error-analytics.utils'
import type { ErrorAggregates } from './error-analytics.utils'
import type { ErrorRecord } from './error-analytics.api'
import { ERROR_CATEGORIES } from './error-classifier'
import type { ErrorCategory } from './error-classifier'

const MAX_ROWS = 200
const SEARCH_DEBOUNCE_MS = 250

function formatTime(timestamp: string): string {
  const date = new Date(timestamp)
  return isValid(date) ? format(date, 'MMM d, HH:mm') : '—'
}

function isErrorCategory(value: string): value is ErrorCategory {
  return (ERROR_CATEGORIES as readonly string[]).includes(value)
}

const TICK = { fill: 'var(--color-gray-500)', fontSize: 10 }
const TOOLTIP_STYLE = {
  backgroundColor: 'var(--color-gray-900)',
  border: '1px solid var(--color-gray-700)',
  borderRadius: '8px',
  fontSize: '12px',
}

interface Filters {
  category?: ErrorCategory
  q?: string
}

export function ErrorsPage({
  category,
  q,
  onFiltersChange,
}: {
  category: ErrorCategory | undefined
  q: string
  onFiltersChange: (next: Filters) => void
}) {
  const { data, isLoading, error } = useQuery(errorAnalyticsQuery)
  const records = useMemo(() => data?.errors ?? [], [data])
  const aggregates = useMemo(() => aggregateErrors(records), [records])

  const filtered = useMemo(() => {
    const needle = q.toLowerCase()
    return records.filter(
      (r) => (!category || r.category === category) && (!needle || r.message.toLowerCase().includes(needle)),
    )
  }, [records, category, q])

  return (
    <div>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-100">Errors</h1>
          <p className="mt-1 text-sm text-gray-400">Tool and API errors across your sessions</p>
        </div>
        {data && (
          <span className="rounded bg-gray-800 px-2 py-1 font-mono text-xs text-gray-400">
            total: {records.length.toLocaleString()} errors
          </span>
        )}
      </div>

      {isLoading ? (
        <div className="mt-6 space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="h-72 animate-pulse rounded-xl bg-gray-900/50" />
            <div className="h-72 animate-pulse rounded-xl bg-gray-900/50" />
          </div>
          <div className="h-96 animate-pulse rounded-xl bg-gray-900/50" />
        </div>
      ) : error ? (
        <div className="mt-6 rounded-xl border border-gray-800 bg-gray-900/50 p-4 text-sm text-red-400">
          Failed to load errors: {error.message}
        </div>
      ) : records.length === 0 ? (
        <div className="mt-6 rounded-xl border border-gray-800 bg-gray-900/50 p-8 text-center text-sm text-gray-500">
          No errors found across your sessions
        </div>
      ) : (
        <>
          <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
            <CategoryChart data={aggregates.byCategory} />
            <ErrorTrendChart data={aggregates.byDay} />
          </div>
          <div className="mt-6">
            <ErrorTable
              rows={filtered}
              category={category}
              q={q}
              onFiltersChange={onFiltersChange}
            />
          </div>
        </>
      )}
    </div>
  )
}

function CategoryChart({ data }: { data: ErrorAggregates['byCategory'] }) {
  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
      <h3 className="text-sm font-semibold text-gray-300">Errors by category</h3>
      <div className="mt-4 h-64">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} layout="vertical" margin={{ left: 16 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--color-gray-800)" horizontal={false} />
            <XAxis type="number" tick={TICK} tickLine={false} allowDecimals={false} />
            <YAxis type="category" dataKey="category" tick={TICK} tickLine={false} axisLine={false} width={110} />
            <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: 'var(--color-gray-800)' }} />
            <Bar dataKey="count" name="Errors" fill="#ef4444" radius={[0, 2, 2, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}

function ErrorTrendChart({ data }: { data: ErrorAggregates['byDay'] }) {
  const chartData = data.map((d) => ({ ...d, dateLabel: format(new Date(`${d.date}T00:00:00`), 'MMM d') }))
  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
      <h3 className="text-sm font-semibold text-gray-300">Errors per day</h3>
      <p className="mt-1 text-xs text-gray-500">per day, UTC</p>
      <div className="mt-4 h-64">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={chartData}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--color-gray-800)" />
            <XAxis dataKey="dateLabel" tick={TICK} tickLine={false} />
            <YAxis tick={TICK} tickLine={false} axisLine={false} allowDecimals={false} />
            <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: 'var(--color-gray-800)' }} />
            <Bar dataKey="count" name="Errors" fill="#d97757" radius={[2, 2, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}

function ErrorTable({
  rows,
  category,
  q,
  onFiltersChange,
}: {
  rows: ErrorRecord[]
  category: ErrorCategory | undefined
  q: string
  onFiltersChange: (next: Filters) => void
}) {
  const { privacyMode, anonymizeProjectName } = usePrivacy()
  const visible = rows.slice(0, MAX_ROWS)

  // Local text state so typing isn't driven by the URL (no cursor jumps); synced after a short debounce.
  const [text, setText] = useState(q)
  // Adopt external URL changes (back/forward) during render, not in an effect.
  const [syncedQ, setSyncedQ] = useState(q)
  if (q !== syncedQ) {
    setSyncedQ(q)
    setText(q)
  }
  useEffect(() => {
    if (text === q) return
    const id = setTimeout(() => onFiltersChange({ q: text || undefined }), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(id)
  }, [text, q, onFiltersChange])

  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={category ?? ''}
          onChange={(e) => {
            const value = e.target.value
            onFiltersChange({ category: isErrorCategory(value) ? value : undefined })
          }}
          className="rounded-lg border border-gray-800 bg-gray-950 px-2 py-1.5 text-xs text-gray-300 focus:border-brand-500 focus:outline-none"
          aria-label="Filter by category"
        >
          <option value="">All categories</option>
          {ERROR_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <input
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Search message…"
          className="w-64 rounded-lg border border-gray-800 bg-gray-950 px-2 py-1.5 text-xs text-gray-300 placeholder:text-gray-600 focus:border-brand-500 focus:outline-none"
          aria-label="Search error messages"
        />
        <span className="ml-auto text-xs text-gray-500">
          Showing {visible.length} of {rows.length.toLocaleString()}
        </span>
      </div>

      {rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-gray-500">No errors match your filters</p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-gray-800 text-gray-500">
              <tr>
                <th className="py-2 pr-3 font-medium">Time</th>
                <th className="py-2 pr-3 font-medium">Session</th>
                <th className="py-2 pr-3 font-medium">Tool</th>
                <th className="min-w-64 py-2 pr-3 font-medium">Message</th>
                <th className="py-2 font-medium">Category</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800">
              {visible.map((r, i) => (
                <tr key={`${r.sessionId}-${r.timestamp}-${i}`} className="align-top">
                  <td className="whitespace-nowrap py-2 pr-3 font-mono text-gray-500">
                    {formatTime(r.timestamp)}
                  </td>
                  <td className="whitespace-nowrap py-2 pr-3">
                    <Link
                      to="/sessions/$sessionId"
                      params={{ sessionId: r.sessionId }}
                      search={{ project: r.projectPath }}
                      className="text-brand-400 hover:underline"
                    >
                      {privacyMode ? anonymizeProjectName(r.projectName) : r.projectName}
                      <span className="text-gray-500"> · {r.sessionId.slice(0, 8)}</span>
                    </Link>
                  </td>
                  <td className="whitespace-nowrap py-2 pr-3 font-mono text-gray-300">{r.toolName ?? 'API'}</td>
                  <td className="py-2 pr-3 text-gray-400">
                    {privacyMode ? (
                      <p className="italic text-gray-600">(hidden in privacy mode)</p>
                    ) : (
                      <p className="line-clamp-2 break-words font-mono" title={r.message}>
                        {r.message}
                      </p>
                    )}
                  </td>
                  <td className="whitespace-nowrap py-2">
                    <span className="rounded bg-gray-800 px-1.5 py-0.5 font-mono text-[10px] text-gray-400">
                      {r.category}
                    </span>
                    {r.retries !== undefined && r.retries > 0 && (
                      <span className="ml-1.5 text-[10px] text-gray-500">
                        retried {r.retries} {r.retries === 1 ? 'time' : 'times'}
                      </span>
                    )}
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
