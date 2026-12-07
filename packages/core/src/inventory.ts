// Skills / agents / MCP inventory: config resolution, transcript availability, usage and join.
// Core rule: no npm, node:* or alias imports; file IO comes in through InventoryIO. Never copy MCP
// env, headers, args, URL path/query/userinfo or file contents into results or warnings.
import type { RawJsonlMessage, RequestRecord, SessionAvailability, SessionDetail } from './types'
import { calculateRequestsCost, type ModelPricing } from './pricing'

export type InventoryKind = 'skill' | 'agent' | 'mcp'
export type InventoryScope = 'builtin' | 'managed' | 'user' | 'project' | 'local' | 'plugin' | 'unknown'
export type McpTransport = 'stdio' | 'http' | 'sse' | 'ws' | 'sdk' | 'unknown'
type SettingsSource = 'user' | 'project' | 'local' | 'managed'

export interface InventoryIO {
  /** File contents; null when missing/unreadable. */
  readText(path: string): Promise<string | null>
  /** Directory entries; [] when missing. */
  listDir(path: string): Promise<{ name: string; isDir: boolean }[]>
}

export interface InventoryContext {
  /** Absolute project dir; '' = global only (managed, user, user-enabled plugins). */
  projectPath: string
  home: string
  managedDir: string | null
  /** ISO time the config was read ("configured now"). */
  now: string
}

export interface InventoryItem {
  kind: InventoryKind
  /** Invocable name (plugin items: 'plugin:name'; plugin MCP servers: 'plugin:<plugin>:<server>'). */
  name: string
  scope: InventoryScope
  /** File path, plugin id or 'built-in'. */
  source: string
  plugin?: { id: string; enabledIn: SettingsSource }
  state: 'enabled' | 'disabled' | 'pending' | 'shadowed'
  stateReason?: string
  shadowedBy?: { scope: InventoryScope; source: string }
  /** endpoint = URL host (url transports) or command basename (stdio); never credentials. */
  mcp?: { transport: McpTransport; endpoint: string; toolPrefix: string }
  /** Frontmatter description, max 200 chars. */
  description?: string
}

export interface Inventory {
  items: InventoryItem[]
  resolvedAt: string
  /** Paths and short reasons only, never file contents. */
  warnings: string[]
}

export interface UsageEntry {
  kind: InventoryKind
  /** Skill/agent name; for MCP the raw server segment of the tool names. */
  name: string
  count: number
  firstUse: string | null
  lastUse: string | null
  /** Attributed tokens; null = not attributable. */
  tokens: number | null
  costUsd: number | null
  /** MCP only: full tool name → count. */
  tools?: Record<string, number>
  /** Skills: how many of `count` came from typed slash commands. */
  typed?: number
}

export interface InventoryRow {
  kind: InventoryKind
  name: string
  scope: InventoryScope
  configured: InventoryItem | null
  /** null = the session recorded no availability. */
  listedInSession: boolean | null
  used: UsageEntry | null
  /** Unconfigured MCP rows only: where the server came from ('claude.ai connector', 'provided by <host> ...'). Never a path. */
  sourceNote?: string
}

/** Claude Code's own slash commands: typed-only usage of these is not a skill. */
export const BUILTIN_COMMANDS = ['clear', 'compact', 'model', 'help', 'config', 'cost', 'usage', 'status', 'resume', 'init', 'login', 'logout', 'mcp', 'memory', 'permissions', 'agents', 'plugin', 'doctor', 'exit', 'review', 'context', 'export', 'hooks', 'ide', 'add-dir', 'bug', 'vim', 'theme', 'fast', 'effort', 'rewind', 'statusline', 'terminal-setup', 'upgrade', 'release-notes', 'privacy-settings', 'output-style', 'todos', 'security-review', 'pr-comments', 'install-github-app']

const BUILTIN_AGENTS = ['general-purpose', 'Explore', 'Plan', 'claude', 'statusline-setup', 'claude-code-guide', 'web-fetch']
const MAX_DEPTH = 4
const KIND_ORDER: Record<InventoryKind, number> = { skill: 0, agent: 1, mcp: 2 }

export function managedDirFor(platform: string): string | null {
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode'
  if (platform === 'linux') return '/etc/claude-code'
  if (platform === 'win32') return 'C:\\Program Files\\ClaudeCode'
  return null
}

/** Minimal frontmatter: leading `---` block of `key: value` lines, quotes stripped. */
export function parseFrontmatter(text: string): Record<string, string> {
  const m = /^---\r?\n(?:([\s\S]*?)\r?\n)?---/.exec(text)
  const out: Record<string, string> = {}
  if (!m) return out
  for (const line of (m[1] ?? '').split(/\r?\n/)) {
    const kv = /^([\w-]+)\s*:\s*(.*)$/.exec(line)
    if (kv) out[kv[1]!] = kv[2]!.trim().replace(/^(["'])(.*)\1$/, '$2')
  }
  return out
}

const sanitize = (s: string): string => s.replace(/[^A-Za-z0-9_-]/g, '_')

/** Text between 'mcp__' and the next '__'; null for non-MCP tool names. */
export function mcpServerSegment(toolName: string): string | null {
  if (!toolName.startsWith('mcp__')) return null
  const rest = toolName.slice(5)
  const end = rest.indexOf('__')
  return end < 0 ? rest : rest.slice(0, end)
}

/** Configured server name for an mcp__ tool (longest toolPrefix match), else its raw server segment. */
export function mcpServerOfTool(toolName: string, items: InventoryItem[]): string | null {
  const segment = mcpServerSegment(toolName)
  if (segment === null) return null
  let best: InventoryItem | undefined
  for (const it of items) {
    const prefix = it.mcp?.toolPrefix
    if (prefix && toolName.startsWith(prefix) && prefix.length > (best?.mcp?.toolPrefix.length ?? 0)) best = it
  }
  return best?.name ?? segment
}

// --- Config reading helpers ---

type Obj = Record<string, unknown>
const asObj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null)
const strings = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.flatMap((x) => (typeof x === 'string' ? [x] : typeof asObj(x)?.name === 'string' ? [asObj(x)!.name as string] : []))
    : []
const truncate = (s: string | undefined): string | undefined => (s ? s.slice(0, 200) : undefined)

interface Reader {
  text(path: string): Promise<string | null>
  json(path: string): Promise<Obj | null>
  list(path: string): Promise<{ name: string; isDir: boolean }[]>
  warnings: string[]
}

function makeReader(io: InventoryIO): Reader {
  const warnings: string[] = []
  const text = (path: string) => io.readText(path).catch(() => null)
  return {
    warnings,
    text,
    list: (path) => io.listDir(path).catch(() => []),
    async json(path) {
      const t = await text(path)
      if (t === null) return null
      try {
        const v = asObj(JSON.parse(t))
        if (!v) warnings.push(`Not a JSON object: ${path}`)
        return v
      } catch {
        warnings.push(`Malformed JSON: ${path}`)
        return null
      }
    },
  }
}

/** `*.md` files under dir (recursive, depth ≤ 4) with their subdir segments. */
async function walkMd(r: Reader, dir: string, segs: string[] = []): Promise<{ path: string; segs: string[]; base: string }[]> {
  const out: { path: string; segs: string[]; base: string }[] = []
  for (const e of await r.list(dir)) {
    if (e.name.startsWith('.')) continue
    const path = `${dir}/${e.name}`
    if (e.isDir) {
      if (segs.length < MAX_DEPTH - 1) out.push(...(await walkMd(r, path, [...segs, e.name])))
    } else if (e.name.endsWith('.md')) out.push({ path, segs, base: e.name.slice(0, -3) })
  }
  return out
}

/** `<dir>/<name>/SKILL.md` entries. */
async function skillDirs(r: Reader, dir: string, skip: string[] = []): Promise<{ dir: string; path: string; fm: Record<string, string> }[]> {
  const out: { dir: string; path: string; fm: Record<string, string> }[] = []
  for (const e of await r.list(dir)) {
    if (!e.isDir || e.name.startsWith('.') || skip.includes(e.name)) continue
    const path = `${dir}/${e.name}/SKILL.md`
    const text = await r.text(path)
    if (text !== null) out.push({ dir: e.name, path, fm: parseFrontmatter(text) })
  }
  return out
}

const pluginName = (plugin: string, name: string): string => (name.startsWith(`${plugin}:`) ? name : `${plugin}:${name}`)

// --- Precedence ---

interface Candidate {
  item: InventoryItem
  /** Lower wins; equal rank: first found wins. */
  rank: number
  /** Legacy command file (loses to a skill in the same scope). */
  command?: boolean
  /** MCP only, internal: normalized URL or command+args. Never exported. */
  key?: string
}

/** Groups by name; the best candidate keeps its state, the others become shadowed by it. */
function applyPrecedence(cands: Candidate[]): void {
  const byName = new Map<string, Candidate[]>()
  for (const c of cands) byName.set(c.item.name, [...(byName.get(c.item.name) ?? []), c])
  for (const group of byName.values()) {
    const sorted = [...group].sort((a, b) => a.rank - b.rank || Number(!!a.command) - Number(!!b.command))
    const win = sorted[0]!
    for (const c of sorted.slice(1)) shadow(c, win, `${label(win)} wins over ${label(c)}`)
  }
}

const label = (c: Candidate): string => `${c.item.scope} ${c.command ? 'command' : c.item.kind}`

function shadow(c: Candidate, by: Candidate, reason: string): void {
  c.item.state = 'shadowed'
  c.item.stateReason = reason
  c.item.shadowedBy = { scope: by.item.scope, source: by.item.source }
}

// --- Plugins ---

interface PluginInfo {
  id: string
  name: string
  enabled: boolean
  enabledIn: SettingsSource
  installPath: string
}

interface Settings {
  source: SettingsSource
  json: Obj
}

async function readSettings(r: Reader, ctx: InventoryContext): Promise<Settings[]> {
  const paths: [SettingsSource, string | null][] = [
    ['user', `${ctx.home}/.claude/settings.json`],
    ['project', ctx.projectPath ? `${ctx.projectPath}/.claude/settings.json` : null],
    ['local', ctx.projectPath ? `${ctx.projectPath}/.claude/settings.local.json` : null],
    ['managed', ctx.managedDir ? `${ctx.managedDir}/managed-settings.json` : null],
  ]
  const out: Settings[] = []
  for (const [source, path] of paths) {
    const json = path ? await r.json(path) : null
    if (json) out.push({ source, json })
  }
  return out
}

async function resolvePlugins(r: Reader, ctx: InventoryContext, settings: Settings[]): Promise<PluginInfo[]> {
  const state = new Map<string, { enabled: boolean; enabledIn: SettingsSource }>()
  for (const s of settings) {
    for (const [id, v] of Object.entries(asObj(s.json.enabledPlugins) ?? {})) {
      if (typeof v === 'boolean') state.set(id, { enabled: v, enabledIn: s.source })
    }
  }
  if (state.size === 0) return []
  const installed = asObj((await r.json(`${ctx.home}/.claude/plugins/installed_plugins.json`))?.plugins) ?? {}
  const out: PluginInfo[] = []
  for (const [id, st] of state) {
    if (id.endsWith('@inline')) continue
    const raw: unknown = installed[id]
    const entries: Obj[] = (Array.isArray(raw) ? raw : []).map(asObj).filter((e): e is Obj => e !== null)
    const entry =
      (ctx.projectPath ? entries.find((e) => e.projectPath === ctx.projectPath) : undefined) ??
      entries.find((e) => e.scope === 'user')
    if (typeof entry?.installPath !== 'string') {
      if (st.enabled) r.warnings.push(`Plugin ${id} is enabled but not installed`)
      continue
    }
    out.push({ id, name: id.split('@')[0]!, ...st, installPath: entry.installPath })
  }
  return out
}

function pluginItem(p: PluginInfo, kind: InventoryKind, name: string, source: string): InventoryItem {
  return {
    kind,
    name,
    scope: 'plugin',
    source,
    plugin: { id: p.id, enabledIn: p.enabledIn },
    state: p.enabled ? 'enabled' : 'disabled',
    ...(!p.enabled && { stateReason: `plugin disabled in ${p.enabledIn}` }),
  }
}

// --- Skills ---

const SKILL_RANK: Partial<Record<InventoryScope, number>> = { managed: 0, user: 1, project: 2 }

async function resolveSkills(r: Reader, ctx: InventoryContext, plugins: PluginInfo[]): Promise<InventoryItem[]> {
  const cands: Candidate[] = []
  const add = (scope: InventoryScope, name: string, source: string, description?: string, command = false) =>
    cands.push({ rank: SKILL_RANK[scope] ?? 9, command, item: { kind: 'skill', name, scope, source, state: 'enabled', ...(description && { description }) } })

  const roots: [InventoryScope, string | null][] = [
    ['managed', ctx.managedDir && `${ctx.managedDir}/.claude`],
    ['user', `${ctx.home}/.claude`],
    ['project', ctx.projectPath && `${ctx.projectPath}/.claude`],
  ]
  for (const [scope, root] of roots) {
    if (!root) continue
    for (const s of await skillDirs(r, `${root}/skills`, scope === 'user' ? ['synced'] : [])) {
      add(scope, s.fm.name || s.dir, s.path, truncate(s.fm.description))
    }
    if (scope === 'managed') continue
    for (const f of await walkMd(r, `${root}/commands`)) {
      add(scope, [...f.segs, f.base].join(':'), f.path, truncate(parseFrontmatter((await r.text(f.path)) ?? '').description), true)
    }
  }
  for (const s of await skillDirs(r, `${ctx.home}/.claude/skills/synced`)) {
    add('user', `anthropic-skills:${s.fm.name || s.dir}`, s.path, truncate(s.fm.description))
  }
  applyPrecedence(cands)

  const items = cands.map((c) => c.item)
  for (const p of plugins) {
    const skills = new Map<string, InventoryItem>()
    for (const s of await skillDirs(r, `${p.installPath}/skills`)) {
      const item = { ...pluginItem(p, 'skill', pluginName(p.name, s.fm.name || s.dir), s.path), ...(s.fm.description && { description: truncate(s.fm.description) }) }
      skills.set(item.name, item)
      items.push(item)
    }
    for (const f of await walkMd(r, `${p.installPath}/commands`)) {
      const item = pluginItem(p, 'skill', pluginName(p.name, [...f.segs, f.base].join(':')), f.path)
      const skill = skills.get(item.name)
      if (skill && item.state === 'enabled') {
        // A plugin shipping both skills/<x>/SKILL.md and commands/<x>.md: the skill wins, as in other scopes.
        item.state = 'shadowed'
        item.stateReason = 'plugin skill wins over plugin command'
        item.shadowedBy = { scope: 'plugin', source: skill.source }
      }
      items.push(item)
    }
  }
  return items
}

// --- Agents ---

const AGENT_RANK: Partial<Record<InventoryScope, number>> = { managed: 0, project: 1, user: 2, builtin: 3 }

async function resolveAgents(r: Reader, ctx: InventoryContext, plugins: PluginInfo[]): Promise<InventoryItem[]> {
  const cands: Candidate[] = BUILTIN_AGENTS.map((name) => ({ rank: 3, item: { kind: 'agent', name, scope: 'builtin', source: 'built-in', state: 'enabled' } }))
  const roots: [InventoryScope, string | null][] = [
    ['managed', ctx.managedDir && `${ctx.managedDir}/.claude/agents`],
    ['project', ctx.projectPath && `${ctx.projectPath}/.claude/agents`],
    ['user', `${ctx.home}/.claude/agents`],
  ]
  for (const [scope, dir] of roots) {
    if (!dir) continue
    for (const f of await walkMd(r, dir)) {
      const fm = parseFrontmatter((await r.text(f.path)) ?? '')
      if (!fm.name) {
        r.warnings.push(`Agent file without a name: ${f.path}`)
        continue
      }
      const description = truncate(fm.description)
      cands.push({ rank: AGENT_RANK[scope] ?? 9, item: { kind: 'agent', name: fm.name, scope, source: f.path, state: 'enabled', ...(description && { description }) } })
    }
  }
  applyPrecedence(cands)

  const items = cands.map((c) => c.item)
  for (const p of plugins) {
    for (const f of await walkMd(r, `${p.installPath}/agents`)) {
      const fm = parseFrontmatter((await r.text(f.path)) ?? '')
      const name = pluginName(p.name, [...f.segs, fm.name || f.base].join(':'))
      items.push({ ...pluginItem(p, 'agent', name, f.path), ...(fm.description && { description: truncate(fm.description) }) })
    }
  }
  return items
}

// --- MCP ---

const MCP_RANK: Partial<Record<InventoryScope, number>> = { managed: 0, local: 1, project: 2, user: 3 }
const TRANSPORTS: McpTransport[] = ['stdio', 'http', 'sse', 'ws', 'sdk']
const DEFAULT_PORTS: Record<string, string> = { http: '80', https: '443', ws: '80', wss: '443' }

/** scheme, host (lowercased, default port dropped) and the rest (path/query) of a URL; userinfo discarded. */
function splitUrl(url: string): { scheme: string; host: string; rest: string } | null {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(.*)$/i.exec(url.trim())
  if (!m) return null
  const scheme = m[1]!.toLowerCase()
  const authority = m[2]!
  // userinfo may itself contain '@' (unencoded passwords): the host follows the last one
  const hp = /^(\[[^\]]*\]|[^:]*)(?::(\d*))?$/.exec(authority.slice(authority.lastIndexOf('@') + 1).toLowerCase())
  if (!hp) return null
  const port = hp[2] && hp[2] !== DEFAULT_PORTS[scheme] ? `:${hp[2]}` : ''
  return { scheme, host: `${hp[1]}${port}`, rest: m[3]! }
}

function mcpCandidate(name: string, raw: unknown, scope: InventoryScope, source: string, plugin?: PluginInfo): Candidate | null {
  const cfg = asObj(raw)
  if (!cfg) return null
  const command = typeof cfg.command === 'string' ? cfg.command : null
  const url = typeof cfg.url === 'string' ? splitUrl(cfg.url) : null
  const type = typeof cfg.type === 'string' ? cfg.type : null
  const transport: McpTransport = type
    ? (TRANSPORTS.find((t) => t === type) ?? 'unknown')
    : command ? 'stdio' : url ? 'http' : 'unknown'
  // first token only: a command string may carry inline args (tokens)
  const endpoint = url ? url.host : command ? (command.trim().split(/\s+/)[0]!.split(/[\\/]/).pop() ?? '') : ''
  const args = Array.isArray(cfg.args) ? cfg.args.map(String).join(' ') : ''
  const key = url ? `${url.scheme}://${url.host}${url.rest.replace(/\/+$/, '')}` : command ? `${command} ${args}` : undefined
  const toolPrefix = plugin ? `mcp__plugin_${sanitize(plugin.name)}_${sanitize(name)}__` : `mcp__${sanitize(name)}__`
  const mcp = { transport, endpoint, toolPrefix }
  const item: InventoryItem = plugin
    ? { ...pluginItem(plugin, 'mcp', `plugin:${plugin.name}:${name}`, source), mcp }
    : { kind: 'mcp', name, scope, source, state: 'enabled', mcp }
  return { rank: MCP_RANK[scope] ?? 9, item, ...(key && { key }) }
}

const serverMap = (json: Obj | null, field = 'mcpServers'): [string, unknown][] => Object.entries(asObj(json?.[field]) ?? {})

async function resolveMcp(r: Reader, ctx: InventoryContext, settings: Settings[], plugins: PluginInfo[]): Promise<InventoryItem[]> {
  const cands: Candidate[] = []
  const add = (entries: [string, unknown][], scope: InventoryScope, source: string) => {
    for (const [name, raw] of entries) {
      const c = mcpCandidate(name, raw, scope, source)
      if (c) cands.push(c)
    }
  }
  const managedSettings = settings.find((s) => s.source === 'managed')?.json ?? null
  if (ctx.managedDir) {
    const path = `${ctx.managedDir}/managed-mcp.json`
    add(serverMap(await r.json(path)), 'managed', path)
    add(serverMap(managedSettings, 'managedMcpServers'), 'managed', `${ctx.managedDir}/managed-settings.json`)
  }
  const claudeJsonPath = `${ctx.home}/.claude.json`
  const claudeJson = await r.json(claudeJsonPath)
  const projectEntry = ctx.projectPath ? asObj(asObj(claudeJson?.projects)?.[ctx.projectPath]) : null
  if (ctx.projectPath) {
    add(serverMap(projectEntry), 'local', claudeJsonPath)
    const path = `${ctx.projectPath}/.mcp.json`
    add(serverMap(await r.json(path)), 'project', path)
  }
  add(serverMap(claudeJson), 'user', claudeJsonPath)
  applyPrecedence(cands)

  // State of the name winners
  const approval = [...settings.map((s) => s.json), ...(projectEntry ? [projectEntry] : [])]
  const listed = (field: string) => new Set(approval.flatMap((j) => strings(j[field])))
  const rejected = listed('disabledMcpjsonServers')
  const approved = listed('enabledMcpjsonServers')
  const enableAll = approval.some((j) => j.enableAllProjectMcpServers === true)
  const disabled = new Set(strings(projectEntry?.disabledMcpServers))
  const deniedList: unknown = managedSettings?.deniedMcpServers
  const denied = new Set(
    (Array.isArray(deniedList) ? deniedList : []).flatMap((d: unknown) => {
      const n = asObj(d)?.serverName
      return typeof n === 'string' ? [n] : []
    }),
  )
  const setState = (it: InventoryItem, state: InventoryItem['state'], reason: string) => Object.assign(it, { state, stateReason: reason })
  const gate = (it: InventoryItem, rawName: string) => {
    if (it.state === 'shadowed') return
    if (denied.has(rawName)) setState(it, 'disabled', 'deniedMcpServers')
    else if (it.scope === 'project') {
      if (rejected.has(rawName)) setState(it, 'disabled', 'disabledMcpjsonServers')
      else if (!enableAll && !approved.has(rawName)) setState(it, 'pending', 'awaiting approval')
    } else if (disabled.has(it.name)) setState(it, 'disabled', 'disabledMcpServers')
  }
  for (const c of cands) gate(c.item, c.item.name)

  // Plugin servers: shadowed by an enabled higher-precedence server with the same endpoint
  const enabledKeys = new Map<string, Candidate>()
  for (const c of cands) if (c.key && c.item.state === 'enabled' && !enabledKeys.has(c.key)) enabledKeys.set(c.key, c)
  for (const p of plugins) {
    const mcpJson = await r.json(`${p.installPath}/.mcp.json`)
    const fromMcpJson = mcpJson && (asObj(mcpJson.mcpServers) ? serverMap(mcpJson) : Object.entries(mcpJson))
    const manifest = await r.json(`${p.installPath}/.claude-plugin/plugin.json`)
    for (const [entries, source] of [[fromMcpJson ?? [], `${p.installPath}/.mcp.json`], [serverMap(manifest), `${p.installPath}/.claude-plugin/plugin.json`]] as const) {
      for (const [name, raw] of entries) {
        const c = mcpCandidate(name, raw, 'plugin', source, p)
        if (!c) continue
        const winner = c.key ? enabledKeys.get(c.key) : undefined
        if (winner) shadow(c, winner, `same endpoint as ${winner.item.name}`)
        else gate(c.item, name)
        cands.push(c)
      }
    }
  }
  return cands.map((c) => c.item)
}

/** Resolves configured skills, agents and MCP servers. Never throws; unreadable/malformed files become warnings. */
export async function resolveInventory(io: InventoryIO, ctx: InventoryContext): Promise<Inventory> {
  const r = makeReader(io)
  const settings = await readSettings(r, ctx)
  const plugins = await resolvePlugins(r, ctx, settings)
  const items = [
    ...(await resolveSkills(r, ctx, plugins)),
    ...(await resolveAgents(r, ctx, plugins)),
    ...(await resolveMcp(r, ctx, settings, plugins)),
  ].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name))
  return { items, resolvedAt: ctx.now, warnings: r.warnings }
}

// --- Transcript availability (fed by the session accumulator) ---

const AVAILABILITY_TYPES = new Set(['skill_listing', 'agent_listing_delta', 'deferred_tools_delta', 'mcp_instructions_delta', 'invoked_skills'])

export interface AvailabilityCollector {
  push(msg: RawJsonlMessage): void
  snapshot(): SessionAvailability | undefined
}

export function createAvailabilityCollector(): AvailabilityCollector {
  const sets = {
    skills: new Set<string>(),
    agents: new Set<string>(),
    builtInAgents: new Set<string>(),
    mcpServers: new Set<string>(),
    mcpServersNotConnected: new Set<string>(),
    mcpTools: new Set<string>(),
    bundledSkills: new Set<string>(),
  }
  let firstRecordedAt: string | null = null
  let entrypoint: string | undefined
  const addTools = (names: string[]) => {
    for (const n of names) {
      const server = mcpServerSegment(n)
      if (server === null) continue
      sets.mcpTools.add(n)
      if (server) sets.mcpServers.add(server)
    }
  }

  function push(msg: RawJsonlMessage): void {
    if (!entrypoint && typeof msg.entrypoint === 'string' && msg.entrypoint) entrypoint = msg.entrypoint
    const a = msg.type === 'attachment' ? msg.attachment : undefined
    const isShape = msg.type === 'api-request-shape'
    if (!isShape && !(a?.type && AVAILABILITY_TYPES.has(a.type))) return
    firstRecordedAt ??= msg.timestamp ?? ''
    if (isShape) return addTools(strings(msg.shape?.tools))
    if (!a) return
    const addAll = (set: Set<string>, ...lists: unknown[]) => lists.forEach((l) => strings(l).forEach((n) => set.add(n)))
    if (a.type === 'skill_listing') addAll(sets.skills, a.names)
    else if (a.type === 'agent_listing_delta') {
      addAll(sets.agents, a.addedTypes, a.builtInTypes, a.builtInPluginTypes)
      addAll(sets.builtInAgents, a.builtInTypes, a.builtInPluginTypes)
    } else if (a.type === 'deferred_tools_delta') {
      addTools(strings(a.addedNames))
      addAll(sets.mcpServersNotConnected, a.pendingMcpServers, a.needsAuthMcpServers, a.failedMcpServers)
    } else if (a.type === 'mcp_instructions_delta') addAll(sets.mcpServers, a.addedNames)
    else if (Array.isArray(a.skills)) {
      for (const s of a.skills) {
        const o = asObj(s)
        if (typeof o?.name === 'string' && typeof o.path === 'string' && o.path.startsWith('bundled:')) sets.bundledSkills.add(o.name)
      }
    }
  }

  function snapshot(): SessionAvailability | undefined {
    if (firstRecordedAt === null) return undefined
    const sorted = (s: Set<string>) => [...s].sort()
    return {
      skills: sorted(sets.skills),
      agents: sorted(sets.agents),
      builtInAgents: sorted(sets.builtInAgents),
      mcpServers: sorted(sets.mcpServers),
      ...(sets.mcpServersNotConnected.size > 0 && { mcpServersNotConnected: sorted(sets.mcpServersNotConnected) }),
      mcpTools: sorted(sets.mcpTools),
      bundledSkills: sorted(sets.bundledSkills),
      firstRecordedAt,
      ...(entrypoint && { entrypoint }),
    }
  }

  return { push, snapshot }
}

// --- Usage ---

function attributed(requests: RequestRecord[], pricingTable?: Record<string, ModelPricing>): Pick<UsageEntry, 'tokens' | 'costUsd'> {
  if (requests.length === 0) return { tokens: null, costUsd: null }
  const tokens = requests.reduce(
    (n, { usage: u }) => n + u.inputTokens + u.outputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens,
    0,
  )
  return { tokens, costUsd: pricingTable ? calculateRequestsCost(requests, pricingTable).totalUSD : null }
}

/** Per-item usage of one session: skills (incl. typed commands), agents by type, MCP servers by raw tool segment. */
export function extractUsage(detail: SessionDetail, pricingTable?: Record<string, ModelPricing>): UsageEntry[] {
  const entries = new Map<string, UsageEntry>()
  const touch = (kind: InventoryKind, name: string, timestamp: string | null, n = 1): UsageEntry => {
    const key = `${kind}\0${name}`
    const e = entries.get(key) ?? { kind, name, count: 0, firstUse: null, lastUse: null, tokens: null, costUsd: null }
    entries.set(key, e)
    e.count += n
    if (timestamp) {
      if (!e.firstUse || timestamp < e.firstUse) e.firstUse = timestamp
      if (!e.lastUse || timestamp > e.lastUse) e.lastUse = timestamp
    }
    return e
  }
  const mcpTool = (toolName: string, timestamp: string | null, n = 1) => {
    const server = mcpServerSegment(toolName)
    if (server === null) return
    const e = touch('mcp', server, timestamp, n)
    e.tools = { ...e.tools, [toolName]: (e.tools?.[toolName] ?? 0) + n }
  }

  for (const s of [...detail.skills, ...detail.agents.flatMap((a) => a.skills ?? [])]) touch('skill', s.skill, s.timestamp)
  for (const c of detail.typedCommands ?? []) {
    const e = touch('skill', c.name, c.timestamp)
    e.typed = (e.typed ?? 0) + 1
  }
  for (const t of detail.turns) for (const c of t.toolCalls) mcpTool(c.toolName, t.timestamp)
  const agentIds = new Map<string, Set<string>>()
  /** Types with an invocation lacking agentId: their requests can't all be found, so no cost. */
  const agentIdMissing = new Set<string>()
  const agentTokens = new Map<string, number>()
  for (const a of detail.agents) {
    touch('agent', a.subagentType, a.timestamp)
    if (a.agentId) agentIds.set(a.subagentType, (agentIds.get(a.subagentType) ?? new Set()).add(a.agentId))
    else agentIdMissing.add(a.subagentType)
    if (a.totalTokens !== undefined) agentTokens.set(a.subagentType, (agentTokens.get(a.subagentType) ?? 0) + a.totalTokens)
    for (const [tool, n] of Object.entries(a.toolCalls ?? {})) mcpTool(tool, null, n)
  }

  for (const e of entries.values()) {
    if (e.kind === 'skill') Object.assign(e, attributed(detail.requests.filter((r) => r.attributionSkill === e.name), pricingTable))
    else if (e.kind === 'mcp') {
      Object.assign(e, attributed(detail.requests.filter((r) => r.attributionMcpServer !== undefined && sanitize(r.attributionMcpServer) === e.name), pricingTable))
    } else {
      const ids = agentIds.get(e.name)
      const reqs = ids ? detail.requests.filter((r) => r.agentId !== undefined && ids.has(r.agentId)) : []
      e.tokens = agentTokens.get(e.name) ?? null
      e.costUsd = pricingTable && reqs.length > 0 && !agentIdMissing.has(e.name) ? calculateRequestsCost(reqs, pricingTable).totalUSD : null
    }
  }
  return [...entries.values()]
}

// --- Join ---

/** MCP usage regrouped per configured server: each tool resolved via mcpServerOfTool (longest toolPrefix). */
function splitMcpUsage(u: UsageEntry, mcpItems: InventoryItem[]): UsageEntry[] {
  const groups = new Map<string, Record<string, number>>()
  for (const [tool, n] of Object.entries(u.tools ?? {})) {
    const server = mcpServerOfTool(tool, mcpItems) ?? u.name
    groups.set(server, { ...groups.get(server), [tool]: n })
  }
  if (groups.size === 0) return [{ ...u, name: mcpServerOfTool(`mcp__${u.name}__`, mcpItems) ?? u.name }]
  if (groups.size === 1) return [{ ...u, name: [...groups.keys()][0]! }]
  // Split: per-tool counts are exact; times are the segment's; tokens can't be split (not attributable).
  return [...groups].map(([name, tools]) => ({
    ...u,
    name,
    tools,
    count: Object.values(tools).reduce((a, b) => a + b, 0),
    tokens: null,
    costUsd: null,
  }))
}

function mergeUsage(a: UsageEntry, b: UsageEntry): UsageEntry {
  const min = (x: string | null, y: string | null) => (x && y ? (x < y ? x : y) : (x ?? y))
  const max = (x: string | null, y: string | null) => (x && y ? (x > y ? x : y) : (x ?? y))
  const tools = { ...a.tools }
  for (const [t, n] of Object.entries(b.tools ?? {})) tools[t] = (tools[t] ?? 0) + n
  return {
    ...a,
    count: a.count + b.count,
    firstUse: min(a.firstUse, b.firstUse),
    lastUse: max(a.lastUse, b.lastUse),
    tokens: a.tokens !== null && b.tokens !== null ? a.tokens + b.tokens : null,
    costUsd: a.costUsd !== null && b.costUsd !== null ? a.costUsd + b.costUsd : null,
    tools,
    ...((a.typed ?? b.typed) !== undefined && { typed: (a.typed ?? 0) + (b.typed ?? 0) }),
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** One row per (kind, name): today's config, session availability and session usage. */
export function joinInventory(inv: Inventory | null, availability: SessionAvailability | undefined, usage: UsageEntry[]): InventoryRow[] {
  const items = inv?.items ?? []
  const mcpItems = items.filter((i) => i.kind === 'mcp')
  const rows = new Map<string, InventoryRow>()
  const listedKeys = new Set<string>()
  const row = (kind: InventoryKind, name: string): InventoryRow => {
    const key = `${kind}\0${name}`
    const r = rows.get(key) ?? { kind, name, scope: 'unknown', configured: null, listedInSession: null, used: null }
    rows.set(key, r)
    return r
  }
  /** Configured MCP name for a listed/used server name or raw segment. */
  const mcpName = (name: string): string =>
    (mcpItems.find((i) => i.name === name) ?? mcpItems.find((i) => i.mcp?.toolPrefix === `mcp__${sanitize(name)}__`))?.name ?? name

  for (const it of items) {
    const r = row(it.kind, it.name)
    if (!r.configured || (r.configured.state === 'shadowed' && it.state !== 'shadowed')) r.configured = it
  }
  if (availability) {
    const listed: [InventoryKind, string][] = [
      ...availability.skills.map((n): [InventoryKind, string] => ['skill', n]),
      ...availability.bundledSkills.map((n): [InventoryKind, string] => ['skill', n]),
      ...availability.agents.map((n): [InventoryKind, string] => ['agent', n]),
      ...availability.mcpServers.map((n): [InventoryKind, string] => ['mcp', mcpName(n)]),
    ]
    for (const [kind, name] of listed) {
      row(kind, name)
      listedKeys.add(`${kind}\0${name}`)
    }
  }
  for (const u of usage.flatMap((u) => (u.kind === 'mcp' ? splitMcpUsage(u, mcpItems) : [u]))) {
    const r = row(u.kind, u.name)
    if (!r.configured && !listedKeys.has(`${u.kind}\0${u.name}`) && u.typed === u.count && BUILTIN_COMMANDS.includes(u.name)) {
      rows.delete(`${u.kind}\0${u.name}`) // built-in command such as /clear
      continue
    }
    r.used = r.used ? mergeUsage(r.used, u) : u
  }

  const builtInAgents = new Set(availability?.builtInAgents)
  const bundled = new Set(availability?.bundledSkills)
  const host = availability?.entrypoint && availability.entrypoint !== 'cli' ? availability.entrypoint : null
  for (const [key, r] of rows) {
    r.listedInSession = availability ? listedKeys.has(key) : null
    r.scope =
      r.configured?.scope ??
      ((r.kind === 'agent' && builtInAgents.has(r.name)) || (r.kind === 'skill' && bundled.has(r.name)) ? 'builtin' : 'unknown')
    // Unconfigured MCP servers (DECISIONS #22): claude.ai connectors are named by UUID; others in a non-cli host came from the host.
    if (r.kind === 'mcp' && !r.configured) {
      if (UUID_RE.test(r.name)) Object.assign(r, { scope: 'user', sourceNote: 'claude.ai connector' })
      else if (host) Object.assign(r, { scope: 'builtin', sourceNote: `provided by ${host} (not in config files)` })
    }
  }
  return [...rows.values()]
}

/**
 * Loaded items that no session used (used is always null). When any session recorded availability,
 * "loaded" = listed in ≥ 1 session; otherwise = enabled in today's config (built-ins excluded).
 */
export function unusedAcrossSessions(sessions: InventoryRow[][]): InventoryRow[] {
  const merged = new Map<string, InventoryRow>()
  const used = new Set<string>()
  const anyRecorded = sessions.some((rows) => rows.some((r) => r.listedInSession !== null))
  for (const rows of sessions) {
    for (const r of rows) {
      const key = `${r.kind}\0${r.name}`
      if (r.used) used.add(key)
      const m = merged.get(key) ?? { ...r, used: null, listedInSession: null }
      m.configured ??= r.configured
      if (m.scope === 'unknown' && !m.configured) Object.assign(m, { scope: r.scope, sourceNote: r.sourceNote })
      m.scope = m.configured?.scope ?? m.scope
      if (m.configured) delete m.sourceNote
      if (r.listedInSession !== null) m.listedInSession = (m.listedInSession ?? false) || r.listedInSession
      merged.set(key, m)
    }
  }
  const loaded = (r: InventoryRow) =>
    anyRecorded ? r.listedInSession === true : r.configured?.state === 'enabled' && r.scope !== 'builtin'
  return [...merged].flatMap(([key, r]) => (!used.has(key) && loaded(r) ? [r] : []))
}
