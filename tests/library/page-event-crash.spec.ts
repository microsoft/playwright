/**
 * Copyright 2017 Google Inc. All rights reserved.
 * Modifications copyright (c) Microsoft Corporation.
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

import { contextTest as testBase, expect } from '../config/browserTest';
import { crashTestFixtures } from '../config/commonFixtures';

const test = testBase.extend(crashTestFixtures).extend<{ crash: () => void }, { dummy: string }>({
  crash: async ({ page, toImpl, browserName }, run) => {
    await run(() => {
      if (browserName === 'chromium')
        page.goto('chrome://crash').catch(e => {});
      else if (browserName === 'webkit')
        toImpl(page).delegate._session.send('Page.crash', {}).catch(e => {});
      else if (browserName === 'firefox')
        toImpl(page).delegate._session.send('Page.crash', {}).catch(e => {});
    });
  },
  // Force a separate worker to avoid messing up with other tests.
  dummy: ['', { scope: 'worker' }],
});

test.beforeEach(({ platform, browserName, channel }) => {
  test.slow(platform === 'linux' && (browserName === 'webkit'), 'WebKit/Linux tests are consistently slower on some Linux environments. Most likely WebContent process is not getting terminated properly and is causing the slowdown.');
  test.skip(!!process.env.CI && platform === 'linux' && browserName === 'webkit', 'crash event takes about a minute to arrive and often exceeds the test timeout');
  test.skip(channel === 'webkit-wsl', 'WebKit on WSL is even slower than above ^^ - skipping for now');
});

test('ER-014 should emit crash event when page crashes', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44094' },
}, async ({ page, crash }) => {
  await page.setContent(`<div>This page should crash</div>`);
  crash();
  const crashedPage = await new Promise(f => page.on('crash', f));
  expect(crashedPage).toBe(page);
});

test('ER-024 should remove child frames after a crash', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44709' },
}, async ({ page, crash, browserName, toImpl }) => {
  await page.setContent('<iframe></iframe>');
  const frameId = toImpl(page.frames()[1])._id;
  crash();
  await page.waitForEvent('crash');
  if (browserName === 'chromium') {
    // A renderer can still send lifecycle events after the frame tree was disposed.
    toImpl(page).delegate._mainFrameSession._client.emit('Page.lifecycleEvent', {
      frameId, loaderId: '', name: 'load', timestamp: 0,
    });
  }
  expect(toImpl(page).frameManager.frame(frameId)).toBeNull();
});

test('ER-023 should report navigation after a crash', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44709' },
}, async ({ page, crash, server, browserName, headless }) => {
  test.skip(browserName !== 'chromium' || headless, 'Crashed tabs can recover in headed Chromium.');

  await page.goto(server.EMPTY_PAGE);
  const popupPromise = page.waitForEvent('popup');
  await page.evaluate(url => window.open(url), server.CROSS_PROCESS_PREFIX + '/empty.html');
  const popup = await popupPromise;
  await popup.waitForLoadState();
  crash();
  await page.waitForEvent('crash');

  const navigatedPromise = page.waitForEvent('framenavigated');
  await popup.evaluate(url => window.opener.location.href = url, server.PREFIX + '/one-style.html');
  expect(await navigatedPromise).toBe(page.mainFrame());
  expect(page.url()).toBe(server.PREFIX + '/one-style.html');
});

test('ER-015 should throw on any action after page crashes', async ({ page, crash, server, browserName }) => {
  await page.setContent(`<div>This page should crash</div>`);
  crash();
  await page.waitForEvent('crash');
  const expectCrashError = (error: Error | null) => {
    expect(error, 'action should reject after crash').toBeTruthy();
    // In Firefox, crashed page is sometimes "closed".
    if (browserName === 'firefox')
      expect(error!.message.includes('has been closed') || error!.message.includes('crashed'), error!.message).toBe(true);
    else
      expect(error!.message).toContain('crashed');
  };
  expectCrashError(await page.evaluate(() => {}).then(() => null, e => e));
  expectCrashError(await page.goto(server.EMPTY_PAGE).then(() => null, e => e));
  expectCrashError(await page.reload().then(() => null, e => e));
});

test('ER-016 expect should not hang when page crashed', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/31907' },
}, async ({ page, crash }) => {
  const expectPromise = expect(page.getByText('child')).toBeVisible();
  crash();
  await expect(expectPromise).rejects.toThrowError();
});

test('ER-017 should cancel waitForEvent when page crashes', async ({ page, crash }) => {
  await page.setContent(`<div>This page should crash</div>`);
  const promise = page.waitForEvent('response').catch(e => e);
  crash();
  const error = await promise;
  expect(error.message).toContain('Page crashed');
});

test('ER-018 should cancel navigation when page crashes', async ({ server, page, crash }) => {
  await page.setContent(`<div>This page should crash</div>`);
  server.setRoute('/one-style.css', () => {});
  const promise = page.goto(server.PREFIX + '/one-style.html').catch(e => e);
  await page.waitForNavigation({ waitUntil: 'domcontentloaded' });
  crash();
  const error = await promise;
  expect(error.message).toContain('Page crashed');
});

test('ER-019 should be able to close context when page crashes', async ({ isAndroid, page, crash }) => {
  test.skip(isAndroid);

  await page.setContent(`<div>This page should crash</div>`);
  crash();
  await page.waitForEvent('crash');
  await page.context().close();
});

test('ER-020 should be able to close page after crash', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42956' },
}, async ({ page, crash }) => {
  await page.setContent(`<div>This page should crash</div>`);
  crash();
  await page.waitForEvent('crash');
  // Give the browser a chance to erroneously "close" the crashed page.
  await new Promise(f => setTimeout(f, 3000));
  expect(page.isClosed()).toBe(false);
  expect(page.context().pages()).toEqual([page]);
  await page.close();
  expect(page.isClosed()).toBe(true);
  expect(page.context().pages()).toEqual([]);
});

test('ER-021 should reject in-flight worker.evaluate when page crashes', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43204' },
}, async ({ page, crash, server }) => {
  await page.goto(server.EMPTY_PAGE);
  const [worker] = await Promise.all([
    page.waitForEvent('worker'),
    page.evaluate(() => new Worker(URL.createObjectURL(
        new Blob(['self.onmessage = () => {}'], { type: 'application/javascript' })))),
  ]);
  const closePromise = new Promise(f => worker.once('close', f));
  const evalPromise = worker.evaluate(() => new Promise(() => {})).catch((e: Error) => e); // never resolves in-worker
  crash();
  const error = await evalPromise as Error;
  // Chromium may detach the worker before it reports the crash.
  expect(error.message).toMatch(/Page crashed|Target page, context or browser has been closed/);
  await closePromise;
  expect(page.workers()).toEqual([]);
});
