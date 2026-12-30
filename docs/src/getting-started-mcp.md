---
id: getting-started-mcp
title: "Playwright MCP"
---

## Introduction

The Playwright MCP server provides browser automation capabilities through the [Model Context Protocol](https://modelcontextprotocol.io), enabling LLMs to interact with web pages using structured accessibility snapshots. It works with VS Code, Cursor, Windsurf, Claude Desktop, and any other MCP client — no vision models required.

This guide covers the essentials. See the [Playwright MCP documentation](https://playwright.dev/mcp/introduction) for the complete reference.

### Playwright MCP vs `playwright-cli`

- **MCP** is best for specialized agentic loops that benefit from persistent state and iterative reasoning over page structure, such as exploratory automation or long-running autonomous workflows.
- **`playwright-cli`** is best for **coding agents** (Claude Code, GitHub Copilot, etc.) that favor token-efficient, skill-based workflows. See the [coding agents guide](./getting-started-cli.md).

## Prerequisites

Before you begin, make sure you have the following installed:
- [Node.js](https://nodejs.org/) 20 or newer
- An MCP client: VS Code, Cursor, Windsurf, Claude Code, Claude Desktop, or similar

## Getting Started

### Installation

Add the Playwright MCP server to your client using the standard configuration:

```json
{
  "mcpServers": {
    "playwright": {
      "command": "npx",
      "args": [
        "@playwright/mcp@latest"
      ]
    }
  }
}
```

#### VS Code

Click one of the buttons below to install directly:

[<img src="https://img.shields.io/badge/VS_Code-VS_Code?style=flat-square&label=Install%20Server&color=0098FF" alt="Install in VS Code" />](https://insiders.vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522playwright%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522%2540playwright%252Fmcp%2540latest%2522%255D%257D) [<img alt="Install in VS Code Insiders" src="https://img.shields.io/badge/VS_Code_Insiders-VS_Code_Insiders?style=flat-square&label=Install%20Server&color=24bfa5" />](https://insiders.vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522playwright%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522%2540playwright%252Fmcp%2540latest%2522%255D%257D)

Or install via the VS Code CLI:

```bash
code --add-mcp '{"name":"playwright","command":"npx","args":["@playwright/mcp@latest"]}'
```

#### Cursor

[<img src="https://cursor.com/deeplink/mcp-install-dark.svg" alt="Install in Cursor" />](https://cursor.com/en/install-mcp?name=Playwright&config=eyJjb21tYW5kIjoibnB4IEBwbGF5d3JpZ2h0L21jcEBsYXRlc3QifQ%3D%3D)

Or go to `Cursor Settings` → `MCP` → `Add new MCP Server` and use command type with `npx @playwright/mcp@latest`.

#### Claude Code

```bash
claude mcp add playwright npx @playwright/mcp@latest
```

#### Claude Desktop

Follow the MCP install [guide](https://modelcontextprotocol.io/quickstart/user) and use the standard config above.

#### Codex

```bash
codex mcp add playwright npx "@playwright/mcp@latest"
```

#### Other clients

The standard configuration works with most MCP clients, including Windsurf, Cline, Copilot CLI, Gemini CLI, Goose, Kiro, opencode, and others. See the [instructions for each client](https://github.com/microsoft/playwright-mcp#getting-started), or consult your client's MCP documentation for where to place the config.

### First interaction

Once the server is connected, ask your AI assistant to interact with a web page:

```txt
Navigate to https://demo.playwright.dev/todomvc and add a few todo items.
```

The assistant will use Playwright MCP tools to open the browser, navigate to the page, and interact with elements — all through structured accessibility snapshots rather than screenshots.

## Core Features

### Accessibility snapshots

Playwright MCP operates on the page's accessibility tree, not pixels. When a tool runs, it returns a structured snapshot showing the page elements, their roles, and text content. The LLM uses element references from these snapshots to interact with the page:

```txt
- heading "todos" [level=1]
- textbox "What needs to be done?" [ref=e5]
- listitem:
  - checkbox "Toggle Todo" [ref=e10]
  - text: "Buy groceries"
```

The LLM reads this snapshot and uses `ref=e5` to type into the textbox or `ref=e10` to check the checkbox.

Each snapshot has a revision name such as `r1`. When an action changes the page only a little, the response also lists the changes since the previous revision, so the LLM does not need to compare two snapshots:

```txt
  - listitem:
-   - checkbox "Toggle Todo" [ref=e10]
+   - checkbox "Toggle Todo" [checked] [ref=e10]
```

On a large page, the `browser_find` tool searches the snapshot for text or a regular expression and returns only the matching nodes with their refs.

### Interacting with pages

Playwright MCP provides tools for all common browser interactions:

-   **Navigation**: Open URLs and go back in history.
-   **Clicking and typing**: Click elements, type text, fill forms, select dropdowns.
-   **Screenshots**: Capture the current page or specific elements for visual verification.
-   **Keyboard and mouse**: Press keys, hover, drag and drop.
-   **Files**: Upload files through a file chooser, or drop files and data onto an element.
-   **Dialogs**: Accept or dismiss browser dialogs.
-   **Tabs**: Create, close, and switch between browser tabs.
-   **Waiting**: Wait for text to appear or disappear.
-   **Emulation**: Resize the window, switch between the light and dark color scheme and other media features.

### Running Playwright code

For complex interactions that go beyond individual tool calls, use the `browser_run_code_unsafe` tool to execute Playwright scripts directly. This tool runs arbitrary JavaScript in the Playwright server process and is RCE-equivalent — only enable it for trusted MCP clients:

```txt
Run this Playwright code to verify the todo count:
async (page) => {
  const count = await page.getByTestId('todo-count').textContent();
  return count;
}
```

### Network and console

Inspect what the page does while the assistant works with it:

-   **View network requests**: List the requests of the page and of its service workers since page load, then look at the headers and body of a single request.
-   **Console messages**: Access browser console output for debugging.

### Capabilities

The tools above are always available. Other groups of tools are opt-in. Enable them with the `--caps` option:

```json
{
  "mcpServers": {
    "playwright": {
      "command": "npx",
      "args": [
        "@playwright/mcp@latest",
        "--caps=network,storage"
      ]
    }
  }
}
```

| Capability | Tools                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------- |
| `network`  | Mock, abort or modify requests that match a URL pattern, and simulate offline mode              |
| `storage`  | Save and restore the storage state; read and change cookies, localStorage and sessionStorage    |
| `devtools` | Record traces and videos, record user actions as code, highlight elements, ask the user to annotate the page |
| `testing`  | Generate locators and verify that elements, text and values are present                         |
| `vision`   | Click, move and drag the mouse by coordinates, for elements that are not in the snapshot        |
| `pdf`      | Save the page as PDF                                                                            |

See the [capabilities reference](https://playwright.dev/mcp/capabilities) for the list of tools in each group.

### WebMCP tools

Pages can register their own tools for agents through the experimental [WebMCP](https://webmachinelearning.github.io/webmcp/) API. The tools of the current tab are offered as MCP tools named `webmcp_<tool>`. Pass `--no-webmcp` to turn this off.

Tool names, descriptions, schemas and results are provided by the page, so treat them as untrusted input.


## Configuration

### Headed mode

By default, Playwright MCP runs the browser in headed mode so you can see what's happening. To run headless:

```json
{
  "mcpServers": {
    "playwright": {
      "command": "npx",
      "args": [
        "@playwright/mcp@latest",
        "--headless"
      ]
    }
  }
}
```

### Browser selection

Choose which browser to use:

```json
{
  "mcpServers": {
    "playwright": {
      "command": "npx",
      "args": [
        "@playwright/mcp@latest",
        "--browser=firefox"
      ]
    }
  }
}
```

Supported values: `chrome`, `firefox`, `webkit`, `msedge`.

To emulate a device, pass `--device="iPhone 15"`, or `--mobile` for a generic mobile device (Pixel 10 in Chromium, iPhone 17 in WebKit). Mobile pages are usually lighter, so snapshots are smaller and cost fewer tokens.

### User profile

Playwright MCP supports three profile modes:

-   **Persistent (default)**: Login state and cookies are preserved between sessions. The profile is stored in `ms-playwright/mcp-{channel}-{workspace-hash}` in your platform's cache directory, so different projects get separate profiles automatically. Override with `--user-data-dir`.
-   **Isolated**: Each session starts fresh. Pass `--isolated` to enable. You can load initial state with `--storage-state`.
-   **Browser extension**: Connect to your existing browser tabs. Pass `--extension` to enable, see [below](#connecting-to-your-browser).

:::note
A persistent profile can be used by one browser at a time. To run several MCP clients in the same workspace in parallel, start the additional clients with `--isolated` or with their own `--user-data-dir`.
:::

### Connecting to your browser

Install the [Playwright Extension](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm) in Chrome or Edge and pass `--extension` to work with your own tabs and logged-in sessions instead of a new browser:

```json
{
  "mcpServers": {
    "playwright": {
      "command": "npx",
      "args": [
        "@playwright/mcp@latest",
        "--extension"
      ]
    }
  }
}
```

On the first tool call, the browser opens a page where you approve the connection and select the tabs that the client can control. The client reaches only these tabs and the tabs it opens. They form a tab group, which you can name and color with `--session-name` and `--session-color`.

The extension connects to the default browser profile. Pass `--profile-dir-name="Profile 2"` to connect to another one. See the [extension guide](https://github.com/microsoft/playwright/blob/main/packages/extension/README.md) for tab ownership, approving connections with a token, and working in the background.

Without the extension, `--cdp-endpoint` attaches to a browser that is already running. It takes a CDP endpoint URL, or `remote-debugging://chrome` for Chrome with remote debugging enabled.

### Idle timeout

A page that keeps animating or rendering costs CPU for as long as the browser is open, and an agent session can last hours. A headless browser launched by the server is therefore closed after an hour without tool calls. Headed browsers, and browsers attached over `--cdp-endpoint` or `--extension`, are never closed automatically. Pass `--idle-timeout` to set the timeout in milliseconds for any mode, or `0` to disable it:

```json
{
  "mcpServers": {
    "playwright": {
      "command": "npx",
      "args": [
        "@playwright/mcp@latest",
        "--idle-timeout=300000"
      ]
    }
  }
}
```

When no tool call has completed for that long, the browser is closed, headed or not, the same way as if you had closed it by hand. The next tool call launches a new browser, so the agent navigates again. The timer never fires while a tool call is running.

-   With `--isolated`, cookies and storage kept in memory are lost on an idle close. Use the persistent profile or `--storage-state` to keep them. Each client has its own timer: the context of an idle client is closed while other clients keep working, and the browser is closed once no client has a context.
-   With `--cdp-endpoint` or `--extension`, the browser is not owned by the server, so there is no default timeout, and an explicit one only disconnects from it, leaving its pages open. With `--extension`, the next tool call goes through the connect flow again.
-   With `--shared-browser-context`, the timer spans all clients: a client that is idle while others keep working keeps its tabs and state, and the shared browser is closed only once every client has been idle for the timeout.

### Initial page state

To prepare each page before the assistant uses it, pass `--init-script` with a JavaScript file that is evaluated in every page before the page's own scripts, or `--init-page` with a TypeScript file that receives the Playwright page object:

```js generic title="init-page.ts"
export default async ({ page }) => {
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: 37.7749, longitude: -122.4194 });
};
```

### Configuration file

For advanced configuration, use a JSON config file:

```bash
npx @playwright/mcp@latest --config path/to/config.json
```

The config file supports browser options, context options, network rules, timeouts, and more. See the [Playwright MCP repository](https://github.com/microsoft/playwright-mcp/blob/main/config.d.ts) for the full schema, and the [configuration reference](https://playwright.dev/mcp/configuration/options) for all command-line options and their environment variables.

### Standalone server

When running a headed browser on a system without a display or from IDE worker processes, start the MCP server separately with HTTP transport:

```bash
npx @playwright/mcp@latest --port 8931
```

HTTP sessions use a five-second heartbeat timeout. If your MCP client or proxy does not answer server-initiated pings, set `PLAYWRIGHT_MCP_PING_TIMEOUT_MS` to a longer timeout in milliseconds. Set it to `0` to disable the heartbeat.

Then point your MCP client to the HTTP endpoint:

```json
{
  "mcpServers": {
    "playwright": {
      "url": "http://localhost:8931/mcp"
    }
  }
}
```

The server listens on localhost. Pass `--host 0.0.0.0` to listen on all interfaces, and list the host names that clients use to reach the server in `--allowed-hosts`. `localhost` and IP addresses are always allowed. Web pages cannot call its tools.

When several HTTP clients use the same server, automatically named outputs have separate client directories. Explicitly named outputs keep their workspace-relative or absolute destinations by default. Pass `--isolate-named-outputs` to insert a client-specific directory before the basename: `reports/result.png` becomes `reports/<client-id>/result.png`. This also applies to absolute output paths, but not to input paths or stdio sessions. Set `isolateNamedOutputs: true` in JSON, `isolateNamedOutputs = true` in INI, or `PLAYWRIGHT_MCP_ISOLATE_NAMED_OUTPUTS=true` for the same behavior. This prevents accidental overwrites; it does not restrict clients' file access.

### Docker

The `mcr.microsoft.com/playwright/mcp` image runs the server with headless Chromium:

```json
{
  "mcpServers": {
    "playwright": {
      "command": "docker",
      "args": ["run", "-i", "--rm", "--init", "--pull=always", "mcr.microsoft.com/playwright/mcp"]
    }
  }
}
```

## Security

Playwright MCP is not a security boundary. Options such as `--allowed-origins`, `--blocked-origins` and `--secrets`, and the file access that is limited to the workspace by default, guard against mistakes of the LLM, not against a deliberate attack. Rely on the permissions of your MCP client, and see [MCP Security Best Practices](https://modelcontextprotocol.io/docs/tutorials/security/security_best_practices) for guidance on securing your deployment.

## Quick Reference

| Action                    | How to do it                                                  |
| ------------------------- | ------------------------------------------------------------- |
| **Install server**        | Add standard config to your MCP client                        |
| **Navigate to a page**    | Ask: "Go to https://example.com"                              |
| **Click an element**      | Ask: "Click the Submit button"                                |
| **Fill a form**           | Ask: "Fill in the email field with test@example.com"          |
| **Take a screenshot**     | Ask: "Take a screenshot of the page"                          |
| **Run Playwright code**   | Ask: "Run this Playwright code: ..."                          |
| **Mock an API**           | Pass `--caps=network`, then ask: "Mock the /api/users endpoint to return ..." |
| **Use headed mode**       | Default. Pass `--headless` to disable                         |
| **Choose a browser**      | Pass `--browser=firefox` in args                              |
| **Emulate a mobile device** | Pass `--mobile` in args                                     |
| **Use your own browser**  | Pass `--extension` in args                                    |

## What's Next

-   [Explore the full Playwright MCP documentation](https://playwright.dev/mcp/introduction)
-   [Use `playwright-cli` with coding agents](./getting-started-cli.md)
-   [Write tests using web-first assertions, page fixtures, and locators](./writing-tests.md)
-   [Learn more about the Trace Viewer](./trace-viewer.md)
