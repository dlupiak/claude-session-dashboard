import { describe, it, expect } from 'vitest'
import { countPatchLines, estimateEditLines, parseContextSnapshot, parseTokenCell } from './usage-extract'
import type { RawJsonlMessage } from './types'

const CATEGORIES = [
  { name: 'System prompt', tokens: 10300, kind: 'used' },
  { name: 'MCP tools (deferred)', tokens: 261039, kind: 'deferred' },
  { name: 'Messages', tokens: 80000, kind: 'used' },
  { name: 'Free space', tokens: 872983, kind: 'free' },
  { name: 'Autocompact buffer', tokens: 33000, kind: 'buffer' },
]

const STRUCTURED_USAGE = {
  model: 'claude-opus-5-5',
  total_tokens: 94017,
  raw_max_tokens: 1000000,
  percentage: 9,
  categories: CATEGORIES,
  memory_files: [
    { path: '/u/.claude/CLAUDE.md', type: 'User', tokens: 510 },
    { path: '/p/CLAUDE.md', type: 'Project', tokens: 1859 },
  ],
  skills: [
    { name: 'cco', source: 'userSettings', tokens: 44 },
    { name: 'big', source: 'projectSettings', tokens: 900 },
  ],
  mcp_tools: [{ name: 'x', server_name: 's', tokens: 1 }],
}

const MARKDOWN =
  '<local-command-stdout>## Context Usage\n\n**Model:** claude-opus-5-5  \n**Tokens:** 186.9k / 1m (19%)\n\n### Estimated usage by category\n\n| Category | Tokens | Percentage |\n|----------|--------|------------|\n| System prompt | 10.3k | 1.0% |\n| MCP tools (deferred) | 261k | 26.1% |\n| Custom agents | 829 | 0.1% |\n| Messages | 117.8k | 11.8% |\n| Mystery row | 5k | 0.5% |\n| Free space | 780.1k | 78.0% |\n| Autocompact buffer | 33k | 3.3% |\n\n### Memory Files\n\n| Type | Path | Tokens |\n|---|---|---|\n| User | /u/CLAUDE.md | 510 |\n\n### Skills\n\n| Skill | Source | Tokens |\n|---|---|---|\n| cco | userSettings | ~40 |\n</local-command-stdout>'

function record(contextUsage?: unknown): RawJsonlMessage {
  return { type: 'system', subtype: 'local_command', timestamp: '2026-12-05T10:00:00Z', contextUsage, content: MARKDOWN }
}

describe('parseTokenCell', () => {
  it.each([
    ['10.3k', 10300],
    ['261k', 261000],
    ['1m', 1000000],
    ['829', 829],
    ['~40', 40],
    ['1,234', 1234],
    ['—', null],
    ['', null],
  ])('%s -> %s', (input, expected) => {
    expect(parseTokenCell(input)).toBe(expected)
  })
})

describe('parseContextSnapshot', () => {
  it('structured: maps totals and groups by kind/name', () => {
    const r = parseContextSnapshot(record(STRUCTURED_USAGE), MARKDOWN)
    expect(r).not.toBeNull()
    expect(r!.totalTokens).toBe(94017)
    expect(r!.maxTokens).toBe(1000000)
    expect(r!.percentage).toBe(9)
    expect(r!.model).toBe('claude-opus-5-5')
    const group = (n: string) => r!.categories.find((c) => c.name === n)?.group
    expect(group('MCP tools (deferred)')).toBe('deferred')
    expect(group('Free space')).toBe('free')
    expect(group('Autocompact buffer')).toBe('buffer')
    expect(group('Messages')).toBe('used')
  })

  it('structured: memory files and skills from snake_case arrays, sorted by tokens desc', () => {
    const r = parseContextSnapshot(record(STRUCTURED_USAGE), MARKDOWN)!
    expect(r.memoryFiles![0]).toEqual({ label: '/p/CLAUDE.md', tokens: 1859 })
    expect(r.memoryFiles).toHaveLength(2)
    expect(r.skills![0].label).toBe('big')
  })

  it('structured: unknown name kept only when kind is a known group', () => {
    const usage = {
      ...STRUCTURED_USAGE,
      categories: [...CATEGORIES, { name: 'New thing', tokens: 5, kind: 'used' }, { name: 'Weird', tokens: 5, kind: 'other' }],
    }
    const r = parseContextSnapshot(record(usage), MARKDOWN)!
    expect(r.categories.find((c) => c.name === 'New thing')?.group).toBe('used')
    expect(r.categories.find((c) => c.name === 'Weird')).toBeUndefined()
  })

  it('structured: percentage defaults to total/max', () => {
    const { percentage: _p, ...rest } = STRUCTURED_USAGE
    const r = parseContextSnapshot(record(rest), MARKDOWN)!
    expect(r.percentage).toBe(9)
  })

  it('structured: invalid contextUsage falls back to markdown', () => {
    const r = parseContextSnapshot(record({ total_tokens: 'x' }), MARKDOWN)!
    expect(r.totalTokens).toBe(186900)
    expect(r.maxTokens).toBe(1000000)
    expect(r.percentage).toBe(19)
  })

  it('structured: zero classified categories falls back to markdown', () => {
    const r = parseContextSnapshot(
      record({ ...STRUCTURED_USAGE, categories: [{ name: 'Mystery', tokens: 5, kind: 'weird' }] }),
      MARKDOWN,
    )!
    expect(r.totalTokens).toBe(186900)
    expect(r.categories.length).toBeGreaterThan(0)
  })

  it('markdown: rows, deferred, unknown dropped, sub-tables', () => {
    const r = parseContextSnapshot(record(undefined), MARKDOWN)!
    expect(r.model).toBe('claude-opus-5-5')
    expect(r.categories.map((c) => c.name)).toEqual([
      'System prompt',
      'MCP tools (deferred)',
      'Custom agents',
      'Messages',
      'Free space',
      'Autocompact buffer',
    ])
    expect(r.categories.find((c) => c.name === 'MCP tools (deferred)')).toEqual({
      name: 'MCP tools (deferred)',
      tokens: 261000,
      group: 'deferred',
    })
    expect(r.memoryFiles).toEqual([{ label: '/u/CLAUDE.md', tokens: 510 }])
    expect(r.skills).toEqual([{ label: 'cco', tokens: 40 }])
  })

  it('structured without sub-table arrays takes sub-tables from markdown', () => {
    const { memory_files: _m, skills: _s, ...rest } = STRUCTURED_USAGE
    const r = parseContextSnapshot(record(rest), MARKDOWN)!
    expect(r.totalTokens).toBe(94017)
    expect(r.memoryFiles).toEqual([{ label: '/u/CLAUDE.md', tokens: 510 }])
    expect(r.skills).toEqual([{ label: 'cco', tokens: 40 }])
  })

  it('markdown: strips ANSI escapes', () => {
    const text = MARKDOWN.replace('**Tokens:**', '\x1b[1m**Tokens:**')
    const r = parseContextSnapshot(record(undefined), text)!
    expect(r.totalTokens).toBe(186900)
  })

  it('returns null for garbage', () => {
    expect(parseContextSnapshot(record(undefined), '## Context Usage\nnothing')).toBeNull()
    expect(
      parseContextSnapshot(record({ ...STRUCTURED_USAGE, raw_max_tokens: 0 }), '## Context Usage\nnothing'),
    ).toBeNull()
  })

  it('timestamp comes from msg.timestamp', () => {
    expect(parseContextSnapshot(record(STRUCTURED_USAGE), MARKDOWN)!.timestamp).toBe('2026-12-05T10:00:00Z')
    const { timestamp: _t, ...noTs } = record(STRUCTURED_USAGE)
    expect(parseContextSnapshot(noTs, MARKDOWN)!.timestamp).toBe('')
  })
})

describe('countPatchLines', () => {
  it('counts +/- lines across hunks', () => {
    const r = countPatchLines({
      structuredPatch: [{ lines: [' a', '-b', '+c', '+d'] }, { lines: ['-e', '\\ No newline at end of file'] }],
    })
    expect(r).toEqual({ added: 2, removed: 2 })
  })

  it('counts hunk lines whose text starts with dashes or pluses', () => {
    expect(countPatchLines({ structuredPatch: [{ lines: ['--- removed dashes', '+++ added', '+y'] }] })).toEqual({
      added: 2,
      removed: 1,
    })
  })

  it('empty patch on update is 0/0', () => {
    expect(countPatchLines({ type: 'update', structuredPatch: [] })).toEqual({ added: 0, removed: 0 })
  })

  it('create with empty patch counts content lines', () => {
    const create = (content: string) => ({ type: 'create', content, structuredPatch: [], originalFile: null })
    expect(countPatchLines(create('a\nb\nc\n'))).toEqual({ added: 3, removed: 0 })
    expect(countPatchLines(create('a\nb'))).toEqual({ added: 2, removed: 0 })
    expect(countPatchLines(create(''))).toEqual({ added: 0, removed: 0 })
  })

  it('string toolUseResult returns null', () => {
    expect(countPatchLines('Error: String to replace not found')).toBeNull()
  })

  it('non-patch object returns null', () => {
    expect(countPatchLines({ stdout: 'x', stderr: '' })).toBeNull()
    expect(countPatchLines(null)).toBeNull()
    expect(countPatchLines({ structuredPatch: 'nope' })).toBeNull()
  })

  it('ignores non-array hunk lines and non-string lines', () => {
    expect(countPatchLines({ structuredPatch: [{ lines: 'x' }, { lines: [1, '+a'] }] })).toEqual({
      added: 1,
      removed: 0,
    })
  })
})

describe('estimateEditLines', () => {
  it('Edit counts old/new string lines', () => {
    expect(estimateEditLines('Edit', { old_string: 'a\nb', new_string: 'a\nb\nc\n' })).toEqual({ added: 3, removed: 2 })
  })
  it('Edit with empty old_string counts nothing removed', () => {
    expect(estimateEditLines('Edit', { old_string: '', new_string: 'x' })).toEqual({ added: 1, removed: 0 })
  })
  it('MultiEdit sums edits', () => {
    expect(
      estimateEditLines('MultiEdit', {
        edits: [
          { old_string: 'a', new_string: 'b\nc' },
          { old_string: 'd\ne', new_string: '' },
        ],
      }),
    ).toEqual({ added: 2, removed: 3 })
  })
  it('Write counts content as added', () => {
    expect(estimateEditLines('Write', { content: 'a\nb\n' })).toEqual({ added: 2, removed: 0 })
  })
  it('null for other tools or malformed input', () => {
    expect(estimateEditLines('Bash', { command: 'x' })).toBeNull()
    expect(estimateEditLines('Edit', undefined)).toBeNull()
    expect(estimateEditLines('Edit', { old_string: 1 })).toBeNull()
  })
})
