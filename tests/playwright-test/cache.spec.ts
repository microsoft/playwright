/**
 * Copyright Microsoft Corporation. All rights reserved.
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

import * as fs from 'fs';
import * as path from 'path';

import { test, expect } from './playwright-test-fixtures';

test('should clear cache with type:module', async ({ runCLICommand }) => {
  const result = await runCLICommand({
    'playwright.config.ts': `
      import { defineConfig } from '@playwright/test';
      export default defineConfig({});
    `,
    'package.json': `
      { "type": "module" }
    `,
    'a.spec.ts': `
      import { test } from '@playwright/test';
      test('example', () => {});
    `,
  }, 'clear-cache');
  expect(result.exitCode).toBe(0);
});

test('should clear cache for ct', async ({ runCLICommand }) => {
  const result = await runCLICommand({
    'playwright.config.ts': `
      import { defineConfig } from '@playwright/test';
      export default defineConfig({});
    `,
    'a.spec.ts': `
      import { test } from '@playwright/test';
      test('example', () => {});
    `,
  }, 'clear-cache', []);
  expect(result.exitCode).toBe(0);
});

test('should automatically clean cached versions of a changed file', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43798' } }, async ({ runInlineTest, writeFiles }) => {
  const cacheDir = test.info().outputPath('playwright-test-cache');
  await runInlineTest({
    'a.spec.ts': `
      import { test } from '@playwright/test';
      test('example', () => {});
    `,
  }, undefined, {
    PLAYWRIGHT_TRANSFORM_CACHE_DIR: undefined,
    PWTEST_CACHE_DIR: cacheDir,
  });

  const cacheDirectories = await fs.promises.readdir(cacheDir);
  expect(cacheDirectories).toHaveLength(1);
  const testCacheDirectory = path.join(cacheDir, cacheDirectories[0]);

  const matchRegex = (extension: string) => new RegExp('^([0-9a-f]{10})_([0-9a-f]{7})_aspec\\.' + extension + '$', 'i');

  let cachedFiles = await fs.promises.readdir(testCacheDirectory);
  cachedFiles.sort();
  expect(cachedFiles).toHaveLength(2);
  expect(cachedFiles[0]).toMatch(matchRegex('js'));
  expect(cachedFiles[1]).toMatch(matchRegex('map'));

  const initialMatches = cachedFiles[0].match(matchRegex('js'));
  expect(initialMatches).toHaveLength(3);
  const firstPathHash = initialMatches[1];
  const firstTestHash = initialMatches[2];

  await runInlineTest({
    'a.spec.ts': `
      import { test } from '@playwright/test';
      test('modified test', () => {});
    `,
  }, undefined, {
    PLAYWRIGHT_TRANSFORM_CACHE_DIR: cacheDir,
    PWTEST_CACHE_DIR: test.info().outputPath('unused-cache'),
  });

  cachedFiles = await fs.promises.readdir(testCacheDirectory);
  cachedFiles.sort();
  expect(cachedFiles).toHaveLength(2);
  expect(cachedFiles[0]).toMatch(matchRegex('js'));
  expect(cachedFiles[1]).toMatch(matchRegex('map'));

  const finalMatches = cachedFiles[0].match(matchRegex('js'));
  expect(finalMatches).toHaveLength(3);
  const finalPathHash = finalMatches[1];
  const finalTestHash = finalMatches[2];

  expect(finalPathHash).toBe(firstPathHash);
  expect(finalTestHash).not.toBe(firstTestHash);
});

test('should evict parsed source maps and reload them for error stacks', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44574' } }, async ({ runInlineTest }) => {
  const files: { [key: string]: string } = {
    'playwright.config.ts': `
      export default { reporter: './reporter.ts' };
    `,
    'reporter.ts': `
      import { sourceMapSupport } from ${JSON.stringify(require.resolve('playwright-core/lib/utilsBundle'))};
      let firstFileReads = 0;
      sourceMapSupport.install({
        retrieveSourceMap(source) {
          if (source.endsWith('first.spec.ts'))
            ++firstFileReads;
          return null;
        }
      });
      export default class {
        onBegin(config, suite) {
          console.log('reads before stack: ' + firstFileReads);
          console.log(globalThis.firstFileError.stack);
          console.log('reads after stack: ' + firstFileReads);
          console.log('locations: ' + suite.allTests().every(t => t.location.line === 5 && t.location.column === 7));
        }
      }
    `,
    'first.spec.ts': `
      import { test } from '@playwright/test';
      type Removed = { value: string };
      globalThis.firstFileError = new Error('from first file');
      test('first', () => {});
    `,
  };
  for (let i = 0; i < 100; ++i) {
    files[`later-${i}.spec.ts`] = `
      import { test } from '@playwright/test';
      type Removed = { value: string };

      test('later ${i}', () => {});
    `;
  }
  const result = await runInlineTest(files, { list: true });
  expect(result.exitCode).toBe(0);
  expect(result.output).toContain('reads before stack: 1');
  expect(result.output).toContain('reads after stack: 2');
  expect(result.output).toContain('first.spec.ts:4:35');
  expect(result.output).toContain('locations: true');
});
