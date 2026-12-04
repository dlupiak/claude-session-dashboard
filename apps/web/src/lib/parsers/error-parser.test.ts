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
      toolUseId: 'toolu_1',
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
      { timestamp: '2026-01-01T10:00:00Z', message: 'visible', type: 'tool_result', toolName: undefined, toolUseId: 't1' },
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

  describe('API retry episodes', () => {
    const attempt = (uuid: string, parentUuid: string | null, retryAttempt: number, ts: string) =>
      JSON.stringify({
        type: 'system',
        subtype: 'api_error',
        level: 'error',
        uuid,
        parentUuid,
        retryAttempt,
        timestamp: ts,
        error: { formatted: `attempt ${retryAttempt}` },
      })
    const final = (uuid: string, parentUuid: string | null, text: string, ts: string) =>
      JSON.stringify({
        type: 'assistant',
        uuid,
        parentUuid,
        isApiErrorMessage: true,
        timestamp: ts,
        message: { content: [{ type: 'text', text }] },
      })

    it('merges attempts 1..3 and the final message into one error', async () => {
      const errors = await parseSessionErrors(
        writeFixture([
          attempt('a1', 'u0', 1, '2026-01-01T10:00:01Z'),
          attempt('a2', 'a1', 2, '2026-01-01T10:00:02Z'),
          attempt('a3', 'a2', 3, '2026-01-01T10:00:03Z'),
          final('f', 'a3', 'API Error: overloaded', '2026-01-01T10:00:04Z'),
        ]),
      )
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({
        type: 'api_error',
        retries: 3,
        message: 'API Error: overloaded',
        timestamp: '2026-01-01T10:00:01Z',
        uuid: 'a1',
      })
    })

    it('keeps a recovered chain (no final message) as one error with retries', async () => {
      const errors = await parseSessionErrors(
        writeFixture([
          attempt('a1', 'u0', 1, '2026-01-01T10:00:01Z'),
          attempt('a2', 'a1', 2, '2026-01-01T10:00:02Z'),
        ]),
      )
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ retries: 2, message: 'attempt 1' })
    })

    it('keeps a standalone isApiErrorMessage as its own error without retries', async () => {
      const errors = await parseSessionErrors(
        writeFixture([final('f', 'user-1', 'Credit balance too low', '2026-01-01T10:00:01Z')]),
      )
      expect(errors).toEqual([
        {
          timestamp: '2026-01-01T10:00:01Z',
          uuid: 'f',
          type: 'api_error',
          message: 'Credit balance too low',
          toolName: undefined,
        },
      ])
    })

    it('parses an isApiErrorMessage line that has no other prefilter marker', async () => {
      const errors = await parseSessionErrors(
        writeFixture([final('f', null, 'only marker', '2026-01-01T10:00:01Z')]),
      )
      expect(errors).toHaveLength(1)
    })

    it('starts a new episode when retryAttempt does not increase', async () => {
      const errors = await parseSessionErrors(
        writeFixture([
          attempt('a1', 'u0', 1, '2026-01-01T10:00:01Z'),
          attempt('b1', 'a1', 1, '2026-01-01T10:00:02Z'),
        ]),
      )
      expect(errors).toHaveLength(2)
      expect(errors.map((e) => e.uuid)).toEqual(['a1', 'b1'])
    })
  })
})
