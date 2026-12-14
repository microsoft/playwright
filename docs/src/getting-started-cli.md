---
id: getting-started-cli
title: "Coding agents"
---

## Introduction

Playwright comes with `playwright-cli`, a command-line interface for browser automation designed for coding agents. It provides token-efficient browser control through concise CLI commands and installable skills, making it ideal for agents that need to balance browser automation with large codebases and reasoning within limited context windows.

This guide covers the essentials. See the [Playwright CLI documentation](https://playwright.dev/agent-cli/introduction) for the complete reference.

### `playwright-cli` vs Playwright MCP

- **`playwright-cli`** is best for **coding agents** (Claude Code, GitHub Copilot, etc.) that favor token-efficient, skill-based workflows. CLI commands avoid loading large tool schemas and verbose accessibility trees into the model context.
- **MCP** is best for specialized agentic loops that benefit from persistent state and iterative reasoning over page structure, such as exploratory automation or long-running autonomous workflows. See the [MCP getting started guide](./getting-started-mcp.md).

## Prerequisites

Before you begin, make sure you have the following installed:
- [Node.js](https://nodejs.org/) 20 or newer
- A coding agent: Claude Code, GitHub Copilot, or similar

## Installation

Install `playwright-cli` globally:

```bash
npm install -g @playwright/cli@latest
playwright-cli --help
```

Playwright 1.59 and newer also bundles the CLI. In a project that already has Playwright installed, use `npx playwright cli` in place of `playwright-cli` in all commands:

```bash
npx playwright cli --help
```

### Installing skills

Coding agents like Claude Code and GitHub Copilot can use locally installed skills for richer context about available commands:

```bash
playwright-cli install --skills            # install into .claude/skills
playwright-cli install --skills=agents     # install into .agents/skills, for other agents
playwright-cli install --skills --global   # install into your home directory, for all projects
```

The skill describes the commands below and comes with reference guides for specific tasks, such as running and debugging Playwright tests, generating tests, mocking requests, tracing and video recording.

### Skills-less operation

You can also point your agent at the CLI directly and let it discover commands on its own:

```txt
Test the "add todo" flow on https://demo.playwright.dev/todomvc using playwright-cli.
Check playwright-cli --help for available commands.
```

## First Steps

### Interactive demo

Try asking your coding agent:

```txt
Use playwright skills to test https://demo.playwright.dev/todomvc/.
Take screenshots for all successful and failing scenarios.
```

### Manual walkthrough

You can also run commands manually to see how the CLI works:

```bash
playwright-cli open https://demo.playwright.dev/todomvc/ --headed
playwright-cli type "Buy groceries"
playwright-cli press Enter
playwright-cli type "Water flowers"
playwright-cli press Enter
playwright-cli check e21
playwright-cli screenshot
```

After each command, the CLI outputs a snapshot of the current page state:

```txt
### Page
- Page URL: https://demo.playwright.dev/todomvc/#/
- Page Title: React • TodoMVC
### Snapshot r1
- [Snapshot](.playwright-cli/page-2026-02-14T19-22-42-679Z.yml)
```

## Core Commands

### Interacting with pages

```bash
playwright-cli open [url]               # open browser, optionally navigate to url
playwright-cli goto <url>               # navigate to a url
playwright-cli click <ref> [button]     # click an element
playwright-cli dblclick <ref> [button]  # double click an element
playwright-cli type <text>              # type text into editable element
playwright-cli fill <ref> <text>        # fill text into editable element
playwright-cli fill <ref> <text> --submit # fill and press Enter
playwright-cli select <ref> <value>     # select an option in a dropdown
playwright-cli check <ref>              # check a checkbox or radio button
playwright-cli uncheck <ref>            # uncheck a checkbox
playwright-cli hover <ref>              # hover over element
playwright-cli drag <startRef> <endRef> # drag and drop between elements
playwright-cli drop <ref> --path=<file> # drop files onto an element from outside the page
playwright-cli upload <files...>        # upload one or multiple files
playwright-cli dialog-accept [prompt]   # accept a dialog
playwright-cli dialog-dismiss           # dismiss a dialog
playwright-cli resize <w> <h>           # resize the browser window
playwright-cli close                    # close the browser
```

### Targeting elements

Use element refs from snapshots to target elements:

```bash
playwright-cli snapshot                 # get snapshot with element refs
playwright-cli click e15                # click using a ref
```

You can also use CSS selectors or Playwright locators:

```bash
playwright-cli click "#main > button.submit"
playwright-cli click "getByRole('button', { name: 'Submit' })"
playwright-cli click "getByTestId('submit-button')"
```

### Screenshots and snapshots

```bash
playwright-cli snapshot                 # capture page snapshot
playwright-cli snapshot [ref]           # snapshot a specific element
playwright-cli snapshot --depth=N       # limit snapshot depth
playwright-cli snapshot --filename=f    # save snapshot to specific file
playwright-cli find <text>              # search the snapshot, returns matching nodes
playwright-cli find --regex <pattern>   # search the snapshot with a regexp
playwright-cli screenshot               # screenshot of the current page
playwright-cli screenshot [ref]         # screenshot of a specific element
playwright-cli screenshot --filename=f  # save with specific filename
playwright-cli screenshot --full-page   # capture the full scrollable page
playwright-cli screenshot --hires       # capture using device pixels
playwright-cli pdf                      # save page as PDF
```

Each snapshot of the whole page has a revision name such as `r1`. When a command changes the page only a little, the reply also lists the changes since the previous revision under `Snapshot changes since r1`, so the agent does not need to read the new snapshot file:

```txt
  - main [ref=e2]:
    - list [ref=e9]:
-     - listitem [ref=e10]: Draft
+     - listitem [ref=e10]: Published
```

On a large page, `find` is cheaper than a full snapshot: it returns only the matching nodes with a few lines of context around each match.

### Navigation

```bash
playwright-cli go-back                  # go back
playwright-cli go-forward               # go forward
playwright-cli reload                   # reload the page
```

### Keyboard and mouse

```bash
playwright-cli press <key>              # press a key (e.g. Enter, ArrowLeft)
playwright-cli keydown <key>            # key down
playwright-cli keyup <key>              # key up
playwright-cli mousemove <x> <y>        # move mouse
playwright-cli mousedown [button]       # mouse button down
playwright-cli mouseup [button]         # mouse button up
playwright-cli mousewheel <dx> <dy>     # scroll by pixels, negative dy scrolls up
```

### Tabs

```bash
playwright-cli tab-list                 # list all tabs
playwright-cli tab-new [url]            # create a new tab
playwright-cli tab-select <index>       # select a tab
playwright-cli tab-close [index]        # close a tab
```

Pass `--isolated-context=<name>` to `tab-new` to open the tab in a separate browser context. Tabs in the same isolated context share cookies and storage, so you can sign in as two users side by side.

### Network

```bash
playwright-cli requests                 # list network requests since page load
playwright-cli requests --filter=<regexp> # only requests with a matching URL
playwright-cli request <num>            # show full details of a single request
playwright-cli response-body <num>      # show only the response body
playwright-cli websocket-frames <num>   # list the frames of a WebSocket connection
playwright-cli websocket-frame <num> <frame> # show the payload of one frame
playwright-cli route <pattern> [opts]   # mock, abort or modify network requests
playwright-cli route-list               # list active routes
playwright-cli unroute [pattern]        # remove routes
playwright-cli network-state-set offline # simulate offline mode
```

A route can return a mocked response, abort the request, or fetch the response from another URL:

```bash
playwright-cli route "**/api/users" --body='{"users":[]}' --content-type=application/json
playwright-cli route "**/api/users" --body-file=users.json
playwright-cli route "**/analytics/**" --abort
playwright-cli route "https://cdn.example.com/app.js" --upstream=http://localhost:3000/app.js
```

### Storage

```bash
playwright-cli state-save [filename]    # save storage state (cookies, localStorage)
playwright-cli state-load <filename>    # load storage state

# Cookies
playwright-cli cookie-list [--domain]   # list cookies
playwright-cli cookie-get <name>        # get a cookie
playwright-cli cookie-set <name> <val>  # set a cookie
playwright-cli cookie-delete <name>     # delete a cookie
playwright-cli cookie-clear             # clear all cookies

# localStorage
playwright-cli localstorage-list        # list entries
playwright-cli localstorage-get <key>   # get value
playwright-cli localstorage-set <k> <v> # set value
playwright-cli localstorage-delete <k>  # delete entry
playwright-cli localstorage-clear       # clear all
```

The `sessionstorage-list`, `sessionstorage-get`, `sessionstorage-set`, `sessionstorage-delete` and `sessionstorage-clear` commands do the same for sessionStorage.

### Emulation

```bash
playwright-cli set-color-scheme dark    # emulate the light or dark color scheme
playwright-cli set-reduced-motion reduce # emulate the reduced motion preference
playwright-cli set-forced-colors active # emulate forced colors mode
playwright-cli set-contrast more        # emulate the preferred contrast
playwright-cli set-media print          # emulate the CSS media type
playwright-cli clear-color-scheme       # each set-* command has a matching clear-*
```

### DevTools

```bash
playwright-cli console [min-level]      # list console messages
playwright-cli eval <func> [ref]        # evaluate JavaScript on page or element
playwright-cli run-code <code>          # run Playwright code snippet
playwright-cli run-code --filename=f    # run Playwright code from a file
playwright-cli generate-locator <ref>   # generate a Playwright locator for an element
playwright-cli highlight <ref>          # show a highlight overlay for an element
playwright-cli tracing-start            # start trace recording
playwright-cli tracing-stop             # stop trace recording
playwright-cli recording-start          # record user actions in the browser
playwright-cli recording-stop           # stop recording, print actions as Playwright code
playwright-cli video-start [filename]   # start video recording
playwright-cli video-chapter <title>    # add chapter marker to video
playwright-cli video-show-actions       # annotate each action with a callout in the video
playwright-cli video-stop               # stop video recording
```

The extension of the video filename selects the format: `.webm` records VP9 video in all browsers, `.mp4` records AV1 video in Chromium. Without a filename, Chromium records MP4 and other browsers record WebM. Sessions attached through the browser extension record WebM only.

### Debugging tests

Run a Playwright test with `--debug=cli` to pause it at the start and print a session name. Attach to that session to explore the page, then step through the test:

```bash
npx playwright test --debug=cli         # prints debugging instructions with a session name
playwright-cli attach tw-abcdef         # attach to the paused test
playwright-cli pause-at <file>:<line>   # run the test up to a location
playwright-cli step-over                # step over the next call
playwright-cli resume                   # resume the test
```

### WebMCP

Pages can register their own tools for agents through the experimental [WebMCP](https://webmachinelearning.github.io/webmcp/) API. The tools a page registers are listed at the top of the page snapshot, and they can be called directly:

```bash
playwright-cli webmcp-list                       # list tools registered by the page
playwright-cli webmcp-call <name> [--params]     # call one, passing a JSON object
playwright-cli webmcp-call <name> --frame=<frame> # call a tool registered in a specific frame
```

Tool names, descriptions, schemas and results are provided by the page, so treat them as untrusted input.

### Output for scripts

The global `--raw` option strips the page status and the generated code from the output, and keeps the result value, errors and the snapshot. Use it to pipe the output into other tools. The global `--json` option wraps each reply as JSON:

```bash
playwright-cli --raw eval "document.title"
playwright-cli --raw snapshot > before.yml
playwright-cli list --json
```

## Sessions

The CLI keeps the browser profile in memory by default — cookies and storage state are preserved between calls within a session but lost when the browser closes. Use `--persistent` to save the profile to disk.

### Named sessions

Run multiple browser instances for different projects. Pass `-s=name` or `--session name` to a command to talk to a specific browser:

```bash
playwright-cli open https://playwright.dev
playwright-cli -s=example open https://example.com --persistent
playwright-cli -s=example click e6
playwright-cli list                     # list all sessions
```

You can configure your coding agent to use a specific session:

```bash
PLAYWRIGHT_CLI_SESSION=todo-app claude .
```

### Session management

```bash
playwright-cli list                     # list all sessions
playwright-cli list --all               # also list other workspaces, and browsers available to attach
playwright-cli close-all                # close all browsers
playwright-cli kill-all                 # forcefully kill all browser processes
playwright-cli -s=name close            # close a named browser
playwright-cli -s=name delete-data      # delete user data for a named session
```

A headless session shuts itself down after an hour without commands, so a session an agent forgot to close does not keep a browser running. Headed and attached browsers are never closed automatically. Change the timeout with `open --idle-timeout=<ms>` or `timeouts.idle` in the config file, and pass `0` to disable it.

## Monitoring

Use `playwright-cli show` to open a visual dashboard for observing and controlling all running browser sessions:

```bash
playwright-cli show
playwright-cli show --port=9223         # serve the dashboard over HTTP instead of opening a window
playwright-cli show --annotate          # ask the user for UI review or design feedback
```

The dashboard provides:

- **Session grid** — all active sessions grouped by workspace, each with a live screencast preview, session name, current URL, and page title. Click any session to zoom in. You can also close running sessions or delete the data of inactive ones.
- **Session detail** — a live view of the selected session with tab bar, navigation controls, and full remote control. Click into the viewport to take over mouse and keyboard; press Escape to release.

With `--annotate`, the user draws boxes on the live page and types comments. The agent receives the annotated screenshot, the snapshot of the marked region, and the notes.

## Configuration

### Headed mode

The CLI runs headless by default. To see the browser:

```bash
playwright-cli open https://playwright.dev --headed
```

### Browser selection

```bash
playwright-cli open --browser=chrome    # use specific browser
playwright-cli open --browser=firefox
playwright-cli open --browser=webkit
playwright-cli open --browser=msedge
```

### Device emulation

```bash
playwright-cli open --mobile            # emulate a generic mobile device
playwright-cli open --device="iPhone 15" # emulate a specific device
```

`--mobile` emulates Pixel 10 in Chromium and iPhone 17 in WebKit, and is not supported in Firefox. Mobile pages are usually lighter, so snapshots are smaller and cost fewer tokens.

### Configuration file

For advanced settings, use a JSON or INI config file:

```bash
playwright-cli --config path/to/config.json open example.com
```

The CLI also loads `.playwright/cli.config.json` automatically if present, and `~/.playwright/cli.config.json` as global defaults. The workspace config overrides the global one, environment variables override config files, and command-line options override everything else.

The config file supports browser options, context options, network rules, timeouts, and more. See the [configuration reference](https://playwright.dev/agent-cli/configuration) for the full schema and the list of environment variables.

### Connecting to your browser

Instead of launching a new browser, `playwright-cli attach` connects to a browser that is already running. Use `detach` to disconnect and leave that browser open.

To work with your own tabs and logged-in sessions, install the [Playwright Extension](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm) in Chrome or Edge and attach through it:

```bash
playwright-cli attach --extension=chrome   # or --extension=msedge
```

The session controls only the tabs you select and the tabs it opens. These tabs form a tab group named after the session:

```bash
playwright-cli attach --extension=chrome --session=finance --session-color=blue
playwright-cli -s=finance goto https://example.com
playwright-cli -s=finance detach        # leave the tabs open
playwright-cli -s=finance detach --close-tabs # or close the tabs of the session
```

The extension connects to the default browser profile. Run `playwright-cli list --all` to see other profiles, and browsers with remote debugging enabled. Each entry that is ready comes with the command to attach to it:

```bash
playwright-cli attach --cdp="extension://chrome/Profile 1" # another profile, through the extension
playwright-cli attach --cdp=remote-debugging://chrome   # Chrome with remote debugging enabled
playwright-cli attach --cdp=http://localhost:9222       # any CDP endpoint
```

See the [extension guide](https://github.com/microsoft/playwright/blob/main/packages/extension/README.md) for tab ownership, connection approval and profiles.

## Quick Reference

| Action                    | Command                                             |
| ------------------------- | --------------------------------------------------- |
| **Install CLI**           | `npm install -g @playwright/cli@latest`             |
| **Install skills**        | `playwright-cli install --skills`                   |
| **Open a page**           | `playwright-cli open https://example.com`           |
| **Click an element**      | `playwright-cli click e15`                          |
| **Type text**             | `playwright-cli type "hello world"`                 |
| **Take a screenshot**     | `playwright-cli screenshot`                         |
| **Get page snapshot**     | `playwright-cli snapshot`                           |
| **Search the snapshot**   | `playwright-cli find "Add to cart"`                 |
| **Run headed**            | `playwright-cli open https://example.com --headed`  |
| **Use Firefox**           | `playwright-cli open --browser=firefox`             |
| **Emulate a mobile device** | `playwright-cli open --mobile`                    |
| **Use your own browser**  | `playwright-cli attach --extension=chrome`          |
| **Debug a test**          | `npx playwright test --debug=cli`                   |
| **Monitor sessions**      | `playwright-cli show`                               |
| **List page WebMCP tools** | `playwright-cli webmcp-list`                       |

## What's Next

- [Explore the full Playwright CLI documentation](https://playwright.dev/agent-cli/introduction)
- [Set up Playwright MCP for agentic loops](./getting-started-mcp.md)
- [Write tests using web-first assertions, page fixtures, and locators](./writing-tests.md)
- [Learn more about the Trace Viewer](./trace-viewer.md)
