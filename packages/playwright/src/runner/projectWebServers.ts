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

import { webServerPluginsForProject } from '../plugins/webServerPlugin';

import type { Env } from './dispatcher';
import type { Task } from './taskRunner';
import type { TestRun } from './tasks';
import type { config as commonConfig } from '../common';
import type { TestRunnerPlugin } from '../plugins';

// Servers that have the same address.
type ServerGroup = {
  plugins: TestRunnerPlugin[];
  // The number of projects that use the address.
  userCount: number;
  lastSetup: Promise<void>;
  stopped: Promise<void> | undefined;
  // Variables that the servers have produced.
  env: Env;
};

// Web servers of all projects in a test run. Projects that run at the same time can use the same server
// with the `reuseExistingServer` option. So servers with the same address start one after another,
// and all of them stay up until every project that uses the address is torn down.
export class ProjectWebServers {
  private _groups = new Map<string, ServerGroup>();

  createSetupTasks({ project, fullConfig }: commonConfig.FullProjectInternal, env: Env): Task<TestRun>[] {
    return webServerPluginsForProject(project, env).map((plugin, index) => {
      const { url, port } = project.webServer[index];
      const address = url ? new URL(url).origin : (port ? `http://localhost:${port}` : undefined);
      let group: ServerGroup | undefined;
      let isTornDown = false;
      return {
        title: 'project web server',
        setup: async ({ reporter, forceStopped }) => {
          void forceStopped.then(() => plugin.teardown?.());
          while (address && this._groups.get(address)?.stopped)
            await this._groups.get(address)!.stopped;
          if (isTornDown)
            return;
          group = (address && this._groups.get(address)) || { plugins: [], userCount: 0, lastSetup: Promise.resolve(), stopped: undefined, env: {} };
          if (address)
            this._groups.set(address, group);
          ++group.userCount;

          const { plugins, lastSetup, env: groupEnv } = group;
          const setup = async () => {
            await lastSetup;
            if (isTornDown)
              return;
            plugins.push(plugin);
            Object.assign(env, groupEnv);
            const startingEnv = { ...env };
            await plugin.setup?.(fullConfig.config, fullConfig.configDir, reporter);
            for (const name of Object.keys(env)) {
              if (env[name] !== startingEnv[name])
                groupEnv[name] = env[name];
            }
          };
          const result = setup();
          group.lastSetup = result.catch(() => {});
          await result;
        },
        teardown: async () => {
          isTornDown = true;
          if (!group || --group.userCount)
            return;
          const { plugins } = group;
          const stop = async () => {
            for (const plugin of [...plugins].reverse())
              await plugin.teardown?.();
          };
          const result = stop();
          group.stopped = result.catch(() => {}).then(() => {
            if (address)
              this._groups.delete(address);
          });
          await result;
        },
      };
    });
  }
}
