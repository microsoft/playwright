/**
 * Copyright (c) Microsoft Corporation. All rights reserved.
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

import type { LookupAddress } from 'dns';
import formidable from 'formidable';
import fs from 'fs';
import http from 'http';
import type { IncomingMessage } from 'http';
import https from 'https';
import { pipeline } from 'stream';
import zlib from 'zlib';
import { contextTest as it, expect } from '../config/browserTest';
import { suppressCertificateWarning } from '../config/utils';
import { kTargetClosedErrorMessage } from '../config/errors';
import { TestServer } from '../config/testserver';

it.skip(({ mode }) => mode !== 'default');

const __testHookLookup = (hostname: string): LookupAddress[] => {
  if (hostname === 'localhost' || hostname.endsWith('playwright.dev'))
    return [{ address: '127.0.0.1', family: 4 }];
  else
    throw new Error(`Failed to resolve hostname: ${hostname}`);
};

it('FE-088 get should work @smoke', async ({ context, server, mode }) => {
  const response = await context.request.get(server.PREFIX + '/simple.json');
  expect(response.url()).toBe(server.PREFIX + '/simple.json');
  expect(response.status()).toBe(200);
  expect(response.statusText()).toBe('OK');
  expect(response.ok()).toBeTruthy();
  expect(response.headers()['content-type']).toBe('application/json; charset=utf-8');
  expect(response.headersArray()).toContainEqual({ name: 'Content-Type', value: 'application/json; charset=utf-8' });
  expect(await response.text()).toBe('{"foo": "bar"}\n');
});

it('FE-089 fetch should work', async ({ context, server }) => {
  const response = await context.request.fetch(server.PREFIX + '/simple.json');
  expect(response.url()).toBe(server.PREFIX + '/simple.json');
  expect(response.status()).toBe(200);
  expect(response.statusText()).toBe('OK');
  expect(response.ok()).toBeTruthy();
  expect(response.headers()['content-type']).toBe('application/json; charset=utf-8');
  expect(response.headersArray()).toContainEqual({ name: 'Content-Type', value: 'application/json; charset=utf-8' });
  expect(await response.text()).toBe('{"foo": "bar"}\n');
});

it('FE-090 should return timing', async ({ context }) => {
  // Create a fresh server to guarantee a new connection, because keep-alive
  // sockets from other tests do not have dns/connect timings.
  const httpServer = http.createServer((req, res) => res.end('Hello'));
  const port = await new Promise<number>(resolve => httpServer.listen(0, () => resolve((httpServer.address() as any).port)));
  try {
    const response = await context.request.get(`http://localhost:${port}/`);
    expect(response.ok()).toBeTruthy();
    const timing = response.timing();
    expect(timing.startTime).toBeCloseTo(Date.now(), -4);
    expect(timing.domainLookupStart).toBe(0);
    expect(timing.domainLookupEnd).toBeGreaterThanOrEqual(timing.domainLookupStart);
    expect(timing.connectStart).toBe(timing.domainLookupEnd);
    expect(timing.secureConnectionStart).toBe(-1);
    expect(timing.connectEnd).toBeGreaterThanOrEqual(timing.connectStart);
    expect(timing.requestStart).toBe(timing.connectEnd);
    expect(timing.responseStart).toBeGreaterThanOrEqual(timing.requestStart);
    expect(timing.responseEnd).toBeGreaterThanOrEqual(timing.responseStart);
    expect(timing.responseEnd).toBeLessThan(60_000);
  } finally {
    await new Promise(resolve => httpServer.close(resolve));
  }
});

it('FE-091 should return timing for https', async ({ context }) => {
  // Create a fresh server to guarantee a new connection, because keep-alive
  // sockets from other tests do not have dns/connect timings.
  const httpsServer = https.createServer(await TestServer.certOptions(), (req, res) => res.end('Hello'));
  const port = await new Promise<number>(resolve => httpsServer.listen(0, () => resolve((httpsServer.address() as any).port)));
  try {
    const response = await context.request.get(`https://localhost:${port}/`, { ignoreHTTPSErrors: true });
    expect(response.ok()).toBeTruthy();
    const timing = response.timing();
    expect(timing.startTime).toBeCloseTo(Date.now(), -4);
    expect(timing.domainLookupStart).toBe(0);
    expect(timing.domainLookupEnd).toBeGreaterThanOrEqual(timing.domainLookupStart);
    expect(timing.connectStart).toBe(timing.domainLookupEnd);
    expect(timing.secureConnectionStart).toBeGreaterThanOrEqual(timing.connectStart);
    expect(timing.connectEnd).toBeGreaterThanOrEqual(timing.secureConnectionStart);
    expect(timing.requestStart).toBe(timing.connectEnd);
    expect(timing.responseStart).toBeGreaterThanOrEqual(timing.requestStart);
    expect(timing.responseEnd).toBeGreaterThanOrEqual(timing.responseStart);
  } finally {
    await new Promise(resolve => httpsServer.close(resolve));
  }
});

it('FE-092 should throw on network error', async ({ context, server }) => {
  server.setRoute('/test', (req, res) => {
    req.socket.destroy();
  });
  const error = await context.request.get(server.PREFIX + '/test').catch(e => e);
  expect(error.message).toContain('socket hang up');
});

it('FE-093 should throw on network error after redirect', async ({ context, server }) => {
  server.setRedirect('/redirect', '/test');
  server.setRoute('/test', (req, res) => {
    req.socket.destroy();
  });
  const error = await context.request.get(server.PREFIX + '/redirect').catch(e => e);
  expect(error.message).toContain('socket hang up');
});

it('FE-094 should throw on network error when sending body', async ({ context, server }) => {
  server.setRoute('/test', (req, res) => {
    res.writeHead(200, {
      'content-length': 4096,
      'content-type': 'text/html',
    });
    res.write('<title>A');
    res.uncork();
    req.socket.destroy();
  });
  const error = await context.request.get(server.PREFIX + '/test').catch(e => e);
  expect(error.message).toContain('aborted');
});

it('FE-095 should throw on network error when sending body after redirect', async ({ context, server }) => {
  server.setRedirect('/redirect', '/test');
  server.setRoute('/test', (req, res) => {
    res.writeHead(200, {
      'content-length': 4096,
      'content-type': 'text/html',
    });
    res.write('<title>A');
    res.uncork();
    req.socket.destroy();
  });
  const error = await context.request.get(server.PREFIX + '/redirect').catch(e => e);
  expect(error.message).toContain('aborted');
});

it('FE-096 should add session cookies to request', async ({ context, server }) => {
  await context.addCookies([{
    name: 'username',
    value: 'John Doe',
    domain: '.my.playwright.dev',
    path: '/',
    expires: -1,
    httpOnly: false,
    secure: false,
    sameSite: 'Lax',
  }]);
  const [req] = await Promise.all([
    server.waitForRequest('/simple.json'),
    context.request.get(`http://www.my.playwright.dev:${server.PORT}/simple.json`, {
      __testHookLookup
    } as any),
  ]);
  expect(req.headers.cookie).toEqual('username=John Doe');
});

it('FE-097 should filter cookies by domain', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/36069' }
}, async ({ context, server }) => {
  await context.addCookies([{
    name: 'first',
    value: '1',
    domain: 'playwright.dev',
    path: '/',
    expires: -1,
    httpOnly: false,
    secure: false,
    sameSite: 'Lax',
  }, {
    name: 'second',
    value: '2',
    domain: '.playwright.dev',
    path: '/',
    expires: -1,
    httpOnly: false,
    secure: false,
    sameSite: 'Lax',
  }]);
  const [req] = await Promise.all([
    server.waitForRequest('/simple.json'),
    context.request.get(`http://my.playwright.dev:${server.PORT}/simple.json`, {
      __testHookLookup
    } as any),
  ]);
  expect(req.headers.cookie).toEqual('second=2');
});

for (const method of ['fetch', 'delete', 'get', 'head', 'patch', 'post', 'put'] as const) {
  it(`FE-098 ${method} should support params passed as object`, async ({ context, server }) => {
    const url = new URL(server.EMPTY_PAGE);
    url.searchParams.set('param1', 'value1');
    url.searchParams.set('парам2', 'знач2');

    const [request, response] = await Promise.all([
      server.waitForRequest(url.pathname + url.search),
      context.request[method](server.EMPTY_PAGE, {
        params: {
          'param1': 'value1',
          'парам2': 'знач2',
        }
      }),
    ]);

    const requestParams = new URLSearchParams(request.url.slice(request.url.indexOf('?')));
    expect(requestParams.get('param1')).toEqual('value1');
    expect(requestParams.get('парам2')).toBe('знач2');

    const responseParams = new URL(response.url()).searchParams;
    expect(responseParams.get('param1')).toEqual('value1');
    expect(responseParams.get('парам2')).toBe('знач2');
  });

  it(`FE-099 ${method} should support params passed as URLSearchParams`, async ({ context, server }) => {
    const url = new URL(server.EMPTY_PAGE);
    const searchParams = new URLSearchParams();
    searchParams.append('param1', 'value1');
    searchParams.append('param1', 'value2');
    searchParams.set('парам2', 'знач2');

    const [request, response] = await Promise.all([
      server.waitForRequest(url.pathname + '?' + searchParams),
      context.request[method](server.EMPTY_PAGE, { params: searchParams }),
    ]);

    const requestParams = new URLSearchParams(request.url.slice(request.url.indexOf('?')));
    expect(requestParams.getAll('param1')).toEqual(['value1', 'value2']);
    expect(requestParams.get('парам2')).toBe('знач2');

    const responseParams = new URL(response.url()).searchParams;
    expect(responseParams.getAll('param1')).toEqual(['value1', 'value2']);
    expect(responseParams.get('парам2')).toBe('знач2');
  });

  it(`FE-100 ${method} should support params passed as string`, async ({ context, server }) => {
    const url = new URL(server.EMPTY_PAGE);
    const params = '?param1=value1&param1=value2&парам2=знач2';

    const [request, response] = await Promise.all([
      server.waitForRequest(url.pathname + encodeURI(params)),
      context.request[method](server.EMPTY_PAGE, { params }),
    ]);

    const requestParams = new URLSearchParams(request.url.slice(request.url.indexOf('?')));
    expect(requestParams.getAll('param1')).toEqual(['value1', 'value2']);
    expect(requestParams.get('парам2')).toBe('знач2');

    const responseParams = new URL(response.url()).searchParams;
    expect(responseParams.getAll('param1')).toEqual(['value1', 'value2']);
    expect(responseParams.get('парам2')).toBe('знач2');
  });

  it(`FE-101 ${method} should append string and URLSearchParams params to the URL query`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43210' },
  }, async ({ context, server }) => {
    for (const params of ['q=cat', '?q=cat', new URLSearchParams({ q: 'cat' })]) {
      const [request] = await Promise.all([
        server.waitForRequest('/empty.html?page=2&q=cat'),
        context.request[method](server.EMPTY_PAGE + '?page=2', { params }),
      ]);
      expect(request.url).toBe('/empty.html?page=2&q=cat');
    }
  });

  it(`FE-102 ${method} should support failOnStatusCode`, async ({ context, server }) => {
    const error = await context.request[method](server.PREFIX + '/does-not-exist.html', {
      failOnStatusCode: true
    }).catch(e => e);
    expect(error.message).toContain('404 Not Found');
    if (method !== 'head')
      expect(error.message).toContain('Response text:\nFile not found:');
  });

  it(`FE-103 ${method}should support ignoreHTTPSErrors option`, async ({ context, httpsServer }) => {
    const response = await context.request[method](httpsServer.EMPTY_PAGE, { ignoreHTTPSErrors: true });
    expect(response.status()).toBe(200);
  });
}

it('FE-104 should not add context cookie if cookie header passed as a parameter', async ({ context, server }) => {
  await context.addCookies([{
    name: 'username',
    value: 'John Doe',
    domain: '.my.playwright.dev',
    path: '/',
    expires: -1,
    httpOnly: false,
    secure: false,
    sameSite: 'Lax',
  }]);
  const [req] = await Promise.all([
    server.waitForRequest('/empty.html'),
    context.request.get(`http://www.my.playwright.dev:${server.PORT}/empty.html`, {
      headers: {
        'Cookie': 'foo=bar'
      },
      __testHookLookup
    } as any),
  ]);
  expect(req.headers.cookie).toEqual('foo=bar');
});

it('FE-105 should follow redirects', async ({ context, server }) => {
  server.setRedirect('/redirect1', '/redirect2');
  server.setRedirect('/redirect2', '/simple.json');
  await context.addCookies([{
    name: 'username',
    value: 'John Doe',
    domain: '.my.playwright.dev',
    path: '/',
    expires: -1,
    httpOnly: false,
    secure: false,
    sameSite: 'Lax',
  }]);
  const [req, response] = await Promise.all([
    server.waitForRequest('/simple.json'),
    context.request.get(`http://www.my.playwright.dev:${server.PORT}/redirect1`, { __testHookLookup } as any),
  ]);
  expect(req.headers.cookie).toEqual('username=John Doe');
  expect(response.url()).toBe(`http://www.my.playwright.dev:${server.PORT}/simple.json`);
  expect(await response.json()).toEqual({ foo: 'bar' });
});

it('FE-106 should follow redirects correctly when Location header contains UTF-8 characters', async ({ context, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/30903' });
  server.setRoute('/redirect', (req, res) => {
    // Node.js only allows US-ASCII, so we can't send invalid headers directly. Sending it as a raw response instead.
    res.socket.write('HTTP/1.1 301 Moved Permanently\r\n');
    res.socket.write(`Location: ${server.PREFIX}/empty.html?message=マスクПривет\r\n`);
    res.socket.write('\r\n');
    res.socket.uncork();
    res.socket.end();
  });
  const response = await context.request.get(server.PREFIX + '/redirect');
  expect(response.url()).toBe(server.PREFIX + '/empty.html?' + new URLSearchParams({ message: 'マスクПривет' }));
});

it('FE-107 should add cookies from Set-Cookie header', async ({ context, page, server }) => {
  server.setRoute('/setcookie.html', (req, res) => {
    res.setHeader('Set-Cookie', ['session=value', 'foo=bar; max-age=3600']);
    res.end();
  });
  await context.request.get(server.PREFIX + '/setcookie.html');
  const cookies = await context.cookies();
  expect(new Set(cookies.map(c => ({ name: c.name, value: c.value })))).toEqual(new Set([
    {
      name: 'session',
      value: 'value'
    },
    {
      name: 'foo',
      value: 'bar'
    },
  ]));
  await page.goto(server.EMPTY_PAGE);
  expect((await page.evaluate(() => document.cookie)).split(';').map(s => s.trim()).sort()).toEqual(['foo=bar', 'session=value']);
});

it('FE-108 page.request.addCookies should add cookies to the browser context', async ({ context, page, server }) => {
  await page.request.addCookies([
    { name: 'a', value: 'b', url: server.EMPTY_PAGE },
    { name: 'c', value: 'd', domain: 'localhost', path: '/', expires: Date.now() / 1000 + 3600 },
  ]);
  expect((await context.cookies()).map(c => ({ name: c.name, value: c.value })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
    { name: 'a', value: 'b' },
    { name: 'c', value: 'd' },
  ]);
  const [req] = await Promise.all([
    server.waitForRequest('/empty.html'),
    context.request.get(server.EMPTY_PAGE),
  ]);
  expect(req.headers.cookie.split(';').map(s => s.trim()).sort()).toEqual(['a=b', 'c=d']);
  await page.goto(server.EMPTY_PAGE);
  expect((await page.evaluate(() => document.cookie)).split(';').map(s => s.trim()).sort()).toEqual(['a=b', 'c=d']);
});

it('FE-109 page.request.cookies should return browser context cookies', async ({ context, page, server }) => {
  await context.addCookies([
    { name: 'a', value: 'b', url: server.EMPTY_PAGE },
    { name: 'c', value: 'd', domain: 'example.com', path: '/' },
  ]);
  expect((await page.request.cookies()).map(c => c.name).sort()).toEqual(['a', 'c']);
  expect((await page.request.cookies(server.EMPTY_PAGE)).map(c => c.name)).toEqual(['a']);
  expect(await page.request.cookies(server.EMPTY_PAGE)).toEqual(await context.cookies(server.EMPTY_PAGE));
});

it('FE-110 page.request.clearCookies should clear browser context cookies', async ({ context, page, server }) => {
  await context.addCookies([
    { name: 'a', value: 'b', url: server.EMPTY_PAGE },
    { name: 'c', value: 'd', url: server.EMPTY_PAGE },
  ]);
  await page.request.clearCookies({ name: 'a' });
  expect((await context.cookies()).map(c => c.name)).toEqual(['c']);
  await page.request.clearCookies();
  expect(await context.cookies()).toEqual([]);
  const [req] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.request.get(server.EMPTY_PAGE),
  ]);
  expect(req.headers.cookie).toBeUndefined();
});

it('FE-111 should preserve cookie order from Set-Cookie header', async ({ context, page, server, browserName, isLinux }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23390' });
  server.setRoute('/setcookie.html', (req, res) => {
    res.setHeader('Set-Cookie', ['cookie.0=foo', 'cookie.1=bar']);
    res.end();
  });
  await page.request.get(server.PREFIX + '/setcookie.html');
  const cookies = await context.cookies();
  expect(cookies.map(c => ({ name: c.name, value: c.value }))).toEqual([
    {
      name: 'cookie.0',
      value: 'foo'
    },
    {
      name: 'cookie.1',
      value: 'bar'
    },
  ]);
  await page.goto(server.EMPTY_PAGE);
  expect(await page.evaluate(() => document.cookie)).toEqual('cookie.0=foo; cookie.1=bar');
  const requestPromise = server.waitForRequest('/empty.html');
  await page.request.get(server.EMPTY_PAGE);
  const request = await requestPromise;
  expect(request.headers.cookie).toEqual('cookie.0=foo; cookie.1=bar');
});

it('FE-190 should read expires date without a time zone as UTC', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44682' },
}, async ({ startRemoteServer, browserType, server }) => {
  const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
  tomorrow.setUTCMilliseconds(0);
  const utcDate = tomorrow.toUTCString();
  const asctimeDate = `${utcDate.slice(0, 3)} ${utcDate.slice(8, 11)} ${utcDate.slice(5, 7)} ${utcDate.slice(17, 25)} ${utcDate.slice(12, 16)}`;
  server.setRoute('/setcookie.html', (req, res) => {
    res.setHeader('Set-Cookie', [`nozone=v; expires=${utcDate.replace(' GMT', '')}`, `asctime=v; expires=${asctimeDate}`]);
    res.end();
  });
  // The server must not be in UTC, otherwise the local time is the same as UTC.
  const remoteServer = await startRemoteServer('launchServer', { env: { TZ: 'Asia/Kolkata' } });
  const browser = await browserType.connect(remoteServer.wsEndpoint());
  const context = await browser.newContext();
  await context.request.get(server.PREFIX + '/setcookie.html');
  const cookies = await context.cookies();
  expect(new Map(cookies.map(c => [c.name, c.expires]))).toEqual(new Map([['nozone', +tomorrow / 1000], ['asctime', +tomorrow / 1000]]));
  await browser.close();
});

it('FE-192 should send browser context cookies with longer paths first', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44683' },
}, async ({ page, server }) => {
  server.setRoute('/setcookie.html', (req, res) => {
    res.setHeader('Set-Cookie', ['sid=site; path=/', 'sid=input; path=/input', 'theme=dark; path=/']);
    res.end();
  });
  await page.goto(server.PREFIX + '/setcookie.html');
  const requestPromise = server.waitForRequest('/input/button.html');
  await page.request.get(server.PREFIX + '/input/button.html');
  const request = await requestPromise;
  expect(request.headers.cookie).toBe('sid=input; sid=site; theme=dark');
});

it('FE-112 should support cookie with empty value', async ({ context, page, server }) => {
  server.setRoute('/setcookie.html', (req, res) => {
    res.setHeader('Set-Cookie', ['first=']);
    res.end();
  });
  await context.request.get(server.PREFIX + '/setcookie.html');
  await page.goto(server.EMPTY_PAGE);
  expect(await page.evaluate(() => document.cookie)).toBe('first=');
  const cookies = await context.cookies();
  expect(cookies.map(c => ({ name: c.name, value: c.value }))).toEqual([
    {
      name: 'first',
      value: ''
    },
  ]);
});

it('FE-113 should not lose body while handling Set-Cookie header', async ({ context, server }) => {
  server.setRoute('/setcookie.html', (req, res) => {
    res.setHeader('Set-Cookie', ['session=value', 'foo=bar; max-age=3600']);
    res.end('text content');
  });
  const response = await context.request.get(server.PREFIX + '/setcookie.html');
  expect(await response.text()).toBe('text content');
});

it('FE-114 should remove cookie with negative max-age', async ({ page, server }) => {
  server.setRoute('/setcookie.html', (req, res) => {
    res.setHeader('Set-Cookie', ['a=v; max-age=100000', `b=v; max-age=100000`, 'c=v']);
    res.end();
  });
  server.setRoute('/removecookie.html', (req, res) => {
    const maxAge = -2 * Date.now();
    res.setHeader('Set-Cookie', [`a=v; max-age=${maxAge}`, `b=v; max-age=-1`]);
    res.end();
  });
  await page.request.get(`${server.PREFIX}/setcookie.html`);
  await page.request.get(`${server.PREFIX}/removecookie.html`);
  const [serverRequest] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.request.get(server.EMPTY_PAGE)
  ]);
  expect(serverRequest.headers.cookie).toBe('c=v');
});

it('FE-115 should remove cookie with expires far in the past', async ({ page, server }) => {
  server.setRoute('/setcookie.html', (req, res) => {
    res.setHeader('Set-Cookie', ['a=v; max-age=1000000']);
    res.end();
  });
  server.setRoute('/removecookie.html', (req, res) => {
    res.setHeader('Set-Cookie', [`a=v; expires=Wed, 01 Jan 1000 00:00:00 GMT`]);
    res.end();
  });
  await page.request.get(`${server.PREFIX}/setcookie.html`);
  await page.request.get(`${server.PREFIX}/removecookie.html`);
  const [serverRequest] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.request.get(server.EMPTY_PAGE)
  ]);
  expect(serverRequest.headers.cookie).toBeFalsy();
});

it('FE-116 should handle cookies on redirects', async ({ context, server }) => {
  server.setRoute('/redirect1', (req, res) => {
    res.setHeader('Set-Cookie', 'r1=v1;SameSite=Lax');
    res.writeHead(301, { location: '/a/b/redirect2' });
    res.end();
  });
  server.setRoute('/a/b/redirect2', (req, res) => {
    res.setHeader('Set-Cookie', 'r2=v2;SameSite=Lax');
    res.writeHead(302, { location: '/title.html' });
    res.end();
  });
  {
    const [req1, req2, req3] = await Promise.all([
      server.waitForRequest('/redirect1'),
      server.waitForRequest('/a/b/redirect2'),
      server.waitForRequest('/title.html'),
      context.request.get(`${server.PREFIX}/redirect1`),
    ]);
    expect(req1.headers.cookie).toBeFalsy();
    expect(req2.headers.cookie).toBe('r1=v1');
    expect(req3.headers.cookie).toBe('r1=v1');
  }
  {
    const [req1, req2, req3] = await Promise.all([
      server.waitForRequest('/redirect1'),
      server.waitForRequest('/a/b/redirect2'),
      server.waitForRequest('/title.html'),
      context.request.get(`${server.PREFIX}/redirect1`),
    ]);
    expect(req1.headers.cookie).toBe('r1=v1');
    expect(req2.headers.cookie!.split(';').map(s => s.trim()).sort()).toEqual(['r1=v1', 'r2=v2']);
    expect(req3.headers.cookie).toBe('r1=v1');
  }
  const cookies = await context.cookies();
  expect(new Set(cookies)).toEqual(new Set([
    {
      'sameSite': 'Lax',
      'name': 'r2',
      'value': 'v2',
      'domain': server.HOSTNAME,
      'path': '/a/b',
      'expires': -1,
      'httpOnly': false,
      'secure': false
    },
    {
      'sameSite': 'Lax',
      'name': 'r1',
      'value': 'v1',
      'domain': server.HOSTNAME,
      'path': '/',
      'expires': -1,
      'httpOnly': false,
      'secure': false
    }
  ]));
});

it('FE-117 should return raw headers', async ({ context, page, server }) => {
  server.setRoute('/headers', (req, res) => {
    // Headers array is only supported since Node v14.14.0 so we write directly to the socket.
    // res.writeHead(200, ['name-a', 'v1','name-b', 'v4','Name-a', 'v2', 'name-A', 'v3']);
    const conn = res.connection!;
    conn.write('HTTP/1.1 200 OK\r\n');
    conn.write('Name-A: v1\r\n');
    conn.write('name-b: v4\r\n');
    conn.write('Name-a: v2\r\n');
    conn.write('name-A: v3\r\n');
    conn.write('\r\n');
    conn.uncork();
    conn.end();
  });
  const response = await context.request.get(`${server.PREFIX}/headers`);
  expect(response.status()).toBe(200);
  const headers = response.headersArray().filter(({ name }) => name.toLowerCase().includes('name-'));
  expect(headers).toEqual([{ name: 'Name-A', value: 'v1' }, { name: 'name-b', value: 'v4' }, { name: 'Name-a', value: 'v2' }, { name: 'name-A', value: 'v3' }]);
  // Comma separated values, this matches Response.headers()
  expect(response.headers()['name-a']).toBe('v1, v2, v3');
  expect(response.headers()['name-b']).toBe('v4');
});

it('FE-118 should work with http credentials', async ({ context, server }) => {
  server.setAuth('/empty.html', 'user', 'pass');

  const [request, response] = await Promise.all([
    server.waitForRequest('/empty.html'),
    context.request.get(server.EMPTY_PAGE, {
      headers: {
        'authorization': 'Basic ' + Buffer.from('user:pass').toString('base64')
      }
    })
  ]);
  expect(response.status()).toBe(200);
  expect(request.url).toBe('/empty.html');
});

it('FE-119 should work with setHTTPCredentials', async ({ context, server }) => {
  server.setAuth('/empty.html', 'user', 'pass');
  const response1 = await context.request.get(server.EMPTY_PAGE);
  expect(response1.status()).toBe(401);

  await context.setHTTPCredentials({ username: 'user', password: 'pass' });
  const response2 = await context.request.get(server.EMPTY_PAGE);
  expect(response2.status()).toBe(200);
});

it('FE-120 should return error with wrong credentials', async ({ context, server }) => {
  server.setAuth('/empty.html', 'user', 'pass');
  await context.setHTTPCredentials({ username: 'user', password: 'wrong' });
  const response2 = await context.request.get(server.EMPTY_PAGE);
  expect(response2.status()).toBe(401);
});

it('FE-121 should support multiple httpCredentials', async ({ contextFactory, server, browserName }) => {
  server.setAuth('/empty.html', 'user1', 'pass1');
  const context = await contextFactory({
    httpCredentials: [
      { username: 'user1', password: 'pass1', origin: server.PREFIX },
      { username: 'user2', password: 'pass2', origin: server.CROSS_PROCESS_PREFIX },
    ]
  });
  const response1 = await context.request.get(server.EMPTY_PAGE);
  expect(response1.status()).toBe(200);
  // Wrong credentials are picked for the other origin.
  const response2 = await context.request.get(server.CROSS_PROCESS_PREFIX + '/empty.html');
  expect(response2.status()).toBe(401);
});

it('FE-122 should support HTTPCredentials.send for newContext', async ({ contextFactory, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/30534' });
  const context = await contextFactory({
    httpCredentials: { username: 'user', password: 'pass', origin: server.PREFIX.toUpperCase(), send: 'always' }
  });
  {
    const [serverRequest, response] = await Promise.all([
      server.waitForRequest('/empty.html'),
      context.request.get(server.EMPTY_PAGE)
    ]);
    expect(serverRequest.headers.authorization).toBe('Basic ' + Buffer.from('user:pass').toString('base64'));
    expect(response.status()).toBe(200);
  }
  {
    const [serverRequest, response] = await Promise.all([
      server.waitForRequest('/empty.html'),
      context.request.get(server.CROSS_PROCESS_PREFIX + '/empty.html')
    ]);
    // Not sent to another origin.
    expect(serverRequest.headers.authorization).toBe(undefined);
    expect(response.status()).toBe(200);
  }
});

it('FE-123 should support HTTPCredentials.send for browser.newPage', async ({ contextFactory, server, browser }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/30534' });
  const page = await browser.newPage({
    httpCredentials: { username: 'user', password: 'pass', origin: server.PREFIX.toUpperCase(), send: 'always' }
  });
  {
    const [serverRequest, response] = await Promise.all([
      server.waitForRequest('/empty.html'),
      page.request.get(server.EMPTY_PAGE)
    ]);
    expect(serverRequest.headers.authorization).toBe('Basic ' + Buffer.from('user:pass').toString('base64'));
    expect(response.status()).toBe(200);
  }
  {
    const [serverRequest, response] = await Promise.all([
      server.waitForRequest('/empty.html'),
      page.request.get(server.CROSS_PROCESS_PREFIX + '/empty.html')
    ]);
    // Not sent to another origin.
    expect(serverRequest.headers.authorization).toBe(undefined);
    expect(response.status()).toBe(200);
  }
  await page.close();
});

it('FE-124 delete should support post data', async ({ context, server }) => {
  const [request, response] = await Promise.all([
    server.waitForRequest('/simple.json'),
    context.request.delete(`${server.PREFIX}/simple.json`, {
      data: 'My request'
    })
  ]);
  expect(request.method).toBe('DELETE');
  expect((await request.postBody).toString()).toBe('My request');
  expect(response.status()).toBe(200);
  expect(request.url).toBe('/simple.json');
});

it('FE-125 get should support post data', async ({ context, server }) => {
  const [request, response] = await Promise.all([
    server.waitForRequest('/simple.json'),
    context.request.get(`${server.PREFIX}/simple.json`, {
      data: 'My request'
    })
  ]);
  expect(request.method).toBe('GET');
  expect((await request.postBody).toString()).toBe('My request');
  expect(response.status()).toBe(200);
  expect(request.url).toBe('/simple.json');
});

it('FE-126 head should support post data', async ({ context, server }) => {
  const [request, response] = await Promise.all([
    server.waitForRequest('/simple.json'),
    context.request.head(`${server.PREFIX}/simple.json`, {
      data: 'My request'
    })
  ]);
  expect(request.method).toBe('HEAD');
  expect((await request.postBody).toString()).toBe('My request');
  expect(response.status()).toBe(200);
  expect(request.url).toBe('/simple.json');
});

it('FE-127 patch should support post data', async ({ context, server }) => {
  const [request, response] = await Promise.all([
    server.waitForRequest('/simple.json'),
    context.request.patch(`${server.PREFIX}/simple.json`, {
      data: 'My request'
    })
  ]);
  expect(request.method).toBe('PATCH');
  expect((await request.postBody).toString()).toBe('My request');
  expect(response.status()).toBe(200);
  expect(request.url).toBe('/simple.json');
});

it('FE-128 post should support post data', async ({ context, server }) => {
  const [request, response] = await Promise.all([
    server.waitForRequest('/simple.json'),
    context.request.post(`${server.PREFIX}/simple.json`, {
      data: 'My request'
    })
  ]);
  expect(request.method).toBe('POST');
  expect((await request.postBody).toString()).toBe('My request');
  expect(response.status()).toBe(200);
  expect(request.url).toBe('/simple.json');
});

it('FE-129 put should support post data', async ({ context, server }) => {
  const [request, response] = await Promise.all([
    server.waitForRequest('/simple.json'),
    context.request.put(`${server.PREFIX}/simple.json`, {
      data: 'My request'
    })
  ]);
  expect(request.method).toBe('PUT');
  expect((await request.postBody).toString()).toBe('My request');
  expect(response.status()).toBe(200);
  expect(request.url).toBe('/simple.json');
});

it('FE-130 should add default headers', async ({ context, server, page }) => {
  const [request] = await Promise.all([
    server.waitForRequest('/empty.html'),
    context.request.get(server.EMPTY_PAGE)
  ]);
  expect(request.headers['accept']).toBe('*/*');
  const userAgent = await page.evaluate(() => navigator.userAgent);
  expect(request.headers['user-agent']).toBe(userAgent);
  expect(request.headers['accept-encoding']).toBe('gzip,deflate,br');
});

it('FE-131 should send content-length', async function({ context, asset, server }) {
  const bytes = [];
  for (let i = 0; i < 256; i++)
    bytes.push(i);
  const [request] = await Promise.all([
    server.waitForRequest('/empty.html'),
    context.request.post(server.EMPTY_PAGE, {
      data: Buffer.from(bytes)
    })
  ]);
  expect(request.headers['content-length']).toBe('256');
  expect(request.headers['content-type']).toBe('application/octet-stream');
});

it('FE-132 should add default headers to redirects', async ({ context, server, page }) => {
  server.setRedirect('/redirect', '/empty.html');
  const [request] = await Promise.all([
    server.waitForRequest('/empty.html'),
    context.request.get(`${server.PREFIX}/redirect`)
  ]);
  expect(request.headers['accept']).toBe('*/*');
  const userAgent = await page.evaluate(() => navigator.userAgent);
  expect(request.headers['user-agent']).toBe(userAgent);
  expect(request.headers['accept-encoding']).toBe('gzip,deflate,br');
});

it('FE-133 should allow to override default headers', async ({ context, server, page }) => {
  const [request] = await Promise.all([
    server.waitForRequest('/empty.html'),
    context.request.get(server.EMPTY_PAGE, {
      headers: {
        'User-Agent': 'Playwright',
        'Accept': 'text/html',
        'Accept-Encoding': 'br'
      }
    })
  ]);
  expect(request.headers['accept']).toBe('text/html');
  expect(request.headers['user-agent']).toBe('Playwright');
  expect(request.headers['accept-encoding']).toBe('br');
});

it('FE-134 should propagate custom headers with redirects', async ({ context, server }) => {
  server.setRedirect('/a/redirect1', '/b/c/redirect2');
  server.setRedirect('/b/c/redirect2', '/simple.json');
  const [req1, req2, req3] = await Promise.all([
    server.waitForRequest('/a/redirect1'),
    server.waitForRequest('/b/c/redirect2'),
    server.waitForRequest('/simple.json'),
    context.request.get(`${server.PREFIX}/a/redirect1`, { headers: { 'foo': 'bar' } }),
  ]);
  expect(req1.headers['foo']).toBe('bar');
  expect(req2.headers['foo']).toBe('bar');
  expect(req3.headers['foo']).toBe('bar');
});

it('FE-135 should propagate extra http headers with redirects', async ({ context, server }) => {
  server.setRedirect('/a/redirect1', '/b/c/redirect2');
  server.setRedirect('/b/c/redirect2', '/simple.json');
  await context.setExtraHTTPHeaders({ 'My-Secret': 'Value' });
  const [req1, req2, req3] = await Promise.all([
    server.waitForRequest('/a/redirect1'),
    server.waitForRequest('/b/c/redirect2'),
    server.waitForRequest('/simple.json'),
    context.request.get(`${server.PREFIX}/a/redirect1`),
  ]);
  expect(req1.headers['my-secret']).toBe('Value');
  expect(req2.headers['my-secret']).toBe('Value');
  expect(req3.headers['my-secret']).toBe('Value');
});

it('FE-136 should throw on invalid header value', async ({ context, server }) => {
  const error = await context.request.get(`${server.PREFIX}/a/redirect1`, {
    headers: {
      'foo': 'недопустимое значение',
    }
  }).catch(e => e);
  expect(error.message).toContain('Invalid character in header content');
});

it('FE-137 should throw on non-http(s) protocol', async ({ context }) => {
  const error1 = await context.request.get(`data:text/plain,test`).catch(e => e);
  expect(error1.message).toContain('Protocol "data:" not supported');
  const error2 = await context.request.get(`file:///tmp/foo`).catch(e => e);
  expect(error2.message).toContain('Protocol "file:" not supported');
});

it('FE-138 should support https', async ({ context, httpsServer }) => {
  const oldValue = process.env['NODE_TLS_REJECT_UNAUTHORIZED'];
  // https://stackoverflow.com/a/21961005/552185
  process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';
  suppressCertificateWarning();
  try {
    const response = await context.request.get(httpsServer.EMPTY_PAGE);
    expect(response.status()).toBe(200);
  } finally {
    process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = oldValue;
  }
});

it('FE-139 should inherit ignoreHTTPSErrors from context', async ({ contextFactory, contextOptions, httpsServer }) => {
  const context = await contextFactory({ ...contextOptions, ignoreHTTPSErrors: true });
  const response = await context.request.get(httpsServer.EMPTY_PAGE);
  expect(response.status()).toBe(200);
});

it('FE-140 should resolve url relative to baseURL', async function({ server, contextFactory, contextOptions }) {
  const context = await contextFactory({
    ...contextOptions,
    baseURL: server.PREFIX,
  });
  const response = await context.request.get('/empty.html');
  expect(response.url()).toBe(server.EMPTY_PAGE);
});

it('FE-141 should support gzip compression', async function({ context, server }) {
  server.setRoute('/compressed', (req, res) => {
    res.writeHead(200, {
      'Content-Encoding': 'gzip',
      'Content-Type': 'text/plain',
    });

    const gzip = zlib.createGzip();
    pipeline(gzip, res, err => {
      if (err)
        console.log(`Server error: ${err}`);
    });
    gzip.write('Hello, world!');
    gzip.end();
  });

  const response = await context.request.get(server.PREFIX + '/compressed');
  expect(await response.text()).toBe('Hello, world!');
});

it('FE-142 should support case-insensitive content-encoding', async function({ context, server }) {
  server.setRoute('/compressed-uppercase', (req, res) => {
    res.writeHead(200, {
      'Content-Encoding': 'GZIP',
      'Content-Type': 'text/plain',
    });

    const gzip = zlib.createGzip();
    pipeline(gzip, res, err => {
      if (err)
        console.log(`Server error: ${err}`);
    });
    gzip.write('Hello, world!');
    gzip.end();
  });

  const response = await context.request.get(server.PREFIX + '/compressed-uppercase');
  expect(await response.text()).toBe('Hello, world!');
});

it('FE-143 should throw informative error on corrupted gzip body', async function({ context, server }) {
  server.setRoute('/corrupted', (req, res) => {
    res.writeHead(200, {
      'Content-Encoding': 'gzip',
      'Content-Type': 'text/plain',
    });
    res.write('Hello, world!');
    res.end();
  });

  const error = await context.request.get(server.PREFIX + '/corrupted').catch(e => e);
  expect(error.message).toContain(`failed to decompress 'gzip' encoding`);
});

it('FE-144 should support brotli compression', async function({ context, server }) {
  server.setRoute('/compressed', (req, res) => {
    res.writeHead(200, {
      'Content-Encoding': 'br',
      'Content-Type': 'text/plain',
    });

    const brotli = zlib.createBrotliCompress();
    pipeline(brotli, res, err => {
      if (err)
        console.log(`Server error: ${err}`);
    });
    brotli.write('Hello, world!');
    brotli.end();
  });

  const response = await context.request.get(server.PREFIX + '/compressed');
  expect(await response.text()).toBe('Hello, world!');
});

it('FE-145 should throw informative error on corrupted brotli body', async function({ context, server }) {
  server.setRoute('/corrupted', (req, res) => {
    res.writeHead(200, {
      'Content-Encoding': 'br',
      'Content-Type': 'text/plain',
    });
    res.write('Hello, world!');
    res.end();
  });

  const error = await context.request.get(server.PREFIX + '/corrupted').catch(e => e);
  expect(error.message).toContain(`failed to decompress 'br' encoding`);
});

it('FE-146 should support deflate compression', async function({ context, server }) {
  server.setRoute('/compressed', (req, res) => {
    res.writeHead(200, {
      'Content-Encoding': 'deflate',
      'Content-Type': 'text/plain',
    });

    const deflate = zlib.createDeflate();
    pipeline(deflate, res, err => {
      if (err)
        console.log(`Server error: ${err}`);
    });
    deflate.write('Hello, world!');
    deflate.end();
  });

  const response = await context.request.get(server.PREFIX + '/compressed');
  expect(await response.text()).toBe('Hello, world!');
});

it('FE-147 should throw informative error on corrupted deflate body', async function({ context, server }) {
  server.setRoute('/corrupted', (req, res) => {
    res.writeHead(200, {
      'Content-Encoding': 'deflate',
      'Content-Type': 'text/plain',
    });
    res.write('Hello, world!');
    res.end();
  });

  const error = await context.request.get(server.PREFIX + '/corrupted').catch(e => e);
  expect(error.message).toContain(`failed to decompress 'deflate' encoding`);
});

it('FE-148 should support timeout option', async function({ context, server }) {
  server.setRoute('/slow', (req, res) => {
    res.writeHead(200, {
      'content-length': 4096,
      'content-type': 'text/html',
    });
  });

  const error = await context.request.get(server.PREFIX + '/slow', { timeout: 10 }).catch(e => e);
  expect(error.message).toContain(`Timeout 10ms exceeded`);
});

it('FE-149 should support a timeout of 0', async function({ context, server }) {
  server.setRoute('/slow', (req, res) => {
    res.writeHead(200, {
      'content-length': 4,
      'content-type': 'text/html',
    });
    setTimeout(() => {
      res.end('done');
    }, 50);
  });

  const response = await context.request.get(server.PREFIX + '/slow', {
    timeout: 0,
  });
  expect(await response.text()).toBe('done');
});

it('FE-150 should respect timeout after redirects', async function({ context, server }) {
  server.setRedirect('/redirect', '/slow');
  server.setRoute('/slow', (req, res) => {
    res.writeHead(200, {
      'content-length': 4096,
      'content-type': 'text/html',
    });
  });

  context.setDefaultTimeout(100);
  const error = await context.request.get(server.PREFIX + '/redirect').catch(e => e);
  expect(error.message).toContain(`Timeout 100ms exceeded`);
});

it('FE-151 should not hang on a brotli encoded Range request', async ({ context, server, nodeVersion }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/18190' });
  it.skip(nodeVersion.major < 18);

  const encodedRequestPayload = zlib.brotliCompressSync(Buffer.from('A'));
  server.setRoute('/brotli', (req, res) => {
    res.writeHead(206, {
      'Content-Type': 'text/plain',
      'content-length': 1,
      'Content-Encoding': 'br',
      'content-range': `bytes 0-2/${encodedRequestPayload.byteLength}`,
      'Accept-Ranges': 'bytes',
    });
    res.write(encodedRequestPayload.slice(0, 2));
  });

  await expect(context.request.get(server.PREFIX + '/brotli', {
    headers: {
      range: 'bytes=0-2',
    },
  })).rejects.toThrow(/Parse Error: Expected HTTP/);
});

it('FE-152 should dispose', async function({ context, server }) {
  const response = await context.request.get(server.PREFIX + '/simple.json');
  expect(await response.json()).toEqual({ foo: 'bar' });
  await response.dispose();
  const error = await response.body().catch(e => e);
  expect(error.message).toContain('Response has been disposed');
});

it('FE-153 should dispose when context closes', async function({ context, server }) {
  const response = await context.request.get(server.PREFIX + '/simple.json');
  expect(await response.json()).toEqual({ foo: 'bar' });
  await context.close();
  const error = await response.body().catch(e => e);
  expect(error.message).toContain('Response has been disposed');
});

it('FE-154 should override request parameters', async function({ context, page, server }) {
  const [pageReq] = await Promise.all([
    page.waitForRequest('**/*'),
    page.goto(server.EMPTY_PAGE)
  ]);
  const [req] = await Promise.all([
    server.waitForRequest('/empty.html'),
    context.request.fetch(pageReq, {
      method: 'POST',
      headers: {
        'foo': 'bar'
      },
      data: 'data'
    })
  ]);
  expect(req.method).toBe('POST');
  expect(req.headers.foo).toBe('bar');
  expect((await req.postBody).toString('utf8')).toBe('data');
});

it('FE-155 should support application/x-www-form-urlencoded', async function({ context, page, server }) {
  const [req] = await Promise.all([
    server.waitForRequest('/empty.html'),
    context.request.post(server.EMPTY_PAGE, {
      form: {
        firstName: 'John',
        lastName: 'Doe',
        file: 'f.js',
      }
    })
  ]);
  expect(req.method).toBe('POST');
  expect(req.headers['content-type']).toBe('application/x-www-form-urlencoded');
  const body = (await req.postBody).toString('utf8');
  const params = new URLSearchParams(body);
  expect(req.headers['content-length']).toBe(String(params.toString().length));
  expect(params.get('firstName')).toBe('John');
  expect(params.get('lastName')).toBe('Doe');
  expect(params.get('file')).toBe('f.js');
});

it('FE-156 should support application/x-www-form-urlencoded with param lists', async function({ context, page, server }) {
  const form = new FormData();
  form.append('foo', '1');
  form.append('foo', '2');
  const [req] = await Promise.all([
    server.waitForRequest('/empty.html'),
    context.request.post(server.EMPTY_PAGE, { form })
  ]);
  expect(req.method).toBe('POST');
  expect(req.headers['content-type']).toBe('application/x-www-form-urlencoded');
  const body = (await req.postBody).toString('utf8');
  const params = new URLSearchParams(body);
  expect(req.headers['content-length']).toBe(String(params.toString().length));
  expect(params.getAll('foo')).toEqual(['1', '2']);
});

it('FE-157 should encode to application/json by default', async function({ context, page, server }) {
  const data = {
    firstName: 'John',
    lastName: 'Doe',
    file: {
      name: 'f.js'
    },
  };
  const [req] = await Promise.all([
    server.waitForRequest('/empty.html'),
    context.request.post(server.EMPTY_PAGE, { data })
  ]);
  expect(req.method).toBe('POST');
  expect(req.headers['content-type']).toBe('application/json');
  const body = (await req.postBody).toString('utf8');
  const json = JSON.parse(body);
  expect(json).toEqual(data);
});

it('FE-158 should support multipart/form-data', async function({ context, server }) {
  const formReceived = new Promise<{error: any, fields: formidable.Fields, files: Record<string, formidable.File>, serverRequest: IncomingMessage}>(resolve => {
    server.setRoute('/empty.html', async (serverRequest, res) => {
      const form = new formidable.IncomingForm();
      form.parse(serverRequest, (error, fields, files) => {
        server.serveFile(serverRequest, res);
        resolve({ error, fields, files: files as Record<string, formidable.File>, serverRequest });
      });
    });
  });

  const file = {
    name: 'f.js',
    mimeType: 'text/javascript',
    buffer: Buffer.from('var x = 10;\r\n;console.log(x);')
  };
  const [{ error, fields, files, serverRequest }, response] = await Promise.all([
    formReceived,
    context.request.post(server.EMPTY_PAGE, {
      multipart: {
        firstName: 'John',
        middleName: '',
        lastName: 'Doe',
        file
      }
    })
  ]);
  expect(error).toBeFalsy();
  expect(serverRequest.method).toBe('POST');
  expect(serverRequest.headers['content-type']).toContain('multipart/form-data');
  expect(fields['firstName']).toBe('John');
  expect(fields['middleName']).toBe('');
  expect(fields['lastName']).toBe('Doe');
  expect(files['file'].originalFilename).toBe(file.name);
  expect(files['file'].mimetype).toBe(file.mimeType);
  expect(fs.readFileSync(files['file'].filepath).toString()).toBe(file.buffer.toString('utf8'));
  expect(response.status()).toBe(200);
});

it('FE-159 should escape quotes and newlines in multipart field and file names', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43422' } }, async function({ context, server }) {
  const bodyReceived = new Promise<{ contentType: string, body: Buffer }>(resolve => {
    server.setRoute('/empty.html', async (serverRequest, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of serverRequest)
        chunks.push(chunk);
      server.serveFile(serverRequest, res);
      resolve({ contentType: serverRequest.headers['content-type'], body: Buffer.concat(chunks) });
    });
  });
  const [{ contentType, body }] = await Promise.all([
    bodyReceived,
    context.request.post(server.EMPTY_PAGE, {
      multipart: {
        'say"hi\nthere': 'v1',
        'file': { name: 'report "final"\r\n.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
      },
    }),
  ]);
  const headers = body.toString().split('\r\n').filter(line => line.startsWith('content-disposition'));
  expect(headers).toEqual([
    'content-disposition: form-data; name="say%22hi%0D%0Athere"',
    'content-disposition: form-data; name="file"; filename="report %22final%22%0D%0A.txt"',
  ]);
  // Node's standard multipart parser expects that escaping.
  const form = await new Request('http://localhost/', { method: 'POST', headers: { 'content-type': contentType }, body: new Uint8Array(body) }).formData();
  expect(form.get('say"hi\r\nthere')).toBe('v1');
  expect(await (form.get('file') as File).text()).toBe('hello');
});

it('FE-160 should support multipart/form-data with ReadStream values', async function({ context, page, asset, server }) {
  const formReceived = new Promise<{error: any, fields: formidable.Fields, files: Record<string, formidable.File>, serverRequest: IncomingMessage}>(resolve => {
    server.setRoute('/empty.html', async (serverRequest, res) => {
      const form = new formidable.IncomingForm();
      form.parse(serverRequest, (error, fields, files) => {
        server.serveFile(serverRequest, res);
        resolve({ error, fields, files: files as Record<string, formidable.File>, serverRequest });
      });
    });
  });
  const readStream = fs.createReadStream(asset('simplezip.json'));
  const [{ error, fields, files, serverRequest }, response] = await Promise.all([
    formReceived,
    context.request.post(server.EMPTY_PAGE, {
      multipart: {
        firstName: 'John',
        lastName: 'Doe',
        readStream
      }
    })
  ]);
  expect(error).toBeFalsy();
  expect(serverRequest.method).toBe('POST');
  expect(serverRequest.headers['content-type']).toContain('multipart/form-data');
  expect(serverRequest.headers['content-length']).toContain('5498');
  expect(fields['firstName']).toBe('John');
  expect(fields['lastName']).toBe('Doe');
  expect(files['readStream'].originalFilename).toBe('simplezip.json');
  expect(files['readStream'].mimetype).toBe('application/json');
  expect(fs.readFileSync(files['readStream'].filepath).toString()).toBe(fs.readFileSync(asset('simplezip.json')).toString());
  expect(response.status()).toBe(200);
});

it('FE-161 should support multipart/form-data and keep the order', async function({ context, page, asset, server }) {
  const given = {
    firstName: 'John',
    lastName: 'Doe',
    age: 27,
  };
  given['foo']  = 'bar';
  const givenKeys = Object.keys(given);
  const formReceived = new Promise<{error: any, fields: formidable.Fields}>(resolve => {
    server.setRoute('/empty.html', async (serverRequest, res) => {
      const form = new formidable.IncomingForm();
      form.parse(serverRequest, (error, fields, files) => {
        server.serveFile(serverRequest, res);
        resolve({ error, fields });
      });
    });
  });
  const [{ error, fields }, response] = await Promise.all([
    formReceived,
    context.request.post(server.EMPTY_PAGE, {
      multipart: given,
    })
  ]);
  expect(error).toBeFalsy();
  const actualKeys = Object.keys(fields);
  expect(actualKeys).toEqual(givenKeys);
  expect(response.status()).toBe(200);
});

it('FE-162 should support repeating names in multipart/form-data', async function({ context, server, nodeVersion }) {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/28070' });
  it.skip(nodeVersion.major < 20, 'File is not available in Node.js < 20. FormData is not available in Node.js < 18');
  const postBodyPromise = new Promise<string>(resolve => {
    server.setRoute('/empty.html', async (req, res) => {
      resolve((await req.postBody).toString('utf-8'));
      res.writeHead(200, {
        'content-type': 'text/plain',
      });
      res.end('OK.');
    });
  });
  const formData = new FormData();
  formData.set('name', 'John');
  formData.append('name', 'Doe');
  formData.append('file', new File(['var x = 10;\r\n;console.log(x);'], 'f1.js', { type: 'text/javascript' }));
  formData.append('file', new File(['hello'], 'f2.txt', { type: 'text/plain' }), 'custom_f2.txt');
  formData.append('file', new Blob(['boo'], { type: 'text/plain' }));
  const [postBody, response] = await Promise.all([
    postBodyPromise,
    context.request.post(server.EMPTY_PAGE, {
      multipart: formData
    })
  ]);
  expect(postBody).toContain(`content-disposition: form-data; name="name"\r\n\r\nJohn`);
  expect(postBody).toContain(`content-disposition: form-data; name="name"\r\n\r\nDoe`);
  expect(postBody).toContain(`content-disposition: form-data; name="file"; filename="f1.js"\r\ncontent-type: text/javascript\r\n\r\nvar x = 10;\r\n;console.log(x);`);
  expect(postBody).toContain(`content-disposition: form-data; name="file"; filename="custom_f2.txt"\r\ncontent-type: text/plain\r\n\r\nhello`);
  expect(postBody).toContain(`content-disposition: form-data; name="file"; filename="blob"\r\ncontent-type: text/plain\r\n\r\nboo`);
  expect(response.status()).toBe(200);
});

it('FE-197 should infer content type of a multipart file with empty mimeType', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45213' }
}, async function({ context, server }) {
  const [serverRequest, response] = await Promise.all([
    server.waitForRequest('/empty.html'),
    context.request.post(server.EMPTY_PAGE, {
      multipart: {
        file: { name: 'a.txt', mimeType: '', buffer: Buffer.from('hello') },
      },
    }),
  ]);
  const body = (await serverRequest.postBody).toString('utf8');
  expect(body).toContain('content-disposition: form-data; name="file"; filename="a.txt"\r\ncontent-type: text/plain\r\n\r\nhello\r\n');
  expect(response.status()).toBe(200);
});

it('FE-163 should serialize data to json regardless of content-type', async function({ context, server }) {
  const data = {
    firstName: 'John',
    lastName: 'Doe',
  };
  const [req] = await Promise.all([
    server.waitForRequest('/empty.html'),
    context.request.post(server.EMPTY_PAGE, {
      headers: {
        'content-type': 'unknown'
      },
      data
    }),
  ]);
  expect(req.method).toBe('POST');
  expect(req.headers['content-type']).toBe('unknown');
  const body = (await req.postBody).toString('utf8');
  expect(body).toEqual(JSON.stringify(data));
});

it('FE-164 should throw nice error on unsupported data type', async function({ context, server }) {
  const error = await context.request.post(server.EMPTY_PAGE, {
    headers: {
      'content-type': 'application/json'
    },
    data: () => true
  }).catch(e => e);
  expect(error.message).toContain(`Unexpected 'data' type`);
});

it('FE-165 context request should export same storage state as context', async ({ context, page, server }) => {
  server.setRoute('/setcookie.html', (req, res) => {
    res.setHeader('Set-Cookie', ['a=b', 'c=d']);
    res.end();
  });
  await context.request.get(server.PREFIX + '/setcookie.html');
  const contextState = await context.storageState();
  expect(contextState.cookies.length).toBe(2);
  const requestState = await context.request.storageState();
  expect(requestState).toEqual(contextState);
  const pageState = await page.request.storageState();
  expect(pageState).toEqual(contextState);
});

it('FE-166 should send secure cookie over http for localhost', async ({ page, server, channel }) => {
  it.skip(channel === 'webkit-wsl');
  server.setRoute('/setcookie.html', (req, res) => {
    res.setHeader('Set-Cookie', ['a=v; secure']);
    res.end();
  });
  await page.request.get(`${server.PREFIX}/setcookie.html`);
  const [serverRequest] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.request.get(server.EMPTY_PAGE)
  ]);
  expect(serverRequest.headers.cookie).toBe('a=v');
});

it('FE-167 should accept bool and numeric params and filter out undefined', async ({ page, server }) => {
  let request;
  const url = new URL(server.EMPTY_PAGE);
  url.searchParams.set('str', 's');
  url.searchParams.set('num', '10');
  url.searchParams.set('bool', 'true');
  url.searchParams.set('bool2', 'false');
  server.setRoute(url.pathname + url.search, (req, res) => {
    request = req;
    server.serveFile(req, res);
  });
  await page.request.get(server.EMPTY_PAGE, {
    params: {
      'str': 's',
      'num': 10,
      'bool': true,
      'bool2': false,
      'none': undefined,
    }
  });
  const params = new URLSearchParams(request!.url.substr(request!.url.indexOf('?')));
  expect(params.get('str')).toEqual('s');
  expect(params.get('num')).toEqual('10');
  expect(params.get('bool')).toEqual('true');
  expect(params.get('bool2')).toEqual('false');
  expect(params.has('none')).toBe(false);
});

it('FE-168 should abort requests when browser context closes', async ({ contextFactory, server }) => {
  const connectionClosed = new Promise(resolve => {
    server.setRoute('/empty.html', (req, res) => {
      req.socket.on('close', resolve);
    });
  });
  const context = await contextFactory();
  const [error] = await Promise.all([
    context.request.get(server.EMPTY_PAGE).catch(e => e),
    context.request.post(server.EMPTY_PAGE).catch(e => e),
    server.waitForRequest('/empty.html').then(() => context.close())
  ]);
  expect(error instanceof Error).toBeTruthy();
  expect(error.message).toMatch(/Request context disposed|Target page, context or browser has been closed/);
  await connectionClosed;
});

it('FE-169 should work with connectOverCDP', async ({ browserName, browserType, server }, testInfo) => {
  it.skip(browserName !== 'chromium');
  const port = 9339 + testInfo.workerIndex;
  const browserServer = await browserType.launch({
    args: ['--remote-debugging-port=' + port]
  });
  try {
    const cdpBrowser = await browserType.connectOverCDP(`http://127.0.0.1:${port}/`);
    const [context] = cdpBrowser.contexts();
    const response = await context.request.get(server.PREFIX + '/simple.json');
    expect(response.url()).toBe(server.PREFIX + '/simple.json');
    expect(response.status()).toBe(200);
    expect(await response.text()).toBe('{"foo": "bar"}\n');
  } finally {
    await browserServer.close();
  }
});

it('FE-170 should support SameSite cookie attribute over https', async ({ contextFactory, httpsServer }) => {
  // Cookies with SameSite=None must also specify the Secure attribute. WebKit navigation
  // to HTTP url will fail if the response contains a cookie with Secure attribute, so
  // we do HTTPS navigation.
  const context = await contextFactory({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  for (const value of ['None', 'Lax', 'Strict']) {
    await it.step(`SameSite=${value}`, async () => {
      httpsServer.setRoute('/empty.html', (req, res) => {
        res.setHeader('Set-Cookie', `SID=2022; Path=/; Secure; SameSite=${value}`);
        res.end();
      });
      await page.request.get(httpsServer.EMPTY_PAGE);
      const [cookie] = await page.context().cookies();
      expect(cookie.sameSite).toBe(value);
    });
  }
});

it('FE-171 should set domain=localhost cookie', async ({ context, server, browserName, isWindows }) => {
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Set-Cookie', `name=val; Domain=${server.HOSTNAME}; Path=/;`);
    res.end();
  });
  await context.request.get(server.EMPTY_PAGE);
  const [cookie] = await context.cookies();
  expect(cookie).toBeTruthy();
  expect(cookie.name).toBe('name');
  expect(cookie.value).toBe('val');
});

it('FE-172 fetch should not throw on long set-cookie value', async ({ context, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/27165' });
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Set-Cookie', [`foo=${'a'.repeat(4100)}; path=/;`, `bar=val`]);
    res.end();
  });
  await context.request.get(server.EMPTY_PAGE, { timeout: 5000 });
  const cookies = await context.cookies();
  expect(cookies.map(c => c.name)).toContain('bar');
});

it('FE-173 should support set-cookie with SameSite and without Secure attribute over HTTP', async ({ page, server, browserName, isLinux, channel, isBidi }) => {
  for (const value of ['None', 'Lax', 'Strict']) {
    await it.step(`SameSite=${value}`, async () => {
      server.setRoute('/empty.html', (req, res) => {
        res.setHeader('Set-Cookie', `SID=2022; Path=/; SameSite=${value}`);
        res.end();
      });
      await page.request.get(server.EMPTY_PAGE);
      const [cookie] = await page.context().cookies();
      if ((browserName === 'chromium' || isBidi) && value === 'None')
        expect(cookie).toBeFalsy();
      else if (browserName === 'webkit' && (isLinux || channel === 'webkit-wsl') && value === 'None')
        expect(cookie).toBeFalsy();
      else
        expect(cookie.sameSite).toBe(value);
    });
  }
});

it('FE-174 should update host header on redirect', async ({ context, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/26743' });
  let redirectCount = 0;
  server.setRoute('/redirect', (req, res) => {
    redirectCount++;
    const path = (req.headers.host === new URL(server.PREFIX).host) ? '/redirect' : '/test';
    res.writeHead(302, {
      host: new URL(server.CROSS_PROCESS_PREFIX).host,
      location: server.CROSS_PROCESS_PREFIX + path,
    });
    res.end();
  });
  server.setRoute('/test', (req, res) => {
    res.writeHead(200, {
      'content-type': 'text/plain',
    });
    res.end('Hello!');
  });
  const reqPromise = server.waitForRequest('/test');
  const response = await context.request.get(server.PREFIX + '/redirect', {
    headers: { HosT: new URL(server.PREFIX).host }
  });
  expect(redirectCount).toBe(2);
  await expect(response).toBeOK();
  expect(await response.text()).toBe('Hello!');

  expect((await reqPromise).headers.host).toBe(new URL(server.CROSS_PROCESS_PREFIX).host);
});

it('FE-175 should not work after dispose', async ({ context, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/27822' });
  await context.request.dispose();
  expect(await context.request.get(server.EMPTY_PAGE).catch(e => e.message)).toContain(kTargetClosedErrorMessage);
});

it('FE-176 should not work after context dispose', async ({ context, server }) => {
  await context.close({ reason: 'Test ended.' });
  expect(await context.request.get(server.EMPTY_PAGE).catch(e => e.message)).toContain('Test ended.');
});

it('FE-177 should retry on ECONNRESET', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/30978' }
}, async ({ context, server }) => {
  let requestCount = 0;
  server.setRoute('/test', (req, res) => {
    if (requestCount++ < 3) {
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('Hello!');
  });
  const response = await context.request.get(server.PREFIX + '/test', { maxRetries: 3 });
  expect(response.status()).toBe(200);
  expect(await response.text()).toBe('Hello!');
  expect(requestCount).toBe(4);
});

it('FE-178 should retry ECONNRESET on compressed response', async ({ context, server }) => {
  let requestCount = 0;
  server.setRoute('/test-gzip', (req, res) => {
    if (requestCount++ < 2) {
      req.socket.destroy();
      return;
    }
    res.writeHead(200, {
      'Content-Encoding': 'gzip',
      'Content-Type': 'text/plain',
    });
    const gzipStream = zlib.createGzip();
    pipeline(gzipStream, res, err => {
      if (err)
        console.log(`Server error: ${err}`);
    });
    gzipStream.write('compressed-retry-ok');
    gzipStream.end();
  });
  const response = await context.request.get(server.PREFIX + '/test-gzip', { maxRetries: 3 });
  expect(response.status()).toBe(200);
  expect(await response.text()).toBe('compressed-retry-ok');
  expect(requestCount).toBe(3);
});

it('FE-179 should retry ECONNRESET mid-stream during gzip decompression', async ({ context, server }) => {
  let requestCount = 0;
  server.setRoute('/test-gzip-midstream', (req, res) => {
    requestCount++;
    if (requestCount <= 2) {
      // Send response headers to make client enter the decompression pipeline,
      // then destroy the socket. This exercises the fix: without it, the
      // pipeline error callback wraps the error, stripping .code for retry.
      res.writeHead(200, {
        'Content-Encoding': 'gzip',
        'Content-Type': 'text/plain',
      });
      res.flushHeaders();
      req.socket.destroy();
      return;
    }
    res.writeHead(200, {
      'Content-Encoding': 'gzip',
      'Content-Type': 'text/plain',
    });
    const gzipStream = zlib.createGzip();
    pipeline(gzipStream, res, err => {
      if (err)
        console.log(`Server error: ${err}`);
    });
    gzipStream.write('midstream-retry-ok');
    gzipStream.end();
  });
  const response = await context.request.get(server.PREFIX + '/test-gzip-midstream', { maxRetries: 3 });
  expect(response.status()).toBe(200);
  expect(await response.text()).toBe('midstream-retry-ok');
  expect(requestCount).toBe(3);
});
