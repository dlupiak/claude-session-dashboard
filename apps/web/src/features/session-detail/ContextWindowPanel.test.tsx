import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import type { ContextUsageReport, ContextWindowData, TokenUsage } from '@/lib/parsers/types'
import { ContextWindowPanel } from './ContextWindowPanel'

const TOKENS: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 }

const REPORTED: ContextUsageReport = {
  timestamp: '2026-12-05T13:26:00Z',
  model: 'claude-opus-5-5',
  totalTokens: 186900,
  maxTokens: 1000000,
  percentage: 19,
  categories: [
    { name: 'System prompt', tokens: 10340, group: 'used' },
    { name: 'Messages', tokens: 117753, group: 'used' },
    { name: 'MCP tools (deferred)', tokens: 261039, group: 'deferred' },
    { name: 'Free space', tokens: 780105, group: 'free' },
    { name: 'Autocompact buffer', tokens: 33000, group: 'buffer' },
  ],
  memoryFiles: [{ label: '/u/CLAUDE.md', tokens: 510 }],
  skills: Array.from({ length: 12 }, (_, i) => ({ label: `skill-${i}`, tokens: 100 - i })),
}

function window(reported?: ContextUsageReport): ContextWindowData {
  return {
    contextLimit: 1000000,
    modelName: 'claude-opus-5-5',
    firstRequestSize: 20000,
    currentContextSize: 212000,
    messagesEstimate: 192000,
    freeSpace: 788000,
    usagePercent: 21,
    // One snapshot: estimate exists, sparkline (needs 2+) stays out of jsdom
    snapshots: [{ turnIndex: 0, timestamp: '2026-12-05T13:30:00Z', contextSize: 212000, outputTokens: 0 }],
    compactions: [],
    ...(reported && { reported }),
  }
}

describe('ContextWindowPanel with /context snapshot', () => {
  it('headline from snapshot', () => {
    render(<ContextWindowPanel contextWindow={window(REPORTED)} tokens={TOKENS} />)
    expect(screen.getByText('186.9K')).toBeTruthy()
    expect(screen.getByText('(19%)')).toBeTruthy()
  })

  it('labels source and shows latest estimate', () => {
    render(<ContextWindowPanel contextWindow={window(REPORTED)} tokens={TOKENS} />)
    expect(screen.getByText(/from \/context at/)).toBeTruthy()
    expect(screen.getByText(/context may have grown since/)).toBeTruthy()
    expect(screen.getByText(/Latest estimate ~212\.0K/)).toBeTruthy()
    expect(screen.queryByText('~estimated from token usage')).toBeNull()
  })

  it('no latest estimate line when the window was built from the snapshot alone', () => {
    render(<ContextWindowPanel contextWindow={{ ...window(REPORTED), snapshots: [] }} tokens={TOKENS} />)
    expect(screen.queryByText(/Latest estimate/)).toBeNull()
  })

  it('shows used, free and buffer rows', () => {
    render(<ContextWindowPanel contextWindow={window(REPORTED)} tokens={TOKENS} />)
    for (const name of ['System prompt', 'Messages', 'Free space', 'Autocompact buffer']) {
      expect(screen.getByText(name)).toBeTruthy()
    }
  })

  it('deferred shown separately, never as a row', () => {
    render(<ContextWindowPanel contextWindow={window(REPORTED)} tokens={TOKENS} />)
    expect(screen.getByText(/Deferred \(not loaded\):.*MCP tools 261\.0K/)).toBeTruthy()
    expect(screen.queryByText('MCP tools (deferred)')).toBeNull()
  })

  it('privacy mode shows only memory file basenames', () => {
    const report = { ...REPORTED, memoryFiles: [{ label: '/Users/jane/proj/CLAUDE.md', tokens: 510 }] }
    render(<ContextWindowPanel contextWindow={window(report)} tokens={TOKENS} privacyMode />)
    fireEvent.click(screen.getByRole('button', { name: /Memory files/ }))
    expect(screen.getByText('CLAUDE.md')).toBeTruthy()
    expect(screen.queryByText(/jane/)).toBeNull()
    expect(screen.queryByTitle(/jane/)).toBeNull()
  })

  it('shows full memory file paths without privacy mode', () => {
    render(<ContextWindowPanel contextWindow={window(REPORTED)} tokens={TOKENS} />)
    fireEvent.click(screen.getByRole('button', { name: /Memory files/ }))
    expect(screen.getByText('/u/CLAUDE.md')).toBeTruthy()
  })

  it('sub-tables collapsed, top 10 when opened', () => {
    render(<ContextWindowPanel contextWindow={window(REPORTED)} tokens={TOKENS} />)
    expect(screen.getByRole('button', { name: /Memory files \(1\)/ })).toBeTruthy()
    const skills = screen.getByRole('button', { name: /Skills \(12\)/ })
    expect(screen.queryByText('skill-0')).toBeNull()
    fireEvent.click(skills)
    expect(screen.getAllByText(/^skill-\d+$/)).toHaveLength(10)
    expect(screen.queryByText('skill-11')).toBeNull()
  })
})

describe('ContextWindowPanel without snapshot', () => {
  it('estimate UI unchanged', () => {
    render(<ContextWindowPanel contextWindow={window()} tokens={TOKENS} />)
    expect(screen.getByText('~estimated from token usage')).toBeTruthy()
    expect(screen.getByText('212.0K')).toBeTruthy()
    expect(screen.queryByText(/Latest estimate/)).toBeNull()
  })
})
