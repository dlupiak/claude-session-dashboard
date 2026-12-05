import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { countSessionFile } from './session-counts'
import { parseSummary } from './session-parser'
import { isEmptySession } from '@/features/sessions/sessions.api'

let tempDir: string

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-session-counts-'))
})

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true })
})

function ts(i: number): string {
  return new Date(Date.UTC(2025, 0, 1, 0, 0, i)).toISOString()
}

function userLine(i: number): string {
  return JSON.stringify({
    type: 'user',
    uuid: `u-${i}`,
    timestamp: ts(i),
    cwd: '/tmp/proj',
    message: { role: 'user', content: `prompt ${i}` },
  })
}

function systemLine(i: number): string {
  return JSON.stringify({ type: 'system', uuid: `s-${i}`, timestamp: ts(i) })
}

function snapshotLine(i: number): string {
  return JSON.stringify({ type: 'file-history-snapshot', messageId: `m-${i}`, snapshot: {} })
}

function assistantLine(
  i: number,
  opts: { tools?: number; requestId?: string; outputTokens?: number } = {},
): string {
  const content: unknown[] = [{ type: 'text', text: `reply ${i}` }]
  for (let t = 0; t < (opts.tools ?? 0); t++) {
    content.push({ type: 'tool_use', id: `t-${i}-${t}`, name: 'Read', input: {} })
  }
  return JSON.stringify({
    type: 'assistant',
    uuid: `a-${i}`,
    timestamp: ts(i),
    requestId: opts.requestId,
    message: {
      role: 'assistant',
      model: 'claude-test',
      content,
      usage:
        opts.outputTokens === undefined
          ? undefined
          : { input_tokens: 1, output_tokens: opts.outputTokens },
    },
  })
}

function writeSession(lines: string[]): string {
  const filePath = path.join(tempDir, 'session.jsonl')
  fs.writeFileSync(filePath, lines.join('\n') + '\n', 'utf-8')
  return filePath
}

describe('countSessionFile', () => {
  it('counts the whole file while parseSummary only sees the sampled head and tail', async () => {
    // 100 lines: 50 user/assistant pairs, each assistant line has 2 tool_use blocks
    const lines: string[] = []
    for (let p = 0; p < 50; p++) {
      lines.push(userLine(p * 2), assistantLine(p * 2 + 1, { tools: 2 }))
    }
    const filePath = writeSession(lines)

    const counts = await countSessionFile(filePath)
    expect(counts).toMatchObject({
      messageCount: 100,
      userMessageCount: 50,
      assistantMessageCount: 50,
      toolCallCount: 100,
    })

    const summary = await parseSummary(filePath, 's1', '/tmp/proj', 'proj', 1)
    expect(summary).not.toBeNull()
    expect(summary!.messageCount).toBeLessThan(counts.messageCount)
    expect(summary!.assistantMessageCount).toBeLessThan(counts.assistantMessageCount)
    expect(summary!.toolCallCount).toBeLessThan(counts.toolCallCount)
  })

  it('detects assistant replies that only exist in the middle, so the session is not empty', async () => {
    const lines: string[] = []
    let i = 0
    for (; i < 5; i++) lines.push(userLine(i))
    for (; i < 10; i++) lines.push(systemLine(i))
    for (; i < 17; i++) lines.push(snapshotLine(i))
    for (; i < 27; i++) lines.push(assistantLine(i)) // middle
    for (; i < 40; i++) lines.push(i % 2 ? userLine(i) : systemLine(i))
    for (; i < 45; i++) lines.push(snapshotLine(i))
    const filePath = writeSession(lines)

    const sampled = await parseSummary(filePath, 's1', '/tmp/proj', 'proj', 1)
    expect(sampled!.assistantMessageCount).toBe(0)
    expect(isEmptySession(sampled!)).toBe(true)

    const counts = await countSessionFile(filePath)
    expect(counts.assistantMessageCount).toBe(10)
    const merged = { ...sampled!, ...counts }
    expect(isEmptySession(merged)).toBe(false)
  })

  it('sums outputTokens as max per requestId plus lines without requestId', async () => {
    const filePath = writeSession([
      userLine(0),
      assistantLine(1, { requestId: 'req-a', outputTokens: 10 }),
      assistantLine(2, { requestId: 'req-a', outputTokens: 50 }),
      assistantLine(3, { requestId: 'req-a', outputTokens: 30 }),
      assistantLine(4, { requestId: 'req-b', outputTokens: 7 }),
      assistantLine(5, { outputTokens: 3 }),
      assistantLine(6, { outputTokens: 4 }),
      assistantLine(7, { requestId: 'req-c' }), // no usage
    ])

    const counts = await countSessionFile(filePath)
    expect(counts.outputTokens).toBe(50 + 7 + 3 + 4)
    expect(counts.assistantMessageCount).toBe(7)
  })

  it('ignores file-history-snapshot and malformed lines', async () => {
    const filePath = writeSession([
      snapshotLine(0),
      '{not valid json',
      '',
      userLine(1),
      snapshotLine(2),
      assistantLine(3, { tools: 1, requestId: 'r', outputTokens: 5 }),
      'garbage',
      systemLine(4),
    ])

    expect(await countSessionFile(filePath)).toEqual({
      messageCount: 3,
      userMessageCount: 1,
      assistantMessageCount: 1,
      toolCallCount: 1,
      activeDurationMs: 3000, // records at 1s..4s
      outputTokens: 5,
      title: null,
    })
  })

  it('returns all zeros for an empty file', async () => {
    const filePath = writeSession([])
    fs.writeFileSync(filePath, '', 'utf-8')

    expect(await countSessionFile(filePath)).toEqual({
      messageCount: 0,
      userMessageCount: 0,
      assistantMessageCount: 0,
      toolCallCount: 0,
      activeDurationMs: 0,
      outputTokens: 0,
      title: null,
    })
  })

  it('takes the title from the last custom-title record, ignoring its sessionId', async () => {
    const filePath = writeSession([
      JSON.stringify({ type: 'custom-title', customTitle: 'first name', sessionId: 'parent' }),
      userLine(0),
      JSON.stringify({ type: 'custom-title', customTitle: 'renamed', sessionId: 'other' }),
      assistantLine(1),
    ])
    expect((await countSessionFile(filePath)).title).toBe('renamed')
  })

  it('returns a null title when there is no custom-title record', async () => {
    const filePath = writeSession([userLine(0), assistantLine(1)])
    expect((await countSessionFile(filePath)).title).toBeNull()
  })

  it('treats a blank last custom-title record as no title', async () => {
    const filePath = writeSession([
      JSON.stringify({ type: 'custom-title', customTitle: 'old name', sessionId: 's' }),
      JSON.stringify({ type: 'custom-title', customTitle: '   ', sessionId: 's' }),
      userLine(0),
    ])
    expect((await countSessionFile(filePath)).title).toBeNull()
  })
})
