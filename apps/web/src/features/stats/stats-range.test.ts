import { describe, it, expect } from 'vitest'
import type { SessionSummary, StatsCache } from '@/lib/parsers/types'
import type { ResolvedTimeRange } from '@/lib/filters/time-range'
import { filterStatsByRange } from './stats-range'

// D1: stats-cache only. D2, D3: also in dailyModelUsage. D4: outside range.
const range: ResolvedTimeRange = {
  startMs: new Date(2026, 2, 1).getTime(),
  endMs: new Date(2026, 2, 4).getTime() - 1,
  startDay: '2026-03-01',
  endDay: '2026-03-03',
}

function usage(input: number, output: number, apiCalls?: number) {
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
      { date: '2026-03-02', usageByModel: { opus: usage(100, 10, 2) } },
      { date: '2026-03-03', usageByModel: { opus: usage(200, 20, 3) } },
      { date: '2026-03-04', usageByModel: { opus: usage(9000, 999, 50) } },
    ],
    modelUsage: { opus: usage(99999, 9999, 999), 'old-model': usage(700, 0) },
    totalSessions: 15,
    totalMessages: 159,
    longestSession: { sessionId: 'all-time', duration: 1e9, messageCount: 1, timestamp: '2025-01-01' },
    hourCounts: { '3': 50 },
    totalSpeculationTimeSavedMs: 1234,
  }
}

function session(overrides: Partial<SessionSummary>): SessionSummary {
  return {
    sessionId: 's',
    projectPath: '/p',
    projectName: 'p',
    branch: 'main',
    cwd: '/p',
    startedAt: new Date(2026, 2, 2, 14).toISOString(),
    lastActiveAt: new Date(2026, 2, 2, 15).toISOString(),
    durationMs: 1000,
    messageCount: 5,
    userMessageCount: 2,
    assistantMessageCount: 3,
    isActive: false,
    toolCallCount: 0,
    model: 'opus',
    version: '1',
    fileSizeBytes: 1,
    isInteractive: true,
    ...overrides,
  }
}

describe('filterStatsByRange', () => {
  it('limits day-bucketed arrays to in-range dates', () => {
    const r = filterStatsByRange(buildStats(), range, [])
    const days = ['2026-03-01', '2026-03-02', '2026-03-03']
    expect(r.dailyActivity.map((d) => d.date)).toEqual(days)
    expect(r.dailyModelTokens.map((d) => d.date)).toEqual(days)
    expect(r.dailyModelUsage?.map((d) => d.date)).toEqual(['2026-03-02', '2026-03-03'])
  })

  it('sums totalSessions and totalMessages over in-range dailyActivity', () => {
    const r = filterStatsByRange(buildStats(), range, [])
    expect(r.totalSessions).toBe(6)
    expect(r.totalMessages).toBe(60)
  })

  it('rebuilds modelUsage from in-range dailyModelUsage only', () => {
    const r = filterStatsByRange(buildStats(), range, [])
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
    const r = filterStatsByRange(buildStats(), range, [])
    expect(r.rangeCoverage).toEqual({
      activeDays: 3,
      daysWithModelBreakdown: 2,
      tokensWithoutBreakdown: 1000,
    })
  })

  it('returns empty modelUsage when there is no dailyModelUsage', () => {
    const stats = buildStats()
    delete stats.dailyModelUsage
    const r = filterStatsByRange(stats, range, [])
    expect(r.modelUsage).toEqual({})
    expect(r.rangeCoverage?.daysWithModelBreakdown).toBe(0)
  })

  it('apiCalls is undefined when one contributing day lacks it', () => {
    const stats = buildStats()
    stats.dailyModelUsage![1].usageByModel.opus = usage(200, 20)
    const r = filterStatsByRange(stats, range, [])
    expect(r.modelUsage.opus.apiCalls).toBeUndefined()
    expect(r.modelUsage.opus.inputTokens).toBe(300)
  })

  it('builds hourCounts only from in-range sessions', () => {
    const sessions = [
      session({ sessionId: 'in' }),
      session({
        sessionId: 'out',
        startedAt: new Date(2026, 1, 1, 9).toISOString(),
        lastActiveAt: new Date(2026, 1, 1, 10).toISOString(),
      }),
    ]
    const r = filterStatsByRange(buildStats(), range, sessions)
    expect(r.hourCounts).toEqual({ '14': 1 })
  })

  it('picks longestSession from in-range sessions', () => {
    const sessions = [
      session({ sessionId: 'short', durationMs: 100 }),
      session({ sessionId: 'long', durationMs: 5000, messageCount: 42 }),
      session({
        sessionId: 'out',
        durationMs: 1e8,
        startedAt: new Date(2026, 1, 1).toISOString(),
        lastActiveAt: new Date(2026, 1, 1, 1).toISOString(),
      }),
    ]
    const r = filterStatsByRange(buildStats(), range, sessions)
    expect(r.longestSession).toEqual({
      sessionId: 'long',
      duration: 5000,
      messageCount: 42,
      timestamp: sessions[1].lastActiveAt,
    })
  })

  it('uses a zero longestSession placeholder with no sessions', () => {
    const r = filterStatsByRange(buildStats(), range, [])
    expect(r.longestSession).toEqual({ sessionId: '', duration: 0, messageCount: 0, timestamp: '' })
  })

  it('omits totalSpeculationTimeSavedMs, keeps metadata, and does not mutate input', () => {
    const stats = buildStats()
    const clone = structuredClone(stats)
    const r = filterStatsByRange(stats, range, [session({})])
    expect('totalSpeculationTimeSavedMs' in r).toBe(false)
    expect(r.version).toBe(2)
    expect(r.lastComputedDate).toBe('2026-03-05')
    expect(r.firstSessionDate).toBe(stats.firstSessionDate)
    expect(stats).toEqual(clone)
  })
})
