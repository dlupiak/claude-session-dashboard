import { repoOf } from '../src/worktree'

describe('repoOf', () => {
  it('maps a worktree cwd to its parent repo and worktree name', () => {
    expect(repoOf('/home/u/code/app/.claude/worktrees/fix-x-abc123')).toEqual({
      repoPath: '/home/u/code/app',
      repoName: 'app',
      worktree: 'fix-x-abc123',
    })
  })

  it('maps a subdirectory of a worktree to the same repo and worktree', () => {
    expect(repoOf('/home/u/code/app/.claude/worktrees/fix-x-abc123/apps/web')).toEqual({
      repoPath: '/home/u/code/app',
      repoName: 'app',
      worktree: 'fix-x-abc123',
    })
  })

  it('handles backslash separators', () => {
    expect(repoOf('C:\\code\\app\\.claude\\worktrees\\wt1\\src')).toEqual({
      repoPath: 'C:\\code\\app',
      repoName: 'app',
      worktree: 'wt1',
    })
  })

  it('returns a plain cwd as its own repo with no worktree', () => {
    expect(repoOf('/home/u/code/app')).toEqual({ repoPath: '/home/u/code/app', repoName: 'app', worktree: null })
    expect(repoOf('/home/u/code/app/')).toEqual({ repoPath: '/home/u/code/app/', repoName: 'app', worktree: null })
  })

  it('does not treat other .claude subdirectories or a bare worktrees dir as a worktree', () => {
    expect(repoOf('/home/u/code/app/.claude/agents').worktree).toBeNull()
    expect(repoOf('/home/u/code/app/.claude/worktrees').worktree).toBeNull()
    expect(repoOf('/home/u/code/app/x.claude/worktrees/w').worktree).toBeNull()
  })
})
