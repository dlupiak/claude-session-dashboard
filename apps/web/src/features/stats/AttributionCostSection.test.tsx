import { describe, it, expect, vi } from 'vitest'
import { render, screen, within, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AttributionCostSection } from './AttributionCostSection'
import { DEFAULT_SETTINGS } from '@/features/settings/settings.types'
import type { TokenUsage } from '@/lib/parsers/types'

vi.mock('./stats.api', () => ({
  getAttributionUsage: vi.fn(),
  getMonthlyUsage: vi.fn(),
  getStats: vi.fn(),
}))
vi.mock('@/features/settings/settings.api', () => ({
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
}))

import { getAttributionUsage } from './stats.api'
import { getSettings } from '@/features/settings/settings.api'

const MODEL = 'claude-opus-5-5' // $20 / MTok output

function usage(outputTokens: number): TokenUsage {
  return { inputTokens: 0, outputTokens, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 }
}

function group(kind: 'skill' | 'plugin' | 'mcpServer', name: string, requests: number, outputTokens: number) {
  return { kind, name, requests, tokens: usage(outputTokens), tokensByModel: { [MODEL]: usage(outputTokens) } }
}

function data(overrides: Record<string, unknown> = {}) {
  return {
    skill: [group('skill', 'cheap-skill', 2, 100_000), group('skill', 'example-skill', 5, 2_000_000)],
    plugin: [group('plugin', 'demo-plugin', 3, 1_000_000)],
    mcpServer: [group('mcpServer', 'test-mcp', 7, 500_000)],
    totalRequests: 1000,
    attributedRequests: { skill: 7, plugin: 3, mcpServer: 7 },
    ...overrides,
  }
}

function setup(attribution: ReturnType<typeof data>) {
  vi.mocked(getAttributionUsage).mockResolvedValue(attribution as never)
  vi.mocked(getSettings).mockResolvedValue(DEFAULT_SETTINGS)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <AttributionCostSection timeRange={{}} />
    </QueryClientProvider>,
  )
}

function bodyRows(): string[][] {
  return Array.from(document.querySelectorAll('tbody tr')).map((tr) =>
    Array.from(tr.querySelectorAll('td')).map((td) => td.textContent ?? ''),
  )
}

describe('AttributionCostSection', () => {
  it('shows skills sorted by estimated cost with request and attribution counts', async () => {
    setup(data())
    await screen.findByText('example-skill')

    expect(bodyRows()).toEqual([
      ['example-skill', '5', '2.0M', '~$40.00'],
      ['cheap-skill', '2', '100.0K', '~$2.00'],
    ])
    expect(screen.getByText(/7 of 1,000 requests attributed/)).toBeTruthy()
  })

  it('sorts by cost, not by the order the server returned', async () => {
    // server sorts by tokens; a cheaper-per-token model must not outrank a pricier one
    const cheapModel = { ...group('skill', 'big-but-cheap', 1, 0), tokensByModel: { 'claude-haiku-4-5': usage(1_000_000) } }
    const pricey = group('skill', 'small-but-pricey', 1, 1_000_000)
    setup(data({ skill: [cheapModel, pricey] }))
    await screen.findByText('small-but-pricey')

    expect(bodyRows().map((r) => r[0])).toEqual(['small-but-pricey', 'big-but-cheap'])
  })

  it('switches kind: rows, column header and aria-pressed change', async () => {
    setup(data())
    await screen.findByText('example-skill')

    const skills = screen.getByRole('button', { name: 'Skills' })
    const plugins = screen.getByRole('button', { name: 'Plugins' })
    const mcp = screen.getByRole('button', { name: 'MCP servers' })
    expect(skills.getAttribute('aria-pressed')).toBe('true')
    expect(plugins.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(plugins)
    expect(bodyRows()).toEqual([['demo-plugin', '3', '1.0M', '~$20.00']])
    expect(screen.getByRole('columnheader', { name: 'Plugin' })).toBeTruthy()
    expect(plugins.getAttribute('aria-pressed')).toBe('true')
    expect(skills.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText(/3 of 1,000 requests attributed/)).toBeTruthy()

    fireEvent.click(mcp)
    expect(bodyRows()).toEqual([['test-mcp', '7', '500.0K', '~$10.00']])
    expect(screen.getByRole('columnheader', { name: 'MCP server' })).toBeTruthy()
    expect(mcp.getAttribute('aria-pressed')).toBe('true')
    expect(within(screen.getByRole('group', { name: 'Attribution kind' })).getAllByRole('button')).toHaveLength(3)
  })

  it('shows an empty state for a kind with no usage', async () => {
    setup(data({ plugin: [], attributedRequests: { skill: 7, plugin: 0, mcpServer: 7 } }))
    await screen.findByText('example-skill')
    fireEvent.click(screen.getByRole('button', { name: 'Plugins' }))

    expect(screen.getByText(/No plugins usage in this range/)).toBeTruthy()
    expect(document.querySelector('table')).toBeNull()
  })

  it('shows an empty state when nothing is attributed at all', async () => {
    setup(
      data({
        skill: [],
        plugin: [],
        mcpServer: [],
        totalRequests: 0,
        attributedRequests: { skill: 0, plugin: 0, mcpServer: 0 },
      }),
    )
    expect(await screen.findByText(/No skills usage in this range/)).toBeTruthy()
    expect(screen.getByText(/0 of 0 requests attributed/)).toBeTruthy()
  })

  it('renders cost for an unknown model without crashing', async () => {
    const odd = { ...group('skill', 'odd-skill', 1, 0), tokensByModel: { 'totally-unknown-model': usage(1000) } }
    setup(data({ skill: [odd] }))
    await screen.findByText('odd-skill')

    expect(bodyRows()[0][0]).toBe('odd-skill')
    expect(bodyRows()[0][3]).toMatch(/^~/)
  })
})
