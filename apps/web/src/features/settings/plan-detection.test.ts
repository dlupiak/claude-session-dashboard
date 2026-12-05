import { describe, it, expect } from 'vitest'
import { detectTierFromOAuthAccount, resolveTier } from './plan-detection'

describe('detectTierFromOAuthAccount', () => {
  it.each([
    [{ organizationType: 'claude_pro', organizationRateLimitTier: 'default_claude_ai', userRateLimitTier: null }, 'pro'],
    [{ organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_5x' }, 'max-5x'],
    [{ organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_20x' }, 'max-20x'],
    [{ organizationType: 'claude_max', userRateLimitTier: 'default_claude_max_20x' }, 'max-20x'],
    [{ organizationType: 'claude_max' }, 'max-5x'],
    [{ organizationType: 'claude_team' }, 'teams'],
    [{ organizationType: 'claude_team', organizationRateLimitTier: 'default_claude_max_5x' }, 'teams'],
    [{ organizationType: 'claude_enterprise', userRateLimitTier: 'default_claude_max_20x' }, 'enterprise'],
    [{ organizationRateLimitTier: 'default_claude_max_20x' }, 'max-20x'],
    [{ organizationType: 'claude_enterprise' }, 'enterprise'],
    [{ organizationType: 'something_new' }, null],
    [{}, null],
    [null, null],
    [undefined, null],
    ['claude_pro', null],
  ] as const)('%o -> %s', (account, expected) => {
    expect(detectTierFromOAuthAccount(account)).toBe(expected)
  })
})

describe('resolveTier', () => {
  it('manual setting wins over detection', () => {
    expect(resolveTier('max-5x', 'pro')).toEqual({ tier: 'max-5x', source: 'manual' })
  })
  it('auto uses detected tier', () => {
    expect(resolveTier('auto', 'max-20x')).toEqual({ tier: 'max-20x', source: 'detected' })
  })
  it('auto falls back to pro when detection fails', () => {
    expect(resolveTier('auto', null)).toEqual({ tier: 'pro', source: 'default' })
  })
})
