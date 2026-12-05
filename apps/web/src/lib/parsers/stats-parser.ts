import * as fs from 'node:fs'
import { getStatsPath, getStatsPathFor, getDataSources } from '../utils/claude-path'
import type { DataSource } from '../utils/claude-path'
import { readDiskCache, writeDiskCache } from '../cache/disk-cache'
import { StatsCacheSchema, type StatsCache } from './types'
import type { DailyActivity, DailyModelUsage, ModelUsage, RequestRecord, TokenUsage } from './types'
import { sumRequestTokensByModel } from './session-parser'
import { loadLedgerOrEmpty, type Ledger } from './request-ledger'
import { isDayInRange, isSessionInRange, toLocalDay } from '@/lib/filters/time-range'
import { groupOwnedBySession, sessionActiveMs } from '@/lib/utils/active-time'
import type { ResolvedTimeRange } from '@/lib/filters/time-range'

type ModelUsageEntry = ModelUsage[string]

let cachedStats: { mtimeMs: number; data: StatsCache } | null = null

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

function toDailyModelUsageArray(daily: Map<string, Record<string, ModelUsageEntry>>): DailyModelUsage[] {
  return Array.from(daily.entries())
    .map(([date, usageByModel]) => ({ date, usageByModel }))
    .sort((a, b) => (a.date < b.date ? -1 : 1))
}

/** Claude Code's ~/.claude/stats-cache.json (memory + disk cache). Null when missing or invalid. */
export async function readStatsCacheFile(): Promise<StatsCache | null> {
  const statsPath = getStatsPath()
  const stat = await fs.promises.stat(statsPath).catch(() => null)
  if (!stat) return null

  // Tier 1: in-memory mtime cache
  if (cachedStats && cachedStats.mtimeMs === stat.mtimeMs) return cachedStats.data

  // Tier 2: disk cache
  const diskResult = readDiskCache('stats', stat.mtimeMs, StatsCacheSchema)
  if (diskResult) {
    cachedStats = { mtimeMs: stat.mtimeMs, data: diskResult }
    return diskResult
  }

  // Tier 3: full parse from source
  try {
    const raw = await fs.promises.readFile(statsPath, 'utf-8')
    const result = StatsCacheSchema.parse(JSON.parse(raw))
    writeDiskCache('stats', statsPath, stat.mtimeMs, result)
    cachedStats = { mtimeMs: stat.mtimeMs, data: result }
    return result
  } catch {
    return null
  }
}

/** All-time stats: stats-cache.json days plus ledger activity after its lastComputedDate. */
export async function parseStats(): Promise<StatsCache | null> {
  return computeStats(await readStatsCacheFile(), await loadLedgerOrEmpty(), null)
}

async function computeFromLedgerOnly(): Promise<StatsCache | null> {
  try {
    return computeStats(null, await loadLedgerOrEmpty(), null)
  } catch {
    return null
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
  if (!stat) return computeFromLedgerOnly()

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
    return computeFromLedgerOnly()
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

/** Extract the local hour of startedAt and increment hourCounts */
export function updateHourCounts(hourCounts: Record<string, number>, session: { startedAt: string }): void {
  const startedAt = session.startedAt
  if (!startedAt) return

  const hour = new Date(startedAt).getHours()
  if (Number.isNaN(hour)) return
  hourCounts[String(hour)] = (hourCounts[String(hour)] ?? 0) + 1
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

// --- Stats from stats-cache.json + request ledger ---

export interface RangeCoverage {
  /** Distinct in-range dates present in dailyActivity ∪ dailyModelTokens */
  activeDays: number
  /** Of activeDays, dates present in dailyModelUsage */
  daysWithModelBreakdown: number
  /** Σ dailyModelTokens totals on in-range dates lacking dailyModelUsage */
  tokensWithoutBreakdown: number
}

export type RangedStats = StatsCache & { rangeCoverage?: RangeCoverage }

interface DayBucket {
  messageCount: number
  toolCallCount: number
  sessions: Set<string>
  requests: RequestRecord[]
}

const EMPTY_LONGEST: StatsCache['longestSession'] = { sessionId: '', duration: 0, messageCount: 0, timestamp: '' }

function inRange(ts: number, range: ResolvedTimeRange | null): boolean {
  return !range || (range.startMs <= ts && ts <= range.endMs)
}

/** Used ledger messages/requests grouped by local day. */
function bucketLedger(ledger: Ledger, isUsed: (ts: number) => boolean): Map<string, DayBucket> {
  const days = new Map<string, DayBucket>()
  const bucket = (ts: number, sessionId: string): DayBucket => {
    const day = toLocalDay(ts)
    let b = days.get(day)
    if (!b) days.set(day, (b = { messageCount: 0, toolCallCount: 0, sessions: new Set(), requests: [] }))
    b.sessions.add(sessionId)
    return b
  }
  for (const m of ledger.messages) {
    if (!isUsed(m.ts)) continue
    const b = bucket(m.ts, m.sessionId)
    b.messageCount += 1
    b.toolCallCount += m.toolCalls
  }
  for (const r of ledger.requests) {
    const ts = Date.parse(r.timestamp)
    if (isUsed(ts)) bucket(ts, r.sessionId).requests.push(r)
  }
  return days
}

function byDate<V>(map: Map<string, V>): [string, V][] {
  return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

function computeCoverage(
  dailyActivity: DailyActivity[],
  dailyModelTokens: StatsCache['dailyModelTokens'],
  dailyModelUsage: DailyModelUsage[],
): RangeCoverage {
  const breakdownDays = new Set(dailyModelUsage.map((d) => d.date))
  const activeDays = new Set([...dailyActivity, ...dailyModelTokens].map((d) => d.date))
  const tokensWithoutBreakdown = dailyModelTokens
    .filter((d) => !breakdownDays.has(d.date))
    .reduce((sum, d) => sum + Object.values(d.tokensByModel).reduce((a, b) => a + b, 0), 0)
  return {
    activeDays: activeDays.size,
    daysWithModelBreakdown: [...activeDays].filter((d) => breakdownDays.has(d)).length,
    tokensWithoutBreakdown,
  }
}

/** totalSessions / hourCounts from ledger sessions (+ base when unranged); longestSession (active time) from ledger only. */
function sessionStats(
  base: StatsCache | null,
  ledger: Ledger,
  range: ResolvedTimeRange | null,
  cutoff: string | null,
): Pick<StatsCache, 'totalSessions' | 'hourCounts' | 'longestSession'> {
  const sessions = range
    ? ledger.sessions.filter((s) => isSessionInRange(s, range))
    : ledger.sessions.filter((s) => cutoff === null || toLocalDay(Date.parse(s.startedAt)) > cutoff)
  const hourCounts: Record<string, number> = range ? {} : { ...base?.hourCounts }
  for (const s of sessions) updateHourCounts(hourCounts, s)

  // Active time of owned records over every ledger session (in range when ranged).
  // base.longestSession is wall-clock and not comparable, so it is never used.
  const owned = groupOwnedBySession(ledger)
  let longestSession = EMPTY_LONGEST
  for (const s of range ? sessions : ledger.sessions) {
    const o = owned.get(s.sessionId)
    const duration = o ? sessionActiveMs(o, range) : 0
    if (duration > longestSession.duration) {
      longestSession = {
        sessionId: s.sessionId,
        duration,
        messageCount: s.messages.filter((m) => inRange(m.ts, range)).length,
        timestamp: s.lastActiveAt,
      }
    }
  }

  const totalSessions = range ? sessions.length : (base?.totalSessions ?? 0) + sessions.length
  return { totalSessions, hourCounts, longestSession }
}

/**
 * Stats from Claude Code's stats-cache.json (`base`, days ≤ its lastComputedDate) plus
 * ledger messages/requests after that day, bucketed by local day. Ledger items are
 * filtered by timestamp, base days by date. Ranged modelUsage is rebuilt only from
 * in-range dailyModelUsage (base days without a per-type split are excluded, never
 * estimated). Pure: does not mutate input.
 */
export function computeStats(
  base: StatsCache | null,
  ledger: Ledger,
  range: ResolvedTimeRange | null,
): RangedStats | null {
  if (!base && ledger.sessions.length === 0) return null

  const cutoff = base ? base.lastComputedDate.slice(0, 10) : null
  const isUsed = (ts: number) =>
    Number.isFinite(ts) && (cutoff === null || toLocalDay(ts) > cutoff) && inRange(ts, range)
  // Base days after the cutoff would double count ledger items; never use them.
  const baseDays = <T extends { date: string }>(items: T[] | undefined): T[] =>
    (items ?? []).filter(
      (d) => (cutoff === null || d.date <= cutoff) && (!range || isDayInRange(d.date, range)),
    )

  const activityMap = new Map<string, Omit<DailyActivity, 'date'>>()
  const tokensMap = new Map<string, Record<string, number>>()
  const usageMap = new Map<string, Record<string, ModelUsageEntry>>()
  const addActivity = (date: string, a: Omit<DailyActivity, 'date'>) => {
    const cur = activityMap.get(date) ?? { messageCount: 0, sessionCount: 0, toolCallCount: 0 }
    cur.messageCount += a.messageCount
    cur.sessionCount += a.sessionCount
    cur.toolCallCount += a.toolCallCount
    activityMap.set(date, cur)
  }
  const addTokens = (date: string, tokensByModel: Record<string, number>) => {
    const cur = tokensMap.get(date) ?? {}
    for (const [model, n] of Object.entries(tokensByModel)) cur[model] = (cur[model] ?? 0) + n
    tokensMap.set(date, cur)
  }

  for (const d of baseDays(base?.dailyActivity)) addActivity(d.date, d)
  for (const d of baseDays(base?.dailyModelTokens)) addTokens(d.date, d.tokensByModel)
  for (const d of baseDays(base?.dailyModelUsage)) addDailyModelUsage(usageMap, d.date, d.usageByModel)

  const ledgerUsage: Record<string, TokenUsage>[] = []
  for (const [date, b] of bucketLedger(ledger, isUsed)) {
    addActivity(date, { messageCount: b.messageCount, sessionCount: b.sessions.size, toolCallCount: b.toolCallCount })
    const byModel = sumRequestTokensByModel(b.requests)
    ledgerUsage.push(byModel)
    addDailyModelUsage(usageMap, date, byModel)
    addTokens(date, Object.fromEntries(Object.entries(byModel).map(([m, u]) => [m, u.inputTokens + u.outputTokens])))
  }

  const dailyActivity = byDate(activityMap).map(([date, a]) => ({ date, ...a }))
  const dailyModelTokens = byDate(tokensMap).map(([date, tokensByModel]) => ({ date, tokensByModel }))
  const dailyModelUsage = toDailyModelUsageArray(usageMap)

  const modelUsage: ModelUsage = {}
  if (range) {
    for (const day of dailyModelUsage) {
      for (const [model, usage] of Object.entries(day.usageByModel)) {
        addModelUsage((modelUsage[model] ??= emptyModelUsage()), usage)
      }
    }
  } else {
    for (const [model, usage] of Object.entries(base?.modelUsage ?? {})) modelUsage[model] = { ...usage }
    for (const byModel of ledgerUsage) {
      for (const [model, usage] of Object.entries(byModel)) {
        addModelUsage((modelUsage[model] ??= emptyModelUsage()), usage)
      }
    }
  }

  const speculation = base?.totalSpeculationTimeSavedMs
  return {
    version: base?.version ?? 1,
    lastComputedDate: base?.lastComputedDate ?? new Date().toISOString(),
    firstSessionDate: base?.firstSessionDate ?? ledger.sessions[0]?.startedAt ?? new Date().toISOString(),
    dailyActivity,
    dailyModelTokens,
    dailyModelUsage,
    modelUsage,
    // Unranged: keep the base total (its dailyActivity may not add up to it) plus post-cutoff days.
    totalMessages: dailyActivity.reduce(
      (sum, d) => sum + (!range && base && cutoff && d.date <= cutoff ? 0 : d.messageCount),
      !range && base ? base.totalMessages : 0,
    ),
    ...sessionStats(base, ledger, range, cutoff),
    ...(!range && speculation !== undefined ? { totalSpeculationTimeSavedMs: speculation } : {}),
    ...(range ? { rangeCoverage: computeCoverage(dailyActivity, dailyModelTokens, dailyModelUsage) } : {}),
  }
}
