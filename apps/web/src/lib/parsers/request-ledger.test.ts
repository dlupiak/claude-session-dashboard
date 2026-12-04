import { describe, it, expect } from 'vitest'
import { buildLedger, RequestRecordSchema } from './request-ledger'
import { ledgerSession, local, msg, req } from '@/test/ledger-fixtures'

describe('buildLedger', () => {
  it('returns empty collections for no sessions', () => {
    expect(buildLedger([])).toEqual({ sessions: [], requests: [], messages: [] })
  })

  it('orders sessions by startedAt', () => {
    const late = ledgerSession('late', local(2026, 3, 5), local(2026, 3, 5, 1))
    const early = ledgerSession('early', local(2026, 3, 1), local(2026, 3, 1, 1))
    expect(buildLedger([late, early]).sessions.map((s) => s.sessionId)).toEqual(['early', 'late'])
  })

  it('tags each request with its session and project', () => {
    const s = ledgerSession('s1', local(2026, 3, 1), local(2026, 3, 1, 1), {
      projectPath: '/proj',
      requests: [req('r1', local(2026, 3, 1, 0, 5), 1, 2)],
    })
    const [r] = buildLedger([s]).requests
    expect(r).toMatchObject({ requestId: 'r1', sessionId: 's1', projectPath: '/proj' })
  })

  it('keeps each shared request id once, owned by the earlier-started session (main and subagent)', () => {
    const shared = [
      req('main-1', local(2026, 3, 1, 10), 10, 1),
      req('sub-1', local(2026, 3, 1, 10, 1), 20, 2, { source: 'subagent', agentId: 'a1' }),
      req('sub-2', local(2026, 3, 1, 10, 2), 30, 3, { source: 'subagent', agentId: 'a1' }),
    ]
    const parent = ledgerSession('parent', local(2026, 3, 1, 9), local(2026, 3, 1, 11), {
      projectPath: '/a',
      requests: shared,
    })
    const fork = ledgerSession('fork', local(2026, 3, 2, 9), local(2026, 3, 2, 11), {
      projectPath: '/b',
      requests: [...shared, req('fork-only', local(2026, 3, 2, 10), 5, 5)],
    })

    // input order must not decide ownership
    for (const input of [[parent, fork], [fork, parent]]) {
      const { requests } = buildLedger(input)
      expect(requests.map((r) => r.requestId).sort()).toEqual(['fork-only', 'main-1', 'sub-1', 'sub-2'])
      for (const id of ['main-1', 'sub-1', 'sub-2']) {
        const r = requests.find((x) => x.requestId === id)
        expect(r).toMatchObject({ sessionId: 'parent', projectPath: '/a' })
      }
      expect(requests.find((x) => x.requestId === 'fork-only')?.sessionId).toBe('fork')
    }
  })

  it('does not mutate the input sessions', () => {
    const shared = [req('r', local(2026, 3, 1), 1, 1)]
    const a = ledgerSession('a', local(2026, 3, 1), local(2026, 3, 1, 1), { requests: shared })
    const b = ledgerSession('b', local(2026, 3, 2), local(2026, 3, 2, 1), { requests: shared })
    buildLedger([a, b])
    expect(b.requests).toHaveLength(1)
  })

  it('dedups messages by uuid across sessions', () => {
    const m = msg('u1', local(2026, 3, 1, 10), 2)
    const a = ledgerSession('a', local(2026, 3, 1), local(2026, 3, 1, 12), { messages: [m, msg('u2', local(2026, 3, 1, 11))] })
    const b = ledgerSession('b', local(2026, 3, 2), local(2026, 3, 2, 12), { messages: [m] })
    const { messages } = buildLedger([a, b])
    expect(messages.map((x) => x.uuid).sort()).toEqual(['u1', 'u2'])
    expect(messages.find((x) => x.uuid === 'u1')).toMatchObject({ sessionId: 'a', toolCalls: 2 })
  })

  it('always keeps messages with an empty uuid', () => {
    const a = ledgerSession('a', local(2026, 3, 1), local(2026, 3, 1, 12), {
      messages: [msg('', local(2026, 3, 1, 10)), msg('', local(2026, 3, 1, 10, 1))],
    })
    const b = ledgerSession('b', local(2026, 3, 2), local(2026, 3, 2, 12), {
      messages: [msg('', local(2026, 3, 2, 10))],
    })
    expect(buildLedger([a, b]).messages).toHaveLength(3)
  })
})

describe('RequestRecordSchema', () => {
  it('keeps attribution fields through a cache round-trip', () => {
    const record = req('r1', local(2026, 1, 1), 1, 1, {
      attributionSkill: 'example-skill',
      attributionPlugin: 'demo-plugin',
      attributionMcpServer: 'test-mcp',
      attributionMcpTool: 'test-tool',
    })
    expect(RequestRecordSchema.parse(JSON.parse(JSON.stringify(record)))).toEqual(record)
  })
})
