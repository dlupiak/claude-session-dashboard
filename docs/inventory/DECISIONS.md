# Inventory: decisions to review

Each entry: decision / alternatives / why.

1. **Availability source = transcript listing attachments.**
   Alt: config files only. Why: `skill_listing`, `agent_listing_delta`, `deferred_tools_delta`,
   `mcp_instructions_delta`, `api-request-shape` record what was offered at session time.
   Config is shown separately as "configured now" with its read time.

2. **Scope labels always come from today's config.** Alt: infer scope from the listing. Why: the
   listing has names only. An item listed in the session but not found in today's config is
   shown as scope `unknown` ("not configured now"), or `builtin` when Claude Code marks it so
   (`builtInTypes` for agents, `bundled:` path in `invoked_skills` for skills).

3. **Project skills/agents read only from `<project>/.claude/` (no walk up to the repo root, no
   nested dirs).** Alt: walk parents. Why: the session cwd is the project path we know; walking up
   needs a repo-root detection that the mod's `$.fs` cannot do cheaply. Known gap.

4. **`.claude/commands/*.md` files are listed as skills** (kind `skill`, same scope). Why: they
   share the `/` namespace and the docs treat them as skills.

5. **Synced claude.ai skills (`~/.claude/skills/synced/`) are scope `user`** with source note
   "synced from claude.ai" and name `anthropic-skills:<name>`. Why: the requested scope list has
   no separate entry; they live under the user dir.

6. **MCP redaction:** only the URL host (URL transports) or the command basename (stdio) is
   exposed. `env`, `headers`, `args`, URL path/query/userinfo are never copied into results.
   Alt: show full command. Why: args and URLs often carry tokens.

7. **Plugin MCP duplicates are detected by endpoint** (same URL host+path or same command+args
   compared internally, never exported) per docs. Local/project/user match by name.

8. **`--agents`, `--add-dir`, `--settings` and `--mcp-config` sources are not resolved**: they
   exist only for a session and leave no file. Items they provided show as `unknown` if listed.

9. **Managed dir** is the platform default (`/Library/Application Support/ClaudeCode` on macOS,
   `/etc/claude-code` on Linux, `C:\Program Files\ClaudeCode` on Windows). MDM/registry/
   server-managed settings are not read.

10. **Session detail "tab"**: the page had no tabs; a two-tab bar (Overview | Inventory) driven by
    the `tab` search param was added instead of a separate route.

11. **"Unused but loaded"** = items no one of the last N sessions used that were loaded: when any of
    those sessions recorded availability, "loaded" = listed in at least one session; otherwise =
    enabled in today's config (built-ins excluded). N defaults to 20, set via `?n=`.

12. **Token attribution** only from `attributionSkill` / `attributionMcpServer` request fields and
    subagent request totals. Skills without attribution fields show "—" (not attributable),
    never an estimate.

13. **Built-in agent list is taken from the docs** (`general-purpose`, `Explore`, `Plan`,
    `claude`, `statusline-setup`, `claude-code-guide`, `web-fetch`) and merged with transcript
    `builtInTypes`.

14. **Plugin MCP item names are `plugin:<plugin>:<server>`**, the form Claude Code itself writes to
    `disabledMcpServers` (checked against the real `~/.claude.json` format, not copied). Why:
    avoids collisions with user server names and makes the disable lookup exact.

15. **Typed slash commands** (`<command-name>/x</command-name>`) that match no configured or listed
    skill are dropped only when the name is in `BUILTIN_COMMANDS`; others stay with scope `unknown`.

16. **Enable/disable state applies after precedence**: a disabled project server does not hand its
    name to a lower-scope server of the same name.

17. **URLs parsed by regex in core** (no `URL` global in the mod runtime). Unparseable URL → empty
    endpoint. Non-default ports kept in the host.

18. **Config dir never comes from the client.** Session inventory reads project config only from the
    transcript's cwd (none → user/global only, `projectResolved: false`); project inventory only for
    a scanned project, from its recorded cwd.

19. **"Listed" = listed at some point in the session** (union; removals not subtracted). Pending,
    needs-auth and failed MCP servers go to `mcpServersNotConnected`, not `mcpServers`.

20. **Plugin command vs skill of the same name** inside one plugin: the skill wins and the command
    is marked shadowed (mirrors the non-plugin rule; the docs don't state it for plugins).

21. **Mod reads files ≤ 4 MiB only** (`$.fs.read` limit). A larger `~/.claude.json` is treated as
    missing in the mod pane, so its local/user MCP servers don't show there. The web app has no limit.

22. **Unconfigured MCP servers get a source label.** A listed/used MCP server found in no config file
    is scope `user` with note "claude.ai connector" when its name is a UUID (8-4-4-4-12 hex);
    otherwise, if the session's first non-empty transcript `entrypoint` is set and not `cli`, scope
    `builtin` with note "provided by <entrypoint> (not in config files)"; otherwise `unknown`.
    Alt: leave all as `unknown`; keep a hard-coded list of host server names. Why: the transcript
    has no other origin signal, a name list goes stale, and UUID-named connectors match #5 (claude.ai
    items are `user`). Caveats: a CLI `--mcp-config` server in a non-`cli` host session is also
    labelled `builtin`; connector display names are not in transcripts, so connectors show by UUID.
    The entrypoint is kept on `SessionAvailability`, so sessions without listing records stay `unknown`.

23. **Git worktrees are grouped under their parent repo.** Claude Code creates worktrees at
    `<repo>/.claude/worktrees/<name>`, and each gets its own `~/.claude/projects` dir. A session whose
    recorded cwd contains `/.claude/worktrees/<name>` (either separator) is grouped under `<repo>`
    (`repoOf` in `packages/core/src/worktree.ts`); any other cwd is its own repo; no cwd falls back
    to the decoded project dir. Sessions list (dropdown, filter, card), project analytics and the
    inventory picker, matrix and global "used in projects" group by repo. The project matrix reads
    config from the repo path (the main checkout), derived on the server from the transcript cwd
    (#18 holds). The session Inventory tab keeps reading the session's own cwd (the worktree
    checkout) and names the worktree and its repo. Matrix and card links keep each session's own
    project dir path, which locates its transcript.
    Alt: `git worktree list`, reading the worktree's `.git` file, or the transcript `isWorktree`
    flag. Why: the path is recorded even after the worktree is deleted, and it needs no filesystem
    or git access (the app only reads `~/.claude`); `isWorktree` could confirm detection later.
    Caveats: worktrees made outside `.claude/worktrees/` are not grouped; a plain-checkout cwd is
    now its repo, so names come from the real cwd instead of the lossy decoded dir name
    (`my-app`, not `app`); a session started in a repo subdirectory stays its own project.

## Blocked
- **Docker flow:** the repo has no Dockerfile or compose file on this branch or its base, so there
  is no Docker flow to smoke-test. Only the npx flow (`node bin/cli.mjs`, `npm pack --dry-run`) was checked.
- **Playwright e2e** (`npm run e2e`) was not run: not part of the requested gates; unit tests,
  build and a manual browser check of the built app were done instead.
