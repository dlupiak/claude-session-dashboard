import * as fs from 'node:fs'
import * as readline from 'node:readline'
import { safeParse, extractToolResultText } from './session-parser'
import type { SessionError } from './types'

/** Lines without any of these substrings cannot carry an error or a tool name, so they are never parsed. */
const PREFILTER = ['"is_error":true', '"level":"error"', '"type":"tool_use"', '"isApiErrorMessage":true']

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

type ResultBlock = Parameters<typeof extractToolResultText>[0]

/** JSONL is untrusted: keep only string text so extractToolResultText can only return strings. */
function sanitizeResultBlock(block: ResultBlock): ResultBlock {
  const { content } = block
  return {
    text: str(block.text),
    content: Array.isArray(content)
      ? content.filter((b) => b?.type === 'text' && typeof b.text === 'string')
      : str(content),
  }
}

/**
 * Streaming, error-only pass over a session JSONL.
 * Returns tool_result errors (with resolved toolName), system error lines and final API failures.
 * An API retry chain (api_error attempts linked by parentUuid, plus its final
 * isApiErrorMessage record) becomes ONE error with `retries` set.
 * Never throws: a missing or unreadable file yields [].
 */
export async function parseSessionErrors(filePath: string): Promise<SessionError[]> {
  const errors: SessionError[] = []
  const toolNameById = new Map<string, string>()
  // uuid of the latest attempt of an open retry episode -> episode
  const episodes = new Map<string, { index: number; attempt: number }>()

  try {
    const stream = fs.createReadStream(filePath, { encoding: 'utf-8' })
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })

    for await (const line of rl) {
      if (!PREFILTER.some((p) => line.includes(p))) continue
      const msg = safeParse(line)
      if (!msg) continue
      // Records without a timestamp cannot be placed on the timeline; skip them.
      const timestamp = str(msg.timestamp)
      if (!timestamp) continue

      // RawJsonlMessage does not type these fields (and types `error` as an object); read them untyped.
      const raw = msg as unknown as Record<string, unknown>
      const uuid = str(msg.uuid)
      const parentUuid = str(msg.parentUuid)

      if (msg.type === 'system') {
        if (msg.level !== 'error') continue
        const type = str(msg.subtype) ?? 'system'
        if (type === 'api_error') {
          const attempt = num(raw.retryAttempt)
          const open = parentUuid ? episodes.get(parentUuid) : undefined
          if (open && parentUuid && attempt !== undefined && attempt > open.attempt) {
            errors[open.index].retries = attempt
            episodes.delete(parentUuid)
            if (uuid) episodes.set(uuid, { index: open.index, attempt })
            continue
          }
          if (uuid) episodes.set(uuid, { index: errors.length, attempt: attempt ?? 0 })
        }
        errors.push({
          timestamp,
          message:
            str(msg.error?.formatted) ??
            str(msg.error?.message) ??
            str(msg.slug) ??
            str(msg.subtype) ??
            'Unknown error',
          type,
          toolName: undefined,
          uuid,
          retries: type === 'api_error' ? num(raw.retryAttempt) : undefined,
        })
        continue
      }

      if (msg.type === 'assistant' && raw.isApiErrorMessage === true) {
        const text = Array.isArray(msg.message?.content)
          ? extractToolResultText(sanitizeResultBlock({ content: msg.message.content }))
          : undefined
        const message = text || str(raw.error) || 'API error'
        const open = parentUuid ? episodes.get(parentUuid) : undefined
        if (open && parentUuid) {
          errors[open.index].message = message
          episodes.delete(parentUuid)
        } else {
          errors.push({ timestamp, uuid, type: 'api_error', message, toolName: undefined })
        }
        continue
      }

      const content = msg.message?.content
      if (!Array.isArray(content)) continue
      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        if (msg.type === 'assistant' && block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
          toolNameById.set(block.id, block.name)
        } else if (msg.type === 'user' && block.type === 'tool_result' && block.is_error === true) {
          errors.push({
            timestamp,
            message: extractToolResultText(sanitizeResultBlock(block)) || 'Unknown error',
            type: 'tool_result',
            toolName: typeof block.tool_use_id === 'string' ? toolNameById.get(block.tool_use_id) : undefined,
            uuid,
            toolUseId: str(block.tool_use_id),
          })
        }
      }
    }
  } catch {
    return []
  }

  return errors
}
