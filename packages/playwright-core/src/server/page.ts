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

import { isInvalidSelectorError } from '@isomorphic/selectorParser';
import { ManualPromise } from '@isomorphic/manualPromise';
import { nodeBase64 } from '@isomorphic/typedArrays';
import { kBindingsControllerProperty, parseEvaluationResultValue } from '@isomorphic/utilityScriptSerializers';
import { getComparator } from '@utils/comparators';
import { debugLogger } from '@utils/debugLogger';
import { LongStandingScope } from '@isomorphic/manualPromise';
import { assert } from '@isomorphic/assert';
import { trimStringWithEllipsis } from '@isomorphic/stringUtils';
import { asLocator } from '@isomorphic/locatorGenerators';
import { BrowserContext } from './browserContext';
import { DisposableObject } from './disposable';
import { ConsoleMessage } from './console';
import { TargetClosedError, TimeoutError } from './errors';
import { FileChooser } from './fileChooser';
import * as frames from './frames';
import { helper } from './helper';
import * as input from './input';
import { SdkObject } from './instrumentation';
import * as js from './javascript';
import { Screenshotter, validateScreenshotOptions } from './screenshotter';
import { HighlightController } from './highlightController';
import { compressCallLog } from './callLog';
import * as rawBindingsControllerSource from '../generated/bindingsControllerSource';
import { Overlay } from './overlay';
import { NonRecoverableDOMError } from './dom';
import { Screencast } from './screencast';

import type { Artifact } from './artifact';
import type { BrowserContextEventMap } from './browserContext';
import type { Download } from './download';
import type * as dom from './dom';
import type * as network from './network';
import type { Progress } from './progress';
import type { ScreenshotOptions } from './screenshotter';
import type * as types from './types';
import type { ComparatorResult, ImageComparatorOptions } from '@utils/comparators';
import type * as channels from './channels';
import type { BindingPayload } from '@injected/bindingsController';
import type { AriaNodeJSON, AriaSnapshotJSON } from '@isomorphic/ariaSnapshot';

export interface PageDelegate {
  readonly rawMouse: input.RawMouse;
  readonly rawKeyboard: input.RawKeyboard;
  readonly rawTouchscreen: input.RawTouchscreen;

  reload(): Promise<void>;
  goBack(): Promise<boolean>;
  goForward(): Promise<boolean>;
  requestGC(): Promise<void>;
  crashForTests(): Promise<void>;
  addInitScript(initScript: InitScript): Promise<void>;
  removeInitScripts(initScripts: InitScript[]): Promise<void>;
  closePage(runBeforeUnload: boolean): Promise<void>;

  navigateFrame(frame: frames.Frame, url: string, referrer: string | undefined): Promise<frames.GotoResult>;

  updateExtraHTTPHeaders(): Promise<void>;
  updateEmulatedViewportSize(preserveWindowBoundaries?: boolean): Promise<void>;
  updateEmulateMedia(): Promise<void>;
  updateRequestInterception(): Promise<void>;
  updateFileChooserInterception(): Promise<void>;
  enableWebMCPEvents?(): Promise<void>;
  bringToFront(): Promise<void>;

  setBackgroundColor(color?: { r: number; g: number; b: number; a: number; }): Promise<void>;
  takeScreenshot(progress: Progress, format: string, documentRect: types.Rect | undefined, viewportRect: types.Rect | undefined, quality: number | undefined, fitsViewport: boolean, scale: 'css' | 'device'): Promise<Buffer>;

  adoptElementHandle<T extends Node>(handle: dom.ElementHandle<T>, to: dom.FrameExecutionContext): Promise<dom.ElementHandle<T>>;
  getContentFrame(handle: dom.ElementHandle): Promise<frames.Frame | null>;  // Only called for frame owner elements.
  getOwnerFrame(handle: dom.ElementHandle): Promise<string | null>; // Returns frameId.
  getContentQuads(handle: dom.ElementHandle): Promise<types.Quad[] | null | 'error:notconnected'>;
  setInputFilePaths(progress: Progress, handle: dom.ElementHandle<HTMLInputElement>, files: string[]): Promise<void>;
  getBoundingBox(handle: dom.ElementHandle): Promise<types.Rect | null>;
  getFrameElement(frame: frames.Frame): Promise<dom.ElementHandle>;
  scrollRectIntoViewIfNeeded(handle: dom.ElementHandle, rect?: types.Rect): Promise<'error:notvisible' | 'error:notconnected' | 'done'>;
  startScreencast(options: { width: number, height: number, quality: number, fps?: number }): void;
  stopScreencast(): void;
  // Records mp4 video with the browser's own encoder.
  startMp4Recording?: (options: { size?: types.Size, fps?: number }) => { artifact: Artifact, started: Promise<void>, stop(): Promise<void> };
  stopMp4Recordings?: () => Promise<void>;

  pdf?: (options: channels.PagePdfParams) => Promise<Buffer>;
  coverage?: () => any;
  noUtilityWorld?: () => boolean;

  // Work around WebKit's raf issues on Windows.
  rafCountForStablePosition(): number;
  // Work around Chrome's non-associated input and protocol.
  inputActionEpilogue(): Promise<void>;
  // Work around for mouse position in Firefox.
  resetForReuse(progress: Progress): Promise<void>;
  // WebKit hack.
  shouldToggleStyleSheetToSyncAnimations(): boolean;
  setDockTile(image: Buffer): Promise<void>;
}

type EmulatedSize = { screen: types.Size, viewport: types.Size };

type EmulatedMedia = {
  media: types.MediaType;
  colorScheme: types.ColorScheme;
  reducedMotion: types.ReducedMotion;
  forcedColors: types.ForcedColors;
  contrast: types.Contrast;
};

type ExpectScreenshotOptions = ImageComparatorOptions & ScreenshotOptions & {
  expected?: Buffer,
  isNot?: boolean,
  locator?: {
    frame: frames.Frame,
    selector: string,
  },
};

const PageEvent = {
  Close: 'close',
  Crash: 'crash',
  Download: 'download',
  EmulatedSizeChanged: 'emulatedsizechanged',
  FileChooser: 'filechooser',
  FrameAttached: 'frameattached',
  FrameDetached: 'framedetached',
  InternalFrameNavigatedToNewDocument: 'internalframenavigatedtonewdocument',
  LocatorHandlerTriggered: 'locatorhandlertriggered',
  WebMCPToolsUpdated: 'webmcptoolsupdated',
  WebSocket: 'websocket',
  Worker: 'worker',
} as const;

export type PageEventMap = {
  [PageEvent.Close]: [];
  [PageEvent.Crash]: [];
  [PageEvent.Download]: [download: Download];
  [PageEvent.EmulatedSizeChanged]: [];
  [PageEvent.FileChooser]: [fileChooser: FileChooser];
  [PageEvent.FrameAttached]: [frame: frames.Frame];
  [PageEvent.FrameDetached]: [frame: frames.Frame];
  [PageEvent.InternalFrameNavigatedToNewDocument]: [frame: frames.Frame];
  [PageEvent.LocatorHandlerTriggered]: [uid: number];
  [PageEvent.WebMCPToolsUpdated]: [frame: frames.Frame];
  [PageEvent.WebSocket]: [webSocket: network.WebSocket];
  [PageEvent.Worker]: [worker: Worker];
};

const navigationMarkSymbol = Symbol('navigationMark');

export type PageError = {
  error: Error,
  location: types.ConsoleMessageLocation,
};

export class Page extends SdkObject<PageEventMap> {
  static Events = PageEvent;

  private _lifecycle: 'open' | 'crashed' | 'closing' | 'closed' = 'open';
  readonly closedPromise = new ManualPromise<void>();
  private _initialized: Page | Error | undefined;
  private _initializedPromise = new ManualPromise<Page | Error>();
  private _consoleMessages: ConsoleMessage[] = [];
  private _pageErrors: PageError[] = [];
  readonly openScope = new LongStandingScope();
  readonly browserContext: BrowserContext;
  readonly keyboard: input.Keyboard;
  readonly mouse: input.Mouse;
  readonly touchscreen: input.Touchscreen;
  readonly delegate: PageDelegate;
  private _emulatedSize: EmulatedSize | undefined;
  private _extraHTTPHeaders: types.HeadersArray | undefined;
  private _emulatedMedia: Partial<EmulatedMedia> = {};
  private _fileChooserInterceptedBy = new Set<any>();
  private readonly _pageBindings = new Map<string, PageBinding>();
  initScripts: InitScript[] = [];
  readonly screenshotter: Screenshotter;
  readonly highlightController: HighlightController;
  readonly frameManager: frames.FrameManager;
  private _workers = new Map<string, Worker>();
  readonly pdf: ((options: channels.PagePdfParams) => Promise<Buffer>) | undefined;
  readonly coverage: any;
  readonly requestInterceptors: network.RouteHandler[] = [];
  video: Artifact | undefined;
  private _opener: Page | undefined;
  readonly isStorageStatePage: boolean;
  private _locatorHandlers = new Map<number, { selector: string, noWaitAfter?: boolean, resolved?: ManualPromise<void> }>();
  private _lastLocatorHandlerUid = 0;
  private _locatorHandlerRunningCounter = 0;
  private _networkRequests: network.Request[] = [];

  readonly overlay: Overlay;
  readonly screencast: Screencast;
  _closeReason: string | undefined;
  private _customCloseHandler?: (runBeforeUnload: boolean) => Promise<void>;

  constructor(delegate: PageDelegate, browserContext: BrowserContext) {
    super(browserContext, 'page');
    this.attribution.page = this;
    this.delegate = delegate;
    this.browserContext = browserContext;
    this.keyboard = new input.Keyboard(delegate.rawKeyboard, this);
    this.mouse = new input.Mouse(delegate.rawMouse, this);
    this.touchscreen = new input.Touchscreen(delegate.rawTouchscreen, this);
    this.screenshotter = new Screenshotter(this);
    this.highlightController = new HighlightController(this);
    this.frameManager = new frames.FrameManager(this);
    this.overlay = new Overlay(this);
    this.screencast = new Screencast(this);
    if (delegate.pdf)
      this.pdf = delegate.pdf.bind(delegate);
    this.coverage = delegate.coverage ? delegate.coverage() : null;
    this.isStorageStatePage = browserContext.isCreatingStorageStatePage();
  }

  async reportAsNew(opener: Page | undefined, error?: Error) {
    if (opener) {
      const openerPageOrError = await opener.waitForInitializedOrError();
      if (openerPageOrError instanceof Page && !openerPageOrError.isClosedOrClosingOrCrashed())
        this._opener = openerPageOrError;
    }
    this._markInitialized(error);
  }

  private _markInitialized(error: Error | undefined = undefined) {
    if (error) {
      // Initialization error could have happened because of
      // context/browser closure. Just ignore the page.
      if (this.browserContext.isClosingOrClosed())
        return;
      this.frameManager.createDummyMainFrameIfNeeded();
    }
    this._initialized = error || this;
    this.emitOnContext(BrowserContext.Events.Page, this);

    for (const pageError of this._pageErrors)
      this.emitOnContext(BrowserContext.Events.PageError, pageError, this);
    for (const message of this._consoleMessages)
      this.emitOnContext(BrowserContext.Events.Console, message);

    // It may happen that page initialization finishes after Close event has already been sent,
    // in that case we fire another Close event to ensure that each reported Page will have
    // corresponding Close event after it is reported on the context.
    if (this.isClosed())
      this.emit(Page.Events.Close);
    else if (!this.isStorageStatePage)
      this.instrumentation.onPageOpen(this);

    // Note: it is important to resolve _initializedPromise at the end,
    // so that anyone who awaits waitForInitializedOrError got a ready and reported page.
    this._initializedPromise.resolve(this._initialized);
  }

  initializedOrUndefined(): Page | undefined {
    return this._initialized ? this : undefined;
  }

  waitForInitializedOrError(): Promise<Page | Error> {
    return this._initializedPromise;
  }

  emitOnContext<K extends keyof BrowserContextEventMap>(event: K, ...args: BrowserContextEventMap[K]) {
    if (this.isStorageStatePage)
      return;
    this.browserContext.emit(event, ...args as any);
  }

  async resetForReuse(progress: Progress) {
    // Re-navigate once init scripts are gone.
    await this.mainFrame().gotoImpl(progress, 'about:blank', {});

    this._emulatedSize = undefined;
    this._emulatedMedia = {};
    this._extraHTTPHeaders = undefined;
    await progress.race(Promise.all([
      this.delegate.updateEmulatedViewportSize(),
      this.delegate.updateEmulateMedia(),
      this.delegate.updateExtraHTTPHeaders(),
    ]));

    await this.delegate.resetForReuse(progress);
  }

  private _didDisconnect(error: TargetClosedError) {
    if (this.openScope.isClosed())
      return;
    this.frameManager.dispose(error);
    this.clearWorkers(error);
    this.screencast.dispose();
    this.overlay.dispose();
    this.highlightController.dispose();
    this.openScope.close(error);
  }

  _didClose() {
    if (this._lifecycle === 'closed')
      return;
    this._lifecycle = 'closed';
    this._didDisconnect(new TargetClosedError(this.closeReason()));
    this.emit(Page.Events.Close);
    this.browserContext.emit(BrowserContext.Events.PageClosed, this);
    this.closedPromise.resolve();
    if (!this.isStorageStatePage)
      this.instrumentation.onPageDidClose(this);
  }

  _didCrash() {
    if (this._lifecycle !== 'open')
      return;
    this._lifecycle = 'crashed';
    this._didDisconnect(new TargetClosedError('Page crashed'));
    this.emit(Page.Events.Crash);
  }

  async _onFileChooserOpened(handle: dom.ElementHandle) {
    let multiple;
    try {
      multiple = await handle.evaluate(element => !!(element as HTMLInputElement).multiple);
    } catch (e) {
      // Frame/context may be gone during async processing. Do not throw.
      return;
    }
    if (!this.listenerCount(Page.Events.FileChooser)) {
      handle.dispose();
      return;
    }
    const fileChooser = new FileChooser(handle, multiple);
    this.emit(Page.Events.FileChooser, fileChooser);
  }

  opener(): Page | undefined {
    return this._opener;
  }

  mainFrame(): frames.Frame {
    return this.frameManager.mainFrame();
  }

  frames(): frames.Frame[] {
    return this.frameManager.frames();
  }

  async exposeBinding(progress: Progress, name: string, playwrightBinding: frames.FunctionWithSource, noGlobal?: boolean): Promise<PageBinding> {
    if (this._pageBindings.has(name))
      throw new Error(`Function "${name}" has been already registered`);
    if (this.browserContext._pageBindings.has(name))
      throw new Error(`Function "${name}" has been already registered in the browser context`);
    await progress.race(this.browserContext.exposePlaywrightBindingIfNeeded());
    const binding = new PageBinding(this, name, playwrightBinding, noGlobal);
    this._pageBindings.set(name, binding);
    try {
      await progress.race(this.delegate.addInitScript(binding.initScript));
      await progress.race(this.safeNonStallingEvaluateInAllFrames(binding.initScript.source, 'main'));
      return binding;
    } catch (error) {
      this._pageBindings.delete(name);
      throw error;
    }
  }

  async removeExposedBinding(binding: PageBinding) {
    if (this._pageBindings.get(binding.name) !== binding)
      return;
    this._pageBindings.delete(binding.name);
    await this.delegate.removeInitScripts([binding.initScript]);
    const cleanup = `{ ${binding.cleanupScript} };`;
    await this.safeNonStallingEvaluateInAllFrames(cleanup, 'main');
  }

  async setExtraHTTPHeaders(progress: Progress, headers: types.HeadersArray) {
    const oldHeaders = this._extraHTTPHeaders;
    try {
      this._extraHTTPHeaders = headers;
      await progress.race(this.delegate.updateExtraHTTPHeaders());
    } catch (error) {
      this._extraHTTPHeaders = oldHeaders;
      // Note: no await, headers will be updated in the background as soon as possible.
      this.delegate.updateExtraHTTPHeaders().catch(() => {});
      throw error;
    }
  }

  extraHTTPHeaders(): types.HeadersArray | undefined {
    return this._extraHTTPHeaders;
  }

  addNetworkRequest(request: network.Request) {
    this._networkRequests.push(request);
    ensureArrayLimit(this._networkRequests, 100);
  }

  networkRequests() {
    return this._networkRequests;
  }

  async onBindingCalled(payload: string, context: dom.FrameExecutionContext) {
    if (this.isClosedOrClosingOrCrashed())
      return;
    await PageBinding.dispatch(this, payload, context);
  }

  addConsoleMessage(worker: Worker | null, type: string, args: js.JSHandle[], location: types.ConsoleMessageLocation, text: string | undefined, timestamp: number) {
    const message = new ConsoleMessage(this, worker, type, text, args, location, timestamp);
    const intercepted = this.frameManager.interceptConsoleMessage(message);
    if (intercepted) {
      args.forEach(arg => arg.dispose());
      return;
    }

    this._consoleMessages.push(message);
    ensureArrayLimit(this._consoleMessages, 200); // Avoid unbounded memory growth.

    // Console messages may come before the page is ready. In this case,
    // we'll dispatch them to the client later, either on the live Page,
    // or on the "errored" Page.
    if (this._initialized)
      this.emitOnContext(BrowserContext.Events.Console, message);
  }

  clearConsoleMessages() {
    this._consoleMessages.length = 0;
  }

  consoleMessages(filter?: 'all' | 'since-navigation') {
    if (filter === 'all')
      return this._consoleMessages;
    const marked = this._consoleMessages.findLastIndex(m => (m as any)[navigationMarkSymbol]);
    return marked === -1 ? this._consoleMessages : this._consoleMessages.slice(marked + 1);
  }

  addPageError(error: Error, location: types.ConsoleMessageLocation) {
    const pageError: PageError = { error, location };
    this._pageErrors.push(pageError);
    ensureArrayLimit(this._pageErrors, 200); // Avoid unbounded memory growth.

    // Page errors may come before the page is ready. In this case,
    // we'll dispatch them to the client later, either on the live Page,
    // or on the "errored" Page.
    if (this._initialized)
      this.emitOnContext(BrowserContext.Events.PageError, pageError, this);
  }

  clearPageErrors() {
    this._pageErrors.length = 0;
  }

  pageErrors(filter?: 'all' | 'since-navigation') {
    if (filter === 'all')
      return this._pageErrors.map(e => e.error);
    const marked = this._pageErrors.findLastIndex(e => (e as any)[navigationMarkSymbol]);
    return (marked === -1 ? this._pageErrors : this._pageErrors.slice(marked + 1)).map(e => e.error);
  }

  async reload(progress: Progress, options: types.NavigateOptions): Promise<network.Response | null> {
    return this.mainFrame().raceNavigationAction(progress, async () => {
      // Note: waitForNavigation may fail before we get response to reload(),
      // so we should await it immediately.
      const [response] = await Promise.all([
        // Reload must be a new document, and should not be confused with a stray pushState.
        this.mainFrame().waitForNavigation(progress, true /* requiresNewDocument */, options),
        progress.race(this.delegate.reload()),
      ]);
      return response;
    });
  }

  async goBack(progress: Progress, options: types.NavigateOptions): Promise<network.Response | null> {
    return this.mainFrame().raceNavigationAction(progress, async () => {
      // Note: waitForNavigation may fail before we get response to goBack,
      // so we should catch it immediately.
      let error: Error | undefined;
      const waitPromise = this.mainFrame().waitForNavigation(progress, false /* requiresNewDocument */, options).catch(e => {
        error = e;
        return null;
      });
      const result = await progress.race(this.delegate.goBack());
      if (!result) {
        waitPromise.catch(() => {}); // Avoid an unhandled rejection.
        return null;
      }
      const response = await waitPromise;
      if (error)
        throw error;
      return response;
    });
  }

  async goForward(progress: Progress, options: types.NavigateOptions): Promise<network.Response | null> {
    return this.mainFrame().raceNavigationAction(progress, async () => {
      // Note: waitForNavigation may fail before we get response to goForward,
      // so we should catch it immediately.
      let error: Error | undefined;
      const waitPromise = this.mainFrame().waitForNavigation(progress, false /* requiresNewDocument */, options).catch(e => {
        error = e;
        return null;
      });
      const result = await progress.race(this.delegate.goForward());
      if (!result) {
        waitPromise.catch(() => {}); // Avoid an unhandled rejection.
        return null;
      }
      const response = await waitPromise;
      if (error)
        throw error;
      return response;
    });
  }

  requestGC(progress: Progress): Promise<void> {
    return progress.race(this.delegate.requestGC());
  }

  crashForTests(progress: Progress): Promise<void> {
    return progress.race(this.delegate.crashForTests());
  }

  registerLocatorHandler(selector: string, noWaitAfter: boolean | undefined) {
    const uid = ++this._lastLocatorHandlerUid;
    this._locatorHandlers.set(uid, { selector, noWaitAfter });
    return uid;
  }

  resolveLocatorHandler(uid: number, remove: boolean | undefined) {
    const handler = this._locatorHandlers.get(uid);
    if (remove)
      this._locatorHandlers.delete(uid);
    if (handler) {
      handler.resolved?.resolve();
      handler.resolved = undefined;
    }
  }

  unregisterLocatorHandler(uid: number) {
    this._locatorHandlers.delete(uid);
  }

  async performActionPreChecks(progress: Progress) {
    await this._performWaitForNavigationCheck(progress);
    await this._performLocatorHandlersCheckpoint(progress);
    // Wait once again, just in case a locator handler caused a navigation.
    await this._performWaitForNavigationCheck(progress);
  }

  private async _performWaitForNavigationCheck(progress: Progress) {
    if (process.env.PLAYWRIGHT_SKIP_NAVIGATION_CHECK)
      return;
    const mainFrame = this.frameManager.mainFrame();
    if (!mainFrame || !mainFrame.pendingDocument())
      return;
    const url = mainFrame.pendingDocument()?.request?.url();
    const toUrl = url ? ` "${trimStringWithEllipsis(url, 200)}"` : '';
    progress.log(`  waiting for${toUrl} navigation to finish...`);
    await helper.waitForEvent(progress, mainFrame, frames.Frame.Events.InternalNavigation, (e: frames.NavigationEvent) => {
      if (!e.isPublic)
        return false;
      if (!e.error)
        progress.log(`  navigated to "${trimStringWithEllipsis(mainFrame.url(), 200)}"`);
      return true;
    }).promise;
  }

  private async _performLocatorHandlersCheckpoint(progress: Progress) {
    // Do not run locator handlers from inside locator handler callbacks to avoid deadlocks.
    if (this._locatorHandlerRunningCounter || [...this._locatorHandlers.values()].some(handler => !!handler.resolved))
      return;
    for (const [uid, handler] of this._locatorHandlers) {
      if (!handler.resolved) {
        if (await this.mainFrame().isVisibleInternal(progress, { selector: handler.selector, strict: true })) {
          handler.resolved = new ManualPromise();
          this.emit(Page.Events.LocatorHandlerTriggered, uid);
        }
      }
      if (handler.resolved) {
        ++this._locatorHandlerRunningCounter;
        progress.log(`  found ${asLocator(this.browserContext._browser.sdkLanguage(), handler.selector)}, intercepting action to run the handler`);
        const promise = handler.resolved.then(async () => {
          if (!handler.noWaitAfter) {
            progress.log(`  locator handler has finished, waiting for ${asLocator(this.browserContext._browser.sdkLanguage(), handler.selector)} to be hidden`);
            await this.mainFrame().waitForSelector(progress, { selector: handler.selector }, false, { state: 'hidden' });
          } else {
            progress.log(`  locator handler has finished`);
          }
        });
        try {
          await progress.race(this.openScope.race(promise));
        } finally {
          --this._locatorHandlerRunningCounter;
        }
        progress.log(`  interception handler has finished, continuing`);
      }
    }
  }

  async emulateMedia(progress: Progress, options: Partial<EmulatedMedia>) {
    const oldEmulatedMedia = { ...this._emulatedMedia };

    if (options.media !== undefined)
      this._emulatedMedia.media = options.media;
    if (options.colorScheme !== undefined)
      this._emulatedMedia.colorScheme = options.colorScheme;
    if (options.reducedMotion !== undefined)
      this._emulatedMedia.reducedMotion = options.reducedMotion;
    if (options.forcedColors !== undefined)
      this._emulatedMedia.forcedColors = options.forcedColors;
    if (options.contrast !== undefined)
      this._emulatedMedia.contrast = options.contrast;

    try {
      await progress.race(this.delegate.updateEmulateMedia());
    } catch (error) {
      this._emulatedMedia = oldEmulatedMedia;
      // Note: no await, emulated media will be updated in the background as soon as possible.
      this.delegate.updateEmulateMedia().catch(() => {});
      throw error;
    }
  }

  emulatedMedia(): EmulatedMedia {
    const contextOptions = this.browserContext._options;
    return {
      media: this._emulatedMedia.media || 'no-override',
      colorScheme: this._emulatedMedia.colorScheme !== undefined ? this._emulatedMedia.colorScheme : contextOptions.colorScheme ?? 'light',
      reducedMotion: this._emulatedMedia.reducedMotion !== undefined ? this._emulatedMedia.reducedMotion : contextOptions.reducedMotion ?? 'no-preference',
      forcedColors: this._emulatedMedia.forcedColors !== undefined ? this._emulatedMedia.forcedColors : contextOptions.forcedColors ?? 'none',
      contrast: this._emulatedMedia.contrast !== undefined ? this._emulatedMedia.contrast : contextOptions.contrast ?? 'no-preference',
    };
  }

  async setViewportSize(progress: Progress, viewportSize: types.Size) {
    const oldEmulatedSize = this._emulatedSize;
    try {
      this._setEmulatedSize({ viewport: { ...viewportSize }, screen: { ...viewportSize } });
      await progress.race(this.delegate.updateEmulatedViewportSize());
    } catch (error) {
      this._emulatedSize = oldEmulatedSize;
      // Note: no await, emulated size will be updated in the background as soon as possible.
      this.delegate.updateEmulatedViewportSize().catch(() => {});
      throw error;
    }
  }

  setEmulatedSizeFromWindowOpen(emulatedSize: EmulatedSize) {
    this._setEmulatedSize(emulatedSize);
  }

  private _setEmulatedSize(emulatedSize: EmulatedSize) {
    this._emulatedSize = emulatedSize;
    this.emit(Page.Events.EmulatedSizeChanged);
  }

  emulatedSize(): EmulatedSize | undefined {
    if (this._emulatedSize)
      return this._emulatedSize;
    const contextOptions = this.browserContext._options;
    return contextOptions.viewport ? { viewport: contextOptions.viewport, screen: contextOptions.screen || contextOptions.viewport } : undefined;
  }

  async bringToFront(progress: Progress): Promise<void> {
    await progress.race(this.delegate.bringToFront());
  }

  async addInitScript(progress: Progress, source: string) {
    return await progress.race(this._addInitScript(source));
  }

  private async _addInitScript(source: string) {
    const initScript = new InitScript(this, source);
    this.initScripts.push(initScript);
    try {
      await this.delegate.addInitScript(initScript);
    } catch (error) {
      // Note: no await, script will be removed in the background as soon as possible.
      initScript.dispose().catch(() => {});
      throw error;
    }
    return initScript;
  }

  async removeInitScript(initScript: InitScript) {
    this.initScripts = this.initScripts.filter(script => initScript !== script);
    await this.delegate.removeInitScripts([initScript]);
  }

  needsRequestInterception(): boolean {
    return this.requestInterceptors.length > 0 || this.browserContext.requestInterceptors.length > 0;
  }

  async addRequestInterceptor(progress: Progress, handler: network.RouteHandler, prepend?: 'prepend'): Promise<void> {
    // Note: progress is intentionally ignored, because this operation is not cancellable and should not block in the browser anyway.
    if (prepend)
      this.requestInterceptors.unshift(handler);
    else
      this.requestInterceptors.push(handler);
    await progress.race(this.delegate.updateRequestInterception());
  }

  async removeRequestInterceptor(handler: network.RouteHandler): Promise<void> {
    const index = this.requestInterceptors.indexOf(handler);
    if (index === -1)
      return;
    this.requestInterceptors.splice(index, 1);
    await this.browserContext.notifyRoutesInFlightAboutRemovedHandler(handler);
    await this.delegate.updateRequestInterception();
  }

  async expectScreenshot(progress: Progress, options: ExpectScreenshotOptions): Promise<{ actual?: Buffer }> {
    const locator = options.locator;
    const rafrafScreenshot = locator ? async (progress: Progress, timeout: number) => {
      return await locator.frame.rafrafTimeoutScreenshotElementWithProgress(progress, locator.selector, timeout, options || {});
    } : async (progress: Progress, timeout: number) => {
      await this.performActionPreChecks(progress);
      await this.mainFrame().rafrafTimeout(progress, timeout);
      return await this.screenshotter.screenshotPage(progress, options || {});
    };

    let lastMismatch: {
      actual: Buffer,
      previous?: Buffer,
      errorMessage: string,
      diff?(): Buffer,
    } | undefined;

    try {
      if (!options.expected && options.isNot)
        throw new Error('"not" matcher requires expected result');
      const format = validateScreenshotOptions(options || {});
      const comparator = getComparator(`image/${format}`);
      const pollIntervals = [0, 100, 250, 500];
      if (options.expected)
        progress.log(`  verifying given screenshot expectation`);
      else
        progress.log(`  generating new stable screenshot expectation`);

      // Returns undefined when the screenshot failed and it is safe to try again.
      const takeScreenshot = async (progress: Progress): Promise<Buffer | undefined> => {
        if (this.isClosed())
          throw new Error('The page has closed');
        const screenshotTimeout = pollIntervals.shift() ?? 1000;
        if (screenshotTimeout)
          progress.log(`waiting ${screenshotTimeout}ms before taking screenshot`);
        return await rafrafScreenshot(progress, screenshotTimeout).catch(e => {
          if (this.mainFrame().isNonRetriableError(e))
            throw e;
          progress.log(`failed to take screenshot - ` + e.message);
          return undefined;
        });
      };

      if (options.isNot) {
        // Pass as soon as a screenshot differs from the expectation, otherwise poll until the timeout.
        while (true) {
          const actual = await takeScreenshot(progress);
          if (actual && comparator(actual, options.expected!, options)) {
            progress.log(`screenshot matched expectation`);
            return {};
          }
        }
      }

      // Step 1: take the first screenshot. When it matches the expectation, we are done.
      let first: Buffer | undefined;
      while (!first)
        first = await takeScreenshot(progress);
      let firstMismatch: ComparatorResult = null;
      if (options.expected) {
        firstMismatch = comparator(first, options.expected, options);
        if (!firstMismatch) {
          progress.log(`screenshot matched expectation`);
          return {};
        }
        lastMismatch = { ...firstMismatch, actual: first };
        progress.log(firstMismatch.errorMessage);
      }

      // Step 2: take screenshots until two consecutive ones are equal.
      let stable = first;
      while (true) {
        const next = await takeScreenshot(progress);
        if (!next)
          continue;
        const previous = stable;
        stable = next;
        const mismatch = comparator(next, previous, options);
        if (!mismatch)
          break;
        lastMismatch = { ...mismatch, actual: next, previous };
        progress.log(mismatch.errorMessage);
      }
      progress.log(`captured a stable screenshot`);

      // Step 3: compare the stable screenshot with the expectation.
      if (!options.expected)
        return { actual: stable };
      const stableMismatch = stable.equals(first) ? firstMismatch : comparator(stable, options.expected, options);
      if (!stableMismatch) {
        progress.log(`screenshot matched expectation`);
        return {};
      }
      lastMismatch = { ...stableMismatch, actual: stable };
      throw new Error(stableMismatch.errorMessage);
    } catch (e) {
      // Q: Why not throw upon isNonRetriableError(e) as in other places?
      // A: We want user to receive a friendly diff between actual and expected/previous.
      if (js.isJavaScriptErrorInEvaluate(e) || isInvalidSelectorError(e))
        throw e;
      let errorMessage = e.message;
      if (e instanceof TimeoutError && lastMismatch?.previous)
        errorMessage = `Failed to take two consecutive stable screenshots.`;
      let diff: Buffer | undefined;
      try {
        diff = lastMismatch?.diff?.();
      } catch {
      }
      const details: channels.PageExpectScreenshotErrorDetails = {
        log: compressCallLog(e.message ? [...progress.metadata.log, e.message] : progress.metadata.log),
        actual: lastMismatch?.actual,
        previous: lastMismatch?.previous,
        diff,
        timedOut: (e instanceof TimeoutError),
        customErrorMessage: errorMessage,
      };
      const error = new Error('Expect failed');
      (error as any).details = details;
      throw error;
    }
  }

  async screenshot(progress: Progress, options: ScreenshotOptions): Promise<Buffer> {
    return await this.screenshotter.screenshotPage(progress, options);
  }

  async close(progress: Progress, options: { reason?: string } = {}) {
    await progress.race(this._close(options));
  }

  private async _close(options: { reason?: string } = {}) {
    if (this._lifecycle === 'closed')
      return;

    if (options.reason)
      this._closeReason = options.reason;

    if (!this.isStorageStatePage)
      await this.instrumentation.onPageWillClose(this).catch(() => {});

    await this.screencast.handlePageOrContextClose();
    await this.delegate.stopMp4Recordings?.();

    if (this._lifecycle !== 'closing') {
      this._lifecycle = 'closing';
      // This might throw if the browser context containing the page closes
      // while we are trying to close the page.
      const closePage = this._customCloseHandler ?? (runBeforeUnload => this.delegate.closePage(runBeforeUnload));
      await closePage(false).catch(e => debugLogger.log('error', e));
    }
    await this.closedPromise;
  }

  setCustomCloseHandler(handler: ((runBeforeUnload: boolean) => Promise<void>) | undefined) {
    this._customCloseHandler = handler;
  }

  async runBeforeUnload(progress: Progress) {
    await progress.race(this._runBeforeUnload());
  }

  private async _runBeforeUnload() {
    // This might throw if the browser context containing the page closes
    // while we are trying to close the page.
    const closePage = this._customCloseHandler ?? (runBeforeUnload => this.delegate.closePage(runBeforeUnload));
    await closePage(true).catch(e => debugLogger.log('error', e));
  }

  isClosed(): boolean {
    return this._lifecycle === 'closed';
  }

  isClosedOrClosingOrCrashed() {
    return this._lifecycle !== 'open';
  }

  addWorker(workerId: string, worker: Worker) {
    this._workers.set(workerId, worker);
    this.emit(Page.Events.Worker, worker);
  }

  worker(workerId: string): Worker | undefined {
    return this._workers.get(workerId);
  }

  removeWorker(workerId: string) {
    const worker = this._workers.get(workerId);
    if (!worker)
      return;
    this.frameManager.webSockets.clear(worker);
    worker.didClose();
    this._workers.delete(workerId);
  }

  clearWorkers(error?: TargetClosedError) {
    for (const [workerId, worker] of this._workers) {
      this.frameManager.webSockets.clear(worker);
      worker.didClose(error);
      this._workers.delete(workerId);
    }
  }

  async setFileChooserInterceptedBy(progress: Progress, enabled: boolean, by: any): Promise<void> {
    await progress.race(this._setFileChooserInterceptedBy(enabled, by));
  }

  private async _setFileChooserInterceptedBy(enabled: boolean, by: any): Promise<void> {
    const wasIntercepted = this.fileChooserIntercepted();
    if (enabled)
      this._fileChooserInterceptedBy.add(by);
    else
      this._fileChooserInterceptedBy.delete(by);
    if (wasIntercepted !== this.fileChooserIntercepted())
      await this.delegate.updateFileChooserInterception();
  }

  fileChooserIntercepted() {
    return this._fileChooserInterceptedBy.size > 0;
  }

  frameNavigatedToNewDocument(frame: frames.Frame) {
    this.emit(Page.Events.InternalFrameNavigatedToNewDocument, frame);
    this.browserContext.emit(BrowserContext.Events.InternalFrameNavigatedToNewDocument, frame);
    const origin = frame.origin();
    if (origin)
      this.browserContext.addVisitedOrigin(origin);
    if (frame === this.mainFrame()) {
      if (this._consoleMessages.length > 0)
        (this._consoleMessages[this._consoleMessages.length - 1] as any)[navigationMarkSymbol] = true;
      if (this._pageErrors.length > 0)
        (this._pageErrors[this._pageErrors.length - 1] as any)[navigationMarkSymbol] = true;
    }
  }

  allInitScripts() {
    const bindings = [...this.browserContext._pageBindings.values(), ...this._pageBindings.values()].map(binding => binding.initScript);
    if (this.browserContext.bindingsInitScript)
      bindings.unshift(this.browserContext.bindingsInitScript);
    return [...bindings, ...this.browserContext.initScripts, ...this.initScripts];
  }

  getBinding(name: string) {
    return this._pageBindings.get(name) || this.browserContext._pageBindings.get(name);
  }

  async safeNonStallingEvaluateInAllFrames(expression: string, world: types.World, options: { throwOnJSErrors?: boolean } = {}) {
    await Promise.all(this.frames().map(async frame => {
      try {
        await frame.nonStallingEvaluateInExistingContext(expression, world);
      } catch (e) {
        if (options.throwOnJSErrors && js.isJavaScriptErrorInEvaluate(e))
          throw e;
      }
    }));
  }

  async setDockTile(image: Buffer) {
    await this.delegate.setDockTile(image);
  }

  async webStorageItems(progress: Progress, kind: 'local' | 'session'): Promise<{ name: string, value: string }[]> {
    const storage = `${kind}Storage`;
    return await this.mainFrame().evaluateExpression(progress, `(() => {
      const result = [];
      for (let i = 0; i < ${storage}.length; i++) {
        const name = ${storage}.key(i);
        if (name !== null)
          result.push({ name, value: ${storage}.getItem(name) ?? '' });
      }
      return result;
    })()`, { world: 'utility' });
  }

  async webStorageGetItem(progress: Progress, kind: 'local' | 'session', name: string): Promise<string | undefined> {
    const value = await this.mainFrame().evaluateExpression(progress, `${kind}Storage.getItem(${JSON.stringify(name)})`, { world: 'utility' });
    return value === null ? undefined : value;
  }

  async webStorageSetItem(progress: Progress, kind: 'local' | 'session', name: string, value: string): Promise<void> {
    await this.mainFrame().evaluateExpression(progress, `${kind}Storage.setItem(${JSON.stringify(name)}, ${JSON.stringify(value)})`, { world: 'utility' });
  }

  async webStorageRemoveItem(progress: Progress, kind: 'local' | 'session', name: string): Promise<void> {
    await this.mainFrame().evaluateExpression(progress, `${kind}Storage.removeItem(${JSON.stringify(name)})`, { world: 'utility' });
  }

  async webStorageClear(progress: Progress, kind: 'local' | 'session'): Promise<void> {
    await this.mainFrame().evaluateExpression(progress, `${kind}Storage.clear()`, { world: 'utility' });
  }
}

export const WorkerEvent = {
  Console: 'console',
  Close: 'close',
  WebSocket: 'websocket',
} as const;

export type WorkerEventMap = {
  [WorkerEvent.Console]: [message: ConsoleMessage];
  [WorkerEvent.Close]: [worker: Worker];
  [WorkerEvent.WebSocket]: [webSocket: network.WebSocket];
};

export class Worker extends SdkObject<WorkerEventMap> {
  static Events = WorkerEvent;

  readonly url: string;
  private _executionContextPromise = new ManualPromise<js.ExecutionContext>();
  private _workerScriptLoaded = false;
  existingExecutionContext: js.ExecutionContext | null = null;
  readonly openScope = new LongStandingScope();
  _closeReason: string | undefined;

  constructor(parent: SdkObject, url: string) {
    super(parent, 'worker');
    this.attribution.worker = this;
    this.url = url;
  }

  createExecutionContext(delegate: js.ExecutionContextDelegate) {
    this.existingExecutionContext = new js.ExecutionContext(this, delegate, 'worker');
    if (this._workerScriptLoaded)
      this._executionContextPromise.resolve(this.existingExecutionContext);
    return this.existingExecutionContext;
  }

  destroyExecutionContext(errorMessage: string) {
    if (this.existingExecutionContext)
      this.existingExecutionContext.contextDestroyed(errorMessage);
    this.existingExecutionContext = null;
    this._workerScriptLoaded = false;
    this._executionContextPromise = new ManualPromise<js.ExecutionContext>();
  }

  workerScriptLoaded() {
    this._workerScriptLoaded = true;
    if (this.existingExecutionContext)
      this._executionContextPromise.resolve(this.existingExecutionContext);
  }

  didClose(error?: TargetClosedError) {
    if (this.existingExecutionContext)
      this.existingExecutionContext.contextDestroyed(error?.message ?? 'Worker was closed');
    this.emit(Worker.Events.Close, this);
    this.openScope.close(error ?? new TargetClosedError(this.closeReason()));
  }

  async evaluateExpression(progress: Progress, expression: string, isFunction: boolean | undefined, arg: any): Promise<any> {
    return progress.race(js.evaluateExpression(await this._executionContext(progress), expression, { returnByValue: true, isFunction }, arg));
  }

  async evaluateExpressionHandle(progress: Progress, expression: string, isFunction: boolean | undefined, arg: any): Promise<any> {
    return progress.race(js.evaluateExpression(await this._executionContext(progress), expression, { returnByValue: false, isFunction }, arg));
  }

  private async _executionContext(progress: Progress): Promise<js.ExecutionContext> {
    // The worker may close before its execution context is ready.
    return await progress.race(this.openScope.race(this._executionContextPromise));
  }
}

export class PageBinding extends DisposableObject {
  static kBindingName = '__playwright__binding__';

  static createInitScript(browserContext: BrowserContext): InitScript {
    return new InitScript(browserContext, `
      (() => {
        const module = {};
        ${rawBindingsControllerSource.source}
        const property = '${kBindingsControllerProperty}';
        if (!globalThis[property])
          globalThis[property] = new (module.exports.BindingsController())(globalThis, '${PageBinding.kBindingName}');
      })();
    `);
  }

  readonly name: string;
  readonly playwrightFunction: frames.FunctionWithSource;
  readonly initScript: InitScript;
  readonly cleanupScript: string;
  forClient?: unknown;

  constructor(parent: BrowserContext | Page, name: string, playwrightFunction: frames.FunctionWithSource, noGlobal?: boolean) {
    super(parent);
    this.name = name;
    this.playwrightFunction = playwrightFunction;
    this.initScript = new InitScript(parent, `globalThis['${kBindingsControllerProperty}'].addBinding(${JSON.stringify(name)}, ${!!noGlobal})`);
    this.cleanupScript = `globalThis['${kBindingsControllerProperty}'].removeBinding(${JSON.stringify(name)})`;
  }

  static async dispatch(page: Page, payload: string, context: dom.FrameExecutionContext) {
    const { name, seq, serializedArgs } = JSON.parse(payload) as BindingPayload;
    try {
      assert(context.world);
      const binding = page.getBinding(name);
      if (!binding)
        throw new Error(`Function "${name}" is not exposed`);
      if (!Array.isArray(serializedArgs))
        throw new Error(`serializedArgs is not an array. This can happen when Array.prototype.toJSON is defined incorrectly`);
      const args = serializedArgs.map(a => parseEvaluationResultValue(a, [], [], nodeBase64));
      const result = await binding.playwrightFunction({ frame: context.frame, page, context: page.browserContext }, ...args);
      context.evaluateExpressionHandle(`arg => globalThis['${kBindingsControllerProperty}'].deliverBindingResult(arg)`, { isFunction: true }, { name, seq, result }).catch(e => debugLogger.log('error', e));
    } catch (error) {
      context.evaluateExpressionHandle(`arg => globalThis['${kBindingsControllerProperty}'].deliverBindingResult(arg)`, { isFunction: true }, { name, seq, error }).catch(e => debugLogger.log('error', e));
    }
  }

  override async dispose(): Promise<void> {
    await this.parent.removeExposedBinding(this);
  }
}

export class InitScript extends DisposableObject {
  readonly source: string;

  constructor(owner: BrowserContext | Page, source: string) {
    super(owner);
    this.source = `(() => {
      ${source}
    })();`;
  }

  async dispose() {
    await this.parent.removeInitScript(this);
  }
}

type AriaSnapshotOptions = { mode?: 'ai' | 'default', doNotRenderActive?: boolean, depth?: number, boxes?: boolean, strict?: boolean };

export async function ariaSnapshotJSONForFrame(progress: Progress, frame: frames.Frame, selector: string | undefined, options: AriaSnapshotOptions = {}): Promise<AriaSnapshotJSON> {
  return (await ariaSnapshotWithBaseURIForFrame(progress, frame, selector, options)).json;
}

export async function ariaSnapshotJSONForElement(progress: Progress, element: dom.ElementHandle, options: AriaSnapshotOptions) {
  const ariaOptions = { ...options, mode: options.mode ?? 'default' };
  const frameOffset = await frameOffsetForAriaSnapshot(progress, element._frame, options);
  return await progress.race(element.evaluateInUtility(([injected, element, { options, frameOffset }]) => injected.ariaSnapshotJSON(element, options, frameOffset), { options: ariaOptions, frameOffset }));
}

async function frameOffsetForAriaSnapshot(progress: Progress, frame: frames.Frame, options: AriaSnapshotOptions): Promise<types.Point> {
  if (!options.boxes || !frame.parentFrame())
    return { x: 0, y: 0 };
  try {
    using frameElement = await frame.frameElement(progress) as dom.ElementHandle<Element>;
    const box = await frameElement.boundingBox(progress);
    if (!box)
      return { x: 0, y: 0 };
    const offset = await progress.race(frameElement.evaluateInUtility(([injected, iframe]) => injected.getIFrameContentOffset(iframe), {}));
    if (offset === 'error:notconnected')
      return { x: 0, y: 0 };
    return { x: box.x + offset.left, y: box.y + offset.top };
  } catch (e) {
    debugLogger.log('error', e);
    return { x: 0, y: 0 };
  }
}

async function ariaSnapshotWithBaseURIForFrame(progress: Progress, frame: frames.Frame, selector: string | undefined, options: AriaSnapshotOptions, isChildSnapshot = false): Promise<{ json: AriaSnapshotJSON, baseURI: string }> {
  const documentRootSelector = 'body,frameset,:root:not(html)';
  const snapshot = await frame.retryWithProgressAndTimeouts(progress, [1000, 2000, 4000, 8000], async (progress, continuePolling) => {
    try {
      // Note: the resolved frame might differ from the original |frame|.
      // See https://developer.mozilla.org/en-US/docs/Web/API/Document/body for body/frameset explanation.
      // Non-strict, because pages with nested framesets have multiple "frameset" elements.
      const target = { selector: selector || documentRootSelector, strict: options.strict ?? !!selector };
      const resolvedFrames = await progress.race(frame.selectors.resolveFramesForSelector(target));
      // Lazy frames may have no execution context until they start loading. Still wait for the frames that are loading.
      if (isChildSnapshot && resolvedFrames.some(({ frame, info }) => !frame.url() && !frame.existingContext(info.world) && !frame.pendingDocument()))
        return undefined;
      const frameOffsets: Record<number, types.Point> = {};
      for (const { frame: resolvedFrame } of resolvedFrames)
        frameOffsets[resolvedFrame.seq] = await frameOffsetForAriaSnapshot(progress, resolvedFrame, options);
      const resolved = await progress.race(frame.selectors.callOnSelector({ ...target, resolvedFrames }, ({ injected, elements }, { ariaOptions, frameOffsets }) => {
        return injected.ariaSnapshotJSON(elements[0], ariaOptions, frameOffsets[injected.frameSeq]);
      }, {
        ariaOptions: { ...options, mode: options.mode ?? 'default' },
        frameOffsets,
      }));
      if (!resolved) {
        if (selector)
          throw new NonRecoverableDOMError(`Selector "${selector}" does not match any element`);
        // Retry only for the main frame "body" being absent, so that `page.ariaSnapshotJSON()` does not fail.
        return continuePolling;
      }
      return { ...resolved.result, resolvedFrame: resolved.frame };
    } catch (e) {
      if (frame.isNonRetriableError(e))
        throw e;
      return continuePolling;
    }
  });
  if (!snapshot)
    return { json: [], baseURI: '' };

  // Only fetch child snapshots for iframes rendered above the depth limit.
  const renderedIframeRefs = snapshot.iframeRefs.filter(ref => ref in snapshot.iframeDepths && (options.depth === undefined || snapshot.iframeDepths[ref] < options.depth));
  const childSnapshotPromises = renderedIframeRefs.map(async ref => {
    const childDepth = options.depth !== undefined ? options.depth - snapshot.iframeDepths[ref] - 1 : undefined;
    // Non-strict, because child frameset documents have multiple "frameset" elements.
    const frameRootSelector = `aria-ref=${ref} >> internal:control=enter-frame >> ${documentRootSelector}`;
    try {
      return await ariaSnapshotWithBaseURIForFrame(progress, snapshot.resolvedFrame, frameRootSelector, { ...options, depth: childDepth, strict: false }, true);
    } catch {
      return undefined;
    }
  });
  const childSnapshots = await Promise.all(childSnapshotPromises);

  const mergeIframeChildren = (node: AriaNodeJSON | string) => {
    if (typeof node === 'string')
      return;
    if (node.role === 'iframe' && typeof node.ref === 'string') {
      const childSnapshot = childSnapshots[renderedIframeRefs.indexOf(node.ref)];
      if (childSnapshot?.baseURI && options.mode === 'ai')
        node.baseURI = childSnapshot.baseURI;
      if (childSnapshot?.json.length || !renderedIframeRefs.includes(node.ref))
        delete node.text;
      if (childSnapshot?.json.length)
        node.children = childSnapshot.json;
      return;
    }
    (node.children || []).forEach(mergeIframeChildren);
  };
  snapshot.json.forEach(mergeIframeChildren);
  return { json: snapshot.json, baseURI: snapshot.baseURI };
}

function ensureArrayLimit<T>(array: T[], limit: number): T[] {
  if (array.length > limit)
    return array.splice(0, limit / 10);
  return [];
}
