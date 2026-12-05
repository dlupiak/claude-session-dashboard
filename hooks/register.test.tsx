import { expect, mock, test } from 'claude-code/testing'
import type { ElementQuery, Mounted } from 'claude-code/testing'
import type { On, RenderSurface } from 'claude-code'
import { decodeBase64, encodeBase64 } from './session-source'

// Pane/command tests over an in-memory ~/.claude. Session ids are unique per test (the mod caches per path).
const HOME = '/home/u'
const ROOT = `${HOME}/.claude/projects`
const DIR = `${ROOT}/-proj`
const TIMELINE = 'session-dashboard-timeline'
const STATS = 'session-dashboard-stats'
const T0 = Date.parse('2026-01-01T10:00:00.000Z')
const enc = new TextEncoder()

type Line = Record<string, unknown>

const dispatch = (id: string, at: string, type: string, description: string): Line => ({
  type: 'assistant', uuid: `a-${id}`, requestId: `r-${id}`, timestamp: at, sessionId: 's',
  message: {
    id: `m-${id}`, model: 'claude-sonnet-4-5', role: 'assistant',
    content: [{ type: 'tool_use', id, name: 'Agent', input: { subagent_type: type, description } }],
    usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 10 },
  },
})

/** Main agent + a finished 'Explore' (1m, 500 tokens) + a still running agent whose type needs XML escaping. */
function session(): Line[] {
  return [
    { type: 'user', uuid: 'u1', timestamp: '2026-01-01T10:00:00.000Z', sessionId: 's', message: { role: 'user', content: 'hi' } },
    dispatch('tu1', '2026-01-01T10:00:05.000Z', 'Explore', 'Look <&">'),
    dispatch('tu2', '2026-01-01T10:00:05.000Z', 'Rev<&">', 'Still going'),
    {
      type: 'user', uuid: 'u2', timestamp: '2026-01-01T10:01:05.000Z', sessionId: 's',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'done' }] },
      toolUseResult: { totalDurationMs: 60000, totalTokens: 500, totalToolUseCount: 3, agentId: 'ag1' },
    },
  ]
}

const bytesOf = (lines: Line[]): Uint8Array => enc.encode(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
const dirOf = (p: string): string => p.slice(0, p.lastIndexOf('/'))

interface World {
  files: Map<string, Uint8Array>
  mtimes: Map<string, number>
  current: string
  /** Every fs call the mod made: [op, path, offset]. */
  fsCalls: Array<[string, string, number | undefined]>
  /** Mutating / network / process calls: must stay empty. */
  forbidden: string[]
  /** Every `$.store.set` the mod made: [key, value]. */
  stored: Array<[string, unknown]>
  clock: ReturnType<typeof mock.clock>
}

/** Stands for the engine beneath the mod: a read-only fs, the session, a clock and store; refuses everything else. */
function world(on: On, id: string, now = Date.parse('2026-01-01T10:02:00.000Z'), lines = session()): World {
  const current = `${DIR}/${id}.jsonl`
  const w: World = {
    files: new Map([[current, bytesOf(lines)]]),
    mtimes: new Map([[current, 100]]),
    current,
    fsCalls: [],
    forbidden: [],
    stored: [],
    clock: mock.clock(on, { now }),
  }
  // mock.store would hide the writes; keep them to assert on (a registered `store.set` hook cannot be doubled).
  on('store.get', (_, e) => ({ value: w.stored.find(([k]) => k === e.key)?.[1] }))
  on('store.set', (_, e) => {
    w.stored.push([e.key, e.value])
    return { value: { isSet: true, version: w.stored.length } }
  })
  mock.env(on, { HOME })
  on('session.info', () => ({ value: { transcriptPath: current } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: TIMELINE, title: 't', isShown: true, isFocused: true, isPlaced: true }] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'x' } }))
  on('fs.stat', (_, e) => {
    w.fsCalls.push(['stat', e.path, undefined])
    const f = w.files.get(e.path)
    if (!f) throw new Error('ENOENT')
    return { value: { kind: 'file', size: f.length, mtimeMs: w.mtimes.get(e.path) ?? 1, isLink: false, version: 1 } }
  })
  on('fs.read', (_, e) => {
    w.fsCalls.push(['read', e.path, e.offset])
    const f = w.files.get(e.path)
    if (!f) throw new Error('ENOENT')
    const from = e.offset ?? 0
    return { value: { base64: encodeBase64(f.subarray(from, from + (e.length ?? f.length))) } }
  })
  on('fs.exists', (_, e) => {
    w.fsCalls.push(['exists', e.path, undefined])
    return { value: w.files.has(e.path) }
  })
  on('fs.list', (_, e) => {
    w.fsCalls.push(['list', e.path, undefined])
    if (e.path === ROOT) return { value: [{ name: '-proj', kind: 'dir', size: 0, mtimeMs: 1, isLink: false }] }
    const entries = [...w.files]
      .filter(([p]) => dirOf(p) === e.path)
      .map(([p, f]) => ({ name: p.slice(e.path.length + 1), kind: 'file', size: f.length, mtimeMs: w.mtimes.get(p) ?? 1, isLink: false }))
    return { value: entries }
  })
  const refuse = (event: string): never => {
    w.forbidden.push(event)
    throw new Error(`read-only mod called ${event}`)
  }
  on('fs.write', () => refuse('fs.write'))
  on('fs.remove', () => refuse('fs.remove'))
  on('fs.rename', () => refuse('fs.rename'))
  on('fs.copy', () => refuse('fs.copy'))
  on('http.fetch', () => refuse('http.fetch'))
  on('process.run', () => refuse('process.run'))
  on('process.hookEnv', () => refuse('process.hookEnv'))
  on('process.spawn', async function* () {
    refuse('process.spawn')
  })
  return w
}

const PANE = {
  plugin: 'session-dashboard',
  component: 'Pane',
  props: { title: 't', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

/** Fails with what the pane drew, so a miss says why. */
async function has(ui: Mounted<RenderSurface, 'Pane'>, query: ElementQuery) {
  const found = await ui.find(query)
  if (found) return found
  const drawn = (await ui.findAll({})).map((f) => `${f.type}${f.key ? `#${f.key}` : ''}: ${f.text ?? ''}`)
  throw new Error(`${String(query.text ?? query.key ?? query.type)} not drawn in:\n${drawn.join('\n')}`)
}

const svgOf = async (ui: Mounted<RenderSurface, 'Pane'>): Promise<string> => String((await has(ui, { type: 'Svg' })).props.source)
const count = (text: string, part: string): number => text.split(part).length - 1

// --- 1. Svg path ---

test('desktop and vscode draw one escaped Svg bar per agent and no Raster', async ($, on) => {
  world(on, 'svg-1')
  for (const surface of ['desktop', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface, requestId: TIMELINE })
    const svg = await has(ui, { type: 'Svg' })
    const source = String(svg.props.source)
    expect(count(source, 'opacity="0.85"')).toBe(3) // main + 2 agents
    expect(count(source, 'fill="#10b981" opacity')).toBe(1) // done
    expect(count(source, 'fill="#f59e0b" opacity')).toBe(1) // running
    expect(source).toContain('Rev&lt;&amp;&quot;&gt;')
    expect(source).not.toContain('Rev<&">')
    expect(source).toContain('>Explore<')
    expect(String(svg.props.alt)).toMatch(/Timeline of 2 subagents/)
    expect(await ui.find({ type: 'Raster' })).toBeUndefined()
    await ui.unmount()
  }
})

test('an agent whose tool_result is an error draws red, not running', async ($, on) => {
  const failed: Line = {
    type: 'user', uuid: 'u3', timestamp: '2026-01-01T10:01:10.000Z', sessionId: 's',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', is_error: true, content: 'boom' }] },
  }
  world(on, 'svg-err', Date.parse('2026-01-01T10:30:00.000Z'), [...session(), failed])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', requestId: TIMELINE })
  const source = await svgOf(ui)
  expect(count(source, 'fill="#ef4444" opacity')).toBe(1)
  expect(count(source, 'fill="#f59e0b" opacity')).toBe(0)
  await ui.unmount()
})

// --- 2. Raster path ---

test('terminal draws a Raster of block cells and a text table, no Svg', async ($, on) => {
  world(on, 'raster-1')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', requestId: TIMELINE })
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
  const { props } = await has(ui, { type: 'Raster' })
  const columns = 80 - 16 - 1
  expect(props.columns).toBe(columns)
  expect(props.rows).toBe(3) // main + Explore + Rev
  const cells = new DataView(decodeBase64(String(props.cells)).buffer)
  const cell = (r: number, c: number) => {
    const at = (r * columns + c) * 12
    return { ch: cells.getUint32(at, true), fg: cells.getUint32(at + 4, true) }
  }
  expect(cell(0, 0)).toEqual({ ch: 0x2588, fg: 0xd97757 }) // main starts at the window start
  expect(cell(1, 20)).toEqual({ ch: 0x2588, fg: 0x10b981 }) // Explore (5s..65s of 120s), done
  expect(cell(1, columns - 1).ch).toBe(0x2500) // ...and is over before the window ends
  expect(cell(2, columns - 1)).toEqual({ ch: 0x2588, fg: 0xf59e0b }) // Rev still runs to "now"
  await has(ui, { type: 'Text', text: /Explore\s+1m 0s\s+500\s+done/ })
  await has(ui, { type: 'Text', text: /Rev<&">\s+1m 55s\s+\S+\s+running/ })
  await ui.unmount()
})

// --- 4. interactivity ---

test('Last 10 min redraws a clipped window and stores the zoom', async ($, on) => {
  const w = world(on, 'zoom-1', Date.parse('2026-01-01T10:30:00.000Z'))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', requestId: TIMELINE })
  const all = await svgOf(ui)
  expect(count(all, 'opacity="0.85"')).toBe(3)
  expect(all).toContain('>Explore<')

  await ui.press({ key: 'zoom-last10' })

  const clipped = await svgOf(ui)
  expect(clipped).not.toContain('>Explore<') // ended 10:01, outside 10:20..10:30
  expect(count(clipped, 'opacity="0.85"')).toBe(1) // only the still running agent
  expect((await has(ui, { key: 'zoom-last10' })).props.variant).toBe('primary')
  expect(w.stored).toEqual([['zoom', 'last10']])
  await ui.unmount()
})

test('picking an agent shows its details; mobile uses Buttons instead of a Select', async ($, on) => {
  world(on, 'pick-1')
  const desktop = await $.ui.mount({ ...PANE, surface: 'desktop', requestId: TIMELINE })
  expect(await desktop.find({ key: 'agent-details' })).toBeUndefined()
  await desktop.select({ key: 'agent', value: 'tu1' })
  const details = await has(desktop, { key: 'agent-details' })
  expect(JSON.stringify(details.children)).toMatch(/Explore/)
  expect(JSON.stringify(details.children)).toMatch(/Tokens.*500/s)
  await desktop.unmount()

  const mobile = await $.ui.mount({ ...PANE, surface: 'mobile', requestId: TIMELINE })
  expect(await mobile.find({ type: 'Select' })).toBeUndefined()
  await mobile.press({ key: 'agent-1' }) // [none, Explore, Rev]
  expect(JSON.stringify((await has(mobile, { key: 'agent-details' })).children)).toMatch(/Explore/)
  await mobile.unmount()
})

// --- 6. command args ---

test('/timeline last opens the newest other session of the project', async ($, on) => {
  const w = world(on, 'cmd-cur')
  for (const [id, mtime] of [['cmd-old', 10], ['cmd-newer', 50]] as const) {
    w.files.set(`${DIR}/${id}.jsonl`, bytesOf(session()))
    w.mtimes.set(`${DIR}/${id}.jsonl`, mtime)
  }
  const r = await $.command.run({ command: 'timeline', args: 'last' } as never)
  expect(r.text).toBe('Session timeline: session cmd-newer')
  expect(r.isTextDisplayOnly).toBe(true)
})

test('/timeline with an unknown id says so, as display-only text', async ($, on) => {
  world(on, 'cmd-unknown')
  const r = await $.command.run({ command: 'timeline', args: 'nope-123' } as never)
  expect(r.text).toBe('No session nope-123 found')
  expect(r.isTextDisplayOnly).toBe(true)
})

test('an id with path segments is rejected before any fs call', async ($, on) => {
  const w = world(on, 'cmd-evil')
  for (const args of ['../../etc/passwd', '..', 'a/../b', 'x%2f..%2fy', '/etc/passwd']) {
    const r = await $.command.run({ command: 'session-stats', args } as never)
    expect(r.text).toBe(`No session ${args} found`)
    expect(r.isTextDisplayOnly).toBe(true)
  }
  expect(w.fsCalls).toEqual([])
})

test('an id that is valid is only looked up under ~/.claude/projects', async ($, on) => {
  const w = world(on, 'cmd-scope')
  await $.command.run({ command: 'timeline', args: 'zzz-9' } as never)
  expect(w.fsCalls.length).toBeGreaterThan(0)
  for (const [, path] of w.fsCalls) expect(path.startsWith(ROOT)).toBe(true)
})

// --- 5 + 7. live tail, and the read-only guard over a full scenario ---

test('live tail reads only the appended bytes and shows the new subagent', async ($, on) => {
  const w = world(on, 'live-1')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', requestId: TIMELINE })
  const settle = async (done: () => Promise<boolean>) => {
    for (let i = 0; i < 20 && !(await done()); i++) await w.clock.settle()
  }
  await settle(async () => (await ui.find({ type: 'Svg' })) !== undefined)
  expect(await svgOf(ui)).not.toContain('>Late<')

  const before = w.files.get(w.current)!
  const grown = new Uint8Array(before.length + 1024)
  grown.set(before)
  const extra = bytesOf([dispatch('tu3', '2026-01-01T10:01:30.000Z', 'Late', 'new work')])
  const full = new Uint8Array(before.length + extra.length)
  full.set(before)
  full.set(extra, before.length)
  w.files.set(w.current, full)
  w.fsCalls.length = 0

  await w.clock.advance(1000)
  await settle(async () => String((await ui.find({ type: 'Svg' }))?.props.source).includes('>Late<'))

  expect(await svgOf(ui)).toContain('>Late<')
  const reads = w.fsCalls.filter(([op, path]) => op === 'read' && path === w.current)
  expect(reads.map(([, , offset]) => offset)).toEqual([before.length]) // incremental, never from 0
  await ui.unmount()
})

test('the mod never writes, fetches or spawns across a full scenario', async ($, on) => {
  const w = world(on, 'guard-1')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  w.files.set(`${DIR}/guard-old.jsonl`, bytesOf(session()))
  for (const args of ['', 'last', 'guard-old', 'missing-id', '../x']) {
    await $.command.run({ command: 'timeline', args } as never)
    await $.command.run({ command: 'session-stats', args } as never)
  }
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    for (const requestId of [TIMELINE, STATS]) {
      const ui = await $.ui.mount({ ...PANE, surface, requestId })
      await w.clock.settle()
      if (requestId === TIMELINE) {
        await ui.press({ key: 'zoom-last10' })
        await ui.press({ key: 'zoom-all' })
      }
      await ui.unmount()
    }
  }
  await w.clock.advance(3000)

  expect(w.forbidden).toEqual([])
  expect(w.fsCalls.length).toBeGreaterThan(0)
  for (const [op] of w.fsCalls) expect(['stat', 'read', 'list', 'exists']).toContain(op)
})
