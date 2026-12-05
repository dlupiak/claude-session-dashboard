import type { SessionEvent } from '@/lib/parsers/types'

/**
 * Shorten long MCP tool names for display.
 * e.g. "mcp__plugin_playwright_playwright__browser_navigate" → "browser_navigate"
 * e.g. "mcp__plugin_context7_context7__resolve-library-id" → "resolve-library-id"
 */
export function shortenToolName(name: string): string {
  // MCP plugin tools: mcp__plugin_{plugin}_{provider}__{action}
  const mcpMatch = name.match(/^mcp__[^_]+_[^_]+_[^_]+__(.+)$/)
  if (mcpMatch) return mcpMatch[1]
  return name
}

const TOOL_COLORS: Record<string, string> = {
  // File reading
  Read: '#e09070', // brand-400
  Grep: '#e09070',
  Glob: '#e09070',

  // File writing
  Write: '#34d399', // emerald-400
  Edit: '#34d399',
  NotebookEdit: '#34d399',

  // Shell execution
  Bash: '#fbbf24', // amber-400

  // Agent dispatch
  Task: '#818cf8', // indigo-400
  TaskCreate: '#c084fc', // purple-400
  TaskUpdate: '#c084fc',
  TaskList: '#c084fc',
  TaskGet: '#c084fc',

  // Skill invocation
  Skill: '#fcd34d', // amber-300

  // Web access
  WebSearch: '#22d3ee', // cyan-400
  WebFetch: '#22d3ee',

  // Plan mode
  EnterPlanMode: '#f472b6', // pink-400
  ExitPlanMode: '#f472b6',

  // User interaction
  AskUserQuestion: '#a78bfa', // violet-400
}

/** Marker colors per session event kind */
export const EVENT_COLORS: Record<SessionEvent['kind'], string> = {
  'pull-request': '#34d399', // emerald-400
  compaction: '#38bdf8', // sky-400
  refusal: '#fbbf24', // amber-400
  'hook-failure': '#fb7185', // rose-400
}

export const EVENT_KIND_LABELS: Record<SessionEvent['kind'], string> = {
  'pull-request': 'Pull request',
  compaction: 'Compaction',
  refusal: 'Refusal fallback',
  'hook-failure': 'Hook failure',
}

const DEFAULT_COLOR = '#9ca3af' // gray-400

export function getToolColor(toolName: string): string {
  return TOOL_COLORS[toolName] ?? DEFAULT_COLOR
}

export function getToolColorClass(toolName: string): string {
  const colorMap: Record<string, string> = {
    '#e09070': 'text-brand-400',
    '#34d399': 'text-emerald-400',
    '#fbbf24': 'text-amber-400',
    '#818cf8': 'text-indigo-400',
    '#c084fc': 'text-purple-400',
    '#fcd34d': 'text-amber-300',
    '#22d3ee': 'text-cyan-400',
    '#f472b6': 'text-pink-400',
    '#a78bfa': 'text-violet-400',
    '#9ca3af': 'text-gray-400',
  }
  const hex = getToolColor(toolName)
  return colorMap[hex] ?? 'text-gray-400'
}
