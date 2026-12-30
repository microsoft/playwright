# Writing Tests

How to write tests for the library: `tests/page/` and `tests/library/`.

Related rules that live in other files:

- [AGENTS.md](../../../AGENTS.md) — the test commands, and **Test Scope**: when to write a new test and when to extend an existing one.
- [tools.md](tools.md) — tests for MCP tools and CLI commands in `tests/mcp/`.
- [`tests/registry.md`](../../../tests/registry.md) — the list of all test identifiers.

## Where a Test Goes

| Directory | Import | Key fixtures | What to test |
|-----------|--------|--------------|--------------|
| `tests/page/` | `import { test as it, expect } from './pageTest'` | `page`, `server`, `httpsServer`, `asset`, `browserName` | What a user does with a page: click, fill, navigate, locators, assertions, frames, page-level network |
| `tests/library/` | `import { browserTest as it, expect } from '../config/browserTest'` or `contextTest` from the same file | `browser`, `browserType`, `context`, `contextFactory`, `launchPersistent` | Browser and context lifecycle, cookies, permissions, proxy, launch and connect, inspector and recorder |
| `tests/library/chromium/`, `tests/library/firefox/` | same as `tests/library/` | same | Features of one browser: CDP sessions, OOPIFs, extensions, coverage |
| `tests/playwright-test/` | `import { test, expect } from './playwright-test-fixtures'` | test runner fixtures | The test runner: reporters, config, annotations, retries |
| `tests/mcp/` | `import { test, expect } from './fixtures'` | `client`, `server` | MCP tools and CLI commands |

**Decision rule**: a test that needs `browser`, `browserType`, or `context` goes to `tests/library/`. A test that needs only `page` and `server` goes to `tests/page/`.

`tests/page/` and `tests/library/` share one config, `tests/library/playwright.config.ts`, with a project for each browser and directory, for example `chromium-page` and `chromium-library`.

More fixtures for conditions: `isAndroid`, `isBidi`, `isElectron`, `isWindows`, `isMac`, `isLinux`, `channel`, `mode`.

```ts
import { test as it, expect } from './pageTest';

it('CL-001 should click the button @smoke', async ({ page, server }) => {
  await page.goto(server.PREFIX + '/input/button.html');
  await page.click('button');
  expect(await page.evaluate('result')).toBe('Clicked');
});
```

## Test Identifiers

The title of each test in `tests/page/` and `tests/library/` starts with an identifier, for example `OO-031`: two letters for the subsystem, then a number.

- Give a new test the next free number of its subsystem. Do not use the number of a removed test again.
- Then update the registry:
  ```bash
  PWTEST_UPDATE_REGISTRY=1 npm run test -- --list --reporter=./tests/config/registryReporter.ts
  ```
- `npm run flint` fails when `tests/registry.md` does not match the test titles.

The full rules are at the top of [`tests/registry.md`](../../../tests/registry.md).

## Regression Tests

- Tag the test with the issue: `test('...', { annotation: { type: 'issue', description: '<issue url>' } }, async ({ page, server }) => { ... })`. This is a new test, or an existing test that gets only an assertion, as Test Scope in AGENTS.md says.
- No `test.beforeAll`, `test.afterAll`, `http.createServer`, or manual setup and teardown. The fixtures give you a page and a web server: `server.setRoute(...)`, `server.setRedirect(...)`, `server.PREFIX`, `server.EMPTY_PAGE`. Drive the page with `page.setContent(...)` or `page.goto(server.PREFIX + '/...')`.
- Good models:
  - "should return event source" in `tests/page/page-network-request.spec.ts` — an SSE endpoint through `server.setRoute`, no lifecycle hooks.
  - "should use light DOM structure for child combinator with slotted content" in `tests/page/selectors-css.spec.ts` — `page.setContent` with inline shadow DOM.
  - "should report worker script as network request after redirect" in `tests/page/workers.spec.ts` — routes and redirects, plus a `fixme` for a browser gap.
- Run the test on all three browsers: `npm run ctest <file>`, `npm run ftest <file>`, `npm run wtest <file>`. Add `--headed` for a headed run.
- Make sure that the test fails without the fix.

## Best Practices

### Use Only the Public API

A test calls the same API that a user calls. It must not depend on how the server side is written. The one exception is a read-only check of server-side state, see [Use `toImpl` Only to Read](#use-toimpl-only-to-read).

To make the page do something on its own, run script in the page with `page.evaluate()`. Do not call the Playwright method that looks similar, because that is a different code path.

| The page does this | Write this | Not this |
|--------------------|------------|----------|
| A popup closes itself | `page.evaluate(() => window['popup'].close())` | `popup.close()` |
| The page reloads itself | `page.evaluate(() => location.reload())` | `page.reload()` |
| The page sends a request | `page.evaluate(() => fetch('/data'))` | `page.request.get(...)` |

Model: `PA-011 page.close should work with window.close` in `tests/page/page-basic.spec.ts`.

### Use `toImpl` Only to Read

Some state is only on the server side, and the public API does not show it. An example is the list of contexts of a browser after `browser.newContext()` failed. For such a check, the `toImpl` fixture gives the server-side object of a client object.

As a general rule, use `toImpl` only to read state for an assertion:

```ts
// tests/library/browser.spec.ts
test('BR-007 newContext should not leave a context upon failure', async ({ browser, toImpl }) => {
  const error = await browser.newContext({
    __testHookBeforeSetStorageState: () => Promise.reject(new Error('Oh my')),
  } as any).catch(e => e);
  expect(error.message).toContain('Oh my');
  await expect.poll(() => toImpl(browser).contexts().length).toBe(0);
});
```

Do not use `toImpl` to change the server side:

- Do not replace or wrap a method.
- Do not call a method that does work, for example one that sends a protocol command. A call that only returns state, such as `contexts()`, is a read.
- Do not set a field.
- Do not emit an event.

Reasons:

- A change can make a state, or an order of events, that no browser makes. The test passes, but it protects a case that does not exist.
- A change can stay after the test. Tests in one worker share the browser, so a later test can fail because of it.
- The test depends on private names, and a refactoring breaks it.

When the test must change what the server does, use one of these:

- A test hook, see [A test hook](#2-a-test-hook).
- An internal protocol method whose name ends with `ForTests`: `(browser as any)._channel.killForTests()` stops the browser process, and `(page as any)._channel.crashForTests()` crashes the page.

Also keep these rules for a read:

- When the public API can show the same thing, assert through the public API and do not use `toImpl`.
- The `toImpl` fixture skips the test outside the default mode, and when contexts are reused. Do not add a `toImpl` check to a test that must run in all modes. Do not take the fixture in a shared fixture, because then each test that uses the shared fixture skips.

### Never Override Globals of the Node.js Process

A library test must never replace, wrap or mock something that the whole Node.js process shares:

- a global, for example `setTimeout`, `performance.now`, `Date`, `fetch` or `console`;
- a member of `process`, for example `process.emitWarning`;
- a member of a built-in module, for example `fs.writeFileSync` or `dns.promises.lookup`;
- a prototype of a built-in class.

This includes `mock.method()` and `mock.timers` from `node:test`, and a fake clock that is installed on `globalThis`.

Reasons:

- The Playwright client, the Playwright server, the test runner and the test servers all run in this process and use the same globals. The override changes all of them, not only the code under test.
- When the test fails or times out before it restores the original, the next tests in the worker run with the override.
- The test then checks how the code calls an internal function. It does not check what the user sees.
- Outside the default mode, the server is in another process, and the override does not reach it.

Do this instead:

- Assert the effect that the user sees. For a warning of Node.js, listen and do not replace: add a `process.on('warning', ...)` listener, and remove it in `finally`. Model: `FE-193 should not schedule negative timers for a short positive timeout` in `tests/library/global-fetch.spec.ts`.
- To control the time in the page, use `page.clock`.
- To control one step inside the server, use a test hook, see [A test hook](#2-a-test-hook).
- When the code under test must see a different process, for example other environment variables, run it in a child process with the `childProcess` fixture.

### Use `builtins` for Timers in the Page

Script that the test runs in the page must take timers from `window.builtins`, not from `window`:

```ts
await page.evaluate(() => {
  window.builtins.setTimeout(() => alert('hello'), 0);
});
await page.evaluate(() => new Promise(f => window.builtins.requestAnimationFrame(f)));
```

CI also runs the tests with clock emulation: `PW_CLOCK=frozen` and `PW_CLOCK=realtime` install a fake clock in each context, see `tests/config/browserTest.ts`. With a frozen clock, `window.setTimeout` in the page does not fire, and the test hangs. `window.builtins` has the original functions.

`window.builtins` has `setTimeout`, `clearTimeout`, `setInterval`, `clearInterval`, `requestAnimationFrame`, `cancelAnimationFrame`, `requestIdleCallback`, `cancelIdleCallback`, `performance`, `Date`, and more. The full list is `Builtins` in `packages/injected/src/utilityScript.ts`.

It exists only when Playwright runs under test, and only after Playwright ran a script in that frame. Do not read it from an inline script that runs while the page loads.

When the test itself measures real time in the page, skip it for the frozen clock: `it.skip(process.env.PW_CLOCK === 'frozen', '...')`.

### How to Force a Race

A race test needs two things to happen in a known order. Do not wait for a period of time and hope for the order. Try these three ways in this order.

#### 1. Network requests

The test server gives the test control over the page, with only the public API.

- **A request that gets no response** keeps a page or a frame loading:
  ```ts
  server.setRoute('/one-style.css', () => {});
  ```
- **A request that the test holds and releases** makes the page wait until the test did something. The request that arrives also tells the test that the page is at that point.
  ```ts
  const heldResponse = new Promise<ServerResponse>(f => server.setRoute('/wait', (req, res) => f(res)));
  await page.evaluate(() => { void fetch('/wait').then(() => console.log('done')); });
  const response = await heldResponse;
  // The page waits here. Do the other half of the race.
  response.end();
  ```
- **`server.waitForRequest(path)`** resolves when the request arrives, with no change to the route.
- **A synchronous `XMLHttpRequest`** stops all script in the page until the server responds. Use it when the page must not do anything else while the test does its part:
  ```ts
  await page.evaluate(() => {
    window.builtins.setTimeout(() => {
      const request = new XMLHttpRequest();
      request.open('GET', '/wait', false);  // `false` makes the request synchronous
      request.send();
    }, 0);
  });
  ```
  Send it from a timer or from an event handler in the page. A `page.evaluate()` that sends it directly does not return while the page is stopped.

Models: `ER-022 should not fire for a caught fetch rejected by a pending navigation` in `tests/page/page-event-pageerror.spec.ts` (two held responses), `FR-021 should reject when frame detaches` in `tests/page/frame-goto.spec.ts` (a request with no response).

#### 2. A test hook

When network requests cannot produce the order, because the race is between two steps inside one Playwright operation, use a test hook.

A test hook is an option whose name starts with `__testHook`. The server code calls it at one exact point:

```ts
// packages/playwright-core/src/server/dom.ts
if ((options as any).__testHookBeforeHitTarget)
  await progress.race((options as any).__testHookBeforeHitTarget());
```

The test passes a function in the options of a public method:

```ts
// Shortened from tests/page/page-click-timeout-3.spec.ts
it('CL-116 should fail when element jumps during hit testing', async ({ page, mode }) => {
  it.skip(mode !== 'default');

  await page.setContent('<button>Click me</button>');
  const handle = await page.$('button');
  const __testHookBeforeHitTarget = () => page.evaluate(() => {
    const margin = parseInt(document.querySelector('button').style.marginLeft || '0', 10) + 100;
    document.querySelector('button').style.marginLeft = margin + 'px';
  });
  const error = await handle.click({ timeout: 5000, __testHookBeforeHitTarget } as any).catch(e => e);
  expect(error.message).toContain('Timeout 5000ms exceeded.');
});
```

Rules:

- **When the hook is a function, skip the test outside the default mode**: `it.skip(mode !== 'default')`. A function goes from the client to the server only when both are in one process. A hook that is a plain value, for example `__testHookNoFocusEmulation: true`, works in all modes.
- Look for a hook that exists before you add one: `grep -rn __testHook packages/playwright-core/src`.
- Name a new hook after the point where it runs: `__testHookBefore<Step>` or `__testHookAfter<Step>`.
- Keep a hook small: the server code waits for the function of the test, or takes one value from it. Do not add other logic for tests to the server code.
- The protocol validator keeps `__testHook` options only when Playwright runs under test, so the hook is not available to users.

Model: `tests/page/page-click-timeout-3.spec.ts`.

#### 3. Not through `toImpl`

Do not use the `toImpl` fixture to force the order, for example to delay `session.send()`, to hold an event, or to send an event that the test wrote. This changes the server side, see [Use `toImpl` Only to Read](#use-toimpl-only-to-read).

Before you write a test for an order of protocol messages, record the real order with `DEBUG=pw:protocol`. An order that no browser makes needs no test.

Some existing tests change the server side through `toImpl`. Do not take them as models. When neither network requests nor a test hook can produce the race, ask before you write the test.

## Test Modes

The same tests run in more than one mode. In the `default` mode, the client and the server are in one process. In other modes, for example `driver`, they are in different processes, and the test talks to the server over a connection.

- A test that uses only the public API runs in all modes. This is one more reason to use only the public API.
- A test that needs one process skips the other modes: `it.skip(mode !== 'default')`.
- A test that takes the `toImpl` fixture skips the other modes without that line.

## Running Tests

The commands and the filters are in AGENTS.md. During development, run one file on Chromium:

```bash
npm run ctest tests/page/locator-click.spec.ts
npm run ctest tests/page/locator-click.spec.ts:12
```

Before you finish, run the file on all three browsers with `ctest`, `ftest`, and `wtest`. To check that a race test is stable, add `--repeat-each=20`.
