/**
 * Copyright 2017 Google Inc. All rights reserved.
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

import { contextTest as it, expect } from '../../config/browserTest';
import { attachFrame, rafraf } from '../../config/utils';
import type { Frame, Browser, Page } from '@playwright/test';

it.use({
  launchOptions: async ({ launchOptions }, use) => {
    await use({ ...launchOptions, args: ['--site-per-process'] });
  }
});

it('OO-001 should report oopif frames', async function({ page, browser, server }) {
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  await assertOOPIFCount(browser, 1);
  expect(page.frames().length).toBe(2);
  expect(await page.frames()[1].evaluate(() => '' + location.href)).toBe(server.CROSS_PROCESS_PREFIX + '/grid.html');
});

it('OO-002 should handle oopif detach', async function({ page, browser, server }) {
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  await assertOOPIFCount(browser, 1);
  expect(page.frames().length).toBe(2);
  const frame = page.frames()[1];
  expect(await frame.evaluate(() => '' + location.href)).toBe(server.CROSS_PROCESS_PREFIX + '/grid.html');
  const [detachedFrame] = await Promise.all([
    page.waitForEvent('framedetached'),
    page.evaluate(() => document.querySelector('iframe')!.remove()),
  ]);
  expect(detachedFrame).toBe(frame);
});

it('OO-003 should remove workers of a detached oopif', async function({ page, browser, server }) {
  await page.goto(server.EMPTY_PAGE);
  const [worker] = await Promise.all([
    page.waitForEvent('worker'),
    attachFrame(page, 'frame1', server.CROSS_PROCESS_PREFIX + '/worker/worker.html'),
  ]);
  await assertOOPIFCount(browser, 1);
  expect(page.workers().length).toBe(1);
  await Promise.all([
    worker.waitForEvent('close'),
    page.goto(server.PREFIX + '/title.html'),
  ]);
  expect(page.workers().length).toBe(0);
});

it('OO-004 should not hang in unrouteAll when oopif worker is gone', async function({ page, context, browser, server }) {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42278' });
  await context.route('**/*', route => route.continue());
  await page.goto(server.EMPTY_PAGE);
  await Promise.all([
    page.waitForEvent('worker'),
    attachFrame(page, 'frame1', server.CROSS_PROCESS_PREFIX + '/worker/worker.html'),
  ]);
  await assertOOPIFCount(browser, 1);
  await page.goto(server.CROSS_PROCESS_PREFIX + '/title.html');
  await context.unrouteAll();
});

it('OO-005 should handle remote -> local -> remote transitions', async function({ page, browser, server }) {
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  expect(page.frames().length).toBe(2);
  await assertOOPIFCount(browser, 1);
  expect(await page.frames()[1].evaluate(() => '' + location.href)).toBe(server.CROSS_PROCESS_PREFIX + '/grid.html');
  await Promise.all([
    page.frames()[1].waitForNavigation(),
    page.evaluate('goLocal()'),
  ]);
  expect(await page.frames()[1].evaluate(() => '' + location.href)).toBe(server.PREFIX + '/grid.html');
  await assertOOPIFCount(browser, 0);
  await Promise.all([
    page.frames()[1].waitForNavigation(),
    page.evaluate('goRemote()'),
  ]);
  expect(await page.frames()[1].evaluate(() => '' + location.href)).toBe(server.CROSS_PROCESS_PREFIX + '/grid.html');
  await assertOOPIFCount(browser, 1);
});

it.fixme('OO-006 should get the proper viewport', async ({ page, browser, server }) => {
  expect(page.viewportSize()).toEqual({ width: 1280, height: 720 });
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  expect(page.frames().length).toBe(2);
  await assertOOPIFCount(browser, 1);
  const oopif = page.frames()[1];
  expect(await oopif.evaluate(() => screen.width)).toBe(1280);
  expect(await oopif.evaluate(() => screen.height)).toBe(720);
  expect(await oopif.evaluate(() => matchMedia('(device-width: 1280px)').matches)).toBe(true);
  expect(await oopif.evaluate(() => matchMedia('(device-height: 720px)').matches)).toBe(true);
  expect(await oopif.evaluate(() => 'ontouchstart' in window)).toBe(false);
  await page.setViewportSize({ width: 123, height: 456 });
  expect(await oopif.evaluate(() => screen.width)).toBe(123);
  expect(await oopif.evaluate(() => screen.height)).toBe(456);
  expect(await oopif.evaluate(() => matchMedia('(device-width: 123px)').matches)).toBe(true);
  expect(await oopif.evaluate(() => matchMedia('(device-height: 456px)').matches)).toBe(true);
  expect(await oopif.evaluate(() => 'ontouchstart' in window)).toBe(false);
});

it('OO-007 should expose function', async ({ page, browser, server }) => {
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  expect(page.frames().length).toBe(2);
  await assertOOPIFCount(browser, 1);
  const oopif = page.frames()[1];
  await page.exposeFunction('mul', (a: number, b: number) => a * b);
  const result = await oopif.evaluate(async function() {
    return await (window as any)['mul'](9, 4);
  });
  expect(result).toBe(36);
});

it('OO-008 should emulate media', async ({ page, browser, server }) => {
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  expect(page.frames().length).toBe(2);
  await assertOOPIFCount(browser, 1);
  const oopif = page.frames()[1];
  expect(await oopif.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(false);
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await oopif.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);
});

it('OO-009 should emulate offline', async ({ page, browser, server }) => {
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  expect(page.frames().length).toBe(2);
  await assertOOPIFCount(browser, 1);
  const oopif = page.frames()[1];
  expect(await oopif.evaluate(() => navigator.onLine)).toBe(true);
  await page.context().setOffline(true);
  expect(await oopif.evaluate(() => navigator.onLine)).toBe(false);
});

it('OO-010 should support context options', async ({ browser, server, playwright }) => {
  const iPhone = playwright.devices['iPhone 6'];
  const context = await browser.newContext({ ...iPhone, timezoneId: 'America/Jamaica', locale: 'fr-CH', userAgent: 'UA' });
  const page = await context.newPage();

  const [request] = await Promise.all([
    server.waitForRequest('/grid.html'),
    page.goto(server.PREFIX + '/dynamic-oopif.html'),
  ]);
  expect(page.frames().length).toBe(2);
  await assertOOPIFCount(browser, 1);
  const oopif = page.frames()[1];

  expect(await oopif.evaluate(() => 'ontouchstart' in window)).toBe(true);
  expect(await oopif.evaluate(() => new Date(1479579154987).toString())).toBe('Sat Nov 19 2016 13:12:34 GMT-0500 (heure normale de l’Est nord-américain)');
  expect(await oopif.evaluate(() => navigator.language)).toBe('fr-CH');
  expect(await oopif.evaluate(() => navigator.userAgent)).toBe('UA');
  expect(request.headers['user-agent']).toBe('UA');

  await context.close();
});

it('OO-011 should respect route', async ({ page, browser, server }) => {
  let intercepted = false;
  await page.route('**/digits/0.png', route => {
    intercepted = true;
    void route.continue();
  });
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  expect(page.frames().length).toBe(2);
  await assertOOPIFCount(browser, 1);
  expect(intercepted).toBe(true);
});

it('OO-012 should take screenshot', async ({ page, browser, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43584' });
  await page.setViewportSize({ width: 500, height: 500 });
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  expect(page.frames().length).toBe(2);
  await assertOOPIFCount(browser, 1);
  await rafraf(page.frames()[1]);
  expect(await page.screenshot()).toMatchSnapshot('screenshot-oopif.png');
});

it('OO-013 should load oopif iframes with subresources and route', async function({ page, browser, server }) {
  await page.route('**/*', route => route.continue());
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  await assertOOPIFCount(browser, 1);
});

it('OO-014 should report main requests', async function({ page, browser, server }) {
  const requestFrames: Frame[] = [];
  page.on('request', r => requestFrames.push(r.frame()));
  const finishedFrames: Frame[] = [];
  page.on('requestfinished', r => finishedFrames.push(r.frame()));

  await page.goto(server.PREFIX + '/empty.html');
  const main = page.mainFrame();

  await main.evaluate(url => {
    const iframe = document.createElement('iframe');
    iframe.src = url;
    document.body.appendChild(iframe);
    return new Promise(f => iframe.onload = f);
  }, server.CROSS_PROCESS_PREFIX + '/empty.html');
  expect(page.frames().length).toBe(2);
  const child = main.childFrames()[0];
  await child.waitForLoadState('domcontentloaded');

  await child.evaluate(url => {
    const iframe = document.createElement('iframe');
    iframe.src = url;
    document.body.appendChild(iframe);
    return new Promise(f => iframe.onload = f);
  }, server.PREFIX + '/empty.html');
  expect(page.frames().length).toBe(3);
  const grandChild = child.childFrames()[0];
  await grandChild.waitForLoadState('domcontentloaded');

  await assertOOPIFCount(browser, 2);
  expect(requestFrames[0]).toBe(main);
  expect(finishedFrames[0]).toBe(main);
  expect(requestFrames[1]).toBe(child);
  expect(finishedFrames[1]).toBe(child);
  expect(requestFrames[2]).toBe(grandChild);
  expect(finishedFrames[2]).toBe(grandChild);
});

it('OO-015 should support exposeFunction', async function({ page, browser, server }) {
  await page.context().exposeFunction('dec', (a: number) => a - 1);
  await page.exposeFunction('inc', (a: number) => a + 1);
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  await assertOOPIFCount(browser, 1);
  expect(page.frames().length).toBe(2);
  expect(await page.frames()[0].evaluate(() => (window as any)['inc'](3))).toBe(4);
  expect(await page.frames()[1].evaluate(() => (window as any)['inc'](4))).toBe(5);
  expect(await page.frames()[0].evaluate(() => (window as any)['dec'](3))).toBe(2);
  expect(await page.frames()[1].evaluate(() => (window as any)['dec'](4))).toBe(3);
});

it('OO-016 should support addInitScript', async function({ page, browser, server }) {
  await page.context().addInitScript(() => (window as any)['bar'] = 17);
  await page.addInitScript(() => (window as any)['foo'] = 42);
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  await assertOOPIFCount(browser, 1);
  expect(page.frames().length).toBe(2);
  expect(await page.frames()[0].evaluate(() => (window as any)['foo'])).toBe(42);
  expect(await page.frames()[1].evaluate(() => (window as any)['foo'])).toBe(42);
  expect(await page.frames()[0].evaluate(() => (window as any)['bar'])).toBe(17);
  expect(await page.frames()[1].evaluate(() => (window as any)['bar'])).toBe(17);
});
// @see https://github.com/microsoft/playwright/issues/1240
it('OO-017 should click a button when it overlays oopif', async function({ page, browser, server }) {
  await page.goto(server.PREFIX + '/button-overlay-oopif.html');
  await assertOOPIFCount(browser, 1);
  await page.click('button');
  expect(await page.evaluate(() => (window as any)['BUTTON_CLICKED'])).toBe(true);
});

it('OO-018 should report google.com frame with headed', async ({ browserType, server, channel }) => {
  it.skip(channel === 'chromium-headless-shell', 'Headless Shell does not support headed mode');
  // @see https://github.com/GoogleChrome/puppeteer/issues/2548
  // https://google.com is isolated by default in Chromium embedder.
  const browser = await browserType.launch({ headless: false });
  const page = await browser.newPage();
  await page.goto(server.EMPTY_PAGE);
  await page.route('**/*', route => {
    void route.fulfill({ body: 'YO, GOOGLE.COM' });
  });
  await page.evaluate(() => {
    const frame = document.createElement('iframe');
    frame.setAttribute('src', 'https://google.com/');
    document.body.appendChild(frame);
    return new Promise(x => frame.onload = x);
  });
  await page.waitForSelector('iframe[src="https://google.com/"]');
  await assertOOPIFCount(browser, 1);
  const urls = page.frames().map(frame => frame.url());
  expect(urls).toEqual([
    server.EMPTY_PAGE,
    'https://google.com/'
  ]);
  await browser.close();
});

it('OO-019 ElementHandle.boundingBox() should work', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44876' } }, async function({ page, browser, server }) {
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  await page.$eval('iframe', iframe => {
    iframe.style.width = '520px';
    iframe.style.height = '520px';
    iframe.style.marginLeft = '42px';
    iframe.style.marginTop = '17px';
    iframe.style.border = '5px solid';
    iframe.style.padding = '7px';
  });
  await page.frames()[1].goto(page.frames()[1].url());

  await assertOOPIFCount(browser, 1);
  const handle1 = await page.frames()[1].$('.box:nth-of-type(13)');
  await expect.poll(() => handle1!.boundingBox()).toEqual({ x: 100 + 42 + 12, y: 50 + 17 + 12, width: 50, height: 50 });
  await handle1!.evaluate(element => window.addEventListener('click', event => element.textContent = `${event.clientX},${event.clientY}`));
  await handle1!.click();
  expect(await handle1!.textContent()).toBe('125,75');

  await Promise.all([
    page.frames()[1].waitForNavigation(),
    page.evaluate('goLocal()'),
  ]);
  await assertOOPIFCount(browser, 0);
  const handle2 = await page.frames()[1].$('.box:nth-of-type(13)');
  await expect.poll(() => handle2!.boundingBox()).toEqual({ x: 100 + 42 + 12, y: 50 + 17 + 12, width: 50, height: 50 });
});

it('OO-020 should click', async function({ page, browser, server }) {
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  await page.$eval('iframe', iframe => {
    iframe.style.width = '500px';
    iframe.style.height = '500px';
    iframe.style.marginLeft = '102px';
    iframe.style.marginTop = '117px';
  });
  await page.frames()[1].goto(page.frames()[1].url());

  await assertOOPIFCount(browser, 1);
  const handle1 = (await page.frames()[1].$('.box:nth-of-type(13)'))!;
  await handle1.evaluate(div => div.addEventListener('click', () => (window as any)['_clicked'] = true, false));
  await handle1.click();
  expect(await handle1.evaluate(() => (window as any)['_clicked'])).toBe(true);
});

it('OO-021 contentFrame should work', async ({ page, browser, server }) => {
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  expect(page.frames().length).toBe(2);
  await assertOOPIFCount(browser, 1);
  expect(await page.locator('iframe').contentFrame().locator('div').count()).toBe(200);
  const oopif = await page.$('iframe');
  const content = await oopif.contentFrame();
  expect(await content.locator('div').count()).toBe(200);
});

it('OO-022 should allow cdp sessions on oopifs', async function({ page, browser, server }) {
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  await assertOOPIFCount(browser, 1);
  expect(page.frames().length).toBe(2);
  expect(await page.frames()[1].evaluate(() => '' + location.href)).toBe(server.CROSS_PROCESS_PREFIX + '/grid.html');

  const parentCDP = await page.context().newCDPSession(page.frames()[0]);
  const parent = await parentCDP.send('DOM.getDocument', { pierce: true, depth: -1 });
  expect(JSON.stringify(parent)).not.toContain('./digits/1.png');

  const oopifCDP = await page.context().newCDPSession(page.frames()[1]);
  const oopif = await oopifCDP.send('DOM.getDocument', { pierce: true, depth: -1 });
  expect(JSON.stringify(oopif)).toContain('./digits/1.png');
});

it('OO-023 should emit filechooser event for iframe', async ({ page, server, browser }) => {
  // Add listener before OOPIF is created.
  const chooserPromise = page.waitForEvent('filechooser');
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  await assertOOPIFCount(browser, 1);
  expect(page.frames().length).toBe(2);
  const frame = page.frames()[1];
  await frame.setContent(`<input type=file>`);
  const [chooser] = await Promise.all([
    chooserPromise,
    frame.click('input'),
  ]);
  expect(chooser).toBeTruthy();
});

it('OO-024 should be able to click in iframe', async ({ page, server, browser }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/28023' });
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  await assertOOPIFCount(browser, 1);
  expect(page.frames().length).toBe(2);
  const frame = page.frames()[1];
  await frame.setContent(`<button onclick="console.log('clicked')">OK</button>`);
  const [message] = await Promise.all([
    page.waitForEvent('console'),
    frame.click('button'),
  ]);
  expect(message.text()).toBe('clicked');
});

it('OO-025 should not throw on exposeFunction when oopif detaches', async ({ page, browser, server }) => {
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  await assertOOPIFCount(browser, 1);
  await Promise.all([
    page.exposeFunction('myFunc', () => 2022),
    page.evaluate(() => document.querySelector('iframe')!.remove()),
  ]);
  expect(await page.evaluate(() => (window as any).myFunc())).toBe(2022);
});

it('OO-026 should intercept response body from oopif', async function({ page, browser, server }) {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/20809' });
  const [response] = await Promise.all([
    page.waitForResponse('**/grid.html'),
    page.goto(server.PREFIX + '/dynamic-oopif.html')
  ]);
  expect(await response.text()).toBeTruthy();
});

it('OO-027 should navigate a local frame to oopif with frame.goto', async ({ page, browser, server }) => {
  await page.goto(server.PREFIX + '/frames/one-frame.html');
  await assertOOPIFCount(browser, 0);
  const frame = page.frames()[1];
  expect(frame.url()).toBe(server.PREFIX + '/frames/frame.html');

  const navigations: string[] = [];
  page.on('framenavigated', f => navigations.push(f.url()));

  const response = await frame.goto(server.CROSS_PROCESS_PREFIX + '/grid.html');
  await assertOOPIFCount(browser, 1);
  expect(response!.url()).toBe(server.CROSS_PROCESS_PREFIX + '/grid.html');
  expect(response!.frame()).toBe(frame);
  expect(frame.url()).toBe(server.CROSS_PROCESS_PREFIX + '/grid.html');
  expect(await frame.evaluate(() => '' + location.href)).toBe(server.CROSS_PROCESS_PREFIX + '/grid.html');
  expect(navigations).toEqual([server.CROSS_PROCESS_PREFIX + '/grid.html']);
  expect(page.frames().length).toBe(2);
});

it('OO-028 should allow to re-connect to OOPIFs with CDP when iframes were there already', async ({ browserType, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/36095' });
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/17656' });
  it.skip(!!process.env.PWTEST_CHANNEL, 'Test default channel only');

  const cdpPort = 10123 + it.info().parallelIndex * 4;
  const hostBrowser = await browserType.launch({ channel: 'chromium', args: ['--remote-debugging-port=' + cdpPort] });
  const hostPage = await hostBrowser.newPage();
  await hostPage.goto(server.PREFIX + '/dynamic-oopif.html');

  const browser = await browserType.connectOverCDP(`http://localhost:${cdpPort}`);
  const page = browser.contexts()[0].pages()[0];
  // Oopif frames are reported asynchronously.
  while (page.frames().length < 2)
    await page.waitForEvent('frameattached');
  expect(page.frames().length).toBe(2);
  await assertOOPIFCount(browser, 1);
  expect(await page.frames()[1].evaluate(() => '' + location.href)).toBe(server.CROSS_PROCESS_PREFIX + '/grid.html');
  await browser.close();
  await hostBrowser.close();
});

it('OO-029 should report the whole frame tree when connecting over CDP to nested OOPIFs', async ({ browserType, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42955' });
  it.skip(!!process.env.PWTEST_CHANNEL, 'Test default channel only');

  // top > cross-site iframe (oopif) > same-process child iframe > sandboxed srcdoc iframe (oopif).
  server.setRoute('/nested-top.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<h1 id=top>TOP</h1><iframe src="${server.CROSS_PROCESS_PREFIX}/nested-b.html"></iframe>`);
  });
  server.setRoute('/nested-b.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<iframe src="/nested-c.html"></iframe>`);
  });
  server.setRoute('/nested-c.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<iframe sandbox="allow-scripts" srcdoc="<p>D</p>"></iframe>`);
  });

  const cdpPort = 10123 + it.info().parallelIndex * 4;
  const hostBrowser = await browserType.launch({
    channel: 'chromium',
    args: ['--remote-debugging-port=' + cdpPort, '--site-per-process', '--enable-features=IsolateSandboxedIframes'],
  });
  const hostPage = await hostBrowser.newPage();
  await hostPage.goto(server.PREFIX + '/nested-top.html');

  const browser = await browserType.connectOverCDP(`http://localhost:${cdpPort}`);
  await assertOOPIFCount(browser, 2);
  const page = browser.contexts()[0].pages()[0];
  // Oopif frames are reported asynchronously.
  while (page.frames().length < 4)
    await page.waitForEvent('frameattached');

  const expectedTree = [
    server.PREFIX + '/nested-top.html',
    '    ' + server.CROSS_PROCESS_PREFIX + '/nested-b.html',
    '        ' + server.CROSS_PROCESS_PREFIX + '/nested-c.html',
    '            about:srcdoc',
  ];
  const dumpFrames = async (frame: Frame, indent = ''): Promise<string[]> => {
    expect(await frame.evaluate(() => '' + location.href)).toBe(frame.url());
    const result = [indent + frame.url()];
    for (const child of frame.childFrames())
      result.push(...await dumpFrames(child, indent + '    '));
    return result;
  };
  expect(await dumpFrames(page.mainFrame())).toEqual(expectedTree);
  expect(page.frames().length).toBe(4);

  expect(page.url()).toBe(server.PREFIX + '/nested-top.html');
  expect(await page.evaluate(() => window.top === window)).toBe(true);
  await expect(page.locator('#top')).toHaveText('TOP');
  await expect(page.frameLocator('iframe').frameLocator('iframe').frameLocator('iframe').locator('p')).toHaveText('D');

  await browser.close();
  await hostBrowser.close();
});

it('OO-030 should detach an oopif that was removed right after it went cross-process', async ({ page, server }) => {
  it.skip(process.env.PW_CLOCK === 'frozen', 'The page waits for timers and measures real time.');
  await page.goto(server.EMPTY_PAGE);
  await page.evaluate(async url => {
    for (let delay = 0; delay < 20; delay += 0.5) {
      const iframe = document.createElement('iframe');
      iframe.src = url;
      document.body.appendChild(iframe);
      await new Promise(f => setTimeout(f, 0));
      const start = performance.now();
      while (performance.now() - start < delay) {}
      iframe.remove();
    }
  }, server.CROSS_PROCESS_PREFIX + '/grid.html');
  await expect.poll(() => page.frames().length).toBe(1);
});

it('OO-031 should preserve replacement oopif sessions during old-session cleanup', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44642' } }, async function({ page, browser, server, toImpl }) {
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  expect(page.frames().length).toBe(2);
  await assertOOPIFCount(browser, 1);
  expect(await page.frames()[1].evaluate(() => '' + location.href)).toBe(server.CROSS_PROCESS_PREFIX + '/grid.html');
  const crPage = toImpl(page).delegate;
  const oldSession = crPage._sessionForFrame(toImpl(page.frames()[1]));
  const dispose = oldSession.dispose.bind(oldSession);
  let disposeRequested = false;
  // Hold old-session cleanup until a replacement owns the same target.
  oldSession.dispose = () => disposeRequested = true;
  await Promise.all([
    page.frames()[1].waitForNavigation(),
    page.evaluate('goLocal()'),
  ]);
  await expect.poll(() => disposeRequested).toBe(true);
  oldSession.dispose = dispose;
  expect(await page.frames()[1].evaluate(() => '' + location.href)).toBe(server.PREFIX + '/grid.html');
  await assertOOPIFCount(browser, 0);
  await Promise.all([
    page.frames()[1].waitForNavigation(),
    page.evaluate('goRemote()'),
  ]);
  expect(await page.frames()[1].evaluate(() => '' + location.href)).toBe(server.CROSS_PROCESS_PREFIX + '/grid.html');
  await assertOOPIFCount(browser, 1);
  const replacement = crPage._sessions.get(oldSession._targetId);
  expect(replacement).toBeTruthy();
  expect(replacement).not.toBe(oldSession);
  dispose();
  expect(crPage._sessions.get(oldSession._targetId)).toBe(replacement);
  await page.frames()[1].evaluate(() => location.hash = 'after-swap');
  await expect.poll(() => page.frames()[1].url()).toBe(server.CROSS_PROCESS_PREFIX + '/grid.html#after-swap');
});

it('OO-032 should handle local -> remote -> local transition before the oopif session gets its frame tree', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44932' } }, async ({ page, browser, server, toImpl }) => {
  await page.goto(server.PREFIX + '/frames/one-frame.html');
  const frame = page.frames()[1];
  // The oopif session does not get its frame tree, as with an oopif process that is slow to start.
  const client = toImpl(page).delegate._mainFrameSession._client;
  const createChildSession = client.createChildSession.bind(client);
  client.createChildSession = (sessionId: string) => {
    const session = createChildSession(sessionId);
    const send = session.send.bind(session);
    session.send = (method: string, params: any) => method === 'Page.getFrameTree' ? new Promise(() => {}) : send(method, params);
    return session;
  };
  await navigateIframe(page, server.CROSS_PROCESS_PREFIX + '/grid.html');
  await assertOOPIFCount(browser, 1);
  await navigateIframe(page, server.PREFIX + '/grid.html');
  await assertOOPIFCount(browser, 0);
  expect(page.frames()[1]).toBe(frame);
  expect(await frame.evaluate(() => '' + location.href)).toBe(server.PREFIX + '/grid.html');
});

it('OO-033 should detach a frame that was removed right after remote -> local transition', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44932' } }, async ({ page, browser, server, toImpl }) => {
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  await assertOOPIFCount(browser, 1);
  expect(page.frames().length).toBe(2);
  const releaseRoundtrip = holdOopifDetachRoundtrip(toImpl(page));
  await navigateIframe(page, server.PREFIX + '/grid.html');
  await page.evaluate(() => document.querySelector('iframe')!.remove());
  releaseRoundtrip();
  await expect.poll(() => page.frames().length).toBe(1);
});

it('OO-034 should navigate a frame right after remote -> local transition', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44932' } }, async ({ page, browser, server, toImpl }) => {
  await page.goto(server.PREFIX + '/dynamic-oopif.html');
  await assertOOPIFCount(browser, 1);
  const frame = page.frames()[1];
  holdOopifDetachRoundtrip(toImpl(page));
  await navigateIframe(page, server.PREFIX + '/grid.html');
  await frame.goto(server.EMPTY_PAGE);
  expect(await frame.evaluate(() => '' + location.href)).toBe(server.EMPTY_PAGE);
});

async function navigateIframe(page: Page, url: string) {
  await page.evaluate(url => new Promise<void>(f => {
    const iframe = document.querySelector('iframe')!;
    iframe.onload = () => f();
    iframe.src = url;
  }), url);
}

// When an oopif session detaches, the parent session makes a roundtrip to find out
// whether the frame went back to the parent's process, and only then disposes the oopif session.
// This holds the response of the roundtrip until the returned function is called.
function holdOopifDetachRoundtrip(pageImpl: any) {
  const client = pageImpl.delegate._mainFrameSession._client;
  const send = client.send.bind(client);
  let release = () => {};
  const released = new Promise<void>(f => release = f);
  client.send = (method: string, params: any) => {
    const response = send(method, params);
    return method === 'Page.enable' ? released.then(() => response) : response;
  };
  return release;
}

async function assertOOPIFCount(browser: Browser, count: number) {
  if (browser.browserType().name() !== 'chromium')
    return;
  expect(await countOOPIFs(browser)).toBe(count);
}

async function countOOPIFs(browser: Browser) {
  const browserSession = await browser.newBrowserCDPSession();
  const oopifs = [];
  browserSession.on('Target.targetCreated', async ({ targetInfo }) => {
    if (targetInfo.type === 'iframe')
      oopifs.push(targetInfo);
  });
  await browserSession.send('Target.setDiscoverTargets', { discover: true });
  await browserSession.detach();
  return oopifs.length;
}
