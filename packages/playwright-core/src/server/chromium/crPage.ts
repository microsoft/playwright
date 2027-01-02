/**
 * Copyright 2017 Google Inc. All rights reserved.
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

import { assert } from '@isomorphic/assert';
import { rewriteErrorMessage } from '@utils/stackTrace';
import { eventsHelper } from '@utils/eventsHelper';
import { debugLogger } from '@utils/debugLogger';
import * as dialog from '../dialog';
import * as dom from '../dom';
import * as frames from '../frames';
import { helper } from '../helper';
import * as network from '../network';
import { Page, PageBinding, Worker } from '../page';
import { CRBrowserContext } from './crBrowser';
import { CRCoverage } from './crCoverage';
import { DragManager } from './crDragDrop';
import { createHandle, CRExecutionContext } from './crExecutionContext';
import { RawKeyboardImpl, RawMouseImpl, RawTouchscreenImpl } from './crInput';
import { CRNetworkManager } from './crNetworkManager';
import { CRPDF } from './crPdf';
import { CRVideoRecorder } from './crVideoRecorder';
import { exceptionToError, releaseObject, stackTraceToLocation } from './crProtocolHelper';
import { platformToFontFamilies } from './defaultFontFamilies';
import { TargetClosedError } from '../errors';
import { isSessionClosedError } from '../protocolError';
import { startAutomaticVideoRecording } from '../videoRecorder';
import { nullProgress } from '../progress';

import type { CRSession } from './crConnection';
import type { Protocol } from './protocol';
import type { RegisteredListener } from '@utils/eventsHelper';
import type { InitScript, PageDelegate } from '../page';
import type { Progress } from '../progress';
import type * as types from '../types';
import type * as channels from '../channels';


export type WindowBounds = { top?: number, left?: number, width?: number, height?: number };

// Browsers disallow these WebUI hosts in off-the-record profiles and redirect them to the original
// profile, which crashes when the profile was created over CDP. Edge allows most of them in InPrivate.
// See https://github.com/microsoft/playwright/issues/41935.
const kCrashingWebUIHosts = {
  chromium: new Set(['apps', 'extensions', 'help', 'history', 'password-manager', 'settings']),
  edge: new Set(['history']),
};

// Chromium canonicalizes WebUI urls as standard ones, so "VIEW-SOURCE:Chrome:Settings" ends up
// being "chrome://settings/".
function webUIHost(url: string): string {
  const match = /^(?:view-source:)?(?:chrome|edge):\/*([^/?#]+)/i.exec(url);
  const authority = match ? `http://${match[1]}` : '';
  return URL.canParse(authority) ? new URL(authority).hostname : '';
}

export class CRPage implements PageDelegate {
  readonly utilityWorldName: string;
  readonly _mainFrameSession: FrameSession;
  readonly _sessions = new Map<Protocol.Target.TargetID, FrameSession>();
  _webMCPEventsPromise: Promise<void> | undefined;
  readonly _videoRecorders = new Set<CRVideoRecorder>();
  readonly _page: Page;
  readonly rawMouse: RawMouseImpl;
  readonly rawKeyboard: RawKeyboardImpl;
  readonly rawTouchscreen: RawTouchscreenImpl;
  readonly _targetId: string;
  readonly _opener: CRPage | null;
  readonly _networkManager: CRNetworkManager;
  private readonly _pdf: CRPDF;
  private readonly _coverage: CRCoverage;
  readonly _browserContext: CRBrowserContext;

  // Holds window features for the next popup being opened via window.open,
  // until the popup target arrives. This could be racy if two oopifs
  // simultaneously call window.open with window features: the order
  // of their Page.windowOpen events is not guaranteed to match the order
  // of new popup targets.
  readonly _nextWindowOpenPopupFeatures: string[][] = [];

  static mainFrameSession(page: Page): FrameSession {
    const crPage = page.delegate as CRPage;
    return crPage._mainFrameSession;
  }

  constructor(client: CRSession, targetId: string, browserContext: CRBrowserContext, opener: CRPage | null, bits: { hasUIWindow: boolean }) {
    this._targetId = targetId;
    this._opener = opener;
    const dragManager = new DragManager(this);
    this.rawKeyboard = new RawKeyboardImpl(client, browserContext._browser._platform() === 'mac', dragManager);
    this.rawMouse = new RawMouseImpl(this, client, dragManager);
    this.rawTouchscreen = new RawTouchscreenImpl(client);
    this._pdf = new CRPDF(client);
    this._coverage = new CRCoverage(client);
    this._browserContext = browserContext;
    this._page = new Page(this, browserContext);
    // Create a unique utility world for this Playwright instance, just in case there
    // are multiple instances of Playwright connected to the same browser page.
    this.utilityWorldName = `__playwright_utility_world_${this._page.guid}`;
    this._networkManager = new CRNetworkManager(this._page, null);
    // Sync any browser context state to the network manager. This does not talk over CDP because
    // we have not connected any sessions to the network manager yet.
    void this.updateOffline();
    void this.updateExtraHTTPHeaders();
    void this.updateHttpCredentials();
    void this.updateRequestInterception();
    this._mainFrameSession = new FrameSession(this, client, targetId, null, undefined);
    this._sessions.set(targetId, this._mainFrameSession);
    if (opener && !browserContext._options.noDefaultViewport) {
      const features = opener._nextWindowOpenPopupFeatures.shift() || [];
      const viewportSize = helper.getViewportSizeFromWindowFeatures(features);
      if (viewportSize)
        this._page.setEmulatedSizeFromWindowOpen({ viewport: viewportSize, screen: viewportSize });
    }

    this._mainFrameSession._initialize(bits.hasUIWindow).then(
        () => this._page.reportAsNew(this._opener?._page, undefined),
        error => {
          debugLogger.log('error', `Failed to initialize page ${targetId}: ${error?.stack || error}`);
          return this._page.reportAsNew(this._opener?._page, error);
        });
  }

  private async _forAllFrameSessions(cb: (frame: FrameSession) => Promise<any>) {
    const frameSessions = Array.from(this._sessions.values());
    await Promise.all(frameSessions.map(frameSession => {
      if (frameSession._isMainFrame())
        return cb(frameSession);
      return cb(frameSession).catch(e => {
        // Broadcasting a message to the closed iframe should be a noop.
        if (isSessionClosedError(e))
          return;
        throw e;
      });
    }));
  }

  _isLocalRoot(frameId: string): boolean {
    return !!this.localRootSession(frameId);
  }

  localRootSession(frameId: string): FrameSession | undefined {
    for (const session of this._sessions.values()) {
      if (session._localRootFrame?._id === frameId)
        return session;
    }
    return undefined;
  }

  // The session that owns the frame is the session of the closest local root.
  _ownerSession(frame: frames.Frame): FrameSession | undefined {
    for (let ancestor: frames.Frame | null = frame; ancestor; ancestor = ancestor.parentFrame()) {
      const session = this.localRootSession(ancestor._id);
      if (session)
        return session;
    }
    return undefined;
  }

  _sessionForFrame(frame: frames.Frame): FrameSession {
    const session = this._ownerSession(frame);
    if (!session)
      throw new Error(`Frame has been detached.`);
    return session;
  }

  private _sessionForHandle(handle: dom.ElementHandle): FrameSession {
    const frame = handle._context.frame;
    return this._sessionForFrame(frame);
  }

  willBeginDownload() {
    this._mainFrameSession._willBeginDownload();
  }

  didClose() {
    void this.stopMp4Recordings();
    for (const session of this._sessions.values())
      session.dispose();
    this._page._didClose();
  }

  async navigateFrame(frame: frames.Frame, url: string, referrer: string | undefined): Promise<frames.GotoResult> {
    this._assertNavigationDoesNotCrashBrowser(url);
    return this._sessionForFrame(frame)._navigate(frame, url, referrer);
  }

  private _assertNavigationDoesNotCrashBrowser(url: string) {
    if (this._browserContext.isPersistentContext())
      return;
    const isEdge = this._browserContext._browser.userAgent().includes('Edg/');
    if ((isEdge ? kCrashingWebUIHosts.edge : kCrashingWebUIHosts.chromium).has(webUIHost(url)))
      throw new Error(`Cannot navigate to "${url}": this page is not available in an isolated browser context, and opening it crashes the browser. Use browserType.launchPersistentContext() instead.`);
  }

  async updateExtraHTTPHeaders(): Promise<void> {
    const headers = network.mergeHeaders([
      this._browserContext._options.extraHTTPHeaders,
      this._page.extraHTTPHeaders()
    ]);
    await this._networkManager.setExtraHTTPHeaders(headers);
  }

  async updateGeolocation(): Promise<void> {
    await this._mainFrameSession._updateGeolocation(false);
  }

  async updateOffline(): Promise<void> {
    await this._networkManager.setOffline(!!this._browserContext._options.offline);
  }

  async updateHttpCredentials(): Promise<void> {
    await this._networkManager.authenticate(this._browserContext._options.httpCredentials, this._browserContext.proxyCredentials());
  }

  async updateEmulatedViewportSize(preserveWindowBoundaries?: boolean): Promise<void> {
    await this._mainFrameSession._updateViewport(preserveWindowBoundaries);
  }

  async bringToFront(): Promise<void> {
    await this._mainFrameSession._client.send('Page.bringToFront');
  }

  async updateEmulateMedia(): Promise<void> {
    await this._forAllFrameSessions(frame => frame._updateEmulateMedia());
  }

  async updateUserAgent(): Promise<void> {
    await this._forAllFrameSessions(frame => frame._updateUserAgent());
  }

  async updateRequestInterception(): Promise<void> {
    await this._networkManager.setRequestInterception(this._page.needsRequestInterception());
  }

  async updateFileChooserInterception() {
    await this._forAllFrameSessions(frame => frame._updateFileChooserInterception(false));
  }

  async enableWebMCPEvents() {
    this._webMCPEventsPromise ??= this._forAllFrameSessions(frame => frame._enableWebMCPEvents());
    await this._webMCPEventsPromise;
  }

  async reload(): Promise<void> {
    await this._mainFrameSession._client.send('Page.reload');
  }

  private async _go(delta: number): Promise<boolean> {
    const history = await this._mainFrameSession._client.send('Page.getNavigationHistory');
    const entry = history.entries[history.currentIndex + delta];
    if (!entry)
      return false;
    await this._mainFrameSession._client.send('Page.navigateToHistoryEntry', { entryId: entry.id });
    return true;
  }

  goBack(): Promise<boolean> {
    return this._go(-1);
  }

  goForward(): Promise<boolean> {
    return this._go(+1);
  }

  async requestGC(): Promise<void> {
    await this._mainFrameSession._client.send('HeapProfiler.collectGarbage');
  }

  async crashForTests(): Promise<void> {
    await this._mainFrameSession._client.send('Page.crash');
  }

  async addInitScript(initScript: InitScript, world: types.World = 'main'): Promise<void> {
    await this._forAllFrameSessions(frame => frame._evaluateOnNewDocument(initScript, world));
  }

  async exposePlaywrightBinding() {
    await this._forAllFrameSessions(frame => frame.exposePlaywrightBinding());
  }

  async removeInitScripts(initScripts: InitScript[]): Promise<void> {
    await this._forAllFrameSessions(frame => frame._removeEvaluatesOnNewDocument(initScripts));
  }

  async closePage(runBeforeUnload: boolean): Promise<void> {
    if (runBeforeUnload)
      await this._mainFrameSession._client.send('Page.close');
    else
      await this._browserContext._browser._closePage(this);
  }

  async setBackgroundColor(color?: { r: number; g: number; b: number; a: number; }): Promise<void> {
    await this._mainFrameSession._client.send('Emulation.setDefaultBackgroundColorOverride', { color });
  }

  async takeScreenshot(progress: Progress, format: 'png' | 'jpeg' | 'webp', documentRect: types.Rect | undefined, viewportRect: types.Rect | undefined, quality: number | undefined, fitsViewport: boolean, scale: 'css' | 'device'): Promise<Buffer> {
    const { visualViewport, contentSize, cssContentSize } = await progress.race(this._mainFrameSession._client.send('Page.getLayoutMetrics'));
    if (!documentRect) {
      // Round the size in image pixels, before the page scale adds a fraction to it.
      // Chromium rounds the image size after it applies the scale.
      const size = helper.enclosingIntSize(viewportRect!);
      documentRect = {
        x: visualViewport.pageX + viewportRect!.x / visualViewport.scale,
        y: visualViewport.pageY + viewportRect!.y / visualViewport.scale,
        width: size.width / visualViewport.scale,
        height: size.height / visualViewport.scale,
      };
      // Chromium before 156 drops the fraction of the clip size, so round it here.
      if (this._browserContext._browser.majorVersion() < 156)
        Object.assign(documentRect, helper.enclosingIntSize(documentRect));
    }
    // When taking screenshots with documentRect (based on the page content, not viewport),
    // ignore current page scale.
    const clip = { ...documentRect, scale: viewportRect ? visualViewport.scale : 1 };
    if (scale === 'css') {
      // deviceScaleFactor override does not affect layout metrics, so if it is set,
      // we use its value rather than computed one.
      const deviceScaleFactor =  this._mainFrameSession._metricsOverride?.deviceScaleFactor || contentSize.width / cssContentSize.width || 1;
      clip.scale /= deviceScaleFactor;
    }
    const result = await progress.race(this._mainFrameSession._client.send('Page.captureScreenshot', { format, quality, clip, captureBeyondViewport: !fitsViewport }));
    if (!fitsViewport && this._browserContext._options.hasTouch) {
      // Capturing beyond viewport resets touch emulation in Chromium, so we re-apply it.
      // See https://issues.chromium.org/issues/558509412 and https://github.com/microsoft/playwright/issues/42607.
      await progress.race(this._mainFrameSession._client.send('Emulation.setTouchEmulationEnabled', { enabled: true }));
    }
    return Buffer.from(result.data, 'base64');
  }

  async getContentFrame(handle: dom.ElementHandle): Promise<frames.Frame | null> {
    return this._sessionForHandle(handle)._getContentFrame(handle);
  }

  async getOwnerFrame(handle: dom.ElementHandle): Promise<string | null> {
    return this._sessionForHandle(handle)._getOwnerFrame(handle);
  }

  async getBoundingBox(handle: dom.ElementHandle): Promise<types.Rect | null> {
    return this._sessionForHandle(handle)._getBoundingBox(handle);
  }

  async scrollRectIntoViewIfNeeded(handle: dom.ElementHandle, rect?: types.Rect): Promise<'error:notvisible' | 'error:notconnected' | 'done'> {
    return this._sessionForHandle(handle)._scrollRectIntoViewIfNeeded(handle, rect);
  }

  startScreencast(options: { width: number; height: number; quality: number; fps?: number }) {
    this._mainFrameSession._client.send('Page.startScreencast', {
      format: 'jpeg',
      quality: options.quality,
      maxWidth: options.width,
      maxHeight: options.height,
      maxFramesInFlight: (options.fps ?? 0) > 30 ? 10 : 5,
    }).catch(() => {});
  }

  stopScreencast() {
    this._mainFrameSession._client._sendMayFail('Page.stopScreencast').catch(() => {});
  }

  startMp4Recording(options: { size?: types.Size, fps?: number }) {
    return new CRVideoRecorder(this, options);
  }

  async stopMp4Recordings() {
    await Promise.all([...this._videoRecorders].map(recorder => recorder.stop()));
  }

  rafCountForStablePosition(): number {
    return 1;
  }

  async getContentQuads(handle: dom.ElementHandle): Promise<types.Quad[] | null> {
    return this._sessionForHandle(handle)._getContentQuads(handle);
  }

  async setInputFilePaths(progress: Progress, handle: dom.ElementHandle<HTMLInputElement>, files: string[]): Promise<void> {
    const frame = await handle.ownerFrame(progress);
    if (!frame)
      throw new Error('Cannot set input files to detached input element');
    const parentSession = this._sessionForFrame(frame);
    await progress.race(parentSession._client.send('DOM.setFileInputFiles', {
      objectId: handle._objectId,
      files
    }));
  }

  async adoptElementHandle<T extends Node>(handle: dom.ElementHandle<T>, to: dom.FrameExecutionContext): Promise<dom.ElementHandle<T>> {
    return this._sessionForHandle(handle)._adoptElementHandle<T>(handle, to);
  }

  async inputActionEpilogue(): Promise<void> {
    await this._mainFrameSession._client.send('Page.enable').catch(e => {});
  }

  async resetForReuse(progress: Progress): Promise<void> {
    // See https://github.com/microsoft/playwright/issues/22432.
    await this.rawMouse.move(progress, -1, -1, 'none', new Set(), new Set(), true);
  }

  async pdf(options: channels.PagePdfParams): Promise<Buffer> {
    return this._pdf.generate(options);
  }

  coverage(): CRCoverage {
    return this._coverage;
  }

  async getFrameElement(frame: frames.Frame): Promise<dom.ElementHandle> {
    let parent = frame.parentFrame();
    if (!parent)
      throw new Error('Frame has been detached.');
    const parentSession = this._sessionForFrame(parent);
    const { backendNodeId } = await parentSession._client.send('DOM.getFrameOwner', { frameId: frame._id }).catch(e => {
      if (e instanceof Error && e.message.includes('Frame with the given id was not found.'))
        rewriteErrorMessage(e, 'Frame has been detached.');
      throw e;
    });
    parent = frame.parentFrame();
    if (!parent)
      throw new Error('Frame has been detached.');
    return parentSession._adoptBackendNodeId(backendNodeId, await parent.mainContext());
  }

  shouldToggleStyleSheetToSyncAnimations(): boolean {
    return false;
  }

  async setDockTile(image: Buffer): Promise<void> {
    await this._mainFrameSession._client.send('Browser.setDockTile', { image: image.toString('base64') });
  }
}

class FrameSession {
  readonly _client: CRSession;
  readonly _crPage: CRPage;
  readonly _page: Page;
  private readonly _parentSession: FrameSession | null;
  private readonly _childSessions = new Set<FrameSession>();
  private readonly _contextIdToContext = new Map<number, dom.FrameExecutionContext>();
  private _eventListeners: RegisteredListener[] = [];
  readonly _targetId: string;
  private _firstNonInitialNavigationCommittedPromise: Promise<void>;
  private _firstNonInitialNavigationCommittedFulfill = () => {};
  private _firstNonInitialNavigationCommittedReject = (e: Error) => {};
  private _windowId: number | undefined;
  // The frame at the root of this session's process. The session owns this frame and
  // its local subtree: only the owner updates these frames, and frame events from
  // any other session are stale.
  //
  // An oopif session does not own a frame in two cases:
  // - before its frame tree arrives;
  // - after its frame went back to the parent's process (remote -> local transition).
  //
  // Target events come from the browser process, and frame events come from the
  // renderer processes, so there is no order between them. Each handler must look
  // at the current owner of the frame, and must not assume which event came first.
  //
  // Chromium used to hold the invariant "local root frame id equals the target id".
  // However, with multiple frame trees per tab introduced in ~2024, a frame tree
  // can be replaced by another one (for example, a prerendered page swapping in).
  // In this case, the target id stays the same, while all the frame ids,
  // including the main frame id, can change, and break the invariant.
  // Therefore, we never compare the frame id with the target id, and instead hold
  // the reference to a local root frame.
  _localRootFrame: frames.Frame | undefined;
  private readonly _parentFrameId: string | undefined;
  _metricsOverride: Protocol.Emulation.setDeviceMetricsOverrideParameters | undefined;
  private _workerSessions = new Map<string, CRSession>();
  private _initScriptIds = new Map<InitScript, string>();
  private _bufferedAttachedToTargetEvents: Protocol.Target.attachedToTargetPayload[] | undefined;

  constructor(crPage: CRPage, client: CRSession, targetId: string, parentSession: FrameSession | null, oopifParentFrameId: string | undefined) {
    this._client = client;
    this._crPage = crPage;
    this._page = crPage._page;
    this._targetId = targetId;
    this._parentSession = parentSession;
    this._parentFrameId = oopifParentFrameId;
    if (parentSession)
      parentSession._childSessions.add(this);
    this._firstNonInitialNavigationCommittedPromise = new Promise((f, r) => {
      this._firstNonInitialNavigationCommittedFulfill = f;
      this._firstNonInitialNavigationCommittedReject = r;
    });
    // The Promise is not always awaited (e.g. FrameSession._initialize can throw)
    // so we catch errors here to prevent unhandled promise rejection.
    this._firstNonInitialNavigationCommittedPromise.catch(() => {});
  }

  _isMainFrame(): boolean {
    return this._targetId === this._crPage._targetId;
  }

  private _localRoot(): frames.Frame | null {
    const frame = this._localRootFrame;
    // Our frame/subtree may be gone already.
    if (!frame || this._page.frameManager.frame(frame._id) !== frame)
      return null;
    return frame;
  }

  private _addRendererListeners() {
    this._eventListeners.push(...[
      eventsHelper.addEventListener(this._client, 'Log.entryAdded', event => this._onLogEntryAdded(event)),
      eventsHelper.addEventListener(this._client, 'Page.fileChooserOpened', event => this._onFileChooserOpened(event)),
      eventsHelper.addEventListener(this._client, 'Page.frameAttached', event => this._onFrameAttached(event.frameId, event.parentFrameId)),
      eventsHelper.addEventListener(this._client, 'Page.frameDetached', event => this._onFrameDetached(event.frameId, event.reason)),
      eventsHelper.addEventListener(this._client, 'Page.frameNavigated', event => this._onFrameNavigated(event.frame, false)),
      eventsHelper.addEventListener(this._client, 'Page.frameRequestedNavigation', event => this._onFrameRequestedNavigation(event)),
      eventsHelper.addEventListener(this._client, 'Page.javascriptDialogOpening', event => this._onDialog(event)),
      eventsHelper.addEventListener(this._client, 'Page.javascriptDialogClosed', () => this._onDialogClosed()),
      eventsHelper.addEventListener(this._client, 'Page.navigatedWithinDocument', event => this._onFrameNavigatedWithinDocument(event.frameId, event.url)),
      eventsHelper.addEventListener(this._client, 'Runtime.bindingCalled', event => this._onBindingCalled(event)),
      eventsHelper.addEventListener(this._client, 'Runtime.consoleAPICalled', event => this._onConsoleAPI(event)),
      eventsHelper.addEventListener(this._client, 'Runtime.exceptionThrown', exception => this._handleException(exception.exceptionDetails)),
      eventsHelper.addEventListener(this._client, 'Runtime.executionContextCreated', event => this._onExecutionContextCreated(event.context)),
      eventsHelper.addEventListener(this._client, 'Runtime.executionContextDestroyed', event => this._onExecutionContextDestroyed(event.executionContextId)),
      eventsHelper.addEventListener(this._client, 'Runtime.executionContextsCleared', event => this._onExecutionContextsCleared()),
      eventsHelper.addEventListener(this._client, 'WebMCP.toolsAdded', event => this._onWebMCPToolsUpdated(event)),
      eventsHelper.addEventListener(this._client, 'WebMCP.toolsRemoved', event => this._onWebMCPToolsUpdated(event)),
    ]);
  }

  private _addBrowserListeners() {
    this._eventListeners.push(...[
      eventsHelper.addEventListener(this._client, 'Target.attachedToTarget', event => this._onAttachedToTarget(this._client, event)),
      eventsHelper.addEventListener(this._client, 'Target.detachedFromTarget', event => this._onDetachedFromTarget(this._client, event)),
      eventsHelper.addEventListener(this._client, 'Inspector.targetCrashed', event => this._onTargetCrashed()),
      eventsHelper.addEventListener(this._client, 'Page.screencastFrame', event => this._onScreencastFrame(event)),
      eventsHelper.addEventListener(this._client, 'Page.windowOpen', event => this._onWindowOpen(event)),
    ]);
  }

  async _initialize(hasUIWindow: boolean) {
    const browserOptions = this._crPage._browserContext._browser.options;
    if (!this._page.isStorageStatePage && hasUIWindow &&
      !this._crPage._browserContext._browser.isClank() &&
      !this._crPage._browserContext._options.noDefaultViewport) {
      try {
        const { windowId } = await this._client.send('Browser.getWindowForTarget');
        this._windowId = windowId;
      } catch {
        // Some pages in Edge, like internal UIs, are mis-classified as "page", but do
        // not actually have a browser window. That's fine, we won't resize them.
      }
    }

    if (this._isMainFrame() && hasUIWindow && !this._page.isStorageStatePage)
      startAutomaticVideoRecording(this._crPage._page);

    let lifecycleEventsEnabled: Promise<any>;
    this._addBrowserListeners();

    // Buffer attachedToTarget events until we receive the frame tree.
    // This way we'll know where to insert oopif targets in the frame hierarchy.
    // Note that we cannot send Target.setAutoAttach after Runtime.runIfWaitingForDebugger,
    // so we have to buffer events instead.
    this._bufferedAttachedToTargetEvents = [];

    const promises: Promise<any>[] = [
      this._client.send('Page.enable'),
      this._client.send('Page.getFrameTree').then(({ frameTree }) => {
        const localFrames: frames.Frame[] = [];
        this._handleLocalRootFrameTree(frameTree, localFrames);
        this._addRendererListeners();

        // Now that we have the frame tree, it is possible to insert oopif targets at the right place.
        const attachedToTargetEvents = this._bufferedAttachedToTargetEvents || [];
        this._bufferedAttachedToTargetEvents = undefined;
        for (const event of attachedToTargetEvents)
          this._onAttachedToTarget(this._client, event);

        for (const frame of localFrames) {
          // Note: frames might be removed before we send these.
          void this._client._sendMayFail('Page.createIsolatedWorld', {
            frameId: frame._id,
            grantUniveralAccess: true,
            worldName: this._crPage.utilityWorldName,
          });
        }

        // In r1651606 Chromium changed the URL it reports for the initial empty document from the ":" to "".
        const isInitialEmptyPage = this._isMainFrame() && (this._page.mainFrame().url() === ':' || this._page.mainFrame().url() === '');
        if (isInitialEmptyPage) {
          // Ignore lifecycle events, worlds and bindings for the initial empty page. It is never the final page
          // hence we are going to get more lifecycle updates after the actual navigation has
          // started (even if the target url is about:blank).
          void lifecycleEventsEnabled.catch(e => {}).then(() => {
            this._eventListeners.push(eventsHelper.addEventListener(this._client, 'Page.lifecycleEvent', event => this._onLifecycleEvent(event)));
          });
        } else {
          this._firstNonInitialNavigationCommittedFulfill();
          this._eventListeners.push(eventsHelper.addEventListener(this._client, 'Page.lifecycleEvent', event => this._onLifecycleEvent(event)));
        }
      }),
      this._client.send('Log.enable', {}),
      lifecycleEventsEnabled = this._client.send('Page.setLifecycleEventsEnabled', { enabled: true }),
      this._client.send('Runtime.enable', {}),
      this._client.send('Runtime.setMaxCallStackSizeToCapture', { size: 10 }),
      this._client.send('Page.addScriptToEvaluateOnNewDocument', {
        source: '',
        worldName: this._crPage.utilityWorldName,
      }),
      this._crPage._networkManager.addSession(this._client, undefined, this._isMainFrame()),
      this._client.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }),
    ];
    if (this._page.isStorageStatePage) {
      promises.push(this._client.send('Network.setBypassServiceWorker', { bypass: true }));
    } else {
      const skipDefaultOverrides = browserOptions.noDefaults &&
          this._crPage._browserContext === this._crPage._browserContext._browser._defaultContext;
      if (this._crPage._browserContext.needsPlaywrightBinding())
        promises.push(this.exposePlaywrightBinding());
      const options = this._crPage._browserContext._options;
      if (this._isMainFrame() && !(options as any).__testHookNoFocusEmulation)
        promises.push(this._client.send('Emulation.setFocusEmulationEnabled', { enabled: true }));
      if (options.bypassCSP)
        promises.push(this._client.send('Page.setBypassCSP', { enabled: true }));
      if (options.ignoreHTTPSErrors || options.internalIgnoreHTTPSErrors)
        promises.push(this._client.send('Security.setIgnoreCertificateErrors', { ignore: true }));
      if (this._isMainFrame())
        promises.push(this._updateViewport());
      if (options.hasTouch)
        promises.push(this._client.send('Emulation.setTouchEmulationEnabled', { enabled: true }));
      if (options.javaScriptEnabled === false)
        promises.push(this._client.send('Emulation.setScriptExecutionDisabled', { value: true }));
      if (options.userAgent || options.locale)
        promises.push(this._updateUserAgent());
      if (options.locale)
        promises.push(emulateLocale(this._client, options.locale));
      if (options.timezoneId)
        promises.push(emulateTimezone(this._client, options.timezoneId));
      if (!browserOptions.headful && !skipDefaultOverrides)
        promises.push(this._setDefaultFontFamilies(this._client));
      // The override is page-wide and must not be cleared when an OOPIF session detaches.
      if (this._isMainFrame())
        promises.push(this._updateGeolocation(true));
      if (!skipDefaultOverrides)
        promises.push(this._updateEmulateMedia());
      promises.push(this._updateFileChooserInterception(true));
      if (this._crPage._webMCPEventsPromise)
        promises.push(this._enableWebMCPEvents());
      for (const initScript of this._crPage._page.allInitScripts())
        promises.push(this._evaluateOnNewDocument(initScript, 'main', true /* runImmediately */));
    }
    if (this._isMainFrame() && this._crPage._browserContext._browser._isConnecting && !browserOptions.noInspectorEnableOnConnect) {
      // An existing page without a renderer, e.g. crashed or discarded, never responds to the commands above.
      // Get notified with Inspector.targetCrashed right away, so that such a page is reported as closed,
      // and we do not stall while connecting to the browser.
      promises.push(this._client._sendMayFail('Inspector.enable'));
    }
    promises.push(this._client.send('Runtime.runIfWaitingForDebugger'));
    promises.push(this._firstNonInitialNavigationCommittedPromise);
    await Promise.all(promises);

    if (browserOptions.isWebView) {
      // Android WebView's devtools endpoint sometimes acknowledges Runtime.enable
      // without replaying the pre-existing execution contexts. Cycle
      // Runtime.disable/enable until the default context is reported.
      for (let attempt = 0; attempt < 10; ++attempt) {
        if ([...this._contextIdToContext.values()].some(context => context.world === 'main'))
          break;
        await this._client._sendMayFail('Runtime.disable');
        await this._client._sendMayFail('Runtime.enable');
        await this._client._sendMayFail('Runtime.setMaxCallStackSizeToCapture', { size: 10 });
        await new Promise(f => setTimeout(f, 250));
      }
    }
  }

  dispose() {
    this._firstNonInitialNavigationCommittedReject(new TargetClosedError(this._page.closeReason()));
    for (const childSession of this._childSessions)
      childSession.dispose();
    for (const sessionId of this._workerSessions.keys())
      this._removeWorkerSession(sessionId);
    if (this._parentSession)
      this._parentSession._childSessions.delete(this);
    eventsHelper.removeEventListeners(this._eventListeners);
    this._crPage._networkManager.removeSession(this._client);
    if (this._crPage._sessions.get(this._targetId) === this)
      this._crPage._sessions.delete(this._targetId);
    this._client.dispose();
  }

  async _navigate(frame: frames.Frame, url: string, referrer: string | undefined): Promise<frames.GotoResult> {
    const response = await this._client.send('Page.navigate', { url, referrer, frameId: frame._id, referrerPolicy: 'unsafeUrl' });
    if (response.isDownload)
      throw new frames.NavigationAbortedError(response.loaderId, 'Download is starting');
    if (response.errorText)
      throw new frames.NavigationAbortedError(response.loaderId, `${response.errorText} at ${url}`);
    return { newDocumentId: response.loaderId };
  }

  _onLifecycleEvent(event: Protocol.Page.lifecycleEventPayload) {
    if (this._eventBelongsToStaleFrame(event.frameId))
      return;
    if (event.name === 'load')
      this._page.frameManager.frameLifecycleEvent(event.frameId, 'load');
    else if (event.name === 'DOMContentLoaded')
      this._page.frameManager.frameLifecycleEvent(event.frameId, 'domcontentloaded');
  }

  private _handleLocalRootFrameTree(frameTree: Protocol.Page.FrameTree, collectedLocalFrames: frames.Frame[]) {
    const frameId = frameTree.frame.id;
    if (this._isMainFrame()) {
      // Note: this keeps the existing main frame object, and only updates its id.
      this._localRootFrame = this._page.frameManager.frameAttached(frameId, null);
    } else {
      let frame = this._page.frameManager.frame(frameId);
      if (frame) {
        // This is a local -> remote frame transition. The frame has been attached in the parent session,
        // and we take it over from the parent session.
        this._page.frameManager.removeChildFramesRecursively(frame);
        this._parentSession?._destroyExecutionContextsForFrame(frame);
      } else {
        // When connecting to an existing page with an iframe, there is an "iframe" target,
        // but no local frame is reported in the parent session. We create the frame here.
        const parentFrameId = frameTree.frame.parentId ?? this._parentFrameId;
        const parentFrame = parentFrameId ? this._page.frameManager.frame(parentFrameId) : null;
        // Parent frame may be gone already because some ancestor frame navigated and
        // destroyed the whole subtree of this oopif.
        if (!parentFrame)
          return;
        frame = this._page.frameManager.frameAttached(frameId, parentFrame._id);
      }
      this._localRootFrame = frame;
    }

    const isInitialOopifDocument = !this._isMainFrame() && (frameTree.frame.url === '' || frameTree.frame.url === ':');
    // Note: do not fake an empty document commit in a newly created OOPIF.
    if (!isInitialOopifDocument)
      this._onFrameNavigated(frameTree.frame, true);

    collectedLocalFrames.push(this._localRootFrame);
    for (const child of frameTree.childFrames || [])
      this._handleFrameTree(child, collectedLocalFrames);
  }

  private _handleFrameTree(frameTree: Protocol.Page.FrameTree, collectedLocalFrames: frames.Frame[]) {
    this._onFrameAttached(frameTree.frame.id, frameTree.frame.parentId || null);
    this._onFrameNavigated(frameTree.frame, true);

    const frame = this._page.frameManager.frame(frameTree.frame.id);
    if (!frame)
      return;

    collectedLocalFrames.push(frame);
    for (const child of frameTree.childFrames || [])
      this._handleFrameTree(child, collectedLocalFrames);
  }

  _destroyExecutionContextsForFrame(frame: frames.Frame) {
    for (const [contextId, context] of this._contextIdToContext) {
      if (context.frame === frame)
        this._onExecutionContextDestroyed(contextId);
    }
  }

  private _ownsFrame(frame: frames.Frame): boolean {
    return this._crPage._ownerSession(frame) === this;
  }

  private _eventBelongsToStaleFrame(frameId: string)  {
    const frame = this._page.frameManager.frame(frameId);
    // Subtree may be already gone because some ancestor navigation destroyed the oopif.
    if (!frame)
      return true;
    // When frame goes remote, parent process may still send some events
    // related to the local frame before it sends frameDetached.
    // In this case, we already have a new session for this frame, so events
    // in the old session should be ignored. The same is true for the oopif
    // process when the frame goes back to the parent's process.
    return !this._ownsFrame(frame);
  }

  _onFrameAttached(frameId: string, parentFrameId: string | null) {
    const parentFrame = parentFrameId ? this._page.frameManager.frame(parentFrameId) : null;
    if (parentFrameId && (!parentFrame || !this._ownsFrame(parentFrame))) {
      // Parent frame may be gone already because some ancestor frame navigated and
      // destroyed the whole subtree of some oopif, while oopif's process is still sending us events.
      // Parent frame may also belong to another session by now.
      // Be careful to not confuse this with "main frame navigated cross-process" scenario
      // where parentFrameId is null.
      return;
    }
    const frame = this._page.frameManager.frame(frameId);
    if (frame && parentFrame) {
      // We know this frame already, so this is a remote -> local frame transition,
      // and the oopif session does not own the frame from now on.
      // Note that there is no oopif session to find when it was detached before
      // it got the frame tree, for example while the oopif's process was starting.
      const frameSession = this._crPage.localRootSession(frameId);
      if (frameSession)
        frameSession._localRootFrame = undefined;
      this._page.frameManager.removeChildFramesRecursively(frame);
      return;
    }
    this._page.frameManager.frameAttached(frameId, parentFrameId);
  }

  _onFrameNavigated(framePayload: Protocol.Page.Frame, initial: boolean) {
    if (this._eventBelongsToStaleFrame(framePayload.id))
      return;
    const frame = this._page.frameManager.frame(framePayload.id)!;
    frame._failInflightRequests(new Set([framePayload.loaderId, frame.pendingDocument()?.documentId]));
    this._page.frameManager.frameCommittedNewDocumentNavigation(framePayload.id, framePayload.url + (framePayload.urlFragment || ''), framePayload.name || '', framePayload.loaderId, initial);
    if (!initial)
      this._firstNonInitialNavigationCommittedFulfill();
  }

  _onFrameRequestedNavigation(payload: Protocol.Page.frameRequestedNavigationPayload) {
    if (this._eventBelongsToStaleFrame(payload.frameId))
      return;
    if (payload.disposition === 'currentTab')
      this._page.frameManager.frameRequestedNavigation(payload.frameId);
  }

  _onFrameNavigatedWithinDocument(frameId: string, url: string) {
    if (this._eventBelongsToStaleFrame(frameId))
      return;
    this._page.frameManager.frameCommittedSameDocumentNavigation(frameId, url);
  }

  _onFrameDetached(frameId: string, reason: 'remove' | 'swap') {
    const parentFrame = this._page.frameManager.frame(frameId)?.parentFrame();
    if (!parentFrame || !this._ownsFrame(parentFrame)) {
      // Each session reports the child frames of the frames it owns. Everything else is either
      // the main frame, a frame that is gone already, or an event from a stale session.
      return;
    }
    if (this._crPage._isLocalRoot(frameId)) {
      // This is a local -> remote frame transition, where
      // Page.frameDetached arrives after Target.attachedToTarget.
      // We've already handled the new target and frame reattach - nothing to do here.
      return;
    }
    if (reason === 'swap') {
      // This is a local -> remote frame transition, where
      // Page.frameDetached arrives before Target.attachedToTarget.
      // We should keep the frame in the tree, and it will be used for the new target.
      const frame = this._page.frameManager.frame(frameId);
      if (frame)
        this._page.frameManager.removeChildFramesRecursively(frame);
      return;
    }
    // Just a regular frame detach.
    this._page.frameManager.frameDetached(frameId);
  }

  _onExecutionContextCreated(contextPayload: Protocol.Runtime.ExecutionContextDescription) {
    const frame = contextPayload.auxData ? this._page.frameManager.frame(contextPayload.auxData.frameId) : null;
    if (!frame || this._eventBelongsToStaleFrame(frame._id))
      return;
    const delegate = new CRExecutionContext(this._client, contextPayload);
    let worldName: types.World|null = null;
    if (contextPayload.auxData && !!contextPayload.auxData.isDefault)
      worldName = 'main';
    else if (contextPayload.name === this._crPage.utilityWorldName)
      worldName = 'utility';
    const context = new dom.FrameExecutionContext(delegate, frame, worldName);
    if (worldName)
      frame.contextCreated(worldName, context);
    this._contextIdToContext.set(contextPayload.id, context);
  }

  _onExecutionContextDestroyed(executionContextId: number) {
    const context = this._contextIdToContext.get(executionContextId);
    if (!context)
      return;
    this._contextIdToContext.delete(executionContextId);
    context.frame.contextDestroyed(context);
  }

  _onExecutionContextsCleared() {
    for (const contextId of Array.from(this._contextIdToContext.keys()))
      this._onExecutionContextDestroyed(contextId);
  }

  _onAttachedToTarget(parentSession: CRSession, event: Protocol.Target.attachedToTargetPayload) {
    if (this._bufferedAttachedToTargetEvents) {
      this._bufferedAttachedToTargetEvents.push(event);
      return;
    }

    const session = parentSession.createChildSession(event.sessionId);

    if (event.targetInfo.type === 'iframe') {
      const targetId = event.targetInfo.targetId;
      const frameSession = new FrameSession(this._crPage, session, targetId, this, event.targetInfo.parentFrameId);
      this._crPage._sessions.set(targetId, frameSession);
      frameSession._initialize(false).catch(e => e);
      return;
    }

    if (event.targetInfo.type === 'service_worker' && !this._crPage._browserContext._browser.options.noServiceWorkerAutoAttach) {
      // Detaching releases the service worker's main script fetch throttle. Resuming first would race
      // with the browser-level session's Network.enable and lose the main script's Network.responseReceived.
      // See https://issues.chromium.org/issues/578112291.
      // TODO: remove this whole workaround block once the upstream issue is fixed.
      void parentSession._sendMayFail('Target.detachFromTarget', { sessionId: event.sessionId });
      return;
    }

    if (event.targetInfo.type !== 'worker') {
      session.detach().catch(() => {});
      return;
    }

    this._initializeWorker(session, event);
  }

  private _initializeWorker(session: CRSession, event: Protocol.Target.attachedToTargetPayload) {
    const url = event.targetInfo.url;
    const worker = new Worker(this._page, url);
    this._page.addWorker(event.sessionId, worker);
    this._workerSessions.set(event.sessionId, session);
    session.once('Runtime.executionContextCreated', async event => {
      worker.createExecutionContext(new CRExecutionContext(session, event.context));
    });
    if (this._crPage._browserContext._browser.majorVersion() >= 143)
      session.on('Inspector.workerScriptLoaded', () => worker.workerScriptLoaded());
    else
      worker.workerScriptLoaded();
    // This might fail if the target is closed before we initialize.
    void session._sendMayFail('Runtime.enable');
    void session._sendMayFail('Runtime.setMaxCallStackSizeToCapture', { size: 10 });
    // Dedicated workers inherit the user agent and its metadata from the page,
    // but not the Accept-Language and navigator.languages set from the locale.
    const options = this._crPage._browserContext._options;
    if (options.locale) {
      session.send('Emulation.setUserAgentOverride', {
        userAgent: '',
        acceptLanguage: options.locale,
      }).catch(() => {});
    }
    const workerFrame = event.targetInfo.parentFrameId ? this._page.frameManager.frame(event.targetInfo.parentFrameId) : this._localRoot();
    this._crPage._networkManager.addSession(session, workerFrame ?? undefined, false, worker).catch(() => {});
    void session._sendMayFail('Runtime.runIfWaitingForDebugger');
    void session._sendMayFail('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    session.on('Target.attachedToTarget', event => this._onAttachedToTarget(session, event));
    session.on('Target.detachedFromTarget', event => this._onDetachedFromTarget(session, event));
    session.on('Runtime.consoleAPICalled', event => {
      const args = event.args.map(o => createHandle(worker.existingExecutionContext!, o));
      this._page.addConsoleMessage(worker, event.type, args, stackTraceToLocation(event.stackTrace), undefined, event.timestamp);
    });
    session.on('Runtime.exceptionThrown', exception => this._page.addPageError(exceptionToError(exception.exceptionDetails), stackTraceToLocation(exception.exceptionDetails.stackTrace)));
  }

  private _removeWorkerSession(sessionId: string): boolean {
    const workerSession = this._workerSessions.get(sessionId);
    if (!workerSession)
      return false;
    this._workerSessions.delete(sessionId);
    this._crPage._networkManager.removeSession(workerSession);
    workerSession.dispose();
    this._page.removeWorker(sessionId);
    return true;
  }

  _onDetachedFromTarget(parentSession: CRSession, event: Protocol.Target.detachedFromTargetPayload) {
    // This might be a worker...
    if (this._removeWorkerSession(event.sessionId))
      return;

    // ... or an oopif.
    const childFrameSession = this._crPage._sessions.get(event.targetId!);
    if (!childFrameSession) {
      // Something else - perhaps a stalled service worker? Just dispose of it to reject all the callbacks.
      parentSession.disposeChildSession(event.sessionId);
      return;
    }

    // The child does not own a frame: either it did not get its frame tree yet,
    // or we got frameAttached in this session first, and the frame is ours again.
    if (!childFrameSession._localRoot()) {
      childFrameSession.dispose();
      return;
    }

    // Usually, we get detachedFromTarget before frameAttached.
    // In this case we don't know whether this is a remote frame detach,
    // or just a remote -> local transition. In the latter case, frameAttached
    // is already inflight, so let's make a safe roundtrip to ensure it arrives.
    void this._client.send('Page.enable').catch(e => null).then(() => {
      // Child still owns the frame - that means frameAttached did not happen and
      // this is remote detach rather than remote -> local swap.
      const frame = childFrameSession._localRoot();
      if (frame && this._crPage.localRootSession(frame._id) === childFrameSession)
        this._page.frameManager.frameDetached(frame._id);
      childFrameSession.dispose();
    });
  }

  _onWindowOpen(event: Protocol.Page.windowOpenPayload) {
    this._crPage._nextWindowOpenPopupFeatures.push(event.windowFeatures);
  }

  async _onConsoleAPI(event: Protocol.Runtime.consoleAPICalledPayload) {
    if (event.executionContextId === 0) {
      // DevTools protocol stores the last 1000 console messages. These
      // messages are always reported even for removed execution contexts. In
      // this case, they are marked with executionContextId = 0 and are
      // reported upon enabling Runtime agent.
      //
      // Ignore these messages since:
      // - there's no execution context we can use to operate with message
      //   arguments
      // - these messages are reported before Playwright clients can subscribe
      //   to the 'console'
      //   page event.
      //
      // @see https://github.com/GoogleChrome/puppeteer/issues/3865
      return;
    }
    const context = this._contextIdToContext.get(event.executionContextId);
    if (!context)
      return;
    const values = event.args.map(arg => createHandle(context, arg));
    this._page.addConsoleMessage(null, event.type, values, stackTraceToLocation(event.stackTrace), undefined, event.timestamp);
  }

  async _onBindingCalled(event: Protocol.Runtime.bindingCalledPayload) {
    const pageOrError = await this._crPage._page.waitForInitializedOrError();
    if (!(pageOrError instanceof Error)) {
      const context = this._contextIdToContext.get(event.executionContextId);
      if (context)
        await this._page.onBindingCalled(event.payload, context);
    }
  }

  _onDialog(event: Protocol.Page.javascriptDialogOpeningPayload) {
    if (!this._localRoot())
      return; // Our frame/subtree may be gone already.
    this._page.browserContext.dialogManager.dialogDidOpen(new dialog.Dialog(
        this._page,
        event.type,
        event.message,
        async (accept: boolean, promptText?: string) => {
          // TODO: this should actually be a CDP event that notifies about a cancelled navigation attempt.
          if (this._isMainFrame() && event.type === 'beforeunload' && !accept)
            this._page.frameManager.frameAbortedNavigation(this._page.mainFrame()._id, 'navigation cancelled by beforeunload dialog');
          await this._client.send('Page.handleJavaScriptDialog', { accept, promptText });
        },
        event.defaultPrompt));
  }

  _onDialogClosed() {
    this._page.browserContext.dialogManager.dialogWasClosedInBrowser(this._page);
  }

  _handleException(exceptionDetails: Protocol.Runtime.ExceptionDetails) {
    this._page.addPageError(exceptionToError(exceptionDetails), stackTraceToLocation(exceptionDetails.stackTrace));
  }

  _onTargetCrashed() {
    this._client._markAsCrashed();
    this._page._didCrash();
    if (this._crPage._browserContext._browser._isConnecting && !this._page.initializedOrUndefined()) {
      // When connecting, any crashed/discarded/unloaded page is reported as closed right away.
      this._crPage._browserContext._browser._crPages.delete(this._crPage._targetId);
      this._crPage.didClose();
    }
  }

  _onLogEntryAdded(event: Protocol.Log.entryAddedPayload) {
    const { level, text, args, source, url, lineNumber } = event.entry;
    for (const arg of args || [])
      void releaseObject(this._client, arg.objectId!);
    if (source !== 'worker') {
      const location: types.ConsoleMessageLocation = {
        url: url || '',
        lineNumber: lineNumber || 0,
        columnNumber: 0,
      };
      this._page.addConsoleMessage(null, level, [], location, text, event.entry.timestamp);
    }
  }

  async _onFileChooserOpened(event: Protocol.Page.fileChooserOpenedPayload) {
    if (!event.backendNodeId)
      return;
    const frame = this._page.frameManager.frame(event.frameId);
    if (!frame)
      return;
    let handle;
    try {
      const utilityContext = await frame.utilityContext();
      handle = await this._adoptBackendNodeId(event.backendNodeId, utilityContext);
    } catch (e) {
      // During async processing, frame/context may go away. We should not throw.
      return;
    }
    await this._page._onFileChooserOpened(handle);
  }

  _willBeginDownload() {
    if (!this._crPage._page.initializedOrUndefined()) {
      // Resume the page creation with an error. The page will automatically close right
      // after the download begins.
      this._firstNonInitialNavigationCommittedReject(new Error('Starting new page download'));
    }
  }

  _onScreencastFrame(payload: Protocol.Page.screencastFramePayload) {
    const buffer = Buffer.from(payload.data, 'base64');
    void this._page.screencast.onScreencastFrame({
      buffer,
      frameSwapWallTime: payload.metadata.timestamp ? payload.metadata.timestamp * 1000 : Date.now(),
      viewportWidth: payload.metadata.deviceWidth,
      viewportHeight: payload.metadata.deviceHeight,
    }).then(() => {
      void this._client._sendMayFail('Page.screencastFrameAck', { sessionId: payload.sessionId });
    });
  }

  async _updateGeolocation(initial: boolean): Promise<void> {
    const geolocation = this._crPage._browserContext._options.geolocation;
    if (!initial || geolocation)
      await this._client.send('Emulation.setGeolocationOverride', geolocation || {});
  }

  async _updateViewport(preserveWindowBoundaries?: boolean): Promise<void> {
    if (this._crPage._browserContext._browser.isClank())
      return;
    assert(this._isMainFrame());
    const options = this._crPage._browserContext._options;
    const emulatedSize = this._page.emulatedSize();
    if (!emulatedSize)
      return;
    const viewportSize = emulatedSize.viewport;
    const screenSize = emulatedSize.screen;
    const isLandscape = screenSize.width > screenSize.height;
    const metricsOverride: Protocol.Emulation.setDeviceMetricsOverrideParameters = {
      mobile: !!options.isMobile,
      width: viewportSize.width,
      height: viewportSize.height,
      screenWidth: screenSize.width,
      screenHeight: screenSize.height,
      deviceScaleFactor: options.deviceScaleFactor || 1,
      screenOrientation: !!options.isMobile ? (
        isLandscape ? { angle: 90, type: 'landscapePrimary' } : { angle: 0, type: 'portraitPrimary' }
      ) : { angle: 0, type: 'landscapePrimary' },
      dontSetVisibleSize: preserveWindowBoundaries
    };
    if (JSON.stringify(this._metricsOverride) === JSON.stringify(metricsOverride))
      return;
    const promises = [];
    if (!preserveWindowBoundaries && this._windowId) {
      let insets = { width: 0, height: 0 };
      const browser = this._crPage._browserContext._browser;
      const platform = browser._platform();
      if (browser.options.headful) {
        // TODO: popup windows have their own insets.
        if (platform === 'win')
          insets = { width: 16, height: 88 };
        else if (platform === 'linux')
          insets = { width: 8, height: 85 };
        else
          insets = { width: 2, height: 80 };
        if (this._crPage._browserContext.isPersistentContext()) {
          // FIXME: Chrome bug: OOPIF router is confused when hit target is
          // outside browser window.
          // Account for the infobar here to work around the bug.
          insets.height += 46;
        }
      } else if (!browser.isHeadlessShell()) {
        // The new headless mode lays out tabs and toolbar like the headed mode does.
        insets = { width: 0, height: platform === 'win' ? 90 : 87 };
        if (browser.isEdge())
          insets = platform === 'mac' ? { width: 8, height: 84 } : { width: 0, height: 84 };
      }
      promises.push(this.setWindowBounds({
        width: viewportSize.width + insets.width,
        height: viewportSize.height + insets.height
      }));
    }
    // Make sure that the viewport emulationis set after the embedder window resize.
    promises.push(this._client.send('Emulation.setDeviceMetricsOverride', metricsOverride));
    await Promise.all(promises);
    this._metricsOverride = metricsOverride;
  }

  async windowBounds(): Promise<WindowBounds> {
    const { bounds } = await this._client.send('Browser.getWindowBounds', {
      windowId: this._windowId!
    });
    return bounds;
  }

  async setWindowBounds(bounds: WindowBounds) {
    return await this._client.send('Browser.setWindowBounds', {
      windowId: this._windowId!,
      bounds
    });
  }

  async _updateEmulateMedia(): Promise<void> {
    const emulatedMedia = this._page.emulatedMedia();
    // Empty string disables the override.
    const media = emulatedMedia.media === 'no-override' ? '' : emulatedMedia.media;
    const colorScheme = emulatedMedia.colorScheme === 'no-override' ? '' : emulatedMedia.colorScheme;
    const reducedMotion = emulatedMedia.reducedMotion === 'no-override' ? '' : emulatedMedia.reducedMotion;
    const forcedColors = emulatedMedia.forcedColors === 'no-override' ? '' : emulatedMedia.forcedColors;
    const contrast = emulatedMedia.contrast === 'no-override' ? '' : emulatedMedia.contrast;
    const features = [
      { name: 'prefers-color-scheme', value: colorScheme },
      { name: 'prefers-reduced-motion', value: reducedMotion },
      { name: 'forced-colors', value: forcedColors },
      { name: 'prefers-contrast', value: contrast },
    ];
    await this._client.send('Emulation.setEmulatedMedia', { media, features });
  }

  async _updateUserAgent(session: CRSession = this._client): Promise<void> {
    const options = this._crPage._browserContext._options;
    await session.send('Emulation.setUserAgentOverride', {
      userAgent: options.userAgent || '',
      acceptLanguage: options.locale,
      userAgentMetadata: calculateUserAgentMetadata(options),
    });
  }

  private async _setDefaultFontFamilies(session: CRSession) {
    const fontFamilies = platformToFontFamilies[this._crPage._browserContext._browser._platform()];
    await session.send('Page.setFontFamilies', fontFamilies);
  }

  async _updateFileChooserInterception(initial: boolean) {
    const enabled = this._page.fileChooserIntercepted();
    if (initial && !enabled)
      return;
    await this._client.send('Page.setInterceptFileChooserDialog', { enabled }).catch(() => {}); // target can be closed.
  }

  async _enableWebMCPEvents() {
    // Older Chromium versions do not have the WebMCP protocol domain.
    await this._client._sendMayFail('WebMCP.enable');
  }

  private _onWebMCPToolsUpdated(event: Protocol.WebMCP.toolsAddedPayload | Protocol.WebMCP.toolsRemovedPayload) {
    for (const frameId of new Set(event.tools.map(tool => tool.frameId))) {
      if (!this._eventBelongsToStaleFrame(frameId))
        this._page.frameManager.frame(frameId)!.webmcp.toolsUpdated();
    }
  }

  async _evaluateOnNewDocument(initScript: InitScript, world: types.World, runImmediately?: boolean): Promise<void> {
    const worldName = world === 'utility' ? this._crPage.utilityWorldName : undefined;
    const { identifier } = await this._client.send('Page.addScriptToEvaluateOnNewDocument', { source: initScript.source, worldName, runImmediately });
    this._initScriptIds.set(initScript, identifier);
  }

  async _removeEvaluatesOnNewDocument(initScripts: InitScript[]): Promise<void> {
    const ids: string[] = [];
    for (const script of initScripts) {
      const id = this._initScriptIds.get(script);
      if (id)
        ids.push(id);
      this._initScriptIds.delete(script);
    }
    await Promise.all(ids.map(identifier => this._client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {}))); // target can be closed
  }

  async exposePlaywrightBinding() {
    await this._client.send('Runtime.addBinding', { name: PageBinding.kBindingName });
  }

  async _getContentFrame(handle: dom.ElementHandle): Promise<frames.Frame | null> {
    const nodeInfo = await this._client.send('DOM.describeNode', {
      objectId: handle._objectId
    });
    if (!nodeInfo || typeof nodeInfo.node.frameId !== 'string')
      return null;
    return this._page.frameManager.frame(nodeInfo.node.frameId);
  }

  async _getOwnerFrame(handle: dom.ElementHandle): Promise<string | null> {
    // document.documentElement has frameId of the owner frame.
    const documentElement = await handle.evaluateHandle(node => {
      const doc = node as Document;
      if (doc.documentElement && doc.documentElement.ownerDocument === doc)
        return doc.documentElement;
      return node.ownerDocument ? node.ownerDocument.documentElement : null;
    });
    if (!documentElement)
      return null;
    if (!documentElement._objectId)
      return null;
    const nodeInfo = await this._client.send('DOM.describeNode', {
      objectId: documentElement._objectId
    });
    const frameId = nodeInfo && typeof nodeInfo.node.frameId === 'string' ?
      nodeInfo.node.frameId : null;
    documentElement.dispose();
    return frameId;
  }

  async _getBoundingBox(handle: dom.ElementHandle, box: 'border' | 'content' = 'border'): Promise<types.Rect | null> {
    const result = await this._client._sendMayFail('DOM.getBoxModel', {
      objectId: handle._objectId
    });
    if (!result)
      return null;
    const quad = result.model[box];
    const x = Math.min(quad[0], quad[2], quad[4], quad[6]);
    const y = Math.min(quad[1], quad[3], quad[5], quad[7]);
    const width = Math.max(quad[0], quad[2], quad[4], quad[6]) - x;
    const height = Math.max(quad[1], quad[3], quad[5], quad[7]) - y;
    const position = await this._framePosition();
    if (!position)
      return null;
    return { x: x + position.x, y: y + position.y, width, height };
  }

  private async _framePosition(): Promise<types.Point | null> {
    const frame = this._localRoot();
    if (!frame)
      return null;
    if (frame === this._page.mainFrame())
      return { x: 0, y: 0 };
    using element = await frame.frameElement(nullProgress);
    return await this._crPage._sessionForFrame(element._context.frame)._getBoundingBox(element, 'content');
  }

  async _scrollRectIntoViewIfNeeded(handle: dom.ElementHandle, rect?: types.Rect): Promise<'error:notvisible' | 'error:notconnected' | 'done'> {
    return await this._client.send('DOM.scrollIntoViewIfNeeded', {
      objectId: handle._objectId,
      rect,
    }).then(() => 'done' as const).catch(e => {
      if (e instanceof Error && e.message.includes('Node does not have a layout object'))
        return 'error:notvisible';
      if (e instanceof Error && e.message.includes('Node is detached from document'))
        return 'error:notconnected';
      throw e;
    });
  }

  async _getContentQuads(handle: dom.ElementHandle): Promise<types.Quad[] | null> {
    const result = await this._client._sendMayFail('DOM.getContentQuads', {
      objectId: handle._objectId
    });
    if (!result)
      return null;
    const position = await this._framePosition();
    if (!position)
      return null;
    // For an inline element, Chromium reports the boxes of all its children. A visually hidden
    // child is usually an absolutely positioned 1x1 box, and it can be outside of the element.
    // Other browsers do not report such a child, so we put the 1x1 quads last.
    const isOnePixel = (quad: Protocol.DOM.Quad) => quadArea(quad) < 1.01;
    const quads = [...result.quads.filter(quad => !isOnePixel(quad)), ...result.quads.filter(isOnePixel)];
    return quads.map(quad => [
      { x: quad[0] + position.x, y: quad[1] + position.y },
      { x: quad[2] + position.x, y: quad[3] + position.y },
      { x: quad[4] + position.x, y: quad[5] + position.y },
      { x: quad[6] + position.x, y: quad[7] + position.y }
    ]);
  }

  async _adoptElementHandle<T extends Node>(handle: dom.ElementHandle<T>, to: dom.FrameExecutionContext): Promise<dom.ElementHandle<T>> {
    const nodeInfo = await this._client.send('DOM.describeNode', {
      objectId: handle._objectId,
    });
    return this._adoptBackendNodeId(nodeInfo.node.backendNodeId, to) as Promise<dom.ElementHandle<T>>;
  }

  async _adoptBackendNodeId(backendNodeId: Protocol.DOM.BackendNodeId, to: dom.FrameExecutionContext): Promise<dom.ElementHandle> {
    const result = await this._client._sendMayFail('DOM.resolveNode', {
      backendNodeId,
      executionContextId: (to.delegate as CRExecutionContext)._contextId,
    });
    if (!result || result.object.subtype === 'null')
      throw new Error(dom.kUnableToAdoptErrorMessage);
    return createHandle(to, result.object).asElement()!;
  }
}

function quadArea(quad: Protocol.DOM.Quad): number {
  // Sum of the directed areas of the triangles, see https://en.wikipedia.org/wiki/Polygon#Simple_polygons
  let area = 0;
  for (let i = 0; i < 8; i += 2) {
    const next = (i + 2) % 8;
    area += (quad[i] * quad[next + 1] - quad[next] * quad[i + 1]) / 2;
  }
  return Math.abs(area);
}

async function emulateLocale(session: CRSession, locale: string) {
  try {
    await session.send('Emulation.setLocaleOverride', { locale });
  } catch (exception) {
    // All pages in the same renderer share locale. All such pages belong to the same
    // context and if locale is overridden for one of them its value is the same as
    // we are trying to set so it's not a problem.
    if (exception.message.includes('Another locale override is already in effect'))
      return;
    throw exception;
  }
}

export async function emulateTimezone(session: CRSession, timezoneId: string) {
  try {
    await session.send('Emulation.setTimezoneOverride', { timezoneId: timezoneId });
  } catch (exception) {
    if (exception.message.includes('Timezone override is already in effect'))
      return;
    if (exception.message.includes('Invalid timezone'))
      throw new Error(`Invalid timezone ID: ${timezoneId}`);
    throw exception;
  }
}

// Chromium reference: https://source.chromium.org/chromium/chromium/src/+/main:components/embedder_support/user_agent_utils.cc;l=434;drc=70a6711e08e9f9e0d8e4c48e9ba5cab62eb010c2
export function calculateUserAgentMetadata(options: types.BrowserContextOptions) {
  const ua = options.userAgent;
  if (!ua)
    return undefined;
  const metadata: Protocol.Emulation.UserAgentMetadata = {
    mobile: !!options.isMobile,
    model: '',
    architecture: 'x86',
    platform: 'Windows',
    platformVersion: '',
  };
  const androidMatch = ua.match(/Android (\d+(\.\d+)?(\.\d+)?)/);
  const iPhoneMatch = ua.match(/iPhone OS (\d+(_\d+)?)/);
  const iPadMatch = ua.match(/iPad; CPU OS (\d+(_\d+)?)/);
  const macOSMatch = ua.match(/Mac OS X (\d+(_\d+)?(_\d+)?)/);
  const windowsMatch = ua.match(/Windows\D+(\d+(\.\d+)?(\.\d+)?)/);
  if (androidMatch) {
    metadata.platform = 'Android';
    metadata.platformVersion = androidMatch[1];
    metadata.architecture = 'arm';
  } else if (iPhoneMatch) {
    metadata.platform = 'iOS';
    metadata.platformVersion = iPhoneMatch[1];
    metadata.architecture = 'arm';
  } else if (iPadMatch) {
    metadata.platform = 'iOS';
    metadata.platformVersion = iPadMatch[1];
    metadata.architecture = 'arm';
  } else if (macOSMatch) {
    metadata.platform = 'macOS';
    metadata.platformVersion = macOSMatch[1];
    if (!ua.includes('Intel'))
      metadata.architecture = 'arm';
  } else if (windowsMatch) {
    metadata.platform = 'Windows';
    metadata.platformVersion = windowsMatch[1];
  } else if (ua.toLowerCase().includes('linux')) {
    metadata.platform = 'Linux';
  }
  if (ua.includes('ARM'))
    metadata.architecture = 'arm';
  return metadata;
}
