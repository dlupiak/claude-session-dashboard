import { describe, it, expect } from 'vitest'
import { activeDurationMs, sessionActiveMs, IDLE_GAP_CAP_MS } from './active-time'
import type { ResolvedTimeRange } from '@/lib/filters/time-range'

const MIN = 60_000
const T0 = Date.UTC(2026, 2, 1, 9, 0)
const at = (min: number) => T0 + min * MIN

describe('activeDurationMs', () => {
  it('caps idle gaps at 5 minutes', () => {
    // gaps: 1m, 30m, 2m -> 1 + 5 + 2
    expect(activeDurationMs([at(0), at(1), at(31), at(33)])).toBe(8 * MIN)
  })

  it('counts only burst time plus one cap for a session resumed days later', () => {
    const day3 = at(3 * 24 * 60)
    const ts = [at(0), at(2), at(4), day3, day3 + 3 * MIN]
    expect(activeDurationMs(ts)).toBe(4 * MIN + IDLE_GAP_CAP_MS + 3 * MIN)
  })

  it('returns 0 for a single event and for empty input', () => {
    expect(activeDurationMs([at(0)])).toBe(0)
    expect(activeDurationMs([])).toBe(0)
  })

  it('sorts unsorted input and ignores non-finite values', () => {
    expect(activeDurationMs([at(3), NaN, at(0), Infinity, at(1), -Infinity])).toBe(3 * MIN)
  })

  it('does not mutate its input', () => {
    const input = [at(3), at(0), at(1)]
    activeDurationMs(input)
    expect(input).toEqual([at(3), at(0), at(1)])
  })

  it('honours a custom cap', () => {
    expect(activeDurationMs([at(0), at(10), at(11)], 2 * MIN)).toBe(3 * MIN)
  })
})

describe('sessionActiveMs', () => {
  const iso = (min: number) => new Date(at(min)).toISOString()
  const session = {
    messages: [{ ts: at(0) }, { ts: at(10) }],
    requests: [{ timestamp: iso(3) }, { timestamp: iso(6) }],
  }

  it('merges message and request timestamps', () => {
    // 0,3,6,10 -> 3 + 3 + 4 (messages alone would be capped to 5)
    expect(sessionActiveMs(session, null)).toBe(10 * MIN)
  })

  it('uses only in-range timestamps when ranged', () => {
    const range: ResolvedTimeRange = { startMs: at(2), endMs: at(7), startDay: '', endDay: '' }
    // in range: 3, 6 -> 3
    expect(sessionActiveMs(session, range)).toBe(3 * MIN)
  })
})
