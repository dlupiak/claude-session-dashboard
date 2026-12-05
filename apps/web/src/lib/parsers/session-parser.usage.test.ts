import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { parseDetail } from './session-parser'

const OWN = 'own-0000'
const PARENT = 'parent-1'

function assistant(requestId: string, opts: { sessionId?: string; text?: string } = {}): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: '2026-01-01T10:00:00Z',
    ...(opts.sessionId !== undefined && { sessionId: opts.sessionId }),
    requestId,
    message: {
      id: `msg-${requestId}`,
      model: 'claude-opus-4-6',
      content: [{ type: 'text', text: opts.text ?? 'ok' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  })
}

function contextRecord(total: number, ts: string, opts: { sessionId?: string; type?: string } = {}): string {
  return JSON.stringify({
    type: opts.type ?? 'system',
    subtype: 'local_command',
    timestamp: ts,
    ...(opts.sessionId !== undefined && { sessionId: opts.sessionId }),
    content: '<local-command-stdout>## Context Usage\n…</local-command-stdout>',
    contextUsage: {
      total_tokens: total,
      raw_max_tokens: 1000000,
      percentage: Math.round(total / 10000),
      categories: [{ name: 'Messages', tokens: total, kind: 'used' }],
    },
  })
}

function editResult(toolUseId: string, toolUseResult: unknown, sessionId?: string): string {
  return JSON.stringify({
    type: 'user',
    timestamp: '2026-01-01T10:00:01Z',
    ...(sessionId !== undefined && { sessionId }),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'ok' }] },
    toolUseResult,
  })
}

function toolUse(id: string, name: string, input: unknown, sessionId?: string): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: '2026-01-01T10:00:00Z',
    ...(sessionId !== undefined && { sessionId }),
    requestId: `req-${id}`,
    message: {
      id: `msg-${id}`,
      model: 'claude-opus-4-6',
      content: [{ type: 'tool_use', id, name, input }],
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  })
}

/** Subagent-style tool_result: no toolUseResult field. */
function bareResult(toolUseId: string, isError = false): string {
  return JSON.stringify({
    type: 'user',
    timestamp: '2026-01-01T10:00:01Z',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'ok', ...(isError && { is_error: true }) }],
    },
  })
}

const patch = (lines: string[]) => ({ structuredPatch: [{ lines }] })

describe('parseDetail usage parity', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-usage-'))
  })

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  function parse(lines: string[], subagents: Record<string, string[]> = {}) {
    const filePath = path.join(tempDir, `${OWN}.jsonl`)
    fs.writeFileSync(filePath, lines.join('\n'), 'utf-8')
    for (const [agentId, agentLines] of Object.entries(subagents)) {
      const dir = path.join(tempDir, OWN, 'subagents')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, `agent-${agentId}.jsonl`), agentLines.join('\n'), 'utf-8')
    }
    return parseDetail(filePath, OWN, '/proj', 'proj')
  }

  it('last snapshot wins', async () => {
    const d = await parse([
      assistant('r1'),
      contextRecord(94017, '2026-01-01T13:00:00Z'),
      contextRecord(186900, '2026-01-01T13:26:00Z'),
    ])
    expect(d.contextWindow?.reported?.totalTokens).toBe(186900)
    expect(d.contextWindow?.reported?.timestamp).toBe('2026-01-01T13:26:00Z')
  })

  it('failed parse does not replace earlier snapshot', async () => {
    const d = await parse([
      assistant('r1'),
      contextRecord(94017, '2026-01-01T13:00:00Z'),
      JSON.stringify({ type: 'system', subtype: 'local_command', content: '## Context Usage\ngarbage' }),
    ])
    expect(d.contextWindow?.reported?.totalTokens).toBe(94017)
  })

  function markdownRecord(ts: string): string {
    return JSON.stringify({
      type: 'user',
      timestamp: ts,
      message: {
        role: 'user',
        content:
          '<local-command-stdout>## Context Usage\n\n**Tokens:** 7k / 1m (1%)\n\n### Estimated usage by category\n\n| Category | Tokens |\n|---|---|\n| Messages | 7k |\n</local-command-stdout>',
      },
    })
  }

  it('markdown snapshot with same timestamp does not replace structured one', async () => {
    const d = await parse([
      assistant('r1'),
      contextRecord(5000, '2026-01-01T13:00:00Z'),
      markdownRecord('2026-01-01T13:00:00Z'),
    ])
    expect(d.contextWindow?.reported?.totalTokens).toBe(5000)
  })

  it('strictly newer markdown snapshot replaces structured one', async () => {
    const d = await parse([
      assistant('r1'),
      contextRecord(5000, '2026-01-01T13:00:00Z'),
      markdownRecord('2026-01-01T13:00:01Z'),
    ])
    expect(d.contextWindow?.reported?.totalTokens).toBe(7000)
  })

  it('detects legacy user record with local-command-stdout', async () => {
    const legacy = JSON.parse(contextRecord(5000, '2026-01-01T13:00:00Z')) as Record<string, unknown>
    delete legacy.subtype
    legacy.type = 'user'
    legacy.message = { role: 'user', content: legacy.content }
    delete legacy.content
    const d = await parse([assistant('r1'), JSON.stringify(legacy)])
    expect(d.contextWindow?.reported?.totalTokens).toBe(5000)
  })

  it('ignores inherited snapshot', async () => {
    const d = await parse([assistant('r1'), contextRecord(5000, '2026-01-01T13:00:00Z', { sessionId: PARENT })])
    expect(d.contextWindow?.reported).toBeUndefined()
  })

  it('ignores api-request-blob and assistant quotes', async () => {
    const d = await parse([
      assistant('r1', { text: '## Context Usage\n| Category | Tokens |' }),
      contextRecord(5000, '2026-01-01T13:00:00Z', { type: 'api-request-blob' }),
    ])
    expect(d.contextWindow?.reported).toBeUndefined()
  })

  it('builds minimal contextWindow from snapshot alone', async () => {
    const d = await parse([contextRecord(5000, '2026-01-01T13:00:00Z')])
    expect(d.contextWindow).not.toBeNull()
    expect(d.contextWindow?.contextLimit).toBe(1000000)
    expect(d.contextWindow?.currentContextSize).toBe(5000)
    expect(d.contextWindow?.snapshots).toEqual([])
    expect(d.contextWindow?.reported?.totalTokens).toBe(5000)
  })

  it('counts lines from main and subagents', async () => {
    const d = await parse([editResult('t1', patch(['+a', '-b']))], {
      a1: [editResult('t9', patch(['+x', '+y']))],
    })
    expect(d.linesChanged).toEqual({ added: 3, removed: 1 })
  })

  it('dedups repeated tool results', async () => {
    const line = editResult('t1', patch(['+a']))
    const d = await parse([line, line])
    expect(d.linesChanged).toEqual({ added: 1, removed: 0 })
  })

  it('skips inherited edits', async () => {
    const d = await parse([assistant('r1'), editResult('t2', patch(['+a']), PARENT)])
    expect(d.linesChanged).toBeUndefined()
  })

  it('skips inherited edits in subagent files', async () => {
    const d = await parse([assistant('r1')], { a1: [editResult('t9', patch(['+x']), PARENT)] })
    expect(d.linesChanged).toBeUndefined()
  })

  it('linesChanged absent when only non-edit results', async () => {
    const d = await parse([
      editResult('t1', 'Error: String to replace not found'),
      editResult('t2', { stdout: 'x' }),
    ])
    expect(d.linesChanged).toBeUndefined()
  })
  it('estimates subagent edits from tool_use input when toolUseResult is missing', async () => {
    const d = await parse([assistant('r1')], {
      a1: [
        toolUse('e1', 'Edit', { file_path: '/f', old_string: 'a', new_string: 'b\nc' }),
        bareResult('e1'),
        toolUse('w1', 'Write', { file_path: '/g', content: 'x\ny\nz\n' }),
        bareResult('w1'),
      ],
    })
    expect(d.linesChanged).toEqual({ added: 5, removed: 1, estimated: true })
  })

  it('does not count errored subagent edits', async () => {
    const d = await parse([assistant('r1')], {
      a1: [toolUse('e1', 'Edit', { old_string: 'a', new_string: 'b' }), bareResult('e1', true)],
    })
    expect(d.linesChanged).toBeUndefined()
  })

  it('prefers exact toolUseResult over input estimate', async () => {
    const d = await parse([
      toolUse('e1', 'Edit', { old_string: 'a\nb\nc', new_string: 'd' }),
      editResult('e1', patch(['+d', '-a'])),
    ])
    expect(d.linesChanged).toEqual({ added: 1, removed: 1 })
  })

  it('falls back to estimate in main transcript when toolUseResult is missing', async () => {
    const d = await parse([toolUse('e1', 'Edit', { old_string: 'a', new_string: 'b' }), bareResult('e1')])
    expect(d.linesChanged).toEqual({ added: 1, removed: 1, estimated: true })
  })

  it('does not estimate errored main edit with string toolUseResult', async () => {
    const d = await parse([
      toolUse('e1', 'Edit', { old_string: 'a', new_string: 'b' }),
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', content: 'x', is_error: true }] },
        toolUseResult: 'Error: String to replace not found',
      }),
    ])
    expect(d.linesChanged).toBeUndefined()
  })
})
