// Pane trees, built from the surface's element table. No $ calls here: register.tsx passes data and handlers.
import type { ElementTable, RenderSurface } from 'claude-code'
import { formatTokenCount } from '../packages/core/src/format'
import { calculateSessionCost, getMergedPricing, sumCategoryTokens } from '../packages/core/src/pricing'
import type { PricingSettings } from '../packages/core/src/pricing'
import type { SessionDetail } from '../packages/core/src/types'
import type { Inventory, InventoryKind, InventoryRow } from '../packages/core/src/inventory'
import {
  STATUS_COLORS,
  formatClock,
  formatDuration,
  hex,
  rowsInWindow,
  timelineRaster,
  timelineSvg,
  tokenTotal,
  truncate,
} from './timeline'
import type { TimeWindow, TimelineRow, Zoom } from './timeline'

type Table = ElementTable

export interface Choice {
  value: string
  label: string
}

export interface SessionControls {
  surface: RenderSurface
  sessions: Choice[]
  /** Path of the session shown. */
  session: string
  onSession: (path: string) => void
}

/** Select where the surface draws one; Buttons on mobile (an app may not draw Select). */
function Picker(t: Table, surface: RenderSurface, key: string, label: string, choices: Choice[], value: string, onPick: (v: string) => void) {
  const { Box, Button, Select, Text } = t
  if (surface !== 'mobile') {
    return <Select key={key} label={label} options={choices} value={value} onSelect={onPick} />
  }
  return (
    <Box flexDirection="column">
      <Text dimColor>{label}</Text>
      <Box flexDirection="row" flexWrap="wrap" gap={1}>
        {choices.slice(0, 20).map((c, i) => (
          <Button key={`${key}-${i}`} label={c.label} variant={c.value === value ? 'primary' : 'secondary'} onPress={() => onPick(c.value)} />
        ))}
      </Box>
    </Box>
  )
}

export function MessageView(t: Table, controls: SessionControls | null, text: string) {
  const { Box, Text } = t
  return (
    <Box flexDirection="column" gap={1}>
      {controls && Picker(t, controls.surface, 'session', 'Session ', controls.sessions, controls.session, controls.onSession)}
      <Text dimColor>{text}</Text>
    </Box>
  )
}

// --- timeline ---

export interface TimelineModel {
  rows: TimelineRow[]
  window: TimeWindow
  zoom: Zoom
  bodyColumns: number
  selectedAgent: string
  onZoom: (zoom: Zoom) => void
  onAgent: (toolUseId: string) => void
}

const LABEL_COLS = 16

function Legend(t: Table) {
  const { Box, Text } = t
  const items: Array<[string, keyof typeof STATUS_COLORS]> = [
    ['main', 'main'],
    ['done', 'done'],
    ['running', 'running'],
    ['error', 'error'],
  ]
  return (
    <Box flexDirection="row" gap={2}>
      {items.map(([label, status]) => (
        <Text color={hex(STATUS_COLORS[status])}>■ {label}</Text>
      ))}
    </Box>
  )
}

function TerminalChart(t: Table, rows: TimelineRow[], w: TimeWindow, bodyColumns: number) {
  const { Box, Text } = t
  const barColumns = Math.max(10, bodyColumns - LABEL_COLS - 1)
  const shown = rows.slice(0, 256)
  const labels = (
    <Box flexDirection="column" width={LABEL_COLS} flexShrink={0}>
      {shown.map((r) => (
        <Text wrap="truncate">{truncate(r.label, LABEL_COLS - 1)}</Text>
      ))}
    </Box>
  )
  // Every table is completed to every element name (`'Raster' in t` is always true), so the surface decides.
  const { Raster } = t as ElementTable<'terminal'>
  const raster = timelineRaster(shown, w, barColumns)
  return (
    <Box flexDirection="row" gap={1}>
      {labels}
      <Raster key="timeline" columns={raster.columns} rows={raster.rows} cells={raster.cells} />
    </Box>
  )
}

function TerminalTable(t: Table, rows: TimelineRow[]) {
  const { Box, Text } = t
  const line = (a: string, d: string, k: string, s: string) =>
    `${a.padEnd(LABEL_COLS)} ${d.padStart(8)} ${k.padStart(8)}  ${s}`
  return (
    <Box flexDirection="column">
      <Text bold>{line('agent', 'duration', 'tokens', 'status')}</Text>
      {rows.map((r) => (
        <Text>
          {line(truncate(r.label, LABEL_COLS), formatDuration(r.end - r.start), formatTokenCount(r.tokens), r.status)}
        </Text>
      ))}
    </Box>
  )
}

function AgentDetails(t: Table, row: TimelineRow) {
  const { Box, Text } = t
  const a = row.agent
  if (!a) return null
  const tok = a.tokens
  const tools = Object.entries(a.toolCalls ?? {})
    .sort((x, y) => y[1] - x[1])
    .slice(0, 5)
    .map(([name, n]) => `${name} ×${n}`)
  const field = (label: string, value: string) => (
    <Text>
      <Text dimColor>{label.padEnd(12)}</Text>
      {value}
    </Text>
  )
  return (
    <Box key="agent-details" flexDirection="column" borderStyle="round" paddingX={1}>
      {field('Type', a.subagentType || 'agent')}
      {field('Description', a.description || '-')}
      {field('Model', a.model ?? '-')}
      {field('Start', `${formatClock(row.start)}  end ${formatClock(row.end)}${row.status === 'running' ? ' (running)' : ''}`)}
      {field('Duration', formatDuration(row.end - row.start))}
      {field(
        'Tokens',
        tok
          ? `in ${formatTokenCount(tok.inputTokens)} · out ${formatTokenCount(tok.outputTokens)} · cache read ${formatTokenCount(tok.cacheReadInputTokens)} · cache write ${formatTokenCount(tok.cacheCreationInputTokens)}`
          : formatTokenCount(row.tokens),
      )}
      {field('Tool calls', tools.length > 0 ? tools.join(', ') : '-')}
    </Box>
  )
}

export function TimelineView(t: Table, controls: SessionControls, m: TimelineModel) {
  const { Box, Button, Text } = t
  const rows = rowsInWindow(m.rows, m.window)
  const agents = m.rows.filter((r) => r.agent)
  const selected = agents.find((r) => r.id === m.selectedAgent)
  const agentChoices: Choice[] = [
    { value: '', label: 'none' },
    ...agents.map((r) => ({
      value: r.id,
      label: `${formatClock(r.start)} ${r.label}: ${truncate(r.agent?.description ?? '', 40)}`,
    })),
  ]
  const svgWidth = Math.min(1200, Math.max(480, m.bodyColumns * 8))
  const isTerminal = controls.surface === 'terminal'
  const { Svg } = t as ElementTable<'desktop'>
  const chart = !isTerminal ? (
      <Svg
        source={timelineSvg(rows, m.window, { width: svgWidth })}
        alt={`Timeline of ${agents.length} subagents between ${formatClock(m.window.start)} and ${formatClock(m.window.end)}`}
        width={svgWidth}
      />
    ) : (
      TerminalChart(t, rows, m.window, m.bodyColumns)
    )
  return (
    <Box flexDirection="column" gap={1}>
      {Picker(t, controls.surface, 'session', 'Session ', controls.sessions, controls.session, controls.onSession)}
      <Box flexDirection="row" gap={1}>
        <Button key="zoom-all" label="All" variant={m.zoom === 'all' ? 'primary' : 'secondary'} onPress={() => m.onZoom('all')} />
        <Button key="zoom-last10" label="Last 10 min" variant={m.zoom === 'last10' ? 'primary' : 'secondary'} onPress={() => m.onZoom('last10')} />
      </Box>
      {chart}
      {Legend(t)}
      {agents.length === 0 && <Text dimColor>No subagents in this session</Text>}
      {isTerminal && TerminalTable(t, rows)}
      {agents.length > 0 && Picker(t, controls.surface, 'agent', 'Agent details ', agentChoices, m.selectedAgent, m.onAgent)}
      {selected && AgentDetails(t, selected)}
    </Box>
  )
}

// --- stats ---

function barText(fraction: number, width: number): string {
  const n = Math.round(Math.min(1, Math.max(0, fraction)) * width)
  return '█'.repeat(n) + '░'.repeat(width - n)
}

export function StatsView(
  t: Table,
  controls: SessionControls,
  detail: SessionDetail,
  pricing: PricingSettings,
  bodyColumns: number,
) {
  const { Box, Text } = t
  const width = Math.max(10, Math.min(40, bodyColumns - 36))
  const bar = (label: string, fraction: number, value: string, color: string) => (
    <Box flexDirection="row" gap={1}>
      <Text mono>{truncate(label, 18).padEnd(18)}</Text>
      <Text mono color={color}>
        {barText(fraction, width)}
      </Text>
      <Text mono dimColor>
        {value}
      </Text>
    </Box>
  )
  const cats = sumCategoryTokens(detail.tokensByModel)
  const cacheWrite = cats.cacheWrite5m + cats.cacheWrite1h
  const total = cats.input + cats.output + cats.cacheRead + cacheWrite
  const share = (n: number) => (total > 0 ? n / total : 0)
  const pct = (n: number) => `${Math.round(share(n) * 100)}%`
  const cost = calculateSessionCost(detail.requests, getMergedPricing(pricing)).totalUSD
  const models = Object.entries(detail.tokensByModel)
    .map(([model, usage]) => [model, tokenTotal(usage)] as const)
    .sort((a, b) => b[1] - a[1])
  const tools = Object.entries(detail.toolFrequency)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
  const maxTool = tools[0]?.[1] ?? 1
  const ctx = detail.contextWindow
  return (
    <Box flexDirection="column" gap={1}>
      {Picker(t, controls.surface, 'session', 'Session ', controls.sessions, controls.session, controls.onSession)}
      <Box flexDirection="column">
        <Text bold>Context</Text>
        {ctx
          ? bar(
              'window',
              ctx.usagePercent / 100,
              `${formatTokenCount(ctx.currentContextSize)} / ${formatTokenCount(ctx.contextLimit)} (${Math.round(ctx.usagePercent)}%)`,
              '#d97757',
            )
          : <Text dimColor>No context data yet</Text>}
      </Box>
      <Box flexDirection="column">
        <Text bold>Tokens · {formatTokenCount(total)}</Text>
        {bar('input', share(cats.input), `${formatTokenCount(cats.input)} ${pct(cats.input)}`, '#e09070')}
        {bar('output', share(cats.output), `${formatTokenCount(cats.output)} ${pct(cats.output)}`, '#10b981')}
        {bar('cache read', share(cats.cacheRead), `${formatTokenCount(cats.cacheRead)} ${pct(cats.cacheRead)}`, '#f59e0b')}
        {bar('cache write', share(cacheWrite), `${formatTokenCount(cacheWrite)} ${pct(cacheWrite)}`, '#8b5cf6')}
      </Box>
      <Box flexDirection="column">
        <Text bold>Cost</Text>
        <Text>
          ${cost.toFixed(2)} <Text dimColor>estimate (list prices; dashboard overrides applied)</Text>
        </Text>
      </Box>
      <Box flexDirection="column">
        <Text bold>Models</Text>
        {models.length === 0 && <Text dimColor>No model requests yet</Text>}
        {models.map(([model, n]) => bar(model, share(n), `${formatTokenCount(n)} ${pct(n)}`, '#d97757'))}
      </Box>
      <Box flexDirection="column">
        <Text bold>Top tools</Text>
        {tools.length === 0 && <Text dimColor>No tool calls yet</Text>}
        {tools.map(([name, n]) => bar(name, n / maxTool, String(n), '#b07cc5'))}
      </Box>
    </Box>
  )
}

// --- inventory ---

export type InventoryKindFilter = 'all' | InventoryKind

export interface InventoryModel {
  inventory: Inventory
  rows: InventoryRow[]
  /** False when the transcript records no listing (listed shows '?'). */
  hasAvailability: boolean
  kind: InventoryKindFilter
  bodyColumns: number
  onKind: (kind: InventoryKindFilter) => void
}

const KIND_FILTERS: InventoryKindFilter[] = ['all', 'skill', 'agent', 'mcp']
const MAX_SECTION_ROWS = 30
const LISTED = { true: '✓', false: '✗', null: '?' } as const

function Section(t: Table, title: string, lines: string[], empty: string) {
  const { Box, Text } = t
  const shown = lines.slice(0, MAX_SECTION_ROWS)
  return (
    <Box flexDirection="column">
      <Text bold>{title}</Text>
      {lines.length === 0 && <Text dimColor>{empty}</Text>}
      {shown.map((line) => (
        <Text mono wrap="truncate">
          {line}
        </Text>
      ))}
      {lines.length > shown.length && <Text dimColor>+{lines.length - shown.length} more</Text>}
    </Box>
  )
}

export function InventoryView(t: Table, controls: SessionControls, m: InventoryModel) {
  const { Box, Button, Text } = t
  const longest = Math.max(4, ...m.rows.map((r) => [...r.name].length), ...m.inventory.items.map((it) => [...it.name].length))
  const nameCols = Math.min(longest, Math.max(12, Math.min(32, m.bodyColumns - 48)))
  const name = (n: string) => truncate(n, nameCols).padEnd(nameCols)
  const isShown = (kind: InventoryKind) => m.kind === 'all' || m.kind === kind
  const listed = new Map(m.rows.map((r) => [`${r.kind}\0${r.name}`, r.listedInSession]))

  const used = m.rows
    .flatMap((r) => (r.used && isShown(r.kind) ? [{ ...r, used: r.used }] : []))
    .sort((a, b) => b.used.count - a.used.count || a.name.localeCompare(b.name))
    .map((r) => {
      const tokens = r.used.tokens === null ? '-' : formatTokenCount(r.used.tokens)
      return `${name(r.name)}  ${r.kind.padEnd(5)}  [${r.scope}*]  ×${r.used.count}  ${tokens}`
    })
  const available = [
    ...m.inventory.items
      .filter((it) => isShown(it.kind))
      .map((it) => {
        const over = it.shadowedBy ? ` (overridden by ${it.shadowedBy.scope})` : ''
        const mark = LISTED[`${listed.get(`${it.kind}\0${it.name}`) ?? null}`]
        const mcp = it.mcp ? `  ${it.mcp.transport} ${it.mcp.endpoint}` : ''
        return `${name(it.name)}  ${it.kind.padEnd(5)}  [${it.scope}] ${it.state}${over}  listed${mark}${mcp}`
      }),
    // listed in the session but absent from today's config: scope not knowable from config
    ...m.rows
      .filter((r) => r.configured === null && r.listedInSession && isShown(r.kind))
      .map((r) => `${name(r.name)}  ${r.kind.padEnd(5)}  [${r.scope}] not configured now  listed${LISTED.true}${r.sourceNote ? `  ${r.sourceNote}` : ''}`),
  ]
  const readAt = formatClock(Date.parse(m.inventory.resolvedAt)).slice(0, 5)
  return (
    <Box flexDirection="column" gap={1}>
      {Picker(t, controls.surface, 'session', 'Session ', controls.sessions, controls.session, controls.onSession)}
      <Box flexDirection="row" gap={1}>
        {KIND_FILTERS.map((k) => (
          <Button key={`kind-${k}`} label={k} variant={m.kind === k ? 'primary' : 'secondary'} onPress={() => m.onKind(k)} />
        ))}
      </Box>
      {Section(t, 'Used in session', used, 'Nothing used in this session')}
      {used.length > 0 && <Text dimColor>* scope from today's config</Text>}
      {Section(t, `Available (configured now, read ${readAt})`, available, 'Nothing configured')}
      {!m.hasAvailability && <Text dimColor>Transcript does not record availability; showing today's config.</Text>}
    </Box>
  )
}
