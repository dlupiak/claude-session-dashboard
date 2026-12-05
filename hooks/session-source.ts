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

export type Io = Pick<EngineInterface, 'fs' | 'env' | 'session'>

/** $.fs.read answers at most 4 MiB per call. */
const CHUNK_BYTES = 4 * 1024 * 1024
const SESSION_ID = /^[A-Za-z0-9-]+$/
const AGENT_FILE = /^agent-(.+)\.jsonl$/
const NEWLINE = 10

export function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

export function dirname(path: string): string {
  return path.slice(0, path.lastIndexOf('/'))
}

export function sessionIdOf(path: string): string {
  return basename(path).replace(/\.jsonl$/, '')
}

// --- base64 (the module has no Buffer, and Uint8Array.fromBase64 is untyped here) ---

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]))

export function decodeBase64(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let bits = 0
  let acc = 0
  let o = 0
  for (const c of clean) {
    acc = (acc << 6) | (B64_INDEX.get(c) ?? 0)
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
 * Complete lines appended since `tail.offset`, read in chunks of at most 4 MiB as bytes and
 * cut on newline bytes (so no multi-byte character is split). null when the file shrank.
 */
export async function readNewLines(io: Pick<Io, 'fs'>, tail: Tail): Promise<string[] | null> {
  const { size } = await io.fs.stat(tail.path)
  if (size < tail.offset) return null
  const lines: string[] = []
  while (tail.offset < size) {
    const length = Math.min(CHUNK_BYTES, size - tail.offset)
    const { base64 } = await io.fs.read(tail.path, { as: 'bytes', offset: tail.offset, length })
    const bytes = decodeBase64(base64)
    if (bytes.length === 0) break
    tail.offset += bytes.length
    const buf = new Uint8Array(tail.rest.length + bytes.length)
    buf.set(tail.rest)
    buf.set(bytes, tail.rest.length)
    const cut = buf.lastIndexOf(NEWLINE)
    if (cut < 0) {
      tail.rest = buf
      continue
    }
    for (const line of decoder.decode(buf.subarray(0, cut)).split('\n')) if (line) lines.push(line)
    tail.rest = buf.slice(cut + 1)
  }
  return lines
}

// --- per-transcript state (module variables: a reload re-reads from 0) ---

interface SubSource extends Tail {
  agentId: string
  acc: SubagentAccumulator
  meta: SubagentMeta | null
  detail: SubagentDetail
  /** False until the file was read once. */
  isRead: boolean
}

export interface Source {
  path: string
  sessionId: string
  main: Tail & { acc: SessionAccumulator }
  subs: Map<string, SubSource>
  pricing: PricingSettings
  /** null until the first load finished. */
  detail: SessionDetail | null
  error: string | null
}

const sources = new Map<string, Source>()
const inFlight = new Map<string, Promise<boolean>>()

export function getSource(path: string): Source | undefined {
  return sources.get(path)
}

function newSource(path: string, pricing: PricingSettings): Source {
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
    detail: null,
    error: null,
  }
}

/** Dashboard pricing overrides from ~/.claude-dashboard/settings.json; defaults on any error. */
async function readPricing(io: Pick<Io, 'fs' | 'env'>): Promise<PricingSettings> {
  try {
    const home = await io.env.get('HOME')
    return pricingSettingsFrom(JSON.parse(await io.fs.read(`${home}/.claude-dashboard/settings.json`)))
  } catch {
    return pricingSettingsFrom(null)
  }
}

async function readMeta(io: Pick<Io, 'fs'>, path: string): Promise<SubagentMeta | null> {
  try {
    return parseSubagentMeta(await io.fs.read(subagentMetaPath(path)))
  } catch {
    return null
  }
}

/** Picks up new subagent files and reads what each appended; true when anything changed. */
async function refreshSubagents(io: Pick<Io, 'fs'>, src: Source): Promise<boolean> {
  const sessionDir = src.path.replace(/\.jsonl$/, '')
  let changed = false
  for (const dir of [`${sessionDir}/subagents`, `${sessionDir}/agents`]) {
    const entries = await io.fs.list(dir).catch(() => [])
    for (const entry of entries) {
      const agentId = AGENT_FILE.exec(entry.name)?.[1]
      if (agentId === undefined || src.subs.has(agentId)) continue
      const acc = createSubagentAccumulator(agentId, src.sessionId, `${dir}/${entry.name}`)
      src.subs.set(agentId, { ...newTail(`${dir}/${entry.name}`), agentId, acc, meta: null, detail: acc.snapshot(), isRead: false })
    }
  }
  for (const [agentId, sub] of src.subs) {
    let lines = await readNewLines(io, sub).catch(() => [] as string[])
    if (lines === null) {
      const acc = createSubagentAccumulator(agentId, src.sessionId, sub.path)
      Object.assign(sub, newTail(sub.path), { acc, isRead: false })
      lines = (await readNewLines(io, sub).catch(() => [])) ?? []
    }
    if (lines.length === 0 && sub.isRead) continue
    sub.isRead = true
    for (const line of lines) sub.acc.push(line)
    if (sub.meta === null) sub.meta = await readMeta(io, sub.path)
    sub.detail = sub.acc.snapshot()
    changed = true
  }
  return changed
}

async function load(io: Pick<Io, 'fs' | 'env'>, path: string): Promise<boolean> {
  let src = sources.get(path)
  if (!src) {
    src = newSource(path, await readPricing(io))
    sources.set(path, src)
  }
  try {
    let changed = src.detail === null
    let lines = await readNewLines(io, src.main)
    if (lines === null) {
      // Truncated or replaced: start over from byte 0.
      src = newSource(path, src.pricing)
      sources.set(path, src)
      lines = (await readNewLines(io, src.main)) ?? []
      changed = true
    }
    for (const line of lines) src.main.acc.push(line)
    if (lines.length > 0) changed = true
    if (await refreshSubagents(io, src)) changed = true
    if (changed) {
      const subagents = [...src.subs.values()].map((s) => ({ agentId: s.agentId, meta: s.meta, detail: s.detail }))
      src.detail = src.main.acc.snapshot(subagents)
    }
    if (src.error !== null) changed = true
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
export function refreshSource(io: Pick<Io, 'fs' | 'env'>, path: string): Promise<boolean> {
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

/** The most recently modified transcripts in `projectDir`, newest first. */
export async function listProjectSessions(
  io: Pick<Io, 'fs'>,
  projectDir: string,
  limit = 10,
): Promise<SessionChoice[]> {
  const entries = await io.fs.list(projectDir).catch(() => [])
  return entries
    .filter((e) => e.kind === 'file' && e.name.endsWith('.jsonl'))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limit)
    .map((e) => ({ path: `${projectDir}/${e.name}`, id: sessionIdOf(e.name), mtimeMs: e.mtimeMs }))
}

export type Resolved = { path: string } | { error: string }

/** `''` = current session, `last` = newest other session of this project, else a session id. */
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
  const home = await io.env.get('HOME')
  const root = `${home}/.claude/projects`
  for (const dir of await io.fs.list(root).catch(() => [])) {
    if (dir.kind === 'file') continue
    const candidate = `${root}/${dir.name}/${wanted}.jsonl`
    if (await io.fs.exists(candidate).catch(() => false)) return { path: candidate }
  }
  return { error: `No session ${wanted} found` }
}
