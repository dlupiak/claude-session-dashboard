// Inventory (skills, agents, MCP servers) read through $.fs. Read-only: only $.fs read/list.
import type { EngineInterface } from 'claude-code'
import { managedDirFor, resolveInventory } from '../packages/core/src/inventory'
import type { Inventory, InventoryIO } from '../packages/core/src/inventory'

type Io = Pick<EngineInterface, 'fs' | 'env' | 'session' | 'clock'>

const CACHE_TTL_MS = 10_000
/** Resolving reads many files: one resolve per project path per 10 s. */
const cache = new Map<string, { at: number; inv: Promise<Inventory> }>()

const PLATFORMS: Record<string, string> = { macos: 'darwin', windows: 'win32', linux: 'linux', wsl: 'linux' }

function inventoryIO(io: Io): InventoryIO {
  return {
    // ponytail: a file over 4 MiB (a huge ~/.claude.json) rejects and reads as missing; read by ranges if that bites.
    readText: (path) => io.fs.read(path).catch(() => null),
    listDir: async (path) => {
      const entries = await io.fs.list(path).catch(() => [])
      return entries.map((e) => ({ name: e.name, isDir: e.kind === 'dir' }))
    },
  }
}

/** Today's config for `projectPath` ('' = global only), cached for 10 s. */
export async function loadInventory(io: Io, projectPath: string): Promise<Inventory> {
  const now = await io.clock.now()
  const hit = cache.get(projectPath)
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.inv
  const resolve = async (): Promise<Inventory> => {
    const [home, info] = await Promise.all([io.env.get('HOME'), io.session.info()])
    return resolveInventory(inventoryIO(io), {
      projectPath,
      home: home ?? '',
      managedDir: managedDirFor(PLATFORMS[info.platform ?? ''] ?? ''),
      now: new Date(now).toISOString(),
    })
  }
  const inv = resolve()
  cache.set(projectPath, { at: now, inv })
  inv.catch(() => cache.delete(projectPath))
  return inv
}
