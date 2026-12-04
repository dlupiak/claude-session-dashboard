import * as fs from 'node:fs'
import { getStatsPath, getStatsPathFor, getDataSources } from '../utils/claude-path'
import type { DataSource } from '../utils/claude-path'
import { readDiskCache, writeDiskCache } from '../cache/disk-cache'
import { StatsCacheSchema, type StatsCache } from './types'
import type { DailyModelUsage, ModelUsage, SessionDetail, SessionSummary, TokenUsage } from './types'

type ModelUsageEntry = ModelUsage[string]
import { scanAllSessionsWithPaths, type SessionSummaryWithPath } from '@/lib/scanner/session-scanner'
import { parseDetail, subtractTokens } from '@/lib/parsers/session-parser'

let cachedStats: { mtimeMs: number; data: StatsCache } | null = null

/** Cache for the merged (stats + recent sessions) result to avoid re-scanning on every request */
let mergedCache: { mtimeMs: number; mergedAt: number; data: StatsCache } | null = null
const MERGE_STALENESS_MS = 60_000 // re-scan at most every 60 seconds

function getTodayDateString(): string {
  return new Date().toISOString().split('T')[0]
}

function extractDateString(isoOrDate: string): string {
  return isoOrDate.split('T')[0]
}

export function emptyModelUsage(): ModelUsageEntry {
  return { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, apiCalls: 0 }
}

/** Sum tokens into target. apiCalls stays known only if every contributor has it. */
export function addModelUsage(target: ModelUsageEntry, source: TokenUsage | ModelUsageEntry): void {
  target.inputTokens += source.inputTokens
  target.outputTokens += source.outputTokens
  target.cacheReadInputTokens += source.cacheReadInputTokens
  target.cacheCreationInputTokens += source.cacheCreationInputTokens
  if (source.cacheCreation1hInputTokens) {
    target.cacheCreation1hInputTokens =
      (target.cacheCreation1hInputTokens ?? 0) + source.cacheCreation1hInputTokens
  }
  target.apiCalls =
    target.apiCalls === undefined || source.apiCalls === undefined
      ? undefined
      : target.apiCalls + source.apiCalls
}

/** Add a model → usage record into the per-date accumulator. */
function addDailyModelUsage(
  daily: Map<string, Record<string, ModelUsageEntry>>,
  date: string,
  usageByModel: Record<string, TokenUsage | ModelUsageEntry>,
): void {
  const day = daily.get(date) ?? {}
  for (const [model, usage] of Object.entries(usageByModel)) {
    addModelUsage((day[model] ??= emptyModelUsage()), usage)
  }
  daily.set(date, day)
}

/**
 * Copy of detail.tokensByModel minus requests already counted by an earlier session.
 * Forked/resumed sessions copy prior assistant lines (same requestId) into a new JSONL,
 * so cross-session aggregates must count each requestId once. Adds new ids to `seen`.
 */
export function dedupedTokensByModel(detail: SessionDetail, seen: Set<string>): Record<string, TokenUsage> {
  const result: Record<string, TokenUsage> = {}
  for (const [model, usage] of Object.entries(detail.tokensByModel)) result[model] = { ...usage }
  const sessionIds = new Set<string>()
  for (const turn of detail.turns) {
    if (!turn.requestId || !turn.tokens) continue
    if (seen.has(turn.requestId)) {
      if (turn.model && result[turn.model]) subtractTokens(result[turn.model], turn.tokens)
    } else {
      sessionIds.add(turn.requestId)
    }
  }
  for (const id of sessionIds) seen.add(id)
  for (const [model, u] of Object.entries(result)) {
    if (!u.apiCalls && !u.inputTokens && !u.outputTokens && !u.cacheReadInputTokens && !u.cacheCreationInputTokens) {
      delete result[model]
    }
  }
  return result
}

/** Sessions in startedAt order so the earliest session owns a shared requestId. */
function byStartedAt<T extends SessionSummary>(sessions: T[]): T[] {
  return [...sessions].sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0))
}

function toDailyModelUsageArray(daily: Map<string, Record<string, ModelUsageEntry>>): DailyModelUsage[] {
  return Array.from(daily.entries())
    .map(([date, usageByModel]) => ({ date, usageByModel }))
    .sort((a, b) => (a.date < b.date ? -1 : 1))
}

export async function parseStats(): Promise<StatsCache | null> {
  const statsPath = getStatsPath()

  const stat = await fs.promises.stat(statsPath).catch(() => null)
  if (!stat) {
    // No precomputed stats file available — compute a minimal fallback from sessions
    try {
      const computed = await computeStatsFromSessions()
      return computed
    } catch {
      return null
    }
  }

  // Tier 1: in-memory mtime cache
  if (cachedStats && cachedStats.mtimeMs === stat.mtimeMs) {
    return maybeEnrichWithRecentSessions(cachedStats.data, stat.mtimeMs)
  }

  // Tier 2: disk cache
  const diskResult = readDiskCache('stats', stat.mtimeMs, StatsCacheSchema)
  if (diskResult) {
    cachedStats = { mtimeMs: stat.mtimeMs, data: diskResult }
    return maybeEnrichWithRecentSessions(diskResult, stat.mtimeMs)
  }

  // Tier 3: full parse from source
  try {
    const raw = await fs.promises.readFile(statsPath, 'utf-8')
    const parsed = JSON.parse(raw)
    const result = StatsCacheSchema.parse(parsed)

    writeDiskCache('stats', statsPath, stat.mtimeMs, result)
    cachedStats = { mtimeMs: stat.mtimeMs, data: result }
    return maybeEnrichWithRecentSessions(result, stat.mtimeMs)
  } catch {
    // If the stats file is malformed or fails validation, fall back to computing
    const computed = await computeStatsFromSessions()
    return computed
  }
}

/**
 * Parse stats from a specific DataSource's stats-cache.json file.
 * Similar to parseStats() but reads from the source-specific path instead of the default.
 * Does NOT use module-level caching (each call reads fresh from disk).
 */
export async function parseStatsFrom(source: DataSource): Promise<StatsCache | null> {
  const statsPath = getStatsPathFor(source)

  const stat = await fs.promises.stat(statsPath).catch(() => null)
  if (!stat) {
    try {
      return await computeStatsFromSessions()
    } catch {
      return null
    }
  }

  // Tier 1: disk cache (keyed by source path)
  const diskResult = readDiskCache(`stats-${source.id}`, stat.mtimeMs, StatsCacheSchema)
  if (diskResult) {
    return diskResult
  }

  // Tier 2: full parse from source
  try {
    const raw = await fs.promises.readFile(statsPath, 'utf-8')
    const parsed = JSON.parse(raw)
    const result = StatsCacheSchema.parse(parsed)

    writeDiskCache(`stats-${source.id}`, statsPath, stat.mtimeMs, result)
    return result
  } catch {
    const computed = await computeStatsFromSessions()
    return computed
  }
}

/**
 * Parse stats from all available data sources and merge them into a single StatsCache.
 * Returns null if no sources have valid stats.
 */
export async function parseStatsMultiSource(): Promise<StatsCache | null> {
  const sources = await getDataSources()

  const results = await Promise.all(
    sources.map(async (source) => {
      try {
        return await parseStatsFrom(source)
      } catch {
        return null
      }
    }),
  )

  const validCaches = results.filter((r): r is StatsCache => r !== null)
  return mergeStatsCaches(validCaches)
}

/**
 * If stats data is stale (lastComputedDate is before today), merge in recent sessions.
 * Uses a 60-second in-memory cache to avoid re-scanning on every request.
 */
async function maybeEnrichWithRecentSessions(
  stats: StatsCache,
  mtimeMs: number,
): Promise<StatsCache> {
  const today = getTodayDateString()
  const lastComputed = extractDateString(stats.lastComputedDate)

  // Stats are up-to-date, no enrichment needed
  if (lastComputed >= today) {
    return stats
  }

  // Check merge cache: same file mtime and merged recently enough
  if (
    mergedCache &&
    mergedCache.mtimeMs === mtimeMs &&
    Date.now() - mergedCache.mergedAt < MERGE_STALENESS_MS
  ) {
    return mergedCache.data
  }

  // Merge recent sessions
  try {
    const merged = await mergeRecentSessions(stats)
    mergedCache = { mtimeMs, mergedAt: Date.now(), data: merged }
    return merged
  } catch {
    // If merge fails, return original stats rather than nothing
    return stats
  }
}

/**
 * Parse full session details in batches to limit concurrent file reads.
 * Returns a map of sessionId -> SessionDetail for sessions that parsed successfully.
 */
async function parseDetailsInBatches(
  sessions: SessionSummaryWithPath[],
  batchSize: number = 10,
): Promise<Map<string, SessionDetail>> {
  const results = new Map<string, SessionDetail>()

  for (let i = 0; i < sessions.length; i += batchSize) {
    const batch = sessions.slice(i, i + batchSize)
    const details = await Promise.all(
      batch.map(async (s) => {
        try {
          return {
            sessionId: s.sessionId,
            detail: await parseDetail(
              s.filePath, s.sessionId, s.projectPath, s.projectName,
            ),
          }
        } catch {
          return null // Skip sessions that fail to parse
        }
      }),
    )

    for (const result of details) {
      if (result) results.set(result.sessionId, result.detail)
    }
  }

  return results
}

/**
 * Scans all sessions, finds those with activity after the stats' lastComputedDate,
 * parses full details for accurate token/tool data, and merges into the stats result.
 */
async function mergeRecentSessions(stats: StatsCache): Promise<StatsCache> {
  const summaries = await scanAllSessionsWithPaths()
  const cutoffDate = extractDateString(stats.lastComputedDate)

  // Filter to sessions active after the cutoff date
  const recentSessions = summaries.filter((s) => {
    const sessionDate = extractDateString(s.lastActiveAt ?? s.startedAt)
    return sessionDate > cutoffDate
  })

  if (recentSessions.length === 0) {
    return stats
  }

  // Parse full details for recent sessions (batched, max 10 concurrent)
  const detailMap = await parseDetailsInBatches(recentSessions)

  // Build a mutable copy of dailyActivity keyed by date
  const activityMap = new Map<string, { messageCount: number; sessionCount: number; toolCallCount: number }>()
  for (const entry of stats.dailyActivity) {
    activityMap.set(entry.date, {
      messageCount: entry.messageCount,
      sessionCount: entry.sessionCount,
      toolCallCount: entry.toolCallCount,
    })
  }

  // Build a mutable copy of dailyModelTokens keyed by date
  const modelTokensMap = new Map<string, Record<string, number>>()
  for (const entry of stats.dailyModelTokens) {
    modelTokensMap.set(entry.date, { ...entry.tokensByModel })
  }

  // Build a mutable copy of hourCounts
  const hourCounts: Record<string, number> = { ...stats.hourCounts }

  // Deep copy existing modelUsage for enrichment
  const modelUsage: Record<string, ModelUsageEntry> = {}
  for (const [model, usage] of Object.entries(stats.modelUsage)) {
    modelUsage[model] = { ...usage }
  }

  // Per-day per-model usage, seeded from any existing entries
  const dailyUsageMap = new Map<string, Record<string, ModelUsageEntry>>()
  for (const entry of stats.dailyModelUsage ?? []) {
    addDailyModelUsage(dailyUsageMap, entry.date, entry.usageByModel)
  }

  // Track new totals
  let additionalMessages = 0
  const additionalSessions = recentSessions.length
  let longestSession = { ...stats.longestSession }
  const existingSessionCount = stats.totalSessions

  const seenRequestIds = new Set<string>()
  for (const s of byStartedAt(recentSessions)) {
    const date = extractDateString(s.lastActiveAt ?? s.startedAt)
    const detail = detailMap.get(s.sessionId)

    const cur = activityMap.get(date) ?? { messageCount: 0, sessionCount: 0, toolCallCount: 0 }
    cur.sessionCount += 1

    if (detail) {
      // Use accurate data from full parse
      cur.messageCount += detail.turns.length
      cur.toolCallCount += Object.values(detail.toolFrequency)
        .reduce((sum, n) => sum + n, 0)

      // Populate dailyModelTokens with input+output tokens (matches stats-cache methodology;
      // cache tokens are excluded from daily totals but included in modelUsage aggregate)
      const tokensByModel = dedupedTokensByModel(detail, seenRequestIds)
      const dayTokens = modelTokensMap.get(date) ?? {}
      for (const [model, usage] of Object.entries(tokensByModel)) {
        const total = usage.inputTokens + usage.outputTokens
        dayTokens[model] = (dayTokens[model] ?? 0) + total
      }
      modelTokensMap.set(date, dayTokens)

      // Update aggregate modelUsage with per-category breakdown
      for (const [model, usage] of Object.entries(tokensByModel)) {
        addModelUsage((modelUsage[model] ??= emptyModelUsage()), usage)
      }
      addDailyModelUsage(dailyUsageMap, date, tokensByModel)

      additionalMessages += detail.turns.length
    } else {
      // Fallback: use summary data if parseDetail() failed for this session
      cur.messageCount += s.messageCount
      additionalMessages += s.messageCount

      if (!modelTokensMap.has(date)) {
        modelTokensMap.set(date, {})
      }
    }

    activityMap.set(date, cur)

    // Update hourCounts from session timestamps
    updateHourCounts(hourCounts, s)

    // Check if this session is the longest
    if (s.durationMs > longestSession.duration) {
      longestSession = {
        sessionId: s.sessionId,
        duration: s.durationMs,
        messageCount: detail?.turns.length ?? s.messageCount,
        timestamp: s.lastActiveAt ?? s.startedAt,
      }
    }
  }

  // Rebuild sorted dailyActivity
  const dailyActivity = Array.from(activityMap.entries())
    .map(([date, v]) => ({
      date,
      messageCount: v.messageCount,
      sessionCount: v.sessionCount,
      toolCallCount: v.toolCallCount,
    }))
    .sort((a, b) => (a.date < b.date ? -1 : 1))

  // Rebuild sorted dailyModelTokens
  const dailyModelTokens = Array.from(modelTokensMap.entries())
    .map(([date, tokensByModel]) => ({ date, tokensByModel }))
    .sort((a, b) => (a.date < b.date ? -1 : 1))

  return {
    ...stats,
    dailyActivity,
    dailyModelTokens,
    dailyModelUsage: toDailyModelUsageArray(dailyUsageMap),
    modelUsage,
    totalSessions: existingSessionCount + additionalSessions,
    totalMessages: stats.totalMessages + additionalMessages,
    longestSession,
    hourCounts,
  }
}

/** Extract hour from session timestamps and increment hourCounts */
export function updateHourCounts(hourCounts: Record<string, number>, session: SessionSummary): void {
  // Use startedAt for the hour bucket
  const startedAt = session.startedAt
  if (!startedAt) return

  try {
    const date = new Date(startedAt)
    const hour = date.getHours().toString()
    hourCounts[hour] = (hourCounts[hour] ?? 0) + 1
  } catch {
    // Ignore malformed timestamps
  }
}

/**
 * Merge multiple StatsCache objects (one per data source) into a single combined StatsCache.
 * Returns null if the input array is empty. Returns the single cache if only one is provided.
 */
export function mergeStatsCaches(caches: StatsCache[]): StatsCache | null {
  if (caches.length === 0) return null
  if (caches.length === 1) return caches[0]

  // Sum dailyActivity by date
  const activityMap = new Map<string, { messageCount: number; sessionCount: number; toolCallCount: number }>()
  for (const cache of caches) {
    for (const entry of cache.dailyActivity) {
      const cur = activityMap.get(entry.date) ?? { messageCount: 0, sessionCount: 0, toolCallCount: 0 }
      cur.messageCount += entry.messageCount
      cur.sessionCount += entry.sessionCount
      cur.toolCallCount += entry.toolCallCount
      activityMap.set(entry.date, cur)
    }
  }
  const dailyActivity = Array.from(activityMap.entries())
    .map(([date, v]) => ({ date, ...v }))
    .sort((a, b) => (a.date < b.date ? -1 : 1))

  // Sum dailyModelTokens by date+model
  const modelTokensMap = new Map<string, Record<string, number>>()
  for (const cache of caches) {
    for (const entry of cache.dailyModelTokens) {
      const cur = modelTokensMap.get(entry.date) ?? {}
      for (const [model, tokens] of Object.entries(entry.tokensByModel)) {
        cur[model] = (cur[model] ?? 0) + tokens
      }
      modelTokensMap.set(entry.date, cur)
    }
  }
  const dailyModelTokens = Array.from(modelTokensMap.entries())
    .map(([date, tokensByModel]) => ({ date, tokensByModel }))
    .sort((a, b) => (a.date < b.date ? -1 : 1))

  // Sum modelUsage by model (including optional fields)
  const modelUsage: Record<string, ModelUsageEntry> = {}
  for (const cache of caches) {
    for (const [model, usage] of Object.entries(cache.modelUsage)) {
      const existing = modelUsage[model] ?? emptyModelUsage()
      addModelUsage(existing, usage)
      if (usage.webSearchRequests !== undefined) {
        existing.webSearchRequests = (existing.webSearchRequests ?? 0) + usage.webSearchRequests
      }
      if (usage.costUSD !== undefined) {
        existing.costUSD = (existing.costUSD ?? 0) + usage.costUSD
      }
      modelUsage[model] = existing
    }
  }

  // Sum dailyModelUsage by date+model (emitted only if any source has it)
  const dailyUsageMap = new Map<string, Record<string, ModelUsageEntry>>()
  for (const cache of caches) {
    for (const entry of cache.dailyModelUsage ?? []) {
      addDailyModelUsage(dailyUsageMap, entry.date, entry.usageByModel)
    }
  }
  const hasDailyModelUsage = caches.some((c) => c.dailyModelUsage !== undefined)

  // Sum hourCounts
  const hourCounts: Record<string, number> = {}
  for (const cache of caches) {
    for (const [hour, count] of Object.entries(cache.hourCounts)) {
      hourCounts[hour] = (hourCounts[hour] ?? 0) + count
    }
  }

  // Sum totals
  let totalSessions = 0
  let totalMessages = 0
  for (const cache of caches) {
    totalSessions += cache.totalSessions
    totalMessages += cache.totalMessages
  }

  // Earliest firstSessionDate
  let firstSessionDate = caches[0].firstSessionDate
  for (const cache of caches) {
    if (cache.firstSessionDate < firstSessionDate) {
      firstSessionDate = cache.firstSessionDate
    }
  }

  // Longest session by duration
  let longestSession = caches[0].longestSession
  for (const cache of caches) {
    if (cache.longestSession.duration > longestSession.duration) {
      longestSession = cache.longestSession
    }
  }

  // Latest lastComputedDate
  let lastComputedDate = caches[0].lastComputedDate
  for (const cache of caches) {
    if (cache.lastComputedDate > lastComputedDate) {
      lastComputedDate = cache.lastComputedDate
    }
  }

  // Sum totalSpeculationTimeSavedMs (optional)
  let totalSpeculationTimeSavedMs: number | undefined
  for (const cache of caches) {
    if (cache.totalSpeculationTimeSavedMs !== undefined) {
      totalSpeculationTimeSavedMs = (totalSpeculationTimeSavedMs ?? 0) + cache.totalSpeculationTimeSavedMs
    }
  }

  return {
    version: caches[0].version,
    lastComputedDate,
    dailyActivity,
    dailyModelTokens,
    modelUsage,
    totalSessions,
    totalMessages,
    longestSession,
    firstSessionDate,
    hourCounts,
    ...(totalSpeculationTimeSavedMs !== undefined ? { totalSpeculationTimeSavedMs } : {}),
    ...(hasDailyModelUsage ? { dailyModelUsage: toDailyModelUsageArray(dailyUsageMap) } : {}),
  }
}

/**
 * Compute stats from scratch by scanning all sessions and parsing full details.
 * Used as a fallback when ~/.claude/stats-cache.json does not exist.
 */
async function computeStatsFromSessions(): Promise<StatsCache | null> {
  try {
    const summaries = await scanAllSessionsWithPaths()

    // Parse full details for token and tool data
    const detailMap = await parseDetailsInBatches(summaries)

    // Group by date and aggregate
    const activityMap = new Map<string, { messageCount: number; sessionCount: number; toolCallCount: number }>()
    const modelTokensMap = new Map<string, Record<string, number>>()
    const modelUsage: Record<string, ModelUsageEntry> = {}
    const dailyUsageMap = new Map<string, Record<string, ModelUsageEntry>>()
    const hourCounts: Record<string, number> = {}
    let totalMessages = 0
    let longestSession = { sessionId: '', duration: 0, messageCount: 0, timestamp: '' }
    let firstSessionDate: string | null = null

    const seenRequestIds = new Set<string>()
    for (const s of byStartedAt(summaries)) {
      const d = (s.lastActiveAt ?? s.startedAt).split('T')[0]
      const detail = detailMap.get(s.sessionId)

      const cur = activityMap.get(d) ?? { messageCount: 0, sessionCount: 0, toolCallCount: 0 }
      cur.sessionCount += 1

      if (detail) {
        cur.messageCount += detail.turns.length
        cur.toolCallCount += Object.values(detail.toolFrequency)
          .reduce((sum, n) => sum + n, 0)
        totalMessages += detail.turns.length

        // Per-day model tokens (input+output only, matching stats-cache methodology)
        const tokensByModel = dedupedTokensByModel(detail, seenRequestIds)
        const dayTokens = modelTokensMap.get(d) ?? {}
        for (const [model, usage] of Object.entries(tokensByModel)) {
          const total = usage.inputTokens + usage.outputTokens
          dayTokens[model] = (dayTokens[model] ?? 0) + total
        }
        modelTokensMap.set(d, dayTokens)

        // Aggregate model usage
        for (const [model, usage] of Object.entries(tokensByModel)) {
          addModelUsage((modelUsage[model] ??= emptyModelUsage()), usage)
        }
        addDailyModelUsage(dailyUsageMap, d, tokensByModel)
      } else {
        // Fallback: use summary data if parseDetail() failed
        cur.messageCount += s.messageCount
        totalMessages += s.messageCount
        if (!modelTokensMap.has(d)) modelTokensMap.set(d, {})
      }

      activityMap.set(d, cur)
      updateHourCounts(hourCounts, s)

      const msgCount = detail?.turns.length ?? s.messageCount
      if (s.durationMs > longestSession.duration) {
        longestSession = {
          sessionId: s.sessionId,
          duration: s.durationMs,
          messageCount: msgCount,
          timestamp: s.lastActiveAt ?? s.startedAt,
        }
      }

      if (!firstSessionDate || s.startedAt < firstSessionDate) {
        firstSessionDate = s.startedAt
      }
    }

    const dailyActivity = Array.from(activityMap.entries())
      .map(([date, v]) => ({ date, ...v }))
      .sort((a, b) => (a.date < b.date ? -1 : 1))

    const dailyModelTokens = Array.from(modelTokensMap.entries())
      .map(([date, tokensByModel]) => ({ date, tokensByModel }))
      .sort((a, b) => (a.date < b.date ? -1 : 1))

    return {
      version: 1,
      lastComputedDate: new Date().toISOString(),
      dailyActivity,
      dailyModelTokens,
      dailyModelUsage: toDailyModelUsageArray(dailyUsageMap),
      modelUsage,
      totalSessions: summaries.length,
      totalMessages,
      longestSession: {
        sessionId: longestSession.sessionId,
        duration: longestSession.duration,
        messageCount: longestSession.messageCount,
        timestamp: longestSession.timestamp || new Date().toISOString(),
      },
      firstSessionDate: firstSessionDate ?? new Date().toISOString(),
      hourCounts,
    }
  } catch {
    return null
  }
}
