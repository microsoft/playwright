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
import { playwrightTest as it, expect } from '../../config/browserTest';
import { TestServer } from '../../config/testserver';
import { inheritAndCleanEnv } from '../../config/utils';

it('FF-001 should pass firefox user preferences', async ({ browserType, mode }) => {
  const browser = await browserType.launch({
    firefoxUserPrefs: {
      'network.proxy.type': 1,
      'network.proxy.ssl': '127.0.0.1',
      'network.proxy.ssl_port': 3333,
    }
  });
  const page = await browser.newPage();
  const error = await page.goto('https://example.com').catch(e => e);
  expect(error.message).toContain('NS_ERROR_PROXY_CONNECTION_REFUSED');
  await browser.close();
});

it('FF-002 should pass firefox user preferences in persistent', async ({ mode, launchPersistent }) => {
  const { page } = await launchPersistent({
    firefoxUserPrefs: {
      'network.proxy.type': 1,
      'network.proxy.ssl': '127.0.0.1',
      'network.proxy.ssl_port': 3333,
    }
  });
  const error = await page.goto('https://example.com').catch(e => e);
  expect(error.message).toContain('NS_ERROR_PROXY_CONNECTION_REFUSED');
});

it('FF-003 should support custom firefox policies', async ({ browserType, mode, asset, loopback }, testInfo) => {
  const policies = {
    'policies': {
      'Certificates': {
        'Install': [asset('client-certificates/server/server_cert.pem')],
      },
    },
  };
  const policiesPath = testInfo.outputPath('policies.json');
  await fs.promises.writeFile(policiesPath, JSON.stringify(policies));

  const port = 13122;
  const server = new TestServer(asset(''), port, loopback, {
    key: await fs.promises.readFile(asset('client-certificates/client/localhost/localhost.key')),
    cert: await fs.promises.readFile(asset('client-certificates/client/localhost/localhost.pem')),
  });
  await server.waitUntilReady();

  const browser = await browserType.launch({
    env: inheritAndCleanEnv({ 'PLAYWRIGHT_FIREFOX_POLICIES_JSON': policiesPath }),
  });

  const page = await browser.newPage();
  await page.goto(server.PREFIX + '/frames/frame.html');
  await expect(page.locator('body')).toHaveText(`Hi, I'm frame`);
  await browser.close();
  await server.stop();
});

it('FF-004 should resize viewport with fractional device scale factor', async ({ browserType }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43028' });
  // A fractional device scale factor makes the viewport size fractional in CSS pixels,
  // e.g. 400.27x799.9 instead of 400x800. Web content still sees rounded values.
  const browser = await browserType.launch({ firefoxUserPrefs: { 'layout.css.devPixelsPerPx': '1.1' } });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 400, height: 800 });
  expect(await page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([400, 800]);
  await browser.close();
});

it('FF-009 should report configured and effective startup protections', async ({ browserType, browserName, isBidi, headless }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45242' });
  it.skip(browserName !== 'firefox' || isBidi, 'Startup protection diagnostics are only available in Firefox');
  const browser = await browserType.launch({
    firefoxUserPrefs: {
      'security.sandbox.content.level': 1,
      'fission.webContentIsolationStrategy': 1,
      'security.fileuri.strict_origin_policy': true,
    },
  });
  const diagnostics = await browser.startupDiagnostics().catch(error => {
    if (error.message.includes('is not supported'))
      it.skip(true, 'The Firefox build does not include startup protection diagnostics yet');
    throw error;
  });
  expect(diagnostics.contentSandbox.configuredLevel).toBe(1);
  expect(diagnostics.contentSandbox.effectiveLevel).toBeGreaterThanOrEqual(diagnostics.contentSandbox.configuredLevel);
  if (headless)
    expect(diagnostics.preferencesCapturedBeforeFirstProcess).toBe(true);
  const preferences = Object.fromEntries(diagnostics.preferences.map(preference => [preference.name, preference]));
  expect(preferences['security.sandbox.content.level']).toEqual({ name: 'security.sandbox.content.level', value: 1, locked: false });
  expect(preferences['fission.webContentIsolationStrategy']).toEqual({ name: 'fission.webContentIsolationStrategy', value: 1, locked: false });
  expect(preferences['security.fileuri.strict_origin_policy']).toEqual({ name: 'security.fileuri.strict_origin_policy', value: true, locked: false });
  expect(Object.keys(preferences).sort()).toEqual([
    'fission.autostart',
    'fission.webContentIsolationStrategy',
    'security.block_fileuri_script_with_wrong_mime',
    'security.fileuri.strict_origin_policy',
    'security.sandbox.content.level',
    'security.sandbox.gpu.level',
  ]);
  await browser.close();
});

it('FF-010 should report the first initialized content process', async ({ browserType, browserName, isBidi, headless }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45242' });
  it.skip(browserName !== 'firefox' || isBidi, 'Startup protection diagnostics are only available in Firefox');
  const browser = await browserType.launch();
  const beforeNavigation = await browser.startupDiagnostics().catch(error => {
    if (error.message.includes('is not supported'))
      it.skip(true, 'The Firefox build does not include startup protection diagnostics yet');
    throw error;
  });
  if (headless)
    expect(beforeNavigation.contentProcess.firstInitialized).toBe(undefined);
  const page = await browser.newPage();
  await page.goto('data:text/html,<title>first content process</title>');
  const afterNavigation = await browser.startupDiagnostics();
  expect(afterNavigation.contentProcess.createdCount).toBeGreaterThan(0);
  expect(afterNavigation.contentProcess.initializedCount).toBeGreaterThan(0);
  expect(afterNavigation.contentProcess.firstCreated).toEqual({
    childId: expect.any(String),
    osPid: expect.any(Number),
    ordinal: 1,
  });
  expect(afterNavigation.contentProcess.firstInitialized).toEqual({
    childId: expect.any(String),
    osPid: expect.any(Number),
    ordinal: 1,
  });
  expect(afterNavigation.contentProcess.firstInitialized!.osPid).toBeGreaterThan(0);
  expect(afterNavigation.contentProcess.firstInitialized!.ordinal).toBe(1);
  await browser.close();
});
