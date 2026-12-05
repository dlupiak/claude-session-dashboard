import { getMergedPricing } from '@/features/cost-estimation/cost-calculator'
import {
  DEFAULT_PRICING,
  DEFAULT_SETTINGS,
  type ModelPricing,
  type ModelPricingOverride,
} from './settings.types'

interface PricingTableEditorProps {
  overrides: Record<string, ModelPricingOverride>
  onChange: (overrides: Record<string, ModelPricingOverride>) => void
}

const PRICE_FIELDS = [
  { key: 'inputPerMTok' as const, label: 'Input' },
  { key: 'outputPerMTok' as const, label: 'Output' },
  { key: 'cacheReadPerMTok' as const, label: 'Cache Read' },
  { key: 'cacheWritePerMTok' as const, label: 'Cache Write' },
  { key: 'cacheWrite1hPerMTok' as const, label: '1h Cache Write' },
  { key: 'fastInputPerMTok' as const, label: 'Fast Input' },
  { key: 'fastOutputPerMTok' as const, label: 'Fast Output' },
]

export function PricingTableEditor({ overrides, onChange }: PricingTableEditorProps) {
  function handleCellChange(
    modelId: string,
    field: keyof ModelPricingOverride,
    rawValue: string,
  ) {
    const numValue = parseFloat(rawValue)
    if (!Number.isFinite(numValue) || numValue < 0 || numValue > 1_000_000) return

    const defaultModel = DEFAULT_PRICING.find((m) => m.modelId === modelId)
    if (!defaultModel) return

    // Build the current override for this model (start from existing or defaults)
    const currentOverride: ModelPricingOverride = overrides[modelId]
      ? { ...overrides[modelId] }
      : {
          inputPerMTok: defaultModel.inputPerMTok,
          outputPerMTok: defaultModel.outputPerMTok,
          cacheReadPerMTok: defaultModel.cacheReadPerMTok,
          cacheWritePerMTok: defaultModel.cacheWritePerMTok,
          cacheWrite1hPerMTok: defaultModel.cacheWrite1hPerMTok,
          fastInputPerMTok: defaultModel.fastInputPerMTok,
          fastOutputPerMTok: defaultModel.fastOutputPerMTok,
        }

    currentOverride[field] = numValue

    // Check if all values match defaults -- if so, remove the override
    const isDefault = PRICE_FIELDS.every(
      ({ key }) => (currentOverride[key] ?? defaultModel[key]) === defaultModel[key],
    )

    const next = { ...overrides }
    if (isDefault) {
      delete next[modelId]
    } else {
      next[modelId] = currentOverride
    }

    onChange(next)
  }

  const merged = getMergedPricing({ ...DEFAULT_SETTINGS, pricingOverrides: overrides })

  function getEffectiveValue(
    model: ModelPricing,
    field: keyof ModelPricingOverride,
  ): number | undefined {
    // Same merge the calculator uses, so derived rates of older saved overrides display as priced
    return merged[model.modelId]?.[field] ?? model[field]
  }

  function isOverridden(model: ModelPricing, field: keyof ModelPricingOverride): boolean {
    return getEffectiveValue(model, field) !== model[field]
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-gray-800">
            <th className="pb-2 pr-4 text-gray-400 font-medium">Model</th>
            {PRICE_FIELDS.map((f) => (
              <th key={f.key} className="pb-2 px-2 text-right text-gray-400 font-medium">
                {f.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {DEFAULT_PRICING.map((model) => (
            <tr key={model.modelId} className="border-b border-gray-800/50">
              <td className="py-2 pr-4 font-mono text-gray-300">
                {model.displayName}
              </td>
              {PRICE_FIELDS.map((f) => {
                const value = getEffectiveValue(model, f.key)
                const changed = isOverridden(model, f.key)
                if (value === undefined) {
                  return (
                    <td key={f.key} className="px-1 py-1.5 text-right font-mono text-gray-600">
                      —
                    </td>
                  )
                }
                return (
                  <td key={f.key} className="px-1 py-1.5">
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      aria-label={`${model.displayName} ${f.label.toLowerCase()} price`}
                      value={value}
                      onChange={(e) =>
                        handleCellChange(model.modelId, f.key, e.target.value)
                      }
                      className={`w-20 rounded border px-2 py-1 text-right font-mono text-xs ${
                        changed
                          ? 'border-brand-500/50 bg-brand-500/10 text-brand-400'
                          : 'border-gray-700 bg-gray-800 text-gray-300'
                      } focus:border-brand-500 focus:outline-none`}
                    />
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-[10px] text-gray-600">
        Prices in USD per million tokens. Overridden values are highlighted.
      </p>
    </div>
  )
}
