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

import url from 'url';
import { test as it, expect } from './pageTest';
import type { Page, Request, Response } from '@playwright/test';
import { expectedSSLError } from '../config/utils';

it('NA-001 should work @smoke', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  expect(page.url()).toBe(server.EMPTY_PAGE);
});

it('NA-002 should work with file URL', async ({ page, asset, isAndroid, mode, channel }) => {
  it.skip(isAndroid, 'No files on Android');
  it.skip(channel === 'webkit-wsl', 'separate filesystem on wsl');

  const fileurl = url.pathToFileURL(asset('empty.html')).href;
  await page.goto(fileurl);
  expect(page.url().toLowerCase()).toBe(fileurl.toLowerCase());
  expect(page.frames().length).toBe(1);
});

it('NA-003 should navigate from file URL to about:blank', async ({ page, asset, isAndroid, channel }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42050' });
  it.skip(isAndroid, 'No files on Android');
  it.skip(channel === 'webkit-wsl', 'separate filesystem on wsl');

  await page.goto(url.pathToFileURL(asset('empty.html')).href);
  await page.goto('about:blank');
});

it('NA-004 should work with file URL with subframes', async ({ page, asset, isAndroid, mode, channel }) => {
  it.skip(isAndroid, 'No files on Android');
  it.skip(channel === 'webkit-wsl', 'separate filesystem on wsl');

  const fileurl = url.pathToFileURL(asset('frames/two-frames.html')).href;
  await page.goto(fileurl);
  expect(page.url().toLowerCase()).toBe(fileurl.toLowerCase());
  expect(page.frames().length).toBe(3);
});

it('NA-005 should use http for no protocol', async ({ page, server, isAndroid }) => {
  it.skip(isAndroid);

  await page.goto(server.EMPTY_PAGE.substring('http://'.length));
  expect(page.url()).toBe(server.EMPTY_PAGE);
});

it('NA-006 should work cross-process', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  expect(page.url()).toBe(server.EMPTY_PAGE);

  const url = server.CROSS_PROCESS_PREFIX + '/empty.html';
  let requestFrame;
  page.on('request', r => {
    if (r.url() === url)
      requestFrame = r.frame();
  });
  const response = await page.goto(url);
  expect(page.url()).toBe(url);
  expect(response.frame()).toBe(page.mainFrame());
  expect(requestFrame).toBe(page.mainFrame());
  expect(response.url()).toBe(url);
});

it('NA-007 should work with cross-process that fails before committing', async ({ page, server }) => {
  server.setRoute('/empty.html', (req, res) => {
    req.socket.destroy();
  });
  const response1 = await page.goto(server.CROSS_PROCESS_PREFIX + '/title.html');
  await response1.finished();
  const error = await page.goto(server.EMPTY_PAGE).catch(e => e);
  expect(error instanceof Error).toBeTruthy();
});

it('NA-098 should work with redirect chain through visited sites', async ({ page, server, channel, isAndroid }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43067' });
  it.skip(!!process.env.INSIDE_DOCKER, 'docker does not support IPv6 by default');
  it.skip(channel === 'webkit-wsl', 'WebKit on WSL does not support IPv6: https://github.com/microsoft/WSL/issues/10803');
  it.skip(isAndroid, '[::1] is the Android device, not the machine of the test server');

  const thirdSite = `http://[::1]:${server.PORT}`;
  server.setRedirect('/redirect1', server.CROSS_PROCESS_PREFIX + '/redirect2');
  server.setRedirect('/redirect2', server.EMPTY_PAGE);
  // WebKit reuses the processes of the previously visited sites for the redirects.
  for (const site of [server.PREFIX, server.CROSS_PROCESS_PREFIX, thirdSite])
    await (await page.goto(site + '/empty.html')).finished();

  const response = await page.goto(thirdSite + '/redirect1');
  expect(response.status()).toBe(200);
  expect(page.url()).toBe(server.EMPTY_PAGE);
});

it('NA-099 should fail request of a canceled cross-process navigation', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43067' });
  server.setRoute('/hang.html', () => {});
  await page.goto(server.EMPTY_PAGE);
  const requestFailedPromise = page.waitForEvent('requestfailed');
  const error = page.goto(server.CROSS_PROCESS_PREFIX + '/hang.html').catch(e => e);
  await server.waitForRequest('/hang.html');
  await page.goto(server.PREFIX + '/title.html');
  expect((await requestFailedPromise).url()).toBe(server.CROSS_PROCESS_PREFIX + '/hang.html');
  expect(await error).toBeInstanceOf(Error);
});

async function expectRedirectChain(page: Page, navigate: () => Promise<Response>, urls: string[]) {
  const finished: string[] = [];
  const failed: string[] = [];
  page.on('requestfinished', request => finished.push(request.url()));
  page.on('requestfailed', request => failed.push(request.url()));
  const response = await navigate();
  const chain: Request[] = [];
  for (let request = response.request(); request; request = request.redirectedFrom())
    chain.unshift(request);
  expect(chain.map(request => request.url())).toEqual(urls);
  const statuses = await Promise.all(chain.map(async request => (await request.response()).status()));
  expect(statuses).toEqual([...urls.slice(1).map(() => 302), 200]);
  await expect.poll(() => urls.filter(url => !finished.includes(url))).toEqual([]);
  expect(failed).toEqual([]);
}

it('NA-100 should report cross-process redirect chain back to the initial site', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43067' });
  server.setRedirect('/redirect1', server.CROSS_PROCESS_PREFIX + '/redirect2');
  server.setRedirect('/redirect2', server.EMPTY_PAGE);
  // WebKit reuses the process of the previously visited site for the redirect.
  await (await page.goto(server.CROSS_PROCESS_PREFIX + '/empty.html')).finished();
  await (await page.goto(server.PREFIX + '/title.html')).finished();

  await expectRedirectChain(page, () => page.goto(server.PREFIX + '/redirect1'), [
    server.PREFIX + '/redirect1',
    server.CROSS_PROCESS_PREFIX + '/redirect2',
    server.EMPTY_PAGE,
  ]);
});

for (const withRoute of [false, true]) {
  it(`NA-101 should report cross-process redirect chain through visited sites${withRoute ? ' with route' : ''}`, async ({ page, server, channel, isAndroid }) => {
    it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43067' });
    it.skip(!!process.env.INSIDE_DOCKER, 'docker does not support IPv6 by default');
    it.skip(channel === 'webkit-wsl', 'WebKit on WSL does not support IPv6: https://github.com/microsoft/WSL/issues/10803');
    it.skip(isAndroid, '[::1] is the Android device, not the machine of the test server');

    const thirdSite = `http://[::1]:${server.PORT}`;
    server.setRedirect('/redirect1', server.CROSS_PROCESS_PREFIX + '/redirect2');
    server.setRedirect('/redirect2', server.EMPTY_PAGE);
    // WebKit reuses the processes of the previously visited sites for the redirects.
    for (const site of [server.PREFIX, server.CROSS_PROCESS_PREFIX, thirdSite])
      await (await page.goto(site + '/empty.html')).finished();

    const routed: string[] = [];
    if (withRoute) {
      await page.route('**/*', route => {
        routed.push(route.request().url());
        void route.continue();
      });
    }
    await expectRedirectChain(page, () => page.goto(thirdSite + '/redirect1'), [
      thirdSite + '/redirect1',
      server.CROSS_PROCESS_PREFIX + '/redirect2',
      server.EMPTY_PAGE,
    ]);
    // Redirects are not intercepted.
    if (withRoute)
      expect(routed).toEqual([thirdSite + '/redirect1']);
  });
}

it('NA-008 should work with Cross-Origin-Opener-Policy', async ({ page, server }) => {
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // Note: without 'onload', Firefox sometimes does not fire the load event
    // over the protocol. The reason is unclear.
    res.end(`
      <div>Hello there!</div>
      <script>window.onload = () => console.log('onload')</script>
    `);
  });
  const requests = new Set();
  const events = [];
  page.on('request', r => {
    events.push('request');
    requests.add(r);
  });
  page.on('requestfailed', r => {
    events.push('requestfailed');
    requests.add(r);
  });
  page.on('requestfinished', r => {
    events.push('requestfinished');
    requests.add(r);
  });
  page.on('response', r => {
    events.push('response');
    requests.add(r.request());
  });
  const response = await page.goto(server.EMPTY_PAGE);
  expect(page.url()).toBe(server.EMPTY_PAGE);
  await response.finished();
  expect(events).toEqual(['request', 'response', 'requestfinished']);
  expect(requests.size).toBe(1);
  expect(response.request().failure()).toBeNull();
});

for (const crossOriginEmbedderPolicy of [undefined, 'require-corp']) {
  it(`NA-009 should work with Cross-Origin-Opener-Policy${crossOriginEmbedderPolicy ? ' and Cross-Origin-Embedder-Policy' : ''} and history state`, async ({ page, server }) => {
    it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42731' });
    server.setRoute('/empty.html', (req, res) => {
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      if (crossOriginEmbedderPolicy)
        res.setHeader('Cross-Origin-Embedder-Policy', crossOriginEmbedderPolicy);
      res.end(`
        <!doctype html>
        <h1>hello</h1>
        <script type="module">history.replaceState({ key: 1 }, '', location.href);</script>
      `);
    });
    const response = await page.goto(server.EMPTY_PAGE);
    expect(response.status()).toBe(200);
    expect(page.url()).toBe(server.EMPTY_PAGE);
    expect(await page.evaluate(() => history.state)).toEqual({ key: 1 });
    await expect(page.locator('h1')).toHaveText('hello');
  });
}

it('NA-010 should work with Cross-Origin-Opener-Policy and interception', async ({ page, server }) => {
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // Note: without 'onload', Firefox sometimes does not fire the load event
    // over the protocol. The reason is unclear.
    res.end(`
      <div>Hello there!</div>
      <script>window.onload = () => console.log('onload')</script>
    `);
  });
  const requests = new Set();
  const events = [];
  page.on('request', r => {
    events.push('request');
    requests.add(r);
  });
  page.on('requestfailed', r => {
    events.push('requestfailed');
    requests.add(r);
  });
  page.on('requestfinished', r => {
    events.push('requestfinished');
    requests.add(r);
  });
  page.on('response', r => {
    events.push('response');
    requests.add(r.request());
  });
  await page.route('**/*', async route => {
    await new Promise(f => setTimeout(f, 100));
    await route.continue();
  });
  const response = await page.goto(server.EMPTY_PAGE);
  expect(page.url()).toBe(server.EMPTY_PAGE);
  await response.finished();
  expect(events).toEqual(['request', 'response', 'requestfinished']);
  expect(requests.size).toBe(1);
  expect(response.request().failure()).toBeNull();
});

it('NA-011 should work with Cross-Origin-Opener-Policy after redirect', async ({ page, server }) => {
  server.setRedirect('/redirect', '/empty.html');
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // Note: without 'onload', Firefox sometimes does not fire the load event
    // over the protocol. The reason is unclear.
    res.end(`
      <div>Hello there!</div>
      <script>window.onload = () => console.log('onload')</script>
    `);
  });
  const requests = new Set();
  const events = [];
  page.on('request', r => {
    events.push('request');
    requests.add(r);
  });
  page.on('requestfailed', r => {
    events.push('requestfailed');
    requests.add(r);
  });
  page.on('requestfinished', r => {
    events.push('requestfinished');
    requests.add(r);
  });
  page.on('response', r => {
    events.push('response');
    requests.add(r.request());
  });
  const response = await page.goto(server.PREFIX + '/redirect');
  expect(page.url()).toBe(server.EMPTY_PAGE);
  await response.finished();
  expect(events).toEqual(['request', 'response', 'requestfinished', 'request', 'response', 'requestfinished']);
  expect(requests.size).toBe(2);
  expect(response.request().failure()).toBeNull();
  const firstRequest = response.request().redirectedFrom();
  expect(firstRequest).toBeTruthy();
  expect(firstRequest.url()).toBe(server.PREFIX + '/redirect');
});

it('NA-012 should capture iframe navigation request', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  expect(page.url()).toBe(server.EMPTY_PAGE);

  let requestFrame;
  page.on('request', r => {
    if (r.url() === server.PREFIX + '/frames/frame.html')
      requestFrame = r.frame();
  });
  const response = await page.goto(server.PREFIX + '/frames/one-frame.html');
  expect(page.url()).toBe(server.PREFIX + '/frames/one-frame.html');
  expect(response.frame()).toBe(page.mainFrame());
  expect(response.url()).toBe(server.PREFIX + '/frames/one-frame.html');

  expect(page.frames().length).toBe(2);
  expect(requestFrame).toBe(page.frames()[1]);
});

it('NA-013 should capture cross-process iframe navigation request', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  expect(page.url()).toBe(server.EMPTY_PAGE);

  let requestFrame;
  page.on('request', r => {
    if (r.url() === server.CROSS_PROCESS_PREFIX + '/frames/frame.html')
      requestFrame = r.frame();
  });
  const response = await page.goto(server.CROSS_PROCESS_PREFIX + '/frames/one-frame.html');
  expect(page.url()).toBe(server.CROSS_PROCESS_PREFIX + '/frames/one-frame.html');
  expect(response.frame()).toBe(page.mainFrame());
  expect(response.url()).toBe(server.CROSS_PROCESS_PREFIX + '/frames/one-frame.html');

  expect(page.frames().length).toBe(2);
  expect(requestFrame).toBe(page.frames()[1]);
});

it('NA-014 should work with anchor navigation', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  expect(page.url()).toBe(server.EMPTY_PAGE);
  await page.goto(server.EMPTY_PAGE + '#foo');
  expect(page.url()).toBe(server.EMPTY_PAGE + '#foo');
  await page.goto(server.EMPTY_PAGE + '#bar');
  expect(page.url()).toBe(server.EMPTY_PAGE + '#bar');
});

it('NA-015 should work with redirects', async ({ page, server }) => {
  server.setRedirect('/redirect/1.html', '/redirect/2.html');
  server.setRedirect('/redirect/2.html', '/empty.html');
  const response = await page.goto(server.PREFIX + '/redirect/1.html');
  expect(response.status()).toBe(200);
  expect(page.url()).toBe(server.EMPTY_PAGE);
});

it('NA-016 should navigate to about:blank', async ({ page, server }) => {
  const response = await page.goto('about:blank');
  expect(response).toBe(null);
});

it('NA-017 should return response when page changes its URL after load', async ({ page, server }) => {
  const response = await page.goto(server.PREFIX + '/historyapi.html');
  expect(response.status()).toBe(200);
});

it('NA-018 should work with subframes return 204', async ({ page, server }) => {
  server.setRoute('/frames/frame.html', (req, res) => {
    res.statusCode = 204;
    res.end();
  });
  await page.goto(server.PREFIX + '/frames/one-frame.html');
});

it('NA-019 should work with subframes return 204 with domcontentloaded', async ({ page, server }) => {
  server.setRoute('/frames/frame.html', (req, res) => {
    res.statusCode = 204;
    res.end();
  });
  await page.goto(server.PREFIX + '/frames/one-frame.html', { waitUntil: 'domcontentloaded' });
});

it('NA-020 should fail when server returns 204', async ({ page, server, browserName, isLinux }) => {
  it.fixme(browserName === 'webkit' && isLinux, 'Regressed in https://github.com/microsoft/playwright-browsers/pull/1297');
  // WebKit just loads an empty page.
  server.setRoute('/empty.html', (req, res) => {
    res.statusCode = 204;
    res.end();
  });
  let error = null;
  await page.goto(server.EMPTY_PAGE).catch(e => error = e);
  expect(error).not.toBe(null);
  if (browserName === 'chromium')
    expect(error.message).toContain('net::ERR_ABORTED');
  else if (browserName === 'webkit')
    expect(error.message).toContain('Aborted: 204 No Content');
  else
    expect(error.message).toContain('NS_BINDING_ABORTED');
});

it('NA-021 should navigate to empty page with domcontentloaded', async ({ page, server }) => {
  const response = await page.goto(server.EMPTY_PAGE, { waitUntil: 'domcontentloaded' });
  expect(response.status()).toBe(200);
});

it('NA-022 should work when page calls history API in beforeunload', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  await page.evaluate(() => {
    window.addEventListener('beforeunload', () => history.replaceState(null, 'initial', window.location.href), false);
  });
  const response = await page.goto(server.PREFIX + '/grid.html');
  expect(response.status()).toBe(200);
});

it('NA-023 should fail when navigating to bad url', async ({ page, browserName, isBidi }) => {
  let error = null;
  await page.goto('asdfasdf').catch(e => error = e);
  if (browserName === 'chromium' && isBidi)
    expect(error.message).toContain('Invalid URL');
  else if (browserName === 'firefox' && isBidi)
    expect(error.message).toContain('NS_ERROR_MALFORMED_URI');
  else if (browserName === 'chromium' || browserName === 'webkit')
    expect(error.message).toContain('Cannot navigate to invalid URL');
  else
    expect(error.message).toContain('Invalid url');
});

it('NA-024 should fail when navigating to bad SSL', async ({ page, browserName, httpsServer, platform, channel }) => {
  // Make sure that network events do not emit 'undefined'.
  // @see https://crbug.com/750469
  page.on('request', request => expect(request).toBeTruthy());
  page.on('requestfinished', request => expect(request).toBeTruthy());
  page.on('requestfailed', request => expect(request).toBeTruthy());
  let error = null;
  await page.goto(httpsServer.EMPTY_PAGE).catch(e => error = e);
  expect(error.message).toMatch(expectedSSLError(browserName, platform, channel));
});

it('NA-025 should fail when navigating to bad SSL after redirects', async ({ page, browserName, server, httpsServer, platform, channel }) => {
  server.setRedirect('/redirect/1.html', '/redirect/2.html');
  server.setRedirect('/redirect/2.html', '/empty.html');
  let error = null;
  await page.goto(httpsServer.PREFIX + '/redirect/1.html').catch(e => error = e);
  expect(error.message).toMatch(expectedSSLError(browserName, platform, channel));
});

it('NA-026 should not crash when navigating to bad SSL after a cross origin navigation', async ({ page, server, httpsServer }) => {
  await page.goto(server.CROSS_PROCESS_PREFIX + '/empty.html');
  await page.goto(httpsServer.EMPTY_PAGE).catch(e => void 0);
});

it('NA-027 should not throw if networkidle0 is passed as an option', async ({ page, server }) => {
  // @ts-expect-error networkidle0 is undocumented
  await page.goto(server.EMPTY_PAGE, { waitUntil: 'networkidle0' });
});

it('NA-028 should throw if networkidle2 is passed as an option', async ({ page, server }) => {
  let error = null;
  // @ts-expect-error networkidle2 is not allowed
  await page.goto(server.EMPTY_PAGE, { waitUntil: 'networkidle2' }).catch(err => error = err);
  expect(error.message).toContain(`waitUntil: expected one of (load|domcontentloaded|networkidle|commit)`);
});

it('NA-029 should fail when main resources failed to load', async ({ page, browserName, isWindows, mode, channel }) => {
  it.skip(channel === 'webkit-wsl', 'Networking mode mirrored ends up stalling connections rather than terminating them, see https://github.com/microsoft/WSL/issues/10855.');
  let error = null;
  await page.goto('http://localhost:44123/non-existing-url').catch(e => error = e);
  if (browserName === 'chromium')
    expect(error.message).toContain('net::ERR_CONNECTION_REFUSED');
  else if (browserName === 'webkit' && isWindows && channel !== 'webkit-wsl')
    expect(error.message).toContain(`Could not connect to server`);
  else if (browserName === 'webkit')
    expect(error.message).toContain('Could not connect');
  else
    expect(error.message).toContain('NS_ERROR_CONNECTION_REFUSED');
});

it('NA-102 should navigate immediately after a connection refused error', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45153' },
}, async ({ page, server, channel }) => {
  it.skip(channel === 'webkit-wsl', 'Networking mode mirrored stalls refused connections.');
  it.slow();
  const url = server.CROSS_PROCESS_PREFIX + '/empty.html';
  for (let i = 0; i < 20; ++i) {
    const error = await page.goto('http://127.0.0.1:44123/non-existing-url').catch(e => e);
    const response = await page.goto(url);
    expect(error).toBeInstanceOf(Error);
    expect(response.status()).toBe(200);
    expect(page.url()).toBe(url);
  }
});

for (const timeout of [0, 100, 500, 3000]) {
  it(`NA-103 should navigate after a connection refused error with a ${timeout}ms delay`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45153' },
  }, async ({ page, server, channel }) => {
    it.skip(channel === 'webkit-wsl', 'Networking mode mirrored stalls refused connections.');
    it.setTimeout(150_000);
    const url = server.CROSS_PROCESS_PREFIX + '/empty.html';
    for (let i = 0; i < 20; ++i) {
      const error = await page.goto('http://127.0.0.1:44123/non-existing-url').catch(e => e);
      await page.waitForTimeout(timeout);
      const response = await page.goto(url);
      expect(error).toBeInstanceOf(Error);
      expect(response.status()).toBe(200);
      expect(page.url()).toBe(url);
    }
  });
}

it('NA-030 should fail when exceeding maximum navigation timeout', async ({ page, server, playwright }) => {
  // Hang for request to the empty.html
  server.setRoute('/empty.html', (req, res) => { });
  let error = null;
  await page.goto(server.PREFIX + '/empty.html', { timeout: 1 }).catch(e => error = e);
  expect(error.message).toContain('Timeout 1ms exceeded.');
  expect(error.message).toContain(server.PREFIX + '/empty.html');
  expect(error).toBeInstanceOf(playwright.errors.TimeoutError);
});

it('NA-031 should fail when exceeding default maximum navigation timeout', async ({ page, server, playwright, isAndroid, isElectron }) => {
  it.skip(isAndroid || isElectron, 'No context per test');

  // Hang for request to the empty.html
  server.setRoute('/empty.html', (req, res) => { });
  let error = null;
  page.context().setDefaultNavigationTimeout(2);
  page.setDefaultNavigationTimeout(1);
  await page.goto(server.PREFIX + '/empty.html').catch(e => error = e);
  expect(error.message).toContain('Timeout 1ms exceeded.');
  expect(error.message).toContain(server.PREFIX + '/empty.html');
  expect(error).toBeInstanceOf(playwright.errors.TimeoutError);
});

it('NA-032 should fail when exceeding browser context navigation timeout', async ({ page, server, playwright, isAndroid, isElectron }) => {
  it.skip(isAndroid || isElectron, 'No context per test');

  // Hang for request to the empty.html
  server.setRoute('/empty.html', (req, res) => { });
  let error = null;
  page.context().setDefaultNavigationTimeout(2);
  await page.goto(server.PREFIX + '/empty.html').catch(e => error = e);
  expect(error.message).toContain('Timeout 2ms exceeded.');
  expect(error.message).toContain(server.PREFIX + '/empty.html');
  expect(error).toBeInstanceOf(playwright.errors.TimeoutError);
});

it('NA-033 should fail when exceeding default maximum timeout', async ({ page, server, playwright, isAndroid, isElectron }) => {
  it.skip(isAndroid || isElectron, 'No context per test');

  // Hang for request to the empty.html
  server.setRoute('/empty.html', (req, res) => { });
  let error = null;
  // Undo what harness did.
  page.context().setDefaultNavigationTimeout(undefined);
  page.context().setDefaultTimeout(2);
  page.setDefaultTimeout(1);
  await page.goto(server.PREFIX + '/empty.html').catch(e => error = e);
  expect(error.message).toContain('Timeout 1ms exceeded.');
  expect(error.message).toContain(server.PREFIX + '/empty.html');
  expect(error).toBeInstanceOf(playwright.errors.TimeoutError);
});

it('NA-034 should fail when exceeding browser context timeout', async ({ page, server, playwright, isAndroid, isElectron }) => {
  it.skip(isAndroid || isElectron, 'No context per test');

  // Hang for request to the empty.html
  server.setRoute('/empty.html', (req, res) => { });
  let error = null;
  // Undo what harness did.
  page.context().setDefaultNavigationTimeout(undefined);
  page.context().setDefaultTimeout(2);
  await page.goto(server.PREFIX + '/empty.html').catch(e => error = e);
  expect(error.message).toContain('Timeout 2ms exceeded.');
  expect(error.message).toContain(server.PREFIX + '/empty.html');
  expect(error).toBeInstanceOf(playwright.errors.TimeoutError);
});

it('NA-035 should prioritize default navigation timeout over default timeout', async ({ page, server, playwright }) => {
  // Hang for request to the empty.html
  server.setRoute('/empty.html', (req, res) => { });
  let error = null;
  page.setDefaultTimeout(0);
  page.setDefaultNavigationTimeout(1);
  await page.goto(server.PREFIX + '/empty.html').catch(e => error = e);
  expect(error.message).toContain('Timeout 1ms exceeded.');
  expect(error.message).toContain(server.PREFIX + '/empty.html');
  expect(error).toBeInstanceOf(playwright.errors.TimeoutError);
});

it('NA-036 should disable timeout when its set to 0', async ({ page, server }) => {
  let error = null;
  let loaded = false;
  page.once('load', () => loaded = true);
  await page.goto(server.PREFIX + '/grid.html', { timeout: 0, waitUntil: 'load' }).catch(e => error = e);
  expect(error).toBe(null);
  expect(loaded).toBe(true);
});

it('NA-037 should fail when replaced by another navigation', async ({ page, server, browserName, isBidi }) => {
  let anotherPromise;
  server.setRoute('/empty.html', (req, res) => {
    anotherPromise = page.goto(server.PREFIX + '/one-style.html');
    // Hang request to empty.html.
  });
  const error = await page.goto(server.PREFIX + '/empty.html').catch(e => e);
  await anotherPromise;
  if (browserName === 'chromium') {
    expect(error.message).toContain('net::ERR_ABORTED');
  } else if (browserName === 'webkit') {
    expect(error.message).toContain(`Navigation to "${server.PREFIX + '/empty.html'}" is interrupted by another navigation to "${server.PREFIX + '/one-style.html'}"`);
  } else if (browserName === 'firefox') {
    if (isBidi)
      expect(error.message).toContain('Protocol error (browsingContext.navigate): unknown error');
    else
      // Firefox might yield either NS_BINDING_ABORTED or 'navigation interrupted by another one'
      expect(error.message.includes(`Navigation to "${server.PREFIX + '/empty.html'}" is interrupted by another navigation to "${server.PREFIX + '/one-style.html'}"`) || error.message.includes('NS_BINDING_ABORTED')).toBe(true);
  }
});

it('NA-038 js redirect overrides url bar navigation ', async ({ page, server, browserName, trace }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/20749' });
  it.skip(trace === 'on', 'tracing waits for snapshot that never arrives because pending navigation');

  server.setRoute('/a', (req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`
        <body>
          <script>
            setTimeout(() => {
              window.location.pathname = '/c';
            }, 1000);
          </script>
        </body>
      `);
  });
  const events = [];
  server.setRoute('/b', async (req, res) => {
    events.push('started b');
    await new Promise(f => setTimeout(f, 2000));
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`BBB`);
    events.push('finished b');
  });
  server.setRoute('/c', async (req, res) => {
    events.push('started c');
    await new Promise(f => setTimeout(f, 2000));
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`CCC`);
    events.push('finished c');
  });
  await page.goto(server.PREFIX + '/a');
  const error = await page.goto(server.PREFIX + '/b').then(r => null, e => e);
  const expectEvents = (browserName === 'chromium') ?
    ['started b', 'finished b'] :
    ['started b', 'started c', 'finished b', 'finished c'];
  await expect(() => expect(events).toEqual(expectEvents)).toPass();
  expect(events).toEqual(expectEvents);
  if (browserName === 'chromium') {
    // Chromium prioritizes the url bar navigation over the js redirect.
    expect(error).toBeFalsy();
    await expect(page).toHaveURL(server.PREFIX + '/b');
  } else if (browserName === 'webkit') {
    expect(error.message).toContain(`Navigation to "${server.PREFIX + '/b'}" is interrupted by another navigation to "${server.PREFIX + '/c'}"`);
    await expect(page).toHaveURL(server.PREFIX + '/c');
  } else if (browserName === 'firefox') {
    expect(error.message).toContain('NS_BINDING_ABORTED');
    await expect(page).toHaveURL(server.PREFIX + '/c');
  }
});

it('NA-039 should succeed on url bar navigation when there is pending navigation', async ({ page, server, browserName }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/21574' });
  it.skip(process.env.PW_CLOCK === 'frozen');
  server.setRoute('/a', (req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`
      <body>
        <script>
          setTimeout(() => {
            window.location.pathname = '/c';
          }, 10);
        </script>
      </body>
    `);
  });
  const events = [];
  server.setRoute('/b', async (req, res) => {
    events.push('started b');
    await new Promise(f => setTimeout(f, 2000));
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`BBB`);
    events.push('finished b');
  });
  server.setRoute('/c', async (req, res) => {
    events.push('started c');
    await new Promise(f => setTimeout(f, 2000));
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`CCC`);
    events.push('finished c');
  });
  await page.goto(server.PREFIX + '/a');
  await page.waitForTimeout(1000);
  const error = await page.goto(server.PREFIX + '/b').then(r => null, e => e);
  const expectEvents = ['started c', 'started b', 'finished c', 'finished b'];
  await expect(() => expect(events).toEqual(expectEvents)).toPass({ timeout: 5000 });
  expect(events).toEqual(expectEvents);
  expect(error).toBeFalsy();
  expect(page.url()).toBe(server.PREFIX + '/b');
});


it('NA-040 should work when navigating to valid url', async ({ page, server }) => {
  const response = await page.goto(server.EMPTY_PAGE);
  expect(response.ok()).toBe(true);
});

it('NA-041 should work when navigating to data url', async ({ page, server }) => {
  const response = await page.goto('data:text/html,hello');
  expect(response).toBe(null);
});

it('NA-042 should work when navigating to 404', async ({ page, server }) => {
  const response = await page.goto(server.PREFIX + '/not-found');
  expect(response.ok()).toBe(false);
  expect(response.status()).toBe(404);
});

it('NA-043 should return last response in redirect chain', async ({ page, server }) => {
  server.setRedirect('/redirect/1.html', '/redirect/2.html');
  server.setRedirect('/redirect/2.html', '/redirect/3.html');
  server.setRedirect('/redirect/3.html', server.EMPTY_PAGE);
  const response = await page.goto(server.PREFIX + '/redirect/1.html');
  expect(response.ok()).toBe(true);
  expect(response.url()).toBe(server.EMPTY_PAGE);
});

it('NA-044 should not leak listeners during navigation', async ({ page, server }) => {
  let warning = null;
  const warningHandler = w => warning = w;
  process.on('warning', warningHandler);
  for (let i = 0; i < 20; ++i)
    await page.goto(server.EMPTY_PAGE);
  process.off('warning', warningHandler);
  expect(warning).toBe(null);
});

it('NA-045 should not leak listeners during bad navigation', async ({ page, server }) => {
  let warning = null;
  const warningHandler = w => warning = w;
  process.on('warning', warningHandler);
  for (let i = 0; i < 20; ++i)
    await page.goto('asdf').catch(e => {/* swallow navigation error */});
  process.off('warning', warningHandler);
  expect(warning).toBe(null);
});

it('NA-046 should not leak listeners during 20 waitForNavigation', async ({ page, server }) => {
  let warning = null;
  const warningHandler = w => warning = w;
  process.on('warning', warningHandler);
  const promises = [...Array(20)].map(() => page.waitForNavigation());
  await page.goto(server.EMPTY_PAGE);
  await Promise.all(promises);
  process.off('warning', warningHandler);
  expect(warning).toBe(null);
});

it('NA-047 should navigate to dataURL and not fire dataURL requests', async ({ page, server }) => {
  const requests = [];
  page.on('request', request => requests.push(request));
  const dataURL = 'data:text/html,<div>yo</div>';
  const response = await page.goto(dataURL);
  expect(response).toBe(null);
  expect(requests.length).toBe(0);
});

it('NA-048 should navigate to URL with hash and fire requests without hash', async ({ page, server }) => {
  const requests = [];
  page.on('request', request => requests.push(request));
  const response = await page.goto(server.EMPTY_PAGE + '#hash');
  expect(response.status()).toBe(200);
  expect(response.url()).toBe(server.EMPTY_PAGE);
  expect(requests.length).toBe(1);
  expect(requests[0].url()).toBe(server.EMPTY_PAGE);
});

it('NA-049 should work with self requesting page', async ({ page, server }) => {
  const response = await page.goto(server.PREFIX + '/self-request.html');
  expect(response.status()).toBe(200);
  expect(response.url()).toContain('self-request.html');
});

it('NA-050 should fail when navigating and show the url at the error message', async function({ page, server, httpsServer }) {
  const url = httpsServer.PREFIX + '/redirect/1.html';
  let error = null;
  try {
    await page.goto(url);
  } catch (e) {
    error = e;
  }
  expect(error.message).toContain(url);
});

it('NA-051 should be able to navigate to a page controlled by service worker', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42694' },
}, async ({ page, server, isElectron, isAndroid }) => {
  it.skip(isElectron);
  it.skip(isAndroid, 'Service workers need a secure context, but the Android test server is reached over http://10.0.2.2');

  async function transaction(value: string | null) {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('roundtrip', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('items');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return new Promise((resolve, reject) => {
      const tx = db.transaction('items', 'readwrite');
      const request = tx.objectStore('items').get('name');
      request.onsuccess = () => {
        if (value)
          tx.objectStore('items').put(value, 'name');
      };
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  await page.goto(server.PREFIX + '/serviceworkers/fetch/sw.html');
  await page.evaluate(() => window['activationPromise']);
  await page.goto(server.PREFIX + '/serviceworkers/fetch/sw.html');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.evaluate(transaction, 'value');
  await page.goto(server.CROSS_PROCESS_PREFIX + '/empty.html');
  await page.goBack();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  expect(await page.evaluate(transaction, null)).toBe('value');
});

it('NA-052 should send referer', async ({ page, server }) => {
  const [request1, request2] = await Promise.all([
    server.waitForRequest('/grid.html'),
    server.waitForRequest('/digits/1.png'),
    page.goto(server.PREFIX + '/grid.html', {
      referer: 'http://google.com/',
    }),
  ]);
  expect(request1.headers['referer']).toBe('http://google.com/');
  // Make sure subresources do not inherit referer.
  expect(request2.headers['referer']).toBe(server.PREFIX + '/grid.html');
  expect(page.url()).toBe(server.PREFIX + '/grid.html');
});

it('NA-053 should send referer of cross-origin URL', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/27765' });
  const [request1, request2] = await Promise.all([
    server.waitForRequest('/grid.html'),
    server.waitForRequest('/digits/1.png'),
    page.goto(server.PREFIX + '/grid.html', {
      referer: 'https://microsoft.com/xbox/'
    }),
  ]);
  expect(request1.headers['referer']).toBe('https://microsoft.com/xbox/');
  // Make sure subresources do not inherit referer.
  expect(request2.headers['referer']).toBe(server.PREFIX + '/grid.html');
  expect(page.url()).toBe(server.PREFIX + '/grid.html');
});

it('NA-054 should reject referer option when setExtraHTTPHeaders provides referer', async ({ page, server }) => {
  await page.setExtraHTTPHeaders({ 'referer': 'http://microsoft.com/' });
  let error;
  await page.goto(server.PREFIX + '/grid.html', {
    referer: 'http://google.com/',
  }).catch(e => error = e);
  expect(error.message).toContain('"referer" is already specified as extra HTTP header');
  expect(error.message).toContain(server.PREFIX + '/grid.html');
});

it('NA-055 should override referrer-policy', async ({ page, server }) => {
  server.setRoute('/grid.html', (req, res) => {
    res.setHeader('Referrer-Policy', 'no-referrer');
    server.serveFile(req, res);
  });
  const [request1, request2] = await Promise.all([
    server.waitForRequest('/grid.html'),
    server.waitForRequest('/digits/1.png'),
    page.goto(server.PREFIX + '/grid.html', {
      referer: 'http://microsoft.com/',
    }),
  ]);
  expect(request1.headers['referer']).toBe('http://microsoft.com/');
  // Make sure subresources do not inherit referer.
  expect(request2.headers['referer']).toBe(undefined);
  expect(page.url()).toBe(server.PREFIX + '/grid.html');
});

it('NA-056 should fail when canceled by another navigation', async ({ page, server }) => {
  server.setRoute('/one-style.html', (req, res) => {});
  const failed = page.goto(server.PREFIX + '/one-style.html').catch(e => e);
  await server.waitForRequest('/one-style.html');
  await page.goto(server.PREFIX + '/empty.html');
  const error = await failed;
  expect(error.message).toBeTruthy();
});

it('NA-057 should work with lazy loading iframes', async ({ page, server, isAndroid }) => {
  it.fixme(isAndroid);

  await page.goto(server.PREFIX + '/frames/lazy-frame.html');
  expect(page.frames().length).toBe(2);
});

it('NA-058 should report raw buffer for main resource', async ({ page, server, browserName, platform, channel }) => {
  it.fail(browserName === 'chromium', 'Chromium sends main resource as text');
  it.fail(browserName === 'webkit' && platform === 'win32' && channel !== 'webkit-wsl', 'Same here');

  server.setRoute('/empty.html', (req, res) => {
    res.statusCode = 200;
    res.end(Buffer.from('Ü (lowercase ü)', 'utf-8'));
  });
  const response = await page.goto(server.PREFIX + '/empty.html');
  const body = await response.body();
  expect(body.toString()).toBe('Ü (lowercase ü)');
});

it('NA-059 should not throw unhandled rejections on invalid url', async ({ page, server }) => {
  const e = await page.goto('https://www.youtube Panel Title.com/').catch(e => e);
  expect(e.toString()).toContain('Panel Title');
});

it('NA-060 should not crash when RTCPeerConnection is used', async ({ page, server, browserName, platform }) => {
  server.setRoute('/rtc.html', (_, res) => {
    res.end(`
      <!DOCTYPE html>
      <html>
        <body>
          <script>
            window.RTCPeerConnection && new window.RTCPeerConnection({
              iceServers: []
            });
          </script>
        </body>
      </html>
`);
  });
  await page.goto(server.PREFIX + '/rtc.html');
  await page.evaluate(() => {
    // RTCPeerConnection is not present on WebKit Linux
    window.RTCPeerConnection && new window.RTCPeerConnection({
      iceServers: []
    });
  });
});

it('NA-061 should properly wait for load', async ({ page, server, browserName }) => {
  server.setRoute('/slow.js', async (req, res) => {
    await new Promise(x => setTimeout(x, 100));
    res.writeHead(200, { 'Content-Type': 'application/javascript' });
    res.end(`window.results.push('slow module');export const foo = 'slow';`);
  });
  await page.goto(server.PREFIX + '/load-event/load-event.html');
  const results = await page.evaluate('window.results');
  expect(results).toEqual([
    'script tag after after module',
    'slow module',
    'module',
    'DOMContentLoaded',
    'load'
  ]);
});

it('NA-062 should not resolve goto upon window.stop()', async ({ browserName, page, server, isBidi }) => {
  it.fixme(browserName === 'firefox' && !isBidi, 'load/domcontentloaded events are flaky');
  it.skip(process.env.PW_CLOCK === 'frozen');

  let response;
  server.setRoute('/module.js', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/javascript' });
    response = res;
  });
  let done = false;
  page.goto(server.PREFIX + '/window-stop.html').then(() => done = true).catch(() => {});
  await server.waitForRequest('/module.js');
  expect(done).toBe(false);
  await page.waitForTimeout(1000);  // give it some time to erroneously resolve
  response.end('');
  await page.waitForTimeout(1000);  // give it more time to erroneously resolve
  expect(done).toBe(false);
});

it('NA-063 should return from goto if new navigation is started', async ({ page, server, browserName, isAndroid }) => {
  it.fixme(isAndroid);
  server.setRoute('/slow.js', async (req, res) => void 0);
  let finished = false;
  const navigation = page.goto(server.PREFIX + '/load-event/load-event.html').then(r => {
    finished = true;
    return r;
  });
  await new Promise(r => setTimeout(r, 500));
  expect(finished).toBeFalsy();
  await page.goto(server.EMPTY_PAGE);
  expect((await navigation).status()).toBe(200);
});

it('NA-064 should return when navigation is committed if commit is specified', async ({ page, server }) => {
  server.setRoute('/script.js', (req, res) => {});
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<title>Hello</title><script src="script.js"></script>');
  });
  const response = await page.goto(server.EMPTY_PAGE, { waitUntil: 'commit' });
  expect(response.status()).toBe(200);
  expect(await page.title()).toBe('Hello');
});

it('NA-065 should wait for load when iframe attaches and detaches', async ({ page, server }) => {
  it.skip(process.env.PW_CLOCK === 'frozen');
  server.setRoute('/empty.html', (req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`
      <body>
        <script>
          const iframe = document.createElement('iframe');
          iframe.src = './iframe.html';
          document.body.appendChild(iframe);
          setTimeout(() => iframe.remove(), 1000);
        </script>
      </body>
    `);
  });

  server.setRoute('/iframe.html', (req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`
      <link rel="stylesheet" href="./style2.css">
    `);
  });

  // Stall the css so that 'load' does not fire.
  server.setRoute('/style2.css', () => {});

  const frameDetached = page.waitForEvent('framedetached');
  const done = page.goto(server.EMPTY_PAGE, { waitUntil: 'load' });
  await frameDetached; // Make sure that iframe is gone.
  await done;
  expect(await page.$('iframe')).toBe(null);
});

it('NA-066 should return url with basic auth info', async ({ page, server, loopback }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23138' });
  const url = `http://admin:admin@${loopback || 'localhost'}:${server.PORT}/empty.html`;
  await page.goto(url);
  expect(page.url()).toBe(url);
});

it('NA-097 should navigate while a new service worker takes over', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44287' },
}, async ({ page, server, browserName }) => {
  it.fixme(browserName === 'chromium', 'https://issues.chromium.org/issues/589233823');

  let version = 0;
  server.setRoute('/sw.js', (req, res) => {
    res.setHeader('Content-Type', 'text/javascript');
    res.end(`
      // version ${++version}
      let release;
      self.addEventListener('install', () => self.skipWaiting());
      self.addEventListener('fetch', event => event.respondWith(fetch(event.request)));
      self.addEventListener('message', event => {
        if (event.data === 'hold') {
          event.waitUntil(new Promise(f => release = f));
          return;
        }
        // Block the worker, so that the navigation starts before the worker becomes idle.
        const end = Date.now() + 500;
        while (Date.now() < end) {}
        release();
      });
    `);
  });

  await page.goto(server.EMPTY_PAGE);
  const registration = await page.evaluateHandle(async () => {
    await navigator.serviceWorker.register('/sw.js');
    const registration = await navigator.serviceWorker.ready;
    registration.active.postMessage('hold');
    return registration;
  });
  await registration.evaluate(r => r.update());
  await page.waitForFunction(r => r.waiting, registration);
  await registration.evaluate(r => r.active.postMessage('release'));
  await page.goto(server.PREFIX + '/title.html');
  await expect(page).toHaveTitle('Woof-Woof');
});
