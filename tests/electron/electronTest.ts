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

import { baseTest } from '../config/baseTest';
import path from 'path';
import fs from 'fs';
import os from 'os';
import type { ElectronApplication, Electron, Page } from 'playwright';
import { _electron as electron } from 'playwright';
import type { PageTestFixtures, PageWorkerFixtures } from '../page/pageTestApi';
import type { TraceViewerFixtures } from '../config/traceViewerFixtures';
import { traceViewerFixtures } from '../config/traceViewerFixtures';
import { utils } from '../../packages/playwright-core/lib/coreBundle';
import { inheritAndCleanEnv } from '../config/utils';

export { expect, selectors } from '@playwright/test';

const { removeFolders } = utils;

type LocalFixtures = PageTestFixtures & {
  launchElectronApp: (appFile: string, args?: string[], options?: Parameters<Electron['launch']>[0]) => Promise<ElectronApplication>;
  newWindow: (app: ElectronApplication) => Promise<Page>;
  createUserDataDir: () => Promise<string>;
  launchPackagedElectronApp: (appFolder: string) => Promise<ElectronApplication>;
};

type LocalWorkerFixtures = PageWorkerFixtures & {
  sharedApp: ElectronApplication;
  packagedElectron: { executablePath: string, appDir: string };
};

// Electron creates the windows for popups by itself. Do not show them in the headless mode.
async function hidePopupWindows(app: ElectronApplication) {
  await app.evaluate(({ app, webContents }) => {
    const handler = () => ({ action: 'allow' as const, overrideBrowserWindowOptions: { show: false } });
    for (const contents of webContents.getAllWebContents())
      contents.setWindowOpenHandler(handler);
    app.on('web-contents-created', (event, contents) => {
      contents.setWindowOpenHandler(handler);
      contents.setBackgroundThrottling(false);
    });
  });
}

export const electronTest = baseTest
    .extend<TraceViewerFixtures>(traceViewerFixtures)
    .extend<LocalFixtures, LocalWorkerFixtures>({
      browserVersion: [({}, use) => use(process.env.ELECTRON_CHROMIUM_VERSION), { scope: 'worker' }],
      browserMajorVersion: [({}, use) =>  use(Number(process.env.ELECTRON_CHROMIUM_VERSION.split('.')[0])), { scope: 'worker' }],
      electronMajorVersion: [({}, use) => use(parseInt(require('electron/package.json').version.split('.')[0], 10)), { scope: 'worker' }],
      isBidi: [false, { scope: 'worker' }],
      isAndroid: [false, { scope: 'worker' }],
      isElectron: [true, { scope: 'worker' }],
      isHeadlessShell: [false, { scope: 'worker' }],
      isFrozenWebkit: [false, { scope: 'worker' }],

      createUserDataDir: async ({}, run) => {
        const dirs: string[] = [];
        // We do not put user data dir in testOutputPath,
        // because we do not want to upload them as test result artifacts.
        await run(async () => {
          const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'playwright-test-'));
          dirs.push(dir);
          return dir;
        });
        await removeFolders(dirs);
      },

      sharedApp: [async ({ headless }, use) => {
        const userDataDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'playwright-test-'));
        const app = await electron.launch({
          args: [path.join(__dirname, 'electron-app.js')],
          env: inheritAndCleanEnv({
            // Prevents 'Electron Security Policy' console message.
            ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
            PWTEST_ELECTRON_USER_DATA_DIR: userDataDir,
          }),
        });
        if (headless)
          await hidePopupWindows(app);
        await use(app);
        await app.close();
        await removeFolders([userDataDir]);
      }, { scope: 'worker' }],

      newWindow: async ({ headless }, use) => {
        await use(async (app: ElectronApplication) => {
          const [page] = await Promise.all([
            app.waitForEvent('window'),
            app.evaluate(({ BrowserWindow }, headless) => {
              const window = new BrowserWindow({
                width: 800,
                height: 600,
                // Electron has no headless mode. A window that is not shown is the nearest equivalent.
                show: !headless,
                webPreferences: { sandbox: true, backgroundThrottling: !headless },
              });
              void window.loadURL('about:blank');
            }, headless),
          ]);
          return page;
        });
      },

      page: async ({ sharedApp, newWindow }, use) => {
        const page = await newWindow(sharedApp);
        await use(page);
        for (const window of sharedApp.windows())
          await window.close().catch(() => {});
        await sharedApp.context().clearCookies();
      },

      launchElectronApp: async ({ createUserDataDir, headless }, use) => {
        const apps: ElectronApplication[] = [];
        const userDataDir = await createUserDataDir();
        await use(async (appFile: string, args: string[] = [], options?: Parameters<Electron['launch']>[0]) => {
          const app = await electron.launch({
            ...options,
            args: [path.join(__dirname, appFile), ...args],
            env: inheritAndCleanEnv({
              // Prevents 'Electron Security Policy' console message.
              ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
              ...options?.env,
              PWTEST_ELECTRON_USER_DATA_DIR: userDataDir,
              // The app reads this when it creates its own windows, to hide them and to turn off
              // the background throttling. A fixture runs too late to do this.
              PWTEST_ELECTRON_HEADLESS: headless ? '1' : undefined,
            }),
          });
          apps.push(app);
          if (headless)
            await hidePopupWindows(app);
          return app;
        });
        for (const app of apps)
          await app.close();
      },

      packagedElectron: [async ({}, use) => {
        // A packaged app is a copy of the Electron distribution that has the app in its resources folder.
        // Electron starts this app by itself, so there are no Playwright arguments and no Playwright loader.
        const executablePath: string = require('electron/index.js');
        const isMac = process.platform === 'darwin';
        // On macOS the executable is at Electron.app/Contents/MacOS/Electron.
        const distDir = isMac ? path.resolve(executablePath, '..', '..', '..') : path.dirname(executablePath);
        const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'playwright-test-'));
        const copyDir = path.join(tmpDir, path.basename(distDir));
        await fs.promises.cp(distDir, copyDir, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
        await use({
          executablePath: path.join(copyDir, path.relative(distDir, executablePath)),
          appDir: isMac ? path.join(copyDir, 'Contents', 'Resources', 'app') : path.join(copyDir, 'resources', 'app'),
        });
        await removeFolders([tmpDir]);
      }, { scope: 'worker' }],

      launchPackagedElectronApp: async ({ packagedElectron, createUserDataDir, headless }, use) => {
        const apps: ElectronApplication[] = [];
        const userDataDir = await createUserDataDir();
        await use(async (appFolder: string) => {
          await fs.promises.rm(packagedElectron.appDir, { recursive: true, force: true });
          await fs.promises.cp(path.join(__dirname, appFolder), packagedElectron.appDir, { recursive: true });
          const app = await electron.launch({
            executablePath: packagedElectron.executablePath,
            env: inheritAndCleanEnv({
              // Prevents 'Electron Security Policy' console message.
              ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
              PWTEST_ELECTRON_USER_DATA_DIR: userDataDir,
              // The app reads this when it creates its own windows, to hide them and to turn off
              // the background throttling. A fixture runs too late to do this.
              PWTEST_ELECTRON_HEADLESS: headless ? '1' : undefined,
            }),
          });
          apps.push(app);
          if (headless)
            await hidePopupWindows(app);
          return app;
        });
        for (const app of apps)
          await app.close();
      },
    });
