import { afterEach, describe, expect, it, vi } from 'vitest'
import { fillMissingDays } from './fill-days'

interface Day {
  date: string
  count: number
}

const empty = (date: string): Day => ({ date, count: 0 })
const fill = (...dates: string[]) =>
  fillMissingDays(
    dates.map((date) => ({ date, count: 1 })),
    empty,
  )

describe('fillMissingDays', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('fills gaps with empty entries and keeps existing ones', () => {
    expect(fill('2026-01-01', '2026-01-04')).toEqual([
      { date: '2026-01-01', count: 1 },
      { date: '2026-01-02', count: 0 },
      { date: '2026-01-03', count: 0 },
      { date: '2026-01-04', count: 1 },
    ])
  })

  it('returns days in order for unsorted input', () => {
    expect(fill('2026-01-03', '2026-01-01', '2026-01-02').map((d) => d.date)).toEqual([
      '2026-01-01',
      '2026-01-02',
      '2026-01-03',
    ])
  })

  it('returns an empty array for empty input', () => {
    expect(fillMissingDays([], empty)).toEqual([])
  })

  it('crosses month, leap day and year boundaries', () => {
    expect(fill('2028-02-28', '2028-03-01').map((d) => d.date)).toEqual([
      '2028-02-28',
      '2028-02-29',
      '2028-03-01',
    ])
    expect(fill('2026-12-31', '2027-01-01').map((d) => d.date)).toEqual([
      '2026-12-31',
      '2027-01-01',
    ])
  })

  // Santiago skips local midnight on its spring-forward day
  it.each([
    ['America/New_York', '2026-03-07', '2026-03-08', '2026-03-09'],
    ['America/New_York', '2026-10-31', '2026-11-01', '2026-11-02'],
    ['America/Santiago', '2026-09-05', '2026-09-06', '2026-09-07'],
    ['America/Santiago', '2026-04-04', '2026-04-05', '2026-04-06'],
  ])('has no skipped or repeated day across DST in %s from %s', (tz, first, middle, last) => {
    vi.stubEnv('TZ', tz)
    // guard: the stubbed zone must really be in effect
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(tz)

    expect(fill(first, last).map((d) => d.date)).toEqual([first, middle, last])
    // a range starting or ending on the transition day itself
    expect(fill(middle, last).map((d) => d.date)).toEqual([middle, last])
    expect(fill(first, middle).map((d) => d.date)).toEqual([first, middle])
  })

  it('does not mutate the input', () => {
    const data = [
      { date: '2026-01-03', count: 3 },
      { date: '2026-01-01', count: 1 },
    ]
    const snapshot = structuredClone(data)

    fillMissingDays(data, empty)

    expect(data).toEqual(snapshot)
  })
})
