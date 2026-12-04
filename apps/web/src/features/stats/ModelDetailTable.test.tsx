import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { ModelDetailTable } from './ModelDetailTable'
import type { ModelBreakdownRow } from './model-breakdown'

const row: ModelBreakdownRow = {
  modelId: 'claude-opus-5-5',
  label: 'Claude Opus 5.5',
  inputTokens: 1500,
  outputTokens: 2_500_000,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  apiCalls: null,
}

describe('ModelDetailTable', () => {
  it('should render headers in order', () => {
    const { container } = render(<ModelDetailTable rows={[row]} />)

    const headers = Array.from(container.querySelectorAll('th')).map((th) => th.textContent)
    expect(headers).toEqual(['Model', 'Output', 'Input', 'Cache Read', 'Cache Write', 'API Calls'])
  })

  it('should render "—" for unknown apiCalls', () => {
    const { container } = render(<ModelDetailTable rows={[row]} />)

    const cells = Array.from(container.querySelectorAll('tbody td')).map((td) => td.textContent)
    expect(cells[0]).toBe('Claude Opus 5.5')
    expect(cells[5]).toBe('—')
  })

  it('should render empty state when there are no rows', () => {
    const { container } = render(<ModelDetailTable rows={[]} />)

    expect(container.textContent).toContain('No model usage data')
    expect(container.querySelector('table')).toBeNull()
  })

  it('should render an optional coverage note', () => {
    const { container, rerender } = render(<ModelDetailTable rows={[row]} note="Covers 2 of 3 days" />)
    expect(container.textContent).toContain('Covers 2 of 3 days')

    rerender(<ModelDetailTable rows={[row]} />)
    expect(container.textContent).not.toContain('Covers 2 of 3 days')
  })
})
