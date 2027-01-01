/**
 * Copyright Microsoft Corporation. All rights reserved.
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
import * as yazl from 'yazl';
import { extractZip } from '../../packages/utils/third_party/extractZip';

it('HA-124 should follow a HAR subresource redirect with a fragment', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45167' } }, async ({ context, asset }, testInfo) => {
  const harPath = testInfo.outputPath('redirect.har');
  const har = fs.readFileSync(asset('har-fulfill.har'), 'utf8');
  fs.writeFileSync(harPath, har.replace('"value": "http://no.playwright/script2.js"', '"value": "http://no.playwright/script2.js#section"'));
  await context.routeFromHAR(harPath);
  const page = await context.newPage();
  await page.goto('http://no.playwright/');
  expect(await page.evaluate('window.value')).toBe('foo');
});

it('HA-068 should context.routeFromHAR, matching the method and following redirects', async ({ context, asset }) => {
  const path = asset('har-fulfill.har');
  await context.routeFromHAR(path);
  const page = await context.newPage();
  await page.goto('http://no.playwright/');
  // HAR contains a redirect for the script that should be followed automatically.
  expect(await page.evaluate('window.value')).toBe('foo');
  // HAR contains a POST for the css file that should not be used.
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(255, 0, 0)');
});

it('HA-069 should page.routeFromHAR, matching the method and following redirects', async ({ context, asset }) => {
  const path = asset('har-fulfill.har');
  const page = await context.newPage();
  await page.routeFromHAR(path);
  await page.goto('http://no.playwright/');
  // HAR contains a redirect for the script that should be followed automatically.
  expect(await page.evaluate('window.value')).toBe('foo');
  // HAR contains a POST for the css file that should not be used.
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(255, 0, 0)');
});

it('HA-070 fallback:continue should continue when not found in har', async ({ context, server, asset }) => {
  const path = asset('har-fulfill.har');
  await context.routeFromHAR(path, { notFound: 'fallback' });
  const page = await context.newPage();
  await page.goto(server.PREFIX + '/one-style.html');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(255, 192, 203)');
});

it('HA-071 by default should abort requests not found in har', async ({ context, server, asset }) => {
  const path = asset('har-fulfill.har');
  await context.routeFromHAR(path);
  const page = await context.newPage();
  const error = await page.goto(server.EMPTY_PAGE).catch(e => e);
  expect(error instanceof Error).toBe(true);
});

it('HA-072 fallback:continue should continue requests on bad har', async ({ context, server }, testInfo) => {
  const path = testInfo.outputPath('test.har');
  fs.writeFileSync(path, JSON.stringify({ log: {} }), 'utf-8');
  await context.routeFromHAR(path, { notFound: 'fallback' });
  const page = await context.newPage();
  await page.goto(server.PREFIX + '/one-style.html');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(255, 192, 203)');
});

it('HA-073 should only handle requests matching url filter', async ({ context, asset }) => {
  const path = asset('har-fulfill.har');
  await context.routeFromHAR(path, { notFound: 'fallback', url: '**/*.js' });
  const page = await context.newPage();
  await context.route('http://no.playwright/', async route => {
    expect(route.request().url()).toBe('http://no.playwright/');
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<script src="./script.js"></script><div>hello</div>',
    });
  });
  await page.goto('http://no.playwright/');
  // HAR contains a redirect for the script that should be followed automatically.
  expect(await page.evaluate('window.value')).toBe('foo');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

it('HA-074 should only context.routeFromHAR requests matching url filter', async ({ context, asset }) => {
  const path = asset('har-fulfill.har');
  await context.routeFromHAR(path, { url: '**/*.js' });
  const page = await context.newPage();
  await context.route('http://no.playwright/', async route => {
    expect(route.request().url()).toBe('http://no.playwright/');
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<script src="./script.js"></script><div>hello</div>',
    });
  });
  await page.goto('http://no.playwright/');
  // HAR contains a redirect for the script that should be followed automatically.
  expect(await page.evaluate('window.value')).toBe('foo');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

it('HA-075 should only page.routeFromHAR requests matching url filter', async ({ context, asset }) => {
  const path = asset('har-fulfill.har');
  const page = await context.newPage();
  await page.routeFromHAR(path, { url: '**/*.js' });
  await context.route('http://no.playwright/', async route => {
    expect(route.request().url()).toBe('http://no.playwright/');
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<script src="./script.js"></script><div>hello</div>',
    });
  });
  await page.goto('http://no.playwright/');
  // HAR contains a redirect for the script that should be followed automatically.
  expect(await page.evaluate('window.value')).toBe('foo');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

it('HA-076 should apply overrides before routing from har', async ({ context, asset }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/29190' });
  const path = asset('har-fulfill.har');
  await context.routeFromHAR(path, { url: '**/*.js' });
  const page = await context.newPage();
  await context.route('http://no.playwright/my-script.js', async route => {
    await route.fallback({
      url: 'http://no.playwright/script2.js',
    });
  });
  await context.route('http://test.example/', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<script src="http://no.playwright/my-script.js"></script><div>hello</div>',
    });
  });
  await page.goto('http://test.example/');
  // HAR contains script2.js that sets the value.
  expect(await page.evaluate('window.value')).toBe('foo');
});

it('HA-077 should support regex filter', async ({ context, asset }) => {
  const path = asset('har-fulfill.har');
  await context.routeFromHAR(path, { url: /.*(\.js|.*\.css|no.playwright\/)$/ });
  const page = await context.newPage();
  await page.goto('http://no.playwright/');
  expect(await page.evaluate('window.value')).toBe('foo');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(255, 0, 0)');
});

it('HA-078 newPage should fulfill from har, matching the method and following redirects', async ({ browser, asset }) => {
  const path = asset('har-fulfill.har');
  const page = await browser.newPage();
  await page.routeFromHAR(path);
  await page.goto('http://no.playwright/');
  // HAR contains a redirect for the script that should be followed automatically.
  expect(await page.evaluate('window.value')).toBe('foo');
  // HAR contains a POST for the css file that should not be used.
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(255, 0, 0)');
  await page.close();
});

it('HA-079 should change document URL after redirected navigation', async ({ context, asset }) => {
  const path = asset('har-redirect.har');
  await context.routeFromHAR(path);
  const page = await context.newPage();
  const [response] = await Promise.all([
    page.waitForNavigation(),
    page.waitForURL('https://www.theverge.com/'),
    page.goto('https://theverge.com/')
  ]);
  await expect(page).toHaveURL('https://www.theverge.com/');
  expect(response!.request().url()).toBe('https://www.theverge.com/');
  expect(await page.evaluate(() => location.href)).toBe('https://www.theverge.com/');
});

it('HA-080 should change document URL after redirected navigation on click', async ({ server, context, asset }) => {
  const path = asset('har-redirect.har');
  await context.routeFromHAR(path, { url: /.*theverge.*/ });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  await page.setContent(`<a href="https://theverge.com/">click me</a>`);
  const [response] = await Promise.all([
    page.waitForNavigation(),
    page.click('text=click me'),
  ]);
  await expect(page).toHaveURL('https://www.theverge.com/');
  expect(response!.request().url()).toBe('https://www.theverge.com/');
  expect(await page.evaluate(() => location.href)).toBe('https://www.theverge.com/');
});

it('HA-081 should goBack to redirected navigation', async ({ context, asset, server }) => {
  const path = asset('har-redirect.har');
  await context.routeFromHAR(path, { url: /.*theverge.*/ });
  const page = await context.newPage();
  await page.goto('https://theverge.com/');
  await page.goto(server.EMPTY_PAGE);
  await expect(page).toHaveURL(server.EMPTY_PAGE);
  const response = await page.goBack();
  await expect(page).toHaveURL('https://www.theverge.com/');
  expect(response!.request().url()).toBe('https://www.theverge.com/');
  expect(await page.evaluate(() => location.href)).toBe('https://www.theverge.com/');
});

it('HA-082 should goForward to redirected navigation', async ({ context, asset, server, browserName }) => {
  const path = asset('har-redirect.har');
  await context.routeFromHAR(path, { url: /.*theverge.*/ });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  await expect(page).toHaveURL(server.EMPTY_PAGE);
  await page.goto('https://theverge.com/');
  await expect(page).toHaveURL('https://www.theverge.com/');
  await page.goBack();
  await expect(page).toHaveURL(server.EMPTY_PAGE);
  const response = await page.goForward();
  await expect(page).toHaveURL('https://www.theverge.com/');
  expect(response!.request().url()).toBe('https://www.theverge.com/');
  expect(await page.evaluate(() => location.href)).toBe('https://www.theverge.com/');
});

it('HA-083 should reload redirected navigation', async ({ context, asset, server }) => {
  const path = asset('har-redirect.har');
  await context.routeFromHAR(path, { url: /.*theverge.*/ });
  const page = await context.newPage();
  await page.goto('https://theverge.com/');
  await expect(page).toHaveURL('https://www.theverge.com/');
  const response = await page.reload();
  await expect(page).toHaveURL('https://www.theverge.com/');
  expect(response!.request().url()).toBe('https://www.theverge.com/');
  expect(await page.evaluate(() => location.href)).toBe('https://www.theverge.com/');
});

it('HA-084 should fulfill from har with content in a file', async ({ context, asset }) => {
  const path = asset('har-sha1.har');
  await context.routeFromHAR(path);
  const page = await context.newPage();
  await page.goto('http://no.playwright/');
  expect(await page.content()).toBe('<html><head></head><body>Hello, world</body></html>');
});

it('HA-085 should round-trip har.zip', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43503' },
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43669' },
  ],
}, async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('har.ZIP');
  const context1 = await contextFactory({ recordHar: { mode: 'minimal', path: harPath } });
  const page1 = await context1.newPage();
  await page1.goto(server.PREFIX + '/one-style.html');
  await context1.close();

  const harDir = testInfo.outputPath('har');
  await extractZip(harPath, { dir: harDir });
  const { log } = JSON.parse(fs.readFileSync(path.join(harDir, 'har.har'), 'utf-8'));
  expect(log.entries[0].response.content._file).toEqual(expect.any(String));

  const context2 = await contextFactory();
  await context2.routeFromHAR(harPath, { notFound: 'abort' });
  const page2 = await context2.newPage();
  await page2.goto(server.PREFIX + '/one-style.html');
  expect(await page2.content()).toContain('hello, world!');
  await expect(page2.locator('body')).toHaveCSS('background-color', 'rgb(255, 192, 203)');

  const zipFile = new yazl.ZipFile();
  for (const entry of fs.readdirSync(harDir))
    zipFile.addFile(path.join(harDir, entry), entry === 'har.har' ? 'Recording.HAR' : entry);
  zipFile.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zipFile.outputStream)
    chunks.push(chunk as Buffer);
  const uppercaseHarPath = testInfo.outputPath('uppercase.har.zip');
  await fs.promises.writeFile(uppercaseHarPath, Buffer.concat(chunks));

  await context2.unrouteAll({ behavior: 'wait' });
  await context2.routeFromHAR(uppercaseHarPath, { notFound: 'abort' });
  await page2.reload();
  expect(await page2.content()).toContain('hello, world!');
  await expect(page2.locator('body')).toHaveCSS('background-color', 'rgb(255, 192, 203)');
});

it('HA-114 should reject a malformed har.zip', async ({ contextFactory }, testInfo) => {
  const zipFile = new yazl.ZipFile();
  zipFile.addBuffer(Buffer.from('{}'), 'aa/x.har');
  zipFile.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zipFile.outputStream)
    chunks.push(chunk as Buffer);
  // yauzl reports '..' in an entry name as an 'error' event while reading entries.
  const zip = Buffer.from(Buffer.concat(chunks).toString('latin1').replaceAll('aa/x.har', '../x.har'), 'latin1');
  const harPath = testInfo.outputPath('malformed.har.zip');
  await fs.promises.writeFile(harPath, zip);

  const context = await contextFactory();
  const error = await context.routeFromHAR(harPath).catch(e => e);
  expect(error.message).toContain('invalid relative path: ../x.har');
});

it('HA-086 should produce extracted zip', async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('har.har');
  const context1 = await contextFactory({ recordHar: { mode: 'minimal', path: harPath, content: 'attach' } });
  const page1 = await context1.newPage();
  await page1.goto(server.PREFIX + '/one-style.html');
  await context1.close();

  expect(fs.existsSync(harPath)).toBeTruthy();
  const har = fs.readFileSync(harPath, 'utf-8');
  expect(har).not.toContain('background-color');

  const context2 = await contextFactory();
  await context2.routeFromHAR(harPath, { notFound: 'abort' });
  const page2 = await context2.newPage();
  await page2.goto(server.PREFIX + '/one-style.html');
  expect(await page2.content()).toContain('hello, world!');
  await expect(page2.locator('body')).toHaveCSS('background-color', 'rgb(255, 192, 203)');
});

it('HA-087 should round-trip extracted har.zip', async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('har.zip');
  const context1 = await contextFactory({ recordHar: { mode: 'minimal', path: harPath } });
  const page1 = await context1.newPage();
  await page1.goto(server.PREFIX + '/one-style.html');
  await context1.close();

  const harDir = testInfo.outputPath('hardir');
  await extractZip(harPath, { dir: harDir });

  const context2 = await contextFactory();
  await context2.routeFromHAR(path.join(harDir, 'har.har'));
  const page2 = await context2.newPage();
  await page2.goto(server.PREFIX + '/one-style.html');
  expect(await page2.content()).toContain('hello, world!');
  await expect(page2.locator('body')).toHaveCSS('background-color', 'rgb(255, 192, 203)');
});

it('HA-088 should round-trip har with postData', async ({ contextFactory, server }, testInfo) => {
  server.setRoute('/echo', async (req, res) => {
    const body = await req.postBody;
    res.end(body.toString());
  });

  const harPath = testInfo.outputPath('har.zip');
  const context1 = await contextFactory({ recordHar: { mode: 'minimal', path: harPath } });
  const page1 = await context1.newPage();
  await page1.goto(server.EMPTY_PAGE);
  const fetchFunction = async (body: string) => {
    const response = await fetch('/echo', { method: 'POST', body });
    return await response.text();
  };

  expect(await page1.evaluate(fetchFunction, '1')).toBe('1');
  expect(await page1.evaluate(fetchFunction, '2')).toBe('2');
  expect(await page1.evaluate(fetchFunction, '3')).toBe('3');
  await context1.close();

  server.reset();
  const context2 = await contextFactory();
  await context2.routeFromHAR(harPath);
  const page2 = await context2.newPage();
  await page2.goto(server.EMPTY_PAGE);
  expect(await page2.evaluate(fetchFunction, '1')).toBe('1');
  expect(await page2.evaluate(fetchFunction, '2')).toBe('2');
  expect(await page2.evaluate(fetchFunction, '3')).toBe('3');
  expect(await page2.evaluate(fetchFunction, '4').catch(e => e)).toBeTruthy();
});

it('HA-125 should distinguish POST requests with and without a body', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45235' }
}, async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('requests.har');
  server.setRoute('/save', (req, res) => res.end('saved'));
  server.setRoute('/clear', (req, res) => res.end('cleared'));
  const recording = await contextFactory({ recordHar: { path: harPath } });
  const page = await recording.newPage();
  await page.goto(server.EMPTY_PAGE);
  const post = ({ url, body }: { url: string, body?: string }) => fetch(url, { method: 'POST', body }).then(r => r.text());
  await page.evaluate(post, { url: '/save', body: 'data' });
  await page.evaluate(post, { url: '/clear' });
  await recording.close();

  const replay = await contextFactory();
  await replay.routeFromHAR(harPath, { notFound: 'fallback' });
  server.setRoute('/save', (req, res) => res.end('fallback'));
  server.setRoute('/clear', (req, res) => res.end('fallback'));
  const replayPage = await replay.newPage();
  await replayPage.goto(server.EMPTY_PAGE);
  expect(await replayPage.evaluate(post, { url: '/save', body: 'data' })).toBe('saved');
  expect(await replayPage.evaluate(post, { url: '/clear' })).toBe('cleared');
  expect(await replayPage.evaluate(post, { url: '/clear', body: '' })).toBe('cleared');
  expect(await replayPage.evaluate(post, { url: '/save' })).toBe('fallback');
  expect(await replayPage.evaluate(post, { url: '/clear', body: 'data' })).toBe('fallback');
});

it('HA-126 should not match an empty POST against a recorded binary body', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45235' }
}, async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('binary.har');
  server.setRoute('/save', (req, res) => res.end('saved'));
  const recording = await contextFactory({ recordHar: { path: harPath } });
  const page = await recording.newPage();
  await page.goto(server.EMPTY_PAGE);
  await page.evaluate(() => fetch('/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: new Uint8Array([65, 66, 67]),
  }).then(r => r.text()));
  await recording.close();

  const replay = await contextFactory();
  await replay.routeFromHAR(harPath, { notFound: 'fallback' });
  server.setRoute('/save', (req, res) => res.end('fallback'));
  const replayPage = await replay.newPage();
  await replayPage.goto(server.EMPTY_PAGE);
  expect(await replayPage.evaluate(() => fetch('/save', { method: 'POST' }).then(r => r.text()))).toBe('fallback');
  expect(await replayPage.evaluate(() => fetch('/save', { method: 'POST', body: '' }).then(r => r.text()))).toBe('fallback');
});

it('HA-089 should record overridden requests to har', async ({ contextFactory, server }, testInfo) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/29190' });
  server.setRoute('/echo', async (req, res) => {
    const body = await req.postBody;
    res.end(body.toString());
  });

  const harPath = testInfo.outputPath('har.zip');
  const context1 = await contextFactory({ recordHar: { mode: 'minimal', path: harPath } });
  const page1 = await context1.newPage();
  await page1.goto(server.EMPTY_PAGE);
  const fetchFunction = async (arg: { path: string, body: string }) => {
    const response = await fetch(arg.path, { method: 'POST', body: arg.body });
    return await response.text();
  };
  await page1.route('**/echo_redir', async route => {
    await route.fallback({
      url: server.PREFIX + '/echo',
      postData: +route.request().postData() + 10,
    });
  });
  expect(await page1.evaluate(fetchFunction, { path: '/echo_redir', body: '1' })).toBe('11');
  expect(await page1.evaluate(fetchFunction, { path: '/echo_redir', body: '2' })).toBe('12');
  await context1.close();

  server.reset();
  const context2 = await contextFactory();
  await context2.routeFromHAR(harPath);
  const page2 = await context2.newPage();
  await page2.goto(server.EMPTY_PAGE);
  expect(await page2.evaluate(fetchFunction, { path: '/echo', body: '11' })).toBe('11');
  expect(await page2.evaluate(fetchFunction, { path: '/echo', body: '12' })).toBe('12');
});

it('HA-090 should disambiguate by header', async ({ contextFactory, server }, testInfo) => {
  server.setRoute('/echo', async (req, res) => {
    res.end(req.headers['baz']);
  });

  const harPath = testInfo.outputPath('har.zip');
  const context1 = await contextFactory({ recordHar: { mode: 'minimal', path: harPath } });
  const page1 = await context1.newPage();
  await page1.goto(server.EMPTY_PAGE);

  const fetchFunction = async (bazValue: string) => {
    const response = await fetch('/echo', {
      method: 'POST',
      body: '',
      headers: {
        foo: 'foo-value',
        bar: 'bar-value',
        baz: bazValue,
      }
    });
    return await response.text();
  };

  expect(await page1.evaluate(fetchFunction, 'baz1')).toBe('baz1');
  expect(await page1.evaluate(fetchFunction, 'baz2')).toBe('baz2');
  expect(await page1.evaluate(fetchFunction, 'baz3')).toBe('baz3');
  await context1.close();

  const context2 = await contextFactory();
  await context2.routeFromHAR(harPath);
  const page2 = await context2.newPage();
  await page2.goto(server.EMPTY_PAGE);
  expect(await page2.evaluate(fetchFunction, 'baz1')).toBe('baz1');
  expect(await page2.evaluate(fetchFunction, 'baz2')).toBe('baz2');
  expect(await page2.evaluate(fetchFunction, 'baz3')).toBe('baz3');
  expect(await page2.evaluate(fetchFunction, 'baz4')).toBe('baz1');
});

it('HA-091 should update har.zip for context', async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('har.zip');
  const context1 = await contextFactory();
  await context1.routeFromHAR(harPath, { update: true });
  const page1 = await context1.newPage();
  await page1.goto(server.PREFIX + '/one-style.html');
  await context1.close();

  const context2 = await contextFactory();
  await context2.routeFromHAR(harPath, { notFound: 'abort' });
  const page2 = await context2.newPage();
  await page2.goto(server.PREFIX + '/one-style.html');
  expect(await page2.content()).toContain('hello, world!');
  await expect(page2.locator('body')).toHaveCSS('background-color', 'rgb(255, 192, 203)');
});

it('HA-092 should ignore boundary when matching multipart/form-data body', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/31495' }
}, async ({ contextFactory, server }, testInfo) => {
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`
      <form id="form" action="form.html" enctype="multipart/form-data" method="POST">
      <input id="file" type="file" multiple />
      <button type="submit">Upload</button>
      </form>`);
  });
  server.setRoute('/form.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<div>done</div>');
  });

  const harPath = testInfo.outputPath('har.zip');
  const context1 = await contextFactory();
  await context1.routeFromHAR(harPath, { update: true });
  const page1 = await context1.newPage();
  await page1.goto(server.PREFIX + '/empty.html');
  const reqPromise = server.waitForRequest('/form.html');
  await page1.locator('button').click();
  await expect(page1.locator('div')).toHaveText('done');
  const req = await reqPromise;
  expect((await req.postBody).toString()).toContain('---');
  await context1.close();

  const context2 = await contextFactory();
  await context2.routeFromHAR(harPath, { notFound: 'abort' });
  const page2 = await context2.newPage();
  await page2.goto(server.PREFIX + '/empty.html');
  const requestPromise = page2.waitForRequest(/.*form.html/);
  await page2.locator('button').click();
  const request = await requestPromise;
  expect.soft(await request.response()).toBeTruthy();
  expect(request.failure()).toBe(null);
  await expect(page2.locator('div')).toHaveText('done');
});

it('HA-093 should record single set-cookie headers', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/31495' }
}, async ({ contextFactory, server }, testInfo) => {
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('set-cookie', ['first=foo']);
    res.end();
  });

  const harPath = testInfo.outputPath('har.zip');
  const context1 = await contextFactory();
  await context1.routeFromHAR(harPath, { update: true });
  const page1 = await context1.newPage();
  await page1.goto(server.EMPTY_PAGE);
  const cookie1 = await page1.evaluate(() => document.cookie);
  expect(cookie1).toBe('first=foo');
  await context1.close();

  const context2 = await contextFactory();
  await context2.routeFromHAR(harPath, { notFound: 'abort' });
  const page2 = await context2.newPage();
  await page2.goto(server.EMPTY_PAGE);
  const cookie2 = await page2.evaluate(() => document.cookie);
  expect(cookie2).toBe('first=foo');
});

it('HA-094 should record multiple set-cookie headers', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/31495' }
}, async ({ contextFactory, server }, testInfo) => {
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('set-cookie', ['first=foo', 'second=bar']);
    res.end();
  });

  const harPath = testInfo.outputPath('har.zip');
  const context1 = await contextFactory();
  await context1.routeFromHAR(harPath, { update: true });
  const page1 = await context1.newPage();
  await page1.goto(server.EMPTY_PAGE);
  const cookie1 = await page1.evaluate(() => document.cookie);
  expect(cookie1.split('; ').sort().join('; ')).toBe('first=foo; second=bar');
  await context1.close();

  const context2 = await contextFactory();
  await context2.routeFromHAR(harPath, { notFound: 'abort' });
  const page2 = await context2.newPage();
  await page2.goto(server.EMPTY_PAGE);
  const cookie2 = await page2.evaluate(() => document.cookie);
  expect(cookie2.split('; ').sort().join('; ')).toBe('first=foo; second=bar');
});


it('HA-095 should update har.zip for page', async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('har.zip');
  const context1 = await contextFactory();
  const page1 = await context1.newPage();
  await page1.routeFromHAR(harPath, { update: true });
  await page1.goto(server.PREFIX + '/one-style.html');
  await context1.close();

  const context2 = await contextFactory();
  const page2 = await context2.newPage();
  await page2.routeFromHAR(harPath, { notFound: 'abort' });
  await page2.goto(server.PREFIX + '/one-style.html');
  expect(await page2.content()).toContain('hello, world!');
  await expect(page2.locator('body')).toHaveCSS('background-color', 'rgb(255, 192, 203)');
});

it('HA-118 should only update har for requests reaching the page route', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44879' }
}, async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('test.har');
  const context = await contextFactory();
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  await page.routeFromHAR(harPath, { url: '**/api/**', update: true, updateContent: 'embed' });
  server.setRoute('/api/recorded', (req, res) => res.end('recorded'));
  await page.route('**/api/**', route => {
    if (route.request().url().endsWith('/mocked'))
      return route.fulfill({ body: 'mocked' });
    return route.fallback();
  });
  expect(await page.evaluate(() => fetch('/api/mocked').then(r => r.text()))).toBe('mocked');
  expect(await page.evaluate(() => fetch('/api/recorded').then(r => r.text()))).toBe('recorded');
  await context.close();
  const { log } = JSON.parse(fs.readFileSync(harPath, 'utf8'));
  expect(log.entries.map(entry => entry.request.url)).toEqual([server.PREFIX + '/api/recorded']);
});

it('HA-119 should update and replay a mock after the har route', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44879' }
}, async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('test.har');
  const context1 = await contextFactory();
  const page1 = await context1.newPage();
  await page1.route('**/api/mocked', route => route.fulfill({ body: 'mocked', contentType: 'text/plain' }));
  await page1.routeFromHAR(harPath, { url: '**/api/**', update: true, updateContent: 'embed' });
  await page1.goto(server.EMPTY_PAGE);
  expect(await page1.evaluate(() => fetch('/api/mocked').then(r => r.text()))).toBe('mocked');
  await context1.close();
  const { log } = JSON.parse(fs.readFileSync(harPath, 'utf8'));
  expect(log.entries.map(entry => entry.response.content.text)).toEqual(['mocked']);

  const context2 = await contextFactory();
  const page2 = await context2.newPage();
  await page2.routeFromHAR(harPath, { url: '**/api/**' });
  await page2.goto(server.EMPTY_PAGE);
  expect(await page2.evaluate(() => fetch('/api/mocked').then(r => r.text()))).toBe('mocked');
});

it('HA-120 should update and replay har with fallback URL and header overrides', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44879' }
}, async ({ contextFactory, server }, testInfo) => {
  server.setRoute('/api/echo', (req, res) => res.end(req.headers['x-value']));
  const harPath = testInfo.outputPath('test.har');
  for (const update of [true, false]) {
    const context = await contextFactory();
    const page = await context.newPage();
    await page.routeFromHAR(harPath, { url: '**/api/**', update, updateContent: 'embed' });
    await page.route('**/original/*', route => route.fallback({
      url: server.PREFIX + '/api/echo',
      headers: { ...route.request().headers(), 'x-value': route.request().url().split('/').pop()! },
    }));
    await page.goto(server.EMPTY_PAGE);
    expect(await page.evaluate(() => fetch('/original/first').then(r => r.text()))).toBe('first');
    expect(await page.evaluate(() => fetch('/original/second').then(r => r.text()))).toBe('second');
    await context.close();
    server.setRoute('/api/echo', (req, res) => res.end('not from HAR'));
  }
});

it('HA-121 should update and replay har redirect chains', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44879' }
}, async ({ contextFactory, server }, testInfo) => {
  server.setRedirect('/api/redirect', '/api/target');
  server.setRoute('/api/target', (req, res) => res.end('redirected'));
  const harPath = testInfo.outputPath('test.har');
  const context1 = await contextFactory();
  const page1 = await context1.newPage();
  await page1.routeFromHAR(harPath, { url: '**/api/**', update: true, updateContent: 'embed' });
  await page1.goto(server.EMPTY_PAGE);
  expect(await page1.evaluate(() => fetch('/api/redirect').then(r => r.text()))).toBe('redirected');
  await context1.close();
  const { log } = JSON.parse(fs.readFileSync(harPath, 'utf8'));
  expect(log.entries.map(entry => entry.request.url)).toEqual([
    server.PREFIX + '/api/redirect',
    server.PREFIX + '/api/target',
  ]);
  server.reset();
  const context2 = await contextFactory();
  const page2 = await context2.newPage();
  await page2.routeFromHAR(harPath, { url: '**/api/**' });
  await page2.goto(server.EMPTY_PAGE);
  expect(await page2.evaluate(() => fetch('/api/redirect').then(r => r.text()))).toBe('redirected');
});

it('HA-122 should only update context har for requests falling back from page routes', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44879' }
}, async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('test.har');
  const context = await contextFactory();
  await context.routeFromHAR(harPath, { url: '**/api/**', update: true, updateContent: 'embed' });
  const page = await context.newPage();
  await page.route('**/api/mocked', route => route.fulfill({ body: 'mocked' }));
  server.setRoute('/api/recorded', (req, res) => res.end('recorded'));
  await page.goto(server.EMPTY_PAGE);
  expect(await page.evaluate(() => fetch('/api/mocked').then(r => r.text()))).toBe('mocked');
  expect(await page.evaluate(() => fetch('/api/recorded').then(r => r.text()))).toBe('recorded');
  await context.close();
  const { log } = JSON.parse(fs.readFileSync(harPath, 'utf8'));
  expect(log.entries.map(entry => entry.request.url)).toEqual([server.PREFIX + '/api/recorded']);
});

it('HA-123 should not attach request bodies for requests bypassing the har route', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44879' }
}, async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('har', 'test.har');
  const context = await contextFactory();
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  await page.routeFromHAR(harPath, { url: '**/api/**', update: true, updateContent: 'attach' });
  await page.route('**/api/mocked', route => route.fulfill({ body: 'mocked' }));
  server.setRoute('/api/recorded', (req, res) => res.end('recorded'));
  await page.evaluate(() => fetch('/api/mocked', { method: 'POST', body: 'unrecorded body' }).then(r => r.text()));
  await page.evaluate(() => fetch('/api/recorded', { method: 'POST', body: 'recorded body' }).then(r => r.text()));
  await context.close();
  const { log } = JSON.parse(fs.readFileSync(harPath, 'utf8'));
  expect(log.entries).toHaveLength(1);
  expect(fs.readdirSync(path.dirname(harPath)).sort()).toEqual([
    'test.har',
    log.entries[0].request.postData._file,
    log.entries[0].response.content._file,
  ].sort());
});

it('HA-096 should update har.zip for page with different options', async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('har.zip');
  const context1 = await contextFactory();
  const page1 = await context1.newPage();
  await page1.routeFromHAR(harPath, { update: true, updateContent: 'embed', updateMode: 'full' });
  await page1.goto(server.PREFIX + '/one-style.html');
  await context1.close();

  const context2 = await contextFactory();
  const page2 = await context2.newPage();
  await page2.routeFromHAR(harPath, { notFound: 'abort' });
  await page2.goto(server.PREFIX + '/one-style.html');
  expect(await page2.content()).toContain('hello, world!');
  await expect(page2.locator('body')).toHaveCSS('background-color', 'rgb(255, 192, 203)');
});

it('HA-097 should update extracted har.zip for page', async ({ contextFactory, server }, testInfo) => {
  const harPath = testInfo.outputPath('har.har');
  const context1 = await contextFactory();
  const page1 = await context1.newPage();
  await page1.routeFromHAR(harPath, { update: true });
  await page1.goto(server.PREFIX + '/one-style.html');
  await context1.close();

  const context2 = await contextFactory();
  const page2 = await context2.newPage();
  await page2.routeFromHAR(harPath, { notFound: 'abort' });
  await page2.goto(server.PREFIX + '/one-style.html');
  expect(await page2.content()).toContain('hello, world!');
  await expect(page2.locator('body')).toHaveCSS('background-color', 'rgb(255, 192, 203)');
});

it('HA-098 page.unrouteAll should stop page.routeFromHAR', async ({ contextFactory, server, asset }, testInfo) => {
  const harPath = asset('har-fulfill.har');
  const context1 = await contextFactory();
  const page1 = await context1.newPage();
  // The har file contains requests for another domain, so the router
  // is expected to abort all requests.
  await page1.routeFromHAR(harPath, { notFound: 'abort' });
  await expect(page1.goto(server.EMPTY_PAGE)).rejects.toThrow();
  await page1.unrouteAll({ behavior: 'wait' });
  const response = await page1.goto(server.EMPTY_PAGE);
  expect(response.ok()).toBeTruthy();
});

it('HA-099 context.unrouteAll should stop context.routeFromHAR', async ({ contextFactory, server, asset }, testInfo) => {
  const harPath = asset('har-fulfill.har');
  const context1 = await contextFactory();
  const page1 = await context1.newPage();
  // The har file contains requests for another domain, so the router
  // is expected to abort all requests.
  await context1.routeFromHAR(harPath, { notFound: 'abort' });
  await expect(page1.goto(server.EMPTY_PAGE)).rejects.toThrow();
  await context1.unrouteAll({ behavior: 'wait' });
  const response = await page1.goto(server.EMPTY_PAGE);
  expect(response.ok()).toBeTruthy();
});

it('HA-100 should ignore aborted requests', async ({ contextFactory, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/29311' });
  const path = it.info().outputPath('test.har');
  {
    server.setRoute('/x', (req, res) => { req.destroy(); });
    const context1 = await contextFactory();
    await context1.routeFromHAR(path, { update: true });
    const page1 = await context1.newPage();
    await page1.goto(server.EMPTY_PAGE);
    const reqPromise = server.waitForRequest('/x');
    const evalPromise = page1.evaluate(url => fetch(url).catch(e => 'cancelled'), server.PREFIX + '/x');
    await reqPromise;
    const req = await evalPromise;
    expect(req).toBe('cancelled');
    await context1.close();
  }
  server.reset();
  {
    server.setRoute('/x', (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('test');
    });
    const context2 = await contextFactory();
    await context2.routeFromHAR(path);
    const page2 = await context2.newPage();
    await page2.goto(server.EMPTY_PAGE);
    const evalPromise = page2.evaluate(url => fetch(url).catch(e => 'cancelled'), server.PREFIX + '/x');
    const result = await Promise.race([evalPromise, page2.waitForTimeout(1000).then(() => 'timeout')]);
    expect(result).toBe('timeout');
  }
});
