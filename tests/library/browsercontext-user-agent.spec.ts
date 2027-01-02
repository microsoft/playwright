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

import { browserTest as it, expect } from '../config/browserTest';
import { attachFrame } from '../config/utils';
import { chromiumVersionLessThan } from '../config/utils';

it('UA-001 should work', async ({ browser, server }) => {
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    expect(await page.evaluate(() => navigator.userAgent)).toContain('Mozilla');
    await context.close();
  }
  {
    const context = await browser.newContext({ userAgent: 'foobar' });
    const page = await context.newPage();
    const [request] = await Promise.all([
      server.waitForRequest('/empty.html'),
      page.goto(server.EMPTY_PAGE),
    ]);
    expect(request.headers['user-agent']).toBe('foobar');
    await context.close();
  }
});

it('UA-007 should preserve custom user agent in route.fetch', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43597' },
}, async ({ contextFactory, server }) => {
  const context = await contextFactory({ userAgent: 'my-custom-user-agent' });
  const page = await context.newPage();
  await page.route('**/empty.html', async route => {
    await route.fulfill({ response: await route.fetch() });
  });
  const [request, serverRequest] = await Promise.all([
    page.waitForRequest(server.EMPTY_PAGE),
    server.waitForRequest('/empty.html'),
    page.goto(server.EMPTY_PAGE),
  ]);
  expect.soft(request.headers()['user-agent']).toBe('my-custom-user-agent');
  expect(serverRequest.headers['user-agent']).toBe('my-custom-user-agent');
});

it('UA-008 should change user agent for existing and new pages', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1915' },
}, async ({ contextFactory, browser, server }) => {
  const context = await contextFactory({ userAgent: 'original-user-agent' });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  const defaultUserAgent = browser.userAgent();
  await context.setUserAgent('updated-user-agent');
  expect(await page.evaluate(() => navigator.userAgent)).toBe('updated-user-agent');

  const newPage = await context.newPage();
  for (const p of [page, newPage]) {
    const [request] = await Promise.all([
      server.waitForRequest('/empty.html'),
      p.goto(server.EMPTY_PAGE),
    ]);
    expect(request.headers['user-agent']).toBe('updated-user-agent');
    expect(await p.evaluate(() => navigator.userAgent)).toBe('updated-user-agent');
  }
  const [request] = await Promise.all([
    server.waitForRequest('/empty.html'),
    context.request.get(server.EMPTY_PAGE),
  ]);
  expect(request.headers['user-agent']).toBe('updated-user-agent');
  expect(browser.userAgent()).toBe(defaultUserAgent);
});

it('UA-002 should work for subframes', async ({ browser, server }) => {
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    expect(await page.evaluate(() => navigator.userAgent)).toContain('Mozilla');
    await context.close();
  }
  {
    const context = await browser.newContext({ userAgent: 'foobar' });
    const page = await context.newPage();
    const [request] = await Promise.all([
      server.waitForRequest('/empty.html'),
      attachFrame(page, 'frame1', server.EMPTY_PAGE),
    ]);
    expect(request.headers['user-agent']).toBe('foobar');
    await context.close();
  }
});

it('UA-003 should emulate device user-agent', async ({ browser, server, playwright }) => {
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(server.PREFIX + '/mobile.html');
    expect(await page.evaluate(() => navigator.userAgent)).not.toContain('iPhone');
    await context.close();
  }
  {
    const context = await browser.newContext({ userAgent: playwright.devices['iPhone 6'].userAgent });
    const page = await context.newPage();
    await page.goto(server.PREFIX + '/mobile.html');
    expect(await page.evaluate(() => navigator.userAgent)).toContain('iPhone');
    await context.close();
  }
});

it('UA-004 should make a copy of default options', async ({ browser, server }) => {
  const options = { userAgent: 'foobar' };
  const context = await browser.newContext(options);
  options.userAgent = 'wrong';
  const page = await context.newPage();
  const [request] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.goto(server.EMPTY_PAGE),
  ]);
  expect(request.headers['user-agent']).toBe('foobar');
  await context.close();
});

it('UA-005 custom user agent for download', async ({ server, contextFactory, browserVersion, browserName }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/22843' });
  it.skip(browserName === 'chromium' && chromiumVersionLessThan(browserVersion, '116.0.0.0'), 'https://chromium-review.googlesource.com/c/chromium/src/+/4554578');

  server.setRoute('/download', (req, res) => {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment');
    res.end(`Hello world`);
  });

  const context = await contextFactory({ userAgent: 'MyCustomUA' });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  await page.setContent(`<a id="download" download="name" href="/download">Download</a>`);
  const serverRequest = server.waitForRequest('/download');
  page.click('#download').catch(e => {});
  const req = await serverRequest;
  expect(req.headers['user-agent']).toBe('MyCustomUA');
});

it('UA-006 should work for navigator.userAgentData and sec-ch-ua headers', async ({ playwright, browserName, browser, server }) => {
  it.skip(browserName !== 'chromium', 'This API is Chromium-only');

  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const [request] = await Promise.all([
      server.waitForRequest('/empty.html'),
      page.goto(server.EMPTY_PAGE),
    ]);
    expect.soft(request.headers['sec-ch-ua']).toContain(`"Chromium"`);
    expect.soft(request.headers['sec-ch-ua-mobile']).toBe(`?0`);
    expect.soft(request.headers['sec-ch-ua-platform']).toBeTruthy();
    expect.soft(await page.evaluate(() => (window.navigator as any).userAgentData.toJSON())).toEqual(
        expect.objectContaining({ mobile: false })
    );
    await context.close();
  }

  {
    const context = await browser.newContext(playwright.devices['Pixel 7']);
    const page = await context.newPage();
    const [request] = await Promise.all([
      server.waitForRequest('/empty.html'),
      page.goto(server.EMPTY_PAGE),
    ]);
    expect.soft(request.headers['sec-ch-ua']).toContain(`"Chromium"`);
    expect.soft(request.headers['sec-ch-ua-mobile']).toBe(`?1`);
    expect.soft(request.headers['sec-ch-ua-platform']).toBe(`"Android"`);
    expect.soft(await page.evaluate(() => (window.navigator as any).userAgentData.toJSON())).toEqual(
        expect.objectContaining({ mobile: true, platform: 'Android' })
    );
    await context.close();
  }
});

it('UA-009 should preserve userAgentData in dedicated workers', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45280' },
}, async ({ browser, browserName, browserMajorVersion, server }) => {
  it.skip(browserName !== 'chromium', 'This API is Chromium-only');

  const userAgent = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browserMajorVersion}.0.0.0 Safari/537.36`;
  const readHighEntropy = () => (navigator as any).userAgentData.getHighEntropyValues(['bitness', 'fullVersionList']).then(
      ({ brands, fullVersionList, bitness }: any) => ({ brands, fullVersionList, bitness })
  );

  for (const options of [{ userAgent }, { userAgent, locale: 'fr-FR' }]) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    await page.goto(server.EMPTY_PAGE);

    const pageData = await page.evaluate(readHighEntropy);
    expect(pageData.brands.length).toBeGreaterThan(0);
    expect(pageData.fullVersionList.length).toBeGreaterThan(0);
    expect(pageData.bitness).toBeTruthy();

    const [worker, request] = await Promise.all([
      page.waitForEvent('worker'),
      server.waitForRequest('/empty.html'),
      page.evaluate(url => {
        const script = `fetch(${JSON.stringify(url)});`;
        (window as any).__w = new Worker(URL.createObjectURL(new Blob([script], { type: 'application/javascript' })));
      }, server.EMPTY_PAGE),
    ]);

    const workerData = await worker.evaluate(readHighEntropy);
    expect(workerData).toEqual(pageData);
    expect(await worker.evaluate(() => navigator.userAgent)).toBe(userAgent);
    expect(request.headers['user-agent']).toBe(userAgent);
    if (options.locale) {
      expect(await worker.evaluate(() => navigator.languages)).toEqual(['fr-FR']);
      expect(request.headers['accept-language']).toContain('fr-FR');
    }
    await context.close();
  }
});
