import { expect, test } from 'claude-code/testing'
import type { SessionDetail } from '../packages/core/src/types'
import {
  SVG_MAX_CHARS,
  barCells,
  buildTimelineRows,
  escapeXml,
  formatDuration,
  rowsInWindow,
  timelineSvg,
  zoomWindow,
} from './timeline'
import type { TimelineRow } from './timeline'

const MIN = 60_000
const row = (id: string, start: number, end: number, status: TimelineRow['status'] = 'done'): TimelineRow => ({
  id, label: id, start, end, tokens: 0, status,
})

test('formatDuration reads seconds, minutes and hours', () => {
  expect(formatDuration(0)).toBe('0s')
  expect(formatDuration(-5)).toBe('0s')
  expect(formatDuration(59_400)).toBe('59s')
  expect(formatDuration(60_000)).toBe('1m 0s')
  expect(formatDuration(3_599_000)).toBe('59m 59s')
  expect(formatDuration(3_600_000 + 5 * MIN)).toBe('1h 5m')
})

test('escapeXml escapes every markup character', () => {
  expect(escapeXml(`<a href="x">&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;')
})

test('timelineSvg truncates 1000 agents to a "+N more" row under the Svg limit', () => {
  const rows = [row('main', 0, MIN, 'main'), ...Array.from({ length: 1000 }, (_, i) => row(`agent-${i}`, 0, MIN))]
  const svg = timelineSvg(rows, { start: 0, end: MIN }, { width: 800 })
  expect(svg.length).toBeLessThan(SVG_MAX_CHARS)
  expect(svg).toContain('+802 more') // 1001 rows, 199 shown
  expect(svg).not.toContain('agent-500')
})

test('timelineSvg halves the rows when long labels would pass the limit', () => {
  const long = 'x'.repeat(5000)
  const rows = Array.from({ length: 300 }, (_, i) => ({ ...row(`${i}`, 0, MIN), label: long }))
  const svg = timelineSvg(rows, { start: 0, end: MIN }, { width: 800, maxRows: 300 })
  expect(svg.length).toBeLessThan(SVG_MAX_CHARS)
})

test('zoomWindow last10 clips to the 10 minutes before the latest end, all spans everything', () => {
  const rows = [row('main', 0, 30 * MIN, 'main'), row('old', 0, 5 * MIN), row('new', 25 * MIN, 28 * MIN)]
  expect(zoomWindow(rows, 'all')).toEqual({ start: 0, end: 30 * MIN })
  const w = zoomWindow(rows, 'last10')
  expect(w).toEqual({ start: 20 * MIN, end: 30 * MIN })
  // the old agent is out of the window, main always stays
  expect(rowsInWindow(rows, w).map((r) => r.id)).toEqual(['main', 'new'])
  // a bar that began before the window is clipped: filled from the first cell
  const cells = barCells(row('long', 0, 25 * MIN), w, 10)
  expect(cells.slice(0, 5).every(Boolean)).toBe(true)
  expect(cells.slice(6).some(Boolean)).toBe(false)
})

test('barCells: a zero-length session fills only the first cell, a bar at the end only the last', () => {
  const zero = row('zero', 100, 100)
  const w = zoomWindow([zero], 'all')
  expect(w.end).toBeGreaterThan(w.start)
  expect(barCells(zero, w, 10)).toEqual([true, ...Array(9).fill(false)])

  const win = { start: 0, end: 100 }
  expect(barCells(row('tail', 100, 100), win, 10)).toEqual([...Array(9).fill(false), true])
  expect(barCells(row('outside', 200, 300), win, 10).some(Boolean)).toBe(false)
})

test('buildTimelineRows marks errored, finished and running dispatches', () => {
  const detail = {
    turns: [{ timestamp: '2026-01-01T10:00:00.000Z' }, { timestamp: '2026-01-01T10:01:00.000Z' }],
    requests: [],
    errors: [{ toolUseId: 'bad' }],
    agents: [
      { subagentType: 'A', toolUseId: 'ok', timestamp: '2026-01-01T10:00:10.000Z', durationMs: 1000 },
      { subagentType: 'B', toolUseId: 'bad', timestamp: '2026-01-01T10:00:20.000Z' },
      { subagentType: 'C', toolUseId: 'run', timestamp: '2026-01-01T10:00:30.000Z' },
    ],
  } as unknown as SessionDetail
  const now = Date.parse('2026-01-01T10:05:00.000Z')
  const byId = Object.fromEntries(buildTimelineRows(detail, now).map((r) => [r.id, r]))
  expect(byId.ok?.status).toBe('done')
  expect(byId.bad?.status).toBe('error')
  expect(byId.run?.status).toBe('running')
  expect(byId.run?.end).toBe(now)
  expect(buildTimelineRows({ ...detail, turns: [] } as unknown as SessionDetail)).toEqual([])
})
