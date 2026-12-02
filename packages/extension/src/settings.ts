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

// The settings of the user apply to each client. A client changes them for itself with its options.
export type Settings = {
  tabGroup: boolean;
  closeTabsOnDisconnect: boolean;
};

const STORAGE_KEY = 'settings';
const defaultSettings: Settings = { tabGroup: true, closeTabsOnDisconnect: false };

function withDefaults(stored: unknown): Settings {
  return { ...defaultSettings, ...stored as Partial<Settings> };
}

export async function loadSettings(): Promise<Settings> {
  const { [STORAGE_KEY]: stored } = await chrome.storage.local.get(STORAGE_KEY);
  return withDefaults(stored);
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: settings });
}

// The copy of the settings in the service worker. It follows the changes that the manage page makes.
export class SettingsStore {
  readonly ready: Promise<void>;
  current = defaultSettings;
  onChange?: () => void;

  constructor() {
    this.ready = loadSettings().then(settings => {
      this.current = settings;
    });
    chrome.storage.local.onChanged.addListener(async changes => {
      if (!changes[STORAGE_KEY])
        return;
      await this.ready;
      this.current = withDefaults(changes[STORAGE_KEY].newValue);
      this.onChange?.();
    });
  }

  // The tabs of a client close when the client or the user asks for it.
  closesTabs(clientOption: boolean): boolean {
    return clientOption || this.current.closeTabsOnDisconnect;
  }
}
