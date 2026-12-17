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

import fs from 'fs';
import url from 'url';
import zlib from 'zlib';
import { expect, test as it } from './pageTest';

it('NE-030 should work @smoke', async ({ page, server }) => {
  server.setRoute('/empty.html', (req, res) => {
    res.setHeader('foo', 'bar');
    res.setHeader('BaZ', 'bAz');
    res.end();
  });
  const response = await page.goto(server.EMPTY_PAGE);
  expect((await response.allHeaders())['foo']).toBe('bar');
  expect((await response.allHeaders())['baz']).toBe('bAz');
  expect((await response.allHeaders())['BaZ']).toBe(undefined);
});

it('NE-031 should return multiple header value', async ({ page, server, browserName, platform }) => {
  it.skip(browserName === 'webkit' && platform === 'win32', 'libcurl does not support non-set-cookie multivalue headers');

  server.setRoute('/headers', (req, res) => {
    // Headers array is only supported since Node v14.14.0 so we write directly to the socket.
    // res.writeHead(200, ['name-a', 'v1','name-b', 'v4','Name-a', 'v2', 'name-A', 'v3']);
    const conn = res.connection;
    conn.write('HTTP/1.1 200 OK\r\n');
    conn.write('Name-A: v1\r\n');
    conn.write('Name-a: v2\r\n');
    conn.write('name-A: v3\r\n');
    conn.write('\r\n');
    conn.uncork();
    conn.end();
  });
  const response = await page.goto(`${server.PREFIX}/headers`);
  expect(response.status()).toBe(200);
  expect(response.headers()['name-a']).toBe('v1, v2, v3');
});

it('NE-032 should return text', async ({ page, server }) => {
  const response = await page.goto(server.PREFIX + '/simple.json');
  expect(await response.text()).toBe('{"foo": "bar"}\n');
});

it('NE-033 should return uncompressed text', async ({ page, server }) => {
  server.enableGzip('/simple.json');
  const response = await page.goto(server.PREFIX + '/simple.json');
  expect(response.headers()['content-encoding']).toBe('gzip');
  expect(await response.text()).toBe('{"foo": "bar"}\n');
});

it('NE-034 should return uncompressed text for brotli encoding', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/39160' },
}, async ({ page, server, browserName, isAndroid }) => {
  it.fixme(isAndroid, 'net::ERR_CONTENT_DECODING_FAILED');

  const text = '{"foo": "bar"}\n';
  const compressed = zlib.brotliCompressSync(Buffer.from(text));
  server.setRoute('/brotli.json', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Encoding': 'br',
    });
    res.end(compressed);
  });
  const response = await page.goto(server.PREFIX + '/brotli.json');
  expect(response.headers()['content-encoding']).toBe('br');
  expect(await response.text()).toBe(text);
});

it('NE-035 should return text for identity encoding', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42501' },
}, async ({ page, server }) => {
  const text = '<div>hello</div>';
  server.setRoute('/identity.html', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Encoding': 'Identity',
    });
    res.end(text);
  });
  const response = await page.goto(server.PREFIX + '/identity.html');
  expect(response.headers()['content-encoding']).toBe('Identity');
  expect(await response.text()).toBe(text);
});

it('NE-036 should throw when requesting body of redirected response', async ({ page, server }) => {
  server.setRedirect('/foo.html', '/empty.html');
  const response = await page.goto(server.PREFIX + '/foo.html');
  const redirectedFrom = response.request().redirectedFrom();
  expect(redirectedFrom).toBeTruthy();
  const redirected = await redirectedFrom.response();
  expect(redirected.status()).toBe(302);
  let error = null;
  await redirected.text().catch(e => error = e);
  expect(error.message).toContain('Response body is unavailable for redirect responses');
});

it('NE-037 should wait until response completes', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  // Setup server to trap request.
  let serverResponse = null;
  server.setRoute('/get', (req, res) => {
    serverResponse = res;
    // In Firefox, |fetch| will be hanging until it receives |Content-Type| header
    // from server.
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.write('hello ');
  });
  // Setup page to trap response.
  let requestFinished = false;
  page.on('requestfinished', r => requestFinished = requestFinished || r.url().includes('/get'));
  // send request and wait for server response
  const [pageResponse] = await Promise.all([
    page.waitForEvent('response'),
    page.evaluate(() => fetch('./get', { method: 'GET' })),
    server.waitForRequest('/get'),
  ]);

  expect(serverResponse).toBeTruthy();
  expect(pageResponse).toBeTruthy();
  expect(pageResponse.status()).toBe(200);
  expect(requestFinished).toBe(false);

  const responseText = pageResponse.text();
  // Write part of the response and wait for it to be flushed.
  await new Promise(x => serverResponse.write('wor', x));
  // Finish response.
  await new Promise(x => serverResponse.end('ld!', x));
  expect(await responseText).toBe('hello world!');
});

it('NE-149 should finish when the page aborts a streaming response', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44843' },
}, async ({ page, server }) => {
  server.setRoute('/stream', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.write('first chunk');
  });
  await page.goto(server.EMPTY_PAGE);
  const responsePromise = page.waitForResponse(server.PREFIX + '/stream');
  const failedPromise = page.waitForEvent('requestfailed');
  await page.evaluate(async () => {
    const controller = new AbortController();
    const response = await fetch('/stream', { signal: controller.signal });
    await response.body.getReader().read();
    controller.abort();
  });
  const response = await responsePromise;
  expect(await failedPromise).toBe(response.request());
  expect(await response.finished()).toBe(null);
});

it('NE-038 should return json', async ({ page, server }) => {
  const response = await page.goto(server.PREFIX + '/simple.json');
  expect(await response.json()).toEqual({ foo: 'bar' });
});

it('NE-039 should return body', async ({ page, server, asset }) => {
  const response = await page.goto(server.PREFIX + '/pptr.png');
  const imageBuffer = fs.readFileSync(asset('pptr.png'));
  const responseBuffer = await response.body();
  expect(responseBuffer.equals(imageBuffer)).toBe(true);
});

it('NE-040 should return body with compression', async ({ page, server, asset }) => {
  server.enableGzip('/pptr.png');
  const response = await page.goto(server.PREFIX + '/pptr.png');
  const imageBuffer = fs.readFileSync(asset('pptr.png'));
  const responseBuffer = await response.body();
  expect(responseBuffer.equals(imageBuffer)).toBe(true);
});

it('NE-041 should return non-utf8 body even when content-type says utf8', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/40510' },
}, async ({ page, server, browserName, browserMajorVersion }) => {
  it.fixme(browserName === 'webkit', 'webkit encodes the response body');
  it.fixme(browserName === 'chromium' && browserMajorVersion < 151, 'older chromium re-encodes the non-utf8 response body and lacks Response.bytes()');

  // Binary data with bytes that are invalid UTF-8.
  const bytes = [0x80, 0x81, 0x82, 0xFF, 0xFE, 0x00, 0x01, 0x02];
  const buffer = Buffer.from(bytes);
  server.setRoute('/binary-as-text', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/plain;charset=UTF-8',
      'Content-Length': buffer.length,
    });
    res.end(buffer);
  });
  await page.goto(server.EMPTY_PAGE);
  const [response, bytesReceived] = await Promise.all([
    page.waitForResponse(server.PREFIX + '/binary-as-text'),
    page.evaluate(url => fetch(url).then(r => r.bytes()), server.PREFIX + '/binary-as-text'),
  ]);
  const body = await response.body();
  expect(body.equals(buffer)).toBe(true);
  expect(Array.from(bytesReceived)).toEqual(bytes);
});

it('NE-042 should return status text', async ({ page, server }) => {
  server.setRoute('/cool', (req, res) => {
    res.writeHead(200, 'cool!');
    res.end();
  });
  const response = await page.goto(server.PREFIX + '/cool');
  expect(response.statusText()).toBe('cool!');
});

it('NE-043 should report all headers', async ({ page, server, browserName, platform, isElectron, browserMajorVersion }) => {
  it.skip(isElectron && browserMajorVersion < 99, 'This needs Chromium >= 99');
  it.skip(browserName === 'webkit' && platform === 'win32', 'libcurl does not support non-set-cookie multivalue headers');

  const expectedHeaders = {
    'header-a': ['value-a', 'value-a-1', 'value-a-2'],
    'header-b': ['value-b'],
  };
  server.setRoute('/headers', (req, res) => {
    res.writeHead(200, expectedHeaders);
    res.end();
  });

  await page.goto(server.EMPTY_PAGE);
  const [response] = await Promise.all([
    page.waitForResponse('**/*'),
    page.evaluate(() => fetch('/headers'))
  ]);
  const headers = await response.headersArray();
  const actualHeaders = {};
  for (const { name, value } of headers) {
    if (!actualHeaders[name])
      actualHeaders[name] = [];
    actualHeaders[name].push(value);
  }
  delete actualHeaders['Keep-Alive'];
  delete actualHeaders['keep-alive'];
  delete actualHeaders['Connection'];
  delete actualHeaders['connection'];
  delete actualHeaders['Date'];
  delete actualHeaders['date'];
  delete actualHeaders['Transfer-Encoding'];
  delete actualHeaders['transfer-encoding'];
  expect(actualHeaders).toEqual(expectedHeaders);
});

it('NE-044 should report multiple set-cookie headers', async ({ page, server, isElectron, browserMajorVersion }) => {
  it.skip(isElectron && browserMajorVersion < 99, 'This needs Chromium >= 99');

  server.setRoute('/headers', (req, res) => {
    res.writeHead(200, {
      'Set-Cookie': ['a=b', 'c=d']
    });
    res.write('\r\n');
    res.end();
  });

  await page.goto(server.EMPTY_PAGE);
  const [response] = await Promise.all([
    page.waitForResponse('**/*'),
    page.evaluate(() => fetch('/headers'))
  ]);
  const headers = await response.headersArray();
  const cookies = headers.filter(({ name }) => name.toLowerCase() === 'set-cookie').map(({ value }) => value);
  expect(cookies).toEqual(['a=b', 'c=d']);
  expect(await response.headerValue('not-there')).toEqual(null);
  expect(await response.headerValue('set-cookie')).toEqual('a=b\nc=d');
  expect(await response.headerValues('set-cookie')).toEqual(['a=b', 'c=d']);
});

it('NE-150 should not split set-cookie headers at a comma inside the value', async ({ page, server, isElectron, browserMajorVersion }) => {
  it.skip(isElectron && browserMajorVersion < 99, 'This needs Chromium >= 99');

  const cookies = [
    'a=b; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Path=/',
    'c=d, e',
    'f=g; Expires=Wed, 21 Oct 2037 07:28:00 GMT',
  ];
  server.setRoute('/headers', (req, res) => {
    res.writeHead(200, { 'Set-Cookie': cookies });
    res.end();
  });

  const response = await page.goto(server.PREFIX + '/headers');
  expect(await response.headerValues('set-cookie')).toEqual(cookies);
  expect(await response.headerValue('set-cookie')).toBe(cookies.join('\n'));
});

it('NE-045 should behave the same way for headers and allHeaders', async ({ page, server, browserName, platform }) => {
  it.skip(browserName === 'webkit' && platform === 'win32', 'libcurl does not support non-set-cookie multivalue headers');
  server.setRoute('/headers', (req, res) => {
    const headers = {
      'Set-Cookie': ['a=b', 'c=d'],
      'header-a': ['a=b', 'c=d'],
      'Name-A': 'v1',
      'name-b': 'v4',
      'Name-a': 'v2',
      'name-A': 'v3',
    };
    // Chromium does not report set-cookie headers immediately, so they are missing from .headers()
    if (browserName === 'chromium')
      delete headers['Set-Cookie'];

    res.writeHead(200, headers);
    res.write('\r\n');
    res.end();
  });

  await page.goto(server.EMPTY_PAGE);
  const [response] = await Promise.all([
    page.waitForResponse('**/*'),
    page.evaluate(() => fetch('/headers'))
  ]);
  const allHeaders = await response.allHeaders();
  expect(response.headers()).toEqual(allHeaders);
  expect(allHeaders['header-a']).toEqual('a=b, c=d');
  expect(allHeaders['name-a']).toEqual('v1, v2, v3');
  expect(allHeaders['name-b']).toEqual('v4');
});

it('NE-046 should provide a Response with a file URL', async ({ page, asset, isAndroid, isElectron, isWindows, browserName, mode, channel }) => {
  it.skip(isAndroid, 'No files on Android');
  it.skip(browserName === 'firefox', 'Firefox does return null for file:// URLs');
  it.skip(channel === 'webkit-wsl');

  const fileurl = url.pathToFileURL(asset('frames/two-frames.html')).href;
  const response = await page.goto(fileurl);
  if (isElectron || (browserName === 'chromium') || (browserName === 'webkit' && isWindows))
    expect(response.status()).toBe(200);
  else
    expect(response.status()).toBe(0);
  expect(response.ok()).toBe(true);
});

it('NE-047 should return set-cookie header after route.fulfill', async ({ page, server, browserName }) => {
  it.fail(browserName === 'webkit' || browserName === 'chromium', 'https://github.com/microsoft/playwright/issues/11035');
  await page.route('**/*', async route => {
    await route.fulfill({
      status: 200,
      headers: {
        'set-cookie': 'a=b'
      },
      contentType: 'text/plain',
      body: ''
    });
  });
  const response = await page.goto(server.EMPTY_PAGE);
  const headers = await response.allHeaders();
  expect(headers['set-cookie']).toBe('a=b');
});

it('NE-048 should return headers after route.fulfill', async ({ page, server }) => {
  await page.route('**/*', async route => {
    await route.fulfill({
      status: 200,
      headers: {
        'foo': 'bar',
        'content-language': 'en'
      },
      contentType: 'text/plain',
      body: 'done'
    });
  });
  const response = await page.goto(server.EMPTY_PAGE);
  expect(await response.allHeaders()).toEqual({
    'foo': 'bar',
    'content-type': 'text/plain',
    'content-length': '4',
    'content-language': 'en'
  });
});

it('NE-049 should report if request was fromServiceWorker', async ({ page, server, isAndroid, isElectron }) => {
  it.skip(isAndroid || isElectron);
  {
    const res = await page.goto(server.PREFIX + '/serviceworkers/fetch/sw.html');
    expect(res.fromServiceWorker()).toBe(false);
  }
  await page.evaluate(() => window['activationPromise']);
  {
    const [res] = await Promise.all([
      page.waitForResponse(/example\.txt/),
      page.evaluate(() => fetch('/example.txt')),
    ]);
    expect(res.fromServiceWorker()).toBe(true);
  }
});

it('NE-050 should return body for prefetch script', async ({ page, server, browserName, browserMajorVersion }) => {
  it.skip(browserName === 'webkit', 'No prefetch in WebKit: https://caniuse.com/link-rel-prefetch');
  it.skip(browserName === 'chromium' && browserMajorVersion < 138, 'Requires Sec-Purpose header, shipped in Chrome 138');
  const [response] = await Promise.all([
    page.waitForResponse('**/prefetch.js'),
    page.goto(server.PREFIX + '/prefetch.html')
  ]);
  const body = await response.body();
  expect(body.toString()).toBe('// Scripts will be pre-fetched');
});

it('NE-051 should return body for image with evicted body', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42002' },
}, async ({ page, server, isMac, browserName }) => {
  it.fixme(isMac && browserName === 'webkit', 'WebKit on Mac evicts the body and returns empty buffer');
  const imageBase64 = 'R0lGODlhAQABAAAAACw='; // truncated 1x1 gif, Chromium evicts its body
  server.setRoute('/pixel.gif', (req, res) => {
    res.setHeader('content-type', 'image/gif');
    res.end(Buffer.from(imageBase64, 'base64'));
  });
  server.setRoute('/page.html', (req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<html><body><img src="/pixel.gif"></body></html>');
  });
  const [response] = await Promise.all([
    page.waitForResponse('**/pixel.gif'),
    page.goto(server.PREFIX + '/page.html'),
  ]);
  const body = await response.body();
  expect(body.toString('base64')).toBe(imageBase64);
});

it('NE-145 should return source for a module script loaded from cache', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43991' },
}, async ({ page, server }) => {
  const source = Array.from({ length: 400 }, (_, i) => `export function f${i}() { return ${i}; }`).join('\n');
  server.setRoute('/module.js', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'max-age=3600' });
    res.end(source);
  });
  server.setRoute('/module.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<script type="module" src="/module.js"></script>');
  });
  // Firefox stores module bytecode in the HTTP cache after several loads.
  for (let i = 0; i < 5; ++i) {
    const [response] = await Promise.all([
      page.waitForResponse('**/module.js'),
      page.goto(server.PREFIX + '/module.html'),
    ]);
    expect((await response.body()).toString()).toBe(source);
    await page.waitForTimeout(500);
  }
});

it('NE-052 should bypass disk cache when page interception is enabled', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/30000' });
  await page.goto(server.PREFIX + '/frames/one-frame.html');
  await page.route('**/api*', route => route.continue());
  {
    const requests = [];
    server.setRoute('/api', (req, res) => {
      requests.push(req);
      res.statusCode = 200;
      res.setHeader('content-type', 'text/plain');
      res.setHeader('cache-control', 'public, max-age=31536000');
      res.end('Hello');
    });
    for (let i = 0; i < 3; i++) {
      await it.step(`main frame iteration ${i}`, async () => {
        const respPromise = page.waitForResponse('**/api');
        await page.evaluate(async () => {
          const response = await fetch('/api');
          return response.status;
        });
        const response = await respPromise;
        expect(response.status()).toBe(200);
        expect(requests.length).toBe(i + 1);
      });
    }
  }

  {
    const requests = [];
    server.setRoute('/frame/api', (req, res) => {
      requests.push(req);
      res.statusCode = 200;
      res.setHeader('content-type', 'text/plain');
      res.setHeader('cache-control', 'public, max-age=31536000');
      res.end('Hello');
    });
    for (let i = 0; i < 3; i++) {
      await it.step(`subframe iteration ${i}`, async () => {
        const respPromise = page.waitForResponse('**/frame/api');
        await page.frame({ url: '**/frame.html' }).evaluate(async () => {
          const response = await fetch('/frame/api');
          return response.status;
        });
        const response = await respPromise;
        expect(response.status()).toBe(200);
        expect(requests.length).toBe(i + 1);
      });
    }
  }
});

it('NE-053 request.existingResponse should return null before response is received', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  let serverResponse = null;
  server.setRoute('/get', (req, res) => {
    serverResponse = res;
    // Don't end the response yet
  });

  const [request] = await Promise.all([
    page.waitForEvent('request'),
    server.waitForRequest('/get'),
    page.evaluate(() => { void fetch('./get', { method: 'GET' }); }),
  ]);

  // Response hasn't been received yet
  expect(request.existingResponse()).toBe(null);

  // Now send the response
  serverResponse.setHeader('Content-Type', 'text/plain; charset=utf-8');
  serverResponse.end('done');
  await page.waitForEvent('response');

  // After response is received, existingResponse should return the response
  const existingResponse = request.existingResponse();
  expect(existingResponse).not.toBe(null);
  expect(existingResponse.status()).toBe(200);
});

it('NE-054 request.existingResponse should return the response after it is received', async ({ page, server }) => {
  const response = await page.goto(server.EMPTY_PAGE);
  const request = response.request();
  expect(request.existingResponse()).toBe(response);
});

it('NE-055 should return http version', async ({ page, server }) => {
  const response = await page.goto(server.EMPTY_PAGE);
  expect(await response.httpVersion()).toBe('HTTP/1.1');
});

it('NE-056 Response.formData() should parse multipart/form-data in page context', async ({ page, server, browserName }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/40244' });
  await page.goto(server.EMPTY_PAGE);
  const result = await page.evaluate(async () => {
    const boundary = '----WebKitFormBoundary1234';
    const body = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="field1"',
      '',
      'value1',
      `--${boundary}`,
      'Content-Disposition: form-data; name="file1"; filename="test.txt"',
      'Content-Type: text/plain',
      '',
      'hello',
      `--${boundary}--`,
    ].join('\r\n');
    const response = new Response(body, {
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    });
    const fd = await response.formData();
    const file = fd.get('file1') as File;
    return {
      field1: fd.get('field1'),
      filename: file instanceof File ? file.name : null,
      fileContent: file instanceof File ? await file.text() : null,
    };
  });
  expect(result.field1).toBe('value1');
  expect(result.filename).toBe('test.txt');
  expect(result.fileContent).toBe('hello');
});

it('NE-057 should give a readable error when response.body() races with navigation', async ({ page, server, browserName }) => {
  it.skip(browserName === 'firefox', 'Firefox keeps the response body available after navigating away, so it never throws');
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41512' });
  const [response] = await Promise.all([
    page.waitForResponse(server.PREFIX + '/title.html'),
    page.goto(server.PREFIX + '/title.html'),
  ]);
  // Navigate away — the browser frees the network resource from the first page load.
  // The first page must have a non-empty body, otherwise WebKit returns an empty buffer instead of throwing.
  await page.goto(server.PREFIX + '/grid.html');
  const error = await response.body().catch(e => e);
  expect(error).toBeInstanceOf(Error);
  expect(error.message).toContain('navigated away');
});
