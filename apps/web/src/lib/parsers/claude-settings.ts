import * as fs from 'node:fs'
import { getClaudeSettingsPath } from '@/lib/utils/claude-path'

/**
 * modelSettings.<model>.autoCompactWindow from Claude Code's settings.json (read-only).
 * Model ids are matched without a trailing `[...]` suffix or `-YYYYMMDD` date.
 */
export async function readAutoCompactWindow(
  modelName: string,
  settingsPath: string = getClaudeSettingsPath(),
): Promise<number | undefined> {
  try {
    const settings: unknown = JSON.parse(await fs.promises.readFile(settingsPath, 'utf-8'))
    const id = modelName.replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '')
    const value: unknown = (
      settings as { modelSettings?: Record<string, { autoCompactWindow?: unknown } | undefined> }
    )?.modelSettings?.[id]?.autoCompactWindow
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
  } catch {
    return undefined
  }
}
