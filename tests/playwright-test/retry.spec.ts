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

import { iso } from '../../packages/playwright-core/lib/coreBundle';
import { test, expect } from './playwright-test-fixtures';

const { ManualPromise } = iso;

test('should retry failures', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'retry-failures.spec.js': `
      import { test, expect } from '@playwright/test';
      test('flake', async ({}, testInfo) => {
        // Passes on the second run.
        expect(testInfo.retry).toBe(1);
      });
    `
  }, { retries: 10 });
  expect(result.exitCode).toBe(0);
  expect(result.flaky).toBe(1);
  expect(result.results.length).toBe(2);
  expect(result.results[0].workerIndex).toBe(0);
  expect(result.results[0].retry).toBe(0);
  expect(result.results[0].status).toBe('failed');
  expect(result.results[1].workerIndex).toBe(1);
  expect(result.results[1].retry).toBe(1);
  expect(result.results[1].status).toBe('passed');
});

test('should retry based on config', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.js': `
      module.exports = { projects: [
        { retries: 0, name: 'no-retries' },
        { retries: 2, name: 'two-retries' },
      ] };
    `,
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test('pass', ({}, testInfo) => {
        // Passes on the third run.
        expect(testInfo.retry).toBe(2);
      });
    `
  });
  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(0);
  expect(result.flaky).toBe(1);
  expect(result.failed).toBe(1);
  expect(result.results.length).toBe(4);
});

test('should retry based on test.describe.configure', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.js': `
      module.exports = { retries: 2 };
    `,
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test.describe.configure({ retries: 1 });
      test('fail 1', ({}, testInfo) => {
        console.log('%%fail1-' + testInfo.retry);
        expect(1).toBe(2);
      });
    `,
    'b.test.js': `
      import { test, expect } from '@playwright/test';
      test('fail 4', ({}, testInfo) => {
        console.log('%%fail4-' + testInfo.retry);
        expect(1).toBe(2);
      });
      test.describe(() => {
        test.describe.configure({ retries: 0 });
        test('fail 2', ({}, testInfo) => {
          console.log('%%fail2-' + testInfo.retry);
          expect(1).toBe(2);
        });
        test.describe(() => {
          test.describe.configure({ retries: 1 });
          test.describe(() => {
            test('fail 3', ({}, testInfo) => {
              console.log('%%fail3-' + testInfo.retry);
              expect(1).toBe(2);
            });
          });
        });
      });
    `,
  });
  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(0);
  expect(result.failed).toBe(4);
  expect(result.results.length).toBe(8);
  expect(result.output).toContain('%%fail1-0');
  expect(result.output).toContain('%%fail1-1');
  expect(result.output).not.toContain('%%fail1-2');
  expect(result.output).toContain('%%fail4-0');
  expect(result.output).toContain('%%fail4-1');
  expect(result.output).toContain('%%fail4-2');
  expect(result.output).not.toContain('%%fail4-3');
  expect(result.output).toContain('%%fail2-0');
  expect(result.output).not.toContain('%%fail2-1');
  expect(result.output).toContain('%%fail3-0');
  expect(result.output).toContain('%%fail3-1');
  expect(result.output).not.toContain('%%fail3-2');
});

test('should retry timeout', async ({ runInlineTest }) => {
  const { exitCode, passed, failed, output } = await runInlineTest({
    'one-timeout.spec.js': `
      import { test, expect } from '@playwright/test';
      test('timeout', async () => {
        await new Promise(f => setTimeout(f, 10000));
      });
    `
  }, { timeout: 1000, retries: 2, reporter: 'dot' });
  expect(exitCode).toBe(1);
  expect(passed).toBe(0);
  expect(failed).toBe(1);
  expect(output.split('\n')[2]).toBe('××T');
});

test('should fail on unexpected pass with retries', async ({ runInlineTest }) => {
  const { exitCode, failed, output } = await runInlineTest({
    'unexpected-pass.spec.js': `
      import { test, expect } from '@playwright/test';
      test('succeeds', () => {
        test.fail();
        expect(1 + 1).toBe(2);
      });
    `
  }, { retries: 1 });
  expect(exitCode).toBe(1);
  expect(failed).toBe(1);
  expect(output).toContain('Expected to fail, but passed.');
});

test('should retry unexpected pass', async ({ runInlineTest }) => {
  const { exitCode, passed, failed, output } = await runInlineTest({
    'unexpected-pass.spec.js': `
      import { test, expect } from '@playwright/test';
      test('succeeds', () => {
        test.fail();
        expect(1 + 1).toBe(2);
      });
    `
  }, { retries: 2, reporter: 'dot' });
  expect(exitCode).toBe(1);
  expect(passed).toBe(0);
  expect(failed).toBe(1);
  expect(output.split('\n')[2]).toBe('××F');
});

test('should not retry expected failure', async ({ runInlineTest }) => {
  const { exitCode, passed, failed, output } = await runInlineTest({
    'expected-failure.spec.js': `
      import { test, expect } from '@playwright/test';
      test('fails', () => {
        test.fail();
        expect(1 + 1).toBe(3);
      });

      test('non-empty remaining',() => {
        expect(1 + 1).toBe(2);
      });
    `
  }, { retries: 2, reporter: 'dot' });
  expect(exitCode).toBe(0);
  expect(passed).toBe(2);
  expect(failed).toBe(0);
  expect(output.split('\n')[2]).toBe('··');
});

test('should retry unhandled rejection', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'unhandled-rejection.spec.js': `
      import { test, expect } from '@playwright/test';
      test('unhandled rejection', async () => {
        setTimeout(() => {
          throw new Error('Unhandled rejection in the test');
        });
        await new Promise(f => setTimeout(f, 2000));
      });
    `
  }, { retries: 2, reporter: 'dot' });
  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(0);
  expect(result.failed).toBe(1);
  expect(result.output.split('\n')[2]).toBe('××F');
  expect(result.output).toContain('Unhandled rejection');
});

test('should retry beforeAll failure', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.spec.js': `
      import { test, expect } from '@playwright/test';
      test.beforeAll(async () => {
        throw new Error('BeforeAll is bugged!');
      });
      test('passing test', async () => {
      });
      test('another passing test', async () => {
      });
    `
  }, { retries: 2, reporter: 'dot' });
  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(0);
  expect(result.failed).toBe(1);
  expect(result.didNotRun).toBe(1);
  expect(result.output.split('\n')[2]).toBe('×°×°F°');
  expect(result.output).toContain('BeforeAll is bugged!');
});

test('should retry worker fixture setup failure', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'helper.ts': `
      import { test as base, expect } from '@playwright/test';
      export const test = base.extend({
        worker: [ async () => {
          throw new Error('worker setup is bugged!');
        }, { scope: 'worker' } ]
      });
    `,
    'a.spec.ts': `
      import { test } from './helper';
      test('passing test', async ({ worker }) => {
      });
    `
  }, { retries: 2, reporter: 'dot' });
  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(0);
  expect(result.failed).toBe(1);
  expect(result.output.split('\n')[2]).toBe('××F');
  expect(result.output).toContain('worker setup is bugged!');
});

test('failed and skipped on retry should be marked as flaky', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.spec.ts': `
      import { test } from '@playwright/test';
      test('flaky test', async ({}, testInfo) => {
        if (!testInfo.retry)
          throw new Error('Failed on first run');
        test.skip(true, 'Skipped on first retry');
      });
    `
  }, { retries: 1, reporter: 'dot' });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(0);
  expect(result.failed).toBe(0);
  expect(result.flaky).toBe(1);
  expect(result.output).toContain('Failed on first run');
  expect(result.report.suites[0].specs[0].tests[0].annotations).toEqual([{ type: 'skip', description: 'Skipped on first retry', location: expect.anything() }]);
});

test('should run isolated retries at the end of the run', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.js': `
      module.exports = { retries: 3, retryStrategy: 'isolated' };
    `,
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test('a', ({}, testInfo) => {
        console.log('\\n%%a-' + testInfo.retry);
        expect(testInfo.retry).toBe(3);
      });
    `,
    'b.test.js': `
      import { test, expect } from '@playwright/test';
      test.describe.configure({ retries: 2 });
      test('b', ({}, testInfo) => {
        console.log('\\n%%b-' + testInfo.retry);
        expect(testInfo.retry).toBe(2);
      });
    `,
  }, { workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.flaky).toBe(2);
  expect(result.results.length).toBe(7);
  // First attempts run before any retry, and each retry round is interleaved.
  expect(result.outputLines).toEqual([
    'a-0',
    'b-0',
    'a-1',
    'b-1',
    'a-2',
    'b-2',
    'a-3',
  ]);
});

test('should run isolated retries one by one in a single worker', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.js': `
      module.exports = { retries: 1, retryStrategy: 'isolated', workers: 2 };
    `,
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test('a', ({}, testInfo) => {
        console.log('\\n%%a-' + testInfo.retry + '/' + testInfo.workerIndex);
        expect(testInfo.retry).toBe(1);
      });
    `,
    'b.test.js': `
      import { test, expect } from '@playwright/test';
      test('b', ({}, testInfo) => {
        console.log('\\n%%b-' + testInfo.retry + '/' + testInfo.workerIndex);
        expect(testInfo.retry).toBe(1);
      });
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.flaky).toBe(2);
  expect(result.results.length).toBe(4);
  const lines = result.outputLines;
  // First attempts run in parallel workers, before any retry.
  expect(lines.slice(0, 2).map(line => line.split('/')[0]).sort()).toEqual(['a-0', 'b-0']);
  expect(lines.slice(2).map(line => line.split('/')[0]).sort()).toEqual(['a-1', 'b-1']);
  // Both retries run in the same worker, one by one.
  const retryWorkers = lines.slice(2).map(line => line.split('/')[1]);
  expect(retryWorkers[0]).toBe(retryWorkers[1]);
});

test('should run deferred retries alongside first attempts and other retries', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44226' } }, async ({ runInlineTest, server }) => {
  const firstAttempt = new ManualPromise<void>();
  const retryA = new ManualPromise<void>();
  const retryC = new ManualPromise<void>();
  server.setRoute('/first-attempt', async (req, res) => {
    firstAttempt.resolve();
    await retryA;
    res.end();
  });
  server.setRoute('/retry-a', async (req, res) => {
    await firstAttempt;
    retryA.resolve();
    await retryC;
    res.end();
  });
  server.setRoute('/retry-c', async (req, res) => {
    retryC.resolve();
    await retryA;
    res.end();
  });

  const result = await runInlineTest({
    'playwright.config.js': `
      module.exports = { retries: 1, retryStrategy: 'deferred' };
    `,
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test('a', async ({ request }, testInfo) => {
        console.log('\\n%%a-' + testInfo.retry);
        expect(testInfo.retry).toBe(1);
        await request.get('${server.PREFIX}/retry-a');
      });
    `,
    'b.test.js': `
      import { test } from '@playwright/test';
      test('b', async ({ request }) => {
        await request.get('${server.PREFIX}/first-attempt');
      });
    `,
    'c.test.js': `
      import { test, expect } from '@playwright/test';
      test('c', async ({ request }, testInfo) => {
        console.log('\\n%%c-' + testInfo.retry);
        expect(testInfo.retry).toBe(1);
        await request.get('${server.PREFIX}/retry-c');
      });
    `,
  }, { workers: 2 });
  expect(result.exitCode).toBe(0);
  expect(result.flaky).toBe(2);
  expect(result.passed).toBe(1);
  expect(result.outputLines).toEqual(['a-0', 'c-0', 'a-1', 'c-1']);
});

for (const retryStrategy of ['isolated', 'deferred']) {
  test(`should not defer remaining tests with ${retryStrategy} retries`, { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44226' } }, async ({ runInlineTest }) => {
    const result = await runInlineTest({
      'playwright.config.js': `
        module.exports = { retries: 2, retryStrategy: '${retryStrategy}' };
      `,
      'a.test.js': `
        import { test, expect } from '@playwright/test';
        test('a1', ({}, testInfo) => {
          console.log('\\n%%a1-' + testInfo.retry);
          expect(testInfo.retry).toBe(2);
        });
        test('a2', ({}, testInfo) => {
          console.log('\\n%%a2-' + testInfo.retry);
        });
      `,
      'b.test.js': `
        import { test, expect } from '@playwright/test';
        test('b1', ({}, testInfo) => {
          console.log('\\n%%b1-' + testInfo.retry);
          expect(testInfo.retry).toBe(2);
        });
      `,
    }, { workers: 1 });
    expect(result.exitCode).toBe(0);
    expect(result.flaky).toBe(2);
    expect(result.passed).toBe(1);
    // After "a1" fails, "a2" keeps its priority in the queue and runs
    // before "b1", while the retry of "a1" is deferred to the end.
    expect(result.outputLines).toEqual([
      'a1-0',
      'a2-0',
      'b1-0',
      'a1-1',
      'b1-1',
      'a1-2',
      'b1-2',
    ]);
  });
}

test('should retry based on error condition', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44865' } }, async ({ runInlineTest, mergeReports }) => {
  const result = await runInlineTest({
    'playwright.config.js': `
      module.exports = {
        retries: [{ count: 0 }, { count: 3, condition: /flaky infra/ }],
        reporter: [['list'], ['./retries-reporter.js'], ['blob']],
      };
    `,
    'retries-reporter.js': `
      module.exports = class {
        onTestEnd(test, result) {
          console.log('%%' + test.title + ': retry=' + result.retry + ', retries=' + test.retries);
        }
      };
    `,
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test('infra', ({}, testInfo) => {
        if (testInfo.retry < 3)
          throw new Error('flaky infra');
      });
      test('bug', () => {
        throw new Error('real bug');
      });
      test('mixed', ({}, testInfo) => {
        throw new Error(testInfo.retry === 0 ? 'flaky infra' : 'real bug');
      });
    `,
  });
  expect(result.exitCode).toBe(1);
  expect(result.flaky).toBe(1);
  expect(result.failed).toBe(2);
  const specs = result.report.suites[0].specs;
  expect(specs.map(spec => [spec.title, spec.tests[0].results.length])).toEqual([['infra', 4], ['bug', 1], ['mixed', 2]]);
  expect(result.outputLines).toEqual([
    'infra: retry=0, retries=3',
    'infra: retry=1, retries=3',
    'infra: retry=2, retries=3',
    'infra: retry=3, retries=3',
    'bug: retry=0, retries=0',
    'mixed: retry=0, retries=3',
    'mixed: retry=1, retries=0',
  ]);
  const merged = await mergeReports(test.info().outputPath('blob-report'), {}, {
    additionalArgs: ['--reporter', test.info().outputPath('retries-reporter.js')],
  });
  expect(merged.exitCode).toBe(0);
  expect(merged.outputLines).toEqual(result.outputLines);
});

test('should apply retry condition from test.describe.configure', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test.describe.configure({ retries: [{ count: 2, condition: /flaky infra/ }] });
      test('infra', ({}, testInfo) => {
        if (testInfo.retry < 2)
          throw new Error('flaky infra');
      });
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.flaky).toBe(1);
  expect(result.results.length).toBe(3);
});

test('should retry tests skipped by a beforeAll failure matching the retry condition', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45134' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test.describe.configure({ retries: [{ count: 2, condition: /transient setup error/ }] });
      test.beforeAll(({}, testInfo) => {
        if (testInfo.retry === 0)
          throw new Error('transient setup error');
      });
      test('first', () => {});
      test('second', () => expect(1).toBe(2));
    `,
  });
  expect(result.exitCode).toBe(1);
  expect(result.flaky).toBe(1);
  expect(result.failed).toBe(1);
  const results = result.report.suites[0].specs[1].tests[0].results;
  expect(results.map(r => r.status)).toEqual(['skipped', 'failed']);
  expect(results[0].errors).toEqual([]);
});

test('should retry after an unhandled beforeAll error in a test marked as failing', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45134' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test.describe.configure({ retries: [{ count: 1, condition: /transient setup error/ }] });
      test.beforeAll(async ({}, testInfo) => {
        if (testInfo.retry === 0) {
          setImmediate(() => { throw new Error('transient setup error'); });
          await new Promise(() => {});
        }
      });
      test.fail('first', () => {});
      test('second', () => expect(1).toBe(2));
    `,
  });
  expect(result.exitCode).toBe(1);
  const specs = result.report.suites[0].specs;
  expect(specs[0].tests[0].results.map(r => r.status)).toEqual(['failed']);
  expect(specs[1].tests[0].results.map(r => r.status)).toEqual(['skipped', 'failed']);
});

test('should respect per-test retry conditions when a worker fails to load the file', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45134' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.js': `
      import { test } from '@playwright/test';
      if (process.env.TEST_WORKER_INDEX === '0')
        throw new Error('transient load error');
      test.describe.configure({ retries: [{ count: 1, condition: /transient load error/ }] });
      test('first', () => {});
      test('matching', () => {});
      test.describe('nested', () => {
        test.describe.configure({ retries: [{ count: 1, condition: /different error/ }] });
        test('non-matching', () => { throw new Error('should not run'); });
      });
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.flaky).toBe(1);
  expect(result.passed).toBe(1);
  expect(result.didNotRun).toBe(1);
});

test('should retry worker crash based on condition', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.js': `
      module.exports = { retries: [{ count: 2, condition: /worker process exited unexpectedly/ }] };
    `,
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test('crash', ({}, testInfo) => {
        if (testInfo.retry < 2)
          process.exit(1);
      });
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.flaky).toBe(1);
  expect(result.results.length).toBe(3);
});

test('should apply retry condition to serial suite', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test.describe.configure({ mode: 'serial', retries: [{ count: 2, condition: /flaky infra/ }] });
      test('first', () => {});
      test('second', ({}, testInfo) => {
        if (testInfo.retry < 2)
          throw new Error('flaky infra');
      });
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.flaky).toBe(1);
  const specs = result.report.suites[0].specs;
  expect(specs.map(spec => [spec.title, spec.tests[0].results.length])).toEqual([['first', 3], ['second', 3]]);
});
