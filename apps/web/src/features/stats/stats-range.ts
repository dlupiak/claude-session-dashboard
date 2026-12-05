// computeStats lives in lib/parsers/stats-parser (parseStats needs it and lib must not
// import features). Server-only: keep it out of components.
export { computeStats } from '@/lib/parsers/stats-parser'
export type { RangeCoverage, RangedStats } from '@/lib/parsers/stats-parser'
