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

import fs from 'fs';
import path from 'path';

import { test, expect } from './harness';
import { extensionId } from './extension-fixtures';

test('attach --extension', async ({ user, cli, browserWithExtension, server }) => {
  const connectPage = user.waitForConnectPage();
  const attached = cli(['attach', '--extension=chromium'], { env: { PWTEST_EXTENSION_USER_DATA_DIR: browserWithExtension.userDataDir } });
  await user.allow(await connectPage);

  {
    const { output } = await attached;
    expect(output).toContain(`### Page`);
    expect(output).toContain(`- Page URL: about:blank`);
  }

  // Without a profile directory, the connect page opens in the Default profile.
  expect(await browserWithExtension.chromeStubArgs()).toEqual([[
    `--user-data-dir=${browserWithExtension.userDataDir}`,
    '--profile-directory=Default',
    expect.stringContaining(`chrome-extension://${extensionId}/connect.html?`),
  ]]);

  {
    // The session has the name of the browser channel.
    const { output } = await cli(['-s=chromium', 'goto', server.HELLO_WORLD]);
    expect(output).toContain(`### Page`);
    expect(output).toContain(`- Page URL: ${server.HELLO_WORLD}`);
    expect(output).toContain(`- Page Title: Title`);
  }
});

test('attach --extension gives the name and the color of the session to the tab group', async ({ user, cli, browserWithExtension }) => {
  const connectPage = user.waitForConnectPage();
  const attached = cli(['attach', '--extension=chromium', '--session=my session', '--session-color=red'], {
    env: { PWTEST_EXTENSION_USER_DATA_DIR: browserWithExtension.userDataDir },
  });
  await user.allow(await connectPage);
  await attached;

  await cli(['--session=my session', 'goto', user.urlOf('Alpha')]);
  await expect.poll(user.groups).toEqual([{ title: 'my session', color: 'red', tabs: ['Alpha'] }]);
});

test('attach --cdp with an extension URL opens the connect page in that profile', async ({ user, cli, browserWithExtension }) => {
  await fs.promises.mkdir(path.join(browserWithExtension.userDataDir, 'Profile 1', 'Extensions', extensionId), { recursive: true });

  const connectPage = user.waitForConnectPage();
  const attached = cli(['attach', '--cdp=extension://chromium/Profile 1'], {
    env: { PWTEST_EXTENSION_USER_DATA_DIR: browserWithExtension.userDataDir },
  });
  await user.allow(await connectPage);
  await attached;

  expect(await browserWithExtension.chromeStubArgs()).toEqual([[
    `--user-data-dir=${browserWithExtension.userDataDir}`,
    '--profile-directory=Profile 1',
    expect.stringContaining(`chrome-extension://${extensionId}/connect.html?`),
  ]]);
});

test('detach --close-tabs closes the tabs of the session', async ({ user, cli, browserWithExtension }) => {
  await user.openTab('Alpha');
  const userTabs = await user.tabs();

  const connectPage = user.waitForConnectPage();
  const attached = cli(['attach', '--extension=chromium', '--session=work'], {
    env: { PWTEST_EXTENSION_USER_DATA_DIR: browserWithExtension.userDataDir },
  });
  await user.allow(await connectPage);
  await attached;

  await cli(['--session=work', 'goto', user.urlOf('Beta')]);
  await cli(['--session=work', 'tab-new', user.urlOf('Gamma')]);
  await expect.poll(user.groups).toEqual([{ title: 'work', color: 'green', tabs: ['Beta', 'Gamma'] }]);

  const { output } = await cli(['--session=work', 'detach', '--close-tabs']);
  expect(output).toContain(`Browser 'work' detached`);
  await expect.poll(() => user.tabs()).toEqual(userTabs);
  expect(await user.groups()).toEqual([]);
});

test('detach --close-created-tabs closes only created tabs that are not kept', async ({ user, cli, browserWithExtension }) => {
  await user.openTab('Alpha');

  const connectPage = user.waitForConnectPage();
  const attached = cli(['attach', '--extension=chromium', '--session=work'], {
    env: { PWTEST_EXTENSION_USER_DATA_DIR: browserWithExtension.userDataDir },
  });
  await user.allow(await connectPage, { tabs: ['Alpha'] });
  await attached;

  // Beta is temporary, Gamma is a result tab that the client keeps.
  await cli(['--session=work', 'tab-new', user.urlOf('Beta')]);
  await cli(['--session=work', 'tab-new', user.urlOf('Gamma')]);
  await cli(['--session=work', 'tab-keep']);
  await expect.poll(user.groups).toEqual([{ title: 'work', color: 'green', tabs: ['Alpha', 'Beta', 'Gamma'] }]);

  const { output } = await cli(['--session=work', 'detach', '--close-created-tabs']);
  expect(output).toContain(`Browser 'work' detached`);
  await expect.poll(() => user.tabs()).toEqual(expect.arrayContaining(['Alpha', 'Gamma']));
  expect(await user.tabs()).not.toContain('Beta');
  await expect.poll(user.groups).toEqual([{ title: 'work', color: 'grey', tabs: ['Alpha', 'Gamma'] }]);
});

test('detach --close-created-tabs leaves a created tab that the user dragged out', async ({ user, cli, browserWithExtension }) => {
  await user.openTab('Alpha');

  const connectPage = user.waitForConnectPage();
  const attached = cli(['attach', '--extension=chromium', '--session=work'], {
    env: { PWTEST_EXTENSION_USER_DATA_DIR: browserWithExtension.userDataDir },
  });
  await user.allow(await connectPage, { tabs: ['Alpha'] });
  await attached;

  await cli(['--session=work', 'tab-new', user.urlOf('Beta')]);
  await cli(['--session=work', 'tab-new', user.urlOf('Gamma')]);
  await expect.poll(user.groups).toEqual([{ title: 'work', color: 'green', tabs: ['Alpha', 'Beta', 'Gamma'] }]);
  await user.dragOutOfGroup('Beta');

  const { output } = await cli(['--session=work', 'detach', '--close-created-tabs']);
  expect(output).toContain(`Browser 'work' detached`);
  await expect.poll(() => user.tabs()).toEqual(expect.arrayContaining(['Alpha', 'Beta']));
  expect(await user.tabs()).not.toContain('Gamma');
});

test('detach --close-created-tabs closes the bootstrap blank tab', async ({ user, cli, browserWithExtension }) => {
  const userTabs = await user.tabs();

  const connectPage = user.waitForConnectPage();
  const attached = cli(['attach', '--extension=chromium', '--session=work'], {
    env: { PWTEST_EXTENSION_USER_DATA_DIR: browserWithExtension.userDataDir },
  });
  await user.allow(await connectPage);
  await attached;

  const { output } = await cli(['--session=work', 'detach', '--close-created-tabs']);
  expect(output).toContain(`Browser 'work' detached`);
  await expect.poll(() => user.tabs()).toEqual(userTabs);
  expect(await user.groups()).toEqual([]);
});

test('attach --extension --no-tab-group leaves the tab where the user has it', async ({ user, cli, browserWithExtension }) => {
  await user.openTab('Alpha');
  await user.dragIntoNewGroup('Alpha', 'My tabs');

  const connectPage = user.waitForConnectPage();
  const attached = cli(['attach', '--extension=chromium', '--no-tab-group'], {
    env: { PWTEST_EXTENSION_USER_DATA_DIR: browserWithExtension.userDataDir },
  });
  await user.allow(await connectPage, { tabs: ['Alpha'] });

  expect((await attached).output).toContain(`- Page Title: Alpha`);
  expect(await user.tab('Alpha')).toEqual({ group: 'My tabs', badge: '✓' });
});
