import { describe, expect, it } from 'vitest'
import type { SessionEvent, Turn } from '@/lib/parsers/types'
import { buildTimelineChartData } from './timeline-data'

const turns: Turn[] = [
  { uuid: 't1', type: 'assistant', timestamp: '2024-01-01T00:00:00.000Z', toolCalls: [] },
  { uuid: 't2', type: 'assistant', timestamp: '2024-01-01T00:10:00.000Z', toolCalls: [] },
]

const events: SessionEvent[] = [
  { kind: 'pull-request', timestamp: '2024-01-01T00:05:00.000Z', label: 'PR #262 (o/r)', url: 'https://example.com/o/r/pull/262' },
  { kind: 'compaction', timestamp: '2024-01-01T00:02:00.000Z', label: 'Auto compaction 394K → 40K' },
  { kind: 'hook-failure', timestamp: 'not-a-date', label: 'Hook failed: X (exit 2)' },
]

describe('buildTimelineChartData eventMarkers', () => {
  it('maps events to markers with relativeX in [0,1], kinds, labels and url', () => {
    const { eventMarkers } = buildTimelineChartData(turns, [], [], [], events)
    expect(eventMarkers).toHaveLength(2)
    for (const m of eventMarkers) {
      expect(m.relativeX).toBeGreaterThanOrEqual(0)
      expect(m.relativeX).toBeLessThanOrEqual(1)
    }
    const pr = eventMarkers.find((m) => m.kind === 'pull-request')
    expect(pr?.label).toBe('PR #262 (o/r)')
    expect(pr?.url).toBe('https://example.com/o/r/pull/262')
    expect(pr?.relativeX).toBeCloseTo(0.5)
    const comp = eventMarkers.find((m) => m.kind === 'compaction')
    expect(comp?.label).toBe('Auto compaction 394K → 40K')
    expect(comp?.url).toBeUndefined()
  })

  it('returns [] when the events arg is omitted', () => {
    expect(buildTimelineChartData(turns, [], [], []).eventMarkers).toEqual([])
  })

  it('clamps events outside the turn range to 0 and 1', () => {
    const out: SessionEvent[] = [
      { kind: 'compaction', timestamp: '2023-12-31T23:00:00.000Z', label: 'before' },
      { kind: 'compaction', timestamp: '2024-01-01T01:00:00.000Z', label: 'after' },
    ]
    const { eventMarkers } = buildTimelineChartData(turns, [], [], [], out)
    expect(eventMarkers.find((m) => m.label === 'before')?.relativeX).toBe(0)
    expect(eventMarkers.find((m) => m.label === 'after')?.relativeX).toBe(1)
  })
})
