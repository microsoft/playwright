/**
 * Copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import fs from 'fs';
import path from 'path';

import { test, expect, parseResponse } from './fixtures';

test('browser_network_requests', async ({ client, server }) => {
  server.setContent('/', `
    <button onclick="fetch('/json')">Click me</button>
    <img src="/image.png" />
  `, 'text/html');

  server.setContent('/json', JSON.stringify({ name: 'John Doe' }), 'application/json');

  await client.callTool({
    name: 'browser_navigate',
    arguments: {
      url: server.PREFIX,
    },
  });

  await client.callTool({
    name: 'browser_click',
    arguments: {
      element: 'Click me button',
      target: 'e2',
    },
  });

  {
    const response = parseResponse(await client.callTool({
      name: 'browser_network_requests',
    }));
    expect(response.result).not.toContain(`[GET] ${`${server.PREFIX}/`} => [200] OK`);
    expect(response.result).toMatch(new RegExp(String.raw`^\d+\. \[GET\] ${escapeRegExp(`${server.PREFIX}/json`)} => \[200\] OK$`, 'm'));
    expect(response.result).toMatch(new RegExp(String.raw`^\d+\. \[GET\] ${escapeRegExp(`${server.PREFIX}/image.png`)} => \[404\]`, 'm'));
    expect(response.result).toContain('Note: 1 static request not shown, run with "static" option to see it.');
  }

  {
    const response = parseResponse(await client.callTool({
      name: 'browser_network_requests',
      arguments: {
        static: true,
      },
    }));
    expect(response.result).toMatch(new RegExp(String.raw`^\d+\. \[GET\] ${escapeRegExp(`${server.PREFIX}/`)} => \[200\] OK$`, 'm'));
    expect(response.result).toMatch(new RegExp(String.raw`^\d+\. \[GET\] ${escapeRegExp(`${server.PREFIX}/json`)} => \[200\] OK$`, 'm'));
    expect(response.result).toMatch(new RegExp(String.raw`^\d+\. \[GET\] ${escapeRegExp(`${server.PREFIX}/image.png`)} => \[404\]`, 'm'));
    expect(response.result).not.toContain('not shown');
  }
});

test('browser_network_requests lists a submitted form', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45283' } }, async ({ client, server }) => {
  server.setContent('/', `
    <form method="post" action="/login">
      <button>Sign in</button>
    </form>
  `, 'text/html');
  server.setContent('/login', `<h1>Welcome</h1>`, 'text/html');

  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });
  await client.callTool({
    name: 'browser_click',
    arguments: { element: 'Sign in', target: 'button' },
  });

  expect(await client.callTool({
    name: 'browser_network_requests',
  })).toHaveResponse({
    result: expect.stringContaining(`[POST] ${server.PREFIX}/login => [200] OK`),
  });
});

test('browser_network_requests does not duplicate popup requests during initialization', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1912' },
}, async ({ client, server }) => {
  server.setContent('/popup-data', 'data', 'text/plain');
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.EMPTY_PAGE } });

  expect((await client.callTool({
    name: 'browser_run_code_unsafe',
    arguments: {
      code: `async page => {
        page.context().once('page', popup => {
          const requests = popup.requests.bind(popup);
          popup.requests = async () => {
            // Complete live requests before initialization replays the request history.
            await popup.evaluate(async () => {
              await fetch('/popup-data');
              await fetch('/popup-data');
            });
            return requests();
          };
        });
        await page.evaluate(() => { window.open('about:blank'); });
      }`,
    },
  })).isError).toBeFalsy();

  await client.callTool({ name: 'browser_tabs', arguments: { action: 'select', index: 1 } });
  expect(await client.callTool({
    name: 'browser_network_requests',
    arguments: { static: true },
  })).toHaveResponse({
    result: `1. [GET] ${server.PREFIX}/popup-data => [200] OK
2. [GET] ${server.PREFIX}/popup-data => [200] OK`,
  });
});

test('browser_network_requests filter', async ({ client, server }) => {
  server.setContent('/', '', 'text/html');

  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
        await Promise.all([fetch('/api/users'), fetch('/api/orders'), fetch('/static/image.png')]);
      }`,
    },
  });

  {
    const response = parseResponse(await client.callTool({
      name: 'browser_network_requests',
      arguments: { filter: '/api/', static: true },
    }));
    expect(response.result).toContain(`${server.PREFIX}/api/users`);
    expect(response.result).toContain(`${server.PREFIX}/api/orders`);
    expect(response.result).not.toContain(`${server.PREFIX}/static/image.png`);
  }
});

test('browser_network_requests rejects invalid regex filter', async ({ client, server }) => {
  server.setContent('/', '', 'text/html');

  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  const response = await client.callTool({
    name: 'browser_network_requests',
    arguments: { filter: '[invalid(' },
  });
  expect(response.isError).toBe(true);
});

test('browser_network_requests numbers requests with stable indexes', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44777' } }, async ({ client, server }) => {
  server.setContent('/', '', 'text/html');
  for (let i = 0; i < 1000; ++i)
    server.setContent(`/ping?i=${i}`, 'pong', 'text/plain');

  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
        await fetch('/api/users');
        await fetch('/api/orders');
      }`,
    },
  });

  // Index assignment is stable across calls — the same request keeps the same number.
  const response = parseResponse(await client.callTool({
    name: 'browser_network_requests',
    arguments: { static: true },
  }));
  const lines = response.result.split('\n').filter(Boolean);
  expect(lines[0]).toMatch(/^1\. \[GET\] /);
  expect(lines).toHaveLength(3);

  await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
        for (let i = 0; i < 10; ++i)
          await Promise.all(Array.from({ length: 100 }, (_, j) => fetch('/ping?i=' + (i * 100 + j)).then(r => r.text())));
      }`,
    },
  });

  const recentResponse = parseResponse(await client.callTool({
    name: 'browser_network_requests',
    arguments: { static: true },
  }));
  const recentLines = recentResponse.result.split('\n').filter(Boolean);
  expect(recentLines).toHaveLength(1000);
  expect(recentLines[0]).toBe(`4. [GET] ${server.PREFIX}/ping?i=0 => [200] OK`);
  expect(recentLines[999]).toBe(`1003. [GET] ${server.PREFIX}/ping?i=999 => [200] OK`);

  expect(await client.callTool({
    name: 'browser_network_request',
    arguments: { index: 3 },
  })).toHaveResponse({
    error: expect.stringContaining('Request #3 not found'),
  });
  expect(await client.callTool({
    name: 'browser_network_request',
    arguments: { index: 4 },
  })).toHaveResponse({
    result: expect.stringContaining(`#4 [GET] ${server.PREFIX}/ping?i=0`),
  });
});

test('browser_network_requests all option', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1909' },
    { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1919' },
  ],
}, async ({ client, server }) => {
  server.setContent('/api/page1', 'page1', 'text/plain');
  server.setContent('/api/page2', 'page2', 'text/plain');
  server.setRoute('/no-content', (_, response) => {
    response.writeHead(204);
    response.end();
  });

  await client.callTool({ name: 'browser_navigate', arguments: { url: server.EMPTY_PAGE } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: `async () => { await fetch('/api/page1'); }` } });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/no-content' } });
  expect(await client.callTool({
    name: 'browser_network_requests',
  })).toHaveResponse({
    result: expect.stringContaining(`${server.PREFIX}/api/page1 => [200] OK`),
  });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.EMPTY_PAGE + '?page=2' } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: `async () => { await fetch('/api/page2'); }` } });

  const defaultResponse = parseResponse(await client.callTool({ name: 'browser_network_requests' }));
  expect(defaultResponse.result).not.toContain('/api/page1');

  const allResponse = parseResponse(await client.callTool({
    name: 'browser_network_requests',
    arguments: { all: true },
  }));
  const page1Index = allResponse.result.match(new RegExp(String.raw`^(\d+)\. \[GET\] ${escapeRegExp(`${server.PREFIX}/api/page1`)} => \[200\] OK$`, 'm'))?.[1];
  expect(page1Index).toBeTruthy();
  // Requests keep their numbers across navigations.
  const page2Line = allResponse.result.split('\n').find(line => line.includes('/api/page2'));
  expect(defaultResponse.result).toContain(page2Line);

  const details = parseResponse(await client.callTool({
    name: 'browser_network_request',
    arguments: { index: Number(page1Index) },
  }));
  expect(details.result).toContain(`#${page1Index} [GET] ${server.PREFIX}/api/page1`);

  await client.callTool({ name: 'browser_navigate_back' });
  expect(await client.callTool({
    name: 'browser_network_requests',
    arguments: { static: true },
  })).toHaveResponse({
    result: `6. [GET] ${server.EMPTY_PAGE} => [200] OK`,
  });
  expect(await client.callTool({
    name: 'browser_network_requests',
    arguments: { all: true },
  })).toHaveResponse({
    result: expect.stringContaining(page2Line),
  });
});

test('browser_network_requests includes service worker requests', async ({ client, server, mcpBrowser }) => {
  test.skip(!['chromium', 'chrome', 'msedge'].includes(mcpBrowser!), 'Service worker requests are reported in Chromium only');

  const prefix = server.PREFIX + '/serviceworkers/logging';
  await client.callTool({ name: 'browser_navigate', arguments: { url: prefix + '/sw.html' } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: '() => fetchData()' } });

  const response = parseResponse(await client.callTool({
    name: 'browser_network_requests',
  }));
  expect(response.result).toMatch(new RegExp(String.raw`^\d+\. \[GET\] ${escapeRegExp(`${prefix}/data.json`)} => \[200\] OK$`, 'm'));
  expect(response.result).toMatch(new RegExp(String.raw`^\d+\. \[GET\] ${escapeRegExp(`${server.PREFIX}/simple.json`)} => \[200\] OK \(service worker\)$`, 'm'));
});

test('browser_network_requests does not number service worker requests of other origins', async ({ client, server, mcpBrowser }) => {
  test.skip(!['chromium', 'chrome', 'msedge'].includes(mcpBrowser!), 'Service worker requests are reported in Chromium only');

  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/serviceworkers/logging/sw.html' } });
  await client.callTool({ name: 'browser_tabs', arguments: { action: 'new', url: server.CROSS_PROCESS_PREFIX + '/empty.html' } });
  await client.callTool({ name: 'browser_tabs', arguments: { action: 'select', index: 0 } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: '() => fetchData()' } });
  await client.callTool({ name: 'browser_tabs', arguments: { action: 'select', index: 1 } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: `() => fetch('/simple.json').then(response => response.status)` } });

  expect(await client.callTool({
    name: 'browser_network_requests',
    arguments: { static: true },
  })).toHaveResponse({
    result: `1. [GET] ${server.CROSS_PROCESS_PREFIX}/empty.html => [200] OK
2. [GET] ${server.CROSS_PROCESS_PREFIX}/simple.json => [200] OK`,
  });
});

test('browser_network_request shows service worker request details', async ({ client, server, mcpBrowser }) => {
  test.skip(!['chromium', 'chrome', 'msedge'].includes(mcpBrowser!), 'Service worker requests are reported in Chromium only');

  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/serviceworkers/logging/sw.html' } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: '() => fetchData()' } });

  const list = parseResponse(await client.callTool({
    name: 'browser_network_requests',
  }));
  const index = Number(list.result.match(/^(\d+)\. \[GET\] [^ ]+\/simple\.json =>/m)![1]);

  const detail = parseResponse(await client.callTool({
    name: 'browser_network_request',
    arguments: { index },
  }));
  expect(detail.result).toContain(`#${index} [GET] ${server.PREFIX}/simple.json`);
  expect(detail.result).toContain('status:    [200] OK');
});

test('browser_network_request shows full request and response details', async ({ client, server }) => {
  server.setContent('/', `
    <button onclick="fetch('/api', { method: 'POST', headers: { 'X-Custom-Header': 'test-value' }, body: JSON.stringify({ key: 'value' }) })">Click me</button>
  `, 'text/html');
  server.setRoute('/api', (_req, res) => {
    res.setHeader('X-Custom-Response', 'response-value');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ name: 'John Doe' }));
  });

  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  await client.callTool({
    name: 'browser_click',
    arguments: { element: 'Click me button', target: 'e2' },
  });

  // Find the index of the /api request from the listing.
  const list = parseResponse(await client.callTool({
    name: 'browser_network_requests',
  }));
  const match = list.result.match(/^(\d+)\. \[POST\] [^ ]+\/api =>/m);
  expect(match).not.toBeNull();
  const index = Number(match![1]);

  const detail = parseResponse(await client.callTool({
    name: 'browser_network_request',
    arguments: { index },
  }));
  expect(detail.result).toContain(`#${index} [POST] ${server.PREFIX}/api`);
  expect(detail.result).toContain('General');
  expect(detail.result).toContain('status:    [200] OK');
  expect(detail.result).toContain('mimeType:  application/json');
  expect(detail.result).toContain('Request headers');
  expect(detail.result).toContain('x-custom-header: test-value');
  expect(detail.result).toContain('Response headers');
  expect(detail.result).toContain('x-custom-response: response-value');
  expect(detail.result).toContain('Call browser_network_request with part="request-body" to read the request body.');
  expect(detail.result).toContain('Call browser_network_request with part="response-body" to read the response body.');
  expect(detail.result).not.toContain('Request body');
  expect(detail.result).not.toContain('Response body');
  expect(detail.result).not.toContain('{"key":"value"}');
});

test('browser_network_request reports failed requests', async ({ client, server }) => {
  server.setContent('/', `<img src="/missing.png" />`, 'text/html');

  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  const list = parseResponse(await client.callTool({
    name: 'browser_network_requests',
    arguments: { static: true },
  }));
  const match = list!.result!.match(/^(\d+)\. \[GET\] [^ ]+\/missing\.png =>/m);
  expect(match).not.toBeNull();

  const detail = parseResponse(await client.callTool({
    name: 'browser_network_request',
    arguments: { index: Number(match![1]) },
  }));
  expect(detail!.result).toContain(`#${match![1]} [GET] ${server.PREFIX}/missing.png`);
  expect(detail!.result).toContain('status:    [404]');
});

test('browser_network_requests lists a failed request once', async ({ client, server }) => {
  server.setContent('/', `<img src="http://does-not-exist.invalid/api/x" />`, 'text/html');

  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  const list = parseResponse(await client.callTool({
    name: 'browser_network_requests',
    arguments: { static: true },
  }));
  expect([...list!.result!.matchAll(/\/api\/x =>/g)]).toHaveLength(1);
});

test('browser_network_request returns individual parts', async ({ client, server }) => {
  server.setContent('/', `
    <button onclick="fetch('/api', { method: 'POST', headers: { 'X-Custom-Header': 'test-value' }, body: JSON.stringify({ key: 'value' }) })">Click me</button>
  `, 'text/html');
  server.setRoute('/api', (_req, res) => {
    res.setHeader('X-Custom-Response', 'response-value');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ name: 'John Doe' }));
  });

  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  await client.callTool({
    name: 'browser_click',
    arguments: { element: 'Click me button', target: 'e2' },
  });

  const list = parseResponse(await client.callTool({
    name: 'browser_network_requests',
  }));
  const match = list!.result!.match(/^(\d+)\. \[POST\] [^ ]+\/api =>/m);
  expect(match).not.toBeNull();
  const index = Number(match![1]);

  const requestHeaders = parseResponse(await client.callTool({
    name: 'browser_network_request',
    arguments: { index, part: 'request-headers' },
  }));
  expect(requestHeaders!.result).toContain('x-custom-header: test-value');
  expect(requestHeaders!.result).not.toContain('General');

  const requestBody = parseResponse(await client.callTool({
    name: 'browser_network_request',
    arguments: { index, part: 'request-body' },
  }));
  expect(requestBody!.result).toBe('{"key":"value"}');

  const responseHeaders = parseResponse(await client.callTool({
    name: 'browser_network_request',
    arguments: { index, part: 'response-headers' },
  }));
  expect(responseHeaders!.result).toContain('x-custom-response: response-value');

  const responseBody = parseResponse(await client.callTool({
    name: 'browser_network_request',
    arguments: { index, part: 'response-body' },
  }));
  expect(responseBody!.result).toBe('{"name":"John Doe"}');
});

test('browser_network_request reports a missing part', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1944' },
}, async ({ client, server }) => {
  server.setContent('/', `<button onclick="fetch('/no-content'); fetch('/aborted').catch(() => {});">Click me</button>`, 'text/html');
  server.setRoute('/no-content', (_req, res) => {
    res.writeHead(204);
    res.end();
  });
  server.setRoute('/aborted', req => req.socket.destroy());

  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });
  await client.callTool({
    name: 'browser_click',
    arguments: { element: 'Click me button', target: 'e2' },
  });

  const list = parseResponse(await client.callTool({
    name: 'browser_network_requests',
    arguments: { static: false },
  }));
  const indexOf = (path: string) => Number(list!.result!.match(new RegExp(`^(\\d+)\\. \\[GET\\] [^ ]+${path} =>`, 'm'))![1]);

  expect(await client.callTool({
    name: 'browser_network_request',
    arguments: { index: indexOf('/no-content'), part: 'request-body' },
  })).toHaveResponse({
    isError: true,
    error: 'The request has no body.',
  });
  expect(await client.callTool({
    name: 'browser_network_request',
    arguments: { index: indexOf('/no-content'), part: 'response-body' },
  })).toHaveResponse({
    isError: true,
    error: 'The response body is empty or not available.',
  });
  expect(await client.callTool({
    name: 'browser_network_request',
    arguments: { index: indexOf('/aborted'), part: 'response-headers' },
  })).toHaveResponse({
    isError: true,
    error: 'The request has no response.',
  });
});

test('browser_network_request request-body part saves binary to a file', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1928' },
}, async ({ client, server }) => {
  const bytes = [0x00, 0x01, 0x02, 0xff, 0xfe, 0x41, 0x42];
  server.setContent('/upload', '', 'text/plain');
  expect((await client.callTool({ name: 'browser_navigate', arguments: { url: server.EMPTY_PAGE } })).isError).toBeFalsy();
  expect((await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
        await fetch('/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: new Uint8Array(${JSON.stringify(bytes)}),
        });
      }`,
    },
  })).isError).toBeFalsy();

  const list = parseResponse(await client.callTool({ name: 'browser_network_requests' }));
  const match = list.result.match(/^(\d+)\. \[POST\] [^ ]+\/upload =>/m);
  expect(match).not.toBeNull();
  const index = Number(match![1]);

  const savedBody = await client.callTool({
    name: 'browser_network_request',
    arguments: { index, part: 'request-body', filename: 'upload.bin' },
  });
  expect(fs.readFileSync(test.info().outputPath('upload.bin'))).toEqual(Buffer.from(bytes));
  expect(savedBody).toHaveResponse({
    result: '- [Request body](./upload.bin)',
  });

  const body = parseResponse(await client.callTool({
    name: 'browser_network_request',
    arguments: { index, part: 'request-body' },
  }));
  expect(body.result).toMatch(/^- \[Request body\]\(\.playwright-mcp[\\/]request-.*\.octetstream\)$/);
  const bodyPath = body.result.match(/^- \[Request body\]\((.*)\)$/)![1];
  expect(fs.readFileSync(path.resolve(test.info().outputPath(), bodyPath))).toEqual(Buffer.from(bytes));
});

test('browser_network_request response-body part saves binary to a file', async ({ client, server }) => {
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  server.setContent('/', `
    <button onclick="fetch('/image.png')">Click me</button>
  `, 'text/html');
  server.setRoute('/image.png', (_req, res) => {
    res.setHeader('Content-Type', 'image/png');
    res.end(pngBytes);
  });

  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  await client.callTool({
    name: 'browser_click',
    arguments: { element: 'Click me button', target: 'e2' },
  });

  const list = parseResponse(await client.callTool({
    name: 'browser_network_requests',
    arguments: { static: true },
  }));
  const match = list!.result!.match(/^(\d+)\. \[GET\] [^ ]+\/image\.png =>/m);
  expect(match).not.toBeNull();

  const detail = parseResponse(await client.callTool({
    name: 'browser_network_request',
    arguments: { index: Number(match![1]), part: 'response-body' },
  }));
  const bodyPath = path.resolve(test.info().outputPath(), detail!.result!.trim());
  expect(fs.readFileSync(bodyPath)).toEqual(pngBytes);
});

test('browser_network_request rejects out-of-range index', async ({ client, server }) => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  const response = await client.callTool({
    name: 'browser_network_request',
    arguments: { index: 999 },
  });
  const parsed = parseResponse(response);
  expect(parsed!.error).toContain('Request #999 not found');
});

test('browser_network_request does not hang on open SSE stream', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44636' } }, async ({ client, server }) => {
  let activeStreamRes: import('http').ServerResponse | undefined;
  server.setRoute('/sse-open', (_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    res.write('data: hello\n\n');
    activeStreamRes = res;
  });
  server.setContent('/', `
    <script>
      window.__sseOpen = new Promise(resolve => {
        const es = new EventSource('/sse-open');
        es.onmessage = () => resolve();
      });
    </script>
  `, 'text/html');

  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: '() => window.__sseOpen' } });

  const list = parseResponse(await client.callTool({
    name: 'browser_network_requests',
    arguments: { static: true },
  }));
  const openMatch = list!.result!.match(/^(\d+)\. \[GET\] [^ ]+\/sse-open => \[200\] OK$/m);
  expect(openMatch).not.toBeNull();

  const openDetail = parseResponse(await client.callTool({
    name: 'browser_network_request',
    arguments: { index: Number(openMatch![1]) },
  }));
  expect(openDetail!.result).not.toContain('part="response-body"');

  const openBody = parseResponse(await client.callTool({
    name: 'browser_network_request',
    arguments: { index: Number(openMatch![1]), part: 'response-body' },
  }));
  expect(openBody!.error).toContain('Response body is not available while the text/event-stream response is open.');

  activeStreamRes?.end();
});

test('browser_network_request reads the body of a finished SSE stream', async ({ client, server }) => {
  server.setRoute('/sse-closed', (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: done\n\n');
  });
  server.setContent('/', `
    <script>
      window.__sseClosed = new Promise(resolve => {
        const es = new EventSource('/sse-closed');
        es.onerror = () => { es.close(); resolve(); };
      });
    </script>
  `, 'text/html');

  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: '() => window.__sseClosed' } });

  const list = parseResponse(await client.callTool({
    name: 'browser_network_requests',
    arguments: { static: true },
  }));
  const match = list!.result!.match(/^(\d+)\. \[GET\] [^ ]+\/sse-closed => \[200\] OK$/m);
  expect(match).not.toBeNull();

  await expect.poll(async () => {
    const body = parseResponse(await client.callTool({
      name: 'browser_network_request',
      arguments: { index: Number(match![1]), part: 'response-body' },
    }));
    return body!.result?.trim();
  }).toBe('data: done');
});

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
