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

import React, { useState } from 'react';

// The settings of the user apply to each client. A client changes them for itself with its options.
export type Settings = {
  tabGroup: boolean;
  closeTabsOnDisconnect: boolean;
};

const STORAGE_KEY = 'settings';
const defaultSettings: Settings = { tabGroup: true, closeTabsOnDisconnect: false };

const descriptions: { name: keyof Settings, title: string, subtitle: string }[] = [
  {
    name: 'tabGroup',
    title: 'Group the tabs of a client',
    subtitle: 'The tabs of a client are in a tab group that has its name. A client can turn this off for itself.',
  },
  {
    name: 'closeTabsOnDisconnect',
    title: 'Close the tabs of a client when it disconnects',
    subtitle: 'This includes the tabs that you picked for the client. A client can turn this on for itself.',
  },
];

export function getSettings(): Settings {
  try {
    return { ...defaultSettings, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') };
  } catch {
    return defaultSettings;
  }
}

export const SettingsSection: React.FC = () => {
  const [settings, setSettings] = useState<Settings>(getSettings);

  const toggle = (name: keyof Settings) => {
    const changed = { ...settings, [name]: !settings[name] };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(changed));
    setSettings(changed);
  };

  return (
    <div className='card'>
      <div className='card-header'>
        <div>
          <h2 className='card-title'>Settings</h2>
          <div className='muted'>The settings apply to the clients that connect after the change.</div>
        </div>
      </div>
      <div className='list'>
        {descriptions.map(({ name, title, subtitle }) => (
          <label className='tab-item clickable setting' key={name}>
            <input type='checkbox' className='tab-checkbox' checked={settings[name]} onChange={() => toggle(name)} />
            <div className='tab-content'>
              <div className='tab-title'>{title}</div>
              <div className='tab-url'>{subtitle}</div>
            </div>
          </label>
        ))}
      </div>
    </div>
  );
};
