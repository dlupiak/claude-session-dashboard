import { describe, it, expect } from 'vitest'
import type { StatsCache } from '@/lib/parsers/types'
import { resolveTimeRange } from '@/lib/filters/time-range'
import type { ResolvedTimeRange } from '@/lib/filters/time-range'
import { buildLedger } from '@/lib/parsers/request-ledger'
import { ledgerSession, local, msg, req } from '@/test/ledger-fixtures'
import { computeStats } from './stats-range'

const emptyLedger = buildLedger([])

// D1: stats-cache only. D2, D3: also in dailyModelUsage. D4: outside range.
const range: ResolvedTimeRange = {
  startMs: new Date(2026, 2, 1).getTime(),
  endMs: new Date(2026, 2, 4).getTime() - 1,
  startDay: '2026-03-01',
  endDay: '2026-03-03',
}

function baseUsage(input: number, output: number, apiCalls?: number) {
  return {
    inputTokens: input,
    outputTokens: output,
    cacheReadInputTokens: input * 10,
    cacheCreationInputTokens: input * 2,
    ...(apiCalls !== undefined ? { apiCalls } : {}),
  }
}

function buildStats(): StatsCache {
  return {
    version: 2,
    lastComputedDate: '2026-03-05',
    firstSessionDate: '2026-01-01T00:00:00Z',
    dailyActivity: [
      { date: '2026-03-01', messageCount: 10, sessionCount: 1, toolCallCount: 1 },
      { date: '2026-03-02', messageCount: 20, sessionCount: 2, toolCallCount: 2 },
      { date: '2026-03-03', messageCount: 30, sessionCount: 3, toolCallCount: 3 },
      { date: '2026-03-04', messageCount: 99, sessionCount: 9, toolCallCount: 9 },
    ],
    dailyModelTokens: [
      { date: '2026-03-01', tokensByModel: { 'old-model': 700, opus: 300 } },
      { date: '2026-03-02', tokensByModel: { opus: 110 } },
      { date: '2026-03-03', tokensByModel: { opus: 220 } },
      { date: '2026-03-04', tokensByModel: { opus: 9999 } },
    ],
    dailyModelUsage: [
      { date: '2026-03-02', usageByModel: { opus: baseUsage(100, 10, 2) } },
      { date: '2026-03-03', usageByModel: { opus: baseUsage(200, 20, 3) } },
      { date: '2026-03-04', usageByModel: { opus: baseUsage(9000, 999, 50) } },
    ],
    modelUsage: { opus: baseUsage(99999, 9999, 999), 'old-model': baseUsage(700, 0) },
    totalSessions: 15,
    totalMessages: 159,
    longestSession: { sessionId: 'all-time', duration: 1e9, messageCount: 1, timestamp: '2025-01-01' },
    hourCounts: { '3': 50 },
    totalSpeculationTimeSavedMs: 1234,
  }
}

describe('computeStats', () => {
  it('returns null when there is no base and no sessions', () => {
    expect(computeStats(null, emptyLedger, null)).toBeNull()
    expect(computeStats(null, emptyLedger, range)).toBeNull()
  })

  describe('base day-bucketed behaviour (ranged, empty ledger)', () => {
    it('limits day-bucketed arrays to in-range dates', () => {
      const r = computeStats(buildStats(), emptyLedger, range)!
      const days = ['2026-03-01', '2026-03-02', '2026-03-03']
      expect(r.dailyActivity.map((d) => d.date)).toEqual(days)
      expect(r.dailyModelTokens.map((d) => d.date)).toEqual(days)
      expect(r.dailyModelUsage?.map((d) => d.date)).toEqual(['2026-03-02', '2026-03-03'])
    })

    it('sums totalMessages over in-range dailyActivity', () => {
      expect(computeStats(buildStats(), emptyLedger, range)!.totalMessages).toBe(60)
    })

    it('rebuilds modelUsage from in-range dailyModelUsage only', () => {
      const r = computeStats(buildStats(), emptyLedger, range)!
      expect(r.modelUsage).toEqual({
        opus: {
          inputTokens: 300,
          outputTokens: 30,
          cacheReadInputTokens: 3000,
          cacheCreationInputTokens: 600,
          apiCalls: 5,
        },
      })
      expect(r.modelUsage['old-model']).toBeUndefined()
    })

    it('reports range coverage', () => {
      expect(computeStats(buildStats(), emptyLedger, range)!.rangeCoverage).toEqual({
        activeDays: 3,
        daysWithModelBreakdown: 2,
        tokensWithoutBreakdown: 1000,
      })
    })

    it('returns empty modelUsage when there is no dailyModelUsage', () => {
      const stats = buildStats()
      delete stats.dailyModelUsage
      const r = computeStats(stats, emptyLedger, range)!
      expect(r.modelUsage).toEqual({})
      expect(r.rangeCoverage?.daysWithModelBreakdown).toBe(0)
    })

    it('apiCalls is undefined when one contributing day lacks it', () => {
      const stats = buildStats()
      stats.dailyModelUsage![1].usageByModel.opus = baseUsage(200, 20)
      const r = computeStats(stats, emptyLedger, range)!
      expect(r.modelUsage.opus.apiCalls).toBeUndefined()
      expect(r.modelUsage.opus.inputTokens).toBe(300)
    })

    it('keeps metadata, omits totalSpeculationTimeSavedMs, and does not mutate input', () => {
      const stats = buildStats()
      const clone = structuredClone(stats)
      const r = computeStats(stats, emptyLedger, range)!
      expect('totalSpeculationTimeSavedMs' in r).toBe(false)
      expect(r.version).toBe(2)
      expect(r.lastComputedDate).toBe('2026-03-05')
      expect(stats).toEqual(clone)
    })
  })

  describe('totalSessions and longestSession', () => {
    it('ranged totalSessions counts sessions overlapping the range', () => {
      const inside = ledgerSession('in', local(2026, 3, 2, 14), local(2026, 3, 2, 15))
      const straddle = ledgerSession('straddle', local(2026, 2, 28, 22), local(2026, 3, 1, 1))
      const outside = ledgerSession('out', local(2026, 2, 1), local(2026, 2, 1, 1))
      const r = computeStats(buildStats(), buildLedger([inside, straddle, outside]), range)!
      expect(r.totalSessions).toBe(2)
    })

    it('longestSession is active time from in-range timestamps only (session started before range)', () => {
      // 23:58 -> 00:01 -> 00:04: 6 min active, only 3 min inside the range
      const straddle = ledgerSession('straddle', local(2026, 2, 28, 23, 58), local(2026, 3, 1, 0, 4), {
        messages: [msg('s1', local(2026, 2, 28, 23, 58)), msg('s2', local(2026, 3, 1, 0, 1)), msg('s3', local(2026, 3, 1, 0, 4))],
      })
      // 4 min fully inside: beats the clipped 3 min straddle, but would lose to the unclipped 6 min
      const short = ledgerSession('short', local(2026, 3, 2, 10), local(2026, 3, 2, 10, 4), {
        messages: [msg('t1', local(2026, 3, 2, 10)), msg('t2', local(2026, 3, 2, 10, 4))],
      })
      const r = computeStats(buildStats(), buildLedger([straddle, short]), range)!
      expect(r.longestSession.sessionId).toBe('short')
      expect(r.longestSession.duration).toBe(4 * 60_000)

      const only = computeStats(buildStats(), buildLedger([straddle]), range)!
      expect(only.longestSession.sessionId).toBe('straddle')
      expect(only.longestSession.duration).toBe(3 * 60_000)
    })

    it('longestSession counts only records the session owns (fork copies excluded)', () => {
      // parent 4 min; child copies it and adds 3 min of its own. Unowned, child would be 4+5+3 = 12 min.
      const copied = [msg('p1', local(2026, 3, 2, 10)), msg('p2', local(2026, 3, 2, 10, 4))]
      const parent = ledgerSession('parent', local(2026, 3, 2, 10), local(2026, 3, 2, 10, 4), { messages: copied })
      const child = ledgerSession('child', local(2026, 3, 2, 10, 1), local(2026, 3, 2, 12, 3), {
        messages: [...copied, msg('c1', local(2026, 3, 2, 12)), msg('c2', local(2026, 3, 2, 12, 3))],
      })
      const r = computeStats(buildStats(), buildLedger([parent, child]), range)!
      expect(r.longestSession).toMatchObject({ sessionId: 'parent', duration: 4 * 60_000 })
    })

    it('unranged totalSessions = base + sessions started after the cutoff', () => {
      const before = ledgerSession('b', local(2026, 3, 4, 10), local(2026, 3, 4, 11))
      const after1 = ledgerSession('a1', local(2026, 3, 6, 10), local(2026, 3, 6, 11))
      const after2 = ledgerSession('a2', local(2026, 3, 7, 10), local(2026, 3, 7, 11))
      const r = computeStats(buildStats(), buildLedger([before, after1, after2]), null)!
      expect(r.totalSessions).toBe(15 + 2)
    })
  })

  describe('base cutoff (lastComputedDate)', () => {
    it('a session spanning the cutoff contributes only its post-cutoff requests', () => {
      const s = ledgerSession('span', local(2026, 3, 4, 12), local(2026, 3, 6, 12), {
        requests: [
          req('pre', local(2026, 3, 4, 13), 5000, 500), // already inside base
          req('on-cutoff', local(2026, 3, 5, 23, 59), 4000, 400), // cutoff day itself: still base
          req('post', local(2026, 3, 6, 9), 50, 5),
        ],
      })
      const r = computeStats(buildStats(), buildLedger([s]), null)!
      // base opus 99999/9999/999 + only the post-cutoff request
      expect(r.modelUsage.opus.inputTokens).toBe(99999 + 50)
      expect(r.modelUsage.opus.outputTokens).toBe(9999 + 5)
      expect(r.modelUsage.opus.apiCalls).toBe(999 + 1)
      // and the session itself was started before the cutoff, so it is not added to totalSessions
      expect(r.totalSessions).toBe(15)
    })

    it('ledger messages on or before the cutoff day do not inflate dailyActivity', () => {
      const s = ledgerSession('span', local(2026, 3, 4, 12), local(2026, 3, 6, 12), {
        messages: [msg('m1', local(2026, 3, 4, 13), 3), msg('m2', local(2026, 3, 6, 9), 2)],
      })
      const r = computeStats(buildStats(), buildLedger([s]), null)!
      expect(r.dailyActivity.find((d) => d.date === '2026-03-04')).toMatchObject({ messageCount: 99, toolCallCount: 9 })
      expect(r.dailyActivity.find((d) => d.date === '2026-03-06')).toMatchObject({ messageCount: 1, toolCallCount: 2 })
    })

    it('post-cutoff requests are added to dailyModelUsage/dailyModelTokens', () => {
      const s = ledgerSession('s', local(2026, 3, 6, 8), local(2026, 3, 6, 12), {
        requests: [req('r', local(2026, 3, 6, 9), 70, 30)],
      })
      const r = computeStats(buildStats(), buildLedger([s]), null)!
      const day = r.dailyModelUsage?.find((d) => d.date === '2026-03-06')
      expect(day?.usageByModel.opus).toMatchObject({ inputTokens: 70, outputTokens: 30, apiCalls: 1 })
      expect(r.dailyModelTokens.find((d) => d.date === '2026-03-06')?.tokensByModel).toEqual({ opus: 100 })
    })
  })

  describe('no base (ledger only)', () => {
    it('builds everything from the ledger', () => {
      const s = ledgerSession('s', local(2026, 3, 1, 8), local(2026, 3, 1, 12), {
        requests: [req('a', local(2026, 3, 1, 9), 10, 5), req('b', local(2026, 3, 1, 10), 20, 15, { model: 'haiku' })],
        messages: [msg('m1', local(2026, 3, 1, 9), 1), msg('m2', local(2026, 3, 1, 10), 4)],
      })
      const r = computeStats(null, buildLedger([s]), null)!
      expect(r.modelUsage.opus).toMatchObject({ inputTokens: 10, outputTokens: 5, apiCalls: 1 })
      expect(r.modelUsage.haiku).toMatchObject({ inputTokens: 20, outputTokens: 15, apiCalls: 1 })
      expect(r.totalSessions).toBe(1)
      expect(r.dailyActivity).toEqual([
        { date: '2026-03-01', messageCount: 2, sessionCount: 1, toolCallCount: 5 },
      ])
      expect(r.dailyModelTokens).toEqual([{ date: '2026-03-01', tokensByModel: { opus: 15, haiku: 35 } }])
    })

    it('dailyModelUsage carries the full usage breakdown per model per day', () => {
      const s = ledgerSession('s', local(2026, 3, 1, 8), local(2026, 3, 1, 12), {
        requests: [
          req('a', local(2026, 3, 1, 9), 10, 5, {
            usage: {
              inputTokens: 10,
              outputTokens: 5,
              cacheReadInputTokens: 100,
              cacheCreationInputTokens: 40,
              cacheCreation5mInputTokens: 30,
              cacheCreation1hInputTokens: 10,
              webSearchRequests: 1,
              webFetchRequests: 0,
            },
          }),
          req('b', local(2026, 3, 1, 10), 1, 1),
        ],
      })
      const r = computeStats(null, buildLedger([s]), null)!
      expect(r.dailyModelUsage?.[0].usageByModel.opus).toMatchObject({
        inputTokens: 11,
        outputTokens: 6,
        cacheReadInputTokens: 100,
        cacheCreationInputTokens: 40,
        cacheCreation1hInputTokens: 10,
        apiCalls: 2,
      })
    })
  })

  describe('shared request ids across forked sessions', () => {
    it('counts shared main and subagent requests once in modelUsage and dailyModelUsage', () => {
      const shared = [
        req('main-1', local(2026, 3, 1, 10), 100, 10),
        req('sub-1', local(2026, 3, 1, 10, 1), 200, 20, { source: 'subagent', agentId: 'a1' }),
        req('sub-2', local(2026, 3, 1, 10, 2), 300, 30, { source: 'subagent', agentId: 'a1' }),
      ]
      const parent = ledgerSession('parent', local(2026, 3, 1, 9), local(2026, 3, 1, 11), { requests: shared })
      const fork = ledgerSession('fork', local(2026, 3, 1, 12), local(2026, 3, 1, 13), {
        requests: [...shared, req('own', local(2026, 3, 1, 12, 5), 1, 1)],
      })
      const r = computeStats(null, buildLedger([parent, fork]), null)!
      expect(r.modelUsage.opus).toMatchObject({ inputTokens: 601, outputTokens: 61, apiCalls: 4 })
      expect(r.dailyModelUsage?.[0].usageByModel.opus).toMatchObject({ inputTokens: 601, outputTokens: 61, apiCalls: 4 })
      expect(r.totalSessions).toBe(2)
    })
  })

  describe('local-day bucketing', () => {
    const s = ledgerSession('night', local(2026, 3, 10, 23, 0), local(2026, 3, 11, 1, 0), {
      requests: [
        req('late', local(2026, 3, 10, 23, 30), 100, 10),
        req('early', local(2026, 3, 11, 0, 30), 200, 20),
      ],
      messages: [msg('m1', local(2026, 3, 10, 23, 30), 1), msg('m2', local(2026, 3, 11, 0, 30), 2)],
    })
    const ledger = buildLedger([s])

    it('puts requests either side of local midnight on different days', () => {
      const r = computeStats(null, ledger, null)!
      const byDay = Object.fromEntries(r.dailyModelUsage!.map((d) => [d.date, d.usageByModel.opus]))
      expect(Object.keys(byDay).sort()).toEqual(['2026-03-10', '2026-03-11'])
      expect(byDay['2026-03-10']).toMatchObject({ inputTokens: 100, apiCalls: 1 })
      expect(byDay['2026-03-11']).toMatchObject({ inputTokens: 200, apiCalls: 1 })
    })

    it('splits dailyActivity by day; the spanning session is active on both', () => {
      const r = computeStats(null, ledger, null)!
      expect(r.dailyActivity).toEqual([
        { date: '2026-03-10', messageCount: 1, sessionCount: 1, toolCallCount: 1 },
        { date: '2026-03-11', messageCount: 1, sessionCount: 1, toolCallCount: 2 },
      ])
    })

    it('a custom one-day range for the second day includes only the 00:30 request', () => {
      const day2 = resolveTimeRange({ from: '2026-03-11', to: '2026-03-11' })!
      const r = computeStats(null, ledger, day2)!
      expect(r.dailyModelUsage?.map((d) => d.date)).toEqual(['2026-03-11'])
      expect(r.modelUsage.opus).toMatchObject({ inputTokens: 200, outputTokens: 20, apiCalls: 1 })
      expect(r.dailyActivity.map((d) => d.date)).toEqual(['2026-03-11'])
      expect(r.totalSessions).toBe(1) // session overlaps the range
    })
  })

  describe('rolling 24h', () => {
    const now = new Date(2026, 2, 15, 12, 0)
    const s = ledgerSession('s', local(2026, 3, 14, 0), local(2026, 3, 15, 11), {
      requests: [
        req('thirty-h-ago', new Date(now.getTime() - 30 * 3_600_000).toISOString(), 1000, 100),
        req('two-h-ago', new Date(now.getTime() - 2 * 3_600_000).toISOString(), 7, 3),
      ],
      messages: [
        msg('old', new Date(now.getTime() - 30 * 3_600_000).toISOString(), 9),
        msg('new', new Date(now.getTime() - 2 * 3_600_000).toISOString(), 1),
      ],
    })

    it('excludes a request 30h ago (yesterday local) and includes one 2h ago', () => {
      const r24 = resolveTimeRange({ range: '24h' }, now)!
      const r = computeStats(null, buildLedger([s]), r24)!
      expect(r.modelUsage.opus).toMatchObject({ inputTokens: 7, outputTokens: 3, apiCalls: 1 })
      expect(r.dailyModelUsage?.map((d) => d.date)).toEqual(['2026-03-15'])
      expect(r.dailyActivity.find((d) => d.date === '2026-03-14')).toBeUndefined()
      expect(r.dailyActivity.find((d) => d.date === '2026-03-15')).toMatchObject({ messageCount: 1, toolCallCount: 1 })
    })

    it('applies the ms bound to ledger items when a base is present', () => {
      const base = buildStats()
      base.lastComputedDate = '2026-03-01'
      const r24 = resolveTimeRange({ range: '24h' }, now)!
      const r = computeStats(base, buildLedger([s]), r24)!
      expect(r.modelUsage.opus).toMatchObject({ inputTokens: 7, apiCalls: 1 })
    })
  })

  describe('range edge: ledger items outside range are dropped', () => {
    it('ignores requests/messages outside startMs..endMs on in-range days', () => {
      const s = ledgerSession('s', local(2026, 3, 8), local(2026, 3, 9), {
        requests: [req('a', local(2026, 3, 8, 9), 1, 1), req('b', local(2026, 3, 8, 15), 2, 2)],
      })
      const r = {
        startMs: new Date(2026, 2, 8, 12).getTime(),
        endMs: new Date(2026, 2, 8, 18).getTime(),
        startDay: '2026-03-08',
        endDay: '2026-03-08',
      }
      const out = computeStats(null, buildLedger([s]), r)!
      expect(out.modelUsage.opus).toMatchObject({ inputTokens: 2, outputTokens: 2, apiCalls: 1 })
    })
  })
})
