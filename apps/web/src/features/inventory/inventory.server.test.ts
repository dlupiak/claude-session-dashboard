import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Inventory, InventoryContext, InventoryItem, UsageEntry } from '@core/inventory'
import { repoOf } from '@core/worktree'
import type { SessionAvailability, SessionDetail } from '@/lib/parsers/types'
import type { SessionSummaryWithPath } from '@/lib/scanner/session-scanner'
import {
  buildGlobalInventory,
  buildProjectInventory,
  buildSessionInventory,
  findProject,
  groupProjects,
  loadSessionUsage,
  nodeInventoryIO,
  usageCache,
  USAGE_CACHE_MAX,
} from './inventory.server'
import { projectInventoryInput, sessionInventoryInput } from './inventory.api'

const SECRETS = ['SECRET_ENV_VALUE', 'Bearer header-secret-123', 'tok-arg-999', '/private/path']

let root: string
let home: string
let proj: string
let ctx: InventoryContext

async function write(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, content)
}

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'inventory-test-'))
  home = path.join(root, 'home')
  proj = path.join(root, 'proj')
  await write(path.join(home, '.claude/skills/lint/SKILL.md'), '---\nname: lint\ndescription: Lints\n---\nbody\n')
  await write(path.join(root, 'shared/deploy/SKILL.md'), '---\nname: deploy\n---\nbody\n')
  await fs.symlink(path.join(root, 'shared/deploy'), path.join(home, '.claude/skills/deploy'))
  await write(path.join(home, '.claude/agents/reviewer.md'), '---\nname: reviewer\n---\nbody\n')
  await write(
    path.join(proj, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        docs: { command: '/usr/bin/docs-mcp', args: ['--token=tok-arg-999'], env: { TOKEN: 'SECRET_ENV_VALUE' } },
        remote: { type: 'http', url: 'https://api.example.com/private/path', headers: { Authorization: 'Bearer header-secret-123' } },
      },
    }),
  )
  await write(
    path.join(home, '.claude.json'),
    JSON.stringify({ projects: { [proj]: { enabledMcpjsonServers: ['docs', 'remote'] } } }),
  )
  ctx = { projectPath: proj, home, managedDir: null, now: '2026-12-06T00:00:00Z' }
})

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

function detail(extra: Partial<SessionDetail> = {}): SessionDetail {
  return { skills: [], agents: [], turns: [], requests: [], ...extra } as unknown as SessionDetail
}

const AVAIL: SessionAvailability = {
  skills: ['lint', 'deploy'],
  agents: ['reviewer'],
  builtInAgents: [],
  mcpServers: ['docs'],
  mcpTools: [],
  bundledSkills: [],
  firstRecordedAt: '2026-01-01T00:00:00Z',
}

describe('nodeInventoryIO', () => {
  it('readText returns contents, null when missing', async () => {
    expect(await nodeInventoryIO.readText(path.join(home, '.claude/agents/reviewer.md'))).toContain('reviewer')
    expect(await nodeInventoryIO.readText(path.join(root, 'nope.txt'))).toBeNull()
  })

  it('listDir marks dirs, follows symlinked dirs, [] when missing', async () => {
    const entries = await nodeInventoryIO.listDir(path.join(home, '.claude/skills'))
    expect(entries.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: 'deploy', isDir: true },
      { name: 'lint', isDir: true },
    ])
    expect(await nodeInventoryIO.listDir(path.join(home, '.claude/agents'))).toEqual([{ name: 'reviewer.md', isDir: false }])
    expect(await nodeInventoryIO.listDir(path.join(root, 'missing'))).toEqual([])
  })
})

describe('buildSessionInventory', () => {
  it('joins config with session usage and never exposes MCP secrets', async () => {
    const d = detail({
      availability: AVAIL,
      skills: [{ skill: 'lint', args: null, timestamp: '2026-01-01T00:01:00Z', toolUseId: 't1' }],
    } as Partial<SessionDetail>)
    const out = await buildSessionInventory(nodeInventoryIO, ctx, d)
    const lint = out.rows.find((r) => r.kind === 'skill' && r.name === 'lint')
    expect(lint).toMatchObject({ scope: 'user', listedInSession: true, used: { count: 1 } })
    expect(out.rows.find((r) => r.name === 'deploy')?.scope).toBe('user')
    expect(out.rows.find((r) => r.kind === 'mcp' && r.name === 'docs')).toMatchObject({ scope: 'project' })
    expect(out.availabilityRecorded).toBe(true)
    expect(out.projectPath).toBe(proj)
    const json = JSON.stringify(out)
    for (const s of SECRETS) expect(json).not.toContain(s)
  })

  it('without a recorded cwd resolves global config only and says so', async () => {
    const out = await buildSessionInventory(nodeInventoryIO, { ...ctx, projectPath: '' }, detail({ availability: AVAIL } as Partial<SessionDetail>))
    expect(out.projectResolved).toBe(false)
    expect(out.rows.some((r) => r.scope === 'project')).toBe(false)
    expect((await buildSessionInventory(nodeInventoryIO, ctx, detail())).projectResolved).toBe(true)
  })

  it('names the worktree and its repo when the session ran in one, and none otherwise', async () => {
    const wt = await buildSessionInventory(nodeInventoryIO, ctx, detail({ cwd: '/home/u/app/.claude/worktrees/fix-x/apps/web' }))
    expect(wt.worktree).toEqual({ name: 'fix-x', repoName: 'app' })
    expect((await buildSessionInventory(nodeInventoryIO, ctx, detail({ cwd: '/home/u/app' }))).worktree).toBeNull()
    expect((await buildSessionInventory(nodeInventoryIO, ctx, detail())).worktree).toBeNull()
  })

  it('reports availability not recorded', async () => {
    const out = await buildSessionInventory(nodeInventoryIO, ctx, detail())
    expect(out.availabilityRecorded).toBe(false)
    expect(out.rows.every((r) => r.listedInSession === null)).toBe(true)
  })
})

const item = (kind: InventoryItem['kind'], name: string, source: string, scope: InventoryItem['scope'] = 'user'): InventoryItem => ({
  kind,
  name,
  scope,
  source,
  state: 'enabled',
})
const used = (kind: UsageEntry['kind'], name: string, count = 1): UsageEntry => ({
  kind,
  name,
  count,
  firstUse: null,
  lastUse: null,
  tokens: null,
  costUsd: null,
})

describe('buildProjectInventory', () => {
  const inv: Inventory = {
    items: [item('skill', 'lint', '/h/lint'), item('skill', 'idle', '/h/idle'), item('agent', 'reviewer', '/h/r.md')],
    resolvedAt: 'now',
    warnings: [],
  }

  it('builds a used/listed/none/unknown matrix and the unused list', () => {
    const out = buildProjectInventory(inv, [
      { sessionId: 's2', projectPath: '/p', startedAt: '2', availability: AVAIL, usage: [used('skill', 'lint')] },
      { sessionId: 's1', projectPath: '/p/wt', startedAt: '1', usage: [used('skill', 'ghost')] },
    ])
    // each session keeps its own transcript dir path for the session link (worktrees differ from the repo)
    expect(out.sessions).toEqual([
      { sessionId: 's2', projectPath: '/p', startedAt: '2' },
      { sessionId: 's1', projectPath: '/p/wt', startedAt: '1' },
    ])
    expect(out.matrix['skill:lint']).toEqual(['used', 'unknown'])
    expect(out.matrix['agent:reviewer']).toEqual(['listed', 'unknown'])
    expect(out.matrix['skill:idle']).toEqual(['none', 'unknown'])
    expect(out.matrix['skill:ghost']).toEqual(['none', 'used'])
    // s2 recorded availability, so "loaded" = listed in a session: configured-only 'idle' doesn't count
    expect(out.unused.map((r) => r.name).sort()).toEqual(['deploy', 'docs', 'reviewer'])
  })
})

describe('buildGlobalInventory', () => {
  it('counts usage per project only for the same configured item', () => {
    const global: Inventory = { items: [item('skill', 'lint', '/h/lint'), item('skill', 'deploy', '/h/deploy')], resolvedAt: 'now', warnings: [] }
    const projInv: Inventory = {
      items: [...global.items.filter((i) => i.name === 'lint'), item('skill', 'deploy', '/p/deploy', 'project')],
      resolvedAt: 'now',
      warnings: [],
    }
    const out = buildGlobalInventory(global, [
      {
        projectPath: '/p',
        projectName: 'p',
        inventory: projInv,
        sessions: [
          { sessionId: 'a', projectPath: '/p', startedAt: '1', usage: [used('skill', 'lint', 2), used('skill', 'deploy')] },
          { sessionId: 'b', projectPath: '/p', startedAt: '2', usage: [used('skill', 'lint')] },
        ],
      },
    ])
    expect(out.find((i) => i.name === 'lint')?.usedInProjects).toEqual([{ projectPath: '/p', projectName: 'p', count: 3 }])
    expect(out.find((i) => i.name === 'deploy')?.usedInProjects).toEqual([])
  })
})

// repo fields as the parser derives them: from the cwd, else the project path
const summary = (sessionId: string, projectPath: string, extra: Partial<SessionSummaryWithPath> = {}): SessionSummaryWithPath =>
  ({
    sessionId,
    projectPath,
    projectName: path.basename(projectPath),
    ...(extra.cwd ? repoOf(extra.cwd) : { repoPath: projectPath, repoName: path.basename(projectPath), worktree: null }),
    startedAt: '1',
    lastActiveAt: '1',
    filePath: `/x/${sessionId}.jsonl`,
    ...extra,
  }) as SessionSummaryWithPath

describe('project lookup', () => {
  it('takes the config path only from a recorded cwd, never from the project path', () => {
    const projects = groupProjects([summary('a', '/p/one'), summary('b', '/p/two', { cwd: '/real/two' })])
    expect(findProject(projects, '/p/one').configPath).toBe('')
    // a recorded cwd also names the project (its repo), replacing the lossy decoded dir path
    expect(findProject(projects, '/real/two').configPath).toBe('/real/two')
  })

  it('groups worktree sessions under their repo and reads config from the repo, not the worktree', () => {
    const projects = groupProjects([
      summary('w', '/enc/app//claude/worktrees/fix', { cwd: '/real/app/.claude/worktrees/fix/apps/web' }),
      summary('m', '/enc/app', { cwd: '/real/app' }),
      summary('o', '/enc/other', { cwd: '/real/other' }),
    ])
    expect(projects.map((p) => [p.projectPath, p.projectName, p.sessions.map((s) => s.sessionId)])).toEqual([
      ['/real/app', 'app', ['w', 'm']],
      ['/real/other', 'other', ['o']],
    ])
    expect(findProject(projects, '/real/app').configPath).toBe('/real/app')
  })

  it('throws for a project that was not scanned', () => {
    expect(() => findProject(groupProjects([summary('a', '/p/one')]), '/etc')).toThrow('Project not found')
  })
})

describe('server fn input validation', () => {
  it('accepts plain session ids and rejects traversal and NUL', () => {
    expect(sessionInventoryInput.safeParse({ sessionId: 'abc-123_X', projectPath: '/p' }).success).toBe(true)
    for (const sessionId of ['../x', 'a/b', 'a.b', '']) expect(sessionInventoryInput.safeParse({ sessionId, projectPath: '/p' }).success).toBe(false)
    expect(sessionInventoryInput.safeParse({ sessionId: 'a', projectPath: '/p\0x' }).success).toBe(false)
    expect(projectInventoryInput.safeParse({ projectPath: '/p\0x', n: 5 }).success).toBe(false)
  })
})

describe('usage cache', () => {
  it(`keeps at most ${USAGE_CACHE_MAX} entries, dropping the oldest`, async () => {
    const dir = path.join(root, 'cache')
    await fs.mkdir(dir, { recursive: true })
    const total = USAGE_CACHE_MAX + 3
    const files = await Promise.all(
      Array.from({ length: total }, async (_, i) => {
        const filePath = path.join(dir, `s${i}.jsonl`)
        await fs.writeFile(filePath, '')
        return summary(`s${i}`, '/p', { filePath })
      }),
    )
    for (const f of files) await loadSessionUsage(f)
    expect(usageCache.size).toBe(USAGE_CACHE_MAX)
    expect(usageCache.has(files[0].filePath)).toBe(false)
    expect(usageCache.has(files[total - 1].filePath)).toBe(true)
  })
})
