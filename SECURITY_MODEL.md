# Security model

Check your report against the list below before you send it to MSRC (see [SECURITY.md](SECURITY.md)). A report that matches an item is not a vulnerability, and we close it as "by design". For Playwright MCP and Playwright CLI, also check the [list of Playwright MCP](https://github.com/microsoft/playwright-mcp/blob/main/SECURITY_MODEL.md).

## Not a vulnerability

### Your code, configuration or environment

The attack needs a change to the test files, `playwright.config`, fixtures, reporters, global setup, the command line, environment variables or other project files. Whoever can change them can already run code as you.

Examples: prototype pollution through the configuration; `PLAYWRIGHT_DOWNLOAD_HOST` that points to a malicious host; a project file that makes Playwright read or write a file.

### HTML reports

An HTML report is trusted, like the project that made it. When you open it with `npx playwright show-report`, its page runs in your browser and the report server gives it the files of the report. Open only reports that you trust.

Examples: a report folder or a report zip with a symlink to a file outside of the report; the script of a report reads a file through the report server.

### A client of a Playwright server

The attacker connects to `browserType.launchServer()`, `npx playwright run-server` or `browser.bind()`. A client has full control of Playwright, as the OS user that runs the server. The limits on paths for remote clients are for convenience.

Examples: `saveAs()` writes a file anywhere on the server host; `setInputFiles()` with `localPaths` or `localDirectory` reads files of the server; a trace name, a HAR path or a video directory outside of the folders of the server; `executablePath` or `args` run a program; a remote client gets `LocalUtils`.

### Another client of the same server

A Playwright server is not multi-tenant. It does not isolate its clients from each other.

Examples: a client sees, changes or closes the contexts of another client; `newContextForReuse()` skips the isolation of contexts.

### Network access to a server

The server listens on a non-loopback host, for example `--host 0.0.0.0`. It has no authentication. Restrict access to the port with your network configuration (a firewall, `docker run -p 127.0.0.1:3000:3000`, a proxy). `allowedHosts` and `wsPath` are not access control.

Examples: `run-server` has no authentication; the Docker command publishes the server; a network client sends a `Host` header that `allowedHosts` accepts.

Not covered: a web page of a different origin in the user's browser. The ports of `localhost` are different origins.

### A process on the same machine

The attacker runs a process on the machine, under any account.

Examples: the secret path of a server in `/proc/<pid>/cmdline`; a connection to a port on `127.0.0.1`; a file in a temporary folder or in the compilation cache; a predictable socket path.

Not covered: a web page of a different origin in the user's browser. The ports of `localhost` are different origins.

### Untrusted web content in the browser

Playwright is not a security boundary. It automates content that you trust: the Chromium sandbox is off by default (`chromiumSandbox`), and the Docker images are not meant for untrusted websites. To visit untrusted websites, use a container or a virtual machine.

Examples: the browser runs with `--no-sandbox`; `ignoreHTTPSErrors`, `bypassCSP` or `args` weaken the browser; a page gets out of the browser through a bug of the browser (report it to the browser vendor).

### Experimental features

Examples: a problem in the WebDriver BiDi support. Report it as a GitHub issue.

### Published CVEs in dependencies

Examples: Playwright bundles a version of Node.js, an npm package or a browser that has a published CVE. We update them as [UPDATE_POLICY.md](UPDATE_POLICY.md) describes.

### Denial of service

Examples: a crafted file makes Playwright crash or hang; high use of memory, CPU or the network. Report it as a GitHub issue.
