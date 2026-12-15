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

import colors from 'colors/safe';
import { test, expect } from './playwright-test-fixtures';

for (const useIntermediateMergeReport of [false, true] as const) {
  test.describe(`${useIntermediateMergeReport ? 'merged' : 'created'}`, () => {
    test.use({ useIntermediateMergeReport });

    test('render expected', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            expect(1).toBe(1);
          });
        `,
      }, { reporter: 'dot' });
      expect(result.rawOutput).toContain(colors.green('·'));
      expect(result.exitCode).toBe(0);
    });

    test('render unexpected', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            expect(1).toBe(0);
          });
        `,
      }, { reporter: 'dot' });
      expect(result.rawOutput).toContain(colors.red('F'));
      expect(result.exitCode).toBe(1);
    });

    test('render unexpected after retry', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            expect(1).toBe(0);
          });
        `,
      }, { retries: 3, reporter: 'dot' });
      const text = result.output;
      expect(text).toContain('×××F');
      expect(result.rawOutput).toContain(colors.red('F'));
      expect(result.exitCode).toBe(1);
    });

    test('render flaky', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}, testInfo) => {
            expect(testInfo.retry).toBe(3);
          });
        `,
      }, { retries: 3, reporter: 'dot' });
      const text = result.output;
      expect(text).toContain('×××±');
      expect(result.rawOutput).toContain(colors.yellow('±'));
      expect(text).toContain('1 flaky');
      expect(text).toContain('Retry #1');
      expect(result.exitCode).toBe(0);
    });

    test('should work from config', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'playwright.config.ts': `
          export default { reporter: 'dot' };
        `,
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            expect(1).toBe(1);
          });
        `,
      }, { reporter: 'dot' });
      expect(result.rawOutput).toContain(colors.green('·'));
      expect(result.exitCode).toBe(0);
    });

    test('render 243 tests in rows by 80', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          for (let i = 0; i < 243; i++) {
            test('test' + i, () => {});
          }
        `,
      }, { reporter: 'dot' });
      expect(result.exitCode).toBe(0);
      expect(result.rawOutput).toContain(
          colors.green('·').repeat(80) + '\n' +
          colors.green('·').repeat(80) + '\n' +
          colors.green('·').repeat(80) + '\n' +
          colors.green('·').repeat(3));
    });

    test('preserve UTF-8 split across stdout and stderr buffers without colors', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44782' } }, async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test } from '@playwright/test';
          test('split UTF-8', () => {
            for (const [label, stream] of [['out', process.stdout], ['err', process.stderr]]) {
              const bytes = Buffer.from(label + ': café \\u{1f916}\\n');
              stream.write(bytes.subarray(0, 9));
              stream.write(bytes.subarray(9, 13));
              stream.write(bytes.subarray(13));
            }
          });
        `,
      }, { reporter: 'dot' }, { FORCE_COLOR: '0' });
      expect(result.exitCode).toBe(0);
      expect(result.rawOutput).toContain('out: café \u{1f916}\n');
      expect(result.rawOutput).toContain('err: café \u{1f916}\n');
      expect(result.rawOutput).not.toContain('\uFFFD');
    });
  });
}
