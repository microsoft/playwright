---
name: playwright-dev
description: Explains how to develop Playwright - add APIs, write tests, add MCP tools, CLI commands, and vendor dependencies.
---

# Playwright Development Guide

See [AGENTS.md](../../../AGENTS.md) for monorepo structure, build/test/lint commands, and coding conventions.

## Detailed Guides

- [Adding and Modifying APIs](api.md) — define API docs, implement client/server, add tests
- [Writing Tests](testing.md) — test directories and fixtures, test identifiers, regression tests, how to force a race, test hooks
- [MCP Tools and CLI Commands](tools.md) — add MCP tools, CLI commands, config options
- [Vendor Dependencies & Bundling](vendor.md) — utilsBundle, coreBundle, babelBundle; adding vendored npm packages; DEPS.list; `check_deps`
- [Updating WebKit Safari Version](webkit-safari-version.md) — update the Safari version string in the WebKit user-agent
- [Bisecting Across Published Versions](bisect-published-versions.md) — reproduce regressions side-by-side from npm and diff `node_modules/playwright/lib/` between versions
- [Dashboard](dashboard.md) - the UI powering the "playwright cli show" command, and how to work on it

## Design Documents

How Playwright works, in `docs/design/`:

- [Library Architecture](../../../docs/design/library.md) — client/server/dispatcher structure, protocol layer, DEPS rules
- [MCP Tools and CLI Architecture](../../../docs/design/tools.md) — directory structure, execution flow
- [Trace System](../../../docs/design/trace-system-guide.md) — trace format, recording, loading, trace viewer
- [WebView (iOS Safari) Backend](../../../docs/design/webview.md) — `webkit/webview/` against stock Mobile Safari; provisional-target pause/resume; what's upstream vs Playwright patches; local + CI test setup
- [Security of Servers](../../../docs/design/server-security.md) — attackers and mitigations for every server that Playwright starts
