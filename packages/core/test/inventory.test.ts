import {
  BUILTIN_COMMANDS,
  extractUsage,
  joinInventory,
  managedDirFor,
  mcpServerOfTool,
  parseFrontmatter,
  resolveInventory,
  unusedAcrossSessions,
  type InventoryContext,
  type InventoryIO,
  type InventoryItem,
} from '../src/inventory'
import { createSessionAccumulator } from '../src/session-parser'
import type { ModelPricing } from '../src/pricing'
import type { RequestRecord, SessionDetail } from '../src/types'

// --- In-memory IO: dirs derived from file paths ---

function memoryIO(files: Record<string, string>): InventoryIO {
  return {
    readText: async (p) => files[p] ?? null,
    listDir: async (dir) => {
      const out = new Map<string, boolean>()
      for (const p of Object.keys(files)) {
        if (!p.startsWith(`${dir}/`)) continue
        const [head, ...rest] = p.slice(dir.length + 1).split('/')
        if (head) out.set(head, (out.get(head) ?? false) || rest.length > 0)
      }
      return [...out].map(([name, isDir]) => ({ name, isDir }))
    },
  }
}

const HOME = '/home/test'
const PROJ = '/work/proj'
const MANAGED = '/managed'
const ctx: InventoryContext = { projectPath: PROJ, home: HOME, managedDir: MANAGED, now: '2026-12-06T00:00:00Z' }

const md = (fm: Record<string, string>, body = 'body') =>
  `---\n${Object.entries(fm).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n${body}\n`
const json = (v: unknown) => JSON.stringify(v)

function find(items: InventoryItem[], kind: string, name: string, scope?: string): InventoryItem {
  const it = items.find((i) => i.kind === kind && i.name === name && (!scope || i.scope === scope))
  if (!it) throw new Error(`missing ${kind} ${name} ${scope ?? ''}`)
  return it
}

describe('helpers', () => {
  it('managedDirFor maps platforms', () => {
    expect(managedDirFor('darwin')).toBe('/Library/Application Support/ClaudeCode')
    expect(managedDirFor('linux')).toBe('/etc/claude-code')
    expect(managedDirFor('win32')).toBe('C:\\Program Files\\ClaudeCode')
    expect(managedDirFor('aix')).toBeNull()
  })

  it('parseFrontmatter reads key: value lines and strips quotes', () => {
    expect(parseFrontmatter('---\nname: "deploy"\ndescription: \'Ships it\'\n---\nbody')).toEqual({
      name: 'deploy',
      description: 'Ships it',
    })
    expect(parseFrontmatter('no frontmatter')).toEqual({})
  })
})

describe('resolveInventory: skills', () => {
  it('resolves every scope with precedence managed > user > project, skill over command', async () => {
    const io = memoryIO({
      [`${MANAGED}/.claude/skills/policy/SKILL.md`]: md({ name: 'policy' }),
      [`${MANAGED}/.claude/skills/deploy/SKILL.md`]: md({ name: 'deploy' }),
      [`${HOME}/.claude/skills/deploy/SKILL.md`]: md({ name: 'deploy', description: 'x'.repeat(300) }),
      [`${HOME}/.claude/skills/lint/SKILL.md`]: md({ description: 'Lints' }),
      [`${HOME}/.claude/skills/.hidden/SKILL.md`]: md({ name: 'hidden' }),
      [`${HOME}/.claude/skills/synced/notes/SKILL.md`]: md({ name: 'notes' }),
      [`${PROJ}/.claude/skills/lint/SKILL.md`]: md({ name: 'lint' }),
      [`${PROJ}/.claude/skills/build/SKILL.md`]: md({ name: 'build' }),
      [`${PROJ}/.claude/commands/build.md`]: md({ description: 'cmd' }),
      [`${PROJ}/.claude/commands/ops/release.md`]: 'Release',
      [`${HOME}/.claude/commands/standup.md`]: 'Standup',
    })
    const { items, warnings } = await resolveInventory(io, ctx)
    expect(warnings).toEqual([])

    expect(find(items, 'skill', 'policy')).toMatchObject({ scope: 'managed', state: 'enabled' })
    expect(find(items, 'skill', 'deploy', 'managed').state).toBe('enabled')
    const userDeploy = find(items, 'skill', 'deploy', 'user')
    expect(userDeploy).toMatchObject({ state: 'shadowed', shadowedBy: { scope: 'managed' } })
    expect(userDeploy.description).toHaveLength(200)

    expect(find(items, 'skill', 'lint', 'user')).toMatchObject({ state: 'enabled', description: 'Lints' })
    expect(find(items, 'skill', 'lint', 'project')).toMatchObject({
      state: 'shadowed',
      shadowedBy: { scope: 'user', source: `${HOME}/.claude/skills/lint/SKILL.md` },
      stateReason: 'user skill wins over project skill',
    })

    expect(find(items, 'skill', 'anthropic-skills:notes')).toMatchObject({ scope: 'user', state: 'enabled' })
    expect(items.some((i) => i.name === 'hidden' || i.name === 'synced')).toBe(false)

    const builds = items.filter((i) => i.name === 'build')
    expect(builds.map((b) => [b.source, b.state])).toEqual(
      expect.arrayContaining([
        [`${PROJ}/.claude/skills/build/SKILL.md`, 'enabled'],
        [`${PROJ}/.claude/commands/build.md`, 'shadowed'],
      ]),
    )
    expect(find(items, 'skill', 'ops:release')).toMatchObject({ scope: 'project', state: 'enabled' })
    expect(find(items, 'skill', 'standup')).toMatchObject({ scope: 'user' })
  })
})

describe('resolveInventory: agents', () => {
  it('lists built-ins and resolves managed > project > user, overriding built-ins', async () => {
    const io = memoryIO({
      [`${MANAGED}/.claude/agents/guard.md`]: md({ name: 'guard' }),
      [`${PROJ}/.claude/agents/reviewer.md`]: md({ name: 'reviewer', description: 'Project reviewer' }),
      [`${HOME}/.claude/agents/nested/deep/reviewer.md`]: md({ name: 'reviewer' }),
      [`${HOME}/.claude/agents/explore.md`]: md({ name: 'Explore' }),
      [`${HOME}/.claude/agents/nameless.md`]: 'no frontmatter',
    })
    const { items, warnings } = await resolveInventory(io, ctx)

    expect(find(items, 'agent', 'general-purpose')).toMatchObject({ scope: 'builtin', source: 'built-in', state: 'enabled' })
    expect(find(items, 'agent', 'guard')).toMatchObject({ scope: 'managed', state: 'enabled' })
    expect(find(items, 'agent', 'reviewer', 'project')).toMatchObject({ state: 'enabled', description: 'Project reviewer' })
    expect(find(items, 'agent', 'reviewer', 'user')).toMatchObject({ state: 'shadowed', shadowedBy: { scope: 'project' } })
    expect(find(items, 'agent', 'Explore', 'user').state).toBe('enabled')
    expect(find(items, 'agent', 'Explore', 'builtin')).toMatchObject({ state: 'shadowed', shadowedBy: { scope: 'user' } })
    expect(warnings).toEqual([expect.stringContaining(`${HOME}/.claude/agents/nameless.md`)])
  })
})

const INSTALLED = `${HOME}/.claude/plugins/installed_plugins.json`
const PLUG = `${HOME}/.claude/plugins/cache/mkt/toolkit/1.0.0`
const PLUG2 = `${HOME}/.claude/plugins/cache/mkt/my.plugin/2.0.0`

describe('resolveInventory: plugins', () => {
  const files = {
    [`${HOME}/.claude/settings.json`]: json({ enabledPlugins: { 'toolkit@mkt': true, 'my.plugin@mkt': true, 'ghost@mkt': true, 'dev@inline': true } }),
    [`${PROJ}/.claude/settings.json`]: json({ enabledPlugins: { 'my.plugin@mkt': false } }),
    [INSTALLED]: json({
      version: 2,
      plugins: {
        'toolkit@mkt': [
          { scope: 'project', projectPath: '/work/other', installPath: '/elsewhere' },
          { scope: 'user', installPath: PLUG },
        ],
        'my.plugin@mkt': [{ scope: 'user', installPath: PLUG2 }],
      },
    }),
    [`${PLUG}/skills/ship/SKILL.md`]: md({ description: 'Ship' }),
    [`${PLUG}/skills/renamed/SKILL.md`]: md({ name: 'publish' }),
    [`${PLUG}/skills/pre/SKILL.md`]: md({ name: 'toolkit:prefixed' }),
    [`${PLUG}/commands/hello.md`]: 'Hello',
    [`${PLUG}/commands/ship.md`]: 'Ship command',
    [`${PLUG}/agents/review/strict.md`]: md({ name: 'strict' }),
    [`${PLUG}/agents/plain.md`]: md({}),
    [`${PLUG2}/skills/query/SKILL.md`]: md({ name: 'query' }),
  }

  it('namespaces plugin skills, commands and agents', async () => {
    const { items } = await resolveInventory(memoryIO(files), ctx)
    const plugin = { id: 'toolkit@mkt', enabledIn: 'user' }
    expect(find(items, 'skill', 'toolkit:ship')).toMatchObject({ scope: 'plugin', state: 'enabled', plugin, description: 'Ship' })
    expect(find(items, 'skill', 'toolkit:publish').scope).toBe('plugin')
    expect(find(items, 'skill', 'toolkit:prefixed').scope).toBe('plugin')
    expect(find(items, 'skill', 'toolkit:hello').scope).toBe('plugin')
    expect(find(items, 'agent', 'toolkit:review:strict').scope).toBe('plugin')
    expect(find(items, 'agent', 'toolkit:plain').scope).toBe('plugin')
  })

  it('shadows a plugin command by the same plugin\'s skill of that name', async () => {
    const { items } = await resolveInventory(memoryIO(files), ctx)
    const ships = items.filter((i) => i.kind === 'skill' && i.name === 'toolkit:ship')
    expect(ships.map((i) => i.state).sort()).toEqual(['enabled', 'shadowed'])
    expect(ships.find((i) => i.state === 'shadowed')!.source).toMatch(/commands\/ship\.md$/)
  })

  it('marks a plugin disabled in project settings while enabled in user settings', async () => {
    const { items, warnings } = await resolveInventory(memoryIO(files), ctx)
    expect(find(items, 'skill', 'my.plugin:query')).toMatchObject({
      state: 'disabled',
      stateReason: 'plugin disabled in project',
      plugin: { id: 'my.plugin@mkt', enabledIn: 'project' },
    })
    expect(warnings).toEqual([expect.stringContaining('ghost@mkt')])
  })

  it('without a project only user settings apply', async () => {
    const { items } = await resolveInventory(memoryIO(files), { ...ctx, projectPath: '' })
    expect(find(items, 'skill', 'my.plugin:query').state).toBe('enabled')
  })
})

describe('resolveInventory: MCP', () => {
  const SECRETS = ['SECRET_TOKEN_VALUE', 'Bearer abc123secret', 'hunter2', 'apikey999', 'tok-xyz-777', '/v1/private']
  const files = {
    [`${MANAGED}/managed-mcp.json`]: json({ mcpServers: { corp: { type: 'http', url: 'https://MCP.Corp.example:443/x' } } }),
    [`${MANAGED}/managed-settings.json`]: json({
      managedMcpServers: { audit: { command: '/opt/bin/audit-mcp' } },
      deniedMcpServers: [{ serverName: 'blocked' }],
    }),
    [`${HOME}/.claude.json`]: json({
      mcpServers: {
        'github-mcp': {
          command: '/usr/local/bin/gh-mcp',
          args: ['--token=tok-xyz-777'],
          env: { TOKEN: 'SECRET_TOKEN_VALUE' },
        },
        remote: {
          type: 'sse',
          url: 'https://admin:hunter2@api.example.com:8443/v1/private?key=apikey999',
          headers: { Authorization: 'Bearer abc123secret' },
        },
        blocked: { command: 'blocked-mcp' },
        dup: { command: 'user-dup' },
      },
      projects: {
        [PROJ]: {
          mcpServers: { dup: { command: 'local-dup' }, off: { command: 'off-mcp' } },
          disabledMcpServers: ['off'],
          enabledMcpjsonServers: ['approved'],
        },
      },
    }),
    [`${PROJ}/.mcp.json`]: json({
      mcpServers: {
        approved: { url: 'http://localhost:80/mcp' },
        waiting: { command: 'npx' },
        rejected: { command: 'npx' },
        dup: { command: 'project-dup' },
      },
    }),
    [`${PROJ}/.claude/settings.local.json`]: json({ disabledMcpjsonServers: ['rejected'] }),
    [`${HOME}/.claude/settings.json`]: json({ enabledPlugins: { 'my.plugin@mkt': true } }),
    [INSTALLED]: json({ version: 2, plugins: { 'my.plugin@mkt': [{ scope: 'user', installPath: PLUG2 }] } }),
    [`${PLUG2}/.mcp.json`]: json({ 'db tools': { command: 'db-mcp', args: ['--x'] } }),
    [`${PLUG2}/.claude-plugin/plugin.json`]: json({ name: 'my.plugin', mcpServers: { gh: { command: '/usr/local/bin/gh-mcp', args: ['--token=tok-xyz-777'] } } }),
  }

  it('resolves scopes, transports, endpoints and tool prefixes', async () => {
    const { items, warnings } = await resolveInventory(memoryIO(files), ctx)
    expect(warnings).toEqual([])
    expect(find(items, 'mcp', 'corp')).toMatchObject({
      scope: 'managed',
      mcp: { transport: 'http', endpoint: 'mcp.corp.example', toolPrefix: 'mcp__corp__' },
    })
    expect(find(items, 'mcp', 'audit')).toMatchObject({ scope: 'managed', mcp: { transport: 'stdio', endpoint: 'audit-mcp' } })
    expect(find(items, 'mcp', 'github-mcp')).toMatchObject({ scope: 'user', state: 'enabled', mcp: { endpoint: 'gh-mcp', toolPrefix: 'mcp__github-mcp__' } })
    expect(find(items, 'mcp', 'remote').mcp).toEqual({ transport: 'sse', endpoint: 'api.example.com:8443', toolPrefix: 'mcp__remote__' })
    expect(find(items, 'mcp', 'approved')).toMatchObject({ scope: 'project', state: 'enabled', mcp: { transport: 'http', endpoint: 'localhost' } })
    expect(find(items, 'mcp', 'dup', 'local').state).toBe('enabled')
    expect(find(items, 'mcp', 'dup', 'project')).toMatchObject({ state: 'shadowed', shadowedBy: { scope: 'local' } })
    expect(find(items, 'mcp', 'dup', 'user')).toMatchObject({ state: 'shadowed', shadowedBy: { scope: 'local' } })
  })

  it('applies .mcp.json approval and disabled lists', async () => {
    const { items } = await resolveInventory(memoryIO(files), ctx)
    expect(find(items, 'mcp', 'waiting')).toMatchObject({ state: 'pending', stateReason: 'awaiting approval' })
    expect(find(items, 'mcp', 'rejected')).toMatchObject({ state: 'disabled', stateReason: 'disabledMcpjsonServers' })
    expect(find(items, 'mcp', 'off')).toMatchObject({ scope: 'local', state: 'disabled', stateReason: 'disabledMcpServers' })
    expect(find(items, 'mcp', 'blocked')).toMatchObject({ state: 'disabled', stateReason: 'deniedMcpServers' })

    const enableAll = { ...files, [`${PROJ}/.claude/settings.json`]: json({ enableAllProjectMcpServers: true }) }
    const all = await resolveInventory(memoryIO(enableAll), ctx)
    expect(find(all.items, 'mcp', 'waiting').state).toBe('enabled')
    expect(find(all.items, 'mcp', 'rejected').state).toBe('disabled')
  })

  it('sanitizes plugin server prefixes and dedupes plugin servers by endpoint', async () => {
    const { items } = await resolveInventory(memoryIO(files), ctx)
    const db = items.find((i) => i.kind === 'mcp' && i.mcp?.toolPrefix === 'mcp__plugin_my_plugin_db_tools__')
    expect(db).toMatchObject({ scope: 'plugin', state: 'enabled', plugin: { id: 'my.plugin@mkt', enabledIn: 'user' } })
    const gh = items.find((i) => i.kind === 'mcp' && i.mcp?.toolPrefix === 'mcp__plugin_my_plugin_gh__')
    expect(gh).toMatchObject({ state: 'shadowed', shadowedBy: { scope: 'user' } })

    expect(mcpServerOfTool('mcp__plugin_my_plugin_db_tools__query', items)).toBe(db!.name)
    expect(mcpServerOfTool('mcp__github-mcp__create_issue', items)).toBe('github-mcp')
    expect(mcpServerOfTool('mcp__unknown_srv__x', items)).toBe('unknown_srv')
    expect(mcpServerOfTool('Read', items)).toBeNull()
  })

  it('never exposes env, headers, args, URL userinfo, path or query', async () => {
    const out = JSON.stringify(await resolveInventory(memoryIO(files), ctx))
    for (const s of SECRETS) expect(out).not.toContain(s)
    expect(out).not.toContain('admin')
  })

  it('without a project skips local and project servers', async () => {
    const { items } = await resolveInventory(memoryIO(files), { ...ctx, projectPath: '' })
    expect(items.some((i) => i.scope === 'local' || i.scope === 'project')).toBe(false)
    expect(find(items, 'mcp', 'dup', 'user').state).toBe('enabled')
  })
})

describe('resolveInventory: robustness', () => {
  it('turns malformed JSON into warnings without throwing or leaking contents', async () => {
    const io = memoryIO({
      [`${HOME}/.claude.json`]: '{"mcpServers": {"x": SECRETCONTENT',
      [`${PROJ}/.mcp.json`]: '[1,2',
      [INSTALLED]: 'nope',
    })
    const inv = await resolveInventory(io, ctx)
    expect(inv.resolvedAt).toBe(ctx.now)
    expect(inv.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining(`${HOME}/.claude.json`), expect.stringContaining(`${PROJ}/.mcp.json`)]),
    )
    expect(JSON.stringify(inv)).not.toContain('SECRETCONTENT')
  })

  it('survives IO that throws', async () => {
    const io: InventoryIO = { readText: () => Promise.reject(new Error('EIO')), listDir: () => Promise.reject(new Error('EIO')) }
    const inv = await resolveInventory(io, ctx)
    expect(inv.items.every((i) => i.scope === 'builtin')).toBe(true)
  })
})

// --- Transcript availability ---

const SID = 's1'
const line = (v: Record<string, unknown>) => JSON.stringify({ sessionId: SID, ...v })

function parse(lines: string[]): SessionDetail {
  const acc = createSessionAccumulator({ sessionId: SID, projectPath: PROJ, projectName: 'proj' })
  lines.forEach((l) => acc.push(l))
  return acc.snapshot([])
}

const availabilityLines = [
  line({ type: 'attachment', timestamp: '2026-01-01T00:00:00Z', attachment: { type: 'skill_listing', names: ['lint', 'deploy'], isInitial: true } }),
  line({ type: 'attachment', timestamp: '2026-01-01T00:00:01Z', attachment: { type: 'skill_listing', names: ['toolkit:ship', 'lint'] } }),
  line({
    type: 'attachment',
    timestamp: '2026-01-01T00:00:02Z',
    attachment: { type: 'agent_listing_delta', addedTypes: ['reviewer'], removedTypes: [], builtInTypes: ['Explore', 'general-purpose'], builtInPluginTypes: ['toolkit:strict'] },
  }),
  line({
    type: 'attachment',
    timestamp: '2026-01-01T00:00:03Z',
    attachment: { type: 'deferred_tools_delta', addedNames: ['WebFetch', 'mcp__github-mcp__create_issue'], pendingMcpServers: ['slow'], needsAuthMcpServers: ['authme'], failedMcpServers: ['broken'] },
  }),
  line({ type: 'attachment', timestamp: '2026-01-01T00:00:04Z', attachment: { type: 'mcp_instructions_delta', addedNames: ['docs'], removedNames: [] } }),
  line({ type: 'api-request-shape', timestamp: '2026-01-01T00:00:05Z', shape: { tools: [{ name: 'Read' }, { name: 'mcp__plugin_my_plugin_db_tools__query' }] } }),
  line({ type: 'attachment', timestamp: '2026-01-01T00:00:06Z', attachment: { type: 'invoked_skills', skills: [{ name: 'doctor', path: 'bundled:doctor', content: 'x' }, { name: 'lint', path: '/home/test/.claude/skills/lint' }] } }),
  line({ type: 'user', timestamp: '2026-01-01T00:00:07Z', message: { content: '<command-name>/deploy</command-name>\n<command-args>prod</command-args>' } }),
  line({ type: 'user', timestamp: '2026-01-01T00:00:08Z', message: { content: [{ type: 'text', text: '<command-name>/clear</command-name>' }] } }),
]

describe('availability from transcripts', () => {
  it('collects listed skills, agents, MCP servers and tools', () => {
    const d = parse(availabilityLines)
    expect(d.availability).toEqual({
      skills: ['deploy', 'lint', 'toolkit:ship'],
      agents: ['Explore', 'general-purpose', 'reviewer', 'toolkit:strict'],
      builtInAgents: ['Explore', 'general-purpose', 'toolkit:strict'],
      mcpServers: ['docs', 'github-mcp', 'plugin_my_plugin_db_tools'],
      mcpServersNotConnected: ['authme', 'broken', 'slow'],
      mcpTools: ['mcp__github-mcp__create_issue', 'mcp__plugin_my_plugin_db_tools__query'],
      bundledSkills: ['doctor'],
      firstRecordedAt: '2026-01-01T00:00:00Z',
    })
    expect(d.typedCommands).toEqual([
      { name: 'deploy', timestamp: '2026-01-01T00:00:07Z' },
      { name: 'clear', timestamp: '2026-01-01T00:00:08Z' },
    ])
  })

  it('leaves availability undefined without listing records and join reports null', () => {
    const d = parse([line({ type: 'user', timestamp: '2026-01-01T00:00:00Z', message: { content: [{ type: 'text', text: 'hi' }] } })])
    expect(d.availability).toBeUndefined()
    expect(d.typedCommands).toBeUndefined()
    const rows = joinInventory(null, d.availability, [{ kind: 'skill', name: 'lint', count: 1, firstUse: null, lastUse: null, tokens: null, costUsd: null }])
    expect(rows).toEqual([expect.objectContaining({ kind: 'skill', name: 'lint', scope: 'unknown', listedInSession: null, configured: null })])
  })
})

// --- Usage + join ---

function req(id: string, extra: Partial<RequestRecord>): RequestRecord {
  return {
    requestId: id,
    timestamp: '2026-01-01T00:00:00Z',
    model: 'test-model',
    source: 'main',
    usage: { inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 1000, cacheCreationInputTokens: 0, cacheCreation5mInputTokens: 0, cacheCreation1hInputTokens: 0, webSearchRequests: 0, webFetchRequests: 0 },
    ...extra,
  }
}

const pricing: Record<string, ModelPricing> = {
  'test-model': { modelId: 'test-model', displayName: 'Test', inputPerMTok: 1, outputPerMTok: 1, cacheReadPerMTok: 1, cacheWritePerMTok: 1, cacheWrite1hPerMTok: 1 },
}

function usageDetail(): SessionDetail {
  const d = parse(availabilityLines)
  const turnTool = (toolName: string, timestamp: string) => ({ uuid: toolName, type: 'assistant' as const, timestamp, toolCalls: [{ toolName, toolUseId: toolName }] })
  return {
    ...d,
    turns: [turnTool('mcp__github-mcp__create_issue', '2026-01-01T00:01:00Z'), turnTool('mcp__github-mcp__list', '2026-01-01T00:02:00Z'), turnTool('Read', '2026-01-01T00:03:00Z')],
    skills: [
      { skill: 'lint', args: null, timestamp: '2026-01-01T00:05:00Z', toolUseId: 'k1' },
      { skill: 'toolkit:ship', args: null, timestamp: '2026-01-01T00:06:00Z', toolUseId: 'k2' },
    ],
    agents: [
      { subagentType: 'reviewer', description: '', timestamp: '2026-01-01T00:04:00Z', toolUseId: 'a1', agentId: 'ag1', totalTokens: 500, toolCalls: { 'mcp__github-mcp__list': 2 }, skills: [{ skill: 'lint', args: null, timestamp: '2026-01-01T00:04:30Z', toolUseId: 'i1', source: 'injected' }] },
      { subagentType: 'reviewer', description: '', timestamp: '2026-01-01T00:07:00Z', toolUseId: 'a2', totalTokens: 300 },
    ],
    requests: [
      req('r1', { attributionSkill: 'lint' }),
      req('r2', { attributionSkill: 'lint' }),
      req('r3', { attributionMcpServer: 'github-mcp' }),
      req('r4', { source: 'subagent', agentId: 'ag1' }),
      req('r5', {}),
    ],
  }
}

describe('extractUsage', () => {
  it('counts skills, agents and MCP tools with attributed tokens and cost', () => {
    const usage = extractUsage(usageDetail(), pricing)
    const get = (kind: string, name: string) => usage.find((u) => u.kind === kind && u.name === name)

    expect(get('skill', 'lint')).toMatchObject({ count: 2, firstUse: '2026-01-01T00:04:30Z', lastUse: '2026-01-01T00:05:00Z', tokens: 2220 })
    expect(get('skill', 'lint')!.costUsd).toBeCloseTo(2220 / 1e6)
    expect(get('skill', 'toolkit:ship')).toMatchObject({ count: 1, tokens: null, costUsd: null })
    expect(get('skill', 'deploy')).toMatchObject({ count: 1, typed: 1 })
    expect(get('skill', 'clear')).toMatchObject({ count: 1, typed: 1 })

    expect(get('agent', 'reviewer')).toMatchObject({ count: 2, tokens: 800, firstUse: '2026-01-01T00:04:00Z', lastUse: '2026-01-01T00:07:00Z' })
    // one reviewer invocation has no agentId: its requests can't be found, so cost is not attributable
    expect(get('agent', 'reviewer')!.costUsd).toBeNull()

    expect(get('mcp', 'github-mcp')).toMatchObject({
      count: 4,
      firstUse: '2026-01-01T00:01:00Z',
      lastUse: '2026-01-01T00:02:00Z',
      tokens: 1110,
      tools: { 'mcp__github-mcp__create_issue': 1, 'mcp__github-mcp__list': 3 },
    })
    expect(extractUsage(usageDetail()).find((u) => u.name === 'lint')!.costUsd).toBeNull()
  })
})

describe('joinInventory', () => {
  it('joins configured, listed and used items and drops built-in typed commands', async () => {
    const io = memoryIO({
      [`${HOME}/.claude/skills/lint/SKILL.md`]: md({ name: 'lint' }),
      [`${HOME}/.claude/skills/unused/SKILL.md`]: md({ name: 'unused' }),
      [`${HOME}/.claude.json`]: json({ mcpServers: { 'github-mcp': { command: 'gh' } } }),
    })
    const inv = await resolveInventory(io, ctx)
    const d = usageDetail()
    const rows = joinInventory(inv, d.availability, extractUsage(d))
    const row = (kind: string, name: string) => rows.find((r) => r.kind === kind && r.name === name)

    expect(row('skill', 'lint')).toMatchObject({ scope: 'user', listedInSession: true, used: { count: 2 } })
    expect(row('skill', 'lint')!.configured?.source).toBe(`${HOME}/.claude/skills/lint/SKILL.md`)
    expect(row('skill', 'unused')).toMatchObject({ listedInSession: false, used: null })
    expect(row('skill', 'deploy')).toMatchObject({ scope: 'unknown', listedInSession: true, used: { count: 1 } })
    expect(row('skill', 'clear')).toBeUndefined()
    expect(row('skill', 'doctor')).toMatchObject({ scope: 'builtin', listedInSession: true })
    expect(row('agent', 'Explore')).toMatchObject({ scope: 'builtin', listedInSession: true })
    expect(row('agent', 'reviewer')).toMatchObject({ scope: 'unknown', listedInSession: true, used: { count: 2 } })
    expect(row('mcp', 'github-mcp')).toMatchObject({ scope: 'user', listedInSession: true, used: { count: 4 } })
    expect(rows.filter((r) => r.kind === 'mcp' && r.name === 'github-mcp')).toHaveLength(1)

    const unused = unusedAcrossSessions([rows, rows])
    const names = unused.map((r) => `${r.kind}:${r.name}`)
    expect(names).not.toContain('skill:unused') // configured now but not listed in a session that records availability
    expect(names).toContain('agent:Explore')
    expect(names).not.toContain('skill:lint')
    expect(names).not.toContain('mcp:github-mcp')
  })
})

// --- Review fixes ---

describe('MCP endpoint redaction', () => {
  const resolveOne = async (cfg: unknown) => {
    const inv = await resolveInventory(memoryIO({ [`${HOME}/.claude.json`]: json({ mcpServers: { s: cfg } }) }), { ...ctx, projectPath: '' })
    return { item: find(inv.items, 'mcp', 's'), out: JSON.stringify(inv) }
  }

  it('takes the host after the last @ of the authority', async () => {
    const { item, out } = await resolveOne({ type: 'http', url: 'https://user:p@ss@host.example/x?k=v' })
    expect(item.mcp?.endpoint).toBe('host.example')
    for (const s of ['p@ss', 'ss@', 'user:', 'k=v']) expect(out).not.toContain(s)
    expect(JSON.stringify(item.mcp)).not.toContain('user') // 'user' alone also appears as the scope value
  })

  it('uses the basename of the first token of a stdio command', async () => {
    const { item, out } = await resolveOne({ command: 'npx --token=abc' })
    expect(item.mcp?.endpoint).toBe('npx')
    expect(out).not.toContain('abc')
    expect((await resolveOne({ command: '/opt/bin/srv --key=xyz' })).item.mcp?.endpoint).toBe('srv')
  })
})

describe('extractUsage: agent cost', () => {
  it('keeps cost when every invocation has an agentId', () => {
    const d = usageDetail()
    d.agents = d.agents.filter((a) => a.agentId)
    expect(extractUsage(d, pricing).find((u) => u.kind === 'agent')!.costUsd).toBeCloseTo(1110 / 1e6)
  })
})

describe('joinInventory: MCP tool mapping', () => {
  it('maps each tool to its server by longest prefix, incl. names containing __', async () => {
    const inv = await resolveInventory(
      memoryIO({ [`${HOME}/.claude.json`]: json({ mcpServers: { my: { command: 'a' }, 'my__srv': { command: 'b' } } }) }),
      { ...ctx, projectPath: '' },
    )
    const d = usageDetail()
    const turn = (toolName: string, timestamp: string) => ({ uuid: toolName, type: 'assistant' as const, timestamp, toolCalls: [{ toolName, toolUseId: toolName }] })
    d.turns = [
      turn('mcp__my__x', '2026-01-01T00:01:00Z'),
      turn('mcp__my__srv__a', '2026-01-01T00:02:00Z'),
      turn('mcp__my__srv__b', '2026-01-01T00:03:00Z'),
      turn('mcp__my__srv__b', '2026-01-01T00:04:00Z'),
    ]
    d.agents = []
    const rows = joinInventory(inv, undefined, extractUsage(d))
    const row = (name: string) => rows.find((r) => r.kind === 'mcp' && r.name === name)
    expect(row('my')?.used).toMatchObject({ count: 1, tools: { mcp__my__x: 1 } })
    expect(row('my__srv')?.used).toMatchObject({ count: 3, tools: { mcp__my__srv__a: 1, mcp__my__srv__b: 2 } })
  })
})

describe('joinInventory: typed commands', () => {
  it('drops only known built-in commands; keeps other typed-only names as unknown', () => {
    expect(BUILTIN_COMMANDS).toContain('clear')
    const typed = (name: string) => ({ kind: 'skill' as const, name, count: 1, firstUse: null, lastUse: null, tokens: null, costUsd: null, typed: 1 })
    const rows = joinInventory(null, undefined, [typed('clear'), typed('my-macro')])
    expect(rows.find((r) => r.name === 'clear')).toBeUndefined()
    expect(rows.find((r) => r.name === 'my-macro')).toMatchObject({ scope: 'unknown', used: { count: 1 } })
  })
})

describe('unusedAcrossSessions', () => {
  const item = (name: string, scope: InventoryItem['scope'] = 'user'): InventoryItem => ({ kind: 'skill', name, scope, source: name, state: 'enabled' })
  const inv = { items: [item('a'), item('b'), item('c'), { ...item('bi', 'builtin'), kind: 'agent' as const }], resolvedAt: 'now', warnings: [] }
  const avail = (skills: string[]) => ({ skills, agents: [], builtInAgents: [], mcpServers: [], mcpTools: [], bundledSkills: [], firstRecordedAt: 't' })
  const names = (rows: ReturnType<typeof unusedAcrossSessions>) => rows.map((r) => r.name).sort()

  it('with availability recorded, counts only items listed in a session', () => {
    expect(names(unusedAcrossSessions([joinInventory(inv, avail(['a']), []), joinInventory(inv, undefined, [])]))).toEqual(['a'])
  })

  it('without availability, counts configured-enabled items but never built-ins', () => {
    expect(names(unusedAcrossSessions([joinInventory(inv, undefined, [])]))).toEqual(['a', 'b', 'c'])
  })
})

describe('joinInventory: MCP servers not in config files', () => {
  const CONNECTOR = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
  const inv = { items: [{ kind: 'mcp' as const, name: 'mine', scope: 'user' as const, source: '/home/test/.claude.json', state: 'enabled' as const }], resolvedAt: 'now', warnings: [] }
  const avail = (entrypoint?: string) => ({
    skills: [], agents: [], builtInAgents: [], mcpServers: [CONNECTOR, 'host-tools', 'mine'], mcpTools: [], bundledSkills: [], firstRecordedAt: 't',
    ...(entrypoint && { entrypoint }),
  })
  const row = (rows: ReturnType<typeof joinInventory>, name: string) => rows.find((r) => r.kind === 'mcp' && r.name === name)

  it('labels a UUID-named server as a user-scope claude.ai connector', () => {
    expect(row(joinInventory(inv, avail('cli'), []), CONNECTOR)).toMatchObject({ scope: 'user', sourceNote: 'claude.ai connector' })
  })

  it('labels other unconfigured servers as builtin when the session ran in a non-cli host', () => {
    expect(row(joinInventory(inv, avail('claude-desktop'), []), 'host-tools')).toMatchObject({
      scope: 'builtin',
      sourceNote: 'provided by claude-desktop (not in config files)',
    })
  })

  it('keeps them unknown for cli sessions or when the entrypoint is not recorded', () => {
    for (const a of [avail('cli'), avail()]) {
      const r = row(joinInventory(inv, a, []), 'host-tools')
      expect(r?.scope).toBe('unknown')
      expect(r?.sourceNote).toBeUndefined()
    }
  })

  it('leaves configured servers alone', () => {
    const r = row(joinInventory(inv, avail('claude-desktop'), []), 'mine')
    expect(r).toMatchObject({ scope: 'user', configured: inv.items[0] })
    expect(r?.sourceNote).toBeUndefined()
  })

  it('counts a listed-but-unused connector as unused but loaded', () => {
    const unused = unusedAcrossSessions([joinInventory(inv, avail('claude-desktop'), [])]).map((r) => r.name)
    expect(unused).toContain(CONNECTOR)
    expect(unusedAcrossSessions([joinInventory(inv, undefined, [])]).map((r) => r.name)).not.toContain(CONNECTOR)
  })
})

describe('availability: entrypoint', () => {
  it('records the first non-empty entrypoint seen', () => {
    const d = parse([
      line({ type: 'user', timestamp: '2026-01-01T00:00:00Z', entrypoint: '', message: { content: 'hi' } }),
      line({ type: 'user', timestamp: '2026-01-01T00:00:00Z', entrypoint: 'claude-desktop', message: { content: 'hi' } }),
      ...availabilityLines,
      line({ type: 'user', timestamp: '2026-01-01T00:00:09Z', entrypoint: 'cli', message: { content: 'hi' } }),
    ])
    expect(d.availability?.entrypoint).toBe('claude-desktop')
  })
})
