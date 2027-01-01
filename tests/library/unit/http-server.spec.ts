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
import http from 'http';
import net from 'net';
import path from 'path';
import { test as it, expect } from '@playwright/test';
import { utils } from '../../../packages/playwright-core/lib/coreBundle';

it('HS-001 should not serve files through a symlink that leaves the folder', async ({}, testInfo) => {
  const folder = testInfo.outputPath('folder');
  const outside = testInfo.outputPath('outside');
  await fs.promises.mkdir(folder, { recursive: true });
  await fs.promises.mkdir(outside, { recursive: true });
  await fs.promises.writeFile(path.join(folder, 'index.html'), 'inside');
  await fs.promises.writeFile(path.join(outside, 'secret.txt'), 'secret');
  await fs.promises.symlink(outside, path.join(folder, 'escape'), 'junction');

  const server = utils.serveFolder(folder);
  await server.start();
  try {
    const prefix = server.urlPrefix('precise');
    expect(await (await fetch(prefix + '/index.html')).text()).toBe('inside');
    expect((await fetch(prefix + '/escape/secret.txt')).status).toBe(403);
    const filePath = path.join(folder, 'escape', 'secret.txt');
    expect((await fetch(prefix + '/trace/file?path=' + encodeURIComponent(filePath))).status).toBe(403);
  } finally {
    await server.stop();
  }
});

it('HS-002 should close upgrade requests to unknown paths', async ({}, testInfo) => {
  const server = new utils.HttpServer(testInfo.outputDir);
  server.createWebSocket(() => {
    throw new Error('Unexpected connection');
  });
  await server.start();
  try {
    const { hostname, port } = new URL(server.urlPrefix('precise'));
    const socket = net.connect(+port, hostname.replace(/^\[|\]$/g, ''));
    socket.on('error', () => {});
    const closed = new Promise(f => socket.on('close', f));
    socket.write(`GET /unknown HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
    await closed;
  } finally {
    await server.stop();
  }
});

async function statusFor(port: number, headers: http.OutgoingHttpHeaders, options: { path?: string, method?: string } = {}): Promise<number> {
  return await new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: options.path ?? '/index.html', method: options.method, headers, setHost: false }, response => {
      response.resume();
      resolve(response.statusCode!);
    });
    request.on('upgrade', (response, socket) => {
      socket.destroy();
      resolve(response.statusCode!);
    });
    request.on('error', reject);
    request.end();
  });
}

async function startFolderServer(folder: string, options: { host: string, allowedHosts?: string[] }) {
  await fs.promises.mkdir(folder, { recursive: true });
  await fs.promises.writeFile(path.join(folder, 'index.html'), 'inside');
  const server = utils.serveFolder(folder);
  await server.start(options);
  return server;
}

for (const host of ['127.0.0.1', '0.0.0.0']) {
  it(`HS-003 should refuse unknown host names on ${host}`, async ({}, testInfo) => {
    const server = await startFolderServer(testInfo.outputPath('folder'), { host });
    try {
      const port = server.port();
      for (const allowed of [`localhost:${port}`, `LOCALHOST:${port}`, 'localhost', `127.0.0.1:${port}`, `192.168.1.10:${port}`, `[::1]:${port}`, '[fe80::1]'])
        expect(await statusFor(port, { host: allowed }), allowed).toBe(200);
      for (const refused of [`evil.com:${port}`, 'evil.com', `localhost.evil.com:${port}`, `127.0.0.1.evil.com:${port}`, `devbox:${port}`])
        expect(await statusFor(port, { host: refused }), refused).toBe(403);
    } finally {
      await server.stop();
    }
  });
}

it('HS-004 should add allowed hosts to the default ones', async ({}, testInfo) => {
  const server = await startFolderServer(testInfo.outputPath('folder'), { host: '127.0.0.1', allowedHosts: ['DevBox', 'proxy.example.com:3000'] });
  try {
    const port = server.port();
    for (const allowed of [`localhost:${port}`, 'devbox', `devbox:${port}`, 'devbox:8080', 'proxy.example.com:3000'])
      expect(await statusFor(port, { host: allowed }), allowed).toBe(200);
    for (const refused of ['evil.com', 'proxy.example.com', 'proxy.example.com:3001', 'evil.devbox'])
      expect(await statusFor(port, { host: refused }), refused).toBe(403);
  } finally {
    await server.stop();
  }
});

it('HS-005 should refuse requests that can change state from pages of other origins', async ({}, testInfo) => {
  const server = await startFolderServer(testInfo.outputPath('folder'), { host: '127.0.0.1', allowedHosts: ['*'] });
  try {
    const port = server.port();
    const host = `localhost:${port}`;
    expect(await statusFor(port, { host, origin: `http://localhost:${port}` }, { method: 'POST' })).toBe(200);
    expect(await statusFor(port, { host, 'origin': 'https://proxy.example.com', 'x-forwarded-host': 'proxy.example.com' }, { method: 'POST' })).toBe(200);
    for (const origin of ['http://evil.com', `http://localhost:${port + 1}`, `http://127.0.0.1:${port}`, 'null', '', 'chrome-extension://abcdefgh']) {
      expect(await statusFor(port, { host, origin }, { method: 'POST' }), origin).toBe(403);
      expect(await statusFor(port, { host, origin }, { method: 'OPTIONS' }), origin).toBe(403);
    }
  } finally {
    await server.stop();
  }
});

it('HS-006 should name the refused host and the option to allow it', async ({}, testInfo) => {
  const server = new utils.HttpServer(testInfo.outputDir);
  await server.start({ host: '127.0.0.1', allowedHostsOption: '--allowed-hosts' });
  try {
    const text = await new Promise<string>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: server.port(), headers: { host: 'devbox:8080' } }, response => {
        expect(response.headers['content-type']).toContain('text/plain');
        let text = '';
        response.on('data', chunk => text += chunk);
        response.on('end', () => resolve(text));
      }).on('error', reject);
    });
    expect(text).toBe('Host "devbox:8080" is not allowed. To allow it, add "devbox" to --allowed-hosts.');
  } finally {
    await server.stop();
  }
});

it('HS-007 should serve own scripts behind a proxy that changes Host', async ({}, testInfo) => {
  const server = await startFolderServer(testInfo.outputPath('folder'), { host: '127.0.0.1' });
  try {
    // Chromium and WebKit send Origin for <script type="module" crossorigin> of the same origin.
    const response = await fetch(server.urlPrefix('precise') + '/index.html', { headers: { origin: 'https://proxy.example.com' } });
    expect(response.status).toBe(200);
    // Pages of other origins cannot read the response.
    expect(response.headers.get('access-control-allow-origin')).toBe(null);
  } finally {
    await server.stop();
  }
});

it('HS-008 should refuse WebSockets from pages of other origins', async ({}, testInfo) => {
  const server = new utils.HttpServer(testInfo.outputDir);
  server.createWebSocket(() => ({ onconnect: () => {}, dispatch: async () => {}, onclose: () => {} }));
  await server.start({ host: '127.0.0.1' });
  try {
    const port = server.port();
    const path = '/ws';
    const host = `localhost:${port}`;
    const headers = { host, 'connection': 'Upgrade', 'upgrade': 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' };
    expect(await statusFor(port, headers, { path })).toBe(101);
    expect(await statusFor(port, { ...headers, origin: `http://${host}` }, { path })).toBe(101);
    for (const origin of ['http://evil.com', `http://localhost:${port + 1}`, `http://127.0.0.1:${port}`, 'null', ''])
      expect(await statusFor(port, { ...headers, origin }, { path }), origin).toBe(403);
  } finally {
    await server.stop();
  }
});

it('HS-009 should refuse page loads from pages of other origins when asked to', async ({}, testInfo) => {
  for (const refuseCrossOriginRequests of [true, false]) {
    const server = new utils.HttpServer(testInfo.outputDir);
    server.redirectRoot('/index.html');
    server.routePath('/index.html', (request, response) => {
      response.end('inside');
      return true;
    });
    await server.start({ host: '127.0.0.1', refuseCrossOriginRequests });
    try {
      const port = server.port();
      const host = `127.0.0.1:${port}`;
      for (const [path, status] of [['/', 302], ['/index.html', 200]] as const) {
        expect(await statusFor(port, { host }, { path }), path).toBe(status);
        for (const allowed of ['none', 'same-origin'])
          expect(await statusFor(port, { host, 'sec-fetch-site': allowed }, { path }), `${path} ${allowed}`).toBe(status);
        for (const refused of ['same-site', 'cross-site', 'unknown'])
          expect(await statusFor(port, { host, 'sec-fetch-site': refused }, { path }), `${path} ${refused}`).toBe(refuseCrossOriginRequests ? 403 : status);
      }
    } finally {
      await server.stop();
    }
  }
});
