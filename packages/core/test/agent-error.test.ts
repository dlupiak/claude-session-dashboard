import { createSessionAccumulator } from '../src/session-parser'

const line = (l: Record<string, unknown>) => JSON.stringify(l)

describe('agent isError', () => {
  it('marks the dispatching agent when its tool_result has is_error, and each snapshot carries it', () => {
    const acc = createSessionAccumulator({ sessionId: 's', projectPath: 'p', projectName: 'p', filePath: '/p/s.jsonl' })
    acc.push(line({
      type: 'assistant', sessionId: 's', requestId: 'r1', timestamp: '2026-01-01T00:00:01Z',
      message: { model: 'claude-opus-5-5', content: [
        { type: 'tool_use', id: 'tu-bad', name: 'Agent', input: { subagent_type: 'x' } },
        { type: 'tool_use', id: 'tu-ok', name: 'Agent', input: { subagent_type: 'y' } },
      ] },
    }))
    const before = acc.snapshot([])
    acc.push(line({
      type: 'user', sessionId: 's', timestamp: '2026-01-01T00:00:02Z',
      message: { content: [
        { type: 'tool_result', tool_use_id: 'tu-bad', is_error: true, content: 'boom' },
        { type: 'tool_result', tool_use_id: 'tu-ok', content: 'fine' },
      ] },
    }))
    const after = acc.snapshot([])
    const byId = Object.fromEntries(after.agents.map((a) => [a.toolUseId, a]))
    expect(byId['tu-bad']?.isError).toBe(true)
    expect(byId['tu-ok']?.isError).toBeUndefined()
    // an earlier snapshot is a copy: unaffected by the later push
    expect(before.agents.find((a) => a.toolUseId === 'tu-bad')?.isError).toBeUndefined()
    // a later snapshot still carries it
    expect(acc.snapshot([]).agents.find((a) => a.toolUseId === 'tu-bad')?.isError).toBe(true)
  })
})
