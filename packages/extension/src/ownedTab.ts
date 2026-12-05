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


import type { ClientSession } from './clientSession';

const NON_DEBUGGABLE_SCHEMES = ['chrome:', 'edge:', 'devtools:'];

export function isDebuggableUrl(url: string | undefined): boolean {
  return !NON_DEBUGGABLE_SCHEMES.some(scheme => url?.startsWith(scheme));
}

export class OwnedTab {
  readonly tabId: number;
  readonly session: ClientSession;
  private _announced: boolean;
  private _attached = false;
  private _disposed = false;
  private _detachCount = 0;
  private _navigationCount = 0;
  private _lastDebuggerChange: Promise<unknown> = Promise.resolve();

  constructor(tab: chrome.tabs.Tab, session: ClientSession, announce: boolean) {
    this.tabId = tab.id!;
    this.session = session;
    this._announced = !announce;
  }

  get attached(): boolean {
    return this._attached;
  }

  async attach(requiredVersion: string): Promise<void> {
    await this._serialize(async () => {
      if (this._attached)
        return;
      const detachCount = this._detachCount;
      const navigationCount = this._navigationCount;
      try {
        await this._attachDebugger(requiredVersion);
      } catch (error) {
        // The session has no target for the tab. The next navigation announces the tab again.
        this._announced = false;
        // A navigation during the attach did not announce the tab, because the tab was announced at that time.
        if (this._navigationCount !== navigationCount)
          void this._announceAgain();
        throw error;
      }
      if (this._disposed) {
        await detachDebugger(this.tabId);
        throw new Error(`Tab ${this.tabId} is not owned by this client`);
      }
      // Chrome can detach the debugger at once, and its detach event can come before the response to the attach.
      if (this._detachCount !== detachCount)
        throw new Error(`Tab ${this.tabId} is detached`);
      this._setAttached(true);
    });
  }

  async sendCommand(cdpSessionId: string | undefined, method: string, params?: { [key: string]: unknown }): Promise<unknown> {
    const target = cdpSessionId ? { tabId: this.tabId, sessionId: cdpSessionId } : { tabId: this.tabId };
    try {
      return await chrome.debugger.sendCommand(target, method, params);
    } catch (error) {
      await this._reportIfRefused();
      throw error;
    }
  }

  // Gives false when Chrome refuses to detach the debugger. The debugger then stays attached to the tab.
  async dispose(): Promise<boolean> {
    this._disposed = true;
    return await this._serialize(async () => {
      if (this._attached)
        this._setAttached(false);
      // The detach is also for a debugger that Chrome refused to detach before.
      return await detachDebugger(this.tabId) !== 'refused';
    });
  }

  didNavigate(tab: chrome.tabs.Tab): void {
    this._navigationCount++;
    // Chrome resets the badge of a tab on navigation.
    if (this._attached)
      showBadge(this.tabId, true);
    this.announce(tab);
  }

  didReceiveDebuggerEvent(source: chrome.debugger.DebuggerSession, method: string, params?: object): void {
    if (this._attached)
      this.session.cdpEvent(source, method, params);
  }

  didDetachDebugger(reason: string): void {
    this._detachCount++;
    this._setAttached(false);
    this.session.tabDetached(this.tabId);
    // Chrome reports target_closed for a tab that stays open, for example when a subframe goes to an unknown scheme.
    if (reason === 'target_closed')
      void this._announceAgain();
  }

  // The session attaches the debugger again at once, and the client gets the tab as a new target.
  // The attach fails for a closed tab, and for a tab with a frame that extensions cannot debug.
  private async _announceAgain(): Promise<void> {
    const tab = await chrome.tabs.get(this.tabId).catch(() => undefined);
    if (tab && !this._disposed)
      this.announce(tab);
  }

  // For a tab with a frame that extensions cannot debug, Chrome can keep the debugger attached and refuse all its commands.
  // Chrome sends no event for that, so the session gets the detach here. This is a Chrome bug: https://crbug.com/593522830.
  private async _reportIfRefused(): Promise<void> {
    if (!this._attached)
      return;
    const refused = await chrome.debugger.sendCommand({ tabId: this.tabId }, 'Target.getTargetInfo').then(() => false, () => true);
    if (!refused || !this._attached)
      return;
    this._setAttached(false);
    this.session.tabDetached(this.tabId);
    // Chrome refuses the detach too, while the frame is there. The debugger then stays attached until the next attach.
    await this._serialize(() => detachDebugger(this.tabId));
  }

  // The debugger is attached to each tab that is announced to the client.
  announce(tab: chrome.tabs.Tab): void {
    if (this._announced || !isDebuggableUrl(tab.url))
      return;
    this._announced = true;
    this.session.tabClaimed(tab);
  }

  private _setAttached(attached: boolean): void {
    this._attached = attached;
    // A detached tab is announced again when the client can attach to it.
    if (!attached)
      this._announced = false;
    showBadge(this.tabId, attached);
  }

  private async _attachDebugger(requiredVersion: string): Promise<void> {
    try {
      await chrome.debugger.attach({ tabId: this.tabId }, requiredVersion);
    } catch (error) {
      // The attach fails when a debugger that Chrome refused to detach is there (https://crbug.com/593522830).
      // No client has it, so it goes first.
      if (await detachDebugger(this.tabId) !== 'detached')
        throw error;
      await chrome.debugger.attach({ tabId: this.tabId }, requiredVersion);
    }
  }

  // The attach and the detach of the debugger run one at a time, in the order of their causes.
  private _serialize<T>(change: () => Promise<T>): Promise<T> {
    const result = this._lastDebuggerChange.then(change);
    this._lastDebuggerChange = result.catch(() => {});
    return result;
  }
}

// Chrome refuses the detach for a tab with a frame that extensions cannot debug. The debugger then stays attached to the tab.
// This is a Chrome bug: https://crbug.com/593522830.
export async function detachDebugger(tabId: number): Promise<'detached' | 'notAttached' | 'refused'> {
  try {
    await chrome.debugger.detach({ tabId });
    return 'detached';
  } catch (error: any) {
    // Chrome gives the cause only as text.
    return error.message.includes('not attached') ? 'notAttached' : 'refused';
  }
}

// A new service worker has no clients, so the debuggers that the previous one left attached have no owner.
export async function detachDebuggersOfPreviousServiceWorker(): Promise<void> {
  const targets = await chrome.debugger.getTargets();
  await Promise.all(targets.map(async ({ tabId, attached }) => {
    if (tabId === undefined || !attached)
      return;
    // The detach fails for the debugger of another tool, which stays attached.
    await chrome.debugger.detach({ tabId }).then(() => showBadge(tabId, false), () => {});
  }));
}

function showBadge(tabId: number, attached: boolean): void {
  const updates = attached ? [
    chrome.action.setBadgeText({ tabId, text: '✓' }),
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#4CAF50' }),
    chrome.action.setTitle({ tabId, title: 'Connected to Playwright client' }),
  ] : [
    chrome.action.setBadgeText({ tabId, text: '' }),
    chrome.action.setTitle({ tabId, title: '' }),
  ];
  // The tab can be closed already.
  void Promise.all(updates).catch(() => {});
}
