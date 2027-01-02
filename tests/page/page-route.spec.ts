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

import type * as http from 'http';
import type { Route } from 'playwright-core';
import { test as it, expect } from './pageTest';

it('RO-001 should intercept @smoke', async ({ page, server }) => {
  let intercepted = false;
  await page.route('**/empty.html', (route, request) => {
    expect(route.request()).toBe(request);
    expect(request.url()).toContain('empty.html');
    expect(request.headers()['user-agent']).toBeTruthy();
    expect(request.method()).toBe('GET');
    expect(request.postData()).toBe(null);
    expect(request.isNavigationRequest()).toBe(true);
    expect(request.resourceType()).toBe('document');
    expect(request.frame() === page.mainFrame()).toBe(true);
    expect(request.frame().url()).toBe('about:blank');
    void route.continue();
    intercepted = true;
  });
  const response = await page.goto(server.EMPTY_PAGE);
  expect(response.ok()).toBe(true);
  expect(intercepted).toBe(true);
});

it('RO-002 should unroute', async ({ page, server }) => {
  let intercepted = [];
  await page.route('**/*', route => {
    intercepted.push(1);
    void route.fallback();
  });
  await page.route('**/empty.html', route => {
    intercepted.push(2);
    void route.fallback();
  });
  await page.route('**/empty.html', route => {
    intercepted.push(3);
    void route.fallback();
  });
  const handler4 = route => {
    intercepted.push(4);
    void route.fallback();
  };
  await page.route(/empty.html/, handler4);
  await page.goto(server.EMPTY_PAGE);
  expect(intercepted).toEqual([4, 3, 2, 1]);

  intercepted = [];
  await page.unroute(/empty.html/, handler4);
  await page.goto(server.EMPTY_PAGE);
  expect(intercepted).toEqual([3, 2, 1]);

  intercepted = [];
  await page.unroute('**/empty.html');
  await page.goto(server.EMPTY_PAGE);
  expect(intercepted).toEqual([1]);
});

it('RO-003 should not support ? in glob pattern', async ({ page, server }) => {
  server.setRoute('/index', (req, res) => res.end('index-no-hello'));
  server.setRoute('/index123hello', (req, res) => res.end('index123hello'));
  server.setRoute('/index?hello', (req, res) => res.end('index?hello'));
  server.setRoute('/index1hello', (req, res) => res.end('index1hello'));

  await page.route('**/index?hello', async (route, request) => {
    await route.fulfill({ body: 'intercepted any character' });
  });

  await page.route('**/index\\?hello', async (route, request) => {
    await route.fulfill({ body: 'intercepted question mark' });
  });

  await page.goto(server.PREFIX + '/index?hello');
  expect(await page.content()).toContain('intercepted question mark');

  await page.goto(server.PREFIX + '/index');
  expect(await page.content()).toContain('index-no-hello');

  await page.goto(server.PREFIX + '/index1hello');
  expect(await page.content()).toContain('index1hello');

  await page.goto(server.PREFIX + '/index123hello');
  expect(await page.content()).toContain('index123hello');
});

it('RO-004 should work when POST is redirected with 302', async ({ page, server }) => {
  server.setRedirect('/rredirect', '/empty.html');
  await page.goto(server.EMPTY_PAGE);
  await page.route('**/*', route => route.continue());
  await page.setContent(`
    <form action='/rredirect' method='post'>
      <input type="hidden" id="foo" name="foo" value="FOOBAR">
    </form>
  `);
  await Promise.all([
    page.$eval('form', form => form.submit()),
    page.waitForNavigation()
  ]);
});

// @see https://github.com/GoogleChrome/puppeteer/issues/3973
it('RO-005 should work when header manipulation headers with redirect', async ({ page, server }) => {
  server.setRedirect('/rrredirect', '/empty.html');
  await page.route('**/*', route => {
    const headers = Object.assign({}, route.request().headers(), {
      foo: 'bar'
    });
    void route.continue({ headers });
  });
  await page.goto(server.PREFIX + '/rrredirect');
});

// @see https://github.com/GoogleChrome/puppeteer/issues/4743
it('RO-006 should be able to remove headers', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  await page.route('**/*', async route => {
    const headers = { ...route.request().headers() };
    delete headers['foo'];
    void route.continue({ headers });
  });

  const [serverRequest] = await Promise.all([
    server.waitForRequest('/title.html'),
    page.evaluate(url => fetch(url, { headers: { foo: 'bar' } }), server.PREFIX + '/title.html')
  ]);
  expect(serverRequest.headers.foo).toBe(undefined);
});

it('RO-007 should contain referer header', async ({ page, server }) => {
  const requests = [];
  await page.route('**/*', route => {
    requests.push(route.request());
    void route.continue();
  });
  await page.goto(server.PREFIX + '/one-style.html');
  expect(requests[1].url()).toContain('/one-style.css');
  expect(requests[1].headers().referer).toContain('/one-style.html');
});

it('RO-008 should properly return navigation response when URL has cookies', async ({ page, server, isAndroid, isElectron, electronMajorVersion }) => {
  it.skip(isAndroid, 'No isolated context');
  it.skip(isElectron && electronMajorVersion < 30, 'error: Browser context management is not supported.');

  // Setup cookie.
  await page.goto(server.EMPTY_PAGE);
  await page.context().addCookies([{ url: server.EMPTY_PAGE, name: 'foo', value: 'bar' }]);

  // Setup request interception.
  await page.route('**/*', route => route.continue());
  const response = await page.reload();
  expect(response.status()).toBe(200);
});

it('RO-009 should not override cookie header', async ({ page, server, browserName }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/16773' });

  await page.goto(server.EMPTY_PAGE);
  await page.evaluate(() => document.cookie = 'original=value');
  let cookieValueInRoute;
  await page.route('**', async route => {
    const headers = await route.request().allHeaders();
    cookieValueInRoute = headers['cookie'];
    headers['cookie'] = 'overridden=value';
    void route.continue({ headers });
  });
  const [serverReq] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.goto(server.EMPTY_PAGE),
  ]);

  if (browserName !== 'webkit')
    expect.soft(cookieValueInRoute).toBe('original=value');
  expect.soft(serverReq.headers['cookie']).toBe('original=value');
});

it('RO-010 should show custom HTTP headers', async ({ page, server }) => {
  await page.setExtraHTTPHeaders({
    foo: 'bar'
  });
  await page.route('**/*', route => {
    expect(route.request().headers()['foo']).toBe('bar');
    void route.continue();
  });
  const response = await page.goto(server.EMPTY_PAGE);
  expect(response.ok()).toBe(true);
});

// @see https://github.com/GoogleChrome/puppeteer/issues/4337
it('RO-011 should work with redirect inside sync XHR', async ({ page, server, browserName }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/28461' });
  it.fixme(browserName === 'webkit', 'No Network.requestIntercepted for the request');
  await page.goto(server.EMPTY_PAGE);
  server.setRedirect('/logo.png', '/pptr.png');
  let continuePromise;
  await page.route('**/*', route => {
    continuePromise = route.continue();
  });
  const status = await page.evaluate(async () => {
    const request = new XMLHttpRequest();
    request.open('GET', '/logo.png', false);  // `false` makes the request synchronous
    request.send(null);
    return request.status;
  });
  expect(status).toBe(200);
  expect(continuePromise).toBeTruthy();
  await continuePromise;
});

it('RO-012 should pause intercepted XHR until continue', async ({ page, server, browserName }) => {
  it.skip(process.env.PW_CLOCK === 'frozen');
  it.fixme(browserName === 'webkit', 'Redirected request is not paused in WebKit');

  await page.goto(server.EMPTY_PAGE);
  let resolveRoute;
  const routePromise = new Promise(r => resolveRoute = r);
  await page.route('**/global-var.html', async route => resolveRoute(route));
  let xhrFinished = false;
  page.on('requestfinished', request => {
    if (request.url().endsWith('/global-var.html'))
      xhrFinished = true;
  });
  // The synchronous request blocks the page, so it is started from a timer.
  await page.evaluate(() => {
    (window as any).__statusPromise = new Promise(resolve => setTimeout(() => {
      const request = new XMLHttpRequest();
      request.open('GET', '/global-var.html', false);  // `false` makes the request synchronous
      request.send(null);
      resolve(request.status);
    }, 0));
  });
  const route = await routePromise;
  // Check that intercepted request is actually paused.
  await new Promise(r => setTimeout(r, 500));
  expect(xhrFinished).toBe(false);
  await (route as any).continue();
  expect(await page.evaluate(() => (window as any).__statusPromise)).toBe(200);
});

it('RO-013 should pause intercepted fetch request until continue', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  let resolveRoute;
  const routePromise = new Promise(r => resolveRoute = r);
  await page.route('**/global-var.html', async route => resolveRoute(route));
  await page.evaluate(() => {
    (window as any).__fetchFinished = false;
    (window as any).__statusPromise = fetch('/global-var.html').then(response => {
      (window as any).__fetchFinished = true;
      return response.status;
    });
  });
  const route = await routePromise;
  // Check that intercepted request is actually paused.
  await new Promise(r => setTimeout(r, 500));
  expect(await page.evaluate(() => (window as any).__fetchFinished)).toBe(false);
  await (route as any).continue();
  expect(await page.evaluate(() => (window as any).__statusPromise)).toBe(200);
});

it('RO-014 should work with custom referer headers', async ({ page, server, browserName, browserMajorVersion }) => {
  await page.setExtraHTTPHeaders({ 'referer': server.EMPTY_PAGE });
  await page.route('**/*', route => {
    // See https://github.com/microsoft/playwright/issues/8999
    if (browserName === 'chromium' && browserMajorVersion < 154)
      expect(route.request().headers()['referer']).toBe(server.EMPTY_PAGE + ', ' + server.EMPTY_PAGE);
    else
      expect(route.request().headers()['referer']).toBe(server.EMPTY_PAGE);
    void route.continue();
  });
  const response = await page.goto(server.EMPTY_PAGE);
  expect(response.ok()).toBe(true);
});

it('RO-015 should be abortable', async ({ page, server }) => {
  await page.route(/\.css$/, route => route.abort());
  let failed = false;
  page.on('requestfailed', request => {
    if (request.url().includes('.css'))
      failed = true;
  });
  const response = await page.goto(server.PREFIX + '/one-style.html');
  expect(response.ok()).toBe(true);
  expect(response.request().failure()).toBe(null);
  expect(failed).toBe(true);
});

it('RO-016 should be abortable with custom error codes', async ({ page, server, browserName, isMac, macVersion }) => {
  await page.route('**/*', route => route.abort('internetdisconnected'));
  let failedRequest = null;
  page.on('requestfailed', request => failedRequest = request);
  await page.goto(server.EMPTY_PAGE).catch(e => {});
  expect(failedRequest).toBeTruthy();
  if (browserName === 'webkit')
    expect(failedRequest.failure().errorText).toBe(isMac && macVersion < 11 ? 'Request intercepted' : 'Blocked by Web Inspector');
  else if (browserName === 'firefox')
    expect(failedRequest.failure().errorText).toBe('NS_ERROR_OFFLINE');
  else
    expect(failedRequest.failure().errorText).toBe('net::ERR_INTERNET_DISCONNECTED');
});

it('RO-017 should not throw if request was cancelled by the page', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/28490' });
  let interceptCallback;
  const interceptPromise = new Promise<Route>(f => interceptCallback = f);
  await page.route('**/data.json', route => interceptCallback(route));
  await page.goto(server.EMPTY_PAGE);
  page.evaluate(url => {
    globalThis.controller = new AbortController();
    return fetch(url, { signal: globalThis.controller.signal });
  }, server.PREFIX + '/data.json').catch(() => {});
  const route = await interceptPromise;
  const failurePromise = page.waitForEvent('requestfailed');
  await page.evaluate(() => globalThis.controller.abort());
  const cancelledRequest = await failurePromise;
  expect(cancelledRequest.failure().errorText).toMatch(/cancelled|aborted/i);
  await route.abort(); // Should not throw.
});

it('RO-018 should send referer', async ({ page, server }) => {
  await page.setExtraHTTPHeaders({
    referer: 'http://google.com/'
  });
  await page.route('**/*', route => route.continue());
  const [request] = await Promise.all([
    server.waitForRequest('/grid.html'),
    page.goto(server.PREFIX + '/grid.html'),
  ]);
  expect(request.headers['referer']).toBe('http://google.com/');
});

it('RO-019 should fail navigation when aborting main resource', async ({ page, server, browserName, isMac, macVersion, isBidi }) => {
  await page.route('**/*', route => route.abort());
  let error = null;
  await page.goto(server.EMPTY_PAGE).catch(e => error = e);
  expect(error).toBeTruthy();
  if (browserName === 'webkit')
    expect(error.message).toContain(isMac && macVersion < 11 ? 'Request intercepted' : 'Blocked by Web Inspector');
  else if (browserName === 'firefox' && isBidi)
    expect(error.message).toContain('NS_ERROR_ABORT');
  else if (browserName === 'firefox')
    expect(error.message).toContain('NS_ERROR_FAILURE');
  else
    expect(error.message).toContain('net::ERR_FAILED');
});

it('RO-020 should not work with redirects', async ({ page, server }) => {
  const intercepted = [];
  await page.route('**/*', route => {
    void route.continue();
    intercepted.push(route.request());
  });
  server.setRedirect('/non-existing-page.html', '/non-existing-page-2.html');
  server.setRedirect('/non-existing-page-2.html', '/non-existing-page-3.html');
  server.setRedirect('/non-existing-page-3.html', '/non-existing-page-4.html');
  server.setRedirect('/non-existing-page-4.html', '/empty.html');

  const response = await page.goto(server.PREFIX + '/non-existing-page.html');
  expect(response.status()).toBe(200);
  expect(response.url()).toContain('empty.html');

  expect(intercepted.length).toBe(1);
  expect(intercepted[0].resourceType()).toBe('document');
  expect(intercepted[0].isNavigationRequest()).toBe(true);
  expect(intercepted[0].url()).toContain('/non-existing-page.html');

  const chain = [];
  for (let r = response.request(); r; r = r.redirectedFrom()) {
    chain.push(r);
    expect(r.isNavigationRequest()).toBe(true);
  }
  expect(chain.length).toBe(5);
  expect(chain[0].url()).toContain('/empty.html');
  expect(chain[1].url()).toContain('/non-existing-page-4.html');
  expect(chain[2].url()).toContain('/non-existing-page-3.html');
  expect(chain[3].url()).toContain('/non-existing-page-2.html');
  expect(chain[4].url()).toContain('/non-existing-page.html');
  for (let i = 0; i < chain.length; i++)
    expect(chain[i].redirectedTo()).toBe(i ? chain[i - 1] : null);
});

it('RO-021 should chain fallback w/ dynamic URL', async ({ page, server }) => {
  const intercepted = [];
  await page.route('**/bar', route => {
    intercepted.push(1);
    void route.fallback({ url: server.EMPTY_PAGE });
  });
  await page.route('**/foo', route => {
    intercepted.push(2);
    void route.fallback({ url: 'http://localhost/bar' });
  });

  await page.route('**/empty.html', route => {
    intercepted.push(3);
    void route.fallback({ url: 'http://localhost/foo' });
  });

  await page.goto(server.EMPTY_PAGE);
  expect(intercepted).toEqual([3, 2, 1]);
});

it('RO-022 should work with redirects for subresources', async ({ page, server }) => {
  const intercepted = [];
  await page.route('**/*', route => {
    void route.continue();
    intercepted.push(route.request());
  });
  server.setRedirect('/one-style.css', '/two-style.css');
  server.setRedirect('/two-style.css', '/three-style.css');
  server.setRedirect('/three-style.css', '/four-style.css');
  server.setRoute('/four-style.css', (req, res) => res.end('body {box-sizing: border-box; }'));

  const response = await page.goto(server.PREFIX + '/one-style.html');
  expect(response.status()).toBe(200);
  expect(response.url()).toContain('one-style.html');

  expect(intercepted.length).toBe(2);
  expect(intercepted[0].resourceType()).toBe('document');
  expect(intercepted[0].url()).toContain('one-style.html');

  let r = intercepted[1];
  for (const url of ['/one-style.css', '/two-style.css', '/three-style.css', '/four-style.css']) {
    expect(r.resourceType()).toBe('stylesheet');
    expect(r.url()).toContain(url);
    r = r.redirectedTo();
  }
  expect(r).toBe(null);
});

it('RO-023 should work with equal requests', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  let responseCount = 1;
  server.setRoute('/zzz', (req, res) => res.end((responseCount++) * 11 + ''));

  let spinner = false;
  // Cancel 2nd request.
  await page.route('**/*', route => {
    void (spinner ? route.abort() : route.continue());
    spinner = !spinner;
  });
  const results = [];
  for (let i = 0; i < 3; i++)
    results.push(await page.evaluate(() => fetch('/zzz').then(response => response.text()).catch(e => 'FAILED')));
  expect(results).toEqual(['11', 'FAILED', '22']);
});

it('RO-024 should navigate to dataURL and not fire dataURL requests', async ({ page, server }) => {
  const requests = [];
  await page.route('**/*', route => {
    requests.push(route.request());
    void route.continue();
  });
  const dataURL = 'data:text/html,<div>yo</div>';
  const response = await page.goto(dataURL);
  expect(response).toBe(null);
  expect(requests.length).toBe(0);
});

it('RO-025 should be able to fetch dataURL and not fire dataURL requests', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  const requests = [];
  await page.route('**/*', route => {
    requests.push(route.request());
    void route.continue();
  });
  const dataURL = 'data:text/html,<div>yo</div>';
  const text = await page.evaluate(url => fetch(url).then(r => r.text()), dataURL);
  expect(text).toBe('<div>yo</div>');
  expect(requests.length).toBe(0);
});

it('RO-026 should navigate to URL with hash and and fire requests without hash', async ({ page, server }) => {
  const requests = [];
  await page.route('**/*', route => {
    requests.push(route.request());
    void route.continue();
  });
  const response = await page.goto(server.EMPTY_PAGE + '#hash');
  expect(response.status()).toBe(200);
  expect(response.url()).toBe(server.EMPTY_PAGE);
  expect(requests.length).toBe(1);
  expect(requests[0].url()).toBe(server.EMPTY_PAGE);
});

it('RO-027 should work with encoded server', async ({ page, server }) => {
  // The requestWillBeSent will report encoded URL, whereas interception will
  // report URL as-is. @see crbug.com/759388
  await page.route('**/*', route => route.continue());
  const response = await page.goto(server.PREFIX + '/some nonexisting page');
  expect(response.status()).toBe(404);
});

it('RO-028 should work with badly encoded server', async ({ page, server }) => {
  server.setRoute('/malformed?rnd=%911', (req, res) => res.end());
  await page.route('**/*', route => route.continue());
  const response = await page.goto(server.PREFIX + '/malformed?rnd=%911');
  expect(response.status()).toBe(200);
});

it('RO-029 should work with encoded server - 2', async ({ page, server, browserName }) => {
  // The requestWillBeSent will report URL as-is, whereas interception will
  // report encoded URL for stylesheet. @see crbug.com/759388
  await page.goto(server.EMPTY_PAGE);
  const requests = [];
  await page.route('**/*', route => {
    void route.continue();
    requests.push(route.request());
  });
  await page.setContent(`<link rel="stylesheet" href="${server.PREFIX}/fonts?helvetica|arial"/>`);
  expect(requests.length).toBe(1);
  expect((await requests[0].response()).status()).toBe(404);
});

it('RO-030 should not throw "Invalid Interception Id" if the request was cancelled', async ({ page, server }) => {
  await page.setContent('<iframe></iframe>');
  let route = null;
  await page.route('**/*', async r => route = r);
  void page.$eval('iframe', (frame, url) => frame.src = url, server.EMPTY_PAGE);
  // Wait for request interception.
  await page.waitForEvent('request');
  // Delete frame to cause request to be canceled.
  await page.$eval('iframe', frame => frame.remove());
  let error = null;
  await route.continue().catch(e => error = e);
  expect(error).toBe(null);
});

it('RO-031 should intercept main resource during cross-process navigation', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  let intercepted = false;
  await page.route(server.CROSS_PROCESS_PREFIX + '/empty.html', route => {
    intercepted = true;
    void route.continue();
  });
  const response = await page.goto(server.CROSS_PROCESS_PREFIX + '/empty.html');
  expect(response.ok()).toBe(true);
  expect(intercepted).toBe(true);
});

it('RO-032 should fulfill with redirect status', async ({ page, server, browserName }) => {
  it.fixme(browserName === 'webkit', 'in WebKit the redirects are handled by the network stack and we intercept before');

  await page.goto(server.PREFIX + '/title.html');
  server.setRoute('/final', (req, res) => res.end('foo'));
  await page.route('**/*', async (route, request) => {
    if (request.url() !== server.PREFIX + '/redirect_this')
      return route.continue();
    await route.fulfill({
      status: 301,
      headers: {
        'location': '/final',
      }
    });
  });

  const text = await page.evaluate(async url => {
    const data = await fetch(url);
    return data.text();
  }, server.PREFIX + '/redirect_this');
  expect(text).toBe('foo');
});

it('RO-033 should not fulfill with redirect status', async ({ page, server, browserName }) => {
  it.skip(browserName !== 'webkit', 'we should support fulfill with redirect in webkit and delete this test');

  await page.goto(server.PREFIX + '/empty.html');

  let status;
  let fulfill;
  let reject;
  await page.route('**/*', async (route, request) => {
    if (request.url() !== server.PREFIX + '/redirect_this')
      return route.continue();
    try {
      await route.fulfill({
        status,
        headers: {
          'location': '/empty.html',
        }
      });
      reject('fulfill didn\'t throw');
    } catch (e) {
      fulfill(e);
    }
  });

  for (status = 300; status < 310; status++) {
    const [, exception] = await Promise.all([
      page.evaluate(url => location.href = url, server.PREFIX + '/redirect_this'),
      new Promise<Error>((f, r) => {fulfill = f; reject = r;})
    ]);
    expect(exception).toBeTruthy();
    expect(exception.message.includes('Cannot fulfill with redirect status')).toBe(true);
  }
});

it('RO-034 should support cors with GET', async ({ page, server, browserName, channel }) => {
  await page.goto(server.EMPTY_PAGE);
  await page.route('**/cars*', async (route, request) => {
    const headers = { 'access-control-allow-origin': request.url().endsWith('allow') ? '*' : 'none' };
    await route.fulfill({
      contentType: 'application/json',
      headers,
      status: 200,
      body: JSON.stringify(['electric', 'gas']),
    });
  });
  {
    // Should succeed
    const resp = await page.evaluate(async () => {
      const response = await fetch('https://example.com/cars?allow', { mode: 'cors' });
      return response.json();
    });
    expect(resp).toEqual(['electric', 'gas']);
  }
  {
    // Should be rejected
    const error = await page.evaluate(async () => {
      const response = await fetch('https://example.com/cars?reject', { mode: 'cors' });
      return response.json();
    }).catch(e => e);
    if (browserName === 'chromium')
      expect(error.message).toContain('Failed');
    if (browserName === 'webkit')
      expect(error.message).toContain('TypeError');
    if (browserName === 'firefox')
      expect(error.message).toContain('NetworkError');
  }
});

it('RO-035 should add Access-Control-Allow-Origin by default when fulfill', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  await page.route('**/cars', async route => {
    await route.fulfill({
      contentType: 'application/json',
      status: 200,
      body: JSON.stringify(['electric', 'gas']),
    });
  });

  const [result, response] = await Promise.all([
    page.evaluate(async () => {
      const response = await fetch('https://example.com/cars', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        mode: 'cors',
        body: JSON.stringify({ 'number': 1 })
      });
      return response.json();
    }),
    page.waitForResponse('https://example.com/cars')
  ]);
  expect(result).toEqual(['electric', 'gas']);
  expect(await response.headerValue('Access-Control-Allow-Origin')).toBe(server.PREFIX);
});

it('RO-036 should allow null origin for about:blank', async ({ page, server, browserName }) => {
  await page.route('**/something', async route => {
    await route.fulfill({
      contentType: 'text/plain',
      status: 200,
      body: 'done',
    });
  });

  const [response, text] = await Promise.all([
    page.waitForResponse(server.CROSS_PROCESS_PREFIX + '/something'),
    page.evaluate(async url => {
      const data = await fetch(url, {
        method: 'GET',
        headers: { 'X-PINGOTHER': 'pingpong' }
      });
      return data.text();
    }, server.CROSS_PROCESS_PREFIX + '/something')
  ]);
  expect(text).toBe('done');
  expect(await response.headerValue('Access-Control-Allow-Origin')).toBe('null');
});

it('RO-037 should respect cors overrides', async ({ page, server, browserName, isAndroid }) => {
  it.fail(isAndroid, 'no cors error in android emulator');
  await page.goto(server.EMPTY_PAGE);
  server.setRoute('/something', (request, response) => {
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, DELETE',
        'Access-Control-Allow-Headers': '*',
        'Cache-Control': 'no-cache'
      });
      response.end();
      return;
    }
    response.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
    response.end('NOT FOUND');
  });
  // Fetch request should fail when CORS header doesn't include the origin.
  {
    await page.route('**/something', async route => {
      await route.fulfill({
        contentType: 'text/plain',
        status: 200,
        headers: { 'Access-Control-Allow-Origin': 'http://non-existent' },
        body: 'done',
      });
    });

    const error = await page.evaluate(async url => {
      const data = await fetch(url, {
        method: 'GET',
        headers: { 'X-PINGOTHER': 'pingpong' }
      });
      return data.text();
    }, server.CROSS_PROCESS_PREFIX + '/something').catch(e => e);
    if (browserName === 'chromium')
      expect(error.message).toContain('Failed to fetch');
    else if (browserName === 'webkit')
      expect(error.message).toContain('Load failed');
    else if (browserName === 'firefox')
      expect(error.message).toContain('NetworkError when attempting to fetch resource.');
  }
});

it('RO-038 should not auto-intercept non-preflight OPTIONS without network interception', async ({ page, server, isAndroid, browserName }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/20469' });
  it.fixme(isAndroid);

  await page.goto(server.EMPTY_PAGE);

  let requests = [];
  server.setRoute('/something', (request, response) => {
    requests.push(request.method + ':' + request.url);
    if (request.method === 'OPTIONS') {
      response.writeHead(200, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, DELETE',
        'Access-Control-Allow-Headers': '*',
        'Cache-Control': 'no-cache'
      });
      response.end(`Hello`);
      return;
    }
    response.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
    response.end('World');
  });

  // Without interception.
  {
    requests = [];
    const [text1, text2] = await page.evaluate(async url => {
      const response1 = await fetch(url, { method: 'OPTIONS' });
      const text1 = await response1.text();
      const response2 = await fetch(url, { method: 'GET' });
      const text2 = await response2.text();
      return [text1, text2];
    }, server.CROSS_PROCESS_PREFIX + '/something');
    expect.soft(text1).toBe('Hello');
    expect.soft(text2).toBe('World');
    // Preflight for OPTIONS, then OPTIONS, then GET without preflight.
    expect.soft(requests).toEqual(['OPTIONS:/something', 'OPTIONS:/something', 'GET:/something']);
  }
});

// Make sure this runs in a new context as preflight results could be cached.
it('RO-039 should not auto-intercept non-preflight OPTIONS with network interception', async ({ page, server, isAndroid, browserName, isBidi }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/20469' });
  it.fixme(isAndroid);

  await page.goto(server.EMPTY_PAGE);

  let requests = [];
  server.setRoute('/something', (request, response) => {
    requests.push(request.method + ':' + request.url);
    if (request.method === 'OPTIONS') {
      response.writeHead(200, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, DELETE',
        'Access-Control-Allow-Headers': '*',
        'Cache-Control': 'no-cache'
      });
      response.end(`Hello`);
      return;
    }
    response.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
    response.end('World');
  });

  // With interception.
  {
    await page.route('**/something', route => route.continue());

    requests = [];
    const [text1, text2] = await page.evaluate(async url => {
      const response1 = await fetch(url, { method: 'OPTIONS' });
      const text1 = await response1.text();
      const response2 = await fetch(url, { method: 'GET' });
      const text2 = await response2.text();
      return [text1, text2];
    }, server.CROSS_PROCESS_PREFIX + '/something');
    expect.soft(text1).toBe('Hello');
    expect.soft(text2).toBe('World');
    // Preflight for OPTIONS is auto-fulfilled, then OPTIONS, then GET without preflight.
    if (browserName === 'chromium' || isBidi)
      expect.soft(requests).toEqual(['OPTIONS:/something', 'GET:/something']);
    else
      expect.soft(requests).toEqual(['OPTIONS:/something', 'OPTIONS:/something', 'GET:/something']);
  }
});

it('RO-040 should support cors with POST', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  await page.route('**/cars', async route => {
    await route.fulfill({
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' },
      status: 200,
      body: JSON.stringify(['electric', 'gas']),
    });
  });
  const resp = await page.evaluate(async () => {
    const response = await fetch('https://example.com/cars', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      mode: 'cors',
      body: JSON.stringify({ 'number': 1 })
    });
    return response.json();
  });
  expect(resp).toEqual(['electric', 'gas']);
});

it('RO-041 should support cors with credentials', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  await page.route('**/cars', async route => {
    await route.fulfill({
      contentType: 'application/json',
      headers: {
        'Access-Control-Allow-Origin': server.PREFIX,
        'Access-Control-Allow-Credentials': 'true'
      },
      status: 200,
      body: JSON.stringify(['electric', 'gas']),
    });
  });
  const resp = await page.evaluate(async () => {
    const response = await fetch('https://example.com/cars', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      mode: 'cors',
      body: JSON.stringify({ 'number': 1 }),
      credentials: 'include'
    });
    return response.json();
  });
  expect(resp).toEqual(['electric', 'gas']);
});

it('RO-042 should not abort preflighted cross-origin redirect when a route is registered', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43242' },
}, async ({ page, server, isAndroid }) => {
  it.skip(isAndroid, 'No cross-process on Android');

  const allowCors = (request: http.IncomingMessage, response: http.ServerResponse) => {
    response.setHeader('Access-Control-Allow-Origin', request.headers.origin || '*');
    response.setHeader('Access-Control-Allow-Credentials', 'true');
    response.setHeader('Access-Control-Allow-Headers', 'x-app-version');
    if (request.method !== 'OPTIONS')
      return false;
    response.writeHead(204);
    response.end();
    return true;
  };
  server.setRoute('/download', (request, response) => {
    if (allowCors(request, response))
      return;
    response.writeHead(302, { location: `${server.PREFIX}/file` });
    response.end();
  });
  server.setRoute('/file', (request, response) => {
    if (allowCors(request, response))
      return;
    response.end('file contents');
  });

  await page.goto(server.EMPTY_PAGE);
  await page.route('**/never-matches', route => route.continue());
  const result = await page.evaluate(async url => {
    const response = await fetch(url, { credentials: 'include', headers: { 'X-App-Version': '1.2.3' } });
    return `${response.status} ${await response.text()}`;
  }, server.CROSS_PROCESS_PREFIX + '/download');
  expect(result).toBe('200 file contents');
});

it('RO-043 should reject cors with disallowed credentials', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  await page.route('**/cars', async route => {
    await route.fulfill({
      contentType: 'application/json',
      headers: {
        'Access-Control-Allow-Origin': server.PREFIX,
        // Should fail without this line below!
        // 'Access-Control-Allow-Credentials': 'true'
      },
      status: 200,
      body: JSON.stringify(['electric', 'gas']),
    });
  });
  let error = '';
  try {
    await page.evaluate(async () => {
      const response = await fetch('https://example.com/cars', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        mode: 'cors',
        body: JSON.stringify({ 'number': 1 }),
        credentials: 'include'
      });
      return response.json();
    });
  } catch (e) {
    error = e;
  }
  expect(error).toBeTruthy();
});

it('RO-044 should support cors for different methods', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  await page.route('**/cars', async (route, request) => {
    await route.fulfill({
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' },
      status: 200,
      body: JSON.stringify([request.method(), 'electric', 'gas']),
    });
  });
  // First POST
  {
    const resp = await page.evaluate(async () => {
      const response = await fetch('https://example.com/cars', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        mode: 'cors',
        body: JSON.stringify({ 'number': 1 })
      });
      return response.json();
    });
    expect(resp).toEqual(['POST', 'electric', 'gas']);
  }
  // Then DELETE
  {
    const resp = await page.evaluate(async () => {
      const response = await fetch('https://example.com/cars', {
        method: 'DELETE',
        headers: {},
        mode: 'cors',
        body: ''
      });
      return response.json();
    });
    expect(resp).toEqual(['DELETE', 'electric', 'gas']);
  }
});

it('RO-045 should support the times parameter with route matching', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43507' },
}, async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  function fetchBody() {
    return page.evaluate(() => fetch('/empty.html').then(response => response.text()));
  }

  const intercepted = [];
  await page.route('**/empty.html', route => {
    intercepted.push(1);
    void route.fulfill({ body: 'first' });
  }, { times: 1 });
  expect(await fetchBody()).toBe('first');
  await page.route('**/empty.html', route => route.fulfill({ body: 'second' }), { times: 1 });
  expect(await fetchBody()).toBe('second');
  await fetchBody();
  await fetchBody();
  expect(intercepted).toHaveLength(1);
});

it('RO-046 should work if handler with times parameter was removed from another handler', async ({ page, server }) => {
  const intercepted = [];
  const handler = async route => {
    intercepted.push('first');
    void route.continue();
  };
  await page.route('**/*', handler, { times: 1 });
  await page.route('**/*', async route => {
    intercepted.push('second');
    await page.unroute('**/*', handler);
    await route.fallback();
  });
  await page.goto(server.EMPTY_PAGE);
  expect(intercepted).toEqual(['second']);
  intercepted.length = 0;
  await page.goto(server.EMPTY_PAGE);
  expect(intercepted).toEqual(['second']);
});

it('RO-047 should support async handler w/ times', async ({ page, server }) => {
  await page.route('**/empty.html', async route => {
    await new Promise(f => setTimeout(f, 100));
    await route.fulfill({
      body: '<html>intercepted</html>',
      contentType: 'text/html'
    });
  }, { times: 1 });
  await page.goto(server.EMPTY_PAGE);
  await expect(page.locator('body')).toHaveText('intercepted');
  await page.goto(server.EMPTY_PAGE);
  await expect(page.locator('body')).not.toHaveText('intercepted');
});

it('RO-048 route abort with times: 1 should not affect second sequential fetch', async ({ page, server, browserName, browserMajorVersion }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41802' });
  it.skip(browserName === 'chromium' && browserMajorVersion < 155, 'Chromium drops a request that is intercepted while Fetch.disable is being processed; fix is not rolled yet');

  server.setRoute('/data', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });

  await page.goto(server.EMPTY_PAGE);
  await page.route('**/data', route => route.abort('timedout'), { times: 1 });

  const results = await page.evaluate(async () => {
    async function fetchOrHung(url: string) {
      const timeout = new Promise<string>(resolve => setTimeout(() => resolve('hung'), 3000));
      const request = fetch(url).then(r => String(r.status)).catch(() => 'aborted');
      return Promise.race([request, timeout]);
    }
    const first = await fetchOrHung('/data');
    const second = await fetchOrHung('/data');
    return [first, second];
  });

  expect(results).toEqual(['aborted', '200']);
});

it('RO-049 should contain raw request header', async ({ page, server }) => {
  let headers: any;
  await page.route('**/*', async route => {
    headers = await route.request().allHeaders();
    void route.continue();
  });
  await page.goto(server.PREFIX + '/empty.html');
  expect(headers.accept).toBeTruthy();
});

it('RO-050 should contain sec-fetch headers in route', async ({ page, server, browserName }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42620' });
  it.fail(browserName === 'chromium', 'Fetch.requestPaused fires before Chromium attaches Fetch Metadata headers');

  const secFetch = (headers: Record<string, string | string[] | undefined>) => Object.fromEntries(
      Object.entries(headers).filter(([name]) => name.toLowerCase().startsWith('sec-fetch-')));
  const modes = ['cors', 'no-cors', 'same-origin'];

  await page.goto(server.EMPTY_PAGE);

  const routed = new Map<string, { headers: any, allHeaders: any }>();
  await page.route('**/probe-*', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    routed.set(path, { headers: secFetch(request.headers()), allHeaders: secFetch(await request.allHeaders()) });
    void route.continue();
  });

  const [serverRequests] = await Promise.all([
    Promise.all(modes.map(mode => server.waitForRequest(`/probe-${mode}`))),
    page.evaluate(async modes => {
      for (const mode of modes)
        await (await fetch(`/probe-${mode}`, { mode: mode as RequestMode })).text();
    }, modes),
  ]);

  for (let i = 0; i < modes.length; i++) {
    const path = `/probe-${modes[i]}`;
    const onServer = secFetch(serverRequests[i].headers);
    // The server does receive the browser-computed Fetch Metadata.
    expect.soft(onServer, `${path} on server`).toEqual({
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': modes[i],
      'sec-fetch-dest': 'empty',
    });
    // The route handler should see the same headers.
    expect.soft(routed.get(path)!.headers, `${path} route.request().headers()`).toEqual(onServer);
    expect.soft(routed.get(path)!.allHeaders, `${path} route.request().allHeaders()`).toEqual(onServer);
  }
});

it('RO-051 should contain raw response header', async ({ page, server }) => {
  let request: any;
  await page.route('**/*', async route => {
    request = route.request();
    void route.continue();
  });
  await page.goto(server.PREFIX + '/empty.html');
  const response = await request.response();
  const headers = await response.allHeaders();
  expect(headers['content-type']).toBeTruthy();
});

it('RO-052 should contain raw response header after fulfill', async ({ page, server }) => {
  let request: any;
  await page.route('**/*', async route => {
    request = route.request();
    await route.fulfill({
      status: 200,
      body: 'Hello',
      contentType: 'text/html',
    });
  });
  await page.goto(server.PREFIX + '/empty.html');
  const response = await request.response();
  const headers = await response.allHeaders();
  expect(headers['content-type']).toBeTruthy();
});

for (const method of ['fulfill', 'continue', 'fallback', 'abort'] as const) {
  it(`RO-053 route.${method} should throw if called twice`, async ({ page, server }) => {
    let resolve;
    const resolvePromise = new Promise<Route>(f => resolve = f);
    await page.route('**/*', resolve);
    page.goto(server.PREFIX + '/empty.html').catch(() => {});
    const route = await resolvePromise;
    await route[method]();
    const e = await route[method]().catch(e => e);
    expect(e.message).toContain('Route is already handled!');
  });
}

it('RO-054 should intercept when postData is more than 1MB', async ({ page, server, isAndroid }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/22753' });
  it.fixme(isAndroid);

  await page.goto(server.EMPTY_PAGE);
  let interceptionCallback;
  const interceptionPromise = new Promise(x => interceptionCallback = x);
  const POST_BODY = '0'.repeat(2 * 1024 * 1024); // 2MB
  await page.route('**/404.html', async route => {
    await route.abort();
    interceptionCallback(route.request().postData());
  });
  await page.evaluate(POST_BODY => fetch('/404.html', {
    method: 'POST',
    body: POST_BODY,
  }).catch(e => {}), POST_BODY);
  expect(await interceptionPromise).toBe(POST_BODY);
});

it('RO-055 should be able to intercept every navigation to a page controlled by service worker', async ({ page, server, isElectron, browserName }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/33561' });
  it.skip(isElectron);

  let interceptions = 0;
  const URL = server.PREFIX + '/serviceworkers/bug-33561/index.html';
  await page.route(URL, async route => {
    ++interceptions;
    await route.continue();
  });

  await page.goto(URL);
  await page.evaluate(() => window['activationPromise']);
  await page.goto(URL);
  expect(interceptions).toBe(2);
});

it('RO-056 should respect URLPattern ignoreCase', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42918' });
  it.skip(globalThis.URLPattern === undefined, 'URLPattern is not supported in this environment');

  const intercepted: string[] = [];
  // @ts-ignore URLPattern is not in @types/node yet
  await page.route(new URLPattern(server.PREFIX + '/EMPTY.html', { ignoreCase: true }), route => {
    intercepted.push('ignoreCase');
    return route.fulfill({ body: 'mock' });
  });
  // @ts-ignore URLPattern is not in @types/node yet
  await page.route(new URLPattern(server.PREFIX + '/EMPTY.html'), route => {
    intercepted.push('caseSensitive');
    return route.fulfill({ body: 'mock' });
  });
  const response = await page.goto(server.EMPTY_PAGE);
  expect(await response!.text()).toBe('mock');
  expect(intercepted).toEqual(['ignoreCase']);
});

it('RO-212 should unroute with an equivalent URLPattern', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45273' } }, async ({ page, server }) => {
  it.skip(globalThis.URLPattern === undefined, 'URLPattern is not supported in this environment');

  const intercepted: string[] = [];
  const handler = route => {
    intercepted.push('empty');
    return route.fulfill({ body: 'mocked' });
  };
  // @ts-ignore URLPattern is not in @types/node yet
  await page.route(new URLPattern(server.PREFIX + '/empty.html'), handler);
  // @ts-ignore URLPattern is not in @types/node yet
  await page.route(new URLPattern(server.PREFIX + '/one-style.html'), route => {
    intercepted.push('style');
    return route.fulfill({ body: 'mocked-style' });
  });

  // Unrouting with a different URLPattern instance matching the same components should remove only that route.
  // @ts-ignore URLPattern is not in @types/node yet
  await page.unroute(new URLPattern(server.PREFIX + '/empty.html'), handler);

  const response = await page.goto(server.EMPTY_PAGE);
  expect(await response!.text()).not.toBe('mocked');
  expect(intercepted).toEqual([]);

  const styleResponse = await page.goto(server.PREFIX + '/one-style.html');
  expect(await styleResponse!.text()).toBe('mocked-style');
  expect(intercepted).toEqual(['style']);
});

it('RO-202 should continue a request reported while interception was disabled', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43619' },
}, async ({ page, server, isElectron }) => {
  it.skip(isElectron);

  await page.goto(server.PREFIX + '/serviceworkers/slow-fallback/sw.html');
  await page.evaluate(() => window['activationPromise']);

  const handler = route => route.fulfill({ body: 'mocked' });
  await page.route('**/never-requested', handler);
  await page.unroute('**/never-requested');
  // The service worker holds the request, so it reaches the network
  // after interception is enabled again.
  const requestPromise = page.waitForRequest('**/simple.json');
  const bodyPromise = page.evaluate(() => fetch('/simple.json').then(response => response.text()));
  await requestPromise;
  await page.route('**/never-requested', handler);
  expect(await bodyPromise).toBe('{"foo": "bar"}\n');
});

it('RO-203 should emit error and abort the request when the handler fails', async ({ page, server }) => {
  let reachedServer = false;
  server.setRoute('/blocked', (req, res) => {
    reachedServer = true;
    res.end('from server');
  });
  const errors: Error[] = [];
  page.on('error', error => errors.push(error));
  await page.route('**/blocked', async () => {
    throw new Error('handler failed');
  });
  await page.goto(server.EMPTY_PAGE);
  const result = await page.evaluate(() => fetch('/blocked').then(() => 'fetched', () => 'failed'));
  expect(result).toBe('failed');
  expect(errors.map(error => error.message)).toEqual(['handler failed']);
  expect(reachedServer).toBe(false);
});

it('RO-204 should not abort the request when the handler fails after it fulfilled the route', async ({ page, server }) => {
  const errors: Error[] = [];
  page.on('error', error => errors.push(error));
  await page.route('**/data', async route => {
    await route.fulfill({ body: 'mocked' });
    throw new Error('handler failed');
  });
  await page.goto(server.EMPTY_PAGE);
  const text = await page.evaluate(() => fetch('/data').then(response => response.text()));
  expect(text).toBe('mocked');
  await expect.poll(() => errors.map(error => error.message)).toEqual(['handler failed']);
});

it('RO-205 should run the next handler when the handler fails after fallback', async ({ page, server }) => {
  const errors: Error[] = [];
  page.on('error', error => errors.push(error));
  await page.route('**/data', route => route.fulfill({ body: 'from the next handler' }));
  await page.route('**/data', async route => {
    await route.fallback();
    throw new Error('handler failed');
  });
  await page.goto(server.EMPTY_PAGE);
  const text = await page.evaluate(() => fetch('/data').then(response => response.text()));
  expect(text).toBe('from the next handler');
  expect(errors.map(error => error.message)).toEqual(['handler failed']);
});
