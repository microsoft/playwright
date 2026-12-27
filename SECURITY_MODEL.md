# Security model

Playwright automates browsers for testing, scripting and AI agents. It runs with the rights of the user who starts it, and it gives full control of the browsers that it starts to the code that drives it.

**Playwright is not a security boundary.** It is made to automate content that you trust. To work with untrusted content, isolate Playwright and its browsers in a container or a virtual machine.

This document says what we treat as a vulnerability, what Playwright trusts, and which reports we close as "by design" without a fix. To report a vulnerability, see [SECURITY.md](SECURITY.md). For Playwright MCP and Playwright CLI, see also the [security model of Playwright MCP](https://github.com/microsoft/playwright-mcp/blob/main/SECURITY_MODEL.md).

## What we treat as a vulnerability

Only these cases:

- **A web page connects to a Playwright server.** A cross-site web page in your browser connects to the Trace Viewer, UI Mode, the HTML report server, `npx playwright run-server`, `browser.bind()` or another server of Playwright.
- **A trace or an archive gets out.** A trace that you open in the Trace Viewer runs script in the viewer or reads your files, or an archive that Playwright extracts writes outside of its folder.
- **A server listens where you did not ask.** A Playwright server listens on a host other than the one that you give it.

## What Playwright trusts

A report that only crosses one of the lines below is not a vulnerability. We close it as "by design". We may still fix a gap as a regular bug.

### Your code, configuration and environment

Playwright runs your test files, your configuration (`playwright.config.ts`), fixtures, reporters, global setup and the code that you give it. It reads its command line, its environment variables (for example `PLAYWRIGHT_DOWNLOAD_HOST`) and the files of your project. All of these are trusted: whoever can change them can already run code as you.

A report that a crafted configuration, environment variable or project file makes Playwright run code, read or write a file, or skip a check is not a vulnerability.

### Clients of a Playwright server

`browserType.launchServer()`, `npx playwright run-server` and `browser.bind()` give the client that connects full control of Playwright. The client acts as the OS user that runs the server. It can launch browsers with their options, and read and write files on the server host, for example with `download.saveAs()`, `setInputFiles()`, tracing, HAR and video recording.

Where Playwright limits what a remote client can do, for example the paths that it accepts, the limit is for convenience. It is not a security boundary.

### Clients of one server are not isolated

A Playwright server is not multi-tenant. It does not isolate its clients from each other: one client can see and change the browsers, contexts and files of another.

### Network access to a server

A Playwright server has no authentication. By default it listens on the loopback interface. When you give it a host, for example `--host 0.0.0.0`, every client that can reach the port on that network gets full control.

Restrict access to the port with lower-level means: a firewall, a private network, `docker run -p 127.0.0.1:3000:3000`, or an authenticating proxy. Options such as `allowedHosts` and `wsPath` do not replace them. See [Docker](https://playwright.dev/docs/docker).

### Local processes and other users of the machine

Playwright does not defend against other processes on the same machine, under your account or under another account. They can read command lines and temporary files, and connect to ports on the loopback interface. The local servers of Playwright keep out cross-site web pages, not local processes. To isolate users, use separate machines, containers or virtual machines.

### Browsers that Playwright starts

Playwright configures browsers to automate trusted content. The Chromium sandbox is off by default (`chromiumSandbox`), and the Docker images are not meant for untrusted websites. Options such as `ignoreHTTPSErrors`, `bypassCSP`, `args` and `executablePath` do what they say. A page that gets out of the browser through a bug of the browser is a bug of the browser: report it to the browser vendor.

To visit untrusted websites, turn on the sandbox and run the browser in a container or a virtual machine. See [Docker](https://playwright.dev/docs/docker).

### Experimental features

The WebDriver BiDi support of Playwright is experimental. This document does not cover it. Report its problems as regular GitHub issues.

### Published CVEs in dependencies

We update the bundled dependencies, the browsers and the Node.js of the language ports when CVEs are published, as [UPDATE_POLICY.md](UPDATE_POLICY.md) describes. A report that only names a published CVE in a dependency is not necessary.

### Denial of service

A crash, a hang, or high use of memory, CPU or the network in a developer tool is a bug, not a vulnerability. File a GitHub issue.

## Before you report

Show how an attacker gets the result without any of the trusted access above: without a change to your code, configuration or environment, without a connection to a Playwright server, and without a process on your machine. Name the case in [What we treat as a vulnerability](#what-we-treat-as-a-vulnerability).
