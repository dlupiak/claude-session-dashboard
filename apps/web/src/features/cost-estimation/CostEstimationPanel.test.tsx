import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { TokenUsage } from '@/lib/parsers/types'
import { CostEstimationPanel } from './CostEstimationPanel'
import type { CostBreakdown } from './cost-estimation.types'

const COST: CostBreakdown = {
  totalUSD: 1.5,
  byModel: {},
  byCategory: { input: 0.5, output: 1, cacheRead: 0, cacheWrite: 0, webSearch: 0 },
}

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}))

vi.mock('./useSessionCost', () => ({
  useSessionCost: () => ({ cost: COST, cacheWrite1h: 0, isLoading: false }),
}))

const TOKENS: Record<string, TokenUsage> = {
  'claude-opus-4-6': { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
}

describe('CostEstimationPanel request count', () => {
  it('shows the request count when there are requests', () => {
    render(<CostEstimationPanel tokensByModel={TOKENS} apiCalls={7} />)
    expect(screen.getByText('req', { exact: false })).toBeTruthy()
  })

  it('hides the request count when apiCalls is 0', () => {
    render(<CostEstimationPanel tokensByModel={TOKENS} apiCalls={0} />)
    expect(screen.queryByText('req', { exact: false })).toBeNull()
  })
})

describe('CostEstimationPanel lines note', () => {
  const NOTE = 'Edit/Write results; subagent edits estimated from tool inputs; Bash edits not counted'

  it('mentions subagent estimation when lines are estimated', () => {
    render(<CostEstimationPanel tokensByModel={TOKENS} linesChanged={{ added: 5, removed: 1, estimated: true }} />)
    expect(screen.getByText(NOTE, { exact: false })).toBeTruthy()
    expect(screen.getByTitle(NOTE)).toBeTruthy()
  })

  it('keeps the plain note when lines are exact', () => {
    render(<CostEstimationPanel tokensByModel={TOKENS} linesChanged={{ added: 5, removed: 1 }} />)
    expect(screen.queryByText(NOTE, { exact: false })).toBeNull()
  })
})
