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
import { debugLogger } from '@utils/debugLogger';
import { Worker } from '../page';
import { createHandle, CRExecutionContext } from './crExecutionContext';
import { CRNetworkManager } from './crNetworkManager';
import { BrowserContext } from '../browserContext';
import * as network from '../network';
import { ConsoleMessage } from '../console';
import { stackTraceToLocation } from './crProtocolHelper';
import { calculateUserAgentMetadata, emulateTimezone } from './crPage';

import type { CRBrowserContext } from './crBrowser';
import type { CRSession } from './crConnection';
import type { Protocol } from './protocol';

export class CRServiceWorker extends Worker {
  readonly browserContext: CRBrowserContext;
  readonly webSockets = new network.WebSocketManager(this, webSocket => this.emit(Worker.Events.WebSocket, webSocket));
  private readonly _networkManager?: CRNetworkManager;
  private _session: CRSession;

  constructor(browserContext: CRBrowserContext, session: CRSession, url: string) {
    super(browserContext, url);
    this._session = session;
    this.browserContext = browserContext;
    if (!process.env.PLAYWRIGHT_DISABLE_SERVICE_WORKER_NETWORK)
      this._networkManager = new CRNetworkManager(null, this);

    session.on('Inspector.targetCrashed', () => this.destroyExecutionContext('Service worker restarted'));

    session.on('Runtime.executionContextCreated', (event: Protocol.Runtime.executionContextCreatedPayload) => {
      this.createExecutionContext(new CRExecutionContext(session, event.context));
      if (this.browserContext._browser.majorVersion() < 143)
        this.workerScriptLoaded();
    });

    if (this.browserContext._browser.majorVersion() >= 143)
      session.on('Inspector.workerScriptLoaded', () => this.workerScriptLoaded());

    if (this._networkManager && this._isNetworkInspectionEnabled()) {
      void this.updateRequestInterception();
      void this.updateExtraHTTPHeaders();
      void this.updateHttpCredentials();
      void this.updateOffline();
      void this.updateUserAgent();
      this._networkManager.addSession(session, undefined, true /* isMain */).catch(() => {});
    }

    session.on('Runtime.consoleAPICalled', event => {
      if (!this.existingExecutionContext || process.env.PLAYWRIGHT_DISABLE_SERVICE_WORKER_CONSOLE)
        return;
      const args = event.args.map(o => createHandle(this.existingExecutionContext!, o));
      const message = new ConsoleMessage(null, this, event.type, undefined, args, stackTraceToLocation(event.stackTrace), event.timestamp);
      this.browserContext.emit(BrowserContext.Events.Console, message);
    });

    session.send('Runtime.enable', {}).catch(e => {});
    void session._sendMayFail('Runtime.setMaxCallStackSizeToCapture', { size: 10 });
    if (browserContext._options.timezoneId)
      emulateTimezone(session, browserContext._options.timezoneId).catch(error => debugLogger.log('error', error));
    session.send('Runtime.runIfWaitingForDebugger').catch(e => {});
    session.on('Inspector.targetReloadedAfterCrash', () => {
      // Resume service worker after restart.
      void session._sendMayFail('Runtime.runIfWaitingForDebugger', {});
    });
  }

  override didClose() {
    this._networkManager?.removeSession(this._session);
    this._session.dispose();
    this.webSockets.clear();
    super.didClose();
  }

  async updateOffline(): Promise<void> {
    if (!this._isNetworkInspectionEnabled())
      return;
    await this._networkManager?.setOffline(!!this.browserContext._options.offline).catch(() => {});
  }

  async updateHttpCredentials(): Promise<void> {
    if (!this._isNetworkInspectionEnabled())
      return;
    await this._networkManager?.authenticate(this.browserContext._options.httpCredentials, this.browserContext.proxyCredentials()).catch(() => {});
  }

  async updateExtraHTTPHeaders(): Promise<void> {
    if (!this._isNetworkInspectionEnabled())
      return;
    await this._networkManager?.setExtraHTTPHeaders(this.browserContext._options.extraHTTPHeaders || []).catch(() => {});
  }

  async updateUserAgent(): Promise<void> {
    const options = this.browserContext._options;
    await this._session.send('Emulation.setUserAgentOverride', {
      userAgent: options.userAgent || '',
      acceptLanguage: options.locale,
      userAgentMetadata: calculateUserAgentMetadata(options),
    }).catch(() => {});
  }

  async updateRequestInterception(): Promise<void> {
    if (!this._isNetworkInspectionEnabled())
      return;
    await this._networkManager?.setRequestInterception(this.needsRequestInterception()).catch(() => {});
  }

  needsRequestInterception(): boolean {
    return this._isNetworkInspectionEnabled() && this.browserContext.requestInterceptors.length > 0;
  }

  reportRequestFinished(request: network.Request, response: network.Response | null) {
    this.browserContext.emit(BrowserContext.Events.RequestFinished, { request, response });
  }

  requestFailed(request: network.Request, _canceled: boolean) {
    this.browserContext.emit(BrowserContext.Events.RequestFailed, request);
  }

  requestReceivedResponse(response: network.Response) {
    this.browserContext.emit(BrowserContext.Events.Response, response);
  }

  requestStarted(request: network.Request, route?: network.RouteDelegate) {
    this.browserContext.emit(BrowserContext.Events.Request, request);
    if (route)
      new network.Route(request, route).handle(this.browserContext.requestInterceptors);
  }

  private _isNetworkInspectionEnabled(): boolean {
    return this.browserContext._options.serviceWorkers !== 'block';
  }
}
