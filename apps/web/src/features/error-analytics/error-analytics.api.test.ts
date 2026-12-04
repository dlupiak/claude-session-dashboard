import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'

vi.mock('@/lib/parsers/error-parser', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/parsers/error-parser')>()
  return { parseSessionErrors: vi.fn(actual.parseSessionErrors) }
})

function toolError(timestamp: string, text: string): string {
  return JSON.stringify({
    type: 'user',
    timestamp,
    message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: text }] },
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
    return { sessionId: file.replace('.jsonl', ''), projectPath: '/home/user/project', projectName: 'project', filePath }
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
    expect(records[0]).toMatchObject({ sessionId: 'sess-b', category: 'File Not Found', projectName: 'project' })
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
})
