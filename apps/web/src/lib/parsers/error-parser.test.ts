import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { parseSessionErrors } from './error-parser'

describe('parseSessionErrors', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-error-parser-'))
  })

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  function writeFixture(lines: string[]): string {
    const filePath = path.join(tempDir, 'session.jsonl')
    fs.writeFileSync(filePath, lines.join('\n'), 'utf-8')
    return filePath
  }

  const fixture = [
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-01-01T10:00:00Z',
      message: {
        content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }],
      },
    }),
    JSON.stringify({
      type: 'user',
      timestamp: '2026-01-01T10:00:01Z',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'Exit code 1\nboom' },
        ],
      },
    }),
    JSON.stringify({
      type: 'user',
      timestamp: '2026-01-01T10:00:02Z',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_unknown',
            is_error: true,
            content: [{ type: 'text', text: 'File does not exist.' }],
          },
        ],
      },
    }),
    JSON.stringify({
      type: 'user',
      timestamp: '2026-01-01T10:00:03Z',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: false, content: 'ok' }],
      },
    }),
    JSON.stringify({
      type: 'system',
      subtype: 'api_error',
      level: 'error',
      timestamp: '2026-01-01T10:00:04Z',
      error: { message: 'raw', formatted: 'API Error: overloaded' },
    }),
    '{"type":"user","is_error":true, this is not json',
  ]

  it('extracts tool_result and system errors, skipping non-errors and malformed lines', async () => {
    const errors = await parseSessionErrors(writeFixture(fixture))
    expect(errors).toHaveLength(3)
    expect(errors[0]).toEqual({
      timestamp: '2026-01-01T10:00:01Z',
      message: 'Exit code 1\nboom',
      type: 'tool_result',
      toolName: 'Bash',
    })
    expect(errors[1].message).toBe('File does not exist.')
    expect(errors[1].toolName).toBeUndefined()
    expect(errors[2]).toEqual({
      timestamp: '2026-01-01T10:00:04Z',
      message: 'API Error: overloaded',
      type: 'api_error',
      toolName: undefined,
    })
  })

  it('returns [] for a missing file', async () => {
    expect(await parseSessionErrors(path.join(tempDir, 'nope.jsonl'))).toEqual([])
  })

  it('handles non-text content blocks and missing tool ids, skipping lines without a timestamp', async () => {
    const block = {
      type: 'tool_result',
      tool_use_id: 't1',
      is_error: true,
      content: [{ type: 'image' }, { type: 'text', text: 'visible' }],
    }
    const file = writeFixture([
      JSON.stringify({
        type: 'user',
        timestamp: '2026-01-01T10:00:00Z',
        message: {
          content: [block, { type: 'tool_result', is_error: true, content: [{ type: 'image' }] }],
        },
      }),
      JSON.stringify({ type: 'user', message: { content: [block] } }),
      JSON.stringify({ type: 'user', timestamp: 42, message: { content: [block] } }),
    ])
    expect(await parseSessionErrors(file)).toEqual([
      { timestamp: '2026-01-01T10:00:00Z', message: 'visible', type: 'tool_result', toolName: undefined },
      { timestamp: '2026-01-01T10:00:00Z', message: 'Unknown error', type: 'tool_result', toolName: undefined },
    ])
  })

  it('ignores non-string error fields and non-string tool_result content', async () => {
    const file = writeFixture([
      JSON.stringify({
        type: 'system',
        subtype: 'api_error',
        level: 'error',
        timestamp: '2026-01-01T10:00:00Z',
        error: { formatted: { nested: true }, message: 500 },
      }),
      JSON.stringify({
        type: 'user',
        timestamp: '2026-01-01T10:00:01Z',
        message: { content: [{ type: 'tool_result', is_error: true, content: [{ type: 'text', text: 7 }] }] },
      }),
    ])
    const errors = await parseSessionErrors(file)
    expect(errors.map((e) => e.message)).toEqual(['api_error', 'Unknown error'])
  })
})
