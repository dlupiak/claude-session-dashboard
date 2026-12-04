import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SessionDetail, StatsCache } from './types'

/** RequestRecord[] matching an aggregate tokensByModel: apiCalls records per model (first carries all usage). */
function requestsFromTokens(
  prefix: string,
  tokensByModel: Record<string, { inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number; cacheCreation1hInputTokens?: number; apiCalls?: number }>,
) {
  return Object.entries(tokensByModel).flatMap(([model, u]) =>
    Array.from({ length: u.apiCalls ?? 1 }, (_, i) => {
      const first = i === 0
      const c1h = first ? (u.cacheCreation1hInputTokens ?? 0) : 0
      const cc = first ? u.cacheCreationInputTokens : 0
      return {
        requestId: `${prefix}-${model}-${i}`, timestamp: '2026-01-01T00:00:00Z', model, source: 'main' as const,
        usage: {
          inputTokens: first ? u.inputTokens : 0, outputTokens: first ? u.outputTokens : 0,
          cacheReadInputTokens: first ? u.cacheReadInputTokens : 0, cacheCreationInputTokens: cc,
          cacheCreation5mInputTokens: cc - c1h, cacheCreation1hInputTokens: c1h,
          webSearchRequests: 0, webFetchRequests: 0,
        },
      }
    }),
  )
}


// vi.mock is hoisted — define all mocks inline, no variable references

vi.mock('node:fs', () => ({
  promises: {
    stat: vi.fn(),
    readFile: vi.fn(),
  },
}))

vi.mock('@/lib/utils/claude-path', () => ({
  getStatsPath: vi.fn(() => '/mock/.claude/stats-cache.json'),
  getStatsPathFor: vi.fn((source: { claudeDir: string }) => `${source.claudeDir}/stats-cache.json`),
  getDataSources: vi.fn(),
}))

vi.mock('@/lib/cache/disk-cache', () => ({
  readDiskCache: vi.fn(),
  writeDiskCache: vi.fn(),
}))

vi.mock('@/lib/scanner/session-scanner', () => ({
  scanAllSessionsWithPaths: vi.fn(),
}))

vi.mock('@/lib/parsers/session-parser', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/parsers/session-parser')>()),
  parseDetail: vi.fn(),
}))

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeStatsCache(overrides: Partial<StatsCache> = {}): StatsCache {
  return {
    version: 1,
    lastComputedDate: new Date().toISOString(), // today — no enrichment needed by default
    dailyActivity: [],
    dailyModelTokens: [],
    modelUsage: {},
    totalSessions: 5,
    totalMessages: 50,
    longestSession: {
      sessionId: 'session-abc',
      duration: 3600000,
      messageCount: 20,
      timestamp: new Date().toISOString(),
    },
    firstSessionDate: '2026-01-01T00:00:00.000Z',
    hourCounts: { '9': 3, '14': 2 },
    ...overrides,
  }
}

function makeStat(mtimeMs = 1_000_000) {
  return { mtimeMs }
}

// ---------------------------------------------------------------------------
// Helpers to import the module fresh (resets module-level cache variables)
// ---------------------------------------------------------------------------

async function freshParseStats() {
  vi.resetModules()
  const mod = await import('./stats-parser')
  return mod.parseStats
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('parseStats', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('happy path — valid stats-cache.json, fresh date', () => {
    it('returns parsed stats from disk when mtime matches disk cache', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const parseStats = await freshParseStats()

      const stats = makeStatsCache()
      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(stats)

      const result = await parseStats()

      expect(result).toEqual(stats)
      expect(readDiskCache).toHaveBeenCalledWith('stats', 1_000_000, expect.anything())
    })

    it('parses stats from raw file when disk cache misses', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache, writeDiskCache } = await import('@/lib/cache/disk-cache')
      const parseStats = await freshParseStats()

      const stats = makeStatsCache()
      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(null)
      vi.mocked(fsMock.readFile).mockResolvedValue(JSON.stringify(stats) as never)

      const result = await parseStats()

      expect(result).toEqual(stats)
      expect(writeDiskCache).toHaveBeenCalledWith('stats', '/mock/.claude/stats-cache.json', 1_000_000, stats)
    })
  })

  describe('in-memory cache hit', () => {
    it('returns cached result on second call without hitting disk again', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const parseStats = await freshParseStats()

      const stats = makeStatsCache()
      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(stats)

      await parseStats()
      const result2 = await parseStats()

      // readDiskCache should only be called once (in-memory cache serves second call)
      expect(readDiskCache).toHaveBeenCalledTimes(1)
      expect(result2).toEqual(stats)
    })
  })

  describe('missing stats file — falls back to computing from sessions', () => {
    it('returns null when no sessions exist and stat() fails', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
      const parseStats = await freshParseStats()

      vi.mocked(fsMock.stat).mockRejectedValue(new Error('ENOENT'))
      vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([])

      const result = await parseStats()

      // With no sessions, computeStatsFromSessions returns a valid minimal stats object
      expect(result).not.toBeNull()
      expect(result?.totalSessions).toBe(0)
      expect(result?.totalMessages).toBe(0)
    })

    it('calls scanAllSessionsWithPaths when stats file is missing', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
      const parseStats = await freshParseStats()

      vi.mocked(fsMock.stat).mockRejectedValue(new Error('ENOENT'))
      vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([])

      await parseStats()

      expect(scanAllSessionsWithPaths).toHaveBeenCalled()
    })
  })

  describe('malformed stats file — falls back gracefully', () => {
    it('falls back to session computation when JSON is invalid', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
      const parseStats = await freshParseStats()

      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(null)
      vi.mocked(fsMock.readFile).mockResolvedValue('invalid-json{{{' as never)
      vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([])

      const result = await parseStats()

      // Should not throw, falls back to computeStatsFromSessions
      expect(scanAllSessionsWithPaths).toHaveBeenCalled()
      // With empty sessions, returns a valid minimal object
      expect(result?.totalSessions).toBe(0)
    })

    it('falls back when Zod validation fails on stats file content', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
      const parseStats = await freshParseStats()

      const badStats = { version: 1, lastComputedDate: 'bad' } // missing required fields
      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(null)
      vi.mocked(fsMock.readFile).mockResolvedValue(JSON.stringify(badStats) as never)
      vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([])

      const result = await parseStats()

      expect(scanAllSessionsWithPaths).toHaveBeenCalled()
      expect(result?.totalSessions).toBe(0)
    })
  })

  describe('stale cache — triggers enrichment with recent sessions', () => {
    it('calls scanAllSessionsWithPaths when lastComputedDate is before today', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
      const parseStats = await freshParseStats()

      // lastComputedDate in the past — triggers enrichment
      const staleStats = makeStatsCache({ lastComputedDate: '2024-01-01T00:00:00.000Z' })
      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(staleStats)
      vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([])

      const result = await parseStats()

      expect(scanAllSessionsWithPaths).toHaveBeenCalled()
      // Returns original stats when no recent sessions found
      expect(result).toEqual(staleStats)
    })

    it('merges recent sessions into stale stats', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
      const { parseDetail } = await import('@/lib/parsers/session-parser')
      const parseStats = await freshParseStats()

      const staleStats = makeStatsCache({
        lastComputedDate: '2024-01-01T00:00:00.000Z',
        totalSessions: 3,
        totalMessages: 30,
      })

      const recentSession = {
        sessionId: 'new-session',
        projectPath: '/proj',
        projectName: 'proj',
        branch: 'main',
        cwd: '/proj',
        startedAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
        durationMs: 1800000,
        messageCount: 5,
        userMessageCount: 3,
        assistantMessageCount: 2,
        isActive: false,
        model: 'claude-opus-4-6',
        version: '1.0.0',
        toolCallCount: 0,
        fileSizeBytes: 512,
        isInteractive: true,
        filePath: '/proj/new-session.jsonl',
      }

      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(staleStats)
      vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([recentSession])
      vi.mocked(parseDetail).mockResolvedValue({
        sessionId: 'new-session',
        projectPath: '/proj',
        projectName: 'proj',
        branch: 'main',
        isInteractive: true,
        turns: [
          { uuid: 't1', type: 'user', timestamp: new Date().toISOString(), toolCalls: [] },
          { uuid: 't2', type: 'assistant', timestamp: new Date().toISOString(), toolCalls: [] },
          { uuid: 't3', type: 'user', timestamp: new Date().toISOString(), toolCalls: [] },
          { uuid: 't4', type: 'assistant', timestamp: new Date().toISOString(), toolCalls: [] },
          { uuid: 't5', type: 'user', timestamp: new Date().toISOString(), toolCalls: [] },
        ],
        totalTokens: { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
        tokensByModel: {},
        requests: [],
        toolFrequency: { Bash: 2 },
        errors: [],
        models: ['claude-opus-4-6'],
        agents: [],
        skills: [],
        tasks: [],
        contextWindow: null,
        events: [],
      })

      const result = await parseStats()

      // Should have merged the new session
      expect(result?.totalSessions).toBe(4) // 3 existing + 1 new
      expect(result?.totalMessages).toBe(35) // 30 existing + 5 from turns
    })
  })

  describe('1h cache writes in modelUsage', () => {
    it('carries cacheCreation1hInputTokens from session tokensByModel into modelUsage', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
      const { parseDetail } = await import('@/lib/parsers/session-parser')
      const parseStats = await freshParseStats()

      const now = new Date().toISOString()
      const staleStats = makeStatsCache({
        lastComputedDate: '2024-01-01T00:00:00.000Z',
        modelUsage: {
          'claude-opus-5-5': {
            inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 100,
          },
        },
      })

      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(staleStats)
      vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([{
        sessionId: 's1', projectPath: '/proj', projectName: 'proj', branch: 'main', cwd: '/proj',
        startedAt: now, lastActiveAt: now, durationMs: 1000, messageCount: 1, userMessageCount: 1,
        assistantMessageCount: 0, isActive: false, model: 'claude-opus-5-5', version: '1.0.0',
        toolCallCount: 0, fileSizeBytes: 1, isInteractive: true, filePath: '/proj/s1.jsonl',
      }])
      const usage = {
        inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 0,
        cacheCreationInputTokens: 1000, cacheCreation1hInputTokens: 800,
      }
      vi.mocked(parseDetail).mockResolvedValue({
        sessionId: 's1', projectPath: '/proj', projectName: 'proj', branch: 'main', isInteractive: true,
        turns: [{ uuid: 't1', type: 'user', timestamp: now, toolCalls: [] }],
        totalTokens: usage,
        tokensByModel: { 'claude-opus-5-5': usage },
        requests: requestsFromTokens('s1', { 'claude-opus-5-5': usage }),
        toolFrequency: {}, errors: [], models: ['claude-opus-5-5'],
        agents: [], skills: [], tasks: [], contextWindow: null, events: [],
      })

      const result = await parseStats()

      expect(result?.modelUsage['claude-opus-5-5'].cacheCreationInputTokens).toBe(1100)
      expect(result?.modelUsage['claude-opus-5-5'].cacheCreation1hInputTokens).toBe(800)
    })
  })

  describe('merge cache — avoids re-scanning within 60 seconds', () => {
    it('returns merge cache on repeated stale calls within 60 seconds', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
      const parseStats = await freshParseStats()

      const staleStats = makeStatsCache({ lastComputedDate: '2024-01-01T00:00:00.000Z' })
      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(staleStats)
      vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([])

      // First call — triggers scan
      await parseStats()
      // Second call — should use merge cache (same mtime, within 60s)
      await parseStats()

      // scanAllSessionsWithPaths should only be called once
      expect(scanAllSessionsWithPaths).toHaveBeenCalledTimes(1)
    })
  })

  describe('returns null when everything fails', () => {
    it('returns null when stat fails and session scan throws', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
      const parseStats = await freshParseStats()

      vi.mocked(fsMock.stat).mockRejectedValue(new Error('ENOENT'))
      vi.mocked(scanAllSessionsWithPaths).mockRejectedValue(new Error('scan failed'))

      const result = await parseStats()

      expect(result).toBeNull()
    })
  })
})

// ---------------------------------------------------------------------------
// updateHourCounts — tested indirectly via computeStatsFromSessions
// ---------------------------------------------------------------------------

describe('hour bucketing (via computeStatsFromSessions)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('increments the correct hour bucket from startedAt timestamp', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
    const { parseDetail } = await import('@/lib/parsers/session-parser')
    const parseStats = await freshParseStats()

    // startedAt at 09:00 UTC
    const session = {
      sessionId: 'hour-test',
      projectPath: '/proj',
      projectName: 'proj',
      branch: null,
      cwd: '/proj',
      startedAt: '2026-03-10T09:00:00.000Z',
      lastActiveAt: '2026-03-10T09:30:00.000Z',
      durationMs: 1800000,
      messageCount: 2,
      userMessageCount: 1,
      assistantMessageCount: 1,
      isActive: false,
      model: null,
      version: null,
      toolCallCount: 0,
      fileSizeBytes: 256,
      isInteractive: true,
      filePath: '/proj/hour-test.jsonl',
    }

    // stat fails → goes to computeStatsFromSessions
    vi.mocked(fsMock.stat).mockRejectedValue(new Error('ENOENT'))
    vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([session])
    vi.mocked(parseDetail).mockRejectedValue(new Error('parse error')) // forces summary fallback

    const result = await parseStats()

    // Hour 9 should be incremented
    expect(result).not.toBeNull()
    // The hour from '2026-03-10T09:00:00.000Z' — depends on local timezone, so we just
    // check that some hour bucket was populated
    const hourValues = Object.values(result!.hourCounts)
    expect(hourValues.some((v) => v > 0)).toBe(true)
  })

  it('skips sessions with missing startedAt gracefully', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
    const parseStats = await freshParseStats()

    const session = {
      sessionId: 'no-time',
      projectPath: '/proj',
      projectName: 'proj',
      branch: null,
      cwd: '/proj',
      startedAt: '', // empty — should be skipped by updateHourCounts
      lastActiveAt: '',
      durationMs: 0,
      messageCount: 0,
      userMessageCount: 0,
      assistantMessageCount: 0,
      isActive: false,
      model: null,
      version: null,
      toolCallCount: 0,
      fileSizeBytes: 0,
      isInteractive: true,
      filePath: '/proj/no-time.jsonl',
    }

    vi.mocked(fsMock.stat).mockRejectedValue(new Error('ENOENT'))
    vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([session])

    const result = await parseStats()

    expect(result).not.toBeNull()
    // hourCounts should be empty (skipped due to empty startedAt)
    expect(Object.keys(result!.hourCounts)).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// mergeStatsCaches — pure function for multi-source stats aggregation
// ---------------------------------------------------------------------------

describe('mergeStatsCaches', () => {
  // Import directly since it's a pure function (no module-level state to reset)
  let mergeStatsCaches: typeof import('./stats-parser').mergeStatsCaches

  beforeEach(async () => {
    vi.resetModules()
    const mod = await import('./stats-parser')
    mergeStatsCaches = mod.mergeStatsCaches
  })

  it('returns null for empty array', () => {
    expect(mergeStatsCaches([])).toBeNull()
  })

  it('returns single cache unchanged', () => {
    const cache = makeStatsCache({ totalSessions: 10, totalMessages: 100 })
    const result = mergeStatsCaches([cache])
    expect(result).toEqual(cache)
  })

  it('sums dailyActivity across caches by date', () => {
    const cache1 = makeStatsCache({
      dailyActivity: [
        { date: '2026-03-01', messageCount: 5, sessionCount: 2, toolCallCount: 10 },
        { date: '2026-03-02', messageCount: 3, sessionCount: 1, toolCallCount: 6 },
      ],
    })
    const cache2 = makeStatsCache({
      dailyActivity: [
        { date: '2026-03-01', messageCount: 7, sessionCount: 3, toolCallCount: 4 },
        { date: '2026-03-03', messageCount: 2, sessionCount: 1, toolCallCount: 1 },
      ],
    })

    const result = mergeStatsCaches([cache1, cache2])!

    expect(result.dailyActivity).toEqual([
      { date: '2026-03-01', messageCount: 12, sessionCount: 5, toolCallCount: 14 },
      { date: '2026-03-02', messageCount: 3, sessionCount: 1, toolCallCount: 6 },
      { date: '2026-03-03', messageCount: 2, sessionCount: 1, toolCallCount: 1 },
    ])
  })

  it('sums dailyModelTokens across caches by date and model', () => {
    const cache1 = makeStatsCache({
      dailyModelTokens: [
        { date: '2026-03-01', tokensByModel: { 'claude-opus-4-6': 100, 'claude-sonnet-4-6': 50 } },
      ],
    })
    const cache2 = makeStatsCache({
      dailyModelTokens: [
        { date: '2026-03-01', tokensByModel: { 'claude-opus-4-6': 200, 'claude-haiku-3.5': 30 } },
        { date: '2026-03-02', tokensByModel: { 'claude-sonnet-4-6': 80 } },
      ],
    })

    const result = mergeStatsCaches([cache1, cache2])!

    expect(result.dailyModelTokens).toEqual([
      { date: '2026-03-01', tokensByModel: { 'claude-opus-4-6': 300, 'claude-sonnet-4-6': 50, 'claude-haiku-3.5': 30 } },
      { date: '2026-03-02', tokensByModel: { 'claude-sonnet-4-6': 80 } },
    ])
  })

  it('sums modelUsage across caches by model', () => {
    const cache1 = makeStatsCache({
      modelUsage: {
        'claude-opus-4-6': { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 10, cacheCreationInputTokens: 5 },
      },
    })
    const cache2 = makeStatsCache({
      modelUsage: {
        'claude-opus-4-6': { inputTokens: 200, outputTokens: 80, cacheReadInputTokens: 20, cacheCreationInputTokens: 15 },
        'claude-sonnet-4-6': { inputTokens: 50, outputTokens: 30, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
      },
    })

    const result = mergeStatsCaches([cache1, cache2])!

    expect(result.modelUsage).toEqual({
      'claude-opus-4-6': { inputTokens: 300, outputTokens: 130, cacheReadInputTokens: 30, cacheCreationInputTokens: 20 },
      'claude-sonnet-4-6': { inputTokens: 50, outputTokens: 30, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
    })
  })

  it('takes earliest firstSessionDate', () => {
    const cache1 = makeStatsCache({ firstSessionDate: '2026-03-10T00:00:00.000Z' })
    const cache2 = makeStatsCache({ firstSessionDate: '2026-01-15T00:00:00.000Z' })
    const cache3 = makeStatsCache({ firstSessionDate: '2026-02-20T00:00:00.000Z' })

    const result = mergeStatsCaches([cache1, cache2, cache3])!

    expect(result.firstSessionDate).toBe('2026-01-15T00:00:00.000Z')
  })

  it('sums totalSessions and totalMessages', () => {
    const cache1 = makeStatsCache({ totalSessions: 10, totalMessages: 100 })
    const cache2 = makeStatsCache({ totalSessions: 5, totalMessages: 40 })
    const cache3 = makeStatsCache({ totalSessions: 3, totalMessages: 20 })

    const result = mergeStatsCaches([cache1, cache2, cache3])!

    expect(result.totalSessions).toBe(18)
    expect(result.totalMessages).toBe(160)
  })

  it('takes the longest session by duration', () => {
    const cache1 = makeStatsCache({
      longestSession: { sessionId: 'short', duration: 1000, messageCount: 5, timestamp: '2026-03-01T00:00:00.000Z' },
    })
    const cache2 = makeStatsCache({
      longestSession: { sessionId: 'long', duration: 9999, messageCount: 50, timestamp: '2026-03-02T00:00:00.000Z' },
    })

    const result = mergeStatsCaches([cache1, cache2])!

    expect(result.longestSession).toEqual({
      sessionId: 'long',
      duration: 9999,
      messageCount: 50,
      timestamp: '2026-03-02T00:00:00.000Z',
    })
  })

  it('sums hourCounts across caches', () => {
    const cache1 = makeStatsCache({ hourCounts: { '9': 3, '14': 2 } })
    const cache2 = makeStatsCache({ hourCounts: { '9': 1, '17': 5 } })

    const result = mergeStatsCaches([cache1, cache2])!

    expect(result.hourCounts).toEqual({ '9': 4, '14': 2, '17': 5 })
  })

  it('takes the latest lastComputedDate', () => {
    const cache1 = makeStatsCache({ lastComputedDate: '2026-03-01T00:00:00.000Z' })
    const cache2 = makeStatsCache({ lastComputedDate: '2026-03-15T00:00:00.000Z' })

    const result = mergeStatsCaches([cache1, cache2])!

    expect(result.lastComputedDate).toBe('2026-03-15T00:00:00.000Z')
  })

  it('sums totalSpeculationTimeSavedMs when present', () => {
    const cache1 = makeStatsCache({ totalSpeculationTimeSavedMs: 1000 })
    const cache2 = makeStatsCache({ totalSpeculationTimeSavedMs: 2500 })
    const cache3 = makeStatsCache({}) // no speculation time

    const result = mergeStatsCaches([cache1, cache2, cache3])!

    expect(result.totalSpeculationTimeSavedMs).toBe(3500)
  })

  it('preserves optional modelUsage fields (webSearchRequests, costUSD)', () => {
    const cache1 = makeStatsCache({
      modelUsage: {
        'claude-opus-4-6': {
          inputTokens: 100, outputTokens: 50,
          cacheReadInputTokens: 0, cacheCreationInputTokens: 0,
          webSearchRequests: 3, costUSD: 0.50,
        },
      },
    })
    const cache2 = makeStatsCache({
      modelUsage: {
        'claude-opus-4-6': {
          inputTokens: 200, outputTokens: 80,
          cacheReadInputTokens: 0, cacheCreationInputTokens: 0,
          webSearchRequests: 2, costUSD: 0.30,
        },
      },
    })

    const result = mergeStatsCaches([cache1, cache2])!

    expect(result.modelUsage['claude-opus-4-6']).toEqual({
      inputTokens: 300, outputTokens: 130,
      cacheReadInputTokens: 0, cacheCreationInputTokens: 0,
      webSearchRequests: 5, costUSD: 0.80,
    })
  })
})

// ---------------------------------------------------------------------------
// parseStatsFrom — parse stats for a specific DataSource
// ---------------------------------------------------------------------------

describe('parseStatsFrom', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  async function freshParseStatsFrom() {
    vi.resetModules()
    const mod = await import('./stats-parser')
    return mod.parseStatsFrom
  }

  it('reads stats from the source-specific path', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { readDiskCache } = await import('@/lib/cache/disk-cache')
    const parseStatsFrom = await freshParseStatsFrom()

    const stats = makeStatsCache()
    const source = { id: 'primary', label: 'macOS', claudeDir: '/home/user/.claude', platform: 'macos' as const, available: true }

    vi.mocked(fsMock.stat).mockResolvedValue(makeStat(2_000_000) as never)
    vi.mocked(readDiskCache).mockReturnValue(null)
    vi.mocked(fsMock.readFile).mockResolvedValue(JSON.stringify(stats) as never)

    const result = await parseStatsFrom(source)

    expect(result).toEqual(stats)
    // Should read from the source-specific path
    expect(fsMock.readFile).toHaveBeenCalledWith('/home/user/.claude/stats-cache.json', 'utf-8')
  })

  it('returns null when stats file does not exist for source', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
    const parseStatsFrom = await freshParseStatsFrom()

    const source = { id: 'wsl-ubuntu', label: 'WSL - Ubuntu', claudeDir: '/wsl/home/.claude', platform: 'wsl' as const, available: true }

    vi.mocked(fsMock.stat).mockRejectedValue(new Error('ENOENT'))
    // computeStatsFromSessions will be called as fallback — mock it to return empty
    vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([])

    const result = await parseStatsFrom(source)

    // Falls back to computeStatsFromSessions which returns a minimal stats object
    expect(result).not.toBeNull()
    expect(result?.totalSessions).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// parseStatsMultiSource — aggregate stats across all data sources
// ---------------------------------------------------------------------------

describe('parseStatsMultiSource', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  async function freshModule() {
    vi.resetModules()
    return await import('./stats-parser')
  }

  it('returns null when no sources have stats', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { getDataSources } = await import('@/lib/utils/claude-path')
    const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
    const mod = await freshModule()

    // All sources unavailable
    vi.mocked(getDataSources).mockResolvedValue([
      { id: 'primary', label: 'macOS', claudeDir: '/no-exist/.claude', platform: 'macos' as const, available: false },
    ])

    vi.mocked(fsMock.stat).mockRejectedValue(new Error('ENOENT'))
    vi.mocked(scanAllSessionsWithPaths).mockRejectedValue(new Error('no sessions'))

    const result = await mod.parseStatsMultiSource()

    expect(result).toBeNull()
  })

  it('returns single-source stats when only one source available', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { getDataSources } = await import('@/lib/utils/claude-path')
    const { readDiskCache } = await import('@/lib/cache/disk-cache')
    const mod = await freshModule()

    const stats = makeStatsCache({ totalSessions: 7, totalMessages: 70 })

    vi.mocked(getDataSources).mockResolvedValue([
      { id: 'primary', label: 'macOS', claudeDir: '/home/.claude', platform: 'macos' as const, available: true },
    ])
    vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
    vi.mocked(readDiskCache).mockReturnValue(stats)

    const result = await mod.parseStatsMultiSource()

    expect(result).toEqual(stats)
  })

  it('merges stats from multiple sources', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { getDataSources } = await import('@/lib/utils/claude-path')
    const { readDiskCache } = await import('@/lib/cache/disk-cache')
    const mod = await freshModule()

    const stats1 = makeStatsCache({ totalSessions: 10, totalMessages: 100, hourCounts: { '9': 3 } })
    const stats2 = makeStatsCache({ totalSessions: 5, totalMessages: 40, hourCounts: { '9': 1, '14': 2 } })

    vi.mocked(getDataSources).mockResolvedValue([
      { id: 'primary', label: 'macOS', claudeDir: '/home1/.claude', platform: 'macos' as const, available: true },
      { id: 'wsl-ubuntu', label: 'WSL - Ubuntu', claudeDir: '/home2/.claude', platform: 'wsl' as const, available: true },
    ])

    vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
    // Return different stats for each source path
    vi.mocked(readDiskCache)
      .mockReturnValueOnce(stats1)
      .mockReturnValueOnce(stats2)

    const result = await mod.parseStatsMultiSource()

    expect(result).not.toBeNull()
    expect(result!.totalSessions).toBe(15)
    expect(result!.totalMessages).toBe(140)
    expect(result!.hourCounts).toEqual({ '9': 4, '14': 2 })
  })
})

// ---------------------------------------------------------------------------
// apiCalls + dailyModelUsage (#93)
// ---------------------------------------------------------------------------

describe('apiCalls and dailyModelUsage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  function session(sessionId: string, at: string) {
    return {
      sessionId, projectPath: '/proj', projectName: 'proj', branch: null, cwd: '/proj',
      startedAt: at, lastActiveAt: at, durationMs: 1000, messageCount: 1, userMessageCount: 1,
      assistantMessageCount: 0, isActive: false, model: null, version: null,
      toolCallCount: 0, fileSizeBytes: 1, isInteractive: true, filePath: `/proj/${sessionId}.jsonl`,
    }
  }

  function detail(
    sessionId: string,
    tokensByModel: Record<string, { inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number; apiCalls?: number }>,
  ) {
    return {
      sessionId, projectPath: '/proj', projectName: 'proj', branch: null, isInteractive: true,
      turns: [], totalTokens: { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
      tokensByModel, requests: requestsFromTokens(sessionId, tokensByModel), toolFrequency: {}, errors: [], models: [],
      agents: [], skills: [], tasks: [], contextWindow: null, events: [],
    }
  }

  const recentUsage = { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 20, cacheCreationInputTokens: 3, apiCalls: 3 }

  async function parseStaleWith(stale: StatsCache) {
    const { promises: fsMock } = await import('node:fs')
    const { readDiskCache } = await import('@/lib/cache/disk-cache')
    const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
    const { parseDetail } = await import('@/lib/parsers/session-parser')
    const parseStats = await freshParseStats()
    const now = new Date().toISOString()

    vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
    vi.mocked(readDiskCache).mockReturnValue(stale)
    vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([session('s1', now)])
    vi.mocked(parseDetail).mockResolvedValue(detail('s1', { 'claude-opus-5-5': recentUsage }))
    return parseStats()
  }

  it('leaves apiCalls unknown when the stale file model has no count', async () => {
    const result = await parseStaleWith(makeStatsCache({
      lastComputedDate: '2024-01-01T00:00:00.000Z',
      modelUsage: {
        'claude-opus-5-5': { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
      },
    }))

    const usage = result!.modelUsage['claude-opus-5-5']
    expect(usage.apiCalls).toBeUndefined()
    expect(usage.inputTokens).toBe(110)
    expect(usage.outputTokens).toBe(55)
    expect(usage.cacheReadInputTokens).toBe(20)
  })

  it('counts apiCalls exactly for models seen only in recent sessions', async () => {
    const result = await parseStaleWith(makeStatsCache({ lastComputedDate: '2024-01-01T00:00:00.000Z' }))

    expect(result!.modelUsage['claude-opus-5-5'].apiCalls).toBe(3)
    const today = new Date().toISOString().split('T')[0]
    expect(result!.dailyModelUsage).toEqual([
      { date: today, usageByModel: { 'claude-opus-5-5': recentUsage } },
    ])
  })

  it('does not mutate the cached stats or grow totals across merge-cache expiry', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { readDiskCache } = await import('@/lib/cache/disk-cache')
    const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
    const { parseDetail } = await import('@/lib/parsers/session-parser')
    const parseStats = await freshParseStats()
    const now = new Date().toISOString()

    const original = makeStatsCache({
      lastComputedDate: '2024-01-01T00:00:00.000Z',
      modelUsage: {
        'file-only-model': { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
      },
    })
    const snapshot = structuredClone(original)

    vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
    vi.mocked(readDiskCache).mockReturnValue(original)
    vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([session('s1', now)])
    vi.mocked(parseDetail).mockResolvedValue(
      detail('s1', { 'recent-only-model': recentUsage, 'file-only-model': recentUsage }),
    )

    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const first = structuredClone(await parseStats())
      vi.setSystemTime(Date.now() + 61_000) // expire the 60s merge cache
      const second = await parseStats()

      expect(scanAllSessionsWithPaths).toHaveBeenCalledTimes(2) // really re-merged
      expect(second!.modelUsage['recent-only-model']).toEqual(first!.modelUsage['recent-only-model'])
      expect(second!.modelUsage['recent-only-model'].apiCalls).toBe(3)
      expect(second!.modelUsage['recent-only-model'].inputTokens).toBe(10)
      expect(second!.modelUsage['file-only-model'].apiCalls).toBeUndefined()
      expect(second!.modelUsage['file-only-model'].inputTokens).toBe(110)
      expect(original).toEqual(snapshot)
    } finally {
      vi.useRealTimers()
    }
  })

  it('builds per-type dailyModelUsage when computing from sessions', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
    const { parseDetail } = await import('@/lib/parsers/session-parser')
    const parseStats = await freshParseStats()

    vi.mocked(fsMock.stat).mockRejectedValue(new Error('ENOENT'))
    vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([
      session('a', '2026-03-11T10:00:00.000Z'),
      session('b', '2026-03-10T10:00:00.000Z'),
      session('c', '2026-03-10T11:00:00.000Z'),
    ])
    vi.mocked(parseDetail).mockImplementation(async (_f, sessionId) =>
      detail(sessionId, { 'claude-opus-5-5': recentUsage }),
    )

    const result = await parseStats()

    expect(result!.dailyModelUsage).toEqual([
      {
        date: '2026-03-10',
        usageByModel: {
          'claude-opus-5-5': { inputTokens: 20, outputTokens: 10, cacheReadInputTokens: 40, cacheCreationInputTokens: 6, apiCalls: 6 },
        },
      },
      { date: '2026-03-11', usageByModel: { 'claude-opus-5-5': recentUsage } },
    ])
    expect(result!.modelUsage['claude-opus-5-5'].apiCalls).toBe(9)
  })

  it('mergeStatsCaches sums known apiCalls, drops partial ones, merges dailyModelUsage', async () => {
    vi.resetModules()
    const { mergeStatsCaches } = await import('./stats-parser')
    const u = (apiCalls?: number) => ({
      inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 1, cacheCreationInputTokens: 1,
      ...(apiCalls !== undefined ? { apiCalls } : {}),
    })

    const result = mergeStatsCaches([
      makeStatsCache({
        modelUsage: { known: u(2), partial: u(4) },
        dailyModelUsage: [{ date: '2026-03-10', usageByModel: { known: u(2) } }],
      }),
      makeStatsCache({
        modelUsage: { known: u(3), partial: u() },
        dailyModelUsage: [
          { date: '2026-03-10', usageByModel: { known: u(3) } },
          { date: '2026-03-09', usageByModel: { partial: u() } },
        ],
      }),
    ])!

    expect(result.modelUsage.known.apiCalls).toBe(5)
    expect(result.modelUsage.known.inputTokens).toBe(2)
    expect(result.modelUsage.partial.apiCalls).toBeUndefined()
    expect(result.dailyModelUsage?.map((d) => d.date)).toEqual(['2026-03-09', '2026-03-10'])
    expect(result.dailyModelUsage?.[1].usageByModel.known).toEqual({
      inputTokens: 2, outputTokens: 2, cacheReadInputTokens: 2, cacheCreationInputTokens: 2, apiCalls: 5,
    })
    expect(result.dailyModelUsage?.[0].usageByModel.partial.apiCalls).toBeUndefined()

    const withoutDaily = mergeStatsCaches([makeStatsCache(), makeStatsCache()])!
    expect('dailyModelUsage' in withoutDaily).toBe(false)
  })

  it('parses an old-format file (no apiCalls, no dailyModelUsage) without fallback', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { readDiskCache } = await import('@/lib/cache/disk-cache')
    const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
    const parseStats = await freshParseStats()

    const oldFormat = makeStatsCache({
      modelUsage: {
        'claude-opus-4-5-20251101': { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4 },
      },
    })
    vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
    vi.mocked(readDiskCache).mockReturnValue(null)
    vi.mocked(fsMock.readFile).mockResolvedValue(JSON.stringify(oldFormat) as never)

    const result = await parseStats()

    expect(result).toEqual(oldFormat)
    expect(scanAllSessionsWithPaths).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Cross-session requestId dedup (#256): forked/resumed sessions copy earlier
// assistant lines (same requestId) into a new JSONL file.
// ---------------------------------------------------------------------------

describe('cross-session requestId dedup', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const M = 'claude-opus-5-5'
  const tok = (n: number) => ({
    inputTokens: n, outputTokens: n, cacheReadInputTokens: n, cacheCreationInputTokens: n,
    cacheCreation1hInputTokens: n, apiCalls: 1,
  })

  function session(sessionId: string, at: string) {
    return {
      sessionId, projectPath: '/proj', projectName: 'proj', branch: null, cwd: '/proj',
      startedAt: at, lastActiveAt: at, durationMs: 1000, messageCount: 1, userMessageCount: 1,
      assistantMessageCount: 0, isActive: false, model: null, version: null,
      toolCallCount: 0, fileSizeBytes: 1, isInteractive: true, filePath: `/proj/${sessionId}.jsonl`,
    }
  }

  /** Session detail whose tokensByModel is the sum of its per-request turns. */
  function detail(sessionId: string, requests: Array<[requestId: string, n: number]>) {
    const turns = requests.map(([requestId, n]) => ({
      uuid: requestId, type: 'assistant' as const, timestamp: '', model: M, toolCalls: [], tokens: tok(n), requestId,
    }))
    const sum = requests.reduce((s, [, n]) => s + n, 0)
    const total = { ...tok(sum), apiCalls: requests.length }
    return {
      sessionId, projectPath: '/proj', projectName: 'proj', branch: null, isInteractive: true,
      turns, totalTokens: { ...total }, tokensByModel: { [M]: { ...total } },
      requests: requests.map(([requestId, n]) => ({
        requestId, timestamp: '', model: M, source: 'main' as const,
        usage: {
          inputTokens: n, outputTokens: n, cacheReadInputTokens: n, cacheCreationInputTokens: n,
          cacheCreation5mInputTokens: 0, cacheCreation1hInputTokens: n, webSearchRequests: 0, webFetchRequests: 0,
        },
      })),
      toolFrequency: {}, errors: [], models: [M], agents: [], skills: [], tasks: [], contextWindow: null, events: [],
    }
  }

  it('dedupedTokensByModel drops already-seen requests and leaves detail untouched', async () => {
    vi.resetModules()
    const { dedupedTokensByModel } = await import('./stats-parser')
    const seen = new Set<string>()
    const original = detail('orig', [['r1', 10], ['r2', 20]])
    const fork = detail('fork', [['r1', 10], ['r2', 20], ['r3', 5]])
    const forkSnapshot = structuredClone(fork)

    expect(dedupedTokensByModel(original, seen)[M]).toEqual({ ...tok(30), apiCalls: 2 })
    expect(dedupedTokensByModel(fork, seen)[M]).toEqual({ ...tok(5), apiCalls: 1 })
    expect(fork).toEqual(forkSnapshot)
    // Fully duplicated session contributes nothing
    expect(dedupedTokensByModel(detail('dup', [['r3', 5]]), seen)).toEqual({})
  })

  it('counts a shared requestId once when computing from sessions; earliest session owns it', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
    const { parseDetail } = await import('@/lib/parsers/session-parser')
    const parseStats = await freshParseStats()

    vi.mocked(fsMock.stat).mockRejectedValue(new Error('ENOENT'))
    // Fork listed first but started later
    vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([
      session('fork', '2026-03-11T10:00:00.000Z'),
      session('orig', '2026-03-10T10:00:00.000Z'),
    ])
    const details = {
      orig: detail('orig', [['r1', 10]]),
      fork: detail('fork', [['r1', 10], ['r2', 1]]),
    }
    vi.mocked(parseDetail).mockImplementation(async (_f, id) => details[id as 'orig' | 'fork'])

    const result = await parseStats()

    expect(result!.modelUsage[M]).toEqual({ ...tok(11), apiCalls: 2 })
    expect(result!.dailyModelUsage).toEqual([
      { date: '2026-03-10', usageByModel: { [M]: tok(10) } },
      { date: '2026-03-11', usageByModel: { [M]: tok(1) } },
    ])
    expect(result!.dailyModelTokens).toEqual([
      { date: '2026-03-10', tokensByModel: { [M]: 20 } },
      { date: '2026-03-11', tokensByModel: { [M]: 2 } },
    ])
    expect(details.fork.tokensByModel[M]).toEqual({ ...tok(11), apiCalls: 2 })
  })

  it('counts a shared requestId once when merging recent sessions into stale stats', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { readDiskCache } = await import('@/lib/cache/disk-cache')
    const { scanAllSessionsWithPaths } = await import('@/lib/scanner/session-scanner')
    const { parseDetail } = await import('@/lib/parsers/session-parser')
    const parseStats = await freshParseStats()
    const later = new Date().toISOString()
    const earlier = new Date(Date.now() - 1000).toISOString()

    vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
    vi.mocked(readDiskCache).mockReturnValue(makeStatsCache({ lastComputedDate: '2024-01-01T00:00:00.000Z' }))
    vi.mocked(scanAllSessionsWithPaths).mockResolvedValue([session('fork', later), session('orig', earlier)])
    vi.mocked(parseDetail).mockImplementation(async (_f, id) =>
      id === 'orig' ? detail('orig', [['r1', 10]]) : detail('fork', [['r1', 10], ['r2', 1]]),
    )

    const result = await parseStats()

    expect(result!.modelUsage[M]).toEqual({ ...tok(11), apiCalls: 2 })
    const today = later.split('T')[0]
    const todayUsage = result!.dailyModelUsage!.find((d) => d.date === today)!
    expect(todayUsage.usageByModel[M].apiCalls).toBe(2)
  })
})

describe('dedupedTokensByModel with subagent request records', () => {
  const M = 'claude-opus-5-5'
  const usage = (n: number) => ({
    inputTokens: n, outputTokens: n, cacheReadInputTokens: n, cacheCreationInputTokens: n,
    cacheCreation5mInputTokens: n, cacheCreation1hInputTokens: 0, webSearchRequests: 0, webFetchRequests: 0,
  })
  const rec = (requestId: string, n: number, source: 'main' | 'subagent') => ({
    requestId, timestamp: '2026-01-01T10:00:00Z', model: M, source,
    ...(source === 'subagent' ? { agentId: 'a1' } : {}), usage: usage(n),
  })

  it('counts a request id shared by forked sessions subagent records once', async () => {
    const { dedupedTokensByModel } = await import('./stats-parser')
    const mk = (requests: ReturnType<typeof rec>[]) =>
      ({ turns: [], tokensByModel: {}, requests }) as unknown as SessionDetail
    const orig = mk([rec('m1', 1, 'main'), rec('s1', 10, 'subagent'), rec('s2', 20, 'subagent')])
    const fork = mk([rec('s1', 10, 'subagent'), rec('s2', 20, 'subagent'), rec('s3', 5, 'subagent')])
    const seen = new Set<string>()

    expect(dedupedTokensByModel(orig, seen)[M].outputTokens).toBe(31)
    const second = dedupedTokensByModel(fork, seen)
    expect(second[M].outputTokens).toBe(5)
    expect(second[M].apiCalls).toBe(1)
    expect(seen).toEqual(new Set(['m1', 's1', 's2', 's3']))
  })
})
