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

import { browserTest as test, expect } from '../config/browserTest';
import { kRegisterAnnotatedWebMCPTool } from '../config/utils';

test.use({
  launchOptions: async ({ launchOptions, browserName }, use) => {
    if (browserName === 'firefox') {
      await use({
        ...launchOptions,
        firefoxUserPrefs: {
          ...launchOptions.firefoxUserPrefs,
          'dom.modelcontext.enabled': true,
          'dom.modelcontext.testing.enabled': true,
        },
      });
      return;
    }
    await use({ ...launchOptions, args: [...(launchOptions.args ?? []), '--enable-features=WebMCP,WebMCPv2'] });
  },
});

test.skip(({ browserName }) => browserName === 'webkit', 'WebKit does not implement WebMCP');
test.skip(({ isBidi }) => isBidi, 'WebMCP is not implemented over BiDi');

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

const kAddSchema = { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] };

function serve(server: any, path: string, body: string) {
  server.setRoute(path, (req: any, res: any) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<title>WebMCP</title>${body}`);
  });
}

test('WM-001 should list tools registered by the page', async ({ page, server }) => {
  serve(server, '/', registerScript(kAdd + `
    modelContext.registerTool({
      name: 'noop',
      description: 'Does nothing',
      async execute() {},
    });
  `));
  await page.goto(server.PREFIX + '/');

  // Browsers list tools in their own order.
  const tools = (await page.webmcp.tools()).sort((a, b) => a.name.localeCompare(b.name));
  expect(tools).toEqual([
    {
      name: 'add',
      description: 'Adds two numbers',
      inputSchema: kAddSchema,
      annotations: { readOnly: true },
    },
    {
      name: 'noop',
      description: 'Does nothing',
    },
  ]);
});

test('WM-002 should report no tools when the page registers none', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  expect(await page.webmcp.tools()).toEqual([]);
});

test('WM-003 should call a tool', async ({ page, server }) => {
  serve(server, '/', registerScript(kAdd));
  await page.goto(server.PREFIX + '/');

  expect(await page.webmcp.callTool('add', { a: 2, b: 40 })).toEqual({ content: [{ type: 'text', text: '42' }] });
});

test('WM-004 should return isError results as is', async ({ page, server }) => {
  serve(server, '/', registerScript(`
    modelContext.registerTool({
      name: 'broken',
      description: 'Always fails',
      async execute() { return { content: [{ type: 'text', text: 'nope' }], isError: true }; },
    });
  `));
  await page.goto(server.PREFIX + '/');

  expect(await page.webmcp.callTool('broken')).toEqual({ content: [{ type: 'text', text: 'nope' }], isError: true });
});

test('WM-005 should throw when the tool throws', async ({ page, server, browserName }) => {
  serve(server, '/', registerScript(`
    modelContext.registerTool({
      name: 'throwing',
      description: 'Throws',
      async execute() { throw new Error('boom'); },
    });
  `));
  await page.goto(server.PREFIX + '/');

  const error = await page.webmcp.callTool('throwing').catch(e => e);
  // Chromium before 162 does not report the error that the tool threw.
  expect(error.message).toMatch(browserName === 'chromium' ? /the invocation failed|Tool execution failed|ToolExecutionError: boom/ : /boom/);
});

test('WM-006 should throw for an unknown tool', async ({ page, server }) => {
  serve(server, '/', registerScript(kAdd));
  await page.goto(server.PREFIX + '/');

  const error = await page.webmcp.callTool('missing').catch(e => e);
  expect(error.message).toContain('No WebMCP tool named "missing"');
  expect(error.message).toContain('Available tools: add');
});

test('WM-007 should time out when the tool does not settle', async ({ page, server }) => {
  serve(server, '/', registerScript(`
    modelContext.registerTool({
      name: 'stuck',
      description: 'Never resolves',
      execute() { return new Promise(() => {}); },
    });
  `));
  await page.goto(server.PREFIX + '/');

  const error = await page.webmcp.callTool('stuck', {}, { timeout: 500 }).catch(e => e);
  expect(error.message).toContain('Timeout 500ms exceeded');
});

test('WM-008 should drop tools after navigation', async ({ page, server }) => {
  serve(server, '/', registerScript(kAdd));
  await page.goto(server.PREFIX + '/');
  expect(await page.webmcp.tools()).toHaveLength(1);

  await page.goto(server.EMPTY_PAGE);
  expect(await page.webmcp.tools()).toEqual([]);
  const error = await page.webmcp.callTool('add', { a: 1, b: 1 }).catch(e => e);
  expect(error.message).toContain('The frame does not register any WebMCP tools');
});

test('WM-009 should list a tool registered after load', async ({ page, server }) => {
  serve(server, '/', registerScript(kAdd));
  await page.goto(server.PREFIX + '/');
  expect(await page.webmcp.tools()).toHaveLength(1);

  await page.evaluate(() => {
    const modelContext = (document as any).modelContext || (navigator as any).modelContext;
    modelContext.registerTool({ name: 'late', description: 'Registered later', async execute() {} });
  });
  const tools = (await page.webmcp.tools()).sort((a, b) => a.name.localeCompare(b.name));
  expect(tools.map(tool => tool.name)).toEqual(['add', 'late']);
});

test('WM-010 should list tools while a tool is running', async ({ page, server }) => {
  serve(server, '/', registerScript(kAdd + `
    modelContext.registerTool({
      name: 'gated',
      description: 'Resolves when released',
      execute() { return new Promise(resolve => window.release = () => resolve({ content: [{ type: 'text', text: 'released' }] })); },
    });
  `));
  await page.goto(server.PREFIX + '/');

  const result = page.webmcp.callTool('gated');
  await page.waitForFunction(() => !!(window as any).release);
  expect(await page.webmcp.tools()).toHaveLength(2);
  await page.evaluate(() => (window as any).release());
  expect(await result).toEqual({ content: [{ type: 'text', text: 'released' }] });
});

test('WM-011 should list declarative tools', async ({ page, server, browserName }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium implements declarative tools');
  serve(server, '/', `
    <form toolname="subscribe" tooldescription="Subscribes to the newsletter">
      <input name="email" type="email">
      <button>Subscribe</button>
    </form>
  `);
  await page.goto(server.PREFIX + '/');

  expect(await page.webmcp.tools()).toEqual([expect.objectContaining({
    name: 'subscribe',
    description: 'Subscribes to the newsletter',
    inputSchema: expect.objectContaining({ type: 'object', properties: { email: { type: 'string' } } }),
  })]);

  // A declarative tool waits for the user to submit the form.
  const error = await page.webmcp.callTool('subscribe', { email: 'me@example.com' }, { timeout: 500 }).catch(e => e);
  expect(error.message).toContain('Timeout 500ms exceeded');
});

test('WM-012 should scope tools to their frame', async ({ page, server, browserName }) => {
  test.skip(browserName === 'firefox', 'Firefox does not support registering WebMCP tools in iframes yet, https://bugzilla.mozilla.org/show_bug.cgi?id=2019743');
  serve(server, '/', registerScript(kAdd) + `<iframe src="/frame.html"></iframe>`);
  serve(server, '/frame.html', registerScript(`
    modelContext.registerTool({
      name: 'subscribe',
      description: 'Subscribes to the newsletter',
      async execute() { return { content: [{ type: 'text', text: 'subscribed' }] }; },
    });
  `));
  await page.goto(server.PREFIX + '/');

  const childFrame = page.frames()[1];
  expect(await page.webmcp.tools()).toEqual([expect.objectContaining({ name: 'add' })]);
  expect(await childFrame.webmcp.tools()).toEqual([expect.objectContaining({ name: 'subscribe' })]);
  expect(await childFrame.webmcp.callTool('subscribe')).toEqual({ content: [{ type: 'text', text: 'subscribed' }] });

  const error = await page.webmcp.callTool('subscribe').catch(e => e);
  expect(error.message).toContain('No WebMCP tool named "subscribe"');
  expect(error.message).toContain('Available tools: add');
});

test('WM-013 should call same-name tools in their own frame', async ({ page, server, browserName }) => {
  test.skip(browserName === 'firefox', 'Firefox does not support registering WebMCP tools in iframes yet, https://bugzilla.mozilla.org/show_bug.cgi?id=2019743');
  const registerEcho = (text: string) => registerScript(`
    modelContext.registerTool({
      name: 'echo',
      description: 'Echoes',
      async execute() { return { content: [{ type: 'text', text: '${text}' }] }; },
    });
  `);
  serve(server, '/', registerEcho('main') + `<iframe src="/frame.html"></iframe>`);
  serve(server, '/frame.html', registerEcho('frame'));
  await page.goto(server.PREFIX + '/');
  const childFrame = page.frames()[1];

  expect(await page.webmcp.callTool('echo')).toEqual({ content: [{ type: 'text', text: 'main' }] });
  expect(await childFrame.webmcp.callTool('echo')).toEqual({ content: [{ type: 'text', text: 'frame' }] });
});

test('WM-014 should list and call tools in cross-origin and nested frames', async ({ page, server, browserName }) => {
  test.skip(browserName === 'firefox', 'Firefox does not support registering WebMCP tools in iframes yet, https://bugzilla.mozilla.org/show_bug.cgi?id=2019743');
  const registerEcho = (text: string) => registerScript(`
    modelContext.registerTool({
      name: 'echo-${text}',
      description: 'Echoes ${text}',
      async execute() { return { content: [{ type: 'text', text: '${text}' }] }; },
    });
  `);
  serve(server, '/', registerEcho('main') + `<iframe allow="tools" src="${server.CROSS_PROCESS_PREFIX}/frame.html"></iframe>`);
  serve(server, '/frame.html', registerEcho('frame') + `<iframe src="/nested.html"></iframe>`);
  serve(server, '/nested.html', registerEcho('nested'));
  await page.goto(server.PREFIX + '/');

  const [mainFrame, frame, nested] = page.frames();
  expect(await mainFrame.webmcp.tools()).toEqual([{ name: 'echo-main', description: 'Echoes main' }]);
  expect(await frame.webmcp.tools()).toEqual([{ name: 'echo-frame', description: 'Echoes frame' }]);
  expect(await nested.webmcp.tools()).toEqual([{ name: 'echo-nested', description: 'Echoes nested' }]);
  expect(await frame.webmcp.callTool('echo-frame')).toEqual({ content: [{ type: 'text', text: 'frame' }] });
  expect(await nested.webmcp.callTool('echo-nested')).toEqual({ content: [{ type: 'text', text: 'nested' }] });
});

test('WM-028 should list consequential and untrusted content annotations', async ({ page, server, browserName, browserMajorVersion }) => {
  test.skip(browserName !== 'chromium' || browserMajorVersion < 154, 'The consequential annotation needs Chromium 154 or later');
  serve(server, '/', registerScript(`
    registerAnnotatedTool({
      name: 'checkout',
      description: 'Places the order',
      inputSchema: { type: 'object' },
      async execute() {},
    }, { consequential: true });
    registerAnnotatedTool({
      name: 'reviews',
      description: 'Lists the reviews',
      inputSchema: { type: 'object' },
      async execute() {},
    }, { readOnly: true, untrustedContent: true });
  `));
  await page.goto(server.PREFIX + '/');

  const tools = (await page.webmcp.tools()).sort((a, b) => a.name.localeCompare(b.name));
  expect(tools).toEqual([
    {
      name: 'checkout',
      description: 'Places the order',
      inputSchema: { type: 'object' },
      annotations: { consequential: true },
    },
    {
      name: 'reviews',
      description: 'Lists the reviews',
      inputSchema: { type: 'object' },
      annotations: { readOnly: true, untrustedContent: true },
    },
  ]);
});

test.describe('WebMCP events', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'WebMCP events are only supported in Chromium');

  test('WM-016 should emit toolsupdated during page load', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44936' } }, async ({ page, server }) => {
    serve(server, '/', registerScript(kAdd));
    const events: unknown[][] = [];
    page.webmcp.on('toolsupdated', (...args) => events.push(args));

    await page.goto(server.PREFIX + '/');
    await expect.poll(() => events).toEqual([[]]);
    expect(await page.webmcp.tools()).toEqual([{
      name: 'add',
      description: 'Adds two numbers',
      inputSchema: kAddSchema,
      annotations: { readOnly: true },
    }]);
  });

  test('WM-017 should emit toolsupdated without listing tools first', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44936' } }, async ({ page, server }) => {
    await page.goto(server.EMPTY_PAGE);
    let updates = 0;
    page.webmcp.on('toolsupdated', () => ++updates);

    await page.evaluate(() => {
      const modelContext = (document as any).modelContext || (navigator as any).modelContext;
      modelContext.registerTool({ name: 'late', description: 'Registered later', async execute() {} });
    });
    await expect.poll(() => updates).toBe(1);
    expect(await page.webmcp.tools()).toEqual([{ name: 'late', description: 'Registered later' }]);
    await page.evaluate(() => {
      const modelContext = (document as any).modelContext || (navigator as any).modelContext;
      modelContext.registerTool({ name: 'later', description: 'Registered after listing', async execute() {} });
    });
    await expect.poll(() => updates).toBe(2);
  });

  test('WM-018 should emit toolsupdated when a tool is removed', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44936' } }, async ({ page, server }) => {
    await page.goto(server.EMPTY_PAGE);
    await page.evaluate(async schema => {
      const modelContext = (document as any).modelContext || (navigator as any).modelContext;
      const controller = (window as any).controller = new AbortController();
      await modelContext.registerTool({
        name: 'add',
        description: 'Adds two numbers',
        inputSchema: schema,
        annotations: { readOnlyHint: true },
        async execute() {},
      }, { signal: controller.signal });
    }, kAddSchema);
    let updates = 0;
    page.webmcp.on('toolsupdated', () => ++updates);

    await page.evaluate(() => (window as any).controller.abort());
    await expect.poll(() => updates).toBe(1);
    expect(await page.webmcp.tools()).toEqual([]);
  });

  test('WM-019 should track tools registered again under the same name', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44936' } }, async ({ page, server }) => {
    await page.goto(server.EMPTY_PAGE);
    let updates = 0;
    page.webmcp.on('toolsupdated', () => ++updates);

    await page.evaluate(async () => {
      const modelContext = (document as any).modelContext || (navigator as any).modelContext;
      for (const description of ['First registration', 'Second registration']) {
        const controller = new AbortController();
        await modelContext.registerTool({ name: 'echo', description, async execute() {} }, { signal: controller.signal });
        controller.abort();
      }
    });
    await expect.poll(() => updates).toBe(4);
    expect(await page.webmcp.tools()).toEqual([]);
  });

  test('WM-020 should reset tools on navigation without emitting toolsupdated', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44936' } }, async ({ page, server }) => {
    serve(server, '/', registerScript(kAdd));
    await page.goto(server.PREFIX + '/');
    let updates = 0;
    page.webmcp.on('toolsupdated', () => ++updates);

    await page.goto(server.EMPTY_PAGE);
    expect(await page.webmcp.tools()).toEqual([]);
    expect(updates).toBe(0);
  });

  for (const crossOrigin of [false, true]) {
    test(`WM-${crossOrigin ? '022' : '021'} should scope events to ${crossOrigin ? 'cross-origin' : 'same-origin'} frames`, { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44936' } }, async ({ page, server }) => {
      let mainUpdates = 0;
      let childUpdates = 0;
      serve(server, '/', `<iframe allow="tools" src="${crossOrigin ? server.CROSS_PROCESS_PREFIX : server.PREFIX}/frame.html"></iframe>`);
      serve(server, '/frame.html', '');

      await page.goto(server.PREFIX + '/');
      const childFrame = page.frames()[1];
      page.webmcp.on('toolsupdated', () => ++mainUpdates);
      childFrame.webmcp.on('toolsupdated', () => ++childUpdates);
      await page.evaluate(() => {
        const modelContext = (document as any).modelContext || (navigator as any).modelContext;
        modelContext.registerTool({ name: 'add', description: 'Adds two numbers', async execute() {} });
      });
      await childFrame.evaluate(() => {
        const modelContext = (document as any).modelContext || (navigator as any).modelContext;
        modelContext.registerTool({ name: 'add', description: 'Adds in the child frame', async execute() {} });
      });
      await expect.poll(() => mainUpdates).toBe(1);
      await expect.poll(() => childUpdates).toBe(1);
      expect(await page.webmcp.tools()).toEqual([expect.objectContaining({ description: 'Adds two numbers' })]);
      expect(await page.frames()[1].webmcp.tools()).toEqual([expect.objectContaining({ description: 'Adds in the child frame' })]);
      await page.locator('iframe').evaluate(iframe => iframe.remove());
      expect(childUpdates).toBe(1);
      expect(mainUpdates).toBe(1);
    });
  }

  test('WM-023 should emit toolsupdated for declarative tools', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44936' } }, async ({ page, server }) => {
    await page.goto(server.EMPTY_PAGE);
    let updates = 0;
    page.webmcp.on('toolsupdated', () => ++updates);

    await page.setContent(`
      <form toolname="subscribe" tooldescription="Subscribes to the newsletter">
        <input name="email" type="email">
        <button>Subscribe</button>
      </form>
    `);
    await expect.poll(() => updates).toBe(1);
    expect(await page.webmcp.tools()).toEqual([expect.objectContaining({
      name: 'subscribe',
      description: 'Subscribes to the newsletter',
      inputSchema: expect.objectContaining({ type: 'object', properties: { email: { type: 'string' } } }),
    })]);
  });

  test('WM-024 should emit toolsupdated when declarative tools are removed', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44936' } }, async ({ page, server }) => {
    serve(server, '/', `<form toolname="subscribe" tooldescription="Subscribes to the newsletter"><button>Subscribe</button></form>`);
    await page.goto(server.PREFIX + '/');
    let updates = 0;
    page.webmcp.on('toolsupdated', () => ++updates);

    await page.locator('form').evaluate(form => form.remove());
    await expect.poll(() => updates).toBe(1);
    expect(await page.webmcp.tools()).toEqual([]);
  });

  test('WM-025 should subscribe only while tool event listeners are present', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44936' } }, async ({ page, server }) => {
    await page.goto(server.EMPTY_PAGE);
    let protocolUpdates = 0;
    (page as any)._channel.on('webmcpToolsUpdated', () => ++protocolUpdates);

    let onceUpdates = 0;
    page.webmcp.once('toolsupdated', () => ++onceUpdates);

    await page.evaluate(async () => {
      const modelContext = (document as any).modelContext || (navigator as any).modelContext;
      const controller = (window as any).controller = new AbortController();
      await modelContext.registerTool({ name: 'echo', description: 'Echoes', async execute() {} }, { signal: controller.signal });
    });
    await expect.poll(() => onceUpdates).toBe(1);
    expect(protocolUpdates).toBe(1);

    await page.evaluate(() => (window as any).controller.abort());
    expect(await page.webmcp.tools()).toEqual([]);
    expect(protocolUpdates).toBe(1);

    let updates = 0;
    const onUpdated = () => ++updates;
    page.webmcp.on('toolsupdated', onUpdated);
    page.webmcp.on('toolsupdated', onUpdated);
    page.webmcp.removeListener('toolsupdated', onUpdated);
    await page.evaluate(() => {
      const modelContext = (document as any).modelContext || (navigator as any).modelContext;
      modelContext.registerTool({ name: 'echo', description: 'Echoes', async execute() {} });
    });
    await expect.poll(() => updates).toBe(1);
    expect(onceUpdates).toBe(1);
    expect(protocolUpdates).toBe(2);

    page.webmcp.removeListener('toolsupdated', onUpdated);
    await page.evaluate(() => {
      const modelContext = (document as any).modelContext || (navigator as any).modelContext;
      modelContext.registerTool({ name: 'late', description: 'Registered later', async execute() {} });
    });
    expect(await page.webmcp.tools()).toHaveLength(2);
    expect(protocolUpdates).toBe(2);
  });

  test('WM-026 should keep events in one frame when another frame removes its listener', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44936' } }, async ({ page, server }) => {
    serve(server, '/', `<iframe src="${server.PREFIX}/frame.html"></iframe>`);
    serve(server, '/frame.html', '');
    await page.goto(server.PREFIX + '/');
    const childFrame = page.frames()[1];
    let childUpdates = 0;
    const onMainUpdated = () => {};
    page.webmcp.on('toolsupdated', onMainUpdated);
    childFrame.webmcp.on('toolsupdated', () => ++childUpdates);
    page.webmcp.off('toolsupdated', onMainUpdated);

    await childFrame.evaluate(() => {
      const modelContext = (document as any).modelContext || (navigator as any).modelContext;
      modelContext.registerTool({ name: 'add', description: 'Adds two numbers', async execute() {} });
    });
    await expect.poll(() => childUpdates).toBe(1);
  });

  test('WM-027 should emit toolsupdated in a cross-origin frame attached after subscribing', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44936' } }, async ({ page, server }) => {
    serve(server, '/frame.html', '');
    await page.goto(server.EMPTY_PAGE);
    page.webmcp.on('toolsupdated', () => {});
    await page.setContent(`<iframe allow="tools" src="${server.CROSS_PROCESS_PREFIX}/frame.html"></iframe>`);
    const childFrame = page.frames()[1];
    let childUpdates = 0;
    childFrame.webmcp.on('toolsupdated', () => ++childUpdates);

    await childFrame.evaluate(() => {
      const modelContext = (document as any).modelContext || (navigator as any).modelContext;
      modelContext.registerTool({ name: 'add', description: 'Adds two numbers', async execute() {} });
    });
    await expect.poll(() => childUpdates).toBe(1);
  });
});
