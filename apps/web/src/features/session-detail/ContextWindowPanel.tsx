import { Fragment, useState } from 'react'
import {
  AreaChart,
  Area,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
  Tooltip,
} from 'recharts'
import type {
  ContextUsageItem,
  ContextUsageReport,
  ContextWindowData,
  RequestRecord,
  TokenUsage,
} from '@/lib/parsers/types'
import { formatDateTime, formatTokenCount } from '@/lib/utils/format'
import { countByEffort } from './effort'

interface Props {
  contextWindow: ContextWindowData | null
  tokens: TokenUsage
  requests?: RequestRecord[]
  /** Hide memory-file directories (home dir, username); show basenames only. */
  privacyMode?: boolean
}

export function ContextWindowPanel({ contextWindow, tokens, requests = [], privacyMode = false }: Props) {
  const [showTokenDetails, setShowTokenDetails] = useState(false)

  if (!contextWindow) {
    return <TokenFallback tokens={tokens} requests={requests} />
  }

  const {
    contextLimit,
    modelName,
    firstRequestSize,
    currentContextSize,
    messagesEstimate,
    freeSpace,
    usagePercent,
    snapshots,
    compactions,
    autoCompactWindow,
  } = contextWindow

  const systemPct = (firstRequestSize / contextLimit) * 100
  const messagesPct = (messagesEstimate / contextLimit) * 100
  const freePct = Math.max(0, 100 - systemPct - messagesPct)

  const shortModel = modelName
    .replace(/^claude-/, '')
    .split('-202')[0]

  const chartData = snapshots.map((s) => ({
    turn: s.turnIndex,
    context: s.contextSize,
  }))

  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-gray-300">Context Window</h3>
        <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] font-mono text-gray-400">
          {shortModel}
        </span>
      </div>
      {contextWindow.reported ? (
        <ReportedBreakdown
          report={contextWindow.reported}
          latestEstimate={snapshots.length > 0 ? currentContextSize : undefined}
          privacyMode={privacyMode}
        />
      ) : (
        <>
        <div className="mt-1 flex items-baseline gap-1">
          <span className="text-2xl font-bold text-gray-100">
            {formatTokenCount(currentContextSize)}
          </span>
          <span className="text-sm text-gray-500">
            / {formatTokenCount(contextLimit)}
          </span>
          <span className="text-sm text-gray-400">
            ({usagePercent}%)
          </span>
        </div>
        <p className="text-[10px] text-gray-500">~estimated from token usage</p>

        {/* Usage bar */}
        <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-gray-800">
          <div
            className="bg-purple-500"
            style={{ width: `${systemPct}%` }}
            title={`First request: ~${formatTokenCount(firstRequestSize)}`}
          />
          <div
            className="bg-brand-500"
            style={{ width: `${messagesPct}%` }}
            title={`Messages: ~${formatTokenCount(messagesEstimate)}`}
          />
          {freePct > 0 && (
            <div className="bg-gray-700" style={{ width: `${freePct}%` }} />
          )}
        </div>

        {/* Legend */}
        <div className="mt-1 flex gap-3 text-[10px] text-gray-500">
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-sm bg-purple-500" />
            system
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-sm bg-brand-500" />
            messages
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-sm bg-gray-700" />
            free
          </span>
        </div>

        {/* Category breakdown */}
        <div className="mt-3 space-y-1.5">
          <CategoryRow
            label="First request"
            title="System prompt, tools and the first user message"
            value={firstRequestSize}
            total={contextLimit}
            color="bg-purple-500"
            prefix="~"
          />
          <CategoryRow
            label="Messages"
            value={messagesEstimate}
            total={contextLimit}
            color="bg-brand-500"
            prefix="~"
          />
          <CategoryRow
            label="Free space"
            value={freeSpace}
            total={contextLimit}
            color="bg-gray-600"
          />
        </div>

        </>
      )}

      {/* Sparkline */}
      {chartData.length > 1 && (
        <div className="mt-3">
          <p className="mb-1 text-[10px] text-gray-500">Context growth</p>
          <ResponsiveContainer width="100%" height={96}>
            <AreaChart data={chartData}>
              <defs>
                <linearGradient id="contextGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#d97757" stopOpacity={0.3} />
                  <stop offset="100%" stopColor="#d97757" stopOpacity={0.05} />
                </linearGradient>
              </defs>
              <XAxis
                dataKey="turn"
                type="number"
                domain={['dataMin', 'dataMax']}
                hide
              />
              <YAxis
                domain={[0, contextLimit]}
                hide
              />
              <Tooltip
                contentStyle={{
                  background: 'var(--color-gray-900)',
                  border: '1px solid var(--color-gray-700)',
                  borderRadius: '8px',
                  fontSize: '11px',
                }}
                labelFormatter={(v) => `Turn ${v}`}
                formatter={(v) => [formatTokenCount(v as number), 'Context']}
              />
              <ReferenceLine
                y={contextLimit}
                stroke="#ef4444"
                strokeDasharray="4 4"
                strokeOpacity={0.5}
              />
              {autoCompactWindow !== undefined && autoCompactWindow < contextLimit && (
                <ReferenceLine
                  y={autoCompactWindow}
                  stroke="#f59e0b"
                  strokeDasharray="2 4"
                  strokeOpacity={0.6}
                />
              )}
              {compactions.map((c, i) => (
                <ReferenceLine
                  key={`${c.timestamp}-${i}`}
                  x={c.turnIndex}
                  stroke="#38bdf8"
                  strokeDasharray="3 3"
                  strokeOpacity={0.7}
                />
              ))}
              <Area
                type="stepAfter"
                dataKey="context"
                stroke="#d97757"
                fill="url(#contextGrad)"
                strokeWidth={1.5}
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}

      {autoCompactWindow !== undefined && (
        <p className="mt-1 text-[10px] text-gray-500">
          Auto-compact window (settings):{' '}
          <span className="font-mono text-amber-400">{formatTokenCount(autoCompactWindow)}</span>
        </p>
      )}

      {compactions.length > 0 && (
        <div className="mt-2">
          <p className="text-[10px] text-gray-500">Compactions: {compactions.length}</p>
          <ul className="mt-0.5 space-y-0.5">
            {compactions.map((c, i) => (
              <li key={`${c.timestamp}-${i}`} className="text-[10px] font-mono text-sky-400">
                {c.trigger} · {formatTokenCount(c.preTokens)} → {formatTokenCount(c.postTokens)}
                {c.timestamp && <span className="text-gray-500"> · {formatDateTime(c.timestamp)}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Collapsible token details */}
      <button
        onClick={() => setShowTokenDetails(!showTokenDetails)}
        className="mt-3 flex w-full items-center gap-1 text-xs text-gray-400 hover:text-gray-300 transition-colors"
      >
        <span className="text-[10px]">{showTokenDetails ? '\u25BE' : '\u25B8'}</span>
        Token Details
      </button>

      {showTokenDetails && <TokenBreakdown tokens={tokens} requests={requests} />}
    </div>
  )
}

const USED_COLORS = [
  'bg-purple-500',
  'bg-sky-500',
  'bg-amber-500',
  'bg-emerald-500',
  'bg-pink-500',
  'bg-teal-500',
  'bg-indigo-500',
  'bg-brand-500',
]
const GROUP_COLORS = { free: 'bg-gray-700', buffer: 'bg-gray-600' } as const

function ReportedBreakdown({
  report,
  latestEstimate,
  privacyMode,
}: {
  report: ContextUsageReport
  latestEstimate?: number
  privacyMode: boolean
}) {
  const { categories, maxTokens } = report
  const used = categories.filter((c) => c.group === 'used')
  const rows = [
    ...used.map((c, i) => ({ ...c, color: USED_COLORS[i % USED_COLORS.length] })),
    ...categories
      .filter((c) => c.group === 'free' || c.group === 'buffer')
      .map((c) => ({ ...c, color: GROUP_COLORS[c.group as 'free' | 'buffer'] })),
  ]
  const deferred = categories.filter((c) => c.group === 'deferred')

  return (
    <>
      <div className="mt-1 flex items-baseline gap-1">
        <span className="text-2xl font-bold text-gray-100">{formatTokenCount(report.totalTokens)}</span>
        <span className="text-sm text-gray-500">/ {formatTokenCount(maxTokens)}</span>
        <span className="text-sm text-gray-400">({report.percentage}%)</span>
      </div>
      <p className="text-[10px] text-gray-500">
        from /context at {formatDateTime(report.timestamp)} · context may have grown since
      </p>

      <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-gray-800">
        {rows.map((r) => (
          <div
            key={r.name}
            className={r.color}
            style={{ width: `${(r.tokens / maxTokens) * 100}%` }}
            title={`${r.name}: ${formatTokenCount(r.tokens)}`}
          />
        ))}
      </div>

      <div className="mt-3 space-y-1.5">
        {rows.map((r) => (
          <CategoryRow key={r.name} label={r.name} value={r.tokens} total={maxTokens} color={r.color} />
        ))}
      </div>

      {deferred.length > 0 && (
        <p className="mt-2 text-[10px] text-gray-500">
          Deferred (not loaded):{' '}
          {deferred
            .map((c) => `${c.name.replace(/\s*\(deferred\)$/i, '')} ${formatTokenCount(c.tokens)}`)
            .join(' · ')}
        </p>
      )}

      {(report.memoryFiles || report.skills) && (
        <div className="mt-2 space-y-1">
          {report.memoryFiles && (
            <CollapsibleList
              title="Memory files"
              items={
                privacyMode
                  ? report.memoryFiles.map((f) => ({ ...f, label: f.label.split(/[\\/]/).pop() || f.label }))
                  : report.memoryFiles
              }
            />
          )}
          {report.skills && <CollapsibleList title="Skills" items={report.skills} />}
        </div>
      )}

      {latestEstimate !== undefined && (
        <p className="mt-2 text-[10px] text-gray-500">
          Latest estimate ~{formatTokenCount(latestEstimate)}
        </p>
      )}
    </>
  )
}

function CollapsibleList({ title, items }: { title: string; items: ContextUsageItem[] }) {
  const [open, setOpen] = useState(false)
  const top = [...items].sort((a, b) => b.tokens - a.tokens).slice(0, 10)
  return (
    <div>
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex items-center gap-1 text-xs text-gray-400 hover:text-gray-300 transition-colors"
      >
        <span className="text-[10px]">{open ? '\u25BE' : '\u25B8'}</span>
        {title} ({items.length})
      </button>
      {open && (
        <ul className="mt-1 space-y-0.5 pl-3">
          {top.map((item, i) => (
            <li key={`${item.label}-${i}`} className="flex items-center justify-between gap-2">
              <span className="truncate text-[10px] text-gray-400" title={item.label}>
                {item.label}
              </span>
              <span className="shrink-0 text-[10px] font-mono text-gray-300">
                {formatTokenCount(item.tokens)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function CategoryRow({
  label,
  value,
  total,
  color,
  prefix = '',
  title,
}: {
  label: string
  title?: string
  value: number
  total: number
  color: string
  prefix?: string
}) {
  const pct = Math.max(0, Math.min(100, (value / total) * 100))
  return (
    <div className="flex items-center gap-2">
      <span className="w-32 text-xs text-gray-400 shrink-0" title={title}>{label}</span>
      <span className="w-16 text-right text-xs font-mono text-gray-300 shrink-0">
        {prefix}{formatTokenCount(value)}
      </span>
      <div className="flex-1 h-1.5 rounded-full bg-gray-800 overflow-hidden">
        <div
          className={`h-full rounded-full ${color}`}
          style={{ width: `${pct}%`, opacity: 0.7 }}
        />
      </div>
    </div>
  )
}

function TokenBreakdown({ tokens, requests }: { tokens: TokenUsage; requests: RequestRecord[] }) {
  const allTotal =
    tokens.inputTokens +
    tokens.outputTokens +
    tokens.cacheReadInputTokens +
    tokens.cacheCreationInputTokens

  const items = [
    { label: 'Input', value: tokens.inputTokens, color: 'bg-brand-400' },
    { label: 'Output', value: tokens.outputTokens, color: 'bg-emerald-400' },
    { label: 'Cache Read', value: tokens.cacheReadInputTokens, color: 'bg-amber-400' },
    { label: 'Cache Create', value: tokens.cacheCreationInputTokens, color: 'bg-purple-400' },
  ]

  return (
    <div className="mt-2 space-y-1.5">
      {items.map((item) => (
        <Fragment key={item.label}>
          <div className="flex items-center justify-between">
            <span className="text-xs text-gray-400">{item.label}</span>
            <span className="text-xs font-mono text-gray-300">
              {formatTokenCount(item.value)}
            </span>
          </div>
          {item.label === 'Output' && <ThinkingRow tokens={tokens} />}
        </Fragment>
      ))}
      <EffortRow requests={requests} />
      {allTotal > 0 && (
        <div className="flex h-2 overflow-hidden rounded-full bg-gray-800">
          {items
            .filter((i) => i.value > 0)
            .map((item) => (
              <div
                key={item.label}
                className={`${item.color} opacity-60`}
                style={{ width: `${(item.value / allTotal) * 100}%` }}
              />
            ))}
        </div>
      )}
    </div>
  )
}

function TokenFallback({ tokens, requests }: { tokens: TokenUsage; requests: RequestRecord[] }) {
  const activeTotal = tokens.inputTokens + tokens.outputTokens
  const allTotal =
    activeTotal +
    tokens.cacheReadInputTokens +
    tokens.cacheCreationInputTokens

  const items = [
    { label: 'Input', value: tokens.inputTokens, color: 'text-brand-400' },
    { label: 'Output', value: tokens.outputTokens, color: 'text-emerald-400' },
    { label: 'Cache Read', value: tokens.cacheReadInputTokens, color: 'text-amber-400' },
    { label: 'Cache Create', value: tokens.cacheCreationInputTokens, color: 'text-purple-400' },
  ]

  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
      <h3 className="text-sm font-semibold text-gray-300">Token Usage</h3>
      <p className="mt-1 text-2xl font-bold text-gray-100">
        {formatTokenCount(activeTotal)}
      </p>
      <p className="text-[10px] text-gray-500">
        input + output ({formatTokenCount(allTotal)} incl. cache)
      </p>
      <div className="mt-3 space-y-2">
        {items.map((item) => (
          <Fragment key={item.label}>
            <div className="flex items-center justify-between">
              <span className="text-xs text-gray-400">{item.label}</span>
              <span className={`text-xs font-mono ${item.color}`}>
                {formatTokenCount(item.value)}
              </span>
            </div>
            {item.label === 'Output' && <ThinkingRow tokens={tokens} />}
          </Fragment>
        ))}
        <EffortRow requests={requests} />
      </div>
      {allTotal > 0 && (
        <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-gray-800">
          {items
            .filter((i) => i.value > 0)
            .map((item) => (
              <div
                key={item.label}
                className={`${item.color.replace('text-', 'bg-')} opacity-60`}
                style={{ width: `${(item.value / allTotal) * 100}%` }}
              />
            ))}
        </div>
      )}
    </div>
  )
}

function ThinkingRow({ tokens }: { tokens: TokenUsage }) {
  const thinking = tokens.thinkingTokens ?? 0
  if (thinking <= 0) return null
  const pct = tokens.outputTokens > 0 ? Math.round((thinking / tokens.outputTokens) * 100) : 0
  return (
    <div className="flex items-center justify-between pl-3">
      <span className="text-[10px] text-gray-500">of which thinking</span>
      <span className="text-[10px] font-mono text-gray-500">
        {formatTokenCount(thinking)} ({pct}% of output)
      </span>
    </div>
  )
}

function EffortRow({ requests }: { requests: RequestRecord[] }) {
  const efforts = countByEffort(requests)
  if (efforts.length === 0) return null
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs text-gray-400">Effort per request</span>
      <span className="flex flex-wrap justify-end gap-1">
        {efforts.map(({ effort, count }) => (
          <span
            key={effort}
            className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] font-mono text-gray-400"
          >
            {effort} {count}
          </span>
        ))}
      </span>
    </div>
  )
}
