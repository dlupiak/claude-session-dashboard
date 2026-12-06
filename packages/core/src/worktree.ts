// Claude Code puts git worktrees at `<repo>/.claude/worktrees/<name>`; group them under `<repo>` (DECISIONS #23).

export interface RepoOf {
  /** Parent repo for a worktree cwd, else the cwd itself */
  repoPath: string
  repoName: string
  /** `<name>` after `/.claude/worktrees/`, else null */
  worktree: string | null
}

const WORKTREE = /^(.+?)[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)/

/** Last path segment, either separator, ignoring trailing ones. */
export function baseName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p
}

export function repoOf(cwd: string): RepoOf {
  const [, repoPath = cwd, worktree = null] = WORKTREE.exec(cwd) ?? []
  return { repoPath, repoName: baseName(repoPath), worktree }
}
