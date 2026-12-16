# Update Policy

This document describes when we publish Playwright releases and Docker images, and what can change in them. To report a security vulnerability in Playwright itself, see [SECURITY.md](SECURITY.md).

## Regular releases

We publish a new minor version of Playwright about once a month. These releases keep Playwright up to date with the evergreen browsers and add new features.

## Patch releases

Between the regular releases, we publish patch releases to fix:

- regressions in Playwright
- CVEs in the dependencies that are bundled with Playwright
- CVEs in the browsers (see the [status for each browser](#browser-updates))
- CVEs in Node.js, for the language ports that include it

### Browser updates

Each Playwright version is pinned to specific browser versions. When CVEs are published for a browser, we update that browser to a version that has the fixes and publish a patch release. We are introducing this process one browser at a time:

| Browser | Status |
|---------|--------|
| Chromium | Done |
| Firefox | In progress |
| WebKit | Next |

**The pinned browser version can change between patch versions of Playwright**, for example between `1.x.0` and `1.x.1`. The major version of Chromium can change too, if the fix is not available for the older major version.

### Language ports

We publish the same updates for every Playwright language: Node.js, Python, Java and .NET.

The Python, Java and .NET packages include Node.js. When Node.js CVEs are published, we also publish patch releases of these packages with a fixed Node.js version. Playwright for Node.js runs on the Node.js version that you install, so you need to update that version yourself.

## Docker images

When CVEs in Ubuntu or in the native packages are published, we re-issue the Docker images with the fixes.

We do not change the major version of Node.js in the Docker images to get a security fix. Node.js publishes security updates for many of its major versions, so we update to a fixed release of the same major version.
