import * as fs from 'node:fs'
import * as path from 'node:path'
import { z } from 'zod'
import { getProjectsDir } from '../utils/claude-path'

const ACTIVE_THRESHOLD_MS = 120_000 // 2 minutes

// Only these fields are kept; anything else in the registry file (e.g. `name`) is dropped.
const registryEntrySchema = z.object({
  pid: z.number().int().positive().optional(),
  sessionId: z.string(),
  status: z.string().optional(),
  statusUpdatedAt: z.number().optional(),
})

function pidExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Registry verdict for a session: true/false when the registry decides,
 * null when it cannot (missing folder, unreadable entries, incomplete match).
 * ponytail: registry re-read on every call (no cache); a reused PID can keep a
 * stale 'busy' file looking live (compare procStart if that ever matters).
 */
async function registryVerdict(sessionId: string): Promise<boolean | null> {
  const sessionsDir = path.join(path.dirname(getProjectsDir()), 'sessions')
  const dirents = await fs.promises.readdir(sessionsDir, { withFileTypes: true }).catch(() => null)
  if (!dirents) return null

  // Filter BEFORE any read: the same folder holds .key token files that must never be opened.
  const jsonNames = dirents.filter((d) => d.isFile() && d.name.endsWith('.json')).map((d) => d.name)

  let unknownEntry = false
  const matches: z.infer<typeof registryEntrySchema>[] = []
  for (const name of jsonNames) {
    try {
      // Errors are swallowed without logging: JSON.parse messages quote file content.
      const raw: unknown = JSON.parse(await fs.promises.readFile(path.join(sessionsDir, name), 'utf8'))
      const parsed = registryEntrySchema.safeParse(raw)
      if (!parsed.success) unknownEntry = true
      else if (parsed.data.sessionId === sessionId) matches.push(parsed.data)
    } catch {
      unknownEntry = true
    }
  }

  if (matches.length === 0) return unknownEntry ? null : false
  const isComplete = (m: (typeof matches)[number]): boolean =>
    m.pid !== undefined && m.status !== undefined && m.statusUpdatedAt !== undefined
  const live = matches.some(
    (m) =>
      isComplete(m) &&
      pidExists(m.pid!) &&
      (m.status !== 'idle' || Date.now() - m.statusUpdatedAt! <= ACTIVE_THRESHOLD_MS),
  )
  if (live) return true
  return matches.every(isComplete) ? false : null
}

/**
 * Check if a session is active.
 * 1. No .jsonl file: false.
 * 2. Primary source (no projectsDirOverride): consult Claude Code's process registry
 *    (`<claudeDir>/sessions/<pid>.json`). A matched entry is live when its process exists and
 *    it is not idle, or went idle within 2 minutes. The .jsonl mtime is ignored then.
 * 3. Otherwise (other sources, or the registry cannot decide): the .jsonl was modified within
 *    the last 2 minutes and the session directory exists.
 */
export async function isSessionActive(
  projectDirName: string,
  sessionId: string,
  projectsDirOverride?: string,
): Promise<boolean> {
  const projectsDir = projectsDirOverride ?? getProjectsDir()
  const jsonlPath = path.join(projectsDir, projectDirName, `${sessionId}.jsonl`)
  const lockDirPath = path.join(projectsDir, projectDirName, sessionId)

  // Check mtime
  const stat = await fs.promises.stat(jsonlPath).catch(() => null)
  if (!stat) return false

  if (projectsDirOverride === undefined) {
    const verdict = await registryVerdict(sessionId)
    if (verdict !== null) return verdict
  }

  const age = Date.now() - stat.mtimeMs
  if (age > ACTIVE_THRESHOLD_MS) return false

  // Also check that the session directory exists
  const lockStat = await fs.promises.stat(lockDirPath).catch(() => null)
  return lockStat?.isDirectory() ?? false
}
