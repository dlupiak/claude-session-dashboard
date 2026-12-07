import { createFileRoute, Link } from '@tanstack/react-router'
import { repoOf } from '@core/worktree'
import { useQuery } from '@tanstack/react-query'
import { sessionDetailQuery } from '@/features/session-detail/session-detail.queries'
import { TimelineEventsChart } from '@/features/session-detail/timeline-chart'
import { ContextWindowPanel } from '@/features/session-detail/ContextWindowPanel'
import { ToolUsagePanel } from '@/features/session-detail/ToolUsagePanel'
import { ErrorPanel } from '@/features/session-detail/ErrorPanel'
import { AgentDispatchesPanel, SkillInvocationsPanel } from '@/features/session-detail/AgentsSkillsPanel'
import { TasksPanel } from '@/features/session-detail/TasksPanel'
import { CostEstimationPanel } from '@/features/cost-estimation/CostEstimationPanel'
import { CostSummaryLine } from '@/features/cost-estimation/CostSummaryLine'
import { ActiveSessionBanner } from '@/features/session-detail/ActiveSessionBanner'
import { useIsSessionActive } from '@/features/sessions/useIsSessionActive'
import { formatDuration, formatDateTime } from '@/lib/utils/format'
import { activeDurationMs, ACTIVE_TIME_HINT } from '@/lib/utils/active-time'
import { sessionToJSON, downloadFile } from '@/lib/utils/export-utils'
import { ExportDropdown } from '@/components/ExportDropdown'
import { SessionIdDisplay } from '@/features/session-detail/SessionIdDisplay'
import { usePrivacy } from '@/features/privacy/PrivacyContext'
import { SessionInventoryTab } from '@/features/inventory/SessionInventoryTab'
import { z } from 'zod'

const searchSchema = z.object({
  project: z.string().optional(),
  tab: z.enum(['overview', 'inventory']).optional().catch(undefined),
})

const TABS = [
  { id: undefined, label: 'Overview' },
  { id: 'inventory', label: 'Inventory' },
] as const

export const Route = createFileRoute('/_dashboard/sessions/$sessionId')({
  validateSearch: searchSchema,
  component: SessionDetailPage,
})

function SessionDetailPage() {
  const { sessionId } = Route.useParams()
  const { project = '', tab } = Route.useSearch()

  const { privacyMode, anonymizeProjectName, anonymizeBranch } = usePrivacy()
  const isActive = useIsSessionActive(sessionId)

  const { data: detail, isLoading, error } = useQuery(
    sessionDetailQuery(sessionId, project, isActive),
  )

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-48 animate-pulse rounded bg-gray-800" />
        <div className="h-64 animate-pulse rounded-xl bg-gray-900/50" />
      </div>
    )
  }

  if (error || !detail) {
    return (
      <div className="py-12 text-center">
        <p className="text-sm text-red-400">
          Failed to load session: {error?.message ?? 'Not found'}
        </p>
        <Link
          to="/sessions"
          className="mt-2 inline-block text-sm text-brand-300 hover:underline"
        >
          Back to sessions
        </Link>
      </div>
    )
  }

  const startedAt = detail.turns[0]?.timestamp
  const timestampsMs = [
    ...detail.turns.map((t) => Date.parse(t.timestamp)),
    ...detail.requests.map((r) => Date.parse(r.timestamp)),
  ].filter(Number.isFinite)
  // reduce, not Math.max(...): spread can overflow the call stack on huge sessions
  const durationMs = timestampsMs.length
    ? timestampsMs.reduce((a, b) => Math.max(a, b)) - timestampsMs.reduce((a, b) => Math.min(a, b))
    : 0
  const activeMs = activeDurationMs(timestampsMs)

  // Worktree sessions show their parent repo, like the sessions list (DECISIONS #23)
  const repo = detail.cwd
    ? repoOf(detail.cwd)
    : { repoName: detail.projectName, worktree: null }

  return (
    <div>
      {isActive && <ActiveSessionBanner />}

      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <Link
            to="/sessions"
            className="text-xs text-gray-500 hover:text-gray-300"
          >
            &larr; Sessions
          </Link>
          <div className="mt-1 flex items-center gap-2">
            <h1 className="text-xl font-bold text-gray-100">
              {privacyMode ? anonymizeProjectName(repo.repoName) : repo.repoName}
            </h1>
            {repo.worktree && (
              <span
                title="Git worktree"
                className="max-w-60 truncate rounded bg-gray-800 px-1.5 py-0.5 font-mono text-[10px] text-gray-400"
              >
                worktree {anonymizeBranch(repo.worktree)}
              </span>
            )}
          </div>
          <div className="mt-1 flex items-center gap-3 text-xs text-gray-400">
            {detail.branch && (
              <span className="font-mono">{anonymizeBranch(detail.branch)}</span>
            )}
            {startedAt && <span>{formatDateTime(startedAt)}</span>}
            <span title={`${ACTIVE_TIME_HINT}. Wall-clock: ${formatDuration(durationMs)}`}>
              {formatDuration(activeMs)} active
            </span>
            <span title="Transcript records shown in the timeline">
              {detail.turns.length} {detail.turns.length === 1 ? 'record' : 'records'}
            </span>
            <CostSummaryLine
              tokensByModel={detail.ownTokensByModel ?? detail.tokensByModel}
              ownOnly={detail.ownTokensByModel !== undefined}
            />
          </div>
          {detail.models.length > 0 && (
            <div className="mt-1 flex gap-1">
              {detail.models.map((m) => (
                <span
                  key={m}
                  className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] font-mono text-gray-400"
                >
                  {m.replace(/^claude-/, '').split('-202')[0]}
                </span>
              ))}
            </div>
          )}
          <div className="mt-1">
            <SessionIdDisplay sessionId={sessionId} interactive={detail.isInteractive} />
          </div>
        </div>
        <div className="flex items-center gap-3">
          <ExportDropdown
            options={[
              {
                label: 'Export Session (JSON)',
                onClick: () =>
                  downloadFile(
                    sessionToJSON(detail),
                    `session-${sessionId.slice(0, 8)}.json`,
                    'application/json',
                  ),
              },
            ]}
          />
        </div>
      </div>

      {/* Tabs */}
      <div className="mt-4 flex gap-4 border-b border-gray-800">
        {TABS.map((t) => {
          const active = (t.id === 'inventory') === (tab === 'inventory')
          return (
            <Link
              key={t.label}
              from={Route.fullPath}
              search={(prev) => ({ ...prev, tab: t.id })}
              className={`-mb-px border-b-2 px-1 pb-2 text-sm ${
                active ? 'border-brand-500 text-gray-100' : 'border-transparent text-gray-400 hover:text-gray-200'
              }`}
            >
              {t.label}
            </Link>
          )
        })}
      </div>

      {tab === 'inventory' ? (
        <div className="mt-6">
          <SessionInventoryTab sessionId={sessionId} projectPath={project} />
        </div>
      ) : (
      <>
      {/* Stats grid */}
      <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
        <ContextWindowPanel
          contextWindow={detail.contextWindow}
          tokens={detail.ownTokens ?? detail.totalTokens}
          requests={detail.requests.filter((r) => !r.originSessionId)}
          privacyMode={privacyMode}
        />
        <ToolUsagePanel toolFrequency={detail.toolFrequency} />
      </div>

      {/* Cost estimation */}
      <div className="mt-4">
        <CostEstimationPanel
          tokensByModel={detail.tokensByModel}
          ownTokensByModel={detail.ownTokensByModel}
          parentSession={detail.parentSession}
          projectPath={project}
          claudeCodeCost={detail.claudeCodeCost}
          linesChanged={detail.linesChanged}
          activeMs={activeMs}
          apiCalls={detail.requests.filter((r) => !r.originSessionId).length}
        />
      </div>

      {/* Agent Dispatches */}
      {detail.agents.length > 0 && (
        <div className="mt-4">
          <AgentDispatchesPanel agents={detail.agents} />
        </div>
      )}

      {/* Tasks */}
      {detail.tasks.length > 0 && (
        <div className="mt-4">
          <TasksPanel tasks={detail.tasks} />
        </div>
      )}

      <div className="mt-4">
        <ErrorPanel errors={detail.errors} />
      </div>

      {/* Timeline Events Chart */}
      <div className="mt-6">
        <h2 className="mb-3 text-sm font-semibold text-gray-300">Timeline</h2>
        <TimelineEventsChart
          turns={detail.turns}
          agents={detail.agents}
          skills={detail.skills}
          errors={detail.errors}
          events={detail.events}
        />
      </div>

      {/* Skill Invocations */}
      {(detail.skills.length > 0 || detail.agents.some(a => (a.skills?.length ?? 0) > 0)) && (
        <div className="mt-6">
          <SkillInvocationsPanel agents={detail.agents} skills={detail.skills} />
        </div>
      )}
      </>
      )}
    </div>
  )
}
