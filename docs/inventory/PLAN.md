# Inventory: implementation plan

See FINDINGS.md for the sources and DECISIONS.md for the choices made.

## Shared core (`packages/core/src/inventory.ts`, pure, no host globals)

```ts
export type InventoryKind = 'skill' | 'agent' | 'mcp'
export type InventoryScope = 'builtin' | 'managed' | 'user' | 'project' | 'local' | 'plugin' | 'unknown'

export interface InventoryIO {
  readText(path: string): Promise<string | null>          // null when missing/unreadable
  listDir(path: string): Promise<{ name: string; isDir: boolean }[]> // [] when missing
}

export interface InventoryContext {
  projectPath: string      // absolute project dir ('' = global only)
  home: string             // user home
  managedDir: string | null
  now: string              // ISO time, shown as "configured now"
}

export interface InventoryItem {
  kind: InventoryKind
  name: string             // invocable name (plugin items: 'plugin:name')
  scope: InventoryScope
  source: string           // file path, plugin id (name@marketplace) or 'built-in'
  plugin?: { id: string; enabledIn: 'user' | 'project' | 'local' | 'managed' }
  state: 'enabled' | 'disabled' | 'pending' | 'shadowed'
  stateReason?: string     // e.g. 'disabledMcpjsonServers', 'overridden by user skill'
  shadowedBy?: { scope: InventoryScope; source: string }
  mcp?: { transport: 'stdio' | 'http' | 'sse' | 'ws' | 'sdk' | 'unknown'; endpoint: string; toolPrefix: string }
  description?: string
}

export interface Inventory { items: InventoryItem[]; resolvedAt: string; warnings: string[] }

export function resolveInventory(io: InventoryIO, ctx: InventoryContext): Promise<Inventory>
export function mcpServerOfTool(toolName: string, items: InventoryItem[]): string | null
export function extractAvailability(lines: Iterable<string>): SessionAvailability | null (also via accumulator)
export function extractUsage(detail: SessionDetail): UsageEntry[]
export function joinInventory(inv, availability, usage): InventoryRow[]
```

Precedence: skills managed > user > project; agents managed > project > user > plugin, project/user
override built-ins; MCP managed > local > project > user > plugin (plugins deduped by endpoint).
Shadowed items stay in the list with `state: 'shadowed'` and `shadowedBy`.

MCP redaction: `endpoint` is `host` for URL transports and the command's basename for stdio.
`env`, `headers`, args, URL paths/queries/userinfo are never read into the result.

Availability: `SessionDetail.availability?` gets filled by the session accumulator from
`skill_listing`, `agent_listing_delta`, `deferred_tools_delta`, `mcp_instructions_delta`,
`api-request-shape`. Absent = not recorded.

Usage per item: count, firstUse, lastUse, attributed tokens (from `attributionSkill`,
`attributionMcpServer`, subagent totals) and cost via `calculateRequestsCost`.

## Web app
- Server fn `getSessionInventory(sessionId)`, `getProjectInventory(projectPath, n=20)`,
  `getGlobalInventory()` in `features/inventory/inventory.api.ts`, node fs `InventoryIO`.
- Session detail: tab bar Overview | Inventory (`?tab=inventory`). Inventory tab: Used table,
  Available table, kind + scope filters, scope badges, "configured now" timestamp, availability
  source note.
- `/inventory` route: global view (user + plugin items, which projects used each); with
  `?project=` the project matrix (items × last N sessions) and "unused but loaded".
- Privacy mode: anonymize paths and project names via existing `anonymize.ts`.

## Mod
- `/inventory` command → pane `session-dashboard-inventory`, compact Text/Box view: Used rows
  then Available rows grouped by kind, scope tag per row. Reads config through `$.fs`.

## Tests
Synthetic fixtures under `packages/core/test/fixtures/inventory/` built in-test (in-memory IO):
each scope, precedence conflicts, plugin-namespaced skills, MCP name mapping (incl. plugin
sanitizing), disabled/pending servers, credential redaction, session without availability.
