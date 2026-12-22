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

import { test as it, expect } from './pageTest';

it('SE-071 getByTestId should work', async ({ page }) => {
  await page.setContent('<div><div data-testid="Hello">Hello world</div></div>');
  await expect(page.getByTestId('Hello')).toHaveText('Hello world');
  await expect(page.mainFrame().getByTestId('Hello')).toHaveText('Hello world');
  await expect(page.locator('div').getByTestId('Hello')).toHaveText('Hello world');
});

it('SE-072 getByTestId with custom testId should work', async ({ page, playwright }) => {
  await page.setContent('<div><div data-my-custom-testid="Hello">Hello world</div></div>');
  playwright.selectors.setTestIdAttribute('data-my-custom-testid');
  await expect(page.getByTestId('Hello')).toHaveText('Hello world');
  await expect(page.mainFrame().getByTestId('Hello')).toHaveText('Hello world');
  await expect(page.locator('div').getByTestId('Hello')).toHaveText('Hello world');
});

it('SE-073 getByTestId with comma-separated testIdAttributes should match any', async ({ page, playwright }) => {
  await page.setContent(`
    <section>
      <div data-pw="Hello">first</div>
      <div data-ti="Hello">second</div>
      <div data-testid="Hello">third</div>
    </section>
  `);
  playwright.selectors.setTestIdAttribute('data-pw,data-ti');
  await expect(page.getByTestId('Hello')).toHaveCount(2);
  await expect(page.getByTestId('Hello')).toHaveText(['first', 'second']);
  await expect(page.mainFrame().getByTestId('Hello')).toHaveCount(2);
  await expect(page.locator('section').getByTestId('Hello')).toHaveCount(2);
});

it('SE-074 getByTestId should escape id', async ({ page }) => {
  await page.setContent(`<div><div data-testid='He"llo'>Hello world</div></div>`);
  await expect(page.getByTestId('He"llo')).toHaveText('Hello world');
});

it('SE-075 getByTestId should work for regex', async ({ page }) => {
  await page.setContent('<div><div data-testid="Hello">Hello world</div></div>');
  await expect(page.getByTestId(/He[l]*o/)).toHaveText('Hello world');
  await expect(page.mainFrame().getByTestId('Hello')).toHaveText('Hello world');
  await expect(page.locator('div').getByTestId('Hello')).toHaveText('Hello world');
});

it('SE-076 getByText should work', async ({ page }) => {
  await page.setContent(`<div>yo</div><div>ya</div><div>\nye  </div>`);
  expect(await page.getByText('ye').evaluate(e => e.outerHTML)).toContain('>\nye  </div>');
  expect(await page.getByText(/ye/).evaluate(e => e.outerHTML)).toContain('>\nye  </div>');
  expect(await page.getByText(/e/).evaluate(e => e.outerHTML)).toContain('>\nye  </div>');

  await page.setContent(`<div> ye </div><div>ye</div>`);
  expect(await page.getByText('ye', { exact: true }).first().evaluate(e => e.outerHTML)).toContain('> ye </div>');

  await page.setContent(`<div>Hello world</div><div>Hello</div>`);
  expect(await page.getByText('Hello', { exact: true }).evaluate(e => e.outerHTML)).toContain('>Hello</div>');
});

it('SE-077 getByLabel should work', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43898' } }, async ({ page }) => {
  await page.setContent(`<div><label for=target>Name</label><input id=target type=text></div>`);
  expect(await page.getByText('Name').evaluate(e => e.nodeName)).toBe('LABEL');
  expect(await page.getByLabel('Name').evaluate(e => e.nodeName)).toBe('INPUT');
  expect(await page.mainFrame().getByLabel('Name').evaluate(e => e.nodeName)).toBe('INPUT');
  expect(await page.locator('div').getByLabel('Name').evaluate(e => e.nodeName)).toBe('INPUT');

  await page.setContent(`
    <label for="city">City</label><my-field id="city" role="combobox">Pick one</my-field>
    <label>Street <my-field id="street" role="combobox">Pick one</my-field></label>
  `);
  await page.evaluate(() => {
    customElements.define('my-field', class extends HTMLElement {
      static formAssociated = true;
      constructor() {
        super();
        this.attachInternals();
      }
    });
  });
  expect(await page.evaluate(() => [...document.querySelectorAll('label')].map(label => label.control?.id))).toEqual(['city', 'street']);
  expect.soft(await page.getByLabel('City').evaluateAll(elements => elements.map(e => e.id))).toEqual(['city']);
  expect.soft(await page.getByLabel('Street').evaluateAll(elements => elements.map(e => e.id))).toEqual(['street']);
  expect.soft(await page.getByRole('combobox', { name: 'City', exact: true }).evaluateAll(elements => elements.map(e => e.id))).toEqual(['city']);
  expect.soft(await page.getByRole('combobox', { name: 'Street', exact: true }).evaluateAll(elements => elements.map(e => e.id))).toEqual(['street']);
});

it('SE-078 getByLabel should work with nested elements', async ({ page }) => {
  await page.setContent(`<label for=target>Last <span>Name</span></label><input id=target type=text>`);

  await expect(page.getByLabel('last name')).toHaveAttribute('id', 'target');
  await expect(page.getByLabel('st na')).toHaveAttribute('id', 'target');
  await expect(page.getByLabel('Name')).toHaveAttribute('id', 'target');
  await expect(page.getByLabel('Last Name', { exact: true })).toHaveAttribute('id', 'target');
  await expect(page.getByLabel(/Last\s+name/i)).toHaveAttribute('id', 'target');

  expect(await page.getByLabel('Last', { exact: true }).elementHandles()).toEqual([]);
  expect(await page.getByLabel('last name', { exact: true }).elementHandles()).toEqual([]);
  expect(await page.getByLabel('Name', { exact: true }).elementHandles()).toEqual([]);
  expect(await page.getByLabel('what?').elementHandles()).toEqual([]);
  expect(await page.getByLabel(/last name/).elementHandles()).toEqual([]);
});

it('SE-079 getByLabel should work with multiply-labelled input', async ({ page }) => {
  await page.setContent(`<label for=target>Name</label><input id=target type=text><label for=target>First or Last</label>`);
  expect(await page.getByLabel('Name').evaluate(e => e.id)).toBe('target');
  expect(await page.getByLabel('First or Last').evaluate(e => e.id)).toBe('target');
});

it('SE-080 getByLabel should work with ancestor label and multiple controls', async ({ page }) => {
  await page.setContent(`<label>Name<button id=target>Click me</button><input type=text></label>`);
  expect(await page.getByLabel('Name').evaluate(e => e.id)).toBe('target');
});

it('SE-081 getByLabel should work with ancestor label and for', async ({ page }) => {
  await page.setContent(`
    <label for=target>Name<input type=text id=nontarget></label>
    <input type=text id=target>
  `);
  expect(await page.getByLabel('Name').evaluate(e => e.id)).toBe('target');
});

it('SE-082 getByLabel should work with aria-labelledby', async ({ page }) => {
  await page.setContent(`<label id=name-label>Name</label><button aria-labelledby=name-label>Click me</button>`);
  expect(await page.getByLabel('Name').evaluate(e => e.textContent)).toBe('Click me');
});

it('SE-083 getByLabel should prioritize aria-labelledby over native label', async ({ page }) => {
  await page.setContent(`
    <label id=name-label>Name</label>
    <label>Wrong<button aria-labelledby=name-label>Click me</button></label>
  `);
  expect(await page.getByLabel('Name').evaluate(e => e.textContent)).toBe('Click me');
});

it('SE-084 getByLabel should work with aria-label', async ({ page }) => {
  await page.setContent(`<input id=target aria-label="Name">`);
  expect(await page.getByLabel('Name').evaluate(e => e.id)).toBe('target');
});

it('SE-085 getByLabel should ignore empty aria-label', async ({ page }) => {
  await page.setContent(`<label for=target>Last Name</label><input id=target type=text aria-label>`);
  expect(await page.getByLabel('Last Name').evaluate(e => e.id)).toBe('target');
});

it('SE-086 getByLabel should prioritize aria-labelledby over aria-label', async ({ page }) => {
  await page.setContent(`<label id=other-label>Other</label><input id=target aria-label="Name" aria-labelledby=other-label>`);
  expect(await page.getByLabel('Other').evaluate(e => e.id)).toBe('target');
});

it('SE-087 getByPlaceholder should work', async ({ page }) => {
  await page.setContent(`<div>
    <input placeholder='Hello'>
    <input placeholder='Hello World'>
  </div>`);
  await expect(page.getByPlaceholder('hello')).toHaveCount(2);
  await expect(page.getByPlaceholder('Hello', { exact: true })).toHaveCount(1);
  await expect(page.getByPlaceholder(/wor/i)).toHaveCount(1);

  // Coverage
  await expect(page.mainFrame().getByPlaceholder('hello')).toHaveCount(2);
  await expect(page.locator('div').getByPlaceholder('hello')).toHaveCount(2);
});

it('SE-088 getByAltText should work', async ({ page }) => {
  await page.setContent(`<div>
    <input alt='Hello'>
    <input alt='Hello World'>
  </div>`);
  await expect(page.getByAltText('hello')).toHaveCount(2);
  await expect(page.getByAltText('Hello', { exact: true })).toHaveCount(1);
  await expect(page.getByAltText(/wor/i)).toHaveCount(1);

  // Coverage
  await expect(page.mainFrame().getByAltText('hello')).toHaveCount(2);
  await expect(page.locator('div').getByAltText('hello')).toHaveCount(2);
});

it('SE-089 getByTitle should work', async ({ page }) => {
  await page.setContent(`<div>
    <input title='Hello'>
    <input title='Hello World'>
  </div>`);
  await expect(page.getByTitle('hello')).toHaveCount(2);
  await expect(page.getByTitle('Hello', { exact: true })).toHaveCount(1);
  await expect(page.getByTitle(/wor/i)).toHaveCount(1);

  // Coverage
  await expect(page.mainFrame().getByTitle('hello')).toHaveCount(2);
  await expect(page.locator('div').getByTitle('hello')).toHaveCount(2);
});

it('SE-090 getBy escaping', async ({ page }) => {
  await page.setContent(`<label id=label for=control>Hello my
wo"rld</label><input id=control />`);
  await page.$eval('input', input => {
    input.setAttribute('placeholder', 'hello my\nwo"rld');
    input.setAttribute('title', 'hello my\nwo"rld');
    input.setAttribute('alt', 'hello my\nwo"rld');
  });
  await expect.soft(page.getByText('hello my\nwo"rld')).toHaveAttribute('id', 'label');
  await expect.soft(page.getByText('hello       my     wo"rld')).toHaveAttribute('id', 'label');
  await expect.soft(page.getByLabel('hello my\nwo"rld')).toHaveAttribute('id', 'control');
  await expect.soft(page.getByPlaceholder('hello my\nwo"rld')).toHaveAttribute('id', 'control');
  await expect.soft(page.getByAltText('hello my\nwo"rld')).toHaveAttribute('id', 'control');
  await expect.soft(page.getByTitle('hello my\nwo"rld')).toHaveAttribute('id', 'control');

  await page.setContent(`<label id=label for=control>Hello my
world</label><input id=control />`);
  await page.$eval('input', input => {
    input.setAttribute('placeholder', 'hello my\nworld');
    input.setAttribute('title', 'hello my\nworld');
    input.setAttribute('alt', 'hello my\nworld');
  });
  await expect.soft(page.getByText('hello my\nworld')).toHaveAttribute('id', 'label');
  await expect.soft(page.getByText('hello        my    world')).toHaveAttribute('id', 'label');
  await expect.soft(page.getByLabel('hello my\nworld')).toHaveAttribute('id', 'control');
  await expect.soft(page.getByPlaceholder('hello my\nworld')).toHaveAttribute('id', 'control');
  await expect.soft(page.getByAltText('hello my\nworld')).toHaveAttribute('id', 'control');
  await expect.soft(page.getByTitle('hello my\nworld')).toHaveAttribute('id', 'control');

  await page.setContent(`<div id=target title="my title">Text here</div>`);
  await expect.soft(page.getByTitle('my title', { exact: true })).toHaveCount(1, { timeout: 500 });
  await expect.soft(page.getByTitle('my t\itle', { exact: true })).toHaveCount(1, { timeout: 500 });
  await expect.soft(page.getByTitle('my t\\itle', { exact: true })).toHaveCount(0, { timeout: 500 });
  await expect.soft(page.getByTitle('my t\\\itle', { exact: true })).toHaveCount(0, { timeout: 500 });
  await expect.soft(page.getByTitle('my t\\\\itle', { exact: true })).toHaveCount(0, { timeout: 500 });

  await page.setContent(`<label for=target>foo &gt;&gt; bar</label><input id=target>`);
  await page.$eval('input', input => {
    input.setAttribute('placeholder', 'foo >> bar');
    input.setAttribute('title', 'foo >> bar');
    input.setAttribute('alt', 'foo >> bar');
  });
  expect.soft(await page.getByText('foo >> bar').textContent()).toBe('foo >> bar');
  await expect.soft(page.locator('label')).toHaveText('foo >> bar');
  await expect.soft(page.getByText('foo >> bar')).toHaveText('foo >> bar');
  expect.soft(await page.getByText(/foo >> bar/).textContent()).toBe('foo >> bar');
  await expect.soft(page.getByLabel('foo >> bar')).toHaveAttribute('id', 'target');
  await expect.soft(page.getByLabel(/foo >> bar/)).toHaveAttribute('id', 'target');
  await expect.soft(page.getByPlaceholder('foo >> bar')).toHaveAttribute('id', 'target');
  await expect.soft(page.getByAltText('foo >> bar')).toHaveAttribute('id', 'target');
  await expect.soft(page.getByTitle('foo >> bar')).toHaveAttribute('id', 'target');
  await expect.soft(page.getByPlaceholder(/foo >> bar/)).toHaveAttribute('id', 'target');
  await expect.soft(page.getByAltText(/foo >> bar/)).toHaveAttribute('id', 'target');
  await expect.soft(page.getByTitle(/foo >> bar/)).toHaveAttribute('id', 'target');
});

it('SE-091 getByRole escaping', async ({ page }) => {
  await page.setContent(`
    <a href="https://playwright.dev">issues 123</a>
    <a href="https://playwright.dev">he llo 56</a>
    <button>Click me</button>
  `);
  expect.soft(await page.getByRole('button').evaluateAll(els => els.map(e => e.outerHTML))).toEqual([
    `<button>Click me</button>`,
  ]);
  expect.soft(await page.getByRole('link').evaluateAll(els => els.map(e => e.outerHTML))).toEqual([
    `<a href="https://playwright.dev">issues 123</a>`,
    `<a href="https://playwright.dev">he llo 56</a>`,
  ]);

  expect.soft(await page.getByRole('link', { name: 'issues 123' }).evaluateAll(els => els.map(e => e.outerHTML))).toEqual([
    `<a href="https://playwright.dev">issues 123</a>`,
  ]);
  expect.soft(await page.getByRole('link', { name: 'sues' }).evaluateAll(els => els.map(e => e.outerHTML))).toEqual([
    `<a href="https://playwright.dev">issues 123</a>`,
  ]);
  expect.soft(await page.getByRole('link', { name: '  he    \n  llo ' }).evaluateAll(els => els.map(e => e.outerHTML))).toEqual([
    `<a href="https://playwright.dev">he llo 56</a>`,
  ]);
  expect.soft(await page.getByRole('button', { name: 'issues' }).evaluateAll(els => els.map(e => e.outerHTML))).toEqual([
  ]);

  expect.soft(await page.getByRole('link', { name: 'sues', exact: true }).evaluateAll(els => els.map(e => e.outerHTML))).toEqual([
  ]);
  expect.soft(await page.getByRole('link', { name: '   he \n llo 56 ', exact: true }).evaluateAll(els => els.map(e => e.outerHTML))).toEqual([
    `<a href="https://playwright.dev">he llo 56</a>`,
  ]);

  expect.soft(await page.getByRole('button', { name: 'Click me', exact: true }).evaluateAll(els => els.map(e => e.outerHTML))).toEqual([
    `<button>Click me</button>`,
  ]);
  expect.soft(await page.getByRole('button', { name: 'Click \me', exact: true }).evaluateAll(els => els.map(e => e.outerHTML))).toEqual([
    `<button>Click me</button>`,
  ]);
  expect.soft(await page.getByRole('button', { name: 'Click \\me', exact: true }).evaluateAll(els => els.map(e => e.outerHTML))).toEqual([
  ]);
  expect.soft(await page.getByRole('button', { name: 'Click \\\me', exact: true }).evaluateAll(els => els.map(e => e.outerHTML))).toEqual([
  ]);
  expect.soft(await page.getByRole('button', { name: 'Click \\\\me', exact: true }).evaluateAll(els => els.map(e => e.outerHTML))).toEqual([
  ]);
});

it('SE-092 getByRole should accept regexp with v flag', async ({ page }) => {
  // Regression test for https://github.com/microsoft/playwright/issues/41457
  await page.setContent(`<button>Click me</button><button>Submit</button>`);
  await expect(page.getByRole('button', { name: /Click me/v })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /click me/iv })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Missing/v })).toHaveCount(0, { timeout: 1000 });
});

it('SE-093 getByRole with description', async ({ page }) => {
  await page.setContent(`
    <div role="alert" aria-label="Upload successful" aria-description="File doc-2025.pdf was uploaded successfully">Alert 1</div>
    <div role="alert" aria-label="Upload successful" aria-description="File report-2026.pdf was uploaded successfully">Alert 2</div>
    <div role="alert" aria-label="Invalid file" aria-description="File demo.doc has an invalid file format">Alert 3</div>
  `);

  // description substring match (default)
  expect.soft(await page.getByRole('alert', { description: 'doc-2025' }).evaluateAll(els => els.map(e => e.textContent))).toEqual([
    'Alert 1',
  ]);
  expect.soft(await page.getByRole('alert', { description: 'report-2026' }).evaluateAll(els => els.map(e => e.textContent))).toEqual([
    'Alert 2',
  ]);

  // description with name combined
  expect.soft(await page.getByRole('alert', { name: 'Upload successful', description: 'doc-2025' }).evaluateAll(els => els.map(e => e.textContent))).toEqual([
    'Alert 1',
  ]);
  expect.soft(await page.getByRole('alert', { name: 'Upload successful', description: 'report-2026' }).evaluateAll(els => els.map(e => e.textContent))).toEqual([
    'Alert 2',
  ]);
  expect.soft(await page.getByRole('alert', { name: 'Invalid file', description: 'doc-2025' }).evaluateAll(els => els.map(e => e.textContent))).toEqual([
  ]);

  // description exact match
  expect.soft(await page.getByRole('alert', { description: 'doc-2025', exact: true }).evaluateAll(els => els.map(e => e.textContent))).toEqual([
  ]);
  expect.soft(await page.getByRole('alert', { description: 'File doc-2025.pdf was uploaded successfully', exact: true }).evaluateAll(els => els.map(e => e.textContent))).toEqual([
    'Alert 1',
  ]);

  // description regex match
  expect.soft(await page.getByRole('alert', { description: /report-\d+/ }).evaluateAll(els => els.map(e => e.textContent))).toEqual([
    'Alert 2',
  ]);
  expect.soft(await page.getByRole('alert', { description: /uploaded successfully$/ }).evaluateAll(els => els.map(e => e.textContent))).toEqual([
    'Alert 1',
    'Alert 2',
  ]);
});

it('SE-094 getByRole with description via aria-describedby', async ({ page }) => {
  await page.setContent(`
    <button aria-describedby="desc1">Submit</button>
    <span id="desc1">Submits the form data</span>
    <button aria-describedby="desc2">Submit</button>
    <span id="desc2">Saves as draft</span>
  `);

  expect.soft(await page.getByRole('button', { name: 'Submit', description: 'form data' }).evaluateAll(els => els.map(e => e.textContent))).toEqual([
    'Submit',
  ]);
  expect.soft(await page.getByRole('button', { name: 'Submit', description: 'draft' }).evaluateAll(els => els.map(e => e.textContent))).toEqual([
    'Submit',
  ]);
});

it('SE-095 getByRole with description via title fallback', async ({ page }) => {
  await page.setContent(`
    <button title="Submits the form">Submit</button>
    <button title="Resets the form">Reset</button>
  `);

  expect.soft(await page.getByRole('button', { description: 'Submits' }).evaluateAll(els => els.map(e => e.textContent))).toEqual([
    'Submit',
  ]);
  expect.soft(await page.getByRole('button', { description: 'Resets' }).evaluateAll(els => els.map(e => e.textContent))).toEqual([
    'Reset',
  ]);
});

it('SE-096 getByRole with description whitespace normalization', async ({ page }) => {
  await page.setContent(`
    <div role="alert" aria-description="File  doc-2025.pdf   was uploaded   successfully">Alert</div>
  `);

  expect.soft(await page.getByRole('alert', { description: '  doc-2025.pdf \n was  uploaded ' }).evaluateAll(els => els.map(e => e.textContent))).toEqual([
    'Alert',
  ]);
});

it('SE-097 locators should not be affected by global and sticky regex flags', async ({ page }) => {
  await page.setContent(`
    <div>foo</div><div>foo</div><div>foo</div>
    <label>foo<input></label><label>foo<input></label><label>foo<input></label>
    <button>foo</button><button>foo</button><button>foo</button>
    <input placeholder=foo><input placeholder=foo><input placeholder=foo>
  `);
  await expect(page.getByText(/foo/)).toHaveCount(9);
  await expect(page.getByText(/foo/g)).toHaveCount(9);
  await expect(page.getByText(/foo/y)).toHaveCount(9);
  await expect(page.getByLabel(/foo/)).toHaveCount(3);
  await expect(page.getByLabel(/foo/g)).toHaveCount(3);
  await expect(page.getByLabel(/foo/y)).toHaveCount(3);
  await expect(page.getByRole('button', { name: /foo/ })).toHaveCount(3);
  await expect(page.getByRole('button', { name: /foo/g })).toHaveCount(3);
  await expect(page.getByRole('button', { name: /foo/y })).toHaveCount(3);
  await expect(page.getByPlaceholder(/foo/)).toHaveCount(3);
  await expect(page.getByPlaceholder(/foo/g)).toHaveCount(3);
  await expect(page.getByPlaceholder(/foo/y)).toHaveCount(3);
});

it('SE-168 locators should not be affected by unicode regex flags', async ({ page }) => {
  // Unicode-mode regexes cannot carry identity escapes such as \" or \>, so the quotes and
  // the `>>` in their source have to survive into the selector some other way.
  await page.setContent(`
    <button>Say "hi</button>
    <div>Say "hi</div>
    <label>Say "hi<input></label>
    <button>a>>b</button>
    <button>Don't</button>
  `);
  for (const flags of ['', 'u', 'v']) {
    const quoted = new RegExp('Say "hi', flags);
    await expect(page.getByText(quoted), `getByText /${flags}`).toHaveCount(3);
    await expect(page.getByRole('button', { name: quoted }), `getByRole /${flags}`).toHaveCount(1);
    await expect(page.getByLabel(quoted), `getByLabel /${flags}`).toHaveCount(1);

    // Chaining appends another selector part, which used to be swallowed by the unbalanced quote.
    await expect(page.getByText(quoted).first(), `getByText first /${flags}`).toHaveText('Say "hi');
    await expect(page.getByRole('button', { name: quoted }).first(), `getByRole first /${flags}`).toHaveText('Say "hi');
    await expect(page.locator('div').filter({ hasText: quoted }), `filter hasText /${flags}`).toHaveCount(1);

    // `>>` in the source must not be taken for the selector part separator.
    await expect(page.getByRole('button', { name: new RegExp('a>>b', flags) }), `getByRole >> /${flags}`).toHaveCount(1);
    await expect(page.getByText(new RegExp('a>>b', flags)).first(), `getByText >> /${flags}`).toHaveText('a>>b');

    await expect(page.getByRole('button', { name: new RegExp("Don't", flags) }), `getByRole apostrophe /${flags}`).toHaveCount(1);
  }

  // The unicode flag is what makes \p{...} available, so it cannot simply be dropped.
  await expect(page.getByRole('button', { name: /Say "\p{L}+/u }).first()).toHaveText('Say "hi');
});
