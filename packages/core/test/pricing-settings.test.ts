import { pricingSettingsFrom } from '../src/pricing'

const rates = { inputPerMTok: 1, outputPerMTok: 2, cacheReadPerMTok: 0.1, cacheWritePerMTok: 1.25 }

describe('pricingSettingsFrom', () => {
  it('returns defaults for non-objects', () => {
    for (const v of [null, undefined, 'x', 3, []]) {
      expect(pricingSettingsFrom(v)).toEqual({ subscriptionTier: 'auto', pricingOverrides: {} })
    }
  })

  it('keeps a valid tier and falls back to auto for an unknown one', () => {
    expect(pricingSettingsFrom({ subscriptionTier: 'max-5x' }).subscriptionTier).toBe('max-5x')
    expect(pricingSettingsFrom({ subscriptionTier: 'gold' }).subscriptionTier).toBe('auto')
  })

  it('keeps valid overrides field by field and drops incomplete ones', () => {
    const out = pricingSettingsFrom({
      version: 1,
      pricingOverrides: {
        ok: { ...rates, cacheWrite1hPerMTok: 2, fastInputPerMTok: -1, extra: 'x' },
        missing: { inputPerMTok: 1 },
        negative: { ...rates, outputPerMTok: -2 },
        notObject: 5,
      },
    })
    expect(out.pricingOverrides).toEqual({ ok: { ...rates, cacheWrite1hPerMTok: 2 } })
  })
})
