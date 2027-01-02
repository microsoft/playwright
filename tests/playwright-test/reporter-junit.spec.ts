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

import xml2js from 'xml2js';
import path from 'path';
import { test, expect } from './playwright-test-fixtures';
import fs from 'fs';

function parseXML(xml: string): any {
  let result: any;
  xml2js.parseString(xml, (err, r) => result = r);
  return result;
}

test('should retain a passing serial execution skipped on retry', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45175' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        retries: 1,
        reporter: [['junit', { includeRetries: true }]]
      };
    `,
    'serial.spec.ts': `
      import { test } from '@playwright/test';
      test.describe.configure({ mode: 'serial' });
      test('sign in', ({}, testInfo) => {
        if (testInfo.retry)
          throw new TypeError('sign in failed');
      });
      test('edit', async () => {
        console.log('edited document');
        await new Promise(f => setTimeout(f, 25));
      });
      test('save', () => {
        throw new Error('save failed');
      });
    `,
  }, { reporter: '' });
  expect(result.exitCode).toBe(1);
  const testcase = parseXML(result.output)['testsuites']['testsuite'][0]['testcase'][1];
  const attempts = result.report.suites[0].specs[1].tests[0].results;
  expect(attempts.map(attempt => attempt.status)).toEqual(['passed', 'skipped']);
  expect(attempts[0].duration).toBeGreaterThan(0);
  expect(Number(testcase['$']['time'])).toBe(attempts[0].duration / 1000);
  expect(testcase['system-out'][0]).toContain('edited document');
});

test('should retain a passing serial execution before a failed retry', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45175' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        retries: 1,
        reporter: [['junit', { includeRetries: true }]]
      };
    `,
    'serial.spec.ts': `
      import { test } from '@playwright/test';
      test.describe.configure({ mode: 'serial' });
      test('sign in', ({}, testInfo) => {
        if (testInfo.retry)
          throw new TypeError('sign in failed');
        console.log('signed in');
      });
      test('save', () => {
        throw new Error('save failed');
      });
    `,
  }, { reporter: '' });
  expect(result.exitCode).toBe(1);
  const testcase = parseXML(result.output)['testsuites']['testsuite'][0]['testcase'][0];
  expect(testcase['system-out'][0]).toContain('signed in');
  expect(testcase['flakyError']).toHaveLength(1);
  expect(testcase['flakyError'][0]['$']).toMatchObject({ message: 'sign in failed', type: 'TypeError' });
});

test('should not report interrupted serial retries as flaky failures', async ({ interactWithTestRunner }, testInfo) => {
  test.skip(process.platform === 'win32', 'No sending SIGINT on Windows');
  const testProcess = await interactWithTestRunner({
    'playwright.config.ts': `
      export default {
        retries: 1,
        reporter: [['junit', { includeRetries: true, outputFile: 'report.xml' }], ['json', { outputFile: 'report.json' }]]
      };
    `,
    'serial.spec.ts': `
      import { test } from '@playwright/test';
      test.describe.configure({ mode: 'serial' });
      test('sign in', async ({}, testInfo) => {
        if (testInfo.retry) {
          console.log('\\n%%retry started%%');
          await new Promise(() => {});
        }
      });
      test('save', () => {
        throw new Error('save failed');
      });
    `,
  }, { workers: 1 });
  await testProcess.waitForOutput('%%retry started%%');
  process.kill(-testProcess.process.pid!, 'SIGINT');
  const { exitCode } = await testProcess.exited;
  expect(exitCode).toBe(130);
  const report = JSON.parse(fs.readFileSync(testInfo.outputPath('report.json'), 'utf8'));
  expect(report.suites[0].specs[0].tests[0].results).toMatchObject([{ status: 'passed' }, { status: 'interrupted' }]);
  const testcase = parseXML(fs.readFileSync(testInfo.outputPath('report.xml'), 'utf8'))['testsuites']['testsuite'][0]['testcase'][0];
  expect(testcase['flakyFailure']).toBeUndefined();
  expect(testcase['flakyError']).toBeUndefined();
});

test('should report an unexpected pass on a serial retry as a flaky failure', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        retries: 1,
        reporter: [['junit', { includeRetries: true }]]
      };
    `,
    'serial.spec.ts': `
      import { test } from '@playwright/test';
      test.describe.configure({ mode: 'serial' });
      test.fail('known bug', ({}, testInfo) => {
        if (!testInfo.retry)
          throw new Error('known bug');
      });
      test('save', ({}, testInfo) => {
        if (!testInfo.retry)
          throw new Error('save failed');
      });
    `,
  }, { reporter: '' });
  const attempts = result.report.suites[0].specs[0].tests[0].results;
  expect(attempts.map(attempt => attempt.status)).toEqual(['failed', 'passed']);
  const testcase = parseXML(result.output)['testsuites']['testsuite'][0]['testcase'][0];
  expect(testcase['flakyError']).toBeUndefined();
  expect(testcase['flakyFailure']).toHaveLength(1);
  expect(testcase['flakyFailure'][0]['$']).toMatchObject({ message: 'Expected to fail, but passed.' });
});

test('should report repeated unexpected passes as rerun failures', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        retries: 1,
        reporter: [['junit', { includeRetries: true }]]
      };
    `,
    'a.spec.ts': `
      import { test } from '@playwright/test';
      test.fail('fixed bug', () => {});
    `,
  }, { reporter: '' });
  expect(result.exitCode).toBe(1);
  const testcase = parseXML(result.output)['testsuites']['testsuite'][0]['testcase'][0];
  expect(testcase['failure']).toHaveLength(1);
  expect(testcase['rerunFailure']).toHaveLength(1);
  expect(testcase['rerunFailure'][0]['$']).toMatchObject({ message: 'Expected to fail, but passed.' });
});

for (const useIntermediateMergeReport of [false, true] as const) {
  test.describe(`${useIntermediateMergeReport ? 'merged' : 'created'}`, () => {
    test.use({ useIntermediateMergeReport });

    test('should render expected', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            expect(1).toBe(1);
          });
        `,
        'b.test.js': `
          import { test, expect } from '@playwright/test';
          test('two', async ({}) => {
            expect(1).toBe(1);
          });
        `,
      }, { reporter: 'junit' });
      const xml = parseXML(result.output);
      expect(xml['testsuites']['$']['tests']).toBe('2');
      expect(xml['testsuites']['$']['failures']).toBe('0');
      expect(xml['testsuites']['testsuite'].length).toBe(2);
      expect(xml['testsuites']['testsuite'][0]['$']['name']).toBe('a.test.js');
      expect(xml['testsuites']['testsuite'][0]['$']['tests']).toBe('1');
      expect(xml['testsuites']['testsuite'][0]['$']['failures']).toBe('0');
      expect(xml['testsuites']['testsuite'][0]['$']['skipped']).toBe('0');
      expect(xml['testsuites']['testsuite'][1]['$']['name']).toBe('b.test.js');
      expect(result.exitCode).toBe(0);
    });

    test('should render unexpected', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            expect(1).toBe(0);
          });
        `,
      }, { reporter: 'junit' });
      const xml = parseXML(result.output);
      expect(xml['testsuites']['$']['tests']).toBe('1');
      expect(xml['testsuites']['$']['failures']).toBe('1');
      expect(xml['testsuites']['$']['errors']).toBe('0');
      const failure = xml['testsuites']['testsuite'][0]['testcase'][0]['failure'][0];
      expect(failure['$']['message']).toContain('expect(received).toBe(expected)');
      expect(failure['$']['type']).toBe('expect.toBe');
      expect(failure['_']).toContain('expect(1).toBe(0)');
      expect(result.exitCode).toBe(1);
    });

    test('should render thrown error as <error> element', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            throw new Error('Boom');
          });
        `,
      }, { reporter: 'junit' });
      const xml = parseXML(result.output);
      expect(xml['testsuites']['$']['tests']).toBe('1');
      expect(xml['testsuites']['$']['failures']).toBe('0');
      expect(xml['testsuites']['$']['errors']).toBe('1');
      expect(xml['testsuites']['testsuite'][0]['$']['failures']).toBe('0');
      expect(xml['testsuites']['testsuite'][0]['$']['errors']).toBe('1');
      const error = xml['testsuites']['testsuite'][0]['testcase'][0]['error'][0];
      expect(error['$']['message']).toBe('Boom');
      expect(error['$']['type']).toBe('Error');
      expect(error['_']).toContain('Boom');
      expect(result.exitCode).toBe(1);
    });

    test('should render global teardown errors', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44961' } }, async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'playwright.config.ts': `
          export default { globalTeardown: './teardown.ts' };
        `,
        'teardown.ts': `
          export default () => {
            throw new Error('Global teardown failed');
          };
        `,
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async () => {
            expect(1).toBe(1);
          });
        `,
      }, { reporter: 'junit' });
      expect(result.exitCode).toBe(1);
      const xml = parseXML(result.output);
      expect(xml['testsuites']['$']['tests']).toBe('2');
      expect(xml['testsuites']['$']['failures']).toBe('0');
      expect(xml['testsuites']['$']['errors']).toBe('1');
      const suites = xml['testsuites']['testsuite'];
      expect(suites).toHaveLength(2);
      expect(suites[0]['$']['tests']).toBe('1');
      expect(suites[0]['$']['failures']).toBe('0');
      expect(suites[0]['$']['errors']).toBe('0');
      expect(suites[0]['testcase'][0]['$']['name']).toBe('one');
      expect(suites[0]['testcase'][0]['failure']).toBeUndefined();
      expect(suites[0]['testcase'][0]['error']).toBeUndefined();
      expect(suites[1]['$']['name']).toBe('Global errors');
      expect(suites[1]['$']['tests']).toBe('1');
      expect(suites[1]['$']['failures']).toBe('0');
      expect(suites[1]['$']['errors']).toBe('1');
      const error = suites[1]['testcase'][0]['error'][0];
      expect(error['$']['message']).toBe('Global teardown failed');
      expect(error['$']['type']).toBe('Error');
      expect(error['_']).toContain('Error: Global teardown failed');
      expect(error['_']).toContain('teardown.ts:3');
    });

    test('should render TypeError as <error> element with correct type', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            const obj = null;
            obj.foo();
          });
        `,
      }, { reporter: 'junit' });
      const xml = parseXML(result.output);
      expect(xml['testsuites']['$']['errors']).toBe('1');
      expect(xml['testsuites']['$']['failures']).toBe('0');
      const error = xml['testsuites']['testsuite'][0]['testcase'][0]['error'][0];
      expect(error['$']['type']).toBe('TypeError');
      expect(result.exitCode).toBe(1);
    });

    test('should render unexpected after retry', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            expect(1).toBe(0);
          });
        `,
      }, { retries: 3, reporter: 'junit' });
      expect(result.output).toContain(`tests="1"`);
      expect(result.output).toContain(`failures="1"`);
      expect(result.output).toContain(`<failure`);
      expect(result.output).toContain('Retry #1');
      expect(result.output).toContain('Retry #2');
      expect(result.output).toContain('Retry #3');
      expect(result.exitCode).toBe(1);
    });

    test('should render flaky', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}, testInfo) => {
            expect(testInfo.retry).toBe(3);
          });
        `,
      }, { retries: 3, reporter: 'junit' });
      expect(result.output).not.toContain('Retry #1');
      expect(result.exitCode).toBe(0);
    });

    test('should render stdout', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.ts': `
          import colors from 'colors/safe';
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            console.log(colors.yellow('Hello world'));
            console.log('Hello again');
            console.error('My error');
            console.error('\\0'); // null control character
            test.expect("abc").toBe('abcd');
          });
        `,
      }, { reporter: 'junit' });
      const xml = parseXML(result.output);
      const testcase = xml['testsuites']['testsuite'][0]['testcase'][0];
      expect(testcase['system-out'].length).toBe(1);
      expect(testcase['system-out'][0]).toContain('[33mHello world[39m\nHello again');
      expect(testcase['system-out'][0]).not.toContain('u00');
      expect(testcase['system-err'][0]).toContain('My error');
      expect(testcase['system-err'][0]).not.toContain('\u0000'); // null control character
      expect(testcase['failure'][0]['_']).toContain(`>  9 |             test.expect("abc").toBe('abcd');`);
      expect(result.exitCode).toBe(1);
    });

    test('should render UTF-8 characters split across output buffers', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44292' } }, async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.ts': `
          import { test } from '@playwright/test';
          test('one', () => {
            const bytes = Buffer.from('\\u{1f916}');
            for (const stream of [process.stdout, process.stderr]) {
              stream.write(bytes.subarray(0, 2));
              stream.write(bytes.subarray(2));
            }
          });
        `,
      }, { reporter: 'junit' });
      expect(result.exitCode).toBe(0);
      const testcase = parseXML(result.output)['testsuites']['testsuite'][0]['testcase'][0];
      expect(testcase['system-out'][0].trim()).toBe('\u{1f916}');
      expect(testcase['system-err'][0].trim()).toBe('\u{1f916}');
    });

    test('should render stdout without ansi escapes', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'playwright.config.ts': `
          export default {
            reporter: [ ['junit', { stripANSIControlSequences: true }] ],
          };
        `,
        'a.test.ts': `
          import colors from 'colors/safe';
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            console.log(colors.yellow('Hello world'));
          });
        `,
      }, { reporter: '' });
      const xml = parseXML(result.output);
      const testcase = xml['testsuites']['testsuite'][0]['testcase'][0];
      expect(testcase['system-out'].length).toBe(1);
      expect(testcase['system-out'][0].trim()).toBe('Hello world');
      expect(result.exitCode).toBe(0);
    });

    test('should render, by default, character data as CDATA sections', { annotation: [
      { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44845' },
      { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44896' },
    ] }, async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'playwright.config.ts': `
          export default {
            reporter: [ ['junit'] ],
          };
        `,
        'a.test.ts': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            process.stdout.write('Hello\\uFFFE\\uFFFF world &"\\'<>]]>\\uFFFD\\u{1f916}start]]\\u0000>end');
          });
        `,
      }, { reporter: '' });
      const xml = parseXML(result.output);
      const testcase = xml['testsuites']['testsuite'][0]['testcase'][0];
      expect(testcase['system-out'].length).toBe(1);
      expect(testcase['system-out'][0].trim()).toBe('Hello world &"\'<>]]&gt;\uFFFD\u{1f916}start]]&gt;end');
      expect(result.output).toContain(`<system-out>\n<![CDATA[Hello world &"\'<>]]&gt;\uFFFD\u{1f916}start]]&gt;end]]>\n</system-out>`);
      expect(result.exitCode).toBe(0);
    });

    test('should render skipped', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async () => {
            console.log('Hello world');
          });
          test('two', async () => {
            test.skip();
            console.log('Hello world');
          });
        `,
      }, { retries: 3, reporter: 'junit' });
      const xml = parseXML(result.output);
      expect(xml['testsuites']['testsuite'][0]['$']['tests']).toBe('2');
      expect(xml['testsuites']['testsuite'][0]['$']['failures']).toBe('0');
      expect(xml['testsuites']['testsuite'][0]['$']['skipped']).toBe('1');
      expect(result.exitCode).toBe(0);
    });

    test('should render output and time of an interrupted test', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45071' } }, async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import fs from 'fs';
          import { test, expect } from '@playwright/test';
          test('interrupted', async ({}, testInfo) => {
            console.log('Hello stdout');
            console.error('Hello stderr');
            fs.writeFileSync(testInfo.config.rootDir + '/started', '');
            await new Promise(() => {});
          });
        `,
        'b.test.js': `
          import fs from 'fs';
          import { test, expect } from '@playwright/test';
          test('failed', async ({}, testInfo) => {
            while (!fs.existsSync(testInfo.config.rootDir + '/started'))
              await new Promise(f => setTimeout(f, 10));
            expect(1).toBe(2);
          });
        `,
      }, { 'reporter': 'junit', 'max-failures': 1, 'workers': 2 });
      const xml = parseXML(result.output);
      const suite = xml['testsuites']['testsuite'][0];
      expect(suite['$']['skipped']).toBe('1');
      expect(suite['$']['failures']).toBe('0');
      const testcase = suite['testcase'][0];
      expect(testcase['$']['name']).toBe('interrupted');
      expect(testcase['$']['time']).toBe(suite['$']['time']);
      expect(testcase['skipped']).toHaveLength(1);
      expect(testcase['system-out'][0]).toContain('Hello stdout');
      expect(testcase['system-err'][0]).toContain('Hello stderr');
      expect(result.exitCode).toBe(1);
    });

    test('should render output and time of a test skipped in its body', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45071' } }, async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async () => {
            console.log('Hello stdout');
            console.error('Hello stderr');
            await new Promise(f => setTimeout(f, 100));
            test.skip();
          });
        `,
      }, { reporter: 'junit' });
      const xml = parseXML(result.output);
      const suite = xml['testsuites']['testsuite'][0];
      expect(suite['$']['skipped']).toBe('1');
      const testcase = suite['testcase'][0];
      expect(+testcase['$']['time']).toBeGreaterThan(0);
      expect(testcase['$']['time']).toBe(suite['$']['time']);
      expect(testcase['skipped']).toHaveLength(1);
      expect(testcase['system-out'][0]).toContain('Hello stdout');
      expect(testcase['system-err'][0]).toContain('Hello stderr');
      expect(result.exitCode).toBe(0);
    });

    test('should report skipped due to sharding', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async () => {
          });
          test('two', async () => {
            test.skip();
          });
        `,
        'b.test.js': `
          import { test, expect } from '@playwright/test';
          test('three', async () => {
          });
          test('four', async () => {
            test.skip();
          });
          test('five', async () => {
          });
        `,
      }, { shard: '1/3', reporter: 'junit' });
      const xml = parseXML(result.output);
      expect(xml['testsuites']['testsuite'].length).toBe(1);
      expect(xml['testsuites']['testsuite'][0]['$']['tests']).toBe('2');
      expect(xml['testsuites']['testsuite'][0]['$']['failures']).toBe('0');
      expect(xml['testsuites']['testsuite'][0]['$']['skipped']).toBe('1');
      expect(result.exitCode).toBe(0);
    });

    test('should not render projects if they dont exist', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'playwright.config.ts': `
          export default { };
        `,
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            expect(1).toBe(1);
          });
        `,
      }, { reporter: 'junit' });
      const xml = parseXML(result.output);
      expect(xml['testsuites']['$']['tests']).toBe('1');
      expect(xml['testsuites']['$']['failures']).toBe('0');
      expect(xml['testsuites']['testsuite'].length).toBe(1);

      expect(xml['testsuites']['testsuite'][0]['$']['name']).toBe('a.test.js');
      expect(xml['testsuites']['testsuite'][0]['$']['tests']).toBe('1');
      expect(xml['testsuites']['testsuite'][0]['$']['failures']).toBe('0');
      expect(xml['testsuites']['testsuite'][0]['$']['skipped']).toBe('0');
      expect(xml['testsuites']['testsuite'][0]['testcase'][0]['$']['name']).toBe('one');
      expect(xml['testsuites']['testsuite'][0]['testcase'][0]['$']['classname']).toBe('a.test.js');
      expect(result.exitCode).toBe(0);
    });

    test('should render projects', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'playwright.config.ts': `
          export default { projects: [ { name: 'project1' }, { name: 'project2' } ] };
        `,
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            expect(1).toBe(1);
          });
        `,
      }, { reporter: 'junit' });
      const xml = parseXML(result.output);
      expect(xml['testsuites']['$']['tests']).toBe('2');
      expect(xml['testsuites']['$']['failures']).toBe('0');
      expect(xml['testsuites']['testsuite'].length).toBe(2);

      expect(xml['testsuites']['testsuite'][0]['$']['name']).toBe('a.test.js');
      expect(xml['testsuites']['testsuite'][0]['$']['hostname']).toBe('project1');
      expect(xml['testsuites']['testsuite'][0]['$']['tests']).toBe('1');
      expect(xml['testsuites']['testsuite'][0]['$']['failures']).toBe('0');
      expect(xml['testsuites']['testsuite'][0]['$']['skipped']).toBe('0');
      expect(xml['testsuites']['testsuite'][0]['testcase'][0]['$']['name']).toBe('one');
      expect(xml['testsuites']['testsuite'][0]['testcase'][0]['$']['classname']).toBe('a.test.js');

      expect(xml['testsuites']['testsuite'][1]['$']['name']).toBe('a.test.js');
      expect(xml['testsuites']['testsuite'][1]['$']['hostname']).toBe('project2');
      expect(xml['testsuites']['testsuite'][1]['$']['tests']).toBe('1');
      expect(xml['testsuites']['testsuite'][1]['$']['failures']).toBe('0');
      expect(xml['testsuites']['testsuite'][1]['$']['skipped']).toBe('0');
      expect(xml['testsuites']['testsuite'][1]['testcase'][0]['$']['name']).toBe('one');
      expect(xml['testsuites']['testsuite'][1]['testcase'][0]['$']['classname']).toBe('a.test.js');
      expect(result.exitCode).toBe(0);
    });

    test('should includeProjectInTestName', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'playwright.config.ts': `
          export default {
            projects: [ { name: 'project1' }, { name: 'project2' } ],
            reporter: [['junit', { includeProjectInTestName: true }]]
          };
        `,
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            expect(1).toBe(1);
          });
        `,
      }, { reporter: '' });
      expect(result.exitCode).toBe(0);
      const xml = parseXML(result.output);
      expect(xml['testsuites']['testsuite'][0]['$']['name']).toBe('a.test.js');
      expect(xml['testsuites']['testsuite'][0]['$']['hostname']).toBe('project1');
      expect(xml['testsuites']['testsuite'][0]['$']['tests']).toBe('1');
      expect(xml['testsuites']['testsuite'][0]['testcase'][0]['$']['name']).toBe('[project1] one');
      expect(xml['testsuites']['testsuite'][1]['$']['name']).toBe('a.test.js');
      expect(xml['testsuites']['testsuite'][1]['$']['hostname']).toBe('project2');
      expect(xml['testsuites']['testsuite'][1]['$']['tests']).toBe('1');
      expect(xml['testsuites']['testsuite'][1]['testcase'][0]['$']['name']).toBe('[project2] one');
    });

    test('should add file attribute relative to fileRoot', {
      annotation: [
        { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44099' },
        { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44225' },
      ],
    }, async ({ runInlineTest }) => {
      const files = {
        'packages/foo/playwright.config.ts': `
          module.exports = {
            testDir: './src',
            reporter: [['junit', { addFileAttribute: true, fileRoot: process.env.TEST_FILE_ROOT }]]
          };
        `,
        'packages/foo/src/auth/a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            expect(1).toBe(1);
          });
        `,
      };
      const run = async (env: Record<string, string>) => {
        const result = await runInlineTest(files, { reporter: '', config: './packages/foo/playwright.config.ts' }, env);
        expect(result.exitCode).toBe(0);
        return parseXML(result.output)['testsuites']['testsuite'][0]['testcase'][0]['$'];
      };

      const byDefault = await run({});
      expect(byDefault['classname']).toBe(path.join('auth', 'a.test.js'));
      expect(byDefault['file']).toBe('src/auth/a.test.js');

      // The option is relative to the config directory.
      expect((await run({ TEST_FILE_ROOT: '../..' }))['file']).toBe('packages/foo/src/auth/a.test.js');

      // The environment variable wins and is relative to cwd.
      expect((await run({ TEST_FILE_ROOT: '../..', PLAYWRIGHT_JUNIT_FILE_ROOT: 'packages' }))['file']).toBe('foo/src/auth/a.test.js');

      expect((await run({ PLAYWRIGHT_JUNIT_ADD_FILE_ATTRIBUTE: '0' }))['file']).toBeUndefined();
    });

    test('should render existing attachments, but not missing ones', async ({ runInlineTest }) => {
      test.skip(useIntermediateMergeReport, 'Blob report hashes attachment paths');
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test.use({ screenshot: 'on' });
          test('one', async ({ page }, testInfo) => {
            await page.setContent('hello');
            const file = testInfo.outputPath('file.txt');
            require('fs').writeFileSync(file, 'my file', 'utf8');
            testInfo.attachments.push({ name: 'my-file', path: file, contentType: 'text/plain' });
            testInfo.attachments.push({ name: 'my-file-missing', path: file + '-missing', contentType: 'text/plain' });
            console.log('log here');
          });
        `,
      }, { reporter: 'junit' });
      const xml = parseXML(result.output);
      const testcase = xml['testsuites']['testsuite'][0]['testcase'][0];
      expect(testcase['system-out'].length).toBe(1);
      expect(testcase['system-out'][0].trim()).toBe([
        `log here`,
        `\n[[ATTACHMENT|test-results${path.sep}a-one${path.sep}file.txt]]`,
        `\n[[ATTACHMENT|test-results${path.sep}a-one${path.sep}test-finished-1.png]]`,
      ].join('\n'));
      expect(result.exitCode).toBe(0);
    });

    test('should render attachment paths relative to report file when report file name is specified', async ({ runInlineTest }, testInfo) => {
      test.skip(useIntermediateMergeReport, 'Blob report hashes attachment paths');
      const result = await runInlineTest({
        'project/playwright.config.ts': `
            export default { reporter: [['junit', { outputFile: '../my-report/junit/a.xml' }]] };
        `,
        'project/a.test.js': `
          import { test, expect } from '@playwright/test';
          test.use({ screenshot: 'on' });
          test('one', async ({ page }, testInfo) => {
            await page.setContent('hello');
            const file = testInfo.outputPath('file.txt');
            require('fs').writeFileSync(file, 'my file', 'utf8');
            testInfo.attachments.push({ name: 'my-file', path: file, contentType: 'text/plain' });
            console.log('log here');
          });
        `,
      }, { reporter: '', config: './project/playwright.config.ts' });

      expect(result.exitCode).toBe(0);
      expect(fs.existsSync(testInfo.outputPath(path.join('my-report', 'junit', 'a.xml')))).toBeTruthy();
      const xml = parseXML(fs.readFileSync(testInfo.outputPath(path.join('my-report', 'junit', 'a.xml'))).toString());
      const testcase = xml['testsuites']['testsuite'][0]['testcase'][0];
      expect(testcase['system-out'].length).toBe(1);
      expect(testcase['system-out'][0].trim()).toBe([
        `log here`,
        `\n[[ATTACHMENT|..${path.sep}..${path.sep}test-results${path.sep}a-one${path.sep}file.txt]]`,
        `\n[[ATTACHMENT|..${path.sep}..${path.sep}test-results${path.sep}a-one${path.sep}test-finished-1.png]]`,
      ].join('\n'));
      expect(result.exitCode).toBe(0);
    });

    test('should render annotations to custom testcase properties', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'playwright.config.ts': `export default { reporter: 'junit' };`,
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}, testInfo) => {
            testInfo.annotations.push({ type: 'test_description', description: 'sample description' });
          });
        `
      }, { reporter: '' });
      const xml = parseXML(result.output);
      const testcase = xml['testsuites']['testsuite'][0]['testcase'][0];
      expect(testcase['properties']).toBeTruthy();
      expect(testcase['properties'][0]['property'].length).toBe(1);
      expect(testcase['properties'][0]['property'][0]['$']['name']).toBe('test_description');
      expect(testcase['properties'][0]['property'][0]['$']['value']).toBe('sample description');
      expect(result.exitCode).toBe(0);
    });

    test('should render built-in annotations to testcase properties', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'playwright.config.ts': `export default { reporter: 'junit' };`,
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}, testInfo) => {
            test.slow();
          });
        `
      }, { reporter: '' });
      const xml = parseXML(result.output);
      const testcase = xml['testsuites']['testsuite'][0]['testcase'][0];
      expect(testcase['properties']).toBeTruthy();
      expect(testcase['properties'][0]['property'].length).toBe(1);
      expect(testcase['properties'][0]['property'][0]['$']['name']).toBe('slow');
      expect(testcase['properties'][0]['property'][0]['$']['value']).toBe('');
      expect(result.exitCode).toBe(0);
    });

    test('should render all annotations to testcase value based properties, if requested', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'playwright.config.ts': `
          const xrayOptions = {
            embedAnnotationsAsProperties: true
          }
          export default {
            reporter: [ ['junit', xrayOptions] ],
          };
        `,
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}, testInfo) => {
            testInfo.annotations.push({ type: 'test_id', description: '1234' });
            testInfo.annotations.push({ type: 'test_key', description: 'CALC-2' });
            testInfo.annotations.push({ type: 'test_summary', description: 'sample summary' });
            testInfo.annotations.push({ type: 'requirements', description: 'CALC-5,CALC-6' });
          });
        `
      }, { reporter: '' });
      const xml = parseXML(result.output);
      const testcase = xml['testsuites']['testsuite'][0]['testcase'][0];
      expect(testcase['properties']).toBeTruthy();
      expect(testcase['properties'][0]['property'].length).toBe(4);
      expect(testcase['properties'][0]['property'][0]['$']['name']).toBe('test_id');
      expect(testcase['properties'][0]['property'][0]['$']['value']).toBe('1234');
      expect(testcase['properties'][0]['property'][1]['$']['name']).toBe('test_key');
      expect(testcase['properties'][0]['property'][1]['$']['value']).toBe('CALC-2');
      expect(testcase['properties'][0]['property'][2]['$']['name']).toBe('test_summary');
      expect(testcase['properties'][0]['property'][2]['$']['value']).toBe('sample summary');
      expect(testcase['properties'][0]['property'][3]['$']['name']).toBe('requirements');
      expect(testcase['properties'][0]['property'][3]['$']['value']).toBe('CALC-5,CALC-6');
      expect(result.exitCode).toBe(0);
    });

    test('should not embed attachments to a custom testcase property, if not explicitly requested', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}, testInfo) => {
            const file = testInfo.outputPath('evidence1.txt');
            require('fs').writeFileSync(file, 'hello', 'utf8');
            testInfo.attachments.push({ name: 'evidence1.txt', path: file, contentType: 'text/plain' });
            testInfo.attachments.push({ name: 'evidence2.txt', body: Buffer.from('world'), contentType: 'text/plain' });
            // await testInfo.attach('evidence1.txt', { path: file, contentType: 'text/plain' });
            // await testInfo.attach('evidence2.txt', { body: Buffer.from('world'), contentType: 'text/plain' });
          });
        `
      }, { reporter: 'junit' });
      const xml = parseXML(result.output);
      const testcase = xml['testsuites']['testsuite'][0]['testcase'][0];
      expect(testcase['properties']).not.toBeTruthy();
      expect(result.exitCode).toBe(0);
    });


    test.describe('report location', () => {
      test('with config should create report relative to config', async ({ runInlineTest }, testInfo) => {
        test.skip(useIntermediateMergeReport);
        const result = await runInlineTest({
          'nested/project/playwright.config.ts': `
            export default { reporter: [['junit', { outputFile: '../my-report/a.xml' }]] };
          `,
          'nested/project/a.test.js': `
            import { test, expect } from '@playwright/test';
            test('one', async ({}) => {
              expect(1).toBe(1);
            });
          `,
        }, { reporter: '', config: './nested/project/playwright.config.ts' });
        expect(result.exitCode).toBe(0);
        expect(fs.existsSync(testInfo.outputPath(path.join('nested', 'my-report', 'a.xml')))).toBeTruthy();
      });

      test('with env var should create relative to cwd', async ({ runInlineTest }, testInfo) => {
        const result = await runInlineTest({
          'foo/package.json': `{ "name": "foo" }`,
          'foo/bar/baz/tests/a.spec.js': `
            import { test, expect } from '@playwright/test';
            const fs = require('fs');
            test('pass', ({}, testInfo) => {
            });
          `
        }, { 'reporter': 'junit,line' }, { 'PLAYWRIGHT_JUNIT_OUTPUT_NAME': '../my-report.xml' }, {
          cwd: 'foo/bar/baz/tests',
        });
        expect(result.exitCode).toBe(0);
        expect(result.passed).toBe(1);
        expect(fs.existsSync(testInfo.outputPath('foo', 'bar', 'baz', 'my-report.xml'))).toBe(true);
      });

      test('support PLAYWRIGHT_JUNIT_OUTPUT_FILE', async ({ runInlineTest }, testInfo) => {
        const result = await runInlineTest({
          'foo/package.json': `{ "name": "foo" }`,
          'foo/bar/baz/tests/a.spec.js': `
            import { test, expect } from '@playwright/test';
            const fs = require('fs');
            test('pass', ({}, testInfo) => {
            });
          `
        }, { 'reporter': 'junit,line' }, { 'PLAYWRIGHT_JUNIT_OUTPUT_FILE': '../my-report.xml' }, {
          cwd: 'foo/bar/baz/tests',
        });
        expect(result.exitCode).toBe(0);
        expect(result.passed).toBe(1);
        expect(fs.existsSync(testInfo.outputPath('foo', 'bar', 'baz', 'my-report.xml'))).toBe(true);
      });

      test('PLAYWRIGHT_JUNIT_OUTPUT_FILE should take precedence over config', async ({ runInlineTest }, testInfo) => {
        const result = await runInlineTest({
          'package.json': `{ "name": "foo" }`,
          'bar/playwright.config.js': `
            module.exports = {
              reporter: [['junit', { outputFile: 'results.xml' }], ['line', {}]],
              projects: [ {} ]
            };
          `,
          'bar/baz/tests/a.spec.js': `
            import { test, expect } from '@playwright/test';
            const fs = require('fs');
            test('pass', ({}, testInfo) => {
            });
          `
        }, { 'config': 'bar/playwright.config.js' }, { 'PLAYWRIGHT_JUNIT_OUTPUT_FILE': 'bar/my-report.xml' });
        expect(result.exitCode).toBe(0);
        expect(result.passed).toBe(1);
        expect(fs.existsSync(testInfo.outputPath('bar', 'my-report.xml'))).toBe(true);
      });

      test('support PLAYWRIGHT_JUNIT_OUTPUT_DIR and PLAYWRIGHT_JUNIT_OUTPUT_NAME', async ({ runInlineTest }, testInfo) => {
        const result = await runInlineTest({
          'playwright.config.js': `
            module.exports = { projects: [ {} ] };
          `,
          'tests/a.spec.js': `
            import { test, expect } from '@playwright/test';
            const fs = require('fs');
            test('pass', ({}, testInfo) => {
            });
          `
        }, { 'reporter': 'junit,line' }, { 'PLAYWRIGHT_JUNIT_OUTPUT_DIR': 'foo/bar', 'PLAYWRIGHT_JUNIT_OUTPUT_NAME': 'baz/my-report.xml' });
        expect(result.exitCode).toBe(0);
        expect(result.passed).toBe(1);
        expect(fs.existsSync(testInfo.outputPath('foo', 'bar', 'baz', 'my-report.xml'))).toBe(true);
      });

      test('PLAYWRIGHT_JUNIT_OUTPUT_NAME should take precedence over config', async ({ runInlineTest }, testInfo) => {
        const result = await runInlineTest({
          'package.json': `{ "name": "foo" }`,
          'bar/playwright.config.js': `
            module.exports = {
              reporter: [['junit', {}], ['line', {}]],
              projects: [ {} ]
            };
          `,
          'bar/baz/tests/a.spec.js': `
            import { test, expect } from '@playwright/test';
            const fs = require('fs');
            test('pass', ({}, testInfo) => {
            });
          `
        }, { 'config': 'bar/playwright.config.js' }, { 'PLAYWRIGHT_JUNIT_OUTPUT_NAME': 'foo/my-report.xml' });
        expect(result.exitCode).toBe(0);
        expect(result.passed).toBe(1);
        expect(fs.existsSync(testInfo.outputPath('bar', 'foo', 'my-report.xml'))).toBe(true);
      });
    });

    test('testsuites time is test run wall time', async ({ runInlineTest }) => {
      test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/30518' });
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            await new Promise(f => setTimeout(f, 1000));
          });
        `
      }, { reporter: 'junit' });
      const xml = parseXML(result.output);
      const time = +xml['testsuites']['$']['time'];
      expect(time).toBe(result.report.stats.duration / 1000);
      expect(time).toBeGreaterThan(1);
    });

    test('should emit flakyFailure for flaky tests when includeRetries is enabled', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'playwright.config.ts': `
          export default {
            retries: 2,
            reporter: [['junit', { includeRetries: true }]]
          };
        `,
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}, testInfo) => {
            expect(testInfo.retry).toBe(2);
          });
        `,
      }, { reporter: '' });
      const xml = parseXML(result.output);
      // Single testcase for the test; flaky tests count as passed.
      expect(xml['testsuites']['$']['tests']).toBe('1');
      expect(xml['testsuites']['$']['failures']).toBe('0');
      expect(xml['testsuites']['testsuite'][0]['$']['tests']).toBe('1');
      expect(xml['testsuites']['testsuite'][0]['$']['failures']).toBe('0');
      const testcase = xml['testsuites']['testsuite'][0]['testcase'][0];
      expect(testcase['$']['name']).toBe('one');
      // No <failure> element — test eventually passed.
      expect(testcase['failure']).toBeFalsy();
      // Two <flakyFailure> elements for the two failed attempts.
      expect(testcase['flakyFailure'].length).toBe(2);
      expect(testcase['flakyFailure'][0]['stackTrace']).toBeTruthy();
      expect(testcase['flakyFailure'][1]['stackTrace']).toBeTruthy();
      expect(result.exitCode).toBe(0);
    });

    test('should not include retries by default', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}, testInfo) => {
            expect(testInfo.retry).toBe(1);
          });
        `,
      }, { retries: 1, reporter: 'junit' });
      const xml = parseXML(result.output);
      // Default behavior: single testcase, no flakyFailure elements.
      expect(xml['testsuites']['$']['tests']).toBe('1');
      const testcases = xml['testsuites']['testsuite'][0]['testcase'];
      expect(testcases.length).toBe(1);
      expect(testcases[0]['$']['name']).toBe('one');
      expect(testcases[0]['flakyFailure']).toBeFalsy();
      expect(result.exitCode).toBe(0);
    });

    test('should emit rerunFailure for permanent failures when includeRetries is enabled', async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'playwright.config.ts': `
          export default {
            retries: 1,
            reporter: [['junit', { includeRetries: true }]]
          };
        `,
        'a.test.js': `
          import { test, expect } from '@playwright/test';
          test('one', async ({}) => {
            expect(1).toBe(0);
          });
        `,
      }, { reporter: '' });
      const xml = parseXML(result.output);
      // Single testcase; permanent failure counts as 1 test with 1 failure.
      expect(xml['testsuites']['$']['tests']).toBe('1');
      expect(xml['testsuites']['$']['failures']).toBe('1');
      expect(xml['testsuites']['testsuite'][0]['$']['tests']).toBe('1');
      expect(xml['testsuites']['testsuite'][0]['$']['failures']).toBe('1');
      const testcase = xml['testsuites']['testsuite'][0]['testcase'][0];
      expect(testcase['$']['name']).toBe('one');
      // <failure> for the first attempt.
      expect(testcase['failure']).toBeTruthy();
      // <rerunFailure> for the retry.
      expect(testcase['rerunFailure'].length).toBe(1);
      expect(testcase['rerunFailure'][0]['stackTrace']).toBeTruthy();
      expect(result.exitCode).toBe(1);
    });

    test('should report the first execution of a serial test skipped before retry', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45130' } }, async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'playwright.config.ts': `
          export default {
            retries: 1,
            reporter: [['junit', { onlyFailures: true }]]
          };
        `,
        'serial.spec.ts': `
          import { test } from '@playwright/test';
          test.describe.configure({ mode: 'serial' });
          test('seed data', ({}, testInfo) => {
            if (!testInfo.retry)
              throw new Error('seed failed');
          });
          test('read data', () => {
            console.log('reading data');
            console.error('response diagnostic');
            throw new TypeError('bad response');
          });
        `,
      }, { reporter: '' });
      expect(result.exitCode).toBe(1);
      const xml = parseXML(result.output);
      expect(xml['testsuites']['$']['failures']).toBe('0');
      expect(xml['testsuites']['$']['errors']).toBe('1');
      const testcase = xml['testsuites']['testsuite'][0]['testcase'][1];
      expect(testcase['$']['name']).toBe('read data');
      const attempts = result.report.suites[0].specs[1].tests[0].results;
      expect(attempts.map(attempt => attempt.status)).toEqual(['skipped', 'failed']);
      expect(Number(testcase['$']['time'])).toBe(attempts[1].duration / 1000);
      expect(testcase['error'][0]['$']).toEqual({ message: 'bad response', type: 'TypeError' });
      expect(testcase['system-out'][0]).toContain('reading data');
      expect(testcase['system-err'][0]).toContain('response diagnostic');
      expect(testcase['rerunError']).toBeUndefined();
      expect(testcase['rerunFailure']).toBeUndefined();
    });

    test('should report later serial executions as reruns after an initial skip', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45130' } }, async ({ runInlineTest }) => {
      const result = await runInlineTest({
        'playwright.config.ts': `
          export default {
            retries: 2,
            reporter: [['junit', { includeRetries: true }]]
          };
        `,
        'serial.spec.ts': `
          import { test } from '@playwright/test';
          test.describe.configure({ mode: 'serial' });
          test('seed data', ({}, testInfo) => {
            if (!testInfo.retry)
              throw new Error('seed failed');
          });
          test('read data', ({}, testInfo) => {
            console.log('reading data on retry ' + testInfo.retry);
            throw new TypeError('bad response on retry ' + testInfo.retry);
          });
        `,
      }, { reporter: '' });
      expect(result.exitCode).toBe(1);
      const xml = parseXML(result.output);
      const testcase = xml['testsuites']['testsuite'][0]['testcase'][1];
      expect(testcase['$']['name']).toBe('read data');
      expect(testcase['error'][0]['$']).toEqual({ message: 'bad response on retry 1', type: 'TypeError' });
      expect(testcase['system-out'][0]).toContain('reading data on retry 1');
      expect(testcase['rerunFailure']).toBeUndefined();
      expect(testcase['rerunError']).toHaveLength(1);
      const rerun = testcase['rerunError'][0];
      expect(rerun['$']['message']).toBe('bad response on retry 2');
      expect(rerun['system-out'][0]).toContain('reading data on retry 2');
    });
  });
}
