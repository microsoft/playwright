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

import { test as it, expect } from './pageTest';
import type { Route } from 'playwright-core';
import type * as http from 'http';

it('RO-057 should work', async ({ page, server }) => {
  await page.route('**/*', route => route.continue());
  await page.goto(server.EMPTY_PAGE);
});

it('RO-058 should amend HTTP headers', async ({ page, server }) => {
  await page.route('**/*', route => {
    const headers = {
      ...route.request().headers(),
      FOO: 'bar'
    };
    void route.continue({ headers });
  });
  await page.goto(server.EMPTY_PAGE);
  const [request] = await Promise.all([
    server.waitForRequest('/sleep.zzz'),
    page.evaluate(() => fetch('/sleep.zzz'))
  ]);
  expect(request.headers['foo']).toBe('bar');
});

it('RO-059 should not allow to override unsafe HTTP headers', async ({ page, server, browserName, isAndroid, isElectron }) => {
  it.skip(isAndroid);
  let resolve;
  const routePromise = new Promise<Route>(f => resolve = f);
  await page.route('**/*', route => resolve(route));
  const serverRequestPromise = server.waitForRequest('/empty.html');
  page.goto(server.EMPTY_PAGE).catch(() => {});
  const route = await routePromise;
  await route.continue({
    headers: {
      ...route.request().headers(),
      host: 'bar',
      trailer: 'baz',
    }
  });
  const serverRequest = await serverRequestPromise;
  expect(serverRequest.headers['trailer']).toBe(undefined);
  expect(serverRequest.headers['host']).toBe(new URL(server.EMPTY_PAGE).host);
});

it('RO-060 should delete header with undefined value', async ({ page, server, browserName }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/13106' });

  await page.goto(server.PREFIX + '/empty.html');
  server.setRoute('/something', (request, response) => {
    response.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
    response.end('done');
  });
  let interceptedRequest;
  await page.route(server.PREFIX + '/something', async (route, request) => {
    interceptedRequest = request;
    const headers = await request.allHeaders();
    void route.continue({
      headers: {
        ...headers,
        foo: undefined
      }
    });
  });

  const [text, serverRequest] = await Promise.all([
    page.evaluate(async url => {
      const data = await fetch(url, {
        headers: {
          foo: 'a',
          bar: 'b',
        }
      });
      return data.text();
    }, server.PREFIX + '/something'),
    server.waitForRequest('/something')
  ]);
  expect(text).toBe('done');
  expect(interceptedRequest.headers()['foo']).toEqual(undefined);
  expect(serverRequest.headers.foo).toBeFalsy();
  expect(serverRequest.headers.bar).toBe('b');
});

it('RO-061 should amend method', async ({ page, server }) => {
  const sRequest = server.waitForRequest('/sleep.zzz');
  await page.goto(server.EMPTY_PAGE);
  await page.route('**/*', route => route.continue({ method: 'POST' }));
  const [request] = await Promise.all([
    server.waitForRequest('/sleep.zzz'),
    page.evaluate(() => fetch('/sleep.zzz'))
  ]);
  expect(request.method).toBe('POST');
  expect((await sRequest).method).toBe('POST');
});

it('RO-062 should override request url', async ({ page, server }) => {
  const serverRequest = server.waitForRequest('/global-var.html');
  await page.route('**/foo', route => {
    void route.continue({ url: server.PREFIX + '/global-var.html' });
  });
  const response = await page.goto(server.PREFIX + '/foo');
  expect(response.request().url()).toBe(server.PREFIX + '/global-var.html');
  expect(response.url()).toBe(server.PREFIX + '/global-var.html');
  expect(await page.evaluate(() => window['globalVar'])).toBe(123);
  expect((await serverRequest).method).toBe('GET');
});

it('RO-063 should not allow changing protocol when overriding url', async ({ page, server }) => {
  let resolve;
  const errorPromise = new Promise<Error|null>(f => resolve = f);
  await page.route('**/*', async route => {
    try {
      await route.continue({ url: 'file:///tmp/foo' });
      resolve(null);
    } catch (e) {
      resolve(e);
    }
  });
  page.goto(server.EMPTY_PAGE).catch(() => {});
  const error = await errorPromise;
  expect(error).toBeTruthy();
  expect(error.message).toContain('New URL must have same protocol as overridden URL');
});

it('RO-064 should not throw if request was cancelled by the page', async ({ page, server, isAndroid }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/28490' });
  it.fixme(isAndroid, 'net::ERR_CONNECTION_RESET');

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
  await route.continue(); // Should not throw.
});

it('RO-065 should override method along with url', async ({ page, server }) => {
  const request = server.waitForRequest('/empty.html');
  await page.route('**/foo', route => {
    void route.continue({
      url: server.EMPTY_PAGE,
      method: 'POST'
    });
  });
  await page.goto(server.PREFIX + '/foo');
  expect((await request).method).toBe('POST');
});

it('RO-066 should amend method on main request', async ({ page, server }) => {
  const request = server.waitForRequest('/empty.html');
  await page.route('**/*', route => route.continue({ method: 'POST' }));
  await page.goto(server.EMPTY_PAGE);
  expect((await request).method).toBe('POST');
});

it.describe('post data', () => {
  it('RO-067 should amend post data', async ({ page, server }) => {
    await page.goto(server.EMPTY_PAGE);
    await page.route('**/*', route => {
      void route.continue({ postData: 'doggo' });
    });
    const [serverRequest] = await Promise.all([
      server.waitForRequest('/sleep.zzz'),
      page.evaluate(() => fetch('/sleep.zzz', { method: 'POST', body: 'birdy' }))
    ]);
    expect((await serverRequest.postBody).toString('utf8')).toBe('doggo');
  });

  it('RO-068 should compute content-length from post data', async ({ page, server }) => {
    it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/16027' });
    await page.goto(server.EMPTY_PAGE);
    const data = 'a'.repeat(7500);
    await page.route('**/*', route => {
      const headers = route.request().headers();
      headers['content-type'] =  'application/json';
      void route.continue({ postData: data, headers });
    });
    const [serverRequest] = await Promise.all([
      server.waitForRequest('/sleep.zzz'),
      page.evaluate(() => fetch('/sleep.zzz', { method: 'PATCH', body: 'birdy' }))
    ]);
    expect((await serverRequest.postBody).toString('utf8')).toBe(data);
    expect(serverRequest.headers['content-length']).toBe(String(data.length));
    expect(serverRequest.headers['content-type']).toBe('application/json');
  });

  it('RO-069 should amend method and post data', async ({ page, server }) => {
    await page.goto(server.EMPTY_PAGE);
    await page.route('**/*', route => {
      void route.continue({ method: 'POST', postData: 'doggo' });
    });
    const [serverRequest] = await Promise.all([
      server.waitForRequest('/sleep.zzz'),
      page.evaluate(() => fetch('/sleep.zzz', { method: 'GET' }))
    ]);
    expect(serverRequest.method).toBe('POST');
    expect((await serverRequest.postBody).toString('utf8')).toBe('doggo');
  });

  it('RO-070 should amend utf8 post data', async ({ page, server }) => {
    await page.goto(server.EMPTY_PAGE);
    await page.route('**/*', route => {
      void route.continue({ postData: 'пушкин' });
    });
    const [serverRequest] = await Promise.all([
      server.waitForRequest('/sleep.zzz'),
      page.evaluate(() => fetch('/sleep.zzz', { method: 'POST', body: 'birdy' }))
    ]);
    expect(serverRequest.method).toBe('POST');
    expect((await serverRequest.postBody).toString('utf8')).toBe('пушкин');
  });

  it('RO-071 should amend longer post data', async ({ page, server }) => {
    await page.goto(server.EMPTY_PAGE);
    await page.route('**/*', route => {
      void route.continue({ postData: 'doggo-is-longer-than-birdy' });
    });
    const [serverRequest] = await Promise.all([
      server.waitForRequest('/sleep.zzz'),
      page.evaluate(() => fetch('/sleep.zzz', { method: 'POST', body: 'birdy' }))
    ]);
    expect(serverRequest.method).toBe('POST');
    expect((await serverRequest.postBody).toString('utf8')).toBe('doggo-is-longer-than-birdy');
  });

  it('RO-072 should amend binary post data', async ({ page, server }) => {
    await page.goto(server.EMPTY_PAGE);
    const arr = Array.from(Array(256).keys());
    await page.route('**/*', route => {
      void route.continue({ postData: Buffer.from(arr) });
    });
    const [serverRequest] = await Promise.all([
      server.waitForRequest('/sleep.zzz'),
      page.evaluate(() => fetch('/sleep.zzz', { method: 'POST', body: 'birdy' }))
    ]);
    expect(serverRequest.method).toBe('POST');
    const buffer = await serverRequest.postBody;
    expect(buffer.length).toBe(arr.length);
    for (let i = 0; i < arr.length; ++i)
      expect(arr[i]).toBe(buffer[i]);
  });

  it('RO-073 should use content-type from original request', async ({ page, server, browserName }) => {
    it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/16736' });

    await page.goto(server.EMPTY_PAGE);
    await page.route(`${server.PREFIX}/title.html`, route => route.continue({ postData: '{"b":2}' }));
    const [request] = await Promise.all([
      server.waitForRequest('/title.html'),
      page.evaluate(async url => {
        await fetch(url, {
          method: 'POST',
          body: '{"a":1}',
          headers: { 'content-type': 'application/json' },
        });
      }, `${server.PREFIX}/title.html`)
    ]);
    expect(request.headers['content-type']).toBe('application/json');
    expect((await request.postBody).toString('utf-8')).toBe('{"b":2}');
  });
});

it('RO-074 should work with Cross-Origin-Opener-Policy', async ({ page, server, browserName }) => {
  it.fail(browserName === 'webkit', 'https://github.com/microsoft/playwright/issues/8796');
  let serverHeaders;
  const serverRequests = [];
  server.setRoute('/empty.html', (req, res) => {
    serverRequests.push(req.url);
    serverHeaders ??= req.headers;
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // Note: without 'onload', Firefox sometimes does not fire the load event
    // over the protocol. The reason is unclear.
    res.end(`
      <div>Hello there!</div>
      <script>window.onload = () => console.log('onload')</script>
    `);
  });

  const intercepted = [];
  await page.route('**/*', (route, req) => {
    intercepted.push(req.url());
    void route.continue({
      headers: {
        foo: 'bar'
      }
    });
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
  expect(intercepted).toEqual([server.EMPTY_PAGE]);
  // There should be only one request to the server.
  if (browserName === 'webkit')
    expect(serverRequests).toEqual(['/empty.html', '/empty.html']);
  else
    expect(serverRequests).toEqual(['/empty.html']);
  expect(serverHeaders['foo']).toBe('bar');
  expect(page.url()).toBe(server.EMPTY_PAGE);
  await response.finished();
  expect(events).toEqual(['request', 'response', 'requestfinished']);
  expect(requests.size).toBe(1);
  expect(response.request().failure()).toBeNull();
});

it('RO-075 should not delete the origin header', async ({ page, server, isAndroid }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/13106' });
  it.skip(isAndroid, 'No cross-process on Android');

  await page.goto(server.PREFIX + '/empty.html');
  server.setRoute('/something', (request, response) => {
    response.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
    response.end('done');
  });
  let interceptedOrigin;
  await page.route(server.CROSS_PROCESS_PREFIX + '/something', async (route, request) => {
    const headers = await request.allHeaders();
    interceptedOrigin = headers.origin;
    delete headers['origin'];
    void route.continue({ headers });
  });

  const [text, serverRequest] = await Promise.all([
    page.evaluate(async url => {
      const data = await fetch(url);
      return data.text();
    }, server.CROSS_PROCESS_PREFIX + '/something'),
    server.waitForRequest('/something')
  ]);
  expect(text).toBe('done');
  expect(interceptedOrigin).toEqual(server.PREFIX);
  expect(serverRequest.headers.origin).toBe(server.PREFIX);
});

it('RO-076 should continue preload link requests', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/16745' });
  let intercepted = false;
  await page.route('**/one-style.css', route => {
    intercepted = true;
    void route.continue({
      headers: {
        ...route.request().headers(),
        'custom': 'value'
      }
    });
  });
  const [serverRequest] = await Promise.all([
    server.waitForRequest('/one-style.css'),
    page.goto(server.PREFIX + '/preload.html')
  ]);
  expect(serverRequest.headers['custom']).toBe('value');
  await page.waitForFunction(() => (window as any).preloadedStyles);
  expect(intercepted).toBe(true);
  const color = await page.evaluate(() => window.getComputedStyle(document.body).backgroundColor);
  expect(color).toBe('rgb(255, 192, 203)');
});

it('RO-077 should respect set-cookie in redirect response', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/35154' }
}, async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  await page.setContent('<a href="/set-cookie-redirect">Set cookie</a>');
  server.setRoute('/set-cookie-redirect', (request, response) => {
    response.writeHead(302, {
      'set-cookie': 'foo=bar;  max-age=36000',
      'location': '/empty.html'
    });
    response.end();
  });
  await page.route('**/set-cookie-redirect', route => {
    void route.continue({
      headers: {
        ...route.request().headers()
      }
    });
  });
  const serverRequestPromise = server.waitForRequest('/empty.html');
  await page.goto(server.PREFIX + '/set-cookie-redirect');
  const serverRequest = await serverRequestPromise;
  expect.soft(serverRequest.headers['cookie']).toBe('foo=bar');
  expect.soft(await page.evaluate(() => document.cookie)).toBe('foo=bar');
});

it('RO-078 continue should not propagate cookie override to redirects', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/35168' },
  ]
}, async ({ page, server, browserName }) => {
  server.setRoute('/set-cookie', (request, response) => {
    response.writeHead(200, { 'Set-Cookie': 'foo=bar;' });
    response.end();
  });
  await page.goto(server.PREFIX + '/set-cookie');
  expect(await page.evaluate(() => document.cookie)).toBe('foo=bar');
  server.setRedirect('/redirect', server.PREFIX + '/empty.html');
  await page.route('**/redirect', route => {
    void route.continue({
      headers: {
        ...route.request().headers(),
        cookie: 'override'
      }
    });
  });
  const [serverRequest] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.goto(server.PREFIX + '/redirect')
  ]);
  expect(serverRequest.headers['cookie']).toBe('foo=bar');
});

it('RO-079 continue should not override cookie', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/35168' },
  ]
}, async ({ page, server }) => {
  server.setRoute('/set-cookie', (request, response) => {
    response.writeHead(200, { 'Set-Cookie': 'foo=bar;' });
    response.end();
  });
  await page.goto(server.PREFIX + '/set-cookie');
  expect(await page.evaluate(() => document.cookie)).toBe('foo=bar');
  await page.route('**', route => {
    void route.continue({
      headers: {
        ...route.request().headers(),
        cookie: 'override',
        custom: 'value'
      }
    });
  });
  const [serverRequest] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.goto(server.EMPTY_PAGE)
  ]);
  // Original cookie from the browser's cookie jar should be sent.
  expect(serverRequest.headers['cookie']).toBe('foo=bar');
  expect(serverRequest.headers['custom']).toBe('value');
});

it('RO-080 continue with headers should send fresh cookie from the browser cookie store', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41428' },
  ]
}, async ({ page, server }) => {
  server.setRoute('/set-cookie', (request, response) => {
    response.writeHead(200, { 'Set-Cookie': 'foo=v1;' });
    response.end();
  });
  await page.goto(server.PREFIX + '/set-cookie');
  expect(await page.evaluate(() => document.cookie)).toBe('foo=v1');

  await page.route('**/empty.html', async route => {
    // Cookie store changes between interception and continuation.
    await page.context().addCookies([{ name: 'foo', value: 'v2', url: server.PREFIX }]);
    await route.continue({ headers: route.request().headers() });
  });

  const [serverRequest] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.goto(server.EMPTY_PAGE)
  ]);
  // The fresh cookie from the browser cookie store should be sent, not the stale captured value.
  expect(serverRequest.headers['cookie']).toBe('foo=v2');
});

it('RO-081 continue with headers should send fresh cookie after a redirect', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41428' },
  ]
}, async ({ page, server }) => {
  server.setRoute('/set-cookie', (request, response) => {
    response.writeHead(200, { 'Set-Cookie': 'foo=v1;' });
    response.end();
  });
  await page.goto(server.PREFIX + '/set-cookie');
  expect(await page.evaluate(() => document.cookie)).toBe('foo=v1');

  // The redirect updates the cookie before bouncing to the final destination.
  server.setRoute('/redirect', (request, response) => {
    response.writeHead(302, { 'Set-Cookie': 'foo=v2;', 'location': server.PREFIX + '/empty.html' });
    response.end();
  });

  await page.route('**/redirect', route => {
    void route.continue({ headers: route.request().headers() });
  });

  const [serverRequest] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.goto(server.PREFIX + '/redirect')
  ]);
  // The redirected request should carry the cookie updated by the redirect, not the stale captured value.
  expect(serverRequest.headers['cookie']).toBe('foo=v2');
});

it('RO-082 redirect after continue should be able to delete cookie', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/35168' },
  ]
}, async ({ page, server }) => {
  server.setRoute('/set-cookie', (request, response) => {
    response.writeHead(200, { 'Set-Cookie': 'foo=bar;' });
    response.end();
  });
  await page.goto(server.PREFIX + '/set-cookie');
  expect(await page.evaluate(() => document.cookie)).toBe('foo=bar');

  server.setRoute('/delete-cookie', (request, response) => {
    response.writeHead(200, { 'Set-Cookie': 'foo=bar; expires=Thu, 01 Jan 1970 00:00:00 GMT' });
    response.end();
  });
  server.setRedirect('/redirect', '/delete-cookie');
  await page.route('**/redirect', route => {
    void route.continue({
      headers: {
        ...route.request().headers(),
      }
    });
  });
  await page.goto(server.PREFIX + '/redirect');
  const [serverRequest] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.goto(server.EMPTY_PAGE)
  ]);
  expect(serverRequest.headers['cookie']).toBeFalsy();
});

it('RO-083 continue should propagate headers to redirects', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/28758' },
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/32045' },
  ]
}, async ({ page, server }) => {
  await server.setRedirect('/redirect', '/empty.html');
  await page.route('**/redirect', route => {
    void route.continue({
      headers: {
        ...route.request().headers(),
        custom: 'value'
      }
    });
  });
  const [serverRequest] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.goto(server.PREFIX + '/redirect')
  ]);
  expect(serverRequest.headers['custom']).toBe('value');
});

it('RO-084 continue should drop content-length on redirects', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/36029' }
}, async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);

  await server.setRedirect('/redirect', '/empty.html');
  await page.route('**/redirect', route => {
    void route.continue({
      headers: {
        ...route.request().headers(),
        custom: 'value'
      }
    });
  });
  const [serverRequest] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.evaluate(url => fetch(url, { method: 'POST', body: 'foo' }), server.PREFIX + '/redirect')
  ]);
  expect.soft(serverRequest.method).toBe('GET');
  expect.soft(serverRequest.headers['content-length']).toBeUndefined();
  expect.soft(serverRequest.headers['content-type']).toBeUndefined();
  expect.soft(serverRequest.headers['custom']).toBe('value');
});

it('RO-085 redirected requests should report overridden headers', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/31351' },
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/32045' },
  ]
}, async ({ page, server }) => {
  await server.setRedirect('/redirect', '/empty.html');
  await page.route('**/redirect', route => {
    const headers = route.request().headers();
    headers['custom'] = 'value';
    void route.fallback({ headers });
  });

  const [serverRequest, response] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.goto(server.PREFIX + '/redirect')
  ]);
  expect(serverRequest.headers['custom']).toBe('value');
  expect(response.request().url()).toBe(server.EMPTY_PAGE);
  expect(response.request().headers()['custom']).toBe('value');
  expect((await response.request().allHeaders())['custom']).toBe('value');
});

it('RO-086 continue should delete headers on redirects', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/13106' },
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/32045' },
  ]
}, async ({ page, server }) => {
  await page.goto(server.PREFIX + '/empty.html');
  server.setRoute('/something', (request, response) => {
    response.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
    response.end('done');
  });
  await server.setRedirect('/redirect', '/something');
  await page.route('**/redirect', route => {
    void route.continue({
      headers: {
        ...route.request().headers(),
        foo: undefined
      }
    });
  });
  const [text, serverRequest] = await Promise.all([
    page.evaluate(async url => {
      const data = await fetch(url, {
        headers: {
          foo: 'a',
        }
      });
      return data.text();
    }, server.PREFIX + '/redirect'),
    server.waitForRequest('/something')
  ]);
  expect(text).toBe('done');
  expect(serverRequest.headers.foo).toBeFalsy();
});

it('RO-087 propagate headers same origin redirect', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/13106' },
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/32045' },
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/35154' },
  ]
}, async ({ page, server }) => {
  await page.goto(server.PREFIX + '/empty.html');
  let resolve;
  const serverRequestPromise = new Promise<http.IncomingMessage>(f => resolve = f);
  server.setRoute('/something', (request, response) => {
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'Access-Control-Allow-Origin': server.PREFIX,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, DELETE',
        'Access-Control-Allow-Headers': 'authorization,cookie,custom',
      });
      response.end();
      return;
    }
    resolve(request);
    response.writeHead(200, { });
    response.end('done');
  });
  await server.setRedirect('/redirect', '/something');
  await page.evaluate(() => document.cookie = 'a=b');
  const text = await page.evaluate(async url => {
    const data = await fetch(url, {
      headers: {
        authorization: 'credentials',
        custom: 'foo'
      },
      credentials: 'include',
    });
    return data.text();
  }, server.PREFIX + '/redirect');
  expect(text).toBe('done');
  const serverRequest = await serverRequestPromise;
  expect.soft(serverRequest.headers['authorization']).toBe('credentials');
  expect.soft(serverRequest.headers['cookie']).toBe('a=b');
  expect.soft(serverRequest.headers['custom']).toBe('foo');
});

it('RO-088 propagate headers cross origin', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/13106' },
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/32045' },
  ]
}, async ({ page, server }) => {
  await page.goto(server.PREFIX + '/empty.html');
  let resolve;
  const serverRequestPromise = new Promise<http.IncomingMessage>(f => resolve = f);
  server.setRoute('/something', (request, response) => {
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'Access-Control-Allow-Origin': server.PREFIX,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, DELETE',
        'Access-Control-Allow-Headers': 'authorization,custom',
      });
      response.end();
      return;
    }
    resolve(request);
    response.writeHead(200, {
      'Access-Control-Allow-Origin': server.PREFIX,
      'Access-Control-Allow-Credentials': 'true',
    });
    response.end('done');
  });
  const text = await page.evaluate(async url => {
    const data = await fetch(url, {
      headers: {
        authorization: 'credentials',
        custom: 'foo'
      },
      credentials: 'include',
    });
    return data.text();
  }, server.CROSS_PROCESS_PREFIX + '/something');
  expect(text).toBe('done');
  const serverRequest = await serverRequestPromise;
  expect.soft(serverRequest.headers['authorization']).toBe('credentials');
  expect.soft(serverRequest.headers['custom']).toBe('foo');
});

for (const intercept of [false, true]) {
  it(`RO-089 propagate headers cross origin redirect${intercept ? ' with interception' : ''}`, {
    annotation: [
      { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/13106' },
      { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/32045' },
      { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/35154' },
      { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44943' },
    ]
  }, async ({ page, server, isAndroid }) => {
    it.fixme(isAndroid, 'receives authorization:credentials header');

    await page.goto(server.PREFIX + '/empty.html');
    if (intercept)
      await page.route('**/*', route => route.continue());
    let resolve;
    const serverRequestPromise = new Promise<http.IncomingMessage>(f => resolve = f);
    server.setRoute('/something', (request, response) => {
      if (request.method === 'OPTIONS') {
        response.writeHead(204, {
          'Access-Control-Allow-Origin': server.PREFIX,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, DELETE',
          'Access-Control-Allow-Headers': 'authorization,cookie,custom',
        });
        response.end();
        return;
      }
      resolve(request);
      response.writeHead(200, {
        'Access-Control-Allow-Origin': server.PREFIX,
        'Access-Control-Allow-Credentials': 'true',
      });
      response.end('done');
    });
    server.setRoute('/redirect', (request, response) => {
      response.writeHead(301, { location: `${server.CROSS_PROCESS_PREFIX}/something` });
      response.end();
    });
    await page.evaluate(() => document.cookie = 'a=b');
    const text = await page.evaluate(async url => {
      const data = await fetch(url, {
        headers: {
          authorization: 'credentials',
          custom: 'foo'
        },
        credentials: 'include',
      });
      return data.text();
    }, server.PREFIX + '/redirect');
    expect(text).toBe('done');
    const serverRequest = await serverRequestPromise;
    // Authorization header not propagated to cross-origin redirect.
    expect.soft(serverRequest.headers['authorization']).toBeFalsy();
    expect.soft(serverRequest.headers['cookie']).toBeFalsy();
    expect.soft(serverRequest.headers['custom']).toBe('foo');
  });
}

it('RO-090 propagate headers cross origin redirect after interception', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/13106' },
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/32045' },
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/35154' },
  ]
}, async ({ page, server, browserName, isAndroid }) => {
  it.skip(isAndroid, 'No cross-process on Android');

  await page.goto(server.PREFIX + '/empty.html');
  let resolve;
  const serverRequestPromise = new Promise<http.IncomingMessage>(f => resolve = f);
  server.setRoute('/something', (request, response) => {
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'Access-Control-Allow-Origin': server.PREFIX,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, DELETE',
        'Access-Control-Allow-Headers': 'authorization,cookie,custom',
      });
      response.end();
      return;
    }
    resolve(request);
    response.writeHead(200, {
      'Access-Control-Allow-Origin': server.PREFIX,
      'Access-Control-Allow-Credentials': 'true',
    });
    response.end('done');
  });
  server.setRoute('/redirect', (request, response) => {
    response.writeHead(301, { location: `${server.CROSS_PROCESS_PREFIX}/something` });
    response.end();
  });
  await page.evaluate(() => document.cookie = 'a=b');
  await page.route('**/redirect', async route => {
    await route.continue({
      headers: {
        ...route.request().headers(),
        authorization: 'credentials',
        custom: 'foo'
      }
    });
  });
  const text = await page.evaluate(async url => {
    const data = await fetch(url, {
      headers: {
        authorization: 'none',
      },
      credentials: 'include',
    });
    return data.text();
  }, server.PREFIX + '/redirect');
  expect(text).toBe('done');
  const serverRequest = await serverRequestPromise;
  if (browserName === 'webkit')
    expect.soft(serverRequest.headers['authorization']).toBeFalsy();
  else
    expect.soft(serverRequest.headers['authorization']).toBe('credentials');
  expect.soft(serverRequest.headers['cookie']).toBeFalsy();
  expect.soft(serverRequest.headers['custom']).toBe('foo');
});

it('RO-091 continue should pass on 307 cross-origin redirect', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41690' }
}, async ({ page, server, isAndroid }) => {
  it.skip(isAndroid, 'No cross-process on Android');

  server.setRoute('/final', (request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<!doctype html><title>final</title><p>ok</p>');
  });
  // Cross-origin 307 redirect that preserves the POST method.
  server.setRoute('/redirect307', (request, response) => {
    response.writeHead(307, { location: `${server.PREFIX}/final` });
    response.end();
  });

  await page.goto(server.PREFIX + '/empty.html');
  await page.setContent(`
    <form id="f" method="POST" action="${server.CROSS_PROCESS_PREFIX}/redirect307">
      <input type="submit">
    </form>`);

  await page.route('**/*', route => route.continue());
  await Promise.all([
    page.waitForURL(`${server.PREFIX}/final`),
    page.locator('input').click(),
  ]);
  await expect(page.locator('p')).toHaveText('ok');
});

it('RO-092 should intercept css variable with background url', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/19158' });

  server.setRoute('/test.html', (request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end(`
    <style>
      @keyframes JNDzq {
        0% { background-position: 0 0 }
        to { background-position: 100 0 }
      }
      div {
        --background: url(/pptr.png);
        background-image: var(--background);
        animation: JNDzq 1s linear infinite;
      }
    </style>
    <div>Yo!</div>`);
  });
  let interceptCallback;
  const interceptPromise = new Promise(f => interceptCallback = f);
  let interceptedRequests = 0;
  await page.route(server.PREFIX + '/pptr.png', async (route, request) => {
    ++interceptedRequests;
    interceptCallback();
    void route.continue();
  });
  await page.goto(server.PREFIX + '/test.html');
  expect(await page.locator('div').textContent()).toBe('Yo!');
  await interceptPromise;
  await page.waitForTimeout(1000);
  expect(interceptedRequests).toBe(1);
});

it('RO-093 continue should not change multipart/form-data body', async ({ page, server, browserName }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/19158' });
  await page.goto(server.EMPTY_PAGE);
  server.setRoute('/upload', (request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/plain' });
    response.end('done');
  });
  async function sendFormData() {
    const reqPromise = server.waitForRequest('/upload');
    const status = await page.evaluate(async () => {
      const newFile = new File(['file content'], 'file.txt');
      const formData = new FormData();
      formData.append('file', newFile);
      const response = await fetch('/upload', {
        method: 'POST',
        credentials: 'include',
        body: formData,
      });
      return response.status;
    });
    const req = await reqPromise;
    expect(status).toBe(200);
    return req;
  }
  const reqBefore = await sendFormData();
  await page.route('**/*', async route => {
    await route.continue();
  });
  const reqAfter = await sendFormData();
  const fileContent = [
    'Content-Disposition: form-data; name=\"file\"; filename=\"file.txt\"',
    'Content-Type: application/octet-stream',
    '',
    'file content',
    '------'].join('\r\n');
  expect.soft((await reqBefore.postBody).toString('utf8')).toContain(fileContent);
  expect.soft((await reqAfter.postBody).toString('utf8')).toContain(fileContent);
});

it('RO-094 should not forward Host header on cross-origin redirect', {
  annotation: {
    type: 'issue',
    description: 'https://github.com/microsoft/playwright/issues/36719'
  }
}, async ({ page, server, browserName }) => {
  const redirectTargetPath = '/final';
  const redirectSourcePath = '/redirect';

  let redirectedHost: string | undefined;
  server.setRoute(redirectTargetPath, (req, res) => {
    redirectedHost = req.headers['host'];
    res.end('OK');
  });

  let firstHost: string | undefined;
  server.setRoute(redirectSourcePath, (req, res) => {
    firstHost = req.headers['host'];
    res.writeHead(302, { location: `${server.CROSS_PROCESS_PREFIX}${redirectTargetPath}` });
    res.end();
  });

  await page.route('**/*', async route => {
    const headers = route.request().headers();
    if (browserName === 'firefox')
      expect(headers).toHaveProperty('host');
    else
      expect(headers).not.toHaveProperty('host');
    await route.continue({ headers });
  });

  const response = await page.goto(server.PREFIX + redirectSourcePath);
  expect(response.status()).toBe(200);
  expect(firstHost).toBe(new URL(server.PREFIX).host);
  expect(redirectedHost).toBe(new URL(server.CROSS_PROCESS_PREFIX).host);
});

it('RO-095 postData should return empty string when overriding body with empty string', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  await page.route('**/*', route => {
    void route.continue({ postData: '' });
  });
  const [request] = await Promise.all([
    page.waitForRequest('**'),
    page.evaluate(({ url }) => fetch(url, { method: 'POST', body: 'original' }), { url: server.PREFIX + '/sleep.zzz' }),
  ]);
  expect(request.postData()).toBe('');
});
