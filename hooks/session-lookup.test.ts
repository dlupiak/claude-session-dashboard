import { expect, test } from 'claude-code/testing'
import { listProjectSessions } from './session-source'
import type { Io } from './session-source'

// Synthetic projects root: a repo, two of its worktrees, and an unrelated project with a similar prefix.
const ROOT = '/home/u/.claude/projects'
const TREE: Record<string, Array<{ name: string; kind: 'file' | 'directory'; mtimeMs: number }>> = {
  [ROOT]: [
    { name: '-home-u-code-app', kind: 'directory', mtimeMs: 0 },
    { name: '-home-u-code-app--claude-worktrees-fix-a-111111', kind: 'directory', mtimeMs: 0 },
    { name: '-home-u-code-app--claude-worktrees-feat-b-222222', kind: 'directory', mtimeMs: 0 },
    { name: '-home-u-code-app-other', kind: 'directory', mtimeMs: 0 },
  ],
  [`${ROOT}/-home-u-code-app`]: [
    { name: 'main-old.jsonl', kind: 'file', mtimeMs: 10 },
    { name: 'notes.txt', kind: 'file', mtimeMs: 99 },
  ],
  [`${ROOT}/-home-u-code-app--claude-worktrees-fix-a-111111`]: [{ name: 'wt-a.jsonl', kind: 'file', mtimeMs: 30 }],
  [`${ROOT}/-home-u-code-app--claude-worktrees-feat-b-222222`]: [{ name: 'wt-b.jsonl', kind: 'file', mtimeMs: 20 }],
  [`${ROOT}/-home-u-code-app-other`]: [{ name: 'other.jsonl', kind: 'file', mtimeMs: 50 }],
}

const io = { fs: { list: async (dir: string) => TREE[dir] ?? [] } } as unknown as Pick<Io, 'fs'>

test('lists sessions of the main checkout and all its worktrees, newest first', async () => {
  const ids = (await listProjectSessions(io, `${ROOT}/-home-u-code-app`)).map((s) => s.id)
  expect(ids).toEqual(['wt-a', 'wt-b', 'main-old'])
})

test('from inside a worktree, also lists the main checkout and sibling worktrees', async () => {
  const ids = (await listProjectSessions(io, `${ROOT}/-home-u-code-app--claude-worktrees-feat-b-222222`)).map((s) => s.id)
  expect(ids).toEqual(['wt-a', 'wt-b', 'main-old'])
})

test('respects the limit across dirs', async () => {
  const ids = (await listProjectSessions(io, `${ROOT}/-home-u-code-app`, 2)).map((s) => s.id)
  expect(ids).toEqual(['wt-a', 'wt-b'])
})
