import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { resolveInventory } from '@core/inventory'
import { getMergedPricing } from '@core/pricing'
import { extractProjectName } from '@/lib/utils/claude-path'
import { parseDetail } from '@/lib/parsers/session-parser'
import { findSessionFile } from '@/features/session-detail/find-session-file'
import { getSettings } from '@/features/settings/settings.api'
import {
  buildGlobalInventory,
  buildProjectInventory,
  buildSessionInventory,
  inventoryContext,
  listProjectSessions,
  loadSessionUsages,
  nodeInventoryIO,
  type GlobalItem,
  type ProjectInventory,
  type SessionInventory,
} from './inventory.server'

const GLOBAL_PROJECTS = 30
const GLOBAL_SESSIONS_PER_PROJECT = 20

export const getSessionInventory = createServerFn({ method: 'GET' })
  .validator(z.object({ sessionId: z.string().min(1), projectPath: z.string() }))
  .handler(async ({ data }): Promise<SessionInventory> => {
    const file = await findSessionFile(data.sessionId, data.projectPath)
    if (!file) throw new Error(`Session not found: ${data.sessionId}`)
    const detail = await parseDetail(file.path, data.sessionId, data.projectPath, extractProjectName(data.projectPath))
    const pricing = getMergedPricing(await getSettings())
    return buildSessionInventory(nodeInventoryIO, inventoryContext(detail.cwd ?? data.projectPath), detail, pricing)
  })

export const getProjectInventory = createServerFn({ method: 'GET' })
  .validator(z.object({ projectPath: z.string().min(1), n: z.number().int().min(1).max(100).default(20) }))
  .handler(async ({ data }): Promise<ProjectInventory & { projectPath: string; projectName: string; configPath: string }> => {
    const project = (await listProjectSessions()).find((p) => p.projectPath === data.projectPath)
    const configPath = project?.configPath ?? data.projectPath
    const [inv, sessions] = await Promise.all([
      resolveInventory(nodeInventoryIO, inventoryContext(configPath)),
      loadSessionUsages(project?.sessions.slice(0, data.n) ?? []),
    ])
    return {
      ...buildProjectInventory(inv, sessions),
      projectPath: data.projectPath,
      projectName: project?.projectName ?? extractProjectName(data.projectPath),
      configPath,
    }
  })

export interface GlobalInventory {
  items: GlobalItem[]
  resolvedAt: string
  warnings: string[]
  projects: { projectPath: string; projectName: string; sessionCount: number; lastActiveAt: string }[]
}

export const getGlobalInventory = createServerFn({ method: 'GET' }).handler(async (): Promise<GlobalInventory> => {
  const projects = await listProjectSessions()
  const recent = [...projects].sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt)).slice(0, GLOBAL_PROJECTS)
  const global = await resolveInventory(nodeInventoryIO, inventoryContext(''))
  const usage = []
  for (const p of recent) {
    usage.push({
      projectPath: p.projectPath,
      projectName: p.projectName,
      inventory: await resolveInventory(nodeInventoryIO, inventoryContext(p.configPath)),
      sessions: await loadSessionUsages(p.sessions.slice(0, GLOBAL_SESSIONS_PER_PROJECT)),
    })
  }
  return {
    items: buildGlobalInventory(global, usage),
    resolvedAt: global.resolvedAt,
    warnings: global.warnings,
    projects: projects.map((p) => ({
      projectPath: p.projectPath,
      projectName: p.projectName,
      sessionCount: p.sessions.length,
      lastActiveAt: p.lastActiveAt,
    })),
  }
})
