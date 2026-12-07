import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { scanAllSessions, getActiveSessions } from '@/lib/scanner/session-scanner'
import type { SessionSummary } from '@/lib/parsers/types'
import {
  timeRangeSchema,
  resolveTimeRange,
  isSessionInRange,
} from '@/lib/filters/time-range'

export const getSessionList = createServerFn({ method: 'GET' }).handler(
  async () => {
    return scanAllSessions()
  },
)

export const getActiveSessionList = createServerFn({ method: 'GET' }).handler(
  async () => {
    return getActiveSessions()
  },
)

const paginatedSessionsInputSchema = z.object({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(5).max(100),
  search: z.string(),
  status: z.enum(['all', 'active', 'completed']),
  project: z.string(),
  sort: z.enum(['lastActive', 'started', 'duration', 'messages']).default('lastActive'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  ...timeRangeSchema.shape,
  hideEmpty: z.boolean().optional(),
})

type PaginatedSessionsInput = z.infer<typeof paginatedSessionsInputSchema>

/** A session that never got an assistant reply (e.g. opened and exited, or slash commands only). */
export function isEmptySession(s: Pick<SessionSummary, 'assistantMessageCount'>): boolean {
  return s.assistantMessageCount === 0
}

export interface PaginatedSessionsResult {
  sessions: SessionSummary[]
  totalCount: number
  totalPages: number
  page: number
  pageSize: number
  projects: string[]
}

/**
 * Pure business logic for paginating and filtering sessions.
 * Exported for testing purposes.
 */
export async function paginateAndFilterSessions(
  allSessions: SessionSummary[],
  input: PaginatedSessionsInput,
  now: Date = new Date(),
): Promise<PaginatedSessionsResult> {
  const { page, pageSize, search, status, project, sort = 'lastActive', sortDir = 'desc' } = input

  // Distinct repo names (worktrees grouped under their repo) from the full unfiltered set
  const projects = Array.from(
    new Set(allSessions.map((s) => s.repoName)),
  ).sort()

  // Apply filters
  let filtered = allSessions

  const range = resolveTimeRange(input, now)
  if (range) {
    filtered = filtered.filter((s) => isSessionInRange(s, range))
  }

  if (input.hideEmpty) {
    filtered = filtered.filter((s) => !isEmptySession(s))
  }

  // Search filter: case-insensitive substring on projectName/repoName/worktree/branch/sessionId/cwd/title
  if (search) {
    const q = search.toLowerCase()
    filtered = filtered.filter(
      (s) =>
        s.projectName.toLowerCase().includes(q) ||
        s.repoName.toLowerCase().includes(q) ||
        s.worktree?.toLowerCase().includes(q) ||
        s.branch?.toLowerCase().includes(q) ||
        s.sessionId.toLowerCase().includes(q) ||
        s.cwd?.toLowerCase().includes(q) ||
        s.title?.toLowerCase().includes(q),
    )
  }

  // Status filter
  if (status === 'active') {
    filtered = filtered.filter((s) => s.isActive)
  } else if (status === 'completed') {
    filtered = filtered.filter((s) => !s.isActive)
  }

  // Project filter: exact repo name match, so a repo includes its worktree sessions
  if (project) {
    filtered = filtered.filter((s) => s.repoName === project)
  }

  // Sort after filtering
  const sorted = [...filtered].sort((a, b) => {
    let cmp = 0
    switch (sort) {
      case 'lastActive':
        cmp = a.lastActiveAt.localeCompare(b.lastActiveAt)
        break
      case 'started':
        cmp = a.startedAt.localeCompare(b.startedAt)
        break
      case 'duration':
        cmp = a.activeDurationMs - b.activeDurationMs
        break
      case 'messages':
        cmp = a.messageCount - b.messageCount
        break
    }
    return sortDir === 'asc' ? cmp : -cmp
  })

  const totalCount = sorted.length
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize))

  // Clamp page to valid range
  const clampedPage = Math.min(Math.max(1, page), totalPages)

  // Slice to page
  const start = (clampedPage - 1) * pageSize
  const end = start + pageSize
  const sessions = sorted.slice(start, end)

  return {
    sessions,
    totalCount,
    totalPages,
    page: clampedPage,
    pageSize,
    projects,
  }
}

export const getPaginatedSessions = createServerFn({ method: 'GET' })
  .validator((input: unknown) => paginatedSessionsInputSchema.parse(input))
  .handler(async ({ data }): Promise<PaginatedSessionsResult> => {
    const allSessions = await scanAllSessions()
    return paginateAndFilterSessions(allSessions, data)
  })
