import * as fs from 'node:fs'
import * as readline from 'node:readline'
import { safeParse } from './session-parser'
import type { SessionSummary } from './types'
import { activeDurationMs } from '@/lib/utils/active-time'

export type SessionCounts = Pick<
  SessionSummary,
  'messageCount' | 'userMessageCount' | 'assistantMessageCount' | 'toolCallCount' | 'activeDurationMs'
> & { outputTokens: number; title: string | null }

/**
 * Full-file counts for a session JSONL in one streaming pass.
 * Count definitions match parseSummary (which only samples head/tail lines).
 * outputTokens keeps the largest usage.output_tokens per requestId, since one
 * API request spans several lines and later lines can carry a larger count.
 */
export async function countSessionFile(filePath: string): Promise<SessionCounts> {
  let messageCount = 0
  let userMessageCount = 0
  let assistantMessageCount = 0
  let toolCallCount = 0
  let unkeyedOutputTokens = 0
  let title: string | null = null
  const maxOutputByRequest = new Map<string, number>()
  const timestampsMs: number[] = []

  const stream = fs.createReadStream(filePath, { encoding: 'utf-8' })
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })

  for await (const line of rl) {
    const msg = safeParse(line)
    if (!msg) continue

    // 'custom-title' isn't in RawJsonlMessage's type union; last record wins (sessionId ignored: forks copy the parent's)
    const custom = msg as { type: string; customTitle?: unknown }
    if (custom.type === 'custom-title' && typeof custom.customTitle === 'string') title = custom.customTitle.trim() || null

    if (msg.type === 'user' || msg.type === 'assistant' || msg.type === 'system') {
      messageCount++
      // Same record set as messageCount / ledger messages
      if (msg.timestamp) timestampsMs.push(Date.parse(msg.timestamp))
    }
    if (msg.type === 'user') userMessageCount++
    if (msg.type !== 'assistant') continue

    assistantMessageCount++
    const content = msg.message?.content
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block.type === 'tool_use') toolCallCount++
      }
    }

    const tokens = msg.message?.usage?.output_tokens ?? 0
    if (msg.requestId) {
      maxOutputByRequest.set(msg.requestId, Math.max(maxOutputByRequest.get(msg.requestId) ?? 0, tokens))
    } else {
      unkeyedOutputTokens += tokens
    }
  }

  let outputTokens = unkeyedOutputTokens
  for (const tokens of maxOutputByRequest.values()) outputTokens += tokens

  return {
    messageCount,
    userMessageCount,
    assistantMessageCount,
    toolCallCount,
    activeDurationMs: activeDurationMs(timestampsMs),
    outputTokens,
    title,
  }
}
