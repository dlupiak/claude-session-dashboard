# Inventory: research findings

Researched 2026-12-06 against the docs at code.claude.com (skills, sub-agents, mcp, settings,
plugins/loading, managed-settings, managed-mcp) and real transcripts under `~/.claude/projects/`
(read-only; only record types, key names and value types were inspected; nothing was copied).

## 1. Where each kind comes from (per the docs)

### Skills
| Scope | Location | Name |
| --- | --- | --- |
| Managed (enterprise) | `<managed dir>/.claude/skills/<name>/SKILL.md` | frontmatter `name` or dir name |
| User | `~/.claude/skills/<name>/SKILL.md` | same |
| Project | `<project>/.claude/skills/<name>/SKILL.md` (also every parent up to the repo root, and nested dirs once Claude touches them) | same |
| Project (legacy commands) | `<project>/.claude/commands/**/*.md` | file name; subdirs become `a:b` |
| Plugin | `<plugin root>/skills/<name>/SKILL.md` | `plugin-name:skill-name` (frontmatter `name` replaces last segment) |
| Synced from claude.ai | `~/.claude/skills/synced/` | `anthropic-skills:<name>` |
| Bundled | inside Claude Code | e.g. `/doctor`, `/run`, `/claude-api` |

Managed dir: macOS `/Library/Application Support/ClaudeCode/`, Linux/WSL `/etc/claude-code/`,
Windows `C:\Program Files\ClaudeCode\`.

**Precedence (same name):** enterprise > personal (user) > project. Note: skills rank *user over
project*, the opposite of agents. A user/project skill beats a bundled skill of the same name. A
skill beats a `.claude/commands/` file of the same name. Plugin skills never collide (namespaced).

### Subagents
| Priority | Location | Scope |
| --- | --- | --- |
| 1 | `<managed dir>/.claude/agents/` | Managed |
| 2 | `--agents` CLI JSON | Session only (not on disk) |
| 3 | `<project>/.claude/agents/` (recursive; walks up to repo root, closest wins) | Project |
| 4 | `~/.claude/agents/` (recursive) | User |
| 5 | `<plugin>/agents/` (recursive; subfolders become part of the id: `plugin:sub:name`) | Plugin |

Identity comes from frontmatter `name` (not the filename) for managed/project/user. A user or
project agent named like a built-in (e.g. `Explore`) overrides the built-in.

Built-in subagents per docs: `general-purpose`, `Explore`, `Plan`, `claude`, `statusline-setup`,
`claude-code-guide`, `web-fetch` (plus others that appear only in transcripts).

### MCP servers
| Scope | Stored in |
| --- | --- |
| Managed | `<managed dir>/managed-mcp.json` (exclusive set) and `managedMcpServers` in managed settings |
| Local (default `claude mcp add`) | `~/.claude.json` → `projects[<abs project path>].mcpServers` |
| Project (shared) | `<project>/.mcp.json` → `mcpServers` |
| User | `~/.claude.json` → top-level `mcpServers` |
| Plugin | `<plugin root>/.mcp.json` or `mcpServers` in `plugin.json` |
| claude.ai connectors | fetched at runtime; not on disk |

**Precedence (same server):** managed > local > project > user > plugin > connectors. Local /
project / user match by *name*; plugins and connectors match by *endpoint* (same URL or command).
The whole entry from the winning source is used (no field merge).

**Enable / disable state:**
- `.mcp.json` servers need approval: `enableAllProjectMcpServers`, `enabledMcpjsonServers`,
  `disabledMcpjsonServers` (settings files and the per-project entry in `~/.claude.json`).
  A `disabledMcpjsonServers` entry anywhere rejects the server; otherwise unapproved = pending.
- `disabledMcpServers` (per project in `~/.claude.json`) turns off user / plugin / managed /
  connector servers. `enabledMcpServers` is an opt-in list only for default-off built-ins.
- Managed `allowedMcpServers` / `deniedMcpServers` can block servers.

**Tool names:** `mcp__<server>__<tool>`; plugin servers: `mcp__plugin_<plugin>_<server>__<tool>`.
Any character outside `A-Za-z0-9_-` is replaced with `_`.

### Plugins
- Id: `<name>@<marketplace>` (also `@inline` for `--plugin-dir`, `@skills-dir`, `@synced`).
- `enabledPlugins` can be set in: `--add-dir` < user < project < local < `--settings` flag <
  managed (lowest to highest). Merged key by key; highest source that mentions the id wins.
- Installs recorded in `~/.claude/plugins/installed_plugins.json` (`version: 2`):
  `plugins[<id>] = [{ scope: 'user'|'project'|'local', projectPath?, installPath, version, ... }]`.
  Files live under `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/`.

### Settings precedence (general)
managed > command line > local (`.claude/settings.local.json`) > project (`.claude/settings.json`) > user (`~/.claude/settings.json`).

## 2. What the JSONL transcripts record

Inspected the 60 most recent transcripts plus the 150 oldest (types and keys only).

### Usage
- **Skill tool:** assistant `tool_use` with `name: "Skill"`, `input: { skill, args? }`. Plugin
  skills appear as `plugin:skill`. The `tool_result` record carries
  `toolUseResult: { success, commandName }`.
- **Typed slash command:** user record whose string content contains
  `<command-name>/name</command-name>` (built-in commands like `/clear` use the same form).
- **Skills preloaded into a subagent:** in the subagent file, a user record with `<command-name>`
  (already parsed by `createSubagentAccumulator` as `source: 'injected'`).
- **`invoked_skills` attachment:** `{ skills: [{ name, path, content }] }`, `path` e.g.
  `bundled:<name>` — tells bundled skills apart. Re-emitted after compaction.
- **Subagent dispatch:** `tool_use` named `Agent` (≥ 2.1.68) or `Task` (older), input
  `{ description, prompt, subagent_type?, model?, run_in_background?, isolation? }`. The tool
  result's `toolUseResult.agentId` links to `<session>/subagents/agent-<agentId>.jsonl` (+
  `agent-<id>.meta.json`). Already handled by `session-parser.ts` / `subagent-discovery.ts`.
  A dispatch without `subagent_type` is a fork / default agent.
- **MCP tools:** `tool_use` name `mcp__<server>__<tool>`; the server segment is the sanitized
  server name, or `plugin_<plugin>_<server>` for plugin servers. Mapping back = compare against
  the sanitized prefix of each configured server (longest match).
- **Per-request attribution:** assistant records may carry top-level `attributionSkill`,
  `attributionPlugin`, `attributionMcpServer`, `attributionMcpTool` (already in
  `RequestRecord`). This is the only reliable token attribution to a skill / MCP server.
  Subagent tokens are attributed via the subagent's own requests (`AgentInvocation.totalTokens`).
- **`tools-used` records:** `{ tools: string[] }` — tool names used per turn (redundant with
  `tool_use` blocks).

### Availability (yes, recorded in current versions)
Attachment records (`type: "attachment"`, `attachment.type`):
- `skill_listing`: `{ names: string[], skillCount, isInitial, content, digests }` — the skills
  offered to the model. `isInitial: true` at session start; later ones are updates.
- `agent_listing_delta`: `{ addedTypes, removedTypes, builtInTypes, builtInPluginTypes, isInitial }`.
- `deferred_tools_delta`: `{ addedNames, removedNames, pendingMcpServers, needsAuthMcpServers,
  failedMcpServers }` — deferred tools include MCP tools; server lists name MCP servers that
  were connecting / needing auth / failed.
- `mcp_instructions_delta`: `{ addedNames, removedNames }` — MCP servers that sent instructions.
- `api-request-shape` records: `shape.tools[].name` — the exact tool list sent to the API
  (includes non-deferred MCP tools). Present only in some sessions.

Coverage: almost all inspected sessions (including the oldest) had `skill_listing` and
`agent_listing_delta`; a few did not. Sessions without them must be labeled "availability not
recorded" and fall back to "configured now".

Not recorded anywhere: the *scope* of an available item at session time (the listing has names
only). So scope labels always come from today's config and are labeled "configured now".

## 3. Consequences for the design
1. "Used in session" comes from the transcript and is exact.
2. "Listed in session" (availability) comes from the listing attachments when present: names only.
3. "Configured now" comes from config files; scope, source path, enabled state, conflicts.
   Shown with the time it was read; never presented as historical.
4. Token attribution: `attributionSkill` / `attributionMcpServer` / `attributionPlugin` on
   requests, and subagent totals. Anything else is "not attributable".
