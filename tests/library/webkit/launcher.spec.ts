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

import { playwrightTest as test, expect } from '../../config/browserTest';

import type { Page } from 'playwright-core';

test.skip(({ isFrozenWebkit }) => isFrozenWebkit, 'Launch settings require a recent WebKit build');

test.use({
  launchOptions: async ({ launchOptions }, use) => {
    await use({ ...launchOptions, webkitSettings: { TabsToLinks: true } });
  },
});

for (const tabsToLinks of [true, false]) {
  test(`BT-107 should ${tabsToLinks ? 'include' : 'skip'} links when tabbing on the initial page of a persistent context`, async ({ launchPersistent }) => {
    const { page } = await launchPersistent({ webkitSettings: { TabsToLinks: tabsToLinks } });
    await page.setContent('<input><a href="#">Link</a><input>');

    await page.getByRole('textbox').first().focus();
    await page.keyboard.press('Tab');
    await expect(tabsToLinks ? page.getByRole('link') : page.getByRole('textbox').last()).toBeFocused();
  });
}

test('BT-108 should tab through buttons and links when the browser opts in', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44323' } }, async ({ page }) => {
  await checkTabFocus(page);
});

async function checkTabFocus(page: Page) {
  await page.setContent(`
    <button>First</button>
    <button>Second</button>
    <a href="#">Link</a>
    <script>
      document.addEventListener('keydown', event => {
        if (event.key === 'Tab')
          document.body.dataset.tabAltKey = String(event.altKey);
      });
    </script>
  `);
  const first = page.getByRole('button', { name: 'First' });
  const second = page.getByRole('button', { name: 'Second' });
  const link = page.getByRole('link', { name: 'Link' });
  await first.focus();
  await page.keyboard.press('Tab');
  await expect(second).toBeFocused();
  await expect(page.locator('body')).toHaveAttribute('data-tab-alt-key', 'false');
  await page.keyboard.press('Tab');
  await expect(link).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(second).toBeFocused();
}
