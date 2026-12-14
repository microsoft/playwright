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

import { kTargetClosedErrorMessage } from '../config/errors';
import { contextTest as it, expect } from '../config/browserTest';
import { WebSocketServer, type WebSocket as WsSocket } from 'ws';
import type { Worker, WebSocket } from 'playwright-core';

it('WS-001 should work @smoke', async ({ page, server }) => {
  server.sendOnWebSocketConnection('incoming');
  const value = await page.evaluate(host => {
    let cb;
    const result = new Promise(f => cb = f);
    const ws = new WebSocket('ws://' + host + '/ws');
    ws.addEventListener('message', data => { ws.close(); cb(data.data); });
    return result;
  }, server.HOST);
  expect(value).toBe('incoming');
});

it('WS-002 should emit close events', async ({ page, server }) => {
  let socketClosed;
  const socketClosePromise = new Promise(f => socketClosed = f);
  const log = [];
  let webSocket;
  page.on('websocket', ws => {
    log.push(`open<${ws.url()}>`);
    webSocket = ws;
    ws.on('close', () => { log.push('close'); socketClosed(); });
  });
  await page.evaluate(host => {
    const ws = new WebSocket('ws://' + host + '/ws');
    ws.addEventListener('open', () => ws.close());
  }, server.HOST);
  await socketClosePromise;
  expect(log.join(':')).toBe(`open<ws://${server.HOST}/ws>:close`);
  expect(webSocket.isClosed()).toBeTruthy();
});

it('WS-003 should emit frame events', async ({ page, server }) => {
  server.onceWebSocketConnection(ws => {
    ws.on('message', () => ws.send('incoming'));
  });
  let socketClosed;
  const socketClosePromise = new Promise(f => socketClosed = f);
  const log = [];
  page.on('websocket', ws => {
    log.push('open');
    ws.on('framesent', d => log.push('sent<' + d.payload + '>'));
    ws.on('framereceived', d => log.push('received<' + d.payload + '>'));
    ws.on('close', () => { log.push('close'); socketClosed(); });
  });
  await page.evaluate(host => {
    const ws = new WebSocket('ws://' + host + '/ws');
    ws.addEventListener('open', () => ws.send('outgoing'));
    ws.addEventListener('message', () => { ws.close(); });
    (window as any).ws = ws;
  }, server.HOST);
  await socketClosePromise;
  expect(log).toEqual(['open', 'sent<outgoing>', 'received<incoming>', 'close']);
});

it('WS-004 should filter out the close events when the server closes with a message', async ({ page, server }) => {
  server.onceWebSocketConnection(ws => {
    ws.send('incoming');
    ws.on('message', () => ws.close(1003, 'closed by Playwright test-server'));
  });
  let socketClosed;
  const socketClosePromise = new Promise(f => socketClosed = f);
  const log = [];
  page.on('websocket', ws => {
    log.push('open');
    ws.on('framesent', d => log.push('sent<' + d.payload + '>'));
    ws.on('framereceived', d => log.push('received<' + d.payload + '>'));
    ws.on('close', () => { log.push('close'); socketClosed(); });
  });
  await page.evaluate(host => {
    const ws = new WebSocket('ws://' + host + '/ws');
    ws.addEventListener('message', () => ws.send('outgoing'));
    (window as any).ws = ws;
  }, server.HOST);
  await socketClosePromise;
  expect(log).toEqual(['open', 'received<incoming>', 'sent<outgoing>', 'close']);
});

it('WS-005 should pass self as argument to close event', async ({ page, server }) => {
  let socketClosed;
  const socketClosePromise = new Promise(f => socketClosed = f);
  let webSocket;
  page.on('websocket', ws => {
    webSocket = ws;
    ws.on('close', socketClosed);
  });
  await page.evaluate(host => {
    const ws = new WebSocket('ws://' + host + '/ws');
    ws.addEventListener('open', () => ws.close());
  }, server.HOST);
  const eventArg = await socketClosePromise;
  expect(eventArg).toBe(webSocket);
});

it('WS-006 should emit binary frame events', async ({ page, server }) => {
  let doneCallback;
  const donePromise = new Promise(f => doneCallback = f);
  const sent = [];
  page.on('websocket', ws => {
    ws.on('close', doneCallback);
    ws.on('framesent', d => sent.push(d.payload));
  });
  await page.evaluate(host => {
    const ws = new WebSocket('ws://' + host + '/ws');
    ws.addEventListener('open', () => {
      const binary = new Uint8Array(5);
      for (let i = 0; i < 5; ++i)
        binary[i] = i;
      ws.send('text');
      ws.send(binary);
      ws.close();
    });
  }, server.HOST);
  await donePromise;
  expect(sent[0]).toBe('text');
  for (let i = 0; i < 5; ++i)
    expect(sent[1][i]).toBe(i);
});

it('WS-007 should emit error', async ({ page, server, channel }) => {
  let callback;
  const result = new Promise(f => callback = f);
  page.on('websocket', ws => ws.on('socketerror', callback));
  await page.evaluate(host => {
    new WebSocket('ws://' + host + '/bogus-ws');
  }, server.HOST);
  const message = await result;
  expect(message).toContain(channel?.includes('msedge') ? '' : ': 400');
});

it('WS-008 should not have stray error events', async ({ page, server }) => {
  server.sendOnWebSocketConnection('incoming');
  let error;
  page.on('websocket', ws => ws.on('socketerror', e => error = e));
  await Promise.all([
    page.waitForEvent('websocket').then(async ws => {
      await ws.waitForEvent('framereceived');
      return ws;
    }),
    page.evaluate(host => {
      (window as any).ws = new WebSocket('ws://' + host + '/ws');
    }, server.HOST)
  ]);
  await page.evaluate('window.ws.close()');
  expect(error).toBeFalsy();
});

it('WS-009 should reject waitForEvent on socket close', async ({ page, server }) => {
  server.sendOnWebSocketConnection('incoming');
  const [ws] = await Promise.all([
    page.waitForEvent('websocket').then(async ws => {
      await ws.waitForEvent('framereceived');
      return ws;
    }),
    page.evaluate(host => {
      (window as any).ws = new WebSocket('ws://' + host + '/ws');
    }, server.HOST)
  ]);
  const error = ws.waitForEvent('framesent').catch(e => e);
  await page.evaluate('window.ws.close()');
  expect((await error).message).toContain('Socket closed');
});

it('WS-010 should reject waitForEvent on page close', async ({ page, server }) => {
  server.sendOnWebSocketConnection('incoming');
  const [ws] = await Promise.all([
    page.waitForEvent('websocket').then(async ws => {
      await ws.waitForEvent('framereceived');
      return ws;
    }),
    page.evaluate(host => {
      (window as any).ws = new WebSocket('ws://' + host + '/ws');
    }, server.HOST)
  ]);
  const error = ws.waitForEvent('framesent').catch(e => e);
  await page.close();
  expect((await error).message).toContain(kTargetClosedErrorMessage);
});

it('WS-011 should not tear down the page when a WebSocket is opened inside a worker', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41742' },
}, async ({ page, server }) => {
  server.sendOnWebSocketConnection('incoming');
  await page.goto(server.EMPTY_PAGE);
  const received = await page.evaluate(host => {
    const code = `
      const ws = new WebSocket(${JSON.stringify('ws://' + host + '/ws')});
      ws.addEventListener('message', event => self.postMessage(event.data));
    `;
    const worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    return new Promise(resolve => worker.addEventListener('message', event => resolve(event.data)));
  }, server.HOST);
  expect(received).toBe('incoming');
  // Opening a `WebSocket` inside a worker must not tear down the page session.
  expect(await page.evaluate(() => 1 + 1)).toBe(2);
});

it('WS-012 should turn off when offline', async ({ page }) => {
  it.fixme();

  const webSocketServer = new WebSocketServer();
  const address = webSocketServer.address();
  const [socket, wsHandle] = await Promise.all([
    new Promise<WsSocket>(x => webSocketServer.once('connection', x)),
    page.evaluateHandle(async address => {
      const ws = new WebSocket(`ws://${address}/`);
      await new Promise(x => ws.onopen = x);
      return ws;
    }, typeof address === 'string' ? address : 'localhost:' + address.port),
  ]);
  const failurePromise = new Promise(x => socket.on('message', data => x(data)));
  const closePromise = wsHandle.evaluate(async ws => {
    if (ws.readyState !== WebSocket.CLOSED)
      await new Promise(x => ws.onclose = x);
    return 'successfully closed';
  });
  const result = Promise.race([
    failurePromise,
    closePromise
  ]);
  await page.context().setOffline(true);
  await wsHandle.evaluate(ws => ws.send('if this arrives it failed'));
  expect(await result).toBe('successfully closed');
  await new Promise(x => webSocketServer.close(x));
});

it('WS-013 should send extra HTTP headers on WebSocket handshake', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/28948' },
}, async ({ page, server, browserName, browserMajorVersion }) => {
  it.fixme(browserName === 'chromium' && browserMajorVersion < 151, 'Chromium before 151 does not send extra HTTP headers on WebSocket handshake');

  await page.setExtraHTTPHeaders({ foo: 'bar' });
  await page.goto(server.EMPTY_PAGE);
  const reqPromise = server.waitForWebSocketConnectionRequest();
  await page.evaluate(host => { new WebSocket(`ws://${host}/ws`); }, server.HOST);
  const req = await reqPromise;
  expect(req.headers['foo']).toBe('bar');
});

it('WS-014 should send extra HTTP headers on WebSocket handshake from a worker', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/28948' },
}, async ({ page, server, browserName, browserMajorVersion }) => {
  it.fixme(browserName === 'chromium' && browserMajorVersion < 151, 'Chromium before 151 does not send extra HTTP headers on WebSocket handshake');

  await page.setExtraHTTPHeaders({ foo: 'bar' });
  await page.goto(server.EMPTY_PAGE);
  const reqPromise = server.waitForWebSocketConnectionRequest();
  await page.evaluate(host => {
    const code = `new WebSocket(${JSON.stringify('ws://' + host + '/ws')});`;
    new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  }, server.HOST);
  const req = await reqPromise;
  expect(req.headers['foo']).toBe('bar');
});

it('WS-041 should navigate while an iframe opens WebSockets', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44005' },
}, async ({ page, server }) => {
  server.setRoute('/parent', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<iframe src="/child"></iframe>');
  });
  server.setRoute('/child', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<script>setInterval(() => new WebSocket('ws://' + location.host + '/ws'), 5)</script>`);
  });
  for (let i = 0; i < 20; ++i)
    await page.goto(server.PREFIX + '/parent');
  expect(page.frames()).toHaveLength(2);
  expect(await page.evaluate(() => 1 + 1)).toBe(2);
});

for (const workerType of ['dedicated', 'service'] as const) {
  const workerTest = it.extend<{ socketWorker: Worker }>({
    socketWorker: async ({ page, context, server }, use) => {
      await page.goto(server.EMPTY_PAGE);
      server.setRoute('/socket-worker.js', (req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/javascript' });
        res.end('');
      });
      const [worker] = await Promise.all([
        workerType === 'dedicated' ? page.waitForEvent('worker') : context.waitForEvent('serviceworker'),
        page.evaluate(async workerType => {
          if (workerType === 'dedicated')
            window['socketWorker'] = new Worker('/socket-worker.js');
          else
            await navigator.serviceWorker.register('/socket-worker.js');
        }, workerType),
      ]);
      await use(worker);
    },
  });

  workerTest.describe(`${workerType} worker WebSockets`, () => {
    workerTest.skip(({ browserName }) => workerType === 'service' && browserName !== 'chromium', 'Service workers are only supported in Chromium');
    workerTest.skip(({ isFrozenWebkit }) => isFrozenWebkit);

    workerTest('WS-042 should inspect text and binary frames and closure', {
      annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44746' },
    }, async ({ socketWorker, page, server }) => {
      server.onceWebSocketConnection(ws => ws.on('message', (data, isBinary) => ws.send(data, { binary: isBinary })));
      const pageSockets: WebSocket[] = [];
      page.on('websocket', ws => pageSockets.push(ws));
      const sent: (string | Buffer)[] = [];
      const received: (string | Buffer)[] = [];
      const closed = new Promise<WebSocket>(resolve => {
        socketWorker.once('websocket', ws => {
          ws.on('framesent', event => sent.push(event.payload));
          ws.on('framereceived', event => received.push(event.payload));
          ws.on('close', resolve);
        });
      });
      await socketWorker.evaluate(url => {
        const ws = new WebSocket(url);
        ws.onopen = () => {
          ws.send('text');
          ws.send(new Uint8Array([0, 1, 255]));
        };
        let messages = 0;
        ws.onmessage = () => {
          if (++messages === 2)
            ws.close();
        };
      }, `ws://${server.HOST}/ws`);
      const ws = await closed;
      expect(ws.url()).toBe(`ws://${server.HOST}/ws`);
      expect(ws.isClosed()).toBe(true);
      expect(sent).toEqual(['text', Buffer.from([0, 1, 255])]);
      expect(received).toEqual(sent);
      expect(pageSockets).toEqual(workerType === 'dedicated' ? [ws] : []);
    });

    workerTest('WS-043 should inspect connection errors', {
      annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44746' },
    }, async ({ socketWorker, server, browserName }) => {
      const error = new Promise<string>(resolve => {
        socketWorker.once('websocket', ws => ws.on('socketerror', resolve));
      });
      await socketWorker.evaluate(url => { new WebSocket(url); }, `ws://${server.HOST}/bogus-ws`);
      expect(await error).toContain(browserName === 'firefox' ? 'CLOSE_ABNORMAL' : ': 400');
    });

    workerTest('WS-044 should wait for frames and reject waits when the owner closes', {
      annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44746' },
    }, async ({ socketWorker, context, page, server }) => {
      server.sendOnWebSocketConnection('incoming');
      const socketPromise = socketWorker.waitForEvent('websocket').then(async ws => {
        expect((await ws.waitForEvent('framereceived')).payload).toBe('incoming');
        return ws;
      });
      await socketWorker.evaluate(url => { new WebSocket(url); }, `ws://${server.HOST}/ws`);
      const ws = await socketPromise;
      context.setDefaultTimeout(100);
      const timeout = await ws.waitForEvent('framesent').catch(e => e);
      expect(timeout.message).toContain('Timeout 100ms exceeded');
      const error = ws.waitForEvent('framesent', { timeout: 0 }).catch(e => e);
      if (workerType === 'dedicated')
        await page.evaluate(() => window['socketWorker'].terminate());
      else
        await context.close();
      expect((await error).message).toMatch(/Socket closed|Target page, context or browser has been closed/);
    });
  });
}

for (const action of ['terminate', 'navigation'] as const) {
  it(`WS-045 should close dedicated worker WebSocket on ${action}`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44746' },
  }, async ({ page, server, isFrozenWebkit }) => {
    it.skip(isFrozenWebkit);
    await page.goto(server.EMPTY_PAGE);
    const [worker] = await Promise.all([
      page.waitForEvent('worker'),
      page.evaluate(() => { window['socketWorker'] = new Worker(URL.createObjectURL(new Blob([''], { type: 'text/javascript' }))); }),
    ]);
    const pageSocketPromise = page.waitForEvent('websocket');
    const [webSocket] = await Promise.all([
      worker.waitForEvent('websocket'),
      server.waitForWebSocket(),
      worker.evaluate(url => { globalThis['socket'] = new WebSocket(url); }, `ws://${server.HOST}/ws`),
    ]);
    expect(await pageSocketPromise).toBe(webSocket);
    expect(webSocket.isClosed()).toBe(false);
    const closePromise = webSocket.waitForEvent('close');
    if (action === 'terminate')
      await page.evaluate(() => window['socketWorker'].terminate());
    else
      await page.goto(server.PREFIX + '/title.html');
    await closePromise;
    expect(webSocket.isClosed()).toBe(true);
  });
}
