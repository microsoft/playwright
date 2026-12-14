/**
 * Copyright 2017 Google Inc. All rights reserved.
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

import { playwrightTest as it, expect } from '../config/browserTest';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { kTargetClosedErrorMessage } from '../config/errors';

it('BT-004 should reject all promises when browser is closed', async ({ browserType }) => {
  const browser = await browserType.launch();
  const page = await (await browser.newContext()).newPage();
  let error: Error | undefined;
  const neverResolves = page.evaluate(() => new Promise(r => {})).catch(e => error = e);
  await page.evaluate(() => new Promise(f => window.builtins.setTimeout(f, 0)));
  await browser.close();
  await neverResolves;
  // WebKit under task-set -c 1 is giving browser, rest are giving target.
  expect(error!.message).toContain(' closed');
});

it('BT-005 should throw if userDataDir option is passed', async ({ browserType }) => {
  let waitError: Error | undefined;
  await browserType.launch({ userDataDir: 'random-path' } as any).catch(e => waitError = e);
  expect(waitError!.message).toContain('userDataDir option is not supported in `browserType.launch`. Use `browserType.launchPersistentContext` instead');
});

it('BT-006 should throw if userDataDir is passed as an argument', async ({ browserType }) => {
  let waitError: Error | undefined;
  await browserType.launch({ args: ['--user-data-dir=random-path', '--profile=random-path'] } as any).catch(e => waitError = e);
  expect(waitError!.message).toContain(`Pass userDataDir parameter to 'browserType.launchPersistentContext`);
});

it('BT-007 should throw if port option is passed', async ({ browserType }) => {
  const error = await browserType.launch({ port: 1234 } as any).catch(e => e);
  expect(error!.message).toContain('Cannot specify a port without launching as a server.');
});

it('BT-008 should throw if port option is passed for persistent context', async ({ browserType }) => {
  const error = await browserType.launchPersistentContext('foo', { port: 1234 } as any).catch(e => e);
  expect(error!.message).toContain('Cannot specify a port without launching as a server.');
});

it('BT-009 should throw if page argument is passed', async ({ browserType, browserName, isBidi }) => {
  it.skip(browserName === 'firefox' && !isBidi);

  let waitError: Error | undefined;
  await browserType.launch({ args: ['http://example.com'] }).catch(e => waitError = e);
  expect(waitError!.message).toContain('can not specify page');
});

it('BT-010 should reject if launched browser fails immediately', async ({ mode, browserType, asset, channel }) => {
  const error = await browserType.launch({ executablePath: asset('dummy_bad_browser_executable.js') }).catch(e => e);
  if (channel === 'webkit-wsl')
    expect(error.message).toContain('Failed to launch');
  else
    expect(error.message).toMatch(/(spawn UNKNOWN|spawn EFTYPE|Browser logs:)/gim);
});

it('BT-011 should reject if executable path is invalid', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44724' } }, async ({ browserType, browserName, mode, childProcess, createUserDataDir }) => {
  let waitError: Error | undefined;
  await browserType.launch({ executablePath: 'random-invalid-path' }).catch(e => waitError = e);
  expect(waitError!.message).toContain('Failed to launch');

  const tmpDir = await createUserDataDir();
  const child = childProcess({
    command: ['node', '-e', `
      require('playwright-core')[${JSON.stringify(browserName)}].launch({ executablePath: 'random-invalid-path' })
          .catch(error => console.log(error.message));
    `],
    env: { TMPDIR: tmpDir, TMP: tmpDir, TEMP: tmpDir },
  });
  await child.cleanExit();
  expect(child.stdout).toContain('Failed to launch');
  expect(await fs.promises.readdir(tmpDir)).toEqual([]);
});

it('BT-012 should handle timeout', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44724' } }, async ({ browserType, browserName, mode, childProcess, createUserDataDir }) => {
  it.skip(mode !== 'default');

  const options: any = { timeout: 5000, __testHookBeforeCreateBrowser: () => new Promise(f => setTimeout(f, 6000)) };
  const error = await browserType.launch(options).catch(e => e);
  expect(error!.message).toContain(`Timeout 5000ms exceeded.`);
  expect(error!.message).toContain(`<launching>`);
  expect(error!.message).toContain(`<launched> pid=`);

  const tmpDir = await createUserDataDir();
  const child = childProcess({
    command: ['node', '-e', `
      const playwright = require('playwright-core');
      const fs = require('fs');
      const stat = fs.stat;
      fs.stat = (file, ...args) => {
        if (file === 'stall-executable')
          console.log('checking executable');
        else
          stat(file, ...args);
      };
      playwright[${JSON.stringify(browserName)}].launch({ executablePath: 'stall-executable', timeout: 1000 })
          .catch(error => console.log(error.message));
    `],
    env: { TMPDIR: tmpDir, TMP: tmpDir, TEMP: tmpDir },
  });
  await child.cleanExit();
  expect(child.stdout).toContain('checking executable');
  expect(child.stdout).toContain('Timeout 1000ms exceeded.');
  expect(await fs.promises.readdir(tmpDir)).toEqual([]);
});

it('BT-013 should handle exception and report launch log', async ({ browserType, mode }) => {
  it.skip(mode !== 'default');

  const e = new Error('Dummy');
  const options = { __testHookBeforeCreateBrowser: () => { throw e; }, timeout: 15000 };
  const error = await browserType.launch(options).catch(e => e);
  expect(error.message).toContain('Dummy');
  expect(error.message).toContain('<launching>');
});

it('BT-014 should accept objects as options', async ({ mode,   browserType }) => {
  // @ts-expect-error process is not a real option.
  const browser = await browserType.launch({ process });
  await browser.close();
});

it('BT-015 should fire close event for all contexts', async ({ browserType }) => {
  const browser = await browserType.launch();
  const context = await browser.newContext();
  let closed = false;
  context.on('close', () => closed = true);
  await browser.close();
  expect(closed).toBe(true);
});

it('BT-016 should be callable twice', async ({ browserType }) => {
  const browser = await browserType.launch();
  await Promise.all([
    browser.close(),
    browser.close(),
  ]);
  await browser.close();
});

it('BT-017 should allow await using', async ({ browserType, nodeVersion }) => {
  it.skip(nodeVersion.major < 18);

  let b: Browser;
  let c: BrowserContext;
  let p: Page;
  {
    await using browser = await browserType.launch();
    b = browser;
    {
      await using context = await browser.newContext();
      c = context;
      {
        await using page = await context.newPage();
        p = page;
      }
      expect(p.isClosed()).toBeTruthy();
    }
    expect(await c.clearCookies().catch(e => e.message)).toContain(kTargetClosedErrorMessage);
  }
  expect(b.isConnected()).toBeFalsy();
});
