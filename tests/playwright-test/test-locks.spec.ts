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

import { test, expect } from './playwright-test-fixtures';

// Given '%%begin:<name>' and '%%end:<name>' lines, returns pairs from the
// `conflicts` list that were running at the same time.
function conflictingOverlaps(lines: string[], conflicts: [string, string][]): [string, string][] {
  const running = new Set<string>();
  const overlaps: [string, string][] = [];
  for (const line of lines) {
    const [kind, name] = line.split(':');
    if (kind === 'begin') {
      for (const [x, y] of conflicts) {
        if ((name === x && running.has(y)) || (name === y && running.has(x)))
          overlaps.push([x, y]);
      }
      running.add(name);
    } else if (kind === 'end') {
      running.delete(name);
    }
  }
  return overlaps;
}

const lockedTest = (name: string, delay: number, lock?: string | string[]) => `
  test('${name}'${lock !== undefined ? `, { lock: ${JSON.stringify(lock)} }` : ''}, async () => {
    console.log('\\n%%begin:${name}');
    await new Promise(f => setTimeout(f, ${delay}));
    console.log('\\n%%end:${name}');
  });
`;

test('should not run tests with the same lock at the same time', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { fullyParallel: true };
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      ${lockedTest('test1', 1000, 'shared')}
    `,
    'b.test.ts': `
      import { test } from '@playwright/test';
      ${lockedTest('test2', 1000, 'shared')}
    `,
  }, { workers: 2 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(2);
  expect(conflictingOverlaps(result.outputLines, [['test1', 'test2']])).toEqual([]);
});

test('should run tests with different locks at the same time', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43797' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { fullyParallel: true };
    `,
    'helper.ts': `
      import fs from 'fs';
      import path from 'path';
      export async function signalAndWait(signal: string, waitFor: string) {
        fs.mkdirSync(process.env.SIGNAL_DIR, { recursive: true });
        fs.writeFileSync(path.join(process.env.SIGNAL_DIR, signal), '');
        while (!fs.existsSync(path.join(process.env.SIGNAL_DIR, waitFor)))
          await new Promise(f => setTimeout(f, 100));
      }
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      import { signalAndWait } from './helper';
      test('test1', { lock: 'exclusive' }, async () => {
        // Only finishes when both tests run at the same time.
        await signalAndWait('a.txt', 'b.txt');
      });
    `,
    'b.test.ts': `
      import { test } from '@playwright/test';
      import { signalAndWait } from './helper';
      test('test2', { lock: 'lock-b' }, async () => {
        await signalAndWait('b.txt', 'a.txt');
      });
    `,
  }, { workers: 2 }, { SIGNAL_DIR: test.info().outputDir });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(2);
});

test('should not run tests with the same lock from different projects at the same time', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'project1' },
          { name: 'project2' },
        ],
      };
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('test1', { lock: 'shared' }, async ({}, testInfo) => {
        console.log('\\n%%begin:' + testInfo.project.name);
        await new Promise(f => setTimeout(f, 1000));
        console.log('\\n%%end:' + testInfo.project.name);
      });
    `,
  }, { workers: 2 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(2);
  expect(conflictingOverlaps(result.outputLines, [['project1', 'project2']])).toEqual([]);
});

test('should support locks declared and configured on describe groups', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { fullyParallel: true };
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test.describe('locked suite', { lock: 'shared' }, () => {
        ${lockedTest('test1', 1000)}
      });
      test.describe('configured suite', () => {
        test.describe.configure({ lock: 'shared' });
        test.describe.configure({ lock: ['other'] });
        ${lockedTest('test2', 1000)}
      });
    `,
  }, { workers: 2 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(2);
  expect(conflictingOverlaps(result.outputLines, [['test1', 'test2']])).toEqual([]);
});

test('should support multiple locks on a single test', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { fullyParallel: true };
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      ${lockedTest('test1', 1000, ['lock-a', 'lock-b'])}
    `,
    'b.test.ts': `
      import { test } from '@playwright/test';
      ${lockedTest('test2', 1000, 'lock-a')}
    `,
    'c.test.ts': `
      import { test } from '@playwright/test';
      ${lockedTest('test3', 1000, 'lock-b')}
    `,
  }, { workers: 3 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(3);
  expect(conflictingOverlaps(result.outputLines, [['test1', 'test2'], ['test1', 'test3']])).toEqual([]);
});

test('should hold the lock for the whole file group in default mode', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test } from '@playwright/test';
      ${lockedTest('a1', 500, 'shared')}
      ${lockedTest('a2', 500)}
    `,
    'b.test.ts': `
      import { test } from '@playwright/test';
      ${lockedTest('b1', 1000, 'shared')}
    `,
  }, { workers: 2 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(3);
  // The lock declared on a1 covers the whole file, including a2.
  expect(conflictingOverlaps(result.outputLines, [['a1', 'b1'], ['a2', 'b1']])).toEqual([]);
});

test('should respect locks on tests from a parallel suite with beforeAll hooks', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { fullyParallel: true };
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test.beforeAll(() => {
        console.log('\\n%%beforeAll');
      });
      test('plain1', async () => {});
      test('plain2', async () => {});
      ${lockedTest('test1', 1000, 'shared')}
    `,
    'b.test.ts': `
      import { test } from '@playwright/test';
      ${lockedTest('test2', 1000, 'shared')}
    `,
  }, { workers: 2 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(4);
  expect(result.output).toContain('%%beforeAll');
  expect(conflictingOverlaps(result.outputLines, [['test1', 'test2']])).toEqual([]);
});

test('should not count waiting for a lock towards the test timeout', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { timeout: 3000 };
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      ${lockedTest('test1', 2000, 'shared')}
    `,
    'b.test.ts': `
      import { test } from '@playwright/test';
      ${lockedTest('test2', 2000, 'shared')}
    `,
  }, { workers: 2 });
  // Together the tests exceed the 3000ms timeout; waiting for the lock is not test time.
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(2);
  expect(conflictingOverlaps(result.outputLines, [['test1', 'test2']])).toEqual([]);
});

test('should validate lock in test details', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('test1', { lock: 42 }, async () => {});
    `,
  });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain('details.lock');
});

test('should run tests with the exclusive lock in isolation', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43797' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { fullyParallel: true };
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      ${lockedTest('test1', 500)}
      ${lockedTest('test2', 500, '-exclusive-')}
      ${lockedTest('test3', 500)}
    `,
    'b.test.ts': `
      import { test } from '@playwright/test';
      ${lockedTest('test4', 500, 'other')}
      ${lockedTest('test5', 500)}
    `,
  }, { workers: 3 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(5);
  const others = ['test1', 'test3', 'test4', 'test5'];
  expect(conflictingOverlaps(result.outputLines, others.map(name => ['test2', name]))).toEqual([]);
});

test('should retry tests with the exclusive lock in isolation', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43797' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { fullyParallel: true, retries: 1 };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('test1', { lock: '-exclusive-' }, async ({}, testInfo) => {
        console.log('\\n%%begin:test1-' + testInfo.retry);
        await new Promise(f => setTimeout(f, 500));
        console.log('\\n%%end:test1-' + testInfo.retry);
        expect(testInfo.retry).toBe(1);
      });
      ${lockedTest('test2', 500)}
      ${lockedTest('test3', 500)}
    `,
  }, { workers: 3 });
  expect(result.exitCode).toBe(0);
  expect(result.flaky).toBe(1);
  expect(result.passed).toBe(2);
  const conflicts: [string, string][] = [['test1-0', 'test2'], ['test1-0', 'test3'], ['test1-1', 'test2'], ['test1-1', 'test3']];
  expect(conflictingOverlaps(result.outputLines, conflicts)).toEqual([]);
});

const issue44570 = { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44570' } };

test('should have empty testInfo.locks when no locks are held', issue44570, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('test1', async ({}, testInfo) => {
        expect(testInfo.locks).toEqual([]);
      });
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
});

test('should expose declared locks on testInfo.locks', issue44570, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { fullyParallel: true };
    `,
    'a.test.ts': `
      import { test as base, expect } from '@playwright/test';
      const test = base.extend<{ fixtureLocks: string[] }>({
        fixtureLocks: async ({}, use, testInfo) => {
          await use(testInfo.locks);
        },
      });
      test('test1', { lock: '-exclusive-' }, async ({ fixtureLocks }, testInfo) => {
        expect(testInfo.locks).toEqual(['-exclusive-']);
        expect(fixtureLocks).toEqual(['-exclusive-']);
      });
      test.describe('suite', { lock: 'suite-lock' }, () => {
        test.describe.configure({ lock: ['configured-lock', 'suite-lock'] });
        test('test2', { lock: ['test-lock', 'configured-lock'] }, async ({}, testInfo) => {
          expect([...testInfo.locks].sort()).toEqual(['configured-lock', 'suite-lock', 'test-lock']);
        });
      });
    `,
  }, { workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(2);
});

test('should expose locks of other tests in the same job on testInfo.locks', issue44570, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('test1', async ({}, testInfo) => {
        expect(testInfo.locks).toEqual(['shared']);
      });
      test('test2', { lock: 'shared' }, async ({}, testInfo) => {
        expect(testInfo.locks).toEqual(['shared']);
      });
    `,
  }, { workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(2);
});

test('should expose the exclusive lock of an isolated retry on testInfo.locks', issue44570, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { retries: 1, retryStrategy: 'isolated' };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('test1', async ({}, testInfo) => {
        console.log('\\n%%retry' + testInfo.retry + ':' + JSON.stringify(testInfo.locks));
        expect(testInfo.retry).toBe(1);
      });
    `,
  }, { workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.flaky).toBe(1);
  expect(result.outputLines).toEqual(['retry0:[]', 'retry1:["-exclusive-"]']);
});

test('should expose testInfo.locks in beforeAll and afterAll hooks', issue44570, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test.beforeAll(async ({}, testInfo) => {
        console.log('\\n%%beforeAll:' + JSON.stringify(testInfo.locks));
      });
      test.afterAll(async ({}, testInfo) => {
        console.log('\\n%%afterAll:' + JSON.stringify(testInfo.locks));
      });
      test('test1', { lock: 'shared' }, async () => {});
    `,
  }, { workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.outputLines).toEqual(['beforeAll:["shared"]', 'afterAll:["shared"]']);
});
