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
import fs from 'fs';
import path from 'path';
import type { BrowserContext, BrowserContextOptions } from 'playwright-core';
import type { AddressInfo } from 'net';
import type { Log } from '../../packages/isomorphic/trace/versions/har';
import { parseHar } from '../config/utils';
import { TestServer } from '../config/testserver';
import { utils } from '../../packages/playwright-core/lib/coreBundle';
import { ManualPromise } from '../../packages/isomorphic/manualPromise';
const { createHttp2Server } = utils;

async function pageWithHar(contextFactory: (options?: BrowserContextOptions) => Promise<BrowserContext>, testInfo: any, options: { outputPath?: string } & Partial<Pick<BrowserContextOptions['recordHar'], 'content' | 'omitContent' | 'mode'>> = {}) {
  const harPath = testInfo.outputPath(options.outputPath || 'test.har');
  const context = await contextFactory({ recordHar: { path: harPath, ...options }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  return {
    page,
    context,
    getLog: async () => {
      await context.close();
      return JSON.parse(fs.readFileSync(harPath).toString())['log'] as Log;
    },
    getZip: async () => {
      await context.close();
      return parseHar(harPath);
    },
  };
}

it('HA-001 should have version and creator', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  const log = await getLog();
  expect(log.version).toBe('1.2');
  expect(log.creator.name).toBe('Playwright');
  expect(log.creator.version).toContain(process.env.PW_VERSION_OVERRIDE || require('../../package.json')['version']);
});

it('HA-002 should have browser', async ({ browserName, browser, contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  const log = await getLog();

  expect(log.browser!.name).toBe(browserName);
  expect(log.browser!.version).toBe(browser.version());
});

it('HA-003 should have pages', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44242' },
}, async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto('data:text/html,<title>Hello</title>');
  // For data: load comes before domcontentloaded...
  await page.waitForLoadState('domcontentloaded');

  const pageWithDialog = await page.context().newPage();
  const dialogPromise = pageWithDialog.waitForEvent('dialog');
  await pageWithDialog.goto('data:text/html,<body onload="alert(1)">', { waitUntil: 'commit' });
  await dialogPromise;

  const log = await getLog();
  expect(log.pages!.length).toBe(2);
  const pageEntry = log.pages![0];
  expect(pageEntry.id).toBeTruthy();
  expect(pageEntry.title).toBe('Hello');
  expect(new Date(pageEntry.startedDateTime).valueOf()).toBeGreaterThan(Date.now() - 3600 * 1000);
  expect(pageEntry.pageTimings.onContentLoad).toBeGreaterThan(0);
  expect(pageEntry.pageTimings.onLoad).toBeGreaterThan(0);
});

it('HA-004 should have pages in persistent context', async ({ launchPersistent, browserName }, testInfo) => {
  const harPath = testInfo.outputPath('test.har');
  const { context, page } = await launchPersistent({ recordHar: { path: harPath } });
  await page.goto('data:text/html,<title>Hello</title>');
  // For data: load comes before domcontentloaded...
  await page.waitForLoadState('domcontentloaded');
  await context.close();
  const log = JSON.parse(fs.readFileSync(harPath).toString())['log'];
  expect(log.pages.length).toBe(1);
  const pageEntry = log.pages[0];
  expect(pageEntry.id).toBeTruthy();
  expect(pageEntry.title).toBe('Hello');
});

it('HA-005 should include request', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  const log = await getLog();
  expect(log.entries.length).toBe(1);
  const entry = log.entries[0];
  expect(entry.pageref).toBe(log.pages![0].id);
  expect(entry.request.url).toBe(server.EMPTY_PAGE);
  expect(entry.request.method).toBe('GET');
  expect(entry.request.httpVersion).toBe('HTTP/1.1');
  expect(entry.request.headers.length).toBeGreaterThan(1);
  expect(entry.request.headers.find(h => h.name.toLowerCase() === 'user-agent')).toBeTruthy();
  expect(entry.request.bodySize).toBe(0);
});

it('HA-006 should populate entry startedDateTime from the browser', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);

  // The browser issues a request after a short delay, then we deliberately
  // block Node's event loop. The protocol event for the request therefore
  // queues up while Node is busy and is only processed by the harTracer after
  // the block ends. If `startedDateTime` is populated from Node's clock at
  // observation time it will land inside the busy-loop window (i.e. close to
  // `unblockedAt`); if it comes from the browser via the debugging protocol
  // it will be tied to when the browser actually sent the request.
  await page.evaluate(() => {
    window.builtins.setTimeout(() => { void fetch('/delayed-fetch'); }, 50);
  });

  const blockUntil = Date.now() + 300;
  while (Date.now() < blockUntil) {
    // Busy loop to prevent Node from processing protocol events.
  }
  const unblockedAt = Date.now();

  await page.waitForResponse('**/delayed-fetch');
  const log = await getLog();

  const entry = log.entries.find(e => e.request.url.endsWith('/delayed-fetch'))!;
  const startedAt = new Date(entry.startedDateTime).valueOf();
  expect(Number.isFinite(startedAt)).toBe(true);
  // The recorded time should be tied to when the browser actually sent the
  // request (during the busy loop), not to when Node observed the protocol
  // event (after the busy loop).
  expect(startedAt).toBeLessThan(unblockedAt - 100);
});

it('HA-007 should include response', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  const log = await getLog();
  const entry = log.entries[0];
  expect(entry.response.status).toBe(200);
  expect(entry.response.statusText).toBe('OK');
  expect(entry.response.httpVersion).toBe('HTTP/1.1');
  expect(entry.response.headers.length).toBeGreaterThan(1);
  expect(entry.response.headers.find(h => h.name.toLowerCase() === 'content-type')!.value).toContain('text/html');
});

it('HA-008 should include redirectURL', async ({ contextFactory, server }, testInfo) => {
  server.setRedirect('/foo.html', '/empty.html');
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.PREFIX + '/foo.html');
  const log = await getLog();
  expect(log.entries.length).toBe(2);
  const entry = log.entries[0];
  expect(entry.response.status).toBe(302);
  expect(entry.response.redirectURL).toBe(server.EMPTY_PAGE);
});

it('HA-009 should include query params', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.PREFIX + '/har.html?name=value');
  const log = await getLog();
  expect(log.entries[0].request.queryString).toEqual([{ name: 'name', value: 'value' }]);
});

it('HA-010 should include postData', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  await page.evaluate(() => fetch('./post', { method: 'POST', body: 'Hello' }));
  const log = await getLog();
  expect(log.entries[1].request.postData).toEqual({
    mimeType: 'text/plain;charset=UTF-8',
    params: [],
    text: 'Hello'
  });
});

it('HA-011 should include binary postData', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  await page.evaluate(async () => {
    await fetch('./post', { method: 'POST', body: new Uint8Array(Array.from(Array(16).keys())) });
  });
  const log = await getLog();
  expect(log.entries[1].request.postData).toEqual({
    mimeType: 'application/octet-stream',
    params: [],
    text: ''
  });
});

it('HA-012 should include form params', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  await page.setContent(`<form method='POST' action='/post'><input type='text' name='foo' value='bar'><input type='number' name='baz' value='123'><input type='submit'></form>`);
  await page.click('input[type=submit]');
  const log = await getLog();
  expect(log.entries[1].request.postData).toEqual({
    mimeType: 'application/x-www-form-urlencoded',
    params: [
      { name: 'foo', value: 'bar' },
      { name: 'baz', value: '123' }
    ],
    text: 'foo=bar&baz=123'
  });
});

it('HA-013 should include cookies', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  const context = page.context();
  await context.addCookies([
    { name: 'name1', value: '"value1"', domain: 'localhost', path: '/', httpOnly: true },
    { name: 'name2', value: 'val"ue2', domain: 'localhost', path: '/', sameSite: 'Lax' },
    { name: 'name3', value: 'val=ue3', domain: 'localhost', path: '/' },
    { name: 'name4', value: 'val,ue4', domain: 'localhost', path: '/' },
  ]);
  await page.goto(server.EMPTY_PAGE);
  const log = await getLog();
  expect(log.entries[0].request.cookies).toEqual([
    { name: 'name1', value: '"value1"' },
    { name: 'name2', value: 'val"ue2' },
    { name: 'name3', value: 'val=ue3' },
    { name: 'name4', value: 'val,ue4' },
  ]);
});

it('HA-014 should include set-cookies', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44808' },
}, async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Set-Cookie', [
      'name1=value1; HttpOnly',
      'name2="value2"',
      'name3=value4; Path=/; Domain=example.com; Max-Age=1500; Expires=Wed, 01 Jan 2020 00:00:00 GMT',
      'name4=value4; Expires=Wed, 01 Jan 2020 00:00:00 GMT; Max-Age=1500',
      'name5=value5; Max-Age=',
      'name6=value6; Max-Age=invalid; Expires=Wed, 01 Jan 2020 00:00:00 GMT',
    ]);
    res.end();
  });
  await page.goto(server.EMPTY_PAGE);
  const log = await getLog();
  const cookies = log.entries[0].response.cookies;
  expect(cookies[0]).toEqual({ name: 'name1', value: 'value1', httpOnly: true });
  expect(cookies[1]).toEqual({ name: 'name2', value: '"value2"' });
  expect(new Date(cookies[2].expires!).valueOf()).toBeGreaterThan(Date.now());
  expect(new Date(cookies[3].expires!).valueOf()).toBeGreaterThan(Date.now());
  expect(cookies[4]).toEqual({ name: 'name5', value: 'value5' });
  expect(cookies[5]).toEqual({ name: 'name6', value: 'value6', expires: '2020-01-01T00:00:00.000Z' });
});

it('HA-015 should include set-cookies without equals sign as nameless', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43155' },
}, async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Set-Cookie', ['token; HttpOnly']);
    res.end();
  });
  await page.goto(server.EMPTY_PAGE);
  const log = await getLog();
  expect(log.entries[0].response.cookies).toEqual([{ name: '', value: 'token', httpOnly: true }]);
});

it('HA-016 should include set-cookies with lowercase attributes', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Set-Cookie', ['name=value; path=/; httponly; secure; samesite=Lax']);
    res.end();
  });
  await page.goto(server.EMPTY_PAGE);
  const log = await getLog();
  const cookies = log.entries[0].response.cookies;
  expect(cookies[0]).toEqual({ name: 'name', value: 'value', path: '/', httpOnly: true, secure: true, sameSite: 'Lax' });
});

it('HA-017 should skip invalid Expires', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Set-Cookie', [
      'name=value;Expires=Sat Sep 32 01:02:27 CET 2024',
    ]);
    res.end();
  });
  await page.goto(server.EMPTY_PAGE);
  const log = await getLog();
  const cookies = log.entries[0].response.cookies;
  expect(cookies[0]).toEqual({ name: 'name', value: 'value' });
});

it('HA-116 should read two-digit Expires year in set-cookies', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44682' },
}, async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Set-Cookie', ['name=value; Expires=21 Oct 60 07:28:00 GMT']);
    res.end();
  });
  await page.goto(server.EMPTY_PAGE);
  const log = await getLog();
  expect(log.entries[0].response.cookies).toEqual([{ name: 'name', value: 'value', expires: '2060-10-21T07:28:00.000Z' }]);
});

it('HA-018 should include set-cookies with comma', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Set-Cookie', [
      'name1=val, ue1', 'name2=val, ue2',
    ]);
    res.end();
  });
  await page.goto(server.EMPTY_PAGE);
  const log = await getLog();
  const cookies = log.entries[0].response.cookies;
  expect(cookies[0]).toEqual({ name: 'name1', value: 'val, ue1' });
  expect(cookies[1]).toEqual({ name: 'name2', value: 'val, ue2' });
});

it('HA-019 should include secure set-cookies', async ({ contextFactory, httpsServer }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  httpsServer.setRoute('/empty.html', (req, res) => {
    res.setHeader('Set-Cookie', [
      'name1=value1; Secure',
    ]);
    res.end();
  });
  await page.goto(httpsServer.EMPTY_PAGE);
  const log = await getLog();
  const cookies = log.entries[0].response.cookies;
  expect(cookies[0]).toEqual({ name: 'name1', value: 'value1', secure: true });
});

it('HA-020 should record request overrides', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.route('**/foo', route => {
    void route.fallback({
      url: server.EMPTY_PAGE,
      method: 'POST',
      headers: {
        ...route.request().headers(),
        'content-type': 'text/plain',
        'cookie': 'foo=bar',
        'custom': 'value'
      },
      postData: 'Hi!'
    });
  });

  await page.goto(server.PREFIX + '/foo');
  const log = await getLog();
  const request = log.entries[0].request;
  expect(request.url).toBe(server.EMPTY_PAGE);
  expect(request.method).toBe('POST');
  expect(request.headers).toContainEqual({ name: 'custom', value: 'value' });
  expect(request.cookies).toEqual([]);
  expect(request.postData).toEqual({ 'mimeType': 'text/plain', 'params': [], 'text': 'Hi!' });
});

it('HA-021 should include content @smoke', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.PREFIX + '/har.html');
  await page.evaluate(() => fetch('/pptr.png').then(r => r.arrayBuffer()));
  const log = await getLog();

  expect(log.entries[0].response.content.encoding).toBe(undefined);
  expect(log.entries[0].response.content.mimeType).toBe('text/html; charset=utf-8');
  expect(log.entries[0].response.content.text).toContain('HAR Page');
  expect(log.entries[0].response.content.size).toBeGreaterThanOrEqual(96);
  expect(log.entries[0].response.content.compression).toBe(0);

  expect(log.entries[1].response.content.encoding).toBe(undefined);
  expect(log.entries[1].response.content.mimeType).toBe('text/css; charset=utf-8');
  expect(log.entries[1].response.content.text).toContain('pink');
  expect(log.entries[1].response.content.size).toBeGreaterThanOrEqual(37);
  expect(log.entries[1].response.content.compression).toBe(0);

  expect(log.entries[2].response.content.encoding).toBe('base64');
  expect(log.entries[2].response.content.mimeType).toBe('image/png');
  expect(Buffer.from(log.entries[2].response.content.text!, 'base64').byteLength).toBeGreaterThan(0);
  expect(log.entries[2].response.content.size).toBeGreaterThanOrEqual(6000);
  expect(log.entries[2].response.content.compression).toBe(0);
});

it('HA-113 should store binary content with a textual mime type as base64', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43493' },
}, async ({ contextFactory, server, browserName }, testInfo) => {
  it.fixme(browserName === 'webkit', 'WebKit decodes the body of a textual resource before it gets to us');
  const body = Buffer.from([0x80, 0xc3, 0x28, 0xff, 0x41]);
  server.setRoute('/binary.js', (req, res) => {
    res.setHeader('Content-Type', 'application/javascript');
    res.end(body);
  });
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  await page.evaluate(() => fetch('/binary.js').then(r => r.arrayBuffer()));
  const log = await getLog();
  const content = log.entries.find(entry => entry.request.url.endsWith('/binary.js'))!.response.content;
  expect(content.encoding).toBe('base64');
  expect(Buffer.from(content.text!, 'base64')).toEqual(body);
});

it('HA-022 should use attach mode for zip extension', async ({ contextFactory, server }, testInfo) => {
  const { page, getZip } = await pageWithHar(contextFactory, testInfo, { outputPath: 'test.har.zip' });
  await page.goto(server.PREFIX + '/har.html');
  await page.evaluate(() => fetch('/pptr.png').then(r => r.arrayBuffer()));
  const zip = await getZip();
  const log = JSON.parse(zip.get('har.har')!.toString())['log'] as Log;
  expect(log.entries[0].response.content.text).toBe(undefined);
  expect(zip.get('75841480e2606c03389077304342fac2c58ccb1b.html')!.toString()).toContain('HAR Page');
});

it('HA-023 should omit content', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo, { content: 'omit', outputPath: 'test.har' });
  await page.goto(server.PREFIX + '/har.html');
  await page.evaluate(() => fetch('/pptr.png').then(r => r.arrayBuffer()));
  const log = await getLog();
  expect(log.entries[0].response.content.text).toBe(undefined);
  expect(log.entries[0].response.content._file).toBe(undefined);
});

it('HA-024 should omit content legacy', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo, { omitContent: true, outputPath: 'test.har' });
  await page.goto(server.PREFIX + '/har.html');
  await page.evaluate(() => fetch('/pptr.png').then(r => r.arrayBuffer()));
  const log = await getLog();
  expect(log.entries[0].response.content.text).toBe(undefined);
  expect(log.entries[0].response.content._file).toBe(undefined);
});

it('HA-025 should attach content', async ({ contextFactory, server }, testInfo) => {
  const { page, getZip } = await pageWithHar(contextFactory, testInfo, { content: 'attach', outputPath: 'test.har.zip' });
  await page.goto(server.PREFIX + '/har.html');
  await page.evaluate(() => fetch('/pptr.png').then(r => r.arrayBuffer()));
  const zip = await getZip();
  const log = JSON.parse(zip.get('har.har')!.toString())['log'] as Log;

  expect(log.entries[0].response.content.encoding).toBe(undefined);
  expect(log.entries[0].response.content.mimeType).toBe('text/html; charset=utf-8');
  expect(log.entries[0].response.content._file).toContain('75841480e2606c03389077304342fac2c58ccb1b');
  expect(log.entries[0].response.content.size).toBeGreaterThanOrEqual(96);
  expect(log.entries[0].response.content.compression).toBe(0);

  expect(log.entries[1].response.content.encoding).toBe(undefined);
  expect(log.entries[1].response.content.mimeType).toBe('text/css; charset=utf-8');
  expect(log.entries[1].response.content._file).toContain('79f739d7bc88e80f55b9891a22bf13a2b4e18adb');
  expect(log.entries[1].response.content.size).toBeGreaterThanOrEqual(37);
  expect(log.entries[1].response.content.compression).toBe(0);

  expect(log.entries[2].response.content.encoding).toBe(undefined);
  expect(log.entries[2].response.content.mimeType).toBe('image/png');
  expect(log.entries[2].response.content._file).toContain('a4c3a18f0bb83f5d9fe7ce561e065c36205762fa');
  expect(log.entries[2].response.content.size).toBeGreaterThanOrEqual(6000);
  expect(log.entries[2].response.content.compression).toBe(0);

  expect(zip.get('75841480e2606c03389077304342fac2c58ccb1b.html')!.toString()).toContain('HAR Page');
  expect(zip.get('79f739d7bc88e80f55b9891a22bf13a2b4e18adb.css')!.toString()).toContain('pink');
  expect(zip.get('a4c3a18f0bb83f5d9fe7ce561e065c36205762fa.png')!.byteLength).toBe(log.entries[2].response.content.size);
});

it('HA-026 should filter by glob', async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('test.har');
  const context = await contextFactory({ baseURL: server.PREFIX, recordHar: { path: harPath, urlFilter: '/*.css' }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await page.goto('/har.html');
  await context.close();
  const log = JSON.parse(fs.readFileSync(harPath).toString())['log'] as Log;
  expect(log.entries.length).toBe(1);
  expect(log.entries[0].request.url.endsWith('one-style.css')).toBe(true);
});

it('HA-027 should filter by regexp', async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('test.har');
  const context = await contextFactory({ recordHar: { path: harPath, urlFilter: /HAR.X?HTML/i }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await page.goto(server.PREFIX + '/har.html');
  await context.close();
  const log = JSON.parse(fs.readFileSync(harPath).toString())['log'] as Log;
  expect(log.entries.length).toBe(1);
  expect(log.entries[0].request.url.endsWith('har.html')).toBe(true);
});

it('HA-028 should include sizes', async ({ contextFactory, server, asset }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.PREFIX + '/har.html');
  const log = await getLog();
  expect(log.entries.length).toBe(2);
  expect(log.entries[0].request.url.endsWith('har.html')).toBe(true);
  expect(log.entries[0].request.headersSize).toBeGreaterThanOrEqual(100);
  expect(log.entries[0].response.bodySize).toBe(fs.statSync(asset('har.html')).size);
  expect(log.entries[0].response.headersSize).toBeGreaterThanOrEqual(100);
  expect(log.entries[0].response._transferSize).toBeGreaterThanOrEqual(250);

  expect(log.entries[1].request.url.endsWith('one-style.css')).toBe(true);
  expect(log.entries[1].response.bodySize).toBe(fs.statSync(asset('one-style.css')).size);
  expect(log.entries[1].response.headersSize).toBeGreaterThanOrEqual(100);
  expect(log.entries[1].response._transferSize).toBeGreaterThanOrEqual(150);
});

it('HA-029 should work with gzip compression', async ({ contextFactory, server, browserName }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  server.enableGzip('/simplezip.json');
  const response = await page.goto(server.PREFIX + '/simplezip.json');
  expect(response!.headers()['content-encoding']).toBe('gzip');
  const log = await getLog();
  expect(log.entries.length).toBe(1);
  expect(log.entries[0].response.content.compression).toBeGreaterThan(4000);
});

it('HA-030 should calculate time', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44807' },
}, async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.PREFIX + '/har.html');
  const log = await getLog();
  const { time, timings: { blocked, dns, connect, send, wait, receive, ssl } } = log.entries[0];
  expect(time).toBeGreaterThan(0);
  expect.soft(ssl).toBe(-1);
  expect(time).toBeCloseTo([blocked, dns, connect, send, wait, receive].reduce<number>((total, value) => total + Math.max(value ?? 0, 0), 0), 5);
});

it('HA-117 should calculate HTTPS time', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44807' },
}, async ({ contextFactory, httpsServer }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  const response = await page.goto(httpsServer.EMPTY_PAGE);
  const log = await getLog();
  const { time, timings: { blocked, dns, connect, send, wait, receive, ssl } } = log.entries[0];
  if (response!.request().timing().secureConnectionStart === -1) {
    expect(ssl).toBe(-1);
  } else {
    expect(ssl).toBeGreaterThan(0);
    expect(connect).toBeGreaterThanOrEqual(ssl);
  }
  expect(time).toBeCloseTo([blocked, dns, connect, send, wait, receive].reduce<number>((total, value) => total + Math.max(value ?? 0, 0), 0), 5);
});

it('HA-031 should return receive time', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.PREFIX + '/har.html');
  const log = await getLog();
  expect(log.entries[0].timings.receive).toBeGreaterThan(0);
});

it('HA-032 should report the correct _transferSize with PNG files', async ({ contextFactory, server, asset }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  await page.setContent(`
    <img src="${server.PREFIX}/pptr.png" />
  `);
  const log = await getLog();
  expect(log.entries[1].response._transferSize).toBeGreaterThan(fs.statSync(asset('pptr.png')).size);
});

it('HA-033 should have -1 _transferSize when its a failed request', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  server.setRoute('/one-style.css', (req, res) => {
    res.setHeader('Content-Type', 'text/css');
    res.socket!.destroy();
  });
  const failedRequests = [];
  page.on('requestfailed', request => failedRequests.push(request));
  await page.goto(server.PREFIX + '/har.html');
  const log = await getLog();
  expect(log.entries[1].request.url.endsWith('/one-style.css')).toBe(true);
  expect(log.entries[1].response._transferSize).toBe(-1);
});

it('HA-034 should record failed request headers', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  server.setRoute('/har.html', (req, res) => {
    res.socket!.destroy();
  });
  await page.goto(server.PREFIX + '/har.html').catch(() => {});
  const log = await getLog();
  expect(log.entries[0].response._failureText).toBeTruthy();
  const request = log.entries[0].request;
  expect(request.url.endsWith('/har.html')).toBe(true);
  expect(request.method).toBe('GET');
  expect(request.headers).toContainEqual(expect.objectContaining({ name: 'User-Agent' }));
});

it('HA-035 should record failed request overrides', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  server.setRoute('/empty.html', (req, res) => {
    res.socket!.destroy();
  });
  await page.route('**/foo', route => {
    void route.fallback({
      url: server.EMPTY_PAGE,
      method: 'POST',
      headers: {
        ...route.request().headers(),
        'content-type': 'text/plain',
        'cookie': 'foo=bar',
        'custom': 'value'
      },
      postData: 'Hi!'
    });
  });
  await page.goto(server.PREFIX + '/foo').catch(() => {});
  const log = await getLog();
  expect(log.entries[0].response._failureText).toBeTruthy();
  const request = log.entries[0].request;
  expect(request.url).toBe(server.EMPTY_PAGE);
  expect(request.method).toBe('POST');
  expect(request.headers).toContainEqual({ name: 'custom', value: 'value' });
  expect(request.cookies).toEqual([]);
  expect(request.postData).toEqual({ 'mimeType': 'text/plain', 'params': [], 'text': 'Hi!' });
});

it('HA-036 should report the correct request body size', async ({ contextFactory, server }, testInfo) => {
  server.setRoute('/api', (req, res) => res.end());
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  await Promise.all([
    page.waitForResponse(server.PREFIX + '/api1'),
    page.evaluate(() => {
      void fetch('/api1', {
        method: 'POST',
        body: 'abc123'
      });
    })
  ]);
  const log = await getLog();
  expect(log.entries[1].request.bodySize).toBe(6);
});

it('HA-037 should report the correct request body size when the bodySize is 0', async ({ contextFactory, server }, testInfo) => {
  server.setRoute('/api', (req, res) => res.end());
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  await Promise.all([
    page.waitForResponse(server.PREFIX + '/api2'),
    page.evaluate(() => {
      void fetch('/api2', {
        method: 'POST',
        body: ''
      });
    })
  ]);
  const log = await getLog();
  expect(log.entries[1].request.bodySize).toBe(0);
});

it('HA-038 should report the correct response body size when the bodySize is 0', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  const response = await page.goto(server.EMPTY_PAGE);
  await response!.finished();
  const log = await getLog();
  expect(log.entries[0].response.bodySize).toBe(0);
});

it('HA-039 should have popup requests', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  await page.setContent('<a target=_blank rel=noopener href="/one-style.html">yo</a>');
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.click('a'),
  ]);
  await popup.waitForLoadState();
  const log = await getLog();

  expect(log.pages!.length).toBe(2);

  const entries = log.entries.filter(entry => entry.pageref === log.pages![1].id);
  expect(entries.length).toBe(2);
  expect(entries[0].request.url).toBe(server.PREFIX + '/one-style.html');
  expect(entries[0].response.status).toBe(200);
  expect(entries[1].request.url).toBe(server.PREFIX + '/one-style.css');
  expect(entries[1].response.status).toBe(200);
});

it('HA-040 should not contain internal pages', async ({ browserName, contextFactory, server }, testInfo) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/6743' });

  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Set-Cookie', 'name=value');
    res.end();
  });

  const { page, context, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);

  const cookies = await context.cookies();
  expect(cookies.length).toBe(1);
  // Get storage state, this create internal page.
  await context.storageState();

  const log = await getLog();
  expect(log.pages!.length).toBe(1);
});

it('HA-041 should have connection details', async ({ contextFactory, server, browserName, platform, mode }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  const log = await getLog();
  const { serverIPAddress, _serverPort: port, _securityDetails: securityDetails } = log.entries[0];
  expect(serverIPAddress).toMatch(/^127\.0\.0\.1|\[::1\]/);
  expect(port).toBe(server.PORT);
  expect(securityDetails).toEqual({});
});

it('HA-042 should have security details', async ({ contextFactory, httpsServer, browserName, platform, mode, channel, isFrozenWebkit }, testInfo) => {
  it.fail(browserName === 'webkit' && platform === 'win32' && channel !== 'webkit-wsl');
  it.skip(isFrozenWebkit);

  const { page, context, getLog } = await pageWithHar(contextFactory, testInfo);
  const apiHarPath = testInfo.outputPath('api.har');
  await context.request.tracing.startHar(apiHarPath);
  await page.goto(httpsServer.EMPTY_PAGE);
  await page.request.get(httpsServer.EMPTY_PAGE);
  await context.request.tracing.stopHar();
  const log = await getLog();
  expect(log.entries).toHaveLength(1);
  const { serverIPAddress, _serverPort: port, _securityDetails: securityDetails } = log.entries[0];
  expect(serverIPAddress).toMatch(/^127\.0\.0\.1|\[::1\]/);
  expect(port).toBe(httpsServer.PORT);
  if (browserName === 'webkit')
    expect(securityDetails).toEqual({ protocol: 'TLS 1.3', subjectName: 'playwright-test', validFrom: 1691708270, validTo: 2007068270 });
  else
    expect(securityDetails).toEqual({ issuer: 'playwright-test', protocol: 'TLS 1.3', subjectName: 'playwright-test', validFrom: 1691708270, validTo: 2007068270 });

  const apiLog = JSON.parse(fs.readFileSync(apiHarPath).toString()).log as Log;
  expect(apiLog.entries).toHaveLength(1);
  expect(apiLog.entries[0]._securityDetails).toEqual({ issuer: 'playwright-test', protocol: 'TLSv1.3', subjectName: 'playwright-test', validFrom: 1691708270, validTo: 2007068270 });
});

it('HA-043 should have connection details for redirects', async ({ contextFactory, server, browserName, mode }, testInfo) => {
  server.setRedirect('/foo.html', '/empty.html');
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.PREFIX + '/foo.html');
  const log = await getLog();
  expect(log.entries.length).toBe(2);

  const detailsFoo = log.entries[0];

  if (browserName === 'webkit') {
    expect(detailsFoo.serverIPAddress).toBeUndefined();
    expect(detailsFoo._serverPort).toBeUndefined();
  } else {
    expect(detailsFoo.serverIPAddress).toMatch(/^127\.0\.0\.1|\[::1\]/);
    expect(detailsFoo._serverPort).toBe(server.PORT);
  }

  const detailsEmpty = log.entries[1];
  expect(detailsEmpty.serverIPAddress).toMatch(/^127\.0\.0\.1|\[::1\]/);
  expect(detailsEmpty._serverPort).toBe(server.PORT);
});

it('HA-044 should have connection details for failed requests', async ({ contextFactory, server, browserName, platform, mode }, testInfo) => {
  server.setRoute('/one-style.css', (_, res) => {
    res.setHeader('Content-Type', 'text/css');
    res.socket!.destroy();
  });
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.PREFIX + '/one-style.html');
  const log = await getLog();
  const { serverIPAddress, _serverPort: port } = log.entries[0];
  expect(serverIPAddress).toMatch(/^127\.0\.0\.1|\[::1\]/);
  expect(port).toBe(server.PORT);
});

it('HA-045 should return server address directly from response', async ({ page, server, mode }) => {
  const response = await page.goto(server.EMPTY_PAGE);
  const { ipAddress, port } = (await response!.serverAddr())!;
  expect(ipAddress).toMatch(/^127\.0\.0\.1|\[::1\]/);
  expect(port).toBe(server.PORT);
});

it('HA-046 should return security details directly from response', async ({ contextFactory, httpsServer, browserName, platform, isFrozenWebkit }) => {
  it.skip(isFrozenWebkit);

  const context = await contextFactory({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const response = await page.goto(httpsServer.EMPTY_PAGE);
  const securityDetails = await response!.securityDetails();
  if (browserName === 'webkit' && platform === 'win32')
    // WebKit on Windows does not surface the TLS protocol.
    expect({ ...securityDetails, protocol: undefined }).toEqual({ subjectName: 'playwright-test', validFrom: 1691708270, validTo: 2007068270 });
  else if (browserName === 'webkit')
    expect(securityDetails).toEqual({ protocol: 'TLS 1.3', subjectName: 'playwright-test', validFrom: 1691708270, validTo: 2007068270 });
  else
    expect(securityDetails).toEqual({ issuer: 'playwright-test', protocol: 'TLS 1.3', subjectName: 'playwright-test', validFrom: 1691708270, validTo: 2007068270 });
});

it('HA-047 should contain http2 for http2 requests', async ({ contextFactory }, testInfo) => {
  const server = createHttp2Server(await TestServer.certOptions());
  server.on('stream', stream => {
    stream.respond({
      'content-type': 'text/html; charset=utf-8',
      ':status': 200
    });
    stream.end('<h1>Hello World</h1>');
  });
  server.listen(0);

  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(`https://localhost:${(server.address() as AddressInfo).port}`);
  const log = await getLog();
  expect(log.entries[0].request.httpVersion).toBe('HTTP/2.0');
  expect(log.entries[0].response.httpVersion).toBe('HTTP/2.0');
  expect(log.entries[0].response.content.text).toBe('<h1>Hello World</h1>');
  server.close();
});

it('HA-048 should filter favicon and favicon redirects', async ({ server, browserName, headless, asset, contextFactory, channel }, testInfo) => {
  it.skip(headless && browserName !== 'firefox', 'headless browsers, except firefox, do not request favicons');
  it.skip(!headless && browserName === 'webkit', 'headed webkit does not have a favicon feature');

  const { page, getLog } = await pageWithHar(contextFactory, testInfo);

  // Browsers aggressively cache favicons, so force bust with the
  // `d` parameter to make iterating on this test more predictable and isolated.
  const favicon = `/no-cache-2/favicon.ico`;
  const hashedFaviconUrl = `/favicon-hashed.ico`;
  server.setRedirect(favicon, hashedFaviconUrl);
  server.setRoute(hashedFaviconUrl, (req, res) => {
    server.serveFile(req, res, asset('media-query-prefers-color-scheme.svg'));
  });

  server.setRoute('/page.html', (_, res) => {
    res.end(`
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <link rel="icon" type="image/svg+xml" href="${favicon}">
          <title>SVG Favicon Test</title>
        </head>
        <body>
          favicons
        </body>
      </html>
`);
  });

  await Promise.all([
    server.waitForRequest(favicon),
    server.waitForRequest(hashedFaviconUrl),
    page.goto(server.PREFIX + '/page.html'),
  ]);

  await page.waitForTimeout(500);
  // Text still being around ensures we haven't actually lost our browser to a crash.
  await page.waitForSelector('text=favicons');

  // favicon and 302 redirects to favicons should be filtered out of request logs
  const log = await getLog();
  expect(log.entries.length).toBe(1);
  const entry = log.entries[0];
  expect(entry.request.url).toBe(server.PREFIX + '/page.html');
});

it('HA-049 should have different hars for concurrent contexts', async ({ contextFactory }, testInfo) => {
  const session0 = await pageWithHar(contextFactory, testInfo, { outputPath: 'test-0.har' });
  await session0.page.goto('data:text/html,<title>Zero</title>');
  await session0.page.waitForLoadState('domcontentloaded');

  const session1 = await pageWithHar(contextFactory, testInfo, { outputPath: 'test-1.har' });
  await session1.page.goto('data:text/html,<title>One</title>');
  await session1.page.waitForLoadState('domcontentloaded');

  // Trigger flushing on the server and ensure they are not racing to same
  // location. NB: Run this test with --repeat-each 10.
  const [log0, log1] = await Promise.all([
    session0.getLog(),
    session1.getLog()
  ]);

  {
    expect(log0.pages!.length).toBe(1);
    const pageEntry = log0.pages![0];
    expect(pageEntry.title).toBe('Zero');
  }

  {
    expect(log1.pages!.length).toBe(1);
    const pageEntry = log1.pages![0];
    expect(pageEntry.id).not.toBe(log0.pages![0].id);
    expect(pageEntry.title).toBe('One');
  }
});

it('HA-050 should exclude API request', async ({ contextFactory, server }, testInfo) => {
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  await page.request.get(server.PREFIX + '/simple.json');
  const log = await getLog();
  expect(log.entries.map(entry => entry.request.url)).toEqual([server.EMPTY_PAGE]);
});

it('HA-051 should correctly record API request cookies with equals sign in value', async ({ contextFactory, server }, testInfo) => {
  const context = await contextFactory();
  const harPath = testInfo.outputPath('request.har');
  await context.request.tracing.startHar(harPath);
  const url = server.PREFIX + '/simple.json';
  await context.request.get(url, {
    headers: { cookie: 'token=abc=xyz; other=val' },
  });
  await context.request.tracing.stopHar();
  await context.close();
  const log = JSON.parse(fs.readFileSync(harPath).toString()).log as Log;
  expect(log.entries[0].request.cookies).toEqual([
    { name: 'token', value: 'abc=xyz' },
    { name: 'other', value: 'val' },
  ]);
});

it('HA-052 should record nameless API request cookies', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43155' },
}, async ({ contextFactory, server }, testInfo) => {
  const context = await contextFactory();
  const harPath = testInfo.outputPath('request.har');
  await context.request.tracing.startHar(harPath);
  await context.request.get(server.PREFIX + '/simple.json', {
    headers: { cookie: 'nameless; other=val' },
  });
  await context.request.tracing.stopHar();
  await context.close();
  const log = JSON.parse(fs.readFileSync(harPath).toString()).log as Log;
  expect(log.entries[0].request.cookies).toEqual([
    { name: '', value: 'nameless' },
    { name: 'other', value: 'val' },
  ]);
});

it('HA-053 should respect minimal mode for API Requests', async ({ contextFactory, server }, testInfo) => {
  const context = await contextFactory();
  const harPath = testInfo.outputPath('request.har');
  await context.request.tracing.startHar(harPath, { mode: 'minimal' });
  const url = server.PREFIX + '/simple.json';
  await context.request.post(url, {
    headers: { cookie: 'a=b; c=d' },
    data: { foo: 'bar' }
  });
  await context.request.tracing.stopHar();
  await context.close();
  const { entries } = JSON.parse(fs.readFileSync(harPath).toString()).log as Log;
  expect(entries).toHaveLength(1);
  const [entry] = entries;
  expect(entry.timings).toEqual({ receive: -1, send: -1, wait: -1 });
  expect(entry.serverIPAddress).toBeUndefined();
  expect(entry._serverPort).toBeUndefined();
  expect(entry.request.cookies).toEqual([]);
  expect(entry.request.bodySize).toBe(-1);
  expect(entry.response.bodySize).toBe(-1);
});

it('HA-054 should include redirects from API request', async ({ contextFactory, server }, testInfo) => {
  server.setRedirect('/redirect-me', '/simple.json');
  const context = await contextFactory();
  const harPath = testInfo.outputPath('request.har');
  await context.request.tracing.startHar(harPath);
  await context.request.post(server.PREFIX + '/redirect-me', {
    headers: { cookie: 'a=b; c=d' },
    data: { foo: 'bar' }
  });
  await context.request.tracing.stopHar();
  await context.close();
  const log = JSON.parse(fs.readFileSync(harPath).toString()).log as Log;
  expect(log.entries.length).toBe(2);
  const [redirect, json] = log.entries;
  expect(redirect.request.url).toBe(server.PREFIX + '/redirect-me');
  expect(json.request.url).toBe(server.PREFIX + '/simple.json');
  expect(redirect.response.bodySize).toBe(-1);
  expect(redirect.response.content.size).toBe(-1);
  expect(redirect.timings).toBeDefined();
  expect(json.timings).toBeDefined();
});

it('HA-055 should not hang on resources served from cache', async ({ contextFactory, server, browserName, isBidi }, testInfo) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/11435' });
  server.setRoute('/one-style.css', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/css',
      'Cache-Control': 'public, max-age=10031518'
    });
    res.end(`body { background: red }`);
  });
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.PREFIX + '/har.html');
  await page.goto(server.PREFIX + '/har.html');
  const log = await getLog();
  const entries = log.entries.filter(e => e.request.url.endsWith('one-style.css'));
  // In firefox no request events are fired for cached resources.
  if (browserName === 'firefox' && !isBidi)
    expect(entries.length).toBe(1);
  else
    expect(entries.length).toBe(2);
});

it('HA-056 should not hang on slow chunked response', async ({ browserName, browser, contextFactory, server }, testInfo) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/21182' });
  server.setRoute('/empty.html', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/html',
    });
    res.end(`<script>
    let receivedFirstData = new Promise(f => {
      setTimeout(() =>  {
        var x = new XMLHttpRequest();
        x.open("GET", "slow.txt");
        x.onprogress = () => f();
        x.send();
      }, 0);
    });
    </script>`);
  });
  server.setRoute('/slow.txt', async (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/plain',
      'Transfer-Encoding': 'chunked',
      'Content-length': '2023'
    });
    res.write('begin');
  });
  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.EMPTY_PAGE);
  await page.evaluate(() => (window as any).receivedFirstData);
  const log = await getLog();

  expect(log.browser!.name).toBe(browserName);
  expect(log.browser!.version).toBe(browser.version());
});

it('HA-057 should close the context when saving the har fails', async ({ contextFactory, server }, testInfo) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42231' });
  const filePath = testInfo.outputPath('not-a-directory');
  fs.writeFileSync(filePath, 'data');
  const context = await contextFactory({ recordHar: { path: path.join(filePath, 'test.har') } });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  const closed = new Promise(f => context.on('close', f));
  await expect(context.close()).rejects.toThrow(/ENOTDIR|ENOENT|EEXIST/);
  await closed;
  await context.close();
});

it('HA-058 should support HAR larger than 512MB', async ({ contextFactory, server, browserName }, testInfo) => {
  it.skip(browserName !== 'chromium', 'serializer is browser-agnostic; one browser is enough');
  it.slow();
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/36707' });

  const harPath = testInfo.outputPath('test.har');
  const context = await contextFactory();
  await context.request.tracing.startHar(harPath);

  // 30 x 20MB textual responses push the HAR JSON past V8's ~512MB max
  // string length. Each body still fits in a single string; only the
  // aggregate would overflow the previous tokens.join('').
  const body = 'a'.repeat(20 * 1024 * 1024);
  server.setRoute('/large', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(body);
  });
  for (let i = 0; i < 30; i++)
    await context.request.get(`${server.PREFIX}/large`);
  await context.request.tracing.stopHar();
  await context.close();

  const stats = fs.statSync(harPath);
  expect(stats.size).toBeGreaterThan(512 * 1024 * 1024);

  // Reading the whole file as a string would re-hit V8's limit, so
  // sample the head and tail to verify structural sanity.
  const fd = fs.openSync(harPath, 'r');
  const head = Buffer.alloc(64);
  fs.readSync(fd, head, 0, 64, 0);
  const tail = Buffer.alloc(64);
  fs.readSync(fd, tail, 0, 64, stats.size - 64);
  fs.closeSync(fd);
  expect(head.toString()).toMatch(/^\{\s*"log"\s*:\s*\{/);
  expect(tail.toString()).toMatch(/\}\s*\}\s*$/);
});

it('HA-059 should record resource type', async ({ contextFactory, server, asset }, testInfo) => {
  server.setRoute('/resource-types.html', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`
      <link rel="stylesheet" href="/resource-type-stylesheet.css">
      <script src="/resource-type-script.js"></script>
      <img src="/resource-type-image.png">
    `);
  });
  server.setRoute('/resource-type-stylesheet.css', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/css' });
    res.end(`
      @font-face {
        font-family: 'iconfont';
        src: url('/resource-type-font.woff2') format('woff2');
      }
      body { font-family: 'iconfont'; }
    `);
  });
  server.setRoute('/resource-type-font.woff2', (req, res) => {
    server.serveFile(req, res, asset('webfont/iconfont.woff2'));
  });
  server.setRoute('/resource-type-script.js', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/javascript' });
    res.end('window.__loaded = true;');
  });
  server.setRoute('/resource-type-image.png', (req, res) => {
    server.serveFile(req, res, asset('pptr.png'));
  });

  const { page, getLog } = await pageWithHar(contextFactory, testInfo);
  await page.goto(server.PREFIX + '/resource-types.html');
  await page.evaluate(() => fetch('/resource-type-fetch').catch(() => {}));
  await page.evaluate(() => new Promise<void>(resolve => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', '/resource-type-xhr');
    xhr.onloadend = () => resolve();
    xhr.send();
  }));
  const log = await getLog();

  const typeForURL = log.entries.reduce((accumulator, entry) => {
    accumulator[entry.request.url] = entry._resourceType;
    return accumulator;
  }, {});
  expect(typeForURL).toMatchObject({
    [server.PREFIX + '/resource-types.html']: 'document',
    [server.PREFIX + '/resource-type-stylesheet.css']: 'stylesheet',
    [server.PREFIX + '/resource-type-script.js']: 'script',
    [server.PREFIX + '/resource-type-image.png']: 'image',
    [server.PREFIX + '/resource-type-font.woff2']: 'font',
    [server.PREFIX + '/resource-type-fetch']: 'fetch',
    [server.PREFIX + '/resource-type-xhr']: 'xhr',
  });
});

it.describe('tracing.startHar', () => {
  it('HA-115 should wait for response bodies added while flushing', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44427' },
  }, async ({ contextFactory, server, toImpl }, testInfo) => {
    const context = await contextFactory();
    const page = await context.newPage();
    const page2 = await context.newPage();
    await page.goto(server.EMPTY_PAGE);
    await page2.goto(server.EMPTY_PAGE);

    const bodies = ['/body-1', '/body-2'].map(url => ({
      url: server.PREFIX + url,
      started: new ManualPromise(),
      release: new ManualPromise(),
    }));
    for (const body of bodies) {
      server.setRoute(new URL(body.url).pathname, (_, res) => {
        res.setHeader('Content-Type', 'text/plain');
        res.end(body.url);
      });
    }
    toImpl(context).on('response', (response: { url(): string, internalBody(): Promise<Buffer> }) => {
      const body = bodies.find(body => body.url === response.url());
      if (!body)
        return;
      const internalBody = response.internalBody.bind(response);
      response.internalBody = async () => {
        const buffer = await internalBody();
        body.started.resolve();
        await body.release;
        return buffer;
      };
    });

    const harPath = testInfo.outputPath('tracing.har');
    await context.tracing.startHar(harPath);
    await page.evaluate(url => fetch(url).then(response => response.text()), bodies[0].url);
    await bodies[0].started;
    const stopPromise = context.tracing.stopHar();
    await page2.evaluate(url => fetch(url).then(response => response.text()), bodies[1].url);
    await bodies[1].started;

    bodies[0].release.resolve();
    // Let the first body finish flushing before releasing the second in the next task.
    setImmediate(() => bodies[1].release.resolve());
    await stopPromise;

    const log = JSON.parse(fs.readFileSync(harPath).toString()).log as Log;
    expect(log.entries.map(entry => entry.response.content.text)).toEqual(bodies.map(body => body.url));
  });

  it('HA-060 should record a HAR with options', async ({ contextFactory, server }, testInfo) => {
    const context = await contextFactory();
    const harPath = testInfo.outputPath('tracing.har');
    await context.tracing.startHar(harPath, { mode: 'minimal', urlFilter: '**/one-style.css' });
    const page = await context.newPage();
    await page.goto(server.PREFIX + '/one-style.html');
    await context.tracing.stopHar();
    await context.close();

    const log = JSON.parse(fs.readFileSync(harPath).toString()).log as Log;
    const urls = log.entries.map(e => e.request.url);
    expect(urls).toEqual([server.PREFIX + '/one-style.css']);
    // Minimal mode drops body sizes.
    expect(log.entries[0].request.bodySize).toBe(-1);
  });

  it('HA-061 should record a HAR for a context APIRequestContext', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44807' },
  }, async ({ contextFactory, server }, testInfo) => {
    const context = await contextFactory();
    const harPath = testInfo.outputPath('request.har');
    await context.request.tracing.startHar(harPath);
    const page = await context.newPage();
    await page.goto(server.EMPTY_PAGE);
    const url = server.PREFIX + '/simple.json';
    const response = await context.request.post(url, {
      headers: { cookie: 'a=b; c=d' },
      data: { foo: 'bar' }
    });
    const responseBody = await response.body();
    await context.request.tracing.stopHar();
    await context.close();

    const log = JSON.parse(fs.readFileSync(harPath).toString()).log as Log;
    expect(log.entries).toHaveLength(1);
    const entry = log.entries[0];
    expect(entry.request.url).toBe(url);
    expect(entry.request.method).toBe('POST');
    expect(entry.request.httpVersion).toBe('HTTP/1.1');
    expect(entry.request.cookies).toEqual([
      {
        'name': 'a',
        'value': 'b'
      },
      {
        'name': 'c',
        'value': 'd'
      }
    ]);
    expect(entry.request.headers.length).toBeGreaterThan(1);
    expect(entry.request.headers.find(h => h.name.toLowerCase() === 'user-agent')).toBeTruthy();
    expect(entry.request.headers.find(h => h.name.toLowerCase() === 'content-type')?.value).toBe('application/json');
    expect(entry.request.headers.find(h => h.name.toLowerCase() === 'content-length')?.value).toBe('13');
    expect(entry.request.bodySize).toBe(13);

    expect(entry.response.status).toBe(200);
    expect(entry.response.headers.find(h => h.name.toLowerCase() === 'content-type')?.value).toContain('application/json');
    expect(entry.response.content.size).toBe(15);
    expect(entry.response.content.text).toBe(responseBody.toString());
    expect(entry.response.bodySize).toBe(15);

    expect(entry.time).toBeGreaterThan(0);
    expect(entry.timings).toEqual(expect.objectContaining({
      blocked: -1,
      connect: expect.any(Number),
      dns: expect.any(Number),
      receive: expect.any(Number),
      send: expect.any(Number),
      ssl: expect.any(Number),
      wait: expect.any(Number),
    }));
    const { blocked, dns, connect, send, wait, receive } = entry.timings;
    expect.soft(entry.time).toBeCloseTo([blocked, dns, connect, send, wait, receive].reduce<number>((total, value) => total + Math.max(value ?? 0, 0), 0), 5);
    const timing = response.timing();
    expect.soft(connect).toBeCloseTo(timing.connectEnd - timing.connectStart, 5);
    expect.soft(send + wait).toBeCloseTo(timing.responseStart - timing.requestStart, 5);
    expect(entry.time).toBeCloseTo(timing.responseEnd, 5);

    expect(entry.serverIPAddress).toBeDefined();
    expect(entry._serverPort).toEqual(server.PORT);
  });

  it('HA-062 should include pages', async ({ contextFactory, server }, testInfo) => {
    const context = await contextFactory();
    const harPath = testInfo.outputPath('tracing.har');
    await context.tracing.startHar(harPath);
    const page = await context.newPage();
    await page.goto(server.PREFIX + '/title.html');
    const page2 = await context.newPage();
    await page2.goto(server.PREFIX + '/empty.html');
    await page.close(); // Close the page before stopping - it should still be in the har.
    await context.tracing.stopHar();
    await context.close();

    const log = JSON.parse(fs.readFileSync(harPath).toString()).log as Log;
    expect(log.pages.length).toBe(2);
    expect(log.pages[0].title).toBe('Woof-Woof');
    expect(log.pages[1].title).toBe('');
  });

  it('HA-063 should record a zipped HAR for APIRequestContext', async ({ playwright, server }, testInfo) => {
    const request = await playwright.request.newContext();
    const harPath = testInfo.outputPath('tracing.har.zip');
    await request.tracing.startHar(harPath, { content: 'attach' });
    await request.get(server.PREFIX + '/simple.json');
    await request.tracing.stopHar();
    await request.dispose();

    const resources = await parseHar(harPath);
    const log = JSON.parse(resources.get('har.har')!.toString()).log as Log;
    expect(log.entries.some(e => e.request.url === server.PREFIX + '/simple.json')).toBe(true);
  });

  it('HA-064 should record correct cookie expires for APIRequestContext', async ({ playwright, server }, testInfo) => {
    server.setRoute('/set-cookie', (req, res) => {
      res.setHeader('Set-Cookie', 'name=value; Expires=Tue, 01 Jan 2030 00:00:00 GMT');
      res.end('hello');
    });
    const request = await playwright.request.newContext();
    const harPath = testInfo.outputPath('api.har.zip');
    await request.tracing.startHar(harPath, { content: 'attach' });
    await request.get(server.PREFIX + '/set-cookie');
    await request.tracing.stopHar();
    await request.dispose();

    const resources = await parseHar(harPath);
    const log = JSON.parse(resources.get('har.har')!.toString()).log as Log;
    const entry = log.entries.find(e => e.request.url.endsWith('/set-cookie'))!;
    const cookie = entry.response.cookies.find(c => c.name === 'name')!;
    expect(new Date(cookie.expires!).getUTCFullYear()).toBe(2030);
  });

  it('HA-065 should record mixed-case request content-type for APIRequestContext', async ({ playwright, server }, testInfo) => {
    server.setRoute('/post', (req, res) => res.end('ok'));
    const request = await playwright.request.newContext();
    const harPath = testInfo.outputPath('api-post.har.zip');
    await request.tracing.startHar(harPath, { content: 'attach' });
    await request.post(server.PREFIX + '/post', { headers: { 'Content-Type': 'application/json' }, data: Buffer.from('{"a":1}') });
    await request.tracing.stopHar();
    await request.dispose();

    const resources = await parseHar(harPath);
    const log = JSON.parse(resources.get('har.har')!.toString()).log as Log;
    const entry = log.entries.find(e => e.request.url.endsWith('/post'))!;
    expect(entry.request.postData!.mimeType).toBe('application/json');
  });

  it('HA-066 should record a HAR with resourcesDir', async ({ contextFactory, server }, testInfo) => {
    const context = await contextFactory();
    const harPath = testInfo.outputPath('tracing.har');
    const resourcesDir = testInfo.outputPath('har-resources');
    // Relative paths resolve against the current directory.
    await context.tracing.startHar(path.relative(process.cwd(), harPath), { content: 'attach', resourcesDir: path.relative(process.cwd(), resourcesDir) });
    const page = await context.newPage();
    await page.goto(server.PREFIX + '/one-style.html');
    await context.tracing.stopHar();
    await context.close();

    const log = JSON.parse(fs.readFileSync(harPath).toString()).log as Log;
    const styleEntry = log.entries.find(e => e.request.url.endsWith('/one-style.css'))!;
    const file = (styleEntry.response.content as any)._file as string;
    expect(file).toBeTruthy();
    // _file is relative to the har file directory.
    const resourcePath = path.join(path.dirname(harPath), file);
    expect(resourcePath.startsWith(resourcesDir + path.sep)).toBe(true);
    expect(fs.existsSync(resourcePath)).toBe(true);
    expect(fs.readFileSync(resourcePath).toString()).toContain('pink');
  });

  it('HA-067 should reject resourcesDir together with a .zip har file', async ({ contextFactory }, testInfo) => {
    const context = await contextFactory();
    const harPath = testInfo.outputPath('tracing.har.zip');
    const resourcesDir = testInfo.outputPath('har-resources');
    await expect(context.tracing.startHar(harPath, { content: 'attach', resourcesDir })).rejects.toThrow(/resourcesDir option is not compatible with a \.zip har file/);
    await context.close();
  });

  it('HA-124 should record a HAR with resourcesDir over remote connection', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45138' },
  }, async ({ browserType, server, mode }, testInfo) => {
    it.skip(mode !== 'default', 'launchServer requires default browser mode');
    server.setRoute('/post', (req, res) => res.end('ok'));
    const browserServer = await browserType.launchServer();
    try {
      const browser = await browserType.connect(browserServer.wsEndpoint());
      const context = await browser.newContext();
      const harPath = testInfo.outputPath('tracing.har');
      const resourcesDir = testInfo.outputPath('nested', 'har-resources');
      await context.tracing.startHar(harPath, { content: 'attach', resourcesDir });
      const page = await context.newPage();
      await page.goto(server.PREFIX + '/one-style.html');
      await page.evaluate(url => fetch(url, { method: 'POST', body: 'hello-post' }).then(r => r.text()), server.PREFIX + '/post');
      await context.tracing.stopHar();

      const plainHarPath = testInfo.outputPath('plain.har');
      await context.tracing.startHar(plainHarPath, { content: 'attach' });
      await page.reload();
      await context.tracing.stopHar();
      await browser.close();

      const log = JSON.parse(fs.readFileSync(harPath).toString()).log as Log;
      const styleEntry = log.entries.find(e => e.request.url.endsWith('/one-style.css'))!;
      const styleFile = (styleEntry.response.content as any)._file as string;
      expect(styleFile).toMatch(/^nested\/har-resources\/[^/\\]+$/);
      const stylePath = path.join(path.dirname(harPath), styleFile);
      expect(fs.existsSync(stylePath)).toBe(true);
      expect(fs.readFileSync(stylePath).toString()).toContain('pink');

      const postEntry = log.entries.find(e => e.request.url.endsWith('/post'))!;
      const postFile = (postEntry.request.postData as any)._file as string;
      expect(postFile).toMatch(/^nested\/har-resources\/[^/\\]+$/);
      expect(fs.readFileSync(path.join(path.dirname(harPath), postFile)).toString()).toBe('hello-post');

      const plainLog = JSON.parse(fs.readFileSync(plainHarPath).toString()).log as Log;
      const plainEntry = plainLog.entries.find(e => e.request.url.endsWith('/one-style.css'))!;
      const plainFile = (plainEntry.response.content as any)._file as string;
      expect(plainFile).toMatch(/^[^/\\]+$/);
      expect(fs.existsSync(path.join(path.dirname(plainHarPath), plainFile))).toBe(true);
    } finally {
      await browserServer.close();
    }
  });
});
