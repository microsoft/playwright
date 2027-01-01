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

import { test as it, expect } from './pageTest';

type NodeJSON = { role: string, name?: string, ref?: string, children?: (NodeJSON | string)[] } & Record<string, any>;

function findNode(nodes: (NodeJSON | string)[], predicate: (node: NodeJSON) => boolean): NodeJSON | undefined {
  for (const node of nodes) {
    if (typeof node === 'string')
      continue;
    if (predicate(node))
      return node;
    const result = findNode(node.children || [], predicate);
    if (result)
      return result;
  }
  return undefined;
}

it('AR-096 should snapshot roles, names and text', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44124' } }, async ({ page, server }) => {
  await page.setContent(`
    <h1>title</h1>
    <ul aria-label="my list">
      <li>one</li>
      <li>two</li>
    </ul>
  `);
  expect(await page.ariaSnapshotJSON()).toEqual([
    { role: 'heading', name: 'title', level: 1 },
    {
      role: 'list',
      name: 'my list',
      children: [
        { role: 'listitem', text: 'one' },
        { role: 'listitem', text: 'two' },
      ],
    },
  ]);

  server.setRoute('/snapshot.svg', (req, res) => {
    res.setHeader('Content-Type', 'image/svg+xml');
    res.end('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><text x="10" y="30">hello</text></svg>');
  });
  await page.goto(server.PREFIX + '/snapshot.svg');
  expect(await page.evaluate(() => document.body)).toBeNull();
  expect(await page.ariaSnapshotJSON({ timeout: 2000 })).toEqual([
    { role: 'img', text: 'hello' },
  ]);
  expect(await page.ariaSnapshot({ mode: 'ai', timeout: 2000 })).toBe(await page.locator(':root').ariaSnapshot({ mode: 'ai' }));
});

it('AR-097 should snapshot flags as properties', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44204' } }, async ({ page }) => {
  await page.setContent(`
    <input type="checkbox" title="Check" checked required>
    <button disabled aria-required="true">Click</button>
    <input type="email" aria-label="Email" required aria-required="false">
    <textarea aria-label="Notes" required></textarea>
    <select aria-label="Country" required></select>
    <div role="textbox" aria-label="Custom" aria-required="TrUe"></div>
    <input aria-label="Optional" aria-required="false">
  `);
  expect(await page.ariaSnapshotJSON()).toEqual([
    { role: 'checkbox', name: 'Check', checked: true, required: true },
    { role: 'button', name: 'Click', disabled: true },
    { role: 'textbox', name: 'Email', required: true },
    { role: 'textbox', name: 'Notes', required: true },
    { role: 'combobox', name: 'Country', required: true },
    { role: 'textbox', name: 'Custom', required: true },
    { role: 'textbox', name: 'Optional' },
  ]);
  expect(await page.locator('body').ariaSnapshot()).toBe(`- checkbox "Check" [checked] [required]
- button "Click" [disabled]
- textbox "Email" [required]
- textbox "Notes" [required]
- combobox "Country" [required]
- textbox "Custom" [required]
- textbox "Optional"`);
  await expect(page).toMatchAriaSnapshot(`
    - textbox "Email" [required]
    - textbox "Custom" [required=true]
    - textbox "Optional" [required=false]
  `);
  await expect(page).not.toMatchAriaSnapshot(`- textbox "Email" [required=false]`);
  await expect(page).not.toMatchAriaSnapshot(`- textbox "Optional" [required]`);
});

it('AR-098 should snapshot link url and textbox value', async ({ page }) => {
  await page.setContent(`
    <a href="https://example.com/">Link</a>
    <input title="Input" value="hello">
  `);
  expect(await page.ariaSnapshotJSON()).toEqual([
    { role: 'link', name: 'Link', url: 'https://example.com/' },
    { role: 'textbox', name: 'Input', text: 'hello' },
  ]);
});

it('AR-099 should snapshot text fragments in children', async ({ page }) => {
  await page.setContent(`<p>Hello <a href="/link">world</a> again</p>`);
  expect(await page.ariaSnapshotJSON()).toEqual([
    {
      role: 'paragraph',
      children: [
        'Hello',
        { role: 'link', name: 'world', url: '/link' },
        'again',
      ],
    },
  ]);
});

it('AR-100 should snapshot top-level text fragments as text nodes', async ({ page }) => {
  await page.setContent(`Hello <button>One</button> again`);
  expect(await page.ariaSnapshotJSON()).toEqual([
    { role: 'text', text: 'Hello' },
    { role: 'button', name: 'One' },
    { role: 'text', text: 'again' },
  ]);
});

it('AR-101 should generate refs in ai mode', async ({ page }) => {
  await page.setContent(`
    <button>One</button>
    <button>Two</button>
  `);
  expect(await page.ariaSnapshotJSON({ mode: 'ai' })).toEqual([
    {
      role: 'generic',
      active: true,
      ref: 'e1',
      children: [
        { role: 'button', name: 'One', ref: 'e2' },
        { role: 'button', name: 'Two', ref: 'e3' },
      ],
    },
  ]);
  await expect(page.getByRef('e2')).toHaveText('One');
});

it('AR-102 should mark clickable elements with cursor in ai mode', async ({ page }) => {
  await page.setContent(`<button style="cursor: pointer">One</button>`);
  const json = await page.ariaSnapshotJSON({ mode: 'ai' }) as NodeJSON[];
  const button = findNode(json, node => node.role === 'button');
  expect(button?.cursor).toBe('pointer');
});

it('AR-103 should snapshot iframes in ai mode', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1910' } }, async ({ page, server, isAndroid }) => {
  it.skip(isAndroid, 'Snapshot boxes in nested frames are rounded differently on Android');

  server.setRoute('/outer.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`
      <button style="position:absolute;left:10px;top:15px;width:80px;height:20px">In frame</button>
      <iframe style="position:absolute;left:30px;top:40px;width:200px;height:100px;border:3px solid;padding:9px"
        src="${server.CROSS_PROCESS_PREFIX}/inner.html"></iframe>
    `);
  });
  server.setRoute('/inner.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<button style="position:absolute;left:8px;top:8px;width:80px;height:20px" onclick="this.textContent='Clicked'">Nested</button>`);
  });
  await page.setContent(`
    <h1>Hello</h1>
    <iframe style="position:absolute;left:400px;top:200px;width:300px;height:200px;border:5px solid;padding:7px"
      src="${server.PREFIX}/outer.html"></iframe>
  `);
  const json = await page.ariaSnapshotJSON({ mode: 'ai', boxes: true }) as NodeJSON[];
  const iframe = findNode(json, node => node.role === 'iframe');
  expect(iframe?.ref).toBeTruthy();
  const button = findNode(iframe!.children!, node => node.role === 'button');
  expect(button?.name).toBe('In frame');
  expect(button?.ref).toMatch(/^f\d+e\d+$/);
  expect(button?.box).toEqual({ x: 422, y: 227, width: 80, height: 20 });
  const nested = findNode(iframe!.children!, node => node.name === 'Nested');
  expect(nested?.box).toEqual({ x: 462, y: 272, width: 80, height: 20 });
  const aiLocatorSnapshot = await page.getByRef(nested!.ref!).ariaSnapshotJSON({ mode: 'ai', boxes: true }) as NodeJSON[];
  expect(findNode(aiLocatorSnapshot, node => node.role === 'button')?.box).toEqual(nested!.box);
  const locatorSnapshot = await page.getByRef(nested!.ref!).ariaSnapshotJSON({ boxes: true }) as NodeJSON[];
  expect(findNode(locatorSnapshot, node => node.role === 'button')?.box).toEqual(nested!.box);
  await page.mouse.click(nested!.box.x + nested!.box.width / 2, nested!.box.y + nested!.box.height / 2);
  await expect(page.frameLocator('iframe').frameLocator('iframe').getByRole('button')).toHaveText('Clicked');
});

it('AR-180 should snapshot boxes when the frame has no bounding box', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1910' } }, async ({ page }) => {
  await page.setContent(`<iframe srcdoc="<button style='position:absolute;left:10px;top:15px;width:80px;height:20px'>In frame</button>"></iframe>`);
  const button = page.frameLocator('iframe').locator('button');
  await expect(button).toHaveCount(1);
  await page.locator('iframe').evaluate(iframe => iframe.style.display = 'none');
  expect(await page.locator('iframe').boundingBox()).toBeNull();
  for (const mode of ['default', 'ai'] as const) {
    const withoutBoxes = await button.ariaSnapshotJSON({ mode });
    const json = await button.ariaSnapshotJSON({ mode, boxes: true, timeout: 2000 }) as NodeJSON[];
    expect(json.map(({ box, ...node }) => node)).toEqual(withoutBoxes);
    if (json.length)
      expect(json[0].box).toEqual({ x: 10, y: 15, width: 80, height: 20 });
  }
});

it('AR-104 should limit depth', async ({ page }) => {
  await page.setContent(`<ul><li><button>One</button></li></ul>`);
  expect(await page.ariaSnapshotJSON({ depth: 1 })).toEqual([
    {
      role: 'list',
      children: [
        { role: 'listitem' },
      ],
    },
  ]);
});

it('AR-105 should include boxes when requested', async ({ page }) => {
  await page.setContent(`<button>One</button>`);
  const json = await page.ariaSnapshotJSON({ boxes: true }) as NodeJSON[];
  const button = findNode(json, node => node.role === 'button');
  expect(button?.box).toEqual({
    x: expect.any(Number),
    y: expect.any(Number),
    width: expect.any(Number),
    height: expect.any(Number),
  });
  expect(button!.box.width).toBeGreaterThan(0);
  expect(button!.box.height).toBeGreaterThan(0);
});

it('AR-106 should snapshot a locator', async ({ page }) => {
  await page.setContent(`
    <h1>title</h1>
    <ul>
      <li>one</li>
      <li>two</li>
    </ul>
  `);
  expect(await page.locator('ul').ariaSnapshotJSON()).toEqual([
    {
      role: 'list',
      children: [
        { role: 'listitem', text: 'one' },
        { role: 'listitem', text: 'two' },
      ],
    },
  ]);
});
