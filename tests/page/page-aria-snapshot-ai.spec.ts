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
import { unshift } from '../config/utils';
import type { Page } from 'playwright-core';

async function snapshotForAI(page: Page, options?: Omit<Parameters<Page['ariaSnapshot']>[0], 'mode'>): Promise<string> {
  return await page.ariaSnapshot({ ...options, mode: 'ai' });
}

it('AR-048 should generate refs', async ({ page }) => {
  await page.setContent(`
    <button>One</button>
    <button>Two</button>
    <button>Three</button>
  `);

  const snapshot1 = await snapshotForAI(page);
  expect(snapshot1).toContainYaml(`
    - generic [active] [ref=e1]:
      - button "One" [ref=e2]
      - button "Two" [ref=e3]
      - button "Three" [ref=e4]
  `);
  await expect(page.getByRef('e2')).toHaveText('One');
  await expect(page.getByRef('e3')).toHaveText('Two');
  await expect(page.getByRef('e4')).toHaveText('Three');

  await page.getByRef('e3').evaluate((e: HTMLElement) => {
    e.textContent = 'Not Two';
  });

  const snapshot2 = await snapshotForAI(page);
  expect(snapshot2).toContainYaml(`
    - generic [active] [ref=e1]:
      - button "One" [ref=e2]
      - button "Not Two" [ref=e5]
      - button "Three" [ref=e4]
  `);
});

it('AR-049 should list iframes', async ({ page }) => {
  await page.setContent(`
    <h1>Hello</h1>
    <iframe name="foo" src="data:text/html,<h1>World</h1>">
  `);

  const snapshot1 = await snapshotForAI(page);
  expect(snapshot1).toContain('- iframe');

  const frameSnapshot = await page.frameLocator(`iframe`).locator('body').ariaSnapshot();
  expect(frameSnapshot).toEqual('- heading "World" [level=1]');
});

it('AR-050 should snapshot a locator inside an iframe', async ({ page }) => {
  await page.setContent(`
    <h1>Main Page</h1>
    <iframe srcdoc="<ul><li>Item 1</li><li>Item 2</li></ul>"></iframe>
  `);

  const list = page.frames()[1].locator('ul');
  const snapshot = await list.ariaSnapshot({ mode: 'ai' });
  expect(snapshot).toContainYaml(`
    - list [ref=f1e1]:
      - listitem [ref=f1e2]: Item 1
      - listitem [ref=f1e3]: Item 2
  `);
});

it('AR-051 should limit depth across iframe boundary', async ({ page }) => {
  await page.setContent(`
    <nav>
      <iframe srcdoc="<ul><li><button>Deep</button></li></ul>"></iframe>
    </nav>
  `);

  const snapshot = await snapshotForAI(page, { depth: 3 });
  expect(snapshot).toContainYaml(`
    - navigation [ref=e2]:
      - iframe [ref=e3]:
        - /baseURI: about:blank
        - list [ref=f1e2]:
          - listitem [ref=f1e3]
  `);
  expect(snapshot).not.toContain('button');
});

it('AR-052 should stitch all frame snapshots', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43628' },
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44563' },
  ],
}, async ({ page, server }) => {
  await page.goto(server.PREFIX + '/frames/nested-frames.html');
  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - generic [active] [ref=e1]:
      - iframe [ref=e2]:
        - /baseURI: ${server.PREFIX}/frames/two-frames.html
        - generic [ref=f1e1]:
          - iframe [ref=f1e2]:
            - /baseURI: ${server.PREFIX}/frames/frame.html
            - generic [ref=f3e1]: Hi, I'm frame
          - iframe [ref=f1e3]:
            - /baseURI: ${server.PREFIX}/frames/frame.html
            - generic [ref=f4e1]: Hi, I'm frame
      - iframe [ref=e3]:
        - /baseURI: ${server.PREFIX}/frames/frame.html
        - generic [ref=f2e1]: Hi, I'm frame
  `);

  const href = await page.getByRef('e1').evaluate(e => e.ownerDocument.defaultView.location.href);
  expect(href).toBe(server.PREFIX + '/frames/nested-frames.html');

  const href2 = await page.getByRef('f1e2').evaluate(e => e.ownerDocument.defaultView.location.href);
  expect(href2).toBe(server.PREFIX + '/frames/two-frames.html');

  const href3 = await page.getByRef('f4e2').evaluate(e => e.ownerDocument.defaultView.location.href);
  expect(href3).toBe(server.PREFIX + '/frames/frame.html');

  {
    const resolved = await page.getByRef('e1').normalize();
    expect(resolved.toString()).toBe(`locator('body')`);
  }
  {
    const resolved = await page.getByRef('f4e2').normalize();
    expect(resolved.toString()).toBe(`locator('iframe[name="2frames"]').contentFrame().locator('iframe[name="dos"]').contentFrame().getByText('Hi, I\\'m frame')`);
  }
  {
    // Should tolerate .describe().
    const resolved = await page.getByRef('f3e2').describe('foo bar').normalize();
    expect(resolved.toString()).toBe(`locator('iframe[name=\"2frames\"]').contentFrame().locator('iframe[name=\"uno\"]').contentFrame().getByText('Hi, I\\'m frame')`);
  }
  {
    const error = await page.getByRef('e1000').normalize().catch(e => e);
    expect(error.message).toContain(`No element matching aria-ref=e1000`);
  }

  await page.locator('iframe').evaluateAll(iframes => {
    for (const iframe of iframes)
      iframe.textContent = 'Your browser does not support frames';
  });
  expect(await snapshotForAI(page)).toBe(snapshot);

  await page.frameLocator('iframe[name="2frames"]').locator('body').evaluate((body, baseURI) => {
    body.innerHTML = `<base href="${baseURI}"><a style="cursor: pointer" href="${baseURI}guide?query=1#section">Guide</a>`;
  }, server.CROSS_PROCESS_PREFIX + '/docs/');
  expect(await snapshotForAI(page)).toContainYaml(`
    - generic [active] [ref=e1]:
      - iframe [ref=e2]:
        - /baseURI: ${server.CROSS_PROCESS_PREFIX}/docs/
        - link "Guide" [ref=f1e4] [cursor=pointer]:
          - /url: guide?query=1#section
  `);
});

it('AR-053 should re-number refs across navigations but not same-document navigations', async ({ page, server }) => {
  server.setRoute('/one.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<button>One</button>');
  });
  server.setRoute('/two.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<button>Two</button>');
  });

  // The first committed document keeps the base seq, so the main frame has no prefix.
  await page.goto(server.PREFIX + '/one.html');
  const oneRef = (await snapshotForAI(page)).match(/button "One" \[ref=(e\d+)\]/)![1];
  await expect(page.getByRef(oneRef)).toHaveText('One');

  // Cross-document navigation re-numbers the main frame, so its refs gain a frame prefix.
  await page.goto(server.PREFIX + '/two.html');
  const twoRef = (await snapshotForAI(page)).match(/button "Two" \[ref=(f\d+e\d+)\]/)![1];
  await expect(page.getByRef(twoRef)).toHaveText('Two');

  // The stale ref from the previous document must not resolve against the new one.
  const error = await page.getByRef(oneRef).normalize().catch(e => e);
  expect(error.message).toContain(`No element matching aria-ref=${oneRef}`);

  // Same-document navigation keeps refs intact.
  await page.evaluate(() => history.pushState({}, '', '/pushed.html'));
  expect(await snapshotForAI(page)).toContain(`button "Two" [ref=${twoRef}]`);
  await expect(page.getByRef(twoRef)).toHaveText('Two');
});

it('AR-054 should persist iframe references', async ({ page }) => {
  await page.setContent(`
    <ul>
      <li><iframe srcdoc="<button>button1</button>"></iframe></li>
      <li><iframe srcdoc="<button>button2</button>"></iframe></li>
    </ul>
  `);
  expect(await snapshotForAI(page)).toContainYaml(`
    - list [ref=e2]:
      - listitem [ref=e3]:
        - iframe [ref=e4]:
          - /baseURI: about:blank
          - button "button1" [ref=f1e2]
      - listitem [ref=e5]:
        - iframe [ref=e6]:
          - /baseURI: about:blank
          - button "button2" [ref=f2e2]
  `);

  await page.evaluate(() => document.querySelector('iframe').remove());
  expect(await snapshotForAI(page)).toContainYaml(`
    - list [ref=e2]:
      - listitem [ref=e3]
      - listitem [ref=e5]:
        - iframe [ref=e6]:
          - /baseURI: about:blank
          - button "button2" [ref=f2e2]
  `);
  await expect(page.getByRef('f2e2')).toHaveText('button2');

  await page.evaluate(() => {
    const frame = document.createElement('iframe');
    frame.setAttribute('srcdoc', '<button>button1</button>');
    document.querySelector('li').appendChild(frame);
  });
  expect(await snapshotForAI(page)).toContainYaml(`
    - list [ref=e2]:
      - listitem [ref=e3]:
        - iframe [ref=e7]:
          - /baseURI: about:blank
          - button "button1" [ref=f3e2]
      - listitem [ref=e5]:
        - iframe [ref=e6]:
          - /baseURI: about:blank
          - button "button2" [ref=f2e2]
  `);
  await expect(page.getByRef('f3e2')).toHaveText('button1');
  await expect(page.getByRef('f2e2')).toHaveText('button2');
});

it('AR-055 should not generate refs for elements with pointer-events:none', async ({ page }) => {
  await page.setContent(`
    <button style="pointer-events: none">no-ref</button>
    <div style="pointer-events: none">
      <button style="pointer-events: auto">with-ref</button>
    </div>
    <div style="pointer-events: none">
      <div style="pointer-events: initial">
        <button>with-ref</button>
      </div>
    </div>
    <div style="pointer-events: none">
      <div style="pointer-events: auto">
        <button>with-ref</button>
      </div>
    </div>
    <div style="pointer-events: auto">
      <div style="pointer-events: none">
        <button>no-ref</button>
      </div>
    </div>
  `);

  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - generic [active] [ref=e1]:
      - button "no-ref"
      - button "with-ref" [ref=e2]
      - button "with-ref" [ref=e4]
      - button "with-ref" [ref=e6]
      - generic [ref=e7]:
        - generic:
          - button "no-ref"
  `);
});

it('AR-056 emit generic roles for nodes w/o roles', async ({ page }) => {
  await page.setContent(`
    <style>
    input {
      width: 0;
      height: 0;
      opacity: 0;
    }
    </style>
    <div>
      <label>
        <span>
          <input type="radio" value="Apple" checked="">
        </span>
        <span>Apple</span>
      </label>
      <label>
        <span>
          <input type="radio" value="Pear">
        </span>
        <span>Pear</span>
      </label>
      <label>
        <span>
          <input type="radio" value="Orange">
        </span>
        <span>Orange</span>
      </label>
    </div>
  `);

  const snapshot = await snapshotForAI(page);

  expect(snapshot).toContainYaml(`
    - generic [ref=e2]:
      - generic [ref=e3]:
        - generic [ref=e4]:
          - radio "Apple" [checked]
        - text: Apple
      - generic [ref=e5]:
        - generic [ref=e6]:
          - radio "Pear"
        - text: Pear
      - generic [ref=e7]:
        - generic [ref=e8]:
          - radio "Orange"
        - text: Orange
  `);
});

it('AR-057 should collapse generic nodes', async ({ page }) => {
  await page.setContent(`
    <div>
      <div>
        <div>
          <button>Button</button>
        </div>
      </div>
    </div>
  `);

  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - button \"Button\" [ref=e5]
  `);
});

it('AR-058 should include cursor pointer hint', async ({ page }) => {
  await page.setContent(`
    <button style="cursor: pointer">Button</button>
  `);

  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - button \"Button\" [ref=e2] [cursor=pointer]
  `);
});

it('AR-059 should not nest cursor pointer hints', async ({ page }) => {
  await page.setContent(`
    <a style="cursor: pointer" href="about:blank">
      Link with a button
      <button style="cursor: pointer">Button</button>
    </a>
  `);

  const snapshot = await snapshotForAI(page);
  // The link's name is redundant - "Link with a button" prints as text and "Button" as the button -
  // so it is dropped even though the node is clickable.
  expect(snapshot).toContainYaml(`
    - link [ref=e2] [cursor=pointer]:
      - /url: about:blank
      - text: Link with a button
      - button "Button" [ref=e3]
  `);
});

it('AR-060 should omit names that just repeat printed descendant nodes', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43809' } }, async ({ page }) => {
  await page.setContent(`
    <h3><a style="cursor: pointer" href="/issues/1">Clipboard API</a></h3>
    <dialog open aria-labelledby="title">
      <h2 id="title">Delete item?</h2>
      <button>OK</button>
    </dialog>
    <nav aria-labelledby="nav-title"><h2 id="nav-title">Account</h2></nav>
    <table>
      <caption>Monthly totals</caption>
      <tr><th scope="col"><button>Price</button></th></tr>
    </table>
  `);

  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - generic [active] [ref=e1]:
      - heading [level=3] [ref=e2]:
        - link "Clipboard API" [ref=e3] [cursor=pointer]:
          - /url: /issues/1
      - dialog "Delete item?" [ref=e4]:
        - heading "Delete item?" [level=2] [ref=e5]
        - button "OK" [ref=e6]
      - navigation "Account" [ref=e7]:
        - heading "Account" [level=2] [ref=e8]
      - table "Monthly totals" [ref=e9]:
        - caption [ref=e10]: Monthly totals
        - rowgroup [ref=e11]:
          - row [ref=e12]:
            - columnheader "Price" [ref=e13]:
              - button "Price" [ref=e14]
  `);
});

it('AR-061 should omit redundant name when a contributing wrapper is collapsed', async ({ page }) => {
  // The flex span contributes to the heading's name, but is then removed from the tree as a
  // single-child generic wrapper. Its contribution is fully represented by the link, so the
  // heading's name is still redundant.
  await page.setContent(`
    <h3><span style="display: flex"><a style="cursor: pointer" href="/issues/1">Clipboard API</a></span></h3>
  `);

  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - heading [level=3] [ref=e2]:
      - link "Clipboard API" [ref=e4] [cursor=pointer]:
        - /url: /issues/1
  `);
});

it('AR-062 should omit redundant name when a contributor is a skipped leaf generic', async ({ page }) => {
  // The outer span is not collapsed (its child is an element, not text), so it becomes a leaf
  // generic node that contributes to both names. The link's rendered name covers it, which in turn
  // makes the heading's name redundant.
  await page.setContent(`
    <h3><a style="cursor: pointer" href="/issues/1"><span><span>Clipboard API</span></span></a></h3>
  `);

  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - heading [level=3] [ref=e2]:
      - link "Clipboard API" [ref=e3] [cursor=pointer]:
        - /url: /issues/1
  `);
});

it('AR-063 should keep the name when the contributing wrapper collapses into repeating text', async ({ page }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41985' });
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43315' });
  // The outer span is marked as represented while it still wraps the icon. Once the nameless
  // image is dropped, the span collapses into a lone text repeating the button's name and removes
  // itself, so the button must keep the name derived from it.
  // A wrapper that only adds whitespace to the name - a stray text node, or the spacing around an
  // inline-block icon - is not where the name comes from.
  await page.setContent(`
    <button>
      <span>
        <span>
          <svg focusable="false" tabindex="-1" aria-hidden="true" viewBox="0 0 448 512">
            <path d="M416 208H272V64c0-17.67-14.33-32-32-32h-32c-17.67 0-32 14.33-32 32v144H32c-17.67 0-32 14.33-32 32v32c0 17.67 14.33 32 32 32h144v144c0 17.67 14.33 32 32 32h32c17.67 0 32-14.33 32-32V304h144c17.67 0 32-14.33 32-32v-32c0-17.67-14.33-32-32-32z"/>
          </svg>
        </span>
        <span>Add New Item</span>
      </span>
    </button>
    <button><span>\n  <svg aria-hidden="true"></svg></span>New survey</button>
    <button><span><svg aria-hidden="true" style="width: 1em; height: 1em; display: inline-block"></svg></span>Edit survey</button>
  `);

  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - generic [active] [ref=e1]:
      - button "Add New Item" [ref=e2]
      - button "New survey" [ref=e7]
      - button "Edit survey" [ref=e10]
  `);
});

it('AR-064 should keep names not derived from printed nodes', async ({ page }) => {
  await page.setContent(`
    <h3 aria-label="Clipboard API issue"><a style="cursor: pointer" href="/issues/1">Clipboard API</a></h3>
  `);

  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - heading "Clipboard API issue" [level=3] [ref=e2]:
      - link "Clipboard API" [ref=e3] [cursor=pointer]:
        - /url: /issues/1
  `);
});

it('AR-065 should omit images without an accessible name', async ({ page }) => {
  await page.setContent(`
    <img src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=">
    <img alt="A cat" src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=">
    <img style="cursor: pointer" src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=">
  `);

  const snapshot = await snapshotForAI(page);
  // A nameless image that cannot be clicked carries no information and is omitted.
  expect(snapshot).toContainYaml(`
    - generic [active] [ref=e1]:
      - img "A cat" [ref=e3]
      - img [ref=e4] [cursor=pointer]
  `);
  expect(snapshot).not.toContain('[ref=e2]');
});

it('AR-066 should omit a nameless image nested inside a link', async ({ page }) => {
  // The decorative image has no name, so it is dropped even though it sits inside a clickable link.
  await page.setContent(`
    <a style="cursor: pointer" href="/issue/1">Open issue <img src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA="></a>
  `);

  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - link "Open issue" [ref=e2] [cursor=pointer]:
      - /url: /issue/1
  `);
  expect(snapshot).not.toContain('img');
});

it('AR-067 should keep icon-only clickable elements', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42013' },
}, async ({ page }) => {
  const icon = `<svg viewBox="0 0 1024 1024"><use xlink:href="#icon"></use></svg>`;
  await page.setContent(`
    <div style="cursor: pointer" aria-haspopup="true"><i>${icon}</i></div>
    <img style="cursor: pointer" src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=">
    <a style="cursor: pointer" href="/target">${icon}</a>
    <div onclick="void 0">${icon}</div>
  `);

  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - generic [active] [ref=e1]:
      - generic [ref=e2] [cursor=pointer]
      - img [ref=e5] [cursor=pointer]
      - link [ref=e6] [cursor=pointer]:
        - /url: /target
  `);
});

it('AR-068 should omit leaf generic whose text is already in an ancestor name', async ({ page }) => {
  // The inner element is block so it survives as its own generic node (an inline single-text span
  // would be collapsed into the link instead). It inherits the link's pointer cursor.
  await page.setContent(`
    <a style="cursor: pointer" href="/issues/15860"><div>[Feature] a dedicated clipboard API</div></a>
  `);

  const snapshot = await snapshotForAI(page);
  // The link keeps its name, and the inner leaf generic that the name was computed from is dropped
  // because its text is already shown by the name.
  expect(snapshot).toContainYaml(`
    - link "[Feature] a dedicated clipboard API" [ref=e2] [cursor=pointer]:
      - /url: /issues/15860
  `);
  expect(snapshot).not.toContain('[ref=e3]');
});

it('AR-069 should omit name-repeating generic behind a wrapper', async ({ page }) => {
  // The leaf generic that repeats the link's name sits inside a nameless wrapper. Its text is
  // first inlined into the wrapper, which then faces the link and removes itself.
  await page.setContent(`
    <a style="cursor: pointer" href="/labels"><span style="display: inline-block"><span style="display: inline-block"><span>P3-collecting-feedback</span></span></span></a>
  `);

  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - link "P3-collecting-feedback" [ref=e2] [cursor=pointer]:
      - /url: /labels
  `);
  expect(snapshot.split('P3-collecting-feedback')).toHaveLength(2);
});

it('AR-070 should resolve refs of distilled-away nodes', async ({ page }) => {
  await page.setContent(`
    <a style="cursor: pointer" href="/issues/15860"><div>[Feature] a dedicated clipboard API</div></a>
  `);

  const snapshot = await snapshotForAI(page);
  // The inner leaf generic is distilled away, but its ref still resolves to the element.
  expect(snapshot).not.toContain('[ref=e3]');
  await expect(page.getByRef('e3')).toHaveText('[Feature] a dedicated clipboard API');
});

it('AR-071 should not distill snapshots outside of ai mode', async ({ page }) => {
  await page.setContent(`
    <h3><a href="/issues/1">Clipboard API</a></h3>
  `);

  // The heading name would be dropped as redundant in ai mode; matching mode keeps it.
  await expect(page.locator('body')).toMatchAriaSnapshot(`
    - heading "Clipboard API" [level=3]:
      - link "Clipboard API":
        - /url: /issues/1
  `);
});

it('AR-072 should truncate data url in link', async ({ page }) => {
  const base64 = Buffer.from('<p>hello</p>').toString('base64');
  await page.setContent(`<a href="data:text/html;base64,${base64}">a link</a>`);
  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContain('/url: data:text/html;base64,…');
  expect(snapshot).not.toContain(base64);
});

it('AR-174 should shorten links without changing their targets in ai mode', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44563' },
}, async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  await page.setContent(`
    <base href="${server.PREFIX}/docs/">
    <style>a { cursor: pointer; }</style>
    <a href="${server.PREFIX}/docs/guide?query=1#section">Guide</a>
    <a href="${server.PREFIX}/other?query=2#section">Other</a>
    <a href="${server.CROSS_PROCESS_PREFIX}/docs/guide?query=3#section">External</a>
    <a href="${server.PREFIX}/docs/part:one">Colon</a>
    <a href="${server.PREFIX}//other/path">Double slash</a>
    <a href="?query=4#section">Query</a>
    <a href="#section">Fragment</a>
    <a href="mailto:hello@example.com">Email</a>
  `);
  expect(await snapshotForAI(page)).toContainYaml(`
    - generic [active] [ref=e1]:
      - link "Guide" [ref=e2] [cursor=pointer]:
        - /url: guide?query=1#section
      - link "Other" [ref=e3] [cursor=pointer]:
        - /url: /other?query=2#section
      - link "External" [ref=e4] [cursor=pointer]:
        - /url: ${server.CROSS_PROCESS_PREFIX}/docs/guide?query=3#section
      - link "Colon" [ref=e5] [cursor=pointer]:
        - /url: /docs/part:one
      - link "Double slash" [ref=e6] [cursor=pointer]:
        - /url: ${server.PREFIX}//other/path
      - link "Query" [ref=e7] [cursor=pointer]:
        - /url: "?query=4#section"
      - link "Fragment" [ref=e8] [cursor=pointer]:
        - /url: "#section"
      - link "Email" [ref=e9] [cursor=pointer]:
        - /url: mailto:hello@example.com
  `);
  expect(await page.locator('body').ariaSnapshot()).toContain(`/url: ${server.PREFIX}/docs/guide?query=1#section`);

  await page.locator('base').evaluate(base => base.setAttribute('href', location.href));
  expect(await snapshotForAI(page)).toContain('/url: /docs/guide?query=1#section');
});

it('AR-073 should gracefully fallback when child frame cant be captured', async ({ page, server }) => {
  await page.setContent(`
    <p>Test</p>
    <iframe src="${server.PREFIX}/redirectloop1.html#depth=100000"></iframe>
  `, { waitUntil: 'domcontentloaded' });
  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - generic [active] [ref=e1]:
      - paragraph [ref=e2]: Test
      - iframe [ref=e3]
  `);
});

it('AR-074 should auto-wait for navigation', async ({ page, server }) => {
  await page.goto(server.PREFIX + '/frames/frame.html');
  const [, snapshot] = await Promise.all([
    page.evaluate(() => window.location.reload()),
    snapshotForAI(page)
  ]);
  // The snapshot races the reload, which may re-number the main frame, so accept any ref.
  expect(snapshot).toMatch(/- generic \[active\] \[ref=(?:f\d+)?e\d+\]: Hi, I'm frame/);
});

it('AR-075 should auto-wait for blocking CSS', async ({ page, server }) => {
  server.setRoute('/css', (req, res) => {
    res.setHeader('Content-Type', 'text/css');
    setTimeout(() => res.end(`body { monospace }`), 1000);
  });
  await page.setContent(`
    <script src="${server.PREFIX}/css"></script>
    <p>Hello World</p>
  `, { waitUntil: 'commit' });
  expect(await snapshotForAI(page)).toContainYaml('Hello World');
});

it('AR-076 should show visible children of hidden elements', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/36296' }  }, async ({ page }) => {
  await page.setContent(`
    <div style="visibility: hidden">
      <div style="visibility: visible">
        <button>Visible</button>
      </div>
      <div style="visibility: hidden">
        <button style="visibility: visible">Visible</button>
      </div>
      <div>
        <div style="visibility: visible">
          <button style="visibility: hidden">Hidden</button>
        </div>
        <button>Hidden</button>
      </div>
    </div>
  `);

  expect(await snapshotForAI(page)).toEqual(unshift(`
    - generic [active] [ref=e1]:
      - button "Visible" [ref=e3]
      - button "Visible" [ref=e4]
  `));
});

it('AR-077 should include active element information', async ({ page }) => {
  await page.setContent(`
    <button id="btn1">Button 1</button>
    <button id="btn2" autofocus>Button 2</button>
    <div>Not focusable</div>
  `);

  // Wait for autofocus to take effect
  await page.waitForFunction(() => document.activeElement?.id === 'btn2');

  const snapshot = await snapshotForAI(page);

  expect(snapshot).toContainYaml(`
    - generic [ref=e1]:
      - button "Button 1" [ref=e2]
      - button "Button 2" [active] [ref=e3]
      - generic [ref=e4]: Not focusable
  `);
});

it('AR-078 should update active element on focus', async ({ page }) => {
  await page.setContent(`
    <input id="input1" placeholder="First input">
    <input id="input2" placeholder="Second input">
  `);

  // Initially there shouldn't be an active element on the inputs
  const initialSnapshot = await snapshotForAI(page);
  expect(initialSnapshot).toContainYaml(`
    - generic [active] [ref=e1]:
      - textbox "First input" [ref=e2]
      - textbox "Second input" [ref=e3]
  `);

  // Focus the second input
  await page.locator('#input2').focus();

  // After focus, the second input should be active
  const afterFocusSnapshot = await snapshotForAI(page);

  expect(afterFocusSnapshot).toContainYaml(`
    - generic [ref=e1]:
      - textbox "First input" [ref=e2]
      - textbox "Second input" [active] [ref=e3]
  `);
});

it('AR-079 should mark iframe as active when it contains focused element', async ({ page }) => {
  // Create a simple HTML file for the iframe
  await page.setContent(`
    <input id="regular-input" placeholder="Regular input">
    <iframe src="data:text/html,<input id='iframe-input' placeholder='Input in iframe'>" tabindex="0"></iframe>
  `);

  // Test 1: Focus the input inside the iframe
  await page.frameLocator('iframe').locator('#iframe-input').focus();
  const inputInIframeFocusedSnapshot = await snapshotForAI(page);

  // The iframe should be marked as active when it contains a focused element
  expect(inputInIframeFocusedSnapshot).toContainYaml(`
    - generic [ref=e1]:
      - textbox "Regular input" [ref=e2]
      - iframe [active] [ref=e3]:
        - /baseURI: data:text/html,<input id='iframe-input' placeholder='Input in iframe'>
        - textbox "Input in iframe" [active] [ref=f1e2]
  `);
});

it('AR-080 return empty snapshot when iframe is not loaded', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/pull/36710' } }, async ({ page, server }) => {
  await page.setContent(`
    <div style="height: 5000px;">Test</div>
    <iframe loading="lazy" src="${server.PREFIX}/frame.html"></iframe>
  `);

  // Wait for the iframe to load
  await page.waitForSelector('iframe');

  // Get the snapshot of the page
  const snapshot = await snapshotForAI(page, { timeout: 3000 });

  // The iframe should be present but empty
  expect(snapshot).toContainYaml(`
    - generic [active] [ref=e1]:
      - generic [ref=e2]: Test
      - iframe [ref=e3]
  `);
});

it('AR-081 should support many properties on iframes', async ({ page }) => {
  await page.setContent(`
    <input id="regular-input" placeholder="Regular input">
    <iframe style='cursor: pointer' src="data:text/html,<input id='iframe-input' placeholder='Input in iframe'/>" tabindex="0"></iframe>
  `);

  // Test 1: Focus the input inside the iframe
  await page.frameLocator('iframe').locator('#iframe-input').focus();
  const inputInIframeFocusedSnapshot = await snapshotForAI(page);

  expect(inputInIframeFocusedSnapshot).toContainYaml(`
    - generic [ref=e1]:
      - textbox "Regular input" [ref=e2]
      - iframe [active] [ref=e3] [cursor=pointer]:
        - /baseURI: data:text/html,<input id='iframe-input' placeholder='Input in iframe'/>
        - textbox "Input in iframe" [active] [ref=f1e2]
  `);
});

it('AR-082 should snapshot frameset pages', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41784' } }, async ({ page, server }) => {
  server.setRoute('/frameset.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<frameset rows="50%,50%"><frameset cols="50%,50%"><frame src="/frame-one.html"><frame src="/frame-two.html"></frameset><frame src="/frame-three.html"></frameset>`);
  });
  for (const name of ['one', 'two', 'three']) {
    server.setRoute(`/frame-${name}.html`, (req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<button>Button ${name}</button>`);
    });
  }
  await page.goto(server.PREFIX + '/frameset.html');

  const snapshot = await snapshotForAI(page, { timeout: 3000 });
  expect(snapshot).toContainYaml(`
    - generic [active] [ref=e1]:
      - generic [ref=e2]:
        - iframe [ref=e3]:
          - /baseURI: ${server.PREFIX}/frame-one.html
          - button "Button one" [ref=f1e2]
        - iframe [ref=e4]:
          - /baseURI: ${server.PREFIX}/frame-two.html
          - button "Button two" [ref=f2e2]
      - iframe [ref=e5]:
        - /baseURI: ${server.PREFIX}/frame-three.html
        - button "Button three" [ref=f3e2]
  `);
  await expect(page.getByRef('f2e2')).toHaveText('Button two');
});

it('AR-083 should snapshot a locator inside a frameset frame', async ({ page, server }) => {
  await page.goto(server.PREFIX + '/frames/frameset.html');

  const snapshot = await page.frames()[1].locator('body').ariaSnapshot({ mode: 'ai' });
  expect(snapshot).toContainYaml(`
    - generic [ref=f1e1]: Hi, I'm frame
  `);

  await expect(page.getByRef('f1e1')).toHaveText(`Hi, I'm frame`);
  const resolved = await page.getByRef('f1e1').normalize();
  expect(resolved.toString()).toBe(`locator('frame').first().contentFrame().locator('body')`);
});

it('AR-084 should stitch iframes inside a frameset frame', async ({ page, server }) => {
  server.setRoute('/frameset-with-iframe.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<frameset><frame src="/frame-with-iframe.html"></frameset>`);
  });
  server.setRoute('/frame-with-iframe.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<button>In frame</button><iframe srcdoc="<button>In iframe</button>"></iframe>`);
  });
  await page.goto(server.PREFIX + '/frameset-with-iframe.html');

  expect(await snapshotForAI(page)).toContainYaml(`
    - iframe [ref=e2]:
      - /baseURI: ${server.PREFIX}/frame-with-iframe.html
      - generic [ref=f1e1]:
        - button "In frame" [ref=f1e2]
        - iframe [ref=f1e3]:
          - /baseURI: ${server.PREFIX}/frame-with-iframe.html
          - button "In iframe" [ref=f2e2]
  `);
  await expect(page.getByRef('f1e2')).toHaveText('In frame');
  await expect(page.getByRef('f2e2')).toHaveText('In iframe');

  const resolved = await page.getByRef('f2e2').normalize();
  expect(resolved.toString()).toBe(`locator('frame').contentFrame().locator('iframe').contentFrame().getByRole('button', { name: 'In iframe' })`);
});

it('AR-085 should stitch nested frameset documents', async ({ page, server }) => {
  server.setRoute('/outer-frameset.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<frameset><frame src="/inner-frameset.html"></frameset>`);
  });
  server.setRoute('/inner-frameset.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<frameset><frameset><frame src="/leaf.html"></frameset></frameset>`);
  });
  server.setRoute('/leaf.html', (req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<button>Leaf button</button>`);
  });
  await page.goto(server.PREFIX + '/outer-frameset.html');

  expect(await snapshotForAI(page)).toContainYaml(`
    - iframe [ref=e2]:
      - /baseURI: ${server.PREFIX}/inner-frameset.html
      - iframe [ref=f1e3]:
        - /baseURI: ${server.PREFIX}/leaf.html
        - button "Leaf button" [ref=f2e2]
  `);
  await expect(page.getByRef('f2e2')).toHaveText('Leaf button');
});

it('AR-086 should collapse inline generic nodes', async ({ page }) => {
  await page.setContent(`
    <ul>
      <li><b>3</b> <abbr>bds</abbr></li>
      <li><b>2</b> <abbr>ba</abbr></li>
      <li><b>1,200</b> <abbr>sqft</abbr></li>
    </ul>
    <ul>
      <li><div>3</div></li>
      <li><div>2</div></li>
      <li><div>1,200</div></li>
    </ul>`);

  const snapshot1 = await snapshotForAI(page);
  expect(snapshot1).toContainYaml(`
    - generic [active] [ref=e1]:
      - list [ref=e2]:
        - listitem [ref=e3]: 3 bds
        - listitem [ref=e4]: 2 ba
        - listitem [ref=e5]: 1,200 sqft
      - list [ref=e6]:
        - listitem [ref=e7]:
          - generic [ref=e8]: "3"
        - listitem [ref=e9]:
          - generic [ref=e10]: "2"
        - listitem [ref=e11]:
          - generic [ref=e12]: 1,200
  `);
});

it('AR-087 should inline single leaf generic child into parent generic', async ({ page }) => {
  // The nameless images are distilled away, so each wrapper is left with a single leaf generic
  // child, whose text is inlined into the wrapper - recursively for the second one.
  await page.setContent(`
    <div><img src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA="><div>Status: Open.</div></div>
    <div><img src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA="><div><img src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA="><div>Nested twice.</div></div></div>
  `);

  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - generic [active] [ref=e1]:
      - generic [ref=e2]: "Status: Open."
      - generic [ref=e5]: Nested twice.
  `);
});

it('AR-088 should inline a deeply nested generic', async ({ page }) => {
  // Every wrapper contains a nameless image (distilled away) plus a single generic child, so the
  // text bubbles up the whole chain - all the way into the body.
  const img = `<img src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=">`;
  await page.setContent(`
    <div>${img}<div>${img}<div>${img}<div>${img}<div>Deeply nested.</div></div></div></div></div>
  `);

  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - generic [active] [ref=e1]: Deeply nested.
  `);
  expect(snapshot).not.toContain('img');
});

it('AR-089 should not remove generic nodes with title', async ({ page }) => {
  await page.setContent(`<div title="Element title">Element content</div>`);

  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - generic "Element title" [ref=e2]
  `);
});

it('AR-090 should limit depth', async ({ page }) => {
  await page.setContent(`
    <ul>
      <li>item1</li>
      <a href="about:blank" style="cursor:pointer">link</a>
      <li>
        <ul id=target>
          <li>item2</li>
          <li>
            <ul>
              <li>item3</li>
            </ul>
          </li>
        </ul>
      </li>
    </ul>
  `);

  const snapshot1 = await snapshotForAI(page, { depth: 1 });
  expect(snapshot1).toContainYaml(`
    - list [ref=e2]:
      - listitem [ref=e3]: item1
      - link "link" [ref=e4] [cursor=pointer]:
        - /url: about:blank
      - listitem [ref=e5]
  `);

  const snapshot2 = await snapshotForAI(page, { depth: 3 });
  expect(snapshot2).toContainYaml(`
    - list [ref=e2]:
      - listitem [ref=e3]: item1
      - link "link" [ref=e4] [cursor=pointer]:
        - /url: about:blank
      - listitem [ref=e5]:
        - list [ref=e6]:
          - listitem [ref=e7]: item2
          - listitem [ref=e8]
  `);

  const snapshot3 = await snapshotForAI(page, { depth: 100 });
  expect(snapshot3).toContainYaml(`
    - list [ref=e2]:
      - listitem [ref=e3]: item1
      - link "link" [ref=e4] [cursor=pointer]:
        - /url: about:blank
      - listitem [ref=e5]:
        - list [ref=e6]:
          - listitem [ref=e7]: item2
          - listitem [ref=e8]:
            - list [ref=e9]:
              - listitem [ref=e10]: item3
  `);

  const snapshot4 = await page.locator('#target').ariaSnapshot({ mode: 'ai', depth: 1 });
  expect(snapshot4).toContainYaml(`
    - list [ref=e6]:
      - listitem [ref=e7]: item2
      - listitem [ref=e8]
  `);
});

it('AR-091 should annotate aria-hidden elements', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42223' } }, async ({ page }) => {
  await page.setContent(`
    <h2>Visible heading</h2>
    <div aria-hidden="true">
      <h1>Hidden heading</h1>
      <p>Hidden content</p>
    </div>
    <h2>After hidden</h2>
  `);

  expect(await snapshotForAI(page)).toContainYaml(`
    - generic [active] [ref=e1]:
      - heading "Visible heading" [level=2] [ref=e2]
      - generic [aria-hidden] [ref=e3]:
        - heading [level=1] [ref=e4]: Hidden heading
        - paragraph [ref=e5]: Hidden content
      - heading "After hidden" [level=2] [ref=e6]
  `);

  // Default snapshot excludes aria-hidden elements entirely.
  const defaultSnapshot = await page.locator('body').ariaSnapshot();
  expect(defaultSnapshot).not.toContain('Hidden content');
});

it('AR-092 should only annotate the top element in a hidden subtree', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42223' } }, async ({ page }) => {
  await page.setContent(`
    <div aria-hidden="true">
      <h1>Heading</h1>
      <p>Paragraph</p>
    </div>
  `);

  // Only the element with aria-hidden="true" gets the annotation, not its descendants.
  expect(await snapshotForAI(page)).toContainYaml(`
    - generic [aria-hidden] [ref=e2]:
      - heading [level=1] [ref=e3]: Heading
      - paragraph [ref=e4]: Paragraph
  `);
});

it('AR-093 should not include hidden iframes', async ({ page }) => {
  await page.setContent(`
    <iframe name="visible" srcdoc="<button>Visible</button>"></iframe>
    <iframe name="hidden" style="visibility: hidden" srcdoc="<button>Hidden</button>"></iframe>
    <iframe name="none" style="display: none" srcdoc="<button>None</button>"></iframe>
  `);
  const snapshot = await snapshotForAI(page);
  expect(snapshot).toContainYaml(`
    - iframe [ref=e2]:
      - /baseURI: about:blank
      - button "Visible" [ref=f1e2]
  `);
  expect(snapshot).not.toContain('Hidden');
  expect(snapshot).not.toContain('None');
});

it('AR-175 should limit the page snapshot to an aria-modal dialog', async ({ page }) => {
  await page.setContent(`
    <main>
      <button>Open filters</button>
      <button>Next page</button>
    </main>
    <div id="filters" role="dialog" aria-modal="true" aria-label="Filters" style="position: fixed; inset: 40px; background: white">
      <button>Apply</button>
    </div>
  `);

  expect(await snapshotForAI(page)).toEqual(unshift(`
    - dialog "Filters" [modal] [ref=e5]:
      - button "Apply" [ref=e6]
  `));

  await page.locator('#filters').evaluate(e => e.setAttribute('role', 'alertdialog'));
  expect(await snapshotForAI(page)).toEqual(unshift(`
    - alertdialog "Filters" [modal] [ref=e7]:
      - button "Apply" [ref=e6]
  `));

  await page.locator('#filters').evaluate(e => e.remove());
  expect(await snapshotForAI(page)).toEqual(unshift(`
    - main [ref=e2]:
      - button "Open filters" [ref=e3]
      - button "Next page" [ref=e4]
  `));
});

it('AR-176 should limit the page snapshot to a dialog shown with showModal', async ({ page }) => {
  await page.setContent(`
    <button>Behind</button>
    <dialog aria-label="Confirm">
      <button>OK</button>
    </dialog>
  `);

  // The dialog is closed.
  expect(await snapshotForAI(page)).toEqual(`- button "Behind" [ref=e2]`);

  await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.showModal());
  expect(await snapshotForAI(page)).toEqual(unshift(`
    - dialog "Confirm" [modal] [ref=e3]:
      - button "OK" [active] [ref=e4]
  `));

  // The dialog is open, but it is not modal.
  await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => {
    dialog.close();
    dialog.show();
  });
  expect(await snapshotForAI(page)).toEqual(unshift(`
    - generic [ref=e1]:
      - button "Behind" [ref=e2]
      - dialog "Confirm" [ref=e3]:
        - button "OK" [active] [ref=e4]
  `));
});

it('AR-177 should not limit the page snapshot to a modal dialog that is not on screen', async ({ page }) => {
  const dialogs = {
    'display: none': `<div role="dialog" aria-modal="true" style="display: none"><button>Apply</button></div>`,
    'visibility: hidden': `<div role="dialog" aria-modal="true" style="position: fixed; inset: 40px; visibility: hidden"><button>Apply</button></div>`,
    'transparent ancestor': `<div style="opacity: 0"><div role="dialog" aria-modal="true" style="position: fixed; inset: 40px"><button>Apply</button></div></div>`,
    'off-canvas': `<div role="dialog" aria-modal="true" style="position: fixed; top: 0; left: 0; width: 300px; height: 100%; transform: translateX(-100%)"><button>Apply</button></div>`,
    'no size': `<div role="dialog" aria-modal="true" style="width: 0; height: 0; overflow: hidden"><button>Apply</button></div>`,
    'clip-path': `<div role="dialog" aria-modal="true" style="position: fixed; inset: 40px; clip-path: inset(50%)"><button>Apply</button></div>`,
    'clip': `<div role="dialog" aria-modal="true" style="position: absolute; width: 300px; height: 200px; clip: rect(0, 0, 0, 0)"><button>Apply</button></div>`,
    'clipped by ancestor': `<div style="position: relative; width: 0; height: 0; overflow: hidden"><div role="dialog" aria-modal="true" style="position: absolute; top: 0; left: 0; width: 300px; height: 200px"><button>Apply</button></div></div>`,
    'aria-hidden': `<div role="dialog" aria-modal="true" aria-hidden="true" style="position: fixed; inset: 40px"><button>Apply</button></div>`,
    'inert': `<div inert><div role="dialog" aria-modal="true" style="position: fixed; inset: 40px"><button>Apply</button></div></div>`,
    'closed dialog element': `<dialog aria-modal="true" style="display: block"><button>Apply</button></dialog>`,
  };
  for (const [name, dialog] of Object.entries(dialogs)) {
    await page.setContent(`<button>Behind</button>${dialog}`);
    expect(await snapshotForAI(page), name).toContain('button "Behind"');
  }
});

it('AR-178 should limit the page snapshot to a fixed modal dialog outside of a clipping ancestor', async ({ page }) => {
  // The body locks the scroll and is shorter than the viewport, so the dialog is outside of the body box.
  await page.setContent(`
    <body style="overflow: hidden; margin: 0">
      <button>Behind</button>
      <div role="dialog" aria-modal="true" aria-label="Filters" style="position: fixed; top: 300px; left: 300px; width: 300px; height: 200px; background: white">
        <button>Apply</button>
      </div>
    </body>
  `);
  expect(await snapshotForAI(page)).toEqual(unshift(`
    - dialog "Filters" [modal] [ref=e3]:
      - button "Apply" [ref=e4]
  `));
});

it('AR-187 should limit the page snapshot to a modal dialog without a size that has fixed content', async ({ page }) => {
  // The dialog element is a wrapper with zero height, and all of its content has a fixed position.
  await page.setContent(`
    <button>Behind</button>
    <div role="dialog" aria-modal="true" aria-label="Filters" style="position: relative; z-index: 10">
      <div aria-hidden="true" style="position: fixed; inset: 0; background: rgba(0, 0, 0, 0.3)"></div>
      <div style="position: fixed; inset: 0; display: flex; align-items: center; justify-content: center">
        <div style="background: white; padding: 40px">
          <button>Apply</button>
        </div>
      </div>
    </div>
  `);
  expect(await snapshotForAI(page)).toEqual(unshift(`
    - dialog "Filters" [modal]:
      - button "Apply" [ref=e6]
  `));
});

it('AR-179 should limit the page snapshot to the modal dialog on top', async ({ page }) => {
  await page.setContent(`
    <button>Behind</button>
    <div id="first" role="dialog" aria-modal="true" aria-label="First" style="position: fixed; inset: 40px; background: white">
      <button>One</button>
    </div>
    <div id="second" role="dialog" aria-modal="true" aria-label="Second" style="position: fixed; inset: 80px; background: white">
      <button>Two</button>
    </div>
    <dialog aria-label="Native">
      <button>Three</button>
    </dialog>
  `);

  // The later of the two dialogs is on top.
  expect(await snapshotForAI(page)).toEqual(unshift(`
    - dialog "Second" [modal] [ref=e5]:
      - button "Two" [ref=e6]
  `));

  // The earlier dialog has a larger z-index.
  await page.locator('#first').evaluate(e => e.style.zIndex = '10');
  await page.locator('#second').evaluate(e => e.style.zIndex = '1');
  expect(await snapshotForAI(page)).toEqual(unshift(`
    - dialog "First" [modal] [ref=e3]:
      - button "One" [ref=e4]
  `));

  // A dialog inside another dialog is on top of it.
  await page.locator('#first').evaluate((first, second) => first.appendChild(second), await page.locator('#second').elementHandle());
  expect(await snapshotForAI(page)).toEqual(unshift(`
    - dialog "Second" [modal] [ref=e5]:
      - button "Two" [ref=e6]
  `));

  // A dialog in the top layer is above any z-index.
  await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.showModal());
  expect(await snapshotForAI(page)).toEqual(unshift(`
    - dialog "Native" [modal] [ref=e7]:
      - button "Three" [active] [ref=e8]
  `));
});

it('AR-180 should limit the page snapshot to a modal dialog inside a shadow root', async ({ page }) => {
  await page.setContent(`
    <button>Behind</button>
    <div id="host"></div>
    <div role="dialog" aria-modal="true" aria-label="Light" style="position: fixed; inset: 80px; z-index: 1; background: white">
      <button>Cancel</button>
    </div>
    <script>
      const root = document.getElementById('host').attachShadow({ mode: 'open' });
      root.innerHTML = '<div role="dialog" aria-modal="true" aria-label="Shadow" style="position: fixed; inset: 40px; z-index: 10; background: white; clip-path: inset(0)"><button>Apply</button></div>';
    </script>
  `);
  expect(await snapshotForAI(page)).toEqual(unshift(`
    - dialog "Shadow" [modal] [ref=e3]:
      - button "Apply" [ref=e4]
  `));
});

it('AR-181 should not limit the snapshot of a locator to a modal dialog', async ({ page }) => {
  await page.setContent(`
    <button>Behind</button>
    <div role="dialog" aria-modal="true" aria-label="Filters" style="position: fixed; inset: 40px; background: white">
      <button>Apply</button>
    </div>
  `);
  expect(await page.locator('body').ariaSnapshot({ mode: 'ai' })).toEqual(unshift(`
    - generic [active] [ref=e1]:
      - button "Behind" [ref=e2]
      - dialog "Filters" [modal] [ref=e3]:
        - button "Apply" [ref=e4]
  `));
});

it('AR-182 should not limit the page snapshot to a dialog that is not modal', async ({ page }) => {
  await page.setContent(`
    <button>Behind</button>
    <div role="dialog" aria-label="Chat" style="position: fixed; inset: 40px; background: white">
      <button>Send</button>
    </div>
    <div role="dialog" aria-modal="false" aria-label="Help" style="position: fixed; inset: 80px; background: white">
      <button>Close</button>
    </div>
  `);
  expect(await snapshotForAI(page)).toEqual(unshift(`
    - generic [active] [ref=e1]:
      - button "Behind" [ref=e2]
      - dialog "Chat" [ref=e3]:
        - button "Send" [ref=e4]
      - dialog "Help" [ref=e5]:
        - button "Close" [ref=e6]
  `));
});

it('AR-183 should limit each frame of the page snapshot to its own modal dialog', async ({ page }) => {
  const dialog = `<div role='dialog' aria-modal='true' aria-label='Frame filters' style='position: fixed; inset: 10px; background: white'><button>Frame apply</button></div>`;
  await page.setContent(`
    <button>Behind</button>
    <iframe srcdoc="<button>Frame behind</button>${dialog}"></iframe>
  `);

  expect(await snapshotForAI(page)).toEqual(unshift(`
    - generic [active] [ref=e1]:
      - button "Behind" [ref=e2]
      - iframe [ref=e3]:
        - /baseURI: about:blank
        - dialog "Frame filters" [modal] [ref=f1e3]:
          - button "Frame apply" [ref=f1e4]
  `));

  // The snapshot of a locator keeps the whole frame.
  expect(await page.locator('body').ariaSnapshot({ mode: 'ai' })).toEqual(unshift(`
    - generic [active] [ref=e1]:
      - button "Behind" [ref=e2]
      - iframe [ref=e3]:
        - /baseURI: about:blank
        - generic [ref=f1e1]:
          - button "Frame behind" [ref=f1e2]
          - dialog "Frame filters" [modal] [ref=f1e3]:
            - button "Frame apply" [ref=f1e4]
  `));
});

it('AR-184 should include iframes of the modal dialog in the page snapshot', async ({ page }) => {
  await page.setContent(`
    <button>Behind</button>
    <iframe srcdoc="<button>Frame behind</button>"></iframe>
    <div role="dialog" aria-modal="true" aria-label="Payment" style="position: fixed; inset: 40px; background: white">
      <iframe srcdoc="<button>Pay</button>"></iframe>
    </div>
  `);
  expect(await snapshotForAI(page)).toEqual(unshift(`
    - dialog "Payment" [modal] [ref=e4]:
      - iframe [ref=e5]:
        - /baseURI: about:blank
        - button "Pay" [ref=f2e2]
  `));
});

it('AR-185 should resolve refs of elements behind the modal dialog', async ({ page }) => {
  await page.setContent(`
    <button>Behind</button>
    <dialog aria-label="Confirm">
      <button>OK</button>
    </dialog>
  `);
  expect(await snapshotForAI(page)).toEqual(`- button "Behind" [ref=e2]`);

  await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.showModal());
  expect(await snapshotForAI(page)).toEqual(unshift(`
    - dialog "Confirm" [modal] [ref=e3]:
      - button "OK" [active] [ref=e4]
  `));
  await expect(page.getByRef('e2')).toHaveText('Behind');
});

it('AR-186 should not limit the page snapshot to a modal dialog outside of ai mode', async ({ page }) => {
  await page.setContent(`
    <button>Behind</button>
    <div role="dialog" aria-modal="true" aria-label="Filters" style="position: fixed; inset: 40px; background: white">
      <button>Apply</button>
    </div>
  `);
  expect(await page.ariaSnapshot()).toEqual(unshift(`
    - button "Behind"
    - dialog "Filters":
      - button "Apply"
  `));
});
