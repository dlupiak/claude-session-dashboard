import { createSessionAccumulator } from '../src/session-parser'

const line = (l: Record<string, unknown>) => JSON.stringify(l)
const notification = (toolUseId: string, status: string, durationMs?: number, taskId = 'a1') =>
  `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n` +
  `<summary>Agent "x" finished</summary>\n` +
  (durationMs === undefined ? '' : `<usage><subagent_tokens>10</subagent_tokens><tool_uses>2</tool_uses><duration_ms>${durationMs}</duration_ms></usage>\n`) +
  `</task-notification>`

function setup() {
  const acc = createSessionAccumulator({ sessionId: 's', projectPath: 'p', projectName: 'p', filePath: '/p/s.jsonl' })
  acc.push(line({
    type: 'assistant', sessionId: 's', requestId: 'r1', timestamp: '2026-01-01T00:00:01Z',
    message: { model: 'claude-opus-5-5', content: [
      { type: 'tool_use', id: 'tu-bg', name: 'Agent', input: { subagent_type: 'x', run_in_background: true } },
    ] },
  }))
  acc.push(line({
    type: 'user', sessionId: 's', timestamp: '2026-01-01T00:00:02Z',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tu-bg', content: 'Async agent launched. agentId: a1' }] },
  }))
  const agent = () => acc.snapshot([]).agents.find((a) => a.toolUseId === 'tu-bg')
  return { acc, agent }
}

describe('background agent task-notification', () => {
  it('takes durationMs from a later completed notification (incremental push)', () => {
    const { acc, agent } = setup()
    const before = acc.snapshot([])
    expect(agent()?.durationMs).toBeUndefined()
    acc.push(line({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-01-01T00:05:00Z', content: notification('tu-bg', 'completed', 300000) }))
    expect(agent()?.durationMs).toBe(300000)
    expect(agent()?.isError).toBeUndefined()
    // earlier snapshot untouched
    expect(before.agents[0]?.durationMs).toBeUndefined()
  })

  it('reads user string content and attachment prompts; keeps the max duration for a resumed agent', () => {
    const { acc, agent } = setup()
    acc.push(line({ type: 'user', sessionId: 's', timestamp: '2026-01-01T00:05:00Z', message: { role: 'user', content: notification('tu-bg', 'completed', 470711) } }))
    acc.push(line({ type: 'attachment', timestamp: '2026-01-01T00:09:00Z', attachment: { type: 'queued_command', prompt: notification('tu-bg', 'completed', 651430) } }))
    acc.push(line({ type: 'queue-operation', timestamp: '2026-01-01T00:09:00Z', content: notification('tu-bg', 'completed', 470711) }))
    expect(agent()?.durationMs).toBe(651430)
  })

  it('matches a SendMessage resume by task-id (agentId), taking the larger cumulative duration', () => {
    const { acc, agent } = setup()
    acc.push(line({ type: 'queue-operation', timestamp: '2026-01-01T00:05:00Z', content: notification('tu-bg', 'completed', 470711) }))
    acc.push(line({ type: 'queue-operation', timestamp: '2026-01-01T00:09:00Z', content: notification('tu-sendmessage', 'completed', 651430) }))
    acc.push(line({ type: 'queue-operation', timestamp: '2026-01-01T00:09:00Z', content: notification('tu-other', 'completed', 999999, 'a-other') }))
    expect(agent()?.durationMs).toBe(651430)
  })

  it('marks a failed or killed agent as an error', () => {
    const { acc, agent } = setup()
    acc.push(line({ type: 'queue-operation', timestamp: '2026-01-01T00:05:00Z', content: notification('tu-bg', 'failed', 1000) }))
    expect(agent()?.durationMs).toBe(1000)
    expect(agent()?.isError).toBe(true)
  })

  it('ignores notifications quoted by assistant messages or tool results', () => {
    const { acc, agent } = setup()
    acc.push(line({ type: 'assistant', sessionId: 's', requestId: 'r2', timestamp: '2026-01-01T00:05:00Z', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: notification('tu-bg', 'completed', 5) }] } }))
    acc.push(line({ type: 'user', sessionId: 's', timestamp: '2026-01-01T00:05:01Z', message: { content: [{ type: 'tool_result', tool_use_id: 'other', content: notification('tu-bg', 'completed', 6) }] } }))
    expect(agent()?.durationMs).toBeUndefined()
  })

  it('works when the notification arrives before the dispatch result', () => {
    const acc = createSessionAccumulator({ sessionId: 's', projectPath: 'p', projectName: 'p', filePath: '/p/s.jsonl' })
    acc.push(line({ type: 'queue-operation', timestamp: '2026-01-01T00:00:00Z', content: notification('tu-bg', 'killed') }))
    acc.push(line({
      type: 'assistant', sessionId: 's', requestId: 'r1', timestamp: '2026-01-01T00:00:01Z',
      message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu-bg', name: 'Agent', input: { subagent_type: 'x' } }] },
    }))
    acc.push(line({ type: 'queue-operation', timestamp: '2026-01-01T00:01:00Z', content: notification('tu-bg', 'completed', 2000) }))
    const a = acc.snapshot([]).agents[0]
    expect(a?.durationMs).toBe(2000)
    expect(a?.isError).toBeUndefined()
  })

  it('leaves a foreground agent with its own durationMs untouched', () => {
    const acc = createSessionAccumulator({ sessionId: 's', projectPath: 'p', projectName: 'p', filePath: '/p/s.jsonl' })
    acc.push(line({
      type: 'assistant', sessionId: 's', requestId: 'r1', timestamp: '2026-01-01T00:00:01Z',
      message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu-fg', name: 'Agent', input: { subagent_type: 'x' } }] },
    }))
    acc.push(line({
      type: 'user', sessionId: 's', timestamp: '2026-01-01T00:00:09Z', toolUseResult: { totalDurationMs: 8000 },
      message: { content: [{ type: 'tool_result', tool_use_id: 'tu-fg', content: 'done' }] },
    }))
    acc.push(line({ type: 'queue-operation', timestamp: '2026-01-01T00:01:00Z', content: notification('tu-fg', 'failed', 99999) }))
    const a = acc.snapshot([]).agents[0]
    expect(a?.durationMs).toBe(8000)
    expect(a?.isError).toBeUndefined()
  })
})
