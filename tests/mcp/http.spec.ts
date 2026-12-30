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
import path from 'path';

import { ChildProcess, spawn } from 'child_process';
import { chromium } from 'playwright';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { test as baseTest, expect, mcpServerPath, formatLog } from './fixtures';
import { inheritAndCleanEnv } from '../config/utils';

import type { Config } from '../../packages/playwright-core/src/tools/mcp/config.d';
import { ListRootsRequestSchema, PingRequestSchema } from 'playwright-core/lib/utilsBundle';

const test = baseTest.extend<{ serverEndpoint: (options?: { args?: string[], noPort?: boolean, env?: Record<string, string> }) => Promise<{ url: URL, stderr: () => string }> }>({
  serverEndpoint: async ({ mcpHeadless }, use, testInfo) => {
    let cp: ChildProcess | undefined;
    const userDataDir = testInfo.outputPath('user-data-dir');
    await use(async (options?: { args?: string[], noPort?: boolean, env?: Record<string, string> }) => {
      if (cp)
        throw new Error('Process already running');

      cp = spawn('node', [
        ...mcpServerPath,
        ...(options?.noPort ? [] : ['--port=0']),
        ...(!options?.args?.includes('--isolated') ? ['--user-data-dir=' + userDataDir] : []),
        ...(mcpHeadless ? ['--headless'] : []),
        ...(options?.args || []),
      ], {
        stdio: 'pipe',
        env: inheritAndCleanEnv({
          DEBUG: 'pw:mcp:test',
          DEBUG_COLORS: '0',
          DEBUG_HIDE_DATE: '1',
          ...options?.env,
        }),
        cwd: testInfo.outputPath(),
      });
      let stderr = '';
      const url = await new Promise<string>(resolve => cp!.stderr?.on('data', data => {
        stderr += data.toString();
        const match = stderr.match(/Listening on (http:\/\/.*)/);
        if (match)
          resolve(match[1]);
      }));

      return { url: new URL(url), stderr: () => stderr };
    });
    cp?.kill('SIGTERM');
  },
});

test('http transport', async ({ serverEndpoint }) => {
  const { url } = await serverEndpoint();
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(transport);
  await client.ping();
});

test('http transport (config)', async ({ serverEndpoint }) => {
  const config: Config = {
    server: {
      port: 0,
    }
  };
  const configFile = test.info().outputPath('config.json');
  await fs.promises.writeFile(configFile, JSON.stringify(config, null, 2));

  const { url } = await serverEndpoint({ noPort: true, args: ['--config=' + configFile] });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(transport);
  await client.ping();
});

test('http transport browser lifecycle (isolated)', async ({ serverEndpoint, server }) => {
  const { url, stderr } = await serverEndpoint({ args: ['--isolated'] });

  const transport1 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client1 = new Client({ name: 'test', version: '1.0.0' });
  await client1.connect(transport1);
  await client1.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });
  /**
   * src/client/streamableHttp.ts
   * Clients that no longer need a particular session
   * (e.g., because the user is leaving the client application) SHOULD send an
   * HTTP DELETE to the MCP endpoint with the Mcp-Session-Id header to explicitly
   * terminate the session.
   */
  await transport1.terminateSession();
  await client1.close();

  const transport2 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client2 = new Client({ name: 'test', version: '1.0.0' });
  await client2.connect(transport2);
  await client2.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });
  await transport2.terminateSession();
  await client2.close();

  await expect.poll(() => formatLog(stderr())).toEqual({
    'create http session': 2,
    'delete http session': 2,
    'create browser (isolated)': 2,
    'create context': 2,
    'close context': 2,
    'close browser': 2,
  });
});

test('http transport browser sigint', async ({ serverEndpoint, server }) => {
  const { url, stderr } = await serverEndpoint({ args: ['--isolated'] });

  const transport = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(transport);
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  await fetch(new URL('/killkillkill', url).href).catch(() => {});

  await expect.poll(() => formatLog(stderr())).toEqual({
    'create browser (isolated)': 1,
    'create context': 1,
    'create http session': 1,
    'gracefully closing 1': 1,
    'close context': 1,
    'close browser': 1,
  });
});

test('http transport browser lifecycle (isolated, multiclient)', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41539' } }, async ({ serverEndpoint, server }) => {
  const { url, stderr } = await serverEndpoint({ args: ['--isolated'] });

  const transport1 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client1 = new Client({ name: 'test', version: '1.0.0' });
  await client1.connect(transport1);
  await client1.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  const transport2 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client2 = new Client({ name: 'test', version: '1.0.0' });
  await client2.connect(transport2);
  await client2.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });
  await transport1.terminateSession();
  await client1.close();

  const transport3 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client3 = new Client({ name: 'test', version: '1.0.0' });
  await client3.connect(transport3);
  await client3.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  await transport2.terminateSession();
  await client2.close();
  await transport3.terminateSession();
  await client3.close();

  await expect.poll(() => formatLog(stderr())).toEqual({
    'create http session': 3,
    'delete http session': 3,
    'create context': 3,
    'create browser (isolated)': 1,
    'close context': 3,
    'close browser': 1,
  });
});

test('http transport browser lifecycle (isolated, concurrent clients)', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1607' },
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44720' },
  ],
}, async ({ serverEndpoint, server, mcpBrowser }, testInfo) => {
  const { url, stderr } = await serverEndpoint({ args: ['--isolated', `--browser=${mcpBrowser}`] });

  const clients = await Promise.all([1, 2, 3].map(async () => {
    const transport = new StreamableHTTPClientTransport(new URL('/mcp', url));
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(transport);
    return { transport, client };
  }));

  for (let i = 0; i < clients.length; ++i)
    server.setContent(`/client-${i}`, `<button>Client ${i}</button>`, 'text/html');
  const responses = await Promise.all(clients.map(({ client }, i) => client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${server.PREFIX}/client-${i}` },
  })));

  const directories: string[] = [];
  for (let i = 0; i < clients.length; ++i) {
    const text = responses[i].content[0].text as string;
    const snapshot = text.match(/\[Snapshot\]\(([^)]+)\)/)![1];
    const snapshotFile = testInfo.outputPath(snapshot);
    directories.push(path.dirname(snapshotFile));
    expect(await fs.promises.readFile(snapshotFile, 'utf8')).toContain(`Client ${i}`);
    expect(path.dirname(path.dirname(snapshotFile))).toBe(testInfo.outputPath('.playwright-mcp'));
    expect(path.basename(path.dirname(snapshotFile))).toMatch(/^[0-9a-f]{6}$/);
  }
  expect(new Set(directories).size).toBe(clients.length);

  for (const { transport, client } of clients) {
    await transport.terminateSession();
    await client.close();
  }

  await expect.poll(() => formatLog(stderr())).toEqual({
    'create http session': 3,
    'delete http session': 3,
    'create context': 3,
    'create browser (isolated)': 1,
    'close context': 3,
    'close browser': 1,
  });
});

for (const isolate of [false, true]) {
  for (const { tool, filename, title } of [
    { tool: 'browser_snapshot', filename: 'reports/same.yml', title: 'Snapshot' },
    { tool: 'browser_take_screenshot', filename: 'reports/same.png', title: 'Screenshot of viewport' },
  ]) {
    test(`http transport named outputs (${tool}, isolate=${isolate})`, {
      annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44954' },
    }, async ({ serverEndpoint, server, mcpBrowser }, testInfo) => {
      const { url } = await serverEndpoint({
        args: ['--isolated', `--browser=${mcpBrowser}`],
        env: { PLAYWRIGHT_MCP_ISOLATE_NAMED_OUTPUTS: String(isolate) },
      });
      const clients = await Promise.all(['Alpha', 'Beta'].map(name => connectClient(url, name)));
      const files: string[] = [];
      const contents: Buffer[] = [];
      for (let i = 0; i < clients.length; ++i) {
        server.setContent(`/client-${i}`, `<button>${i ? 'Beta' : 'Alpha'}</button>`, 'text/html');
        expect(await clients[i].client.callTool({
          name: 'browser_navigate',
          arguments: { url: `${server.PREFIX}/client-${i}` },
        })).toHaveResponse({ snapshot: expect.stringContaining(i ? 'Beta' : 'Alpha') });
        const response = await clients[i].client.callTool({
          name: tool,
          arguments: { filename: tool === 'browser_snapshot' ? filename : testInfo.outputPath(filename) },
        });
        expect(response.isError).toBeFalsy();
        const text = response.content[0].text as string;
        const link = text.match(/\]\(([^)]+)\)/)![1];
        expect(text).toContain(`[${title}](${link})`);
        const file = testInfo.outputPath(link);
        expect(path.basename(file)).toBe(path.basename(filename));
        if (isolate) {
          expect(path.dirname(path.dirname(file))).toBe(testInfo.outputPath('reports'));
          expect(path.basename(path.dirname(file))).toMatch(/^[0-9a-f]{6}$/);
        } else {
          expect(file).toBe(testInfo.outputPath(filename));
        }
        files.push(file);
        contents.push(await fs.promises.readFile(file));
      }
      expect(new Set(files).size).toBe(isolate ? 2 : 1);
      expect(contents[0].equals(contents[1])).toBe(false);
      for (let i = 0; i < files.length; ++i)
        expect(await fs.promises.readFile(files[i])).toEqual(contents[isolate ? i : 1]);
      for (const client of clients)
        await client.close();
    });
  }
}

for (const named of [true, false]) {
  test(`http transport named output isolation links recorded video (named=${named})`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44954' },
  }, async ({ serverEndpoint, server, mcpBrowser }, testInfo) => {
    const { url } = await serverEndpoint({
      args: ['--isolated', `--browser=${mcpBrowser}`, '--isolate-named-outputs', '--caps=devtools', '--output-max-size=1'],
    });
    const { client, close } = await connectClient(url, 'test');
    expect(await client.callTool({
      name: 'browser_navigate',
      arguments: { url: server.HELLO_WORLD },
    })).toHaveResponse({ snapshot: expect.stringContaining('Hello, world!') });
    expect(await client.callTool({
      name: 'browser_start_video',
      arguments: named ? { filename: 'reports/video.webm' } : {},
    })).toHaveResponse({ result: 'Video recording started.' });
    await client.callTool({
      name: 'browser_evaluate',
      arguments: { function: `async () => {
        for (let i = 0; i < 10; ++i) {
          document.body.style.background = i % 2 ? 'red' : 'blue';
          await new Promise(f => requestAnimationFrame(f));
        }
      }` },
    });
    const response = await client.callTool({ name: 'browser_stop_video' });
    expect(response.isError).toBeFalsy();
    const text = response.content[0].text as string;
    const link = text.match(/\[Video\]\(([^)]+)\)/)![1];
    const file = testInfo.outputPath(link);
    expect((await fs.promises.stat(file)).size).toBeGreaterThan(0);
    expect(path.basename(path.dirname(file))).toMatch(/^[0-9a-f]{6}$/);
    expect(path.dirname(path.dirname(file))).toBe(testInfo.outputPath(named ? 'reports' : '.playwright-mcp'));
    await close();
  });
}

test('http transport named output isolation keeps file access checks', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44954' },
}, async ({ serverEndpoint, server, mcpBrowser }, testInfo) => {
  const { url } = await serverEndpoint({
    args: ['--isolated', `--browser=${mcpBrowser}`, '--isolate-named-outputs'],
  });
  const { client, close } = await connectClient(url, 'test');
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });
  const filename = path.join(path.dirname(testInfo.outputPath()), 'outside', 'snapshot.yml');
  expect(await client.callTool({
    name: 'browser_snapshot',
    arguments: { filename },
  })).toHaveResponse({
    isError: true,
    error: expect.stringContaining('File access denied:'),
  });
  expect(fs.existsSync(path.dirname(filename))).toBe(false);
  await close();
});

test('http transport should link trace files that exist', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44720' } }, async ({ serverEndpoint, server, mcpBrowser }, testInfo) => {
  const { url } = await serverEndpoint({ args: ['--isolated', `--browser=${mcpBrowser}`, '--caps=tracing'] });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(transport);

  await client.callTool({ name: 'browser_start_tracing' });
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });
  const response = await client.callTool({ name: 'browser_stop_tracing' });

  const text = response.content[0].text as string;
  const trace = text.match(/\[Trace\]\(([^)]+)\)/)![1];
  expect(fs.existsSync(testInfo.outputPath(trace))).toBe(true);

  await transport.terminateSession();
  await client.close();
});

test('http transport isolated multiclient relaunches a crashed shared browser', async ({ serverEndpoint, server }, testInfo) => {
  // The CDP port lets the test kill the browser from the outside.
  const port = 9400 + testInfo.workerIndex;
  const configFile = testInfo.outputPath('config.json');
  await fs.promises.writeFile(configFile, JSON.stringify({
    browser: { launchOptions: { args: [`--remote-debugging-port=${port}`] } },
  }));
  const { url, stderr } = await serverEndpoint({
    args: ['--isolated', `--config=${configFile}`],
    env: { DEBUG: 'pw:mcp:test,pw:mcp:backend' },
  });

  const transport1 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client1 = new Client({ name: 'test', version: '1.0.0' });
  await client1.connect(transport1);
  await client1.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  const transport2 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client2 = new Client({ name: 'test', version: '1.0.0' });
  await client2.connect(transport2);
  await client2.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  // Kill the shared browser, as if it crashed, and wait for both backends
  // to observe the disconnect.
  const cdpBrowser = await chromium.connectOverCDP(`http://localhost:${port}`);
  const session = await cdpBrowser.newBrowserCDPSession();
  await session.send('Browser.close').catch(() => {});
  await expect.poll(() => stderr().match(/browser disconnected/g)?.length).toBe(2);

  // Each client transparently migrates to a fresh shared browser on its
  // next tool call.
  for (const client of [client1, client2]) {
    expect(await client.callTool({
      name: 'browser_navigate',
      arguments: { url: server.HELLO_WORLD },
    })).toHaveResponse({
      snapshot: expect.stringContaining(`Hello, world!`),
    });
  }

  await transport1.terminateSession();
  await client1.close();
  await transport2.terminateSession();
  await client2.close();

  await expect.poll(() => formatLog(stderr())).toEqual(({
    'create http session': 2,
    'delete http session': 2,
    'create browser (isolated)': 2,
    'create context': 4,
    'close browser': 2,
    'close context': 4,
  }));
});

test('http transport isolated closes the browser despite an earlier failed backend creation', async ({ serverEndpoint, server }, testInfo) => {
  // A failed backend creation must not leak the client count, otherwise the
  // browser is never closed once the last client disconnects.
  const storageStatePath = testInfo.outputPath('storage-state.json');
  const { url, stderr } = await serverEndpoint({ args: ['--isolated', `--storage-state=${storageStatePath}`] });

  const transport = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(transport);

  // The browser launches, but context creation fails on the missing file.
  expect((await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  })).isError).toBe(true);

  await fs.promises.writeFile(storageStatePath, JSON.stringify({ origins: [] }));
  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  })).toHaveResponse({
    snapshot: expect.stringContaining(`Hello, world!`),
  });

  await transport.terminateSession();
  await client.close();

  await expect.poll(() => formatLog(stderr())).toEqual({
    'create http session': 1,
    'delete http session': 1,
    'create browser (isolated)': 2,
    'create context': 1,
    'close context': 1,
    'close browser': 2,
  });
});

test('http transport browser lifecycle (persistent)', async ({ serverEndpoint, server }) => {
  const { url, stderr } = await serverEndpoint();

  const transport1 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client1 = new Client({ name: 'test', version: '1.0.0' });
  await client1.connect(transport1);
  await client1.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });
  await transport1.terminateSession();
  await client1.close();

  const transport2 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client2 = new Client({ name: 'test', version: '1.0.0' });
  await client2.connect(transport2);
  await client2.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });
  await transport2.terminateSession();
  await client2.close();

  await expect.poll(() => formatLog(stderr())).toEqual({
    'create http session': 2,
    'delete http session': 2,
    'create context': 2,
    'close browser': 2,
    'create browser (persistent)': 2,
  });
});

test('http transport browser lifecycle (persistent, multiclient)', async ({ serverEndpoint, server }) => {
  const { url } = await serverEndpoint();

  const transport1 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client1 = new Client({ name: 'test', version: '1.0.0' });
  await client1.connect(transport1);
  await client1.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  const transport2 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client2 = new Client({ name: 'test', version: '1.0.0' });
  await client2.connect(transport2);
  const response = await client2.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });
  expect(response.isError).toBe(true);
  expect(response.content?.[0].text).toContain('use --isolated to run multiple instances of the same browser');

  await client1.close();
  await client2.close();
});

test('http transport shared context', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44279' } }, async ({ serverEndpoint, server }) => {
  const { url, stderr } = await serverEndpoint({ args: ['--shared-browser-context'] });

  // Create first client and navigate
  const transport1 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client1 = new Client({ name: 'test1', version: '1.0.0' });
  await client1.connect(transport1);
  await client1.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });
  expect(await client1.callTool({
    name: 'browser_tabs',
    arguments: { action: 'new', url: server.EMPTY_PAGE },
  })).toHaveResponse({
    result: expect.stringContaining(`- 1: (current) [](${server.EMPTY_PAGE})`),
  });

  // Create second client - should reuse the same browser context
  const transport2 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client2 = new Client({ name: 'test2', version: '1.0.0' });
  await client2.connect(transport2);

  expect(await client2.callTool({
    name: 'browser_tabs',
    arguments: { action: 'select', index: 1 },
  })).toHaveResponse({
    result: expect.stringContaining(`- 1: (current) [](${server.EMPTY_PAGE})`),
  });

  // Get tabs from second client - should see the tab created by first client
  const tabsResult = await client2.callTool({
    name: 'browser_tabs',
    arguments: { action: 'list' },
  });

  // Should have at least one tab (the one created by client1)
  expect(tabsResult.content[0]?.text).toContain('Title');

  await transport1.terminateSession();
  await client1.close();

  // Second client should still work since context is shared
  await client2.callTool({
    name: 'browser_snapshot',
    arguments: {},
  });

  await transport2.terminateSession();
  await client2.close();

  await expect.poll(() => formatLog(stderr())).toEqual({
    'create browser (persistent)': 1,
    'create http session': 2,
    'delete http session': 2,
    'create context': 2,
    'close browser': 1,
  });
});

for (const { name, args, result } of [
  { name: 'browser_wait_for', args: { text: 'Hello, world!' }, result: 'Waited for Hello, world!' },
  { name: 'browser_video_chapter', args: { title: 'Intro', duration: 1 }, result: "Chapter 'Intro' added." },
  { name: 'browser_video_show_actions', args: {}, result: 'Action annotations enabled.' },
  { name: 'browser_video_hide_actions', args: {}, result: 'Action annotations disabled.' },
]) {
  test(`http transport shared context initializes tabs for ${name}`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44869' },
  }, async ({ serverEndpoint, server, mcpBrowser }) => {
    const { url } = await serverEndpoint({ args: ['--shared-browser-context', '--caps=devtools', `--browser=${mcpBrowser}`] });
    const client1 = await connectClient(url, 'test1');
    expect(await client1.client.callTool({
      name: 'browser_navigate',
      arguments: { url: server.HELLO_WORLD },
    })).toHaveResponse({
      snapshot: expect.stringContaining('Hello, world!'),
    });

    const client2 = await connectClient(url, 'test2');
    expect(await client2.client.callTool({
      name,
      arguments: args,
    })).toHaveResponse({ result });

    await client1.close();
    await client2.close();
  });
}

test('http transport shared context refuses browser_close', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42363' } }, async ({ serverEndpoint, server }) => {
  const { url, stderr } = await serverEndpoint({ args: ['--shared-browser-context'] });

  const transport1 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client1 = new Client({ name: 'test1', version: '1.0.0' });
  await client1.connect(transport1);
  await client1.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  const transport2 = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client2 = new Client({ name: 'test2', version: '1.0.0' });
  await client2.connect(transport2);
  await client2.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  // The context is shared with the second client, so closing it is refused.
  expect(await client1.callTool({
    name: 'browser_close',
    arguments: {},
  })).toHaveResponse({
    error: 'Error: The browser context is shared between clients and cannot be closed.',
    isError: true,
  });

  // The first client keeps working.
  expect(await client1.callTool({
    name: 'browser_tabs',
    arguments: { action: 'new', url: server.HELLO_WORLD },
  })).toHaveResponse({
    snapshot: expect.stringContaining(`Hello, world!`),
  });

  // The second client is unaffected.
  expect(await client2.callTool({
    name: 'browser_snapshot',
    arguments: {},
  })).toHaveResponse({
    inlineSnapshot: expect.stringContaining(`Hello, world!`),
  });

  await transport1.terminateSession();
  await client1.close();
  await transport2.terminateSession();
  await client2.close();

  await expect.poll(() => formatLog(stderr())).toEqual({
    'create browser (persistent)': 1,
    'create http session': 2,
    'delete http session': 2,
    'create context': 2,
    'close browser': 1,
  });
});

test('http transport shared context removes the routes of a disconnected client', async ({ serverEndpoint, server }) => {
  server.setContent('/page', '<body>Real page</body>', 'text/html');
  const { url } = await serverEndpoint({ args: ['--shared-browser-context', '--caps=network'] });

  const client1 = await connectClient(url, 'test1');
  await client1.client.callTool({
    name: 'browser_route',
    arguments: { pattern: '**/page', body: '<body>Mocked page</body>', contentType: 'text/html' },
  });
  expect(await client1.client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX + '/page' },
  })).toHaveResponse({
    snapshot: expect.stringContaining('Mocked page'),
  });

  const client2 = await connectClient(url, 'test2');
  await client2.client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.EMPTY_PAGE },
  });
  await client1.close();

  expect(await client2.client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX + '/page' },
  })).toHaveResponse({
    snapshot: expect.stringContaining('Real page'),
  });
  await client2.close();
});

async function connectClient(url: URL, name: string) {
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(transport);
  const close = async () => {
    await transport.terminateSession();
    await client.close();
  };
  return { client, close };
}

async function keepBusy(client: Client, ms: number) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    await client.callTool({ name: 'browser_snapshot', arguments: {} });
    await new Promise(f => setTimeout(f, 100));
  }
}

test('http transport shared context: one idle timer across clients', async ({ serverEndpoint, server }) => {
  const { url, stderr } = await serverEndpoint({ args: ['--shared-browser-context', '--idle-timeout=1500'] });
  const client1 = await connectClient(url, 'test1');
  await client1.client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  const client2 = await connectClient(url, 'test2');
  await keepBusy(client2.client, 3000);
  expect(formatLog(stderr())).toEqual({
    'create browser (persistent)': 1,
    'create http session': 2,
    'create context': 2,
  });
  const response = await client1.client.callTool({
    name: 'browser_snapshot',
    arguments: {},
  });
  expect(response).toHaveResponse({
    inlineSnapshot: expect.stringContaining(`Hello, world!`),
  });

  await expect.poll(() => formatLog(stderr())).toEqual({
    'create browser (persistent)': 1,
    'create http session': 2,
    'create context': 2,
    'close browser': 1,
  });

  for (const { client } of [client1, client2]) {
    expect(await client.callTool({
      name: 'browser_navigate',
      arguments: { url: server.HELLO_WORLD },
    })).toHaveResponse({
      snapshot: expect.stringContaining(`Hello, world!`),
    });
  }
  expect(formatLog(stderr())).toEqual({
    'create browser (persistent)': 2,
    'create http session': 2,
    'create context': 4,
    'close browser': 1,
  });

  await client1.close();
  await client2.close();
  await expect.poll(() => formatLog(stderr())).toEqual({
    'create browser (persistent)': 2,
    'create http session': 2,
    'delete http session': 2,
    'create context': 4,
    'close browser': 2,
  });
});

test('http transport isolated: one idle timer per client', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1795' } }, async ({ serverEndpoint, server }) => {
  const { url, stderr } = await serverEndpoint({ args: ['--isolated', '--idle-timeout=1500'] });
  const client1 = await connectClient(url, 'test1');
  await client1.client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  // The idle client loses its context while the other client keeps the browser busy.
  const client2 = await connectClient(url, 'test2');
  await keepBusy(client2.client, 3000);
  expect(formatLog(stderr())).toEqual({
    'create browser (isolated)': 1,
    'create http session': 2,
    'create context': 2,
    'close context': 1,
  });

  expect(await client1.client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  })).toHaveResponse({
    snapshot: expect.stringContaining(`Hello, world!`),
  });

  await client1.close();
  await client2.close();
  await expect.poll(() => formatLog(stderr())).toEqual({
    'create browser (isolated)': 1,
    'create http session': 2,
    'delete http session': 2,
    'create context': 3,
    'close context': 3,
    'close browser': 1,
  });
});

test('http transport isolated clients share one connection to the remote endpoint', async ({ serverEndpoint, server, wsEndpoint, mcpBrowser }) => {
  test.skip(mcpBrowser !== 'chromium', 'Run only on the chromium project; the remote server connection is browser-agnostic.');
  const { url, stderr } = await serverEndpoint({ args: ['--isolated', `--endpoint=${wsEndpoint}`] });

  const client1 = await connectClient(url, 'test1');
  const client2 = await connectClient(url, 'test2');
  for (const { client } of [client1, client2]) {
    expect(await client.callTool({
      name: 'browser_navigate',
      arguments: { url: server.HELLO_WORLD },
    })).toHaveResponse({
      snapshot: expect.stringContaining(`Hello, world!`),
    });
  }

  await client1.close();
  await client2.close();
  await expect.poll(() => formatLog(stderr())).toEqual({
    'create browser (remote)': 1,
    'create http session': 2,
    'delete http session': 2,
    'create context': 2,
    'close context': 2,
    'close browser': 1,
  });
});

test('http transport (default)', async ({ serverEndpoint }) => {
  const { url } = await serverEndpoint();
  const transport = new StreamableHTTPClientTransport(url);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(transport);
  await client.ping();
  expect(transport.sessionId, 'has session support').toBeDefined();
});

test('client should receive list roots request', async ({ serverEndpoint, server }) => {
  const { url } = await serverEndpoint();
  const transport = new StreamableHTTPClientTransport(url);
  const client = new Client({ name: 'test', version: '1.0.0' }, { capabilities: { roots: {} } });
  const requests = [];
  client.setRequestHandler(ListRootsRequestSchema, async request => {
    requests.push(request);
    return {
      roots: [
        {
          name: 'test',
          uri: 'file://tmp/',
        }
      ],
    };
  });
  await client.connect(transport);
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });
  await expect.poll(() => requests).toEqual([{ method: 'roots/list' }]);
});

test('should close session when heartbeat ping is not answered', async ({ serverEndpoint, server }) => {
  const { url, stderr } = await serverEndpoint({ env: { PLAYWRIGHT_MCP_PING_TIMEOUT_MS: '500' } });

  const transport = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client = new Client({ name: 'test', version: '1.0.0' });
  // Never answer server-initiated pings, simulating an unresponsive client/proxy.
  client.setRequestHandler(PingRequestSchema, () => new Promise(() => {}));
  await client.connect(transport);

  // The first tool call initializes the backend and starts the heartbeat. The session
  // may be reaped mid-call, so don't depend on the call resolving.
  void client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  }).catch(() => {});

  await expect.poll(() => formatLog(stderr())['delete http session']).toBe(1);
});

test('should not reap session of a client without the event stream', async ({ serverEndpoint, server }) => {
  const { url, stderr } = await serverEndpoint({ env: { PLAYWRIGHT_MCP_PING_TIMEOUT_MS: '500' } });

  // A POST-only client that never opens the GET event stream (optional per spec),
  // so server-initiated pings cannot be delivered to it.
  // https://github.com/microsoft/playwright-mcp/issues/1710
  const endpoint = new URL('/mcp', url);
  let lastId = 0;
  const post = async (body: object, sessionId?: string) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'accept': 'application/json, text/event-stream',
        ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, sessionId: response.headers.get('mcp-session-id'), text: await response.text() };
  };

  const init = await post({ jsonrpc: '2.0', id: ++lastId, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'post-only', version: '1.0.0' } } });
  expect(init.status).toBe(200);
  const sessionId = init.sessionId!;
  await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, sessionId);

  const navigate = await post({ jsonrpc: '2.0', id: ++lastId, method: 'tools/call', params: { name: 'browser_navigate', arguments: { url: server.HELLO_WORLD } } }, sessionId);
  expect(navigate.status).toBe(200);

  // Wait long past the ping timeout, the heartbeat must not kick in.
  await new Promise(f => setTimeout(f, 1000));

  const snapshot = await post({ jsonrpc: '2.0', id: ++lastId, method: 'tools/call', params: { name: 'browser_snapshot', arguments: {} } }, sessionId);
  expect(snapshot.status).toBe(200);
  expect(snapshot.text).toContain('Hello, world!');
  expect(formatLog(stderr())['delete http session']).toBeUndefined();
});

test('should not run heartbeat when timeout is non-positive', async ({ serverEndpoint, server }) => {
  const { url, stderr } = await serverEndpoint({ env: { PLAYWRIGHT_MCP_PING_TIMEOUT_MS: '0' } });

  const transport = new StreamableHTTPClientTransport(new URL('/mcp', url));
  const client = new Client({ name: 'test', version: '1.0.0' });
  // Never answer server-initiated pings; with the heartbeat disabled this must not reap the session.
  client.setRequestHandler(PingRequestSchema, () => new Promise(() => {}));
  await client.connect(transport);
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  // Give a disabled heartbeat ample time to (not) fire.
  await new Promise(f => setTimeout(f, 1000));

  // The session is still alive and usable.
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });
  expect(formatLog(stderr())['delete http session']).toBeUndefined();

  await transport.terminateSession();
  await client.close();
});

async function requestWithHost(url: URL, host: string | undefined): Promise<{ status: number, text: string }> {
  return await requestWithHeaders(url, host ? { host } : {});
}

async function requestWithHeaders(url: URL, headers: http.OutgoingHttpHeaders, method = 'GET'): Promise<{ status: number, text: string }> {
  return await new Promise((resolve, reject) => {
    const req = http.request(url, { method, setHost: false, headers }, res => {
      let text = '';
      res.on('data', chunk => text += chunk);
      res.on('end', () => resolve({ status: res.statusCode!, text }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('should not allow rebinding to localhost', async ({ serverEndpoint }) => {
  const { url } = await serverEndpoint();
  const response = await requestWithHost(url, `evil.com:${url.port}`);
  expect.soft(response.status).toBe(403);
  expect.soft(response.text).toBe(`Host "evil.com:${url.port}" is not allowed. To allow it, add "evil.com" to --allowed-hosts.`);
});

test('should respect allowed hosts (negative)', async ({ serverEndpoint }) => {
  const { url } = await serverEndpoint({ args: ['--allowed-hosts=example.com'] });
  const response = await requestWithHost(url, `evil.com:${url.port}`);
  expect(response.status).toBe(403);
  expect(response.text).toContain('Host "evil.com:');
});

test('should add allowed hosts to the default ones', async ({ serverEndpoint }) => {
  const { url } = await serverEndpoint({ args: ['--allowed-hosts=example.com'] });
  // 400 is expected for the mcp fetch.
  for (const host of [`example.com:${url.port}`, 'example.com', `localhost:${url.port}`, `192.168.1.10:${url.port}`])
    expect((await requestWithHost(url, host)).status, host).toBe(400);
});

for (const args of [[], ['--allowed-hosts=*']]) {
  test(`should refuse web pages${args.length ? ' when any host is allowed' : ''}`, async ({ serverEndpoint }) => {
    const { url } = await serverEndpoint({ args });
    const host = url.host;
    for (const origin of ['http://evil.com', 'http://localhost:3000', url.origin, 'null']) {
      const response = await requestWithHeaders(new URL('/mcp', url), { host, origin }, 'POST');
      expect(response.status, origin).toBe(403);
      expect(response.text).toBe(`Web pages from "${origin}" are not allowed.`);
    }
  });
}

test('should not start an SSE session for a web page', async ({ serverEndpoint, page, server }) => {
  const { url, stderr } = await serverEndpoint();
  await page.goto(server.EMPTY_PAGE);
  // A GET in the "no-cors" mode has no Origin.
  const [response] = await Promise.all([
    page.waitForEvent('response', response => response.url().endsWith('/sse')),
    page.evaluate(url => fetch(url, { mode: 'no-cors' }).then(() => {}, () => {}), new URL('/sse', url).href),
  ]);
  expect(response.status()).toBe(403);
  expect(stderr()).not.toContain('create SSE session');
});

test('should respect allowed hosts (positive)', async ({ serverEndpoint, findFreePort }) => {
  const port = await findFreePort();
  await serverEndpoint({
    args: [
      '--host=127.0.0.1',
      '--port=' + port,
      '--allowed-hosts=localhost:' + port,
    ]
  });
  const response = await fetch('http://localhost:' + port);
  // 400 is expected for the mcp fetch.
  expect(response.status).toBe(400);
});

test('should allow only loopback hosts by default when bound to all interfaces', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42952' } }, async ({ serverEndpoint }) => {
  const { url } = await serverEndpoint({ args: ['--host=0.0.0.0'] });
  expect(url.hostname).toBe('localhost');
  // 400 is expected for the mcp fetch.
  expect((await fetch(`http://localhost:${url.port}`)).status).toBe(400);
  expect((await fetch(`http://127.0.0.1:${url.port}`)).status).toBe(400);
  expect((await requestWithHost(url, undefined)).status).toBe(400);
  const response = await requestWithHost(url, `some-container:${url.port}`);
  expect(response.status).toBe(403);
  expect(response.text).toContain('Host "some-container:');
});

test('should allow the bound host by default', async ({ serverEndpoint }) => {
  test.skip(process.platform !== 'linux', 'Only Linux routes all of 127.0.0.0/8 to loopback');
  const { url } = await serverEndpoint({ args: ['--host=127.0.0.2'] });
  expect(url.hostname).toBe('127.0.0.2');
  const response = await fetch(url.href);
  // 400 is expected for the mcp fetch.
  expect(response.status).toBe(400);
});

test('should be able to allow any host', async ({ serverEndpoint }) => {
  const { url } = await serverEndpoint({ args: ['--allowed-hosts=*'] });
  const response = await fetch(url.href);
  // 400 is expected for the mcp fetch.
  expect(response.status).toBe(400);
  expect(await response.text()).toBe('Invalid request');
});
