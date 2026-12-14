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

import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { TestServer } from '../config/testserver';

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

test('browser_network_requests numbers requests with stable indexes', async ({ client, server }) => {
  server.setContent('/', '', 'text/html');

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
});

test('browser_network_requests all option', async ({ client, server }) => {
  server.setContent('/api/page1', 'page1', 'text/plain');
  server.setContent('/api/page2', 'page2', 'text/plain');

  await client.callTool({ name: 'browser_navigate', arguments: { url: server.EMPTY_PAGE } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: `async () => { await fetch('/api/page1'); }` } });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.EMPTY_PAGE } });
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
});

test('browser_network_requests includes service worker requests', async ({ client, server, mcpBrowser }) => {
  test.skip(!['chromium', 'chrome', 'msedge'].includes(mcpBrowser!), 'Service worker requests are reported in Chromium only');

  const prefix = server.PREFIX + '/serviceworkers/logging';
  await client.callTool({ name: 'browser_navigate', arguments: { url: prefix + '/sw.html' } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: '() => fetchData()' } });

  const response = parseResponse(await client.callTool({
    name: 'browser_network_requests',
  }));
  expect(response.result).toMatch(new RegExp([
    String.raw`^\d+\. \[GET\] ${escapeRegExp(`${prefix}/data.json`)} => \[200\] OK`,
    String.raw`\d+\. \[GET\] ${escapeRegExp(`${server.PREFIX}/simple.json`)} => \[200\] OK \(service worker\)$`,
  ].join('\n'), 'm'));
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

test('browser_network_requests lists WebSocket connections', async ({ client, server }) => {
  server.onceWebSocketConnection(ws => ws.on('message', data => ws.send(`echo:${data}`)));
  await openWebSocket(client, server, `
    ws.onopen = () => ws.send('hello');
    ws.onmessage = resolve;
  `);

  const list = parseResponse(await client.callTool({ name: 'browser_network_requests' }));
  expect(list.result).toMatch(new RegExp(String.raw`^\d+\. \[WS\] ws://localhost:${server.PORT}/ws => \[OPEN\] \(1 sent, 1 received\)$`, 'm'));
});

test('browser_network_requests reports closed WebSocket', async ({ client, server }) => {
  server.onceWebSocketConnection(ws => ws.send('bye', () => ws.close()));
  await openWebSocket(client, server, `ws.onclose = resolve;`);

  await expect.poll(async () => {
    const list = parseResponse(await client.callTool({ name: 'browser_network_requests' }));
    return list.result;
  }).toContain('/ws => [CLOSED] (0 sent, 1 received)');
});

test('browser_network_requests reports WebSocket handshake error', async ({ client, server }) => {
  server.setContent('/', `
    <script>
      window.done = new Promise(resolve => new WebSocket('ws://localhost:${server.PORT}/ws-401').onclose = resolve);
    </script>
  `, 'text/html');
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: '() => window.done' } });

  await expect.poll(async () => {
    const list = parseResponse(await client.callTool({ name: 'browser_network_requests' }));
    return list.result;
  }).toMatch(/^\d+\. \[WS\] ws:\/\/localhost:\d+\/ws-401 => \[ERROR\] .+ \(0 sent, 0 received\)$/m);
});

test('browser_network_requests filters WebSocket connections', async ({ client, server }) => {
  server.setContent('/api/ping', 'ok', 'text/plain');
  await openWebSocket(client, server, `ws.onopen = resolve;`);
  await client.callTool({ name: 'browser_evaluate', arguments: { function: `async () => { await fetch('/api/ping'); }` } });

  const filtered = parseResponse(await client.callTool({
    name: 'browser_network_requests',
    arguments: { filter: '/ws$' },
  }));
  expect(filtered.result).toContain('[WS]');
  expect(filtered.result).not.toContain('/api/ping');
});

test('browser_network_requests reports WebSocket of the previous page as closed', async ({ client, server }) => {
  await openWebSocket(client, server, `ws.onopen = resolve;`);
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.EMPTY_PAGE } });

  const list = parseResponse(await client.callTool({ name: 'browser_network_requests' }));
  expect(list.result).not.toContain('[WS]');

  await expect.poll(async () => {
    const all = parseResponse(await client.callTool({ name: 'browser_network_requests', arguments: { all: true } }));
    return all.result;
  }).toContain('/ws => [CLOSED] (0 sent, 0 received)');
});

test('browser_network_request shows WebSocket details', async ({ client, server }) => {
  server.onceWebSocketConnection(ws => ws.on('message', data => ws.send(`echo:${data}`)));
  const index = await openWebSocket(client, server, `
    ws.onopen = () => ws.send('hello');
    ws.onmessage = resolve;
  `);

  const detail = parseResponse(await client.callTool({ name: 'browser_network_request', arguments: { index } }));
  expect(detail.result).toBe(`#${index} [WS] ws://localhost:${server.PORT}/ws

  General
    status:    [OPEN]
    type:      websocket
    sent:      1
    received:  1`);
});

test('browser_network_request rejects part for WebSocket connections', async ({ client, server }) => {
  const index = await openWebSocket(client, server, `ws.onopen = resolve;`);

  const headers = parseResponse(await client.callTool({
    name: 'browser_network_request',
    arguments: { index, part: 'request-headers' },
  }));
  expect(headers.error).toContain('Part "request-headers" is not available for WebSocket connections.');
});

test('browser_websocket_frames needs the network capability', async ({ client, server }) => {
  const index = await openWebSocket(client, server, `ws.onopen = resolve;`);

  const response = await client.callTool({ name: 'browser_websocket_frames', arguments: { index } });
  expect(response.isError).toBe(true);
});

test.describe('browser_websocket_frames', () => {
  test.use({ mcpCaps: ['network'] });

  test('browser_network_request has a hint for browser_websocket_frames', async ({ client, server }) => {
    const index = await openWebSocket(client, server, `ws.onopen = resolve;`);

    const detail = parseResponse(await client.callTool({ name: 'browser_network_request', arguments: { index } }));
    expect(detail.result).toContain(`Call browser_websocket_frames with index=${index} to read the WebSocket frames.`);
  });

  test('lists sent and received frames', async ({ client, server }) => {
    server.onceWebSocketConnection(ws => ws.on('message', data => ws.send(`echo:${data}`)));
    const index = await openWebSocket(client, server, `
      ws.onopen = () => ws.send('hello');
      ws.onmessage = resolve;
    `);

    const frames = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index } }));
    expect(frames.result).toMatch(/^#1 \[\+\d+ms\] \[SENT\] 5B hello\n#2 \[\+\d+ms\] \[RECEIVED\] 10B echo:hello$/);
  });

  test('reports a connection without frames', async ({ client, server }) => {
    const index = await openWebSocket(client, server, `ws.onopen = resolve;`);

    const frames = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index } }));
    expect(frames.result).toBe('No frames captured.');
  });

  test('escapes control characters in the list', async ({ client, server }) => {
    server.onceWebSocketConnection(ws => ws.send('line1\nline2\r\n\t\x00\x1b'));
    const index = await openWebSocket(client, server, `ws.onmessage = resolve;`);

    const frames = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index } }));
    expect(frames.result).toMatch(/^#1 \[\+\d+ms\] \[RECEIVED\] 16B line1\\nline2\\r\\n\\t\\x00\\x1b$/);
  });

  test('prints the first 200 characters of a text payload in the list', async ({ client, server }) => {
    server.onceWebSocketConnection(ws => {
      ws.send('a'.repeat(200));
      ws.send('b'.repeat(201));
    });
    const index = await openWebSocket(client, server, `
      let count = 0;
      ws.onmessage = () => ++count === 2 && resolve();
    `);

    const frames = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index } }));
    expect(frames.result).toMatch(new RegExp(`^#1 \\[\\+\\d+ms\\] \\[RECEIVED\\] 200B a{200}\n#2 \\[\\+\\d+ms\\] \\[RECEIVED\\] 201B b{200}\\.\\.\\.$`));
  });

  test('does not cut a surrogate pair in the list', async ({ client, server, mcpBrowser }) => {
    test.fixme(mcpBrowser === 'firefox', 'Firefox reports the UTF-8 bytes of a received text frame as Latin-1 characters');
    server.onceWebSocketConnection(ws => ws.send('a'.repeat(199) + '🚀b'));
    const index = await openWebSocket(client, server, `ws.onmessage = resolve;`);

    const frames = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index } }));
    expect(frames.result).toMatch(/^#1 \[\+\d+ms\] \[RECEIVED\] 204B a{199}\.\.\.$/);
  });

  test('returns the text payload of a frame as is', async ({ client, server }) => {
    const payload = 'line1\nline2 ' + 'a'.repeat(300);
    server.onceWebSocketConnection(ws => ws.send(payload));
    const index = await openWebSocket(client, server, `ws.onmessage = resolve;`);

    const frame = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index, frame: 1 } }));
    expect(frame.result).toBe(payload);
  });

  test('returns the binary payload of a frame as base64', async ({ client, server }) => {
    const payload = Buffer.from([0x01, 0x02, 0x03, 0x04]);
    server.onceWebSocketConnection(ws => ws.send(payload));
    const index = await openWebSocket(client, server, `ws.onmessage = resolve;`);

    const frames = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index } }));
    expect(frames.result).toMatch(/^#1 \[\+\d+ms\] \[RECEIVED\] <binary 4 bytes>$/);

    const frame = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index, frame: 1 } }));
    expect(frame.result).toBe(payload.toString('base64'));
  });

  test('saves the binary payload of a frame to a file', async ({ client, server }, testInfo) => {
    const payload = Buffer.from([0x01, 0x02, 0x03, 0x04]);
    server.onceWebSocketConnection(ws => ws.send(payload));
    const index = await openWebSocket(client, server, `ws.onmessage = resolve;`);

    const saved = parseResponse(await client.callTool({
      name: 'browser_websocket_frames',
      arguments: { index, frame: 1, filename: 'frame.bin' },
    }));
    expect(saved.result).toContain('[WebSocket frame](./frame.bin)');
    expect(fs.readFileSync(testInfo.outputPath('frame.bin'))).toEqual(payload);
  });

  test('keeps the last 200 frames and their numbers', async ({ client, server }) => {
    server.onceWebSocketConnection(ws => {
      for (let i = 1; i <= 202; i++)
        ws.send(`msg-${i}`);
    });
    const index = await openWebSocket(client, server, `
      let count = 0;
      ws.onmessage = () => ++count === 202 && resolve();
    `);

    const frames = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index } }));
    const lines = frames.result.split('\n');
    expect(lines).toHaveLength(202);
    expect(lines[0]).toBe('Note: 2 older frames dropped (showing latest 200).');
    expect(lines[2]).toMatch(/^#3 \[\+\d+ms\] \[RECEIVED\] 5B msg-3$/);
    expect(lines[201]).toMatch(/^#202 \[\+\d+ms\] \[RECEIVED\] 7B msg-202$/);

    const dropped = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index, frame: 2 } }));
    expect(dropped.error).toContain(`Frame #2 not found for WebSocket #${index}.`);

    const kept = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index, frame: 3 } }));
    expect(kept.result).toBe('msg-3');
  });

  test('keeps at most 10 MB of payload for a connection', async ({ client, server }) => {
    server.onceWebSocketConnection(ws => {
      ws.send(Buffer.alloc(6 * 1024 * 1024));
      ws.send(Buffer.alloc(6 * 1024 * 1024));
    });
    const index = await openWebSocket(client, server, `
      let count = 0;
      ws.onmessage = () => ++count === 2 && resolve();
    `);

    const frames = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index } }));
    expect(frames.result).toMatch(/^Note: 1 older frame dropped \(showing latest 1\)\.\n\n#2 \[\+\d+ms\] \[RECEIVED\] <binary 6291456 bytes>$/);
  });

  test('does not keep the payload of a frame above 10 MB', async ({ client, server }) => {
    server.onceWebSocketConnection(ws => {
      ws.send('small');
      ws.send(Buffer.alloc(11 * 1024 * 1024));
    });
    const index = await openWebSocket(client, server, `
      let count = 0;
      ws.onmessage = () => ++count === 2 && resolve();
    `);

    const frames = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index } }));
    expect(frames.result).toMatch(/^#1 \[\+\d+ms\] \[RECEIVED\] 5B small\n#2 \[\+\d+ms\] \[RECEIVED\] 11534336B <payload omitted>$/);

    const frame = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index, frame: 2 } }));
    expect(frame.error).toContain('Frame #2 payload was not stored because it exceeds the 10 MB limit.');
  });

  test('rejects a request that is not a WebSocket connection', async ({ client, server }) => {
    await client.callTool({ name: 'browser_navigate', arguments: { url: server.HELLO_WORLD } });

    const list = parseResponse(await client.callTool({ name: 'browser_network_requests', arguments: { static: true } }));
    const index = Number(list.result.match(/^(\d+)\. \[GET\]/m)[1]);

    const frames = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index } }));
    expect(frames.error).toContain(`Request #${index} is not a WebSocket connection.`);
  });

  test('rejects an out-of-range index', async ({ client, server }) => {
    await client.callTool({ name: 'browser_navigate', arguments: { url: server.HELLO_WORLD } });

    const frames = parseResponse(await client.callTool({ name: 'browser_websocket_frames', arguments: { index: 999 } }));
    expect(frames.error).toContain('Request #999 not found.');
  });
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

// Runs `script` with `ws` and `resolve` in scope, waits for resolve() and returns the index of the connection.
async function openWebSocket(client: Client, server: TestServer, script: string): Promise<number> {
  server.setContent('/', `
    <script>
      window.done = new Promise(resolve => {
        const ws = new WebSocket('ws://localhost:${server.PORT}/ws');
        ${script}
      });
    </script>
  `, 'text/html');
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: '() => window.done' } });
  const list = parseResponse(await client.callTool({ name: 'browser_network_requests' }));
  return Number(list.result.match(/^(\d+)\. \[WS\]/m)[1]);
}
