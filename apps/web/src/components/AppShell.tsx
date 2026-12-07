import { Link, useMatches } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { ActiveSessionsBadge } from '@/features/sessions/ActiveSessionsBadge'
import { appInfoQuery } from '@/features/settings/app-info.queries'
import { usePrivacy } from '@/features/privacy/PrivacyContext'

const NAV_ITEMS = [
  {
    to: '/sessions',
    label: 'Sessions',
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <line x1="2" y1="4" x2="14" y2="4" />
        <line x1="2" y1="8" x2="14" y2="8" />
        <line x1="2" y1="12" x2="14" y2="12" />
      </svg>
    ),
  },
  {
    to: '/stats',
    label: 'Stats',
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 16 16" fill="currentColor">
        <rect x="1" y="8" width="3" height="7" rx="0.5" />
        <rect x="6.5" y="4" width="3" height="11" rx="0.5" />
        <rect x="12" y="1" width="3" height="14" rx="0.5" />
      </svg>
    ),
  },
  {
    to: '/inventory',
    label: 'Inventory',
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="2" y="2" width="5" height="5" rx="1" />
        <rect x="9" y="2" width="5" height="5" rx="1" />
        <rect x="2" y="9" width="5" height="5" rx="1" />
        <rect x="9" y="9" width="5" height="5" rx="1" />
      </svg>
    ),
  },
  {
    to: '/errors',
    label: 'Errors',
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
        <path d="M8 1.5L15 14H1L8 1.5z" />
        <line x1="8" y1="6" x2="8" y2="9.5" strokeLinecap="round" />
        <circle cx="8" cy="11.75" r="0.5" fill="currentColor" />
      </svg>
    ),
  },
  {
    to: '/settings',
    label: 'Settings',
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 16 16" fill="currentColor">
        <path d="M8 10a2 2 0 100-4 2 2 0 000 4z" />
        <path fillRule="evenodd" clipRule="evenodd" d="M6.5.8a1 1 0 011-.8h1a1 1 0 011 .8l.15.9a5.5 5.5 0 011.1.64l.86-.36a1 1 0 011.17.36l.5.86a1 1 0 01-.18 1.17l-.7.55a5.5 5.5 0 010 1.27l.7.55a1 1 0 01.18 1.17l-.5.86a1 1 0 01-1.17.36l-.86-.36a5.5 5.5 0 01-1.1.64l-.14.9a1 1 0 01-1 .8h-1a1 1 0 01-1-.8l-.14-.9a5.5 5.5 0 01-1.1-.64l-.87.36a1 1 0 01-1.17-.36l-.5-.86a1 1 0 01.18-1.17l.7-.55a5.5 5.5 0 010-1.27l-.7-.55a1 1 0 01-.18-1.17l.5-.86a1 1 0 011.17-.36l.87.36a5.5 5.5 0 011.1-.64L6.5.8zM8 11a3 3 0 100-6 3 3 0 000 6z" />
      </svg>
    ),
  },
] as const

export function AppShell({ children }: { children: ReactNode }) {
  const matches = useMatches()
  const currentPath = matches[matches.length - 1]?.pathname ?? ''
  const { data: appInfo } = useQuery(appInfoQuery)
  const { anonymizePath } = usePrivacy()

  return (
    <div className="flex min-h-screen">
      {/* Sidebar */}
      <aside className="flex w-14 shrink-0 md:w-56 flex-col border-r border-gray-800 bg-gray-950">
        <div className="flex h-14 items-center justify-center border-b border-gray-800 md:justify-start md:px-4">
          <Link
            to="/sessions"
            title="Claude Dashboard"
            className="text-sm font-bold text-gray-100"
          >
            <span aria-hidden="true" className="text-brand-500 md:hidden">C</span>
            <span className="max-md:sr-only">
              <span className="text-brand-500">Claude</span> Dashboard
            </span>
          </Link>
        </div>

        <nav className="flex-1 p-2 md:p-3">
          {NAV_ITEMS.map((item) => {
            const isActive = currentPath.startsWith(item.to)
            return (
              <Link
                key={item.to}
                to={item.to}
                title={item.label}
                className={`relative flex items-center justify-center gap-2.5 rounded-lg px-3 py-2 text-sm md:justify-start transition-colors ${
                  isActive
                    ? 'bg-gray-800 text-gray-100'
                    : 'text-gray-400 hover:bg-gray-900 hover:text-gray-200'
                }`}
              >
                <span className="text-gray-500">
                  {item.icon}
                </span>
                <span className="max-md:sr-only">{item.label}</span>
                {item.to === '/sessions' && (
                  <span className="max-md:absolute max-md:-top-0.5 max-md:right-0 max-md:scale-75">
                    <ActiveSessionsBadge />
                  </span>
                )}
              </Link>
            )
          })}
        </nav>

        <div className="border-t border-gray-800 p-3 space-y-3 max-md:hidden">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <a
                href="https://github.com/dlupiak/claude-session-dashboard"
                target="_blank"
                rel="noopener noreferrer"
                className="text-gray-500 hover:text-gray-300 transition-colors"
                title="GitHub Repository"
              >
                <svg className="w-4 h-4" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
                </svg>
              </a>
              <a
                href="https://www.npmjs.com/package/claude-session-dashboard"
                target="_blank"
                rel="noopener noreferrer"
                className="text-gray-500 hover:text-gray-300 transition-colors"
                title="npm Package"
              >
                <svg className="w-4 h-4" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M0 0v16h16V0H0zm13 13H8V5H5v8H3V3h10v10z" />
                </svg>
              </a>
            </div>
            <p className="text-xs text-gray-500">Read-only</p>
          </div>
          {appInfo && (
            <p
              className="mt-1.5 truncate text-[10px] text-gray-500"
              title={`v${appInfo.version} · ${anonymizePath(appInfo.appPath)}`}
            >
              v{appInfo.version} · {anonymizePath(appInfo.appPath)}
            </p>
          )}
        </div>
      </aside>

      {/* Main content */}
      <main className="min-w-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-5xl px-6 py-6">{children}</div>
      </main>
    </div>
  )
}
