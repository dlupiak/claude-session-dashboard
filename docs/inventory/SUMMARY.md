# Inventory: summary

Branch `feat/inventory` (from `feature/claude-code-mod` at `fa67e4d`). Local commits only; nothing pushed.

## What was built

For each session and project: which skills, subagents and MCP servers are configured (with scope),
which were listed to the model in the session, and which were used (count, first/last use,
attributed tokens and cost).

- **Shared core** `packages/core/src/inventory.ts` (used by the web app and the mod):
  - `resolveInventory(io, ctx)`: skills, agents and MCP servers from managed, user, project, local
    and plugin sources, plus built-in agents. Applies precedence: skills managed > user > project;
    agents managed > project > user, with user/project overriding built-ins; MCP managed > local >
    project > user, with plugins deduped by endpoint. Losers stay in the list as `shadowed`, with
    the winner and the reason. Also MCP enable state (`.mcp.json` approval, `disabledMcpServers`,
    `deniedMcpServers`), plugin enable source (`enabledPlugins` merged across settings files), and
    plugin namespacing (`plugin:skill`, `plugin:sub:agent`, `mcp__plugin_<p>_<s>__`).
  - MCP redaction: only the transport and the URL host or command basename leave the module.
    `env`, `headers`, `args`, URL userinfo, path and query are never copied.
  - The session accumulator now records **availability** from the transcript (`skill_listing`,
    `agent_listing_delta`, `deferred_tools_delta`, `mcp_instructions_delta`, `api-request-shape`,
    `invoked_skills`), plus typed slash commands and the session `cwd`.
  - `extractUsage`, `joinInventory`, `unusedAcrossSessions`, `mcpServerOfTool`.
- **Web app**
  - Session detail has an **Overview | Inventory** tab bar (`?tab=inventory`). The Inventory tab
    shows a Used table and an Available table split into "Listed in session" and "Configured now,
    not listed". It has kind and scope filters, scope and state badges, and "(now)" column labels.
    It also shows the config read time and a note when the transcript has no availability records.
  - `/inventory` is a global view of user, managed and plugin items and the projects that used
    each one. `/inventory?project=…&n=10|20|50` is a project matrix (items × last N sessions:
    ● used, ○ listed but not used, · not listed, ? not recorded) with an "Unused but loaded" list.
  - Privacy mode anonymizes project names, home and project paths in sources and warnings.
  - Git worktree sessions (`<repo>/.claude/worktrees/<name>`) are grouped under their parent repo
    in the sessions list, project analytics and inventory. The project matrix reads the repo's
    config; the session Inventory tab reads the worktree's and names the worktree (#23).
- **Mod**: `/inventory [session-id|last]` opens the `Inventory` pane. It uses only Box, Text and
  Button, so it works on all surfaces. It has a session picker and a kind filter. Its "Used in
  session" scopes are marked `*` (today's config), and "Available (configured now, read HH:MM)"
  includes session-listed items that are no longer configured. Plugin version is now 0.2.0.

Research and design: [FINDINGS.md](FINDINGS.md), [PLAN.md](PLAN.md), [DECISIONS.md](DECISIONS.md).

## How to test

Web:
```bash
cd apps/web
npm run typecheck && npm run lint && npm test && npm run build
node bin/cli.mjs --port 3457   # then open http://localhost:3457/inventory
```
Open any session and select the **Inventory** tab, or go to `/inventory` and pick a project.

Mod:
```bash
bash tools/test-mod.sh                       # claude plugin validate + plugin test on an isolated copy
claude --plugin-dir /path/to/claude-session-dashboard
```
In that session, run `/inventory`. You can also run `/inventory last` or `/inventory <session-id>`.

Results at the last commit:
- typecheck passes (web + core).
- lint: 0 errors, 13 `react-refresh` warnings in route, privacy and theme files. Those files already had the warning; the new `inventory.tsx` route gets the same one.
- 1063 unit tests pass.
- The build succeeds, and the client bundle has no `os.homedir`.
- `claude plugin validate`: passed with warnings, all also present at the base commit: 13 type warnings in `hooks/register.test.tsx`, plus README and icon notes on the isolated copy.
- 33 mod tests pass.
- Built-app smoke test: `/`, `/sessions`, `/stats`, `/errors`, `/settings` and `/inventory` return 200.
- `npm pack --dry-run`: 72 files.
- The session Inventory tab, the global view and the project matrix were each checked in a browser against real data.

## Known gaps
- **Scope is always today's config.** The transcript records names only, never scopes. Items
  listed in a session but missing from today's config show as `unknown`.
- **Project config is read only from `<cwd>/.claude`.** Parent directories up to the repo root,
  nested `.claude/skills`, `--add-dir`, `--agents`, `--settings`, `--mcp-config`, MDM/registry and
  server-managed settings are not read.
- **claude.ai connectors and bundled skills** are not on disk. They appear only when a transcript
  lists or uses them. Connectors show by UUID (no display name in transcripts).
- **"Listed" means listed at any point in the session.** Removals in listing deltas are not
  subtracted.
- **MCP availability matching is name-based.** A server only seen through tool names whose name
  contains `__` is credited to the segment before the first `__`. Usage mapping handles it correctly.
- **Token attribution** exists only where Claude Code wrote `attributionSkill` /
  `attributionMcpServer`, or as subagent totals. Everything else shows "—". Agent cost is null when
  any dispatch of that type lacks an `agentId`.
- **Mod: files over 4 MiB** (most likely a large `~/.claude.json`) can't be read through `$.fs.read`,
  so their MCP servers are missing from the pane.
- **Web usage cache** is keyed on the main transcript's mtime only, so later subagent writes don't
  refresh it. It is capped at 500 entries.
- **Docker flow:** there are no Docker files in the repo, so this was not tested. Playwright e2e
  was not run.

## Please review (from DECISIONS.md)
1. Availability comes from transcript listing attachments; config is shown as "configured now" (#1, #2).
2. Project skills and agents are read only from `<project>/.claude/`, with no walk up to the repo root (#3).
3. Legacy `.claude/commands/*.md` files count as skills, and synced claude.ai skills count as scope `user` (#4, #5).
4. MCP redaction keeps only the host or the command basename (#6). Plugin dedupe is by endpoint (#7).
5. Session-only sources (`--agents`, `--add-dir`, `--settings`, `--mcp-config`) are not resolved (#8). Only the default managed dir is read (#9).
6. The session page got a tab bar instead of a separate route (#10).
7. "Unused but loaded" counts listed items when any session recorded availability, and today's enabled config otherwise. Built-ins are never counted unless listed (#11).
8. Token attribution only from attribution fields and subagent totals (#12). The built-in agent list comes from the docs (#13).
9. Plugin MCP item names use the form `plugin:<plugin>:<server>` (#14).
10. Typed-only commands are dropped only when they are known built-ins (#15).
11. **Precedence before enable state** (#16): a disabled or pending project `.mcp.json` server still
    shadows a user server of the same name. The docs don't settle this, so please confirm it
    matches Claude Code's behaviour.
12. URLs are parsed with a regex in core (#17). The config dir never comes from client parameters (#18).
13. "Listed" means at any point in the session. Not-connected MCP servers are kept separate (#19).
14. Within one plugin, a skill shadows a command of the same name (#20). The mod's 4 MiB read limit (#21).
15. Blocked: Docker (no files), e2e not run.
16. Worktrees are detected only by the `.claude/worktrees/` path convention and grouped under their repo (#23).

## Commits on the branch
```
c784b7c feat(inventory): group worktree sessions under their parent repo
ca28a5b feat(project-analytics): group worktree sessions under their parent repo
aa9e70a feat(sessions): group worktree sessions under their parent repo
c296d19 feat(core): derive parent repo and worktree name from a session cwd
4f31526 fix(web): keep node-only modules out of the client bundle for the inventory tab
76d268c docs(inventory): record review-driven decisions
e96a8e0 fix(mod): mark inventory scopes as today's config and show listed items no longer configured
627092d fix(web): never read config from client paths; label config as current and anonymize inventory paths
077b38a fix(web): validate session ids before resolving transcript paths
32c0ed8 fix(core): harden MCP endpoint redaction and correct listed, unused and MCP usage mapping
fee9ea8 fix(core): shadow a plugin command when the same plugin ships a skill of that name
ae22f8e feat(web): add inventory tab, project matrix and global inventory view
c5725aa feat(mod): add /inventory pane with used and available skills, agents and MCP servers
ac47e49 feat(core): record the session working directory in the session detail
dd795eb feat(core): resolve skill, agent and MCP inventory with scopes and session usage
75eff80 docs(inventory): research findings, plan and decisions
```
Plus the final `docs(inventory): add summary` commit that adds this file.
