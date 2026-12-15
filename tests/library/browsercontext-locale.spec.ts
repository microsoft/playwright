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

// `chromeHeader` is what Chrome sends by default when its UI language matches the locale,
// see IDS_ACCEPT_LANGUAGES in Chromium's components_locale_settings_*.xtb.
// `macWebKit` is for WebKit on macOS, which reduces the language in the same way as Safari.
const emulatedLocales: { locale: string, currency: string, formatted: string, chromeHeader?: string, macWebKit: { header: string, locale?: string, formatted?: string } }[] = [
  { locale: 'en-US', currency: 'USD', formatted: '$1,234,567.89', chromeHeader: 'en-US,en;q=0.9', macWebKit: { header: 'en-US,en;q=0.9' } },
  { locale: 'en-GB', currency: 'GBP', formatted: '£1,234,567.89', chromeHeader: 'en-GB,en-US;q=0.9,en;q=0.8', macWebKit: { header: 'en-GB,en;q=0.9' } },
  { locale: 'de-CH', currency: 'CHF', formatted: `CHF 1'234'567.89`, macWebKit: { header: 'de-DE,de;q=0.9', locale: 'de-DE', formatted: '1.234.567,89 CHF' } },
  { locale: 'fr-CA', currency: 'CAD', formatted: '1 234 567,89 $', macWebKit: { header: 'fr-CA,fr;q=0.9' } },
  { locale: 'pt-BR', currency: 'BRL', formatted: 'R$ 1.234.567,89', chromeHeader: 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7', macWebKit: { header: 'pt-BR,pt;q=0.9' } },
  { locale: 'ru-RU', currency: 'RUB', formatted: '1 234 567,89 ₽', chromeHeader: 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7', macWebKit: { header: 'ru', locale: 'ru' } },
  { locale: 'ja-JP', currency: 'JPY', formatted: '¥1,234,568', chromeHeader: 'ja,en-US;q=0.9,en;q=0.8', macWebKit: { header: 'ja', locale: 'ja' } },
  { locale: 'zh-CN', currency: 'CNY', formatted: '¥1,234,567.89', chromeHeader: 'zh-CN,zh;q=0.9', macWebKit: { header: 'zh-CN,zh-Hans;q=0.9' } },
  { locale: 'zh-Hans-CN', currency: 'CNY', formatted: '¥1,234,567.89', macWebKit: { header: 'zh-CN,zh-Hans;q=0.9', locale: 'zh-CN' } },
  { locale: 'ar-EG', currency: 'EGP', formatted: '١٬٢٣٤٬٥٦٧٫٨٩ ج.م.', chromeHeader: 'ar,en-US;q=0.9,en;q=0.8', macWebKit: { header: 'ar', locale: 'ar', formatted: '1,234,567.89 ج.م.' } },
];

// ICU versions differ in space characters, bidi marks, apostrophes and yen sign width.
function normalizeCurrency(text: string) {
  return text.replace(/[\u00a0\u202f]/g, ' ').replace(/[\u061c\u200e\u200f]/g, '').replace(/\u2019/g, `'`).replace(/\uffe5/g, '\u00a5');
}

for (const { locale, currency, formatted, chromeHeader, macWebKit } of emulatedLocales) {
  it(`LC-015 should send Accept-Language header for ${locale}`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44630' },
  }, async ({ browser, server, browserName, isMac, isFrozenWebkit }) => {
    it.skip(browserName === 'chromium' && !chromeHeader, 'Chrome has no UI language for this locale');
    it.fail(browserName === 'chromium', 'Only the emulated locale is sent, without the fallback languages');

    const context = await browser.newContext({ locale });
    const page = await context.newPage();
    const [request] = await Promise.all([
      server.waitForRequest('/empty.html'),
      page.goto(server.EMPTY_PAGE),
    ]);
    const header = request.headers['accept-language'];
    if (browserName === 'chromium')
      expect(header).toBe(chromeHeader);
    else if (browserName === 'webkit' && isMac && !isFrozenWebkit)
      expect(header).toBe(macWebKit.header);
    else
      expect(header).toContain(locale);
    await context.close();
  });

  it(`LC-016 should emulate navigator.language and Intl for ${locale}`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44630' },
  }, async ({ browser, server, browserName, isMac }) => {
    const context = await browser.newContext({ locale });
    const page = await context.newPage();
    await page.goto(server.EMPTY_PAGE);
    const result = await page.evaluate(currency => ({
      language: navigator.language,
      intlLocale: new Intl.NumberFormat().resolvedOptions().locale,
      // No explicit locale, so that the emulated one is used.
      formatted: new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(1234567.891),
    }), currency);
    const expected = { language: locale, intlLocale: locale, formatted };
    if (browserName === 'webkit' && isMac) {
      expected.language = macWebKit.locale ?? locale;
      expected.intlLocale = macWebKit.locale ?? locale;
      expected.formatted = macWebKit.formatted ?? formatted;
    }
    // Firefox adds the script to the default Intl locale.
    if (browserName === 'firefox' && locale === 'zh-CN')
      expected.intlLocale = 'zh-Hans-CN';
    expect({ ...result, formatted: normalizeCurrency(result.formatted) }).toEqual(expected);
    await context.close();
  });
}
