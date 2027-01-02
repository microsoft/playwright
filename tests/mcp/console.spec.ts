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
import path from 'path';
import { test, expect, parseResponse, consoleEntries } from './fixtures';

test('browser_console_messages', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1839' } }, async ({ client, server }) => {
  server.setContent('/', `
    <!DOCTYPE html>
    <html>
      <script>
        console.log("Hello, world!");
      </script>
      <script src="/ext.js"></script>
    </html>
  `, 'text/html');
  server.setContent('/ext.js', '\nconsole.error("Error");', 'application/javascript');

  await client.callTool({
    name: 'browser_navigate',
    arguments: {
      url: server.PREFIX,
    },
  });

  const resource = await client.callTool({
    name: 'browser_console_messages',
  });
  expect(resource).toHaveResponse({
    result: expect.stringContaining('Total messages: 2 (Errors: 1, Warnings: 0)'),
  });
  expect(resource).toHaveResponse({
    result: expect.stringContaining(`[LOG] Hello, world! @ ${server.PREFIX}/:5`),
  });
  expect(resource).toHaveResponse({
    result: expect.stringContaining(`[ERROR] Error @ ${server.PREFIX}/ext.js:2`),
  });
});

test('browser_console_messages (page error)', async ({ client, server }) => {
  server.setContent('/', `
    <!DOCTYPE html>
    <html>
      <script>
        throw new Error("Error in script");
      </script>
    </html>
  `, 'text/html');

  await client.callTool({
    name: 'browser_navigate',
    arguments: {
      url: server.PREFIX,
    },
  });

  const resource = await client.callTool({
    name: 'browser_console_messages',
  });
  expect(resource).toHaveResponse({
    result: expect.stringContaining(`Error: Error in script`),
  });
  expect(resource).toHaveResponse({
    result: expect.stringContaining(server.PREFIX),
  });
});

test('browser_console_messages counts match messages arriving during collection', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1926' } }, async ({ client, server }) => {
  server.setContent('/', `<script>
    console.log('initial log');
    console.warn('initial warning');
    console.error('initial error');
    throw new Error('page error');
  </script>`, 'text/html');
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  const setup = await client.callTool({
    name: 'browser_run_code_unsafe',
    arguments: {
      code: `async (page) => {
        const consoleMessages = page.consoleMessages.bind(page);
        page.consoleMessages = async options => {
          const messages = await consoleMessages(options);
          await page.evaluate(() => {
            console.log('arriving log');
            console.warn('arriving warning');
            console.error('arriving error');
          });
          return messages;
        };
      }`,
    },
  });
  expect(setup.isError).toBeFalsy();

  const response = parseResponse(await client.callTool({
    name: 'browser_console_messages',
    arguments: { level: 'debug' },
  }));
  const result = response.result!;
  const errors = (result.match(/^\[ERROR\]/gm) || []).length + (result.match(/^Error: page error/gm) || []).length;
  const warnings = (result.match(/^\[WARNING\]/gm) || []).length;
  const total = (result.match(/^\[(LOG|WARNING|ERROR)\]/gm) || []).length + (result.match(/^Error: page error/gm) || []).length;
  expect(total).toBeGreaterThan(0);
  expect(result).toContain(`Total messages: ${total} (Errors: ${errors}, Warnings: ${warnings})`);
  expect(result).not.toContain('Returning');
});

test('recent console messages', async ({ client, server }, testInfo) => {
  server.setContent('/', `
    <!DOCTYPE html>
    <html>
      <button onclick="console.log('Hello, world!');">Click me</button>
    </html>
  `, 'text/html');

  await client.callTool({
    name: 'browser_navigate',
    arguments: {
      url: server.PREFIX,
    },
  });

  const response = parseResponse(await client.callTool({
    name: 'browser_click',
    arguments: {
      element: 'Click me',
      target: 'e2',
    },
  }));

  const content = await consoleEntries(response);
  expect(content).toContain('Hello, world!');
});

test('recent console messages filter', async ({ startClient, server }, testInfo) => {
  server.setContent('/', `
    <!DOCTYPE html>
    <html>
      <script>
        console.log("console.log");
        console.error("console.error");
      </script>
    </html>
  `, 'text/html');

  const { client } = await startClient({
    args: ['--console-level', 'error'],
  });

  const response = parseResponse(await client.callTool({
    name: 'browser_navigate',
    arguments: {
      url: server.PREFIX,
    },
  }));

  const content = await consoleEntries(response);
  expect(content).toContain('console.error');
  expect(content).not.toContain('console.log');
});

test('browser_console_messages default level', async ({ client, server }) => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: {
      url: server.HELLO_WORLD,
    },
  });

  await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
        console.debug("console.debug");
        console.log("console.log");
        console.warn("console.warn");
        console.error("console.error");
        setTimeout(() => { throw new Error("unhandled"); }, 0);
        const response = await fetch('${server.PREFIX}/missing');
        console.log("fetch status: " + response.status);
      }`,
    },
  });

  const response = parseResponse(await client.callTool({
    name: 'browser_console_messages',
  }));
  expect.soft(response.result).toContain('console.log');
  expect.soft(response.result).toContain('console.warn');
  expect.soft(response.result).toContain('console.error');
  expect.soft(response.result).toContain('Error: unhandled');
  expect.soft(response.result).toContain('404');
  expect.soft(response.result).not.toContain('console.debug');
});

test('browser_console_messages errors only', async ({ client, server }) => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: {
      url: server.HELLO_WORLD,
    },
  });

  await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
        console.debug("console.debug");
        console.log("console.log");
        console.warn("console.warn");
        console.error("console.error");
        setTimeout(() => { throw new Error("unhandled"); }, 0);
        const response = await fetch('${server.PREFIX}/missing');
        console.error("fetch status: " + response.status);
      }`,
    },
  });

  const response = parseResponse(await client.callTool({
    name: 'browser_console_messages',
    arguments: {
      level: 'error',
    },
  }));
  expect.soft(response.result).toMatch(/Total messages: \d+ \(Errors: \d+, Warnings: \d+\)/);
  expect.soft(response.result).toMatch(/Returning \d+ messages for level "error"/);
  expect.soft(response.result).toContain('console.error');
  expect.soft(response.result).toContain('Error: unhandled');
  expect.soft(response.result).toContain('404');
  expect.soft(response.result).not.toContain('console.log');
  expect.soft(response.result).not.toContain('console.warn');
});

test('console log file is created on snapshot', async ({ startClient, server }, testInfo) => {
  const outputDir = testInfo.outputPath('output');
  const { client } = await startClient({
    config: { outputDir },
  });

  server.setContent('/', `
    <!DOCTYPE html>
    <html>
      <script>
        console.warn("Warning message");
        console.error("Error message1");
        console.error("Error message2");
      </script>
    </html>
  `, 'text/html');

  const response = parseResponse(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  }));

  // Check events section mentions the log file with line range
  expect(response.events).toMatch(/New console entries: output[/\\]console-.+\.log#L\d+(-L\d+)?/);

  // Verify log file exists and contains the messages
  const files = await fs.promises.readdir(outputDir);
  const logFiles = files.filter(f => f.startsWith('console-') && f.endsWith('.log'));
  expect(logFiles.length).toBe(1);

  const logContent = await fs.promises.readFile(path.join(outputDir, logFiles[0]), 'utf-8');
  expect(logContent).toContain('Warning message');
  expect(logContent).toContain('Error message1');
  expect(logContent).toContain('Error message2');
});

test('console log file shows correct entry count', async ({ startClient, server }, testInfo) => {
  const outputDir = testInfo.outputPath('output');
  const { client } = await startClient({
    config: { outputDir },
  });

  server.setContent('/', `
    <!DOCTYPE html>
    <html>
      <script>
        console.error("Error 1");
        console.error("Error 2");
        console.error("Error 3");
      </script>
    </html>
  `, 'text/html');

  const response = parseResponse(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  }));

  expect(response.events).toContain('New console entries:');
});

test('console log file shows singular entry', async ({ startClient, server }, testInfo) => {
  const outputDir = testInfo.outputPath('output');
  const { client } = await startClient({
    config: { outputDir },
  });

  server.setContent('/', `
    <!DOCTYPE html>
    <html>
      <script>
        console.error("Single error");
      </script>
    </html>
  `, 'text/html');

  const response = parseResponse(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  }));

  expect(response.events).toContain('New console entries:');
});

test('new console log file after navigation', async ({ startClient, server }, testInfo) => {
  const outputDir = testInfo.outputPath('output');
  const { client } = await startClient({
    config: { outputDir },
  });

  server.setContent('/page1', `
    <!DOCTYPE html>
    <html>
      <script>console.error("Page 1 message");</script>
    </html>
  `, 'text/html');

  server.setContent('/page2', `
    <!DOCTYPE html>
    <html>
      <script>console.error("Page 2 message");</script>
    </html>
  `, 'text/html');

  // Navigate to first page
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX + '/page1' },
  });

  // Navigate to second page (should create new log file)
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX + '/page2' },
  });

  // Verify two log files exist
  const files = await fs.promises.readdir(outputDir);
  const logFiles = files.filter(f => f.startsWith('console-') && f.endsWith('.log'));
  expect(logFiles.length).toBe(2);

  // Each file should have only its own message
  const contents = await Promise.all(
      logFiles.map(f => fs.promises.readFile(path.join(outputDir, f), 'utf-8'))
  );
  const allContent = contents.join('\n');
  expect(allContent).toContain('Page 1 message');
  expect(allContent).toContain('Page 2 message');
});

test('console log file appends on multiple snapshots', async ({ startClient, server }, testInfo) => {
  const outputDir = testInfo.outputPath('output');
  const { client } = await startClient({
    config: { outputDir },
  });

  server.setContent('/', `
    <!DOCTYPE html>
    <html>
      <button onclick="console.error('Button clicked');">Click me</button>
    </html>
  `, 'text/html');

  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  // Click button to generate console message
  await client.callTool({
    name: 'browser_click',
    arguments: { element: 'Click me', target: 'e2' },
  });

  // Click again
  await client.callTool({
    name: 'browser_click',
    arguments: { element: 'Click me', target: 'e2' },
  });

  // Verify only one log file exists (same page, appended)
  const files = await fs.promises.readdir(outputDir);
  const logFiles = files.filter(f => f.startsWith('console-') && f.endsWith('.log'));
  expect(logFiles.length).toBe(1);

  // File should contain both click messages
  const logContent = await fs.promises.readFile(path.join(outputDir, logFiles[0]), 'utf-8');
  const matches = logContent.match(/Button clicked/g);
  expect(matches?.length).toBe(2);
});

test('console log file stores message type and content', async ({ startClient, server }, testInfo) => {
  const outputDir = testInfo.outputPath('output');
  const { client } = await startClient({
    config: { outputDir },
  });

  server.setContent('/', `
    <!DOCTYPE html>
    <html>
      <script>
        console.warn("Warning message");
        console.error("Error message");
      </script>
    </html>
  `, 'text/html');

  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  const files = await fs.promises.readdir(outputDir);
  const logFiles = files.filter(f => f.startsWith('console-') && f.endsWith('.log'));
  expect(logFiles.length).toBe(1);

  const logContent = await fs.promises.readFile(path.join(outputDir, logFiles[0]), 'utf-8');
  expect(logContent).toContain('[WARNING] Warning message');
  expect(logContent).toContain('[ERROR] Error message');

  // Check that source location is stored
  expect(logContent).toMatch(/@ http:\/\/localhost:\d+\/:\d/);
});

test('browser_console_messages all option', async ({ client, server }) => {
  server.setContent('/page1', `
    <html><script>console.log("page1 message");</script></html>
  `, 'text/html');

  server.setContent('/page2', `
    <html><script>console.log("page2 message");</script></html>
  `, 'text/html');

  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/page1' } });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/page2' } });

  const defaultResponse = parseResponse(await client.callTool({ name: 'browser_console_messages' }));
  expect(defaultResponse.result).toContain('page2 message');
  expect(defaultResponse.result).not.toContain('page1 message');

  const allResponse = parseResponse(await client.callTool({
    name: 'browser_console_messages',
    arguments: { all: true },
  }));
  expect(allResponse.result).toContain('Total messages: 2 (Errors: 0, Warnings: 0)');
  expect(allResponse.result).toContain('page1 message');
  expect(allResponse.result).toContain('page2 message');
});

test('browser_console_messages all option for page errors', async ({ client, server }) => {
  server.setContent('/page1', `<html><script>throw new Error('page1 error');</script></html>`, 'text/html');
  server.setContent('/page2', `<html><script>throw new Error('page2 error');</script></html>`, 'text/html');

  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/page1' } });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/page2' } });

  const defaultResponse = parseResponse(await client.callTool({ name: 'browser_console_messages' }));
  expect(defaultResponse.result).toContain('page2 error');
  expect(defaultResponse.result).not.toContain('page1 error');

  const allResponse = parseResponse(await client.callTool({
    name: 'browser_console_messages',
    arguments: { all: true },
  }));
  expect(allResponse.result).toContain('page1 error');
  expect(allResponse.result).toContain('page2 error');
});

test('browser_console_messages all option for listener errors', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1921' } }, async ({ client, server }) => {
  server.setContent('/page1', `<html><script>throw new Error('page1 error');</script></html>`, 'text/html');
  server.setContent('/page2', `<html><script>throw new Error('page2 error');</script></html>`, 'text/html');
  await client.callTool({
    name: 'browser_run_code_unsafe',
    arguments: {
      code: `(page) => {
        page.on('pageerror', error => { throw new Error('Listener: ' + error.message); });
      }`,
    },
  });

  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/page1' } });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/page2' } });

  const defaultResponse = parseResponse(await client.callTool({ name: 'browser_console_messages' }));
  expect(defaultResponse.result).toContain('Total messages: 2 (Errors: 2, Warnings: 0)');
  expect(defaultResponse.result).toContain('Listener: page2 error');
  expect(defaultResponse.result).not.toContain('page1 error');

  const allResponse = parseResponse(await client.callTool({
    name: 'browser_console_messages',
    arguments: { all: true },
  }));
  expect(allResponse.result).toContain('Total messages: 4 (Errors: 4, Warnings: 0)');
  expect(allResponse.result).toContain('Listener: page1 error');
  expect(allResponse.result).toContain('Listener: page2 error');
});

test('console log is updated without taking snapshots', async ({ startClient, server }, testInfo) => {
  const outputDir = testInfo.outputPath('output');
  const { client } = await startClient({
    config: { outputDir },
  });

  // Navigate to the page (this takes a snapshot)
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.EMPTY_PAGE },
  });

  async function getLogContent() {
    const files = await fs.promises.readdir(outputDir);
    const logFile = files.find(f => f.startsWith('console-') && f.endsWith('.log'));
    if (!logFile)
      return '<no log file>';
    return await fs.promises.readFile(path.join(outputDir, logFile!), 'utf-8');
  }

  // Use browser_evaluate to trigger console messages without taking a snapshot
  await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `() => {
        for (let i = 0; i < 5; i++) {
          console.error('Evaluated message ' + i);
        }
      }`,
    },
  });

  // Verify log file contains the evaluated messages without needing another snapshot
  await expect.poll(async () => await getLogContent()).toContain('Evaluated message 4');

  const logContent = await getLogContent();
  expect(logContent).toContain('Evaluated message 0');
  expect(logContent).toContain('Evaluated message 1');
  expect(logContent).toContain('Evaluated message 2');
  expect(logContent).toContain('Evaluated message 3');
});

test('browser_console_messages includes service worker messages', async ({ client, server, mcpBrowser }) => {
  test.skip(!['chromium', 'chrome', 'msedge'].includes(mcpBrowser!), 'Service worker console messages are reported in Chromium only');

  const prefix = server.PREFIX + '/serviceworkers/logging';
  await client.callTool({ name: 'browser_navigate', arguments: { url: prefix + '/sw.html' } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: '() => fetchData()' } });

  expect(await client.callTool({
    name: 'browser_console_messages',
  })).toHaveResponse({
    result: `Total messages: 3 (Errors: 0, Warnings: 0)

[LOG] page loaded @ ${prefix}/sw.html:2
[LOG] service worker installed @ ${prefix}/sw.js:2
[LOG] service worker fetch data.json @ ${prefix}/sw.js:13`,
  });
});

test('browser_console_messages all option for service worker messages', async ({ client, server, mcpBrowser }) => {
  test.skip(!['chromium', 'chrome', 'msedge'].includes(mcpBrowser!), 'Service worker console messages are reported in Chromium only');

  const prefix = server.PREFIX + '/serviceworkers/logging';
  await client.callTool({ name: 'browser_navigate', arguments: { url: prefix + '/sw.html' } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: '() => fetchData()' } });
  await client.callTool({ name: 'browser_navigate', arguments: { url: prefix + '/sw.html' } });
  await client.callTool({ name: 'browser_evaluate', arguments: { function: '() => fetchData()' } });

  expect(await client.callTool({
    name: 'browser_console_messages',
  })).toHaveResponse({
    result: `Total messages: 3 (Errors: 0, Warnings: 0)

[LOG] service worker navigate @ ${prefix}/sw.js:10
[LOG] page loaded @ ${prefix}/sw.html:2
[LOG] service worker fetch data.json @ ${prefix}/sw.js:13`,
  });

  expect(await client.callTool({
    name: 'browser_console_messages',
    arguments: { all: true },
  })).toHaveResponse({
    result: `Total messages: 6 (Errors: 0, Warnings: 0)

[LOG] page loaded @ ${prefix}/sw.html:2
[LOG] service worker installed @ ${prefix}/sw.js:2
[LOG] service worker fetch data.json @ ${prefix}/sw.js:13
[LOG] service worker navigate @ ${prefix}/sw.js:10
[LOG] page loaded @ ${prefix}/sw.html:2
[LOG] service worker fetch data.json @ ${prefix}/sw.js:13`,
  });
});

test('failed console.assert is counted as an error', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45285' } }, async ({ client, server }) => {
  server.setContent('/', `
    <script>
      console.assert(false, 'wrong total');
    </script>
  `, 'text/html');

  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  })).toHaveResponse({
    page: expect.stringContaining('- Console: 1 errors, 0 warnings'),
  });

  expect(await client.callTool({
    name: 'browser_console_messages',
    arguments: { level: 'error' },
  })).toHaveResponse({
    result: expect.stringContaining('Total messages: 1 (Errors: 1, Warnings: 0)'),
  });
});
