import * as fs from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import * as path from 'node:path'
import {
  extractUsage,
  joinInventory,
  managedDirFor,
  resolveInventory,
  unusedAcrossSessions,
  type Inventory,
  type InventoryContext,
  type InventoryIO,
  type InventoryItem,
  type InventoryRow,
  type UsageEntry,
} from '@core/inventory'
import type { ModelPricing } from '@core/pricing'
import { repoOf } from '@core/worktree'
import type { SessionAvailability, SessionDetail } from '@/lib/parsers/types'
import { getClaudeDir } from '@/lib/utils/claude-path'
import { parseDetail } from '@/lib/parsers/session-parser'
import { scanAllSessionsWithPaths, type SessionSummaryWithPath } from '@/lib/scanner/session-scanner'
import { rowKey, type MatrixCell } from './inventory.types'

// --- Node IO ---

async function isDirEntry(dir: string, e: Dirent): Promise<boolean> {
  if (e.isDirectory()) return true
  if (!e.isSymbolicLink()) return false
  return fs.stat(path.join(dir, e.name)).then((s) => s.isDirectory(), () => false)
}

export const nodeInventoryIO: InventoryIO = {
  readText: (p) => fs.readFile(p, 'utf-8').catch(() => null),
  async listDir(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch((): Dirent[] => [])
    return Promise.all(entries.map(async (e) => ({ name: e.name, isDir: await isDirEntry(dir, e) })))
  },
}

/** Context for the live config; home is the parent of the claude dir (honours CLAUDE_HOME). */
export function inventoryContext(projectPath: string): InventoryContext {
  return {
    projectPath,
    home: path.dirname(getClaudeDir()),
    managedDir: managedDirFor(process.platform),
    now: new Date().toISOString(),
  }
}

// --- Assembly (pure apart from io) ---

export interface SessionUsage {
  sessionId: string
  /** The session's own (decoded transcript dir) project path, used to open it */
  projectPath: string
  startedAt: string
  availability?: SessionAvailability
  usage: UsageEntry[]
}

export interface SessionInventory {
  rows: InventoryRow[]
  resolvedAt: string
  warnings: string[]
  availabilityRecorded: boolean
  /** Config dir the project scopes were read from ('' = none). */
  projectPath: string
  projectName: string
  /** False when the transcript recorded no cwd: only user/global config was read. */
  projectResolved: boolean
  /** Set when the session ran in a git worktree (`<repo>/.claude/worktrees/<name>`) */
  worktree: { name: string; repoName: string } | null
}

export interface ProjectInventory {
  rows: InventoryRow[]
  sessions: { sessionId: string; projectPath: string; startedAt: string }[]
  /** rowKey → one cell per session (same order as `sessions`). */
  matrix: Record<string, MatrixCell[]>
  unused: InventoryRow[]
  resolvedAt: string
  warnings: string[]
}

export interface ProjectUsage {
  projectPath: string
  projectName: string
  inventory: Inventory
  sessions: SessionUsage[]
}

export interface GlobalItem extends InventoryItem {
  usedInProjects: { projectPath: string; projectName: string; count: number }[]
}

export async function buildSessionInventory(
  io: InventoryIO,
  ctx: InventoryContext,
  detail: SessionDetail,
  pricing?: Record<string, ModelPricing>,
): Promise<SessionInventory> {
  const inv = await resolveInventory(io, ctx)
  const repo = detail.cwd ? repoOf(detail.cwd) : null
  return {
    rows: joinInventory(inv, detail.availability, extractUsage(detail, pricing)),
    resolvedAt: inv.resolvedAt,
    warnings: inv.warnings,
    availabilityRecorded: detail.availability !== undefined,
    projectPath: ctx.projectPath,
    projectName: detail.projectName,
    projectResolved: ctx.projectPath !== '',
    worktree: repo?.worktree ? { name: repo.worktree, repoName: repo.repoName } : null,
  }
}

export function buildProjectInventory(inv: Inventory, sessions: SessionUsage[]): ProjectInventory {
  const configRows = joinInventory(inv, undefined, [])
  const perSession = sessions.map((s) => joinInventory(inv, s.availability, s.usage))
  const rows = new Map<string, InventoryRow>()
  for (const r of [...configRows, ...perSession.flat()]) {
    if (!rows.has(rowKey(r))) rows.set(rowKey(r), { ...r, used: null, listedInSession: null })
  }
  const byKey = perSession.map((sr) => new Map(sr.map((r) => [rowKey(r), r])))
  const matrix: Record<string, MatrixCell[]> = {}
  for (const key of rows.keys()) {
    matrix[key] = byKey.map((m, i): MatrixCell => {
      const r = m.get(key)
      if (r?.used) return 'used'
      if (!sessions[i].availability) return 'unknown'
      return r?.listedInSession ? 'listed' : 'none'
    })
  }
  return {
    rows: [...rows.values()],
    sessions: sessions.map(({ sessionId, projectPath, startedAt }) => ({ sessionId, projectPath, startedAt })),
    matrix,
    unused: unusedAcrossSessions(perSession),
    resolvedAt: inv.resolvedAt,
    warnings: inv.warnings,
  }
}

/** Global items, each with the projects whose sessions used that same configured item (kind, name, source). */
export function buildGlobalInventory(global: Inventory, projects: ProjectUsage[]): GlobalItem[] {
  const itemKey = (i: InventoryItem) => `${i.kind}\0${i.name}\0${i.source}`
  const perProject = projects.map((p) => {
    const counts = new Map<string, number>()
    for (const s of p.sessions) {
      for (const r of joinInventory(p.inventory, s.availability, s.usage)) {
        if (!r.used || !r.configured) continue
        const k = itemKey(r.configured)
        counts.set(k, (counts.get(k) ?? 0) + r.used.count)
      }
    }
    return { p, counts }
  })
  return global.items.map((it) => ({
    ...it,
    usedInProjects: perProject.flatMap(({ p, counts }) => {
      const count = counts.get(itemKey(it))
      return count ? [{ projectPath: p.projectPath, projectName: p.projectName, count }] : []
    }),
  }))
}

// --- Session loading (cached) ---

// ponytail: keyed on the main JSONL mtime only; subagent files written later won't invalidate.
export const USAGE_CACHE_MAX = 500
/** Insertion-ordered: the first key is the oldest. Exported for tests. */
export const usageCache = new Map<string, { mtimeMs: number; data: SessionUsage }>()

export async function loadSessionUsage(s: SessionSummaryWithPath): Promise<SessionUsage | null> {
  const stat = await fs.stat(s.filePath).catch(() => null)
  if (!stat) return null
  const hit = usageCache.get(s.filePath)
  if (hit && hit.mtimeMs === stat.mtimeMs) return hit.data
  const detail = await parseDetail(s.filePath, s.sessionId, s.projectPath, s.projectName).catch(() => null)
  if (!detail) return null
  const data: SessionUsage = {
    sessionId: s.sessionId,
    projectPath: s.projectPath,
    startedAt: s.startedAt,
    availability: detail.availability,
    usage: extractUsage(detail),
  }
  usageCache.delete(s.filePath)
  usageCache.set(s.filePath, { mtimeMs: stat.mtimeMs, data })
  if (usageCache.size > USAGE_CACHE_MAX) usageCache.delete(usageCache.keys().next().value!)
  return data
}

const BATCH_SIZE = 10

export async function loadSessionUsages(summaries: SessionSummaryWithPath[]): Promise<SessionUsage[]> {
  const out: SessionUsage[] = []
  for (let i = 0; i < summaries.length; i += BATCH_SIZE) {
    const batch = await Promise.all(summaries.slice(i, i + BATCH_SIZE).map(loadSessionUsage))
    for (const u of batch) if (u) out.push(u)
  }
  return out
}

/** A repo with its sessions; git worktree sessions are grouped under their parent repo. */
export interface ProjectSessions {
  /** Repo path (SessionSummary.repoPath) */
  projectPath: string
  /** Repo name (SessionSummary.repoName) */
  projectName: string
  /** Repo path derived from a recorded session cwd (the main checkout for worktrees); '' when no session recorded one (then only user/global config is read). */
  configPath: string
  lastActiveAt: string
  sessions: SessionSummaryWithPath[]
}

/** All projects with sessions, newest activity first; sessions newest first. */
export async function listProjectSessions(): Promise<ProjectSessions[]> {
  return groupProjects(await scanAllSessionsWithPaths())
}

/** Scanned project by its path; throws when the path isn't one of them (never trust it as a config dir). */
export function findProject(projects: ProjectSessions[], projectPath: string): ProjectSessions {
  const project = projects.find((p) => p.projectPath === projectPath)
  if (!project) throw new Error('Project not found')
  return project
}

export function groupProjects(summaries: SessionSummaryWithPath[]): ProjectSessions[] {
  const byProject = new Map<string, ProjectSessions>()
  for (const s of summaries) {
    const p = byProject.get(s.repoPath) ?? {
      projectPath: s.repoPath,
      projectName: s.repoName,
      configPath: '',
      lastActiveAt: s.lastActiveAt,
      sessions: [],
    }
    p.sessions.push(s)
    if (!p.configPath && s.cwd) p.configPath = s.repoPath
    byProject.set(s.repoPath, p)
  }
  return [...byProject.values()]
}
