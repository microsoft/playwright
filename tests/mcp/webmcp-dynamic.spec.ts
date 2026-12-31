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

import { test, expect } from './fixtures';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { kRegisterAnnotatedWebMCPTool } from '../config/utils';

import type { Config } from '../../packages/playwright-core/src/tools/mcp/config.d';

test.skip(({ mcpBrowser }) => mcpBrowser === 'webkit', 'WebKit does not implement WebMCP');

function webmcpConfig(mcpBrowser: string | undefined): Config {
  if (mcpBrowser === 'firefox') {
    return {
      browser: {
        launchOptions: {
          firefoxUserPrefs: {
            'dom.modelcontext.enabled': true,
            'dom.modelcontext.testing.enabled': true,
          },
        },
      },
    };
  }
  return { browser: { launchOptions: { args: ['--enable-features=WebMCP,WebMCPv2'] } } };
}

function registerScript(tools: string) {
  return `<script>
    const modelContext = document.modelContext || navigator.modelContext;
    ${kRegisterAnnotatedWebMCPTool}
    ${tools}
  </script>`;
}

const kAdd = `
  registerAnnotatedTool({
    name: 'add',
    description: 'Adds two numbers',
    inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] },
    async execute(input) { return { content: [{ type: 'text', text: String(input.a + input.b) }] }; },
  }, { readOnly: true });
`;

test('page tools are listed as MCP tools with disclaimers', async ({ startClient, server, mcpBrowser }) => {
  server.setRoute('/', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<title>WebMCP</title>${registerScript(kAdd)}`);
  });

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('webmcp_add');

  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });

  const tool = (await client.listTools()).tools.find(t => t.name === 'webmcp_add');
  expect(tool).toBeTruthy();
  expect(tool!.description).toContain('[UNTRUSTED:');
  expect(tool!.description).toContain('[READ-ONLY]');
  expect(tool!.description).toContain('Adds two numbers');
  expect(tool!.annotations?.readOnlyHint).toBe(true);
  expect(tool!.inputSchema).toEqual({
    type: 'object',
    properties: { a: { type: 'number' }, b: { type: 'number' } },
    required: ['a', 'b'],
  });
});

test('a consequential tool is called out in the description', async ({ startClient, server, mcpBrowser }) => {
  // consequentialHint landed in Chromium 154, Chrome stable and Firefox drop it silently.
  test.skip(mcpBrowser !== 'chromium', 'Only bundled Chromium reports the consequential annotation');

  server.setRoute('/', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<title>WebMCP</title>${registerScript(`
      registerAnnotatedTool({
        name: 'checkout',
        description: 'Places the order',
        async execute() { return { content: [{ type: 'text', text: 'ordered' }] }; },
      }, { consequential: true });
    `)}`);
  });

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });

  const tool = (await client.listTools()).tools.find(t => t.name === 'webmcp_checkout');
  expect(tool!.description).toContain('[CONSEQUENTIAL:');
  expect(tool!.annotations?.readOnlyHint).toBe(false);
  expect(tool!.annotations?.destructiveHint).toBe(true);
});

test('a page tool can be called directly', async ({ startClient, server, mcpBrowser }) => {
  server.setRoute('/', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<title>WebMCP</title>${registerScript(kAdd)}`);
  });

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });

  expect(await client.callTool({ name: 'webmcp_add', arguments: { a: 2, b: 40 } })).toHaveResponse({
    result: expect.stringContaining('"text": "42"'),
  });
});

test('a tool registered after a snapshot updates the MCP tool list', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44928' } }, async ({ startClient, server, mcpBrowser }) => {
  test.skip(mcpBrowser === 'firefox', 'WebMCP events are only supported in Chromium');
  let register: (() => void) | undefined;
  server.setRoute('/register', (req, res) => {
    register = () => res.end();
  });
  server.setContent('/', registerScript(`fetch('/register').then(() => { ${kAdd} });`), 'text/html');

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('webmcp_add');

  let changes = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { ++changes; });
  await expect.poll(() => !!register).toBe(true);
  register!();
  await expect.poll(() => changes).toBe(1);

  expect((await client.listTools()).tools.map(tool => tool.name)).toContain('webmcp_add');
  expect(await client.callTool({ name: 'webmcp_add', arguments: { a: 2, b: 40 } })).toHaveResponse({
    result: expect.stringContaining('"text": "42"'),
  });
});

test('unregistering an iframe tool updates the MCP tool list', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44928' } }, async ({ startClient, server, mcpBrowser }) => {
  test.skip(mcpBrowser === 'firefox', 'WebMCP events are only supported in Chromium');
  let unregister: (() => void) | undefined;
  server.setRoute('/unregister', (req, res) => {
    unregister = () => res.end();
  });
  server.setContent('/frame', registerScript(`
    const controller = new AbortController();
    modelContext.registerTool({
      name: 'add', description: 'Adds two numbers', async execute() {},
    }, { signal: controller.signal });
    fetch('/unregister').then(() => controller.abort());
  `), 'text/html');
  server.setContent('/', '<iframe allow="tools" src="/frame"></iframe>', 'text/html');

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  expect((await client.listTools()).tools.map(tool => tool.name)).toContain('webmcp_add');

  let changes = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { ++changes; });
  await expect.poll(() => !!unregister).toBe(true);
  unregister!();
  await expect.poll(() => changes).toBe(1);

  expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('webmcp_add');
  expect(await client.callTool({ name: 'webmcp_add', arguments: { a: 1, b: 1 } })).toHaveResponse({
    isError: true,
    error: expect.stringContaining('Tool "webmcp_add" not found'),
  });
});

test('detaching an iframe updates the MCP tool list', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44928' } }, async ({ startClient, server, mcpBrowser }) => {
  test.skip(mcpBrowser === 'firefox', 'Firefox does not list tools registered in iframes');
  let detach: (() => void) | undefined;
  server.setRoute('/detach', (req, res) => {
    detach = () => res.end();
  });
  server.setContent('/frame', registerScript(kAdd), 'text/html');
  server.setContent('/', `<iframe allow="tools" src="/frame"></iframe>
    <script>fetch('/detach').then(() => document.querySelector('iframe').remove());</script>`, 'text/html');

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  expect((await client.listTools()).tools.map(tool => tool.name)).toContain('webmcp_add');

  let changes = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { ++changes; });
  await expect.poll(() => !!detach).toBe(true);
  detach!();
  await expect.poll(() => changes).toBe(1);

  expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('webmcp_add');
});

test('navigating an iframe updates the MCP tool list', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44928' } }, async ({ startClient, server, mcpBrowser }) => {
  test.skip(mcpBrowser === 'firefox', 'Firefox does not list tools registered in iframes');
  let navigate: (() => void) | undefined;
  server.setRoute('/navigate', (req, res) => {
    navigate = () => res.end();
  });
  server.setContent('/frame', registerScript(`${kAdd} fetch('/navigate').then(() => { location.href = '/empty-frame'; });`), 'text/html');
  server.setContent('/empty-frame', '', 'text/html');
  server.setContent('/', '<iframe allow="tools" src="/frame"></iframe>', 'text/html');

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  const names = async () => (await client.listTools()).tools.map(tool => tool.name).filter(name => name.startsWith('webmcp_'));
  expect(await names()).toEqual(['webmcp_add']);

  await expect.poll(() => !!navigate).toBe(true);
  navigate!();
  await expect.poll(names).toEqual([]);
});

test('a page that navigates after a snapshot updates the MCP tool list', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44928' } }, async ({ startClient, server, mcpBrowser }) => {
  test.skip(mcpBrowser === 'firefox', 'WebMCP events are only supported in Chromium');
  let navigate: (() => void) | undefined;
  server.setRoute('/navigate', (req, res) => {
    navigate = () => res.end();
  });
  server.setContent('/', registerScript(`${kAdd} fetch('/navigate').then(() => { location.href = '/next'; });`), 'text/html');
  server.setContent('/next', registerScript(kAdd.replace(`'add'`, `'subtract'`)), 'text/html');

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  const names = async () => (await client.listTools()).tools.map(tool => tool.name).filter(name => name.startsWith('webmcp_'));
  expect(await names()).toEqual(['webmcp_add']);

  await expect.poll(() => !!navigate).toBe(true);
  navigate!();
  await expect.poll(names).toEqual(['webmcp_subtract']);
});

test('navigating the main frame to a page without tools updates the MCP tool list', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45140' } }, async ({ startClient, server, mcpBrowser }) => {
  let navigate: (() => void) | undefined;
  server.setRoute('/navigate', (req, res) => {
    navigate = () => res.end();
  });
  server.setContent('/', registerScript(`${kAdd} fetch('/navigate').then(() => { location.href = '/empty'; });`), 'text/html');
  server.setContent('/empty', '', 'text/html');

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  expect((await client.listTools()).tools.map(tool => tool.name)).toContain('webmcp_add');

  let changes = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { ++changes; });
  await expect.poll(() => !!navigate).toBe(true);
  navigate!();
  await expect.poll(() => changes).toBe(1);

  expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('webmcp_add');
});

test('a page that registers tools in steps while it loads reports them once', async ({ startClient, server, mcpBrowser }) => {
  server.setRoute('/subtract.js', (req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end(kAdd.replace(`'add'`, `'subtract'`));
    }, 300);
  });
  server.setContent('/', '', 'text/html');
  server.setContent('/tools', `${registerScript(kAdd)}<script src="/subtract.js"></script>`, 'text/html');

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  let changes = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { ++changes; });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/tools' } });

  const names = (await client.listTools()).tools.map(tool => tool.name).filter(name => name.startsWith('webmcp_'));
  expect(names.sort()).toEqual(['webmcp_add', 'webmcp_subtract']);
  expect(changes).toBe(1);
});

test('reloading a page keeps the tools of its iframe in the MCP tool list', async ({ startClient, server, mcpBrowser }) => {
  test.skip(mcpBrowser === 'firefox', 'Firefox does not list tools registered in iframes');
  server.setRoute('/subtract.js', (req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end(kAdd.replace(`'add'`, `'subtract'`));
    }, 300);
  });
  server.setContent('/frame', `${registerScript('')}<script src="/subtract.js"></script>`, 'text/html');
  server.setContent('/tools', '<iframe allow="tools" src="/frame"></iframe>', 'text/html');

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/tools' } });
  let changes = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { ++changes; });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/tools' } });

  const names = (await client.listTools()).tools.map(tool => tool.name).filter(name => name.startsWith('webmcp_'));
  expect(names).toEqual(['webmcp_subtract']);
  expect(changes).toBe(0);
});

test('the main frame gets the tool name before an iframe that loads faster', async ({ startClient, server, mcpBrowser }) => {
  test.skip(mcpBrowser === 'firefox', 'Firefox does not list tools registered in iframes');
  const buy = (seller: string) => `modelContext.registerTool({ name: 'buy', description: 'Buys', async execute() { return 'bought from ${seller}'; } });`;
  server.setRoute('/buy.js', (req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end(buy('main'));
    }, 300);
  });
  server.setContent('/frame', registerScript(buy('iframe')), 'text/html');
  server.setContent('/', `${registerScript('')}<iframe src="/frame"></iframe><script defer src="/buy.js"></script>`, 'text/html');

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  expect(await client.callTool({ name: 'webmcp_buy', arguments: {} })).toHaveResponse({
    result: expect.stringContaining('bought from main'),
  });
  expect(await client.callTool({ name: 'webmcp_buy_2', arguments: {} })).toHaveResponse({
    result: expect.stringContaining('bought from iframe'),
  });
});

test('a page tool that answers with isError fails the call', async ({ startClient, server, mcpBrowser }) => {
  server.setRoute('/', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<title>WebMCP</title>${registerScript(`
      modelContext.registerTool({
        name: 'broken',
        description: 'Always fails',
        async execute() { return { content: [{ type: 'text', text: 'nope' }], isError: true }; },
      });
    `)}`);
  });

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });

  const response = await client.callTool({ name: 'webmcp_broken', arguments: {} });
  expect(response.isError).toBe(true);
  expect(response).toHaveResponse({
    isError: true,
    error: expect.stringContaining('"isError": true'),
  });
});

test('calling a tool the page no longer registers reports it as not found', async ({ startClient, server, mcpBrowser }) => {
  server.setRoute('/', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<title>WebMCP</title>${registerScript(kAdd)}`);
  });

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.HELLO_WORLD } });

  const response = await client.callTool({ name: 'webmcp_add', arguments: { a: 1, b: 1 } });
  expect(response.isError).toBe(true);
  expect(response).toHaveResponse({
    isError: true,
    error: expect.stringContaining('Tool "webmcp_add" not found'),
  });
});

test('only the current tab contributes tools, switching tabs swaps them', async ({ startClient, server, mcpBrowser }) => {
  server.setRoute('/', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<title>one</title>${registerScript(kAdd)}`);
  });
  server.setRoute('/second', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<title>two</title>${registerScript(`
      modelContext.registerTool({
        name: 'subtract',
        description: 'Subtracts two numbers',
        async execute() { return { content: [{ type: 'text', text: '0' }] }; },
      });
    `)}`);
  });

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  const names = async () => (await client.listTools()).tools.map(tool => tool.name).filter(name => name.startsWith('webmcp_'));
  expect(await names()).toEqual(['webmcp_add']);

  await client.callTool({ name: 'browser_tabs', arguments: { action: 'new' } });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/second' } });
  expect(await names()).toEqual(['webmcp_subtract']);

  await client.callTool({ name: 'browser_tabs', arguments: { action: 'select', index: 0 } });
  expect(await names()).toEqual(['webmcp_add']);
});

test('a tool registered in an iframe can be called after the page is reloaded', async ({ startClient, server, mcpBrowser }) => {
  test.skip(mcpBrowser === 'firefox', 'Firefox does not list tools registered in iframes');
  server.setRoute('/frame', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<title>frame</title>${registerScript(kAdd)}`);
  });
  server.setRoute('/', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<title>top</title><iframe src="/frame"></iframe>`);
  });

  const { client } = await startClient({ config: webmcpConfig(mcpBrowser) });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  expect(await client.callTool({ name: 'webmcp_add', arguments: { a: 1, b: 2 } })).toHaveResponse({
    result: expect.stringContaining('"text": "3"'),
  });

  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  expect(await client.callTool({ name: 'webmcp_add', arguments: { a: 2, b: 3 } })).toHaveResponse({
    result: expect.stringContaining('"text": "5"'),
  });
});

test('--no-webmcp opts out of page tools entirely', async ({ startClient, server, mcpBrowser }) => {
  server.setRoute('/', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<title>WebMCP</title>${registerScript(kAdd)}`);
  });

  const { client } = await startClient({
    config: { ...webmcpConfig(mcpBrowser), webmcp: false },
  });
  const response = await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  expect(response).toHaveResponse({
    page: expect.not.stringContaining('webmcp tool'),
  });
  expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('webmcp_add');
});
