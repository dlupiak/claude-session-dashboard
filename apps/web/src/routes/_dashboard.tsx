import { createFileRoute, Outlet, retainSearchParams, useLocation } from '@tanstack/react-router'
import { AppShell } from '@/components/AppShell'
import { TimeFilterBar } from '@/components/TimeFilterBar'
import { timeFilterSearchSchema } from '@/lib/filters/time-range'
import type { TimeFilterSearch } from '@/lib/filters/time-range'

/** Pages that render the time filter bar. New routes must opt in here. */
const FILTER_BAR_PATHS = new Set(['/sessions', '/stats', '/errors'])

export const Route = createFileRoute('/_dashboard')({
  validateSearch: timeFilterSearchSchema,
  search: {
    middlewares: [retainSearchParams<TimeFilterSearch>(['range', 'from', 'to', 'hideEmpty'])],
  },
  component: DashboardLayout,
})

function DashboardLayout() {
  const path = useLocation({ select: (l) => l.pathname.replace(/\/+$/, '') || '/' })

  return (
    <AppShell>
      {FILTER_BAR_PATHS.has(path) && <TimeFilterBar showHideEmpty={path === '/sessions'} />}
      <Outlet />
    </AppShell>
  )
}
