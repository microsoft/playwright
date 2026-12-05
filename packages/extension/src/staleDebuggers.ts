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

import { ChromeListeners } from './chromeListeners';
import { detachDebugger } from './ownedTab';

// Chrome refuses to detach the debugger from a tab with a frame that extensions cannot debug.
// The debugger then stays attached to a tab that no client owns. This class detaches it when the tab changes.
// This is a Chrome bug: https://crbug.com/593522830. This class can go when Chrome has the fix.
export class StaleDebuggers {
  private _tabIds = new Set<number>();
  // These listeners are on also when no client is connected.
  private _listeners = new ChromeListeners();

  constructor() {
    this._listeners.add(chrome.tabs.onUpdated, tabId => void this._detach(tabId));
    this._listeners.add(chrome.tabs.onRemoved, tabId => this.delete(tabId));
  }

  async add(tabId: number): Promise<void> {
    this._tabIds.add(tabId);
    this._listeners.setEnabled(true);
    // No event comes for a tab that is closed already.
    if (!await chrome.tabs.get(tabId).catch(() => undefined))
      this.delete(tabId);
  }

  delete(tabId: number): void {
    this._tabIds.delete(tabId);
    this._listeners.setEnabled(this._tabIds.size > 0);
  }

  private async _detach(tabId: number): Promise<void> {
    if (this._tabIds.has(tabId) && await detachDebugger(tabId) !== 'refused')
      this.delete(tabId);
  }
}
