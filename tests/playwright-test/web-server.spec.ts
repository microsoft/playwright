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

import fs from 'fs';
import type http from 'http';
import path from 'path';
import { test, expect, parseTestRunnerOutput } from './playwright-test-fixtures';
import type { RunResult } from './playwright-test-fixtures';
import { utils } from '../../packages/playwright-core/lib/coreBundle';

const { createHttpServer } = utils;

const SIMPLE_SERVER_PATH = path.join(__dirname, 'assets', 'simple-server.js');

test('should create a server', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server via the baseURL', async ({baseURL, page}) => {
        await page.goto('/hello');
        await page.waitForURL('/hello');
        expect(page.url()).toBe('http://localhost:${port}/hello');
        expect(await page.textContent('body')).toBe('hello');
      });
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
          port: ${port},
        },
        globalSetup: 'globalSetup.ts',
        globalTeardown: 'globalTeardown.ts',
      };
    `,
    'globalSetup.ts': `
      import { expect } from '@playwright/test';
      export default async (config) => {
        expect(config.webServer.port, "For backwards compatibility reasons, we ensure this shows up.").toBe(${port});

        const response = await fetch("http://localhost:${port}/hello");
        console.log('globalSetup-status-' + response.status);
        await response.text();
        return async () => {
          const response = await fetch("http://localhost:${port}/hello");
          console.log('globalSetup-teardown-status-' + response.status)
          await response.text();
        };
      };
    `,
    'globalTeardown.ts': `
      export default async () => {
        const response = await fetch("http://localhost:${port}/hello");
        console.log('globalTeardown-status-' + response.status)
        await response.text();
      };
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.output).not.toContain('[WebServer] listening');
  expect(result.output).toContain('[WebServer] error from server');
  expect(result.report.suites[0].specs[0].tests[0].results[0].status).toContain('passed');

  const expectedLogMessages = ['globalSetup-status-200', 'globalSetup-teardown-status', 'globalTeardown-status-200'];
  const actualLogMessages = expectedLogMessages.map(log => ({
    log,
    index: result.output.indexOf(log),
  })).sort((a, b) => a.index - b.index).filter(l => l.index !== -1).map(l => l.log);
  expect(actualLogMessages).toStrictEqual(expectedLogMessages);
});

test('should create a server with environment variables', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  process.env['FOOEXTERNAL'] = 'EXTERNAL-BAR';
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server', async ({baseURL, page}) => {
        expect(baseURL).toBe('http://localhost:${port}');
        await page.goto(baseURL + '/env-FOO');
        expect(await page.textContent('body')).toBe('BAR');

        await page.goto(baseURL + '/env-FOOEXTERNAL');
        expect(await page.textContent('body')).toBe('EXTERNAL-BAR');
      });
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
          port: ${port},
          env: {
            'FOO': 'BAR',
          }
        }
      };
    `,
  }, {}, { DEBUG: 'pw:webserver' });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.output).toContain('[WebServer] listening');
  expect(result.output).toContain('[WebServer] error from server');
  expect(result.report.suites[0].specs[0].tests[0].results[0].status).toContain('passed');
  delete process.env['FOOEXTERNAL'];
});

test('should run web server with PLAYWRIGHT_TEST=1 environment variable', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/37377' }
}, async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server', async ({baseURL, page}) => {
        expect(baseURL).toBe('http://localhost:${port}');
        await page.goto(baseURL + '/env-PLAYWRIGHT_TEST');
        expect(await page.textContent('body')).toBe('1');
      });
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
          port: ${port},
        }
      };
    `,
  }, {}, { DEBUG: 'pw:webserver' });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.output).toContain('[WebServer] listening');
  expect(result.output).toContain('[WebServer] error from server');
  expect(result.report.suites[0].specs[0].tests[0].results[0].status).toContain('passed');
});

test('should allow to unset PLAYWRIGHT_TEST environment variable', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/37377' }
}, async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server', async ({baseURL, page}) => {
        expect(baseURL).toBe('http://localhost:${port}');
        await page.goto(baseURL + '/env-PLAYWRIGHT_TEST');
        expect(await page.textContent('body')).toBe('');
      });
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
          port: ${port},
          env: {
            'PLAYWRIGHT_TEST': undefined,
          }
        }
      };
    `,
  }, {}, { DEBUG: 'pw:webserver' });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.output).toContain('[WebServer] listening');
  expect(result.output).toContain('[WebServer] error from server');
  expect(result.report.suites[0].specs[0].tests[0].results[0].status).toContain('passed');
});

test('should default cwd to config directory', async ({ runInlineTest }, testInfo) => {
  const port = testInfo.workerIndex * 2 + 10500;
  const configDir = testInfo.outputPath('foo');
  const relativeSimpleServerPath = path.relative(configDir, SIMPLE_SERVER_PATH);
  const result = await runInlineTest({
    'foo/test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server', async ({ baseURL }) => {
        expect(baseURL).toBe('http://localhost:${port}');
      });
    `,
    'foo/playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(relativeSimpleServerPath)} ${port}',
          port: ${port},
        }
      };
    `,
  }, {}, { DEBUG: 'pw:webserver' }, {
    cwd: 'foo'
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.output).toContain('[WebServer] listening');
  expect(result.output).toContain('[WebServer] error from server');
});

test('should resolve cwd wrt config directory', async ({ runInlineTest }, testInfo) => {
  const port = testInfo.workerIndex * 2 + 10500;
  const testdir = testInfo.outputPath();
  const relativeSimpleServerPath = path.relative(testdir, SIMPLE_SERVER_PATH);
  const result = await runInlineTest({
    'foo/test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server', async ({ baseURL }) => {
        expect(baseURL).toBe('http://localhost:${port}');
      });
    `,
    'foo/playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(relativeSimpleServerPath)} ${port}',
          port: ${port},
          cwd: '..',
        }
      };
    `,
  }, {}, { DEBUG: 'pw:webserver' }, {
    cwd: 'foo'
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.output).toContain('[WebServer] listening');
  expect(result.output).toContain('[WebServer] error from server');
});


test('should create a server with url', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server', async ({baseURL, page}) => {
        expect(baseURL).toBe(undefined);
        await page.goto('http://localhost:${port}/ready');
        expect(await page.textContent('body')).toBe('hello');
      });
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(path.join(__dirname, 'assets', 'simple-server-with-ready-route.js'))} ${port}',
          url: 'http://localhost:${port}/ready'
        }
      };
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.report.suites[0].specs[0].tests[0].results[0].status).toContain('passed');
});

test('should time out waiting for a server', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server', async ({baseURL, page}) => {
        expect(baseURL).toBe('http://localhost:${port}');
        await page.goto(baseURL + '/hello');
        expect(await page.textContent('body')).toBe('hello');
      });
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port} 1000',
          port: ${port},
          timeout: 100,
        }
      };
    `,
  });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain(`Timed out waiting 100ms from config.webServer.`);
});

test('should time out waiting for a server with url', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server', async ({baseURL, page}) => {
        expect(baseURL).toBe('http://localhost:${port}/ready');
        await page.goto(baseURL);
        expect(await page.textContent('body')).toBe('hello');
      });
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(path.join(__dirname, 'assets', 'simple-server-with-ready-route.js'))} ${port}',
          url: 'http://localhost:${port}/ready',
          timeout: 300,
        }
      };
    `,
  });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain(`Timed out waiting 300ms from config.webServer.`);
});

test('should be able to specify the baseURL without the server', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  const server = createHttpServer((req: http.IncomingMessage, res: http.ServerResponse) => {
    res.end('<html><body>hello</body></html>');
  });
  await new Promise<void>(resolve => server.listen(port, resolve));
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server', async ({baseURL, page}) => {
        expect(baseURL).toBe('http://localhost:${port}');
        await page.goto(baseURL + '/hello');
        expect(await page.textContent('body')).toBe('hello');
      });
    `,
    'playwright.config.ts': `
      export default {
        use: {
          baseURL: 'http://localhost:${port}',
        }
      };
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.report.suites[0].specs[0].tests[0].results[0].status).toContain('passed');
  await new Promise(resolve => server.close(resolve));
});

test('should be able to specify a custom baseURL with the server', async ({ runInlineTest }, { workerIndex }) => {
  const customWebServerPort = workerIndex * 2 + 10500;
  const webServerPort = customWebServerPort + 1;
  const server = createHttpServer((req: http.IncomingMessage, res: http.ServerResponse) => {
    res.end('<html><body>hello</body></html>');
  });
  await new Promise<void>(resolve => server.listen(customWebServerPort, resolve));
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server', async ({baseURL, page}) => {
        expect(baseURL).toBe('http://localhost:${customWebServerPort}');
        await page.goto(baseURL + '/hello');
        expect(await page.textContent('body')).toBe('hello');
      });
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${webServerPort}',
          port: ${webServerPort},
        },
        use: {
          baseURL: 'http://localhost:${customWebServerPort}',
        }
      };
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.report.suites[0].specs[0].tests[0].results[0].status).toContain('passed');
  await new Promise(resolve => server.close(resolve));
});

test('should be able to use an existing server when reuseExistingServer:true', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  const server = createHttpServer((req: http.IncomingMessage, res: http.ServerResponse) => {
    res.end('<html><body>hello</body></html>');
  });
  await new Promise<void>(resolve => server.listen(port, resolve));
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server via the baseURL', async ({baseURL, page}) => {
        await page.goto('/hello');
        await page.waitForURL('/hello');
        expect(page.url()).toBe('http://localhost:${port}/hello');
        expect(await page.textContent('body')).toBe('hello');
      });
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
          port: ${port},
          reuseExistingServer: true,
        }
      };
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.output).not.toContain('[WebServer] ');
  expect(result.report.suites[0].specs[0].tests[0].results[0].status).toContain('passed');
  await new Promise(resolve => server.close(resolve));
});

test('should throw when a server is already running on the given port and strict is true', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  const server = createHttpServer((req: http.IncomingMessage, res: http.ServerResponse) => {
    res.end('<html><body>hello</body></html>');
  });
  await new Promise<void>(resolve => server.listen(port, resolve));
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server via the baseURL', async ({baseURL, page}) => {
        await page.goto('/hello');
        await page.waitForURL('/hello');
        expect(page.url()).toBe('http://localhost:${port}/hello');
        expect(await page.textContent('body')).toBe('hello');
      });
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
          port: ${port},
          reuseExistingServer: false,
        }
      };
    `,
  });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain(`http://localhost:${port} is already used, make sure that nothing is running on the port/url`);
  await new Promise(resolve => server.close(resolve));
});

for (const host of ['localhost', '127.0.0.1', '0.0.0.0']) {
  test(`should detect the server if a web-server is already running on ${host}`, async ({ runInlineTest }, { workerIndex }) => {
    const port = workerIndex * 2 + 10500;
    const server = createHttpServer((req: http.IncomingMessage, res: http.ServerResponse) => {
      res.end('<html><body>hello</body></html>');
    });
    await new Promise<void>(resolve => server.listen(port, host, resolve));
    try {
      const result = await runInlineTest({
        'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server via the baseURL', async ({baseURL, page}) => {
        await page.goto('/hello');
        expect(await page.textContent('body')).toBe('hello');
      });
    `,
        'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node -e "process.exit(1)"',
          port: ${port},
          reuseExistingServer: false,
        }
      };
    `,
      });
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain(`http://localhost:${port} is already used, make sure that nothing is running on the port/url`);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
}

test(`should support self signed certificate`, async ({ runInlineTest, httpsServer }) => {
  const result = await runInlineTest({
    'test.spec.js': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}) => { });
    `,
    'playwright.config.js': `
      module.exports = {
        webServer: {
          url: '${httpsServer.EMPTY_PAGE}',
          ignoreHTTPSErrors: true,
          reuseExistingServer: true,
        },
      };
    `,
  });
  expect(result.exitCode).toBe(0);
});

test('should send Accept header', async ({ runInlineTest, server }) => {
  let acceptHeader: string | undefined | null = null;
  server.setRoute('/hello', (req, res) => {
    if (acceptHeader === null)
      acceptHeader = req.headers.accept;
    res.end('<html><body>hello</body></html>');
  });
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server', async ({baseURL, page}) => {
        await page.goto('http://localhost:${server.PORT}/hello');
        expect(await page.textContent('body')).toBe('hello');
      });
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${server.PORT}',
          url: 'http://localhost:${server.PORT}/hello',
          reuseExistingServer: true,
        }
      };
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(acceptHeader).toBe('*/*');
});

test('should follow redirects', async ({ runInlineTest, server }) => {
  server.setRedirect('/redirect', '/redirected-to');
  server.setRoute('/redirected-to', (req, res) => {
    res.end('<html><body>hello</body></html>');
  });
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect to the server', async ({baseURL, page}) => {
        await page.goto('http://localhost:${server.PORT}/redirect');
        expect(await page.textContent('body')).toBe('hello');
      });
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${server.PORT}',
          url: 'http://localhost:${server.PORT}/redirect',
          reuseExistingServer: true,
        }
      };
    `,
  });
  expect(result.exitCode).toBe(0);
});

test('should create multiple servers', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  const result = await runInlineTest({
    'test.spec.ts': `
        import { test, expect } from '@playwright/test';

        test('connect to the server', async ({page}) => {
          await page.goto('http://localhost:${port}/port');
          await page.locator('text=${port}');

          await page.goto('http://localhost:${port + 1}/port');
          await page.locator('text=${port + 1}');
        });
      `,
    'playwright.config.ts': `
        export default {
          webServer: [
            {
              command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
              url: 'http://localhost:${port}/port',
            },
            {
              command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port + 1}',
              url: 'http://localhost:${port + 1}/port',
            }
          ],
          globalSetup: 'globalSetup.ts',
          globalTeardown: 'globalTeardown.ts',
        };
        `,
    'globalSetup.ts': `
        import { expect } from '@playwright/test';
        export default async (config) => {
          expect(config.webServer, "The public API defines this type as singleton or null, so if using array style we fallback to null to avoid having the type lie to the user.").toBe(null);
          const response = await fetch("http://localhost:${port}/hello");
          console.log('globalSetup-status-' + response.status);
          await response.text();
          return async () => {
            const response = await fetch("http://localhost:${port}/hello");
            console.log('globalSetup-teardown-status-' + response.status);
            await response.text();
          };
        };
        `,
    'globalTeardown.ts': `
        export default async () => {
          const response = await fetch("http://localhost:${port}/hello");
          console.log('globalTeardown-status-' + response.status);
          await response.text();
        };
    `,
  }, undefined, { DEBUG: 'pw:webserver' });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.output).toContain('[WebServer] listening');
  expect(result.output).toContain('[WebServer] error from server');
  expect(result.output).toContain('passed');

  const expectedLogMessages = ['globalSetup-status-200', 'globalSetup-teardown-status', 'globalTeardown-status-200'];
  const actualLogMessages = expectedLogMessages.map(log => ({
    log,
    index: result.output.indexOf(log),
  })).sort((a, b) => a.index - b.index).filter(l => l.index !== -1).map(l => l.log);
  expect(actualLogMessages).toStrictEqual(expectedLogMessages);
});

test('should start servers only for projects in the run', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43853' },
}, async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 3 + 11500;
  const files = {
    'playwright.config.ts': `
      import { defineConfig } from '@playwright/test';
      export default defineConfig({
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
          url: 'http://localhost:${port}/hello',
          name: 'Shared',
          stdout: 'pipe',
        },
        globalSetup: './global-setup.ts',
        globalTeardown: './global-teardown.ts',
        projects: [
          {
            name: 'setup',
            testMatch: 'setup.ts',
            default: false,
            webServer: [{
              command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port + 1}',
              url: 'http://localhost:${port + 1}/hello',
              name: 'Mock',
              stdout: 'pipe',
            }],
          },
          {
            name: 'functional',
            testMatch: 'functional.spec.ts',
            dependencies: ['setup'],
            webServer: {
              command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port + 2}',
              port: ${port + 2},
              name: 'Local',
              stdout: 'pipe',
            },
          },
          {
            name: 'smoke',
            testMatch: 'smoke.spec.ts',
            use: { baseURL: 'https://production.example' },
          },
        ],
      });
    `,
    'global-setup.ts': `
      import { expect } from '@playwright/test';
      export default async config => {
        expect(config.projects.find(p => p.name === 'functional').webServer[0].port).toBe(${port + 2});
        expect(config.projects.find(p => p.name === 'setup').webServer[0].url).toBe('http://localhost:${port + 1}/hello');
        expect((await fetch('http://localhost:${port}/hello')).ok).toBe(true);
        await expect(fetch('http://localhost:${port + 1}/hello')).rejects.toThrow();
        await expect(fetch('http://localhost:${port + 2}/hello')).rejects.toThrow();
        return async () => {
          expect((await fetch('http://localhost:${port}/hello')).ok).toBe(true);
          await expect(fetch('http://localhost:${port + 1}/hello')).rejects.toThrow();
          await expect(fetch('http://localhost:${port + 2}/hello')).rejects.toThrow();
        };
      };
    `,
    'global-teardown.ts': `
      import { expect } from '@playwright/test';
      export default async () => {
        expect((await fetch('http://localhost:${port}/hello')).ok).toBe(true);
        await expect(fetch('http://localhost:${port + 1}/hello')).rejects.toThrow();
        await expect(fetch('http://localhost:${port + 2}/hello')).rejects.toThrow();
      };
    `,
    'setup.ts': `
      import { test, expect } from '@playwright/test';
      test('setup', async ({ request }) => {
        expect((await request.get('http://localhost:${port + 1}/hello')).ok()).toBe(true);
      });
    `,
    'functional.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('local', async ({ baseURL, request }) => {
        expect(baseURL).toBe('http://localhost:${port + 2}');
        expect(await (await request.get('/port')).text()).toBe('${port + 2}');
        expect((await request.get('http://localhost:${port + 1}/hello')).ok()).toBe(true);
      });
    `,
    'smoke.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('production', async ({ baseURL }) => {
        expect(baseURL).toBe('https://production.example');
      });
    `,
  };
  const smoke = await runInlineTest(files, { project: 'smoke' });
  expect(smoke.exitCode).toBe(0);
  expect(smoke.passed).toBe(1);
  expect(smoke.output).toContain('[Shared] listening');
  expect(smoke.output).not.toContain('[Local]');
  expect(smoke.output).not.toContain('[Mock]');

  const local = await runInlineTest({}, { project: 'functional' });
  expect(local.exitCode).toBe(0);
  expect(local.passed).toBe(2);
  expect(local.output.match(/\[Local\] listening/g)).toHaveLength(1);
  expect(local.output.match(/\[Mock\] listening/g)).toHaveLength(1);

  const emptyShard = await runInlineTest({}, { project: 'functional', shard: '2/2' });
  expect(emptyShard.exitCode).toBe(0);
  expect(emptyShard.output).toContain('[Shared] listening');
  expect(emptyShard.output).not.toContain('[Local]');
  expect(emptyShard.output).not.toContain('[Mock]');
});

test('should start project servers before setup script and stop them after teardown script', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 3 + 11500;
  const probe = (title: string) => `
    export default async () => {
      const isUp = await fetch('http://localhost:${port}/hello').then(r => r.ok, () => false);
      console.log('\\n%%${title}: ' + (isUp ? 'up' : 'down'));
    };
  `;
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        globalSetup: './global-setup.ts',
        globalTeardown: './global-teardown.ts',
        projects: [{
          name: 'local',
          webServer: {
            command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
            url: 'http://localhost:${port}/hello',
          },
          setupScript: './setup.ts',
          teardownScript: './teardown.ts',
        }],
      };
    `,
    'global-setup.ts': probe('global setup'),
    'setup.ts': probe('setup'),
    'teardown.ts': probe('teardown'),
    'global-teardown.ts': probe('global teardown'),
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('connect', async ({ request }) => {
        expect((await request.get('http://localhost:${port}/hello')).ok()).toBe(true);
      });
    `,
  }, { workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.outputLines).toEqual([
    'global setup: down',
    'setup: up',
    'teardown: up',
    'global teardown: down',
  ]);
});

test('should keep project servers until dependent projects finish', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 3 + 11500;
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          {
            name: 'backend',
            testMatch: 'no-tests-here',
            webServer: {
              command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
              url: 'http://localhost:${port}/hello',
            },
          },
          { name: 'e2e', dependencies: ['backend'], teardown: 'cleanup' },
          { name: 'cleanup' },
          { name: 'unrelated' },
        ],
      };
    `,
    'test.spec.ts': `
      import fs from 'fs';
      import { test, expect } from '@playwright/test';
      const isUp = () => fetch('http://localhost:${port}/hello').then(r => r.ok, () => false);
      test('probe', async ({}, testInfo) => {
        // The server stops while the unrelated project is still running.
        const marker = testInfo.config.rootDir + '/unrelated-started.txt';
        if (testInfo.project.name === 'unrelated') {
          await expect.poll(isUp).toBe(true);
          fs.writeFileSync(marker, '');
          await expect.poll(isUp).toBe(false);
        } else {
          await expect.poll(() => fs.existsSync(marker)).toBe(true);
        }
        console.log('\\n%%' + testInfo.project.name + ': ' + (await isUp() ? 'up' : 'down'));
      });
    `,
  }, { workers: 2 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(3);
  expect(result.outputLines).toEqual([
    'e2e: up',
    'cleanup: up',
    'unrelated: down',
  ]);
});

test('should keep project server for the teardown project when project setup script fails', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 3 + 11500;
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          {
            name: 'backend',
            webServer: {
              command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
              url: 'http://localhost:${port}/hello',
            },
            setupScript: './setup.ts',
            teardown: 'cleanup',
          },
          { name: 'cleanup' },
        ],
      };
    `,
    'setup.ts': `
      export default async () => {
        throw new Error('Oh my!');
      };
    `,
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('probe', async ({}, testInfo) => {
        const isUp = await fetch('http://localhost:${port}/hello').then(r => r.ok, () => false);
        console.log('\\n%%' + testInfo.project.name + ': ' + (isUp ? 'up' : 'down'));
      });
    `,
  }, { workers: 1 });
  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(1);
  expect(result.didNotRun).toBe(1);
  expect(result.output).toContain('Error: Oh my!');
  expect(result.outputLines).toEqual(['cleanup: up']);
});

test('should share a project server between projects that run at the same time', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 3 + 11500;
  const webServer = `{
    command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
    url: 'http://localhost:${port}/hello',
    reuseExistingServer: true,
    stdout: 'pipe',
  }`;
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'A', webServer: ${webServer}, teardown: 'after-A' },
          { name: 'after-A' },
          { name: 'B', webServer: ${webServer} },
        ],
      };
    `,
    'test.spec.ts': `
      import fs from 'fs';
      import { test, expect } from '@playwright/test';
      test('test', async ({}, testInfo) => {
        const marker = testInfo.config.rootDir + '/marker.txt';
        if (testInfo.project.name === 'after-A')
          fs.writeFileSync(marker, '');
        if (testInfo.project.name === 'B') {
          // Give project "A" some time to stop the server.
          await expect.poll(() => fs.existsSync(marker)).toBe(true);
          await new Promise(f => setTimeout(f, 1000));
        }
        expect((await fetch('http://localhost:${port}/hello')).ok).toBe(true);
      });
    `,
  }, { workers: 2 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(3);
  expect(result.output.match(/listening/g)).toHaveLength(1);
  await expect(fetch(`http://localhost:${port}/hello`)).rejects.toThrow();
});

test('should gracefully stop project server upon global timeout', async ({ runInlineTest }, { workerIndex }) => {
  test.skip(process.platform === 'win32', 'No graceful shutdown on Windows');
  const port = workerIndex * 3 + 11500;
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        globalTimeout: 4000,
        projects: [{
          name: 'A',
          webServer: {
            command: 'exec node server.js',
            url: 'http://localhost:${port}/',
            gracefulShutdown: { signal: 'SIGTERM', timeout: 10000 },
          },
        }],
      };
    `,
    'server.js': `
      const fs = require('fs');
      require('http').createServer((req, res) => res.end('hello')).listen(${port});
      process.on('SIGTERM', () => setTimeout(() => {
        fs.writeFileSync('cleaned-up.txt', '');
        process.exit(0);
      }, 1000));
    `,
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('test', async ({}) => {
        await new Promise(() => {});
      });
    `,
  }, { workers: 1 });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain('Timed out waiting 4s for the test suite to run');
  expect(fs.existsSync(test.info().outputPath('cleaned-up.txt'))).toBe(true);
});

test('should not share environment variables of project servers between unrelated projects', async ({ runInlineTest }) => {
  const webServer = (value: string) => `{
    command: 'node server.js',
    env: { SERVER_VALUE: '${value}' },
    wait: { stdout: /value is (?<server_name>\\w+)/ },
  }`;
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'A', webServer: ${webServer('first')} },
          { name: 'B', webServer: ${webServer('second')} },
          { name: 'C', dependencies: ['A'] },
        ],
      };
    `,
    'server.js': `
      console.log('value is ' + process.env.SERVER_VALUE);
      setInterval(() => {}, 1000);
    `,
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('test', async ({}, testInfo) => {
        console.log('\\n%%' + testInfo.project.name + ': ' + process.env.SERVER_NAME);
      });
    `,
  }, { workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(3);
  expect(result.outputLines.sort()).toEqual(['A: first', 'B: second', 'C: first']);
});

test('should pass environment variables from project setup script to servers of dependent projects', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          { name: 'A', setupScript: './setup.ts' },
          { name: 'B', dependencies: ['A'], webServer: { command: 'node server.js', wait: { stdout: /value is (?<server_value>\\w+)/ } } },
        ],
      };
    `,
    'setup.ts': `
      export default async () => {
        process.env.FROM_SETUP = 'hello';
      };
    `,
    'server.js': `
      console.log('value is ' + process.env.FROM_SETUP);
      setInterval(() => {}, 1000);
    `,
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('test', async ({}, testInfo) => {
        expect(process.env.SERVER_VALUE).toBe(testInfo.project.name === 'B' ? 'hello' : undefined);
      });
    `,
  }, { workers: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(2);
});

test('should not run the project and its dependents when project server does not start', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [
          {
            name: 'broken',
            webServer: { command: 'node -e "process.exit(1)"', url: 'http://localhost:1/unused' },
            setupScript: './setup.ts',
            teardownScript: './teardown.ts',
          },
          { name: 'dependent', dependencies: ['broken'] },
          { name: 'other' },
        ],
      };
    `,
    'setup.ts': `
      export default async () => console.log('\\n%%setup');
    `,
    'teardown.ts': `
      export default async () => console.log('\\n%%teardown');
    `,
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('test', async ({}, testInfo) => {
        console.log('\\n%%test: ' + testInfo.project.name);
      });
    `,
  }, { workers: 1 });
  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(1);
  expect(result.didNotRun).toBe(2);
  expect(result.output).toContain('Process from projects[broken].webServer was not able to start. Exit code: 1');
  expect(result.outputLines).toEqual(['test: other']);
});

test.describe('baseURL with plugins', () => {
  test('plugins do not set it', async ({ runInlineTest }, { workerIndex }) => {
    const port = workerIndex * 2 + 10500;
    const result = await runInlineTest({
      'test.spec.ts': `
        import { test, expect } from '@playwright/test';
        test('connect to the server', async ({baseURL, page}) => {
          expect(baseURL).toBeUndefined();
        });
      `,
      'playwright.config.ts': `
        import { webServer } from 'playwright/lib/runner';
        export default {
          _plugins: [
            webServer({
              command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
              url: 'http://localhost:${port}/port',
            })
          ]
        };
      `,
    }, undefined, { DEBUG: 'pw:webserver' });
    expect(result.exitCode).toBe(0);
    expect(result.passed).toBe(1);
  });

  test('legacy config sets it alongside plugin', async ({ runInlineTest }, { workerIndex }) => {
    const port = workerIndex * 2 + 10500;
    const result = await runInlineTest({
      'test.spec.ts': `
        import { test, expect } from '@playwright/test';
        test('connect to the server', async ({baseURL, page}) => {
          expect(baseURL).toBe('http://localhost:${port}');
        });
      `,
      'playwright.config.ts': `
        import { webServer } from 'playwright/lib/runner';
        export default {
          webServer: {
            command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
            port: ${port},
          },
          _plugins: [
            webServer({
              command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port + 1}',
              url: 'http://localhost:${port + 1}/port'
            })
          ]
        };
      `,
    }, undefined, { DEBUG: 'pw:webserver' });
    expect(result.exitCode).toBe(0);
    expect(result.passed).toBe(1);
  });
});

test('should treat 3XX as available server', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}) => {});
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
          url: 'http://localhost:${port}/redirect',
        }
      };
    `,
  }, {}, { DEBUG: 'pw:webserver' });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.output).toContain('[WebServer] listening');
  expect(result.output).toContain('[WebServer] error from server');
});

test('should check ipv4 and ipv6 with happy eyeballs when URL is passed', async ({ runInlineTest }, { workerIndex }) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/20784' });
  const port = workerIndex * 2 + 10500;
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}) => {});
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node -e "require(\\'http\\').createServer((req, res) => res.end()).listen(${port}, \\'127.0.0.1\\')"',
          url: 'http://localhost:${port}/',
        }
      };
    `,
  }, {}, { DEBUG: 'pw:webserver' });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.output).toContain('Process started');
  expect(result.output).toContain(`HTTP GET: http://localhost:${port}/`);
  expect(result.output).toContain('WebServer available');
});

test('should forward stdout when set to "pipe"', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}) => {});
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
          port: ${port},
          stdout: 'pipe',
        }
      };
    `,
  }, undefined);
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.output).toContain('[WebServer] listening');
  expect(result.output).toContain('[WebServer] error from server'); // stderr is piped by default
});

test('should be able to ignore "stderr"', async ({ runInlineTest }, { workerIndex }) => {
  const port = workerIndex * 2 + 10500;
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}) => {});
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
          port: ${port},
          stderr: 'ignore',
        }
      };
    `,
  }, undefined);
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.output).not.toContain('error from server');
});

test('should forward stdout when set to "pipe" before server is ready', async ({ interactWithTestRunner }) => {
  test.skip(process.platform === 'win32', 'No sending SIGINT on Windows');

  const testProcess = await interactWithTestRunner({
    'web-server.js': `
      console.log('output from server');
      console.log('\\n%%SEND-SIGINT%%');
      setTimeout(() => {}, 10000000);
    `,
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}) => {});
    `,
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node web-server.js',
          port: 12345,
          stdout: 'pipe',
          timeout: 3000,
        },
      };
    `,
  }, { workers: 1 });
  await testProcess.waitForOutput('%%SEND-SIGINT%%');
  process.kill(-testProcess.process.pid!, 'SIGINT');
  await testProcess.exited;

  const result = parseTestRunnerOutput(testProcess.output);
  expect(result.passed).toBe(0);
  expect(result.output).toContain('[WebServer] output from server');
  expect(result.output).not.toContain('Timed out waiting 3000ms');
});

for (const [signal, code] of [['SIGTERM', 143], ['SIGHUP', 129]] as const) {
  test(`should stop the web server when the runner receives ${signal}`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44738' },
  }, async ({ interactWithTestRunner }, { workerIndex }) => {
    test.skip(process.platform === 'win32', 'POSIX signals are not supported on Windows');
    const port = workerIndex * 2 + 10500;
    const url = `http://localhost:${port}/hello`;
    const testProcess = await interactWithTestRunner({
      'playwright.config.ts': `
        export default {
          webServer: {
            command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
            url: '${url}',
          },
        };
      `,
      'test.spec.ts': `
        import { test } from '@playwright/test';
        test('interrupted', async () => {
          console.log('%%TEST-STARTED%%');
          await new Promise(() => {});
        });
      `,
    });
    await testProcess.waitForOutput('%%TEST-STARTED%%');
    testProcess.process.kill(signal);
    const { exitCode } = await testProcess.exited;
    await expect(fetch(url)).rejects.toThrow();
    expect(exitCode).toBe(code);
  });
}

test.describe('gracefulShutdown option', () => {
  test.skip(process.platform === 'win32', 'No sending SIGINT on Windows');

  const files = (additionalOptions = {}) => {
    const port = test.info().workerIndex * 2 + 10510;
    return {
      'child.js': `
        process.on('SIGINT', () => { console.log('%%childprocess received SIGINT'); setTimeout(() => process.exit(), 10) })
        process.on('SIGTERM', () => { console.log('%%childprocess received SIGTERM'); setTimeout(() => process.exit(), 10) })
        setTimeout(() => {}, 100000) // prevent child from exiting
      `,
      'web-server.js': `
        require("node:child_process").fork('./child.js', { silent: false })
        
        process.on('SIGINT', () => {
          console.log('%%webserver received SIGINT but stubbornly refuses to wind down')
        })
        process.on('SIGTERM', () => {
          console.log('%%webserver received SIGTERM but stubbornly refuses to wind down')
        })

        const server = require("node:http").createServer((req, res) => { res.end("ok"); })
        server.listen(process.argv[2]);
      `,
      'test.spec.ts': `
        import { test, expect } from '@playwright/test';
        test('pass', async ({}) => {});
      `,
      'playwright.config.ts': `
        export default {
          webServer: {
            command: 'echo some-precondition && node web-server.js ${port}',
            port: ${port},
            stdout: 'pipe',
            timeout: 3000,
            ...${JSON.stringify(additionalOptions)}
          },
        };
      `,
    };
  };

  function parseOutputLines(result: RunResult): string[] {
    const prefix = '[WebServer] %%';
    return result.output.split('\n').filter(line => line.startsWith(prefix)).map(line => line.substring(prefix.length));
  }

  test('sends SIGKILL by default', async ({ runInlineTest }) => {
    const result = await runInlineTest(files(), { workers: 1 });
    expect(parseOutputLines(result)).toEqual([]);
  });

  test('can be configured to send SIGTERM', async ({ runInlineTest }) => {
    const result = await runInlineTest(files({ gracefulShutdown: { signal: 'SIGTERM', timeout: 500 } }), { workers: 1 });
    expect(parseOutputLines(result).sort()).toEqual(['childprocess received SIGTERM', 'webserver received SIGTERM but stubbornly refuses to wind down']);
  });

  test('can be configured to send SIGINT', async ({ runInlineTest }) => {
    const result = await runInlineTest(files({ gracefulShutdown: { signal: 'SIGINT', timeout: 500 } }), { workers: 1 });
    expect(parseOutputLines(result).sort()).toEqual(['childprocess received SIGINT', 'webserver received SIGINT but stubbornly refuses to wind down']);
  });
});

test.describe('name option', () => {
  test('should use custom prefix', async ({ runInlineTest }, { workerIndex }) => {
    const port = workerIndex * 2 + 10500;
    const name1 = 'CustomName1';
    const name2 = 'CustomName2';
    const defaultPrefix = 'WebServer';
    const result = await runInlineTest({
      'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}) => {});
    `,
      'playwright.config.ts': `
      export default {
        webServer: [
          {
            command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
            port: ${port},
            name: '${name1}',
          },
          {
            command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port + 1}',
            port: ${port + 1},
            name: '${name2}',
          }
        ],
      };
    `,
    }, undefined);
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain(`[${name1}]`);
    expect(result.output).toContain(`[${name2}]`);
    expect(result.output).not.toContain(`[${defaultPrefix}]`);
  });

  test('should use default prefix when name option is not set', async ({ runInlineTest }, { workerIndex }) => {
    const port = workerIndex * 2 + 10500;
    const defaultPrefix = 'WebServer';
    const result = await runInlineTest({
      'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}) => {});
    `,
      'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ${JSON.stringify(SIMPLE_SERVER_PATH)} ${port}',
          port: ${port},
        },
      };
    `,
    }, undefined);
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain(`[${defaultPrefix}]`);
  });
});

test('should throw helpful error when command is empty', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('pass', async ({}) => {});
    `,
    'playwright.config.ts': `
    export default {
      webServer: [
        {
          command: '',
          url: 'http://localhost:3000',
        }
      ],
    };
  `,
  }, undefined);
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain('config.webServer.command cannot be empty');

  const projectResult = await runInlineTest({
    'playwright.config.ts': `
      export default {
        projects: [{ name: 'local', webServer: { command: '' } }],
      };
    `,
  });
  expect(projectResult.exitCode).toBe(1);
  expect(projectResult.output).toContain('projects[local].webServer.command cannot be empty');
});

for (const stdio of ['stdout', 'stderr']) {
  test(`should wait for ${stdio}`, async ({ runInlineTest }) => {
    const result = await runInlineTest({
      'test.spec.ts': `
        import { test, expect } from '@playwright/test';
        test('pass', async ({}) => {});
      `,
      'server.js': `
        setTimeout(() => { console.${stdio === 'stdout' ? 'log' : 'error'}('server started'); }, 1000);
        setTimeout(() => {}, 100000);
      `,
      'playwright.config.ts': `
        export default {
          webServer: [
            {
              command: 'node server.js',
              stdout: 'pipe',
              wait: { ${stdio}: /started/ },
            }
          ],
        };
      `,
    }, undefined);
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain('server started');
  });

  test(`should wait for ${stdio} with ANSI escape codes`, async ({ runInlineTest }) => {
    const result = await runInlineTest({
      'test.spec.ts': `
        import { test, expect } from '@playwright/test';
        test('pass', async ({}) => {});
      `,
      'server.js': `
        // Emit text wrapped in ANSI color escape codes.
        setTimeout(() => { console.${stdio === 'stdout' ? 'log' : 'error'}('\\u001b[32mserver started\\u001b[39m'); }, 1000);
        setTimeout(() => {}, 100000);
      `,
      'playwright.config.ts': `
        export default {
          webServer: [
            {
              command: 'node server.js',
              stdout: 'pipe',
              wait: { ${stdio}: /^server started$/m },
            }
          ],
        };
      `,
    }, undefined);
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain('server started');
  });

  test(`should wait for ${stdio} w/group`, async ({ runInlineTest }) => {
    const result = await runInlineTest({
      'test.spec.ts': `
        import { test, expect } from '@playwright/test';
        test('pass', async ({}) => {
          console.log('My server port is ' + process.env['MY_SERVER_PORT']);
        });
      `,
      'server.js': `
        setTimeout(() => { console.${stdio === 'stdout' ? 'log' : 'error'}('Listening on port 123'); }, 1000);
        setTimeout(() => {}, 100000);
      `,
      'playwright.config.ts': `
        export default {
          webServer: [
            {
              command: 'node server.js',
              stdout: 'pipe',
              wait: { ${stdio}: /Listening on port (?<my_server_port>\\d+)/ },
            }
          ],
        };
      `,
    }, undefined);
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain('Listening on port 123');
    expect(result.output).toContain('My server port is 123');
  });
}
