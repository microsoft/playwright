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

import { test, expect, retries, traceFrame } from './ui-mode-fixtures';
import path from 'path';

test.describe.configure({ mode: 'parallel', retries });

test('should print load errors', async ({ runUITest }) => {
  const { page } = await runUITest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('syntax error', () => {
        await 1;
      });
    `,
  });
  await page.getByTitle('Toggle output').click();
  await expect(page.getByTestId('output')).toContainText(/Unexpected reserved word 'await'|"await" can only be used inside an "async" function/);
});

test('should work after theme switch', async ({ runUITest, writeFiles }) => {
  const { page } = await runUITest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('syntax error', async () => {
        console.log('Hello world 1');
      });
    `,
  });
  await page.getByTitle('Toggle output').click();
  await page.getByTitle('Run all').click();
  await expect(page.getByTestId('output')).toContainText(`Hello world 1`);

  await page.getByText('Settings', { exact: true }).click();
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('Dark mode');
  await writeFiles({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('syntax error', async () => {
        console.log('Hello world 2');
      });
    `,
  });
  await page.getByTitle('Run all').click();
  await expect(page.getByTestId('output')).toContainText(`Hello world 2`);
});

test('should print buffers', async ({ runUITest }) => {
  const { page } = await runUITest({
    'a.test.ts': `
      import { test } from '@playwright/test';
      import { PassThrough } from 'stream';
      test('print', () => {
        const writable = new PassThrough();
        writable.pipe(process.stdout);
        const red = Buffer.from('G1szMW1IRUxMTxtbMzlt', 'base64');
        writable.write(red);
      });
    `,
  });
  await page.getByTitle('Toggle output').click();
  await page.getByTitle('Run all').click();
  await expect(page.getByTestId('output')).toContainText('HELLO');
});

test('should show console messages for test', async ({ runUITest }, testInfo) => {
  const { page } = await runUITest({
    'a.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('print', async ({ page }) => {
        await page.evaluate(() => console.log('page message'));
        console.log('node message');
        await page.waitForTimeout(500);
        await page.evaluate(() => console.error('page error'));
        console.error('node error');
        console.log('Colors: \x1b[31mRED\x1b[0m \x1b[32mGREEN\x1b[0m');
      });
    `,
  });
  await page.getByTitle('Run all').click();
  await traceFrame(page).getByText('Console').click();
  await page.getByText('print').click();

  await expect(traceFrame(page).locator('.console-tab .console-line-message')).toHaveText([
    'page message',
    'node message',
    'page error',
    'node error',
    'Colors: RED GREEN',
  ]);

  await expect(traceFrame(page).locator('.console-tab .console-source')).toHaveText([
    'page',
    'test',
    'page',
    'test',
    'test',
  ]);

  await expect.soft(traceFrame(page).getByText('RED', { exact: true })).toHaveCSS('color', 'rgb(205, 49, 49)');
  await expect.soft(traceFrame(page).getByText('GREEN', { exact: true })).toHaveCSS('color', 'rgb(0, 188, 0)');
});

test('should collapse repeated console messages for test', async ({ runUITest }) => {
  const { page } = await runUITest({
    'a.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('print test', async ({ page }) => {
        await page.evaluate(() => {
          console.log('page message')
          for (let i = 0; i < 10; ++i)
            console.log('page message')
        });
        await page.waitForTimeout(3000);
        for (let i = 0; i < 10; ++i)
          console.log('node message')
        await page.evaluate(async () => {
          await new Promise(resolve => {
            for (let i = 0; i < 10; ++i)
              console.log('page message')
            window.builtins.setTimeout(() => {
              for (let i = 0; i < 10; ++i)
                console.log('page message')
              resolve()
            }, 1500)
          })
        });
      });
    `,
  });
  await page.getByRole('treeitem', { name: 'print test' }).dblclick();
  await expect(traceFrame(page).getByTestId('workbench-run-status')).toContainText('Passed');

  await traceFrame(page).getByRole('tab', { name: 'Console' }).click();
  await expect(traceFrame(page).getByRole('tabpanel', { name: 'Console' })).toMatchAriaSnapshot(`
    - tabpanel "Console":
      - listbox:
        - option /page message/
        - option /10 page message/
        - option /10 node message/
        - option /10 page message/
        - option /10 page message/
  `);
});

test('should format console messages in page', async ({ runUITest }, testInfo) => {
  const { page } = await runUITest({
    'a.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('print', async ({ page }) => {
        await page.evaluate(async () => {
          console.log('Object %O', { a: 1 });
          console.log('Date %o', new Date());
          console.log('Regex %o', /a/);
          console.log('Number %f', -0, 'one', 2);
          console.log('Download the %cReact DevTools%c for a better development experience: %chttps://fb.me/react-devtools', 'font-weight:bold;color:red;outline:blue', '', 'color: blue; text-decoration: underline');
          console.log('Array', 'of', 'values');
          await fetch('http://localhost:9889');
        });
      });
    `,
  });
  await page.getByTitle('Run all').click();
  await traceFrame(page).getByText('Console').click();
  await page.getByText('print').click();

  await expect(traceFrame(page).locator('.console-tab .console-line-message')).toHaveText([
    'Object {a: 1}',
    /Date.*/,
    'Regex /a/',
    'Number 0 one 2',
    'Download the React DevTools for a better development experience: https://fb.me/react-devtools',
    'Array of values',
    'Failed to load resource: net::ERR_CONNECTION_REFUSED',
  ]);

  await expect(traceFrame(page).locator('.console-tab')).toMatchAriaSnapshot(`
    - listbox:
      - option /<anonymous>:\\d+ Object/
      - option /<anonymous>:\\d+ Date/
      - option /<anonymous>:\\d+ Regex/
      - option /<anonymous>:\\d+ Number 0 one 2/
      - option /<anonymous>:\\d+ Download the React DevTools/
      - option /<anonymous>:\\d+ Array of values/
      - option /Failed to load resource/
  `);

  const label = traceFrame(page).getByText('React DevTools');
  await expect(label).toHaveCSS('color', 'rgb(255, 0, 0)');
  await expect(label).toHaveCSS('font-weight', '700');
  // blue should not be used, should inherit color red.
  await expect(label).toHaveCSS('outline-color', 'rgb(255, 0, 0)');

  const link = traceFrame(page).getByText('https://fb.me/react-devtools');
  await expect(link).toHaveCSS('color', 'rgb(0, 0, 255)');
  await expect(link).toHaveCSS('text-decoration-color', 'rgb(0, 0, 255)');
  await expect(link).toHaveCSS('text-decoration-style', 'solid');
  await expect(link).toHaveCSS('text-decoration-line', 'none');
});

test('should stream console messages live', async ({ runUITest }) => {
  const { page } = await runUITest({
    'a.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('print', async ({ page }) => {
        await page.setContent('<button>Click me</button>');
        const button = page.getByRole('button', { name: 'Click me' });
        await button.evaluate(node => node.addEventListener('click', () => {
          window.builtins.setTimeout(() => { console.log('I was clicked'); }, 1000);
        }));
        console.log('I was logged');
        await button.click();
        await page.locator('#not-there').waitFor();
      });
    `,
  });
  await page.getByTitle('Run all').click();
  await traceFrame(page).getByText('Console').click();
  await page.getByText('print').click();

  await expect(traceFrame(page).locator('.console-tab .console-line-message')).toHaveText([
    'I was logged',
    'I was clicked',
  ]);
  await page.getByTestId('stop-button').click();
});

test('should print beforeAll console messages once', async ({ runUITest }, testInfo) => {
  const { page } = await runUITest({
    'a.spec.ts': `
      import { test, expect } from '@playwright/test';
      test.beforeAll(() => {
        console.log('before all log');
      });
      test('print', ({}) => {
        console.log('test log');
      });
    `,
  });
  await page.getByTitle('Run all').click();
  await traceFrame(page).getByText('Console').click();
  await page.getByText('print').click();
  await expect(page.getByTestId('status-line')).toHaveText('1/1 (100%) — 1 passed');
  await expect(traceFrame(page).locator('.console-tab .console-line-message')).toHaveText([
    'before all log',
    'test log',
  ]);
});

test('should print web server output', async ({ runUITest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  const serverPath = path.join(__dirname, 'assets', 'simple-server.js');
  const { page } = await runUITest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server', async ({baseURL, page}) => {
        expect(baseURL).toBe('http://localhost:${port}');
      });
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(serverPath)} ${port}',
          port: ${port},
          stdout: 'pipe',
          stderr: 'pipe',
        }
      };
    `,
  });
  await page.getByTitle('Toggle output').click();
  await expect(page.getByTestId('output')).toContainText('output from server');
  await expect(page.getByTestId('output')).toContainText('error from server');
});

test('should decode buffers written to stdout as utf-8 in the console tab', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45157' } }, async ({ runUITest }) => {
  const { page } = await runUITest({
    'a.spec.ts': `
      import { test } from '@playwright/test';
      test('print', () => {
        process.stdout.write(Buffer.from('Привет, 你好, café 🎭'));
      });
    `,
  });
  await page.getByRole('treeitem', { name: 'print' }).dblclick();
  await expect(page.getByTestId('status-line')).toHaveText('1/1 (100%) — 1 passed');
  await traceFrame(page).getByRole('tab', { name: 'Console' }).click();
  await expect(traceFrame(page).locator('.console-tab .console-line-message')).toHaveText('Привет, 你好, café 🎭');
});

test('should decode buffers written to stdout as utf-8 in the output pane', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45157' } }, async ({ runUITest }) => {
  const { page } = await runUITest({
    'playwright.config.ts': `
      export default { globalSetup: './globalSetup' };
    `,
    'globalSetup.ts': `
      export default () => {
        process.stdout.write(Buffer.from('Привет, café'));
      };
    `,
    'a.spec.ts': `
      import { test } from '@playwright/test';
      test('pass', () => {});
    `,
  });
  await page.getByTitle('Toggle output').click();
  await expect(page.getByTestId('output')).toContainText('Привет, café');
});
