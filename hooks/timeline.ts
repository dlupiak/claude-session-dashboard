// Pure timeline helpers: SessionDetail -> rows -> SVG markup (desktop/vscode/mobile) or Raster cells (terminal).
import { sumRequestTokens } from '../packages/core/src/session-parser'
import { formatTokenCount } from '../packages/core/src/format'
import type { AgentInvocation, SessionDetail, TokenUsage } from '../packages/core/src/types'
import { encodeBase64 } from './session-source'

export type Zoom = 'all' | 'last10'
export type RowStatus = 'main' | 'running' | 'done' | 'error'

export interface TimelineRow {
  /** 'main' or the dispatching tool_use id. */
  id: string
  label: string
  start: number
  end: number
  tokens: number
  status: RowStatus
  agent?: AgentInvocation
}

export interface TimeWindow {
  start: number
  end: number
}

const TEN_MINUTES = 10 * 60 * 1000
/** Svg `source` is refused past 131072 characters. */
export const SVG_MAX_CHARS = 131072
export const RASTER_MAX_COLUMNS = 512
export const RASTER_MAX_ROWS = 256

export const STATUS_COLORS: Record<RowStatus, number> = {
  main: 0xd97757,
  done: 0x10b981,
  running: 0xf59e0b,
  error: 0xef4444,
}
const TRACK_COLOR = 0x3d3b36
const TERMINAL_DEFAULT = 0x01000000

export function hex(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`
}

export function tokenTotal(t: TokenUsage): number {
  return t.inputTokens + t.outputTokens + t.cacheReadInputTokens + t.cacheCreationInputTokens
}

/**
 * Main row (first -> last transcript timestamp) plus one row per subagent dispatch.
 * `now` ends rows still running (the clock, for a live session); absent, the session's last timestamp does.
 */
export function buildTimelineRows(detail: SessionDetail, now?: number): TimelineRow[] {
  let start = Infinity
  let end = -Infinity
  for (const turn of detail.turns) {
    const t = Date.parse(turn.timestamp)
    if (t < start) start = t
    if (t > end) end = t
  }
  if (!Number.isFinite(start)) return []
  const rows: TimelineRow[] = [
    {
      id: 'main',
      label: 'main',
      start,
      end,
      tokens: tokenTotal(sumRequestTokens(detail.requests.filter((r) => r.source === 'main'))),
      status: 'main',
    },
  ]
  for (const agent of detail.agents) {
    let agentStart = Date.parse(agent.timestamp)
    // Orphans (a subagent file with no dispatch) have no timestamp: span their own requests instead.
    let orphanEnd: number | undefined
    if (!Number.isFinite(agentStart) && agent.agentId) {
      const times = detail.requests.filter((r) => r.agentId === agent.agentId).map((r) => Date.parse(r.timestamp))
      agentStart = Math.min(...times)
      orphanEnd = Math.max(...times)
    }
    if (!Number.isFinite(agentStart)) continue
    const isDone = agent.durationMs !== undefined || orphanEnd !== undefined
    // An errored result without a duration ends by the session's last timestamp (its own isn't recorded).
    const openEnd = agent.isError ? end : (now ?? end)
    rows.push({
      id: agent.toolUseId,
      label: agent.subagentType || 'agent',
      start: agentStart,
      end:
        agent.durationMs !== undefined
          ? agentStart + agent.durationMs
          : Math.max(agentStart, orphanEnd ?? openEnd),
      tokens: agent.tokens ? tokenTotal(agent.tokens) : (agent.totalTokens ?? 0),
      status: agent.isError ? 'error' : isDone ? 'done' : 'running',
      agent,
    })
  }
  return rows
}

/** 'all' spans every row; 'last10' the 10 minutes before the latest end. */
export function zoomWindow(rows: TimelineRow[], zoom: Zoom): TimeWindow {
  if (rows.length === 0) return { start: 0, end: 1 }
  const end = rows.reduce((max, r) => Math.max(max, r.end), -Infinity)
  const start = zoom === 'all' ? rows.reduce((min, r) => Math.min(min, r.start), Infinity) : end - TEN_MINUTES
  return { start, end: Math.max(end, start + 1) }
}

/** Rows overlapping the window (the main row always stays). */
export function rowsInWindow(rows: TimelineRow[], w: TimeWindow): TimelineRow[] {
  return rows.filter((r) => r.status === 'main' || (r.end >= w.start && r.start <= w.end))
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

export function formatClock(t: number): string {
  const d = new Date(t)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
}

/** Cuts to `max` code points (never splitting a surrogate pair). */
export function truncate(text: string, max: number): string {
  const chars = [...text]
  return chars.length <= max ? text : `${chars.slice(0, Math.max(0, max - 1)).join('')}…`
}

export function escapeXml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** Which of `columns` equal time slices of the window the row's bar covers. */
export function barCells(row: TimelineRow, w: TimeWindow, columns: number): boolean[] {
  const span = w.end - w.start
  return Array.from({ length: columns }, (_, c) => {
    const cellStart = w.start + (c / columns) * span
    const cellEnd = w.start + ((c + 1) / columns) * span
    return row.end >= cellStart && row.start <= cellEnd
  })
}

// --- SVG (desktop, vscode, mobile) ---

const LABEL_W = 170
const INFO_W = 140
const ROW_H = 22
const AXIS_H = 26
const MAX_TICKS = 5
/** Clock labels are ~53px; an edge label extends that far inward, so ticks closer than this collide. */
const MIN_TICK_GAP = 100

export function timelineSvg(rows: TimelineRow[], w: TimeWindow, opts: { width: number; maxRows?: number }): string {
  const maxRows = opts.maxRows ?? 200
  const shown = rows.length > maxRows ? rows.slice(0, maxRows - 1) : rows
  const hidden = rows.length - shown.length
  const width = Math.max(LABEL_W + INFO_W + 120, Math.round(opts.width))
  const barW = width - LABEL_W - INFO_W
  const height = AXIS_H + (shown.length + (hidden > 0 ? 1 : 0)) * ROW_H + 6
  const x = (t: number): number => LABEL_W + ((Math.min(Math.max(t, w.start), w.end) - w.start) / (w.end - w.start)) * barW
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="ui-monospace,monospace" font-size="11">`,
    `<rect width="${width}" height="${height}" rx="8" fill="#1c1c1a"/>`,
  ]
  const ticks = Math.min(MAX_TICKS, Math.max(2, Math.floor(barW / MIN_TICK_GAP) + 1))
  for (let i = 0; i < ticks; i++) {
    const t = w.start + ((w.end - w.start) * i) / (ticks - 1)
    const tx = x(t).toFixed(1)
    const anchor = i === 0 ? 'start' : i === ticks - 1 ? 'end' : 'middle'
    parts.push(
      `<line x1="${tx}" y1="${AXIS_H - 6}" x2="${tx}" y2="${height - 4}" stroke="#2a2926"/>`,
      `<text x="${tx}" y="14" fill="#7a7668" text-anchor="${anchor}">${formatClock(t)}</text>`,
    )
  }
  shown.forEach((row, i) => {
    const y = AXIS_H + i * ROW_H
    const x0 = x(row.start)
    const x1 = Math.max(x(row.end), x0 + 2)
    const isVisible = row.end >= w.start && row.start <= w.end
    parts.push(
      `<text x="8" y="${y + 15}" fill="#cdc8b8">${escapeXml(truncate(row.label, 24))}</text>`,
      `<rect x="${LABEL_W}" y="${y + 6}" width="${barW}" height="10" rx="3" fill="#2a2926"/>`,
      isVisible
        ? `<rect x="${x0.toFixed(1)}" y="${y + 6}" width="${(x1 - x0).toFixed(1)}" height="10" rx="3" fill="${hex(STATUS_COLORS[row.status])}" opacity="0.85"/>`
        : '',
      `<text x="${LABEL_W + barW + 8}" y="${y + 15}" fill="#969284">${escapeXml(
        `${formatDuration(row.end - row.start)} · ${formatTokenCount(row.tokens)}`,
      )}</text>`,
    )
  })
  if (hidden > 0) {
    parts.push(`<text x="8" y="${AXIS_H + shown.length * ROW_H + 15}" fill="#969284">+${hidden} more</text>`)
  }
  parts.push('</svg>')
  const source = parts.join('')
  // Long labels can't push it past the limit at 200 rows, but stay safe: halve the rows until it fits.
  return source.length > SVG_MAX_CHARS && maxRows > 1
    ? timelineSvg(rows, w, { ...opts, maxRows: Math.floor(maxRows / 2) })
    : source
}

// --- Raster (terminal) ---

const BLOCK = 0x2588 // █
const TRACK = 0x2500 // ─

/** Cells for a terminal `Raster`: one cell row per timeline row, `columns` time slices wide. */
export function timelineRaster(
  rows: TimelineRow[],
  w: TimeWindow,
  columns: number,
): { columns: number; rows: number; cells: string } {
  const cols = Math.min(RASTER_MAX_COLUMNS, Math.max(1, Math.floor(columns)))
  const shown = rows.slice(0, RASTER_MAX_ROWS)
  const height = Math.max(1, shown.length)
  const view = new DataView(new ArrayBuffer(cols * height * 12))
  for (let r = 0; r < height; r++) {
    const row = shown[r]
    const filled = row ? barCells(row, w, cols) : []
    for (let c = 0; c < cols; c++) {
      const at = (r * cols + c) * 12
      const isOn = filled[c] === true && row !== undefined
      view.setUint32(at, isOn ? BLOCK : TRACK, true)
      view.setUint32(at + 4, isOn ? STATUS_COLORS[row.status] : TRACK_COLOR, true)
      view.setUint32(at + 8, TERMINAL_DEFAULT, true)
    }
  }
  return { columns: cols, rows: height, cells: encodeBase64(new Uint8Array(view.buffer)) }
}
