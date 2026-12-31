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

import { test, expect } from './trace-cli-fixtures';

test.skip(({ mcpBrowser }) => mcpBrowser !== 'chrome', 'Chrome-only');

test('trace open shows metadata', async ({ traceFile, runTraceCli }) => {
  const { stdout, exitCode } = await runTraceCli(['open', traceFile]);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('Browser:');
  expect(stdout).toContain('chromium');
  expect(stdout).toContain('Viewport:');
  expect(stdout).toContain('800x600');
  expect(stdout).toContain('Actions:');
  expect(stdout).toContain('Pages:');
  expect(stdout).toContain('Network:');
});

test('trace actions shows actions with ordinals', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44396' } }, async ({ runTraceCli }) => {
  const { stdout, exitCode } = await runTraceCli(['actions']);
  expect(exitCode).toBe(0);
  // Should have ordinal numbers
  expect(stdout).toMatch(/^\s+\d+\.\s/m);
  // Should have formatted action titles
  expect(stdout).toContain('Navigate');
  expect(stdout).toContain('Click');
  expect(stdout).toContain('Fill');

  const json = await runTraceCli(['actions', '--json']);
  expect(json.exitCode).toBe(0);
  const actions = JSON.parse(json.stdout);
  expect(actions).toContainEqual(expect.objectContaining({
    ordinal: expect.any(Number),
    callId: expect.any(String),
    title: expect.stringContaining('Navigate'),
    startTime: expect.any(Number),
    duration: expect.any(Number),
    status: 'passed',
  }));
  expect(JSON.parse((await runTraceCli(['actions', '--errors-only', '--json'])).stdout)).toEqual([]);
});

test('trace actions --grep filters actions', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44396' } }, async ({ runTraceCli }) => {
  const { stdout, exitCode } = await runTraceCli(['actions', '--grep', 'Click']);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('Click');
  expect(stdout).not.toContain('Navigate');
  expect(stdout).not.toContain('Fill');

  const json = await runTraceCli(['actions', '--grep', 'Click', '--json']);
  expect(json.exitCode).toBe(0);
  expect(JSON.parse(json.stdout).map((action: { ordinal: number }) => action.ordinal)).toEqual(
      [...stdout.matchAll(/^\s+(\d+)\.\s/gm)].map(match => Number(match[1])));
  expect(JSON.parse((await runTraceCli(['actions', '--grep', 'no-such-action', '--json'])).stdout)).toEqual([]);
});

test('trace action displays action details', async ({ runTraceCli }) => {
  // First get an action ordinal from list
  const { stdout: listOutput } = await runTraceCli(['actions', '--grep', 'Navigate']);
  const match = listOutput.match(/^\s+(\d+)\.\s/m);
  expect(match).toBeTruthy();

  const { stdout, exitCode } = await runTraceCli(['action', match![1]]);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('Navigate');
  expect(stdout).toContain('Time');
  expect(stdout).toContain('start:');
  expect(stdout).toContain('duration:');
  expect(stdout).toContain('Parameters');
});

test('trace action reports available snapshots', async ({ runTraceCli }) => {
  const { stdout: listOutput } = await runTraceCli(['actions', '--grep', 'Click']);
  const match = listOutput.match(/^\s+(\d+)\.\s/m);
  expect(match).toBeTruthy();

  const { stdout, exitCode } = await runTraceCli(['action', match![1]]);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('Snapshots');
  expect(stdout).toContain('available:');
});

test('trace action with invalid action ID', async ({ runTraceCli }) => {
  const { stderr, exitCode } = await runTraceCli(['action', '999999']);
  expect(exitCode).toBe(1);
  expect(stderr).toContain('not found');
});

test('trace requests shows requests with ordinals', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44396' } }, async ({ runTraceCli }) => {
  const { stdout, exitCode } = await runTraceCli(['requests']);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('Method');
  expect(stdout).toContain('Status');
  expect(stdout).toContain('GET');
  expect(stdout).toMatch(/\d+\./);

  const json = await runTraceCli(['requests', '--json']);
  expect(json.exitCode).toBe(0);
  const requests = JSON.parse(json.stdout);
  expect(requests).toContainEqual({
    ordinal: expect.any(Number),
    method: 'POST',
    url: expect.stringContaining('/feedback'),
    status: 200,
    duration: expect.any(Number),
    failure: null,
  });
  expect(requests).toContainEqual({
    ordinal: expect.any(Number),
    method: 'GET',
    url: expect.stringContaining('/blocked'),
    status: -1,
    duration: expect.any(Number),
    failure: expect.any(String),
  });
});

test('trace requests shows start times and aborted request durations', async ({ runTraceCli }) => {
  const { stdout, exitCode } = await runTraceCli(['requests']);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('Start');
  // Every request row carries a start timestamp in the `trace actions` Time format.
  expect(stdout).toMatch(/\d+\.\s+\d+:\d{2}\.\d{3}\s/);
  // The aborted request has a recorded duration rather than '-'.
  const abortedRow = stdout.split('\n').find(line => line.includes('aborted'))!;
  expect(abortedRow).toContain('blocked');
  expect(abortedRow).toMatch(/\s\d+(\.\d+)?m?s\s/);
});

test('trace requests --method filters', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44396' } }, async ({ runTraceCli }) => {
  const { stdout, exitCode } = await runTraceCli(['requests', '--method', 'GET']);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('GET');
  expect(stdout).not.toContain('POST');

  const json = await runTraceCli(['requests', '--method', 'GET', '--json']);
  expect(json.exitCode).toBe(0);
  expect(JSON.parse(json.stdout).map((request: { ordinal: number }) => request.ordinal)).toEqual(
      [...stdout.matchAll(/^\s+(\d+)\.\s/gm)].map(match => Number(match[1])));
  expect(JSON.parse((await runTraceCli(['requests', '--grep', 'no-such-request', '--json'])).stdout)).toEqual([]);
});

test('trace request shows details', async ({ runTraceCli }) => {
  const { stdout, exitCode } = await runTraceCli(['request', '1']);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('General');
  expect(stdout).toContain('status:');
  expect(stdout).toMatch(/start:\s+\d+:\d{2}\.\d{3}/);
  expect(stdout).toContain('Request headers');
  expect(stdout).toContain('Response headers');
});

test('trace request shows request and response body', async ({ traceCwd, runTraceCli }) => {
  const { stdout, exitCode } = await runTraceCli(['requests', '--grep', 'feedback']);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('feedback');
  const ordinal = stdout.match(/^\s+(\d+)\.\s/m)![1];
  const { stdout: requestOutput, exitCode: requestExitCode } = await runTraceCli(['request', ordinal]);
  expect(requestExitCode).toBe(0);
  expect(requestOutput).toContain('Request body');
  const requestBodyPath = path.join('.playwright-cli', 'trace', 'resources', '60e4c013c41de11280ed8ba99dd94144124a0c35.txt');
  expect(requestOutput).toContain(' ' + requestBodyPath);
  expect(fs.readFileSync(path.join(traceCwd, requestBodyPath), 'utf-8')).toEqual('What a great product!');
  expect(requestOutput).toContain('Response body');
  expect(requestOutput).toContain('application/json');
  const responseBodyPath = path.join('.playwright-cli', 'trace', 'resources', '030b61c2fb7042fb4fc0ef4287a4ae3c0d98ed68.json');
  expect(requestOutput).toContain(' ' + responseBodyPath);
  expect(fs.readFileSync(path.join(traceCwd, responseBodyPath), 'utf-8')).toEqual(JSON.stringify({ received: true }));
});

test('trace request with invalid ID', async ({ runTraceCli }) => {
  const { stderr, exitCode } = await runTraceCli(['request', '999999']);
  expect(exitCode).toBe(1);
  expect(stderr).toContain('not found');
});

test('trace console shows messages', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44396' } }, async ({ runTraceCli }) => {
  const { stdout, exitCode } = await runTraceCli(['console']);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('info message');
  expect(stdout).toContain('warning message');
  expect(stdout).toContain('error message');

  const json = await runTraceCli(['console', '--json']);
  expect(json.exitCode).toBe(0);
  expect(JSON.parse(json.stdout)).toEqual(expect.arrayContaining([
    { ordinal: expect.any(Number), type: 'log', text: 'info message', location: expect.any(String) },
    { ordinal: expect.any(Number), type: 'warning', text: 'warning message', location: expect.any(String) },
    { ordinal: expect.any(Number), type: 'error', text: 'error message', location: expect.any(String) },
  ]));
});

test('trace console --errors-only', async ({ runTraceCli }) => {
  const { stdout, exitCode } = await runTraceCli(['console', '--errors-only']);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('error message');
  expect(stdout).not.toContain('info message');
});

test('trace console --grep filters by message text', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44396' } }, async ({ runTraceCli }) => {
  const { stdout, exitCode } = await runTraceCli(['console', '--grep', 'warning']);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('warning message');
  expect(stdout).not.toContain('info message');
  expect(stdout).not.toContain('error message');

  const entries = JSON.parse((await runTraceCli(['console', '--json'])).stdout);
  const json = await runTraceCli(['console', '--grep', 'warning', '--json']);
  expect(json.exitCode).toBe(0);
  expect(JSON.parse(json.stdout)).toEqual(entries.filter((entry: { text: string }) => entry.text.includes('warning')));
  expect(JSON.parse((await runTraceCli(['console', '--grep', 'no-such-message', '--json'])).stdout)).toEqual([]);
});

test('trace errors', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44396' } }, async ({ traceFile, diagnosticTraceFile, runTraceCli }) => {
  const { stdout, exitCode } = await runTraceCli(['errors']);
  expect(exitCode).toBe(0);
  // Our test trace may or may not have errors, just verify it doesn't crash
  expect(stdout).toBeTruthy();

  expect((await runTraceCli(['open', diagnosticTraceFile])).exitCode).toBe(0);
  const json = await runTraceCli(['errors', '--json']);
  expect(json.exitCode).toBe(0);
  expect(JSON.parse(json.stdout)).toEqual([
    { type: 'assertion', message: 'Submit timed out', location: 'checkout.spec.ts:12:3', stack: [{ file: 'checkout.spec.ts', line: 12, column: 3 }] },
    { type: 'console', message: 'Console failure', location: 'http://example.test/app.js:5' },
    { type: 'pageError', message: 'Page failure', location: null, stack: expect.stringContaining('app.js:7:2') },
    { type: 'stderr', message: 'Stderr failure', location: null },
  ]);
  expect((await runTraceCli(['open', traceFile])).exitCode).toBe(0);
});

test('trace snapshot runs command on snapshot', async ({ runTraceCli }) => {
  const { stdout: listOutput } = await runTraceCli(['actions', '--grep', 'Navigate']);
  const match = listOutput.match(/^\s+(\d+)\.\s/m);
  expect(match).toBeTruthy();

  const { stdout, exitCode } = await runTraceCli(['snapshot', match![1]]);
  expect(exitCode).toBe(0);
  expect(stdout).toBeTruthy();
});

test('trace snapshot --phase before', async ({ runTraceCli }) => {
  const { stdout: listOutput } = await runTraceCli(['actions', '--grep', 'Click']);
  const match = listOutput.match(/^\s+(\d+)\.\s/m);
  expect(match).toBeTruthy();

  const { stdout, exitCode } = await runTraceCli(['snapshot', '--phase', 'before', match![1]]);
  expect(exitCode).toBe(0);
  expect(stdout).toBeTruthy();
});

test('trace snapshot resolves inner frames', async ({ runTraceCli }) => {
  const { stdout: listOutput } = await runTraceCli(['actions', '--grep', 'Click']);
  const ordinals = [...listOutput.matchAll(/^\s+(\d+)\.\s/gm)].map(m => m[1]);
  expect(ordinals.length).toBeGreaterThanOrEqual(2);
  const anchorClickOrdinal = ordinals[ordinals.length - 1];

  const { stdout } = await runTraceCli(['snapshot', '--phase', 'after', anchorClickOrdinal]);
  expect(stdout).toContain('Innermost');
});

test('trace snapshot replays sub-resource stylesheets from the archive', async ({ runTraceCli }) => {
  const { stdout: listOutput } = await runTraceCli(['actions', '--grep', 'Click']);
  const match = listOutput.match(/^\s+(\d+)\.\s/m);
  expect(match).toBeTruthy();
  const ordinal = match![1];

  const { stdout, exitCode } = await runTraceCli([
    'snapshot', '--phase', 'before', ordinal,
    '--', 'eval', 'el => getComputedStyle(el).color', '#styled',
  ]);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('rgb(255, 0, 0)');
});

test('trace snapshot --serve should not let other origins read resources', async ({ runTraceCli, childProcess, traceCwd, page, server }) => {
  const { stdout: listOutput } = await runTraceCli(['actions', '--grep', 'Click']);
  const actionId = listOutput.match(/^\s+(\d+)\.\s/m)![1];
  const child = childProcess({
    command: [process.execPath, path.resolve(__dirname, '../../packages/playwright-core/cli.js'), 'trace', 'snapshot', '--serve', actionId],
    cwd: traceCwd,
  });
  await child.waitForOutput('Serving snapshot at ');
  const url = child.output.match(/Serving snapshot at (\S+)/)![1];

  // The service worker of the snapshot page gets the stylesheet.
  const [resource] = await Promise.all([
    page.context().waitForEvent('response', response => response.url().includes('/__pwsnapshot/resource') && response.url().includes('style.css')),
    page.goto(url),
  ]);
  expect(resource.status()).toBe(200);
  await page.goto(server.EMPTY_PAGE);
  const result = await page.evaluate(url => fetch(url).then(() => 'can read', () => 'cannot read'), resource.url());
  expect(result).toBe('cannot read');
});

test('trace snapshot resolves element refs', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45057' } }, async ({ runTraceCli }) => {
  const { stdout: listOutput } = await runTraceCli(['actions', '--grep', 'Click']);
  const match = listOutput.match(/^\s+(\d+)\.\s/m);
  expect(match).toBeTruthy();
  const ordinal = match![1];

  const { stdout: snapshotOut, exitCode: snapCode } = await runTraceCli(['snapshot', '--phase', 'before', ordinal]);
  expect(snapCode).toBe(0);
  const refMatch = snapshotOut.match(/button "Click me" \[ref=((?:f\d+)?e\d+)\]/);
  expect(refMatch).toBeTruthy();
  const ref = refMatch![1];

  const evalRes = await runTraceCli([
    'snapshot', '--phase', 'before', ordinal,
    '--', 'eval', 'el => el.id', ref,
  ]);
  expect(evalRes.exitCode).toBe(0);
  expect(evalRes.stdout).toContain('"btn"');

  const subtreeRes = await runTraceCli([
    'snapshot', '--phase', 'before', ordinal,
    '--', 'snapshot', ref,
  ]);
  expect(subtreeRes.exitCode).toBe(0);
  expect(subtreeRes.stdout).toContain('button "Click me"');
  expect(subtreeRes.stdout).not.toContain('Hello World');
});

test('trace snapshot resolves inner frame refs', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45057' } }, async ({ runTraceCli }) => {
  const { stdout: listOutput } = await runTraceCli(['actions', '--grep', 'Click']);
  const ordinals = [...listOutput.matchAll(/^\s+(\d+)\.\s/gm)].map(m => m[1]);
  expect(ordinals.length).toBeGreaterThanOrEqual(2);
  const innerClickOrdinal = ordinals[ordinals.length - 1];

  const { stdout: snapshotOut, exitCode: snapCode } = await runTraceCli(['snapshot', '--phase', 'after', innerClickOrdinal]);
  expect(snapCode).toBe(0);
  const refMatch = snapshotOut.match(/paragraph \[ref=(f\d+e\d+)\]: Innermost/);
  expect(refMatch).toBeTruthy();
  const ref = refMatch![1];

  const { stdout, exitCode } = await runTraceCli([
    'snapshot', '--phase', 'after', innerClickOrdinal,
    '--', 'eval', 'el => el.textContent', ref,
  ]);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('"Innermost"');
});

test('trace screenshot saves image file', async ({ runTraceCli }, testInfo) => {
  const { stdout: listOutput } = await runTraceCli(['actions', '--grep', 'Navigate']);
  const match = listOutput.match(/^\s+(\d+)\.\s/m);
  expect(match).toBeTruthy();

  const outPath = testInfo.outputPath('test-screenshot.png');
  const { stdout, exitCode } = await runTraceCli(['screenshot', match![1], '-o', outPath]);
  // Screenshot may or may not be available depending on timing
  if (exitCode === 0) {
    expect(stdout).toContain('Screenshot saved to');
    expect(fs.existsSync(outPath)).toBe(true);
  }
});

test('trace close removes extracted trace', async ({ traceFile, runTraceCli }) => {
  const { exitCode } = await runTraceCli(['close']);
  expect(exitCode).toBe(0);

  // Subsequent commands should fail because trace is closed.
  const { stderr, exitCode: exitCode2 } = await runTraceCli(['actions']);
  expect(exitCode2).toBe(1);
  expect(stderr).toContain('No trace opened');

  // Re-open for remaining tests.
  const { exitCode: exitCode3 } = await runTraceCli(['open', traceFile]);
  expect(exitCode3).toBe(0);
});

test('trace open with .trace file creates link', async ({ traceFile, traceCwd, runTraceCli }) => {
  // Extract the zip using the CLI to get raw trace files.
  const extractCwd = path.join(path.dirname(traceFile), 'extracted');
  fs.mkdirSync(extractCwd, { recursive: true });
  const cliPath = path.resolve(__dirname, '../../packages/playwright-core/cli.js');
  const { execFileSync } = require('child_process');
  execFileSync(process.execPath, [cliPath, 'trace', 'open', traceFile], { cwd: extractCwd });
  const extractDir = path.join(extractCwd, '.playwright-cli', 'trace');

  const traceEntries = fs.readdirSync(extractDir).filter((f: string) => f.endsWith('.trace'));
  expect(traceEntries.length).toBeGreaterThan(0);
  const dotTraceFile = path.join(extractDir, traceEntries[0]);
  const { exitCode } = await runTraceCli(['open', dotTraceFile]);
  expect(exitCode).toBe(0);

  const linkFile = path.join(traceCwd, '.playwright-cli', 'trace', '.link');
  expect(fs.existsSync(linkFile)).toBe(true);
  expect(fs.readFileSync(linkFile, 'utf-8')).toBe(dotTraceFile);

  const { stdout: actionsOutput, exitCode: actionsExitCode } = await runTraceCli(['actions']);
  expect(actionsExitCode).toBe(0);
  expect(actionsOutput).toContain('Navigate');
  expect(actionsOutput).toContain('Click');
});

test('trace attachments lists and extracts attachments', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44174' } }, async ({ traceFile, traceCwd, runTraceCli }, testInfo) => {
  const inlineTrace = testInfo.outputPath('inline.trace');
  await fs.promises.writeFile(inlineTrace, [
    { type: 'context-options', version: 8, origin: 'testRunner', browserName: '', options: {}, platform: process.platform, wallTime: 0, monotonicTime: 0 },
    { type: 'before', callId: 'call@1', startTime: 0, class: 'Test', method: 'step', params: {} },
    { type: 'after', callId: 'call@1', endTime: 1, attachments: [{ name: 'empty.txt', contentType: 'text/plain', base64: '' }] },
  ].map(event => JSON.stringify(event)).join('\n'));
  expect((await runTraceCli(['open', inlineTrace])).exitCode).toBe(0);

  const { stdout: listOutput, exitCode: listExitCode } = await runTraceCli(['attachments']);
  expect(listExitCode).toBe(0);
  expect(listOutput).toContain('empty.txt');

  const { stdout, exitCode } = await runTraceCli(['attachment', '1']);
  expect(exitCode).toBe(0);
  expect(stdout).toContain('Attachment saved to');
  expect(await fs.promises.readFile(path.join(traceCwd, '.playwright-cli', 'empty.txt'))).toEqual(Buffer.alloc(0));

  expect((await runTraceCli(['open', traceFile])).exitCode).toBe(0);
});

test('trace summary reports metadata and diagnostic counts', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44396' } }, async ({ traceFile, diagnosticTraceFile, runTraceCli }) => {
  expect((await runTraceCli(['open', diagnosticTraceFile])).exitCode).toBe(0);
  const result = await runTraceCli(['summary', '--json']);
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    metadata: {
      browser: 'chromium',
      viewport: { width: 800, height: 600 },
      platform: 'linux',
      testTitle: 'checkout',
      duration: 100,
    },
    actions: {
      total: 2,
      passed: 1,
      failed: 1,
      firstFailed: { ordinal: 2, title: expect.stringContaining('Click') },
    },
    network: { total: 3, ok: 1, errors: 2 },
    console: { errors: 1 },
    errors: { total: 4, pageErrors: 1 },
  });
  const text = await runTraceCli(['summary']);
  expect(text.exitCode).toBe(0);
  expect(text.stdout).toContain('Title:        checkout');
  expect(text.stdout).toContain('2 total (1 passed, 1 failed)');
  expect(text.stdout).toContain('First failed: #2 Click');
  expect(text.stdout).toContain('3 requests (1 successful, 2 errors)');
  expect(text.stdout).toContain('4 total (1 page errors)');
  expect((await runTraceCli(['open', traceFile])).exitCode).toBe(0);
});
