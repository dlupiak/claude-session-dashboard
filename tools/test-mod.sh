#!/usr/bin/env bash
# Validates and tests the Claude Code mod in isolation: `plugin test` runs every *.test.ts(x) under its
# directory (no filter flag), so run it on a copy holding only what an installed plugin has.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

mkdir -p "$tmp/.claude-plugin" "$tmp/packages/core"
cp "$root/.claude-plugin/plugin.json" "$tmp/.claude-plugin/"
cp -R "$root/hooks" "$root/types" "$tmp/"
cp -R "$root/packages/core/src" "$tmp/packages/core/"

claude="${CLAUDE_BIN:-claude}"
"$claude" plugin validate "$tmp"
"$claude" plugin test "$tmp"
