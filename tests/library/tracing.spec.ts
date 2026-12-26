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
import { PNG, jpegjs } from 'playwright-core/lib/utilsBundle';
import path from 'path';
import { browserTest, contextTest as test, expect } from '../config/browserTest';
import { parseTraceRaw } from '../config/utils';
import type { StackFrame, ActionTraceEvent } from '../../packages/isomorphic/trace/trace';
import { artifactsFolderName } from '../../packages/playwright/src/isomorphic/folders';
import { rafraf } from '../page/pageTest';

test.skip(({ trace }) => trace === 'on');

test('TR-001 should collect trace with resources, but no js', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44074' }
}, async ({ context, page, server, asset, mode, toImplInWorkerScope }, testInfo) => {
  const fetchedBodies: string[] = [];
  if (mode === 'default') {
    toImplInWorkerScope(context).on('response', (response: { url(): string, internalBody(): Promise<Buffer> }) => {
      const internalBody = response.internalBody.bind(response);
      response.internalBody = async () => {
        fetchedBodies.push(response.url());
        return await internalBody();
      };
    });
  }
  await context.tracing.start({ screenshots: true, snapshots: true });
  await page.goto(server.PREFIX + '/frames/frame.html');
  await page.setContent('<button>Click</button>');
  await page.click('"Click"');
  await page.mouse.move(20, 20);
  await page.mouse.dblclick(30, 30);
  await page.keyboard.insertText('abc');
  await page.goto(server.PREFIX + '/input/fileupload.html');
  await page.locator('input[type="file"]').setInputFiles(asset('file-to-upload.txt'));
  const input = await page.$('input[type="file"]');
  await input.setInputFiles(asset('file-to-upload.txt'));
  await page.addLocatorHandler(page.locator('dialog'), async () => {});
  await page.addLocatorHandler(page.locator('dialog'), async () => {});
  await page.removeLocatorHandler(page.locator('dialog'));
  await page.waitForTimeout(2000);  // Give it some time to produce screenshots.
  await page.close();
  await context.tracing.stop({ path: testInfo.outputPath('trace.zip') });

  const { events, actions } = await parseTraceRaw(testInfo.outputPath('trace.zip'));
  expect(events[0].type).toBe('context-options');
  expect(actions).toEqual([
    `Navigate ${server.HOST}/frames/frame.html`,
    'Set content',
    `Click locator('text="Click"')`,
    'Mouse move',
    'Double click',
    'Insert "abc"',
    `Navigate ${server.HOST}/input/fileupload.html`,
    `Set input files locator('input[type="file"]')`,
    `Query selector locator('input[type="file"]')`,
    'Set input files',
    `Register locator handler locator('dialog')`,
    `Register locator handler locator('dialog')`,
    'Unregister locator handler',
    'Wait for timeout',
    'Close page',
  ]);

  expect(events.some(e => e.type === 'frame-snapshot')).toBeTruthy();
  expect(events.some(e => e.type === 'screencast-frame')).toBeTruthy();
  const style = events.find(e => e.type === 'resource-snapshot' && e.snapshot.request.url.endsWith('style.css'));
  expect(style).toBeTruthy();
  expect(style.snapshot.response.content._file).toBeTruthy();
  const script = events.find(e => e.type === 'resource-snapshot' && e.snapshot.request.url.endsWith('script.js'));
  expect(script).toBeTruthy();
  expect(script.snapshot.response.content._file).toBe(undefined);
  expect(script.snapshot.response.bodySize).toBeGreaterThan(0);
  expect(script.snapshot.response.headersSize).toBeGreaterThan(0);
  if (mode === 'default') {
    expect(fetchedBodies.some(url => url.endsWith('style.css'))).toBeTruthy();
    expect(fetchedBodies.some(url => url.endsWith('script.js'))).toBeFalsy();
  }
});

test('TR-002 should use the correct title for event driven callbacks', async ({ context, page, server }, testInfo) => {
  await context.tracing.start();
  // route.* calls should not be included in the trace
  await page.route('**/empty.html', route => route.continue());
  await page.goto(server.PREFIX + '/empty.html');
  await page.goto(server.PREFIX + '/grid.html');

  // The default internal dialog handler should not provide an action.
  await page.evaluate(() => alert('yo'));
  await page.reload();
  // now we do it again with a dialog event listener attached which should produce an action.
  page.on('dialog', dialog => {
    void dialog.accept('answer!');
  });
  await page.evaluate(() => alert('yo'));

  await context.tracing.stop({ path: testInfo.outputPath('trace.zip') });
  const { events, actions } = await parseTraceRaw(testInfo.outputPath('trace.zip'));
  expect(events[0].type).toBe('context-options');
  expect(actions).toEqual([
    'Route requests',
    `Navigate ${server.HOST}/empty.html`,
    'Continue request',
    `Navigate ${server.HOST}/grid.html`,
    'Evaluate',
    'Reload',
    'Evaluate',
    'Accept dialog',
  ]);
});

browserTest('TR-003 should not store secrets in context options', async ({ browser, server }, testInfo) => {
  const context = await browser.newContext({
    baseURL: server.PREFIX,
    viewport: { width: 500, height: 600 },
    deviceScaleFactor: 2,
    isMobile: false,
    userAgent: 'custom-ua',
    httpCredentials: { username: 'user', password: 'secret-password' },
    extraHTTPHeaders: { 'x-secret': 'secret-header' },
    storageState: { cookies: [{ name: 'session', value: 'secret-cookie', domain: 'localhost', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] },
  });
  await context.tracing.start();
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  await context.tracing.stop({ path: testInfo.outputPath('trace.zip') });
  await context.close();

  const { events } = await parseTraceRaw(testInfo.outputPath('trace.zip'));
  expect(events[0].type).toBe('context-options');
  expect(events[0].options).toEqual({
    baseURL: server.PREFIX,
    viewport: { width: 500, height: 600 },
    deviceScaleFactor: 2,
    isMobile: false,
    userAgent: 'custom-ua',
  });
  const traceText = fs.readFileSync(testInfo.outputPath('trace.zip')).toString('latin1');
  expect(traceText).not.toContain('secret-password');
  expect(traceText).not.toContain('secret-header');
  expect(traceText).not.toContain('secret-cookie');
});

test('TR-004 should not collect snapshots by default', async ({ context, page, server }, testInfo) => {
  await context.tracing.start();
  await page.goto(server.EMPTY_PAGE);
  await page.setContent('<button>Click</button>');
  await page.click('"Click"');
  await page.close();
  await context.tracing.stop({ path: testInfo.outputPath('trace.zip') });

  const { events } = await parseTraceRaw(testInfo.outputPath('trace.zip'));
  expect(events.some(e => e.type === 'frame-snapshot')).toBeFalsy();
  expect(events.some(e => e.type === 'resource-snapshot')).toBeFalsy();
});

test('TR-005 should not collect action screenshots and aria snapshots by default', async ({ context, page, server }, testInfo) => {
  await context.tracing.start({ snapshots: true });
  await page.goto(server.PREFIX + '/input/button.html');
  await page.click('button');
  await context.tracing.stop({ path: testInfo.outputPath('trace.zip') });

  const { events } = await parseTraceRaw(testInfo.outputPath('trace.zip'));
  expect(events.some(e => e.type === 'screenshot')).toBeFalsy();
  expect(events.some(e => e.type === 'aria-snapshot')).toBeFalsy();
});

test('TR-006 should collect action screenshots', async ({ context, page, server }, testInfo) => {
  await context.tracing.start({ snapshots: { screen: true } });
  await page.goto(server.PREFIX + '/input/button.html');
  await page.click('button');
  await context.tracing.stop({ path: testInfo.outputPath('trace.zip') });

  const { events, resources } = await parseTraceRaw(testInfo.outputPath('trace.zip'));
  const clickCallId = events.find(e => e.type === 'before' && e.method === 'click').callId;
  const screenshots = events.filter(e => e.type === 'screenshot' && e.callId === clickCallId);
  expect(screenshots.map(e => e.phase)).toEqual(['before', 'action', 'after']);
  for (const screenshot of screenshots) {
    expect(screenshot.file).toBe(`screenshots/${clickCallId}-${screenshot.phase}.png`);
    const buffer = resources.get(screenshot.file);
    expect(PNG.sync.read(buffer).width).toBeGreaterThan(0);
  }
});

test('TR-007 should collect aria snapshots', async ({ context, page, server }, testInfo) => {
  await context.tracing.start({ snapshots: { aria: true } });
  await page.goto(server.PREFIX + '/input/button.html');
  await page.click('button');
  await context.tracing.stop({ path: testInfo.outputPath('trace.zip') });

  const { events, resources } = await parseTraceRaw(testInfo.outputPath('trace.zip'));
  const clickCallId = events.find(e => e.type === 'before' && e.method === 'click').callId;
  const ariaSnapshots = events.filter(e => e.type === 'aria-snapshot' && e.callId === clickCallId);
  expect(ariaSnapshots.map(e => e.phase)).toEqual(['before', 'action', 'after']);
  const hasButton = nodes => nodes.some(node => typeof node === 'object' && (node.role === 'button' && node.name === 'Click target' || hasButton(node.children ?? [])));
  for (const ariaSnapshot of ariaSnapshots) {
    expect(ariaSnapshot.file).toBe(`aria/${clickCallId}-${ariaSnapshot.phase}.json`);
    const snapshot = JSON.parse(resources.get(ariaSnapshot.file).toString());
    expect(hasButton(snapshot)).toBe(true);
  }
});

test('TR-008 can call tracing.group/groupEnd at any time and auto-close', async ({ context, page, server }, testInfo) => {
  await context.tracing.group('ignored');
  await context.tracing.groupEnd();
  await context.tracing.group('ignored2');

  await context.tracing.start();
  await context.tracing.group('actual');
  await page.goto(server.EMPTY_PAGE);
  await context.tracing.stopChunk({ path: testInfo.outputPath('trace.zip') });

  await context.tracing.group('ignored3');
  await context.tracing.groupEnd();
  await context.tracing.groupEnd();
  await context.tracing.groupEnd();

  const { events } = await parseTraceRaw(testInfo.outputPath('trace.zip'));
  const groups = events.filter(e => e.method === 'tracingGroup');
  expect(groups).toHaveLength(1);
  expect(groups[0].title).toBe('actual');
  expect(events.some(e => e.type === 'after' && e.callId === groups[0].callId)).toBe(true);
});

test('TR-009 should not include buffers in the trace', async ({ context, page, server }, testInfo) => {
  await context.tracing.start({ snapshots: true });
  await page.goto(server.PREFIX + '/empty.html');
  await page.screenshot();
  await context.tracing.stop({ path: testInfo.outputPath('trace.zip') });
  const { events, actionObjects } = await parseTraceRaw(testInfo.outputPath('trace.zip'));
  const screenshotEvent = actionObjects.find(a => a.method === 'screenshot');
  const phases = events.filter(e => e.type === 'frame-snapshot' && e.snapshot.callId === screenshotEvent.callId).map(e => e.snapshot.phase);
  expect(phases).toContain('before');
  expect(phases).toContain('after');
  expect(screenshotEvent.result).toEqual({
    'binary': '<Buffer>',
  });
});

test('TR-010 should exclude internal pages', async ({ browserName, context, page, server }, testInfo) => {
  await page.goto(server.EMPTY_PAGE);

  await context.tracing.start();
  await context.storageState();
  await page.close();
  await context.tracing.stop({ path: testInfo.outputPath('trace.zip') });

  const trace = await parseTraceRaw(testInfo.outputPath('trace.zip'));
  const pageIds = new Set();
  trace.events.forEach(e => {
    const pageId = e.pageId ?? e.params?.pageId;
    if (pageId)
      pageIds.add(pageId);
  });
  expect(pageIds.size).toBe(1);
});

test('TR-011 should record context API request trace independently', async ({ context, page, server }, testInfo) => {
  const browserTracePath = testInfo.outputPath('browser-trace.zip');
  const apiTracePath = testInfo.outputPath('api-trace.zip');
  const apiURL = server.PREFIX + '/simple.json';
  expect(context.request.tracing).not.toBe(context.tracing);

  await context.tracing.start({ snapshots: true });
  await context.request.tracing.start({ snapshots: true });
  await page.goto(server.PREFIX + '/one-style.html');
  await page.request.post(apiURL, { data: { foo: 'bar' } });
  await context.tracing.stop({ path: browserTracePath });
  await context.request.tracing.stop({ path: apiTracePath });

  const browserTrace = await parseTraceRaw(browserTracePath);
  expect(browserTrace.actions).toContain(`Navigate ${server.HOST}/one-style.html`);
  expect(browserTrace.actions).not.toContain(`POST ${server.HOST}/simple.json`);
  expect(browserTrace.events.some(event => event.type === 'resource-snapshot' && event.snapshot.request.url.endsWith('/simple.json'))).toBe(false);
  expect(browserTrace.events.some(event => event.type === 'resource-snapshot' && event.snapshot.request.url.endsWith('/one-style.html'))).toBe(true);

  const apiTrace = await parseTraceRaw(apiTracePath);
  expect(apiTrace.actions).toContain(`POST ${server.HOST}/simple.json`);
  expect(apiTrace.actions).not.toContain(`Navigate ${server.HOST}/one-style.html`);
  const apiAction = apiTrace.actionObjects.find(action => action.class === 'APIRequestContext' && action.method === 'fetch')!;
  expect(relativeStack(apiAction, apiTrace.stacks)).toEqual(['tracing.spec.ts']);
  expect(apiTrace.events.filter(event => event.type === 'resource-snapshot').map(event => event.snapshot.request.url)).toEqual([apiURL]);
  expect(apiTrace.events.filter(event => event.type === 'resource-snapshot').map(event => event.snapshot._apiRequestRef)).toEqual([expect.stringMatching(/^request-context@/)]);
});

test('TR-012 should collect two traces', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44423' }
}, async ({ context, page, server, mode, toImplInWorkerScope }, testInfo) => {
  const frame = mode === 'default' ? toImplInWorkerScope(page).mainFrame() : undefined;
  const lifecycleListeners = frame?.listeners('addlifecycle');
  await context.tracing.start({ screenshots: true, snapshots: true });
  if (frame)
    expect(frame.listenerCount('addlifecycle')).toBe(lifecycleListeners.length + 1);
  await page.goto(server.EMPTY_PAGE);
  await page.setContent('<button>Click</button>');
  await page.click('"Click"');
  await context.tracing.stop({ path: testInfo.outputPath('trace1.zip') });
  if (frame)
    expect(frame.listeners('addlifecycle')).toEqual(lifecycleListeners);

  await context.tracing.start({ screenshots: true, snapshots: true });
  if (frame)
    expect(frame.listenerCount('addlifecycle')).toBe(lifecycleListeners.length + 1);
  await page.dblclick('"Click"');
  await page.close();
  await context.tracing.stop({ path: testInfo.outputPath('trace2.zip') });

  {
    const { events, actions } = await parseTraceRaw(testInfo.outputPath('trace1.zip'));
    expect(events[0].type).toBe('context-options');
    expect(actions).toEqual([
      `Navigate ${server.HOST}/empty.html`,
      'Set content',
      `Click locator('text="Click"')`,
    ]);
  }

  {
    const { events, actions } = await parseTraceRaw(testInfo.outputPath('trace2.zip'));
    expect(events[0].type).toBe('context-options');
    expect(actions).toEqual([
      `Double click locator('text="Click"')`,
      'Close page',
    ]);
  }
});

test('TR-013 should respect tracesDir and name', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44086' }
}, async ({ browserType, server, mode }, testInfo) => {
  const tracesDir = testInfo.outputPath('traces');
  // A relative path resolves against the current directory.
  const browser = await browserType.launch({ tracesDir: path.relative(process.cwd(), tracesDir) });
  const context = await browser.newContext();
  const page = await context.newPage();

  await context.tracing.start({ name: 'name1', snapshots: true });
  await page.goto(server.PREFIX + '/one-style.html');
  await context.tracing.stopChunk({ path: testInfo.outputPath('trace1.zip') });
  expect(fs.existsSync(path.join(tracesDir, 'name1.trace'))).toBe(true);
  expect(fs.existsSync(path.join(tracesDir, 'name1.network'))).toBe(true);

  await context.tracing.startChunk({ name: 'name2' });
  await page.goto(server.PREFIX + '/har.html');
  await context.tracing.stop({ path: testInfo.outputPath('trace2.zip') });
  expect(fs.existsSync(path.join(tracesDir, 'name2.trace'))).toBe(true);
  expect(fs.existsSync(path.join(tracesDir, 'name2.network'))).toBe(true);

  await context.tracing.start({ name: 'discarded', screenshots: true, snapshots: { dom: true, screen: true, aria: true } });
  await page.goto(server.PREFIX + '/har.html');
  // A stylesheet changed through CSSOM is saved as a snapshot resource.
  await page.evaluate(() => document.styleSheets[0].insertRule('.discarded-rule { color: red }'));
  await page.click('body');
  const snapshotResources = () => fs.readdirSync(path.join(tracesDir, 'resources')).filter(file => fs.readFileSync(path.join(tracesDir, 'resources', file), 'utf8').includes('.discarded-rule'));
  for (const dir of ['screencast', 'screenshots', 'aria'])
    await expect.poll(() => fs.readdirSync(path.join(tracesDir, dir)).length).toBeGreaterThan(0);
  await expect.poll(snapshotResources).toHaveLength(1);
  const networkResources = fs.readdirSync(path.join(tracesDir, 'resources')).filter(file => !snapshotResources().includes(file));
  await context.tracing.stopChunk();
  // Discarded files are removed in the background.
  await expect.poll(() => fs.existsSync(path.join(tracesDir, 'discarded.trace'))).toBe(false);
  for (const dir of ['screencast', 'screenshots', 'aria'])
    await expect.poll(() => fs.readdirSync(path.join(tracesDir, dir))).toEqual([]);
  await expect.poll(() => fs.readdirSync(path.join(tracesDir, 'resources'))).toEqual(networkResources);
  expect(fs.existsSync(path.join(tracesDir, 'discarded.network'))).toBe(true);
  await context.tracing.stop();

  await browser.close();

  function resourceNames(resources: Map<string, Buffer>) {
    return [...resources.keys()].map(file => {
      return file.replace(/^resources\/.*\.(html|css)$/, 'resources/XXX.$1');
    }).sort();
  }

  {
    const { resources, actions } = await parseTraceRaw(testInfo.outputPath('trace1.zip'));
    expect(actions).toEqual([`Navigate ${server.HOST}/one-style.html`]);
    expect(resourceNames(resources)).toEqual([
      'resources/XXX.css',
      'resources/XXX.html',
      'trace.network',
      'trace.stacks',
      'trace.trace',
    ]);
  }

  {
    const { resources, actions } = await parseTraceRaw(testInfo.outputPath('trace2.zip'));
    expect(actions).toEqual([`Navigate ${server.HOST}/har.html`]);
    expect(resourceNames(resources)).toEqual([
      'resources/XXX.css',
      'resources/XXX.html',
      'resources/XXX.html',
      'trace.network',
      'trace.stacks',
      'trace.trace',
    ]);
  }
});

test('TR-014 should not include trace resources from the previous chunks', async ({ context, page, server, browserName, mode }, testInfo) => {
  await context.tracing.start({ screenshots: true, snapshots: true, sources: true });

  await context.tracing.startChunk();
  await page.goto(server.EMPTY_PAGE);
  await page.setContent(`
    <style>
      @keyframes move {
        from { marign-left: 0; }
        to   { margin-left: 1000px; }
      }
      button {
        animation: 20s linear move;
        animation-iteration-count: infinite;
      }
    </style>
    <button>Click</button>
  `);
  await page.click('"Click"', { force: true });
  // Give it enough time for both screenshots to get into the trace.
  await new Promise(f => setTimeout(f, 3000));
  await context.tracing.stopChunk({ path: testInfo.outputPath('trace1.zip') });

  await context.tracing.startChunk();
  await context.tracing.stopChunk({ path: testInfo.outputPath('trace2.zip') });

  let jpegs: string[] = [];
  {
    const { resources } = await parseTraceRaw(testInfo.outputPath('trace1.zip'));
    const names = Array.from(resources.keys());
    expect(names.filter(n => n.endsWith('.html')).length).toBe(1);
    jpegs = names.filter(n => n.endsWith('.jpeg'));
    // 1 source file for the test.
    expect(names.filter(n => n.startsWith('src/')).length).toBe(1);
  }

  {
    const { resources } = await parseTraceRaw(testInfo.outputPath('trace2.zip'));
    const names = Array.from(resources.keys());
    // 1 network resource should be preserved.
    expect(names.filter(n => n.endsWith('.html')).length).toBe(1);
    // screenshots from the previous chunk should not be preserved.
    expect(names.filter(n => jpegs.includes(n)).length).toBe(0);
    // 0 source files for the second test.
    expect(names.filter(n => n.startsWith('src/')).length).toBe(0);
  }
});

test('TR-015 should overwrite existing file', async ({ context, page, server }, testInfo) => {
  await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
  await page.goto(server.EMPTY_PAGE);
  await page.setContent('<button>Click</button>');
  await page.click('"Click"');
  const tracePath = testInfo.outputPath('trace1.zip');
  await context.tracing.stop({ path: tracePath });
  {
    const { resources } = await parseTraceRaw(tracePath);
    const names = Array.from(resources.keys());
    expect(names.filter(n => n.endsWith('.html')).length).toBe(1);
  }

  await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
  // A relative path resolves against the current directory.
  await context.tracing.stop({ path: path.relative(process.cwd(), tracePath) });

  {
    const { resources } = await parseTraceRaw(tracePath);
    const names = Array.from(resources.keys());
    expect(names.filter(n => n.endsWith('.html')).length).toBe(0);
  }
});

test('TR-016 should collect sources', async ({ context, page, server }, testInfo) => {
  await context.tracing.start({ sources: true });
  await page.goto(server.EMPTY_PAGE);
  await page.setContent('<button>Click</button>');
  await page.click('"Click"');
  await context.tracing.stop({ path: testInfo.outputPath('trace1.zip') });

  const { resources } = await parseTraceRaw(testInfo.outputPath('trace1.zip'));
  const sourceNames = Array.from(resources.keys()).filter(k => k.startsWith('src/'));
  expect(sourceNames.length).toBe(1);
  expect(sourceNames[0]).toMatch(/^src\/[0-9a-f]{40}\.ts$/);
  const sourceFile = resources.get(sourceNames[0]);
  const thisFile = await fs.promises.readFile(__filename);
  expect(sourceFile).toEqual(thisFile);
});

test('TR-017 should record network failures', async ({ context, page, server }, testInfo) => {
  await context.tracing.start({ snapshots: true });
  await page.route('**/*', route => route.abort('connectionaborted'));
  await page.goto(server.EMPTY_PAGE).catch(e => {});
  await context.tracing.stop({ path: testInfo.outputPath('trace1.zip') });

  const { events } = await parseTraceRaw(testInfo.outputPath('trace1.zip'));
  const requestEvent = events.find(e => e.type === 'resource-snapshot' && !!e.snapshot.response._failureText);
  expect(requestEvent).toBeTruthy();
  expect(requestEvent.snapshot._monotonicTime).toBeGreaterThan(0);
  expect(requestEvent.snapshot.time).toBeGreaterThanOrEqual(0);
});

test('TR-018 should recover tracing after a failed stop', async ({ context, page, server }, testInfo) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42423' });
  await context.tracing.start();
  // Saving fails: a parent of the destination is a file, not a directory.
  const blocker = testInfo.outputPath('blocker');
  await fs.promises.writeFile(blocker, '');
  await expect(context.tracing.stop({ path: path.join(blocker, 'trace1.zip') })).rejects.toThrow(/ENOTDIR|ENOENT|EEXIST/);

  // The failed stop must not wedge tracing for the rest of the context lifetime.
  await context.tracing.start();
  await page.goto(server.PREFIX + '/input/button.html');
  await page.click('button');
  await context.tracing.stop({ path: testInfo.outputPath('trace2.zip') });

  const { events, actions } = await parseTraceRaw(testInfo.outputPath('trace2.zip'));
  expect(events[0].type).toBe('context-options');
  expect(actions).toContain(`Click locator('button')`);
});

test('TR-019 should release the stack session when saving the trace fails', async ({ browserType }, testInfo) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42423' });
  // Override the test runner's tracesDir, so that the stack session owns a temporary directory.
  const browser = await browserType.launch({ tracesDir: undefined });
  try {
    const context = await browser.newContext();
    await context.tracing.start();
    const stacksDir = path.dirname((context.tracing as any)._stacksId);
    expect(fs.existsSync(stacksDir)).toBe(true);

    const blocker = testInfo.outputPath('blocker');
    await fs.promises.writeFile(blocker, '');
    await expect(context.tracing.stop({ path: path.join(blocker, 'trace.zip') })).rejects.toThrow(/ENOTDIR|ENOENT|EEXIST/);
    expect(fs.existsSync(stacksDir)).toBe(false);
  } finally {
    await browser.close();
  }
});

test('TR-020 should not crash when browser closes mid-trace', async ({ browserType, server }, testInfo) => {
  const browser = await browserType.launch();
  const page = await browser.newPage();
  await page.context().tracing.start({ snapshots: true, screenshots: true });
  await page.goto(server.EMPTY_PAGE);
  await browser.close();
  await new Promise(f => setTimeout(f, 1000));  // Give it some time to throw errors
});

test('TR-021 should survive browser.close with auto-created traces dir', async ({ browserType }, testInfo) => {
  const oldTracesDir = (browserType as any)._playwright._defaultTracesDir;
  (browserType as any)._playwright._defaultTracesDir = undefined;
  const browser = await browserType.launch();
  const page = await browser.newPage();
  await page.context().tracing.start();

  const done = { value: false };
  async function go() {
    while (!done.value) {
      // Produce a lot of operations to make sure tracing operations are enqueued.
      for (let i = 0; i < 100; i++)
        page.evaluate('1 + 1').catch(() => {});
      await new Promise(f => setTimeout(f, 250));
    }
  }

  void go();
  await new Promise(f => setTimeout(f, 1000));

  // Close the browser and give it some time to fail.
  await Promise.all([
    browser.close(),
    new Promise(f => setTimeout(f, 500)),
  ]);

  done.value = true;
  (browserType as any)._playwright._defaultTracesDir = oldTracesDir;
});

test('TR-022 should not stall on dialogs', async ({ page, context, server }) => {
  await context.tracing.start({ screenshots: true, snapshots: true });
  await page.goto(server.EMPTY_PAGE);

  page.on('dialog', async dialog => {
    await dialog.accept();
  });

  await page.evaluate(() => {
    confirm('are you sure');
  });
  await context.tracing.stop();
});


for (const params of [
  {
    id: 'fit',
    width: 500,
    height: 500,
  },
  {
    id: 'crop',
    width: 400, // Less than 450 to test firefox
    height: 800,
  },
  {
    id: 'scale',
    width: 1024,
    height: 768,
  }
]) {
  browserTest(`TR-023 should produce screencast frames ${params.id}`, async ({ video, contextFactory, browserName, platform, headless, isHeadlessShell }, testInfo) => {
    browserTest.skip(video === 'on', 'Same screencast resolution conflicts');
    browserTest.fixme(browserName === 'chromium' && !isHeadlessShell, 'Chromium (but not headless-shell) screencast has a min width issue');
    browserTest.fixme(params.id === 'fit' && browserName === 'chromium' && platform === 'darwin', 'High DPI maxes image at 600x600');
    browserTest.fixme(params.id === 'fit' && browserName === 'webkit' && platform === 'linux', 'Image size is flaky');
    browserTest.fixme(browserName === 'firefox' && !headless, 'Image size is different');
    browserTest.slow();

    const scale = Math.min(800 / params.width, 800 / params.height, 1);
    const previewWidth = params.width * scale;
    const previewHeight = params.height * scale;

    const context = await contextFactory({ viewport: { width: params.width, height: params.height } });
    await context.tracing.start({ screenshots: true, snapshots: true });
    const page = await context.newPage();
    // Make sure we have a chance to paint.
    for (let i = 0; i < 100; ++i) {
      const percentage = (i + 1) + '%';
      await page.setContent(`<body style="box-sizing: border-box; width: 100%; height: 100%; margin:0; background: linear-gradient(to bottom, red ${percentage}, transparent ${percentage}); border: 50px solid blue"></body>`);
      await rafraf(page);
    }
    for (let i = 0; i < 10; ++i)
      await rafraf(page);
    await context.tracing.stop({ path: testInfo.outputPath('trace.zip') });

    const { events, resources } = await parseTraceRaw(testInfo.outputPath('trace.zip'));
    const frames = events.filter(e => e.type === 'screencast-frame');

    // Check all frame sizes.
    for (const frame of frames) {
      expect.soft(frame.width).toBe(params.width);
      expect.soft(frame.height).toBe(params.height);
      const buffer = resources.get(frame.file);
      const image = jpegjs.decode(buffer);
      expect.soft(image.width).toBe(previewWidth);
      expect.soft(image.height).toBe(previewHeight);
    }

    const frame = frames[frames.length - 1]; // pick last frame.
    const buffer = resources.get(frame.file);
    const image = jpegjs.decode(buffer);
    expect(image.data.byteLength).toBe(previewWidth * previewHeight * 4);
    expectRed(image.data, previewWidth * previewHeight * 4 / 2 + previewWidth * 4 / 2); // center is red
    expectBlue(image.data, previewWidth * 5 * 4 + previewWidth * 4 / 2); // top
    expectBlue(image.data, previewWidth * (previewHeight - 5) * 4 + previewWidth * 4 / 2); // bottom
    expectBlue(image.data, previewWidth * previewHeight * 4 / 2 + 5 * 4); // left
    expectBlue(image.data, previewWidth * previewHeight * 4 / 2 + (previewWidth - 5) * 4); // right
  });
}

test('TR-024 should include interrupted actions', async ({ context, page, server }, testInfo) => {
  await context.tracing.start({ screenshots: true, snapshots: true });
  await page.goto(server.EMPTY_PAGE);
  await page.setContent('<button>Click</button>');
  page.click('"ClickNoButton"').catch(() =>  {});
  await context.tracing.stop({ path: testInfo.outputPath('trace.zip') });
  await context.close();

  const { actions } = await parseTraceRaw(testInfo.outputPath('trace.zip'));
  expect(actions).toContain(`Click locator('text="ClickNoButton"')`);
});

test('TR-025 should throw when starting with different options', async ({ context }) => {
  await context.tracing.start({ screenshots: true, snapshots: true });
  const error = await context.tracing.start({ screenshots: false, snapshots: false }).catch(e => e);
  expect(error.message).toContain('Tracing has been already started');
});

test('TR-026 should throw when stopping without start', async ({ context }, testInfo) => {
  const error = await context.tracing.stop({ path: testInfo.outputPath('trace.zip') }).catch(e => e);
  expect(error.message).toContain('Must start tracing before stopping');
});

test('TR-027 should not throw when stopping without start but not exporting', async ({ context }, testInfo) => {
  await context.tracing.stop();
});

test('TR-028 start should return a disposable that discards the trace', async ({ context, page, server }, testInfo) => {
  const disposable = await context.tracing.start();
  await page.goto(server.EMPTY_PAGE);
  await disposable.dispose();
  const error = await context.tracing.stop({ path: testInfo.outputPath('trace.zip') }).catch(e => e);
  expect(error.message).toContain('Must start tracing before stopping');
});

test('TR-029 startChunk should return a disposable that discards the chunk', async ({ context, page, server }, testInfo) => {
  await context.tracing.start();
  const disposable = await context.tracing.startChunk();
  await page.goto(server.EMPTY_PAGE);
  await disposable.dispose();
  const error = await context.tracing.stopChunk({ path: testInfo.outputPath('trace.zip') }).catch(e => e);
  expect(error.message).toContain('Must start tracing before stopping');
});

test('TR-030 should work with multiple chunks', async ({ context, page, server }, testInfo) => {
  await context.tracing.start({ screenshots: true, snapshots: true });
  await page.goto(server.PREFIX + '/frames/frame.html');

  await context.tracing.startChunk();
  await page.setContent('<button>Click</button>');
  await page.click('"Click"');
  page.click('"ClickNoButton"', { timeout: 0 }).catch(() =>  {});
  await page.evaluate(() => {});
  await context.tracing.stopChunk({ path: testInfo.outputPath('trace.zip') });

  await context.tracing.startChunk();
  await page.hover('"Click"');
  await context.tracing.stopChunk({ path: testInfo.outputPath('trace2.zip') });

  await context.tracing.startChunk();
  await page.click('"Click"');
  await context.tracing.stopChunk();  // Should stop without a path.

  const trace1 = await parseTraceRaw(testInfo.outputPath('trace.zip'));
  expect(trace1.events[0].type).toBe('context-options');
  expect(trace1.actions).toEqual([
    'Set content',
    `Click locator('text="Click"')`,
    `Click locator('text="ClickNoButton"')`,
    'Evaluate',
  ]);
  expect(trace1.events.some(e => e.type === 'frame-snapshot')).toBeTruthy();
  expect(trace1.events.some(e => e.type === 'resource-snapshot' && e.snapshot.request.url.endsWith('style.css'))).toBeTruthy();

  const trace2 = await parseTraceRaw(testInfo.outputPath('trace2.zip'));
  expect(trace2.events[0].type).toBe('context-options');
  expect(trace2.actions).toEqual([
    `Hover locator('text="Click"')`,
  ]);
  expect(trace2.events.some(e => e.type === 'frame-snapshot')).toBeTruthy();
  expect(trace2.events.some(e => e.type === 'resource-snapshot' && e.snapshot.request.url.endsWith('style.css'))).toBeTruthy();
});

test('TR-031 should export trace concurrently to second navigation', async ({ context, page, server }, testInfo) => {
  for (let timeout = 0; timeout < 200; timeout += 20) {
    await context.tracing.start({ screenshots: true, snapshots: true });
    await page.goto(server.PREFIX + '/grid.html');

    // Navigate to the same page to produce the same trace resources
    // that might be concurrently exported.
    const promise = page.goto(server.PREFIX + '/grid.html');
    await page.waitForTimeout(timeout);
    await Promise.all([
      promise,
      context.tracing.stop({ path: testInfo.outputPath('trace.zip') }),
    ]);
  }
});

test('TR-032 should not hang for clicks that open dialogs', async ({ context, page }) => {
  await context.tracing.start({ screenshots: true, snapshots: true });
  const dialogPromise = page.waitForEvent('dialog');
  await page.setContent(`<div onclick='window.alert(123)'>Click me</div>`);
  await page.click('div', { timeout: 3500 }).catch(() => {});
  const dialog = await dialogPromise;
  await dialog.dismiss();
  await context.tracing.stop();
});

test('TR-033 should ignore iframes in head', async ({ context, page, server }, testInfo) => {
  await page.goto(server.PREFIX + '/input/button.html');
  await page.evaluate(() => {
    document.head.appendChild(document.createElement('iframe'));
    // Add iframe in a shadow tree.
    const div = document.createElement('div');
    document.head.appendChild(div);
    const shadow = div.attachShadow({ mode: 'open' });
    shadow.appendChild(document.createElement('iframe'));
  });

  await context.tracing.start({ screenshots: true, snapshots: true });
  await page.click('button');
  await context.tracing.stopChunk({ path: testInfo.outputPath('trace.zip') });

  const trace = await parseTraceRaw(testInfo.outputPath('trace.zip'));
  expect(trace.actions).toEqual([`Click locator('button')`]);
  expect(trace.events.find(e => e.type === 'frame-snapshot')).toBeTruthy();
  expect(trace.events.find(e => e.type === 'frame-snapshot' && JSON.stringify(e.snapshot.html).includes('IFRAME'))).toBeFalsy();
});

test('TR-034 should hide internal stack frames', async ({ context, page }, testInfo) => {
  await context.tracing.start({ screenshots: true, snapshots: true });
  let evalPromise;
  page.on('dialog', dialog => {
    evalPromise = page.evaluate('2+2');
    void dialog.dismiss();
  });
  await page.setContent(`<div onclick='window.alert(123)'>Click me</div>`);
  await page.click('div');
  await evalPromise;
  const tracePath = testInfo.outputPath('trace.zip');
  await context.tracing.stop({ path: tracePath });

  const trace = await parseTraceRaw(tracePath);
  const actions = trace.actionObjects.filter(a => a.class !== 'Tracing');
  expect(actions).toHaveLength(4);
  for (const action of actions)
    expect(relativeStack(action, trace.stacks)).toEqual(['tracing.spec.ts']);
});

test('TR-035 should hide internal stack frames in expect', async ({ context, page }, testInfo) => {
  await context.tracing.start({ screenshots: true, snapshots: true });
  let expectPromise;
  page.on('dialog', dialog => {
    expectPromise = expect(page).toHaveTitle('Hello');
    void dialog.dismiss();
  });
  await page.setContent(`<title>Hello</title><div onclick='window.alert(123)'>Click me</div>`);
  await page.click('div');
  await expect(page.locator('div')).toBeVisible();
  await expectPromise;
  const tracePath = testInfo.outputPath('trace.zip');
  await context.tracing.stop({ path: tracePath });

  const trace = await parseTraceRaw(tracePath);
  const actions = trace.actionObjects.filter(a => a.class !== 'Tracing');
  expect(actions).toHaveLength(5);
  for (const action of actions)
    expect(relativeStack(action, trace.stacks)).toEqual(['tracing.spec.ts']);
});

test('TR-036 should record global request trace', async ({ request, context, server }, testInfo) => {
  await request.tracing.start({ snapshots: true });
  const url = server.PREFIX + '/simple.json';
  await request.get(url);
  const tracePath = testInfo.outputPath('trace.zip');
  await request.tracing.stop({ path: tracePath });

  const trace = await parseTraceRaw(tracePath);
  const actions = trace.events.filter(e => e.type === 'resource-snapshot');
  expect(actions).toHaveLength(1);
  expect(actions[0].snapshot.request).toEqual(expect.objectContaining({
    method: 'GET',
    url
  }));
  expect(actions[0].snapshot.response).toEqual(expect.objectContaining({
    status: 200,
    statusText: 'OK',
    headers: expect.arrayContaining([
      expect.objectContaining({
        'name': 'Content-Length',
        'value': '15'
      })
    ])
  }));
});

test('TR-037 should store global request traces separately', async ({ request, server, playwright, browserName, mode }, testInfo) => {
  const request2 = await playwright.request.newContext();
  await Promise.all([
    request.tracing.start({ snapshots: true }),
    request2.tracing.start({ snapshots: true })
  ]);
  const url = server.PREFIX + '/simple.json';
  await Promise.all([
    request.get(url),
    request2.post(url)
  ]);
  const tracePath = testInfo.outputPath('trace.zip');
  const trace2Path = testInfo.outputPath('trace2.zip');
  await Promise.all([
    request.tracing.stop({ path: tracePath }),
    request2.tracing.stop({ path: trace2Path })
  ]);
  {
    const trace = await parseTraceRaw(tracePath);
    const actions = trace.events.filter(e => e.type === 'resource-snapshot');
    expect(actions).toHaveLength(1);
    expect(actions[0].snapshot.request).toEqual(expect.objectContaining({
      method: 'GET',
      url
    }));
  }
  {
    const trace = await parseTraceRaw(trace2Path);
    const actions = trace.events.filter(e => e.type === 'resource-snapshot');
    expect(actions).toHaveLength(1);
    expect(actions[0].snapshot.request).toEqual(expect.objectContaining({
      method: 'POST',
      url
    }));
  }
});

test('TR-038 should store postData for global request', async ({ request, server }, testInfo) => {
  testInfo.annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/15031' });
  await request.tracing.start({ snapshots: true });
  const url = server.PREFIX + '/simple.json';
  await request.post(url, {
    data: 'test'
  });
  const tracePath = testInfo.outputPath('trace.zip');
  await request.tracing.stop({ path: tracePath });

  const trace = await parseTraceRaw(tracePath);
  const actions = trace.events.filter(e => e.type === 'resource-snapshot');
  expect(actions).toHaveLength(1);
  const req = actions[0].snapshot.request;
  expect(req.postData?._file).toBeTruthy();
  expect(req).toEqual(expect.objectContaining({
    method: 'POST',
    url
  }));
});

test('TR-039 should not flush console events', async ({ context, page, mode }, testInfo) => {
  const testId = test.info().testId;
  await context.tracing.start({ name: testId });
  const promise = new Promise<void>(f => {
    let counter = 0;
    page.on('console', () => {
      if (++counter === 100)
        f();
    });
  });

  await page.evaluate(() => {
    window.builtins.setTimeout(() => {
      for (let i = 0; i < 100; ++i)
        console.log('hello ' + i);
    }, 10);
    return 31415926;
  });

  await promise;

  const dir = path.join(testInfo.project.outputDir, artifactsFolderName(testInfo.workerIndex), 'traces');

  let content: string;
  await expect(async () => {
    const traceName = fs.readdirSync(dir).find(name => name.endsWith(testId + '.trace'));
    content = await fs.promises.readFile(path.join(dir, traceName), 'utf8');
    expect(content).toContain('31415926');
  }).toPass();
  expect(content).not.toContain('hello 0');

  await page.evaluate(() => 42);

  await expect(async () => {
    const traceName = fs.readdirSync(dir).find(name => name.endsWith(testId + '.trace'));
    const content = await fs.promises.readFile(path.join(dir, traceName), 'utf8');
    expect(content).toContain('hello 0');
    expect(content).toContain('hello 99');
  }).toPass();
});

test('TR-040 should flush console events on tracing stop', async ({ context, page }, testInfo) => {
  await context.tracing.start();
  const promise = new Promise<void>(f => {
    let counter = 0;
    page.on('console', () => {
      if (++counter === 100)
        f();
    });
  });
  await page.evaluate(() => {
    window.builtins.setTimeout(() => {
      for (let i = 0; i < 100; ++i)
        console.log('hello ' + i);
    });
  });
  await promise;
  const tracePath = testInfo.outputPath('trace.zip');
  await context.tracing.stop({ path: tracePath });
  const trace = await parseTraceRaw(tracePath);
  const events = trace.events.filter(e => e.type === 'console');
  expect(events).toHaveLength(100);
});

test('TR-041 should not emit after w/o before', async ({ browserType, mode }, testInfo) => {
  const tracesDir = testInfo.outputPath('traces');
  const browser = await browserType.launch({ tracesDir });
  const context = await browser.newContext();
  const page = await context.newPage();

  await context.tracing.start({ name: 'name1', snapshots: true });
  // The wait spans the chunks: its "before" is in the first chunk, and its "after" must not get into the second one.
  const consolePromise = page.waitForEvent('console');
  await page.evaluate(() => 1);
  await context.tracing.stopChunk({ path: testInfo.outputPath('trace1.zip') });
  expect(fs.existsSync(path.join(tracesDir, 'name1.trace'))).toBe(true);

  await context.tracing.startChunk({ name: 'name2' });
  await page.evaluate(() => console.log('started'));
  await consolePromise;
  await context.tracing.stop({ path: testInfo.outputPath('trace2.zip') });
  expect(fs.existsSync(path.join(tracesDir, 'name2.trace'))).toBe(true);

  await browser.close();
  let minCallId = 100000;
  const sanitize = (e: any) => {
    if (e.type === 'after' || e.type === 'before') {
      minCallId = Math.min(minCallId, +e.callId.split('@')[1]);
      return {
        type: e.type,
        callId: +e.callId.split('@')[1] - minCallId,
        title: e.title,
      };
    }
  };

  let call1: number;
  {
    const { events } = await parseTraceRaw(testInfo.outputPath('trace1.zip'));
    const sanitized = events.map(sanitize).filter(Boolean);
    expect(sanitized).toEqual([
      {
        type: 'before',
        callId: expect.any(Number),
        title: 'Wait for event "console"',
      },
      {
        type: 'before',
        callId: expect.any(Number),
      },
      {
        type: 'after',
        callId: expect.any(Number),
      },
    ]);
    expect(sanitized[1].callId).toBeGreaterThan(sanitized[0].callId);
    expect(sanitized[1].callId).toBe(sanitized[2].callId);
    call1 = sanitized[1].callId;
  }

  let call2before: number;
  let call2after: number;
  {
    const { events } = await parseTraceRaw(testInfo.outputPath('trace2.zip'));
    const sanitized = events.map(sanitize).filter(Boolean);
    expect(sanitized).toEqual([
      {
        type: 'before',
        callId: expect.any(Number),
      },
      {
        type: 'after',
        callId: expect.any(Number),
      }
    ]);
    call2before = sanitized[0].callId;
    call2after = sanitized[1].callId;
  }
  expect(call2before).toBeGreaterThan(call1);
  expect(call2after).toBe(call2before);
});

test('TR-042 should save trace while a WebSocket keeps streaming frames', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41351' }
}, async ({ context, page, server }, testInfo) => {
  let streaming = true;
  server.onceWebSocketConnection(ws => {
    const timer = setInterval(() => {
      if (streaming && ws.readyState === ws.OPEN)
        ws.send('x'.repeat(16 * 1024), () => {});
    }, 1);
    const stop = () => clearInterval(timer);
    ws.on('close', stop);
    ws.on('error', stop);
  });

  await context.tracing.start({ snapshots: true });

  await context.tracing.startChunk();
  await page.goto(server.EMPTY_PAGE);
  await page.evaluate(url => {
    (window as any).ws = new WebSocket(url);
    return new Promise<void>(resolve => (window as any).ws.addEventListener('open', () => resolve()));
  }, `ws://${server.HOST}/ws`);
  await page.waitForTimeout(100);
  const tracePath1 = testInfo.outputPath('trace1.zip');
  await context.tracing.stopChunk({ path: tracePath1 });

  streaming = false;
  await context.tracing.startChunk();
  await page.waitForTimeout(100);
  const tracePath2 = testInfo.outputPath('trace2.zip');
  await context.tracing.stopChunk({ path: tracePath2 });

  await page.evaluate(() => new Promise<void>(resolve => {
    const ws = (window as any).ws as WebSocket;
    if (ws.readyState === WebSocket.CLOSED) {
      resolve();
      return;
    }
    ws.addEventListener('close', () => resolve(), { once: true });
    ws.close();
  }));

  const webSocketLines = await Promise.all([tracePath1, tracePath2].map(async path => {
    const { resources } = await parseTraceRaw(path);
    const websocketResource = Array.from(resources).find(([name, buffer]) => name.endsWith('.jsonl'))!;
    const lines = websocketResource[1].toString().split('\n').filter(Boolean);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines)
      expect(() => JSON.parse(line)).not.toThrow();
    return { path, lines };
  }));
  expect(webSocketLines[0].path).not.toEqual(webSocketLines[1].path);
  expect(webSocketLines[1].lines).toEqual(webSocketLines[1].lines);
});

test('TR-050 discarding a trace preserves shared snapshot resources needed by another context', async ({ browserType, server }, testInfo) => {
  const tracesDir = testInfo.outputPath('shared-traces');
  const browser = await browserType.launch({ tracesDir });
  try {
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();

    for (const context of [contextA, contextB]) {
      await context.tracing.start({ snapshots: true, screenshots: true });
      const page = await context.newPage();
      await page.goto(server.PREFIX + '/one-style.html');
      await page.evaluate(() => document.styleSheets[0].insertRule('body { color: blue }'));
      await page.click('body');
    }

    const resourcesDir = path.join(tracesDir, 'resources');
    const sharedResource = () => fs.readdirSync(resourcesDir).filter(file =>
      fs.readFileSync(path.join(resourcesDir, file), 'utf8').includes('color: blue'));
    await expect.poll(sharedResource).toHaveLength(1);

    // Discard context A's trace while context B still needs the shared stylesheet resource.
    await contextA.tracing.stop();

    const tracePathB = testInfo.outputPath('traceB.zip');
    await contextB.tracing.stop({ path: tracePathB });
    const { resources } = await parseTraceRaw(tracePathB);
    expect([...resources.values()].some(buf => buf.toString('utf8').includes('color: blue'))).toBe(true);
  } finally {
    await browser.close();
  }
});

test('TR-051 restarting tracing rewrites shared snapshot resources deleted by another context', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44999' },
}, async ({ browserType, server }, testInfo) => {
  const tracesDir = testInfo.outputPath('shared-traces');
  const browser = await browserType.launch({ tracesDir });
  try {
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();

    for (const context of [contextA, contextB]) {
      await context.tracing.start({ snapshots: true, screenshots: true });
      const page = await context.newPage();
      await page.goto(server.PREFIX + '/one-style.html');
      await page.evaluate(() => document.styleSheets[0].insertRule('body { color: blue }'));
      await page.click('body');
    }

    const resourcesDir = path.join(tracesDir, 'resources');
    const sharedResource = () => fs.readdirSync(resourcesDir).filter(file =>
      fs.readFileSync(path.join(resourcesDir, file), 'utf8').includes('color: blue'));
    await expect.poll(sharedResource).toHaveLength(1);

    // Save context B first, then discard context A. With B stopped, A deletes
    // the shared stylesheet resource from the traces directory.
    const firstTracePath = testInfo.outputPath('first.zip');
    await contextB.tracing.stop({ path: firstTracePath });
    await contextA.tracing.stop();
    await expect.poll(sharedResource).toHaveLength(0);

    // Restart tracing on context B and repeat the same stylesheet change.
    // The resource must be written again, not skipped due to a stale cache.
    await contextB.tracing.start({ snapshots: true, screenshots: true });
    const page = await contextB.newPage();
    await page.goto(server.PREFIX + '/one-style.html');
    await page.evaluate(() => document.styleSheets[0].insertRule('body { color: blue }'));
    await page.click('body');
    const secondTracePath = testInfo.outputPath('second.zip');
    await contextB.tracing.stop({ path: secondTracePath });

    for (const tracePath of [firstTracePath, secondTracePath]) {
      const { resources } = await parseTraceRaw(tracePath);
      expect([...resources.values()].some(buf => buf.toString('utf8').includes('color: blue'))).toBe(true);
    }
  } finally {
    await browser.close();
  }
});

function expectRed(pixels: Buffer, offset: number) {
  const r = pixels.readUInt8(offset);
  const g = pixels.readUInt8(offset + 1);
  const b = pixels.readUInt8(offset + 2);
  const a = pixels.readUInt8(offset + 3);
  expect(r).toBeGreaterThan(200);
  expect(g).toBeLessThan(70);
  expect(b).toBeLessThan(70);
  expect(a).toBe(255);
}

function expectBlue(pixels: Buffer, offset: number) {
  const r = pixels.readUInt8(offset);
  const g = pixels.readUInt8(offset + 1);
  const b = pixels.readUInt8(offset + 2);
  const a = pixels.readUInt8(offset + 3);
  expect(r).toBeLessThan(70);
  expect(g).toBeLessThan(70);
  expect(b).toBeGreaterThan(200);
  expect(a).toBe(255);
}

function relativeStack(action: ActionTraceEvent, stacks: Map<string, StackFrame[]>): string[] {
  const stack = stacks.get(action.callId) || [];
  return stack.map(f => f.file.replace(__dirname + path.sep, ''));
}
