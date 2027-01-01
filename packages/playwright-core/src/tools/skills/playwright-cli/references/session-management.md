# Browser Session Management

Run multiple isolated browser sessions concurrently with state persistence.

## Named Browser Sessions

Use `-s` flag to isolate browser contexts:

```bash
# Browser 1: Authentication flow
playwright-cli -s=auth open https://app.example.com/login

# Browser 2: Public browsing (separate cookies, storage)
playwright-cli -s=public open https://example.com

# Commands are isolated by browser session
playwright-cli -s=auth fill e1 "user@example.com"
playwright-cli -s=public snapshot
```

## Browser Session Isolation Properties

Each browser session has independent:
- Cookies
- LocalStorage / SessionStorage
- IndexedDB
- Cache
- Browsing history
- Open tabs

## Browser Session Commands

```bash
# List all browser sessions
playwright-cli list

# Stop a browser session (close the browser)
playwright-cli close                # stop the default browser
playwright-cli -s=mysession close   # stop a named browser

# Stop all browser sessions
playwright-cli close-all

# Forcefully kill all daemon processes (for stale/zombie processes)
playwright-cli kill-all

# Delete browser session user data (profile directory)
playwright-cli delete-data                # delete default browser data
playwright-cli -s=mysession delete-data   # delete named browser data
```

A headless session shuts down on its own after an hour without commands; the next command then reports that the browser is not open, so run `open` again. Headed browsers stay open. Use `open --idle-timeout=<ms>` to change the timeout, or `0` to disable it.

## Environment Variable

Set a default browser session name via environment variable:

```bash
export PLAYWRIGHT_CLI_SESSION="mysession"
playwright-cli open example.com  # Uses "mysession" automatically
```

## Common Patterns

### Concurrent Scraping

```bash
#!/bin/bash
# Scrape multiple sites concurrently

# Start all browsers
playwright-cli -s=site1 open https://site1.com &
playwright-cli -s=site2 open https://site2.com &
playwright-cli -s=site3 open https://site3.com &
wait

# Take snapshots from each
playwright-cli -s=site1 snapshot
playwright-cli -s=site2 snapshot
playwright-cli -s=site3 snapshot

# Cleanup
playwright-cli close-all
```

### A/B Testing Sessions

```bash
# Test different user experiences
playwright-cli -s=variant-a open "https://app.com?variant=a"
playwright-cli -s=variant-b open "https://app.com?variant=b"

# Compare
playwright-cli -s=variant-a screenshot
playwright-cli -s=variant-b screenshot
```

### Persistent Profile

By default, browser profile is kept in memory only. Use `--persistent` flag on `open` to persist the browser profile to disk:

```bash
# Use persistent profile (auto-generated location)
playwright-cli open https://example.com --persistent

# Use persistent profile with custom directory
playwright-cli open https://example.com --profile=/path/to/profile
```

## Attaching to a Running Browser

Use `attach` to connect to a browser that is already running, instead of launching a new one.

To connect to the default browser profile of the user, attach with `--extension=<channel>`. See [Attach via browser extension](#attach-via-browser-extension).

To connect to a different profile, or to connect with remote debugging, run `list --all` first to know what you attach to:

```bash
playwright-cli list --all
```

The section "Browsers available to attach" shows each Chrome and Edge that is installed, and if its remote debugging is on. The section "Browser profiles available to attach" shows each profile with the name that the browser shows for it (for a signed-in profile, the account name and the email), and if the Playwright Extension is installed in it. Each entry gives the command to attach to it, with a URL that tells what you attach to:

- `remote-debugging://<channel>` - the whole browser, with remote debugging.
- `extension://<channel>/<profile directory>` - one browser profile, with the Playwright Extension.

When `attach` to one of these URLs fails, the error shows the same two sections.

Supported channels: `chrome`, `chrome-beta`, `chrome-dev`, `chrome-canary`, `msedge`, `msedge-beta`, `msedge-dev`, `msedge-canary`.

When `--session` is not provided, the session is named after the channel (e.g. `--cdp=remote-debugging://msedge` creates a session called `msedge`), so parallel attaches to Chrome and Edge don't collide on `default`. Pass `--session=<name>` to override.

### Attach with remote debugging

Connect to all tabs of a running Chrome or Edge. The browser must have remote debugging enabled — navigate to `chrome://inspect/#remote-debugging` in the target browser and check "Allow remote debugging for this browser instance".

```bash
# Attach to Chrome
playwright-cli attach --cdp=remote-debugging://chrome

# Attach to Microsoft Edge
playwright-cli attach --cdp=remote-debugging://msedge
```

`--cdp=chrome` is a short form of `--cdp=remote-debugging://chrome`.

### Attach via CDP endpoint

Connect to a browser that exposes a Chrome DevTools Protocol endpoint:

```bash
playwright-cli attach --cdp=http://localhost:9222
```

### Attach via browser extension

Connect to the everyday browser profile of the user: their tabs, logins and cookies. Use `--extension=<channel>` to connect to the default profile of the browser:

```bash
# The default profile of Chrome
playwright-cli attach --extension=chrome

# The default profile of Microsoft Edge
playwright-cli attach --extension=msedge
```

A browser can have several profiles, and the Playwright Extension is installed separately in each profile. To connect to a different profile, run `list --all` and use the command that it gives for that profile. The command has the URL of the profile, `extension://<channel>/<profile directory>`. When you do not know which profile to use, ask the user:

```bash
playwright-cli list --all
playwright-cli attach --cdp="extension://msedge/Profile 1"
```

`--extension=chrome` is a short form of `--cdp="extension://chrome/Default"`.

When the extension is not installed in that profile, `attach` fails with `Playwright Extension not found in "<profile path>"`. Use another profile from the list, or ask the user to install the extension.

The session controls only its own tabs: the tabs that the user picked on the connect page, and the tabs that the session opened. The extension puts them into a tab group. Give the session a name for the task, and optionally a color:

```bash
# The tab group has the title "finance" and the color blue.
# Colors: blue, red, yellow, green, pink, purple, cyan, orange.
playwright-cli attach --extension=msedge --session=finance --session-color=blue

# Each next command names the session
playwright-cli -s=finance goto https://example.com
playwright-cli -s=finance snapshot
```

Without `--session`, the session has the name of the browser (`chrome`, `msedge`). Without `--session-color`, the group takes the first color that no other session uses. Pass `--no-tab-group` to leave the tabs where the user has them.

When the work is done, detach. The browser of the user keeps running:

```bash
# Leave the tabs open. The tab group stays and turns gray, and the user can continue in it.
playwright-cli -s=finance detach

# Close the tabs of the session. Use it to clean up tabs that the user does not need any more.
playwright-cli -s=finance detach --close-tabs
```

`--close-tabs` closes all tabs of the session, also the tabs that the user picked for it. It never closes other tabs of the user.

### Detach

Tear down an attached session without affecting the external browser:

```bash
# Detach the default attached session
playwright-cli detach

# Detach a specific attached session
playwright-cli -s=msedge detach
```

`detach` only works on sessions created via `attach`. For sessions created via `open`, use `close`. `detach --close-tabs` only works on sessions attached with the extension.

## Default Browser Session

When `-s` is omitted, commands use the default browser session:

```bash
# These use the same default browser session
playwright-cli open https://example.com
playwright-cli snapshot
playwright-cli close  # Stops default browser
```

## Browser Session Configuration

`attach` can use a target from configuration: `extension: true`, `browser.cdpEndpoint`
(including `extension://chrome/Profile 1`), or `browser.remoteEndpoint` (a bound name or a
Playwright endpoint). With `extension: true`, `browser.launchOptions.channel` selects the
browser; it defaults to Chrome. For example, save this in `~/.playwright/cli.config.json`:

```json
{
  "extension": true,
  "browser": { "launchOptions": { "channel": "chrome" } },
  "sessionColor": "blue"
}
```

Then `playwright-cli attach` uses Chrome's default profile and still requires extension consent.
These settings also apply to `open`. To keep `open` separate, put them in a file used only with
`attach --config=attach.json`.

Without `--config`, the workspace `.playwright/cli.config.json` overlays the global file.
A single `--config` replaces the workspace file, as before. Repeat `--config` to overlay the
workspace and global settings with several files, in the order given:

```bash
playwright-cli attach --config=team.json --config=local.json
```

Supported `PLAYWRIGHT_MCP_*` environment variables override the files, and explicit flags
override the environment. Fields that are omitted inherit earlier values; `false` and `0`
override them. File paths stay relative to the file that defines them.

Attach targets are one choice: a target in a later source replaces an earlier target, keeping
unrelated settings such as `sessionColor`. An explicit name, `--cdp`, `--endpoint`, or
`--extension=msedge` replaces the configured target for that invocation only, without editing
any file. Two explicit targets still fail. With no target in any source, `attach` fails rather
than choosing a running browser or another profile.

Configure a browser session with specific settings when opening:

```bash
# Open with config file
playwright-cli open https://example.com --config=.playwright/my-cli.json

# Open with specific browser
playwright-cli open https://example.com --browser=firefox

# Open in headed mode
playwright-cli open https://example.com --headed

# Open with persistent profile
playwright-cli open https://example.com --persistent
```

## Best Practices

### 1. Name Browser Sessions Semantically

```bash
# GOOD: Clear purpose
playwright-cli -s=github-auth open https://github.com
playwright-cli -s=docs-scrape open https://docs.example.com

# AVOID: Generic names
playwright-cli -s=s1 open https://github.com
```

### 2. Always Clean Up

```bash
# Stop browsers when done
playwright-cli -s=auth close
playwright-cli -s=scrape close

# Or stop all at once
playwright-cli close-all

# If browsers become unresponsive or zombie processes remain
playwright-cli kill-all
```

### 3. Delete Stale Browser Data

```bash
# Remove old browser data to free disk space
playwright-cli -s=oldsession delete-data
```
