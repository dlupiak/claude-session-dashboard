// Finding session transcripts and reading them incrementally through $.fs (read-only).
import type { EngineInterface } from 'claude-code'
import {
  createSessionAccumulator,
  createSubagentAccumulator,
  parseSubagentMeta,
  subagentMetaPath,
} from '../packages/core/src/session-parser'
import type {
  SessionAccumulator,
  SubagentAccumulator,
  SubagentDetail,
  SubagentMeta,
} from '../packages/core/src/session-parser'
import { pricingSettingsFrom } from '../packages/core/src/pricing'
import type { PricingSettings } from '../packages/core/src/pricing'
import type { SessionDetail } from '../packages/core/src/types'

export type Io = Pick<EngineInterface, 'fs' | 'env' | 'session' | 'clock'>

/** $.fs.read answers at most 4 MiB per call. */
export const CHUNK_BYTES = 4 * 1024 * 1024
const SESSION_ID = /^[A-Za-z0-9-]+$/
const AGENT_FILE = /^agent-(.+)\.jsonl$/
const NEWLINE = 10
const PRICING_TTL_MS = 5000
/** Missing subagent meta is retried every this many refreshes. */
const META_RETRY_TICKS = 5

/** Index of the last `/` or `\\`, -1 when none. */
function lastSeparator(path: string): number {
  return path.search(/[\\/][^\\/]*$/)
}

export function basename(path: string): string {
  return path.slice(lastSeparator(path) + 1)
}

export function dirname(path: string): string {
  const i = lastSeparator(path)
  return i < 0 ? '' : path.slice(0, i)
}

export function sessionIdOf(path: string): string {
  return basename(path).replace(/\.jsonl$/, '')
}

// --- base64 (the module has no Buffer; Uint8Array.fromBase64 is used where the runtime has it) ---

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_INDEX = new Uint8Array(128)
for (let i = 0; i < B64.length; i++) B64_INDEX[B64.charCodeAt(i)] = i
const fromBase64 = (Uint8Array as unknown as { fromBase64?: (text: string) => Uint8Array }).fromBase64

export function decodeBase64(text: string): Uint8Array {
  if (fromBase64) return fromBase64(text)
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let bits = 0
  let acc = 0
  let o = 0
  for (let i = 0; i < clean.length; i++) {
    acc = ((acc << 6) | (B64_INDEX[clean.charCodeAt(i)] ?? 0)) & 0xffffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[o++] = (acc >> bits) & 0xff
    }
  }
  return out.subarray(0, o)
}

export function encodeBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0
    const b = bytes[i + 1] ?? 0
    const c = bytes[i + 2] ?? 0
    const n = (a << 16) | (b << 8) | c
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63)
    out += i + 1 < bytes.length ? B64.charAt((n >> 6) & 63) : '='
    out += i + 2 < bytes.length ? B64.charAt(n & 63) : '='
  }
  return out
}

// --- incremental line reading ---

export interface Tail {
  path: string
  /** Bytes consumed from the file so far. */
  offset: number
  /** Bytes after the last newline, held until the line completes. */
  rest: Uint8Array
}

export function newTail(path: string): Tail {
  return { path, offset: 0, rest: new Uint8Array(0) }
}

const decoder = new TextDecoder()

/**
 * Hands `onLines` the complete lines appended since `tail.offset`, one chunk (at most 4 MiB, cut on
 * newline bytes so no multi-byte character is split) at a time, yielding to the host between chunks.
 * `tail` advances only past chunks whose lines were handed over, so a failed read resumes there.
 * false when the file shrank.
 */
export async function readNewLines(
  io: Pick<Io, 'fs' | 'clock'>,
  tail: Tail,
  onLines: (lines: string[]) => void,
  chunkBytes = CHUNK_BYTES,
): Promise<boolean> {
  const { size } = await io.fs.stat(tail.path)
  if (size < tail.offset) return false
  while (tail.offset < size) {
    const length = Math.min(chunkBytes, size - tail.offset)
    const { base64 } = await io.fs.read(tail.path, { as: 'bytes', offset: tail.offset, length })
    const bytes = decodeBase64(base64)
    if (bytes.length === 0) break
    const buf = new Uint8Array(tail.rest.length + bytes.length)
    buf.set(tail.rest)
    buf.set(bytes, tail.rest.length)
    const cut = buf.lastIndexOf(NEWLINE)
    if (cut >= 0) onLines(decoder.decode(buf.subarray(0, cut)).split('\n').filter(Boolean))
    tail.rest = cut >= 0 ? buf.slice(cut + 1) : buf
    tail.offset += bytes.length
    if (tail.offset < size) await io.clock.sleep(0)
  }
  return true
}

// --- per-transcript state (module variables: a reload re-reads from 0) ---

interface SubSource extends Tail {
  agentId: string
  acc: SubagentAccumulator
  meta: SubagentMeta | null
  detail: SubagentDetail
  /** `size:mtimeMs` of the list entry when last read; '' until read once. */
  seen: string
  /** Lines pushed since `detail` was taken. */
  dirty: boolean
}

export interface Source {
  path: string
  sessionId: string
  main: Tail & { acc: SessionAccumulator }
  subs: Map<string, SubSource>
  pricing: PricingSettings
  /** Clock time pricing was last read; -Infinity until then. */
  pricingAt: number
  /** null until the first load finished. */
  detail: SessionDetail | null
  error: string | null
  /** Something changed since `detail` was taken; cleared only after a snapshot succeeded. */
  dirty: boolean
  /** Refreshes so far (paces meta retries). */
  ticks: number
}

const sources = new Map<string, Source>()
const inFlight = new Map<string, Promise<boolean>>()

export function getSource(path: string): Source | undefined {
  return sources.get(path)
}

/** Drops every loaded source but those in `keep`. */
export function retainSources(keep: string[]): void {
  for (const path of sources.keys()) if (!keep.includes(path)) sources.delete(path)
}

function newSource(path: string, pricing: PricingSettings, pricingAt: number): Source {
  const sessionId = sessionIdOf(path)
  const project = basename(dirname(path))
  return {
    path,
    sessionId,
    main: {
      ...newTail(path),
      acc: createSessionAccumulator({ sessionId, projectPath: project, projectName: project, filePath: path }),
    },
    subs: new Map(),
    pricing,
    pricingAt,
    detail: null,
    error: null,
    dirty: true,
    ticks: 0,
  }
}

/** Dashboard pricing overrides from ~/.claude-dashboard/settings.json; defaults on any error. */
async function readPricing(io: Pick<Io, 'fs' | 'env'>): Promise<PricingSettings> {
  try {
    const home = await io.env.get('HOME')
    if (!home) return pricingSettingsFrom(null)
    return pricingSettingsFrom(JSON.parse(await io.fs.read(`${home}/.claude-dashboard/settings.json`)))
  } catch {
    return pricingSettingsFrom(null)
  }
}

/** Re-reads the pricing overrides when the last read is more than 5 s old. */
export async function refreshPricing(io: Pick<Io, 'fs' | 'env' | 'clock'>, src: Source): Promise<void> {
  const now = await io.clock.now()
  if (now - src.pricingAt < PRICING_TTL_MS) return
  src.pricingAt = now
  src.pricing = await readPricing(io)
}

async function readMeta(io: Pick<Io, 'fs'>, path: string): Promise<SubagentMeta | null> {
  try {
    return parseSubagentMeta(await io.fs.read(subagentMetaPath(path)))
  } catch {
    return null
  }
}

/** Picks up new subagent files and reads what each appended; marks `src.dirty` when anything changed. */
async function refreshSubagents(io: Pick<Io, 'fs' | 'clock'>, src: Source): Promise<void> {
  const sessionDir = src.path.replace(/\.jsonl$/, '')
  const stamps = new Map<string, string>()
  for (const dir of [`${sessionDir}/subagents`, `${sessionDir}/agents`]) {
    const entries = await io.fs.list(dir).catch(() => []) // a missing dir is the common case
    for (const entry of entries) {
      const agentId = AGENT_FILE.exec(entry.name)?.[1]
      if (entry.kind !== 'file' || agentId === undefined) continue
      stamps.set(agentId, `${entry.size}:${entry.mtimeMs}`)
      if (src.subs.has(agentId)) continue
      const acc = createSubagentAccumulator(agentId, src.sessionId, `${dir}/${entry.name}`)
      src.subs.set(agentId, { ...newTail(`${dir}/${entry.name}`), agentId, acc, meta: null, detail: acc.snapshot(), seen: '', dirty: true })
      src.dirty = true
    }
  }
  const isMetaTick = src.ticks % META_RETRY_TICKS === 0
  for (const [agentId, sub] of src.subs) {
    const stamp = stamps.get(agentId)
    if (sub.meta === null && (isMetaTick || sub.seen === '')) {
      sub.meta = await readMeta(io, sub.path)
      if (sub.meta !== null) src.dirty = true
    }
    if (stamp === undefined || stamp === sub.seen) continue
    const push = (lines: string[]) => {
      for (const line of lines) sub.acc.push(line)
      if (lines.length > 0) sub.dirty = true
    }
    try {
      if (!(await readNewLines(io, sub, push))) {
        Object.assign(sub, newTail(sub.path), { acc: createSubagentAccumulator(agentId, src.sessionId, sub.path), dirty: true })
        await readNewLines(io, sub, push)
      }
      sub.seen = stamp
    } catch {
      // Unread bytes stay unread (the tail only advances past consumed chunks): retried next refresh.
    }
    if (sub.dirty) {
      sub.detail = sub.acc.snapshot()
      sub.dirty = false
      src.dirty = true
    }
  }
}

async function load(io: Pick<Io, 'fs' | 'clock'>, path: string): Promise<boolean> {
  let src: Source = sources.get(path) ?? newSource(path, pricingSettingsFrom(null), -Infinity)
  sources.set(path, src)
  try {
    const push = (lines: string[]) => {
      for (const line of lines) src.main.acc.push(line)
      if (lines.length > 0) src.dirty = true
    }
    if (!(await readNewLines(io, src.main, push))) {
      // Truncated or replaced: start over from byte 0.
      src = newSource(path, src.pricing, src.pricingAt)
      sources.set(path, src)
      await readNewLines(io, src.main, push)
    }
    await refreshSubagents(io, src)
    src.ticks++
    const changed = src.dirty || src.error !== null
    if (src.dirty) {
      const subagents = [...src.subs.values()].map((s) => ({ agentId: s.agentId, meta: s.meta, detail: s.detail }))
      src.detail = src.main.acc.snapshot(subagents)
      src.dirty = false
    }
    src.error = null
    return changed
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const changed = src.error !== message
    src.error = message
    return changed
  }
}

/** Loads the transcript, or reads only what was appended since the last call; true when it changed. */
export function refreshSource(io: Pick<Io, 'fs' | 'clock'>, path: string): Promise<boolean> {
  const running = inFlight.get(path)
  if (running) return running
  const run = load(io, path).finally(() => inFlight.delete(path))
  inFlight.set(path, run)
  return run
}

// --- finding sessions ---

export interface SessionChoice {
  path: string
  id: string
  mtimeMs: number
}

// `<repo>/.claude/worktrees/<name>` encodes to `<repo-dir>--claude-worktrees-<name>` (DECISIONS #23).
const WORKTREE_DIR = '--claude-worktrees-'

/** `projectDir` plus every project dir of the same repo: the main checkout and its worktrees. */
async function repoProjectDirs(io: Pick<Io, 'fs'>, projectDir: string): Promise<string[]> {
  const root = dirname(projectDir)
  const name = basename(projectDir)
  const at = name.indexOf(WORKTREE_DIR)
  const repo = at < 0 ? name : name.slice(0, at)
  const siblings = (await io.fs.list(root).catch(() => []))
    .filter((e) => e.kind !== 'file' && (e.name === repo || e.name.startsWith(repo + WORKTREE_DIR)))
    .map((e) => `${root}/${e.name}`)
  return [...new Set([projectDir, ...siblings])]
}

/** The most recently modified transcripts of `projectDir`'s repo (worktrees included), newest first. */
export async function listProjectSessions(
  io: Pick<Io, 'fs'>,
  projectDir: string,
  limit = 10,
): Promise<SessionChoice[]> {
  const dirs = await repoProjectDirs(io, projectDir)
  const perDir = await Promise.all(
    dirs.map(async (dir) =>
      (await io.fs.list(dir).catch(() => []))
        .filter((e) => e.kind === 'file' && e.name.endsWith('.jsonl'))
        .map((e) => ({ path: `${dir}/${e.name}`, id: sessionIdOf(e.name), mtimeMs: e.mtimeMs })),
    ),
  )
  return perDir
    .flat()
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limit)
}

export type Resolved = { path: string } | { error: string }

/** `''` = current session, `last` = newest other session of this repo (worktrees included), else a session id. */
export async function resolveSession(io: Io, arg: string): Promise<Resolved> {
  const current = (await io.session.info()).transcriptPath
  const wanted = arg.trim()
  if (wanted === '') {
    return current ? { path: current } : { error: 'This session keeps no transcript on this machine' }
  }
  if (wanted === 'last') {
    const other = current
      ? (await listProjectSessions(io, dirname(current), 11)).find((s) => s.path !== current)
      : undefined
    return other ? { path: other.path } : { error: 'No other session in this project' }
  }
  if (!SESSION_ID.test(wanted)) return { error: `No session ${wanted} found` }
  if (current) {
    const sibling = `${dirname(current)}/${wanted}.jsonl`
    if (await io.fs.exists(sibling).catch(() => false)) return { path: sibling }
  }
  // The projects root: the current transcript's grandparent, else ~/.claude/projects.
  let root = current ? dirname(dirname(current)) : ''
  if (!root) {
    const home = await io.env.get('HOME')
    if (!home) return { error: 'HOME is not set, so sessions cannot be looked up' }
    root = `${home}/.claude/projects`
  }
  for (const dir of await io.fs.list(root).catch(() => [])) {
    if (dir.kind === 'file') continue
    const candidate = `${root}/${dir.name}/${wanted}.jsonl`
    if (await io.fs.exists(candidate).catch(() => false)) return { path: candidate }
  }
  return { error: `No session ${wanted} found` }
}
