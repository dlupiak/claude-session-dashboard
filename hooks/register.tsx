// session-dashboard: /timeline, /session-stats and /inventory panes. Strictly read-only: only $.fs read/stat/list/exists.
import { atom, read, update } from 'claude-code'
import type { CommandRunInput, CommandRunResult, EngineInterface, Register, RenderSurface, Timer } from 'claude-code'
import {
  dirname,
  getSource,
  listProjectSessions,
  refreshPricing,
  refreshSource,
  resolveSession,
  retainSources,
  sessionIdOf,
} from './session-source'
import type { SessionChoice, Source } from './session-source'
import type { SessionDetail } from '../packages/core/src/types'
import { buildTimelineRows, zoomWindow } from './timeline'
import type { Zoom } from './timeline'
import { InventoryView, MessageView, StatsView, TimelineView } from './views'
import type { Choice, InventoryKindFilter, SessionControls } from './views'
import { loadInventory } from './inventory'
import { extractUsage, joinInventory } from '../packages/core/src/inventory'
import { getMergedPricing } from '../packages/core/src/pricing'

const TIMELINE = 'session-dashboard-timeline'
const STATS = 'session-dashboard-stats'
const INVENTORY = 'session-dashboard-inventory'
const PANES = new Set([TIMELINE, STATS, INVENTORY])

const sessionAtom = atom({ plugin: 'session-dashboard', key: 'session' } as const, '')
const agentAtom = atom({ plugin: 'session-dashboard', key: 'agent' } as const, '')
const zoomAtom = atom({ plugin: 'session-dashboard', key: 'zoom' } as const, 'all')
const kindAtom = atom({ plugin: 'session-dashboard', key: 'inventoryKind' } as const, 'all')
const versionAtom = atom({ plugin: 'session-dashboard', key: 'version' } as const, 0)

type Dollar = EngineInterface

/**
 * Background work bound to the session.start `$`, which outlives single dispatches (validate refuses
 * storing `$` itself, so closures over it are kept). Absent right after a hot reload until the next start.
 */
let background: { kick: (path: string) => void; ensureLive: () => void } | undefined
let liveTimer: Timer | undefined
let isTicking = false
/** listProjectSessions per project dir, reused for 5 s; cleared on open / session switch. */
const sessionLists = new Map<string, { at: number; list: SessionChoice[] }>()
const SESSION_LIST_TTL_MS = 5000
/** The most recently shown session other than the current one (kept loaded alongside it). */
let lastOther = ''

function isZoom(v: unknown): v is Zoom {
  return v === 'all' || v === 'last10'
}

async function bump($: Dollar): Promise<void> {
  await update($, versionAtom, (n) => n + 1)
}

/** Starts loading `path` in the background; redraws when it lands. */
function kick($: Dollar, path: string): void {
  void refreshSource($, path)
    .then((changed) => (changed ? bump($) : undefined))
    .catch(() => undefined)
}

/** One 1 s timer tails the current session while a pane of ours shows it; it stops itself otherwise. */
function ensureLive($: Dollar): void {
  if (liveTimer) return
  liveTimer = $.clock.every(1000, () => {
    if (isTicking) return
    isTicking = true
    void tick($).finally(() => {
      isTicking = false
    })
  })
}

async function tick($: Dollar): Promise<void> {
  try {
    const [panes, selected, info] = await Promise.all([$.ui.panes(), read($, sessionAtom), $.session.info()])
    const isShowingLive = panes.some((p) => PANES.has(p.id)) && selected === '' && info.transcriptPath !== ''
    if (!isShowingLive) {
      liveTimer?.cancel()
      liveTimer = undefined
      return
    }
    if (await refreshSource($, info.transcriptPath)) await bump($)
  } catch {
    // A failed tick is retried by the next one.
  }
}

async function selectSession($: Dollar, path: string): Promise<void> {
  sessionLists.clear()
  const current = (await $.session.info()).transcriptPath
  await update($, sessionAtom, () => (path === current ? '' : path))
  await update($, agentAtom, () => '')
  if (background) background.kick(path)
  else kick($, path)
  background?.ensureLive()
}

async function openPane($: Dollar, e: CommandRunInput, id: string, title: string): Promise<CommandRunResult> {
  const resolved = await resolveSession($, e.args)
  if ('error' in resolved) return { text: resolved.error, isTextDisplayOnly: true }
  await selectSession($, resolved.path)
  const opened = await $.ui.open({ id, title })
  const text = opened.isPlaced
    ? `${title}: session ${sessionIdOf(resolved.path)}`
    : `${title} is waiting for room to open (${opened.reason})`
  return { text, isTextDisplayOnly: true }
}

function sessionLabel(s: { id: string; mtimeMs: number }, isCurrent: boolean): string {
  const d = new Date(s.mtimeMs)
  const pad = (n: number) => String(n).padStart(2, '0')
  const date = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  return `${date} ${s.id.slice(0, 8)}${isCurrent ? ' (current)' : ''}`
}

type LoadedSource = Source & { detail: SessionDetail }

function isLoaded(src: Source | undefined): src is LoadedSource {
  return src?.detail != null
}

type Prepared =
  | { kind: 'ready'; src: LoadedSource; isLive: boolean; controls: SessionControls }
  | { kind: 'message'; text: string; controls: SessionControls | null }

/** What both panes need: the shown session's loaded source and the session picker. */
async function prepare($: Dollar, surface: RenderSurface): Promise<Prepared> {
  const [selected, info] = await Promise.all([read($, sessionAtom), $.session.info()])
  await read($, versionAtom) // subscribes the drawing to load/tail updates
  const current = info.transcriptPath
  const path = selected || current
  if (!path) return { kind: 'message', text: 'This session keeps no transcript on this machine.', controls: null }

  const projectDir = dirname(current || path)
  const now = await $.clock.now()
  let cached = sessionLists.get(projectDir)
  if (!cached || now - cached.at >= SESSION_LIST_TTL_MS) {
    cached = { at: now, list: await listProjectSessions($, projectDir, 10) }
    sessionLists.set(projectDir, cached)
  }
  const recent = cached.list
  const choices: Choice[] = recent.map((s) => ({ value: s.path, label: sessionLabel(s, s.path === current) }))
  if (current && !recent.some((s) => s.path === current)) {
    choices.unshift({ value: current, label: sessionLabel({ id: sessionIdOf(current), mtimeMs: Date.now() }, true) })
  }
  if (!choices.some((c) => c.value === path)) choices.push({ value: path, label: sessionIdOf(path).slice(0, 8) })
  const controls: SessionControls = {
    surface,
    sessions: choices,
    session: path,
    onSession: (p) => void selectSession($, p).catch(() => undefined),
  }

  if (path !== current) lastOther = path
  retainSources([current, lastOther])
  let src = getSource(path)
  if (!src && !background) {
    // No session.start `$` (e.g. right after a hot reload): load within this draw.
    await refreshSource($, path)
    src = getSource(path)
  }
  if (path === current) background?.ensureLive()
  if (isLoaded(src)) return { kind: 'ready', src, isLive: path === current, controls }
  if (src?.error) return { kind: 'message', text: `Could not read the session: ${src.error}`, controls }
  if (background) background.kick(path)
  else kick($, path)
  return { kind: 'message', text: 'Loading…', controls }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    background = { kick: (path) => kick($, path), ensureLive: () => ensureLive($) }
    await $.command.register({
      name: 'timeline',
      description: 'Timeline of a session and its subagents (read-only)',
      argumentHint: '[session-id|last]',
      immediate: true,
    })
    await $.command.register({
      name: 'session-stats',
      description: 'Context, tokens, estimated cost, models and tools of a session (read-only)',
      argumentHint: '[session-id|last]',
      immediate: true,
    })
    await $.command.register({
      name: 'inventory',
      description: 'Skills, agents and MCP servers used in a session and configured now (read-only)',
      argumentHint: '[session-id|last]',
      immediate: true,
    })
    const savedZoom = await $.store.get('zoom').catch(() => undefined)
    if (isZoom(savedZoom)) await update($, zoomAtom, () => savedZoom)
    return next(e)
  })

  on('command.run', { command: 'timeline' }, ($, e) => openPane($, e, TIMELINE, 'Session timeline'))
  on('command.run', { command: 'session-stats' }, ($, e) => openPane($, e, STATS, 'Session stats'))
  on('command.run', { command: 'inventory' }, ($, e) => openPane($, e, INVENTORY, 'Inventory'))

  on('ui.render', { component: 'Pane', requestId: TIMELINE }, async ($, e) => {
    const t = $.ui.resolve(e)
    try {
      const p = await prepare($, e.surface)
      if (p.kind === 'message') return MessageView(t, p.controls, p.text)
      const [zoom, selectedAgent] = await Promise.all([read($, zoomAtom), read($, agentAtom)])
      const now = p.isLive ? await $.clock.now() : undefined
      const rows = buildTimelineRows(p.src.detail, now)
      if (rows.length === 0) return MessageView(t, p.controls, 'No activity in this session yet.')
      return TimelineView(t, p.controls, {
        rows,
        window: zoomWindow(rows, zoom),
        zoom,
        bodyColumns: e.props.bodyColumns,
        selectedAgent,
        onZoom: (z) => {
          void update($, zoomAtom, () => z).catch(() => undefined)
          void $.store.set('zoom', z).catch(() => undefined)
        },
        onAgent: (id) => void update($, agentAtom, () => id).catch(() => undefined),
      })
    } catch (err) {
      return MessageView(t, null, `Timeline unavailable: ${errorText(err)}`)
    }
  })

  on('ui.render', { component: 'Pane', requestId: STATS }, async ($, e) => {
    const t = $.ui.resolve(e)
    try {
      const p = await prepare($, e.surface)
      if (p.kind === 'message') return MessageView(t, p.controls, p.text)
      await refreshPricing($, p.src)
      return StatsView(t, p.controls, p.src.detail, p.src.pricing, e.props.bodyColumns)
    } catch (err) {
      return MessageView(t, null, `Stats unavailable: ${errorText(err)}`)
    }
  })

  on('ui.render', { component: 'Pane', requestId: INVENTORY }, async ($, e) => {
    const t = $.ui.resolve(e)
    try {
      const p = await prepare($, e.surface)
      if (p.kind === 'message') return MessageView(t, p.controls, p.text)
      const { detail } = p.src
      const projectPath = detail.cwd ?? (p.isLive ? await $.session.cwd() : '')
      const [inventory, kind] = await Promise.all([loadInventory($, projectPath), read($, kindAtom), refreshPricing($, p.src)])
      const usage = extractUsage(detail, getMergedPricing(p.src.pricing))
      return InventoryView(t, p.controls, {
        inventory,
        rows: joinInventory(inventory, detail.availability, usage),
        hasAvailability: detail.availability !== undefined,
        kind,
        bodyColumns: e.props.bodyColumns,
        onKind: (k: InventoryKindFilter) => void update($, kindAtom, () => k).catch(() => undefined),
      })
    } catch (err) {
      return MessageView(t, null, `Inventory unavailable: ${errorText(err)}`)
    }
  })
}
