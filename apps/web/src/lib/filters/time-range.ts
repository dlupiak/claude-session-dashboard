import { z } from 'zod'

export const TIME_RANGE_PRESETS = ['24h', '7d', '30d', 'all'] as const
export type TimeRangePreset = (typeof TIME_RANGE_PRESETS)[number]

const DAY_MS = 86_400_000
const PRESET_DAYS: Record<Exclude<TimeRangePreset, 'all'>, number> = {
  '24h': 1,
  '7d': 7,
  '30d': 30,
}

function parseDay(day: string): [number, number, number] {
  const [y, m, d] = day.split('-').map(Number)
  return [y, m, d]
}

function isValidDay(day: string): boolean {
  const [y, m, d] = parseDay(day)
  const date = new Date(y, m - 1, d)
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d
}

const daySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isValidDay)

export const timeFilterSearchSchema = z.object({
  range: z.enum(TIME_RANGE_PRESETS).optional().catch(undefined),
  from: daySchema.optional().catch(undefined),
  to: daySchema.optional().catch(undefined),
  hideEmpty: z.boolean().optional().catch(undefined),
})
export type TimeFilterSearch = z.infer<typeof timeFilterSearchSchema>

export const timeRangeSchema = timeFilterSearchSchema.pick({ range: true, from: true, to: true })
export type TimeRangeParams = z.infer<typeof timeRangeSchema>

export interface ResolvedTimeRange {
  startMs: number
  endMs: number
  startDay: string
  endDay: string
}

/** Local YYYY-MM-DD of a timestamp; '0000-01-01' for -Infinity. */
export function toLocalDay(ms: number): string {
  if (ms === -Infinity) return '0000-01-01'
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function dayStartMs(day: string): number {
  const [y, m, d] = parseDay(day)
  return new Date(y, m - 1, d).getTime()
}

function dayEndMs(day: string): number {
  const [y, m, d] = parseDay(day)
  return new Date(y, m - 1, d + 1).getTime() - 1
}

function makeRange(startMs: number, endMs: number): ResolvedTimeRange {
  return { startMs, endMs, startDay: toLocalDay(startMs), endDay: toLocalDay(endMs) }
}

/**
 * Resolves URL time params to absolute bounds in the server's local TZ.
 * Presets are rolling windows ending now ('24h' = last 24 hours); custom
 * from/to are local day bounds. Custom wins over a preset. Returns null for "all time".
 */
export function resolveTimeRange(
  params: TimeRangeParams,
  now: Date = new Date(),
): ResolvedTimeRange | null {
  let { from, to } = params
  const nowMs = now.getTime()

  if (from || to) {
    if (from && to && from > to) [from, to] = [to, from]
    const startMs = from ? dayStartMs(from) : -Infinity
    const endMs = to ? dayEndMs(to) : nowMs
    return makeRange(startMs, endMs)
  }

  if (params.range && params.range !== 'all') {
    return makeRange(nowMs - PRESET_DAYS[params.range] * DAY_MS, nowMs)
  }

  return null
}

/** A session is in range if its activity window overlaps the range. */
export function isSessionInRange(
  s: { startedAt: string; lastActiveAt: string },
  r: ResolvedTimeRange,
): boolean {
  return Date.parse(s.startedAt) <= r.endMs && Date.parse(s.lastActiveAt) >= r.startMs
}

export function isDayInRange(day: string, r: ResolvedTimeRange): boolean {
  return r.startDay <= day && day <= r.endDay
}

/** Session duration clipped to the range; full duration when unranged. Never negative. */
export function clipDurationMs(
  s: { startedAt: string; lastActiveAt: string },
  r: ResolvedTimeRange | null,
): number {
  const start = Date.parse(s.startedAt)
  const end = Date.parse(s.lastActiveAt)
  const ms = r ? Math.min(end, r.endMs) - Math.max(start, r.startMs) : end - start
  return Number.isFinite(ms) ? Math.max(0, ms) : 0
}

/** IANA zone used for local-day bucketing (server and browser are the same machine). */
export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time'
}

/** Normalized time params for stable query keys (no undefined-valued keys). */
export function pickTimeRange(search: Partial<TimeFilterSearch>): TimeRangeParams {
  const { range, from, to } = search
  if (from || to) {
    return { ...(from ? { from } : {}), ...(to ? { to } : {}) }
  }
  if (range && range !== 'all') return { range }
  return {}
}

/** Applies a filter-bar patch to the current search, clearing conflicting keys. */
export function buildFilterSearch(
  prev: Record<string, unknown>,
  patch: Partial<TimeFilterSearch>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...prev, ...patch }

  if ('range' in patch) {
    next.from = undefined
    next.to = undefined
    if (patch.range === 'all') next.range = undefined
  }
  if ('from' in patch || 'to' in patch) {
    next.range = undefined
    if ('from' in patch && !patch.from) next.from = undefined
    if ('to' in patch && !patch.to) next.to = undefined
  }
  if (patch.hideEmpty === false) next.hideEmpty = undefined
  if ('page' in prev) next.page = 1

  return next
}
