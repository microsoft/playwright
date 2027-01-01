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
import os from 'os';
import path from 'path';
import { mock } from 'node:test';

import { Command } from 'commander';

import { test, expect } from './fixtures';

import { tools } from '../../packages/playwright-core/lib/coreBundle';
import type { Config } from '../../packages/playwright-core/src/tools/mcp/config.d';

const { decorateMCPCommand, resolveCLIConfigForCLI, resolveCLIConfigForMCP, isSystemDirectory, outputDir } = tools;

// Parses the command line the same way the mcp server entry point does, without starting the server.
async function parseCLIOptions(argv: string[]): Promise<any> {
  const command = new Command();
  decorateMCPCommand(command);
  let options: any;
  command.action(o => { options = o; });
  await command.parseAsync(argv, { from: 'user' });
  return options;
}

// Empty env to isolate tests from the host environment.
const emptyEnv = {};

test.skip(({ mcpBrowser }) => mcpBrowser !== 'chrome', 'Channel-agnostic tests.');

test('CDP locality is opt-in on the command line', async () => {
  const defaultConfig = await resolveCLIConfigForMCP(await parseCLIOptions(['--cdp-endpoint=http://localhost:9222']), emptyEnv);
  expect(defaultConfig.browser.cdpIsLocal).toBeUndefined();
  const localConfig = await resolveCLIConfigForMCP(await parseCLIOptions(['--cdp-endpoint=http://localhost:9222', '--cdp-is-local']), emptyEnv);
  expect(localConfig.browser.cdpIsLocal).toBe(true);
});

test('CDP locality environment option and command line precedence', async () => {
  const config = await resolveCLIConfigForMCP({}, { PLAYWRIGHT_MCP_CDP_IS_LOCAL: 'true' });
  expect(config.browser.cdpIsLocal).toBe(true);
  const options = await parseCLIOptions(['--cdp-is-local']);
  const overridden = await resolveCLIConfigForMCP(options, { PLAYWRIGHT_MCP_CDP_IS_LOCAL: 'false' });
  expect(overridden.browser.cdpIsLocal).toBe(true);
});

for (const format of ['json', 'ini']) {
  test(`CDP locality from ${format} config can be disabled by environment`, async ({}, testInfo) => {
    const configFile = testInfo.outputPath(`config.${format}`);
    const fileConfig: Config = { browser: { cdpIsLocal: true } };
    await fs.promises.writeFile(configFile, format === 'json' ? JSON.stringify(fileConfig) : 'browser.cdpIsLocal = 1\n');
    const config = await resolveCLIConfigForMCP({ config: configFile }, emptyEnv);
    expect(config.browser.cdpIsLocal).toBe(true);
    const overridden = await resolveCLIConfigForMCP({ config: configFile }, { PLAYWRIGHT_MCP_CDP_IS_LOCAL: 'false' });
    expect(overridden.browser.cdpIsLocal).toBe(false);
  });
}

test.describe('browserName and channel', () => {
  test('no browser option defaults to chromium / chrome', async () => {
    const config = await resolveCLIConfigForMCP({}, emptyEnv);
    expect(config.browser.browserName).toBe('chromium');
    expect(config.browser.launchOptions.channel).toBe('chrome');
  });

  test('--browser=chrome sets chromium with chrome channel', async () => {
    const config = await resolveCLIConfigForMCP({ browser: 'chrome' }, emptyEnv);
    expect(config.browser.browserName).toBe('chromium');
    expect(config.browser.launchOptions.channel).toBe('chrome');
  });

  test('--browser=chromium sets chromium with chrome-for-testing channel', async () => {
    const config = await resolveCLIConfigForMCP({ browser: 'chromium' }, emptyEnv);
    expect(config.browser.browserName).toBe('chromium');
    expect(config.browser.launchOptions.channel).toBe('chrome-for-testing');
  });

  test('--browser=firefox sets firefox without channel', async () => {
    const config = await resolveCLIConfigForMCP({ browser: 'firefox' }, emptyEnv);
    expect(config.browser.browserName).toBe('firefox');
    expect(config.browser.launchOptions.channel).toBeUndefined();
  });

  test('--browser=webkit sets webkit without channel', async () => {
    const config = await resolveCLIConfigForMCP({ browser: 'webkit' }, emptyEnv);
    expect(config.browser.browserName).toBe('webkit');
    expect(config.browser.launchOptions.channel).toBeUndefined();
  });

  test('--browser=msedge sets chromium with msedge channel', async () => {
    const config = await resolveCLIConfigForMCP({ browser: 'msedge' }, emptyEnv);
    expect(config.browser.browserName).toBe('chromium');
    expect(config.browser.launchOptions.channel).toBe('msedge');
  });

  test('config file browserName chromium does not auto-set channel', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    await fs.promises.writeFile(configFile, JSON.stringify({ browser: { browserName: 'chromium' } }));
    const config = await resolveCLIConfigForMCP({ config: configFile }, emptyEnv);
    expect(config.browser.browserName).toBe('chromium');
    expect(config.browser.launchOptions.channel).toBeUndefined();
  });

  test('config file browserName firefox does not set channel', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    await fs.promises.writeFile(configFile, JSON.stringify({ browser: { browserName: 'firefox' } }));
    const config = await resolveCLIConfigForMCP({ config: configFile }, emptyEnv);
    expect(config.browser.browserName).toBe('firefox');
    expect(config.browser.launchOptions.channel).toBeUndefined();
  });

  test('malformed JSON config throws instead of falling back to INI', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41893' },
  }, async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    // Trailing comma makes this invalid JSON; it must not be silently parsed as INI.
    await fs.promises.writeFile(configFile, '{ "browser": { "browserName": "firefox", } }');
    await expect(resolveCLIConfigForMCP({ config: configFile }, emptyEnv)).rejects.toThrow();
  });

  test('INI config starting with a section header still parses', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41893' },
  }, async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.cfg');
    // A leading `[section]` is INI, not JSON — it must not be treated as malformed JSON.
    await fs.promises.writeFile(configFile, '[browser]\nbrowserName = firefox\n');
    const config = await resolveCLIConfigForMCP({ config: configFile }, emptyEnv);
    expect(config.browser.browserName).toBe('firefox');
  });

  test('config file browserName + channel are both preserved', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    const fileConfig: Config = {
      browser: { browserName: 'chromium', launchOptions: { channel: 'msedge' } },
    };
    await fs.promises.writeFile(configFile, JSON.stringify(fileConfig));
    const config = await resolveCLIConfigForMCP({ config: configFile }, emptyEnv);
    expect(config.browser.browserName).toBe('chromium');
    expect(config.browser.launchOptions.channel).toBe('msedge');
  });

  test('cli --browser overrides config file browserName', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    await fs.promises.writeFile(configFile, JSON.stringify({ browser: { browserName: 'firefox' } }));
    const config = await resolveCLIConfigForMCP({ config: configFile, browser: 'webkit' }, emptyEnv);
    expect(config.browser.browserName).toBe('webkit');
  });
});

// ---------------------------------------------------------------------------
// Shared behavior — sandbox
// ---------------------------------------------------------------------------

test.describe('sandbox', () => {
  test('chromium sandbox enabled by default', async () => {
    const config = await resolveCLIConfigForMCP({}, emptyEnv);
    expect(config.browser.launchOptions.chromiumSandbox).toBe(true);
  });

  test('chromium sandbox enabled for chrome channel', async () => {
    const config = await resolveCLIConfigForMCP({ browser: 'chrome' }, emptyEnv);
    expect(config.browser.launchOptions.chromiumSandbox).toBe(true);
  });

  test('chromium sandbox for chrome-for-testing channel', async () => {
    const config = await resolveCLIConfigForMCP({ browser: 'chromium' }, emptyEnv);
    expect(config.browser.launchOptions.channel).toBe('chrome-for-testing');
    if (process.platform === 'linux')
      expect(config.browser.launchOptions.chromiumSandbox).toBe(false);
    else
      expect(config.browser.launchOptions.chromiumSandbox).toBe(true);
  });

  test('chromium sandbox disabled for browserName chromium without channel', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42452' },
  }, async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    await fs.promises.writeFile(configFile, JSON.stringify({ browser: { browserName: 'chromium' } }));
    const config = await resolveCLIConfigForMCP({ config: configFile }, emptyEnv);
    expect(config.browser.launchOptions.channel).toBeUndefined();
    if (process.platform === 'linux')
      expect(config.browser.launchOptions.chromiumSandbox).toBe(false);
    else
      expect(config.browser.launchOptions.chromiumSandbox).toBe(true);
  });

  test('sandbox not set for non-chromium browsers', async () => {
    const config = await resolveCLIConfigForMCP({ browser: 'firefox' }, emptyEnv);
    expect(config.browser.launchOptions.chromiumSandbox).toBeUndefined();
  });

  test('explicit --sandbox overrides default', async () => {
    const config = await resolveCLIConfigForMCP({ browser: 'chromium', sandbox: true }, emptyEnv);
    expect(config.browser.launchOptions.chromiumSandbox).toBe(true);
  });

  test('explicit --no-sandbox overrides default', async () => {
    const config = await resolveCLIConfigForMCP({ browser: 'chrome', sandbox: false }, emptyEnv);
    expect(config.browser.launchOptions.chromiumSandbox).toBe(false);
  });

  test('--sandbox on the command line enables the sandbox', async () => {
    const config = await resolveCLIConfigForMCP(await parseCLIOptions(['--browser=chromium', '--sandbox']), emptyEnv);
    expect(config.browser.launchOptions.channel).toBe('chrome-for-testing');
    expect(config.browser.launchOptions.chromiumSandbox).toBe(true);
  });

  test('--no-sandbox on the command line disables the sandbox', async () => {
    const config = await resolveCLIConfigForMCP(await parseCLIOptions(['--browser=chrome', '--no-sandbox']), emptyEnv);
    expect(config.browser.launchOptions.chromiumSandbox).toBe(false);
  });

  test('no sandbox flag on the command line leaves the value unset', async () => {
    const options = await parseCLIOptions(['--browser=chrome']);
    expect(options.sandbox).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Shared behavior — timeouts
// ---------------------------------------------------------------------------

test.describe('timeouts', () => {
  test('default timeouts', async () => {
    const config = await resolveCLIConfigForMCP({}, emptyEnv);
    expect(config.timeouts.action).toBe(5000);
    expect(config.timeouts.navigation).toBe(60000);
    expect(config.timeouts.expect).toBe(5000);
  });

  test('config file timeouts override defaults', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    await fs.promises.writeFile(configFile, JSON.stringify({ timeouts: { action: 7000 } }));
    const config = await resolveCLIConfigForMCP({ config: configFile }, emptyEnv);
    expect(config.timeouts.action).toBe(7000);
    expect(config.timeouts.navigation).toBe(60000);
  });
});

// ---------------------------------------------------------------------------
// Shared behavior — viewport
// ---------------------------------------------------------------------------

test.describe('viewport', () => {
  test('headless sets default viewport 1280x720', async () => {
    const config = await resolveCLIConfigForMCP({ headless: true }, emptyEnv);
    expect(config.browser.contextOptions.viewport).toEqual({ width: 1280, height: 720 });
  });

  test('headed sets viewport to null', async () => {
    const config = await resolveCLIConfigForMCP({ headless: false }, emptyEnv);
    expect(config.browser.contextOptions.viewport).toBeNull();
  });

  test('explicit viewport is preserved', async () => {
    const config = await resolveCLIConfigForMCP({ headless: true, viewportSize: { width: 800, height: 600 } }, emptyEnv);
    expect(config.browser.contextOptions.viewport).toEqual({ width: 800, height: 600 });
  });

  test('config file viewport is preserved', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    const fileConfig: Config = {
      browser: { contextOptions: { viewport: { width: 640, height: 480 } } },
    };
    await fs.promises.writeFile(configFile, JSON.stringify(fileConfig));
    const config = await resolveCLIConfigForMCP({ config: configFile, headless: true }, emptyEnv);
    expect(config.browser.contextOptions.viewport).toEqual({ width: 640, height: 480 });
  });
});

test('config file preserves context media preferences', async ({}, testInfo) => {
  const configFile = testInfo.outputPath('config.json');
  const fileConfig: Config = {
    browser: {
      contextOptions: {
        colorScheme: 'dark',
        contrast: 'more',
        forcedColors: 'active',
        reducedMotion: 'reduce',
      },
    },
  };
  await fs.promises.writeFile(configFile, JSON.stringify(fileConfig));
  const config = await resolveCLIConfigForMCP({ config: configFile }, emptyEnv);
  expect(config.browser.contextOptions).toMatchObject(fileConfig.browser!.contextOptions!);
});

test.describe('device emulation', () => {
  test('--mobile defaults to a Chromium mobile device', async () => {
    const config = await resolveCLIConfigForMCP({ mobile: true }, emptyEnv);
    expect(config.browser.contextOptions.isMobile).toBe(true);
    expect(config.browser.contextOptions.userAgent).toContain('Pixel 10');
  });

  test('--mobile with a Chromium channel picks a Chromium mobile device', async () => {
    const config = await resolveCLIConfigForMCP({ mobile: true, browser: 'msedge' }, emptyEnv);
    expect(config.browser.contextOptions.isMobile).toBe(true);
    expect(config.browser.contextOptions.userAgent).toContain('Pixel 10');
  });

  test('--mobile with WebKit picks a WebKit mobile device', async () => {
    const config = await resolveCLIConfigForMCP({ mobile: true, browser: 'webkit' }, emptyEnv);
    expect(config.browser.contextOptions.isMobile).toBe(true);
    expect(config.browser.contextOptions.userAgent).toContain('iPhone');
  });

  test('explicit viewport still wins over --mobile', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1834' },
  }, async () => {
    const defaults = await resolveCLIConfigForMCP({ mobile: true }, emptyEnv);
    const config = await resolveCLIConfigForMCP({ mobile: true, viewportSize: { width: 800, height: 600 }, userAgent: 'custom-agent' }, emptyEnv);
    expect(config.browser.contextOptions.isMobile).toBe(true);
    expect(config.browser.contextOptions.viewport).toEqual({ width: 800, height: 600 });
    expect(config.browser.contextOptions.userAgent).toBe('custom-agent');
    const nextConfig = await resolveCLIConfigForMCP({ mobile: true }, emptyEnv);
    expect(nextConfig.browser.contextOptions).toEqual(defaults.browser.contextOptions);
  });

  test('--mobile via env var', async () => {
    const config = await resolveCLIConfigForMCP({}, { PLAYWRIGHT_MCP_MOBILE: '1' });
    expect(config.browser.contextOptions.isMobile).toBe(true);
    expect(config.browser.contextOptions.userAgent).toContain('Pixel 10');
  });

  test('--mobile is rejected with Firefox', async () => {
    await expect(resolveCLIConfigForMCP({ mobile: true, browser: 'firefox' }, emptyEnv))
        .rejects.toThrow('--mobile is not supported with the Firefox browser.');
  });

  test('invalid device options are rejected', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1834' },
  }, async () => {
    await expect(resolveCLIConfigForMCP({ mobile: true, device: 'iPhone 15' }, emptyEnv))
        .rejects.toThrow('Cannot use --mobile together with --device');
    await expect(resolveCLIConfigForMCP({ device: 'iPhone 99' }, emptyEnv))
        .rejects.toThrow('Unknown device "iPhone 99"');
    await expect(resolveCLIConfigForMCP({ device: 'iPhone 99', userAgent: 'custom-agent' }, emptyEnv))
        .rejects.toThrow('Unknown device "iPhone 99"');
  });
});

// ---------------------------------------------------------------------------
// Shared behavior — merge order and config file
// ---------------------------------------------------------------------------

test.describe('merge order', () => {
  test('cli overrides config file', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    const fileConfig: Config = {
      timeouts: { action: 1000 },
      browser: { contextOptions: { viewport: { width: 640, height: 480 } } },
    };
    await fs.promises.writeFile(configFile, JSON.stringify(fileConfig));
    const config = await resolveCLIConfigForMCP({ config: configFile, timeoutAction: 9999 }, emptyEnv);
    expect(config.timeouts.action).toBe(9999);
    expect(config.browser.contextOptions.viewport).toEqual({ width: 640, height: 480 });
  });

  test('config file values preserved when cli does not override', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    const fileConfig: Config = {
      network: { allowedOrigins: ['https://example.com'] },
      browser: { isolated: true },
    };
    await fs.promises.writeFile(configFile, JSON.stringify(fileConfig));
    const config = await resolveCLIConfigForMCP({ config: configFile }, emptyEnv) as any;
    expect(config.network?.allowedOrigins).toEqual(['https://example.com']);
    expect(config.browser.isolated).toBe(true);
  });

  test('INI config preserves string map values', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44719' },
  }, async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.ini');
    await fs.promises.writeFile(configFile, `
      secrets.PIN = "0123"
      secrets.ZERO = 0
      secrets.ENABLED = false
      browser.contextOptions.extraHTTPHeaders.X-Id = 42
      browser.cdpHeaders.X-Token = "007"
      browser.launchOptions.env.FOO = 1e3
      browser.remoteEndpoint.headers.X-Remote = 42
      timeouts.action = 12345
      browser.contextOptions.javaScriptEnabled = false
    `);
    const config = await resolveCLIConfigForMCP({ config: configFile }, emptyEnv);
    expect(config).toMatchObject({
      secrets: { PIN: '0123', ZERO: '0', ENABLED: 'false' },
      browser: {
        contextOptions: { extraHTTPHeaders: { 'X-Id': '42' }, javaScriptEnabled: false },
        cdpHeaders: { 'X-Token': '007' },
        launchOptions: { env: { FOO: '1e3' } },
        remoteEndpoint: { headers: { 'X-Remote': '42' } },
      },
      timeouts: { action: 12345 },
    });
  });

  test('config file paths resolve against the config dir, cli and env paths against cwd', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1836' },
  }, async ({}, testInfo) => {
    const configDir = testInfo.outputPath('config');
    await fs.promises.mkdir(configDir);
    const configFile = path.join(configDir, 'config.json');
    const fileConfig: Config = {
      outputDir: 'artifacts',
      browser: {
        userDataDir: 'profile',
        launchOptions: {
          executablePath: 'browser',
          tracesDir: 'traces',
          downloadsPath: 'downloads',
          artifactsDir: testInfo.outputPath('absolute-artifacts'),
        },
        contextOptions: {
          storageState: 'state.json',
          recordHar: { path: 'recording.har' },
          recordVideo: { dir: 'videos' },
          clientCertificates: [{ origin: 'https://example.com', certPath: 'cert.pem', keyPath: 'key.pem', pfxPath: 'cert.pfx' }],
        },
      },
    };
    await fs.promises.writeFile(configFile, JSON.stringify(fileConfig));
    const config = await resolveCLIConfigForMCP({ config: configFile }, emptyEnv);
    expect(config.outputDir).toBe(path.join(configDir, 'artifacts'));
    expect(config.browser).toMatchObject({
      userDataDir: path.join(configDir, 'profile'),
      launchOptions: {
        executablePath: path.join(configDir, 'browser'),
        tracesDir: path.join(configDir, 'traces'),
        downloadsPath: path.join(configDir, 'downloads'),
        artifactsDir: testInfo.outputPath('absolute-artifacts'),
      },
      contextOptions: {
        storageState: path.join(configDir, 'state.json'),
        recordHar: { path: path.join(configDir, 'recording.har') },
        recordVideo: { dir: path.join(configDir, 'videos') },
        clientCertificates: [{
          origin: 'https://example.com',
          certPath: path.join(configDir, 'cert.pem'),
          keyPath: path.join(configDir, 'key.pem'),
          pfxPath: path.join(configDir, 'cert.pfx'),
        }],
      },
    });

    const overridden = await resolveCLIConfigForMCP({
      config: configFile, outputDir: 'cli-output', executablePath: 'cli-browser',
    }, {
      PLAYWRIGHT_MCP_USER_DATA_DIR: 'env-profile',
      PLAYWRIGHT_MCP_STORAGE_STATE: 'env-state.json',
    });
    expect(overridden.outputDir).toBe(path.resolve('cli-output'));
    expect(overridden.browser.launchOptions.executablePath).toBe(path.resolve('cli-browser'));
    expect(overridden.browser.userDataDir).toBe(path.resolve('env-profile'));
    expect(overridden.browser.contextOptions.storageState).toBe(path.resolve('env-state.json'));
  });

  test('inline storage state in the config file is kept', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    const storageState = { cookies: [], origins: [] };
    await fs.promises.writeFile(configFile, JSON.stringify({ browser: { contextOptions: { storageState } } }));
    const config = await resolveCLIConfigForMCP({ config: configFile }, emptyEnv);
    expect(config.browser.contextOptions.storageState).toEqual(storageState);
  });

  test('symlinked config file resolves paths next to the real file', async ({}, testInfo) => {
    test.skip(process.platform === 'win32', 'Creating symlinks requires elevated privileges on Windows.');
    const realDir = testInfo.outputPath('real');
    const linkDir = testInfo.outputPath('link');
    await fs.promises.mkdir(realDir);
    await fs.promises.mkdir(linkDir);
    await fs.promises.writeFile(path.join(realDir, 'config.json'), JSON.stringify({ browser: { contextOptions: { storageState: 'state.json' } } }));
    await fs.promises.symlink(path.join(realDir, 'config.json'), path.join(linkDir, 'config.json'));
    const config = await resolveCLIConfigForMCP({ config: path.join(linkDir, 'config.json') }, emptyEnv);
    expect(config.browser.contextOptions.storageState).toBe(path.join(realDir, 'state.json'));
  });

  test('env overrides config file', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43038' },
  }, async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    await fs.promises.writeFile(configFile, JSON.stringify({ timeouts: { navigation: 1000 }, tabGroup: true }));
    const config = await resolveCLIConfigForMCP({ ...await parseCLIOptions([]), config: configFile }, {
      PLAYWRIGHT_MCP_TIMEOUT_NAVIGATION: '45000',
      PLAYWRIGHT_MCP_NO_TAB_GROUP: '1',
    });
    expect(config.timeouts.navigation).toBe(45000);
    expect(config.tabGroup).toBe(false);
  });

  test('cli overrides env', async () => {
    const config = await resolveCLIConfigForMCP({ ...await parseCLIOptions(['--no-tab-group']), timeoutAction: 3000, browser: 'firefox' }, {
      PLAYWRIGHT_MCP_TIMEOUT_ACTION: '9000',
      PLAYWRIGHT_MCP_BROWSER: 'webkit',
      PLAYWRIGHT_MCP_NO_TAB_GROUP: '0',
    });
    expect(config.timeouts.action).toBe(3000);
    expect(config.browser.browserName).toBe('firefox');
    expect(config.tabGroup).toBe(false);
  });

  test('file browser.cdpHeaders preserved when env unset', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    const fileConfig: Config = {
      browser: {
        cdpEndpoint: 'ws://example.invalid',
        cdpHeaders: { Authorization: 'Bearer token-from-file' },
      },
    };
    await fs.promises.writeFile(configFile, JSON.stringify(fileConfig));
    const config = await resolveCLIConfigForMCP({ config: configFile }, emptyEnv);
    expect(config.browser.cdpHeaders).toEqual({ Authorization: 'Bearer token-from-file' });
  });

  test('env browser.cdpHeaders overrides config file and preserves colons in values', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    const fileConfig: Config = {
      browser: {
        cdpEndpoint: 'ws://example.invalid',
        cdpHeaders: { Authorization: 'Bearer token-from-file' },
      },
    };
    await fs.promises.writeFile(configFile, JSON.stringify(fileConfig));
    const config = await resolveCLIConfigForMCP({ config: configFile }, {
      PLAYWRIGHT_MCP_CDP_HEADERS: 'X-Forwarded-Proto: value:with:colons',
    });
    expect(config.browser.cdpHeaders).toEqual({ 'X-Forwarded-Proto': 'value:with:colons' });
  });
});

// ---------------------------------------------------------------------------
// Shared behavior — validation
// ---------------------------------------------------------------------------

test.describe('validation', () => {
  test('isolated + userDataDir throws', async () => {
    await expect(resolveCLIConfigForMCP({ isolated: true, userDataDir: '/tmp/data' }, emptyEnv))
        .rejects.toThrow('Browser userDataDir is not supported in isolated mode.');
  });
});

// ---------------------------------------------------------------------------
// Output directory — fallback for unsuitable cwd, throw on explicit system dir
// ---------------------------------------------------------------------------

test('outputDir checks Windows directory writability once per session', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44138' },
}, ({}, testInfo) => {
  test.skip(process.platform !== 'win32', 'Windows directory permissions require a write probe.');
  const cwd = testInfo.outputPath('workspace');
  fs.mkdirSync(cwd);
  const options = { config: {}, cwd };
  const writeFile = mock.method(fs, 'writeFileSync');
  try {
    expect(outputDir(options)).toBe(path.join(cwd, '.playwright-mcp'));
    expect(outputDir(options)).toBe(path.join(cwd, '.playwright-mcp'));
    expect(writeFile.mock.callCount()).toBe(1);
    expect(outputDir({ config: {}, cwd })).toBe(path.join(cwd, '.playwright-mcp'));
    expect(writeFile.mock.callCount()).toBe(2);
  } finally {
    writeFile.mock.restore();
  }
});

test.describe('outputDir', () => {
  test.skip(process.platform === 'win32', 'POSIX-specific cases');

  test('falls back to tmpdir when cwd is /', () => {
    const result = outputDir({ config: {}, cwd: '/' });
    expect(result).toBe(path.join(os.tmpdir(), '.playwright-mcp'));
  });

  test('uses cwd-relative .playwright-mcp for normal cwd', ({}, testInfo) => {
    const cwd = testInfo.outputPath('workspace');
    fs.mkdirSync(cwd, { recursive: true });
    const result = outputDir({ config: {}, cwd });
    expect(result).toBe(path.join(cwd, '.playwright-mcp'));
  });

  test('uses .playwright-cli when skillMode is set', ({}, testInfo) => {
    const cwd = testInfo.outputPath('workspace');
    fs.mkdirSync(cwd, { recursive: true });
    const result = outputDir({ config: { skillMode: true }, cwd });
    expect(result).toBe(path.join(cwd, '.playwright-cli'));
  });

  test('skillMode falls back to tmpdir/.playwright-cli when cwd is /', () => {
    const result = outputDir({ config: { skillMode: true }, cwd: '/' });
    expect(result).toBe(path.join(os.tmpdir(), '.playwright-cli'));
  });

  test('explicit outputDir wins regardless of cwd', ({}, testInfo) => {
    const explicit = testInfo.outputPath('explicit');
    const result = outputDir({ config: { outputDir: explicit }, cwd: '/' });
    expect(result).toBe(explicit);
  });

  test('falls back to tmpdir when cwd is not writable', ({}, testInfo) => {
    const cwd = testInfo.outputPath('readonly');
    fs.mkdirSync(cwd, { recursive: true });
    fs.chmodSync(cwd, 0o500);
    try {
      const result = outputDir({ config: {}, cwd });
      expect(result).toBe(path.join(os.tmpdir(), '.playwright-mcp'));
    } finally {
      fs.chmodSync(cwd, 0o700);
    }
  });

  test('isSystemDirectory detects /', () => {
    expect(isSystemDirectory('/')).toBe(true);
    expect(isSystemDirectory('/tmp')).toBe(false);
    expect(isSystemDirectory(os.homedir())).toBe(false);
  });

  test('resolveCLIConfigForMCP throws when --output-dir is /', async () => {
    await expect(resolveCLIConfigForMCP({ outputDir: '/' }, emptyEnv))
        .rejects.toThrow(/--output-dir cannot point to a system directory/);
  });
});

// ---------------------------------------------------------------------------
// MCP-specific: headless platform default, timeout CLI options
// ---------------------------------------------------------------------------

test.describe('resolveCLIConfigForMCP', () => {
  test('headless defaults based on platform', async () => {
    const config = await resolveCLIConfigForMCP({}, emptyEnv);
    expect(config.browser.launchOptions.headless).toBeDefined();
  });

  test('cli timeout overrides defaults', async () => {
    const config = await resolveCLIConfigForMCP({ timeoutAction: 10000, timeoutNavigation: 30000, idleTimeout: 60000 }, emptyEnv);
    expect(config.timeouts.action).toBe(10000);
    expect(config.timeouts.navigation).toBe(30000);
    expect(config.timeouts.expect).toBe(5000);
    expect(config.timeouts.idle).toBe(60000);
  });

  test('idle timeout is unset by default and comes from the config file or env', async ({}, testInfo) => {
    expect((await resolveCLIConfigForMCP({}, emptyEnv)).timeouts.idle).toBeUndefined();

    const configFile = testInfo.outputPath('config.json');
    await fs.promises.writeFile(configFile, JSON.stringify({ timeouts: { idle: 1000 } }));
    expect((await resolveCLIConfigForMCP({ config: configFile }, emptyEnv)).timeouts.idle).toBe(1000);

    expect((await resolveCLIConfigForMCP({ config: configFile }, { ...emptyEnv, PLAYWRIGHT_MCP_IDLE_TIMEOUT: '2000' })).timeouts.idle).toBe(2000);
  });

  test('cli timeout overrides config file timeout', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    await fs.promises.writeFile(configFile, JSON.stringify({ timeouts: { action: 1000 } }));
    const config = await resolveCLIConfigForMCP({ config: configFile, timeoutAction: 9999 }, emptyEnv);
    expect(config.timeouts.action).toBe(9999);
  });
});

// ---------------------------------------------------------------------------
// CLI-specific: headless, isolated, userDataDir, extension, skillMode, snapshot
// ---------------------------------------------------------------------------

function resolveCLI(profilesDir: string, sessionName: string, options: any) {
  return resolveCLIConfigForCLI(profilesDir, sessionName, options, emptyEnv);
}

test.describe('resolveCLIConfigForCLI - headless and viewport', () => {
  test('headless by default', async ({}, testInfo) => {
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', {});
    expect(config.browser.launchOptions.headless).toBe(true);
  });

  test('--headed sets headless=false', async ({}, testInfo) => {
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { headed: true });
    expect(config.browser.launchOptions.headless).toBe(false);
  });

  test('headless viewport defaults to 1280x720', async ({}, testInfo) => {
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', {});
    expect(config.browser.contextOptions.viewport).toEqual({ width: 1280, height: 720 });
  });

  test('headed viewport defaults to null', async ({}, testInfo) => {
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { headed: true });
    expect(config.browser.contextOptions.viewport).toBeNull();
  });

  test('config file viewport is preserved', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    const fileConfig: Config = {
      browser: { contextOptions: { viewport: { width: 640, height: 480 } } },
    };
    await fs.promises.writeFile(configFile, JSON.stringify(fileConfig));
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { config: configFile });
    expect(config.browser.contextOptions.viewport).toEqual({ width: 640, height: 480 });
  });
});

test.describe('resolveCLIConfigForCLI - isolated and userDataDir', () => {
  test('defaults to isolated when no profile, persistent, userDataDir, or remoteEndpoint', async ({}, testInfo) => {
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', {});
    expect(config.browser.isolated).toBe(true);
  });

  test('not isolated when --profile is set', async ({}, testInfo) => {
    const profileDir = testInfo.outputPath('my-profile');
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { profile: profileDir });
    expect(config.browser.isolated).toBe(false);
    expect(config.browser.userDataDir).toBe(profileDir);
  });

  test('not isolated when --persistent is set', async ({}, testInfo) => {
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { persistent: true });
    expect(config.browser.isolated).toBe(false);
  });

  test('not isolated when --attach is set', async ({}, testInfo) => {
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { endpoint: 'ws://localhost:1234' });
    expect(config.browser.isolated).toBe(false);
  });

  test('not isolated when config file sets userDataDir', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    const userDataDir = testInfo.outputPath('custom-data');
    await fs.promises.writeFile(configFile, JSON.stringify({ browser: { userDataDir } }));
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { config: configFile });
    expect(config.browser.isolated).toBe(false);
    expect(config.browser.userDataDir).toBe(userDataDir);
  });

  test('auto userDataDir uses daemonProfilesDir with session and browser token', async ({}, testInfo) => {
    const profilesDir = testInfo.outputPath('profiles');
    const config = await resolveCLI(profilesDir, 'mysession', { persistent: true, browser: 'chrome' });
    expect(config.browser.userDataDir).toBe(path.resolve(profilesDir, 'ud-mysession-chrome'));
  });

  test('auto userDataDir uses browserName when no channel', async ({}, testInfo) => {
    const profilesDir = testInfo.outputPath('profiles');
    const config = await resolveCLI(profilesDir, 'default', { persistent: true, browser: 'firefox' });
    expect(config.browser.userDataDir).toBe(path.resolve(profilesDir, 'ud-default-firefox'));
  });

  test('auto userDataDir uses undefined token when no browser specified', async ({}, testInfo) => {
    const profilesDir = testInfo.outputPath('profiles');
    const config = await resolveCLI(profilesDir, 'default', { persistent: true });
    expect(config.browser.userDataDir).toBe(path.resolve(profilesDir, 'ud-default-chrome'));
  });

  test('no auto userDataDir when isolated', async ({}, testInfo) => {
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', {});
    expect(config.browser.isolated).toBe(true);
    expect(config.browser.userDataDir).toBeUndefined();
  });

  test('no auto userDataDir when --profile is set', async ({}, testInfo) => {
    const profileDir = testInfo.outputPath('my-profile');
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { profile: profileDir });
    expect(config.browser.userDataDir).toBe(profileDir);
  });

  test('no auto userDataDir when remoteEndpoint is set', async ({}, testInfo) => {
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { attach: 'ws://localhost:1234' });
    expect(config.browser.userDataDir).toBeUndefined();
  });
});

test.describe('resolveCLIConfigForCLI - timeouts', () => {
  test('config file timeouts override defaults', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    await fs.promises.writeFile(configFile, JSON.stringify({ timeouts: { action: 7000 } }));
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { config: configFile });
    expect(config.timeouts.action).toBe(7000);
    expect(config.timeouts.navigation).toBe(60000);
  });
});

test.describe('resolveCLIConfigForCLI - skillMode and snapshotMode', () => {
  test('skillMode is always set', async ({}, testInfo) => {
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', {});
    expect(config.skillMode).toBe(true);
  });

  test('snapshot mode is full', async ({}, testInfo) => {
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', {}) as any;
    expect(config.snapshot?.mode).toBe('full');
  });
});

test.describe('resolveCLIConfigForCLI - config file discovery', () => {
  test('explicit config file is used', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    await fs.promises.writeFile(configFile, JSON.stringify({ timeouts: { action: 3000 } }));
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { config: configFile });
    expect(config.timeouts.action).toBe(3000);
    expect(config.configFile).toBe(configFile);
  });

  test('cli overrides env', async ({}, testInfo) => {
    const config = await resolveCLIConfigForCLI(testInfo.outputPath('profiles'), 'default', { browser: 'firefox' }, {
      PLAYWRIGHT_MCP_BROWSER: 'webkit',
    });
    expect(config.browser.browserName).toBe('firefox');
  });

  test('merge order: config file < daemon overrides', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    const fileConfig: Config = {
      browser: { browserName: 'firefox' },
      timeouts: { action: 1000 },
    };
    await fs.promises.writeFile(configFile, JSON.stringify(fileConfig));
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { config: configFile, browser: 'webkit' });
    expect(config.browser.browserName).toBe('webkit');
    expect(config.timeouts.action).toBe(1000);
  });

  test('config file values preserved when cli does not override', async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    const fileConfig: Config = {
      network: { allowedOrigins: ['https://example.com'] },
    };
    await fs.promises.writeFile(configFile, JSON.stringify(fileConfig));
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { config: configFile }) as any;
    expect(config.network?.allowedOrigins).toEqual(['https://example.com']);
  });

  test('config file resolves relative paths against its directory', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1836' },
  }, async ({}, testInfo) => {
    const configDir = testInfo.outputPath('config');
    await fs.promises.mkdir(configDir);
    const configFile = path.join(configDir, 'config.json');
    await fs.promises.writeFile(configFile, JSON.stringify({ outputDir: 'artifacts', browser: { userDataDir: 'profile' } }));
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { config: configFile });
    expect(config.outputDir).toBe(path.join(configDir, 'artifacts'));
    expect(config.browser.userDataDir).toBe(path.join(configDir, 'profile'));
  });

  test('global config resolves relative paths against its directory', async ({}, testInfo) => {
    const fakeHome = testInfo.outputPath('home');
    const globalConfigDir = path.join(fakeHome, '.playwright');
    await fs.promises.mkdir(globalConfigDir, { recursive: true });
    await fs.promises.writeFile(path.join(globalConfigDir, 'cli.config.json'), JSON.stringify({ outputDir: 'artifacts', browser: { userDataDir: 'profile' } }));
    const config = await resolveCLIConfigForCLI(testInfo.outputPath('profiles'), 'default', {}, { PWTEST_CLI_GLOBAL_CONFIG: fakeHome });
    expect(config.outputDir).toBe(path.join(globalConfigDir, 'artifacts'));
    expect(config.browser.userDataDir).toBe(path.join(globalConfigDir, 'profile'));
  });
});

test.describe('resolveCLIConfigForCLI - extension', () => {
  test('attach target overlays replace inherited targets without dropping other settings', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-cli/issues/576' },
  }, async ({}, testInfo) => {
    const configFile = testInfo.outputPath('config.json');
    await fs.promises.writeFile(configFile, JSON.stringify({
      browser: { cdpEndpoint: 'extension://chrome/Profile 1' },
      extension: true,
      sessionColor: 'blue',
      background: false,
    }));
    const env = { PLAYWRIGHT_MCP_CDP_ENDPOINT: 'extension://chrome/Profile 2' };
    const inherited = await resolveCLIConfigForCLI(testInfo.outputPath('profiles'), 'work', { config: configFile, attach: true }, env);
    expect(inherited.browser.cdpEndpoint).toBe('extension://chrome/Profile 2');
    const disabled = await resolveCLIConfigForCLI(testInfo.outputPath('profiles'), 'work', { config: configFile, attach: true }, { PLAYWRIGHT_MCP_EXTENSION: 'false' });
    expect(disabled.extension).toBe(false);
    expect(disabled.browser.cdpEndpoint).toBeUndefined();
    const options = { config: configFile, attach: true, endpoint: 'named-browser' };
    const overridden = await resolveCLIConfigForCLI(testInfo.outputPath('profiles'), 'work', options, env);
    expect(overridden.browser.remoteEndpoint).toBe('named-browser');
    expect(overridden.browser.cdpEndpoint).toBeUndefined();
    expect(overridden.extension).toBe(false);
    expect(overridden.sessionColor).toBe('blue');
    expect(overridden.background).toBe(false);
    const extension = await resolveCLIConfigForCLI(testInfo.outputPath('profiles'), 'work', { config: configFile, attach: true, extension: true, browser: 'msedge' }, env);
    expect(extension.extension).toBe(true);
    expect(extension.browser.cdpEndpoint).toBeUndefined();
    expect(extension.browser.launchOptions.channel).toBe('msedge');
    const again = await resolveCLIConfigForCLI(testInfo.outputPath('profiles'), 'work', { config: configFile, attach: true }, env);
    expect(again.browser.cdpEndpoint).toBe(inherited.browser.cdpEndpoint);
    expect(options).toEqual({ config: configFile, attach: true, endpoint: 'named-browser' });
  });

  test('--extension disables isolated', async ({}, testInfo) => {
    const config = await resolveCLI(testInfo.outputPath('profiles'), 'default', { extension: true }) as any;
    expect(config.extension).toBe(true);
    expect(config.browser.isolated).toBe(false);
  });
});
