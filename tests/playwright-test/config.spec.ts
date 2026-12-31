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

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { test, expect } from './playwright-test-fixtures';

test('should be able to define config', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { timeout: 12345 };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}, testInfo) => {
        expect(testInfo.timeout).toBe(12345);
      });
    `
  });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
});

test('should prioritize project timeout', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { timeout: 500, projects: [{ timeout: 10000}, {}] };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}, testInfo) => {
        await new Promise(f => setTimeout(f, 1500));
      });
    `
  });

  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(1);
  expect(result.failed).toBe(1);
  expect(result.output).toContain('Test timeout of 500ms exceeded.');
});

test('should prioritize command line timeout over project timeout', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { projects: [{ timeout: 10000}] };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}, testInfo) => {
        await new Promise(f => setTimeout(f, 1500));
      });
    `
  }, { timeout: '500' });

  expect(result.exitCode).toBe(1);
  expect(result.failed).toBe(1);
  expect(result.output).toContain('Test timeout of 500ms exceeded.');
});

test('should support failOnFlakyTests config option', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
        export default {
          failOnFlakyTests: true,
          retries: 1,
          reporter: [['line'], ['./reporter.js']],
        };
    `,
    'reporter.js': `
      module.exports = class Reporter {
        onBegin(config) {
          console.log('reporter.failOnFlakyTests:', config.failOnFlakyTests);
        }
      };
    `,
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test('flake', async ({}, testInfo) => {
        expect(testInfo.retry).toBe(1);
      });
    `,
  }, { 'retries': 1 });
  expect(result.exitCode).not.toBe(0);
  expect(result.flaky).toBe(1);
  expect(result.output).toContain('reporter.failOnFlakyTests: true');
});

test('should read config from --config, resolve relative testDir', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'my.config.ts': `
      import * as path from 'path';
      export default {
        testDir: 'dir',
      };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('ignored', async ({}) => {
      });
    `,
    'dir/b.test.ts': `
      import { test, expect } from '@playwright/test';
      test('run', async ({}) => {
      });
    `,
  }, { config: 'my.config.ts' });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.report.suites.length).toBe(1);
  expect(result.report.suites[0].file).toBe('b.test.ts');
});

test('should default testDir to the config file', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'dir/my.config.ts': `
      export default {};
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('ignored', async ({}) => {
      });
    `,
    'dir/b.test.ts': `
      import { test, expect } from '@playwright/test';
      test('run', async ({}) => {
      });
    `,
  }, { config: path.join('dir', 'my.config.ts') });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.report.suites.length).toBe(1);
  expect(result.report.suites[0].file).toBe('b.test.ts');
});

test('should be able to set reporters', async ({ runInlineTest }, testInfo) => {
  const reportFile = testInfo.outputPath('my-report.json');
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        reporter: [
          ['json', { outputFile: ${JSON.stringify(reportFile)} }],
          ['list'],
        ]
      };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async () => {
      });
    `
  }, { reporter: '' });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  const report = JSON.parse(fs.readFileSync(reportFile).toString());
  expect(report.suites[0].file).toBe('a.test.ts');
});

test('should support different testDirs', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      import * as path from 'path';
      export default { projects: [
        { testDir: __dirname },
        { testDir: 'dir' },
      ] };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('runs once', async ({}) => {
      });
    `,
    'dir/b.test.ts': `
      import { test, expect } from '@playwright/test';
      test('runs twice', async ({}) => {
      });
    `,
  });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(3);

  expect(result.report.suites[0].specs[0].tests.length).toBe(1);
  expect(result.report.suites[0].specs[0].title).toBe('runs once');

  expect(result.report.suites[1].specs[0].tests.length).toBe(2);
  expect(result.report.suites[1].specs[0].title).toBe('runs twice');
});


test('should allow root testDir and use it for relative paths', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'config/config.ts': `
      import * as path from 'path';
      export default {
        testDir: path.join(__dirname, '..'),
        projects: [{ testDir: path.join(__dirname, '..', 'dir') }]
      };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('fails', async ({}, testInfo) => {
        expect(1 + 1).toBe(3);
      });
    `,
    'dir/a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('fails', async ({}, testInfo) => {
        expect(1 + 1).toBe(3);
      });
    `,
  }, { config: path.join('config', 'config.ts') });

  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(0);
  expect(result.skipped).toBe(0);
  expect(result.failed).toBe(1);
  expect(result.output).toContain(`1) ${path.join('dir', 'a.test.ts')}:3:7 › fails`);
});

test('should throw when test() is called in config file', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      import { test, expect } from '@playwright/test';
      test('hey', () => {});
      export default {};
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('test', async ({}) => {
      });
    `,
  });
  expect(result.output).toContain('Playwright Test did not expect test() to be called here');
});

test('should filter by project, case-insensitive', async ({ runInlineTest }) => {
  const { passed, failed, outputLines, skipped } = await runInlineTest({
    'playwright.config.ts': `
      export default { projects: [
        { name: 'suite1' },
        { name: 'suite2' },
      ] };
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('pass', async ({}, testInfo) => {
        console.log('%%' + test.info().project.name);
      });
    `
  }, { project: 'SUite2' });
  expect(passed).toBe(1);
  expect(failed).toBe(0);
  expect(skipped).toBe(0);
  expect(new Set(outputLines)).toEqual(new Set([
    'suite2',
  ]));
});

test('should filter by project wildcard', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.js': `
      module.exports = {
        projects: [
         { name: 'project-name' },
         { name: 'foobar' }
        ]
      };
    `,
    'a.test.js': `
      const { test } = require('@playwright/test');
      test('one', async ({}) => {
        console.log('%%' + test.info().project.name);
      });    `
  }, { '--project': '*oj*t-Na*e' });
  expect(result.exitCode).toBe(0);
  expect(result.output).toContain('Running 1 test using 1 worker');
  expect(new Set(result.outputLines)).toEqual(new Set([
    'project-name',
  ]));
});

test('should print nice error when the project wildcard does not match anything', async ({ runInlineTest }) => {
  const { output, exitCode } = await runInlineTest({
    'playwright.config.ts': `
      export default { projects: [
        { name: 'suite1' },
        { name: 'suite2' },
      ] };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}, testInfo) => {
        console.log(testInfo.project.name);
      });
    `
  }, { '--project': ['not*found'] });
  expect(exitCode).toBe(1);
  expect(output).toContain('No projects matched. Available projects: "suite1", "suite2"');
});

test('should filter by project wildcard and exact name', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.js': `
      module.exports = {
        projects: [
         { name: 'first' },
         { name: 'fooBar' },
         { name: 'foobarBaz' },
         { name: 'prefix' },
         { name: 'prefixEnd' },
        ]
      };
    `,
    'a.test.js': `
      const { test } = require('@playwright/test');
      test('one', async ({}) => {
        console.log('%%' + test.info().project.name);
      });    `
  }, { '--project': ['first', '*bar', 'pref*x'] });
  expect(result.exitCode).toBe(0);
  expect(new Set(result.outputLines)).toEqual(new Set(['first', 'fooBar', 'prefix']));
});

test('should not run non-default project by default', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.js': `
      module.exports = {
        projects: [
          { name: 'default' },
          { name: 'non-default', default: false },
        ]
      };
    `,
    'a.test.js': `
      const { test } = require('@playwright/test');
      test('one', async ({}) => {
        console.log('%%' + test.info().project.name);
      });
    `
  });
  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual(['default']);
});

test('should run non-default project when selected by name', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.js': `
      module.exports = {
        projects: [
          { name: 'default' },
          { name: 'non-default', default: false },
        ]
      };
    `,
    'a.test.js': `
      const { test } = require('@playwright/test');
      test('one', async ({}) => {
        console.log('%%' + test.info().project.name);
      });
    `
  }, { '--project': ['Non-Default'] });
  expect(result.exitCode).toBe(0);
  expect(result.outputLines).toEqual(['non-default']);
});

test('should match non-default project by wildcard', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.js': `
      module.exports = {
        projects: [
          { name: 'foo-default' },
          { name: 'foo-non-default', default: false },
          { name: 'bar-non-default', default: false },
        ]
      };
    `,
    'a.test.js': `
      const { test } = require('@playwright/test');
      test('one', async ({}) => {
        console.log('%%' + test.info().project.name);
      });
    `
  }, { '--project': ['foo-*'] });
  expect(result.exitCode).toBe(0);
  expect(new Set(result.outputLines)).toEqual(new Set(['foo-default', 'foo-non-default']));
});

test('should print nice error when project is unknown', async ({ runInlineTest }) => {
  const { output, exitCode } = await runInlineTest({
    'playwright.config.ts': `
      export default { projects: [
        { name: 'suite1' },
        { name: 'suite2' },
      ] };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}, testInfo) => {});
    `
  }, { project: 'suite3' });
  expect(exitCode).toBe(1);
  expect(output).toContain('Project(s) "suite3" not found. Available projects: "suite1", "suite2"');
});

test('should print nice error when project is unknown and launching UI mode', async ({ runInlineTest }) => {
  // Prevent UI mode from opening and the test never finishing
  test.setTimeout(5000);
  const { output, exitCode } = await runInlineTest({
    'playwright.config.ts': `
      export default { projects: [
        { name: 'suite1' },
        { name: 'suite2' },
      ] };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}, testInfo) => {});
    `
  }, { project: 'suite3', ui: true });
  expect(exitCode).toBe(1);
  expect(output).toContain('Project(s) "suite3" not found. Available projects: "suite1", "suite2"');
});

test('should filter by project list, case-insensitive', async ({ runInlineTest }) => {
  const { passed, failed, outputLines, skipped } = await runInlineTest({
    'playwright.config.ts': `
      export default { projects: [
        { name: 'suite1' },
        { name: 'suite2' },
        { name: 'suite3' },
        { name: 'suite4' },
      ] };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}, testInfo) => {
        console.log('%%' + test.info().project.name);
      });
    `
  }, { project: ['SUite2',  'Suite3'] });
  expect(passed).toBe(2);
  expect(failed).toBe(0);
  expect(skipped).toBe(0);
  expect(new Set(outputLines)).toEqual(new Set(['suite3', 'suite2']));
});

test('should filter when duplicate project names exist', async ({ runInlineTest }) => {
  const { passed, failed, outputLines, skipped } = await runInlineTest({
    'playwright.config.ts': `
      export default { projects: [
        { name: 'suite1' },
        { name: 'suite2' },
        { name: 'suite1' },
        { name: 'suite4' },
      ] };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}, testInfo) => {
        console.log('%%' + test.info().project.name);
      });
    `
  }, { project: ['suite1',  'sUIte4'] });
  expect(passed).toBe(3);
  expect(failed).toBe(0);
  expect(skipped).toBe(0);
  expect(new Set(outputLines)).toEqual(new Set(['suite1', 'suite1', 'suite4']));
});

test('should print nice error when some of the projects are unknown', async ({ runInlineTest }) => {
  const { output, exitCode } = await runInlineTest({
    'playwright.config.ts': `
      export default { projects: [
        { name: 'suite1' },
        { name: 'suite2' },
      ] };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}, testInfo) => {
        console.log(testInfo.project.name);
      });
    `
  }, { project: ['suitE1', 'suIte3', 'SUite4'] });
  expect(exitCode).toBe(1);
  expect(output).toContain('Project(s) "suIte3", "SUite4" not found. Available projects: "suite1", "suite2"');
});

test('should print nice error when project name is not stable', async ({ runInlineTest }) => {
  const { output, exitCode } = await runInlineTest({
    'playwright.config.ts': `
      export default { projects: [
        { name: \`calculated \$\{Date.now()\}\` },
      ] };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}, testInfo) => {
        console.log(testInfo.project.name);
      });
    `
  });
  expect(exitCode).toBe(1);
  expect(output).toContain('not found in the worker process. Make sure project name does not change.');
});

test('should work without config file', async ({ runInlineTest }) => {
  const { exitCode, passed, failed, skipped } = await runInlineTest({
    'playwright.config.ts': `
      throw new Error('This file should not be required');
    `,
    'dir/a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}) => {
        test.expect(1 + 1).toBe(2);
      });
    `
  }, { config: 'dir' });
  expect(exitCode).toBe(0);
  expect(passed).toBe(1);
  expect(failed).toBe(0);
  expect(skipped).toBe(0);
});

test('should inherit use options in projects', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        use: { foo: 'config' },
        projects: [{
          use: { bar: 'project' },
        }]
      };
    `,
    'a.test.ts': `
      import { test as base, expect } from '@playwright/test';
      const test = base.extend({ foo: ['', {option:true}], bar: ['', {option: true}] });
      test('pass', async ({ foo, bar  }, testInfo) => {
        test.expect(foo).toBe('config');
        test.expect(bar).toBe('project');
      });
    `
  });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
});

test('should support ignoreSnapshots config option', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        ignoreSnapshots: true,
        projects: [
          { name: 'p1' },
          { name: 'p2', ignoreSnapshots: false },
        ]
      };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}, testInfo) => {
        testInfo.snapshotSuffix = '';
        expect(testInfo.project.name).toMatchSnapshot();
      });
    `
  });

  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(1);
  expect(result.failed).toBe(1);
  expect(result.output).not.toContain(`pass-1-p1.txt, writing actual.`);
  expect(result.output).toContain(`pass-1-p2.txt, writing actual.`);
});

test('should validate workers option set to percent', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44264' } }, async ({ runInlineTest }, testInfo) => {
  const percentWorkers = Math.max(1, Math.floor(os.cpus().length / 2));
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        workers: '50%',
        reporter: [['./reporter.ts']],
        projects: [
          { name: 'limited', workers: 10 },
          { name: 'percent', workers: '50%' },
          { name: 'unlimited' },
        ],
      };
    `,
    'reporter.ts': `
      import type { FullConfig, Reporter } from '@playwright/test/reporter';
      export default class implements Reporter {
        onBegin(config: FullConfig) {
          console.log('project workers: ' + config.projects.map(p => p.name + '=' + p.workers).join(', '));
        }
      }
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}, testInfo) => {
        expect(testInfo.project.workers).toBe({
          limited: 10,
          percent: ${percentWorkers},
          unlimited: undefined,
        }[testInfo.project.name]);
      });
    `
  }, { reporter: '' });
  expect(result.exitCode).toBe(0);
  expect(result.output).toContain('project workers: limited=10, percent=' + percentWorkers + ', unlimited=undefined');
});

test('should throw when workers option is invalid', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
        export default {
          workers: ''
        };
      `,
    'a.test.ts': `
        import { test, expect } from '@playwright/test';
        test('pass', async () => {
        });
      `
  });

  expect(result.exitCode).toBe(1);
  expect(result.output).toContain('config.workers must be a number or percentage');
});

test('should throw when workers is negative via CLI (regression for #39938)', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `export default {};`,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('pass', () => {});
    `,
  }, { workers: -1 });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain('Workers must be a positive number');
});

test('should throw when workers is an invalid percentage via CLI (regression for #41679)', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `export default {};`,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('fails', () => { expect(1).toBe(2); });
    `,
  }, { workers: 'abc%' });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain('Workers abc% must be a number or percentage.');
});

test('should throw when workers is NaN in config', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45220' } }, async ({ runCLICommand }) => {
  const result = await runCLICommand({
    'playwright.config.ts': `export default { workers: NaN };`,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('fails', () => { expect(1).toBe(2); });
    `,
  }, 'test');
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('Workers must be a positive number, received NaN.');
});

test('should validate non-negative CLI options', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44488' } }, async ({ runInlineTest }) => {
  const invalidOptions = {
    'retries': 'abc',
    'timeout': '-5',
    'repeat-each': '5ms',
    'max-failures': '',
    'global-timeout': 'Infinity',
  };
  for (const [option, value] of Object.entries(invalidOptions)) {
    const result = await runInlineTest({
      'a.test.ts': `
        import { test } from '@playwright/test';
        test('pass', () => {});
      `,
    }, { [option]: value });
    expect.soft(result.exitCode, `--${option}=${value}`).toBe(1);
    expect.soft(result.output).toContain(`--${option} must be a non-negative number`);
  }

  const result = await runInlineTest({}, {
    'retries': 0,
    'timeout': 0,
    'repeat-each': 0,
    'max-failures': 0,
    'global-timeout': 0,
    'pass-with-no-tests': true,
  });
  expect(result.exitCode).toBe(0);
  expect(result.report.config).toMatchObject({
    globalTimeout: 0,
    maxFailures: 0,
    projects: [{ repeatEach: 0, retries: 0, timeout: 0 }],
  });
});

test('should work with undefined values and base', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        updateSnapshots: undefined,
      };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}, testInfo) => {
        expect(testInfo.config.updateSnapshots).toBe('default');
      });
    `
  });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
});

test('should have correct types for the config', async ({ runTSC }) => {
  const result = await runTSC({
    'playwright.config.ts': `
      import { defineConfig } from '@playwright/test';

      export default defineConfig({
        webServer: [
          {
            command: 'echo 123',
            env: { PORT: '123' },
            port: 123,
          },
          {
            command: 'echo 123',
            env: { NODE_ENV: 'test' },
            port: 8082,
          },
        ],
        globalSetup: './globalSetup',
        // @ts-expect-error
        globalTeardown: null,
        projects: [
          {
            name: 'project name',
          }
        ],
      });
  `
  });
  expect(result.exitCode).toBe(0);
});

test('should not allow tracesDir in launchOptions', async ({ runTSC }) => {
  const result = await runTSC({
    'playwright.config.ts': `
      import { defineConfig } from '@playwright/test';

      export default defineConfig({
        use: {
          launchOptions: {
            tracesDir: 'foo',
          },
        },
      });
  `
  });
  expect(result.exitCode).not.toBe(0);
});

test('should merge configs', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      import { defineConfig, expect } from '@playwright/test';
      const baseConfig = defineConfig({
        timeout: 10,
        use: {
          foo: 1,
        },
        expect: {
          timeout: 11,
        },
        projects: [
          {
            name: 'A',
            timeout: 20,
          }
        ],
      });
      const derivedConfig = defineConfig(baseConfig, {
        timeout: 30,
        use: {
          bar: 2,
        },
        expect: {
          timeout: 12,
        },
        projects: [
          { name: 'B', timeout: 40 },
          { name: 'A', timeout: 50 },
        ],
        webServer: {
          command: 'echo 123',
        }
      });

      expect(derivedConfig).toEqual(expect.objectContaining({
        timeout: 30,
        use: { foo: 1, bar: 2 },
        expect: { timeout: 12 },
        projects: [
          { name: 'A', timeout: 50, use: {} },
          { name: 'B', timeout: 40 },
        ],
        webServer: [{
          command: 'echo 123',
        }]
      }));

      // Should not add an empty project list.
      expect(defineConfig({}, {}).projects).toBeUndefined();
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('pass', async ({}) => {});
    `
  });
  expect(result.exitCode).toBe(0);
});

test('should merge projects in the config', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      import { defineConfig, expect } from '@playwright/test';
      const baseConfig = defineConfig({
        projects: [{ name: 'A', timeout: 5_000 }, { name: 'B', timeout: 6_000 }],
      });
      const derivedConfig = defineConfig(baseConfig, {
        projects: [{ name: 'A', timeout: 7_000 }, { name: 'C', timeout: 8_000 }],
      });

      expect(derivedConfig).toEqual(expect.objectContaining({
        projects: [
          { name: 'A', timeout: 7_000, use: {} },
          { name: 'B', timeout: 6_000 },
          { name: 'C', timeout: 8_000 },
        ],
      }));
    `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('pass', async ({}) => {});
    `
  });
  expect(result.exitCode).toBe(0);
});

test('should throw on invalid config.tsconfig option', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        tsconfig: true,
      };
    `,
  });

  expect(result.exitCode).toBe(1);
  expect(result.output).toContain(`config.tsconfig must be a string`);
});

test('should throw on nonexistant config.tsconfig', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        tsconfig: './does-not-exist.json',
      };
    `,
  });

  expect(result.exitCode).toBe(1);
  expect(result.output).toContain(`config.tsconfig does not exist`);
});

test('should throw on invalid --tsconfig', async ({ runInlineTest }) => {
  const result = await runInlineTest({}, { 'tsconfig': 'does-not-exist.json' });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain(`--tsconfig "does-not-exist.json" does not exist`);
});

test('should expose process.argv as config.argv and not pollute test discovery', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {};
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}, testInfo) => {
        expect(testInfo.timeout).toBe(7777);
        expect(testInfo.config.argv).toContain('--build-path=/foo');
        expect(testInfo.config.argv).toContain('--env=staging');
        expect(testInfo.config.argv).toContain('--');
      });
    `
  }, { timeout: '7777' }, {}, { additionalArgs: ['--', '--build-path=/foo', '--env=staging'] });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
});

test('config.argv should be visible in globalSetup and reporter', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        globalSetup: './global-setup.ts',
        reporter: './my-reporter.ts',
      };
    `,
    'global-setup.ts': `
      export default async (config) => {
        console.log('GLOBAL_SETUP_HAS_ARG=' + config.argv.includes('--build-path=/foo'));
      };
    `,
    'my-reporter.ts': `
      class MyReporter {
        onBegin(config) {
          console.log('REPORTER_HAS_ARG=' + config.argv.includes('--build-path=/foo'));
        }
      }
      export default MyReporter;
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async () => {});
    `
  }, { reporter: '' }, {}, { additionalArgs: ['--', '--build-path=/foo'] });

  expect(result.exitCode).toBe(0);
  expect(result.output).toContain(`GLOBAL_SETUP_HAS_ARG=true`);
  expect(result.output).toContain(`REPORTER_HAS_ARG=true`);
});
