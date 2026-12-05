import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PrivacyProvider } from '@/features/privacy/PrivacyContext'
import { ThemeProvider } from '@/features/theme/ThemeProvider'
import { PricingTableEditor } from './PricingTableEditor'
import { SettingsPage } from './SettingsPage'
import { settingsQuery } from './settings.queries'
import { DEFAULT_PRICING, DEFAULT_SETTINGS, SUBSCRIPTION_TIERS } from './settings.types'
import { TierSelector } from './TierSelector'

vi.mock('./settings.api', () => ({ getSettings: vi.fn(), saveSettings: vi.fn(), getDetectedTier: vi.fn() }))

function renderSettingsPage(theme: 'dark' | 'light') {
  localStorage.setItem('csd-theme', theme)
  const client = new QueryClient()
  client.setQueryData(settingsQuery.queryKey, DEFAULT_SETTINGS)
  render(
    <QueryClientProvider client={client}>
      <PrivacyProvider>
        <ThemeProvider>
          <SettingsPage />
        </ThemeProvider>
      </PrivacyProvider>
    </QueryClientProvider>,
  )
}

describe('settings accessibility', () => {
  beforeEach(() => {
    // happy-dom matchMedia stub, same approach as ThemeProvider.test.tsx
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    })
  })

  it.each([
    ['dark', 'true', 'false'],
    ['light', 'false', 'true'],
  ] as const)('"Dark mode" switch reflects the %s theme and follows clicks', (theme, before, after) => {
    renderSettingsPage(theme)
    const toggle = screen.getByRole('switch', { name: 'Dark mode' })
    expect(toggle.getAttribute('aria-checked')).toBe(before)

    fireEvent.click(toggle)

    expect(screen.getByRole('switch', { name: 'Dark mode' }).getAttribute('aria-checked')).toBe(after)
  })

  it('privacy switch has an accessible name', () => {
    renderSettingsPage('dark')

    expect(screen.getByRole('switch', { name: 'Enable privacy mode' })).toBeTruthy()
  })

  it('labels every price input with model and field', () => {
    render(<PricingTableEditor overrides={{}} onChange={vi.fn()} />)

    for (const { displayName } of DEFAULT_PRICING) {
      for (const field of ['input', 'output', 'cache read', 'cache write']) {
        // getByLabelText throws on zero or duplicate matches
        expect(screen.getByLabelText(`${displayName} ${field} price`)).toBeTruthy()
      }
    }
  })

  it('tier buttons expose aria-pressed for the selected tier only', () => {
    render(<TierSelector value="pro" onChange={vi.fn()} />)

    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(SUBSCRIPTION_TIERS.length + 1) // + Auto-detect
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(
      ['false', ...SUBSCRIPTION_TIERS.map((t) => String(t.id === 'pro'))],
    )
  })
})
