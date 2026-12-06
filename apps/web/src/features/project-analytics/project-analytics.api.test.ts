import { describe, it, expect } from 'vitest'
import type { ResolvedTimeRange } from '@/lib/filters/time-range'
import { buildLedger } from '@/lib/parsers/request-ledger'
import type { LedgerSession } from '@/lib/parsers/request-ledger'
import { ledgerSession, local, msg, req } from '@/test/ledger-fixtures'
import { aggregateProjectAnalytics } from './project-analytics.api'

function session(id: string, projectPath: string, start: string, end: string, o: Partial<LedgerSession> = {}) {
  return ledgerSession(id, start, end, { projectPath, projectName: projectPath.slice(1), ...o })
}

function run(sessions: LedgerSession[], range: ResolvedTimeRange | null = null) {
  return aggregateProjectAnalytics(buildLedger(sessions), range)
}

describe('aggregateProjectAnalytics', () => {
  it('handles no sessions', () => {
    expect(run([]).projects).toEqual([])
  })

  it('groups sessions by project and counts active ones', () => {
    const r = run([
      session('1', '/a', local(2026, 1, 1), local(2026, 1, 1, 1), { isActive: true }),
      session('2', '/a', local(2026, 1, 2), local(2026, 1, 2, 1)),
      session('3', '/b', local(2026, 1, 3), local(2026, 1, 3, 1)),
    ])
    const a = r.projects.find((p) => p.projectPath === '/a')!
    expect(a).toMatchObject({ totalSessions: 2, activeSessions: 1 })
    expect(r.projects.find((p) => p.projectPath === '/b')?.totalSessions).toBe(1)
  })

  it('groups worktree sessions under their parent repo and counts worktrees', () => {
    const wt = (id: string, name: string, start: string) =>
      session(id, `/app//claude/worktrees/${name}`, start, start, { repoPath: '/app', repoName: 'app', worktree: name })
    const r = run([
      session('1', '/app', local(2026, 1, 1), local(2026, 1, 1, 1), { repoPath: '/app', repoName: 'app' }),
      wt('2', 'fix-a', local(2026, 1, 2)),
      wt('3', 'fix-a', local(2026, 1, 3)),
      { ...wt('4', 'fix-b', local(2026, 1, 4)), messages: [msg('m1', local(2026, 1, 4))], requests: [req('r1', local(2026, 1, 4), 1, 7)] },
    ])
    expect(r.projects).toHaveLength(1)
    expect(r.projects[0]).toMatchObject({
      projectPath: '/app',
      projectName: 'app',
      totalSessions: 4,
      worktrees: 2,
      totalMessages: 1,
      outputTokens: 7,
    })
  })

  it('sums owned messages and active time, and finds first/last timestamps', () => {
    const s1 = session('1', '/a', local(2026, 1, 1, 10), local(2026, 1, 1, 11), {
      messages: [msg('m1', local(2026, 1, 1, 10, 5)), msg('m2', local(2026, 1, 1, 10, 6))],
    })
    const s2 = session('2', '/a', local(2026, 1, 3, 10), local(2026, 1, 3, 13), {
      messages: [msg('m3', local(2026, 1, 3, 10, 5))],
      requests: [req('r1', local(2026, 1, 3, 12), 1, 1)],
    })
    const [p] = run([s1, s2]).projects
    expect(p.totalMessages).toBe(3)
    // s1: 1 min gap; s2: message -> request 1h55m apart, capped at 5 min
    expect(p.totalActiveMs).toBe(6 * 60_000)
    expect(p.firstSessionAt).toBe(s1.startedAt)
    expect(p.lastSessionAt).toBe(s2.lastActiveAt)
    expect(p.projectName).toBe('a')
  })

  it('sums output tokens (main and subagent) and breaks usage down by model', () => {
    const s = session('1', '/a', local(2026, 1, 1, 10), local(2026, 1, 1, 11), {
      requests: [
        req('r1', local(2026, 1, 1, 10, 1), 10, 100),
        req('r2', local(2026, 1, 1, 10, 2), 20, 200, { model: 'haiku', source: 'subagent', agentId: 'x' }),
        req('r3', local(2026, 1, 1, 10, 3), 5, 50),
      ],
    })
    const [p] = run([s]).projects
    expect(p.outputTokens).toBe(350)
    expect(p.tokensByModel.opus).toMatchObject({ inputTokens: 15, outputTokens: 150 })
    expect(p.tokensByModel.haiku).toMatchObject({ inputTokens: 20, outputTokens: 200 })
  })

  it('sorts projects by most recent activity first', () => {
    const r = run([
      session('1', '/a', local(2026, 1, 1), local(2026, 1, 1, 1)),
      session('2', '/b', local(2026, 1, 3), local(2026, 1, 3, 1)),
      session('3', '/c', local(2026, 1, 2), local(2026, 1, 2, 1)),
    ])
    expect(r.projects.map((p) => p.projectPath)).toEqual(['/b', '/c', '/a'])
  })

  it('has zeroed tokens for a project with no requests', () => {
    const [p] = run([session('1', '/a', local(2026, 1, 1), local(2026, 1, 1, 1))]).projects
    expect(p.outputTokens).toBe(0)
    expect(p.tokensByModel).toEqual({})
  })

  describe('forked sessions sharing request ids', () => {
    const shared = [
      req('main-1', local(2026, 3, 1, 10), 10, 100),
      req('sub-1', local(2026, 3, 1, 10, 1), 20, 200, { source: 'subagent', agentId: 'a1' }),
    ]
    const parent = session('parent', '/a', local(2026, 3, 1, 9), local(2026, 3, 1, 11), { requests: shared })
    const fork = session('fork', '/b', local(2026, 3, 2, 9), local(2026, 3, 2, 11), {
      requests: [...shared, req('fork-own', local(2026, 3, 2, 10), 1, 7)],
    })

    it('counts shared output once (including subagent) and attributes it to the earlier session project', () => {
      const r = run([parent, fork])
      const a = r.projects.find((p) => p.projectPath === '/a')!
      const b = r.projects.find((p) => p.projectPath === '/b')!
      expect(a.outputTokens).toBe(300)
      expect(b.outputTokens).toBe(7)
      expect(a.outputTokens + b.outputTokens).toBe(307)
    })

    it('counts shared output once within the same project', () => {
      const sameProjectFork = { ...fork, projectPath: '/a', projectName: 'a', repoPath: '/a', repoName: 'a' }
      const [p] = run([parent, sameProjectFork]).projects
      expect(p.outputTokens).toBe(307)
      expect(p.tokensByModel.opus.apiCalls).toBe(3)
    })

    it('counts copied messages once', () => {
      const m = msg('shared-u', local(2026, 3, 1, 10, 30))
      const [p] = run([
        { ...parent, messages: [m] },
        { ...fork, projectPath: '/a', repoPath: '/a', messages: [m, msg('own-u', local(2026, 3, 2, 10, 30))] },
      ]).projects
      expect(p.totalMessages).toBe(2)
    })

    it('counts active time of copied records once (owned by the parent)', () => {
      // parent: 10:00 -> 10:04 (4 min). Child copies both, then works 12:00 -> 12:02 (2 min).
      const copied = [msg('p1', local(2026, 3, 1, 10)), msg('p2', local(2026, 3, 1, 10, 4))]
      const p = session('p', '/a', local(2026, 3, 1, 10), local(2026, 3, 1, 10, 4), { messages: copied })
      const c = session('c', '/a', local(2026, 3, 1, 10), local(2026, 3, 1, 12, 2), {
        messages: [...copied, msg('c1', local(2026, 3, 1, 12)), msg('c2', local(2026, 3, 1, 12, 2))],
      })
      const [proj] = run([p, c]).projects
      expect(proj.totalActiveMs).toBe(6 * 60_000)
    })
  })

  describe('with range', () => {
    const range: ResolvedTimeRange = {
      startMs: new Date(2026, 2, 10).getTime(),
      endMs: new Date(2026, 2, 12).getTime(),
      startDay: '2026-03-10',
      endDay: '2026-03-12',
    }

    it('counts only in-range requests/messages and drops non-overlapping sessions/projects', () => {
      const inRange = session('in', '/a', local(2026, 3, 10, 10), local(2026, 3, 10, 11), {
        requests: [req('a', local(2026, 3, 10, 10, 5), 1, 100)],
        messages: [msg('m', local(2026, 3, 10, 10, 5))],
      })
      const outOfRange = session('out', '/a', local(2026, 2, 1, 10), local(2026, 2, 1, 11), {
        requests: [req('b', local(2026, 2, 1, 10, 5), 1, 9000)],
        messages: [msg('n', local(2026, 2, 1, 10, 5))],
      })
      const otherProject = session('other', '/b', local(2026, 2, 1, 10), local(2026, 2, 1, 11))
      const r = run([inRange, outOfRange, otherProject], range)
      expect(r.projects.map((p) => p.projectPath)).toEqual(['/a'])
      expect(r.projects[0]).toMatchObject({ totalSessions: 1, totalMessages: 1, outputTokens: 100 })
    })

    it('excludes out-of-range requests of a session that overlaps the range', () => {
      const s = session('s', '/a', local(2026, 3, 9, 20), local(2026, 3, 10, 2), {
        requests: [req('before', local(2026, 3, 9, 21), 1, 500), req('after', local(2026, 3, 10, 1), 1, 5)],
        messages: [msg('m1', local(2026, 3, 9, 21)), msg('m2', local(2026, 3, 10, 1))],
      })
      const [p] = run([s], range).projects
      expect(p.outputTokens).toBe(5)
      expect(p.totalMessages).toBe(1)
      expect(p.totalSessions).toBe(1)
    })

    it('counts only in-range timestamps in totalActiveMs for a session that started before the range', () => {
      const s = session('s', '/a', local(2026, 3, 9, 23, 58), local(2026, 3, 10, 0, 3), {
        messages: [msg('m1', local(2026, 3, 9, 23, 58)), msg('m2', local(2026, 3, 10, 0, 1)), msg('m3', local(2026, 3, 10, 0, 3))],
      })
      const [p] = run([s], range).projects
      expect(p.totalActiveMs).toBe(2 * 60_000)
    })

    it('with null range matches the default', () => {
      const s = session('s', '/a', local(2026, 3, 10, 22), local(2026, 3, 10, 23))
      const l = buildLedger([s])
      expect(aggregateProjectAnalytics(l, null)).toEqual(aggregateProjectAnalytics(l))
    })
  })
})
