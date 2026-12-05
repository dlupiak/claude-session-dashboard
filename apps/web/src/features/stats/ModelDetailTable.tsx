import { formatTokenCount } from '@/lib/utils/format'
import type { ModelBreakdownRow } from './model-breakdown'

const NUMERIC_HEADERS = ['Output', 'Input', 'Cache Read', 'Cache Write', 'API Calls']

export function ModelDetailTable({ rows, note }: { rows: ModelBreakdownRow[]; note?: string }) {
  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
      <h3 className="text-sm font-semibold text-gray-300">Model Breakdown</h3>
      <p className="mt-1 text-xs text-gray-500">Token usage by type per model</p>
      {note && <p className="mt-1 text-xs text-amber-400/80">{note}</p>}

      {rows.length === 0 ? (
        <p className="mt-4 text-xs text-gray-500">No model usage data</p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-gray-800 text-gray-500">
                <th className="py-2 pr-4 text-left font-medium">Model</th>
                {NUMERIC_HEADERS.map((h) => (
                  <th key={h} className="py-2 pl-4 text-right font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.modelId} className="border-b border-gray-800/50 last:border-0">
                  <td className="py-2 pr-4 font-mono text-gray-300" title={r.modelId}>
                    {r.label}
                  </td>
                  <td className="py-2 pl-4 text-right font-mono text-emerald-400">
                    {formatTokenCount(r.outputTokens)}
                  </td>
                  <td className="py-2 pl-4 text-right font-mono text-brand-400">
                    {formatTokenCount(r.inputTokens)}
                  </td>
                  <td className="py-2 pl-4 text-right font-mono text-amber-400">
                    {formatTokenCount(r.cacheReadInputTokens)}
                  </td>
                  <td className="py-2 pl-4 text-right font-mono text-purple-400">
                    {formatTokenCount(r.cacheCreationInputTokens)}
                  </td>
                  <td className="py-2 pl-4 text-right font-mono text-gray-300">
                    {r.apiCalls === null ? '—' : r.apiCalls.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
