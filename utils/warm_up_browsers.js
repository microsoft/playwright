#!/usr/bin/env node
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

// A freshly installed browser may need minutes to produce its first frame, for example
// headless Chromium on the macOS Intel bots. Without a warm-up, the first tests that click
// in each worker time out. Run this script before the tests to take that delay first.
//
// Usage: node utils/warm_up_browsers.js <browser name>...

const playwright = require('playwright-core');

const kWarmUpTimeout = 5 * 60 * 1000;

async function warmUp(browserName) {
  const startTime = Date.now();
  let browser;
  try {
    browser = await playwright[browserName].launch();
    const page = await browser.newPage();
    await page.goto('data:text/html,<button>Warm up</button>', { timeout: kWarmUpTimeout });
    await page.click('button', { timeout: kWarmUpTimeout });
    console.log(`Warmed up ${browserName} in ${Date.now() - startTime}ms`);
  } catch (e) {
    // Do not fail the job. The tests give a better error for a browser that does not start.
    console.error(`Failed to warm up ${browserName} after ${Date.now() - startTime}ms: ${e}`);
  } finally {
    await browser?.close().catch(() => {});
  }
}

(async () => {
  const browserNames = process.argv.slice(2);
  const unknown = browserNames.filter(name => !['chromium', 'firefox', 'webkit'].includes(name));
  if (!browserNames.length || unknown.length) {
    console.error(`Usage: node ${process.argv[1]} <chromium|firefox|webkit>...`);
    process.exit(1);
  }
  for (const browserName of browserNames)
    await warmUp(browserName);
})();
