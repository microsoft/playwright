/**
 * Copyright 2018 Google Inc. All rights reserved.
 * Modifications copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { playwrightTest as test, expect } from '../../config/browserTest';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { getUserAgent, server as coreServer } from '../../../packages/playwright-core/lib/coreBundle';
import { suppressCertificateWarning } from '../../config/utils';

const { WebSocketTransport, nullProgress } = coreServer;
type Frame = coreServer.Frame;

test('CD-001 should connect to an existing cdp session', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43880' },
}, async ({ browserType, createUserDataDir, childProcess }, testInfo) => {
  const configHome = await createUserDataDir();
  const userDataDir = path.join(configHome, 'google-chrome');
  const browserServer = await browserType.launchPersistentContext(userDataDir, {
    args: ['--remote-debugging-port=0']
  });
  try {
    // The browser writes this file some time after the launch, and not atomically.
    let activePort = '';
    await expect.poll(async () => {
      activePort = await fs.promises.readFile(path.join(userDataDir, 'DevToolsActivePort'), 'utf-8').catch(() => '');
      return activePort;
    }).toMatch(/^\d+\n\/devtools\/browser\/.+/);
    const [port] = activePort.split('\n');
    const cdpBrowser = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const contexts = cdpBrowser.contexts();
    expect(contexts.length).toBe(1);
    await cdpBrowser.close();

    const urlBrowser = await browserType.connectOverCDP(`remote-debugging://chromium?${new URLSearchParams({ userDataDir })}`);
    expect(urlBrowser.contexts().length).toBe(1);
    await urlBrowser.close();

    if (process.platform === 'linux') {
      for (const env of [
        { CHROME_USER_DATA_DIR: '', CHROME_CONFIG_HOME: '', XDG_CONFIG_HOME: configHome },
        { CHROME_USER_DATA_DIR: '', CHROME_CONFIG_HOME: configHome, XDG_CONFIG_HOME: testInfo.outputPath('unused-config') },
        { CHROME_USER_DATA_DIR: userDataDir, CHROME_CONFIG_HOME: testInfo.outputPath('unused-config'), XDG_CONFIG_HOME: testInfo.outputPath('unused-xdg-config') },
      ]) {
        const child = childProcess({
          command: [process.execPath, '-e', `
            const { chromium } = require(${JSON.stringify(require.resolve('playwright-core'))});
            (async () => {
              const browser = await chromium.connectOverCDP('chrome');
              console.log('contexts: ' + browser.contexts().length);
              await browser.close();
            })().catch(error => {
              console.error(error);
              process.exitCode = 1;
            });
          `],
          env,
        });
        await child.cleanExit();
        expect(child.stdout).toContain('contexts: 1');
      }
    }
  } finally {
    await browserServer.close();
  }
});

test('CD-002 should connect when an existing page has no renderer', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41714' },
}, async ({ browserType, server }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    // Prepare a page without a renderer, e.g. one discarded by the Memory Saver.
    const cdpBrowser1 = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const context1 = cdpBrowser1.contexts()[0];
    const healthyPage1 = await context1.newPage();
    await healthyPage1.goto(server.PREFIX + '/title.html');
    const crashedPage1 = await context1.newPage();
    await crashedPage1.goto(server.EMPTY_PAGE);
    crashedPage1.goto('chrome://crash').catch(() => {});
    await crashedPage1.waitForEvent('crash');
    await cdpBrowser1.close();

    // Connecting again should not hang on the page without a renderer,
    // and should not report it at all.
    const cdpBrowser2 = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const pages = cdpBrowser2.contexts()[0].pages();
    expect(pages.map(page => page.url())).toEqual([server.PREFIX + '/title.html']);
    expect(await pages[0].title()).toBe('Woof-Woof');
    await cdpBrowser2.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-003 should connect when the opener of an existing page has no renderer', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41714' },
}, async ({ browserType, server }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    // The popup should be in a different process to survive the crash of the opener.
    args: ['--remote-debugging-port=' + port, '--site-per-process']
  });
  try {
    const cdpBrowser1 = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const crashedPage1 = await cdpBrowser1.contexts()[0].newPage();
    await crashedPage1.goto(server.EMPTY_PAGE);
    const [popup1] = await Promise.all([
      crashedPage1.waitForEvent('popup'),
      crashedPage1.evaluate(url => { window.open(url); }, server.CROSS_PROCESS_PREFIX + '/title.html'),
    ]);
    await popup1.waitForLoadState();
    crashedPage1.goto('chrome://crash').catch(() => {});
    await crashedPage1.waitForEvent('crash');
    await cdpBrowser1.close();

    // Connecting again should not report the opener, and should not wait for it.
    const cdpBrowser2 = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const pages = cdpBrowser2.contexts()[0].pages();
    expect(pages.map(page => page.url())).toEqual([server.CROSS_PROCESS_PREFIX + '/title.html']);
    expect(await pages[0].title()).toBe('Woof-Woof');
    expect(await pages[0].opener()).toBe(null);
    await cdpBrowser2.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-004 should connect when an existing page has been discarded', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41714' },
}, async ({ browserType, createUserDataDir, server, isMac }, testInfo) => {
  test.fixme(isMac && process.arch === 'arm64', 'The "Urgent Discard" link is sometimes disabled on the macOS arm64 bot. Not reproducible locally.');
  const port = 9339 + testInfo.workerIndex;
  const userDataDir = await createUserDataDir();
  // chrome://discards is an internal debug page that is only available with this pref.
  fs.writeFileSync(path.join(userDataDir, 'Local State'), JSON.stringify({ internal_only_uis_enabled: true }));
  const context = await browserType.launchPersistentContext(userDataDir, {
    headless: false,
    // Emulating the viewport of a discarded tab crashes the browser in
    // WebContentsImpl::SetDeviceEmulationSize, because it has no view.
    viewport: null,
    args: [
      '--remote-debugging-port=' + port,
      // Chrome refuses to discard tabs with DevTools attached, and we attach to all of them.
      '--enable-features=AllowDevtoolsConnectedDiscard',
    ],
  });
  try {
    const victimUrl = server.PREFIX + '/title.html';
    const victim = await context.newPage();
    await victim.goto(victimUrl);
    const discards = await context.newPage();
    await discards.goto('chrome://discards/');
    // Discarding replaces the tab's WebContents, but the url in the table survives.
    const row = discards.getByRole('row', { name: victimUrl });
    // This click hangs on the macOS bots sometimes. The timeout makes the error show the call log.
    await row.getByText('Urgent Discard').click({ timeout: 10000 });
    await expect(row).toContainText('discarded');
    // The renderer process is shut down asynchronously after the discard.
    await discards.waitForTimeout(3000);
    await testInfo.attach('discards rows', { body: (await discards.getByRole('row').allInnerTexts()).map(text => text.replace(/\s+/g, ' ')).join('\n') });
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    await testInfo.attach('targets', { body: JSON.stringify(targets, null, 2), contentType: 'application/json' });

    // Connecting should not hang on the discarded page, and the page should not be reported.
    const cdpBrowser = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const pages = cdpBrowser.contexts()[0].pages();
    expect(pages.map(page => page.url()).sort()).toEqual(['about:blank', discards.url()].sort());
    await cdpBrowser.close();
  } finally {
    await context.close();
  }
});

test('CD-005 should cleanup artifacts dir after connectOverCDP disconnects due to ws close', async ({ browserType, toImpl, mode }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  const cdpBrowser = await browserType.connectOverCDP({
    endpointURL: `http://127.0.0.1:${port}/`,
  });
  const dir = toImpl(cdpBrowser).options.artifactsDir;
  expect(fs.existsSync(dir)).toBe(true);
  await Promise.all([
    new Promise(f => cdpBrowser.on('disconnected', f)),
    browserServer.close()
  ]);
  // The server removes the directory asynchronously after it disconnects.
  await expect.poll(() => fs.existsSync(dir)).toBe(false);
});

test('CD-006 should reject pending CDPSession calls when the browser is killed', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43200' },
}, async ({ browserType, mode }, testInfo) => {
  test.skip(mode !== 'default', 'launchServer is only available in-process');
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launchServer({
    args: ['--remote-debugging-port=' + port]
  });
  const cdpBrowser = await browserType.connectOverCDP({
    endpointURL: `http://127.0.0.1:${port}/`,
  });
  const context = cdpBrowser.contexts()[0];
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  const sendPromise = session.send('Runtime.evaluate', { expression: 'new Promise(() => {})', awaitPromise: true }).catch(e => e);
  await browserServer.kill();
  const error = await sendPromise;
  expect(error.message).toContain('Target page, context or browser has been closed');
});

test('CD-061 should emit close event on CDPSessions when connectOverCDP disconnects', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45055' },
}, async ({ browserType }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const context = cdpBrowser.contexts()[0];
    const page = await context.newPage();
    const pageSession = await context.newCDPSession(page);
    const browserSession = await cdpBrowser.newBrowserCDPSession();
    const pageClosed: any[] = [];
    const browserClosed: any[] = [];
    pageSession.on('close', s => pageClosed.push(s));
    browserSession.on('close', s => browserClosed.push(s));
    await cdpBrowser.close();
    expect(pageClosed).toEqual([pageSession]);
    expect(browserClosed).toEqual([browserSession]);
  } finally {
    await browserServer.close();
  }
});

test('CD-007 should write traces to provided artifactsDir on connectOverCDP', async ({ browserType, toImpl, trace }, testInfo) => {
  test.skip(trace === 'on');

  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  const artifactsDir = testInfo.outputPath('custom-artifacts');
  try {
    const cdpBrowser = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
      artifactsDir,
    });
    expect(toImpl(cdpBrowser).options.artifactsDir).toBe(artifactsDir);
    expect(toImpl(cdpBrowser).options.tracesDir).toBe(artifactsDir);

    const context = cdpBrowser.contexts()[0];
    await context.tracing.start({ name: 'cdp-trace', snapshots: true, screenshots: true });
    const page = await context.newPage();
    await page.setContent('<button>Hello</button>');
    // The trace file of a discarded chunk is removed, check it before the chunk stops.
    await expect.poll(() => fs.existsSync(path.join(artifactsDir, 'cdp-trace.trace'))).toBe(true);
    await context.tracing.stopChunk();

    expect(fs.existsSync(path.join(artifactsDir, 'cdp-trace.network'))).toBe(true);
    expect(fs.existsSync(path.join(artifactsDir, 'resources'))).toBe(true);

    await Promise.all([
      new Promise(f => cdpBrowser.on('disconnected', f)),
      browserServer.close()
    ]);

    expect(fs.existsSync(artifactsDir)).toBe(true);
  } finally {
    await browserServer.close().catch(() => {});
  }
});

test('CD-008 should connectOverCDP and manage downloads in default context', async ({ browserType, mode, server }, testInfo) => {
  server.setRoute('/downloadWithFilename', (req, res) => {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment; filename=file.txt');
    res.end(`Hello world`);
  });

  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });

  try {
    const browser = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const page = await browser.contexts()[0].newPage();
    await page.setContent(`<a href="${server.PREFIX}/downloadWithFilename">download</a>`);

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('a')
    ]);
    expect(download.page()).toBe(page);
    expect(download.url()).toBe(`${server.PREFIX}/downloadWithFilename`);
    expect(download.suggestedFilename()).toBe(`file.txt`);

    const userPath = testInfo.outputPath('download.txt');
    await download.saveAs(userPath);
    expect(fs.existsSync(userPath)).toBeTruthy();
    expect(fs.readFileSync(userPath).toString()).toBe('Hello world');
  } finally {
    await browserServer.close();
  }
});

test('CD-009 should connect to an existing cdp session twice', async ({ browserType, mode, server }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser1 = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const cdpBrowser2 = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const contexts1 = cdpBrowser1.contexts();
    expect(contexts1.length).toBe(1);
    const [context1] = contexts1;
    const page1 = await context1.newPage();
    await page1.goto(server.EMPTY_PAGE);

    const contexts2 = cdpBrowser2.contexts();
    expect(contexts2.length).toBe(1);
    const [context2] = contexts2;
    const page2 = await context2.newPage();
    await page2.goto(server.EMPTY_PAGE);

    expect(context1.pages().length).toBe(2);
    expect(context2.pages().length).toBe(2);

    await page1.evaluate(() => alert('dialog race'));
    await expect(context2.pages()[0].title()).resolves.toBe('');

    await cdpBrowser1.close();
    await cdpBrowser2.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-010 should connect to existing page with iframe and navigate', async ({ browserType, mode, server }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    {
      const context1 = await browserServer.newContext();
      const page = await context1.newPage();
      await page.goto(server.PREFIX + '/frames/one-frame.html');
    }
    const cdpBrowser = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
    const contexts = cdpBrowser.contexts();
    expect(contexts.length).toBe(1);
    await contexts[0].pages()[0].goto(server.EMPTY_PAGE);
    await cdpBrowser.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-011 should connect to existing service workers', async ({ browserType, mode, server }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser1 = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}`,
    });
    const context = cdpBrowser1.contexts()[0];
    const page = await cdpBrowser1.contexts()[0].newPage();
    const [worker] = await Promise.all([
      context.waitForEvent('serviceworker'),
      page.goto(server.PREFIX + '/serviceworkers/empty/sw.html')
    ]);
    expect(await worker.evaluate(() => self.toString())).toBe('[object ServiceWorkerGlobalScope]');
    await cdpBrowser1.close();

    const cdpBrowser2 = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}`,
    });
    const context2 = cdpBrowser2.contexts()[0];
    expect(context2.serviceWorkers().length).toBe(1);
    await cdpBrowser2.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-012 should connect over a ws endpoint', async ({ browserType, server }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const json = await new Promise<string>((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/json/version/`, resp => {
        let data = '';
        resp.on('data', chunk => data += chunk);
        resp.on('end', () => resolve(data));
      }).on('error', reject);
    });
    const cdpBrowser = await browserType.connectOverCDP({
      endpointURL: JSON.parse(json).webSocketDebuggerUrl,
    });
    const contexts = cdpBrowser.contexts();
    expect(contexts.length).toBe(1);
    await cdpBrowser.close();

    // also connect with the deprecated wsEndpoint option
    const cdpBrowser2 = await browserType.connectOverCDP({
      wsEndpoint: JSON.parse(json).webSocketDebuggerUrl,
    });
    const contexts2 = cdpBrowser2.contexts();
    expect(contexts2.length).toBe(1);
    await cdpBrowser2.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-013 should send extra headers with connect request', async ({ browserType, server }, testInfo) => {
  {
    server.onceWebSocketConnection(ws => ws.once('message', () => ws.close()));
    const [request] = await Promise.all([
      server.waitForWebSocketConnectionRequest(),
      browserType.connectOverCDP({
        wsEndpoint: `ws://localhost:${server.PORT}/ws`,
        headers: {
          'User-Agent': 'Playwright',
          'foo': 'bar',
        },
      }).catch(() => {})
    ]);
    expect(request.headers['user-agent']).toBe('Playwright');
    expect(request.headers['foo']).toBe('bar');
  }
  {
    const [request] = await Promise.all([
      server.waitForRequest('/json/version/'),
      browserType.connectOverCDP({
        endpointURL: `http://localhost:${server.PORT}`,
        headers: {
          'User-Agent': 'Playwright',
          'foo': 'bar',
        },
      }).catch(() => {})
    ]);
    expect(request.headers['user-agent']).toBe('Playwright');
    expect(request.headers['foo']).toBe('bar');
  }
});

test('CD-014 should keep URL parameters when adding json/version', {
  annotation: {
    type: 'issue',
    description: 'https://github.com/microsoft/playwright/issues/36097'
  }
}, async ({ browserType, server }) => {
  await Promise.all([
    server.waitForRequest('/browser/json/version/?foo=bar'),
    browserType.connectOverCDP(`http://localhost:${server.PORT}/browser/?foo=bar`).catch(() => {})
  ]);
});

test('CD-015 should append /json/version with a slash if there isnt one', {
  annotation: {
    type: 'issue',
    description: 'https://github.com/microsoft/playwright/issues/36378'
  }
}, async ({ browserType, server }) => {
  await Promise.all([
    server.waitForRequest('/browser/json/version/?foo=bar'),
    browserType.connectOverCDP(`http://localhost:${server.PORT}/browser?foo=bar`).catch(() => {})
  ]);
});

test('CD-016 should send default User-Agent header with connect request', async ({ browserType, server }, testInfo) => {
  {
    server.onceWebSocketConnection(ws => ws.once('message', () => ws.close()));
    const [request] = await Promise.all([
      server.waitForWebSocketConnectionRequest(),
      browserType.connectOverCDP({
        wsEndpoint: `ws://localhost:${server.PORT}/ws`,
        headers: {
          'foo': 'bar',
        },
      }).catch(() => {})
    ]);
    expect(request.headers['user-agent']).toBe(getUserAgent());
    expect(request.headers['foo']).toBe('bar');
  }
});

test('CD-017 should report all pages in an existing browser', async ({ browserType }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const contexts = cdpBrowser.contexts();
    expect(contexts.length).toBe(1);
    for (let i = 0; i < 3; i++)
      await contexts[0].newPage();
    await cdpBrowser.close();

    const cdpBrowser2 = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    expect(cdpBrowser2.contexts()[0].pages().length).toBe(3);

    await cdpBrowser2.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-018 should connect via https', async ({ browserType, httpsServer, mode }, testInfo) => {
  test.skip(mode !== 'default'); // Out of process transport does not allow us to set env vars dynamically.

  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  const json = await new Promise<string>((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}/json/version/`, resp => {
      let data = '';
      resp.on('data', chunk => data += chunk);
      resp.on('end', () => resolve(data));
    }).on('error', reject);
  });
  httpsServer.setRoute('/json/version/', (req, res) => {
    res.writeHead(200);
    res.end(json);
  });
  const oldValue = process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
  // https://stackoverflow.com/a/21961005/552185
  process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';
  suppressCertificateWarning();
  try {
    const cdpBrowser = await browserType.connectOverCDP(`https://localhost:${httpsServer.PORT}/`);
    const contexts = cdpBrowser.contexts();
    expect(contexts.length).toBe(1);
    for (let i = 0; i < 3; i++)
      await contexts[0].newPage();
    await cdpBrowser.close();
  } finally {
    process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = oldValue;
    await browserServer.close();
  }
});

test('CD-019 should return valid browser from context.browser()', async ({ browserType }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const contexts = cdpBrowser.contexts();
    expect(contexts.length).toBe(1);
    expect(contexts[0].browser()).toBe(cdpBrowser);

    const context2 = await cdpBrowser.newContext();
    expect(context2.browser()).toBe(cdpBrowser);

    await cdpBrowser.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-055 should work with registered selector engines', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44381' },
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44416' },
  ],
}, async ({ playwright, browserType }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const existingPage = await browserServer.newPage();
    await existingPage.setContent('<div>existing</div>');
    await existingPage.evaluate(() => console.log(document.querySelector('div')));
    await playwright.selectors.register('cdpTag', () => ({
      query: (root, selector) => root.querySelector(selector),
      queryAll: (root, selector) => Array.from(root.querySelectorAll(selector)),
    }));
    const cdpBrowser = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
    expect(await cdpBrowser.contexts()[0].pages()[0].locator('cdpTag=div').textContent()).toBe('existing');
    const page = await cdpBrowser.contexts()[0].newPage();
    await page.setContent('<div>hello</div>');
    expect(await page.locator('cdpTag=div').textContent()).toBe('hello');
    await cdpBrowser.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-056 should respect the test id attribute in strict mode errors', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44381' },
}, async ({ playwright, browserType }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    playwright.selectors.setTestIdAttribute('data-foo');
    const cdpBrowser = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
    const page = await cdpBrowser.contexts()[0].newPage();
    await page.setContent('<button data-foo="a">x</button><button data-foo="b">x</button>');
    await expect(page.locator('button').click()).rejects.toThrow(`aka getByTestId('a')`);
    await cdpBrowser.close();
  } finally {
    playwright.selectors.setTestIdAttribute('data-testid');
    await browserServer.close();
  }
});

test('CD-020 should report an expected error when the endpointURL returns a non-expected status code', async ({ browserType, server }) => {
  server.setRoute('/json/version/', (req, resp) => {
    resp.statusCode = 404;
    resp.end(JSON.stringify({
      webSocketDebuggerUrl: 'dont-use-me',
    }));
  });
  await expect(browserType.connectOverCDP({
    endpointURL: server.PREFIX,
  })).rejects.toThrowError(`Unexpected status 404 when connecting to ${server.PREFIX}/json/version/`);
});

test('CD-021 should report an expected error when the endpoint URL JSON webSocketDebuggerUrl is undefined', async ({ browserType, server }) => {
  server.setRoute('/json/version/', (req, resp) => {
    resp.end(JSON.stringify({
      webSocketDebuggerUrl: undefined,
    }));
  });
  await expect(browserType.connectOverCDP({
    endpointURL: server.PREFIX,
  })).rejects.toThrowError('Invalid URL');
});

test('CD-022 should connect to an existing cdp session when passed as a first argument', async ({ browserType }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
    const contexts = cdpBrowser.contexts();
    expect(contexts.length).toBe(1);
    await cdpBrowser.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-023 should use proxy with connectOverCDP', async ({ browserType, server }, testInfo) => {
  server.setRoute('/target.html', async (req, res) => {
    res.end('<html><title>Served by the proxy</title></html>');
  });
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
    const context = await cdpBrowser.newContext({
      proxy: { server: `localhost:${server.PORT}` }
    });
    const page = await context.newPage();
    await page.goto('http://non-existent.test/target.html');
    expect(await page.title()).toBe('Served by the proxy');
    await cdpBrowser.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-024 should use env proxy with connectOverCDP discovery request', async ({ browserType, server, proxyServer, mode }) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/40394' });
  test.skip(mode !== 'default'); // Out of process transport does not allow us to set env vars dynamically.
  proxyServer.forwardTo(server.PORT);

  const oldValue = process.env.HTTP_PROXY;
  try {
    process.env.HTTP_PROXY = proxyServer.URL;
    const error = await browserType.connectOverCDP(server.PREFIX).catch(e => e);
    expect(error.message).toContain(`Unexpected status 404 when connecting to ${server.PREFIX}/json/version/`);
    expect(proxyServer.requestUrls).toEqual([`${server.PREFIX}/json/version/`]);
  } finally {
    if (oldValue === undefined)
      delete process.env.HTTP_PROXY;
    else
      process.env.HTTP_PROXY = oldValue;
  }
});

test('CD-025 should send target Host header when using env HTTP proxy with connectOverCDP', async ({ browserType, server, proxyServer, mode }) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/40811' });
  test.skip(mode !== 'default'); // Out of process transport does not allow us to set env vars dynamically.
  proxyServer.forwardTo(server.PORT);

  const oldValue = process.env.HTTP_PROXY;
  try {
    process.env.HTTP_PROXY = proxyServer.URL;
    const error = await browserType.connectOverCDP(server.PREFIX).catch(e => e);
    expect(error.message).toContain(`Unexpected status 404 when connecting to ${server.PREFIX}/json/version/`);
    expect(proxyServer.requestHosts).toEqual([new URL(server.PREFIX).host]);
  } finally {
    if (oldValue === undefined)
      delete process.env.HTTP_PROXY;
    else
      process.env.HTTP_PROXY = oldValue;
  }
});

test('CD-026 should be able to connect via localhost', async ({ browserType }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser = await browserType.connectOverCDP(`http://localhost:${port}`);
    const contexts = cdpBrowser.contexts();
    expect(contexts.length).toBe(1);
    await cdpBrowser.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-027 emulate media should not be affected by second connectOverCDP with noDefaults', async ({ browserType }, testInfo) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/24109' });
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    async function isPrint(page) {
      return await page.evaluate(() => matchMedia('print').matches);
    }

    const browser1 = await browserType.connectOverCDP(`http://localhost:${port}`);
    const context1 = await browser1.newContext();
    const page1 = await context1.newPage();
    await page1.emulateMedia({ media: 'print' });
    expect(await isPrint(page1)).toBe(true);
    const browser2 = await browserType.connectOverCDP(`http://localhost:${port}`, { noDefaults: true });
    expect(await isPrint(page1)).toBe(true);
    await Promise.all([
      browser1.close(),
      browser2.close()
    ]);
  } finally {
    await browserServer.close();
  }
});

test('CD-028 should allow tracing over cdp session', async ({ browserType, trace }, testInfo) => {
  test.skip(trace === 'on');

  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const [context] = cdpBrowser.contexts();
    await context.tracing.start({ screenshots: true, snapshots: true });
    const page = await context.newPage();
    await page.evaluate(() => 2 + 2);
    const traceZip = testInfo.outputPath('trace.zip');
    await context.tracing.stop({ path: traceZip });
    await cdpBrowser.close();
    expect(fs.existsSync(traceZip)).toBe(true);
  } finally {
    await browserServer.close();
  }
});

test('CD-029 setInputFiles should preserve lastModified timestamp', async ({ browserType, asset }) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/27452' });

  const port = 9339 + test.info().workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const [context] = cdpBrowser.contexts();
    const page = await context.newPage();
    await page.setContent(`<input type=file multiple=true/>`);
    const input = page.locator('input');
    const files = ['file-to-upload.txt', 'file-to-upload-2.txt'];
    await input.setInputFiles(files.map(f => asset(f)));
    expect(await input.evaluate(e => [...(e as HTMLInputElement).files].map(f => f.name))).toEqual(files);
    const timestamps = await input.evaluate(e => [...(e as HTMLInputElement).files].map(f => f.lastModified));
    const expectedTimestamps = files.map(file => Math.round(fs.statSync(asset(file)).mtimeMs));
    // On Linux browser sometimes reduces the timestamp by 1ms: 1696272058110.0715  -> 1696272058109 or even
    // rounds it to seconds in WebKit: 1696272058110 -> 1696272058000.
    for (let i = 0; i < timestamps.length; i++)
      expect(Math.abs(timestamps[i] - expectedTimestamps[i]), `expected: ${expectedTimestamps}; actual: ${timestamps}`).toBeLessThanOrEqual(1000);
    await cdpBrowser.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-030 setInputFiles should use local path when isLocal is set', async ({ browserType, toImpl }) => {
  const port = 9339 + test.info().workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser1 = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
    expect(toImpl(cdpBrowser1)._isBrowserCollocatedWithServer).toBe(false);

    const cdpBrowser2 = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`, { isLocal: true });
    expect(toImpl(cdpBrowser2)._isBrowserCollocatedWithServer).toBe(true);
  } finally {
    await browserServer.close();
  }
});

test('CD-062 setInputFiles should upload large files when the browser sees the same files', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45162' },
}, async ({ browserType }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
    const page = await cdpBrowser.contexts()[0].newPage();
    await page.setContent(`<input type=file multiple>`);
    const input = page.locator('input');
    const events = await input.evaluateHandle(e => {
      const events = [];
      e.addEventListener('input', () => events.push('input'));
      e.addEventListener('change', () => events.push('change'));
      return events;
    });
    const files = ['large.bin', 'small.txt'].map(name => testInfo.outputPath(name));
    await fs.promises.writeFile(files[0], '');
    await fs.promises.truncate(files[0], 50 * 1024 * 1024);
    await fs.promises.writeFile(files[1], 'hello');
    await input.setInputFiles(files);
    expect(await input.evaluate((e: HTMLInputElement) => [...e.files].map(f => [f.name, f.size]))).toEqual([['large.bin', 50 * 1024 * 1024], ['small.txt', 5]]);
    expect(await input.evaluate((e: HTMLInputElement) => e.files[1].text())).toBe('hello');
    expect(await events.jsonValue()).toEqual(['input', 'change']);
    await cdpBrowser.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-063 setInputFiles should not upload large files when the browser does not see the file', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45162' },
}, async ({ browserType, toImpl }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
    const page = await cdpBrowser.contexts()[0].newPage();
    await page.setContent(`<input type=file>`);
    const file = testInfo.outputPath('large.bin');
    await fs.promises.writeFile(file, '');
    await fs.promises.truncate(file, 50 * 1024 * 1024);
    const remoteFile = testInfo.outputPath('missing.bin');

    // Emulate a browser on another machine, where the path leads to no file.
    const delegate = toImpl(page).delegate;
    const setInputFilePaths = delegate.setInputFilePaths;
    delegate.setInputFilePaths = (progress, handle) => setInputFilePaths.call(delegate, progress, handle, [remoteFile]);
    const input = page.locator('input');
    const error = await input.setInputFiles(file).catch(e => e);
    expect(error.message).toContain('Cannot transfer files larger than 50Mb to a browser not co-located with the server');
    expect(await input.evaluate((e: HTMLInputElement) => e.files.length)).toBe(0);
    await cdpBrowser.close();
  } finally {
    await browserServer.close();
  }
});

for (const difference of ['time', 'content']) {
  test(`CD-065 setInputFiles should not upload large files when the browser sees a file with different ${difference}`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45162' },
  }, async ({ browserType, toImpl }, testInfo) => {
    const port = 9339 + testInfo.workerIndex;
    const browserServer = await browserType.launch({
      args: ['--remote-debugging-port=' + port]
    });
    try {
      const cdpBrowser = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
      const page = await cdpBrowser.contexts()[0].newPage();
      await page.setContent(`<input type=file>`);
      const file = testInfo.outputPath('large.bin');
      await fs.promises.writeFile(file, '');
      await fs.promises.truncate(file, 50 * 1024 * 1024);
      const remoteFile = testInfo.outputPath('remote.bin');
      await fs.promises.writeFile(remoteFile, difference === 'content' ? 'a' : '');
      await fs.promises.truncate(remoteFile, 50 * 1024 * 1024);
      const mtime = difference === 'time' ? new Date(2020, 0, 1) : (await fs.promises.stat(file)).mtime;
      await fs.promises.utimes(remoteFile, mtime, mtime);

      // Emulate a browser on another machine, where the path leads to a file with the same size.
      const delegate = toImpl(page).delegate;
      const setInputFilePaths = delegate.setInputFilePaths;
      delegate.setInputFilePaths = (progress, handle) => setInputFilePaths.call(delegate, progress, handle, [remoteFile]);
      const input = page.locator('input');
      const error = await input.setInputFiles(file).catch(e => e);
      expect(error.message).toContain('Cannot transfer files larger than 50Mb to a browser not co-located with the server');
      expect(await input.evaluate((e: HTMLInputElement) => e.files.length)).toBe(0);
      await cdpBrowser.close();
    } finally {
      await browserServer.close();
    }
  });
}

test('CD-064 setInputFiles should upload large files when the page navigates', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45162' },
}, async ({ browserType, server, toImpl }, testInfo) => {
  server.setContent('/upload.html', `<input type=file>`, 'text/html');
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
    const page = await cdpBrowser.contexts()[0].newPage();
    const file = testInfo.outputPath('large.bin');
    await fs.promises.writeFile(file, '');
    await fs.promises.truncate(file, 50 * 1024 * 1024);

    const delegate = toImpl(page).delegate;
    const setInputFilePaths = delegate.setInputFilePaths;
    delegate.setInputFilePaths = async (...args) => {
      delegate.setInputFilePaths = setInputFilePaths;
      await page.goto(server.PREFIX + '/upload.html');
      return await setInputFilePaths.apply(delegate, args);
    };
    const input = page.locator('input');
    await input.setInputFiles(file);
    expect(await input.evaluate((e: HTMLInputElement) => e.files[0].size)).toBe(50 * 1024 * 1024);
    await cdpBrowser.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-031 should print custom ws close error', async ({ browserType, server }) => {
  server.onceWebSocketConnection((ws, request) => {
    ws.on('message', message => {
      ws.close(4123, 'Oh my!');
    });
  });
  const error = await browserType.connectOverCDP(`ws://localhost:${server.PORT}/ws`).catch(e => e);
  expect(error.message).toContain(`Browser logs:\n\nOh my!\n`);
});

test('CD-032 should not reuse utility worlds between two clients', async ({ browserType, toImpl }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const browser1 = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
    const context1 = browser1.contexts()[0];
    expect(context1.pages().length).toBe(0);
    const page1 = await context1.newPage();
    const frameImpl1 = toImpl(page1.mainFrame()) as Frame;
    await frameImpl1.evaluateExpression(nullProgress, 'window.foo = 42', { world: 'utility' });

    const browser2 = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
    const context2 = browser2.contexts()[0];
    const page2 = context2.pages()[0];
    const frameImpl2 = toImpl(page2.mainFrame()) as Frame;
    const result = await frameImpl2.evaluateExpression(nullProgress, 'window.foo', { world: 'utility' });

    await browser1.close();
    await browser2.close();

    expect(result).toBeUndefined();
  } finally {
    await browserServer.close();
  }
});

test('CD-033 should get title and URL of existing page', async ({ browserType, mode, server }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  const browsers = [];
  try {
    {
      const cdpBrowser = await browserType.connectOverCDP({
        endpointURL: `http://127.0.0.1:${port}/`,
      });
      browsers.push(cdpBrowser);
      const [context] = cdpBrowser.contexts();
      const page = await context.newPage();
      await page.goto(server.EMPTY_PAGE);
      await page.evaluate(() => document.title = 'my title');
    }

    {
      const cdpBrowser = await browserType.connectOverCDP({
        endpointURL: `http://127.0.0.1:${port}/`,
      });
      browsers.push(cdpBrowser);

      const [context] = cdpBrowser.contexts();
      const [page] = context.pages();
      expect(page.url()).toBe(server.EMPTY_PAGE);
      expect(await page.title()).toBe('my title');
    }

  } finally {
    for (const browser of browsers)
      await browser.close();
    await browserServer.close();
  }
});

test('CD-034 should skip default overrides with noDefaults', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43715' },
}, async ({ browserType, mode, server }, testInfo) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/40158' });
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const browser = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
      noDefaults: true,
    });
    const defaultContext = browser.contexts()[0];
    const page = await defaultContext.newPage();

    // Browser.setDownloadBehavior was not sent, so no Playwright download event fires.
    server.setRoute('/download', (req, res) => {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment; filename=file.txt');
      res.end('Hello world');
    });
    await page.setContent(`<a href="${server.PREFIX}/download">download</a>`);
    let sawDownload = false;
    page.on('download', () => { sawDownload = true; });
    await page.click('a');
    await page.waitForTimeout(500);
    expect(sawDownload).toBe(false);

    await browser.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-035 noDefaults should not affect new contexts', async ({ browserType, mode, server }, testInfo) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/40158' });
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const browser = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
      noDefaults: true,
    });

    // New contexts should still get normal Playwright defaults.
    const newContext = await browser.newContext();
    const page = await newContext.newPage();
    const hasFocus = await page.evaluate(() => document.hasFocus());
    expect(hasFocus).toBe(true);

    await newContext.close();
    await browser.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-058 should click in a background page with noDefaults', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44096' },
}, async ({ browserType }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const browser = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
      noDefaults: true,
    });
    const defaultContext = browser.contexts()[0];
    const page = await defaultContext.newPage();
    await page.setContent(`<button onclick="this.textContent = 'Clicked'">Click me</button>`);
    const otherPage = await defaultContext.newPage();
    await otherPage.bringToFront();

    await page.getByRole('button').click({ timeout: 5000 });
    await expect(page.getByRole('button')).toHaveText('Clicked');

    await browser.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-036 should connect over CDP using a ConnectionTransport', async ({ browserType, mode, server }, testInfo) => {
  test.skip(mode !== 'default', 'Passing a transport to connectOverCDP is only available in-process');

  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const json = await new Promise<string>((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/json/version/`, resp => {
        let data = '';
        resp.on('data', chunk => data += chunk);
        resp.on('end', () => resolve(data));
      }).on('error', reject);
    });
    const wsEndpoint = JSON.parse(json).webSocketDebuggerUrl;
    const transport = await WebSocketTransport.connect(undefined, wsEndpoint);
    const cdpBrowser = await browserType.connectOverCDP(transport);
    const contexts = cdpBrowser.contexts();
    expect(contexts.length).toBe(1);
    const page = await contexts[0].newPage();
    await page.goto(server.EMPTY_PAGE);
    expect(page.url()).toBe(server.EMPTY_PAGE);
    await cdpBrowser.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-054 should not wait for a busy page longer than maxPageAttachTime', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44052' },
}, async ({ browserType, server }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    // The busy page should not share a renderer with the other page.
    args: ['--remote-debugging-port=' + port, '--site-per-process']
  });
  try {
    const cdpBrowser1 = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
    });
    const context1 = cdpBrowser1.contexts()[0];
    const page1 = await context1.newPage();
    await page1.goto(server.CROSS_PROCESS_PREFIX + '/title.html');
    const busyPage1 = await context1.newPage();
    await busyPage1.goto(server.EMPTY_PAGE);
    const busyStarted = busyPage1.waitForEvent('console', message => message.text() === 'busy');
    busyPage1.evaluate(() => {
      console.log('busy');
      const start = Date.now();
      while (Date.now() - start < 5000) {}
    }).catch(() => {});
    await busyStarted;

    const cdpBrowser2 = await browserType.connectOverCDP({
      endpointURL: `http://127.0.0.1:${port}/`,
      maxPageAttachTime: 500,
    } as any);
    const context2 = cdpBrowser2.contexts()[0];
    const pages = context2.pages();
    expect(pages.map(page => page.url())).toEqual([server.CROSS_PROCESS_PREFIX + '/title.html']);
    expect(await pages[0].title()).toBe('Woof-Woof');
    // The busy page is reported when its renderer responds again.
    const busyPage2 = await context2.waitForEvent('page');
    expect(busyPage2.url()).toBe(server.EMPTY_PAGE);
    expect(await busyPage2.evaluate(() => 1 + 1)).toBe(2);
    await cdpBrowser2.close();
    await cdpBrowser1.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-059 should not attribute a child frame request to the main frame when connecting to a busy page', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44977' },
}, async ({ browserType, server }, testInfo) => {
  server.setRoute('/child.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<button>child</button>');
  });
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const hostPage = await browserServer.newPage();
    await hostPage.goto(server.EMPTY_PAGE);
    await hostPage.setContent('<button>main</button>');
    // The page is busy while we connect, so the frame tree arrives late. The request
    // for the iframe is reported by the browser process, before the frame tree.
    await hostPage.evaluate(() => {
      const busy = (ms: number) => {
        const start = performance.now();
        while (performance.now() - start < ms) {}
      };
      setTimeout(() => {
        busy(1500);
        const iframe = document.createElement('iframe');
        iframe.name = 'child';
        iframe.src = '/child.html';
        document.body.appendChild(iframe);
        busy(500);
      }, 0);
    });

    const cdpBrowser = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
    const page = cdpBrowser.contexts().flatMap(context => context.pages()).find(page => page.url() === server.EMPTY_PAGE)!;
    await page.getByRole('button', { name: 'main' }).click({ timeout: 5000 });
    await page.frameLocator('iframe').getByRole('button', { name: 'child' }).click({ timeout: 5000 });
    await cdpBrowser.close();
  } finally {
    await browserServer.close();
  }
});

test('CD-057 should connect to an existing page that activated a prerender', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43842' },
}, async ({ browserType, createUserDataDir, childProcess, headless, server }) => {
  test.skip(!!process.env.PWTEST_CHANNEL, 'Test default channel only');

  // Chromium does not prerender in a tab with a DevTools session attached, so the tab
  // must prerender and activate before anything connects to it. Launch the browser
  // without Playwright and open the tab through the http endpoint.
  // Page A clicks the link only after page B started to prerender. A click before
  // that is a regular navigation, and the test does not test anything.
  let prerenderStarted = () => {};
  const prerenderStartedPromise = new Promise<void>(f => prerenderStarted = f);
  server.setRoute('/prerender-started', (req, res) => {
    prerenderStarted();
    res.end();
  });
  server.setRoute('/wait-for-prerender', async (req, res) => {
    await prerenderStartedPromise;
    res.end();
  });
  server.setRoute('/prerender-a.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`
      <script type="speculationrules">{"prerender":[{"source":"list","urls":["/prerender-b.html"]}]}</script>
      <a id="go" href="/prerender-b.html">go</a>
      <script>fetch('/wait-for-prerender').then(() => go.click())</script>
    `);
  });
  server.setRoute('/prerender-b.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`
      <title>Page B</title><button onclick="alert('hi')">button</button>
      <script>if (document.prerendering) fetch('/prerender-started')</script>
    `);
  });

  const browserProcess = childProcess({
    command: [
      browserType.executablePath(),
      ...(headless ? ['--headless=new'] : []),
      '--remote-debugging-port=0',
      '--user-data-dir=' + await createUserDataDir(),
      '--no-first-run',
      '--no-default-browser-check',
      '--no-sandbox',
      // Without these, the browser can wait for the system key storage and never load the page.
      '--password-store=basic',
      '--use-mock-keychain',
    ],
  });
  // The browser prints the endpoint when it starts to listen.
  const endpointRegex = /DevTools listening on ws:\/\/([^/]+)\//;
  await expect.poll(() => browserProcess.stderr).toMatch(endpointRegex);
  const endpointURL = `http://${browserProcess.stderr.match(endpointRegex)![1]}/`;
  const { id: targetId } = await (await fetch(endpointURL + 'json/new?' + server.PREFIX + '/prerender-a.html', { method: 'PUT' })).json();
  // Wait for the tab to activate the prerendered page.
  await expect.poll(async () => {
    const targets = await (await fetch(endpointURL + 'json/list')).json();
    return targets.find(t => t.id === targetId)?.url;
  }).toBe(server.PREFIX + '/prerender-b.html');

  const cdpBrowser = await browserType.connectOverCDP(endpointURL);
  const page = cdpBrowser.contexts()[0].pages().find(p => p.url() === server.PREFIX + '/prerender-b.html');
  expect(page).toBeTruthy();
  expect(await page.title()).toBe('Page B');
  // Make sure the page was actually prerendered, otherwise this test is not testing anything.
  expect(await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as any).activationStart)).toBeGreaterThan(0);
  expect(await page.locator('button').boundingBox()).toBeTruthy();
  const session = await page.context().newCDPSession(page.mainFrame());
  expect((await session.send('Runtime.evaluate', { expression: 'document.title' })).result.value).toBe('Page B');
  const dialogPromise = page.waitForEvent('dialog');
  const clickPromise = page.locator('button').click();
  const dialog = await dialogPromise;
  expect(dialog.message()).toBe('hi');
  await dialog.dismiss();
  await clickPromise;
  await cdpBrowser.close();
});

test.fixme('CD-053 should connect when another client inspects a terminated shared worker', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43638' },
    { type: 'issue', description: 'https://issues.chromium.org/issues/578393908' },
  ],
}, async ({ browserType, server }, testInfo) => {
  const port = 9339 + testInfo.workerIndex;
  const browser = await browserType.launch({ args: ['--remote-debugging-port=' + port] });
  try {
    // Another client inspects the shared worker.
    const page = await browser.newPage();
    const inspector = await browser.newBrowserCDPSession();
    const workerCreated = new Promise<string>(resolve => inspector.on('Target.targetCreated', event => {
      if (event.targetInfo.type === 'shared_worker')
        resolve(event.targetInfo.targetId);
    }));
    await inspector.send('Target.setDiscoverTargets', { discover: true });
    await page.goto(server.PREFIX + '/shared-worker/shared-worker.html');
    expect(await page.evaluate('window.sharedWorkerResponsePromise')).toBe('echo:hello');
    const workerTargetId = await workerCreated;
    await inspector.send('Target.attachToTarget', { targetId: workerTargetId, flatten: true });

    // The last client of the shared worker goes away, so the worker is terminated.
    // The inspector stays attached, so the worker target lingers without a browser context.
    await page.close();
    await expect.poll(async () => {
      const { targetInfos } = await inspector.send('Target.getTargets');
      return targetInfos.some(info => info.targetId === workerTargetId);
    }).toBe(false);

    // A new client auto-attaches to the lingering worker target.
    const cdpBrowser = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
    const page2 = await cdpBrowser.contexts()[0].newPage();
    expect(await page2.evaluate('1 + 1')).toBe(2);
    await cdpBrowser.close();
  } finally {
    await browser.close();
  }
});
