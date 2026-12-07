import type { ContextCategoryGroup, ContextUsageItem, ContextUsageReport, RawJsonlMessage } from './types'

/** "10.3k" -> 10300, "1m" -> 1000000, "~40" -> 40, "1,234" -> 1234; anything else -> null. */
export function parseTokenCell(s: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(s.trim().replace(/^~/, '').replace(/,/g, ''))
  if (!m) return null
  const mult = m[2]?.toLowerCase() === 'm' ? 1e6 : m[2] ? 1e3 : 1
  return Math.round(parseFloat(m[1]!) * mult)
}

const USED_NAMES = new Set([
  'system prompt',
  'system tools',
  'mcp tools',
  'mcp server instructions',
  'custom agents',
  'memory files',
  'skills',
  'messages',
])
const GROUPS = new Set<string>(['used', 'deferred', 'free', 'buffer'])

function classify(name: string, kind?: string): ContextCategoryGroup | null {
  const n = name.trim().toLowerCase()
  if (USED_NAMES.has(n)) return 'used'
  if (/\(deferred\)$/.test(n)) return 'deferred'
  if (n === 'free space') return 'free'
  if (n === 'autocompact buffer') return 'buffer'
  return kind && GROUPS.has(kind) ? (kind as ContextCategoryGroup) : null
}

interface StructuredContextUsage {
  total_tokens: number
  raw_max_tokens: number
  categories: Array<{ name: string; tokens: number; kind?: string }>
  model?: string
  percentage?: number
  memory_files?: Array<{ path: string; tokens: number }>
  skills?: Array<{ name: string; tokens: number }>
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isOpt = (v: unknown, guard: (x: unknown) => boolean): boolean => v === undefined || guard(v)
const isStr = (v: unknown): v is string => typeof v === 'string'

/** Array (absent allowed) of objects whose `label` key is a string and `tokens` a number; extra keys allowed. */
function isItemArray(v: unknown, label: string): boolean {
  return v === undefined || (Array.isArray(v) && v.every((x) => isRecord(x) && isStr(x[label]) && isNum(x.tokens)))
}

/** Structured `contextUsage` of a /context record (extra keys allowed). Same acceptance as the former zod schema. */
function isStructuredContextUsage(v: unknown): v is StructuredContextUsage {
  if (!isRecord(v)) return false
  const { total_tokens: total, raw_max_tokens: max, categories } = v
  return (
    isNum(total) && total >= 0 &&
    isNum(max) && max > 0 &&
    Array.isArray(categories) && categories.length >= 1 &&
    categories.every((c) => isRecord(c) && isStr(c.name) && isNum(c.tokens) && isOpt(c.kind, isStr)) &&
    isOpt(v.model, isStr) &&
    isOpt(v.percentage, isNum) &&
    isItemArray(v.memory_files, 'path') &&
    isItemArray(v.skills, 'name')
  )
}

type Category = ContextUsageReport['categories'][number]

function sortedItems(items: ContextUsageItem[]): ContextUsageItem[] | undefined {
  return items.length ? [...items].sort((a, b) => b.tokens - a.tokens) : undefined
}

function stripMarkup(text: string): string[] {
  return text
    .replace(/<\/?local-command-stdout>/g, '')
    .replace(/\x1b\[[0-9;]*m/g, '') // eslint-disable-line no-control-regex
    .split('\n')
}

/** Trimmed cells of the markdown table under the heading (header row included, separators skipped). */
function tableRows(lines: string[], heading: RegExp): string[][] | null {
  const start = lines.findIndex((l) => heading.test(l.trim()))
  if (start < 0) return null
  const rows: string[][] = []
  let i = start + 1
  while (i < lines.length && lines[i]!.trim() === '') i++ // blank lines between heading and table
  for (; i < lines.length; i++) {
    const l = lines[i]!.trim()
    if (!l.startsWith('|')) break
    if (/^\|[\s\-|:]+\|$/.test(l)) continue
    rows.push(l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()))
  }
  return rows
}

/** Memory Files / Skills sub-table: label = first non-tokens column that isn't Type/Source. */
function subTable(lines: string[], heading: RegExp, labelHeader: RegExp): ContextUsageItem[] | undefined {
  const rows = tableRows(lines, heading)
  if (!rows?.length) return undefined
  const header = rows[0]!
  const tokIdx = header.findIndex((h) => /^tokens$/i.test(h))
  const labelIdx = header.findIndex((h) => labelHeader.test(h))
  if (tokIdx < 0 || labelIdx < 0) return undefined
  const items: ContextUsageItem[] = []
  for (const row of rows.slice(1)) {
    const tokens = parseTokenCell(row[tokIdx] ?? '')
    if (tokens !== null && row[labelIdx]) items.push({ label: row[labelIdx], tokens })
  }
  return sortedItems(items)
}

function markdownSubTables(lines: string[]): Pick<ContextUsageReport, 'memoryFiles' | 'skills'> {
  return {
    memoryFiles: subTable(lines, /^###\s*Memory Files$/i, /^path$/i),
    skills: subTable(lines, /^###\s*Skills$/i, /^skill$/i),
  }
}

function fromMarkdown(timestamp: string, contentText: string): ContextUsageReport | null {
  const lines = stripMarkup(contentText)
  const text = lines.join('\n')
  const totals = /\*\*Tokens:\*\*\s*([\d.,]+[km]?)\s*\/\s*([\d.,]+[km]?)\s*\((\d+(?:\.\d+)?)%\)/i.exec(text)
  if (!totals) return null
  const totalTokens = parseTokenCell(totals[1]!)
  const maxTokens = parseTokenCell(totals[2]!)
  if (totalTokens === null || !maxTokens || maxTokens <= 0) return null

  const categories: Category[] = []
  for (const row of tableRows(lines, /^###\s*Estimated usage by category$/i) ?? []) {
    const name = row[0] ?? ''
    if (/^category$/i.test(name)) continue
    const tokens = parseTokenCell(row[1] ?? '')
    const group = classify(name)
    if (tokens !== null && group) categories.push({ name, tokens, group })
  }
  if (!categories.length) return null

  return {
    timestamp,
    model: /\*\*Model:\*\*\s*(\S+)/.exec(text)?.[1],
    totalTokens,
    maxTokens,
    percentage: parseFloat(totals[3]!),
    categories,
    ...markdownSubTables(lines),
  }
}

/** Parse a `/context` record: structured `contextUsage` first, markdown content as fallback. Never throws. */
export function parseContextSnapshot(msg: RawJsonlMessage, contentText: string): ContextUsageReport | null {
  return parseContextSnapshotWithSource(msg, contentText)?.report ?? null
}

function markdownSource(timestamp: string, contentText: string): ParsedSnapshot | null {
  const report = fromMarkdown(timestamp, contentText)
  return report && { report, structured: false }
}

export interface ParsedSnapshot {
  report: ContextUsageReport
  /** true when the report came from the structured `contextUsage` field */
  structured: boolean
}

/** Same as parseContextSnapshot, plus which path produced the report. Never throws. */
export function parseContextSnapshotWithSource(msg: RawJsonlMessage, contentText: string): ParsedSnapshot | null {
  try {
    const timestamp = msg.timestamp ?? ''
    const u = msg.contextUsage
    if (!isStructuredContextUsage(u)) return markdownSource(timestamp, contentText)

    const categories: Category[] = []
    for (const c of u.categories) {
      const group = classify(c.name, c.kind)
      if (group) categories.push({ name: c.name, tokens: c.tokens, group })
    }
    if (!categories.length) return markdownSource(timestamp, contentText)
    const report: ContextUsageReport = {
      timestamp,
      model: u.model,
      totalTokens: u.total_tokens,
      maxTokens: u.raw_max_tokens,
      percentage: u.percentage ?? Math.round((u.total_tokens / u.raw_max_tokens) * 100),
      categories,
    }
    if (u.memory_files || u.skills) {
      report.memoryFiles = sortedItems((u.memory_files ?? []).map((f) => ({ label: f.path, tokens: f.tokens })))
      report.skills = sortedItems((u.skills ?? []).map((s) => ({ label: s.name, tokens: s.tokens })))
    } else {
      Object.assign(report, markdownSubTables(stripMarkup(contentText)))
    }
    return { report, structured: true }
  } catch {
    return null
  }
}

/**
 * Added/removed lines of an Edit/Write/MultiEdit `toolUseResult`, decided by shape (no tool-name filter).
 * A Write create carries `structuredPatch: []`, so `create` + `content` is checked first. Null when not an edit result.
 */
export function countPatchLines(toolUseResult: unknown): { added: number; removed: number } | null {
  if (typeof toolUseResult !== 'object' || toolUseResult === null) return null
  const r = toolUseResult as { type?: unknown; content?: unknown; structuredPatch?: unknown }
  if (r.type === 'create' && typeof r.content === 'string') {
    return { added: lineCount(r.content), removed: 0 }
  }
  if (!Array.isArray(r.structuredPatch)) return null
  let added = 0
  let removed = 0
  for (const hunk of r.structuredPatch as unknown[]) {
    const lines = (hunk as { lines?: unknown } | null)?.lines
    if (!Array.isArray(lines)) continue
    for (const l of lines) {
      if (typeof l !== 'string') continue
      if (l.startsWith('+')) added++
      else if (l.startsWith('-')) removed++
    }
  }
  return { added, removed }
}

/** '' -> 0; a trailing newline doesn't start a new line. */
function lineCount(s: string): number {
  return s === '' ? 0 : s.split('\n').length - (s.endsWith('\n') ? 1 : 0)
}

function stringEdit(e: unknown): { added: number; removed: number } | null {
  const { old_string: o, new_string: n } = (e ?? {}) as { old_string?: unknown; new_string?: unknown }
  return typeof o === 'string' && typeof n === 'string' ? { added: lineCount(n), removed: lineCount(o) } : null
}

/**
 * Estimated added/removed lines from an Edit/MultiEdit/Write tool_use input, for results that carry
 * no `toolUseResult` (subagent transcripts). Edit with replace_all counts one occurrence; Write counts
 * all content as added (an overwrite's removed lines are unknown). Null for other tools/malformed input.
 */
export function estimateEditLines(toolName: string, input: unknown): { added: number; removed: number } | null {
  if (typeof input !== 'object' || input === null) return null
  const i = input as { edits?: unknown; content?: unknown }
  if (toolName === 'Edit') return stringEdit(i)
  if (toolName === 'Write') return typeof i.content === 'string' ? { added: lineCount(i.content), removed: 0 } : null
  if (toolName !== 'MultiEdit' || !Array.isArray(i.edits)) return null
  let added = 0
  let removed = 0
  for (const e of i.edits as unknown[]) {
    const r = stringEdit(e)
    if (!r) return null
    added += r.added
    removed += r.removed
  }
  return { added, removed }
}
