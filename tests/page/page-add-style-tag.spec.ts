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

import { test as it, expect } from './pageTest';
import path from 'path';

it('AT-013 should throw an error if no options are provided', async ({ page, server }) => {
  let error = null;
  try {
    // @ts-ignore
    await page.addStyleTag('/injectedstyle.css');
  } catch (e) {
    error = e;
  }
  expect(error.message).toContain('Provide an object with a `url`, `path` or `content` property');
});

it('AT-014 should work with a url @smoke', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  const styleHandle = await page.addStyleTag({ url: '/injectedstyle.css' });
  expect(styleHandle.asElement()).not.toBeNull();
  expect(await page.evaluate(`window.getComputedStyle(document.querySelector('body')).getPropertyValue('background-color')`)).toBe('rgb(255, 0, 0)');
});

it('AT-015 should throw an error if loading from url fail', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  let error = null;
  try {
    await page.addStyleTag({ url: '/nonexistfile.js' });
  } catch (e) {
    error = e;
  }
  expect(error).not.toBe(null);
});

it('AT-016 should work with a path', async ({ page, server, asset }) => {
  await page.goto(server.EMPTY_PAGE);
  const styleHandle = await page.addStyleTag({ path: asset('injectedstyle.css') });
  expect(styleHandle.asElement()).not.toBeNull();
  expect(await page.evaluate(`window.getComputedStyle(document.querySelector('body')).getPropertyValue('background-color')`)).toBe('rgb(255, 0, 0)');
});

it('AT-017 should include sourceURL when path is provided', async ({ page, server, asset }) => {
  await page.goto(server.EMPTY_PAGE);
  await page.addStyleTag({ path: asset('injectedstyle.css') });
  const styleHandle = await page.$('style');
  const styleContent = await page.evaluate(style => style.innerHTML, styleHandle);
  expect(styleContent).toContain(path.join('assets', 'injectedstyle.css'));
});

it('AT-018 should work with content', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  const styleHandle = await page.addStyleTag({ content: 'body { background-color: green; }' });
  expect(styleHandle.asElement()).not.toBeNull();
  expect(await page.evaluate(`window.getComputedStyle(document.querySelector('body')).getPropertyValue('background-color')`)).toBe('rgb(0, 128, 0)');
});

it('AT-019 should throw when added with content to the CSP page', async ({ page, server }) => {
  await page.goto(server.PREFIX + '/csp.html');
  let error = null;
  await page.addStyleTag({ content: 'body { background-color: green; }' }).catch(e => error = e);
  expect(error).toBeTruthy();
});

it('AT-020 should throw when added with URL to the CSP page', async ({ page, server, isAndroid }) => {
  it.skip(isAndroid, 'No cross-process on Android');

  await page.goto(server.PREFIX + '/csp.html');
  let error = null;
  await page.addStyleTag({ url: server.CROSS_PROCESS_PREFIX + '/injectedstyle.css' }).catch(e => error = e);
  expect(error).toBeTruthy();
});

it('AT-022 should ignore CSP errors from an unrelated stylesheet', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44984' } }, async ({ page, server }) => {
  server.setCSP('/empty.html', `style-src 'self'`);
  server.setRoute('/style.css', async (request, response) => {
    await page.evaluate(() => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'http://blocked.test/style.css';
      document.head.appendChild(link);
      return new Promise(resolve => link.onerror = resolve);
    });
    response.setHeader('Content-Type', 'text/css');
    response.end('body { color: rgb(0, 128, 0); }');
  });
  await page.goto(server.EMPTY_PAGE);
  const handle = await page.addStyleTag({ url: '/style.css' });
  expect(handle.asElement()).not.toBeNull();
  await expect(page.locator('body')).toHaveCSS('color', 'rgb(0, 128, 0)');
});
