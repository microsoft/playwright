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

import { test, expect } from './playwright-test-fixtures';

test('preprocess sees the filtered corpus, can skip tests, and records the caller location', async ({ runInlineTest }) => {
  // preprocess runs between project setup and onBegin and sees the .only-narrowed corpus.
  const only = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        async preprocess({ config, suite, testRun }) {
          console.log('%% plan: ' + suite.allTests().map(t => t.title).join(','));
          for (const t of suite.allTests())
            if (t.title.includes('skip-me')) testRun.skip(t, 'planned skip');
        }
        onBegin(config, suite) {
          console.log('%% onBegin: ' + suite.allTests().map(t => t.title).join(','));
        }
        onTestEnd(test, result) {
          const a = test.annotations.find(a => a.type === 'skip');
          const loc = a && a.location ? require('path').basename(a.location.file) + ':' + a.location.line : 'none';
          console.log('%% end ' + test.title + ' status=' + result.status + ' expected=' + test.expectedStatus + ' ann=' + test.annotations.map(a => a.type + ':' + (a.description || '')).join(',') + ' loc=' + loc);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts' };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('ignored-by-only', async () => {});
      test.only('run-me', async () => {});
      test.only('skip-me', async () => { throw new Error('should not run'); });
    `,
  }, { reporter: '', workers: 1 });

  expect(only.exitCode).toBe(0);
  expect(only.outputLines).toEqual([
    'plan: run-me,skip-me',
    'onBegin: run-me,skip-me',
    'end run-me status=passed expected=passed ann= loc=none',
    // The skip annotation location points at the reporter's `testRun.skip(...)` call (line 6 of reporter.ts).
    'end skip-me status=skipped expected=skipped ann=skip:planned skip loc=reporter.ts:6',
  ]);

  // preprocess respects --grep.
  const grep = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        async preprocess({ config, suite }) {
          console.log('%% plan: ' + suite.allTests().map(t => t.title).join(','));
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts' };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('foo-one', async () => {});
      test('bar-two', async () => {});
    `,
  }, { reporter: '', workers: 1, grep: 'foo' });
  expect(grep.exitCode).toBe(0);
  expect(grep.outputLines).toEqual(['plan: foo-one']);

  // preprocess respects --project.
  const project = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        async preprocess({ config, suite }) {
          console.log('%% plan projects: ' + suite.suites.map(s => s.title).join(','));
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `
      export default {
        reporter: './reporter.ts',
        projects: [{ name: 'one' }, { name: 'two' }],
      };
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('t', async () => {});
    `,
  }, { reporter: '', workers: 1, project: 'one' });
  expect(project.exitCode).toBe(0);
  expect(project.outputLines).toEqual(['plan projects: one']);
});

test('TestCase.exclude and Suite.exclude remove entries from the run and report', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        async preprocess({ config, suite, testRun }) {
          for (const t of suite.allTests())
            if (t.title === 'excluded-test') testRun.exclude(t);
          const visit = (s) => {
            if (s.title === 'excluded-suite') testRun.exclude(s);
            else for (const child of s.suites || []) visit(child);
          };
          visit(suite);
        }
        onBegin(config, suite) {
          console.log('%% begin: ' + suite.allTests().map(t => t.title).join(','));
        }
        onTestEnd(test, result) {
          console.log('%% ran ' + test.title);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts' };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('kept', async () => {});
      test('excluded-test', async () => { throw new Error('should not run'); });
      test.describe('excluded-suite', () => {
        test('doomed', async () => { throw new Error('should not run'); });
      });
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    'begin: kept',
    'ran kept',
  ]);
});

test('Suite.skip cascades to all descendants', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        async preprocess({ config, suite, testRun }) {
          const visit = (s) => {
            if (s.title === 'doomed') testRun.skip(s, 'whole group');
            for (const child of s.suites || []) visit(child);
          };
          visit(suite);
        }
        onTestEnd(test, result) {
          console.log('%% ' + test.title + ':' + result.status + ':' + test.expectedStatus);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts' };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test.describe('doomed', () => {
        test('one', async () => { throw new Error('nope'); });
        test('two', async () => { throw new Error('nope'); });
      });
      test('keep', async () => {});
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines.sort()).toEqual([
    'keep:passed:passed',
    'one:skipped:skipped',
    'two:skipped:skipped',
  ]);
});

test('TestRun methods throw outside preprocess, and the root suite cannot be excluded', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        async preprocess({ config, suite, testRun }) {
          this.testRun = testRun;
          // Excluding the root suite is banned even during preprocess.
          try {
            testRun.exclude(suite);
            console.log('%% root-exclude: no-throw');
          } catch (e) {
            console.log('%% root-exclude: ' + e.message);
          }
        }
        onBegin(config, suite) {
          const testCase = suite.allTests()[0];
          const fileSuite = testCase.parent;
          for (const [label, obj] of [['TestCase', testCase], ['Suite', fileSuite]]) {
            for (const method of ['skip', 'fixme', 'fail', 'exclude', ...(label === 'Suite' ? ['mode'] : [])]) {
              try {
                this.testRun[method](obj);
                console.log('%% ' + label + '.' + method + ': no-throw');
              } catch (e) {
                console.log('%% ' + label + '.' + method + ': ' + e.message);
              }
            }
          }
          try {
            this.testRun.startOrder([testCase]);
            console.log('%% startOrder: no-throw');
          } catch (e) {
            console.log('%% startOrder: ' + e.message);
          }
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts' };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('t', async () => {});
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    'root-exclude: TestRun.exclude() cannot be called on the root suite.',
    'TestCase.skip: TestRun.skip() can only be called from Reporter.preprocess().',
    'TestCase.fixme: TestRun.fixme() can only be called from Reporter.preprocess().',
    'TestCase.fail: TestRun.fail() can only be called from Reporter.preprocess().',
    'TestCase.exclude: TestRun.exclude() can only be called from Reporter.preprocess().',
    'Suite.skip: TestRun.skip() can only be called from Reporter.preprocess().',
    'Suite.fixme: TestRun.fixme() can only be called from Reporter.preprocess().',
    'Suite.fail: TestRun.fail() can only be called from Reporter.preprocess().',
    'Suite.exclude: TestRun.exclude() can only be called from Reporter.preprocess().',
    'Suite.mode: TestRun.mode() can only be called from Reporter.preprocess().',
    'startOrder: TestRun.startOrder() can only be called from Reporter.preprocess().',
  ]);
});

test('preprocess throwing aborts the run before onBegin', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        async preprocess({ config, suite }) {
          throw new Error('plan-aborted');
        }
        onBegin(config, suite) {
          console.log('%% onBegin: ' + suite.allTests().length);
        }
        onError(err) {
          console.log('%% error: ' + err.message);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts' };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('one', async () => {});
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).not.toBe(0);
  expect(result.outputLines).toContain('error: Error: plan-aborted');
  // Synthetic empty-suite onBegin is OK; the real onBegin (size 1) must NOT happen.
  expect(result.outputLines).not.toContain('onBegin: 1');
});

test('multiple reporters: preprocess called in order, annotations accumulate, exclude prunes for next reporter', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'first.ts': `
      class R {
        async preprocess({ config, suite, testRun }) {
          console.log('%% first plan sees: ' + suite.allTests().map(t => t.title).join(','));
          for (const t of suite.allTests()) {
            if (t.title === 'gone') testRun.exclude(t);
            else testRun.fail(t, 'first reason');
          }
        }
        onTestEnd(test, result) {
          console.log('%% first onTestEnd: ' + test.expectedStatus + ' ann=' + test.annotations.map(a => a.type).join(','));
        }
      }
      export default R;
    `,
    'second.ts': `
      class R {
        async preprocess({ config, suite, testRun }) {
          console.log('%% second plan sees: ' + suite.allTests().map(t => t.title).join(','));
          testRun.skip(suite.allTests()[0], 'second reason');
        }
      }
      export default R;
    `,
    'playwright.config.ts': `export default { reporter: [['./first.ts'], ['./second.ts']] };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('kept', async () => {});
      test('gone', async () => { throw new Error('should not run'); });
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  // skip beats fail in expectedStatus, both annotations accumulate.
  expect(result.outputLines).toEqual([
    'first plan sees: kept,gone',
    'second plan sees: kept',
    'first onTestEnd: skipped ann=fail,skip',
  ]);
});

test('multiple reporters: a later reporter observes an earlier reporter Suite.skip on the tests', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'first.ts': `
      class R {
        async preprocess({ config, suite, testRun }) {
          testRun.skip(suite.allTests()[0].parent, 'first reason');
        }
      }
      export default R;
    `,
    'second.ts': `
      class R {
        async preprocess({ config, suite }) {
          const skipped = suite.allTests().filter(t => t.expectedStatus === 'skipped').map(t => t.title);
          console.log('%% second sees skipped: ' + skipped.join(','));
        }
      }
      export default R;
    `,
    'playwright.config.ts': `export default { reporter: [['./first.ts'], ['./second.ts']] };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test.describe('group', () => {
        test('one', async () => {});
        test('two', async () => {});
      });
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  // Suite.skip from the first reporter is applied before the second reporter runs.
  expect(result.outputLines).toContain('second sees skipped: one,two');
});

test('skipSharding disables the built-in shard filter; preprocess sees the full corpus', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class R {
        async preprocess({ config, suite, testRun }) {
          // preprocess observes the full, un-sharded corpus regardless of --shard.
          console.log('%% plan: ' + suite.allTests().map(t => t.title).join(','));
          testRun.skipSharding();
          let i = 0;
          for (const t of suite.allTests()) {
            if (i++ % 2 === 1) testRun.exclude(t);
          }
        }
        onBegin(config, suite) {
          console.log('%% begin: ' + suite.allTests().map(t => t.title).join(','));
        }
      }
      export default R;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts', shard: { current: 1, total: 2 } };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      for (let i = 0; i < 4; i++)
        test('t' + i, async () => {});
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  // preprocess sees all four tests even though --shard=1/2 was configured.
  expect(result.outputLines).toContain('plan: t0,t1,t2,t3');
  // The reporter's own exclusions define the shard; the built-in shard filter did NOT run
  // (it would have produced a different split), so t0,t2 remain.
  expect(result.outputLines).toContain('begin: t0,t2');
});

test('custom sharding may produce an empty shard', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class R {
        async preprocess({ suite, testRun }) {
          testRun.skipSharding();
          for (const t of suite.allTests())
            testRun.exclude(t);
        }
      }
      export default R;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts', shard: { current: 2, total: 2 } };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('t0', async () => {});
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(0);
  expect(result.output).not.toContain('No tests found');
});

test('multiple reporters declaring custom sharding throws', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter-a.ts': `
      class A {
        preprocess({ testRun }) { testRun.skipSharding(); }
        onError(err) { console.log('%% error: ' + err.message); }
      }
      export default A;
    `,
    'reporter-b.ts': `
      class B { preprocess({ testRun }) { testRun.skipSharding(); } }
      export default B;
    `,
    'playwright.config.ts': `export default { reporter: [['./reporter-a.ts'], ['./reporter-b.ts']] };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('t', async () => {});
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).not.toBe(0);
  expect(result.outputLines.join('\n')).toContain(`Multiple reporters called 'skipSharding'`);
});

test('plan.suite exposes setup/teardown dependency projects but they are read-only', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        async preprocess({ config, suite, testRun }) {
          this.testRun = testRun;
          console.log('%% plan projects: ' + suite.suites.map(s => s.title).join(','));
          console.log('%% plan tests: ' + suite.allTests().map(t => t.title).join(','));
          this.preprocessedTests = new Set(suite.allTests());
          const setupTest = suite.allTests().find(t => t.title === 'setup-test');
          for (const method of ['skip', 'fixme', 'fail', 'exclude']) {
            try {
              testRun[method](setupTest);
              console.log('%% dep-' + method + ': no-throw');
            } catch (e) {
              console.log('%% dep-' + method + ': ' + e.message);
            }
          }
          const setupProject = suite.suites.find(s => s.title === 'setup');
          console.log('%% setup mode: ' + testRun.mode(setupProject));
          console.log('%% teardown mode: ' + testRun.mode(suite.suites.find(s => s.title === 'teardown')));
          try {
            testRun.exclude(setupProject);
            console.log('%% dep-suite-exclude: no-throw');
          } catch (e) {
            console.log('%% dep-suite-exclude: ' + e.message);
          }
        }
        onBegin(config, suite) {
          console.log('%% same test objects: ' + suite.allTests().every(test => this.preprocessedTests.has(test)));
          const setupTest = suite.allTests().find(t => t.title === 'setup-test');
          try {
            this.testRun.skip(setupTest);
            console.log('%% dep-after-preprocess: no-throw');
          } catch (e) {
            console.log('%% dep-after-preprocess: ' + e.message);
          }
        }
        onTestEnd(test, result) {
          console.log('%% ran ' + test.parent.project().name + '/' + test.title);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `
      export default {
        reporter: './reporter.ts',
        projects: [
          { name: 'setup', testMatch: /a\\.setup\\.ts/, teardown: 'teardown' },
          { name: 'teardown', testMatch: /a\\.teardown\\.ts/ },
          { name: 'main', testMatch: /a\\.test\\.ts/, dependencies: ['setup'] },
        ],
      };
    `,
    'a.setup.ts': `
      import { test } from '@playwright/test';
      test('setup-test', async () => {});
    `,
    'a.teardown.ts': `
      import { test } from '@playwright/test';
      test('teardown-test', async () => {});
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('main-test', async () => {});
    `,
  }, { reporter: '', workers: 1 }, undefined, { additionalArgs: ['--project=main'] });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    'plan projects: teardown,setup,main',
    'plan tests: teardown-test,setup-test,main-test',
    'dep-skip: TestRun.skip() cannot be called on a setup or teardown project test; these always run in full.',
    'dep-fixme: TestRun.fixme() cannot be called on a setup or teardown project test; these always run in full.',
    'dep-fail: TestRun.fail() cannot be called on a setup or teardown project test; these always run in full.',
    'dep-exclude: TestRun.exclude() cannot be called on a setup or teardown project test; these always run in full.',
    'setup mode: default',
    'teardown mode: default',
    'dep-suite-exclude: TestRun.exclude() cannot be called on a setup or teardown project; these always run in full.',
    'same test objects: true',
    'dep-after-preprocess: TestRun.skip() can only be called from Reporter.preprocess().',
    'ran setup/setup-test',
    'ran main/main-test',
    'ran teardown/teardown-test',
  ]);
});

test('plan.suite temporarily exposes dependencies without changing final project selection', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        async preprocess({ config, suite, testRun }) {
          console.log('%% plan projects: ' + suite.suites.map(suite => suite.title).join(','));
          testRun.exclude(suite.suites.find(suite => suite.title === 'main'));
        }
        onTestEnd(test, result) {
          console.log('%% ran ' + test.parent.project().name + '/' + test.title);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `
      export default {
        reporter: './reporter.ts',
        projects: [
          { name: 'setup', testMatch: /setup\\.spec\\.ts/ },
          { name: 'main', testMatch: /main\\.spec\\.ts/, dependencies: ['setup'] },
          { name: 'keep', testMatch: /keep\\.spec\\.ts/ },
        ],
      };
    `,
    'setup.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('setup-test', async () => {
        expect(1).toBe(2);
      });
    `,
    'main.spec.ts': `
      import { test } from '@playwright/test';
      test('main-test', async () => {});
    `,
    'keep.spec.ts': `
      import { test } from '@playwright/test';
      test('keep-test', async () => {});
    `,
  }, { reporter: '', workers: 1 }, undefined, { additionalArgs: ['setup.spec.ts', 'main.spec.ts', 'keep.spec.ts'] });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    'plan projects: setup,main,keep',
    'ran keep/keep-test',
  ]);
});

test('suite modes and serial annotations are available for custom sharding', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43602' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        async preprocess({ suite, testRun }) {
          console.log('%% root:' + testRun.mode(suite));
          for (const project of suite.suites) {
            console.log('%% project ' + project.title + ':' + testRun.mode(project));
            console.log('%% file ' + project.title + ':' + testRun.mode(project.suites[0]));
          }
          for (const t of suite.allTests())
            console.log('%% ' + t.parent.project().name + '/' + t.title + ':' + t.annotations.filter(a => a.type === 'serial').length + ':' + testRun.mode(t.parent));
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `
      export default {
        reporter: './reporter.ts',
        fullyParallel: true,
        projects: [{ name: 'parallel' }, { name: 'default', fullyParallel: false }],
      };
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('plain', async () => {});
      test.describe.serial('s', () => {
        test('serial', async () => {});
      });
      test.describe('c', () => {
        test.describe.configure({ mode: 'serial' });
        test('configure', async () => {});
      });
      test.describe.serial('outer', () => {
        test.describe('inherited serial', () => {
          test('inherited-serial', async () => {});
        });
        test.describe.serial('inner', () => {
          test('nested', async () => {});
        });
      });
      test.describe.parallel('parallel', () => {
        test.describe('inherited parallel', () => {
          test('inherited-parallel', async () => {});
        });
        test.describe('default', () => {
          test.describe.configure({ mode: 'default' });
          test('default-one', async () => {});
          test.describe('inherited default', () => {
            test('default-two', async () => {});
          });
        });
      });
    `,
  }, { reporter: '', workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    'root:default',
    'project parallel:parallel',
    'file parallel:parallel',
    'project default:default',
    'file default:default',
    ...['parallel', 'default'].flatMap(project => [
      project + '/plain:0:' + project,
      project + '/serial:1:serial',
      project + '/configure:1:serial',
      project + '/inherited-serial:1:serial',
      project + '/nested:2:serial',
      project + '/inherited-parallel:0:parallel',
      project + '/default-one:0:default',
      project + '/default-two:0:default',
    ]),
  ]);
});

test('startOrder starts the listed tests first and keeps the suite order', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44477' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        preprocess({ suite, testRun }) {
          const tests = suite.allTests();
          testRun.startOrder(['b2', 'c1', 'b1', 'b3'].map(title => tests.find(t => t.title === title)));
        }
        onBegin(config, suite) {
          console.log('%% suite: ' + suite.allTests().map(t => t.title).join(','));
        }
        onTestBegin(test) {
          console.log('%% start ' + test.title);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts' };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('a1', async () => {});
      test('a2', async () => {});
    `,
    'b.test.ts': `
      import { test } from '@playwright/test';
      test('b1', async () => {});
      test('b2', async () => {});
      test('b3', async () => {});
    `,
    'c.test.ts': `
      import { test } from '@playwright/test';
      test('c1', async () => {});
      test('c2', async () => {});
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    'suite: a1,a2,b1,b2,b3,c1,c2',
    // File b starts at the position of b2, the first of its tests in the list, and runs its tests in the declared order.
    'start b1',
    'start b2',
    'start b3',
    'start c1',
    'start c2',
    // File a is not in the list, so it starts last.
    'start a1',
    'start a2',
  ]);
  expect(result.report.suites.map(suite => suite.title)).toEqual(['a.test.ts', 'b.test.ts', 'c.test.ts']);
});

test('startOrder orders the tests of a parallel suite one by one and keeps a serial or default suite together', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44477' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        preprocess({ suite, testRun }) {
          const tests = suite.allTests();
          testRun.startOrder(['s2', 'd2', 'p3', 'p1'].map(title => tests.find(t => t.title === title)));
        }
        onTestBegin(test) {
          console.log('%% start ' + test.title);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts' };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test.describe.configure({ mode: 'parallel' });
      test('p1', async () => {});
      test('p2', async () => {});
      test('p3', async () => {});
      test.describe.serial('serial', () => {
        test('s1', async () => {});
        test('s2', async () => {});
      });
      test.describe('default', () => {
        test.describe.configure({ mode: 'default' });
        test('d1', async () => {});
        test('d2', async () => {});
      });
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    // The serial suite starts at the position of s2 and runs its tests in the declared order.
    'start s1',
    'start s2',
    // The suite in default mode starts at the position of d2 and runs its tests in the declared order.
    'start d1',
    'start d2',
    'start p3',
    'start p1',
    'start p2',
  ]);
});

test('startOrder orders the projects that run at the same time, and a project still starts after its dependencies', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44477' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        preprocess({ suite, testRun }) {
          const tests = suite.allTests();
          const find = name => tests.find(t => t.parent.project().name + '/' + t.title === name);
          testRun.startOrder(['cleanup/cleanup-b', 'two/b', 'one/b', 'setup/setup-b'].map(find));
        }
        onTestBegin(test) {
          console.log('%% start ' + test.parent.project().name + '/' + test.title);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `
      export default {
        reporter: './reporter.ts',
        projects: [
          { name: 'setup', testMatch: /.*\\.setup\\.ts/, teardown: 'cleanup' },
          { name: 'cleanup', testMatch: /.*\\.cleanup\\.ts/ },
          { name: 'one', testMatch: /.*\\.test\\.ts/, dependencies: ['setup'] },
          { name: 'two', testMatch: /.*\\.test\\.ts/, dependencies: ['setup'] },
        ],
      };
    `,
    'a.setup.ts': `
      import { test } from '@playwright/test';
      test('setup-a', async () => {});
    `,
    'b.setup.ts': `
      import { test } from '@playwright/test';
      test('setup-b', async () => {});
    `,
    'a.cleanup.ts': `
      import { test } from '@playwright/test';
      test('cleanup-a', async () => {});
    `,
    'b.cleanup.ts': `
      import { test } from '@playwright/test';
      test('cleanup-b', async () => {});
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('a', async () => {});
    `,
    'b.test.ts': `
      import { test } from '@playwright/test';
      test('b', async () => {});
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    // The setup project starts first, although its test is last in the list.
    'start setup/setup-b',
    'start setup/setup-a',
    // Project two starts before project one, because two/b is before one/b in the list.
    // The tests of a project share a worker, so two/a starts before one/b, although it is not in the list.
    'start two/b',
    'start two/a',
    'start one/b',
    'start one/a',
    // The teardown project starts last, although its test is first in the list.
    'start cleanup/cleanup-b',
    'start cleanup/cleanup-a',
  ]);
});

test('startOrder starts the tests that are not in the list in the default order', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44477' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        preprocess({ suite, testRun }) {
          testRun.startOrder([suite.allTests().find(t => t.parent.project().name + '/' + t.title === 'two/b')]);
        }
        onTestBegin(test) {
          console.log('%% start ' + test.parent.project().name + '/' + test.title);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `
      export default {
        reporter: './reporter.ts',
        projects: [{ name: 'one' }, { name: 'two' }, { name: 'three' }],
      };
    `,
    ...Object.fromEntries(['a', 'b', 'c'].map(title => [`${title}.test.ts`, `
      import { test } from '@playwright/test';
      test('${title}', async () => {});
    `])),
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    'start two/b',
    // Tests two/a and two/c are not in the list. They share a worker with two/b, so they start after it, in the default order.
    'start two/a',
    'start two/c',
    // No test of the projects one and three is in the list. These projects start last, in the default order.
    'start one/a',
    'start one/b',
    'start one/c',
    'start three/a',
    'start three/b',
    'start three/c',
  ]);
});

test('startOrder does not change which tests a shard runs', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44477' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        preprocess({ suite, testRun }) {
          testRun.startOrder(suite.allTests().reverse());
        }
        onBegin(config, suite) {
          console.log('%% suite: ' + suite.allTests().map(t => t.title).join(','));
        }
        onTestBegin(test) {
          console.log('%% start ' + test.title);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts', shard: { current: 1, total: 2 } };`,
    ...Object.fromEntries(['a', 'b', 'c', 'd'].map(title => [`${title}.test.ts`, `
      import { test } from '@playwright/test';
      test('${title}', async () => {});
    `])),
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    'suite: a,b',
    'start b',
    'start a',
  ]);
});

test('multiple reporters setting the start order throws', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44477' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter-a.ts': `
      class A {
        preprocess({ suite, testRun }) { testRun.startOrder(suite.allTests()); }
        onError(err) { console.log('%% error: ' + err.message); }
      }
      export default A;
    `,
    'reporter-b.ts': `
      class B { preprocess({ suite, testRun }) { testRun.startOrder(suite.allTests()); } }
      export default B;
    `,
    'playwright.config.ts': `export default { reporter: [['./reporter-a.ts'], ['./reporter-b.ts']] };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('t', async () => {});
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).not.toBe(0);
  expect(result.outputLines.join('\n')).toContain(`TestRun.startOrder() was already called`);
});

test('shuffle takes precedence over startOrder', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44477' } }, async ({ runInlineTest }) => {
  const titles = ['a', 'b', 'c', 'd', 'e', 'f'];
  const files = {
    'reporter.ts': `
      class Reporter {
        preprocess({ suite, testRun }) {
          if (process.env.SET_START_ORDER) {
            testRun.startOrder(suite.allTests().reverse());
            console.log('%% start order set');
          }
        }
        onTestBegin(test) {
          console.log('%% ' + test.title);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts' };`,
    ...Object.fromEntries(titles.map(title => [`${title}.test.ts`, `
      import { test } from '@playwright/test';
      test('${title}', async () => {});
    `])),
  };
  const shuffled = await runInlineTest(files, { reporter: '', workers: 1, shuffle: '42' });
  expect(shuffled.exitCode).toBe(0);
  expect(shuffled.outputLines).not.toEqual([...titles].reverse());

  const result = await runInlineTest(files, { reporter: '', workers: 1, shuffle: '42' }, { SET_START_ORDER: '1' });
  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual(['start order set', ...shuffled.outputLines]);
});

test('startOrder keeps a group of parallel tests with a beforeAll hook together', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44477' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        preprocess({ suite, testRun }) {
          testRun.startOrder([suite.allTests().find(t => t.title === 'b3')]);
        }
        onTestBegin(test) {
          console.log('%% start ' + test.title);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts', fullyParallel: true };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('a1', async () => {});
    `,
    'b.test.ts': `
      import { test } from '@playwright/test';
      test.beforeAll(async () => {});
      test('b1', async () => {});
      test('b2', async () => {});
      test('b3', async () => {});
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    // The tests of file b have a hook, so with one worker they are one group.
    // The group starts at the position of b3, in the declared order.
    'start b1',
    'start b2',
    'start b3',
    'start a1',
  ]);
});

test('startOrder orders the groups of parallel tests with an afterAll hook one by one', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44477' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        preprocess({ suite, testRun }) {
          testRun.startOrder([suite.allTests().find(t => t.title === 'b4')]);
        }
        onTestBegin(test) {
          console.log('%% start ' + test.title);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `
      export default {
        reporter: './reporter.ts',
        fullyParallel: true,
        // The project uses one worker, so the groups start one at a time.
        projects: [{ name: 'p', workers: 1 }],
      };
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('a1', async () => {});
    `,
    'b.test.ts': `
      import { test } from '@playwright/test';
      test.afterAll(async () => {});
      test('b1', async () => {});
      test('b2', async () => {});
      test('b3', async () => {});
      test('b4', async () => {});
    `,
  }, { reporter: '', workers: 2 });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    // With two workers, the tests of file b are two groups: b1 with b2, and b3 with b4.
    // Only the group of b4 starts first, in the declared order.
    'start b3',
    'start b4',
    'start a1',
    'start b1',
    'start b2',
  ]);
});

test('startOrder keeps the tests with the same worker fixtures together', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44477' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        preprocess({ suite, testRun }) {
          const tests = suite.allTests();
          testRun.startOrder(['d', 'c', 'b', 'a'].map(title => tests.find(t => t.title === title)));
        }
        onTestBegin(test, result) {
          console.log('%% start ' + test.title + ' in worker ' + result.workerIndex);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts' };`,
    'helper.ts': `
      import { test as base } from '@playwright/test';
      export const test = base.extend<{}, { workerFixture: string }>({
        workerFixture: [async ({}, use) => {
          await use('value');
        }, { scope: 'worker' }],
      });
    `,
    ...Object.fromEntries(['a', 'c'].map(title => [`${title}.test.ts`, `
      import { test } from '@playwright/test';
      test('${title}', async () => {});
    `])),
    ...Object.fromEntries(['b', 'd', 'e'].map(title => [`${title}.test.ts`, `
      import { test } from './helper';
      test('${title}', async ({ workerFixture }) => {});
    `])),
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    // Tests b, d and e have a worker fixture, so they cannot share a worker with a and c.
    // They start together at the position of d. The list does not make the worker restart for c.
    'start d in worker 0',
    'start b in worker 0',
    // Test e is not in the list, so it starts after the listed tests that share its worker.
    'start e in worker 0',
    'start c in worker 1',
    'start a in worker 1',
  ]);
});

test('startOrder keeps the tests of one repetition together', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44477' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        preprocess({ suite, testRun }) {
          // All repetitions of b, then all repetitions of a.
          const tests = suite.allTests();
          testRun.startOrder([...tests.filter(t => t.title === 'b'), ...tests.filter(t => t.title === 'a')]);
        }
        onTestBegin(test, result) {
          console.log('%% start ' + test.title + ' repetition ' + test.repeatEachIndex + ' in worker ' + result.workerIndex);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts' };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('a', async () => {});
    `,
    'b.test.ts': `
      import { test } from '@playwright/test';
      test('b', async () => {});
    `,
  }, { 'reporter': '', 'workers': 1, 'repeat-each': 3 });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    // Each repetition needs its own worker. The run starts 3 workers, as it does in the default order.
    'start b repetition 0 in worker 0',
    'start a repetition 0 in worker 0',
    'start b repetition 1 in worker 1',
    'start a repetition 1 in worker 1',
    'start b repetition 2 in worker 2',
    'start a repetition 2 in worker 2',
  ]);
});

test('startOrder accepts only tests and uses the first position of a repeated test', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44477' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        preprocess({ suite, testRun }) {
          const [a, b] = suite.allTests();
          for (const [name, list] of [['suites', suite.suites[0].suites], ['undefined', [a, undefined]]]) {
            try {
              testRun.startOrder(list);
              console.log('%% ' + name + ': no-throw');
            } catch (e) {
              console.log('%% ' + name + ': ' + e.message);
            }
          }
          // The failed calls do not count as the one permitted call.
          testRun.startOrder([b, a, b]);
        }
        onTestBegin(test) {
          console.log('%% start ' + test.title);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts' };`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('a', async () => {});
    `,
    'b.test.ts': `
      import { test } from '@playwright/test';
      test('b', async () => {});
    `,
  }, { reporter: '', workers: 1 });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual([
    'suites: TestRun.startOrder() accepts only tests.',
    'undefined: TestRun.startOrder() accepts only tests.',
    'start b',
    'start a',
  ]);
});

const signalHelper = `
  import fs from 'fs';
  import path from 'path';
  export function hasSignal(signal: string) {
    return fs.existsSync(path.join(process.env.SIGNAL_DIR, signal));
  }
  export async function signalAndWait(signal: string, waitFor: string) {
    fs.mkdirSync(process.env.SIGNAL_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.SIGNAL_DIR, signal), '');
    while (!hasSignal(waitFor))
      await new Promise(f => setTimeout(f, 100));
  }
`;

test('startOrder does not hold back the tests after a test that waits for a lock', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44477' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        preprocess({ suite, testRun }) {
          const tests = suite.allTests();
          testRun.startOrder(['locked1', 'locked2', 'free1', 'free2'].map(title => tests.find(t => t.title === title)));
        }
        onTestEnd(test, result) {
          console.log('%% ' + test.title + ':' + result.status);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `export default { reporter: './reporter.ts', fullyParallel: true };`,
    'helper.ts': signalHelper,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { hasSignal, signalAndWait } from './helper';
      test('free1', async () => {
        await signalAndWait('free1', 'locked1');
      });
      test('free2', async () => {
        // The start order puts locked1 before this test.
        expect(hasSignal('locked1')).toBe(true);
      });
      test('locked1', { lock: 'shared' }, async () => {
        // Only finishes when free1 runs at the same time, ahead of locked2 that waits for the lock.
        await signalAndWait('locked1', 'free1');
      });
      test('locked2', { lock: 'shared' }, async () => {
        // The lock makes this test wait for locked1, and locked1 only finishes after free1 starts.
        expect(hasSignal('free1')).toBe(true);
      });
    `,
  }, { reporter: '', workers: 2 }, { SIGNAL_DIR: test.info().outputPath('signals') });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines.sort()).toEqual(['free1:passed', 'free2:passed', 'locked1:passed', 'locked2:passed']);
});

test('startOrder does not hold back the tests after a test that waits for a worker of its project', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44477' } }, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'reporter.ts': `
      class Reporter {
        preprocess({ suite, testRun }) {
          const tests = suite.allTests();
          testRun.startOrder(['limited1', 'limited2', 'free1', 'free2'].map(title => tests.find(t => t.title === title)));
        }
        onTestEnd(test, result) {
          console.log('%% ' + test.title + ':' + result.status);
        }
      }
      export default Reporter;
    `,
    'playwright.config.ts': `
      export default {
        reporter: './reporter.ts',
        fullyParallel: true,
        projects: [
          { name: 'free', testMatch: /free\\.test\\.ts/ },
          { name: 'limited', testMatch: /limited\\.test\\.ts/, workers: 1 },
        ],
      };
    `,
    'helper.ts': signalHelper,
    'free.test.ts': `
      import { test, expect } from '@playwright/test';
      import { hasSignal, signalAndWait } from './helper';
      test('free1', async () => {
        await signalAndWait('free1', 'limited1');
      });
      test('free2', async () => {
        // The start order puts limited1 before this test.
        expect(hasSignal('limited1')).toBe(true);
      });
    `,
    'limited.test.ts': `
      import { test, expect } from '@playwright/test';
      import { hasSignal, signalAndWait } from './helper';
      test('limited1', async () => {
        // Only finishes when free1 runs at the same time, ahead of limited2 that waits for the worker of its project.
        await signalAndWait('limited1', 'free1');
      });
      test('limited2', async () => {
        // The workers limit makes this test wait for limited1, and limited1 only finishes after free1 starts.
        expect(hasSignal('free1')).toBe(true);
      });
    `,
  }, { reporter: '', workers: 2 }, { SIGNAL_DIR: test.info().outputPath('signals') });

  expect(result.exitCode).toBe(0);
  expect(result.outputLines.sort()).toEqual(['free1:passed', 'free2:passed', 'limited1:passed', 'limited2:passed']);
});
