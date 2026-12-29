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

import { test, expect, retries, dumpTestTree, traceFrame } from './ui-mode-fixtures';
import type { WebSocketRoute } from './stable-test-runner';
import http from 'http';
import path from 'path';

test.describe.configure({ mode: 'parallel', retries });

test('should run global setup and teardown', async ({ runUITest }, testInfo) => {
  const { page, testProcess } = await runUITest({
    'playwright.config.ts': `
      import { defineConfig } from '@playwright/test';
      export default defineConfig({
        globalSetup: './globalSetup',
        globalTeardown: './globalTeardown.ts',
      });
    `,
    'globalSetup.ts': `
      import { basename } from "node:path";
      export default (config) => {
        console.log('\\n%%from-global-setup');
        console.log("setupOutputDir: " + basename(config.projects[0].outputDir));
      };
    `,
    'globalTeardown.ts': `
      export default (config) => {
        console.log('\\n%%from-global-teardown');
        console.log('%%' + JSON.stringify(config));
      };
    `,
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test('should work', async ({}) => {});
    `
  }, undefined, { additionalArgs: ['--output=foo'] });
  await page.getByTitle('Run all').click();
  await expect(page.getByTestId('status-line')).toHaveText('1/1 (100%) — 1 passed');

  await page.getByTitle('Toggle output').click();
  const output = page.getByTestId('output');
  await expect(output).toContainText('from-global-setup');
  await expect(output).toContainText('setupOutputDir: foo');
  await page.close();

  await expect.poll(() => testProcess.outputLines()).toContain('from-global-teardown');

  const teardownConfig = JSON.parse(testProcess.outputLines()[1]);
  expect(teardownConfig.projects[0].outputDir).toEqual(testInfo.outputPath('foo'));
});

test('should teardown on sigint', async ({ runUITest, nodeVersion }) => {
  test.skip(process.platform === 'win32', 'No sending SIGINT on Windows');
  test.skip(nodeVersion.major < 18);

  const { page, testProcess } = await runUITest({
    'playwright.config.ts': `
      import { defineConfig } from '@playwright/test';
      export default defineConfig({
        globalSetup: './globalSetup',
        globalTeardown: './globalTeardown.ts',
      });
    `,
    'globalSetup.ts': `
      export default () => console.log('\\n%%from-global-setup');
    `,
    'globalTeardown.ts': `
      export default () => console.log('\\n%%from-global-teardown');
    `,
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test('should work', async ({}) => {});
    `
  });
  await page.getByTitle('Run all').click();
  await expect(page.getByTestId('status-line')).toHaveText('1/1 (100%) — 1 passed');
  await page.getByTitle('Toggle output').click();
  await expect(page.getByTestId('output')).toContainText('from-global-setup');

  testProcess.process.kill('SIGINT');
  await expect.poll(() => testProcess.outputLines()).toEqual([
    'from-global-teardown',
  ]);
});

const testsWithSetup = {
  'playwright.config.ts': `
    import { defineConfig } from '@playwright/test';
    export default defineConfig({
      projects: [
        { name: 'setup', teardown: 'teardown', testMatch: 'setup.ts' },
        { name: 'test', testMatch: 'test.ts', dependencies: ['setup'] },
        { name: 'teardown', testMatch: 'teardown.ts' },
      ]
    });
  `,
  'setup.ts': `
    import { test, expect } from '@playwright/test';
    test('setup', async ({}) => {
      console.log('from-setup');
    });
  `,
  'test.ts': `
    import { test, expect } from '@playwright/test';
    test('test', async ({}) => {
      console.log('from-test');
    });
  `,
  'teardown.ts': `
    import { test, expect } from '@playwright/test';
    test('teardown', async ({}) => {
      console.log('from-teardown');
    });
  `,
};

test('should run setup and teardown projects (1)', async ({ runUITest }) => {
  const { page } = await runUITest(testsWithSetup);
  await page.getByText('Status:').click();
  await page.getByRole('checkbox', { name: 'setup' }).setChecked(false);
  await page.getByRole('checkbox', { name: 'teardown' }).setChecked(false);
  await page.getByRole('checkbox', { name: 'test' }).setChecked(false);

  await expect(page.getByTestId('project-filters')).toMatchAriaSnapshot(`
    - list:
      - listitem:
        - checkbox "setup"
      - listitem:
        - checkbox "test"
      - listitem:
        - checkbox "teardown"
  `);

  await page.getByTitle('Run all').click();

  await expect.poll(dumpTestTree(page)).toBe(`
    ▼ ✅ setup.ts
        ✅ setup
    ▼ ✅ teardown.ts
        ✅ teardown
    ▼ ✅ test.ts
        ✅ test
  `);

  await expect(page).toMatchAriaSnapshot(`
    - tree:
      - treeitem "[icon-check] setup.ts" [expanded]:
        - group:
          - treeitem ${/\[icon-check\] setup/}
      - treeitem "[icon-check] teardown.ts" [expanded]:
        - group:
          - treeitem ${/\[icon-check\] teardown/}
      - treeitem "[icon-check] test.ts" [expanded]:
        - group:
          - treeitem ${/\[icon-check\] test/}
  `);

  await page.getByTitle('Toggle output').click();
  await expect(page.getByTestId('output')).toContainText(`from-setup`);
  await expect(page.getByTestId('output')).toContainText(`from-test`);
  await expect(page.getByTestId('output')).toContainText(`from-teardown`);

  await expect(page.getByTestId('output')).toMatchAriaSnapshot(`
    - textbox "Terminal input"
  `);
});

test('should run setup and teardown projects (2)', async ({ runUITest }) => {
  const { page } = await runUITest(testsWithSetup);
  await page.getByText('Status:').click();
  await page.getByRole('checkbox', { name: 'setup' }).setChecked(false);
  await page.getByRole('checkbox', { name: 'teardown' }).setChecked(true);
  await page.getByRole('checkbox', { name: 'test' }).setChecked(true);

  await expect(page.getByTestId('project-filters')).toMatchAriaSnapshot(`
    - list:
      - listitem:
        - checkbox "setup"
      - listitem:
        - checkbox "test" [checked]
      - listitem:
        - checkbox "teardown" [checked]
  `);

  await page.getByTitle('Run all').click();

  await expect.poll(dumpTestTree(page)).toBe(`
    ▼ ✅ teardown.ts
        ✅ teardown
    ▼ ✅ test.ts
        ✅ test
  `);

  await expect(page).toMatchAriaSnapshot(`
    - tree:
      - treeitem "[icon-check] teardown.ts" [expanded]:
        - group:
          - treeitem ${/\[icon-check\] teardown/}
      - treeitem "[icon-check] test.ts" [expanded]:
        - group:
          - treeitem ${/\[icon-check\] test/}
  `);

  await page.getByTitle('Toggle output').click();
  await expect(page.getByTestId('output')).toContainText(`from-test`);
  await expect(page.getByTestId('output')).toContainText(`from-teardown`);
  await expect(page.getByTestId('output')).not.toContainText(`from-setup`);

  await expect(page.getByTestId('output')).toMatchAriaSnapshot(`
    - textbox "Terminal input"
  `);
});

test('should run setup and teardown projects (3)', async ({ runUITest }) => {
  const { page } = await runUITest(testsWithSetup);
  await page.getByText('Status:').click();
  await page.getByRole('checkbox', { name: 'setup' }).setChecked(false);
  await page.getByRole('checkbox', { name: 'teardown' }).setChecked(false);
  await page.getByRole('checkbox', { name: 'test' }).setChecked(true);

  await expect(page.getByTestId('project-filters')).toMatchAriaSnapshot(`
    - list:
      - listitem:
        - checkbox "setup"
      - listitem:
        - checkbox "test" [checked]
      - listitem:
        - checkbox "teardown"
  `);

  await page.getByTitle('Run all').click();

  await expect.poll(dumpTestTree(page)).toBe(`
    ▼ ✅ test.ts
        ✅ test
  `);

  await expect(page).toMatchAriaSnapshot(`
    - tree:
      - treeitem "[icon-check] test.ts" [expanded]:
        - group:
          - treeitem ${/\[icon-check\] test/}
  `);

  await page.getByTitle('Toggle output').click();
  await expect(page.getByTestId('output')).toContainText(`from-test`);
  await expect(page.getByTestId('output')).not.toContainText(`from-setup`);
  await expect(page.getByTestId('output')).not.toContainText(`from-teardown`);

  await expect(page.getByTestId('output')).toMatchAriaSnapshot(`
    - textbox "Terminal input"
  `);
});

test('should run part of the setup only', async ({ runUITest }) => {
  const { page } = await runUITest(testsWithSetup);
  await page.getByText('Status:').click();
  await page.getByRole('checkbox', { name: 'setup' }).setChecked(true);
  await page.getByRole('checkbox', { name: 'teardown' }).setChecked(true);
  await page.getByRole('checkbox', { name: 'test' }).setChecked(true);

  await expect(page.getByTestId('project-filters')).toMatchAriaSnapshot(`
    - list:
      - listitem:
        - checkbox "setup" [checked]
      - listitem:
        - checkbox "test" [checked]
      - listitem:
        - checkbox "teardown" [checked]
  `);

  await page.getByText('setup.ts').hover();
  await page.getByRole('treeitem', { name: 'setup.ts' }).getByRole('button', { name: 'Run' }).click();

  await expect.poll(dumpTestTree(page)).toBe(`
    ▼ ✅ setup.ts <=
        ✅ setup
    ▼ ✅ teardown.ts
        ✅ teardown
    ▼ ◯ test.ts
        ◯ test
  `);

  await expect(page).toMatchAriaSnapshot(`
    - tree:
      - treeitem "[icon-check] setup.ts" [expanded] [selected]:
        - button "Run"
        - button "Show source"
        - button "Watch"
        - group:
          - treeitem ${/\[icon-check\] setup/}
      - treeitem "[icon-check] teardown.ts" [expanded]:
        - group:
          - treeitem ${/\[icon-check\] teardown/}
      - treeitem "[icon-circle-outline] test.ts" [expanded]:
        - group:
          - treeitem "[icon-circle-outline] test"
  `);
});

for (const useWeb of [true, false]) {
  test.describe(`web-mode: ${useWeb}`, () => {
    test('should run teardown with SIGINT', async ({ runUITest, nodeVersion }) => {
      test.skip(process.platform === 'win32', 'No sending SIGINT on Windows');
      test.skip(nodeVersion.major < 18);
      const { page, testProcess } = await runUITest({
        'playwright.config.ts': `
          import { defineConfig } from '@playwright/test';
          export default defineConfig({
            globalTeardown: './globalTeardown.ts',
          });
        `,
        'globalTeardown.ts': `
          export default async () => {
            console.log('\\n%%from-global-teardown0000')
            await new Promise(f => setTimeout(f, 3000));
            console.log('\\n%%from-global-teardown3000')
          };
        `,
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('should work', async ({}) => {});
        `
      }, null, { useWeb });
      await page.getByTitle('Run all').click();
      await expect(page.getByTestId('status-line')).toHaveText('1/1 (100%) — 1 passed');
      await testProcess.kill('SIGINT');
      await expect.poll(() => testProcess.outputLines()).toEqual([
        'from-global-teardown0000',
        'from-global-teardown3000',
      ]);
    });

    test('should keep the trace viewer in a different origin than UI mode', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44358' } }, async ({ runUITest }) => {
      const { page } = await runUITest({
        'a.test.js': `
          import { test } from '@playwright/test';
          test('should work', async ({}) => {});
        `
      }, undefined, { useWeb });
      await expect(page.getByTitle('Run all')).toBeVisible();
      const url = new URL(page.url());
      expect(url.pathname).toBe('/trace/uiMode.html');

      // The trace viewer is in a frame from a different server, so it has a different origin.
      const traceViewer = traceFrame(page).locator('body');
      const traceViewerUrl = new URL(await traceViewer.evaluate(() => window.location.href));
      expect(traceViewerUrl.hostname).toBe(url.hostname);
      expect(traceViewerUrl.port).not.toBe(url.port);

      // Only the trace viewer server gives project files. They do not run as pages in its origin, and do not load in frames.
      const filePath = '/trace/file?path=' + encodeURIComponent(test.info().outputPath('a.test.js'));
      expect((await fetch(url.origin + filePath)).status).toBe(403);
      const fileResponse = await fetch(traceViewerUrl.origin + filePath);
      expect(fileResponse.status).toBe(200);
      expect(fileResponse.headers.get('content-security-policy')).toBe('sandbox');
      expect((await fetch(traceViewerUrl.origin + filePath, { headers: { 'sec-fetch-dest': 'iframe' } })).status).toBe(403);

      // UI mode has no service worker, and the trace viewer origin cannot connect to the WebSocket.
      expect(await page.evaluate(() => navigator.serviceWorker.getRegistrations().then(r => r.length))).toBe(0);
      const webSocket = await traceViewer.evaluate(async (body, wsUrl) => {
        return await new Promise(f => {
          const ws = new WebSocket(wsUrl);
          ws.onopen = () => f('open');
          ws.onerror = () => f('error');
        });
      }, `${url.origin.replace('http', 'ws')}/ws`);
      expect(webSocket).toBe('error');

      // A sandboxed page has the "null" origin and cannot connect to the WebSocket.
      const sandboxedWebSocket = await page.evaluate(async () => {
        const iframe = document.createElement('iframe');
        iframe.setAttribute('sandbox', 'allow-scripts');
        iframe.srcdoc = `<script>
          const ws = new WebSocket(${JSON.stringify(new URL('../ws', location.href).toString().replace('http', 'ws'))});
          ws.onopen = () => parent.postMessage('open', '*');
          ws.onerror = () => parent.postMessage('error', '*');
        </` + `script>`;
        const result = new Promise(f => window.addEventListener('message', event => {
          if (event.source === iframe.contentWindow)
            f(event.data);
        }));
        document.body.appendChild(iframe);
        return await result;
      });
      expect(sandboxedWebSocket).toBe('error');

      const sockets: WebSocketRoute[] = [];
      await page.routeWebSocket('**/ws', ws => {
        sockets.push(ws);
        ws.connectToServer();
      });
      await page.reload();
      await expect(page.getByTitle('Run all')).toBeVisible();
      await sockets[0].close();
      await expect(page.getByText('UI Mode disconnected')).toBeVisible();
      await page.getByRole('link', { name: 'Reload the page' }).click();
      await expect(page).toHaveURL(url.toString());
      await page.getByTitle('Run all').click();
      await expect(page.getByTestId('status-line')).toHaveText('1/1 (100%) — 1 passed');
    });
  });
}

for (const allowedHosts of [undefined, 'devbox']) {
  test(`should refuse unknown host names on all interfaces ${allowedHosts ? 'with' : 'without'} --ui-allowed-hosts`, async ({ runUITest }) => {
    const { page } = await runUITest({
      'a.test.js': `
        import { test } from '@playwright/test';
        test('should work', async ({}) => {});
      `
    }, undefined, { useWeb: true, additionalArgs: ['--ui-host=0.0.0.0', ...(allowedHosts ? [`--ui-allowed-hosts=${allowedHosts}`] : [])] });
    await expect(page.getByTitle('Run all')).toBeVisible();
    const status = async (url: URL, host: string) => await new Promise((resolve, reject) => {
      http.get(url, { headers: { host } }, response => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });
    // The UI mode server and the trace viewer server.
    const traceViewerUrl = await traceFrame(page).locator('body').evaluate(() => window.location.href);
    for (const url of [new URL(page.url()), new URL(traceViewerUrl)]) {
      expect(await status(url, url.host)).toBe(200);
      expect(await status(url, `evil.com:${url.port}`)).toBe(403);
      expect(await status(url, `devbox:${url.port}`)).toBe(allowedHosts ? 200 : 403);
    }
  });
}

test('should restart webserver on reload', async ({ runUITest }) => {
  const SIMPLE_SERVER_PATH = path.join(__dirname, 'assets', 'simple-server.js');
  const port = test.info().workerIndex * 2 + 10500;

  const { page } = await runUITest({
    'playwright.config.ts': `
      import { defineConfig } from '@playwright/test';
      export default defineConfig({
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
          port: ${port},
          reuseExistingServer: false,
        },
      });
    `,
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test('should work', async ({ page }) => {
        await page.goto('http://localhost:${port}/hello');
      });
    `
  }, { DEBUG: 'pw:webserver' });
  await page.getByTitle('Run all').click();
  await expect(page.getByTestId('status-line')).toHaveText('1/1 (100%) — 1 passed');

  await page.getByTitle('Toggle output').click();
  await expect(page.getByTestId('output')).toContainText('[WebServer] listening');

  await page.getByTitle('Clear output').click();
  await expect(page.getByTestId('output')).not.toContainText('[WebServer] listening');

  await page.getByTitle('Reload').click();
  await expect(page.getByTestId('output')).toContainText('[WebServer] listening');
  await expect(page.getByTestId('output')).not.toContainText('set reuseExistingServer:true');

  await page.getByTitle('Run all').click();
  await expect(page.getByTestId('status-line')).toHaveText('1/1 (100%) — 1 passed');
});
