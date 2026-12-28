/**
 * Copyright (c) Microsoft Corporation. All rights reserved.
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

import { browserTest as test, expect } from '../config/browserTest';
import type { ConsoleMessage, ElementHandle } from 'playwright-core';

test('BC-090 should omit context console arguments with a regular page listener', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45032' } }, async ({ context, page }) => {
  const textMessages: ConsoleMessage[] = [];
  context.on('console', message => textMessages.push(message), { omitArgs: true });
  const [message] = await Promise.all([
    page.waitForEvent('console'),
    page.evaluate(() => console.log({ foo: 'bar' })),
  ]);
  expect(textMessages).toHaveLength(1);
  expect(textMessages[0].text()).toBe(message.text());
  expect(textMessages[0].args()).toEqual([]);
  expect(await message.args()[0].jsonValue()).toEqual({ foo: 'bar' });
});

test('BC-091 should not transfer omitted console arguments from unrelated pages', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45032' } }, async ({ context, page }) => {
  const otherPage = await context.newPage();
  const messages: ConsoleMessage[] = [];
  page.on('console', message => messages.push(message), { omitArgs: true });
  const channel = (context as typeof context & { _channel: { on(event: string, listener: (message: unknown) => void): void } })._channel;
  const events: unknown[] = [];
  channel.on('console', message => events.push(message));
  await otherPage.evaluate(() => console.log({ unrelated: true }));
  expect(events).toHaveLength(0);
  expect(messages).toHaveLength(0);
  await page.evaluate(() => console.log({ related: true }));
  expect(events).toHaveLength(1);
  expect(messages).toHaveLength(1);
  expect(messages[0].args()).toEqual([]);
});

test('BC-092 should omit console arguments with a regular listener on another page', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45032' } }, async ({ context, page }) => {
  const otherPage = await context.newPage();
  otherPage.on('console', () => {});
  const messages: ConsoleMessage[] = [];
  page.on('console', message => messages.push(message), { omitArgs: true });
  const channel = (context as typeof context & { _channel: { on(event: string, listener: (message: { args?: unknown[] }) => void): void } })._channel;
  const events: { args?: unknown[] }[] = [];
  channel.on('console', message => events.push(message));
  await page.evaluate(() => console.log({ foo: 'bar' }));
  expect(messages).toHaveLength(1);
  expect(events).toHaveLength(1);
  expect(events[0].args).toBe(undefined);
});

test('BC-032 console event should work @smoke', async ({ page }) => {
  const [, message] = await Promise.all([
    page.evaluate(() => console.log('hello')),
    page.context().waitForEvent('console'),
  ]);

  expect(message.text()).toBe('hello');
  expect(message.page()).toBe(page);
});

test('BC-033 console event should work with element handles', async ({ page }) => {
  await page.setContent('<body>hello</body>');
  const [message] = await Promise.all([
    page.context().waitForEvent('console'),
    page.evaluate(() => console.log(document.body)),
  ]);
  const body = message.args()[0];
  expect(await body.evaluate(x => x.nodeName)).toBe('BODY');
  await (body as ElementHandle).click();
});

test('BC-034 console event should work in popup', async ({ page }) => {
  const [, message, popup] = await Promise.all([
    page.evaluate(() => {
      const win = window.open('');
      (win as any).console.log('hello');
    }),
    page.context().waitForEvent('console'),
    page.waitForEvent('popup'),
  ]);

  expect(message.text()).toBe('hello');
  expect(message.page()).toBe(popup);
});

test('BC-035 console event should work in popup 2', async ({ page, browserName, isBidi }) => {
  test.fixme(browserName === 'firefox' && !isBidi, 'console message from javascript: url is not reported at all');

  const [, message, popup] = await Promise.all([
    page.evaluate(async () => {
      const win = window.open('javascript:console.log("hello")')!;
      await new Promise(f => window.builtins.setTimeout(f, 0));
      win.close();
    }),
    page.context().waitForEvent('console', msg => msg.type() === 'log'),
    page.context().waitForEvent('page'),
  ]);

  expect(message.text()).toBe('hello');
  expect(message.page()).toBe(popup);
});

test('BC-036 console event should work in immediately closed popup', async ({ page, browserName, isBidi }) => {
  test.fixme(browserName === 'firefox' && !isBidi, 'console message is not reported at all');

  const [, message, popup] = await Promise.all([
    page.evaluate(async () => {
      const win = window.open()!;
      (win as any).console.log('hello');
      win.close();
    }),
    page.context().waitForEvent('console'),
    page.waitForEvent('popup'),
  ]);

  expect(message.text()).toBe('hello');
  expect(message.page()).toBe(popup);
});

test('BC-037 dialog event should work @smoke', async ({ page }) => {
  const promise = page.evaluate(() => prompt('hey?'));
  const [dialog1, dialog2] = await Promise.all([
    page.context().waitForEvent('dialog'),
    page.waitForEvent('dialog'),
  ]);

  expect(dialog1).toBe(dialog2);
  expect(dialog1.message()).toBe('hey?');
  expect(dialog1.page()).toBe(page);
  await dialog1.accept('hello');
  expect(await promise).toBe('hello');
});

test('BC-038 dialogclosed event should work', async ({ page }) => {
  const promise = page.evaluate(() => prompt('hey?'));
  const dialog = await page.context().waitForEvent('dialog');
  const [closed1, closed2] = await Promise.all([
    page.context().waitForEvent('dialogclosed'),
    page.waitForEvent('dialogclosed'),
    dialog.accept('hello'),
  ]);
  expect(closed1).toBe(dialog);
  expect(closed2).toBe(dialog);
  expect(await promise).toBe('hello');
});

test('BC-039 dialog event should work in popup', async ({ page }) => {
  const promise = page.evaluate(() => {
    const win = window.open('');
    return (win as any).prompt('hey?');
  });

  const [dialog, popup] = await Promise.all([
    page.context().waitForEvent('dialog'),
    page.waitForEvent('popup'),
  ]);

  expect(dialog.message()).toBe('hey?');
  expect(dialog.page()).toBe(popup);
  await dialog.accept('hello');
  expect(await promise).toBe('hello');
});

test('BC-040 dialog event should work in popup 2', async ({ page, browserName, isBidi }) => {
  test.fixme(browserName === 'firefox' && !isBidi, 'dialog from javascript: url is not reported at all');

  const promise = page.evaluate(async () => {
    window.open('javascript:prompt("hey?")');
  });

  const dialog = await page.context().waitForEvent('dialog');

  expect(dialog.message()).toBe('hey?');
  expect(dialog.page()).toBe(null);
  await dialog.accept('hello');
  await promise;
});

test('BC-041 dialog event should work in immediately closed popup', async ({ page }) => {
  const promise = page.evaluate(async () => {
    const win = window.open()!;
    const result = (win as any).prompt('hey?');
    win.close();
    return result;
  });

  const [dialog, popup] = await Promise.all([
    page.context().waitForEvent('dialog'),
    page.waitForEvent('popup'),
  ]);

  expect(dialog.message()).toBe('hey?');
  expect(dialog.page()).toBe(popup);
  await dialog.accept('hello');
  expect(await promise).toBe('hello');
});

test('BC-042 dialog event should work with inline script tag', async ({ page, server }) => {
  server.setRoute('/popup.html', (req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(`<script>window.result = prompt('hey?')</script>`);
  });

  await page.goto(server.EMPTY_PAGE);
  await page.setContent(`<a href='popup.html' target=_blank>Click me</a>`);

  const promise = page.click('a');
  const [dialog, popup] = await Promise.all([
    page.context().waitForEvent('dialog'),
    page.context().waitForEvent('page'),
  ]);

  expect(dialog.message()).toBe('hey?');
  expect(dialog.page()).toBe(popup);
  await dialog.accept('hello');
  await promise;
  await expect.poll(() => popup.evaluate('window.result')).toBe('hello');
});

test('BC-043 weberror event should work', async ({ page }) => {
  const [webError] = await Promise.all([
    page.context().waitForEvent('weberror'),
    page.setContent('<script>throw new Error("boom")</script>'),
  ]);
  expect(webError.page()).toBe(page);
  expect(webError.error().stack).toContain('boom');
});

test('BC-044 weberror event should include location', async ({ page, server }) => {
  server.setRoute('/error.js', (req, res) => {
    res.setHeader('content-type', 'application/javascript');
    res.end(`
      function foo() {
        throw new Error('boom');
      }
      foo();
    `);
  });

  server.setRoute('/error.html', (req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<script src="/error.js"></script>');
  });

  const [webError] = await Promise.all([
    page.context().waitForEvent('weberror'),
    page.goto(server.PREFIX + '/error.html'),
  ]);

  const location = webError.location();
  expect(location.url).toBe(`${server.PREFIX}/error.js`);
  expect(location.line).toBe(2);
  expect(location.column).toBeGreaterThan(0); // column is not consistent across browsers
});

test('BC-045 pageload event should work @smoke', async ({ page, server }) => {
  const [eventPage] = await Promise.all([
    page.context().waitForEvent('pageload'),
    page.goto(server.EMPTY_PAGE),
  ]);
  expect(eventPage).toBe(page);
});

test('BC-046 framenavigated event should work @smoke', async ({ page, server }) => {
  const [frame] = await Promise.all([
    page.context().waitForEvent('framenavigated'),
    page.goto(server.EMPTY_PAGE),
  ]);
  expect(frame).toBe(page.mainFrame());
  expect(frame.url()).toBe(server.EMPTY_PAGE);
});

test('BC-047 pageclose event should work @smoke', async ({ context }) => {
  const page = await context.newPage();
  const [closed] = await Promise.all([
    context.waitForEvent('pageclose'),
    page.close(),
  ]);
  expect(closed).toBe(page);
});

test('BC-048 frameattached event should work @smoke', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  const [frame] = await Promise.all([
    page.context().waitForEvent('frameattached'),
    page.evaluate(() => {
      const iframe = document.createElement('iframe');
      iframe.src = 'about:blank';
      document.body.appendChild(iframe);
    }),
  ]);
  expect(frame.parentFrame()).toBe(page.mainFrame());
});

test('BC-049 framedetached event should work @smoke', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  await page.evaluate(() => {
    const iframe = document.createElement('iframe');
    iframe.id = 'x';
    iframe.src = 'about:blank';
    document.body.appendChild(iframe);
  });
  await page.waitForSelector('iframe');
  const [frame] = await Promise.all([
    page.context().waitForEvent('framedetached'),
    page.evaluate(() => document.getElementById('x')!.remove()),
  ]);
  expect(frame.parentFrame()).toBe(page.mainFrame());
});

test('BC-050 download event should work @smoke', async ({ page, server }) => {
  server.setRoute('/download', (req, res) => {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment; filename=file.txt');
    res.end('Hello world');
  });
  await page.setContent(`<a href="${server.PREFIX}/download">download</a>`);
  const [download] = await Promise.all([
    page.context().waitForEvent('download'),
    page.click('a'),
  ]);
  expect(download.suggestedFilename()).toBe('file.txt');
  expect(download.page()).toBe(page);
});
