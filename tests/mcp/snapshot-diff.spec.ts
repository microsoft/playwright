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

import { test, expect } from './fixtures';

const content = `
  <title>Title</title>
  <main>
    <button onclick="this.focus(); document.querySelector('input').checked = true; document.querySelector('li').textContent = 'Zero';">Apply</button>
    <button onclick="this.focus(); document.querySelector('ul').appendChild(Object.assign(document.createElement('li'), { textContent: 'Seven' }));">Add</button>
    <button onclick="this.focus(); document.querySelector('ul').innerHTML = new Array(200).fill(0).map((_, i) => '<li>Item ' + i + '</li>').join('');">Replace</button>
    <label><input type=checkbox> Agree</label>
    <ul><li>One</li><li>Two</li><li>Three</li><li>Four</li><li>Five</li><li>Six</li></ul>
  </main>
`;

test('should name snapshot revisions and include small changes', async ({ client, server }) => {
  server.setContent('/', content, 'text/html');

  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  })).toHaveResponse({
    snapshotRevision: 'r1',
    snapshot: expect.stringContaining(`- button "Apply" [ref=e3]`),
  });

  expect(await client.callTool({
    name: 'browser_click',
    arguments: { element: 'Apply', target: 'e3' },
  })).toHaveResponse({
    snapshotRevision: 'r2',
    snapshotChangesSince: 'r1',
    snapshotChanges: `  - main [ref=e2]:
-   - button "Apply" [ref=e3]
+   - button "Apply" [active] [ref=e3]
    - generic [ref=e6]:
-     - checkbox "Agree" [ref=e7]
+     - checkbox "Agree" [checked] [ref=e7]
    - list [ref=e8]:
-     - listitem [ref=e9]: One
+     - listitem [ref=e9]: Zero`,
  });
});

test('should keep the revision when the snapshot did not change', async ({ client, server }) => {
  server.setContent('/', content, 'text/html');
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });

  expect(await client.callTool({
    name: 'browser_hover',
    arguments: { element: 'Apply', target: 'e3' },
  })).toHaveResponse({
    snapshotRevision: 'r1',
    snapshotChangesSince: 'r1',
    snapshotChanges: '- None',
  });
});

test('should mark skipped siblings before an added node', async ({ client, server }) => {
  server.setContent('/', content, 'text/html');
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });

  expect(await client.callTool({
    name: 'browser_click',
    arguments: { element: 'Add', target: 'e4' },
  })).toHaveResponse({
    snapshotChanges: `  - main [ref=e2]:
-   - button "Add" [ref=e4]
+   - button "Add" [active] [ref=e4]
    - list [ref=e8]:
      ...
+     - listitem [ref=e15]: Seven`,
  });
});

test('should not include large changes', async ({ client, server }) => {
  server.setContent('/', content, 'text/html');
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });

  expect(await client.callTool({
    name: 'browser_click',
    arguments: { element: 'Replace', target: 'e5' },
  })).toHaveResponse({
    snapshotRevision: 'r2',
    snapshot: expect.stringContaining(`- listitem [ref=e214]: Item 199`),
    snapshotChanges: undefined,
  });
});

test('should compare with the snapshot from browser_snapshot', async ({ client, server }) => {
  server.setContent('/', content, 'text/html');
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });
  await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: `() => { document.querySelector('li').textContent = 'Zero'; }` },
  });

  expect(await client.callTool({
    name: 'browser_snapshot',
  })).toHaveResponse({
    snapshotRevision: 'r2',
    inlineSnapshot: expect.stringContaining(`- listitem [ref=e9]: Zero`),
  });

  expect(await client.callTool({
    name: 'browser_hover',
    arguments: { element: 'Apply', target: 'e3' },
  })).toHaveResponse({
    snapshotRevision: 'r2',
    snapshotChangesSince: 'r2',
    snapshotChanges: '- None',
  });
});

test('should number snapshot revisions across tabs', async ({ client, server }) => {
  server.setContent('/', content, 'text/html');
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX } });

  expect(await client.callTool({
    name: 'browser_tabs',
    arguments: { action: 'new', url: server.PREFIX },
  })).toHaveResponse({
    snapshotRevision: 'r2',
  });

  expect(await client.callTool({
    name: 'browser_click',
    arguments: { element: 'Add', target: 'e4' },
  })).toHaveResponse({
    snapshotRevision: 'r3',
    snapshotChangesSince: 'r2',
  });
});

test('should report changes since the last returned snapshot after a dialog', async ({ client, server, mcpBrowser }) => {
  test.skip(mcpBrowser === 'firefox', 'A synchronous request does not hold the snapshot in Firefox');

  // The page waits for /hold in a synchronous request, so the snapshot stays in flight until the dialog opens.
  server.setContent('/', content + `
    <script>
      fetch('/start').then(() => {
        const request = new XMLHttpRequest();
        request.open('GET', '/hold', false);
        request.send();
        document.querySelector('li').textContent = 'Zero';
        alert('Alert');
      });
    </script>
  `, 'text/html');
  const start = new Promise<() => void>(f => server.setRoute('/start', (req, res) => f(() => res.end())));
  const hold = new Promise<() => void>(f => server.setRoute('/hold', (req, res) => f(() => res.end())));

  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  })).toHaveResponse({
    snapshotRevision: 'r1',
  });

  (await start)();
  const release = await hold;
  const snapshot = client.callTool({ name: 'browser_snapshot' });
  await new Promise(f => setTimeout(f, 500));
  release();
  expect(await snapshot).toHaveResponse({
    modalState: expect.stringContaining(`["alert" dialog with message "Alert"]`),
  });

  await client.callTool({ name: 'browser_handle_dialog', arguments: { accept: true } });

  expect(await client.callTool({
    name: 'browser_hover',
    arguments: { element: 'Apply', target: 'e3' },
  })).toHaveResponse({
    snapshotRevision: 'r2',
    snapshotChangesSince: 'r1',
    snapshotChanges: `  - main [ref=e2]:
    - list [ref=e8]:
-     - listitem [ref=e9]: One
+     - listitem [ref=e9]: Zero`,
  });
});
