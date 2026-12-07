# Claude Session Dashboard

[![npm version](https://img.shields.io/npm/v/claude-session-dashboard)](https://www.npmjs.com/package/claude-session-dashboard)
[![npm downloads](https://img.shields.io/npm/dm/claude-session-dashboard)](https://www.npmjs.com/package/claude-session-dashboard)
[![CI](https://github.com/dlupiak/claude-session-dashboard/actions/workflows/ci.yml/badge.svg)](https://github.com/dlupiak/claude-session-dashboard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

See exactly where your context window goes. Trace every agent delegation. Understand how your Claude Code workflows actually execute — all from your local `~/.claude`, no data sent anywhere.

![Demo: session detail, agent dispatches, delegation timeline and skills](screenshots/demo.gif)

```bash
npx claude-session-dashboard
```

Requires Node.js 20.19 or later. Opens on [http://localhost:3000](http://localhost:3000).

## Why?

Sessions that start sharp gradually get worse as the context window fills up silently. Agent delegation keeps the main session lean, but you can't optimize what you can't see — this dashboard shows which agents ran, in what order, and how much context each step consumed.

## Features

**Agent delegation timeline** ← the unique one
- Gantt-style diagram of every subagent dispatch in a session, in sequence
- Token usage and duration per agent, with zoom for complex multi-agent workflows

**Context window visualization**
- Breakdown of context usage: input, output, cache reads, cache writes
- Per-session and per-agent cost estimates by model and category

**Session browsing and search**
- Full-text search across session names, projects, and branches
- Filter by status, project, model, and date range
- Live indicator for active sessions

**Analytics and stats**
- GitHub-style contribution heatmap of token usage over the past year
- Token usage over time, model distribution, hourly activity
- Per-project sessions, messages, tokens, and duration

![Stats Overview](screenshots/stats-overview-full.png)

![Per-Project Analytics](screenshots/stats-projects.png)

**Skill, agent and MCP inventory**
- For each session: which skills, subagents and MCP servers were available to the model, and which were actually used (count, first and last use, attributed tokens and cost)
- Where each one comes from: built-in, managed, user, project, local or plugin (`name@marketplace`), with overridden items marked as shadowed
- Per-project matrix of the last N sessions and an "unused but loaded" list, to find what costs context and never runs
- Scopes come from your config as it is today and are labelled "configured now"; MCP credentials, env, headers and URLs are never shown, only the host or command name

![Inventory](screenshots/inventory.png)

**Cost estimation**
- Configurable per-model API pricing
- Subscription tier support (Free, Pro, Max 5x/20x)

**Data export** — session summaries, model usage, daily activity, and project analytics as CSV or JSON

**Privacy mode** — anonymize project names, file paths, branch names, and usernames for screenshots and presentations

## Use inside Claude Code

The repo also ships a Claude Code mod that shows the current session inside Claude Code itself, like `/context` or `/cost`, with no localhost server or browser.

**Requires** Claude Code v2.1.287 or later in the terminal, v2.1.286 in the desktop app, or VS Code extension v2.1.299 or later.

```text
/plugin marketplace add dlupiak/claude-session-dashboard
/plugin install session-dashboard@claude-session-dashboard
```

| Command | What it shows |
|---|---|
| `/timeline [session-id\|last]` | Gantt-style timeline of the main agent and every subagent dispatch: start/end, duration, tokens, status. Zoom (all / last 10 min) and pick an agent for its details. |
| `/session-stats [session-id\|last]` | Context fill (input / output / cache read / cache write), estimated cost so far, model mix and top tools. |
| `/inventory [session-id\|last]` | Skills, subagents and MCP servers used in the session and available to it, with the scope each comes from. |

With no argument the commands show the current session and update live as it grows; `last` is the most recent other session in the same repo, including its git worktrees. All are user commands only: the mod registers no tool Claude can call.

The desktop app and VS Code draw the timeline as an SVG chart; the terminal draws block-character bars and a table. Pricing and subscription tier come from `~/.claude-dashboard/settings.json`, the same file the web dashboard's Settings page writes.

**Security and privacy.** Claude Code mods are not sandboxed: they run with your user's permissions. This mod is strictly read-only. It only reads files under `~/.claude/projects/` and `~/.claude-dashboard/settings.json`, and for `/inventory` the Claude Code config that defines skills, agents and MCP servers (`~/.claude/`, `~/.claude.json`, the project's `.claude/` and `.mcp.json`, installed plugins and the managed settings directory). It never reads or shows MCP env values, headers or credentials; it writes no files, makes no network requests, starts no processes and sends no telemetry. The only thing it stores is your last zoom level, in Claude Code's plugin store.

## Install and CLI options

`npx` always runs the latest version. For a global install:

```bash
npm install -g claude-session-dashboard@latest
claude-dashboard
```

```
  -p, --port <number>   Port to listen on (default: 3000)
  --host <hostname>     Host to bind to (default: localhost)
  -o, --open            Open browser after starting
  -v, --version         Show version number
  -h, --help            Show this help message
```

<details>
<summary>From source</summary>

```bash
git clone https://github.com/dlupiak/claude-session-dashboard.git
cd claude-session-dashboard/apps/web
npm install
npm run build
npm start
```

To update, run `git pull`, then `npm install && npm run build` in `apps/web`.

</details>

## How it compares

| Tool | Focus |
|---|---|
| [ccusage](https://github.com/ccusage/ccusage) | CLI token and cost reports by day, month, and session |
| [Claude Code Usage Monitor](https://github.com/Maciek-roboblog/Claude-Code-Usage-Monitor) | Real-time terminal monitor for plan limits |
| [Sniffly](https://github.com/chiphuyen/sniffly) | Web dashboard for usage patterns and error analysis |
| [Claude Code Viewer](https://github.com/d-kimuson/claude-code-viewer) | Web client for reading and continuing sessions |
| **Claude Session Dashboard** | Agent delegation timeline and context window flow per session |

## Privacy

- Runs entirely on localhost
- Read-only: reads `~/.claude`, plus `~/.claude.json`, project `.claude/` and `.mcp.json` files and the managed settings directory for the inventory; never modifies Claude Code data
- No telemetry, no network requests
- Settings and cache live in `~/.claude-dashboard/`

## Troubleshooting

**Port 3000 is already in use** — run on another port: `npx claude-session-dashboard -p 3001`.

**No sessions show up** — the dashboard reads `~/.claude/projects/`. A custom `CLAUDE_CONFIG_DIR` is not supported yet.

**Install fails or the server won't start** — check `node --version`; Node.js 20.19 or later is required.

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, architecture, and conventions. Check [good first issues](https://github.com/dlupiak/claude-session-dashboard/labels/good%20first%20issue) for beginner-friendly tasks. Security issues: see [SECURITY.md](SECURITY.md).

If you find this project useful, consider giving it a star -- it helps others discover it.

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=dlupiak/claude-session-dashboard&type=Date)](https://star-history.com/#dlupiak/claude-session-dashboard&Date)

## License

MIT
