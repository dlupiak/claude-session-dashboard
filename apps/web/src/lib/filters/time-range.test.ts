import { describe, it, expect } from 'vitest'
import {
  timeFilterSearchSchema,
  resolveTimeRange,
  isSessionInRange,
  isDayInRange,
  pickTimeRange,
  buildFilterSearch,
  toLocalDay,
  clipDurationMs,
  localTimeZone,
} from './time-range'
import type { ResolvedTimeRange } from './time-range'

const DAY = 86_400_000

describe('timeFilterSearchSchema', () => {
  it('returns all undefined for empty input', () => {
    expect(timeFilterSearchSchema.parse({})).toEqual({})
  })

  it('keeps a valid preset', () => {
    expect(timeFilterSearchSchema.parse({ range: '7d' }).range).toBe('7d')
  })

  it('drops an invalid preset', () => {
    expect(timeFilterSearchSchema.parse({ range: 'bogus' }).range).toBeUndefined()
  })

  it('keeps valid from/to days', () => {
    expect(
      timeFilterSearchSchema.parse({ from: '2026-03-01', to: '2026-03-15' }),
    ).toEqual({ from: '2026-03-01', to: '2026-03-15' })
  })

  it('drops impossible or malformed days', () => {
    expect(timeFilterSearchSchema.parse({ from: '2026-02-30' }).from).toBeUndefined()
    expect(timeFilterSearchSchema.parse({ from: '03/01/2026' }).from).toBeUndefined()
  })

  it('accepts boolean hideEmpty and drops non-boolean', () => {
    expect(timeFilterSearchSchema.parse({ hideEmpty: true }).hideEmpty).toBe(true)
    expect(timeFilterSearchSchema.parse({ hideEmpty: 'yes' }).hideEmpty).toBeUndefined()
  })

  it('strips unknown keys and never throws on garbage', () => {
    const parsed = timeFilterSearchSchema.parse({ range: 5, from: null, junk: 1 })
    expect(parsed.range).toBeUndefined()
    expect(parsed.from).toBeUndefined()
    expect('junk' in parsed).toBe(false)
  })
})

describe('toLocalDay', () => {
  it('formats local date', () => {
    expect(toLocalDay(new Date(2026, 0, 5, 23, 59).getTime())).toBe('2026-01-05')
  })

  it('returns 0000-01-01 for -Infinity', () => {
    expect(toLocalDay(-Infinity)).toBe('0000-01-01')
  })
})

describe('resolveTimeRange', () => {
  const now = new Date(2026, 2, 15, 12, 0)
  const nowMs = now.getTime()

  it('returns null for empty and all', () => {
    expect(resolveTimeRange({}, now)).toBeNull()
    expect(resolveTimeRange({ range: 'all' }, now)).toBeNull()
  })

  it('resolves 24h as a rolling window', () => {
    expect(resolveTimeRange({ range: '24h' }, now)).toEqual({
      startMs: nowMs - DAY,
      endMs: nowMs,
      startDay: '2026-03-14',
      endDay: '2026-03-15',
    })
  })

  it('resolves 7d and 30d', () => {
    expect(resolveTimeRange({ range: '7d' }, now)?.startDay).toBe('2026-03-08')
    expect(resolveTimeRange({ range: '30d' }, now)?.startMs).toBe(nowMs - 30 * DAY)
  })

  it('resolves custom from/to as inclusive whole local days', () => {
    expect(resolveTimeRange({ from: '2026-03-01', to: '2026-03-10' }, now)).toEqual({
      startMs: new Date(2026, 2, 1).getTime(),
      endMs: new Date(2026, 2, 11).getTime() - 1,
      startDay: '2026-03-01',
      endDay: '2026-03-10',
    })
  })

  it('swaps from > to', () => {
    expect(resolveTimeRange({ from: '2026-03-10', to: '2026-03-01' }, now)).toEqual(
      resolveTimeRange({ from: '2026-03-01', to: '2026-03-10' }, now),
    )
  })

  it('from only ends at now', () => {
    const r = resolveTimeRange({ from: '2026-03-01' }, now)
    expect(r?.startMs).toBe(new Date(2026, 2, 1).getTime())
    expect(r?.endMs).toBe(nowMs)
  })

  it('to only starts at -Infinity', () => {
    const r = resolveTimeRange({ to: '2026-03-10' }, now)
    expect(r?.startMs).toBe(-Infinity)
    expect(r?.startDay).toBe('0000-01-01')
    expect(r?.endMs).toBe(new Date(2026, 2, 11).getTime() - 1)
  })

  it('custom wins over preset', () => {
    const r = resolveTimeRange({ range: '7d', from: '2026-03-01' }, now)
    expect(r?.startMs).toBe(new Date(2026, 2, 1).getTime())
  })
})

describe('isSessionInRange', () => {
  const r: ResolvedTimeRange = {
    startMs: Date.parse('2026-03-10T00:00:00Z'),
    endMs: Date.parse('2026-03-12T00:00:00Z'),
    startDay: '2026-03-10',
    endDay: '2026-03-12',
  }
  const s = (startedAt: string, lastActiveAt: string) => ({ startedAt, lastActiveAt })

  it('includes a session started before and ended inside', () => {
    expect(isSessionInRange(s('2026-03-09T00:00:00Z', '2026-03-10T12:00:00Z'), r)).toBe(true)
  })

  it('excludes sessions entirely before or after', () => {
    expect(isSessionInRange(s('2026-03-08T00:00:00Z', '2026-03-09T00:00:00Z'), r)).toBe(false)
    expect(isSessionInRange(s('2026-03-13T00:00:00Z', '2026-03-14T00:00:00Z'), r)).toBe(false)
  })

  it('includes a session spanning the whole range', () => {
    expect(isSessionInRange(s('2026-03-01T00:00:00Z', '2026-03-20T00:00:00Z'), r)).toBe(true)
  })

  it('includes on boundary equality', () => {
    expect(isSessionInRange(s('2026-03-08T00:00:00Z', '2026-03-10T00:00:00Z'), r)).toBe(true)
    expect(isSessionInRange(s('2026-03-12T00:00:00Z', '2026-03-13T00:00:00Z'), r)).toBe(true)
  })
})

describe('isDayInRange', () => {
  const r: ResolvedTimeRange = { startMs: 0, endMs: 0, startDay: '2026-03-10', endDay: '2026-03-12' }

  it('is inclusive at both ends', () => {
    expect(isDayInRange('2026-03-10', r)).toBe(true)
    expect(isDayInRange('2026-03-12', r)).toBe(true)
    expect(isDayInRange('2026-03-09', r)).toBe(false)
    expect(isDayInRange('2026-03-13', r)).toBe(false)
  })
})

describe('pickTimeRange', () => {
  it('normalizes all to empty', () => {
    expect(pickTimeRange({ range: 'all' })).toEqual({})
  })

  it('keeps only the preset', () => {
    expect(pickTimeRange({ range: '7d', hideEmpty: true })).toEqual({ range: '7d' })
  })

  it('custom wins and omits undefined keys', () => {
    const r = pickTimeRange({ range: '7d', from: '2026-03-01' })
    expect(r).toEqual({ from: '2026-03-01' })
    expect(Object.keys(r)).toEqual(['from'])
  })
})

describe('buildFilterSearch', () => {
  it('preset clears from/to and resets page', () => {
    expect(
      buildFilterSearch({ page: 3, from: '2026-03-01', to: '2026-03-02', search: 'x' }, { range: '7d' }),
    ).toEqual({ page: 1, range: '7d', from: undefined, to: undefined, search: 'x' })
  })

  it('does not add page when absent', () => {
    expect('page' in buildFilterSearch({ tab: 'projects' }, { range: '7d' })).toBe(false)
  })

  it('all clears range', () => {
    expect(buildFilterSearch({ range: '7d' }, { range: 'all' }).range).toBeUndefined()
  })

  it('date patch clears range; empty string becomes undefined', () => {
    expect(buildFilterSearch({ range: '7d' }, { from: '2026-03-01' })).toEqual({
      range: undefined,
      from: '2026-03-01',
    })
    expect(buildFilterSearch({ from: '2026-03-01' }, { from: '' }).from).toBeUndefined()
  })

  it('hideEmpty false becomes undefined', () => {
    expect(buildFilterSearch({ hideEmpty: true }, { hideEmpty: false }).hideEmpty).toBeUndefined()
    expect(buildFilterSearch({}, { hideEmpty: true }).hideEmpty).toBe(true)
  })

  it('preserves unrelated keys', () => {
    expect(buildFilterSearch({ tab: 'projects', search: 'q' }, { hideEmpty: true })).toEqual({
      tab: 'projects',
      search: 'q',
      hideEmpty: true,
    })
  })
})

describe('rolling 24h preset', () => {
  const now = new Date(2026, 2, 15, 12, 0)
  const range = resolveTimeRange({ range: '24h' }, now)!

  it('includes a point 2h ago and excludes one 30h ago, even though both are on days in range', () => {
    const twoHAgo = now.getTime() - 2 * 3_600_000
    const thirtyHAgo = now.getTime() - 30 * 3_600_000
    expect(twoHAgo >= range.startMs && twoHAgo <= range.endMs).toBe(true)
    expect(thirtyHAgo >= range.startMs).toBe(false)
    expect(isDayInRange(toLocalDay(thirtyHAgo), range)).toBe(true)
  })
})

describe('clipDurationMs', () => {
  const H = 3_600_000
  const t = (h: number) => new Date(2026, 2, 10, h).toISOString()
  const s = { startedAt: t(2), lastActiveAt: t(10) }
  const mk = (startH: number, endH: number): ResolvedTimeRange => ({
    startMs: new Date(2026, 2, 10, startH).getTime(),
    endMs: new Date(2026, 2, 10, endH).getTime(),
    startDay: '2026-03-10',
    endDay: '2026-03-10',
  })

  it('returns the full duration when unranged', () => {
    expect(clipDurationMs(s, null)).toBe(8 * H)
  })
  it('returns the full duration when the range contains the session', () => {
    expect(clipDurationMs(s, mk(0, 23))).toBe(8 * H)
  })
  it('clips a session that started before the range', () => {
    expect(clipDurationMs(s, mk(6, 23))).toBe(4 * H)
  })
  it('clips a session that ended after the range', () => {
    expect(clipDurationMs(s, mk(0, 5))).toBe(3 * H)
  })
  it('clips both sides', () => {
    expect(clipDurationMs(s, mk(4, 6))).toBe(2 * H)
  })
  it('returns 0 (never negative) when disjoint', () => {
    expect(clipDurationMs(s, mk(12, 20))).toBe(0)
    expect(clipDurationMs(s, mk(0, 1))).toBe(0)
  })
  it('handles an open-ended (-Infinity) start', () => {
    const r = { ...mk(0, 5), startMs: -Infinity }
    expect(clipDurationMs(s, r)).toBe(3 * H)
  })
})

describe('localTimeZone', () => {
  it('returns a non-empty IANA-style string', () => {
    const tz = localTimeZone()
    expect(typeof tz).toBe('string')
    expect(tz.length).toBeGreaterThan(0)
  })
})
