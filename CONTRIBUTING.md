# Contributing to Claude Session Dashboard

Thanks for your interest in contributing! This project is open to contributions of all kinds.

## Getting Started

```bash
git clone https://github.com/dlupiak/claude-session-dashboard.git
cd claude-session-dashboard/apps/web
npm install
npm run dev
```

The dev server runs on http://localhost:3000. It reads session data from `~/.claude` (read-only).

## Tech Stack

- [TanStack Start](https://tanstack.com/start) -- SSR framework on Vite
- [TanStack Router](https://tanstack.com/router) -- file-based routing with type-safe search params
- [TanStack Query](https://tanstack.com/query) -- data fetching with caching and automatic background refetch
- [Tailwind CSS v4](https://tailwindcss.com/) -- utility-first styling with CSS-first configuration
- [Recharts](https://recharts.org/) -- composable charting library for timeline, heatmap, and stats visualizations
- [Zod](https://zod.dev/) -- runtime validation for server functions and URL params
- Node.js >= 20.19

## Project Structure

The project uses **Vertical Slice Architecture** — code is organized by feature, not by layer:

```
apps/web/src/
  routes/                        # File-based routes (TanStack Router)
    _dashboard/
      sessions/
        index.tsx                # Sessions list page
        $sessionId.tsx           # Session detail page
      stats.tsx                  # Stats + per-project analytics page
      settings.tsx               # Settings page
  features/                      # Vertical Slice Architecture
    sessions/                    # Session list, filters, active badge
    session-detail/              # Session detail, timeline, context window
    stats/                       # Activity chart, heatmap, token trends, model usage
    project-analytics/           # Per-project aggregated metrics
    cost-estimation/             # Cost calculation and display
    settings/                    # Subscription tier, pricing editor
    privacy/                     # Privacy mode toggle and anonymization
  lib/
    scanner/                     # Filesystem scanner for ~/.claude
    parsers/                     # JSONL session file parsers
    cache/                       # Persistent disk cache (heatmap data)
    utils/                       # Formatting, export utilities
  components/                    # Shared UI components (ExportDropdown, etc.)
```

Each feature slice contains its own server functions, queries, and UI components.

## How It Works

1. **Scanning** -- The server reads `~/.claude/projects/` to discover all session `.jsonl` files. An mtime-based cache avoids re-parsing unchanged files.
2. **Parsing** -- Session files are parsed to extract metadata (project, branch, duration, model), tool calls, agent dispatches, token usage, and errors.
3. **Server Functions** -- TanStack Start server functions (`createServerFn`) expose parsed data to the client via type-safe RPC. All file I/O stays on the server.
4. **React Query** -- The UI fetches data through React Query with automatic background refetch for live updates. Active sessions use adaptive polling intervals.
5. **Caching** -- Parsed session summaries and heatmap data are cached in memory (mtime-based invalidation) and on disk (`~/.claude-dashboard/cache/`) for fast startup.

## Development Commands

```bash
npm run dev          # Dev server on localhost:3000
npm run build        # Production build
npm run typecheck    # TypeScript checking
npm run lint         # ESLint
npm run test         # Unit tests (Vitest)
npm run e2e          # End-to-end tests (Playwright)
```

## Making Changes

1. Fork the repo and create a branch: `git checkout -b feature/your-feature`
2. Make your changes
3. Run quality checks: `npm run typecheck && npm run lint && npm run build`
4. Commit with a descriptive message
5. Open a Pull Request

## Conventions

- **TypeScript** — no `any` types, use Zod for runtime validation
- **Tailwind CSS v4** — utility-first, CSS-first configuration
- **TanStack Query** — all data fetching through React Query hooks
- **Named exports** — prefer named exports over default exports
- **Dark theme** — `bg-gray-950` body, `border-gray-800` borders

## Good First Issues

Check the [good first issue](https://github.com/dlupiak/claude-session-dashboard/labels/good%20first%20issue) label for beginner-friendly tasks.

## Questions?

Open a [Discussion](https://github.com/dlupiak/claude-session-dashboard/discussions) or comment on the issue you're working on.
