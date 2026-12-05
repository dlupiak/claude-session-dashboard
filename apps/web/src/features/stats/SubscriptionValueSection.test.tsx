import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SubscriptionValueSection } from './SubscriptionValueSection'
import { DEFAULT_SETTINGS } from '@/features/settings/settings.types'
import type { Settings, SubscriptionTierId } from '@/features/settings/settings.types'
import type { TokenUsage } from '@/lib/parsers/types'

vi.mock('./stats.api', () => ({
  getAttributionUsage: vi.fn(),
  getMonthlyUsage: vi.fn(),
  getStats: vi.fn(),
}))
vi.mock('@/features/settings/settings.api', () => ({
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
  getDetectedTier: vi.fn(),
}))

import { getMonthlyUsage } from './stats.api'
import { getDetectedTier, getSettings } from '@/features/settings/settings.api'

const MODEL = 'claude-opus-5-5' // $20 / MTok output

function usage(outputTokens: number): TokenUsage {
  return { inputTokens: 0, outputTokens, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 }
}

function month(m: string, outputTokens: number) {
  return { month: m, requests: 1, tokens: usage(outputTokens), tokensByModel: { [MODEL]: usage(outputTokens) } }
}

function setup(
  tier: Settings['subscriptionTier'],
  months = [month('2026-12', 2_500_000), month('2026-10', 1_000_000)],
  detected: SubscriptionTierId | null = 'pro',
) {
  vi.mocked(getDetectedTier).mockResolvedValue({ tier: detected })
  vi.mocked(getMonthlyUsage).mockResolvedValue({ currentMonth: '2026-12', months } as never)
  vi.mocked(getSettings).mockResolvedValue({ ...DEFAULT_SETTINGS, subscriptionTier: tier })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <SubscriptionValueSection />
    </QueryClientProvider>,
  )
}

function bodyRows(): string[][] {
  return Array.from(document.querySelectorAll('tbody tr')).map((tr) =>
    Array.from(tr.querySelectorAll('td')).map((td) => td.textContent ?? ''),
  )
}

describe('SubscriptionValueSection', () => {
  it('renders 12 months newest first, gap months at $0, and ratio against Max 5x ($100)', async () => {
    setup('max-5x')
    await screen.findByText('Plan: Max 5x')
    await screen.findByText('2026-12')
    await vi.waitFor(() => expect(bodyRows()[0][1]).not.toBe('—'))

    const rows = bodyRows()
    expect(rows).toHaveLength(12)
    expect(rows[0]).toEqual(['2026-12to date', '~$50.00', '$100', '0.5×'])
    expect(rows[1]).toEqual(['2026-11', '$0.00', '$100', '0.0×']) // gap month
    expect(rows[2]).toEqual(['2026-10', '~$20.00', '$100', '0.2×'])
    expect(rows[11][0]).toBe('2026-01')
  })

  it('marks only the current month "to date"', async () => {
    setup('max-5x')
    await screen.findByText('2026-12')
    expect(screen.getAllByText('to date')).toHaveLength(1)
  })

  it('shows a ratio above 1 when usage exceeds the plan price', async () => {
    setup('max-5x', [month('2026-12', 12_500_000)]) // $250 / $100
    await vi.waitFor(() => expect(bodyRows()[0]?.[3]).toBe('2.5×'))
  })

  it('Free plan: shows note and no price or ratio', async () => {
    setup('free')
    await screen.findByText(/Free plan: no monthly price to compare/)
    await vi.waitFor(() => expect(bodyRows()[0][1]).not.toBe('—'))
    for (const r of bodyRows()) {
      expect(r[2]).toBe('—')
      expect(r[3]).toBe('—')
    }
  })

  it('API-only plan (null price): shows note and still lists cost', async () => {
    setup('api')
    await screen.findByText(/API Only has no fixed monthly price/)
    await vi.waitFor(() => expect(bodyRows()[0][1]).toBe('~$50.00'))
    for (const r of bodyRows()) {
      expect(r[2]).toBe('—')
      expect(r[3]).toBe('—')
    }
  })

  it('shows 12 zero-cost rows when there is no usage at all', async () => {
    setup('pro', [])
    await vi.waitFor(() => expect(bodyRows()).toHaveLength(12))
    expect(bodyRows().every((r) => r[1] === '$0.00' && r[3] === '0.0×')).toBe(true)
  })

  it('auto: uses the detected plan and labels it', async () => {
    setup('auto', undefined, 'max-20x')
    await screen.findByText('Plan: Max 20x (detected)')
    await vi.waitFor(() => expect(bodyRows()[0]?.[2]).toBe('$200'))
  })

  it('auto: falls back to Pro when detection fails', async () => {
    setup('auto', undefined, null)
    await screen.findByText('Plan: Pro (default)')
  })
})
