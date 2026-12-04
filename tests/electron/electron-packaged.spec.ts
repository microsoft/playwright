/**
 * Copyright (c) Microsoft Corporation.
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

import { electronTest as test, expect } from './electronTest';

test('should evaluate in the main process of a packaged app', async ({ launchPackagedElectronApp }) => {
  const electronApp = await launchPackagedElectronApp('electron-packaged-app');
  const data = await electronApp.evaluate(({ app }) => ({ name: app.getName(), version: app.getVersion() }));
  // The name and the version come from the manifest in the resources folder, not from the default app.
  expect(data).toEqual({ name: 'my-packaged-app', version: '2.0.0' });
});

test('should evaluate in the main process of a packaged app with an ES module entry point', async ({ launchPackagedElectronApp }) => {
  const electronApp = await launchPackagedElectronApp('electron-packaged-app-esm');
  const data = await electronApp.evaluate(({ app }) => ({ name: app.getName(), version: app.getVersion() }));
  expect(data).toEqual({ name: 'my-packaged-esm-app', version: '3.0.0' });
});

test('should return the first window of a packaged app', async ({ launchPackagedElectronApp }) => {
  const electronApp = await launchPackagedElectronApp('electron-packaged-app');
  const page = await electronApp.firstWindow();
  await expect(page.locator('h1')).toHaveText('Packaged app');
});

test('should return the browser window of a packaged app', async ({ launchPackagedElectronApp }) => {
  const electronApp = await launchPackagedElectronApp('electron-packaged-app');
  const page = await electronApp.firstWindow();
  const browserWindow = await electronApp.browserWindow(page);
  expect(await browserWindow.evaluate(bw => bw.webContents.getURL())).toBe('data:text/html,<h1>Packaged app</h1>');
});

test('should close a packaged app', async ({ launchPackagedElectronApp }) => {
  const electronApp = await launchPackagedElectronApp('electron-packaged-app');
  const events: string[] = [];
  electronApp.on('close', () => events.push('application(close)'));
  electronApp.process().on('exit', () => events.push('process(exit)'));
  await electronApp.close();
  expect(events.sort()).toEqual(['application(close)', 'process(exit)']);
});
