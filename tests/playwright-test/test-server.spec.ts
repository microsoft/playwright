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

// @ts-nocheck

import path from 'path';
import fs from 'fs';
import { stripVTControlCharacters } from 'util';

import { test as baseTest, expect } from './ui-mode-fixtures';
import { TestServerConnection } from '../../packages/playwright/lib/isomorphic';
import ws from 'ws';
import type { TestChildProcess } from '../config/commonFixtures';

class WSTransport {
  private _ws: ws.WebSocket;
  constructor(url: string) {
    this._ws = new ws.WebSocket(url);
  }
  onmessage(listener: (message: string) => void) {
    this._ws.addEventListener('message', event => {
      if (process.env.PWTEST_DEBUG)
        console.log('[test-server >>]', event.data.toString());
      listener(event.data.toString());
    });
  }
  onopen(listener: () => void) {
    this._ws.addEventListener('open', listener);
  }
  onerror(listener: () => void) {
    this._ws.addEventListener('error', listener);
  }
  onclose(listener: () => void) {
    this._ws.addEventListener('close', listener);
  }
  send(data: string) {
    if (process.env.PWTEST_DEBUG)
      console.log('[test-server <<]', data);
    this._ws.send(data);
  }
  close() {
    this._ws.close();
  }
}

class TestServerConnectionUnderTest extends TestServerConnection {
  events: [string, any][] = [];

  constructor(wsUrl: string) {
    super(new WSTransport(wsUrl));
    this.onTestFilesChanged(params => this.events.push(['testFilesChanged', params]));
    this.onStdio(params => this.events.push(['stdio', params]));
    this.onLoadTraceRequested(params => this.events.push(['loadTraceRequested', params]));
    this.onTestPaused(params => this.events.push(['testPaused', params]));
    this.onReport(params => this.events.push(['report', params]));
  }
}

const test = baseTest.extend<{ startTestServer: (options?: { env?: NodeJS.ProcessEnv }) => Promise<TestServerConnectionUnderTest> }>({
  startTestServer: async ({ startCLICommand }, use, testInfo) => {
    let testServerProcess: TestChildProcess | undefined;
    await use(async options => {
      testServerProcess = await startCLICommand({}, 'test-server', [], {}, options?.env);
      await testServerProcess.waitForOutput('Listening on');
      const line = testServerProcess.output.split('\n').find(l => l.includes('Listening on'));
      const wsEndpoint = line!.split(' ')[2];
      return new TestServerConnectionUnderTest(wsEndpoint);
    });
    await testServerProcess?.kill();
  }
});

const filesWithDependency = {
  'src/button.ts': `
    export const label = 'Button';
  `,
  'src/button.test.ts': `
    import { test, expect } from '@playwright/test';
    import { label } from './button';

    test('pass', async () => {
      expect(label).toBe('Button');
    });
  `,
};

test('file watching', async ({ startTestServer, writeFiles }, testInfo) => {
  await writeFiles({
    'utils.ts': `
      export const expected = 42;
      `,
    'a.test.ts': `
      import { test } from '@playwright/test';
      import { expected } from "./utils";
      test('foo', () => {
        expect(123).toBe(expected);
      });
      `,
  });

  const testServerConnection = await startTestServer();
  const tests = await testServerConnection.listTests({});
  expect(tests.report.map(e => e.method)).toEqual(['onConfigure', 'onProject', 'onBegin', 'onEnd']);

  await testServerConnection.watch({ fileNames: [testInfo.outputPath('a.test.ts')] });

  await writeFiles({
    'utils.ts': `
      export const expected = 123;
      `,
  });

  await expect.poll(() => testServerConnection.events).toHaveLength(1);
  expect(testServerConnection.events).toEqual([
    ['testFilesChanged', { testFiles: [testInfo.outputPath('a.test.ts')] }]
  ]);
});

test('file watching with a directory', async ({ startTestServer, writeFiles }, testInfo) => {
  // The VS Code extension watches the test dir with a trailing separator when watching all tests,
  // and a directory without it when watching a folder.
  await writeFiles({
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('foo', () => {});
      `,
  });

  const testServerConnection = await startTestServer();
  expect(await testServerConnection.runTests({ locations: [] })).toEqual({ status: 'passed' });

  await testServerConnection.watch({ fileNames: [testInfo.outputPath() + path.sep] });

  await writeFiles({
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('foo', () => {});
      test('bar', () => {});
      `,
  });

  const changedEvents = () => testServerConnection.events.filter(e => e[0] === 'testFilesChanged');
  await expect.poll(changedEvents).toEqual([
    ['testFilesChanged', { testFiles: [testInfo.outputPath('a.test.ts')] }]
  ]);
});

for (const separator of ['', path.sep]) {
  test(`directory watching with external dependency${separator ? ' and trailing separator' : ''}`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44299' },
  }, async ({ startTestServer, writeFiles }, testInfo) => {
    await writeFiles({
      'playwright.config.ts': `
        export default { testDir: './tests' };
      `,
      'utils/helper.ts': `
        export const expected = 42;
      `,
      'tests/nested/a.test.ts': `
        import { test, expect } from '@playwright/test';
        import { expected } from '../../utils/helper';
        test('foo', () => expect(expected).toBe(123));
      `,
    });

    const testServerConnection = await startTestServer();
    const tests = await testServerConnection.listTests({});
    expect(tests.report.map(e => e.method)).toEqual(['onConfigure', 'onProject', 'onBegin', 'onEnd']);

    await testServerConnection.watch({ fileNames: [testInfo.outputPath('tests') + separator] });
    await writeFiles({
      'utils/helper.ts': `
        export const expected = 123;
      `,
    });

    await expect.poll(() => testServerConnection.events).toEqual([
      ['testFilesChanged', { testFiles: [testInfo.outputPath('tests', 'nested', 'a.test.ts')] }]
    ]);
    expect(await testServerConnection.runTests({ locations: [] })).toEqual({ status: 'passed' });
  });
}

test('should list tests with testIdAttribute', async ({ startTestServer, writeFiles }) => {
  await writeFiles({
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('foo', () => {});
      `,
    'playwright.config.ts': `
        export default {
        projects: [{
          name: 'chromium',
          use: {
            testIdAttribute: 'testId',
          }
        }]
      };
      `,
  });

  const testServerConnection = await startTestServer();
  const events = await testServerConnection.listFiles({});
  const onProject = events.report.find(e => e.method === 'onProject').params.project;
  expect(onProject.name).toBe('chromium');
  expect(onProject.use.testIdAttribute).toBe('testId');
});

test('should list non-default projects', async ({ startTestServer, writeFiles }) => {
  await writeFiles({
    'a.test.ts': `
      import { test } from '@playwright/test';
      test('foo', () => {});
      `,
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'default' },
          { name: 'non-default', default: false },
        ]
      };
      `,
  });

  const testServerConnection = await startTestServer();
  const events = await testServerConnection.listTests({});
  const projectNames = events.report.filter(e => e.method === 'onProject').map(e => e.params.project.name);
  expect(projectNames).toEqual(['default', 'non-default']);
});

test('stdio interception', async ({ startTestServer, writeFiles }) => {
  const testServerConnection = await startTestServer();
  await testServerConnection.initialize({ interceptStdio: true });
  await writeFiles({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('foo', () => {
        console.log("this goes to stdout");
        console.error("this goes to stderr");
        expect(true).toBe(true);
      });
      `,
  });

  const tests = await testServerConnection.runTests({ trace: 'on', locations: [] });
  expect(tests).toEqual({ status: 'passed' });
  await expect.poll(() => testServerConnection.events).toEqual(expect.arrayContaining([
    ['stdio', { type: 'stderr', text: 'this goes to stderr\n' }],
    ['stdio', { type: 'stdout', text: 'this goes to stdout\n' }]
  ]));
});

test('project web servers start and stop with each test run', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43853' },
}, async ({ startTestServer, writeFiles }) => {
  const port = test.info().workerIndex * 2 + 12500;
  const simpleServerPath = path.join(__dirname, 'assets', 'simple-server.js');
  await writeFiles({
    'playwright.config.ts': `
      export default {
        projects: [
          {
            name: 'local',
            default: false,
            webServer: {
              command: 'node ${JSON.stringify(simpleServerPath)} ${port}',
              port: ${port},
              stdout: 'pipe',
            },
          },
          { name: 'production', use: { baseURL: 'https://production.example' } },
        ],
      };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('connect', async ({ request, baseURL }, testInfo) => {
        if (testInfo.project.name === 'local') {
          expect(baseURL).toBe('http://localhost:${port}');
          expect(await (await request.get('/hello')).text()).toBe('hello');
        } else {
          expect(baseURL).toBe('https://production.example');
        }
      });
    `,
  });
  const connection = await startTestServer();
  await connection.initialize({ interceptStdio: true });
  const listed = await connection.listTests({});
  expect(connection.events.filter(e => e[0] === 'stdio' && e[1].text?.includes('[WebServer]'))).toEqual([]);
  expect((await connection.runGlobalSetup({})).status).toBe('passed');
  const testId = name => listed.report.find(e => e.method === 'onProject' && e.params.project.name === name).params.project.suites[0].entries[0].testId;
  const serverOutput = () => stripVTControlCharacters(connection.events.filter(e => e[0] === 'stdio').map(e => e[1].text || '').join(''));
  const serverIsRunning = () => fetch(`http://localhost:${port}/hello`).then(r => r.ok, () => false);

  // Global setup does not start project servers.
  expect(await serverIsRunning()).toBe(false);
  expect(await connection.runTests({ locations: [], testIds: [testId('production')] })).toEqual({ status: 'passed' });
  expect(serverOutput()).not.toContain('[WebServer]');
  // The "local" test passes only when the server is up. The server stops at the end of each run.
  expect(await connection.runTests({ locations: [], projects: ['local'] })).toEqual({ status: 'passed' });
  expect(serverOutput().match(/\[WebServer\] listening/g)).toHaveLength(1);
  await expect.poll(serverIsRunning).toBe(false);
  expect(await connection.runTests({ locations: [], projects: ['local'] })).toEqual({ status: 'passed' });
  expect(serverOutput().match(/\[WebServer\] listening/g)).toHaveLength(2);
  await expect.poll(serverIsRunning).toBe(false);
  expect((await connection.runGlobalTeardown({})).status).toBe('passed');

  await writeFiles({
    'playwright.config.ts': `
      export default {
        projects: [{ name: 'local', webServer: { command: 'echo server', port: ${port}, url: 'http://localhost:${port}' } }],
      };
    `,
  });
  const invalid = await connection.listTests({});
  expect(invalid.status).toBe('failed');
  expect(invalid.report.map(e => e.method)).toEqual(['onConfigure', 'onError', 'onBegin', 'onEnd']);
  expect(invalid.report.find(e => e.method === 'onError').params.error.message).toContain(
      "Either 'port' or 'url' should be specified in projects[local].webServer.");
});

// Bun does not send the output of console.log() through process.stdout.write(), which the test server intercepts.
const projectScripts = {
  'playwright.config.ts': `
    export default {
      globalSetup: './global-setup.ts',
      projects: [{ name: 'A', setupScript: './setup.ts', teardownScript: './teardown.ts' }],
    };
  `,
  'global-setup.ts': `
    export default async () => process.stdout.write('%%global-setup\\n');
  `,
  'setup.ts': `
    export default async (config, project) => process.stdout.write('%%setup:' + project.name + '\\n');
  `,
  'teardown.ts': `
    export default async (config, project) => process.stdout.write('%%teardown:' + project.name + '\\n');
  `,
};

function scriptLines(connection: TestServerConnectionUnderTest) {
  const output = connection.events.filter(e => e[0] === 'stdio').map(e => e[1].text || '').join('');
  return output.match(/%%(global-setup|setup|teardown)[^\n]*/g) || [];
}

test('project setup and teardown scripts run with each test run', async ({ startTestServer, writeFiles }) => {
  await writeFiles({
    ...projectScripts,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('foo', () => {});
    `,
  });
  const connection = await startTestServer();
  await connection.initialize({ interceptStdio: true });

  expect((await connection.runGlobalSetup({})).status).toBe('passed');
  expect(scriptLines(connection)).toEqual(['%%global-setup']);
  expect(await connection.runTests({ locations: [] })).toEqual({ status: 'passed' });
  expect(scriptLines(connection)).toEqual(['%%global-setup', '%%setup:A', '%%teardown:A']);
  expect(await connection.runTests({ locations: [] })).toEqual({ status: 'passed' });
  expect(scriptLines(connection)).toEqual(['%%global-setup', '%%setup:A', '%%teardown:A', '%%setup:A', '%%teardown:A']);
});

test('project teardown script runs when tests are stopped', async ({ startTestServer, writeFiles }) => {
  await writeFiles({
    ...projectScripts,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('hang', async () => {
        console.log('%%test-started');
        await new Promise(() => {});
      });
    `,
  });
  const connection = await startTestServer();
  await connection.initialize({ interceptStdio: true });

  const promise = connection.runTests({ locations: [] });
  await expect.poll(() => connection.events.some(e => e[0] === 'stdio' && e[1].text?.includes('%%test-started'))).toBe(true);
  expect(scriptLines(connection)).toEqual(['%%setup:A']);
  await connection.stopTests({});
  expect(await promise).toEqual({ status: 'interrupted' });
  expect(scriptLines(connection)).toEqual(['%%setup:A', '%%teardown:A']);
});

test('project setup script is up to date in each test run', async ({ startTestServer, writeFiles }) => {
  await writeFiles({
    ...projectScripts,
    'setup.ts': `
      import { value } from './helper';
      export default async () => process.stdout.write('%%setup:' + value + '\\n');
    `,
    'helper.ts': `export const value = 'first';`,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('foo', () => {});
    `,
  });
  const connection = await startTestServer();
  await connection.initialize({ interceptStdio: true });

  expect(await connection.runTests({ locations: [] })).toEqual({ status: 'passed' });
  expect(scriptLines(connection)).toEqual(['%%setup:first', '%%teardown:A']);

  await writeFiles({ 'helper.ts': `export const value = 'second';` });
  expect(await connection.runTests({ locations: [] })).toEqual({ status: 'passed' });
  expect(scriptLines(connection)).toEqual(['%%setup:first', '%%teardown:A', '%%setup:second', '%%teardown:A']);
});

test('second stop request aborts project teardown script', async ({ startTestServer, writeFiles }) => {
  await writeFiles({
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'A', teardownScript: ['./hanging-teardown.ts', './teardown.ts'] },
          { name: 'B' },
        ],
      };
    `,
    'hanging-teardown.ts': `
      export default async () => {
        process.stdout.write('%%teardown-hangs\\n');
        await new Promise(() => {});
      };
    `,
    'teardown.ts': projectScripts['teardown.ts'],
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('foo', () => {});
    `,
  });
  const connection = await startTestServer();
  await connection.initialize({ interceptStdio: true });

  const runPromise = connection.runTests({ locations: [], projects: ['A'] });
  await expect.poll(() => scriptLines(connection)).toEqual(['%%teardown-hangs']);
  const stopPromise = connection.stopTests({});
  await connection.stopTests({});
  await stopPromise;
  expect(await runPromise).toEqual({ status: 'interrupted' });
  expect(scriptLines(connection)).toEqual(['%%teardown-hangs']);

  expect(await connection.runTests({ locations: [], projects: ['B'] })).toEqual({ status: 'passed' });
});

test('project teardown script runs when the test server is interrupted', async ({ startCLICommand }) => {
  test.skip(process.platform === 'win32', 'No sending SIGINT on Windows');

  const testServerProcess = await startCLICommand({
    'playwright.config.ts': `
      export default {
        projects: [{ name: 'A', teardownScript: './teardown.ts' }],
      };
    `,
    'teardown.ts': `
      import fs from 'fs';
      export default async config => {
        await new Promise(f => setTimeout(f, 500));
        fs.writeFileSync(config.rootDir + '/torn-down.txt', '');
      };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('hang', async () => {
        console.log('%%test-started');
        await new Promise(() => {});
      });
    `,
  }, 'test-server');
  await testServerProcess.waitForOutput('Listening on');
  const line = testServerProcess.output.split('\n').find(l => l.includes('Listening on'));
  const connection = new TestServerConnectionUnderTest(line!.split(' ')[2]);
  await connection.initialize({ interceptStdio: true });
  connection.runTests({ locations: [] }).catch(() => {});
  await expect.poll(() => connection.events.some(e => e[0] === 'stdio' && e[1].text?.includes('%%test-started'))).toBe(true);

  process.kill(-testServerProcess.process.pid!, 'SIGINT');
  await testServerProcess.exited;
  expect(fs.existsSync(test.info().outputPath('torn-down.txt'))).toBe(true);
});

test('project web server url is not polled after the server has failed to start', async ({ startTestServer, writeFiles, server }) => {
  let requestCount = 0;
  server.setRoute('/check', (req, res) => {
    ++requestCount;
    res.statusCode = 500;
    res.end();
  });
  await writeFiles({
    'playwright.config.ts': `
      export default {
        projects: [{ name: 'A', webServer: { command: 'node -e "process.exit(1)"', url: '${server.PREFIX}/check' } }],
      };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('foo', () => {});
    `,
  });
  const connection = await startTestServer();
  await connection.initialize({ interceptStdio: true });
  expect(await connection.runTests({ locations: [] })).toEqual({ status: 'failed' });

  // One more request could be in progress.
  await new Promise(f => setTimeout(f, 1100));
  const lastRequestCount = requestCount;
  await new Promise(f => setTimeout(f, 2000));
  expect(requestCount).toBe(lastRequestCount);
});

test('project web server does not start after tests are stopped', async ({ startTestServer, writeFiles, server }) => {
  // The first check whether the server is already running takes a while.
  let finishCheck = () => {};
  server.setRoute('/check', (req, res) => {
    finishCheck = () => {
      res.statusCode = 500;
      res.end();
    };
  });
  await writeFiles({
    'playwright.config.ts': `
      export default {
        projects: [{ name: 'A', webServer: { command: 'node server.js', url: '${server.PREFIX}/check' } }],
      };
    `,
    'server.js': `
      require('fs').writeFileSync('started.txt', '');
      setInterval(() => {}, 1000);
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('foo', () => {});
    `,
  });
  const connection = await startTestServer();
  await connection.initialize({ interceptStdio: true });

  const requestPromise = server.waitForRequest('/check');
  const runPromise = connection.runTests({ locations: [] });
  await requestPromise;
  await connection.stopTests({});
  expect(await runPromise).toEqual({ status: 'interrupted' });
  finishCheck();

  await new Promise(f => setTimeout(f, 1000));
  expect(fs.existsSync(test.info().outputPath('started.txt'))).toBe(false);
});

test('find related test files errors', async ({ startTestServer, writeFiles }) => {
  await writeFiles({
    'a.spec.ts': `
      const a = 1;
      const a = 2;
    `,
  });
  const testServerConnection = await startTestServer();
  await testServerConnection.initialize({ interceptStdio: true });
  expect((await testServerConnection.runGlobalSetup({})).status).toBe('passed');

  const aSpecTs = test.info().outputPath('a.spec.ts');
  const result = await testServerConnection.findRelatedTestFiles({ files: [aSpecTs] });
  expect(result).toEqual({ testFiles: [], errors: [
    expect.objectContaining({ message: expect.stringContaining(`has already been declared`) }),
    expect.objectContaining({ message: expect.stringContaining(`No tests found`) }),
  ] });

  expect((await testServerConnection.runGlobalTeardown({})).status).toBe('passed');
});

test('find related test files', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43824' },
}, async ({ startTestServer, writeFiles }) => {
  const testServerConnection = await startTestServer();
  await writeFiles({
    ...filesWithDependency,
    'package.json': `{ "type": "module" }`,
    'src/other.test.ts': `
      import { test, expect } from '@playwright/test';
      import { label } from './button';
      test('pass', () => expect(label).toBe('Button'));
    `,
    'src/unrelated.test.ts': `
      import { test } from '@playwright/test';
      test('pass', () => {});
    `,
    'src/button.ts': `export { label } from './label';`,
    'src/label.ts': `export const label = 'Button';`,
  });
  await testServerConnection.initialize({ interceptStdio: true });
  expect((await testServerConnection.runGlobalSetup({})).status).toBe('passed');

  const buttonTs = test.info().outputPath('src/button.ts');
  const buttonTestTs = test.info().outputPath('src/button.test.ts');
  const result = await testServerConnection.findRelatedTestFiles({ files: [buttonTs] });
  const otherTestTs = test.info().outputPath('src/other.test.ts');
  expect(result).toEqual({ testFiles: [buttonTestTs, otherTestTs] });
  expect(await testServerConnection.findRelatedTestFiles({ files: [test.info().outputPath('src/label.ts')] }))
      .toEqual({ testFiles: [buttonTestTs, otherTestTs] });

  expect((await testServerConnection.runGlobalTeardown({})).status).toBe('passed');
});

test('clear cache', async ({ startTestServer, writeFiles }) => {
  await writeFiles(filesWithDependency);
  const testServerConnection = await startTestServer();
  await testServerConnection.initialize({ interceptStdio: true });
  expect((await testServerConnection.runGlobalSetup({})).status).toBe('passed');
  await testServerConnection.clearCache({});
  expect((await testServerConnection.runGlobalTeardown({})).status).toBe('passed');
});

test('timeout override', async ({ startTestServer, writeFiles }) => {
  const testServerConnection = await startTestServer();
  await testServerConnection.initialize({});
  await writeFiles({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('foo', () => {
        expect(test.info().timeout).toEqual(42);
      });
      `,
  });

  expect(await testServerConnection.runTests({ timeout: 42, locations: [] })).toEqual({ status: 'passed' });
});

test('PLAYWRIGHT_TEST environment variable', async ({ startTestServer, writeFiles }) => {
  const testServerConnection = await startTestServer();
  await testServerConnection.initialize({});
  await writeFiles({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('foo', () => {
        expect(process.env.PLAYWRIGHT_TEST).toBe('1');
      });
      `,
  });
  expect(await testServerConnection.runTests({ locations: [] })).toEqual({ status: 'passed' });
});

test('pauseAtEnd', async ({ startTestServer, writeFiles }) => {
  const testServerConnection = await startTestServer();
  await testServerConnection.initialize({});
  await writeFiles({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('foo', () => {
      });
      `,
  });

  const promise = testServerConnection.runTests({ pauseAtEnd: true, locations: [] });
  await expect.poll(() => testServerConnection.events.find(e => e[0] === 'testPaused')).toEqual(['testPaused', { errors: [] }]);
  await testServerConnection.stopTests({});
  expect(await promise).toEqual({ status: 'interrupted' });
});

test('pauseOnError', async ({ startTestServer, writeFiles }) => {
  const testServerConnection = await startTestServer();
  await testServerConnection.initialize({});
  await writeFiles({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('foo', () => {
        expect(1).toBe(2);
      });
      `,
  });

  const promise = testServerConnection.runTests({ pauseOnError: true, locations: [] });
  await expect.poll(() => testServerConnection.events.some(e => e[0] === 'testPaused')).toBeTruthy();
  expect(testServerConnection.events.find(e => e[0] === 'testPaused')[1]).toEqual({
    errors: [
      expect.objectContaining({
        message: expect.stringContaining('toBe'),
        stack: expect.stringContaining('a.test.ts:4:19'),
        location: {
          file: expect.stringContaining('a.test.ts'),
          line: 4,
          column: 19,
        },
      }),
    ]
  });

  await testServerConnection.stopTests({});
  expect(await promise).toEqual({ status: 'interrupted' });
});

test('pauseOnError no errors', async ({ startTestServer, writeFiles }) => {
  const testServerConnection = await startTestServer();
  await testServerConnection.initialize({});
  await writeFiles({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('foo', () => {
      });
      `,
  });

  expect(await testServerConnection.runTests({ pauseOnError: true, locations: [] })).toEqual({ status: 'passed' });
  expect(testServerConnection.events.filter(e => e[0] === 'testPaused')).toEqual([]);
});

test('runGlobalSetup returns env', async ({ startTestServer, writeFiles }) => {
  await writeFiles({
    'playwright.config.ts': `
      export default { globalSetup: './global-setup.ts' };
    `,
    'global-setup.ts': `
      export default async function() {
        delete process.env.MAGIC_BEFORE;
        process.env.MAGIC_AFTER = '43';
      }
    `,
    'a.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('foo', () => {});
    `,
  });

  const testServerConnection = await startTestServer({ env: { 'MAGIC_BEFORE': '42' } });
  await testServerConnection.initialize({});

  const result1 = await testServerConnection.runGlobalSetup({});
  expect(result1.status).toBe('passed');
  expect(result1.env).toContainEqual(['MAGIC_BEFORE', null]);
  expect(result1.env).toContainEqual(['MAGIC_AFTER', '43']);

  await testServerConnection.runGlobalTeardown({});

  // Second time in the same process still works.
  const result2 = await testServerConnection.runGlobalSetup({});
  expect(result2.status).toBe('passed');
  expect(result2.env).toContainEqual(['MAGIC_BEFORE', null]);
  expect(result2.env).toContainEqual(['MAGIC_AFTER', '43']);
});
