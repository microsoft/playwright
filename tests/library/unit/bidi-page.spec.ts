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

import { test as it, expect } from '@playwright/test';
import { server as coreServer } from '../../../packages/playwright-core/lib/coreBundle';

const UTILITY_WORLD_NAME = '__playwright_utility_world__';

type PendingUtilityWorldEval = {
  id: number;
  context: string;
  resolve: (realm: string) => void;
};

type PendingNavigate = {
  id: number;
  context: string;
  url: string;
  resolve: (navigation: string) => void;
};

type PendingUtilityScriptEval = {
  id: number;
  context: string;
  resolve: (realm?: string) => void;
};

type TitleCallRecord = {
  context: string;
  handle: string | undefined;
  handleRealm: string | undefined;
};

async function flushMicrotasks(turns = 20) {
  for (let i = 0; i < turns; i++)
    await Promise.resolve();
}

class ScriptedBidiTransport {
  onmessage?: (message: any) => void;
  onclose?: (reason?: string) => void;

  readonly userContext = 'user-context-1';
  holdUtilityScriptEvaluations = false;
  utilityScriptEvalCount = 0;
  readonly titleCalls: TitleCallRecord[] = [];

  private _closed = false;
  private _nextPageId = 0;
  private _nextHandleId = 0;
  private _titles = new Map<string, string>();
  private _activeMainRealms = new Map<string, string>();
  private _activeUtilityRealms = new Map<string, string>();
  private _handleToRealm = new Map<string, string>();
  private _utilityWorldQueue = new Map<string, PendingUtilityWorldEval[]>();
  private _utilityWorldWaiters = new Map<string, Array<(req: PendingUtilityWorldEval) => void>>();
  private _navigateQueue = new Map<string, PendingNavigate[]>();
  private _navigateWaiters = new Map<string, Array<(req: PendingNavigate) => void>>();
  private _pendingUtilityScriptEvals: PendingUtilityScriptEval[] = [];

  send(message: any) {
    if (this._closed)
      return;
    const { id, method, params } = message;
    switch (method) {
      case 'session.new':
        this.sendSuccess(id, {
          sessionId: 'session-1',
          capabilities: {
            browserName: 'firefox',
            browserVersion: '162.0',
            userAgent: 'Mozilla/5.0',
          },
        });
        return;
      case 'session.subscribe':
        this.sendSuccess(id, { subscription: 'sub-1' });
        return;
      case 'network.addIntercept':
        this.sendSuccess(id, { intercept: 'intercept-1' });
        return;
      case 'network.addDataCollector':
        this.sendSuccess(id, { collector: 'collector-1' });
        return;
      case 'browser.createUserContext':
        this.sendSuccess(id, { userContext: this.userContext });
        return;
      case 'browser.setDownloadBehavior':
      case 'browsingContext.setViewport':
      case 'emulation.setScreenOrientationOverride':
      case 'emulation.setScreenSettingsOverride':
      case 'emulation.setMediaFeaturesOverride':
      case 'browser.removeUserContext':
      case 'browser.close':
        this.sendSuccess(id, {});
        return;
      case 'browsingContext.locateNodes':
        this.sendSuccess(id, { nodes: [] });
        return;
      case 'browsingContext.create': {
        const contextId = `page-${++this._nextPageId}`;
        this.emitEvent('browsingContext.contextCreated', {
          context: contextId,
          parent: null,
          url: 'about:blank',
          children: null,
          userContext: params.userContext ?? this.userContext,
          originalOpener: null,
          clientWindow: 'window-1',
        });
        this.sendSuccess(id, { context: contextId });
        return;
      }
      case 'browsingContext.navigate': {
        const req: PendingNavigate = {
          id,
          context: params.context,
          url: params.url,
          resolve: (navigation: string) => {
            this.sendSuccess(id, { navigation, url: params.url });
          },
        };
        const waiters = this._navigateWaiters.get(params.context);
        if (waiters?.length)
          waiters.shift()!(req);
        else
          this._pushToMapQueue(this._navigateQueue, params.context, req);
        return;
      }
      case 'script.evaluate': {
        const context = params.target.context as string;
        const sandbox = params.target.sandbox as string | undefined;
        if (params.expression === '1 + 1' && sandbox === UTILITY_WORLD_NAME) {
          const req: PendingUtilityWorldEval = {
            id,
            context,
            resolve: (realm: string) => {
              this._activeUtilityRealms.set(context, realm);
              this.sendSuccess(id, {
                realm,
                type: 'success',
                result: { type: 'number', value: 2 },
              });
            },
          };
          const waiters = this._utilityWorldWaiters.get(context);
          if (waiters?.length)
            waiters.shift()!(req);
          else
            this._pushToMapQueue(this._utilityWorldQueue, context, req);
          return;
        }
        if (sandbox === UTILITY_WORLD_NAME && params.expression.includes('UtilityScript')) {
          this.utilityScriptEvalCount++;
          const complete = (realm?: string) => {
            const targetRealm = realm ?? this._activeUtilityRealms.get(context) ?? 'unknown-realm';
            const handle = `utility-handle-${++this._nextHandleId}`;
            this._handleToRealm.set(handle, targetRealm);
            this.sendSuccess(id, {
              realm: targetRealm,
              type: 'success',
              result: { type: 'object', handle },
            });
          };
          if (this.holdUtilityScriptEvaluations)
            this._pendingUtilityScriptEvals.push({ id, context, resolve: complete });
          else
            complete();
          return;
        }
        const mainRealm = this._activeMainRealms.get(context) ?? 'unknown-main-realm';
        const handle = `main-handle-${++this._nextHandleId}`;
        this._handleToRealm.set(handle, mainRealm);
        this.sendSuccess(id, {
          realm: mainRealm,
          type: 'success',
          result: { type: 'object', handle },
        });
        return;
      }
      case 'script.callFunction': {
        const context = params.target.context as string;
        const functionDeclaration = String(params.functionDeclaration ?? '');
        const args = (params.arguments ?? []) as Array<{ type?: string, value?: any, handle?: string }>;
        const handle = args[0]?.handle;
        if (functionDeclaration.includes('document.title')) {
          this.titleCalls.push({
            context,
            handle,
            handleRealm: handle ? this._handleToRealm.get(handle) : undefined,
          });
          this.sendSuccess(id, {
            realm: this._activeUtilityRealms.get(context) ?? 'unknown-realm',
            type: 'success',
            result: { type: 'string', value: this._titles.get(context) ?? '' },
          });
          return;
        }
        if (functionDeclaration.includes('injectedScript.extend')) {
          this.sendSuccess(id, {
            realm: this._activeMainRealms.get(context) ?? 'unknown-main-realm',
            type: 'success',
            result: { type: 'undefined' },
          });
          return;
        }
        throw new Error(`Unexpected script.callFunction: ${functionDeclaration}`);
      }
      default:
        throw new Error(`Unexpected BiDi command: ${method}`);
    }
  }

  close() {
    if (this._closed)
      return;
    this._closed = true;
    this.onclose?.();
  }

  async closeAndWait() {
    this.close();
  }

  setTitle(context: string, title: string) {
    this._titles.set(context, title);
  }

  emitEvent(method: string, params: any) {
    queueMicrotask(() => {
      if (!this._closed)
        this.onmessage?.({ type: 'event', method, params });
    });
  }

  sendSuccess(id: number, result: any) {
    queueMicrotask(() => {
      if (!this._closed)
        this.onmessage?.({ type: 'success', id, result });
    });
  }

  emitRealmCreated(context: string, realm: string, sandbox?: string) {
    if (!sandbox)
      this._activeMainRealms.set(context, realm);
    this.emitEvent('script.realmCreated', {
      realm,
      origin: 'null',
      context,
      type: 'window',
      ...(sandbox ? { sandbox } : {}),
      userContext: this.userContext,
    });
  }

  emitRealmDestroyed(realm: string) {
    this.emitEvent('script.realmDestroyed', { realm });
  }

  waitForUtilityWorldEval(context: string): Promise<PendingUtilityWorldEval> {
    const queued = this._utilityWorldQueue.get(context);
    if (queued?.length)
      return Promise.resolve(queued.shift()!);
    return new Promise(resolve => {
      this._pushToMapQueue(this._utilityWorldWaiters, context, resolve);
    });
  }

  waitForNavigate(context: string): Promise<PendingNavigate> {
    const queued = this._navigateQueue.get(context);
    if (queued?.length)
      return Promise.resolve(queued.shift()!);
    return new Promise(resolve => {
      this._pushToMapQueue(this._navigateWaiters, context, resolve);
    });
  }

  flushHeldUtilityScriptEvals(realm?: string) {
    const pending = this._pendingUtilityScriptEvals.splice(0);
    for (const item of pending)
      item.resolve(realm);
  }

  private _pushToMapQueue<T>(map: Map<string, T[]>, key: string, value: T) {
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(value);
  }
}

async function createBidiHarness(artifactsDir: string) {
  const playwright = coreServer.createPlaywright({ sdkLanguage: 'javascript' });
  const transport = new ScriptedBidiTransport();
  const browserProcess = {
    async close() {
      transport.close();
    },
    async kill() {
      transport.close();
    },
  };
  const browserOptions = {
    name: 'firefox',
    browserType: 'firefox',
    artifactsDir,
    downloadsPath: artifactsDir,
    tracesDir: artifactsDir,
    browserProcess,
    protocolLogger: () => {},
    browserLogsCollector: { recentLogs: () => [] },
    originalLaunchOptions: {},
  };
  const browser = await (playwright.firefox as any)._bidiFirefox.connectToTransport(transport, browserOptions);
  const context = await browser.newContext(coreServer.nullProgress, { noDefaultViewport: true });
  const page = await context.newPage(coreServer.nullProgress);
  const bidiPage = page.delegate;
  const mainFrame = page.mainFrame();
  const pageId = mainFrame._id as string;
  return {
    browser,
    context,
    page,
    bidiPage,
    mainFrame,
    pageId,
    transport,
    close: async () => {
      await browser.close(coreServer.nullProgress, {});
    },
  };
}

it('PA-058 should wait for new utility world after navigation when old realmDestroyed is delayed', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43644' },
}, async ({}, testInfo) => {
  const { mainFrame, pageId, transport, close } = await createBidiHarness(testInfo.outputPath('bidi'));
  try {
    // Establish initial about:blank main and utility contexts.
    transport.setTitle(pageId, '');
    transport.emitRealmCreated(pageId, 'realm-main-1');
    const initialUtilReq = await transport.waitForUtilityWorldEval(pageId);
    transport.emitRealmCreated(pageId, 'realm-util-1', UTILITY_WORLD_NAME);
    initialUtilReq.resolve('realm-util-1');
    await flushMicrotasks();
    expect(mainFrame.existingContext('main')).not.toBeNull();
    expect(mainFrame.existingContext('utility')).not.toBeNull();

    // Replay navigation where transient and new main realms arrive, navigation finishes,
    // and the new utility world + old realmDestroyed events arrive afterwards.
    const url = 'data:text/html,<title>persistent</title>';
    const gotoPromise = mainFrame.goto(coreServer.nullProgress, url);
    const navReq = await transport.waitForNavigate(pageId);
    expect(navReq.url).toBe(url);

    transport.emitEvent('browsingContext.navigationStarted', {
      context: pageId,
      navigation: 'nav-1',
      timestamp: 1,
      url,
      userContext: transport.userContext,
    });
    transport.emitRealmCreated(pageId, 'realm-main-transient');
    const transientUtilReq = await transport.waitForUtilityWorldEval(pageId);
    transport.emitRealmDestroyed('realm-main-transient');

    transport.emitRealmCreated(pageId, 'realm-main-2');
    const main2UtilReq = await transport.waitForUtilityWorldEval(pageId);
    transport.setTitle(pageId, 'persistent');

    transport.emitEvent('browsingContext.navigationCommitted', {
      context: pageId,
      navigation: 'nav-1',
      timestamp: 2,
      url,
      userContext: transport.userContext,
    });
    navReq.resolve('nav-1');
    transport.emitEvent('browsingContext.domContentLoaded', {
      context: pageId,
      navigation: 'nav-1',
      timestamp: 3,
      url,
      userContext: transport.userContext,
    });
    transport.emitEvent('browsingContext.load', {
      context: pageId,
      navigation: 'nav-1',
      timestamp: 4,
      url,
      userContext: transport.userContext,
    });
    await gotoPromise;

    // Immediately request title while the new utility world creation is still in flight
    // and realmDestroyed for the previous document has not arrived yet.
    transport.holdUtilityScriptEvaluations = true;
    const titlePromise = mainFrame.title(coreServer.nullProgress);
    await flushMicrotasks();

    transport.emitRealmCreated(pageId, 'realm-util-2', UTILITY_WORLD_NAME);
    transientUtilReq.resolve('realm-util-2');
    main2UtilReq.resolve('realm-util-2');
    transport.emitRealmDestroyed('realm-main-1');
    transport.emitRealmDestroyed('realm-util-1');
    await flushMicrotasks();

    transport.holdUtilityScriptEvaluations = false;
    transport.flushHeldUtilityScriptEvals('realm-util-2');

    expect(await titlePromise).toBe('persistent');
    expect(transport.utilityScriptEvalCount).toBe(1);
    expect(transport.titleCalls).toHaveLength(1);
    expect(transport.titleCalls[0].handleRealm).toBe('realm-util-2');
  } finally {
    await close();
  }
});

it('PA-059 should ignore late utility world responses and delayed realmDestroyed for superseded realms', async ({}, testInfo) => {
  const { bidiPage, mainFrame, pageId, transport, close } = await createBidiHarness(testInfo.outputPath('bidi'));
  try {
    transport.emitRealmCreated(pageId, 'realm-main-1');
    const utilReq1 = await transport.waitForUtilityWorldEval(pageId);
    transport.emitRealmCreated(pageId, 'realm-util-1', UTILITY_WORLD_NAME);
    utilReq1.resolve('realm-util-1');
    await flushMicrotasks();

    // Two consecutive main realms arrive before any realmDestroyed events.
    transport.emitRealmCreated(pageId, 'realm-main-2');
    const utilReq2 = await transport.waitForUtilityWorldEval(pageId);
    transport.emitRealmCreated(pageId, 'realm-main-3');
    const utilReq3 = await transport.waitForUtilityWorldEval(pageId);
    await flushMicrotasks();

    const main3Context = mainFrame.existingContext('main');
    expect(main3Context).not.toBeNull();
    expect(mainFrame.existingContext('utility')).toBeNull();
    expect(bidiPage._contextIdToContext.has('realm-main-1')).toBe(false);
    expect(bidiPage._contextIdToContext.has('realm-util-1')).toBe(false);
    expect(bidiPage._contextIdToContext.has('realm-main-2')).toBe(false);

    // The newer utility world resolves first, then the superseded one resolves late.
    transport.emitRealmCreated(pageId, 'realm-util-3', UTILITY_WORLD_NAME);
    utilReq3.resolve('realm-util-3');
    await flushMicrotasks();

    const util3Context = mainFrame.existingContext('utility');
    expect(util3Context).not.toBeNull();
    expect(bidiPage._contextIdToContext.get('realm-util-3')).toBe(util3Context);

    utilReq2.resolve('realm-util-2');
    await flushMicrotasks();

    expect(mainFrame.existingContext('utility')).toBe(util3Context);
    expect(bidiPage._contextIdToContext.has('realm-util-2')).toBe(false);

    // Delayed realmDestroyed events for superseded realms must not affect active contexts.
    transport.emitRealmDestroyed('realm-main-1');
    transport.emitRealmDestroyed('realm-util-1');
    transport.emitRealmDestroyed('realm-main-2');
    transport.emitRealmDestroyed('realm-util-2');
    await flushMicrotasks();

    expect(mainFrame.existingContext('main')).toBe(main3Context);
    expect(mainFrame.existingContext('utility')).toBe(util3Context);
    transport.setTitle(pageId, 'latest');
    expect(await mainFrame.title(coreServer.nullProgress)).toBe('latest');
  } finally {
    await close();
  }
});

it('PA-060 should clear utility context when active main realm is destroyed first', async ({}, testInfo) => {
  const { mainFrame, pageId, transport, close } = await createBidiHarness(testInfo.outputPath('bidi'));
  try {
    transport.emitRealmCreated(pageId, 'realm-main-1');
    const utilReq1 = await transport.waitForUtilityWorldEval(pageId);
    transport.emitRealmCreated(pageId, 'realm-util-1', UTILITY_WORLD_NAME);
    utilReq1.resolve('realm-util-1');
    await flushMicrotasks();
    expect(mainFrame.existingContext('utility')).not.toBeNull();

    // Main realm is destroyed before the utility sandbox realmDestroyed or next realmCreated.
    transport.emitRealmDestroyed('realm-main-1');
    await flushMicrotasks();
    expect(mainFrame.existingContext('main')).toBeNull();
    expect(mainFrame.existingContext('utility')).toBeNull();

    const titlePromise = mainFrame.title(coreServer.nullProgress);
    await flushMicrotasks();
    expect(transport.utilityScriptEvalCount).toBe(0);

    transport.emitRealmDestroyed('realm-util-1');
    transport.setTitle(pageId, 'after-reload');
    transport.emitRealmCreated(pageId, 'realm-main-2');
    const utilReq2 = await transport.waitForUtilityWorldEval(pageId);
    transport.emitRealmCreated(pageId, 'realm-util-2', UTILITY_WORLD_NAME);
    utilReq2.resolve('realm-util-2');

    expect(await titlePromise).toBe('after-reload');
    expect(transport.utilityScriptEvalCount).toBe(1);
    expect(transport.titleCalls[0].handleRealm).toBe('realm-util-2');
  } finally {
    await close();
  }
});

it('PA-061 should not leak utility context when frame detaches while utility world creation is in flight', async ({}, testInfo) => {
  const { bidiPage, page, pageId, transport, close } = await createBidiHarness(testInfo.outputPath('bidi'));
  try {
    transport.emitRealmCreated(pageId, 'realm-main-1');
    const mainUtilReq = await transport.waitForUtilityWorldEval(pageId);
    transport.emitRealmCreated(pageId, 'realm-util-1', UTILITY_WORLD_NAME);
    mainUtilReq.resolve('realm-util-1');
    await flushMicrotasks();

    transport.emitEvent('browsingContext.contextCreated', {
      context: 'child-1',
      parent: pageId,
      url: 'about:blank',
      children: null,
      userContext: transport.userContext,
      originalOpener: null,
      clientWindow: 'window-1',
    });
    await flushMicrotasks();
    const childFrame = page.frames().find((frame: any) => frame._id === 'child-1');
    expect(childFrame).toBeDefined();

    transport.emitRealmCreated('child-1', 'child-main-1');
    const childUtilReq = await transport.waitForUtilityWorldEval('child-1');
    await flushMicrotasks();
    expect(bidiPage._contextIdToContext.has('child-main-1')).toBe(true);

    // Detach the child frame before its utility world evaluation returns.
    transport.emitEvent('browsingContext.contextDestroyed', {
      context: 'child-1',
      parent: pageId,
      url: 'about:blank',
      children: [],
      userContext: transport.userContext,
      originalOpener: null,
      clientWindow: 'window-1',
    });
    await flushMicrotasks();
    expect(page.frames()).not.toContain(childFrame);
    expect(bidiPage._contextIdToContext.has('child-main-1')).toBe(false);

    childUtilReq.resolve('child-util-1');
    await flushMicrotasks();

    expect(bidiPage._contextIdToContext.has('child-util-1')).toBe(false);
    expect(bidiPage._contextIdToContext.has('realm-main-1')).toBe(true);
    expect(bidiPage._contextIdToContext.has('realm-util-1')).toBe(true);
  } finally {
    await close();
  }
});

it('PA-062 should keep main frame utility context intact when a child iframe navigates', async ({}, testInfo) => {
  const { bidiPage, mainFrame, page, pageId, transport, close } = await createBidiHarness(testInfo.outputPath('bidi'));
  try {
    transport.setTitle(pageId, 'main-title');
    transport.emitRealmCreated(pageId, 'realm-main-1');
    const mainUtilReq = await transport.waitForUtilityWorldEval(pageId);
    transport.emitRealmCreated(pageId, 'realm-util-1', UTILITY_WORLD_NAME);
    mainUtilReq.resolve('realm-util-1');
    await flushMicrotasks();

    transport.emitEvent('browsingContext.contextCreated', {
      context: 'child-1',
      parent: pageId,
      url: 'about:blank',
      children: null,
      userContext: transport.userContext,
      originalOpener: null,
      clientWindow: 'window-1',
    });
    await flushMicrotasks();
    const childFrame = page.frames().find((frame: any) => frame._id === 'child-1');
    expect(childFrame).toBeDefined();

    transport.emitRealmCreated('child-1', 'child-main-1');
    const childUtilReq1 = await transport.waitForUtilityWorldEval('child-1');
    transport.emitRealmCreated('child-1', 'child-util-1', UTILITY_WORLD_NAME);
    childUtilReq1.resolve('child-util-1');
    await flushMicrotasks();

    const mainContextBefore = mainFrame.existingContext('main');
    const mainUtilityBefore = mainFrame.existingContext('utility');
    expect(mainUtilityBefore).not.toBeNull();
    expect(childFrame.existingContext('utility')).not.toBeNull();

    // Child iframe navigates to a new main realm while its utility world creation stays pending.
    transport.emitRealmCreated('child-1', 'child-main-2');
    const childUtilReq2 = await transport.waitForUtilityWorldEval('child-1');
    await flushMicrotasks();

    expect(childFrame.existingContext('utility')).toBeNull();
    expect(mainFrame.existingContext('main')).toBe(mainContextBefore);
    expect(mainFrame.existingContext('utility')).toBe(mainUtilityBefore);
    expect(bidiPage._contextIdToContext.has('realm-util-1')).toBe(true);

    // Main frame continues evaluating cleanly while child utility world is still pending.
    expect(await mainFrame.title(coreServer.nullProgress)).toBe('main-title');

    transport.setTitle('child-1', 'child-title');
    transport.emitRealmCreated('child-1', 'child-util-2', UTILITY_WORLD_NAME);
    childUtilReq2.resolve('child-util-2');
    expect(await childFrame.title(coreServer.nullProgress)).toBe('child-title');
  } finally {
    await close();
  }
});
