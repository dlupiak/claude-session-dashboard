import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import type { InventoryRow } from '@core/inventory'
import { PrivacyProvider } from '@/features/privacy/PrivacyContext'
import { InventoryPanel } from './InventoryPanel'
import type { SessionInventory } from './inventory.server'

const ROWS: InventoryRow[] = [
  {
    kind: 'skill',
    name: 'lint',
    scope: 'user',
    configured: { kind: 'skill', name: 'lint', scope: 'user', source: '/Users/alice/.claude/skills/lint/SKILL.md', state: 'enabled' },
    listedInSession: true,
    used: { kind: 'skill', name: 'lint', count: 3, firstUse: '2026-01-01T00:01:00Z', lastUse: '2026-01-01T00:05:00Z', tokens: 2200, costUsd: 0.5 },
  },
  {
    kind: 'skill',
    name: 'deploy',
    scope: 'project',
    configured: {
      kind: 'skill',
      name: 'deploy',
      scope: 'project',
      source: '/work/p/.claude/skills/deploy/SKILL.md',
      state: 'shadowed',
      shadowedBy: { scope: 'user', source: '/Users/alice/.claude/skills/deploy/SKILL.md' },
    },
    listedInSession: false,
    used: null,
  },
  {
    kind: 'agent',
    name: 'reviewer',
    scope: 'plugin',
    configured: { kind: 'agent', name: 'reviewer', scope: 'plugin', source: 'toolkit@mkt', plugin: { id: 'toolkit@mkt', enabledIn: 'user' }, state: 'enabled' },
    listedInSession: true,
    used: { kind: 'agent', name: 'reviewer', count: 1, firstUse: null, lastUse: null, tokens: null, costUsd: null },
  },
  {
    kind: 'mcp',
    name: 'docs',
    scope: 'local',
    configured: {
      kind: 'mcp',
      name: 'docs',
      scope: 'local',
      source: '/Users/alice/.claude.json',
      state: 'enabled',
      mcp: { transport: 'http', endpoint: 'docs.example.com', toolPrefix: 'mcp__docs__' },
    },
    listedInSession: true,
    used: null,
  },
]

function data(extra: Partial<SessionInventory> = {}): SessionInventory {
  return { rows: ROWS, resolvedAt: '2026-12-06T10:00:00Z', warnings: [], availabilityRecorded: true, projectPath: '/work/p', ...extra }
}

function renderPanel(d = data()) {
  return render(
    <PrivacyProvider>
      <InventoryPanel data={d} />
    </PrivacyProvider>,
  )
}

const usedTable = () => screen.getByRole('table', { name: 'Used in session' })
const availableTable = () => screen.getByRole('table', { name: 'Available' })

describe('InventoryPanel', () => {
  it('renders used and available rows', () => {
    renderPanel()
    expect(within(usedTable()).getByText('lint')).toBeTruthy()
    expect(within(usedTable()).getByText('reviewer')).toBeTruthy()
    expect(within(usedTable()).queryByText('docs')).toBeNull()
    expect(within(availableTable()).getByText('docs')).toBeTruthy()
    expect(within(availableTable()).getByText('docs.example.com')).toBeTruthy()
    expect(within(availableTable()).getByText(/overridden by user/)).toBeTruthy()
    expect(screen.getByText(/may differ from when this session ran/)).toBeTruthy()
  })

  it('filters by kind', () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'agent' }))
    expect(within(usedTable()).queryByText('lint')).toBeNull()
    expect(within(usedTable()).getByText('reviewer')).toBeTruthy()
    expect(within(availableTable()).queryByText('docs')).toBeNull()
  })

  it('filters by scope toggle', () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'user' }))
    expect(within(usedTable()).queryByText('lint')).toBeNull()
    expect(within(usedTable()).getByText('reviewer')).toBeTruthy()
  })

  it('anonymizes home paths in privacy mode', () => {
    localStorage.setItem('claude-dashboard:privacy-mode', 'true')
    const { container } = renderPanel()
    expect(container.innerHTML).not.toContain('alice')
    expect(container.innerHTML).toContain('/Users/user/.claude.json')
  })

  it('shows the not-recorded note only when availability is missing', () => {
    renderPanel()
    expect(screen.queryByText(/does not record what was available/)).toBeNull()
    renderPanel(data({ availabilityRecorded: false }))
    expect(screen.getByText(/does not record what was available/)).toBeTruthy()
  })
})
