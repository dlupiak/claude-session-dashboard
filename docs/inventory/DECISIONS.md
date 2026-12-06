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

## Blocked
(none yet)
