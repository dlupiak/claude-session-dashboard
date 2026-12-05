import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { StatsCache } from './types'
import { buildLedger } from './request-ledger'
import { ledgerSession, local, msg, req } from '@/test/ledger-fixtures'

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

vi.mock('@/lib/parsers/request-ledger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/parsers/request-ledger')>()),
  loadLedger: vi.fn(),
  loadLedgerOrEmpty: vi.fn(),
}))

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeStatsCache(overrides: Partial<StatsCache> = {}): StatsCache {
  return {
    version: 1,
    lastComputedDate: new Date().toISOString(),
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

async function setLedger(sessions: Parameters<typeof buildLedger>[0]) {
  const { loadLedgerOrEmpty } = await import('@/lib/parsers/request-ledger')
  vi.mocked(loadLedgerOrEmpty).mockResolvedValue(buildLedger(sessions))
}

// Fresh module instance (resets module-level cache variables)
async function freshParseStats() {
  vi.resetModules()
  const mod = await import('./stats-parser')
  return mod.parseStats
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('parseStats', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await setLedger([])
  })

  describe('happy path — valid stats-cache.json, empty ledger', () => {
    it('returns stats from disk cache when mtime matches', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const parseStats = await freshParseStats()

      const stats = makeStatsCache()
      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(stats)

      const result = await parseStats()

      expect(result).toMatchObject({
        totalSessions: 5,
        hourCounts: { '9': 3, '14': 2 },
        // stats-cache longestSession is wall-clock and never used; empty ledger -> empty
        longestSession: { sessionId: '', duration: 0, messageCount: 0, timestamp: '' },
        firstSessionDate: stats.firstSessionDate,
      })
      expect(readDiskCache).toHaveBeenCalledWith('stats', 1_000_000, expect.anything())
    })

    it('parses the raw file when the disk cache misses and writes it back', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache, writeDiskCache } = await import('@/lib/cache/disk-cache')
      const parseStats = await freshParseStats()

      const stats = makeStatsCache()
      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(null)
      vi.mocked(fsMock.readFile).mockResolvedValue(JSON.stringify(stats) as never)

      const result = await parseStats()

      expect(result?.totalSessions).toBe(5)
      expect(writeDiskCache).toHaveBeenCalledWith('stats', '/mock/.claude/stats-cache.json', 1_000_000, stats)
    })
  })

  describe('in-memory cache hit', () => {
    it('serves the second call without hitting the disk cache again', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const parseStats = await freshParseStats()

      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(makeStatsCache())

      await parseStats()
      const result2 = await parseStats()

      expect(readDiskCache).toHaveBeenCalledTimes(1)
      expect(result2?.totalSessions).toBe(5)
    })
  })

  describe('missing stats file — computes from the ledger alone', () => {
    it('returns null when the file is missing and the ledger is empty', async () => {
      const { promises: fsMock } = await import('node:fs')
      const parseStats = await freshParseStats()
      vi.mocked(fsMock.stat).mockRejectedValue(new Error('ENOENT'))

      expect(await parseStats()).toBeNull()
    })

    it('unranged longest session ignores base.longestSession and the stats-cache cutoff', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const parseStats = await freshParseStats()
      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      // base claims a 1h wall-clock session; cutoff is after the ledger session's day
      vi.mocked(readDiskCache).mockReturnValue(makeStatsCache({ lastComputedDate: local(2026, 3, 10, 12) }))
      await setLedger([
        ledgerSession('before-cutoff', local(2026, 3, 1, 9), local(2026, 3, 1, 12), {
          messages: [msg('m0', local(2026, 3, 1, 9))],
          requests: [req('r1', local(2026, 3, 1, 9, 3), 10, 5), req('r2', local(2026, 3, 1, 12), 10, 5)],
        }),
      ])

      const result = await parseStats()

      // 3m gap + capped 5m gap = 8m, not the 1h base value
      expect(result?.longestSession).toMatchObject({ sessionId: 'before-cutoff', duration: 8 * 60_000 })
    })

    it('builds stats from ledger sessions when the file is missing', async () => {
      const { promises: fsMock } = await import('node:fs')
      const parseStats = await freshParseStats()
      vi.mocked(fsMock.stat).mockRejectedValue(new Error('ENOENT'))
      await setLedger([
        ledgerSession('s1', local(2026, 3, 1, 9), local(2026, 3, 1, 10), {
          requests: [req('r1', local(2026, 3, 1, 9, 5), 10, 5)],
        }),
      ])

      const result = await parseStats()

      expect(result?.totalSessions).toBe(1)
      expect(result?.modelUsage.opus).toMatchObject({ inputTokens: 10, outputTokens: 5, apiCalls: 1 })
    })
  })

  describe('malformed stats file — falls back to the ledger', () => {
    const oneSession = () =>
      setLedger([
        ledgerSession('s1', local(2026, 3, 1, 9), local(2026, 3, 1, 10), {
          requests: [req('r1', local(2026, 3, 1, 9, 5), 1, 1)],
        }),
      ])

    it('falls back when JSON is invalid', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const parseStats = await freshParseStats()
      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(null)
      vi.mocked(fsMock.readFile).mockResolvedValue('invalid-json{{{' as never)
      await oneSession()

      expect((await parseStats())?.totalSessions).toBe(1)
    })

    it('falls back when Zod validation fails', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const parseStats = await freshParseStats()
      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(null)
      vi.mocked(fsMock.readFile).mockResolvedValue(JSON.stringify({ version: 1, lastComputedDate: 'bad' }) as never)
      await oneSession()

      expect((await parseStats())?.totalSessions).toBe(1)
    })
  })

  describe('stale base — ledger adds only post-cutoff activity', () => {
    it('adds post-cutoff sessions and requests on top of the base, ignoring pre-cutoff ones', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const parseStats = await freshParseStats()

      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(
        makeStatsCache({
          lastComputedDate: '2026-03-05',
          totalSessions: 5,
          modelUsage: {
            opus: { inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, apiCalls: 4 },
          },
        }),
      )
      await setLedger([
        ledgerSession('old', local(2026, 3, 3, 9), local(2026, 3, 3, 10), {
          requests: [req('old-r', local(2026, 3, 3, 9, 5), 5000, 500)],
        }),
        ledgerSession('new', local(2026, 3, 8, 9), local(2026, 3, 8, 10), {
          requests: [req('new-r', local(2026, 3, 8, 9, 5), 7, 3)],
        }),
      ])

      const result = await parseStats()

      expect(result?.totalSessions).toBe(6)
      expect(result?.modelUsage.opus).toMatchObject({ inputTokens: 107, outputTokens: 13, apiCalls: 5 })
    })

    it('does not mutate or grow the cached base across repeated calls', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const parseStats = await freshParseStats()

      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(makeStatsCache({ lastComputedDate: '2026-03-05' }))
      await setLedger([
        ledgerSession('new', local(2026, 3, 8, 9), local(2026, 3, 8, 10), {
          requests: [req('new-r', local(2026, 3, 8, 9, 5), 7, 3)],
        }),
      ])

      const first = await parseStats()
      const second = await parseStats()

      expect(second?.totalSessions).toBe(first?.totalSessions)
      expect(second?.modelUsage.opus.inputTokens).toBe(7)
    })
  })

  describe('ledger failure', () => {
    it('still returns base stats when the ledger is empty because scanning failed', async () => {
      const { promises: fsMock } = await import('node:fs')
      const { readDiskCache } = await import('@/lib/cache/disk-cache')
      const parseStats = await freshParseStats()
      vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
      vi.mocked(readDiskCache).mockReturnValue(makeStatsCache())

      expect((await parseStats())?.totalSessions).toBe(5)
    })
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
  beforeEach(async () => {
    vi.clearAllMocks()
    await setLedger([])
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

  it('returns null when the source file is missing and the ledger is empty', async () => {
    const { promises: fsMock } = await import('node:fs')
        const parseStatsFrom = await freshParseStatsFrom()

    const source = { id: 'wsl-ubuntu', label: 'WSL - Ubuntu', claudeDir: '/wsl/home/.claude', platform: 'wsl' as const, available: true }

    vi.mocked(fsMock.stat).mockRejectedValue(new Error('ENOENT'))

    const result = await parseStatsFrom(source)

    expect(result).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// parseStatsMultiSource — aggregate stats across all data sources
// ---------------------------------------------------------------------------

describe('parseStatsMultiSource', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await setLedger([])
  })

  async function freshModule() {
    vi.resetModules()
    return await import('./stats-parser')
  }

  it('returns null when no sources have stats', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { getDataSources } = await import('@/lib/utils/claude-path')
        const mod = await freshModule()

    // All sources unavailable
    vi.mocked(getDataSources).mockResolvedValue([
      { id: 'primary', label: 'macOS', claudeDir: '/no-exist/.claude', platform: 'macos' as const, available: false },
    ])

    vi.mocked(fsMock.stat).mockRejectedValue(new Error('ENOENT'))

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
  beforeEach(async () => {
    vi.clearAllMocks()
    await setLedger([])
  })

  it('counts apiCalls exactly for models seen only in ledger requests after the cutoff', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { readDiskCache } = await import('@/lib/cache/disk-cache')
    const parseStats = await freshParseStats()
    vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
    vi.mocked(readDiskCache).mockReturnValue(makeStatsCache({ lastComputedDate: '2024-01-01' }))
    await setLedger([
      ledgerSession('s1', local(2026, 3, 1, 9), local(2026, 3, 1, 10), {
        requests: [
          req('a', local(2026, 3, 1, 9, 1), 1, 1, { model: 'claude-opus-5-5' }),
          req('b', local(2026, 3, 1, 9, 2), 1, 1, { model: 'claude-opus-5-5' }),
          req('c', local(2026, 3, 1, 9, 3), 1, 1, { model: 'claude-opus-5-5' }),
        ],
      }),
    ])

    const result = await parseStats()

    expect(result!.modelUsage['claude-opus-5-5'].apiCalls).toBe(3)
  })

  it('leaves apiCalls unknown when the base model has no count', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { readDiskCache } = await import('@/lib/cache/disk-cache')
    const parseStats = await freshParseStats()
    vi.mocked(fsMock.stat).mockResolvedValue(makeStat(1_000_000) as never)
    vi.mocked(readDiskCache).mockReturnValue(
      makeStatsCache({
        lastComputedDate: '2024-01-01',
        modelUsage: {
          opus: { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
        },
      }),
    )
    await setLedger([
      ledgerSession('s1', local(2026, 3, 1, 9), local(2026, 3, 1, 10), {
        requests: [req('a', local(2026, 3, 1, 9, 1), 1, 1)],
      }),
    ])

    const result = await parseStats()

    expect(result!.modelUsage.opus.apiCalls).toBeUndefined()
    expect(result!.modelUsage.opus.inputTokens).toBe(2)
  })

  it('builds per-type dailyModelUsage from the ledger', async () => {
    const { promises: fsMock } = await import('node:fs')
    const parseStats = await freshParseStats()
    vi.mocked(fsMock.stat).mockRejectedValue(new Error('ENOENT'))
    await setLedger([
      ledgerSession('s1', local(2026, 3, 1, 9), local(2026, 3, 1, 10), {
        requests: [
          req('a', local(2026, 3, 1, 9, 1), 10, 5, {
            usage: {
              inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 20, cacheCreationInputTokens: 3,
              cacheCreation5mInputTokens: 3, cacheCreation1hInputTokens: 0, webSearchRequests: 0, webFetchRequests: 0,
            },
          }),
        ],
      }),
    ])

    const result = await parseStats()

    expect(result!.dailyModelUsage).toEqual([
      {
        date: '2026-03-01',
        usageByModel: {
          opus: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 20, cacheCreationInputTokens: 3, apiCalls: 1 },
        },
      },
    ])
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

  it('parses an old-format file (no apiCalls, no dailyModelUsage) without losing its model usage', async () => {
    const { promises: fsMock } = await import('node:fs')
    const { readDiskCache } = await import('@/lib/cache/disk-cache')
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

    expect(result?.modelUsage).toEqual(oldFormat.modelUsage)
  })
})
