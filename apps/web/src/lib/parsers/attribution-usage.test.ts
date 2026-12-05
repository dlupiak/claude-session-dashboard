import { describe, it, expect } from 'vitest'
import { aggregateAttribution } from './attribution-usage'
import { req } from '@/test/ledger-fixtures'

const range = { startMs: Date.parse('2026-01-02T00:00:00Z'), endMs: Date.parse('2026-01-03T00:00:00Z'), startDay: '', endDay: '' }

describe('aggregateAttribution', () => {
  it('groups by name per kind, counting a multi-attributed request in each kind', () => {
    const result = aggregateAttribution(
      [
        req('a', '2026-01-02T01:00:00Z', 100, 10, { attributionSkill: 'example-skill', attributionPlugin: 'demo-plugin' }),
        req('b', '2026-01-02T02:00:00Z', 50, 5, { attributionSkill: 'example-skill', model: 'haiku' }),
        req('c', '2026-01-02T03:00:00Z', 1, 1, { attributionMcpServer: 'test-mcp' }),
        req('d', '2026-01-02T04:00:00Z', 7, 7),
      ],
      null,
    )
    expect(result.totalRequests).toBe(4)
    expect(result.skill).toHaveLength(1)
    expect(result.skill[0]).toMatchObject({ kind: 'skill', name: 'example-skill', requests: 2 })
    expect(result.skill[0].tokens).toMatchObject({ inputTokens: 150, outputTokens: 15 })
    expect(result.skill[0].tokensByModel.opus).toMatchObject({ inputTokens: 100, outputTokens: 10 })
    expect(result.skill[0].tokensByModel.haiku).toMatchObject({ inputTokens: 50, outputTokens: 5 })
    expect(result.plugin).toEqual([expect.objectContaining({ name: 'demo-plugin', requests: 1 })])
    expect(result.mcpServer).toEqual([expect.objectContaining({ name: 'test-mcp', requests: 1 })])
    expect(result.attributedRequests).toEqual({ skill: 2, plugin: 1, mcpServer: 1 })
  })

  it('filters by request timestamp when a range is given', () => {
    const result = aggregateAttribution(
      [
        req('in', '2026-01-02T12:00:00Z', 1, 1, { attributionSkill: 'example-skill' }),
        req('before', '2026-01-01T12:00:00Z', 1, 1, { attributionSkill: 'old-skill' }),
        req('after', '2026-01-04T12:00:00Z', 1, 1, { attributionSkill: 'new-skill' }),
      ],
      range,
    )
    expect(result.totalRequests).toBe(1)
    expect(result.skill.map((g) => g.name)).toEqual(['example-skill'])
  })

  it('sorts groups by total tokens descending', () => {
    const result = aggregateAttribution(
      [
        req('a', '2026-01-02T01:00:00Z', 1, 1, { attributionSkill: 'small-skill' }),
        req('b', '2026-01-02T02:00:00Z', 500, 50, { attributionSkill: 'big-skill' }),
        req('c', '2026-01-02T03:00:00Z', 20, 0, { attributionSkill: 'mid-skill' }),
      ],
      null,
    )
    expect(result.skill.map((g) => g.name)).toEqual(['big-skill', 'mid-skill', 'small-skill'])
  })

  it('skips requests with an unparsable timestamp even without a range', () => {
    const result = aggregateAttribution([req('bad', '', 1, 1, { attributionSkill: 'example-skill' })], null)
    expect(result.totalRequests).toBe(0)
    expect(result.skill).toEqual([])
  })
})
