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

import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { chromium } from 'playwright';
import { spawn } from 'child_process';
import { test as base, expect } from '../mcp/fixtures';
import { kTargetClosedErrorMessage } from '../config/errors';

import type { Browser, BrowserContext, Page } from 'playwright';

export type BrowserWithExtension = {
  userDataDir: string;
  // Makes the relay start the Chrome stub in place of the Chrome executable.
  chromeStubEnv: Record<string, string>;
  launched: boolean;
  launch: (mode?: 'disable-extension', additionalExtensions?: string[], options?: { noFocusEmulation?: boolean }) => Promise<BrowserContext>;
  // Connects to the browser that the Chrome stub started.
  connect: () => Promise<BrowserContext>;
  // Disconnects from that browser. After this, the client is the only debugger of the browser.
  disconnect: () => Promise<void>;
  // The arguments of each start of the Chrome stub.
  chromeStubArgs: () => Promise<string[][]>;
};

export type CliResult = {
  output: string;
  error: string;
};

export type TestFixtures = {
  browserWithExtension: BrowserWithExtension,
  pathToExtension: string,
  cli: (args: string[], options?: { env?: Record<string, string> }) => Promise<CliResult>;
};

export const extensionId = 'mmlmfjhmonkocbjadbfplnigmagldckm';

export const test = base.extend<TestFixtures>({
  pathToExtension: async ({}, use, testInfo) => {
    const extensionDir = testInfo.outputPath('extension');
    const srcDir = path.resolve(__dirname, '../../packages/extension/dist');
    await fs.cp(srcDir, extensionDir, { recursive: true });
    await use(extensionDir);
  },

  browserWithExtension: async ({ mcpBrowser, pathToExtension }, use, testInfo) => {
    // The flags no longer work in Chrome since
    // https://chromium.googlesource.com/chromium/src/+/290ed8046692651ce76088914750cb659b65fb17%5E%21/chrome/browser/extensions/extension_service.cc?pli=1#
    test.skip('chromium' !== mcpBrowser, '--load-extension is not supported for official builds of Chromium');

    let browserContext: BrowserContext | undefined;
    let stubBrowser: Browser | undefined;
    const userDataDir = testInfo.outputPath('extension-user-data-dir');
    // --load-extension does not populate Default/Extensions/<id>; create the folder
    // so the relay's extension-installed check recognizes the test profile.
    await fs.mkdir(path.join(userDataDir, 'Default', 'Extensions', extensionId), { recursive: true });
    const browserWithExtension: BrowserWithExtension = {
      userDataDir,
      chromeStubEnv: {
        PLAYWRIGHT_MCP_EXECUTABLE_PATH: path.join(__dirname, 'chrome-stub.js'),
        PWTEST_CHROME_STUB_EXECUTABLE: chromium.executablePath(),
        PWTEST_CHROME_STUB_EXTENSION: pathToExtension,
      },
      launched: false,
      launch: async (mode?: 'disable-extension', additionalExtensions: string[] = [], options: { noFocusEmulation?: boolean } = {}) => {
        const extensions = [pathToExtension, ...additionalExtensions].join(',');
        browserContext = await chromium.launchPersistentContext(userDataDir, {
          channel: mcpBrowser,
          // The Chrome stub finds the browser through the port file in the profile.
          args: mode === 'disable-extension' ? ['--remote-debugging-port=0'] : [
            '--remote-debugging-port=0',
            `--disable-extensions-except=${extensions}`,
            `--load-extension=${extensions}`,
          ],
          ...(options.noFocusEmulation ? { __testHookNoFocusEmulation: true } : {}),
        });

        // MV3 service workers start lazily; wait for the extension's
        // background to be ready so tests can reach `chrome.*` via it.
        if (!browserContext.serviceWorkers().length)
          await browserContext.waitForEvent('serviceworker');

        browserWithExtension.launched = true;
        return browserContext;
      },
      connect: async () => {
        let port: string | undefined;
        await expect.poll(async () => port = await debuggingPort()).toBeTruthy();
        stubBrowser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
        return stubBrowser.contexts()[0];
      },
      disconnect: async () => {
        await stubBrowser?.close();
        stubBrowser = undefined;
      },
      chromeStubArgs: async () => {
        const log = await fs.readFile(path.join(userDataDir, 'chrome-stub.log'), 'utf8').catch(() => '');
        return log.split('\n').filter(Boolean).map(line => JSON.parse(line));
      },
    };
    const debuggingPort = async () => (await fs.readFile(path.join(userDataDir, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0];
    await use(browserWithExtension);
    await browserContext?.close();
    // The stub can start the browser in a test that fails before it connects.
    if (!browserContext && !stubBrowser && await debuggingPort())
      await browserWithExtension.connect().catch(() => {});
    if (stubBrowser) {
      const session = await stubBrowser.newBrowserCDPSession();
      await session.send('Browser.close').catch(() => {});
    }

    // Free up disk space.
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  },

  // Headless Chrome does not hand the connect page over to the running browser, the Chrome stub does.
  startClient: async ({ startClient, browserWithExtension }, use) => {
    await use(options => startClient({ ...options, env: { ...chromeStubEnvIfLaunched(browserWithExtension), ...options?.env } }));
  },

  cli: async ({ mcpBrowser, browserWithExtension }, use, testInfo) => {
    await use(async (args, options) => {
      return await runCli(args, { mcpBrowser, testInfo, env: { ...chromeStubEnvIfLaunched(browserWithExtension), ...options?.env } });
    });

    // Cleanup sessions
    await runCli(['close-all'], { mcpBrowser, testInfo }).catch(() => {});

    const daemonDir = path.join(testInfo.outputDir, 'daemon');
    await fs.rm(daemonDir, { recursive: true, force: true }).catch(() => {});
  },
});

export { expect };

function chromeStubEnvIfLaunched(browserWithExtension: BrowserWithExtension): Record<string, string> {
  return browserWithExtension.launched ? browserWithExtension.chromeStubEnv : {};
}

function cliEnv() {
  return {
    PWTEST_SERVER_REGISTRY: test.info().outputPath('registry'),
    PWTEST_DAEMON_SESSION_DIR: test.info().outputPath('daemon'),
    // Short path because macOS caps unix socket paths at 104 chars; the
    // long `project.outputDir` path overflows and causes EADDRINUSE.
    PWTEST_SOCKETS_DIR: path.join(os.tmpdir(), 'pwmcp-sock', String(test.info().parallelIndex)),
  };
}

async function runCli(
  args: string[],
  options: { mcpBrowser?: string, testInfo: any, env?: Record<string, string> },
): Promise<CliResult> {
  const stepTitle = `cli ${args.join(' ')}`;

  return await test.step(stepTitle, async () => {
    const testInfo = options.testInfo;

    // Path to the terminal CLI
    const cliPath = require.resolve('../../packages/playwright-core/lib/tools/cli-client/cli.js');

    return new Promise<CliResult>((resolve, reject) => {
      let stdout = '';
      let stderr = '';

      const childProcess = spawn(process.execPath, [cliPath, ...args], {
        cwd: testInfo.outputPath(),
        env: {
          ...process.env,
          ...cliEnv(),
          PLAYWRIGHT_MCP_BROWSER: options.mcpBrowser,
          PLAYWRIGHT_MCP_HEADLESS: 'false',
          ...options.env,
        },
        detached: true,
      });

      childProcess.stdout?.on('data', data => {
        stdout += data.toString();
      });

      childProcess.stderr?.on('data', data => {
        if (process.env.PWMCP_DEBUG)
          process.stderr.write(data);
        stderr += data.toString();
      });

      childProcess.on('close', async code => {
        await testInfo.attach(stepTitle, { body: stdout, contentType: 'text/plain' });
        resolve({
          output: stdout.trim(),
          error: stderr.trim(),
        });
      });

      childProcess.on('error', reject);
    });
  });
}

// The connect page closes itself or becomes the blank tab of the client, which
// races with the click. Swallow the resulting "Target closed" error.
export async function clickAllow(connectPage: Page): Promise<void> {
  await connectPage.getByRole('button', { name: 'Allow' }).click().catch(e => {
    if (!e?.message?.includes(kTargetClosedErrorMessage))
      throw e;
  });
}

export function waitForConnectPage(browserContext: BrowserContext): Promise<Page> {
  return browserContext.waitForEvent('page', page => page.url().startsWith(`chrome-extension://${extensionId}/connect.html`));
}
