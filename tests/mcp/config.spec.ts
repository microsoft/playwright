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

import fs from 'node:fs';
import path from 'node:path';

import { test, expect, parseResponse } from './fixtures';
import type { BrowserContextOptions } from 'playwright';
import type { Config } from '../../packages/playwright-core/src/tools/mcp/config.d';

for (const isolated of [false, true]) {
  test(`--background keeps the ${isolated ? 'isolated' : 'persistent'} browser behind the active window`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45263' },
  }, async ({ browser, startClient, mcpBrowser, mcpHeadless, server }) => {
    test.skip(mcpHeadless, 'Requires headed browser windows');
    test.skip(!['chromium', 'chrome', 'msedge'].includes(mcpBrowser!), 'Background launch is only supported in Chromium');
    const options: BrowserContextOptions & { __testHookNoFocusEmulation: boolean } = { __testHookNoFocusEmulation: true };
    await using context = await browser.newContext(options);
    const page = await context.newPage();
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);

    const { client } = await startClient({ args: ['--background', ...isolated ? ['--isolated'] : []] });
    expect(await client.callTool({
      name: 'browser_navigate',
      arguments: { url: server.HELLO_WORLD },
    })).toHaveResponse({
      snapshot: expect.stringContaining('Hello, world!'),
    });
    expect(await page.evaluate(() => document.hasFocus())).toBe(true);
  });
}

test('config user data dir', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1836' },
}, async ({ startClient, server }, testInfo) => {
  server.setContent('/', `
    <title>Title</title>
    <body>Hello, world!</body>
  `, 'text/html');

  // Relative paths in the config file resolve against the config directory,
  // not against the server cwd.
  const configDir = testInfo.outputPath('config');
  await fs.promises.mkdir(configDir);
  const config: Config = {
    outputDir: 'artifacts',
    browser: {
      userDataDir: 'user-data-dir',
      contextOptions: { userAgent: 'Custom HeadlessChrome/1.0' },
    },
  };
  const configPath = path.join(configDir, 'config.json');
  await fs.promises.writeFile(configPath, JSON.stringify(config, null, 2));

  const { client } = await startClient({ args: ['--config', configPath] });
  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  })).toHaveResponse({
    snapshot: expect.stringContaining(`Hello, world!`),
  });
  expect((await client.callTool({ name: 'browser_take_screenshot' })).isError).toBeFalsy();
  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: '() => navigator.userAgent' },
  })).toHaveResponse({
    result: '"Custom HeadlessChrome/1.0"',
  });

  const artifacts = await fs.promises.readdir(path.join(configDir, 'artifacts'));
  expect(artifacts).toEqual(expect.arrayContaining([expect.stringMatching(/\.yml$/), expect.stringMatching(/\.png$/)]));
  const files = await fs.promises.readdir(path.join(configDir, 'user-data-dir'));
  expect(files.length).toBeGreaterThan(0);
});

test('config storage state', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1836' },
}, async ({ startClient, server }, testInfo) => {
  server.setContent('/', `
    <body></body>
    <script>document.body.textContent = 'Storage: ' + localStorage.getItem('test');</script>
  `, 'text/html');

  // Storage state only applies to isolated contexts. A relative path in the
  // config file resolves against the config directory, not against the server cwd.
  const configDir = testInfo.outputPath('config');
  await fs.promises.mkdir(configDir);
  await fs.promises.writeFile(path.join(configDir, 'state.json'), JSON.stringify({
    origins: [{ origin: server.PREFIX, localStorage: [{ name: 'test', value: 'config-value' }] }],
  }));
  const config: Config = {
    browser: {
      isolated: true,
      contextOptions: { storageState: 'state.json' },
    },
  };
  const configPath = path.join(configDir, 'config.json');
  await fs.promises.writeFile(configPath, JSON.stringify(config, null, 2));

  const { client } = await startClient({ args: ['--config', configPath] });
  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  })).toHaveResponse({
    snapshot: expect.stringContaining('Storage: config-value'),
  });
});

test('config with UTF-8 BOM', async ({ startClient, server }, testInfo) => {
  server.setContent('/', `
    <title>Title</title>
    <body>Hello, world!</body>
  `, 'text/html');

  const config: Config = {
    browser: {
      userDataDir: testInfo.outputPath('user-data-dir'),
    },
  };
  const configPath = testInfo.outputPath('config.json');
  // Write config with UTF-8 BOM prefix, as some Windows editors (Notepad, PowerShell) do.
  await fs.promises.writeFile(configPath, '\uFEFF' + JSON.stringify(config, null, 2));

  const { client } = await startClient({ args: ['--config', configPath] });
  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  })).toHaveResponse({
    snapshot: expect.stringContaining(`Hello, world!`),
  });

  const files = await fs.promises.readdir(config.browser!.userDataDir!);
  expect(files.length).toBeGreaterThan(0);
});

test('executable path', async ({ startClient, server }, testInfo) => {
  const { client } = await startClient({ args: ['--executable-path', testInfo.outputPath('missing-executable')] });
  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  })).toHaveResponse({
    isError: true,
    error: expect.stringMatching(/Failed to launch.*missing-executable/),
  });
});

test.describe(() => {
  test.use({ mcpBrowser: '' });
  test('browserName', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/458' } }, async ({ startClient }, testInfo) => {
    const config: Config = {
      browser: {
        browserName: 'firefox',
      },
    };
    const configPath = testInfo.outputPath('config.json');
    await fs.promises.writeFile(configPath, JSON.stringify(config, null, 2));

    const { client } = await startClient({ args: ['--config', configPath] });
    expect(await client.callTool({
      name: 'browser_navigate',
      arguments: { url: 'data:text/html,<script>document.title = navigator.userAgent</script>' },
    })).toHaveResponse({
      page: expect.stringContaining(`Firefox`),
    });
  });
});

test('config ignoreDefaultArgs merged with persistent mode defaults', async ({ startClient, mcpBrowser }, testInfo) => {
  test.skip(!['chrome', 'chromium', 'msedge'].includes(mcpBrowser!), 'chrome://version is Chromium-specific');
  const config: Config = {
    browser: {
      userDataDir: testInfo.outputPath('user-data-dir'),
      launchOptions: {
        ignoreDefaultArgs: ['--password-store=basic'],
      },
    },
  };
  const { client } = await startClient({ config });

  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: 'chrome://version' },
  });

  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: '() => document.getElementById("command_line").innerText' },
  });
  const commandLine = result.content[0].text;

  // User-specified arg should be removed.
  expect(commandLine).not.toContain('--password-store=basic');
  // Persistent mode's built-in --disable-extensions should also be removed.
  expect(commandLine).not.toContain('--disable-extensions');
  // Other default args should still be present.
  expect(commandLine).toContain('--use-mock-keychain');
});

test('browser_get_config returns merged config from file, env and cli', async ({ startClient }) => {
  const { client } = await startClient({
    config: {
      browser: {
        contextOptions: {
          viewport: { width: 800, height: 600 },
        },
      },
      capabilities: ['config'],
      timeouts: {
        action: 10000,
        navigation: 30000,
      },
    },
    args: ['--isolated'],
    env: {
      PLAYWRIGHT_MCP_TIMEOUT_NAVIGATION: '45000',
    },
  });

  const result = await client.callTool({
    name: 'browser_get_config',
  });

  expect(result.isError).toBeFalsy();
  const parsed = parseResponse(result);
  const config = JSON.parse(parsed.result);

  // From config file.
  expect(config.browser.contextOptions.viewport).toEqual({ width: 800, height: 600 });
  expect(config.timeouts.action).toBe(10000);

  // Env var overrides file value.
  expect(config.timeouts.navigation).toBe(45000);

  // From CLI arg (--isolated).
  expect(config.browser.isolated).toBe(true);
});

test.describe('chromiumSandbox', () => {
  test.skip(({ mcpBrowser }) => mcpBrowser !== 'chrome', 'Channel-agnostic tests.');

  test('config file value is respected', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1716' } }, async ({ startClient }) => {
    const { client } = await startClient({
      config: {
        capabilities: ['config'],
        browser: { launchOptions: { chromiumSandbox: true } },
      },
    });
    const config = JSON.parse(parseResponse(await client.callTool({ name: 'browser_get_config' })).result);
    expect(config.browser.launchOptions.chromiumSandbox).toBe(true);
  });

  test('--no-sandbox overrides config file value', async ({ startClient }) => {
    const { client } = await startClient({
      config: {
        capabilities: ['config'],
        browser: { launchOptions: { chromiumSandbox: true } },
      },
      args: ['--no-sandbox'],
    });
    const config = JSON.parse(parseResponse(await client.callTool({ name: 'browser_get_config' })).result);
    expect(config.browser.launchOptions.chromiumSandbox).toBe(false);
  });
});
