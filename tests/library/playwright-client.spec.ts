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
import path from 'path';

import { playwrightTest as it, expect } from '../config/browserTest';

it.skip(({ mode }) => mode !== 'default');

const kBundlePath = path.join(__dirname, '..', '..', 'packages', 'playwright-client', 'lib', 'index.mjs');

it('PC-002 should not connect from a web page to a bound browser', async ({ browser, browserName, channel, server }) => {
  // In WSL the browser runs in the guest and reaches the host over mirrored networking, which
  // mirrors the IPv4 loopback but not the host's IPv6 `::1`; bind to 127.0.0.1.
  const { endpoint } = await browser.bind('playwright-client-test', { port: 0, host: channel === 'webkit-wsl' ? '127.0.0.1' : undefined });

  server.setRoute('/playwright-client.mjs', (req, res) => {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end(fs.readFileSync(kBundlePath));
  });

  // The page has the origin of the test server, not of the bound browser, so the server refuses it.
  const hostPage = await browser.newPage();
  await hostPage.goto(server.EMPTY_PAGE);
  const result = await hostPage.evaluate(async ({ bundleUrl, endpoint, browserName }) => {
    const { connect } = await import(bundleUrl);
    return await connect(endpoint, browserName, {}).then(() => 'connected', () => 'refused');
  }, { bundleUrl: server.PREFIX + '/playwright-client.mjs', endpoint, browserName });
  expect(result).toBe('refused');

  await hostPage.close();
  await browser.unbind();
});
