// Client-safe helpers shared by inventory.server.ts and the views (no node imports).
import type { InventoryItem, InventoryKind, InventoryScope } from '@core/inventory'

export type MatrixCell = 'used' | 'listed' | 'none' | 'unknown'

export function rowKey(r: { kind: string; name: string }): string {
  return `${r.kind}:${r.name}`
}

export const SCOPES: InventoryScope[] = ['builtin', 'managed', 'user', 'project', 'local', 'plugin', 'unknown']
export const KINDS: InventoryKind[] = ['skill', 'agent', 'mcp']

/** Plugin id for plugin items, else the file path (anonymized by the caller). */
export function itemSource(item: InventoryItem, anonymizePath: (p: string) => string): string {
  return item.plugin ? item.plugin.id : item.source === 'built-in' ? item.source : anonymizePath(item.source)
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Privacy-mode text/path anonymizer: the project config dir prefix becomes `.../<projectLabel>`,
 * home user segments (`/Users/x`, `/home/x`, `C:\Users\x`) become `user`, anywhere in the text.
 */
export function anonymizeInventoryText(text: string, projectRoot: string, projectLabel: string): string {
  const out = projectRoot
    ? text.replace(new RegExp(`${escapeRe(projectRoot)}(?=$|[\\\\/\\s])`, 'g'), `.../${projectLabel}`)
    : text
  return out.replace(/(\/(?:Users|home)\/)[^/\s]+/g, '$1user').replace(/([A-Za-z]:\\Users\\)[^\\\s]+/gi, '$1user')
}

export interface InventoryFilter {
  kind: InventoryKind | 'all'
  hiddenScopes: InventoryScope[]
}

export function matchesFilter(r: { kind: InventoryKind; scope: InventoryScope }, f: InventoryFilter): boolean {
  return (f.kind === 'all' || r.kind === f.kind) && !f.hiddenScopes.includes(r.scope)
}
