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

// DO NOT TOUCH THIS LINE
// It is used in the tracing.group test.

import type { TraceViewerFixtures } from '../config/traceViewerFixtures';
import { traceViewerFixtures } from '../config/traceViewerFixtures';
import { extractZip } from '../../packages/utils/third_party/extractZip';
import fs from 'fs';
import path from 'path';
import http from 'http';
import { pathToFileURL } from 'url';
import { expect, playwrightTest } from '../config/browserTest';
import type { FrameLocator, Locator } from '@playwright/test';
import { parseTrace, rafraf, roundBox } from '../config/utils';
import type { TestServer } from '../config/testserver';

const test = playwrightTest.extend<TraceViewerFixtures>(traceViewerFixtures);

// NOTE: set PWTEST_DEBUG_TRACE_VIEWER=1 to record/attach traces for these tests.
test.skip(({ trace }) => trace === 'on');
test.skip(process.env.PW_CLOCK === 'frozen');
test.slow();

let traceFile: string;

test.beforeAll(async function recordTrace({ browser, browserName, browserType, server }, workerInfo) {
  const context = await browser.newContext({
    baseURL: 'https://example.com',
  });
  await context.tracing.start({ name: 'test', screenshots: true, snapshots: true, sources: true });
  const page = await context.newPage();
  await page.goto(`data:text/html,<!DOCTYPE html><html><title>Hello</title><body>Hello world</body></html>`);
  await expect(page).toHaveTitle('Hello');
  await expect(page).toHaveURL('data:text/html,<!DOCTYPE html><html><title>Hello</title><body>Hello world</body></html>');
  await page.setContent('<!DOCTYPE html><button>Click</button>');
  await expect(page.locator('button')).toHaveText('Click');
  await expect(page.getByTestId('amazing-btn')).toBeHidden();
  await expect(page.getByTestId(/amazing-btn-regex/)).toBeHidden();
  await page.evaluate(({ a }) => {
    console.log('Info');
    console.warn('Warning');
    console.error('Error');
    return new Promise(f => {
      // Generate exception.
      window.builtins.setTimeout(() => {
        // And then resolve.
        window.builtins.setTimeout(() => f('return ' + a), 0);
        throw new Error('Unhandled exception');
      }, 0);
    });
  }, { a: 'paramA', b: 4 });

  await page.evaluate(() => 1 + 1, null);

  async function doClick() {
    await page.getByText('Click').click();
  }
  await doClick();

  await Promise.all([
    page.waitForNavigation(),
    page.waitForResponse(server.PREFIX + '/frames/frame.html'),
    page.waitForTimeout(200).then(() => page.goto(server.PREFIX + '/frames/frame.html'))
  ]);
  await page.setViewportSize({ width: 390, height: 600 });

  // Go through instrumentation to exercise reentrant stack traces.
  const csi = {
    runBeforeCloseBrowserContext: async () => {
      await page.hover('body');
      await page.close();
      traceFile = path.join(workerInfo.project.outputDir, String(workerInfo.workerIndex), browserName, 'trace.zip');
      await context.tracing.stop({ path: traceFile });
    }
  };
  (browserType as any)._instrumentation.addListener(csi);
  await context.close();
  (browserType as any)._instrumentation.removeListener(csi);
});

test('TV-001 should show empty trace viewer', async ({ showTraceViewer }, testInfo) => {
  const traceViewer = await showTraceViewer(testInfo.outputPath());
  await expect(traceViewer.page).toHaveTitle('Playwright Trace Viewer');
});

test('TV-002 should open two trace viewers', async ({ showTraceViewer }, testInfo) => {
  const port = testInfo.workerIndex + 13321;
  const traceViewer1 = await showTraceViewer(testInfo.outputPath(), { host: 'localhost', port });
  await expect(traceViewer1.page).toHaveTitle('Playwright Trace Viewer');
  const traceViewer2 = await showTraceViewer(testInfo.outputPath(), { host: 'localhost', port });
  await expect(traceViewer2.page).toHaveTitle('Playwright Trace Viewer');
});

test('TV-003 should open trace viewer on specific host', async ({ showTraceViewer }, testInfo) => {
  const dir = testInfo.outputPath('some-dir');
  await fs.promises.mkdir(dir, { recursive: true });
  // Run from a random directory to check that file access works.
  const traceViewer = await showTraceViewer(traceFile, { host: '127.0.0.1', cwd: dir });
  await expect(traceViewer.page).toHaveTitle('Playwright Trace Viewer');
  await expect(traceViewer.page).toHaveURL(/127.0.0.1/);
  await expect(traceViewer.actionTitles).toContainText([
    /Create page/,
    /Close page/,
  ]);
});

test('TV-004 should show tracing.group in the action list with location', async ({ runAndTrace, page, context }) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/36483' });
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/39302' });

  const sourceFile = test.info().outputPath('source.js');
  await fs.promises.writeFile(sourceFile, 'buddy beaver');

  const traceViewer = await test.step('create trace with groups', async () => {
    await page.context().tracing.group('ignored group');
    return await runAndTrace(async () => {
      await context.tracing.group('outer group');
      await page.goto(`data:text/html,<!DOCTYPE html><body><div>Hello world</div></body>`);
      await context.tracing.group('inner group 1 {{ eager_beaver }}', { location: { file: __filename, line: 17, column: 1 } });
      await page.locator('body').click();
      await context.tracing.groupEnd();
      await context.tracing.group('inner group 2');
      await expect(page.getByText('Hello')).toBeVisible();
      await context.tracing.groupEnd();
      await context.tracing.group('inner group 3', { location: { file: sourceFile, line: 1, column: 1 } });
      await expect(page.getByText('Hello')).toBeVisible();
      await context.tracing.groupEnd();
      await context.tracing.groupEnd();
    });
  });

  await fs.promises.rm(sourceFile);

  await expect(traceViewer.actionTitles).toHaveText([
    /outer group/,
    /Navigate/,
    /inner group 1 {{ eager_beaver }}/,
    /inner group 2/,
    /inner group 3/,
    /toBeVisible/,
  ]);

  await traceViewer.selectAction('inner group 1');
  await traceViewer.expandAction('inner group 1');
  await expect(traceViewer.actionTitles).toHaveText([
    /outer group/,
    /Navigate/,
    /inner group 1 {{ eager_beaver }}/,
    /Click.*locator/,
    /inner group 2/,
    /inner group 3/,
  ]);
  await traceViewer.showSourceTab();
  await expect(traceViewer.sourceCodeTab.locator('.source-line-running')).toHaveText(/DO NOT TOUCH THIS LINE/);

  await traceViewer.selectAction('inner group 2');
  await expect(traceViewer.sourceCodeTab.locator('.source-line-running')).toContainText("await context.tracing.group('inner group 2');");

  await traceViewer.selectAction('inner group 3');
  await expect(traceViewer.sourceCodeTab.locator('.source-line-running')).toContainText('buddy beaver');
});

test('TV-005 should open simple trace viewer', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await expect(traceViewer.actionTitles).toHaveText([
    /Create page/,
    /Navigate.*data:/,
    /^Expect "toHaveTitle"[\d]+ms$/,
    /^Expect "toHaveURL"[\d]+ms$/,
    /Set content/,
    /toHaveText.*locator/,
    /toBeHidden.*getByTestId/,
    /toBeHidden.*getByTestId/,
    /Evaluate/,
    /Evaluate/,
    /Click/,
    /Wait for navigation/,
    /Wait for event "response"/,
    /Wait for timeout/,
    /Navigate.*\/frames\/frame.html/,
    /Set viewport size/,
    /Hover/,
    /Close page/,
  ]);
});

test('TV-006 should filter actions by text', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);
  const filterInput = traceViewer.page.getByRole('searchbox', { name: 'Filter actions' });
  await expect(filterInput).toBeVisible();

  await expect(traceViewer.actionTitles.filter({ hasText: 'Close page' })).toBeVisible();
  const fullCount = await traceViewer.actionTitles.count();
  await filterInput.fill('Click');
  await expect(traceViewer.actionTitles.filter({ hasText: 'Click' }).first()).toBeVisible();
  await expect.poll(() => traceViewer.actionTitles.count()).toBeLessThan(fullCount);

  await filterInput.fill('');
  await expect(traceViewer.actionTitles).toHaveCount(fullCount);
});

test('TV-007 should keep selected action in view after Show all', async ({ runAndTrace, page }) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/40808' });
  const traceViewer = await runAndTrace(async () => {
    await page.setContent('<div>hello</div>');
    for (let i = 0; i < 50; i++)
      await page.evaluate(x => x, i);
  });

  const treeItems = traceViewer.actionsTree.getByRole('treeitem');
  const deepAction = treeItems.filter({ hasText: 'Evaluate' }).nth(40);
  await deepAction.scrollIntoViewIfNeeded();
  await deepAction.dblclick();

  const showAll = traceViewer.page.locator('.action-list-show-all');
  await expect(showAll).toBeVisible();
  await showAll.click();
  await expect(showAll).toBeHidden();

  const selected = traceViewer.actionsTree.locator('[role="treeitem"][aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  await expect(selected).toBeInViewport();
});

test('TV-008 should activate Show all with keyboard', async ({ runAndTrace, page }) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42323' });
  const traceViewer = await runAndTrace(async () => {
    await page.setContent('<div>hello</div>');
    await page.evaluate(x => x, 1);
  });

  await traceViewer.actionsTree.getByRole('treeitem').filter({ hasText: 'Evaluate' }).dblclick();

  const showAll = traceViewer.page.getByRole('button', { name: 'Show all' });
  await showAll.focus();
  await expect(showAll).toBeFocused();
  await showAll.press('Enter');
  await expect(showAll).toBeHidden();
});

test('TV-009 should open uncompressed trace directory', async ({ showTraceViewer }) => {
  const traceDir = test.info().outputPath('unzipped-trace');
  await extractZip(traceFile, { dir: traceDir });
  const traceViewer = await showTraceViewer(traceDir);
  await expect(traceViewer.actionTitles).toHaveText([
    /Create page/,
    /Navigate.*data:/,
    /^Expect "toHaveTitle"[\d]+ms$/,
    /^Expect "toHaveURL"[\d]+ms$/,
    /Set content/,
    /toHaveText.*locator/,
    /toBeHidden.*getByTestId/,
    /toBeHidden.*getByTestId/,
    /Evaluate/,
    /Evaluate/,
    /Click/,
    /Wait for navigation/,
    /Wait for event "response"/,
    /Wait for timeout/,
    /Navigate.*\/frames\/frame.html/,
    /Set viewport size/,
    /Hover/,
    /Close page/,
  ]);
});

test('TV-010 should show action context on locators and other common actions', async ({
  runAndTrace,
  page,
}) => {
  const traceViewer = await runAndTrace(async () => {
    await page.setContent('<input type="text" />');
    await page.locator('input').click({ button: 'right' });
    await page.getByRole('textbox').click();
    await expect(page.locator('input')).toHaveText('');
    await page.locator('input').press('Enter');
    await page.keyboard.type(
        'Hello world this is a very long string what happens when it overflows?',
    );
    await page.keyboard.press('Control+c');
    await page.keyboard.down('Shift');
    await page.keyboard.insertText('Hello world');
    await page.keyboard.up('Shift');
    await page.mouse.move(0, 0);
    await page.mouse.down();
    await page.mouse.move(100, 200);
    await page.mouse.wheel(5, 7);
    await page.mouse.up();
    await page.clock.fastForward(1000);
    await page.clock.fastForward('30:00');
    await page.clock.pauseAt(new Date('2020-02-02T00:00:00Z'));
    await page.clock.runFor(10);
    await page.clock.setFixedTime(new Date('2020-02-02T00:00:00Z'));
    await page.clock.setSystemTime(new Date('2020-02-02T00:00:00Z'));
  });

  await expect(traceViewer.actionTitles).toHaveText([
    /Set content/,
    /Click.*locator\('input'\)/,
    /Click.*getByRole\('textbox'\)/,
    /toHaveText.*locator\('input'\)/,
    /Press "Enter".*locator\('input'\)/,
    /Type "Hello world.*/,
    /Press "Control\+c"/,
    /Key down "Shift"/,
    /Insert "Hello world"/,
    /Key up "Shift"/,
    /Mouse move/,
    /Mouse down/,
    /Mouse move/,
    /Mouse wheel/,
    /Mouse up/,
    /Fast forward clock "1000"/,
    /Fast forward clock "30:00"/,
    /Pause clock ".*:00.*"/,
    /Run clock/,
    /Set fixed time ".*:00.*"/,
    /Set system time ".*:00.*"/,
  ]);
});

test('TV-011 should complain about newer version of trace in old viewer', async ({ showTraceViewer, asset }, testInfo) => {
  const traceViewer = await showTraceViewer(asset('trace-from-the-future.zip'));
  await expect(traceViewer.page.getByText('The trace was created by a newer version of Playwright and is not supported by this version of the viewer.')).toBeVisible();
});

test('TV-012 should properly synchronize local and remote time', async ({ showTraceViewer, asset }, testInfo) => {
  const traceViewer = await showTraceViewer(asset('trace-remote-time-diff.zip'));
  // The total duration should be sub 10s, rather than 16h.
  await expect.poll(async () =>
    parseInt(await traceViewer.page.locator('.timeline-time').last().innerText(), 10)
  ).toBeLessThan(10);
});

test('TV-013 should contain action info', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await traceViewer.selectAction('Click');
  await traceViewer.page.getByText('Log', { exact: true }).click();
  await expect(traceViewer.logLines).toContainText([
    /\d+m?sattempting click action/,
    /\d+m?s  click action done/,
  ]);
});

test('TV-014 should render console', async ({ showTraceViewer, browserName }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await traceViewer.showConsoleTab();

  await expect(traceViewer.consoleLineMessages.nth(0)).toHaveText('Info');
  await expect(traceViewer.consoleLineMessages.nth(1)).toHaveText('Warning');
  await expect(traceViewer.consoleLineMessages.nth(2)).toHaveText('Error');
  await expect(traceViewer.consoleLineMessages.nth(3)).toHaveText('Unhandled exception');
  // Browsers can insert more messages between these two.
  await expect(traceViewer.consoleLineMessages.filter({ hasText: 'Cheers!' })).toBeVisible();

  // Single page and no runner messages: the source badge is hidden.
  await expect(traceViewer.consoleLines.locator('.console-source')).toHaveCount(0);
  await expect(traceViewer.consoleStacks.first()).toContainText('Error: Unhandled exception');

  await traceViewer.selectAction('Evaluate');

  const listViews = traceViewer.page.locator('.console-tab').locator('.list-view-entry');
  await expect(listViews.nth(0)).toHaveClass('list-view-entry');
  await expect(listViews.nth(1)).toHaveClass('list-view-entry warning');
  await expect(listViews.nth(2)).toHaveClass('list-view-entry error');
  await expect(listViews.nth(3)).toHaveClass('list-view-entry error');
  // Browsers can insert more messages between these two.
  await expect(listViews.filter({ hasText: 'Cheers!' })).toHaveClass('list-view-entry');
});

test('TV-015 should show console source for multiple pages', async ({ context, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    const page1 = await context.newPage();
    await page1.goto(server.EMPTY_PAGE);
    await page1.evaluate(() => console.log('hello from one'));
    const page2 = await context.newPage();
    await page2.goto(server.EMPTY_PAGE);
    await page2.evaluate(() => console.log('hello from two'));
  });
  await traceViewer.showConsoleTab();
  await expect(traceViewer.consoleLines.filter({ hasText: 'hello from one' }).locator('.console-source')).toHaveText('page#1');
  await expect(traceViewer.consoleLines.filter({ hasText: 'hello from two' }).locator('.console-source')).toHaveText('page#2');
});

test('TV-016 should highlight console message on timeline on hover', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await traceViewer.showConsoleTab();
  const highlight = traceViewer.page.locator('.timeline-highlight');
  await expect(highlight).toBeHidden();
  await traceViewer.consoleLines.filter({ hasText: 'Info' }).hover();
  await expect(highlight).toBeVisible();
});

test('TV-017 should open console errors on click', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await expect(traceViewer.actionIconsText('Evaluate')).toHaveText(['2', '1']);
  await expect(traceViewer.page.getByRole('tabpanel', { name: 'Console' })).toBeHidden();
  await traceViewer.actionIcons('Evaluate').click();
  await traceViewer.page.getByRole('tabpanel', { name: 'Console' }).waitFor();
});

test('TV-018 should open console errors with keyboard', async ({ showTraceViewer }) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42323' });
  const traceViewer = await showTraceViewer(traceFile);
  const badge = traceViewer.actionIcons('Evaluate');
  await expect(badge).toHaveAccessibleName('Reveal console, 2 errors, 1 warning');
  await badge.focus();
  await expect(badge).toBeFocused();
  await expect(traceViewer.page.getByRole('tabpanel', { name: 'Console' })).toBeHidden();
  await badge.press('Enter');
  await traceViewer.page.getByRole('tabpanel', { name: 'Console' }).waitFor();
});

test('TV-019 should show params and return value', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await traceViewer.selectAction('Evaluate');
  await expect(traceViewer.callLines).toHaveText([
    /Evaluate/,
    /start:[\d\.]+m?s/,
    /duration:[\d]+ms/,
    /expression:"\({↵    a↵  }\) => {↵    console\.log\(\'Info\'\);↵    console\.warn\(\'Warning\'\);↵    console/,
    'arg:{"a":"paramA","b":4}',
    'isFunction:true',
    'value:"return paramA"'
  ]);

  await traceViewer.selectAction(`locator('button')`);
  await expect(traceViewer.callLines).toContainText([
    /toHaveText/,
    /start:[\d\.]+m?s/,
    /duration:[\d]+ms/,
    /expression:"to.have.text"/,
    /locator:locator\('button'\)/,
    /timeout:10000/,
  ]);
});

test('TV-020 should show null as a param', async ({ showTraceViewer, browserName }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await traceViewer.selectAction('Evaluate', 1);
  await expect(traceViewer.callLines).toHaveText([
    /Evaluate/,
    /start:[\d\.]+m?s/,
    /duration:[\d]+ms/,
    'expression:"() => 1 + 1"',
    'arg:null',
    'isFunction:true',
    'value:2'
  ]);
});

test('TV-021 should truncate long return values with ellipsis but copy full value', async ({ page, runAndTrace }) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/40527' });
  const traceViewer = await runAndTrace(async () => {
    await page.evaluate(() => {
      const value: Record<string, string> = {};
      for (let i = 0; i < 100; i++)
        value['key_' + i] = 'value_' + i + '_padding_padding_padding';
      return value;
    });
  });
  await traceViewer.selectAction('Evaluate');
  const returnValue = traceViewer.callLines.filter({ hasText: 'value:' });
  await expect(returnValue.locator('.call-value')).toHaveText(/…$/);

  await traceViewer.page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await returnValue.hover();
  await returnValue.getByRole('button', { name: 'Copy' }).click();
  const copied = await traceViewer.page.evaluate(() => navigator.clipboard.readText());
  expect(copied.length).toBeGreaterThan(1000);
  expect(copied.endsWith('…')).toBe(false);
});

test('TV-022 should have correct snapshot size', async ({ showTraceViewer }, testInfo) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43313' });
  const traceViewer = await showTraceViewer(traceFile);
  await traceViewer.selectAction('SET VIEWPORT');
  await traceViewer.selectSnapshot('Before');
  await expect(traceViewer.snapshotContainer).toHaveCSS('width', '1280px');
  await expect(traceViewer.snapshotContainer).toHaveCSS('height', '720px');
  await traceViewer.selectSnapshot('After');
  await expect(traceViewer.snapshotContainer).toHaveCSS('width', '390px');
  await expect(traceViewer.snapshotContainer).toHaveCSS('height', '600px');
  // A phone-sized snapshot fills the browser frame.
  await expect(traceViewer.page.locator('.snapshot-container')).toHaveCSS('width', '390px');
});

test('TV-023 should have correct stack trace', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);

  await traceViewer.selectAction('Click');
  await traceViewer.showSourceTab();
  await expect(traceViewer.stackFrames()).toContainText([
    /doClick\s+trace-viewer.spec.ts\s+:\d+/,
    /recordTrace\s+trace-viewer.spec.ts\s+:\d+/,
  ], { useInnerText: true });
});

test('TV-024 should have network requests', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await traceViewer.selectAction('Navigate');
  await traceViewer.showNetworkTab();
  await expect(traceViewer.networkRequests).toContainText([/frame.htmlGET200text\/html/]);
  await expect(traceViewer.networkRequests).toContainText([/style.cssGET200text\/css/]);
  await expect(traceViewer.networkRequests).toContainText([/404GET404text\/plain/]);
  await expect(traceViewer.networkRequests).toContainText([/script.jsGET200text\/javascript/]);
  await expect(traceViewer.networkRequests.filter({ hasText: '404GET404text' })).toHaveCSS('background-color', 'rgb(242, 222, 222)');
});

test('TV-140 should show CORS failure reasons', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44757' },
}, async ({ runAndTrace, page, server, browserName }) => {
  server.setRoute('/cors', (req, res) => res.end('blocked'));
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    const [request] = await Promise.all([
      browserName === 'chromium' ? page.waitForEvent('requestfailed') : page.waitForRequest('**/cors'),
      page.evaluate(url => fetch(url).catch(() => {}), server.CROSS_PROCESS_PREFIX + '/cors'),
    ]);
    if (browserName === 'chromium')
      expect(request.failure()).toEqual({ errorText: 'net::ERR_FAILED (CORS: MissingAllowOriginHeader)' });
  });
  await traceViewer.showNetworkTab();
  await traceViewer.networkRequests.getByText('cors', { exact: true }).click();
  const headers = traceViewer.networkTab.getByRole('tabpanel', { name: 'Headers' });
  if (browserName === 'chromium')
    await expect(headers.getByRole('row', { name: 'Error net::ERR_FAILED (CORS: MissingAllowOriginHeader)', exact: true })).toBeVisible();
  else
    await expect(headers.getByRole('row', { name: /MissingAllowOriginHeader/ })).toHaveCount(0);
});

test('TV-025 should attribute network requests to service workers', async ({ runAndTrace, page, context, server, browserName }) => {
  test.skip(browserName !== 'chromium', 'Service worker requests are only reported in Chromium');
  const traceViewer = await runAndTrace(async () => {
    const [worker] = await Promise.all([
      context.waitForEvent('serviceworker'),
      page.goto(server.PREFIX + '/serviceworkers/fetch/sw.html'),
    ]);
    await page.evaluate(() => window['activationPromise']);
    await worker.evaluate(() => fetch('/one-style.css'));
  });
  await traceViewer.showNetworkTab();
  await expect(traceViewer.networkRequests.filter({ hasText: 'sw.html' })).toContainText(['page#1']);
  await expect(traceViewer.networkRequests.filter({ hasText: 'one-style.css' })).toContainText(['service-worker#1']);
});

test('TV-026 should highlight network request on timeline on hover', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await traceViewer.selectAction('Navigate');
  await traceViewer.showNetworkTab();
  const highlight = traceViewer.page.locator('.timeline-highlight');
  await expect(highlight).toBeHidden();
  await traceViewer.networkRequests.filter({ hasText: 'frame.html' }).hover();
  await expect(highlight).toBeVisible();
});

test('TV-027 should filter network requests by resource type', async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    server.setRoute('/api/endpoint', (_, res) => res.setHeader('Content-Type', 'application/json').end());
    await page.goto(`${server.PREFIX}/network-tab/network.html`);
    await page.evaluate(() => (window as any).donePromise);
  });
  await traceViewer.selectAction('Navigate');
  await traceViewer.showNetworkTab();

  await traceViewer.page.getByText('JS', { exact: true }).click();
  await expect(traceViewer.networkRequests).toHaveCount(1);
  await expect(traceViewer.networkRequests.getByText('script.js')).toBeVisible();

  await traceViewer.page.getByText('CSS', { exact: true }).click();
  await expect(traceViewer.networkRequests).toHaveCount(1);
  await expect(traceViewer.networkRequests.getByText('style.css')).toBeVisible();

  await traceViewer.page.getByText('Image', { exact: true }).click();
  await expect(traceViewer.networkRequests).toHaveCount(1);
  await expect(traceViewer.networkRequests.getByText('image.png')).toBeVisible();

  await traceViewer.page.getByText('Fetch', { exact: true }).click();
  await expect(traceViewer.networkRequests).toHaveCount(1);
  await expect(traceViewer.networkRequests.getByText('endpoint')).toBeVisible();

  await traceViewer.page.getByText('HTML', { exact: true }).click();
  await expect(traceViewer.networkRequests).toHaveCount(1);
  await expect(traceViewer.networkRequests.getByText('network.html')).toBeVisible();

  await traceViewer.page.getByText('Font', { exact: true }).click();
  await expect(traceViewer.networkRequests).toHaveCount(1);
  await expect(traceViewer.networkRequests.getByText('font.woff2')).toBeVisible();
});

test('TV-028 should filter network requests by multiple resource types', async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    server.setRoute('/api/endpoint', (_, res) => res.setHeader('Content-Type', 'application/json').end());
    await page.goto(`${server.PREFIX}/network-tab/network.html`);
    await page.evaluate(() => (window as any).donePromise);
  });
  await traceViewer.selectAction('Navigate');
  await traceViewer.showNetworkTab();

  const { networkRequests } = traceViewer;

  await traceViewer.page.getByText('JS', { exact: true }).click();
  await expect(networkRequests).toHaveCount(1);
  await expect(networkRequests.getByText('script.js')).toBeVisible();

  await traceViewer.page.getByText('CSS', { exact: true }).click({ modifiers: ['ControlOrMeta'] });
  await expect(networkRequests.getByText('script.js')).toBeVisible();
  await expect(networkRequests.getByText('style.css')).toBeVisible();
  await expect(networkRequests).toHaveCount(2);

  await traceViewer.page.getByText('Image', { exact: true }).click({ modifiers: ['ControlOrMeta'] });
  await expect(networkRequests.getByText('image.png')).toBeVisible();
  await expect(networkRequests).toHaveCount(3);

  await traceViewer.page.getByText('CSS', { exact: true }).click({ modifiers: ['ControlOrMeta'] });
  await expect(networkRequests).toHaveCount(2);
  await expect(networkRequests.getByText('script.js')).toBeVisible();
  await expect(networkRequests.getByText('image.png')).toBeVisible();

  await traceViewer.page.getByText('All', { exact: true }).click();
  await expect(networkRequests).toHaveCount(10);
});

test('TV-029 should show font preview', async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(`${server.PREFIX}/network-tab/network.html`);
    await page.evaluate(() => (window as any).donePromise);
  });
  await traceViewer.selectAction('Navigate');
  await traceViewer.showNetworkTab();

  await traceViewer.page.getByText('Font', { exact: true }).click();
  await expect(traceViewer.networkRequests).toHaveCount(1);
  await traceViewer.networkRequests.getByText('font.woff2').click();
  await traceViewer.networkTab.getByRole('tab', { name: 'Response' }).click();
  await expect(traceViewer.networkTab.getByRole('tabpanel', { name: 'Response' })).toContainText('ABCDEF');
});

test('TV-030 should syntax highlight body', async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(`${server.PREFIX}/network-tab/network.html`);
    await page.evaluate(() => (window as any).donePromise);
  });
  await traceViewer.selectAction('Navigate');
  await traceViewer.showNetworkTab();

  await traceViewer.page.getByText('HTML', { exact: true }).click();
  await expect(traceViewer.networkRequests).toHaveCount(1);
  await traceViewer.networkRequests.getByText('network.html').click();
  await traceViewer.networkTab.getByRole('tab', { name: 'Response' }).click();
  const keyword = traceViewer.networkTab.getByRole('tabpanel', { name: 'Response' }).getByText('const').first();
  await expect(keyword).toHaveClass('cm-keyword');
});

test('TV-031 should filter network requests by url', async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(`${server.PREFIX}/network-tab/network.html`);
    await page.evaluate(() => (window as any).donePromise);
  });
  await traceViewer.selectAction('Navigate');
  await traceViewer.showNetworkTab();

  await expect(traceViewer.page.getByRole('searchbox', { name: 'Filter network' })).toBeVisible();

  await traceViewer.page.getByPlaceholder('Filter network').fill('script.');
  await expect(traceViewer.networkRequests).toHaveCount(1);
  await expect(traceViewer.networkRequests.getByText('script.js')).toBeVisible();

  await traceViewer.page.getByPlaceholder('Filter network').fill('png');
  await expect(traceViewer.networkRequests).toHaveCount(1);
  await expect(traceViewer.networkRequests.getByText('image.png')).toBeVisible();

  await traceViewer.page.getByPlaceholder('Filter network').fill('api/');
  await expect(traceViewer.networkRequests).toHaveCount(1);
  await expect(traceViewer.networkRequests.getByText('endpoint')).toBeVisible();

  await traceViewer.page.getByPlaceholder('Filter network').fill('End');
  await expect(traceViewer.networkRequests).toHaveCount(1);
  await expect(traceViewer.networkRequests.getByText('endpoint')).toBeVisible();

  await traceViewer.page.getByPlaceholder('Filter network').fill('FON');
  await expect(traceViewer.networkRequests).toHaveCount(1);
  await expect(traceViewer.networkRequests.getByText('font.woff2')).toBeVisible();
});

test('TV-032 should have network request overrides', async ({ page, server, runAndTrace }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.route('**/style.css', route => route.abort());
    await page.goto(server.PREFIX + '/frames/frame.html');
  });
  await traceViewer.selectAction('Navigate');
  await traceViewer.showNetworkTab();
  await expect(traceViewer.networkRequests).toContainText([/frame.htmlGET200text\/html/]);
  await expect(traceViewer.networkRequests).toContainText([/style.cssGETcanceledx-unknown.*aborted/]);
  await expect(traceViewer.networkRequests).not.toContainText([/continued/]);
});

test('TV-033 should show canceled status for requests canceled by navigation', async ({ page, server, runAndTrace }) => {
  server.setRoute('/slow', (_req, _res) => {
    // Never respond so the request stays in-flight until navigation cancels it.
  });
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.PREFIX + '/empty.html');
    const requestPromise = page.waitForRequest(server.PREFIX + '/slow');
    page.evaluate(url => fetch(url).catch(() => {}), server.PREFIX + '/slow').catch(() => {});
    await requestPromise;
    // Navigate away to cancel the in-flight request.
    await page.goto(server.PREFIX + '/empty.html?navigated=1');
  });
  await traceViewer.showNetworkTab();
  const slowRequest = traceViewer.networkRequests.filter({ hasText: 'slow' });
  await expect(slowRequest).toContainText([/GETcanceled/]);
  await expect(slowRequest).toHaveCSS('background-color', 'rgb(242, 222, 222)');
});

test('TV-034 should have network request overrides 2', async ({ page, server, runAndTrace }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.route('**/script.js', route => route.continue());
    await page.goto(server.PREFIX + '/frames/frame.html');
  });
  await traceViewer.selectAction('Navigate');
  await traceViewer.showNetworkTab();
  await expect.soft(traceViewer.networkRequests).toContainText([/frame.htmlGET200text\/html.*/]);
  await expect.soft(traceViewer.networkRequests).toContainText([/script.jsGET200text\/javascript.*continued/]);
});

test('TV-035 should filter network requests by websocket type', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/10996' }
}, async ({ page, server, runAndTrace }) => {
  server.onceWebSocketConnection(ws => {
    ws.on('message', () => ws.close());
  });

  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.evaluate(async url => {
      const ws = new WebSocket(url);
      await new Promise(resolve => ws.addEventListener('open', resolve));
      ws.send('done');
      await new Promise(resolve => ws.addEventListener('close', resolve, { once: true }));
    }, `ws://${server.HOST}/ws`);
  });

  await traceViewer.showNetworkTab();
  await traceViewer.page.getByText('WS', { exact: true }).click();
  await expect(traceViewer.networkRequests).toHaveCount(1);
  await expect(traceViewer.networkRequests).toContainText('websocket');
});

test('TV-036 should show websocket messages', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/10996' }
}, async ({ page, server, runAndTrace }) => {
  server.onceWebSocketConnection(ws => {
    ws.on('message', message => {
      if (message.toString() === 'ping')
        ws.send('pong');
      else if (message.toString() === 'binary')
        ws.send(Buffer.from([0x01, 0x02, 0x03, 0x04]));
    });
  });

  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.evaluate(async url => {
      const ws = new WebSocket(url);
      await new Promise(resolve => ws.addEventListener('open', resolve));
      ws.send('ping');
      await new Promise(resolve => ws.addEventListener('message', resolve, { once: true }));
      ws.send('binary');
      await new Promise(resolve => ws.addEventListener('message', resolve, { once: true }));
      ws.close();
      await new Promise(resolve => ws.addEventListener('close', resolve, { once: true }));
    }, `ws://${server.HOST}/ws`);
  });

  await traceViewer.showNetworkTab();
  const wsRequest = traceViewer.networkRequests.filter({ hasText: 'ws' }).filter({ hasText: 'websocket' });
  await expect(wsRequest).toBeVisible();
  await wsRequest.click();

  const messagesTab = traceViewer.networkTab.getByRole('tabpanel', { name: 'Messages' });
  await traceViewer.networkTab.getByRole('tab', { name: 'Messages' }).click();
  await expect(messagesTab).toBeVisible();

  const wsList = messagesTab.getByRole('listbox', { name: 'WebSocket messages' });
  await expect(wsList.getByRole('option')).toHaveCount(4);
  await expect(wsList.getByRole('option').nth(0)).toContainText('ping');
  await expect(wsList.getByRole('option').nth(0)).toContainText('Text');
  await expect(wsList.getByRole('option').nth(1)).toContainText('pong');
  await expect(wsList.getByRole('option').nth(1)).toContainText('Text');
  await expect(wsList.getByRole('option').nth(2)).toContainText('binary');
  await expect(wsList.getByRole('option').nth(3)).toContainText('Binary');
});

test('TV-037 should show snapshot URL and copy button', async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.evaluate('2+2');
  });
  await traceViewer.snapshotFrame('Evaluate');
  const addressBar = traceViewer.page.locator('.browser-frame-address-bar');
  await expect(addressBar).toHaveText(server.EMPTY_PAGE);

  await traceViewer.page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await addressBar.getByRole('button', { name: 'Copy' }).click();
  expect(await traceViewer.page.evaluate(() => navigator.clipboard.readText())).toBe(server.EMPTY_PAGE);
});

test('TV-038 should popup snapshot', async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.setContent('hello äöü 🙂');
  });
  await traceViewer.snapshotFrame('Set content');
  const popupPromise = traceViewer.page.context().waitForEvent('page');
  await traceViewer.page.getByTitle('Open snapshot in a new tab').click();
  const popup = await popupPromise;
  await expect(popup.frameLocator('iframe').getByText('hello äöü 🙂')).toBeVisible();
});

test('TV-039 should capture attribute mutations inside a popup window', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/40895' }
}, async ({ page, server, runAndTrace }) => {
  server.setRoute('/popup.html', (req, res) => {
    res.end(`<!DOCTYPE html><html><head>
      <style>.no-display { display: none !important; }</style>
      </head><body>
      <div id="overlay">overlay</div>
      <button id="hide" type="button" onclick="document.getElementById('overlay').classList.add('no-display')">Hide</button>
      </body></html>`);
  });

  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      page.evaluate(url => window.open(url, 'popup', 'popup'), server.PREFIX + '/popup.html'),
    ]);
    await popup.getByRole('button', { name: 'Hide' }).click();
    await expect(popup.locator('#overlay')).toBeHidden();
  });

  const frame = await traceViewer.snapshotFrame('Expect');
  await expect(frame.locator('#overlay')).toHaveClass('no-display');
});

test('TV-040 should capture iframe with sandbox attribute', async ({ page, server, runAndTrace }) => {
  await page.route('**/empty.html', route => {
    void route.fulfill({
      body: '<iframe src="iframe.html" sandBOX="allow-scripts"></iframe>',
      contentType: 'text/html'
    }).catch(() => {});
  });
  await page.route('**/iframe.html', route => {
    void route.fulfill({
      body: '<html><button>Hello iframe</button></html>',
      contentType: 'text/html'
    }).catch(() => {});
  });

  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    if (page.frames().length < 2)
      await page.waitForEvent('frameattached');
    await page.frames()[1].waitForSelector('button');
    // Force snapshot.
    await page.evaluate('2+2');
  });

  // Render snapshot, check expectations.
  const snapshotFrame = await traceViewer.snapshotFrame('Evaluate', 0, true);
  const button = snapshotFrame.frameLocator('iframe').locator('button');
  expect(await button.textContent()).toBe('Hello iframe');
});

test('TV-041 should capture data-url svg iframe', async ({ page, server, runAndTrace }) => {
  await page.route('**/empty.html', route => {
    void route.fulfill({
      body: `<iframe src="data:image/svg+xml;charset=UTF-8,%3csvg xmlns='http://www.w3.org/2000/svg' height='24px' viewBox='0 0 24 24' width='24px' fill='%23000000'%3e%3cpath d='M0 0h24v24H0z' fill='none'/%3e%3cpath d='M16.5 3c-1.74 0-3.41.81-4.5 2.09C10.91 3.81 9.24 3 7.5 3 4.42 3 2 5.42 2 8.5c0 3.78 3.4 6.86 8.55 11.54L12 21.35l1.45-1.32C18.6 15.36 22 12.28 22 8.5 22 5.42 19.58 3 16.5 3zm-4.4 15.55l-.1.1-.1-.1C7.14 14.24 4 11.39 4 8.5 4 6.5 5.5 5 7.5 5c1.54 0 3.04.99 3.57 2.36h1.87C13.46 5.99 14.96 5 16.5 5c2 0 3.5 1.5 3.5 3.5 0 2.89-3.14 5.74-7.9 10.05z'/%3e%3c/svg%3e"></iframe>`,
      contentType: 'text/html'
    }).catch(() => {});
  });

  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    if (page.frames().length < 2)
      await page.waitForEvent('frameattached');
    await page.frames()[1].waitForSelector('svg');
    // Force snapshot.
    await page.evaluate('2+2');
  });

  // Render snapshot, check expectations.
  const snapshotFrame = await traceViewer.snapshotFrame('Evaluate', 0, true);
  await expect(snapshotFrame.frameLocator('iframe').locator('> body > svg')).toBeVisible();
  const content = await snapshotFrame.frameLocator('iframe').locator(':root').innerHTML();
  expect(content).toContain(`d="M16.5 3c-1.74 0-3.41.81-4.5 2.09C10.91 3.81 9.24 3 7.5 3 4.42 3 2 5.42 2 8.5c0 3.78 3.4 6.86 8.55 11.54L12 21.35l1.45-1.32C18.6 15.36 22 12.28 22 8.5 22 5.42 19.58 3 16.5 3zm-4.4 15.55l-.1.1-.1-.1C7.14 14.24 4 11.39 4 8.5 4 6.5 5.5 5 7.5 5c1.54 0 3.04.99 3.57 2.36h1.87C13.46 5.99 14.96 5 16.5 5c2 0 3.5 1.5 3.5 3.5 0 2.89-3.14 5.74-7.9 10.05z"`);
});

test('TV-042 should not let style text break out of the style element', async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.evaluate(() => {
      const style = document.createElement('style');
      style.textContent = 'div{color:rgb(1, 2, 3)}</style><img src=x onerror="window.__pwned = true">';
      const div = document.createElement('div');
      div.textContent = 'hello';
      document.body.append(style, div);
    });
    await page.locator('body').click();
  });

  const frame = await traceViewer.snapshotFrame('Click');
  // If the "</style>" broke out of the element, this <img> would be a real node.
  await expect(frame.locator('img')).toHaveCount(0);
  // The stylesheet is preserved verbatim and still applies.
  await expect(frame.locator('div')).toHaveCSS('color', 'rgb(1, 2, 3)');
  expect(await frame.locator('body style').evaluate(el => el.textContent)).toContain('onerror=');
});

test('TV-043 should contain adopted style sheets', async ({ page, runAndTrace, browserName }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.setContent('<button>Hello</button>');
    await page.evaluate(() => {
      const sheet = new CSSStyleSheet();
      sheet.addRule('button', 'color: red');
      document.adoptedStyleSheets = [sheet];

      const sheet2 = new CSSStyleSheet();
      sheet2.addRule(':host', 'color: blue');

      for (const element of [document.createElement('div'), document.createElement('span')]) {
        const root = element.attachShadow({
          mode: 'open'
        });
        root.append('foo');
        root.adoptedStyleSheets = [sheet2];
        document.body.appendChild(element);
      }
    });
  });

  const frame = await traceViewer.snapshotFrame('Evaluate');
  await expect(frame.locator('button')).toHaveCSS('color', 'rgb(255, 0, 0)');
  await expect(frame.locator('div')).toHaveCSS('color', 'rgb(0, 0, 255)');
  await expect(frame.locator('span')).toHaveCSS('color', 'rgb(0, 0, 255)');
});

test('TV-044 should work with adopted style sheets and replace/replaceSync', async ({ page, runAndTrace, browserName }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.setContent('<button>Hello</button>');
    await page.evaluate(() => {
      const sheet = new CSSStyleSheet();
      sheet.addRule('button', 'color: red');
      document.adoptedStyleSheets = [sheet];
    });
    await page.evaluate(() => {
      const [sheet] = document.adoptedStyleSheets;
      sheet.replaceSync(`button { color: blue }`);
    });
    await page.evaluate(async () => {
      const [sheet] = document.adoptedStyleSheets;
      await sheet.replace(`button { color: #0F0 }`);
    });
  });

  {
    const frame = await traceViewer.snapshotFrame('Evaluate', 0);
    await expect(frame.locator('button')).toHaveCSS('color', 'rgb(255, 0, 0)');
  }
  {
    const frame = await traceViewer.snapshotFrame('Evaluate', 1);
    await expect(frame.locator('button')).toHaveCSS('color', 'rgb(0, 0, 255)');
  }
  {
    const frame = await traceViewer.snapshotFrame('Evaluate', 2);
    await expect(frame.locator('button')).toHaveCSS('color', 'rgb(0, 255, 0)');
  }
});

test('TV-045 should work with adopted style sheets and all: unset', async ({ page, runAndTrace, browserName }) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/31500' });

  const traceViewer = await runAndTrace(async () => {
    await page.setContent('<button>Hello</button>');
    await page.evaluate(() => {
      const stylesheet = new CSSStyleSheet();
      // 'all: unset' is the problem here.
      stylesheet.replaceSync('button { all: unset; border-radius: 24px; background-color: deepskyblue; color: black; padding: 5px }');
      document.adoptedStyleSheets = [stylesheet];
    });
    await page.getByRole('button').click();
  });
  {
    const frame = await traceViewer.snapshotFrame('Evaluate', 0);
    await expect(frame.locator('button')).toHaveCSS('border-radius', '24px');
    await expect(frame.locator('button')).toHaveCSS('background-color', 'rgb(0, 191, 255)');
    await expect(frame.locator('button')).toHaveCSS('color', 'rgb(0, 0, 0)');
    await expect(frame.locator('button')).toHaveCSS('padding', '5px');
  }
});

test('TV-046 empty adopted style sheets should not prevent node refs', async ({ page }) => {
  const traceFile = test.info().outputPath('trace.zip');
  await page.context().tracing.start({ snapshots: true });
  await page.setContent('<button>Hello</button>');
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [sheet];

    const sheet2 = new CSSStyleSheet();
    for (const element of [document.createElement('div'), document.createElement('span')]) {
      const root = element.attachShadow({
        mode: 'open'
      });
      root.append('foo');
      root.adoptedStyleSheets = [sheet2];
      document.body.appendChild(element);
    }
  });
  await page.evaluate('2 + 2');
  await page.context().tracing.stop({ path: traceFile });

  const trace = await parseTrace(traceFile);
  const secondEvaluate = trace.model.actions.findLast(a => a.method === 'evaluateExpression');
  const snapshot = trace.snapshots.snapshotForCall(secondEvaluate.callId, 'before');
  // Second snapshot should be just a copy of the first one.
  expect(snapshot.snapshot().html).toEqual([[1, 9]]);
});

test('TV-047 should work with nesting CSS selectors', async ({ page, runAndTrace }) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/31607' });

  const traceViewer = await runAndTrace(async () => {
    await page.setContent(`
      <span class="foo" data-testid="green-element">Hi</span>
      <span class="foo bar" data-testid="red-element">Hello</span>
      <style>
        .foo {
          color: green;

          &.bar {
            color: red;
          }
        }
      </style>
      `);
    await page.evaluate(() => { });
  });
  {
    const frame = await traceViewer.snapshotFrame('Evaluate', 0);
    await expect(frame.getByTestId('green-element')).toHaveCSS('color', /* green */'rgb(0, 128, 0)');
    await expect(frame.getByTestId('red-element')).toHaveCSS('color', /* red */'rgb(255, 0, 0)');
  }
});

test('TV-048 should restore scroll positions', async ({ page, runAndTrace }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.setContent(`
      <style>
        li { height: 20px; margin: 0; padding: 0; }
        div { height: 60px; overflow-x: hidden; overflow-y: scroll; background: green; padding: 0; margin: 0; }
      </style>
      <div>
        <ul>
          <li>Item 1</li>
          <li>Item 2</li>
          <li>Item 3</li>
          <li>Item 4</li>
          <li>Item 5</li>
          <li>Item 6</li>
          <li>Item 7</li>
          <li>Item 8</li>
          <li>Item 9</li>
          <li>Item 10</li>
        </ul>
      </div>
    `);

    await (await page.$('text=Item 8')).scrollIntoViewIfNeeded();
  });

  // Render snapshot, check expectations.
  const frame = await traceViewer.snapshotFrame('Scroll into view');
  expect(await frame.locator('div').evaluate(div => div.scrollTop)).toBe(136);
});

test('TV-049 should restore control values', async ({ page, runAndTrace, asset }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.setContent(`
      <input type=text value=old>
      <input type=checkbox checked>
      <input type=radio>
      <input type=file>
      <textarea>old</textarea>
      <select multiple>
        <option value=opt1>Hi</option>
        <option value=opt2 selected>Bye</option>
        <option value=opt3>Hello</option>
      </select>
      <script>
        document.querySelector('[type=text]').value = 'hi';
        document.querySelector('[type=checkbox]').checked = false;
        document.querySelector('[type=radio]').checked = true;
        document.querySelector('textarea').value = 'hello';
        document.querySelector('[value=opt1]').selected = true;
        document.querySelector('[value=opt2]').selected = false;
        document.querySelector('[value=opt3]').selected = true;
      </script>
    `);
    await page.locator('input[type="file"]').setInputFiles(asset('file-to-upload.txt'));
    await page.click('input');
  });

  // Render snapshot, check expectations.
  const frame = await traceViewer.snapshotFrame('Click');

  const text = frame.locator('[type=text]');
  await expect(text).toHaveAttribute('value', 'old');
  await expect(text).toHaveValue('hi');

  const checkbox = frame.locator('[type=checkbox]');
  await expect(checkbox).not.toBeChecked();
  expect(await checkbox.evaluate(c => c.hasAttribute('checked'))).toBe(true);

  const radio = frame.locator('[type=radio]');
  await expect(radio).toBeChecked();
  expect(await radio.evaluate(c => c.hasAttribute('checked'))).toBe(false);

  const textarea = frame.locator('textarea');
  await expect(textarea).toHaveText('old');
  await expect(textarea).toHaveValue('hello');

  expect(await frame.locator('option >> nth=0').evaluate(o => o.hasAttribute('selected'))).toBe(false);
  expect(await frame.locator('option >> nth=1').evaluate(o => o.hasAttribute('selected'))).toBe(true);
  expect(await frame.locator('option >> nth=2').evaluate(o => o.hasAttribute('selected'))).toBe(false);
  await expect(frame.locator('select')).toHaveValues(['opt1', 'opt3']);

  await expect(frame.locator('input[type=file]')).toHaveValue('');
});

test('TV-050 should work with meta CSP', async ({ page, runAndTrace, browserName }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.setContent(`
      <head>
        <meta http-equiv="Content-Security-Policy" content="script-src 'none'">
      </head>
      <body>
        <div>Hello</div>
      </body>
    `);
    await page.$eval('div', div => {
      const shadow = div.attachShadow({ mode: 'open' });
      const span = document.createElement('span');
      span.textContent = 'World';
      shadow.appendChild(span);
    });
  });

  // Render snapshot, check expectations.
  const frame = await traceViewer.snapshotFrame('Evaluate');
  // Should render shadow dom with post-processing script.
  await expect(frame.locator('span')).toHaveText('World');
});

test('TV-051 should handle multiple headers', async ({ page, server, runAndTrace, browserName }) => {
  server.setRoute('/foo.css', (req, res) => {
    res.statusCode = 200;
    res.setHeader('vary', ['accepts-encoding', 'accepts-encoding']);
    res.end('body { padding: 42px }');
  });

  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.setContent(`<head><link rel=stylesheet href="/foo.css"></head><body><div>Hello</div></body>`);
  });

  const frame = await traceViewer.snapshotFrame('Set content');
  await frame.locator('div').waitFor();
  await expect(frame.locator('body')).toHaveCSS('padding-left', '42px');
});

test('TV-052 should handle src=blob', async ({ page, server, runAndTrace, browserName }) => {
  test.skip(browserName === 'firefox');

  const traceViewer = await runAndTrace(async () => {
    await page.setViewportSize({ width: 300, height: 300 });
    await page.goto(server.EMPTY_PAGE);
    await page.evaluate(async () => {
      const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAASCAQAAADIvofAAAAABGdBTUEAALGPC/xhBQAAACBjSFJNAAB6JgAAgIQAAPoAAACA6AAAdTAAAOpgAAA6mAAAF3CculE8AAAAAmJLR0QA/4ePzL8AAAAHdElNRQfhBhAPKSstM+EuAAAAvUlEQVQY05WQIW4CYRgF599gEZgeoAKBWIfCNSmVvQMe3wv0ChhIViKwtTQEAYJwhgpISBA0JSxNIdlB7LIGTJ/8kpeZ7wW5TcT9o/QNBtvOrrWMrtg0sSGOFeELbHlCDsQ+ukeYiHNFJPHBDRKlQKVEbFkLUT3AiAxI6VGCXsWXAoQLBUl5E7HjUFwiyI4zf/wWoB3CFnxX5IeGdY8IGU/iwE9jcZrLy4pnEat+FL4hf/cbqREKo/Cf6W5zASVMeh234UtGAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDE3LTA2LTE2VDE1OjQxOjQzLTA3OjAwd1xNIQAAACV0RVh0ZGF0ZTptb2RpZnkAMjAxNy0wNi0xNlQxNTo0MTo0My0wNzowMAYB9Z0AAAAASUVORK5CYII=';
      const blob = await fetch(dataUrl).then(res => res.blob());
      const url = window.URL.createObjectURL(blob);
      const img = document.createElement('img');
      img.src = url;
      const loaded = new Promise(f => img.onload = f);
      document.body.appendChild(img);
      await loaded;
    });
  });

  const frame = await traceViewer.snapshotFrame('Evaluate');
  const size = await frame.locator('img').evaluate(e => (e as HTMLImageElement).naturalWidth);
  expect(size).toBe(10);
});

test('TV-053 should handle file URIs', async ({ page, runAndTrace, browserName }) => {
  test.skip(browserName !== 'chromium');

  const traceViewer = await runAndTrace(async () => {
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'assets', 'one-style.html')).href);
  });

  const frame = await traceViewer.snapshotFrame('Navigate');
  await expect(frame.locator('body')).toHaveCSS('background-color', 'rgb(255, 192, 203)');
});

test('TV-054 should preserve currentSrc', async ({ browser, server, showTraceViewer }) => {
  const traceFile = test.info().outputPath('trace.zip');
  const page = await browser.newPage({ deviceScaleFactor: 3 });
  await page.context().tracing.start({ snapshots: true, screenshots: true, sources: true });
  await page.setViewportSize({ width: 300, height: 300 });
  await page.goto(server.EMPTY_PAGE);
  await page.setContent(`
    <picture>
      <source srcset="digits/1.png 1x, digits/2.png 2x, digits/3.png 3x">
      <img id=target1 src="digits/0.png">
    </picture>
    <img id=target2 srcset="digits/4.png 1x, digits/5.png 2x, digits/6.png 3x">
  `);
  await page.context().tracing.stop({ path: traceFile });
  await page.close();

  const traceViewer = await showTraceViewer(traceFile);
  const frame = await traceViewer.snapshotFrame('Set content');
  await expect(frame.locator('#target1')).toHaveAttribute('src', server.PREFIX + '/digits/3.png');
  await expect(frame.locator('#target2')).toHaveAttribute('src', server.PREFIX + '/digits/6.png');
});

test('TV-055 should register custom elements', async ({ page, server, runAndTrace }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.evaluate(() => {
      customElements.define('my-element', class extends HTMLElement {
        constructor() {
          super();
          const shadow = this.attachShadow({ mode: 'open' });
          const span = document.createElement('span');
          span.textContent = 'hello';
          shadow.appendChild(span);
          shadow.appendChild(document.createElement('slot'));
        }
      });
    });
    await page.setContent(`
      <style>
        :not(:defined) {
          visibility: hidden;
        }
      </style>
      <MY-element>world</MY-element>
    `);
  });

  const frame = await traceViewer.snapshotFrame('Set content');
  await expect(frame.getByText('worldhello')).toBeVisible();
});

test('TV-056 should not treat synthetic shadow root as a shadow root', async ({ page, server, runAndTrace }) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42772' });
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.PREFIX + '/synthetic-shadow.html');
    await page.evaluate(() => {});
  });

  const frame = await traceViewer.snapshotFrame('Evaluate');
  // Synthetic host: content is physically in the light DOM, styled by document-level CSS.
  await expect(frame.locator('#synth .box')).toHaveCSS('border-top-width', '4px');
  await expect(frame.locator('#synth .icon')).toHaveCSS('width', '24px');
  await expect(frame.locator('#synth .icon')).toHaveCSS('fill', 'rgb(102, 51, 153)');
  await expect(frame.locator('#synth slot')).toHaveText('slotted content');
  // Native host: styled by its own <style> inside the shadow root.
  await expect(frame.locator('#native .box')).toHaveCSS('border-top-width', '4px');
  await expect(frame.locator('#native .icon')).toHaveCSS('width', '24px');
  await expect(frame.locator('#native .icon')).toHaveCSS('fill', 'rgb(46, 139, 87)');
});

async function pointerOffset(frame: FrameLocator, target: Locator) {
  const targetBox = await target.boundingBox();
  const pointerBox = await frame.locator('x-pw-pointer').boundingBox();
  return Math.max(
      Math.abs(targetBox!.x + targetBox!.width / 2 - pointerBox!.x - pointerBox!.width / 2),
      Math.abs(targetBox!.y + targetBox!.height / 2 - pointerBox!.y - pointerBox!.height / 2));
}

test('TV-057 should highlight target elements', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44127' } }, async ({ page, runAndTrace, browserName }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.setContent(`
      <style>body { height: 2000px; }</style>
      <section style="height: 150px; overflow: auto">
        <div style="margin-top: 60px">t1</div>
        <div style="height: 300px"></div>
      </section>
      <div>t2</div>
      <div id=div3>t3</div>
      <div>t4</div>
      <div>t5</div>
      <div>t6</div>
      <div>multi</div>
      <div>multi</div>
    `);
    await page.click('text=t1');
    await page.innerText('text=t2');
    await (await page.$('text=t3')).click();
    await (await page.$('text=t4')).innerText();
    await page.locator('text=t5').innerText();
    await expect(page.locator('text=t6')).toHaveText(/t6/i);
    await expect(page.locator('text=multi')).toHaveText(['a', 'b'], { timeout: 1000 }).catch(() => {});
    await page.mouse.move(123, 234);
    await page.getByText(/^t\d$/).click().catch(() => {});
    await expect(page.getByText(/t3|t4/)).toBeVisible().catch(() => {});

    const expectPromise = expect(page.getByText(/t3|t4/)).toHaveText(['t4']);
    await page.waitForTimeout(1000);
    await page.evaluate(() => document.querySelector('#div3').textContent = 'changed');
    await expectPromise;
  });

  async function highlightedDivs(frameLocator: FrameLocator) {
    return frameLocator.locator('div').evaluateAll(divs => {
      // See snapshotRenderer.ts for the exact color.
      return divs.filter(div => getComputedStyle(div).backgroundColor === 'rgba(111, 168, 220, 0.498)').map(div => div.textContent);
    });
  }

  await traceViewer.showAllActions();

  const framePageClick = await traceViewer.snapshotFrame('Click');
  await expect.poll(() => highlightedDivs(framePageClick)).toEqual(['t1']);
  for (const scroll of [0, 20, 0]) {
    await framePageClick.locator('section').evaluate((element, scroll) => {
      element.scrollTop = scroll;
      window.scrollTo(0, scroll);
    }, scroll);
    await expect.poll(() => pointerOffset(framePageClick, framePageClick.getByText('t1'))).toBeLessThan(2);
  }

  const framePageInnerText = await traceViewer.snapshotFrame('Inner text');
  await expect.poll(() => highlightedDivs(framePageInnerText)).toEqual(['t2']);

  const frameHandleClick = await traceViewer.snapshotFrame('Click', 1);
  await expect.poll(() => highlightedDivs(frameHandleClick)).toEqual(['t3']);

  const frameHandleInnerText = await traceViewer.snapshotFrame('Inner text', 1);
  await expect.poll(() => highlightedDivs(frameHandleInnerText)).toEqual(['t4']);

  const frameLocatorInnerText = await traceViewer.snapshotFrame('Inner text', 2);
  await expect.poll(() => highlightedDivs(frameLocatorInnerText)).toEqual(['t5']);

  const frameExpect1 = await traceViewer.snapshotFrame('Expect', 0);
  await expect.poll(() => highlightedDivs(frameExpect1)).toEqual(['t6']);

  const frameExpect2 = await traceViewer.snapshotFrame('Expect', 1);
  await expect.poll(() => highlightedDivs(frameExpect2)).toEqual(['multi', 'multi']);
  await expect(frameExpect2.locator('x-pw-pointer')).not.toBeVisible();

  const frameMouseMove = await traceViewer.snapshotFrame('Mouse move');
  await expect(frameMouseMove.locator('x-pw-pointer')).toBeVisible();

  const frameClickStrictViolation = await traceViewer.snapshotFrame('Click', 2);
  await expect.poll(() => highlightedDivs(frameClickStrictViolation)).toEqual(['t1', 't2', 't3', 't4', 't5', 't6']);

  const frameExpectStrictViolation = await traceViewer.snapshotFrame('Expect', 2);
  await expect.poll(() => highlightedDivs(frameExpectStrictViolation)).toEqual(['t3', 't4']);

  const frameUpdatedListOfTargets = await traceViewer.snapshotFrame('Expect', 3);
  await expect.poll(() => highlightedDivs(frameUpdatedListOfTargets)).toEqual(['t4']);
});

test('TV-058 should highlight target element in shadow dom', async ({ page, server, runAndTrace }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.PREFIX + '/shadow.html');
    await page.evaluate(() => document.body.style.height = '2000px');
    await page.locator('button').click();
    await expect(page.locator('h1')).toHaveText('Hellow Shadow DOM v1');
  });

  const framePageClick = await traceViewer.snapshotFrame('Click');
  await expect(framePageClick.locator('button')).toHaveCSS('background-color', 'rgba(111, 168, 220, 0.498)');
  await framePageClick.locator('button').evaluate(() => window.scrollTo(0, 20));
  await expect.poll(() => pointerOffset(framePageClick, framePageClick.locator('button'))).toBeLessThan(2);

  const frameExpect = await traceViewer.snapshotFrame('Expect');
  await expect(frameExpect.locator('h1')).toHaveCSS('background-color', 'rgba(111, 168, 220, 0.498)');
});

test('TV-059 should highlight expect failure', async ({ page, server, runAndTrace }) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright-python/issues/2258' });
  const traceViewer = await runAndTrace(async () => {
    try {
      await page.goto(server.EMPTY_PAGE);
      await expect(page).toHaveTitle('foo', { timeout: 100 });
    } catch (e) {
    }
  });

  await expect(traceViewer.actionTitles.getByText('EXPECT')).toHaveCSS('color', 'rgb(176, 16, 17)');
  await traceViewer.showErrorsTab();
  await expect(traceViewer.errorMessages.nth(0)).toHaveText('Expect failed');
});

test('TV-060 should show action source', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await traceViewer.selectAction('Click');

  await traceViewer.showSourceTab();
  await expect(traceViewer.page.locator('.source-line-running')).toContainText('await page.getByText(\'Click\').click()');
  await expect(traceViewer.stackFrames({ selected: true })).toHaveText(/doClick.*trace-viewer\.spec\.ts:[\d]+/);

  await traceViewer.hoverAction('Wait for navigation');
  await expect(traceViewer.page.locator('.source-line-running')).toContainText('page.waitForNavigation()');
});

test('TV-061 should follow redirects', async ({ page, runAndTrace, server, asset }) => {
  server.setRoute('/empty.html', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<div><img id=img src="image.png"></img></div>`);
  });
  server.setRoute('/image.png', (req, res) => {
    res.writeHead(301, { location: '/image-301.png' });
    res.end();
  });
  server.setRoute('/image-301.png', (req, res) => {
    res.writeHead(302, { location: '/image-302.png' });
    res.end();
  });
  server.setRoute('/image-302.png', (req, res) => {
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(fs.readFileSync(asset('digits/0.png')));
  });

  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    expect(await page.evaluate(() => (window as any).img.naturalWidth)).toBe(10);
  });
  const snapshotFrame = await traceViewer.snapshotFrame('Evaluate');
  await expect(snapshotFrame.locator('img')).toHaveJSProperty('naturalWidth', 10);
});

test('TV-062 should include metainfo', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await traceViewer.page.getByRole('tab', { name: 'Metadata' }).click();
  const callLine = traceViewer.metadataTab.locator('.call-line');
  await expect(callLine.getByText('start time')).toHaveText(/start time:[\d/,: ]+/);
  await expect(callLine.getByText('duration')).toHaveText(/duration:[\dms]+/);
  await expect(callLine.getByText('engine')).toHaveText(/engine:[\w]+/);
  await expect(callLine.getByText('platform')).toHaveText(/platform:[\w]+/);
  await expect(callLine.getByText('playwright version')).toHaveText(/playwright version:[\w.]+/);
  await expect(callLine.getByText('width')).toHaveText(/width:[\d]+/);
  await expect(callLine.getByText('height')).toHaveText(/height:[\d]+/);
  await expect(callLine.getByText('pages')).toHaveText(/pages:1/);
  await expect(callLine.getByText('actions')).toHaveText(/actions:[\d]+/);
  await expect(callLine.getByText('events')).toHaveText(/events:[\d]+/);
});

test('TV-063 should open v6 trace file', async ({ showTraceViewer, asset }) => {
  const traceViewer = await showTraceViewer(asset('test-trace1.zip'));
  // Same actions from different test runs should not be merged.
  await expect(traceViewer.actionTitles).toHaveText([
    /Before Hooks/,
    /page.goto/, // Legacy trace does not have titles
    /expect.toBe/,
    /After Hooks/,
  ]);
});

test('TV-064 should not crash with broken locator', async ({ page, runAndTrace, server }) => {
  test.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/21832' });
  const traceViewer = await runAndTrace(async () => {
    try {
      await page.locator('[class*=github-btn] a]').click();
    } catch (e) {
    }
  });
  await expect(traceViewer.page).toHaveTitle('Playwright Trace Viewer');
  const header = traceViewer.page.getByText('Playwright', { exact: true });
  await expect(header).toBeVisible();
});

test('TV-065 should serve overridden request', async ({ page, runAndTrace, server }) => {
  server.setRoute('/custom.css', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/css',
    });
    res.end(`body { background: red }`);
  });
  await page.route('**/one-style.css', route => {
    void route.continue({
      url: server.PREFIX + '/custom.css'
    });
  });
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.PREFIX + '/one-style.html');
  });
  // Render snapshot, check expectations.
  const snapshotFrame = await traceViewer.snapshotFrame('Navigate');
  await expect(snapshotFrame.locator('body')).toHaveCSS('background-color', 'rgb(255, 0, 0)');
});

test('TV-066 should display waitForLoadState even if did not wait for it', async ({ runAndTrace, server, page }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.waitForLoadState('load');
    await page.waitForLoadState('load');
  });
  await expect(traceViewer.actionTitles).toHaveText([
    /Navigate/,
    /Wait for load state/,
    /Wait for load state/,
  ]);
});

test('TV-067 should display language-specific locators', async ({ context, page, showTraceViewer }, testInfo) => {
  const zipFile = testInfo.outputPath('trace.zip');
  await context.tracing.start();
  await page.setContent('<button>Submit</button>');
  await page.getByRole('button', { name: 'Submit' }).click();
  await context.tracing.stop({ path: zipFile });

  // The trace has the language of the client that recorded it. Change it to Python.
  const traceDir = testInfo.outputPath('trace');
  await extractZip(zipFile, { dir: traceDir });
  const eventsFile = path.join(traceDir, 'trace.trace');
  const events = await fs.promises.readFile(eventsFile, 'utf8');
  expect(events).toContain('"sdkLanguage":"javascript"');
  await fs.promises.writeFile(eventsFile, events.replace('"sdkLanguage":"javascript"', '"sdkLanguage":"python"'));

  const traceViewer = await showTraceViewer(traceDir);
  await expect(traceViewer.actionTitles).toHaveText([
    /Set content/,
    /Click.*get_by_role\("button", name="Submit"\)/,
  ]);
});

test('TV-068 should pick locator', async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.setContent('<button>Submit</button>');
  });
  const snapshot = await traceViewer.snapshotFrame('Set content');
  await traceViewer.page.getByTitle('Pick locator').click();
  await snapshot.locator('button').click();
  await expect(traceViewer.page.locator('.cm-wrapper').first()).toContainText(`getByRole('button', { name: 'Submit' })`);
  await expect(traceViewer.page.locator('.cm-wrapper').last()).toContainText(`- button "Submit"`);
});

test('TV-069 should generate aria snapshot with unaltered urls', async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.setContent('<a href="https://example.com">Example link</a>');
  });
  const snapshot = await traceViewer.snapshotFrame('Set content');
  await traceViewer.page.getByTitle('Pick locator').click();
  await snapshot.getByRole('link').click();
  await expect(traceViewer.page.locator('.cm-wrapper').last()).toContainText(`
    - link "Example link":
      - /url: https://example.com
  `);
});

test('TV-070 should update highlight when typing locator', async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.setContent('<button>Submit</button>');
  });
  const snapshot = await traceViewer.snapshotFrame('Set content');
  await traceViewer.page.getByText('Locator').click();
  await traceViewer.page.locator('.CodeMirror').first().click();
  await traceViewer.page.keyboard.type('button');

  const buttonBox = roundBox(await snapshot.locator('button').boundingBox());
  await expect(snapshot.locator('x-pw-highlight')).toBeVisible();
  await expect.poll(async () => {
    return roundBox(await snapshot.locator('x-pw-highlight').boundingBox());
  }).toEqual(buttonBox);
});

test('TV-071 should update highlight when typing snapshot', async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.setContent('<button>Submit</button>');
  });
  const snapshot = await traceViewer.snapshotFrame('Set content');
  await traceViewer.page.getByText('Locator').click();
  await traceViewer.page.locator('.CodeMirror').last().click();
  await traceViewer.page.keyboard.type('- button');
  const buttonBox = roundBox(await snapshot.locator('button').boundingBox());
  await expect(snapshot.locator('x-pw-highlight')).toBeVisible();
  await expect.poll(async () => {
    return roundBox(await snapshot.locator('x-pw-highlight').boundingBox());
  }).toEqual(buttonBox);
});

test('TV-072 should open trace-1.31', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(path.join(__dirname, '../assets/trace-1.31.zip'));
  const snapshot = await traceViewer.snapshotFrame('Click');
  await expect(snapshot.locator('[__playwright_target__]')).toHaveText(['Submit']);
});

test('TV-073 should open trace-1.37', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(path.join(__dirname, '../assets/trace-1.37.zip'));
  const snapshot = await traceViewer.snapshotFrame('page.goto');
  await expect(snapshot.locator('div')).toHaveCSS('background-color', 'rgb(255, 0, 0)');

  await traceViewer.showConsoleTab();
  await expect(traceViewer.consoleLineMessages).toHaveText(['hello {foo: bar}']);

  await traceViewer.showNetworkTab();
  await expect(traceViewer.networkRequests).toContainText([
    /index.htmlGET200text\/html/,
    /style.cssGET200x-unknown/
  ]);
});

test('TV-074 should prefer later resource request with the same method', async ({ page, server, runAndTrace }) => {
  const html = `
    <body>
      <script>
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'style.css';
        document.head.appendChild(link);

        if (!window.location.href.includes('reloaded'))
          window.location.href = window.location.href + '?reloaded';
        else
          link.onload = () => fetch('style.css', { method: 'HEAD' });
      </script>
      <div>Hello</div>
    </body>
  `;

  let reloadStartedCallback = () => {};
  const reloadStartedPromise = new Promise<void>(f => reloadStartedCallback = f);
  server.setRoute('/style.css', async (req, res) => {
    if (req.method === 'HEAD') {
      res.statusCode = 200;
      res.end('');
      return;
    }

    // Make sure reload happens before style arrives.
    await reloadStartedPromise;
    res.end('body { background-color: rgb(123, 123, 123) }');
  });
  server.setRoute('/index.html', (req, res) => res.end(html));
  server.setRoute('/index.html?reloaded', (req, res) => {
    reloadStartedCallback();
    res.end(html);
  });

  const traceViewer = await runAndTrace(async () => {
    const headRequest = page.waitForRequest(req => req.url() === server.PREFIX + '/style.css' && req.method() === 'HEAD');
    await page.goto(server.PREFIX + '/index.html');
    await headRequest;
    await page.locator('div').click();
  });
  const frame1 = await traceViewer.snapshotFrame('Navigate');
  await expect(frame1.locator('body')).toHaveCSS('background-color', 'rgb(123, 123, 123)');
  const frame2 = await traceViewer.snapshotFrame('Click');
  await expect(frame2.locator('body')).toHaveCSS('background-color', 'rgb(123, 123, 123)');
});

test('TV-075 should ignore 304 responses', async ({ page, server, runAndTrace }) => {
  const html = `
    <head>
      <link rel=stylesheet href="style.css" />
    </head>
    <body>
      <div>Hello</div>
    </body>
  `;

  server.setRoute('/style.css', async (req, res) => {
    if (req.headers['if-modified-since']) {
      res.statusCode = 304; // not modified
      res.end();
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=31536000, no-cache');
    res.setHeader('Last-Modified', (new Date()).toISOString());
    res.end('body { background-color: rgb(123, 123, 123) }');
  });
  server.setRoute('/index.html', (req, res) => res.end(html));

  const traceViewer = await runAndTrace(async () => {
    const request1 = page.waitForEvent('requestfinished', req => req.url() === server.PREFIX + '/style.css');
    await page.goto(server.PREFIX + '/index.html');
    await request1;
    await page.waitForTimeout(1000);
    const request2 = page.waitForEvent('requestfinished', req => req.url() === server.PREFIX + '/style.css');
    await page.goto(server.PREFIX + '/index.html');
    await request2;
    await page.waitForTimeout(1000);
    await page.locator('div').click();
  });
  const frame = await traceViewer.snapshotFrame('Click');
  await expect(frame.locator('body')).toHaveCSS('background-color', 'rgb(123, 123, 123)');
});

test('TV-076 should pick locator in iframe', async ({ page, runAndTrace, server }) => {
  /*
    iframe[id=frame1]
      div Hello1
      iframe
        div Hello2
        iframe[name=one]
          div HelloNameOne
        iframe[name=two]
          dev HelloNameTwo
  */
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.setContent(`<iframe id=frame1 srcdoc="<div>Hello1</div><iframe srcdoc='<div>Hello2</div><iframe name=one></iframe><iframe name=two></iframe><iframe></iframe>'>">`);
    const frameOne = page.frame({ name: 'one' });
    await frameOne.setContent(`<div>HelloNameOne</div>`);
    const frameTwo = page.frame({ name: 'two' });
    await frameTwo.setContent(`<div>HelloNameTwo</div>`);
    await page.evaluate('2+2');
  });
  const snapshot = await traceViewer.snapshotFrame('Evaluate');

  await traceViewer.page.getByTitle('Pick locator').click();
  const cmWrapper = traceViewer.page.locator('.cm-wrapper').first();

  await snapshot.frameLocator('#frame1').getByText('Hello1').click();
  await expect.soft(cmWrapper).toContainText(`locator('#frame1').contentFrame().getByText('Hello1')`);

  await snapshot.frameLocator('#frame1').frameLocator('iframe').getByText('Hello2').click();
  await expect.soft(cmWrapper).toContainText(`locator('#frame1').contentFrame().locator('iframe').contentFrame().getByText('Hello2')`, { timeout: 0 });

  await snapshot.frameLocator('#frame1').frameLocator('iframe').frameLocator('[name=one]').getByText('HelloNameOne').click();
  await expect.soft(cmWrapper).toContainText(`locator('#frame1').contentFrame().locator('iframe').contentFrame().locator('iframe[name="one"]').contentFrame().getByText('HelloNameOne')`, { timeout: 0 });

  await snapshot.frameLocator('#frame1').frameLocator('iframe').frameLocator('[name=two]').getByText('HelloNameTwo').click();
  await expect.soft(cmWrapper).toContainText(`locator('#frame1').contentFrame().locator('iframe').contentFrame().locator('iframe[name="two"]').contentFrame().getByText('HelloNameTwo')`, { timeout: 0 });
});

test('TV-077 should highlight locator in iframe while typing', async ({ page, runAndTrace, server, platform }) => {
  /*
    iframe[id=frame1]
      div Hello1
      iframe
        div Hello2
        iframe[name=one]
          div HelloNameOne
        iframe[name=two]
          dev HelloNameTwo
  */
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.setContent(`<iframe id=frame1 srcdoc="<div>Hello1</div><iframe srcdoc='<div>Hello2</div><iframe name=one></iframe><iframe name=two></iframe><iframe></iframe>'>">`);
    const frameOne = page.frame({ name: 'one' });
    await frameOne.setContent(`<div>HelloNameOne</div>`);
    const frameTwo = page.frame({ name: 'two' });
    await frameTwo.setContent(`<div>HelloNameTwo</div>`);
    await page.evaluate('2+2');
  });

  const snapshot = await traceViewer.snapshotFrame('Evaluate');
  await traceViewer.page.getByText('Locator').click();
  await traceViewer.page.locator('.CodeMirror').first().click();

  const locators = [{
    text: `locator('#frame1').contentFrame().getByText('Hello1')`,
    element: snapshot.frameLocator('#frame1').locator('div', { hasText: 'Hello1' }),
    highlight: snapshot.frameLocator('#frame1').locator('x-pw-highlight'),
  }, {
    text: `locator('#frame1').contentFrame().locator('iframe').contentFrame().getByText('Hello2')`,
    element: snapshot.frameLocator('#frame1').frameLocator('iframe').locator('div', { hasText: 'Hello2' }),
    highlight: snapshot.frameLocator('#frame1').frameLocator('iframe').locator('x-pw-highlight'),
  }, {
    text: `locator('#frame1').contentFrame().locator('iframe').contentFrame().locator('iframe[name="one"]').contentFrame().getByText('HelloNameOne')`,
    element: snapshot.frameLocator('#frame1').frameLocator('iframe').frameLocator('iframe[name="one"]').locator('div', { hasText: 'HelloNameOne' }),
    highlight: snapshot.frameLocator('#frame1').frameLocator('iframe').frameLocator('iframe[name="one"]').locator('x-pw-highlight'),
  }];

  for (const locator of locators) {
    if (platform === 'darwin')
      await traceViewer.page.keyboard.press('Meta+a');
    else
      await traceViewer.page.keyboard.press('Control+a');
    await traceViewer.page.keyboard.press('Backspace');
    await traceViewer.page.keyboard.type(locator.text);
    const elementBox = await locator.element.boundingBox();
    // The highlight updates asynchronously, and a partly typed locator highlights other elements.
    await expect(async () => {
      const highlightBox = await locator.highlight.boundingBox({ timeout: 1000 });
      expect(Math.abs(elementBox.width - highlightBox.width)).toBeLessThan(5);
      expect(Math.abs(elementBox.height - highlightBox.height)).toBeLessThan(5);
      expect(Math.abs(elementBox.x - highlightBox.x)).toBeLessThan(5);
      expect(Math.abs(elementBox.y - highlightBox.y)).toBeLessThan(5);
    }).toPass();
  }
});

test('TV-078 should preserve noscript when javascript is disabled', async ({ browser, server, showTraceViewer }) => {
  const traceFile = test.info().outputPath('trace.zip');
  const page = await browser.newPage({ javaScriptEnabled: false });
  await page.context().tracing.start({ snapshots: true, screenshots: true, sources: true });
  await page.goto(server.EMPTY_PAGE);
  await page.setContent(`
    <body>
      <noscript>javascript is disabled!</noscript>
    </body>
  `);
  await page.context().tracing.stop({ path: traceFile });
  await page.close();

  const traceViewer = await showTraceViewer(traceFile);
  const frame = await traceViewer.snapshotFrame('Set content');
  await expect(frame.getByText('javascript is disabled!')).toBeVisible();
});

test('TV-079 should remove noscript by default', async ({ browser, server, showTraceViewer, browserType }) => {
  const traceFile = test.info().outputPath('trace.zip');
  const page = await browser.newPage({ javaScriptEnabled: undefined });
  await page.context().tracing.start({ snapshots: true, screenshots: true, sources: true });
  await page.goto(server.EMPTY_PAGE);
  await page.setContent(`
      <noscript>Enable JavaScript to run this app.</noscript>
      <div>Always visible</div>
    `);
  await page.context().tracing.stop({ path: traceFile });
  await page.close();

  const traceViewer = await showTraceViewer(traceFile);
  const frame = await traceViewer.snapshotFrame('Set content');
  await expect(frame.getByText('Always visible')).toBeVisible();
  await expect(frame.getByText('Enable JavaScript to run this app.')).toBeHidden();
});

test('TV-080 should remove noscript when javaScriptEnabled is set to true', async ({ browser, server, showTraceViewer, browserType }) => {
  const traceFile = test.info().outputPath('trace.zip');
  const page = await browser.newPage({ javaScriptEnabled: true });
  await page.context().tracing.start({ snapshots: true, screenshots: true, sources: true });
  await page.goto(server.EMPTY_PAGE);
  await page.setContent(`
    <noscript>Enable JavaScript to run this app.</noscript>
    <div>Always visible</div>
  `);
  await page.context().tracing.stop({ path: traceFile });
  await page.close();

  const traceViewer = await showTraceViewer(traceFile);
  const frame = await traceViewer.snapshotFrame('Set content');
  await expect(frame.getByText('Always visible')).toBeVisible();
  await expect(frame.getByText('Enable JavaScript to run this app.')).toBeHidden();
});

test('TV-081 should open snapshot in new browser context', async ({ browser, page, runAndTrace, server, channel }) => {
  test.skip(channel === 'webkit-wsl', 'Trace Viewer opens via ipv6 address which is not supported in WSL');
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.setContent('hello');
  });
  await traceViewer.snapshotFrame('Set content');
  const popupPromise = traceViewer.page.context().waitForEvent('page');
  await traceViewer.page.getByTitle('Open snapshot in a new tab').click();
  const popup = await popupPromise;

  // doesn't share sw.bundle.js
  const newPage = await browser.newPage();
  await newPage.goto(popup.url());
  await expect(newPage.frameLocator('iframe').getByText('hello')).toBeVisible();
  await newPage.close();
});

test('TV-082 should show similar actions from legacy library-only trace', async ({ showTraceViewer, asset }) => {
  const traceViewer = await showTraceViewer(asset('trace-library-1.46.zip'));
  await traceViewer.showAllActions();
  await expect(traceViewer.actionTitles).toHaveText([
    /page\.setContent/,
    /locator\.getAttribute/,
    /locator\.isVisible.*locator\('div'\)/,
    /locator\.getAttribute/,
    /locator\.isVisible.*locator\('div'\)/,
  ]);
});

function parseMillis(s: string): number {
  const matchMs = s.match(/(\d+)ms/);
  if (matchMs)
    return +matchMs[1];
  const matchSeconds = s.match(/([\d.]+)s/);
  if (!matchSeconds)
    throw new Error('Failed to parse to millis: ' + s);
  return (+matchSeconds[1]) * 1000;
}

test('TV-083 should show correct request start time', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/31133' },
}, async ({ page, runAndTrace, server }) => {
  server.setRoute('/api', (req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('done');
    }, 1100);
  });
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.evaluate(() => {
      return fetch('/api').then(r => r.text());
    });
  });
  await traceViewer.selectAction('Evaluate');
  await traceViewer.showNetworkTab();
  await expect(traceViewer.networkRequests).toContainText([/apiGET200text/]);
  const line = traceViewer.networkRequests.getByText(/apiGET200text/);
  const start = await line.locator('.grid-view-column-start').textContent();
  const duration =  await line.locator('.grid-view-column-duration').textContent();
  expect(parseMillis(duration)).toBeGreaterThan(1000);
  expect(parseMillis(start)).toBeLessThan(1000);
});

test('TV-084 should not record route actions', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/30970' },
}, async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.route('**/*', async route => {
      await route.fulfill({ contentType: 'text/html', body: 'Yo, page!' });
    });
    await page.goto(server.EMPTY_PAGE);
  });

  await expect(traceViewer.actionTitles).toHaveText([
    /Navigate.*\/empty.html/,
  ]);
});

test('TV-085 should not record network actions', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/33558' },
}, async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    let counter = 0;
    page.on('request', async request => {
      await request.allHeaders();
      ++counter;
    });
    page.on('response', async response => {
      await response.text();
      ++counter;
    });
    await page.goto(server.EMPTY_PAGE);
    await expect.poll(() => counter).toBe(2);
  });

  await expect(traceViewer.actionTitles).toHaveText([
    /Navigate.*empty.html/,
  ]);
});

test('TV-086 should show baseURL in metadata pane', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/31847' },
}, async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await traceViewer.selectAction('Evaluate');
  await traceViewer.showMetadataTab();
  await expect(traceViewer.metadataTab).toContainText('baseURL:https://example.com');
});

test('TV-087 should not leak recorders', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/33086' },
}, async ({ showTraceViewer, platform }) => {
  const traceViewer = await showTraceViewer(traceFile);

  const aliveCount = async () => {
    return await traceViewer.page.evaluate(() => {
      const weakSet = (window as any)._weakRecordersForTest || new Set();
      const weakList = [...weakSet];
      const aliveList = weakList.filter(r => !!r.deref());
      return aliveList.length;
    });
  };

  await traceViewer.page.getByRole('tab', { name: 'Locator' }).click();

  const forceRecorder = async (action: string) => {
    const frame = await traceViewer.snapshotFrame(action);

    await test.step(`highlighting "body" in "${action}"`, async () => {
      await traceViewer.page.locator('.CodeMirror').first().click();
      if (platform === 'darwin')
        await traceViewer.page.keyboard.press('Meta+a');
      else
        await traceViewer.page.keyboard.press('Control+a');
      await traceViewer.page.keyboard.press('Backspace');

      await expect(frame.locator('x-pw-highlight')).not.toBeVisible();
      await traceViewer.page.keyboard.type('body');
      await expect(frame.locator('x-pw-highlight')).toBeVisible();
    });

    return frame;
  };

  const frame0 = await traceViewer.snapshotFrame('Set viewport');
  await expect(frame0.locator('body')).toContainText(`Hi, I'm frame`);

  const frame1 = await forceRecorder('Navigate');
  await expect(frame1.locator('body')).toContainText('Hello world');

  const frame2 = await forceRecorder('Evaluate');
  await expect(frame2.locator('button')).toBeVisible();

  await traceViewer.page.requestGC();
  await expect.poll(() => aliveCount()).toBeLessThanOrEqual(2); // two snapshot iframes

  const frame3 = await forceRecorder('Set viewport size');
  await expect(frame3.locator('body')).toContainText(`Hi, I'm frame`);

  const frame4 = await forceRecorder('Navigate');
  await expect(frame4.locator('body')).toContainText('Hello world');

  const frame5 = await forceRecorder('Evaluate');
  await expect(frame5.locator('button')).toBeVisible();

  await traceViewer.page.requestGC();
  await expect.poll(() => aliveCount()).toBeLessThanOrEqual(2); // two snapshot iframes
});

test('TV-088 should serve css without content-type', async ({ page, runAndTrace, server }) => {
  server.setRoute('/one-style.css', (req, res) => {
    res.writeHead(200);
    res.end(`body { background: red }`);
  });
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.PREFIX + '/one-style.html');
  });
  const snapshotFrame = await traceViewer.snapshotFrame('Navigate');
  await expect(snapshotFrame.locator('body')).toHaveCSS('background-color', 'rgb(255, 0, 0)', { timeout: 0 });
});

test('TV-089 canvas disabled title', async ({ runAndTrace, page, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.PREFIX + '/screenshots/canvas.html#canvas-on-edge');
    await rafraf(page, 5);
  });

  const snapshot = await traceViewer.snapshotFrame('Navigate');
  await expect(snapshot.locator('canvas')).toHaveAttribute('title', `Canvas content display is disabled.`);
});

test('TV-090 canvas clipping', async ({ runAndTrace, page, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.PREFIX + '/screenshots/canvas.html#canvas-on-edge');
    await rafraf(page, 5);
  });

  // Enable canvas display
  await traceViewer.showSettings();

  const [msg] = await Promise.all([
    traceViewer.page.waitForEvent('console', { predicate: msg => msg.text().startsWith('canvas drawn:') }),
    traceViewer.displayCanvasContentSetting.click(),
  ]);
  expect(msg.text()).toEqual('canvas drawn: [0,91,11,20]');

  const snapshot = await traceViewer.snapshotFrame('Navigate');
  await expect(snapshot.locator('canvas')).toHaveAttribute('title', `Playwright couldn't capture full canvas contents because it's located partially outside the viewport.`);
});

test('TV-091 canvas clipping in iframe', async ({ runAndTrace, page, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.setContent(`
      <iframe src="${server.PREFIX}/screenshots/canvas.html#canvas-on-edge"></iframe>
    `);
    await page.locator('iframe').contentFrame().locator('canvas').scrollIntoViewIfNeeded();
    await rafraf(page, 5);
  });

  // Enable canvas display
  await traceViewer.showSettings();

  const [msg] = await Promise.all([
    traceViewer.page.waitForEvent('console', { predicate: msg => msg.text().startsWith('canvas drawn:') }),
    traceViewer.displayCanvasContentSetting.click(),
  ]);
  expect(msg.text()).toEqual('canvas drawn: [1,1,11,20]');

  const snapshot = await traceViewer.snapshotFrame('Evaluate');
  const canvas = snapshot.locator('iframe').contentFrame().locator('canvas');
  await expect(canvas).toHaveAttribute('title', 'Canvas contents are displayed on a best-effort basis based on viewport screenshots taken during test execution.');
});

test('TV-092 should show only one pointer with multilevel iframes', async ({ page, runAndTrace, server, browserName, isBidi }) => {
  server.setRoute('/level-0.html', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<iframe src="/level-1.html" style="position: absolute; left: 100px"></iframe>`);
  });
  server.setRoute('/level-1.html', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<iframe src="/level-2.html"></iframe>`);
  });
  server.setRoute('/level-2.html', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<button>Click me</button>`);
  });

  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.PREFIX + '/level-0.html');
    await page.frameLocator('iframe').frameLocator('iframe').locator('button').click({ position: { x: 5, y: 5 } });
  });
  const snapshotFrame = await traceViewer.snapshotFrame('Click');
  await expect.soft(snapshotFrame.locator('x-pw-pointer')).toBeAttached();
  await expect.soft(snapshotFrame.frameLocator('iframe').locator('x-pw-pointer')).not.toBeAttached();
  await expect.soft(snapshotFrame.frameLocator('iframe').frameLocator('iframe').locator('x-pw-pointer')).not.toBeAttached();
});

test('TV-093 should show a popover', async ({ runAndTrace, page, server, platform, browserName, macVersion }) => {
  test.skip(platform === 'darwin' && macVersion === 13 && browserName === 'webkit', 'WebKit on macOS 13.7 reliably fails on this test for some reason');
  const traceViewer = await runAndTrace(async () => {
    await page.setContent(`
      <button popovertarget="pop">Click me</button>
      <article id="pop" popover="auto">
        <div>I'm a popover</div>
      </article>
    `);
    await page.getByRole('button').click();
    await expect(page.locator('div')).toBeVisible();
  });

  const snapshot = await traceViewer.snapshotFrame('Expect');
  const popover = snapshot.locator('#pop');
  await expect.poll(() => popover.evaluate(e => e.matches(':popover-open'))).toBe(true);
});

test('TV-094 should show a modal dialog', async ({ runAndTrace, page, platform, browserName, macVersion }) => {
  test.skip(platform === 'darwin' && macVersion === 13 && browserName === 'webkit', 'WebKit on macOS 13.7 reliably fails on this test for some reason');
  const traceViewer = await runAndTrace(async () => {
    await page.setContent(`
      <button>Show the dialog</button>
      <dialog>
        <p>This is a modal dialog</p>
      </dialog>
      <script>
        document.querySelector('button').addEventListener('click', () => {
          document.querySelector('dialog').showModal();
        });
      </script>
    `);
    await page.getByRole('button').click();
    await expect(page.locator('p')).toBeVisible();
  });

  const snapshot = await traceViewer.snapshotFrame('Expect');
  const dialog = snapshot.locator('dialog');
  await expect.poll(() => dialog.evaluate(e => e.matches(':open'))).toBe(true);
  await expect.poll(() => dialog.evaluate(e => e.matches(':modal'))).toBe(true);
});

test('TV-095 should open settings dialog', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await traceViewer.selectAction('Navigate');
  await traceViewer.showSettings();
  await expect(traceViewer.settingsDialog).toBeVisible();
});

test('TV-096 should toggle theme color', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await traceViewer.selectAction('Navigate');
  await traceViewer.showSettings();

  await expect(traceViewer.themeSetting).toHaveValue('system');

  await traceViewer.themeSetting.selectOption('Dark mode');
  await expect(traceViewer.themeSetting).toHaveValue('dark-mode');
  await expect(traceViewer.page.locator('html')).toHaveClass('dark-mode');

  await traceViewer.themeSetting.selectOption('Light mode');
  await expect(traceViewer.themeSetting).toHaveValue('light-mode');
  await expect(traceViewer.page.locator('html')).toHaveClass('light-mode');
});

test('TV-097 should reflect system color scheme changes in document theme', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(traceFile);
  await traceViewer.selectAction('Navigate');

  await expect(traceViewer.page.locator('html')).toHaveClass('light-mode');

  await traceViewer.page.emulateMedia({ colorScheme: 'dark' });
  await expect(traceViewer.page.locator('html')).toHaveClass('dark-mode');

  await traceViewer.page.emulateMedia({ colorScheme: 'no-preference' });
  await expect(traceViewer.page.locator('html')).toHaveClass('light-mode');
});

test('TV-098 should toggle canvas rendering', async ({ runAndTrace, page }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(`data:text/html,<!DOCTYPE html><body><div>Hello world</div><canvas /></body>`);
    await page.goto(`data:text/html,<!DOCTYPE html><body><div>Hello world</div></body>`);
  });

  let snapshotRequestPromise = traceViewer.page.waitForRequest(request => request.url().includes('/snapshot/'));

  // Click on the action with a canvas snapshot
  await traceViewer.selectAction('Navigate', 0);

  let snapshotRequest = await snapshotRequestPromise;

  expect(snapshotRequest.url()).not.toContain('shouldPopulateCanvasFromScreenshot');

  await traceViewer.showSettings();

  await expect(traceViewer.displayCanvasContentSetting).toBeChecked({ checked: false });
  await traceViewer.displayCanvasContentSetting.click();
  await expect(traceViewer.displayCanvasContentSetting).toBeChecked({ checked: true });

  // Deselect canvas
  await traceViewer.selectAction('Navigate', 1);

  snapshotRequestPromise = traceViewer.page.waitForRequest(request => request.url().includes('/snapshot/'));

  // Select canvas again
  await traceViewer.selectAction('Navigate', 0);

  snapshotRequest = await snapshotRequestPromise;

  expect(snapshotRequest.url()).toContain('shouldPopulateCanvasFromScreenshot');
});

test('TV-099 should display aria mode', async ({ runAndTrace, page }) => {
  let buttonBox: { x: number, y: number, width: number, height: number };
  const traceViewer = await runAndTrace(async () => {
    await page.setContent('<!DOCTYPE html><button>Click me</button>');
    buttonBox = (await page.locator('button').boundingBox())!;
    await page.locator('button').click();
    await page.locator('button').press('Enter');
  }, { snapshots: { dom: true, aria: true, screen: true } });

  await traceViewer.showSettings();
  await expect(traceViewer.displayAriaSetting).toBeChecked({ checked: false });
  await traceViewer.displayAriaSetting.click();
  await expect(traceViewer.displayAriaSetting).toBeChecked({ checked: true });

  await traceViewer.selectAction('Click');
  const ariaModeView = traceViewer.page.locator('.aria-mode-view');
  await expect(ariaModeView.locator('img')).toBeVisible();
  await expect(ariaModeView).toContainText('button "Click me"');

  // The screenshot is scaled to fit into the available area.
  const imgBox = (await ariaModeView.locator('img').boundingBox())!;
  const scale = imgBox.width / page.viewportSize()!.width;
  const toImage = (point: { x: number, y: number }) => ({ x: imgBox.x + point.x * scale, y: imgBox.y + point.y * scale });

  // Hovering an aria node highlights its box on the screenshot, scaled to match the image.
  const highlight = ariaModeView.locator('.aria-mode-highlight');
  await expect(highlight).not.toBeVisible();
  await ariaModeView.locator('.aria-mode-line', { hasText: 'button "Click me"' }).hover();
  await expect(highlight).toBeVisible();
  {
    const highlightBox = (await highlight.boundingBox())!;
    const expected = toImage(buttonBox!);
    expect(Math.abs(highlightBox.x - expected.x)).toBeLessThan(2);
    expect(Math.abs(highlightBox.y - expected.y)).toBeLessThan(2);
    expect(Math.abs(highlightBox.width - buttonBox!.width * scale)).toBeLessThan(2);
    expect(Math.abs(highlightBox.height - buttonBox!.height * scale)).toBeLessThan(2);
  }
  await ariaModeView.locator('img').hover();
  await expect(highlight).not.toBeVisible();

  // The action point and the target box are rendered on the "Action" screenshot.
  const actionPoint = ariaModeView.locator('.aria-mode-action-point');
  const actionHighlight = ariaModeView.locator('.aria-mode-action-highlight');
  await expect(actionPoint).toBeVisible();
  await expect(actionHighlight).toBeVisible();
  {
    const pointBox = (await actionPoint.boundingBox())!;
    const expected = toImage({ x: buttonBox!.x + buttonBox!.width / 2, y: buttonBox!.y + buttonBox!.height / 2 });
    expect(Math.abs(pointBox.x + pointBox.width / 2 - expected.x)).toBeLessThan(2);
    expect(Math.abs(pointBox.y + pointBox.height / 2 - expected.y)).toBeLessThan(2);
    const actionHighlightBox = (await actionHighlight.boundingBox())!;
    const expectedBox = toImage(buttonBox!);
    expect(Math.abs(actionHighlightBox.x - expectedBox.x)).toBeLessThan(2);
    expect(Math.abs(actionHighlightBox.y - expectedBox.y)).toBeLessThan(2);
    expect(Math.abs(actionHighlightBox.width - buttonBox!.width * scale)).toBeLessThan(2);
    expect(Math.abs(actionHighlightBox.height - buttonBox!.height * scale)).toBeLessThan(2);
  }

  // Keyboard actions have no point, but still highlight the target box.
  await traceViewer.selectAction('Press');
  await expect(actionHighlight).toBeVisible();
  await expect(actionPoint).not.toBeVisible();
  {
    const actionHighlightBox = (await actionHighlight.boundingBox())!;
    const expectedBox = toImage(buttonBox!);
    expect(Math.abs(actionHighlightBox.x - expectedBox.x)).toBeLessThan(2);
    expect(Math.abs(actionHighlightBox.y - expectedBox.y)).toBeLessThan(2);
    expect(Math.abs(actionHighlightBox.width - buttonBox!.width * scale)).toBeLessThan(2);
    expect(Math.abs(actionHighlightBox.height - buttonBox!.height * scale)).toBeLessThan(2);
  }
  await traceViewer.selectAction('Click');

  // The "Before" tab shows the state before the click, without the action point.
  await traceViewer.selectSnapshot('Before');
  await expect(ariaModeView.locator('img')).toBeVisible();
  await expect(ariaModeView).toContainText('button "Click me"');
  await expect(actionPoint).not.toBeVisible();
  await expect(actionHighlight).not.toBeVisible();

  // Toggling the setting off restores the DOM snapshot.
  await traceViewer.showSettings();
  await traceViewer.displayAriaSetting.click();
  await expect(ariaModeView).not.toBeVisible();
  await expect(traceViewer.snapshotContainer).toBeVisible();
});

test('TV-100 should disable aria setting when there are no aria snapshots', async ({ runAndTrace, page }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.setContent('<!DOCTYPE html><button>Click me</button>');
    await page.locator('button').click();
  }, { snapshots: { dom: true } });

  await traceViewer.selectAction('Click');
  await expect(traceViewer.snapshotContainer).toBeVisible();

  await traceViewer.showSettings();
  await expect(traceViewer.displayAriaSetting).toBeDisabled();
  await expect(traceViewer.displayAriaSetting).toBeChecked({ checked: false });
});

test('TV-101 should force aria mode when there are no dom snapshots', async ({ runAndTrace, page }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.setContent('<!DOCTYPE html><button>Click me</button>');
    await page.locator('button').click();
  }, { snapshots: { aria: true, screen: true } });

  await traceViewer.selectAction('Click');
  await expect(traceViewer.page.locator('.aria-mode-view')).toContainText('button "Click me"');

  await traceViewer.showSettings();
  await expect(traceViewer.displayAriaSetting).toBeDisabled();
  await expect(traceViewer.displayAriaSetting).toBeChecked({ checked: true });
});

// A hosted viewer is a folder with static files, for example https://trace.playwright.dev.
function hostedViewerURL(server: TestServer) {
  const folder = path.join(__dirname, '../../packages/playwright-core/lib/vite/traceViewer');
  for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile())
      continue;
    const file = path.join(entry.parentPath, entry.name);
    server.setRoute('/hosted-viewer/' + path.relative(folder, file).replaceAll(path.sep, '/'), (req, res) => server.serveFile(req, res, file));
  }
  return server.PREFIX + '/hosted-viewer/index.html';
}

test('TV-102 should notify parent when ready to receive messages', async ({ browser, server }) => {
  const traceViewerURL = hostedViewerURL(server);
  await using context = await browser.newContext();
  const host = await context.newPage();
  await host.goto(server.CROSS_PROCESS_PREFIX + '/empty.html');

  const readyMessage = await host.evaluate(traceViewerURL => {
    return new Promise(resolve => {
      const traceViewerOrigin = new URL(traceViewerURL).origin;
      const iframe = document.createElement('iframe');
      function onMessage(event: MessageEvent) {
        if (event.origin !== traceViewerOrigin)
          return;
        if (event.source !== iframe.contentWindow)
          return;
        if (event.data?.method !== 'ready')
          return;
        window.removeEventListener('message', onMessage);
        iframe.remove();
        resolve(event.data);
      }
      window.addEventListener('message', onMessage);
      iframe.src = traceViewerURL;
      document.body.appendChild(iframe);
    });
  }, traceViewerURL);

  expect(readyMessage).toEqual({ method: 'ready' });
});

test('TV-103 should render blob trace received from opener', async ({ browser, server }) => {
  const traceViewerURL = hostedViewerURL(server);
  await using context = await browser.newContext();
  const opener = await context.newPage();
  await opener.goto(server.CROSS_PROCESS_PREFIX + '/empty.html');

  const [popup] = await Promise.all([
    opener.waitForEvent('popup'),
    opener.evaluate(({ traceViewerURL, trace }) => {
      return new Promise<void>(resolve => {
        const traceViewerOrigin = new URL(traceViewerURL).origin;
        function onMessage(event: MessageEvent) {
          if (event.origin !== traceViewerOrigin)
            return;
          const target = traceViewerWindow;
          if (!target || event.source !== target)
            return;
          if (event.data?.method !== 'ready')
            return;
          window.removeEventListener('message', onMessage);
          const uint8Array = Uint8Array.from(atob(trace), c => c.charCodeAt(0));
          target.postMessage({
            method: 'load',
            params: {
              trace: new Blob([uint8Array], { type: 'application/zip' }),
            }
          }, traceViewerOrigin);
          resolve();
        }
        window.addEventListener('message', onMessage);
        const traceViewerWindow = window.open(traceViewerURL);
        if (!traceViewerWindow) {
          window.removeEventListener('message', onMessage);
          throw new Error('Failed to open Trace Viewer');
        }
      });
    }, { traceViewerURL, trace: fs.readFileSync(traceFile, 'base64') }),
  ]);

  await expect(popup.locator('.drop-target')).not.toBeVisible();
  await expect(popup.locator('.action-title')).toHaveText([
    /Create page/,
    /Navigate.*data:/,
    /toHaveTitle/,
    /toHaveURL/,
    /Set content/,
    /toHaveText.*locator/,
    /toBeHidden.*getByTestId/,
    /toBeHidden.*getByTestId/,
    /Evaluate/,
    /Evaluate/,
    /Click.*getByText\('Click'\)/,
    /Wait for navigation/,
    /Wait for event "response"/,
    /Wait for timeout/,
    /Navigate.*\/frames\/frame.html/,
    /Set viewport size/,
    /Hover/,
    /Close page/,
  ]);
});

test("TV-104 shouldn't render not-blob trace received from message", async ({ page: opener, server }) => {
  const traceViewerURL = hostedViewerURL(server);
  await opener.goto(server.CROSS_PROCESS_PREFIX + '/empty.html');
  const [popup] = await Promise.all([
    opener.waitForEvent('popup'),
    // Before this message, the viewer ignores all traces.
    opener.evaluate(traceViewerURL => new Promise<void>(resolve => {
      window.addEventListener('message', event => {
        if (event.data?.method === 'ready')
          resolve();
      });
      window.open(traceViewerURL);
    }), traceViewerURL),
  ]);

  await expect(popup.locator('.drop-target')).toBeVisible();
  await expect(popup.locator('.action-title')).not.toBeVisible();

  await popup.evaluate(trace => {
    window.postMessage({
      method: 'load',
      params: {
        trace,
      }
    }, '*');
  }, fs.readFileSync(traceFile, 'base64'));

  await expect(popup.locator('.drop-target')).toBeVisible();
  await expect(popup.locator('.action-title')).not.toBeVisible();
});

test('TV-105 should not trip over complex urls in style tags', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/35681' },
}, async ({ runAndTrace, page }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.setContent(`
      <html>
        <head>
          <style>
          </style>
        </head>
        <body>
          <div>hello</div>
          <span>world</span>
        </body>
      </html>
    `);
    const css = `
      div {
        background-image: url(   'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><style>.cls-1{fill:none}</style></defs><title>Custom Title</title><polyline class="cls-1" points="1 2 3 4"/></svg>');
        color: rgb(1, 2, 3);
      }
      span {
        color: rgb(4, 5, 6);
        background-image: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><defs><style>.cls-1{fill:none}</style></defs><title>Custom Title</title><polyline class='cls-1' points='1 2 3 4'/></svg>" );
      }
    `;
    await page.evaluate(css => document.querySelector('style').textContent = css, css);
  });

  const snapshot = await traceViewer.snapshotFrame('Evaluate');
  // Just "hello world", no gibberish from the <style>.
  await expect(snapshot.locator('body')).toHaveText('hello world');
  await expect(snapshot.locator('div')).toHaveCSS('color', 'rgb(1, 2, 3)');
  await expect(snapshot.locator('span')).toHaveCSS('color', 'rgb(4, 5, 6)');
});

test('TV-106 should render locator descriptions', async ({ runAndTrace, page }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.setContent('<input type="text" />');
    await page.locator('input').describe('custom').click();
    await page.locator('input').describe('custom').first().click();
  });

  await expect(traceViewer.page).toMatchAriaSnapshot(`
    - treeitem /Click.*custom/
    - treeitem /Click.*input.*first/
  `);
});

test('TV-107 should load trace from HTTP with progress indicator', async ({ showTraceViewer, server }) => {
  const [traceViewer, res] = await Promise.all([
    showTraceViewer(server.PREFIX),
    new Promise<http.ServerResponse>(resolve => {
      server.setRoute('/', (req, res) => resolve(res));
    }),
  ]);

  const file = await fs.promises.readFile(traceFile);

  const dialog = traceViewer.page.locator('dialog', { hasText: 'Loading' });

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Length', file.byteLength);
  res.writeHead(200);
  // Should become visible after ~200ms
  await expect(dialog).toBeVisible();

  res.end(file);
  await expect(dialog).not.toBeVisible();
  await expect(traceViewer.actionTitles).toContainText([/Create page/]);
});

test('TV-108 should filter actions', async ({ runAndTrace, page }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.route('**/*', async route => {
      await route.fulfill({ contentType: 'text/html', body: '<input type=checkbox checked>' });
    });
    await page.goto('https://does.not.exist');
    await page.locator('input').getAttribute('checked');
    await expect(page.locator('input')).toBeChecked();
  });

  await expect(traceViewer.actionTitles).toHaveText([
    /Navigate/,
    /Expect "toBeChecked"/,
  ]);
  await expect(traceViewer.page.getByText('3 hidden', { exact: true })).toBeVisible();

  await traceViewer.page.getByRole('button', { name: 'Filter actions' }).click();
  await expect(traceViewer.page).toMatchAriaSnapshot(`
    - dialog:
      - checkbox "Getters 1"
      - checkbox "Network routes 2"
      - checkbox "Configuration"
  `);

  await traceViewer.page.locator('.setting').getByText('Getters').click();
  await expect(traceViewer.actionTitles).toHaveText([
    /Navigate/,
    /Get attribute "checked"/,
    /Expect "toBeChecked"/,
  ]);
  await expect(traceViewer.page.getByText('2 hidden', { exact: true })).toBeVisible();

  await traceViewer.page.locator('.setting').getByText('Network routes').click();
  await expect(traceViewer.actionTitles).toHaveText([
    /Route requests/,
    /Navigate/,
    /Fulfill request/,
    /Get attribute "checked"/,
    /Expect "toBeChecked"/,
  ]);
});

test.describe(() => {
  // NOTE: In Firefox/WebKit, history.pushState() requires a SecureContext.
  // On http/about:blank it throws "The operation is insecure".
  test.use({ ignoreHTTPSErrors: true });

  test('TV-109 should handle failed snapshots due to dialog', async ({ page, httpsServer, runAndTrace }) => {
    const traceViewer = await runAndTrace(async () => {
      await page.goto(httpsServer.EMPTY_PAGE);
      await page.setContent(`
        <head>
          <style>
            button { color: red; }
          </style>
        </head>
        <body>
          <button>Click me</button>
          <script>
            const button = document.querySelector('button');
            window.history.pushState({ page: 'stay' }, '', window.location.href);
            window.addEventListener('popstate', () => {
              if (window.confirm('ready?'))
                button.textContent = 'Clicked';
            });
          </script>
        </body>
      `);
      let dialogMessage = '';
      page.on('dialog', async dialog => {
        dialogMessage = dialog.message();
        await dialog.accept();
      });
      await page.goBack();
      await expect.poll(() => dialogMessage).toBe('ready?');
      await expect(page.getByRole('button')).toHaveText('Clicked');
    });

    const frame = await traceViewer.snapshotFrame('Expect');
    await expect(frame.getByRole('button')).toHaveCSS('color', 'rgb(255, 0, 0)');
  });
});

test('TV-110 should survive service worker restart', async ({ page, runAndTrace, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.setContent('Old world');
    await page.evaluate(() => document.body.textContent = 'New world');
  });
  const snapshot1 = await traceViewer.snapshotFrame('Evaluate');
  await expect(snapshot1.locator('body')).toHaveText('New world');

  const status = await traceViewer.page.evaluate(async () => {
    const response = await fetch('restartServiceWorker');
    return response.status;
  });
  expect(status).toBe(200);

  const snapshot2 = await traceViewer.snapshotFrame('Set content');
  await expect(snapshot2.locator('body')).toHaveText('Old world');
});

test('TV-111 should not navigate on anchor clicks', async ({ runAndTrace, page, server }) => {
  const url = server.EMPTY_PAGE;
  const traceViewer = await runAndTrace(async () => {
    // An invalid custom element name must not stop the snapshot script before it guards the links.
    await page.setContent(`
      <body __playwright_custom_elements__="not a valid name">
        <a href="${url}">link1</a>
        <a href="${url}" target="_blank">link2</a>
        <a href="${url}" target="_top">link3</a>
        <map name="map"><area href="${url}" alt="link4" shape="default"></map>
        <img usemap="#map" width="100" height="100">
      </body>
    `);
  });
  const snapshot = await traceViewer.snapshotFrame('Set content');
  const frame = await snapshot.owner().elementHandle().then(handle => handle.contentFrame());

  const checkLink = async (name: string) => {
    let newPageOpened = false;
    traceViewer.page.context().on('page', () => {
      newPageOpened = true;
    });
    await snapshot.getByRole('link', { name }).click();
    // A middle click opens a link in a new tab.
    await snapshot.getByRole('link', { name }).click({ button: 'middle' });
    await traceViewer.page.waitForTimeout(500);
    await expect(traceViewer.page).not.toHaveURL(url, { timeout: 500 });
    expect(frame.url()).not.toBe(url);
    expect(newPageOpened).toBe(false);
  };

  await checkLink('link1');
  await checkLink('link2');
  await checkLink('link3');

  await snapshot.locator('area').dispatchEvent('click');
  await traceViewer.page.waitForTimeout(500);
  expect(frame.url()).not.toBe(url);
});

test('TV-112 should respect CSSOM changes', async ({ runAndTrace, page, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.setContent('<style>button { color: red; }</style><button>Hello</button>');
    await page.evaluate(() => { (document.styleSheets[0].cssRules[0] as any).style.color = 'blue'; });

    await page.setContent('<style>@media { button { color: red; } }</style><button>Hello</button>');
    await page.evaluate(() => {
      window['rule'] = document.styleSheets[0].cssRules[0];
      void 0;
    });
    await page.evaluate(() => { window['rule'].cssRules[0].style.color = 'black'; });
    await page.evaluate(() => { window['rule'].insertRule('button:not(.disabled) { color: green; }', 1); });

    await page.route('**/style.css', route => {
      route.fulfill({ body: 'button { color: red; }', }).catch(() => {});
    });
    await page.goto(server.EMPTY_PAGE);
    await page.setContent('<link rel="stylesheet" href="style.css"><button>Hello</button>');
    await page.evaluate(() => { (document.styleSheets[0].cssRules[0] as any).style.color = 'blue'; });
    await page.evaluate(() => '1 + 1');
    await page.evaluate(() => { document.styleSheets[0].disabled = true; });
  });

  const frame1 = await traceViewer.snapshotFrame('Set content', 0);
  await expect(frame1.locator('button')).toHaveCSS('color', 'rgb(255, 0, 0)');
  const frame2 = await traceViewer.snapshotFrame('Evaluate', 0);
  await expect(frame2.locator('button')).toHaveCSS('color', 'rgb(0, 0, 255)');

  const frame3 = await traceViewer.snapshotFrame('Set content', 1);
  await expect(frame3.locator('button')).toHaveCSS('color', 'rgb(255, 0, 0)');
  const frame4 = await traceViewer.snapshotFrame('Evaluate', 2);
  await expect(frame4.locator('button')).toHaveCSS('color', 'rgb(0, 0, 0)');
  const frame5 = await traceViewer.snapshotFrame('Evaluate', 3);
  await expect(frame5.locator('button')).toHaveCSS('color', 'rgb(0, 128, 0)');

  const frame6 = await traceViewer.snapshotFrame('Set content', 2);
  await expect(frame6.locator('button')).toHaveCSS('color', 'rgb(255, 0, 0)');
  const frame7 = await traceViewer.snapshotFrame('Evaluate', 4);
  await expect(frame7.locator('button')).toHaveCSS('color', 'rgb(0, 0, 255)');
  const frame8 = await traceViewer.snapshotFrame('Evaluate', 5);
  await traceViewer.page.waitForTimeout(1000); // give it time to render wrong color
  await expect(frame8.locator('button')).toHaveCSS('color', 'rgb(0, 0, 255)');
  const frame9 = await traceViewer.snapshotFrame('Evaluate', 6);
  await expect(frame9.locator('button')).toHaveCSS('color', 'rgb(0, 0, 0)');
});

test('TV-113 should preserve custom doctype', async ({ runAndTrace, page }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.setContent('<!DOCTYPE foo><body>hi</body>');
  });
  const frame = await traceViewer.snapshotFrame('Set content');
  await expect.poll(() => frame.locator('body').evaluate(() => document.doctype.name)).toBe('foo');
});

test('TV-114 should replace meta charset attr that specifies charset', async ({ runAndTrace, page, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.setContent('<meta charset="shift-jis" />');
  });
  const frame = await traceViewer.snapshotFrame('Set content');
  await expect.poll(() => frame.locator('body').evaluate(() => document.querySelector('meta')?.outerHTML.toLowerCase())).toBe('<meta charset="utf-8">');
});

test('TV-115 should replace meta content attr that specifies charset', async ({ runAndTrace, page, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.setContent('<meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS">');
  });
  const frame = await traceViewer.snapshotFrame('Set content');
  await expect.poll(() => frame.locator('body').evaluate(() => document.querySelector('meta')?.outerHTML.toLowerCase())).toBe('<meta http-equiv="content-type" content="text/html; charset=utf-8">');
});

test('TV-116 should drop meta http-equiv refresh during recording', async ({ runAndTrace, page, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    // Use a very large delay so the recorded page does not actually navigate before the snapshot is taken.
    await page.setContent(`
      <head>
        <meta http-equiv="refresh" content="999999; url=https://example.com/evil">
      </head>
      <body><div>safe</div></body>
    `);
  });
  const frame = await traceViewer.snapshotFrame('Set content');
  await expect(frame.locator('div')).toHaveText('safe');
  // Refresh META must be stripped from the snapshot, so the iframe is not navigated.
  await expect.poll(() => frame.locator('head').evaluate(head => head.querySelector('meta[http-equiv]')?.outerHTML.toLowerCase() ?? '')).toBe('');
  // The trace viewer top-level title and body must remain untouched.
  await expect(traceViewer.page).toHaveTitle(/Playwright Trace Viewer/);
  await expect(traceViewer.page.locator('body')).not.toHaveAttribute('data-pwned', /.*/);
});

test('TV-117 should neutralize meta http-equiv refresh during rendering', async ({ runAndTrace, page, server }) => {
  // Inject a META refresh directly via DOM manipulation that bypasses the
  // recording-time strip (so this test specifically validates the renderer-side defense).
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.evaluate(() => {
      const meta = document.createElement('meta');
      meta.setAttribute('http-equiv', 'refresh');
      meta.setAttribute('content', '999999; url=https://example.com/evil');
      document.head.appendChild(meta);
      const div = document.createElement('div');
      div.textContent = 'safe';
      document.body.appendChild(div);
    });
  });
  const frame = await traceViewer.snapshotFrame('Evaluate');
  await expect(frame.locator('div')).toHaveText('safe');
  // Even if a META refresh is in the recorded snapshot, the renderer must
  // neutralize the http-equiv and content attributes so it has no effect.
  await expect.poll(() => frame.locator('head').evaluate(head => !!head.querySelector('meta[http-equiv="refresh"]'))).toBe(false);
  await expect(traceViewer.page).toHaveTitle(/Playwright Trace Viewer/);
});

test('TV-139 should not render link resource hints', async ({ runAndTrace, page, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.evaluate(prefix => {
      for (const rel of ['prerender', 'prefetch', 'preload', 'modulepreload', 'preconnect', 'dns-prefetch', 'icon']) {
        const link = document.createElement('link');
        link.rel = rel;
        link.as = 'fetch';
        link.href = `${prefix}/hint-${rel}`;
        document.head.appendChild(link);
      }
      const div = document.createElement('div');
      div.textContent = 'safe';
      document.body.appendChild(div);
    }, server.CROSS_PROCESS_PREFIX);
  });
  const frame = await traceViewer.snapshotFrame('Evaluate');
  await expect(frame.locator('div')).toHaveText('safe');
  // The recorder drops the hints, and the renderer disables the rel of what is left.
  await expect(frame.locator('link[rel]')).toHaveCount(0);
});

test('TV-118 snapshots should be served with a script-src policy', async ({ runAndTrace, page, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.setContent('<div>hello</div>');
  });
  const frame = await traceViewer.snapshotFrame('Set content');
  await expect(frame.locator('div')).toHaveText('hello');
  const scripted = await frame.locator('body').evaluate(body => {
    const script = body.ownerDocument.createElement('script');
    script.textContent = `document.body.setAttribute('data-scripted', 'yes')`;
    body.appendChild(script);
    return body.getAttribute('data-scripted');
  });
  expect(scripted).toBe(null);
});

test('TV-119 snapshot iframes should be sandboxed', async ({ runAndTrace, page, server }) => {
  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await page.setContent('<div>hello</div>');
  });
  await traceViewer.snapshotFrame('Set content');
  const sandboxValues = await traceViewer.page.locator('iframe[name=snapshot]').evaluateAll(frames => frames.map(f => f.getAttribute('sandbox')));
  for (const value of sandboxValues) {
    expect(value).toBeTruthy();
    expect(value).toContain('allow-same-origin');
    expect(value).toContain('allow-scripts');
  }
});

test('TV-120 should capture iframe with srcdoc', async ({ page, server, runAndTrace }) => {
  await page.route('**/empty.html', route => {
    void route.fulfill({
      body: `<iframe srcdoc="<button>Hello iframe</button>"></iframe>`,
      contentType: 'text/html'
    }).catch(() => {});
  });

  const traceViewer = await runAndTrace(async () => {
    await page.goto(server.EMPTY_PAGE);
    await expect(page.frameLocator('iframe').locator('button')).toHaveText('Hello iframe');
    await page.evaluate('2+2');
  });

  const frame = await traceViewer.snapshotFrame('Evaluate');
  await expect(frame.frameLocator('iframe').getByRole('button')).toHaveText('Hello iframe');
});

test('TV-121 should render snapshots from the second chunk', async ({ context, page, server, showTraceViewer }, testInfo) => {
  await context.tracing.start({ screenshots: true, snapshots: true });
  await page.goto(server.EMPTY_PAGE);
  await page.setContent('<button>Click</button>');

  await context.tracing.startChunk();
  await page.click('"Click"');
  await context.tracing.stopChunk({ path: testInfo.outputPath('trace1.zip') });

  await context.tracing.startChunk();
  await page.hover('"Click"');
  await context.tracing.stopChunk({ path: testInfo.outputPath('trace2.zip') });

  // Snapshots in the second chunk must be self-contained and not reference
  // snapshot state from the first chunk.
  const traceViewer = await showTraceViewer(testInfo.outputPath('trace2.zip'));
  const frame = await traceViewer.snapshotFrame('Hover');
  await expect(frame.locator('button')).toHaveText('Click');
});

test('TV-122 take trace paths via stdin', async ({ showTraceViewer }) => {
  const traceViewer = await showTraceViewer(undefined, { stdin: true });
  await expect(traceViewer.page).toHaveTitle('Playwright Trace Viewer');
  traceViewer.process.write(traceFile);
  await expect(traceViewer.actionTitles).toContainText([
    /Create page/,
  ]);
});

test('TV-141 show-trace should refuse unknown host names on all interfaces', async ({ childProcess }) => {
  const cp = childProcess({
    command: ['node', path.join(__dirname, '../../packages/playwright-core/cli.js'), 'show-trace', '--host=0.0.0.0', '--port=0', '--allowed-hosts=devbox', traceFile],
  });
  await cp.waitForOutput('Listening on');
  const port = cp.output.match(/Listening on http:\/\/[^:]+:(\d+)/)![1];
  const status = async (host: string) => await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, headers: { host } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  // The root redirects to the viewer.
  expect(await status(`localhost:${port}`)).toBe(302);
  expect(await status(`devbox:${port}`)).toBe(302);
  expect(await status(`evil.com:${port}`)).toBe(403);
});

test('TV-142 should not load viewer files in pages of a different origin', async ({ showTraceViewer, server }) => {
  const { page } = await showTraceViewer(traceFile);
  await expect(page).toHaveTitle('Playwright Trace Viewer');
  const url = new URL('sw.bundle.js', page.url()).toString();
  const loadScript = () => page.evaluate(url => new Promise(f => {
    const script = document.createElement('script');
    script.onload = () => f('loaded');
    script.onerror = () => f('error');
    script.src = url;
    document.head.appendChild(script);
  }), url);
  expect(await loadScript()).toBe('loaded');
  await page.goto(server.EMPTY_PAGE);
  expect(await loadScript()).toBe('error');
});

// The server gives the viewer for more than one form of its address.
for (const pathname of ['/trace/index.html', '/trace//index.html', '/trace../traceViewer/index.html']) {
  test(`TV-143 local viewer should not take a trace from another page at ${pathname}`, async ({ page: opener, server, showTraceViewer }) => {
    const { page } = await showTraceViewer(undefined, { host: 'localhost' });
    const traceViewerURL = new URL(page.url()).origin + pathname;
    await opener.goto(server.EMPTY_PAGE);
    const [popup] = await Promise.all([
      opener.waitForEvent('popup'),
      opener.evaluate(traceViewerURL => {
        const messages: any[] = (window as any).messages = [];
        window.addEventListener('message', event => messages.push(event.data));
        (window as any).viewer = window.open(traceViewerURL);
      }, traceViewerURL),
    ]);
    await expect(popup.locator('.drop-target')).toBeVisible();
    await popup.waitForLoadState('networkidle');

    await opener.evaluate(trace => {
      const uint8Array = Uint8Array.from(atob(trace), c => c.charCodeAt(0));
      (window as any).viewer.postMessage({
        method: 'load',
        params: {
          trace: new Blob([uint8Array], { type: 'application/zip' }),
        }
      }, '*');
    }, fs.readFileSync(traceFile, 'base64'));
    await rafraf(popup, 5);
    await expect(popup.locator('.drop-target')).toBeVisible();
    // The viewer adds the trace to its address when it takes one.
    await expect(popup).toHaveURL(traceViewerURL);
    expect(await opener.evaluate(() => (window as any).messages)).toEqual([]);
  });
}

test('TV-144 show-trace should not serve UI mode', async ({ showTraceViewer }) => {
  const { page } = await showTraceViewer(undefined, { host: 'localhost' });
  const { origin } = new URL(page.url());
  expect((await fetch(origin + '/trace/index.html')).status).toBe(200);
  expect((await fetch(origin + '/trace/uiMode.html')).status).toBe(404);
  expect((await fetch(origin + '/ui/')).status).toBe(404);
});
