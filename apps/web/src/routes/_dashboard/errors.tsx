import { useCallback } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { ERROR_CATEGORIES } from '@/features/error-analytics/error-classifier'
import { ErrorsPage } from '@/features/error-analytics/ErrorsPage'
import type { ErrorCategory } from '@/features/error-analytics/error-classifier'

const errorsSearchSchema = z.object({
  category: z.enum(ERROR_CATEGORIES).optional().catch(undefined),
  q: z.string().optional().catch(undefined),
})

export const Route = createFileRoute('/_dashboard/errors')({
  validateSearch: errorsSearchSchema,
  component: ErrorsRoute,
})

function ErrorsRoute() {
  const { category, q } = Route.useSearch()
  const navigate = Route.useNavigate()
  const onFiltersChange = useCallback(
    (next: { category?: ErrorCategory; q?: string }) =>
      navigate({ search: (prev) => ({ ...prev, ...next }), replace: true }),
    [navigate],
  )
  return (
    <ErrorsPage
      category={category}
      q={q ?? ''}
      onFiltersChange={onFiltersChange}
    />
  )
}
