import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { filterErrorsByRange } from './error-analytics.api'

vi.mock('@/lib/parsers/error-parser', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/parsers/error-parser')>()
  return { parseSessionErrors: vi.fn(actual.parseSessionErrors) }
})

let toolSeq = 0
function toolError(timestamp: string, text: string): string {
  return JSON.stringify({
    type: 'user',
    timestamp,
    message: { content: [{ type: 'tool_result', tool_use_id: `toolu_${++toolSeq}`, is_error: true, content: text }] },
  })
}

describe('collectErrorRecords', () => {
  let tempDir: string

  beforeEach(() => {
    // Fresh module => fresh module-level errorCache
    vi.resetModules()
    vi.clearAllMocks()
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-error-analytics-'))
  })

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  async function load() {
    const api = await import('./error-analytics.api')
    const parser = await import('@/lib/parsers/error-parser')
    return {
      collectErrorRecords: api.collectErrorRecords,
      parseSpy: parser.parseSessionErrors as ReturnType<typeof vi.fn>,
    }
  }

  function session(file: string, lines: string[]) {
    const filePath = path.join(tempDir, file)
    fs.writeFileSync(filePath, lines.join('\n'), 'utf-8')
    return { sessionId: file.replace('.jsonl', ''), projectPath: '/home/user/project', projectName: 'project', repoName: 'repo', worktree: 'wt-1', filePath, startedAt: '2026-01-01T00:00:00Z' }
  }

  it('reuses cached records while mtime is unchanged and re-parses after it changes', async () => {
    const { collectErrorRecords, parseSpy } = await load()
    const s = session('sess-a.jsonl', [toolError('2026-01-01T10:00:00Z', 'File does not exist.')])

    const first = await collectErrorRecords([s])
    const second = await collectErrorRecords([s])
    expect(parseSpy).toHaveBeenCalledTimes(1)
    expect(second).toEqual(first)

    const future = new Date(Date.now() + 60_000)
    fs.utimesSync(s.filePath, future, future)
    await collectErrorRecords([s])
    expect(parseSpy).toHaveBeenCalledTimes(2)
  })

  it('builds classified records, truncates long messages and sorts newest first', async () => {
    const { collectErrorRecords } = await load()
    const long = 'x'.repeat(600)
    const a = session('sess-a.jsonl', [toolError('2026-01-01T10:00:00Z', long)])
    const b = session('sess-b.jsonl', [
      toolError('2026-01-03T10:00:00Z', 'File does not exist.'),
      JSON.stringify({
        type: 'system',
        subtype: 'api_error',
        level: 'error',
        timestamp: '2026-01-02T10:00:00Z',
        error: { formatted: 'Something odd' },
      }),
    ])

    const records = await collectErrorRecords([a, b])
    expect(records.map((r) => r.timestamp)).toEqual([
      '2026-01-03T10:00:00Z',
      '2026-01-02T10:00:00Z',
      '2026-01-01T10:00:00Z',
    ])
    expect(records[0]).toMatchObject({ sessionId: 'sess-b', category: 'File Not Found', projectName: 'project', repoName: 'repo', worktree: 'wt-1' })
    // api_error subtype skips the regexes
    expect(records[1].category).toBe('API Error')
    expect(records[2].message).toHaveLength(500)
    expect(records[2].message.endsWith('…')).toBe(true)
  })

  it('evicts cache entries for files no longer in the session list', async () => {
    const { collectErrorRecords, parseSpy } = await load()
    const a = session('sess-a.jsonl', [toolError('2026-01-01T10:00:00Z', 'boom')])
    const b = session('sess-b.jsonl', [toolError('2026-01-01T10:00:00Z', 'boom')])

    await collectErrorRecords([a, b])
    await collectErrorRecords([b])
    await collectErrorRecords([a, b])
    // a parsed twice (evicted in between), b once
    expect(parseSpy).toHaveBeenCalledTimes(3)
  })

  function toolErr(id: string, uuid: string, ts: string, text: string, extra: string[] = []): string[] {
    return [
      ...extra,
      JSON.stringify({
        type: 'user',
        uuid,
        timestamp: ts,
        message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: text }] },
      }),
    ]
  }

  it('counts an error shared by forked sessions once, owned by the earlier-started session', async () => {
    const { collectErrorRecords } = await load()
    const shared = toolErr('toolu_s', 'uuid-s', '2026-01-01T10:00:00Z', 'shared boom')
    const early = {
      ...session('sess-early.jsonl', [...shared, ...toolErr('toolu_e', 'uuid-e', '2026-01-01T10:01:00Z', 'early own')]),
      startedAt: '2026-01-01T09:00:00Z',
    }
    const late = {
      ...session('sess-late.jsonl', [...shared, ...toolErr('toolu_l', 'uuid-l', '2026-01-02T10:00:00Z', 'late own')]),
      startedAt: '2026-01-02T09:00:00Z',
    }

    const records = await collectErrorRecords([late, early])
    expect(records).toHaveLength(3)
    expect(records.find((r) => r.message === 'shared boom')?.sessionId).toBe('sess-early')
  })

  it('includes subagent errors under the parent session and dedups copied subagent files', async () => {
    const { collectErrorRecords } = await load()
    const toolUse = JSON.stringify({
      type: 'assistant',
      timestamp: '2026-01-01T10:00:00Z',
      message: { content: [{ type: 'tool_use', id: 'toolu_x', name: 'Grep', input: {} }] },
    })
    const agentLines = toolErr('toolu_x', 'uuid-x', '2026-01-01T10:00:01Z', 'agent boom', [toolUse])
    const early = { ...session('sess-early.jsonl', []), startedAt: '2026-01-01T09:00:00Z' }
    const late = { ...session('sess-late.jsonl', []), startedAt: '2026-01-02T09:00:00Z' }
    for (const s of [early, late]) {
      const dir = path.join(tempDir, s.sessionId, 'subagents')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'agent-x.jsonl'), agentLines.join('\n'), 'utf-8')
    }

    const records = await collectErrorRecords([late, early])
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ sessionId: 'sess-early', toolName: 'Grep', message: 'agent boom' })
  })
})

describe('filterErrorsByRange', () => {
  const rangeOf = (startMs: number, endMs: number) => ({ startMs, endMs, startDay: '', endDay: '' })
  const at = (ms: number | string) => ({
    timestamp: typeof ms === 'number' ? new Date(ms).toISOString() : ms,
    sessionId: 's',
    projectPath: '/p',
    projectName: 'p',
    repoName: 'p',
    worktree: null,
    message: 'm',
    category: 'Other' as const,
  })
  const START = Date.UTC(2026, 0, 10)
  const END = Date.UTC(2026, 0, 12)

  it('keeps inclusive boundaries and drops just-outside records', () => {
    const kept = filterErrorsByRange(
      [at(START - 1), at(START), at(END), at(END + 1)],
      rangeOf(START, END),
    )
    expect(kept.map((r) => Date.parse(r.timestamp))).toEqual([START, END])
  })

  it('keeps everything for a null range', () => {
    const records = [at(START - 1e9), at('garbage')]
    expect(filterErrorsByRange(records, null)).toEqual(records)
  })

  it('excludes unparsable timestamps when a range is set', () => {
    expect(filterErrorsByRange([at('garbage'), at('')], rangeOf(START, END))).toEqual([])
  })
})
