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

import fs from 'fs/promises';
import path from 'path';

import { test, expect } from './harness';

import type { CDPPeer, User } from './harness';

type Detach = { source: { tabId?: number, frameId?: string }, reason: string };

// Records the debugger detach events that Chrome sends to the extension.
async function recordDebuggerDetach(user: User): Promise<() => Promise<Detach[]>> {
  await user.chrome(async chrome => {
    const detaches: object[] = (globalThis as any).__detaches = [];
    chrome.debugger.onDetach.addListener((source: object, reason: string) => detaches.push({ source, reason }));
  });
  return () => user.chrome(async () => (globalThis as any).__detaches);
}

// Chrome detaches the debugger from the tab when one of its frames goes to a scheme that Chrome does not know.
async function addFrameWithUnknownScheme(user: User, title: string): Promise<void> {
  await user.pageOf(title).evaluate(() => {
    const iframe = document.createElement('iframe');
    iframe.src = 'customscheme://cc/';
    document.body.appendChild(iframe);
  }).catch(() => {});
}

// The attaches and the detaches of the tab that the client got, in their order.
function targetEvents(client: CDPPeer, tabId: number): string[] {
  const sessionIds = new Set<string>();
  const methods: string[] = [];
  for (const { method, params, sessionId } of client.events) {
    if (sessionId)
      continue;
    if (method === 'Target.attachedToTarget' && params.targetInfo.tabId === tabId) {
      sessionIds.add(params.sessionId);
      methods.push(method);
    } else if (method === 'Target.detachedFromTarget' && sessionIds.has(params.sessionId)) {
      methods.push(method);
    }
  }
  return methods;
}

// The session of the tab that the client got last.
function lastSessionId(client: CDPPeer, tabId: number): string {
  return client.targets().filter(target => target.targetInfo.tabId === tabId).at(-1)!.sessionId;
}

// Connects a client that sends CDP, and opens the page in a tab of the client.
async function connectCDPWithTab(connectCDP: (clientName: string) => Promise<CDPPeer>, user: User, title: string): Promise<{ client: CDPPeer, tabId: number }> {
  const client = await connectCDP('worker');
  await client.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  await client.send('Target.createTarget', { url: user.urlOf(title) });
  // After this, pageOf() finds the page.
  await expect.poll(() => user.browserContext.pages().map(page => page.url())).toContain(user.urlOf(title));
  return { client, tabId: await user.tabId(title) };
}

const documentTitle = { expression: 'document.title', returnByValue: true };

// Opens the page "Framed" in a tab of the client, and sends a command to the tab.
// With the frame of another extension in the page, Chrome keeps the debugger attached, refuses its commands and sends no detach.
async function connectCDPWithRefusedTab(connectCDP: (clientName: string) => Promise<CDPPeer>, user: User): Promise<{ client: CDPPeer, tabId: number }> {
  const { client, tabId } = await connectCDPWithTab(connectCDP, user, 'Alpha');
  await user.navigateTab('Alpha', 'Framed');
  const frameUrls = () => user.browserContext.pages().flatMap(page => page.frames()).map(frame => frame.url());
  await expect.poll(frameUrls).toContainEqual(expect.stringMatching(/^chrome-extension:.*\/frame\.html$/));
  expect(await client.send('Runtime.evaluate', documentTitle, lastSessionId(client, tabId))).toEqual({
    error: 'Cannot access a chrome-extension:// URL of different extension',
  });
  return { client, tabId };
}

// True when the debugger of the extension is attached to the tab, and Chrome accepts its commands.
async function extensionDebugsTab(user: User, tabId: number): Promise<boolean> {
  return await user.chrome(async (chrome, tabOf, tabId: number) => chrome.debugger.sendCommand({ tabId }, 'Target.getTargetInfo').then(() => true, () => false), tabId);
}

// An extension that adds its own frame to the page "Framed". Chrome does not let other extensions debug such a frame.
// The page gets no frame on a load after `sessionStorage.noFrame` is set, as if the user turned that extension off.
const testWithFrameInjector = test.extend({
  extraExtensions: async ({}, use, testInfo) => {
    const injector = testInfo.outputPath('frame-injector');
    await fs.mkdir(injector);
    await fs.writeFile(path.join(injector, 'manifest.json'), JSON.stringify({
      manifest_version: 3,
      name: 'Frame injector',
      version: '1.0',
      content_scripts: [{ matches: ['http://*/*'], js: ['content.js'], run_at: 'document_idle' }],
      web_accessible_resources: [{ resources: ['frame.html'], matches: ['<all_urls>'] }],
    }));
    await fs.writeFile(path.join(injector, 'content.js'), `
      if (location.pathname === '/Framed' && !sessionStorage.noFrame) {
        const frame = document.createElement('iframe');
        frame.src = chrome.runtime.getURL('frame.html');
        document.documentElement.appendChild(frame);
      }
    `);
    await fs.writeFile(path.join(injector, 'frame.html'), '<!DOCTYPE html><title>Foreign frame</title>');
    await use([injector]);
  },
});

test('frame with an unknown scheme detaches the debugger from the tab, and the tab stays open', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42089' },
}, async ({ user, connectWithToken }) => {
  const client = await connectWithToken('worker');
  await client.navigate('SignIn');
  const detaches = await recordDebuggerDetach(user);

  await addFrameWithUnknownScheme(user, 'SignIn');

  // The detach is for the tab, not for the frame.
  await expect.poll(detaches).toEqual([{ source: { tabId: await user.tabId('SignIn') }, reason: 'target_closed' }]);
  expect(await user.tabs()).toContain('SignIn');
});

test('client controls the tab again after a frame with an unknown scheme detaches the debugger', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42089' },
}, async ({ user, connectWithToken }) => {
  const client = await connectWithToken('worker');
  await client.navigate('SignIn');
  const detaches = await recordDebuggerDetach(user);

  await addFrameWithUnknownScheme(user, 'SignIn');
  await expect.poll(detaches).toHaveLength(1);

  await client.expectControls('SignIn');
  expect(await client.mcp.callTool({ name: 'browser_take_screenshot', arguments: {} })).toHaveResponse({
    code: expect.stringContaining('page.screenshot'),
  });
});

test('client controls the tab again after each detach of the debugger', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44399' },
}, async ({ user, connectWithToken }) => {
  const client = await connectWithToken('worker');
  await client.navigate('SignIn');
  const detaches = await recordDebuggerDetach(user);

  for (const count of [1, 2, 3]) {
    await addFrameWithUnknownScheme(user, 'SignIn');
    await expect.poll(detaches).toHaveLength(count);
    await client.expectControls('SignIn');
  }
});

test('client gets the tab as a new target after Chrome detaches the debugger', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44399' },
}, async ({ user, connectCDP }) => {
  const { client, tabId } = await connectCDPWithTab(connectCDP, user, 'SignIn');
  const firstSessionId = lastSessionId(client, tabId);

  await addFrameWithUnknownScheme(user, 'SignIn');

  await expect.poll(() => targetEvents(client, tabId)).toEqual(['Target.attachedToTarget', 'Target.detachedFromTarget', 'Target.attachedToTarget']);
  expect(await client.send('Runtime.evaluate', documentTitle, firstSessionId)).toEqual({ error: `No tab found for sessionId: ${firstSessionId}` });
  expect(await client.send('Runtime.evaluate', documentTitle, lastSessionId(client, tabId))).toEqual({
    result: { result: expect.objectContaining({ value: 'SignIn' }) },
  });
  expect(await user.tab('SignIn')).toEqual({ group: 'Playwright · worker', badge: '✓' });
});

test('client has one target of the tab after detaches that come one after another', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44399' },
}, async ({ user, connectCDP }) => {
  const { client, tabId } = await connectCDPWithTab(connectCDP, user, 'SignIn');

  // Chrome can detach the debugger during an attach, and its events and responses come in any order.
  await user.pageOf('SignIn').evaluate(async () => {
    for (let i = 0; i < 30; i++) {
      const iframe = document.createElement('iframe');
      iframe.src = 'customscheme://cc/';
      document.body.appendChild(iframe);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  });

  await expect.poll(async () => (await client.send('Runtime.evaluate', documentTitle, lastSessionId(client, tabId))).result?.result.value).toBe('SignIn');
  // Each target of the tab is detached before the next one comes.
  const events = targetEvents(client, tabId);
  expect(events).toEqual(events.map((event, index) => index % 2 ? 'Target.detachedFromTarget' : 'Target.attachedToTarget'));
  // The tab came back one time or more.
  expect(events.length).toBeGreaterThanOrEqual(3);
});

testWithFrameInjector('tab that Chrome refuses to debug is closed for the client, and comes back on its next page', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44399' },
}, async ({ user, connectCDP }) => {
  const { client, tabId } = await connectCDPWithRefusedTab(connectCDP, user);

  // Chrome sends no detach for the debugger that it keeps, so the extension sends the detach.
  expect(targetEvents(client, tabId).at(-1)).toBe('Target.detachedFromTarget');
  expect(await user.tab('Framed')).toEqual({ group: 'Playwright · worker', badge: '' });

  await user.navigateTab('Framed', 'Beta');
  await expect.poll(() => targetEvents(client, tabId).at(-1)).toBe('Target.attachedToTarget');
  expect(await client.send('Runtime.evaluate', documentTitle, lastSessionId(client, tabId))).toEqual({
    result: { result: expect.objectContaining({ value: 'Beta' }) },
  });
});

testWithFrameInjector('tab that Chrome refuses to debug comes back to the client when it is reloaded without the frame', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44399' },
}, async ({ user, connectCDP }) => {
  const { client, tabId } = await connectCDPWithRefusedTab(connectCDP, user);

  await user.pageOf('Framed').evaluate(() => sessionStorage.noFrame = 'true');
  await user.reloadTab('Framed');

  await expect.poll(async () => (await client.send('Runtime.evaluate', documentTitle, lastSessionId(client, tabId))).result?.result.value).toBe('Framed');
  expect(targetEvents(client, tabId).at(-1)).toBe('Target.attachedToTarget');
  expect(await user.tab('Framed')).toEqual({ group: 'Playwright · worker', badge: '✓' });
});

testWithFrameInjector('debugger does not stay on a tab that Chrome refuses to debug, after the client disconnects', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44399' },
}, async ({ user, connectCDP }) => {
  const { client, tabId } = await connectCDPWithRefusedTab(connectCDP, user);

  client.close();
  await expect.poll(user.connectedClients).toEqual([]);

  // Chrome refuses the detach while the frame is in the page. The extension detaches when the tab changes.
  await user.navigateTab('Framed', 'Beta');
  await expect.poll(() => extensionDebugsTab(user, tabId)).toBe(false);
});

testWithFrameInjector('tab that the extension could not attach comes to the client on its next page', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44399' },
}, async ({ user, connect }) => {
  await user.openTab('Framed');
  // The frame of another extension is in the page, so the attach fails.
  const client = await connect('worker', { tabs: ['Framed'] });
  expect(await client.tabs()).not.toContain('Framed');

  await user.navigateTab('Framed', 'Beta');
  await client.expectControls('Beta');
  expect(await user.tab('Beta')).toEqual({ group: 'Playwright · worker', badge: '✓' });
});

testWithFrameInjector('tab that goes to its next page during an attach that fails comes to the client', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44399' },
}, async ({ user, connect }) => {
  await user.openTab('Framed');
  // Hold the answer of Chrome to the first attach of the tab until the test releases it. This attach fails.
  await user.chrome(async (chrome, tabOf) => {
    const g = globalThis as any;
    const tabId = (await tabOf('Framed')).id;
    const attach = chrome.debugger.attach.bind(chrome.debugger);
    chrome.debugger.attach = (target: any, version: string) => {
      if (target.tabId !== tabId || g.__heldAttach)
        return attach(target, version);
      g.__heldAttach = true;
      const error = attach(target, version).then(() => undefined, (error: Error) => error);
      return new Promise(resolve => g.__releaseAttach = resolve).then(() => error).then(error => {
        if (error)
          throw error;
      });
    };
  });
  const connected = connect('worker', { tabs: ['Framed'] });
  await expect.poll(() => user.chrome(async () => (globalThis as any).__heldAttach)).toBeTruthy();

  await user.navigateTab('Framed', 'Beta');
  await user.chrome(async () => (globalThis as any).__releaseAttach());

  const client = await connected;
  await client.expectControls('Beta');
});

testWithFrameInjector('client reports an error when the frame of another extension detaches the debugger', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43230' },
}, async ({ user, connectWithToken }) => {
  const client = await connectWithToken('worker');
  const detaches = await recordDebuggerDetach(user);

  const response = await client.mcp.callTool({ name: 'browser_navigate', arguments: { url: user.urlOf('Framed') } });
  expect(response).toHaveResponse({
    isError: true,
    error: expect.stringContaining('frame that extensions are not allowed to debug'),
  });
  expect(JSON.stringify(response)).not.toContain('TypeError');
  await expect.poll(detaches).toContainEqual(expect.objectContaining({ reason: 'target_closed' }));

  // The client works after the error. The tab can come back for a moment, until the frame is there and Chrome refuses its commands.
  await expect(async () => {
    await client.navigate('Alpha');
    expect(await client.snapshot()).toContain('Page Alpha');
  }).toPass();
});
