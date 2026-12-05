import { SUBSCRIPTION_TIERS, type Settings, type SubscriptionTierId } from './settings.types'

type TierSetting = Settings['subscriptionTier']

interface TierSelectorProps {
  value: TierSetting
  onChange: (tier: TierSetting) => void
  detectedTier?: SubscriptionTierId | null
}

export function TierSelector({ value, onChange, detectedTier }: TierSelectorProps) {
  const detectedName = SUBSCRIPTION_TIERS.find((t) => t.id === detectedTier)?.displayName
  const options = [
    {
      id: 'auto' as const,
      displayName: detectedName ? `Auto-detect (${detectedName})` : 'Auto-detect',
      subtitle: detectedName ? 'From Claude Code login' : 'Not detected, uses Pro',
    },
    ...SUBSCRIPTION_TIERS.map((t) => ({
      id: t.id,
      displayName: t.displayName,
      subtitle: t.monthlyUSD !== null ? `$${t.monthlyUSD}/mo` : 'Custom',
    })),
  ]

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
      {options.map((tier) => {
        const isSelected = value === tier.id
        return (
          <button
            key={tier.id}
            type="button"
            aria-pressed={isSelected}
            onClick={() => onChange(tier.id)}
            className={`rounded-lg border px-3 py-2 text-left transition-colors ${
              isSelected
                ? 'border-brand-500 bg-brand-500/10 text-gray-100'
                : 'border-gray-800 bg-gray-900/50 text-gray-400 hover:border-gray-700 hover:text-gray-300'
            }`}
          >
            <div className="text-sm font-medium">{tier.displayName}</div>
            <div className="mt-0.5 font-mono text-[10px] text-gray-500">{tier.subtitle}</div>
          </button>
        )
      })}
    </div>
  )
}
