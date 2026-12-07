import { z } from 'zod'

export type * from '@core/types'

// --- Stats cache (from ~/.claude/stats-cache.json) ---

export const DailyActivitySchema = z.object({
  date: z.string(),
  messageCount: z.number(),
  sessionCount: z.number(),
  toolCallCount: z.number(),
})

export const DailyModelTokensSchema = z.object({
  date: z.string(),
  tokensByModel: z.record(z.string(), z.number()),
})

export const ModelUsageSchema = z.record(
  z.string(),
  z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cacheReadInputTokens: z.number(),
    cacheCreationInputTokens: z.number(),
    /** Subset of cacheCreationInputTokens written with 1h TTL (dashboard-derived; absent in Claude Code's file) */
    cacheCreation1hInputTokens: z.number().optional(),
    webSearchRequests: z.number().optional(),
    costUSD: z.number().optional(),
    /** Distinct API requests (dashboard-derived; absent = unknown) */
    apiCalls: z.number().optional(),
  }),
)

/**
 * Per-day per-model token split. Only populated for days derived from session
 * JSONL; days covered solely by Claude Code's stats-cache.json have no per-type
 * split. May therefore be partial relative to `modelUsage` — consumers must not
 * assume its totals match.
 */
export const DailyModelUsageSchema = z.object({
  date: z.string(),
  usageByModel: ModelUsageSchema,
})

export const LongestSessionSchema = z.object({
  sessionId: z.string(),
  duration: z.number(),
  messageCount: z.number(),
  timestamp: z.string(),
})

export const StatsCacheSchema = z.object({
  version: z.number(),
  lastComputedDate: z.string(),
  dailyActivity: z.array(DailyActivitySchema),
  dailyModelTokens: z.array(DailyModelTokensSchema),
  modelUsage: ModelUsageSchema,
  totalSessions: z.number(),
  totalMessages: z.number(),
  longestSession: LongestSessionSchema,
  firstSessionDate: z.string(),
  hourCounts: z.record(z.string(), z.number()),
  totalSpeculationTimeSavedMs: z.number().optional(),
  /**
   * Per-day per-model token split (dashboard-derived, JSONL days only).
   * Partial relative to `modelUsage` — totals are not guaranteed to match.
   */
  dailyModelUsage: z.array(DailyModelUsageSchema).optional(),
})

export type StatsCache = z.infer<typeof StatsCacheSchema>
export type DailyActivity = z.infer<typeof DailyActivitySchema>
export type DailyModelTokens = z.infer<typeof DailyModelTokensSchema>
export type ModelUsage = z.infer<typeof ModelUsageSchema>
export type DailyModelUsage = z.infer<typeof DailyModelUsageSchema>
