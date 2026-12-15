/**
 * Copyright 2018 Google Inc. All rights reserved.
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

import { browserTest as it, expect } from '../config/browserTest';

it('LC-001 should affect accept-language header @smoke', async ({ browser, server, browserName, isMac, isFrozenWebkit }) => {
  const context = await browser.newContext({ locale: 'fr-CH' });
  const page = await context.newPage();
  const [request] = await Promise.all([
    server.waitForRequest('/empty.html'),
    page.goto(server.EMPTY_PAGE),
  ]);
  // WebKit on macOS reduces the language in the same way as Safari.
  const expected = browserName === 'webkit' && isMac && !isFrozenWebkit ? 'fr-FR' : 'fr-CH';
  expect((request.headers['accept-language'] as string).substr(0, 5)).toBe(expected);
  await context.close();
});

it('LC-002 should affect navigator.language', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'fr-FR' });
  const page = await context.newPage();
  expect(await page.evaluate(() => navigator.language)).toBe('fr-FR');
  await context.close();
});

it('LC-003 should format number', async ({ browser, server }) => {
  {
    const context = await browser.newContext({ locale: 'en-US' });
    const page = await context.newPage();
    await page.goto(server.EMPTY_PAGE);
    expect(await page.evaluate(() => (1000000.50).toLocaleString())).toBe('1,000,000.5');
    await context.close();
  }
  {
    const context = await browser.newContext({ locale: 'fr-FR' });
    const page = await context.newPage();
    await page.goto(server.EMPTY_PAGE);
    expect(await page.evaluate(() => (1000000.50).toLocaleString().replace(/\s/g, ' '))).toBe('1 000 000,5');
    await context.close();
  }
});

it('LC-004 should format date', async ({ browser, server, browserName }) => {
  {
    const context = await browser.newContext({ locale: 'en-US', timezoneId: 'America/Los_Angeles' });
    const page = await context.newPage();
    await page.goto(server.EMPTY_PAGE);
    const formatted = 'Sat Nov 19 2016 10:12:34 GMT-0800 (Pacific Standard Time)';
    expect(await page.evaluate(() => new Date(1479579154987).toString())).toBe(formatted);
    await context.close();
  }
  {
    const context = await browser.newContext({ locale: 'de-DE', timezoneId: 'Europe/Berlin' });
    const page = await context.newPage();
    await page.goto(server.EMPTY_PAGE);
    const formatted = 'Sat Nov 19 2016 19:12:34 GMT+0100 (Mitteleuropäische Normalzeit)';
    expect(await page.evaluate(() => new Date(1479579154987).toString())).toBe(formatted);
    await context.close();
  }
});

it('LC-005 should format number in popups', async ({ browser, server }) => {
  const context = await browser.newContext({ locale: 'fr-FR' });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);

  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(url => window.open(url), server.PREFIX + '/formatted-number.html'),
  ]);
  await popup.waitForLoadState('domcontentloaded');
  const result = await popup.evaluate('window["result"]');
  expect(result).toBe('1 000 000,5');
  await context.close();
});

it('LC-006 should affect navigator.language in popups', async ({ browser, server }) => {
  const context = await browser.newContext({ locale: 'fr-FR' });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(url => window.open(url), server.PREFIX + '/formatted-number.html'),
  ]);
  await popup.waitForLoadState('domcontentloaded');
  const result = await popup.evaluate('window.initialNavigatorLanguage');
  expect(result).toBe('fr-FR');
  await context.close();
});

it('LC-007 should work for multiple pages sharing same process', async ({ browser, server }) => {
  const context = await browser.newContext({ locale: 'ru-RU' });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  let [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(url => { window.open(url); }, server.EMPTY_PAGE),
  ]);
  [popup] = await Promise.all([
    popup.waitForEvent('popup'),
    popup.evaluate(url => { window.open(url); }, server.EMPTY_PAGE),
  ]);
  await context.close();
});

it('LC-008 should be isolated between contexts', async ({ browser, server }) => {
  it.slow();

  const context1 = await browser.newContext({ locale: 'en-US' });
  const promises = [];
  // By default firefox limits number of child web processes to 8.
  for (let i = 0; i < 8; i++)
    promises.push(context1.newPage());
  await Promise.all(promises);

  const context2 = await browser.newContext({ locale: 'ru-RU' });
  const page2 = await context2.newPage();

  const localeNumber = () => (1000000.50).toLocaleString();
  const numbers = await Promise.all(context1.pages().map(page => page.evaluate(localeNumber)));

  numbers.forEach(value => expect(value).toBe('1,000,000.5'));
  expect(await page2.evaluate(localeNumber)).toBe('1 000 000,5');

  await Promise.all([
    context1.close(),
    context2.close()
  ]);
});

it('LC-009 should not change default locale in another context', async ({ browser }) => {
  async function getContextLocale(context) {
    const page = await context.newPage();
    return await page.evaluate(() => (new Intl.NumberFormat()).resolvedOptions().locale);
  }

  let defaultLocale;
  {
    const context = await browser.newContext();
    defaultLocale = await getContextLocale(context);
    await context.close();
  }
  const localeOverride = defaultLocale === 'es-MX' ? 'de-DE' : 'es-MX';
  {
    const context = await browser.newContext({ locale: localeOverride });
    expect(await getContextLocale(context)).toBe(localeOverride);
    await context.close();
  }
  {
    const context = await browser.newContext();
    expect(await getContextLocale(context)).toBe(defaultLocale);
    await context.close();
  }
});

it('LC-010 should propagate locale to workers', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43484' },
}, async ({ browser, browserName, server, isMac, isFrozenWebkit }) => {
  const context = await browser.newContext({ locale: 'ru-RU' });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  const [msg, languages, request] = await Promise.all([
    page.waitForEvent('console', e => e.text().startsWith('locale:')),
    page.waitForEvent('console', e => e.text().startsWith('languages:')),
    server.waitForRequest('/title.html'),
    page.evaluate(url => new Worker(URL.createObjectURL(new Blob([`
      console.log("locale:" + Intl.NumberFormat().resolvedOptions().locale);
      console.log("languages:" + navigator.languages);
      fetch(${JSON.stringify(url)});
    `], { type: 'application/javascript' }))), server.PREFIX + '/title.html'),
  ]);
  if (browserName === 'webkit') {
    // Webkit on Ubuntu is "ru-RU", and on other platforms is "ru"
    expect(msg.text()).toContain('locale:ru');
    expect(languages.text()).toContain('languages:ru');
  } else {
    expect(msg.text()).toBe('locale:ru-RU');
    expect(languages.text()).toBe('languages:ru-RU');
  }
  // WebKit on macOS reduces the language in the same way as Safari.
  if (browserName === 'webkit' && isMac && !isFrozenWebkit)
    expect(request.headers['accept-language']).toBe('ru');
  else
    expect(request.headers['accept-language']).toContain('ru-RU');
  await context.close();
});

it('LC-011 should affect Intl.DateTimeFormat().resolvedOptions().locale', async ({ browser, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/27802' });
  const context = await browser.newContext({ locale: 'en-GB' });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  expect(await page.evaluate(() => (new Intl.DateTimeFormat()).resolvedOptions().locale)).toBe('en-GB');
  await context.close();
});

it('LC-012 should send user Accept-Language header', {
  annotation: [{ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23732' }],
}, async ({ browser, server }) => {
  const context = await browser.newContext({ locale: 'en-GB' });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  {
    const reqPromise = server.waitForRequest('/empty.html');
    await page.evaluate(async url => {
      await fetch(url, {
        headers: {
          'Content-Type': 'application/json',
          'Accept-Language': 'de'
        },
      });
    }, server.EMPTY_PAGE);
    const req = await reqPromise;
    expect(req.headers['accept-language']).toBe('de');
  }
  {
    const reqPromise = server.waitForRequest('/empty.html');
    await page.evaluate(async url => {
      await fetch(url, {
        headers: {
          'Content-Type': 'application/json'
        },
      });
    }, server.EMPTY_PAGE);
    const req = await reqPromise;
    expect(req.headers['accept-language']).toContain('en-GB');
  }
  await context.close();
});

it('LC-013 should send Accept-Language header on WebSocket handshake', {
  annotation: [{ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23732' }],
}, async ({ browser, server, browserName, browserMajorVersion }) => {
  it.fixme(browserName === 'chromium' && browserMajorVersion < 151, 'Chromium before 151 sends the browser Accept-Language instead of the emulated locale on WebSocket handshake');

  const context = await browser.newContext({ locale: 'en-GB' });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  const reqPromise = server.waitForWebSocketConnectionRequest();
  await page.evaluate(port => { new WebSocket(`ws://localhost:${port}/ws`); }, server.PORT);
  const req = await reqPromise;
  expect(req.headers['accept-language']).toContain('en-GB');
  await context.close();
});

it('LC-014 should send Accept-Language header on WebSocket handshake from a worker', {
  annotation: [{ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/13919' }],
}, async ({ browser, server, browserName, browserMajorVersion }) => {
  it.fixme(browserName === 'chromium' && browserMajorVersion < 151, 'Chromium before 151 sends the browser Accept-Language instead of the emulated locale on WebSocket handshake');

  const context = await browser.newContext({ locale: 'en-GB' });
  const page = await context.newPage();
  await page.goto(server.EMPTY_PAGE);
  const reqPromise = server.waitForWebSocketConnectionRequest();
  await page.evaluate(port => {
    const code = `new WebSocket(${JSON.stringify(`ws://localhost:${port}/ws`)});`;
    new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  }, server.PORT);
  const req = await reqPromise;
  expect(req.headers['accept-language']).toContain('en-GB');
  await context.close();
});

type BrowserLocale = {
  // Accept-Language header.
  header: string;
  // navigator.language.
  language: string;
  // Default Intl locale.
  intl: string;
  // 1234567.891 formatted as `currency` in the default Intl locale.
  formatted: string;
};

// What the stock browsers use when the operating system language is `locale`:
// - Chrome: IDS_ACCEPT_LANGUAGES in components/strings/components_locale_settings_*.xtb, Intl uses the UI language.
// - Firefox: locale_service_default_accept_languages() in intl/locale/rust/locale_service_glue, Intl uses the OS region
//   and SpiderMonkey maps zh-CN to zh-Hans-CN, see oldStyleLanguageTagMappings.
// - WebKit: measured in Safari 27.2 on macOS.
const stockLocales: { locale: string, currency: string, chromium: BrowserLocale, firefox: BrowserLocale, webkit: BrowserLocale }[] = [
  {
    locale: 'en-US',
    currency: 'USD',
    chromium: { header: 'en-US,en;q=0.9', language: 'en-US', intl: 'en-US', formatted: '$1,234,567.89' },
    firefox: { header: 'en-US,en;q=0.9', language: 'en-US', intl: 'en-US', formatted: '$1,234,567.89' },
    webkit: { header: 'en-US,en;q=0.9', language: 'en-US', intl: 'en-US', formatted: '$1,234,567.89' },
  },
  {
    locale: 'en-GB',
    currency: 'GBP',
    chromium: { header: 'en-GB,en-US;q=0.9,en;q=0.8', language: 'en-GB', intl: 'en-GB', formatted: '£1,234,567.89' },
    firefox: { header: 'en-GB,en;q=0.9', language: 'en-GB', intl: 'en-GB', formatted: '£1,234,567.89' },
    webkit: { header: 'en-GB,en;q=0.9', language: 'en-GB', intl: 'en-GB', formatted: '£1,234,567.89' },
  },
  {
    locale: 'de-CH',
    currency: 'CHF',
    chromium: { header: 'de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7', language: 'de-DE', intl: 'de', formatted: '1.234.567,89 CHF' },
    firefox: { header: 'de,en-US;q=0.9,en;q=0.8', language: 'de', intl: 'de-CH', formatted: `CHF 1'234'567.89` },
    webkit: { header: 'de-DE,de;q=0.9', language: 'de-DE', intl: 'de-DE', formatted: '1.234.567,89 CHF' },
  },
  {
    locale: 'fr-CA',
    currency: 'CAD',
    chromium: { header: 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7', language: 'fr-FR', intl: 'fr', formatted: '1 234 567,89 $CA' },
    firefox: { header: 'fr,fr-FR;q=0.9,en-US;q=0.8,en;q=0.7', language: 'fr', intl: 'fr-CA', formatted: '1 234 567,89 $' },
    webkit: { header: 'fr-CA,fr;q=0.9', language: 'fr-CA', intl: 'fr-CA', formatted: '1 234 567,89 $' },
  },
  {
    locale: 'pt-BR',
    currency: 'BRL',
    chromium: { header: 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7', language: 'pt-BR', intl: 'pt-BR', formatted: 'R$ 1.234.567,89' },
    firefox: { header: 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7', language: 'pt-BR', intl: 'pt-BR', formatted: 'R$ 1.234.567,89' },
    webkit: { header: 'pt-BR,pt;q=0.9', language: 'pt-BR', intl: 'pt-BR', formatted: 'R$ 1.234.567,89' },
  },
  {
    locale: 'ru-RU',
    currency: 'RUB',
    chromium: { header: 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7', language: 'ru-RU', intl: 'ru', formatted: '1 234 567,89 ₽' },
    firefox: { header: 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7', language: 'ru-RU', intl: 'ru-RU', formatted: '1 234 567,89 ₽' },
    webkit: { header: 'ru', language: 'ru', intl: 'ru', formatted: '1 234 567,89 ₽' },
  },
  {
    locale: 'ja-JP',
    currency: 'JPY',
    chromium: { header: 'ja,en-US;q=0.9,en;q=0.8', language: 'ja', intl: 'ja', formatted: '¥1,234,568' },
    firefox: { header: 'ja,en-US;q=0.9,en;q=0.8', language: 'ja', intl: 'ja-JP', formatted: '¥1,234,568' },
    webkit: { header: 'ja', language: 'ja', intl: 'ja', formatted: '¥1,234,568' },
  },
  {
    locale: 'zh-CN',
    currency: 'CNY',
    chromium: { header: 'zh-CN,zh;q=0.9', language: 'zh-CN', intl: 'zh-CN', formatted: '¥1,234,567.89' },
    firefox: { header: 'zh-CN,zh;q=0.9,zh-TW;q=0.8,zh-HK;q=0.7,en-US;q=0.6,en;q=0.5', language: 'zh-CN', intl: 'zh-Hans-CN', formatted: '¥1,234,567.89' },
    webkit: { header: 'zh-CN,zh-Hans;q=0.9', language: 'zh-CN', intl: 'zh-CN', formatted: '¥1,234,567.89' },
  },
  {
    locale: 'zh-Hans-CN',
    currency: 'CNY',
    chromium: { header: 'zh-CN,zh;q=0.9', language: 'zh-CN', intl: 'zh-CN', formatted: '¥1,234,567.89' },
    firefox: { header: 'zh-CN,zh;q=0.9,zh-TW;q=0.8,zh-HK;q=0.7,en-US;q=0.6,en;q=0.5', language: 'zh-CN', intl: 'zh-Hans-CN', formatted: '¥1,234,567.89' },
    webkit: { header: 'zh-CN,zh-Hans;q=0.9', language: 'zh-CN', intl: 'zh-CN', formatted: '¥1,234,567.89' },
  },
  {
    locale: 'ar-EG',
    currency: 'EGP',
    chromium: { header: 'ar,en-US;q=0.9,en;q=0.8', language: 'ar', intl: 'ar', formatted: '1,234,567.89 ج.م.' },
    firefox: { header: 'ar,en-US;q=0.9,en;q=0.8', language: 'ar', intl: 'ar-EG', formatted: '١٬٢٣٤٬٥٦٧٫٨٩ ج.م.' },
    webkit: { header: 'ar', language: 'ar', intl: 'ar', formatted: '1,234,567.89 ج.م.' },
  },
];

// ICU versions differ in space characters, bidi marks, apostrophes and yen sign width.
function normalizeCurrency(text: string) {
  return text.replace(/[\u00a0\u202f]/g, ' ').replace(/[\u061c\u200e\u200f]/g, '').replace(/\u2019/g, `'`).replace(/\uffe5/g, '\u00a5');
}

for (const stock of stockLocales) {
  const { locale, currency } = stock;

  it(`LC-015 should send the same Accept-Language header as the stock browser for ${locale}`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44630' },
  }, async ({ browser, server, browserName, isFrozenWebkit }) => {
    it.skip(isFrozenWebkit);
    it.fixme(browserName === 'webkit', 'Only the emulated locale is sent, Safari reduces it and adds the fallback languages');
    it.fail(browserName === 'chromium' || browserName === 'firefox', 'Only the emulated locale is sent, without the fallback languages');

    const context = await browser.newContext({ locale });
    const page = await context.newPage();
    const [request] = await Promise.all([
      server.waitForRequest('/empty.html'),
      page.goto(server.EMPTY_PAGE),
    ]);
    expect(request.headers['accept-language']).toBe(stock[browserName].header);
    await context.close();
  });

  it(`LC-016 should have the same navigator.language as the stock browser for ${locale}`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44630' },
  }, async ({ browser, browserName, isMac, isFrozenWebkit }) => {
    it.skip(isFrozenWebkit);
    it.fixme(browserName === 'webkit' && !isMac, 'The emulated locale is not reduced in the same way as in Safari');
    it.fail((browserName === 'chromium' || browserName === 'firefox') && ['de-CH', 'fr-CA', 'ja-JP', 'zh-Hans-CN', 'ar-EG'].includes(locale), 'The emulated locale is used as is');

    const context = await browser.newContext({ locale });
    const page = await context.newPage();
    expect(await page.evaluate(() => navigator.language)).toBe(stock[browserName].language);
    await context.close();
  });

  it(`LC-017 should have the same default Intl locale as the stock browser for ${locale}`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44630' },
  }, async ({ browser, browserName, isMac, isFrozenWebkit }) => {
    it.skip(isFrozenWebkit);
    it.fixme(browserName === 'webkit' && !isMac, 'The emulated locale is not reduced in the same way as in Safari');
    it.fail(browserName === 'chromium' && ['de-CH', 'fr-CA', 'ru-RU', 'ja-JP', 'zh-Hans-CN', 'ar-EG'].includes(locale), 'Chrome uses its UI language');

    const context = await browser.newContext({ locale });
    const page = await context.newPage();
    const result = await page.evaluate(currency => ({
      intl: new Intl.NumberFormat().resolvedOptions().locale,
      // No explicit locale, so that the default one is used.
      formatted: new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(1234567.891),
    }), currency);
    expect({ ...result, formatted: normalizeCurrency(result.formatted) }).toEqual({
      intl: stock[browserName].intl,
      formatted: stock[browserName].formatted,
    });
    await context.close();
  });
}
