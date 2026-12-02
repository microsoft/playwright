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

import React, { useEffect, useState } from 'react';
import { loadSettings, saveSettings } from '../settings';

import type { Settings } from '../settings';

const descriptions: { name: keyof Settings, title: string, subtitle: string }[] = [
  {
    name: 'tabGroup',
    title: 'Group the tabs of a client',
    subtitle: 'The tabs of a client are in a tab group that has its name. When off, the tab groups of the clients go away. A client can turn this off for itself.',
  },
  {
    name: 'closeTabsOnDisconnect',
    title: 'Close the tabs of a client when it disconnects',
    subtitle: 'This includes the tabs that you picked for the client. A client can turn this on for itself.',
  },
];

export const SettingsSection: React.FC = () => {
  const [settings, setSettings] = useState<Settings>();

  useEffect(() => {
    void loadSettings().then(setSettings);
  }, []);

  if (!settings)
    return null;

  const toggle = (name: keyof Settings) => {
    const changed = { ...settings, [name]: !settings[name] };
    setSettings(changed);
    void saveSettings(changed);
  };

  return (
    <div className='card'>
      <div className='card-header'>
        <div>
          <h2 className='card-title'>Settings</h2>
          <div className='muted'>A change applies at once, also to the clients that are connected.</div>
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
