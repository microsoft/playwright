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

import { test, expect, parseTestRunnerOutput } from './playwright-test-fixtures';

// Prints the script kind and the project name, for example "setup:A".
const scripts = {
  'setup.ts': `
    export default async (config, project) => {
      console.log('\\n%%setup:' + project.name);
    };
  `,
  'teardown.ts': `
    export default async (config, project) => {
      console.log('\\n%%teardown:' + project.name);
    };
  `,
};

const testFile = {
  'test.spec.ts': `
    import { test, expect } from '@playwright/test';
    test('test', async ({}, testInfo) => {
      console.log('\\n%%test:' + testInfo.project.name);
    });
  `,
};

test('should run project setup and teardown scripts around the tests', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'dir/playwright.config.ts': `
      import * as path from 'path';
      export default {
        testDir: '..',
        globalSetup: './globalSetup.ts',
        globalTeardown: './globalTeardown.ts',
        projects: [
          { name: 'A', setupScript: './setup', teardownScript: path.join(__dirname, 'teardown.ts') },
        ],
      };
    `,
    'dir/globalSetup.ts': `
      export default async () => {
        console.log('\\n%%global-setup');
      };
    `,
    'dir/globalTeardown.ts': `
      export default async () => {
        console.log('\\n%%global-teardown');
      };
    `,
    'dir/setup.ts': `
      export default async (config, project) => {
        console.log('\\n%%setup:' + project.name + ':' + config.projects.map(p => p.name).join(','));
      };
    `,
    'dir/teardown.ts': `
      export default async (config, project) => {
        console.log('\\n%%teardown:' + project.name + ':' + config.projects.map(p => p.name).join(','));
      };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('one', async ({}) => {
        console.log('\\n%%test-one');
      });
      test('two', async ({}) => {
        console.log('\\n%%test-two');
      });
    `,
  }, { config: 'dir', workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(2);
  expect(result.outputLines).toEqual([
    'global-setup',
    'setup:A:A',
    'test-one',
    'test-two',
    'teardown:A:A',
    'global-teardown',
  ]);
});

test('should run the function returned from project setup script', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'A', setupScript: ['./setup1.ts', './setup2.ts'], teardownScript: ['./teardown1.ts', './teardown2.ts'] },
        ],
      };
    `,
    'setup1.ts': `
      export default async () => {
        console.log('\\n%%setup1');
        return async () => console.log('\\n%%setup1-returned');
      };
    `,
    'setup2.ts': `
      export default () => {
        console.log('\\n%%setup2');
        return () => console.log('\\n%%setup2-returned');
      };
    `,
    'teardown1.ts': `
      export default async () => {
        console.log('\\n%%teardown1');
      };
    `,
    'teardown2.ts': `
      export default async () => {
        console.log('\\n%%teardown2');
      };
    `,
    ...testFile,
  }, { workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.outputLines).toEqual([
    'setup1',
    'setup2',
    'test:A',
    'setup2-returned',
    'setup1-returned',
    'teardown1',
    'teardown2',
  ]);
});

test('should keep project set up until dependent projects and teardown project finish', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'base', setupScript: './setup.ts', teardownScript: './teardown.ts', teardown: 'cleanup' },
          { name: 'cleanup', setupScript: './setup.ts', teardownScript: './teardown.ts' },
          { name: 'A', dependencies: ['base'], setupScript: './setup.ts', teardownScript: './teardown.ts' },
          { name: 'B', dependencies: ['A'], setupScript: './setup.ts', teardownScript: './teardown.ts' },
        ],
      };
    `,
    ...scripts,
    ...testFile,
  }, { workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(4);
  expect(result.outputLines).toEqual([
    'setup:base',
    'test:base',
    'setup:A',
    'test:A',
    'setup:B',
    'test:B',
    'teardown:B',
    'teardown:A',
    'setup:cleanup',
    'test:cleanup',
    'teardown:cleanup',
    'teardown:base',
  ]);
});

test('should tear down project before unrelated projects that run later', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'A', setupScript: './setup.ts', teardownScript: './teardown.ts' },
          { name: 'B', setupScript: './setup.ts', teardownScript: './teardown.ts' },
          { name: 'C', dependencies: ['B'], setupScript: './setup.ts', teardownScript: './teardown.ts' },
        ],
      };
    `,
    ...scripts,
    ...testFile,
  }, { workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(3);
  expect(result.outputLines).toEqual([
    'setup:A',
    'setup:B',
    'test:A',
    'test:B',
    'teardown:A',
    'setup:C',
    'test:C',
    'teardown:C',
    'teardown:B',
  ]);
});

test('should run scripts of a dependency project that has no tests', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'resources', testMatch: 'no-tests-here', setupScript: './setup.ts', teardownScript: './teardown.ts' },
          { name: 'A', dependencies: ['resources'] },
        ],
      };
    `,
    ...scripts,
    ...testFile,
  }, { workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.outputLines).toEqual([
    'setup:resources',
    'test:A',
    'teardown:resources',
  ]);
});

test('should only run scripts of the projects that run', async ({ runInlineTest }) => {
  const files = {
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'base', testMatch: 'base.spec.ts', setupScript: './setup.ts', teardownScript: './teardown.ts' },
          { name: 'A', testMatch: 'a.spec.ts', dependencies: ['base'], setupScript: './setup.ts', teardownScript: './teardown.ts' },
          { name: 'B', testMatch: 'b.spec.ts', setupScript: './setup.ts', teardownScript: './teardown.ts' },
        ],
      };
    `,
    ...scripts,
    'base.spec.ts': testFile['test.spec.ts'],
    'a.spec.ts': testFile['test.spec.ts'],
    'b.spec.ts': testFile['test.spec.ts'],
  };

  await test.step('project filter', async () => {
    const result = await runInlineTest(files, { workers: 1, project: 'B' });
    expect(result.exitCode).toBe(0);
    expect(result.outputLines).toEqual(['setup:B', 'test:B', 'teardown:B']);
  });

  await test.step('file filter', async () => {
    const result = await runInlineTest(files, { workers: 1 }, undefined, { additionalArgs: ['b.spec.ts'] });
    expect(result.exitCode).toBe(0);
    expect(result.outputLines).toEqual(['setup:B', 'test:B', 'teardown:B']);
  });

  await test.step('no dependencies', async () => {
    const result = await runInlineTest(files, { workers: 1, project: 'A' }, undefined, { additionalArgs: ['--no-deps'] });
    expect(result.exitCode).toBe(0);
    expect(result.outputLines).toEqual(['setup:A', 'test:A', 'teardown:A']);
  });

  await test.step('list', async () => {
    const result = await runInlineTest(files, { workers: 1 }, undefined, { additionalArgs: ['--list'] });
    expect(result.exitCode).toBe(0);
    expect(result.outputLines).toEqual([]);
  });
});

test('should not run the project and its dependents when project setup script fails', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'base', setupScript: './failing-setup.ts', teardownScript: './teardown.ts' },
          { name: 'A', dependencies: ['base'], setupScript: './setup.ts', teardownScript: './teardown.ts' },
          { name: 'B', setupScript: './setup.ts', teardownScript: './teardown.ts' },
        ],
      };
    `,
    'failing-setup.ts': `
      export default async (config, project) => {
        console.log('\\n%%setup:' + project.name);
        throw new Error('Oh my!');
      };
    `,
    ...scripts,
    ...testFile,
  }, { workers: 1 });
  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(1);
  expect(result.didNotRun).toBe(2);
  expect(result.output).toContain('Error: Oh my!');
  expect(result.output).toContain('failing-setup.ts:4');
  expect(result.outputLines).toEqual([
    'setup:base',
    'teardown:base',
    'setup:B',
    'test:B',
    'teardown:B',
  ]);
});

test('should fail the run when project teardown script fails', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'A', setupScript: './setup.ts', teardownScript: ['./failing-teardown.ts', './teardown.ts'] },
          { name: 'B', dependencies: ['A'] },
        ],
      };
    `,
    'setup.ts': `
      export default async (config, project) => {
        console.log('\\n%%setup:' + project.name);
        return () => {
          throw new Error('Oh my returned!');
        };
      };
    `,
    'failing-teardown.ts': `
      export default async (config, project) => {
        throw new Error('Oh my teardown!');
      };
    `,
    'teardown.ts': scripts['teardown.ts'],
    ...testFile,
  }, { workers: 1 });
  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(2);
  expect(result.output).toContain('Error: Oh my returned!');
  expect(result.output).toContain('Error: Oh my teardown!');
  expect(result.outputLines).toEqual([
    'setup:A',
    'test:A',
    'test:B',
    'teardown:A',
  ]);
});

test('should run project teardown script when tests fail', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'A', setupScript: './setup.ts', teardownScript: './teardown.ts' },
          { name: 'B', dependencies: ['A'], setupScript: './setup.ts', teardownScript: './teardown.ts' },
        ],
      };
    `,
    ...scripts,
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('test', async ({}, testInfo) => {
        console.log('\\n%%test:' + testInfo.project.name);
        expect(testInfo.project.name).toBe('B');
      });
    `,
  }, { workers: 1 });
  expect(result.exitCode).toBe(1);
  expect(result.failed).toBe(1);
  expect(result.didNotRun).toBe(1);
  expect(result.outputLines).toEqual([
    'setup:A',
    'test:A',
    'teardown:A',
  ]);
});

test('should not set up projects after max failures', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        maxFailures: 1,
        projects: [
          { name: 'A', setupScript: './setup.ts', teardownScript: './teardown.ts', teardown: 'cleanup' },
          { name: 'cleanup', setupScript: './setup.ts', teardownScript: './teardown.ts' },
          { name: 'B', setupScript: './setup.ts', teardownScript: './teardown.ts' },
          { name: 'C', dependencies: ['B'], setupScript: './setup.ts', teardownScript: './teardown.ts' },
        ],
      };
    `,
    ...scripts,
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('test', async ({}, testInfo) => {
        console.log('\\n%%test:' + testInfo.project.name);
        expect(testInfo.project.name).not.toBe('A');
      });
    `,
  }, { workers: 1 });
  expect(result.exitCode).toBe(1);
  expect(result.failed).toBe(1);
  expect(result.outputLines).toEqual([
    'setup:A',
    'setup:B',
    'test:A',
    'teardown:B',
    'setup:cleanup',
    'test:cleanup',
    'teardown:cleanup',
    'teardown:A',
  ]);
});

test('should pass environment variables from project setup script to tests', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'A', setupScript: './setup.ts' },
          { name: 'B', dependencies: ['A'] },
        ],
      };
    `,
    'setup.ts': `
      export default async (config, project) => {
        process.env.FROM_SETUP = 'value from ' + project.name;
      };
    `,
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('test', async ({}, testInfo) => {
        console.log('\\n%%' + testInfo.project.name + ':' + process.env.FROM_SETUP);
      });
    `,
  }, { workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(2);
  expect(result.outputLines).toEqual([
    'A:value from A',
    'B:value from A',
  ]);
});

test('should validate project setup and teardown scripts', async ({ runInlineTest }) => {
  await test.step('not a string', async () => {
    const result = await runInlineTest({
      'playwright.config.ts': `
        export default { projects: [{ name: 'A', setupScript: 42 }] };
      `,
      ...testFile,
    });
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('config.projects[0].setupScript must be a string');
  });

  await test.step('not a string in the list', async () => {
    const result = await runInlineTest({
      'playwright.config.ts': `
        export default { projects: [{ name: 'A', teardownScript: ['./teardown.ts', 42] }] };
      `,
      ...scripts,
      ...testFile,
    });
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('config.projects[0].teardownScript[1] must be a string');
  });

  await test.step('not a function', async () => {
    const result = await runInlineTest({
      'playwright.config.ts': `
        export default { projects: [{ name: 'A', setupScript: './setup.ts' }] };
      `,
      'setup.ts': `
        export default { foo: 'bar' };
      `,
      ...testFile,
    });
    expect(result.exitCode).toBe(1);
    expect(result.didNotRun).toBe(1);
    expect(result.output).toContain(`setup.ts: file must export a single function.`);
  });
});

test('should check types of project setup and teardown scripts', async ({ runTSC }) => {
  const result = await runTSC({
    'playwright.config.ts': `
      import { defineConfig } from '@playwright/test';
      export default defineConfig({
        projects: [
          { name: 'A', setupScript: './setup.ts', teardownScript: ['./teardown.ts'] },
          // @ts-expect-error
          { name: 'B', setupScript: 42 },
          // @ts-expect-error
          { name: 'C', teardownScript: [42] },
        ],
      });
    `,
    'setup.ts': `
      import type { FullConfig, FullProject } from '@playwright/test';
      export default async function setup(config: FullConfig, project: FullProject) {
        const names: string[] = [project.name, ...config.projects.map(p => p.name)];
        return async () => {};
      }
    `,
    'teardown.ts': `
      import type { FullConfig, FullProject } from '@playwright/test';
      export default async function teardown(config: FullConfig, project: FullProject) {
        const baseURL: string | undefined = project.use.baseURL;
      }
    `,
  });
  expect(result.exitCode).toBe(0);
});

test('should run project teardown script when the test run is interrupted', async ({ interactWithTestRunner }) => {
  test.skip(process.platform === 'win32', 'No sending SIGINT on Windows');

  const testProcess = await interactWithTestRunner({
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'A', setupScript: './setup.ts', teardownScript: './teardown.ts' },
          { name: 'B', dependencies: ['A'], setupScript: './setup.ts', teardownScript: './teardown.ts' },
          { name: 'C', dependencies: ['B'], setupScript: './setup.ts', teardownScript: './teardown.ts' },
        ],
      };
    `,
    ...scripts,
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('test', async ({}, testInfo) => {
        console.log('\\n%%test:' + testInfo.project.name);
        if (testInfo.project.name === 'B') {
          console.log('\\n%%SEND-SIGINT%%');
          await new Promise(() => {});
        }
      });
    `,
  }, { workers: 1 });
  await testProcess.waitForOutput('%%SEND-SIGINT%%');
  process.kill(-testProcess.process.pid!, 'SIGINT');
  const { exitCode } = await testProcess.exited;
  expect(exitCode).toBe(130);

  const result = parseTestRunnerOutput(testProcess.output);
  expect(result.passed).toBe(1);
  expect(result.interrupted).toBe(1);
  expect(result.outputLines).toEqual([
    'setup:A',
    'test:A',
    'setup:B',
    'test:B',
    'SEND-SIGINT%%',
    'teardown:B',
    'teardown:A',
  ]);
});
