import type { Settings, SubscriptionTierId } from './settings.types'

const ORG_TYPE_TIERS: Record<string, SubscriptionTierId> = {
  claude_max: 'max-5x',
  claude_pro: 'pro',
  claude_team: 'teams',
  claude_enterprise: 'enterprise',
}

/** Map `oauthAccount` from ~/.claude.json to a subscription tier; null when unknown. */
export function detectTierFromOAuthAccount(account: unknown): SubscriptionTierId | null {
  if (!account || typeof account !== 'object') return null
  const a = account as Record<string, unknown>
  const orgType = typeof a.organizationType === 'string' ? a.organizationType : undefined
  // Rate tiers only refine Max (or unknown-org) accounts; team/enterprise orgs keep their own tier
  if (orgType === undefined || orgType === 'claude_max') {
    const rateTiers = [a.userRateLimitTier, a.organizationRateLimitTier].filter((t): t is string => typeof t === 'string')
    if (rateTiers.some((t) => t.includes('max_20x'))) return 'max-20x'
    if (rateTiers.some((t) => t.includes('max_5x'))) return 'max-5x'
  }
  return orgType ? (ORG_TYPE_TIERS[orgType] ?? null) : null
}

export interface ResolvedTier {
  tier: SubscriptionTierId
  source: 'manual' | 'detected' | 'default'
}

export function resolveTier(setting: Settings['subscriptionTier'], detected: SubscriptionTierId | null | undefined): ResolvedTier {
  if (setting !== 'auto') return { tier: setting, source: 'manual' }
  return detected ? { tier: detected, source: 'detected' } : { tier: 'pro', source: 'default' }
}
