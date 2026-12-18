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

import { kTargetClosedErrorMessage } from '../config/errors';
import { browserTest as it, expect } from '../config/browserTest';
import { attachFrame, verifyViewport } from '../config/utils';
import type { Page } from '@playwright/test';

it('BC-001 should create new context @smoke', async function({ browser }) {
  expect(browser.contexts().length).toBe(0);
  const context = await browser.newContext();
  expect(browser.contexts()).toEqual([context]);
  expect(browser).toBe(context.browser());
  const context2 = await browser.newContext();
  expect(browser.contexts()).toEqual([context, context2]);
  await context.close();
  expect(browser.contexts()).toEqual([context2]);
  expect(browser).toBe(context.browser());
  await context2.close();
});

it('BC-002 should be able to click across browser contexts', async function({ browser }) {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/29096' });
  expect(browser.contexts().length).toBe(0);

  const createPage = async () => {
    const page = await browser.newPage();
    await page.setContent(`<button>Click me</button>`);
    await page.locator('button').evaluate(button => {
      window['clicks'] = 0;
      button.addEventListener('click', () => ++window['clicks'], false);
    });
    return page;
  };

  const clickInPage = async (page, count) => {
    for (let i = 0; i < count; ++i)
      await page.locator('button').click();
  };

  const getClicks = async page => page.evaluate(() => window['clicks']);

  const page1 = await createPage();
  const page2 = await createPage();

  const CLICK_COUNT = 20;
  await Promise.all([
    clickInPage(page1, CLICK_COUNT),
    clickInPage(page2, CLICK_COUNT),
  ]);
  expect(await getClicks(page1)).toBe(CLICK_COUNT);
  expect(await getClicks(page2)).toBe(CLICK_COUNT);

  await page1.close();
  await page2.close();
});

it('BC-084 should locate only visible elements when configured', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43855' },
}, async ({ page, contextFactory }) => {
  const content = `
    <section hidden><button data-testid="save">Save</button></section>
    <section style="display: contents">
      <button data-testid="save" onclick="this.textContent = 'Saved'">Save<span hidden>marker</span></button>
    </section>
    <iframe srcdoc="<button hidden>Save</button><button>Save</button>"></iframe>
  `;
  await page.setContent(content);
  await expect(page.getByTestId('save')).toHaveCount(2);
  await expect(page.getByTestId('save').click()).rejects.toThrow('strict mode violation');

  const context = await contextFactory({ locateOnlyVisible: true });
  const visiblePage = await context.newPage();
  await visiblePage.setContent(content);
  const save = visiblePage.getByTestId('save');
  await expect(save).toHaveCount(1);
  expect(await save.count()).toBe(1);
  expect(await save.allTextContents()).toEqual(['Savemarker']);
  const [onlySave] = await save.all();
  await expect(onlySave).toHaveText('Savemarker');
  await expect(save.first()).toHaveText('Savemarker');
  await expect(save.last()).toHaveText('Savemarker');
  await expect(save.visible().first()).toHaveCount(1);
  await expect(visiblePage.locator('section').first().getByTestId('save')).toHaveCount(1);
  await expect(visiblePage.locator('body').filter({ has: save.first().getByText('marker') })).toHaveCount(1);
  await expect(visiblePage.locator('button >> nth=0')).toHaveText('Savemarker');
  await expect(visiblePage.locator('section').getByTestId('save')).toHaveCount(1);
  await expect(visiblePage.locator('section').locator(save)).toHaveCount(1);
  await expect(save.filter({ has: visiblePage.getByText('marker') })).toHaveCount(1);
  await expect(save.and(visiblePage.locator('button')).or(visiblePage.locator('missing'))).toHaveCount(1);
  await expect(save.describe('save button')).toHaveText('Savemarker');
  await save.click();
  await expect(save).toHaveText('Saved');
  await expect(visiblePage.frameLocator('iframe').getByText('Save')).toHaveCount(1);
  await expect(visiblePage.frameLocator('iframe').first().getByText('Save').first()).toHaveCount(1);
  await expect(visiblePage.locator('iframe').contentFrame().locator(visiblePage.getByText('Save'))).toHaveCount(1);
  await expect(visiblePage.locator('section[hidden]')).toBeHidden();
  await visiblePage.locator('section[hidden]').waitFor({ state: 'hidden' });
  expect(await visiblePage.$$('button')).toHaveLength(2);
  await expect(save.filter({ visible: false })).toHaveCount(1);
  await expect(save.filter({ visible: false }).first()).toHaveCount(1);
  await expect(save.filter({ visible: false }).describe('hidden save').first()).toHaveCount(1);

  await visiblePage.setContent('<input type="file" hidden>');
  const fileInput = visiblePage.locator('input').filter({ visible: false });
  await fileInput.setInputFiles({ name: 'file.txt', mimeType: 'text/plain', buffer: Buffer.from('contents') });
  expect(await fileInput.evaluate(input => (input as HTMLInputElement).files[0].name)).toBe('file.txt');
});

it('BC-003 should be able to hover across browser contexts in parallel', async function({ browser, browserName, headless }) {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/40562' });
  it.fixme(browserName === 'firefox' && !headless, 'Hover is flaky in headed Firefox');

  const html = `
    <style>
      [role="tooltip"] { display: none; }
      [role="tooltip"].visible { display: block; }
    </style>
    <button>Hover me</button>
    <div role="tooltip">Tooltip content</div>
    <script>
      const button = document.querySelector('button');
      const tooltip = document.querySelector('[role="tooltip"]');
      button.addEventListener('pointerenter', () => tooltip.classList.add('visible'));
      button.addEventListener('pointerleave', () => tooltip.classList.remove('visible'));
    </script>
  `;

  const pages: Page[] = await Promise.all([1, 2, 3, 4, 5].map(async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.setContent(html);
    return page;
  }));

  await Promise.all(pages.map(async (page, index) => {
    await page.getByRole('button', { name: 'Hover me' }).hover();
    await expect.soft(page.getByRole('tooltip'), `Tooltip for page ${index + 1} should be visible`).toBeVisible();
  }));

  await Promise.all(pages.map(page => page.context().close()));
});

it('BC-004 window.open should use parent tab context', async function({ browser, server }) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(url => window.open(url), server.EMPTY_PAGE)
  ]);
  expect(popup.context()).toBe(context);
  await context.close();
});

it('BC-005 should isolate localStorage and cookies @smoke', async function({ browser, server }) {
  // Create two incognito contexts.
  const context1 = await browser.newContext();
  const context2 = await browser.newContext();
  expect(context1.pages().length).toBe(0);
  expect(context2.pages().length).toBe(0);

  // Create a page in first incognito context.
  const page1 = await context1.newPage();
  await page1.goto(server.EMPTY_PAGE);
  await page1.evaluate(() => {
    localStorage.setItem('name', 'page1');
    document.cookie = 'name=page1';
  });

  expect(context1.pages().length).toBe(1);
  expect(context2.pages().length).toBe(0);

  // Create a page in second incognito context.
  const page2 = await context2.newPage();
  await page2.goto(server.EMPTY_PAGE);
  await page2.evaluate(() => {
    localStorage.setItem('name', 'page2');
    document.cookie = 'name=page2';
  });

  expect(context1.pages().length).toBe(1);
  expect(context2.pages().length).toBe(1);
  expect(context1.pages()[0]).toBe(page1);
  expect(context2.pages()[0]).toBe(page2);

  // Make sure pages don't share localstorage or cookies.
  expect(await page1.evaluate(() => localStorage.getItem('name'))).toBe('page1');
  expect(await page1.evaluate(() => document.cookie)).toBe('name=page1');
  expect(await page2.evaluate(() => localStorage.getItem('name'))).toBe('page2');
  expect(await page2.evaluate(() => document.cookie)).toBe('name=page2');

  // Cleanup contexts.
  await Promise.all([
    context1.close(),
    context2.close()
  ]);
  expect(browser.contexts().length).toBe(0);
});

it('BC-006 should propagate default viewport to the page', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 456, height: 789 } });
  const page = await context.newPage();
  await verifyViewport(page, 456, 789);
  await context.close();
});

it('BC-085 should not let form history in another context consume key events', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44886' },
}, async ({ contextFactory, server }) => {
  server.setRoute('/form.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`
      <form onsubmit="event.preventDefault()">
        <label>Username <input name="username"></label>
        <button>Sign in</button>
      </form>
      <script>
        window.keys = [];
        document.addEventListener('keydown', event => window.keys.push(event.key), true);
      </script>
    `);
  });
  const firstContext = await contextFactory();
  const firstPage = await firstContext.newPage();
  await firstPage.goto(server.PREFIX + '/form.html');
  await firstPage.getByLabel('Username').fill('jdoe.smith');
  await firstPage.getByRole('button', { name: 'Sign in' }).click();
  // Form history is saved asynchronously by the browser.
  await firstPage.waitForTimeout(1000);

  const secondContext = await contextFactory();
  const secondPage = await secondContext.newPage();
  await secondPage.goto(server.PREFIX + '/form.html');
  await secondPage.getByLabel('Username').fill('jdoe');
  // Allow any native autocomplete popup to open before pressing Escape.
  await secondPage.waitForTimeout(500);
  await secondPage.keyboard.press('Escape');
  expect(await secondPage.evaluate(() => window['keys'])).toEqual(['Escape']);
});

it('BC-007 should make a copy of default viewport', async ({ browser }) => {
  const viewport = { width: 456, height: 789 };
  const context = await browser.newContext({ viewport });
  viewport.width = 567;
  const page = await context.newPage();
  await verifyViewport(page, 456, 789);
  await context.close();
});

it('BC-008 should respect deviceScaleFactor', async ({ browser }) => {
  const context = await browser.newContext({ deviceScaleFactor: 3 });
  const page = await context.newPage();
  expect(await page.evaluate('window.devicePixelRatio')).toBe(3);
  await context.close();
});

it('BC-009 should not allow deviceScaleFactor with null viewport', async ({ browser }) => {
  const error = await browser.newContext({ viewport: null, deviceScaleFactor: 1 }).catch(e => e);
  expect(error.message).toContain('"deviceScaleFactor" option is not supported with null "viewport"');
});

it('BC-010 should not allow isMobile with null viewport', async ({ browser }) => {
  const error = await browser.newContext({ viewport: null, isMobile: true }).catch(e => e);
  expect(error.message).toContain('"isMobile" option is not supported with null "viewport"');
});

it('BC-011 close() should work for empty context', async ({ browser }) => {
  const context = await browser.newContext();
  await context.close();
});

it('BC-012 close() should abort waitForEvent', async ({ browser }) => {
  const context = await browser.newContext();
  const promise = context.waitForEvent('page').catch(e => e);
  await context.close();
  const error = await promise;
  expect(error.message).toContain(kTargetClosedErrorMessage);
});

it('BC-013 close() should be callable twice', async ({ browser }) => {
  const context = await browser.newContext();
  await context.close();
  await context.close();
});

it('BC-014 should pass self to close event', async ({ browser }) => {
  const newContext = await browser.newContext();
  const [closedContext] = await Promise.all([
    newContext.waitForEvent('close'),
    newContext.close()
  ]);
  expect(closedContext).toBe(newContext);
});

it('BC-015 should not report frameless pages on error', async ({ browser, server }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  server.setRoute('/empty.html', (req, res) => {
    res.end(`<a href="${server.EMPTY_PAGE}" target="_blank">Click me</a>`);
  });
  let popup: Page | undefined;
  context.on('page', p => popup = p);
  await page.goto(server.EMPTY_PAGE);
  await page.click('"Click me"');
  await context.close();
  if (popup) {
    // This races on Firefox :/
    expect(popup.isClosed()).toBeTruthy();
    expect(popup.mainFrame()).toBeTruthy();
  }
});

it('BC-016 should return all of the pages', async ({ browser, server }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const second = await context.newPage();
  const allPages = context.pages();
  expect(allPages.length).toBe(2);
  expect(allPages).toContain(page);
  expect(allPages).toContain(second);
  await context.close();
});

it('BC-017 should close all belonging pages once closing context', async function({ browser }) {
  const context = await browser.newContext();
  await context.newPage();
  expect(context.pages().length).toBe(1);

  await context.close();
  expect(context.pages().length).toBe(0);
});

it('BC-018 should disable javascript', async ({ browser, browserName }) => {
  {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto('data:text/html, <script>var something = "forbidden"</script>');
    let error = null;
    await page.evaluate('something').catch(e => error = e);
    if (browserName === 'webkit')
      expect(error!.message).toContain('Can\'t find variable: something');
    else
      expect(error!.message).toContain('something is not defined');
    await context.close();
  }

  {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto('data:text/html, <script>var something = "forbidden"</script>');
    expect(await page.evaluate('something')).toBe('forbidden');
    await context.close();
  }
});

it('BC-019 should be able to navigate after disabling javascript', async ({ browser, server }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  await context.close();
});

it('BC-020 should not hang on promises after disabling javascript', async ({ browserName, contextFactory, isBidi }) => {
  it.fixme(browserName === 'firefox' && !isBidi);
  const context = await contextFactory({ javaScriptEnabled: false });
  const page = await context.newPage();
  expect(await page.evaluate(() => 1)).toBe(1);
  expect(await page.evaluate(async () => 2)).toBe(2);
});

it('BC-021 setContent should work after disabling javascript', async ({ contextFactory }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/18235' });
  const context = await contextFactory({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.setContent('<h1>Hello</h1>');
  await expect(page.locator('h1')).toHaveText('Hello');
});

it('BC-022 should retry click after disabling javascript', async ({ contextFactory }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42977' });
  const context = await contextFactory({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.setContent(`
    <details><summary>Continue</summary>Details</details>
    <div id="cover" style="position: fixed; inset: 0;"></div>
  `);
  let clicked = false;
  const clickPromise = page.locator('summary').click().then(() => clicked = true);
  // Give it enough time to go through a few retries while the button is covered.
  await page.waitForTimeout(2000);
  expect(clicked).toBe(false);
  await page.locator('#cover').evaluate(e => e.remove());
  await clickPromise;
  await expect(page.locator('details')).toHaveAttribute('open', '');
});

it('BC-023 should work with offline option', async ({ browser, server, browserName }) => {
  const context = await browser.newContext({ offline: true });
  const page = await context.newPage();
  let error = null;
  if (browserName === 'firefox') {
    // Firefox navigates to an error page, and this navigation might conflict with the
    // next navigation we do in test.
    // So we need to wait for the navigation explicitly.
    await Promise.all([
      page.goto(server.EMPTY_PAGE).catch(e => error = e),
      page.waitForEvent('framenavigated'),
    ]);
  } else {
    await page.goto(server.EMPTY_PAGE).catch(e => error = e);
  }
  expect(error).toBeTruthy();
  await context.setOffline(false);
  const response = await page.goto(server.EMPTY_PAGE);
  expect(response!.status()).toBe(200);
  await context.close();
});

it('BC-024 fetch with keepalive should throw when offline', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/35701' },
}, async ({ contextFactory, server }) => {
  const context = await contextFactory();
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);

  const url = server.PREFIX + '/fetch';
  server.setRoute('/fetch', (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify('hello'));
  });

  const okResponse = await page.evaluate(url => fetch(url, { cache: 'no-store', keepalive: true }).then(response => response.json()), url);
  expect(okResponse).toEqual('hello');

  await context.setOffline(true);
  const offlineResponse = await page.evaluate(async url => {
    try {
      const response = await fetch(url, { cache: 'no-store', keepalive: true });
      return await response.json();
    } catch {
      return 'error';
    }
  }, url);
  expect(offlineResponse).toEqual('error');
});

it('BC-025 should emulate navigator.onLine', async ({ browser, server }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  expect(await page.evaluate(() => window.navigator.onLine)).toBe(true);
  await context.setOffline(true);
  expect(await page.evaluate(() => window.navigator.onLine)).toBe(false);
  await context.setOffline(false);
  expect(await page.evaluate(() => window.navigator.onLine)).toBe(true);
  await context.close();
});

it('BC-026 should emulate navigator.onLine across navigations', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42174' },
    { type: 'issue', description: 'https://issues.chromium.org/issues/544795254' },
  ],
}, async ({ browser, server, browserName, browserMajorVersion }) => {
  it.skip(browserName === 'chromium' && browserMajorVersion < 155, 'does not survive cross-process navgiation');

  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  expect(await page.evaluate(() => window.navigator.onLine)).toBe(true);
  await context.setOffline(true);
  expect(await page.evaluate(() => window.navigator.onLine)).toBe(false);

  await page.goto('about:blank');
  expect(await page.evaluate(() => window.navigator.onLine)).toBe(false);
  await page.goto('data:text/html,<title>offline</title>');
  expect(await page.evaluate(() => window.navigator.onLine)).toBe(false);

  if (browserName === 'chromium') {
    // Try a cross-process navigation in Chromium, which allows routing while offline.
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
    await page.goto(server.CROSS_PROCESS_PREFIX + '/empty.html');
    expect(await page.evaluate(() => window.navigator.onLine)).toBe(false);
  }

  await context.setOffline(false);
  expect(await page.evaluate(() => window.navigator.onLine)).toBe(true);
  await context.close();
});

it('BC-027 should emulate offline event', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/37295' } }, async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const events = await page.evaluateHandle(() => {
    const events = [];
    window.addEventListener('offline', () => events.push('offline'));
    window.addEventListener('online', () => events.push('online'));
    return events;
  });
  await context.setOffline(true);
  await expect.poll(() => events.jsonValue()).toEqual(['offline']);
  await context.setOffline(false);
  await expect.poll(() => events.jsonValue()).toEqual(['offline', 'online']);
  await context.close();
});

it('BC-028 should emulate media in popup', async ({ browser, server }) => {
  {
    const context = await browser.newContext({ colorScheme: 'dark' });
    const page = await context.newPage();
    await page.goto(server.EMPTY_PAGE);
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      page.evaluate(url => { window.open(url); }, server.EMPTY_PAGE),
    ]);
    expect(await popup.evaluate(() => matchMedia('(prefers-color-scheme: light)').matches)).toBe(false);
    expect(await popup.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);
    await context.close();
  }
  {
    const page = await browser.newPage({ colorScheme: 'light' });
    await page.goto(server.EMPTY_PAGE);
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      page.evaluate(url => { window.open(url); }, server.EMPTY_PAGE),
    ]);
    expect(await popup.evaluate(() => matchMedia('(prefers-color-scheme: light)').matches)).toBe(true);
    expect(await popup.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(false);
    await page.close();
  }
});

it('BC-029 should emulate media in cross-process iframe', async ({ browser, server }) => {
  const page = await browser.newPage({ colorScheme: 'dark' });
  await page.goto(server.EMPTY_PAGE);
  await attachFrame(page, 'frame1', server.CROSS_PROCESS_PREFIX + '/empty.html');
  const frame = page.frames()[1];
  expect(await frame.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);
  await page.close();
});

it('BC-030 default user agent', async ({ launchPersistent, browser, page, mode }) => {
  it.skip(mode !== 'default');
  const { userAgent } = await (browser as any)._channel.defaultUserAgentForTest();
  expect(await page.evaluate(() => navigator.userAgent)).toBe(userAgent);
});

it('BC-031 should create two pages in parallel in various contexts', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/34586' }
}, async ({ browser }) => {
  const context1 = await browser.newContext();
  const context2 = await browser.newContext();
  await Promise.all([
    context1.newPage(),
    context1.newPage(),
    context2.newPage(),
    context2.newPage(),
  ]);
  await context1.close();
  await context2.close();
  const context3 = await browser.newContext();
  await Promise.all([
    context3.newPage(),
    context3.newPage(),
  ]);
  await context3.close();
});
