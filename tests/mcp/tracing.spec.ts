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
import { test, expect } from './fixtures';

test('check that trace is saved with browser_start_tracing', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45291' },
}, async ({ startClient, server }, testInfo) => {
  const outputDir = testInfo.outputPath('output');

  const { client } = await startClient({ args: [`--output-dir=${outputDir}`, '--caps=tracing'] });

  expect(await client.callTool({
    name: 'browser_start_tracing',
  })).toHaveResponse({
    result: expect.stringContaining(`Trace recording started`),
  });

  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  })).toHaveResponse({
    code: expect.stringContaining(`page.goto('http://localhost`),
  });

  expect(await client.callTool({
    name: 'browser_stop_tracing',
  })).toHaveResponse({
    result: expect.stringMatching(/trace-\d+.trace/)
  });

  const files = await fs.promises.readdir(path.join(outputDir, 'traces'));
  expect(files).toEqual([
    'resources',
    'screencast',
    expect.stringMatching(/trace-\d+\.network/),
    expect.stringMatching(/trace-\d+\.stacks/),
    expect.stringMatching(/trace-\d+\.trace/),
  ]);
  const traceFile = files.find(file => /^trace-\d+\.trace$/.test(file));
  const trace = await fs.promises.readFile(path.join(outputDir, 'traces', traceFile!), 'utf-8');
  expect(trace).not.toContain('"method":"webmcpTools"');
});

test('check that trace is saved with browser_start_tracing (no output dir)', async ({ startClient, server }, testInfo) => {
  const { client } = await startClient({
    args: ['--caps=tracing'],
  });

  expect(await client.callTool({
    name: 'browser_start_tracing',
  })).toHaveResponse({
    result: expect.stringContaining(`Trace recording started`),
  });

  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  })).toHaveResponse({
    code: expect.stringContaining(`page.goto('http://localhost`),
  });

  expect(await client.callTool({
    name: 'browser_stop_tracing',
  })).toHaveResponse({
    result: expect.stringMatching(/trace-\d+.trace/)
  });

  const files = await fs.promises.readdir(testInfo.outputPath('.playwright-mcp', 'traces'));
  expect(files).toEqual([
    'resources',
    'screencast',
    expect.stringMatching(/trace-\d+\.network/),
    expect.stringMatching(/trace-\d+\.stacks/),
    expect.stringMatching(/trace-\d+\.trace/),
  ]);
});

test('browser_start_tracing traces isolated contexts', async ({ startClient, server }, testInfo) => {
  const outputDir = testInfo.outputPath('output');

  const { client } = await startClient({ args: [`--output-dir=${outputDir}`, '--caps=tracing'] });

  await client.callTool({
    name: 'browser_start_tracing',
  });

  await client.callTool({
    name: 'browser_tabs',
    arguments: { action: 'new', url: server.HELLO_WORLD, isolatedContext: 'alice' },
  });

  expect(await client.callTool({
    name: 'browser_stop_tracing',
  })).toHaveResponse({
    result: expect.stringMatching(/- \[Trace\]\(.*trace-\d+\.trace\)\n[^]*- \[Trace \(isolatedContext: alice\)\]\(.*trace-\d+-alice\.trace\)/),
  });

  const tracesDir = path.join(outputDir, 'traces');
  const aliceTrace = (await fs.promises.readdir(tracesDir)).find(file => /^trace-\d+-alice\.trace$/.test(file));
  expect(await fs.promises.readFile(path.join(tracesDir, aliceTrace!), 'utf-8')).toContain(server.HELLO_WORLD);
});

test('browser_stop_tracing without start returns error', async ({ startClient }) => {
  const { client } = await startClient({
    args: ['--caps=tracing'],
  });

  expect(await client.callTool({
    name: 'browser_stop_tracing',
  })).toHaveResponse({
    isError: true,
    error: expect.stringContaining('Tracing is not started'),
  });
});
