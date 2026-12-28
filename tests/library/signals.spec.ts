/**
 * Copyright 2019 Google Inc. All rights reserved.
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

import { playwrightTest as test, expect } from '../config/browserTest';
import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

test.slow();

test('SI-001 should close the browser when the node process closes', async ({ startRemoteServer, isWindows, server, mode }) => {
  const remoteServer = await startRemoteServer('launchServer', { url: server.EMPTY_PAGE });
  try {
    if (isWindows)
      execSync(`taskkill /pid ${remoteServer.child().pid} /T /F`, { stdio: 'ignore' });
    else
      process.kill(remoteServer.child().pid);
  } catch (error) {
    console.log(error);
    if (error.stdout)
      console.log('--- stdout ---\n', error.stdout);
    if (error.stderr)
      console.log('--- stderr ---\n', error.stderr);
    throw error;
  }
  // We might not get browser exitCode in time when killing the parent node process,
  // so we don't check it here.
  expect(await remoteServer.childExitCode()).toBe(isWindows ? 1 : 0);
});

test('SI-002 should remove temp dir on process.exit', async ({ startRemoteServer, server, platform }, testInfo) => {
  test.skip(platform === 'win32', 'Removing user data dir synchronously is blocked on Windows');

  const file = testInfo.outputPath('exit.file');
  const remoteServer = await startRemoteServer('launchServer', { url: server.EMPTY_PAGE, exitOnFile: file });
  const tempDir = await remoteServer.out('tempDir');
  const before = fs.existsSync(tempDir);
  fs.writeFileSync(file, 'data', 'utf-8');
  expect(await remoteServer.childExitCode()).toBe(42);
  const after = fs.existsSync(tempDir);
  expect(before).toBe(true);
  expect(after).toBe(false);
});

test.describe('signals', () => {
  test.skip(({ platform }) => platform === 'win32');

  test('SI-003 should report browser close signal 2', async ({ startRemoteServer, server, isMac, macVersion, browserName }) => {
    const remoteServer = await startRemoteServer('launchServer', { url: server.EMPTY_PAGE });
    const pid = await remoteServer.out('pid');
    process.kill(-pid, 'SIGKILL');
    if (isMac && browserName === 'webkit' && macVersion > 13 && os.arch() === 'arm64') {
      // WebKit on newer macOS exits sometimes with exit code, sometimes with signal.
      expect('exitCode:' + await remoteServer.out('exitCode') +
             'signal:' + await remoteServer.out('signal')).toMatch(/exitCode:137|signal:SIGKILL/);
    } else {
      expect(await remoteServer.out('exitCode')).toBe('null');
      expect(await remoteServer.out('signal')).toBe('SIGKILL');
    }
    process.kill(remoteServer.child().pid);
    await remoteServer.childExitCode();
  });

  test('SI-004 should close the browser on SIGINT', async ({ startRemoteServer, server }) => {
    const remoteServer = await startRemoteServer('launchServer', { url: server.EMPTY_PAGE });
    process.kill(remoteServer.child().pid, 'SIGINT');
    expect(await remoteServer.out('exitCode')).toBe('0');
    expect(await remoteServer.out('signal')).toBe('null');
    expect(await remoteServer.childExitCode()).toBe(130);
  });

  test('SI-005 should close the browser on SIGTERM', async ({ startRemoteServer, server }) => {
    const remoteServer = await startRemoteServer('launchServer', { url: server.EMPTY_PAGE });
    process.kill(remoteServer.child().pid, 'SIGTERM');
    expect(await remoteServer.out('exitCode')).toBe('0');
    expect(await remoteServer.out('signal')).toBe('null');
    expect(await remoteServer.childExitCode()).toBe(0);
  });

  test('SI-006 should close the browser on SIGHUP', async ({ startRemoteServer, server }) => {
    const remoteServer = await startRemoteServer('launchServer', { url: server.EMPTY_PAGE });
    process.kill(remoteServer.child().pid, 'SIGHUP');
    expect(await remoteServer.out('exitCode')).toBe('0');
    expect(await remoteServer.out('signal')).toBe('null');
    expect(await remoteServer.childExitCode()).toBe(0);
  });

  test('SI-007 should kill the browser on double SIGINT and remove temp dir', async ({ startRemoteServer, server }) => {
    const remoteServer = await startRemoteServer('launchServer', { stallOnClose: true, url: server.EMPTY_PAGE });
    const tempDir = await remoteServer.out('tempDir');
    const before = fs.existsSync(tempDir);
    process.kill(remoteServer.child().pid, 'SIGINT');
    await remoteServer.out('stalled');
    process.kill(remoteServer.child().pid, 'SIGINT');
    expect(await remoteServer.out('exitCode')).toBe('null');
    expect(await remoteServer.out('signal')).toBe('SIGKILL');
    expect(await remoteServer.childExitCode()).toBe(130);
    const after = fs.existsSync(tempDir);
    expect(before).toBe(true);
    expect(after).toBe(false);
  });

  test('SI-008 should kill the browser on SIGINT + SIGTERM', async ({ startRemoteServer, server }) => {
    const remoteServer = await startRemoteServer('launchServer', { stallOnClose: true, url: server.EMPTY_PAGE });
    process.kill(remoteServer.child().pid, 'SIGINT');
    await remoteServer.out('stalled');
    process.kill(remoteServer.child().pid, 'SIGTERM');
    expect(await remoteServer.out('exitCode')).toBe('null');
    expect(await remoteServer.out('signal')).toBe('SIGKILL');
    expect(await remoteServer.childExitCode()).toBe(0);
  });

  test('SI-009 should kill the browser on SIGTERM + SIGINT', async ({ startRemoteServer, server }) => {
    const remoteServer = await startRemoteServer('launchServer', { stallOnClose: true, url: server.EMPTY_PAGE });
    process.kill(remoteServer.child().pid, 'SIGTERM');
    await remoteServer.out('stalled');
    process.kill(remoteServer.child().pid, 'SIGINT');
    expect(await remoteServer.out('exitCode')).toBe('null');
    expect(await remoteServer.out('signal')).toBe('SIGKILL');
    expect(await remoteServer.childExitCode()).toBe(130);
  });

  test('SI-010 should not prevent default SIGTERM handling after browser close', async ({ startRemoteServer, server, platform }, testInfo) => {
    const remoteServer = await startRemoteServer('launchServer', { startStopAndRunHttp: true });
    expect(await remoteServer.out('closed')).toBe('success');
    process.kill(remoteServer.child().pid, 'SIGTERM');
    expect(await remoteServer.childExitCode()).toBe(null);
    expect(await remoteServer.childSignal()).toBe('SIGTERM');
  });

  test('SI-011 should handle SIGINT as the run-server browser exits', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45005' },
  }, async ({ childProcess, browserType, mode }, testInfo) => {
    test.skip(mode !== 'default', 'Starting remote server is not supported in remote modes');

    const preload = testInfo.outputPath('sigint-on-browser-exit.cjs');
    fs.writeFileSync(preload, `
      const off = process.off;
      process.off = function(event, listener) {
        if (event === 'exit' && process.listenerCount('SIGINT')) {
          // Queue SIGINT before the browser's process handlers are removed.
          process.kill(process.pid, 'SIGINT');
          console.log('%%SIGINT%%');
        }
        return off.call(this, event, listener);
      };
    `);
    const remoteServer = childProcess({
      command: ['node', '--require', preload, path.join(__dirname, '../../packages/playwright-core/cli.js'), 'run-server'],
    });
    await remoteServer.waitForOutput('Listening on ');
    const endpoint = /Listening on (\S+)/.exec(remoteServer.stdout)![1];
    const browser = await browserType.connect(endpoint, { launchOptions: (browserType as any)._playwright._defaultLaunchOptions });
    await browser.newPage();
    await browser.close();
    await remoteServer.waitForOutput('%%SIGINT%%');
    await expect(remoteServer.exited).resolves.toEqual({ exitCode: 130, signal: null });
  });

  test('SI-012 should exit run-server with a running browser on SIGTERM', {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45005' },
  }, async ({ childProcess, browserType, mode }) => {
    test.skip(mode !== 'default', 'Starting remote server is not supported in remote modes');

    const remoteServer = childProcess({
      command: ['node', path.join(__dirname, '../../packages/playwright-core/cli.js'), 'run-server'],
    });
    await remoteServer.waitForOutput('Listening on ');
    const endpoint = /Listening on (\S+)/.exec(remoteServer.stdout)![1];
    const browser = await browserType.connect(endpoint, { launchOptions: (browserType as any)._playwright._defaultLaunchOptions });
    await browser.newPage();
    process.kill(remoteServer.process.pid!, 'SIGTERM');
    expect(await remoteServer.exited).toEqual({ exitCode: 143, signal: null });
  });
});
