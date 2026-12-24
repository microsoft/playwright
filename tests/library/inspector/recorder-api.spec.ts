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

import { test, expect } from './inspectorTest';

import type { Page } from '@playwright/test';
import type * as actions from '@isomorphic/codegen/actions';
import type { BrowserContextInternalApi } from '../../../packages/playwright-core/src/tools/backend/browserContextEx';

class RecorderLog {
  actions: { action: actions.Action, code: string }[] = [];
  signals: { signal: actions.Signal, code: string }[] = [];

  actionAdded(page: Page, action: actions.Action, code: string): void {
    this.actions.push({ action, code });
  }

  actionUpdated(page: Page, action: actions.Action, code: string): void {
    this.actions[this.actions.length - 1] = { action, code };
  }

  signalAdded(page: Page, signal: actions.Signal, code: string): void {
    this.signals.push({ signal, code });
  }
}

async function startRecording(context) {
  const log = new RecorderLog();
  await (context as any)._startRecording({}, log);
  return {
    action: (name: string) => log.actions.filter(a => a.action.name === name),
    signals: () => log.signals,
  };
}

function normalizeCode(code: string): string {
  return code.replace(/\s+/g, ' ').trim();
}

test('IN-030 context should implement the internal api used by the tools', async ({ context }) => {
  // Listing a method here is enforced by the type, so adding one to the interface breaks compilation until it is covered.
  const methods: Record<keyof BrowserContextInternalApi, true> = {
    _startRecording: true,
    _stopRecording: true,
  };
  for (const method of Object.keys(methods))
    expect(typeof context[method], method).toBe('function');
});

test('IN-031 should click', async ({ context, browserName, platform, channel }) => {
  const log = await startRecording(context);
  const page = await context.newPage();
  await page.setContent(`<button onclick="console.log('click')">Submit</button>`);
  await page.getByRole('button', { name: 'Submit' }).click();

  await expect.poll(() => log.action('click')).toEqual([
    expect.objectContaining({
      action: expect.objectContaining({
        name: 'click',
        selector: 'internal:role=button[name="Submit"i]',
        ref: 'e2',
        // Safari does not focus after a click: https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/button#clicking_and_focus
        ariaSnapshot: (browserName === 'webkit' && (platform === 'darwin' || (platform === 'win32' && channel !== 'webkit-wsl'))) ? '- button "Submit" [ref=e2]' : '- button "Submit" [active] [ref=e2]',
      }),
    })
  ]);

  expect(normalizeCode(log.action('click')[0].code)).toEqual(`await page.getByRole('button', { name: 'Submit' }).click();`);
});

test('IN-032 should double click', async ({ context, browserName, platform, channel }) => {
  const log = await startRecording(context);
  const page = await context.newPage();
  await page.setContent(`<button onclick="console.log('click')" ondblclick="console.log('dblclick')">Submit</button>`);
  await page.getByRole('button', { name: 'Submit' }).dblclick();

  await expect.poll(() => log.action('click')).toEqual([
    expect.objectContaining({
      action: expect.objectContaining({
        name: 'click',
        clickCount: 2,
        selector: 'internal:role=button[name="Submit"i]',
        ref: 'e2',
        // Safari does not focus after a click: https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/button#clicking_and_focus
        ariaSnapshot: (browserName === 'webkit' && (platform === 'darwin' || (platform === 'win32' && channel !== 'webkit-wsl'))) ? '- button "Submit" [ref=e2]' : '- button "Submit" [active] [ref=e2]',
      }),
    })
  ]);

  expect(normalizeCode(log.action('click')[0].code)).toEqual(`await page.getByRole('button', { name: 'Submit' }).dblclick();`);
});

test('IN-059 should record a click that closes a popup', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44980' } }, async ({ context, page, server }) => {
  server.setContent('/popup', `<button onclick="window.close()">Allow</button>`, 'text/html');
  await page.setContent(`<button onclick="window.open('${server.PREFIX}/popup')">Connect account</button>`);
  const log = await startRecording(context);
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Connect account' }).click();
  const popup = await popupPromise;
  await Promise.all([
    popup.waitForEvent('close'),
    popup.getByRole('button', { name: 'Allow' }).click({ noWaitAfter: true }),
  ]);
  await (context as any)._stopRecording();

  expect(log.action('click').map(a => normalizeCode(a.code))).toEqual([
    `await page.getByRole('button', { name: 'Connect account' }).click();`,
    `await page1.getByRole('button', { name: 'Allow' }).click();`,
  ]);
});

test('IN-033 should right click', async ({ context, browserName, platform, channel }) => {
  const log = await startRecording(context);
  const page = await context.newPage();
  await page.setContent(`<button oncontextmenu="console.log('contextmenu')">Submit</button>`);
  await page.getByRole('button', { name: 'Submit' }).click({ button: 'right' });

  const clickActions = log.action('click');
  expect(clickActions).toEqual([
    expect.objectContaining({
      action: expect.objectContaining({
        name: 'click',
        button: 'right',
        selector: 'internal:role=button[name="Submit"i]',
        ref: 'e2',
        // Safari does not focus after a click: https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/button#clicking_and_focus
        ariaSnapshot: (browserName === 'webkit' && (platform === 'darwin' || (platform === 'win32' && channel !== 'webkit-wsl'))) ? '- button "Submit" [ref=e2]' : '- button "Submit" [active] [ref=e2]',
      }),
    })
  ]);

  expect(normalizeCode(clickActions[0].code)).toEqual(`await page.getByRole('button', { name: 'Submit' }).click({ button: 'right' });`);
});

test('IN-034 should send updated code with the signal', async ({ context, server }) => {
  const recorder = await startRecording(context);
  const page = await context.newPage();
  await page.setContent(`<a target=_blank rel=noopener href="${server.EMPTY_PAGE}">link</a>`);
  await page.getByRole('link', { name: 'link' }).click();

  // The popup signal attaches to the click, so the click's code is re-generated to await it.
  await expect.poll(() => recorder.signals().map(s => s.signal.name)).toContain('popup');
  const code = recorder.signals().find(s => s.signal.name === 'popup')!.code;
  expect(normalizeCode(code)).toContain(`const page1Promise = page.waitForEvent('popup');`);
  expect(normalizeCode(code)).toContain(`await page.getByRole('link', { name: 'link' }).click();`);
  expect(normalizeCode(code)).toContain(`const page1 = await page1Promise;`);
});

test('IN-035 should not amend the last action with a signal from another page', async ({ context }) => {
  const recorder = await startRecording(context);
  const page1 = await context.newPage();
  await page1.setContent(`<button onclick="console.log('click')">Submit</button>`);
  const page2 = await context.newPage();
  await page2.setContent(`<div>Second page</div>`);

  await page1.getByRole('button', { name: 'Submit' }).click();
  await expect.poll(() => recorder.action('click').length).toBe(1);

  // Dialog on page2 must not attach to the click on page1.
  void page2.evaluate(() => alert('hello')).catch(() => {});
  await expect.poll(() => recorder.signals().map(s => s.signal.name)).toContain('dialog');
  expect(recorder.signals().find(s => s.signal.name === 'dialog')!.code).toBe('');
});

test('IN-036 should type', async ({ context }) => {
  const log = await startRecording(context);
  const page = await context.newPage();
  await page.setContent(`<input type="text" />`);

  await page.getByRole('textbox').pressSequentially('Hello');

  await expect.poll(() => log.action('fill')).toEqual([
    expect.objectContaining({
      action: expect.objectContaining({
        name: 'fill',
        selector: 'internal:role=textbox',
        ref: 'e2',
        ariaSnapshot: '- textbox [active] [ref=e2]: Hello',
      }),
    })
  ]);

  expect(normalizeCode(log.action('fill')[0].code)).toEqual(`await page.getByRole('textbox').fill('Hello');`);
});

test('IN-037 should stop recording', async ({ context }) => {
  const log = await startRecording(context);
  const page = await context.newPage();
  await page.setContent(`<button onclick="console.log('click')">Submit</button>`);
  await page.getByRole('button', { name: 'Submit' }).click();
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect.poll(() => log.action('click').length).toBe(2);
  await (context as any)._stopRecording();
  await page.getByRole('button', { name: 'Submit' }).click();
  // Give it some time to produce more actions - there should be none.
  await page.waitForTimeout(2000);
  expect(log.action('click')).toHaveLength(2);
});

test('IN-038 should record again after stop', async ({ context }) => {
  const log = await startRecording(context);
  const page = await context.newPage();
  await page.setContent(`<button onclick="console.log('click')">Submit</button>`);
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect.poll(() => log.action('click').length).toBe(1);
  await (context as any)._stopRecording();

  const log2 = await startRecording(context);
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect.poll(() => log2.action('click').length).toBe(1);
  // Give it some time to produce duplicate actions - there should be none.
  await page.waitForTimeout(1000);
  expect(log2.action('click')).toHaveLength(1);
});

test('IN-039 should not start recording while the recorder is shown', async ({ context, openRecorder }) => {
  const { recorder } = await openRecorder();
  await expect(startRecording(context)).rejects.toThrow('Recorder is shown, close it before starting a recording.');

  // With the window closed, programmatic recording can start on the same context.
  await recorder.recorderPage.close();
  await expect.poll(() => startRecording(context).then(() => true, () => false)).toBe(true);
});

test('IN-040 should not show the recorder while recording', async ({ context }) => {
  await startRecording(context);
  await expect((context as any)._showRecorder({ mode: 'recording' })).rejects.toThrow('Recording is in progress, stop it before showing the recorder.');

  // Stopping the recording allows showing the recorder again.
  await (context as any)._stopRecording();
  await (context as any)._showRecorder({ mode: 'recording' });
});

test('IN-041 should not start recording twice', async ({ context }) => {
  await startRecording(context);
  await expect(startRecording(context)).rejects.toThrow('Recording is already in progress.');
});

test('IN-042 page.pickLocator should return locator for picked element', async ({ page }) => {
  await page.setContent(`<button>Submit</button>`);

  const scriptReady = page.waitForEvent('console', msg => msg.text() === 'Recorder script ready for test');
  const pickPromise = page.pickLocator();
  await scriptReady;

  const box = await page.getByRole('button', { name: 'Submit' }).boundingBox();
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);

  const locator = await pickPromise;
  await expect(locator).toHaveText('Submit');
});

test('IN-043 page.cancelPickLocator should cancel ongoing pickLocator', async ({ page }) => {
  const pickPromise = page.pickLocator();
  await Promise.all([
    page.cancelPickLocator(),
    expect(pickPromise).rejects.toThrow('Locator picking was cancelled')
  ]);
});

test('IN-044 closing page should cancel ongoing pickLocator', async ({ page }) => {
  await page.setContent(`<button>Click me</button>`);
  const pickPromise = page.pickLocator().catch(e => e.message);
  await page.close();
  expect(await pickPromise).toContain('Target page, context or browser has been closed');
});

test('IN-045 page2.pickLocator() should cancel page1.pickLocator()', async ({ page, context, browserName, headless, isMac, macVersion }) => {
  test.skip(browserName === 'chromium' && !headless && isMac && macVersion === 14, 'times out on chromium headed on macOS 14');
  const pick1Promise = page.pickLocator().catch(e => e.message);

  const page2 = await context.newPage();
  page2.pickLocator().catch(() => {});

  expect(await pick1Promise).toContain('Locator picking was cancelled');
});
