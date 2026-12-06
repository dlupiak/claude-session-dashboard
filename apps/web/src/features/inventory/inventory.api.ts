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
  findProject,
  inventoryContext,
  listProjectSessions,
  loadSessionUsages,
  nodeInventoryIO,
  type GlobalItem,
  type ProjectUsage,
  type ProjectInventory,
  type SessionInventory,
} from './inventory.server'

const GLOBAL_PROJECTS = 30
const GLOBAL_SESSIONS_PER_PROJECT = 20
const GLOBAL_BATCH = 4

const noNul = (s: string) => !s.includes('\0')

export const sessionInventoryInput = z.object({
  // Same as SESSION_ID_PATTERN; importing it would pull node-only modules into the client bundle.
  sessionId: z.string().regex(/^[A-Za-z0-9_-]+$/),
  projectPath: z.string().refine(noNul),
})

export const projectInventoryInput = z.object({
  projectPath: z.string().min(1).refine(noNul),
  n: z.number().int().min(1).max(100).default(20),
})

export const getSessionInventory = createServerFn({ method: 'GET' })
  .validator(sessionInventoryInput)
  .handler(async ({ data }): Promise<SessionInventory> => {
    const file = await findSessionFile(data.sessionId, data.projectPath)
    if (!file) throw new Error(`Session not found: ${data.sessionId}`)
    const detail = await parseDetail(file.path, data.sessionId, data.projectPath, extractProjectName(data.projectPath))
    const pricing = getMergedPricing(await getSettings())
    // Config dir only from the transcript's own cwd, never from the client-supplied projectPath.
    return buildSessionInventory(nodeInventoryIO, inventoryContext(detail.cwd ?? ''), detail, pricing)
  })

export const getProjectInventory = createServerFn({ method: 'GET' })
  .validator(projectInventoryInput)
  .handler(
    async ({ data }): Promise<ProjectInventory & { projectPath: string; projectName: string; configPath: string; projectResolved: boolean }> => {
      const project = findProject(await listProjectSessions(), data.projectPath)
      const [inv, sessions] = await Promise.all([
        resolveInventory(nodeInventoryIO, inventoryContext(project.configPath)),
        loadSessionUsages(project.sessions.slice(0, data.n)),
      ])
      return {
        ...buildProjectInventory(inv, sessions),
        projectPath: project.projectPath,
        projectName: project.projectName,
        configPath: project.configPath,
        projectResolved: project.configPath !== '',
      }
    },
  )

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
  const usage: ProjectUsage[] = []
  for (let i = 0; i < recent.length; i += GLOBAL_BATCH) {
    const batch = await Promise.all(
      recent.slice(i, i + GLOBAL_BATCH).map(async (p): Promise<ProjectUsage> => {
        const [inventory, sessions] = await Promise.all([
          resolveInventory(nodeInventoryIO, inventoryContext(p.configPath)),
          loadSessionUsages(p.sessions.slice(0, GLOBAL_SESSIONS_PER_PROJECT)),
        ])
        return { projectPath: p.projectPath, projectName: p.projectName, inventory, sessions }
      }),
    )
    usage.push(...batch)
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
