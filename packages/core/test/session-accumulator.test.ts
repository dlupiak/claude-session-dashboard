import {
  createSessionAccumulator,
  createSubagentAccumulator,
  parseDetailWithIO,
  type SessionIO,
  type SubagentInput,
} from '../src/session-parser'

const SID = 'sess-1'
const DIR = '/p/proj'
const FILE = `${DIR}/${SID}.jsonl`

const usage = (input: number, output: number) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: 100,
  cache_creation_input_tokens: 50,
})

const mainLines = [
  { type: 'user', sessionId: SID, entrypoint: 'cli', timestamp: '2026-01-01T00:00:00Z', gitBranch: 'main', message: { content: [{ type: 'text', text: 'hi' }] } },
  // Same request on two lines: second has more output and must win, turn tokens counted once
  { type: 'assistant', sessionId: SID, requestId: 'r1', timestamp: '2026-01-01T00:00:01Z', message: { model: 'claude-opus-5-5', usage: usage(10, 5), content: [{ type: 'tool_use', id: 'tu-agent', name: 'Agent', input: { subagent_type: 'explorer', description: 'look' } }] } },
  { type: 'assistant', sessionId: SID, requestId: 'r1', timestamp: '2026-01-01T00:00:01Z', message: { model: 'claude-opus-5-5', usage: usage(10, 9), content: [{ type: 'tool_use', id: 'tu-task', name: 'TaskCreate', input: { subject: 'do it' } }] } },
  // Legacy progress for a dispatch whose agent has no subagent file: tokens accumulate across halves
  { type: 'progress', sessionId: SID, parentToolUseID: 'tu-legacy', requestId: 'p1', timestamp: '2026-01-01T00:00:02Z', data: { agentId: 'legacy', message: { message: { model: 'claude-haiku-4-5', usage: usage(3, 2), content: [{ type: 'tool_use', name: 'Read' }] } } } },
  { type: 'assistant', sessionId: SID, requestId: 'r2', timestamp: '2026-01-01T00:00:03Z', message: { model: 'claude-opus-5-5', usage: usage(20, 7), content: [{ type: 'tool_use', id: 'tu-legacy', name: 'Task', input: { subagent_type: 'old' } }, { type: 'tool_use', id: 'tu-edit', name: 'Edit', input: { old_string: 'a', new_string: 'b\nc' } }] } },
  { type: 'user', sessionId: SID, timestamp: '2026-01-01T00:00:04Z', toolUseResult: { agentId: 'a1', totalTokens: 999 }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu-agent', content: 'done' }] } },
  { type: 'user', sessionId: SID, timestamp: '2026-01-01T00:00:05Z', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-task', content: 'Task #7 created successfully' }] } },
  { type: 'user', sessionId: SID, timestamp: '2026-01-01T00:00:06Z', toolUseResult: { structuredPatch: [{ lines: ['-a', '+b', '+c'] }] }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu-edit' }] } },
  // ---- second half ----
  { type: 'progress', sessionId: SID, parentToolUseID: 'tu-legacy', requestId: 'p2', timestamp: '2026-01-01T00:00:07Z', data: { agentId: 'legacy', message: { message: { model: 'claude-haiku-4-5', usage: usage(4, 4), content: [{ type: 'tool_use', name: 'Grep' }] } } } },
  { type: 'assistant', sessionId: SID, requestId: 'r3', timestamp: '2026-01-01T00:00:08Z', message: { model: 'claude-opus-5-5', usage: usage(30, 11), content: [{ type: 'tool_use', id: 'tu-upd', name: 'TaskUpdate', input: { taskId: '7', status: 'completed' } }] } },
  { type: 'pr-link', sessionId: SID, timestamp: '2026-01-01T00:00:09Z', prNumber: 3, prUrl: 'https://x/pr/3' },
  { type: 'system', sessionId: SID, subtype: 'compact_boundary', timestamp: '2026-01-01T00:00:10Z', compactMetadata: { trigger: 'auto', preTokens: 5000, postTokens: 900 } },
  { type: 'cost-state', sessionId: SID, startTime: 1, totalCostUSD: 0.5, modelUsage: { 'claude-opus-5-5': { costUSD: 0.5, inputTokens: 60 } } },
  { type: 'system', sessionId: SID, level: 'error', subtype: 'api_error', timestamp: '2026-01-01T00:00:11Z' },
].map((l) => JSON.stringify(l))

const subagentLines = [
  { type: 'user', sessionId: SID, timestamp: '2026-01-01T00:00:01Z', message: { content: [{ type: 'text', text: '<command-name>tdd</command-name>' }] } },
  { type: 'assistant', sessionId: SID, requestId: 's1', timestamp: '2026-01-01T00:00:02Z', message: { model: 'claude-sonnet-5-5', usage: usage(5, 5), content: [{ type: 'tool_use', id: 'w1', name: 'Write', input: { content: 'x\ny\n' } }] } },
  { type: 'user', sessionId: SID, timestamp: '2026-01-01T00:00:03Z', message: { content: [{ type: 'tool_result', tool_use_id: 'w1' }] } },
  { type: 'assistant', sessionId: SID, requestId: 's2', timestamp: '2026-01-01T00:00:04Z', message: { model: 'claude-sonnet-5-5', usage: usage(6, 8), content: [{ type: 'tool_use', id: 'k1', name: 'Skill', input: { skill: 'lint' } }] } },
].map((l) => JSON.stringify(l))

const orphanLines = [
  { type: 'assistant', sessionId: SID, requestId: 'o1', timestamp: '2026-01-01T00:00:05Z', message: { model: 'claude-haiku-4-5', usage: usage(1, 1), content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: {} }] } },
].map((l) => JSON.stringify(l))

const files: Record<string, string> = {
  [FILE]: mainLines.join('\n') + '\n',
  [`${DIR}/${SID}/subagents/agent-a1.jsonl`]: subagentLines.join('\n') + '\n',
  [`${DIR}/${SID}/subagents/agent-orph.jsonl`]: orphanLines.join('\n') + '\n',
  [`${DIR}/${SID}/subagents/agent-orph.meta.json`]: JSON.stringify({ agentType: 'reviewer', description: 'orphan' }),
}

const memoryIO: SessionIO = {
  async *readLines(path) {
    const text = files[path]
    if (text === undefined) throw new Error(`ENOENT ${path}`)
    const lines = text.split('\n')
    if (lines[lines.length - 1] === '') lines.pop()
    yield* lines
  },
  readText: async (path) => files[path] ?? null,
  list: async (dir) =>
    Object.keys(files)
      .filter((p) => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'))
      .map((p) => p.slice(dir.length + 1)),
}

function subagentInputs(subLines = subagentLines): SubagentInput[] {
  const a1 = createSubagentAccumulator('a1', SID, `${DIR}/${SID}/subagents/agent-a1.jsonl`)
  subLines.forEach((l) => a1.push(l))
  const orph = createSubagentAccumulator('orph', SID, `${DIR}/${SID}/subagents/agent-orph.jsonl`)
  orphanLines.forEach((l) => orph.push(l))
  return [
    { agentId: 'a1', detail: a1.snapshot(), meta: null },
    { agentId: 'orph', detail: orph.snapshot(), meta: { agentType: 'reviewer', description: 'orphan' } },
  ]
}

function freshAccumulator() {
  return createSessionAccumulator({ sessionId: SID, projectPath: DIR, projectName: 'proj', filePath: FILE })
}

function parseLines(lines: string[]) {
  const acc = freshAccumulator()
  lines.forEach((l) => acc.push(l))
  return acc.snapshot(subagentInputs())
}

describe('createSessionAccumulator', () => {
  it('pushing lines one by one (with snapshots in between) ends equal to parseDetailWithIO', async () => {
    const expected = await parseDetailWithIO(memoryIO, FILE, SID, DIR, 'proj')
    const acc = freshAccumulator()
    for (const line of mainLines) {
      acc.push(line)
      acc.snapshot(subagentInputs())
    }
    expect(acc.snapshot(subagentInputs())).toEqual(expected)

    // Sanity: the fixture exercises the merge paths
    expect(expected.isInteractive).toBe(true)
    expect(expected.agents.map((a) => a.agentId)).toEqual(['a1', 'legacy', 'orph'])
    expect(expected.tasks[0]).toMatchObject({ taskId: '7', status: 'completed' })
    expect(expected.linesChanged).toEqual({ added: 4, removed: 1, estimated: true })
  })

  it('returns deep-equal results on repeated snapshots (no double counting)', () => {
    const acc = freshAccumulator()
    mainLines.forEach((l) => acc.push(l))
    const subs = subagentInputs()
    const first = acc.snapshot(subs)
    const firstJson = JSON.stringify(first)
    const second = acc.snapshot(subs)
    expect(second).toEqual(first)
    expect(JSON.stringify(first)).toBe(firstJson)
    expect(second.totalTokens.apiCalls).toBe(first.requests.length)
  })

  it('reflects lines pushed after a snapshot and leaves the earlier snapshot untouched', () => {
    const half = mainLines.length - 6
    const acc = freshAccumulator()
    mainLines.slice(0, half).forEach((l) => acc.push(l))
    const early = acc.snapshot(subagentInputs())
    const earlyJson = JSON.stringify(early)
    expect(early).toEqual(parseLines(mainLines.slice(0, half)))

    mainLines.slice(half).forEach((l) => acc.push(l))
    const late = acc.snapshot(subagentInputs())
    expect(late).toEqual(parseLines(mainLines))
    expect(late.requests.length).toBeGreaterThan(early.requests.length)
    expect(late.events.length).toBeGreaterThan(early.events.length)
    expect(JSON.stringify(early)).toBe(earlyJson)
  })

  it('does not keep subagent data from an earlier snapshot', () => {
    // A dispatch linked to its transcript only through meta.toolUseId
    const unlinked = JSON.stringify({ type: 'assistant', sessionId: SID, requestId: 'r9', timestamp: '2026-01-01T00:00:12Z', message: { model: 'claude-opus-5-5', usage: usage(1, 1), content: [{ type: 'tool_use', id: 'tu-meta', name: 'Agent', input: { subagent_type: 'x' } }] } })
    const lines = [...mainLines, unlinked]
    const acc = freshAccumulator()
    lines.forEach((l) => acc.push(l))
    const linked = acc.snapshot([...subagentInputs(), { agentId: 'm1', meta: { toolUseId: 'tu-meta' } }])
    expect(linked.agents.find((a) => a.toolUseId === 'tu-meta')?.agentId).toBe('m1')
    const fresh = freshAccumulator()
    lines.forEach((l) => fresh.push(l))
    expect(acc.snapshot([])).toEqual(fresh.snapshot([]))
  })

  it('derives isInteractive from pushed lines when not given', () => {
    const acc = createSessionAccumulator({ sessionId: SID, projectPath: DIR, projectName: 'proj' })
    acc.push(JSON.stringify({ type: 'user', entrypoint: 'sdk-ts' }))
    expect(acc.snapshot([]).isInteractive).toBe(false)
  })
})

describe('createSubagentAccumulator', () => {
  it('snapshots incrementally without aliasing earlier results', () => {
    const acc = createSubagentAccumulator('a1', SID)
    acc.push(subagentLines[0])
    acc.push(subagentLines[1])
    const early = acc.snapshot()
    const earlyJson = JSON.stringify(early)
    expect(acc.snapshot()).toEqual(early)

    subagentLines.slice(2).forEach((l) => acc.push(l))
    const late = acc.snapshot()
    const full = createSubagentAccumulator('a1', SID)
    subagentLines.forEach((l) => full.push(l))
    expect(late).toEqual(full.snapshot())
    expect(late.skills.map((s) => s.skill)).toEqual(['tdd', 'lint'])
    expect(late.tokens.apiCalls).toBe(2)
    expect(JSON.stringify(early)).toBe(earlyJson)
  })
})
