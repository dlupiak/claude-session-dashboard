import { createServerFn } from '@tanstack/react-start'
import { extractProjectName } from '@/lib/utils/claude-path'
import { parseDetail } from '@/lib/parsers/session-parser'
import { readAutoCompactWindow } from '@/lib/parsers/claude-settings'
import { findSessionFile } from './find-session-file'

export const getSessionDetail = createServerFn({ method: 'GET' })
  .validator((input: { sessionId: string; projectPath: string }) => input)
  .handler(async ({ data }) => {
    const filePath = await findSessionFile(data.sessionId, data.projectPath)
    if (!filePath) {
      throw new Error(`Session not found: ${data.sessionId}`)
    }

    const projectName = extractProjectName(data.projectPath)
    const detail = await parseDetail(filePath.path, data.sessionId, data.projectPath, projectName)
    if (detail.contextWindow) {
      const autoCompactWindow = await readAutoCompactWindow(detail.contextWindow.modelName)
      if (autoCompactWindow !== undefined) detail.contextWindow.autoCompactWindow = autoCompactWindow
    }
    return detail
  })
