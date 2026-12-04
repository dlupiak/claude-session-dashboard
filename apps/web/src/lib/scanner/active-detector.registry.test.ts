import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'

const paths = vi.hoisted(() => ({ projectsDir: '' }))

// Wrap sync/stream readers so the .key test can observe them (ESM namespaces can't be spied on).
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readFileSync: vi.fn(actual.readFileSync),
    openSync: vi.fn(actual.openSync),
    createReadStream: vi.fn(actual.createReadStream),
  }
})

vi.mock('../utils/claude-path', () => ({
  getProjectsDir: () => paths.projectsDir,
}))

import { isSessionActive } from './active-detector'

const PROJECT = 'proj'
const SESSION = 'sess-1'
const LIVE_PID = process.pid
// A pid that has certainly exited: spawn a child and wait for it.
const DEAD_PID = spawnSync(process.execPath, ['-e', '0']).pid

let root: string
let sessionsDir: string

function writeJsonl(ageMs: number, withSessionDir = true): void {
  const dir = path.join(paths.projectsDir, PROJECT)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${SESSION}.jsonl`)
  fs.writeFileSync(file, '{}\n')
  const t = (Date.now() - ageMs) / 1000
  fs.utimesSync(file, t, t)
  if (withSessionDir) fs.mkdirSync(path.join(dir, SESSION), { recursive: true })
}

function writeEntry(pid: number, entry: Record<string, unknown> | string): void {
  fs.mkdirSync(sessionsDir, { recursive: true })
  const body = typeof entry === 'string' ? entry : JSON.stringify(entry)
  fs.writeFileSync(path.join(sessionsDir, `${pid}.json`), body)
}

function entry(pid: number, status: string, updatedAgoMs: number, sessionId = SESSION) {
  return { pid, sessionId, status, statusUpdatedAt: Date.now() - updatedAgoMs, name: 'secret-name' }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'active-registry-'))
  paths.projectsDir = path.join(root, 'projects')
  sessionsDir = path.join(root, 'sessions')
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('isSessionActive with process registry', () => {
  it('busy session with a live pid is active even with an old .jsonl mtime', async () => {
    writeJsonl(60 * 60_000)
    writeEntry(LIVE_PID, entry(LIVE_PID, 'busy', 60 * 60_000))
    expect(await isSessionActive(PROJECT, SESSION)).toBe(true)
  })

  it('idle session updated recently is active', async () => {
    writeJsonl(60 * 60_000)
    writeEntry(LIVE_PID, entry(LIVE_PID, 'idle', 10_000))
    expect(await isSessionActive(PROJECT, SESSION)).toBe(true)
  })

  it('idle session updated long ago is not active, even with recent mtime and session dir', async () => {
    writeJsonl(1_000)
    writeEntry(LIVE_PID, entry(LIVE_PID, 'idle', 10 * 60_000))
    expect(await isSessionActive(PROJECT, SESSION)).toBe(false)
  })

  it('dead pid is not active, even with recent mtime and session dir', async () => {
    writeJsonl(1_000)
    writeEntry(DEAD_PID, entry(DEAD_PID, 'busy', 1_000))
    expect(await isSessionActive(PROJECT, SESSION)).toBe(false)
  })

  it('session not listed in a fully parsed registry is not active', async () => {
    writeJsonl(1_000)
    writeEntry(LIVE_PID, entry(LIVE_PID, 'busy', 1_000, 'other-session'))
    expect(await isSessionActive(PROJECT, SESSION)).toBe(false)
  })

  it('missing registry folder falls back to the mtime rule', async () => {
    writeJsonl(1_000)
    expect(await isSessionActive(PROJECT, SESSION)).toBe(true)
  })

  it('matched entry missing a field falls back to the mtime rule', async () => {
    writeJsonl(1_000)
    const { status: _omit, ...partial } = entry(DEAD_PID, 'busy', 1_000)
    writeEntry(DEAD_PID, partial)
    expect(await isSessionActive(PROJECT, SESSION)).toBe(true)
  })

  it('a complete live match wins over another incomplete match', async () => {
    writeJsonl(60 * 60_000, false)
    writeEntry(LIVE_PID, entry(LIVE_PID, 'busy', 1_000))
    const { status: _omit, ...partial } = entry(DEAD_PID, 'busy', 1_000)
    writeEntry(DEAD_PID, partial)
    expect(await isSessionActive(PROJECT, SESSION)).toBe(true)
  })

  it('malformed json falls back to the mtime rule when the session is not otherwise listed', async () => {
    writeJsonl(1_000)
    writeEntry(LIVE_PID, '{not json')
    expect(await isSessionActive(PROJECT, SESSION)).toBe(true)
  })

  it('skips the registry for non-primary sources (projectsDirOverride)', async () => {
    writeJsonl(1_000)
    writeEntry(DEAD_PID, entry(DEAD_PID, 'busy', 1_000))
    expect(await isSessionActive(PROJECT, SESSION, paths.projectsDir)).toBe(true)
  })

  it('never reads .key files, but does read .json entries', async () => {
    writeJsonl(60 * 60_000)
    writeEntry(LIVE_PID, entry(LIVE_PID, 'busy', 1_000))
    fs.writeFileSync(path.join(sessionsDir, `${LIVE_PID}.key`), 'fake-token')

    vi.mocked(fs.readFileSync).mockClear()
    vi.mocked(fs.openSync).mockClear()
    vi.mocked(fs.createReadStream).mockClear()
    const spies = [
      vi.spyOn(fs.promises, 'readFile'),
      vi.spyOn(fs.promises, 'open'),
      vi.spyOn(fs.promises, 'stat'),
      vi.spyOn(fs.promises, 'lstat'),
      vi.mocked(fs.readFileSync),
      vi.mocked(fs.openSync),
      vi.mocked(fs.createReadStream),
    ]

    expect(await isSessionActive(PROJECT, SESSION)).toBe(true)

    const touched = spies.flatMap((s) => s.mock.calls.map((c) => String(c[0])))
    expect(touched.some((p) => p.endsWith('.key'))).toBe(false)
    expect(touched).toContain(path.join(sessionsDir, `${LIVE_PID}.json`))
  })

  it('treats a pid that exists but cannot be signalled (EPERM) as live', async () => {
    writeJsonl(60 * 60_000)
    writeEntry(DEAD_PID, entry(DEAD_PID, 'busy', 1_000))
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    })
    expect(await isSessionActive(PROJECT, SESSION)).toBe(true)
  })

  it('is active if any of two entries for the same session is live', async () => {
    writeJsonl(60 * 60_000)
    writeEntry(DEAD_PID, entry(DEAD_PID, 'busy', 1_000))
    writeEntry(LIVE_PID, entry(LIVE_PID, 'busy', 1_000))
    expect(await isSessionActive(PROJECT, SESSION)).toBe(true)
  })

  it('does not follow a .json symlink pointing at a .key file', async () => {
    writeJsonl(1_000)
    fs.mkdirSync(sessionsDir, { recursive: true })
    const key = path.join(sessionsDir, 'fake.key')
    const link = path.join(sessionsDir, 'link.json')
    // Would make the session active if it were read through the link.
    fs.writeFileSync(key, JSON.stringify(entry(LIVE_PID, 'busy', 1_000)))
    fs.symlinkSync(key, link)
    const readFile = vi.spyOn(fs.promises, 'readFile')

    expect(await isSessionActive(PROJECT, SESSION)).toBe(false)
    expect(readFile).not.toHaveBeenCalled()
  })
})
