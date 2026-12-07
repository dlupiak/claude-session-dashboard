import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { encodeBase64 } from './session-source'

// /inventory over an in-memory HOME and project. Synthetic data only; session ids are unique per test.
const HOME = '/home/u'
const PROJECT = '/work/proj'
const DIR = `${HOME}/.claude/projects/-work-proj`
const INVENTORY = 'session-dashboard-inventory'
const enc = new TextEncoder()

type Line = Record<string, unknown>

const SECRETS = ['ENV-SECRET-456', 'Bearer HEADER-SECRET', 'ARG-SECRET', 'secretpath', 'tok=QUERY']

const CONFIG: Record<string, string> = {
  [`${HOME}/.claude/skills/x/SKILL.md`]: '---\nname: x\ndescription: user skill x\n---\nbody',
  [`${PROJECT}/.claude/skills/x/SKILL.md`]: '---\nname: x\n---\nproject copy, overridden by the user one',
  [`${PROJECT}/.claude/agents/y.md`]: '---\nname: y\ndescription: agent y\n---\nprompt',
  [`${HOME}/.claude.json`]: JSON.stringify({
    mcpServers: {
      srv: { type: 'http', url: 'https://mcp.example.com/secretpath?tok=QUERY', headers: { Authorization: 'Bearer HEADER-SECRET' } },
      local: { command: '/usr/bin/node', args: ['--key=ARG-SECRET'], env: { API_KEY: 'ENV-SECRET-456' } },
    },
  }),
}

function transcript(withListing: boolean): Line[] {
  const base = { sessionId: 's', cwd: PROJECT }
  return [
    { ...base, type: 'user', uuid: 'u1', timestamp: '2026-01-01T10:00:00.000Z', message: { role: 'user', content: 'hi' } },
    ...(withListing
      ? [{ ...base, type: 'attachment', uuid: 'at1', timestamp: '2026-01-01T10:00:01.000Z', attachment: { type: 'skill_listing', names: ['x', 'gone'] } }]
      : []),
    {
      ...base, type: 'assistant', uuid: 'a1', requestId: 'r1', timestamp: '2026-01-01T10:00:05.000Z',
      message: {
        id: 'm1', model: 'claude-sonnet-4-5', role: 'assistant',
        content: [
          { type: 'tool_use', id: 'tu1', name: 'Skill', input: { skill: 'x' } },
          { type: 'tool_use', id: 'tu2', name: 'Agent', input: { subagent_type: 'y', description: 'work' } },
          { type: 'tool_use', id: 'tu3', name: 'mcp__srv__lookup', input: {} },
        ],
        usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    },
  ]
}

interface World {
  forbidden: string[]
  fsOps: string[]
  opened: string[]
}

function world(on: On, id: string, withListing = true): World {
  const files = new Map<string, Uint8Array>(Object.entries(CONFIG).map(([p, t]) => [p, enc.encode(t)]))
  const current = `${DIR}/${id}.jsonl`
  files.set(current, enc.encode(transcript(withListing).map((l) => JSON.stringify(l)).join('\n') + '\n'))
  const w: World = { forbidden: [], fsOps: [], opened: [] }
  mock.clock(on, { now: Date.parse('2026-01-01T10:02:00.000Z') })
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('session.info', () => ({ value: { transcriptPath: current, platform: 'linux' } }))
  on('session.cwd', () => ({ value: '/elsewhere' })) // the transcript's cwd wins
  on('ui.open', (_, e) => {
    w.opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.panes', () => ({ value: [] }))
  on('command.register', () => ({ value: { command: 'x' } }))
  on('store.get', () => ({ value: undefined }))
  on('fs.stat', (_, e) => {
    w.fsOps.push('stat')
    const f = files.get(e.path)
    if (!f) throw new Error('ENOENT')
    return { value: { kind: 'file', size: f.length, mtimeMs: 1, isLink: false, version: 1 } }
  })
  on('fs.read', (_, e) => {
    w.fsOps.push('read')
    const f = files.get(e.path)
    if (!f) throw new Error('ENOENT')
    const from = e.offset ?? 0
    const part = f.subarray(from, from + (e.length ?? f.length))
    return { value: e.as === 'bytes' ? { base64: encodeBase64(part) } : new TextDecoder().decode(part) }
  })
  on('fs.exists', (_, e) => {
    w.fsOps.push('exists')
    return { value: files.has(e.path) }
  })
  on('fs.list', (_, e) => {
    w.fsOps.push('list')
    const prefix = `${e.path}/`
    const kids = new Map<string, 'file' | 'dir'>()
    for (const p of files.keys()) {
      if (!p.startsWith(prefix)) continue
      const rest = p.slice(prefix.length)
      const slash = rest.indexOf('/')
      kids.set(slash < 0 ? rest : rest.slice(0, slash), slash < 0 ? 'file' : 'dir')
    }
    if (kids.size === 0) throw new Error('ENOENT')
    return { value: [...kids].map(([name, kind]) => ({ name, kind, size: 0, mtimeMs: 1, isLink: false })) }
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
  on('store.set', () => refuse('store.set'))
  return w
}

const PANE = {
  plugin: 'session-dashboard',
  component: 'Pane',
  requestId: INVENTORY,
  props: { title: 't', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
} as const

async function paneText($: Engine, surface: 'terminal' | 'desktop' | 'mobile'): Promise<string> {
  const ui = await $.ui.mount({ ...PANE, surface })
  const text = (await ui.findAll({ type: 'Text' })).map((f) => f.text ?? '').join('\n')
  await ui.unmount()
  return text
}

test('/inventory opens the inventory pane on the current session', async ($, on) => {
  const w = world(on, 'inv-cmd')
  const r = await $.command.run({ command: 'inventory', args: '' } as never)
  expect(w.opened).toEqual([INVENTORY])
  expect(r.text).toBe('Inventory: session inv-cmd')
  expect(r.isTextDisplayOnly).toBe(true)
})

test('the pane lists used and available items with scopes, and never a secret', async ($, on) => {
  const w = world(on, 'inv-pane')
  for (const surface of ['terminal', 'desktop', 'mobile'] as const) {
    const text = await paneText($, surface)
    expect(text).toMatch(/Used in session/)
    expect(text).toMatch(/x\s+skill\s+\[user\*\]\s+×1/)
    expect(text).toMatch(/y\s+agent\s+\[project\*\]\s+×1/)
    expect(text).toMatch(/srv\s+mcp\s+\[user\*\]\s+×1/)
    expect(text).toContain("* scope from today's config")
    expect(text).toMatch(/gone\s+skill\s+\[unknown\] not configured now\s+listed✓/)
    expect(text).toMatch(/Available \(configured now, read \d\d:\d\d\)/)
    expect(text).toMatch(/x\s+skill\s+\[user\] enabled\s+listed✓/)
    expect(text).toMatch(/x\s+skill\s+\[project\] shadowed \(overridden by user\)/)
    expect(text).toMatch(/y\s+agent\s+\[project\] enabled\s+listed✗/)
    expect(text).toMatch(/srv\s+mcp\s+\[user\] enabled.*http mcp\.example\.com/)
    expect(text).toMatch(/local\s+mcp\s+\[user\] enabled.*stdio node/)
    expect(text).not.toMatch(/does not record availability/)
    for (const s of SECRETS) expect(text).not.toContain(s)
  }
  expect(w.forbidden).toEqual([])
  for (const op of w.fsOps) expect(['stat', 'read', 'list', 'exists']).toContain(op)
})

test('a transcript without a listing says availability is not recorded', async ($, on) => {
  world(on, 'inv-nolist', false)
  const text = await paneText($, 'terminal')
  expect(text).toContain("Transcript does not record availability; showing today's config.")
  expect(text).toMatch(/x\s+skill\s+\[user\] enabled\s+listed\?/)
  expect(text).not.toMatch(/gone/)
})

test('the kind filter shows one kind', async ($, on) => {
  world(on, 'inv-kind')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'kind-mcp' })
  const text = (await ui.findAll({ type: 'Text' })).map((f) => f.text ?? '').join('\n')
  expect(text).toMatch(/srv\s+mcp/)
  expect(text).not.toMatch(/\bskill\b/)
  await ui.unmount()
})
