# Security Policy

[![CodeQL](https://github.com/dlupiak/claude-session-dashboard/actions/workflows/codeql.yml/badge.svg)](https://github.com/dlupiak/claude-session-dashboard/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://img.shields.io/ossf-scorecard/github.com/dlupiak/claude-session-dashboard)](https://securityscorecards.dev/viewer/?uri=github.com/dlupiak/claude-session-dashboard)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/12094/badge)](https://www.bestpractices.dev/projects/12094)
[![codecov](https://codecov.io/gh/dlupiak/claude-session-dashboard/graph/badge.svg)](https://codecov.io/gh/dlupiak/claude-session-dashboard)
[![Socket](https://img.shields.io/badge/Socket-secured-green?logo=socket.dev)](https://socket.dev/npm/package/claude-session-dashboard)

## Supported Versions

Only the latest release receives security updates.

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, use [GitHub Security Advisories](https://github.com/dlupiak/claude-session-dashboard/security/advisories/new) to report them privately.

Include:
- Description of the vulnerability
- Steps to reproduce
- Suggested fix (if any)

I'll acknowledge reports within 48 hours and provide an action plan within 7 days.

## Scope

This is a **local-only, read-only** dashboard — no server, no auth, no external network requests. Security concerns are limited to:
- Path traversal outside `~/.claude`
- XSS from crafted session data
- Dependency vulnerabilities
