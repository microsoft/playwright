# Security of Playwright servers

How the servers that Playwright starts protect the user, and from whom.

| Attacker | Do we protect from it? |
|---|---|
| [A web page](#attacker-a-web-page) | Yes |
| [Another user on the same machine](#attacker-another-user-on-the-same-machine) | No, by design |
| [A client on the network](#attacker-a-client-on-the-network) | No, the user restricts access to the port |

## Attacker: a web page

The page is in any browser that can reach the server. It cannot set `Host` or `Origin`: the browser does. A check of these headers stops pages, but it is not access control, because all other clients can send any value.

For all servers:

- One function, `createRequestCheck()` in `packages/utils/requestCheck.ts`, checks `Host` and `Origin` before all other work, for HTTP and WebSocket.
- The bind address never turns off the protection from pages.
- A 403 names the refused value and the option to set.

### 1. DNS rebinding

**Attack.** The page of `http://evil.com:3000` changes the DNS record of `evil.com` to `127.0.0.1`. The browser now sees one origin for the page and our server, so CORS does not apply.

**Mitigation.** Check `Host`: it still says `evil.com`. A server without pages can use `Origin` instead: it refuses every page, and the rebound page sends its own `Origin`.

**`--allowed-hosts`** adds names to the default list:

- Default list: `localhost`, all IP addresses (they do not use DNS), the value of `--host`. A request without `Host` is accepted, because browsers always send it.
- `example.com` accepts any port. `example.com:3000` accepts only this port.
- `*` turns off the `Host` check, never the `Origin` check. A server with pages then has no protection from DNS rebinding.
- `X-Forwarded-Host` is not used here.

| Server | Mitigation | Option |
|---|---|---|
| UI mode | `Host` | `--ui-allowed-hosts` |
| Dashboard (`playwright-cli show`) | `Host` | `--allowed-hosts` |
| `show-trace` | `Host` | `--allowed-hosts` |
| `show-report` | `Host` | `--allowed-hosts` |
| HTML reporter, when it opens the report after a run | `Host` | `allowedHosts`, `PLAYWRIGHT_HTML_ALLOWED_HOSTS` |
| `test-server` | `Host` | `--allowed-hosts` |
| `trace snapshot --serve` | `Host`, loopback only | None |
| MCP with `--port` | `Host` and `Origin` | `--allowed-hosts` |
| `run-server` | `Origin`. `Host` on loopback, or when `allowedHosts` is set | `--allowed-hosts` |
| `browserType.launchServer()` | Same as `run-server` | `allowedHosts` |
| `android.launchServer()`, `browser.bind()` | Same as `run-server` | None |
| Playwright Extension relay | `Host`, random path, loopback only | None |
| WebView sync server | Random path for each handler, loopback only | None |

`run-server`, `launchServer()` and `bind()` accept any `Host` on other addresses, because Docker Compose clients connect to `ws://playwright:3000`. The `Origin` check makes this safe.

### 2. Cross-origin WebSocket

**Attack.** The page of `http://evil.com` opens `ws://localhost:3000`. CORS does not apply to a WebSocket. A page on a different port of `localhost` is also a different origin.

**Mitigation.** Check `Origin` on the upgrade. Browsers always send it.

| Server | Accepted `Origin` |
|---|---|
| `run-server`, `launchServer()`, `bind()` | None |
| UI mode, dashboard, `test-server`, `show-trace --stdin` | Same as `Host` or `X-Forwarded-Host` |
| Playwright Extension relay | `chrome-extension://` |
| MCP, `show-report`, `trace snapshot`, WebView sync server | No WebSocket |

There is no option for origins. To connect from a page, for example with `@playwright/client`, the user needs a proxy that does not forward `Origin`.

### 3. Cross-origin HTTP request (CORS)

**Attack.** The page of `http://evil.com` calls `fetch('http://localhost:8931/mcp')`.

**Mitigation.**

- Read: never send `Access-Control-Allow-Origin`. The browser then hides the response.
- POST: check `Origin`, same as for a WebSocket.
- GET: it can come without `Origin`, so it must not change state.
- `<img>` and `<script>`: servers with pages send `Cross-Origin-Resource-Policy: same-origin`, so other origins cannot load our files or learn if a file exists.
- Servers with pages do not check the `Origin` of a GET. Chromium and WebKit send it for the module scripts of our own page, and it is different from `Host` when a proxy changes `Host`.

| Server | Mitigation |
|---|---|
| MCP | Refuse every page: `Origin`, and `Sec-Fetch-Site` for a GET |
| WebView sync server | Sends `*`, because its client is the page under test. The random path protects it |
| All others | GET only, no CORS header |

### 4. Missing or `null` `Origin`

**Attack.** The page hides its origin: a sandboxed frame, a `file://` page, or `no-referrer`.

**Mitigation.** Refuse `null`. Accept a missing `Origin`: for a WebSocket and a POST, it means that the client is not a browser. For a GET, see attack 3.

| Request | Chromium | Firefox | WebKit |
|---|---|---|---|
| WebSocket, POST | Page origin | Page origin | Page origin |
| POST with `no-referrer` | Page origin | `null` | `null` |
| WebSocket, POST from `file://` | `null` | `null` | `null` |
| GET (same origin, or `no-cors`) | Missing | Missing | Missing |
| GET of a same-origin `<script type="module" crossorigin>` | Page origin | Missing | Page origin |

### Not covered here

The content of traces and reports. We trust it today, the same as the pages under test: see "Untrusted web content in the browser" in [SECURITY_MODEL.md](../../SECURITY_MODEL.md).

## Attacker: another user on the same machine

**This is not an issue, by design.** We follow the convention for development machines: all users and processes of the machine are trusted. `node --inspect`, `chrome --remote-debugging-port` and development servers such as Vite do the same. They listen on loopback and do not ask who connects.

Another user can connect to every loopback port and can act as the user who runs the server. Thus:

- Our servers have no authentication and no tokens for local clients.
- `--allowed-hosts` and the `Origin` check do not stop local processes. They can send any header.
- A random path is not a secret from local users. They can read it, for example in `/proc/<pid>/cmdline`. Against web pages, only the Playwright Extension relay and the WebView sync server need it, because they accept browser clients. `launchServer()` and `browser.bind()` also have a random path, but their protection does not depend on it.
- `/json` (removed in #44190) gave the path to local users, and this was not an issue. For web pages, checks 1 and 2 make it harmless. There is no reason to restore it.

If you do not trust the other users of the machine, run Playwright, the server and its client, in your own virtual machine or container, and do not publish the port.

This is "A process on the same machine" in [SECURITY_MODEL.md](../../SECURITY_MODEL.md).

## Attacker: a client on the network

**This is not an issue, by design.** By default, the servers listen on loopback, and the network cannot reach them. With `--host 0.0.0.0`, everyone who can reach the port has full control. Restrict the port with a firewall, `docker run -p 127.0.0.1:3000:3000`, or a proxy with authentication.

This is "Network access to a server" in [SECURITY_MODEL.md](../../SECURITY_MODEL.md).

## Open questions

1. MCP refuses unknown host names on `0.0.0.0`, and `run-server` accepts them. Both are safe with the `Origin` check. Do we want one default?
2. Which `Host` do GitHub Codespaces and other proxies send to UI mode? If it is the public name, users must set `--ui-allowed-hosts`.
