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
import { browserTest, expect } from '../config/browserTest';

// With --ui-host, the user opens UI mode in any browser. The browser tells the server where a page load comes from,
// so these tests run in all browsers. The other tests of UI mode are in tests/playwright-test.
const test = browserTest.extend<{
  // Starts UI mode, but does not open it. Global setup writes the file.
  startUIMode: (options?: { port?: number }) => Promise<{ address: string, globalSetupFile: string }>,
}>({
  startUIMode: async ({ childProcess }, use, testInfo) => {
    await use(async ({ port = 0 } = {}) => {
      const globalSetupFile = testInfo.outputPath('global-setup.txt');
      const files = {
        // The default output folder is next to package.json.
        'package.json': `{ "name": "test-project" }`,
        'playwright.config.ts': `
          import { defineConfig } from '@playwright/test';
          export default defineConfig({ globalSetup: './globalSetup' });
        `,
        'globalSetup.ts': `
          import fs from 'fs';
          export default () => fs.writeFileSync(${JSON.stringify(globalSetupFile)}, '');
        `,
        'a.test.ts': `
          import { test } from '@playwright/test';
          test('should work', () => {});
        `,
      };
      for (const [name, content] of Object.entries(files))
        await fs.promises.writeFile(testInfo.outputPath(name), content);
      const uiMode = childProcess({
        command: ['node', path.join(__dirname, '../../packages/playwright/cli.js'), 'test', '--ui-host=127.0.0.1', `--ui-port=${port}`, '--workers=1'],
        env: { PLAYWRIGHT_TRANSFORM_CACHE_DIR: testInfo.outputPath('transform-cache') },
        cwd: testInfo.outputPath(),
      });
      await uiMode.waitForOutput('Listening on');
      return { address: uiMode.output.match(/Listening on (http:\/\/[^\s]+)/)![1], globalSetupFile };
    });
  },
});

test.skip(process.env.PW_CLOCK === 'frozen');
test.slow();

for (const from of ['port', 'host']) {
  test(`UI-001 should refuse a link from another ${from}`, async ({ page, server, startUIMode }) => {
    const { address, globalSetupFile } = await startUIMode();
    // UI mode is on 127.0.0.1.
    const prefix = from === 'port' ? server.CROSS_PROCESS_PREFIX : server.PREFIX;
    for (const url of [address + '/', address + '/ui/']) {
      server.setContent('/link.html', `<a href="${url}">UI mode</a>`, 'text/html');
      await page.goto(prefix + '/link.html');
      const [response] = await Promise.all([
        page.waitForResponse(url),
        page.getByRole('link', { name: 'UI mode' }).click(),
      ]);
      expect(response.status()).toBe(403);
      await expect(page).toHaveURL(url);
      await expect(page.getByText('paste its address into the address bar')).toBeVisible();
    }
    expect(fs.existsSync(globalSetupFile)).toBe(false);

    // The user opens the same address.
    await page.goto(address);
    await expect.poll(() => fs.existsSync(globalSetupFile)).toBe(true);
  });
}

test('UI-002 should refuse a frame in another page', async ({ page, server, startUIMode }) => {
  const { address, globalSetupFile } = await startUIMode();
  server.setContent('/frame.html', `<iframe src="${address}"></iframe>`, 'text/html');
  await page.goto(server.CROSS_PROCESS_PREFIX + '/frame.html');
  await expect(page.frameLocator('iframe').getByText('paste its address into the address bar')).toBeVisible();
  expect(fs.existsSync(globalSetupFile)).toBe(false);
});

test('UI-003 should let the user open the address and reload the page', async ({ page, startUIMode }) => {
  const { address } = await startUIMode();
  await page.goto(address);
  await expect(page).toHaveURL(address + '/ui/?isUnderTest=true');

  const runTestAndExpectViewer = async () => {
    await page.getByTestId('test-tree').getByText('should work').click();
    await page.getByTitle('Run all').click();
    await expect(page.getByTestId('status-line')).toHaveText('1/1 (100%) — 1 passed');
    // The trace viewer has its own server on another port of the same host.
    await expect(page.frameLocator('iframe[name=trace-viewer]').getByRole('tab', { name: 'Actions' })).toBeVisible();
  };
  await runTestAndExpectViewer();
  await page.reload();
  await runTestAndExpectViewer();
});

test('UI-004 should not go through the service worker of a trace viewer that used the same port', async ({ page, server, startUIMode, childProcess }) => {
  const showTrace = childProcess({
    command: ['node', path.join(__dirname, '../../packages/playwright-core/cli.js'), 'show-trace', '--host=127.0.0.1', '--port=0'],
  });
  await showTrace.waitForOutput('Listening on');
  const showTraceAddress = showTrace.output.match(/Listening on (http:\/\/[^\s]+)/)![1];
  await page.goto(showTraceAddress);
  await expect(page.locator('.drop-target')).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await page.goto('about:blank');
  await showTrace.kill();

  const { address, globalSetupFile } = await startUIMode({ port: +new URL(showTraceAddress).port });
  expect(address).toBe(showTraceAddress);
  // The page of UI mode, without the redirect from the root address.
  const redirect = await fetch(address, { redirect: 'manual' });
  const url = new URL(redirect.headers.get('location')!, address).href;
  server.setContent('/link.html', `<a href="${url}">UI mode</a>`, 'text/html');
  await page.goto(server.PREFIX + '/link.html');
  const [response] = await Promise.all([
    page.waitForResponse(url),
    page.getByRole('link', { name: 'UI mode' }).click(),
  ]);
  expect(response.fromServiceWorker()).toBe(false);
  expect(response.status()).toBe(403);
  await expect(page.getByText('paste its address into the address bar')).toBeVisible();
  expect(fs.existsSync(globalSetupFile)).toBe(false);
});

test('UI-005 should not serve the trace viewer', async ({ startUIMode }) => {
  const { address } = await startUIMode();
  expect((await fetch(address + '/trace/index.html')).status).toBe(404);
  expect((await fetch(address + '/trace/sw.bundle.js')).status).toBe(404);
  expect((await fetch(address + '/ui/')).status).toBe(200);
});
