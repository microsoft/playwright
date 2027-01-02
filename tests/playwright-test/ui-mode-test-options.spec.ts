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
import { test, expect, retries, dumpTestTree } from './ui-mode-fixtures';

test.describe.configure({ mode: 'parallel', retries });

const twoProjects = {
  'playwright.config.ts': `
    import { defineConfig } from '@playwright/test';
    export default defineConfig({
      projects: [
        { name: 'foo', testMatch: 'a.test.ts' },
        { name: 'bar', testMatch: 'b.test.ts' },
      ],
    });
  `,
  'a.test.ts': `
    import { test } from '@playwright/test';
    test('one', () => {});
    test('two', () => {});
  `,
  'b.test.ts': `
    import { test } from '@playwright/test';
    test('three', () => {});
  `,
};

const oneProject = {
  'a.test.ts': twoProjects['a.test.ts'],
  'b.test.ts': twoProjects['b.test.ts'],
};

// Writes a line to the file each time a run ends.
const lineReporter = (file: string) => `
  const fs = require('fs');
  class Reporter {
    onEnd() {
      fs.appendFileSync(${JSON.stringify(file)}, 'end\\n');
    }
  }
  module.exports = Reporter;
`;

for (const { option, files, additionalArgs, tree } of [
  {
    option: '--grep',
    files: oneProject,
    additionalArgs: ['--grep=one'],
    tree: `
    ▼ ◯ a.test.ts
        ◯ one
  `,
  },
  {
    option: '--grep-invert',
    files: oneProject,
    additionalArgs: ['--grep-invert=one'],
    tree: `
    ▼ ◯ a.test.ts
        ◯ two
    ▼ ◯ b.test.ts
        ◯ three
  `,
  },
  {
    option: '--project',
    files: twoProjects,
    additionalArgs: ['--project=bar'],
    tree: `
    ▼ ◯ b.test.ts
        ◯ three
  `,
  },
  {
    option: 'file arguments',
    files: oneProject,
    additionalArgs: ['b.test.ts'],
    tree: `
    ▼ ◯ b.test.ts
        ◯ three
  `,
  },
]) {
  test(`should respect ${option} after a reload`, async ({ runUITest }) => {
    const { page } = await runUITest(files, undefined, { additionalArgs });
    await expect.poll(dumpTestTree(page)).toBe(tree);
    // The address does not have the options.
    expect(new URL(page.url()).search).toBe('?isUnderTest=true');

    await page.reload();
    await expect.poll(dumpTestTree(page)).toBe(tree);
  });
}

test('should respect --reporter after a reload', async ({ runUITest }, testInfo) => {
  const reportFile = testInfo.outputPath('report.txt');
  const { page } = await runUITest({
    'reporter.js': lineReporter(reportFile),
    'a.test.ts': twoProjects['a.test.ts'],
  }, undefined, { additionalArgs: ['--reporter=./reporter.js'] });
  await page.getByTitle('Run all').click();
  await expect(page.getByTestId('status-line')).toHaveText('2/2 (100%) — 2 passed');
  await expect.poll(() => fs.existsSync(reportFile) && fs.readFileSync(reportFile, 'utf8')).toBe('end\n');
  // The address does not have the options.
  expect(new URL(page.url()).search).toBe('?isUnderTest=true');

  await page.reload();
  await expect.poll(dumpTestTree(page)).toContain('one');
  await page.getByTitle('Run all').click();
  await expect(page.getByTestId('status-line')).toHaveText('2/2 (100%) — 2 passed');
  await expect.poll(() => fs.readFileSync(reportFile, 'utf8')).toBe('end\nend\n');
});

test('should ignore the reporter in the address', async ({ runUITest }, testInfo) => {
  const loadedFile = testInfo.outputPath('loaded.txt');
  const { page } = await runUITest({
    'reporter.js': `
      require('fs').writeFileSync(${JSON.stringify(loadedFile)}, '');
      module.exports = class Reporter {};
    `,
    'a.test.ts': twoProjects['a.test.ts'],
  });
  await expect.poll(dumpTestTree(page)).toContain('one');

  const url = new URL(page.url());
  url.searchParams.append('reporter', testInfo.outputPath('reporter.js'));
  await page.goto(url.toString());
  await expect.poll(dumpTestTree(page)).toContain('one');
  await page.getByTitle('Run all').click();
  await expect(page.getByTestId('status-line')).toHaveText('2/2 (100%) — 2 passed');
  expect(fs.existsSync(loadedFile)).toBe(false);
});

test('should ignore the test filters in the address', async ({ runUITest }) => {
  const { page } = await runUITest(oneProject);
  await expect(page.getByTitle('Run all')).toBeVisible();

  const url = new URL(page.url());
  url.searchParams.append('grep', 'one');
  url.searchParams.append('grepInvert', 'two');
  url.searchParams.append('arg', 'a.test.ts');
  await page.goto(url.toString());
  await expect.poll(dumpTestTree(page)).toBe(`
    ▼ ◯ a.test.ts
        ◯ one
        ◯ two
    ▼ ◯ b.test.ts
        ◯ three
  `);
});
