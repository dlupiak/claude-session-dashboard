import { describe, it, expect } from 'vitest'
import { computeDataCoverage } from './data-coverage'
import type { StatsCache } from '@/lib/parsers/types'

function stats(lastComputedDate: string, activity: string[], tokens: string[] = []): StatsCache {
  return {
    version: 1,
    lastComputedDate,
    dailyActivity: activity.map((date) => ({
      date,
      messageCount: 1,
      sessionCount: 1,
      toolCallCount: 0,
    })),
    dailyModelTokens: tokens.map((date) => ({ date, tokensByModel: { m: 1 } })),
    modelUsage: {},
    totalSessions: 0,
    totalMessages: 0,
    longestSession: { sessionId: '', duration: 0, messageCount: 0, timestamp: '' },
    firstSessionDate: '2026-01-01',
    hourCounts: {},
  }
}

describe('computeDataCoverage', () => {
  it('splits stats-cache and transcript segments with the gap between them', () => {
    const result = computeDataCoverage(
      stats('2026-02-17', ['2026-02-04', '2026-02-17', '2026-09-08'], ['2026-02-10', '2026-12-04']),
    )
    expect(result).toEqual({
      statsCache: { from: '2026-02-04', to: '2026-02-17' },
      transcripts: { from: '2026-09-08', to: '2026-12-04' },
      gap: { from: '2026-02-18', to: '2026-09-07' },
      lastComputedDate: '2026-02-17',
    })
  })

  it('has no gap when transcripts start the day after the cutoff (across month end)', () => {
    const result = computeDataCoverage(stats('2026-02-28', ['2026-02-20', '2026-03-01']))
    expect(result?.gap).toBeNull()
    expect(result?.transcripts).toEqual({ from: '2026-03-01', to: '2026-03-01' })
  })

  it('gives null transcripts and gap when no dates are after the cutoff', () => {
    const result = computeDataCoverage(stats('2026-02-17', ['2026-02-04', '2026-02-10']))
    expect(result).toMatchObject({
      statsCache: { from: '2026-02-04', to: '2026-02-10' },
      transcripts: null,
      gap: null,
    })
  })

  it('gives null statsCache when lastComputedDate is before all dates', () => {
    const result = computeDataCoverage(stats('2026-01-01', ['2026-02-04']))
    expect(result?.statsCache).toBeNull()
    expect(result?.gap).toBeNull()
  })

  it('treats a lastComputedDate after all dates (e.g. now) as a stats-cache-only view', () => {
    const result = computeDataCoverage(stats('2026-12-04T10:00:00.000Z', ['2026-11-01']))
    expect(result?.statsCache).toEqual({ from: '2026-11-01', to: '2026-11-01' })
    expect(result?.transcripts).toBeNull()
  })

  it('uses the date part of a full ISO timestamp as the cutoff', () => {
    const result = computeDataCoverage(
      stats('2026-02-17T23:59:00.000Z', ['2026-02-17', '2026-02-18']),
    )
    expect(result).toMatchObject({
      statsCache: { from: '2026-02-17', to: '2026-02-17' },
      transcripts: { from: '2026-02-18', to: '2026-02-18' },
      gap: null,
      lastComputedDate: '2026-02-17',
    })
  })

  it('gives null statsCache when any day up to the cutoff has a per-type split (computed from transcripts)', () => {
    const s = stats('2026-12-04T10:00:00.000Z', ['2026-12-01', '2026-12-04'])
    // 2026-12-01 has no split (its transcript failed to parse); still transcript-only
    s.dailyModelUsage = [{ date: '2026-12-04', usageByModel: {} }]
    const result = computeDataCoverage(s)
    expect(result?.statsCache).toBeNull()
    expect(result?.gap).toBeNull()
  })

  it('returns null for stats with no dates', () => {
    expect(computeDataCoverage(stats('2026-02-17', []))).toBeNull()
  })
})
