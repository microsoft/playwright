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

import { loadProjectHook } from './loadUtils';
import { webServerPluginsForProject } from '../plugins/webServerPlugin';
import { serializeError } from '../util';

import type { TestRun } from './tasks';
import type { config as commonConfig } from '../common';

// Web servers and setup scripts of a single project. Tests of this project,
// and of the projects that depend on it, run between setup() and teardown().
export class ProjectEnvironment {
  private _testRun: TestRun;
  private _project: commonConfig.FullProjectInternal;
  // Teardown runs these steps starting from the last one.
  private _teardownSteps: (() => Promise<void>)[] = [];
  private _teardownPromise: Promise<void> | undefined;

  constructor(testRun: TestRun, project: commonConfig.FullProjectInternal) {
    this._testRun = testRun;
    this._project = project;
  }

  // Starts web servers, then runs setup scripts. Reports the error and returns false upon failure.
  async setup(): Promise<boolean> {
    try {
      await this._setup();
      return !this._teardownPromise;
    } catch (e) {
      // Teardown in the middle of setup fails the setup, for example when the test run is stopped.
      if (!this._teardownPromise)
        this._reportError(e);
      return false;
    }
  }

  private async _setup() {
    const { project, fullConfig } = this._project;

    for (const webServer of webServerPluginsForProject(project)) {
      if (this._teardownPromise)
        return;
      // Teardown is safe before and during setup, so that it can stop a server that is starting.
      this._teardownSteps.push(async () => { await webServer.teardown?.(); });
      await webServer.setup?.(fullConfig.config, fullConfig.configDir, this._testRun.reporter);
    }

    if (this._teardownPromise)
      return;

    // Teardown scripts run once the servers are up, even when a setup script fails.
    // They run in the declared order, after the functions that setup scripts return.
    for (const file of [...this._project.teardownScripts].reverse()) {
      this._teardownSteps.push(async () => {
        const teardownScript = await loadProjectHook(fullConfig, file);
        await teardownScript(fullConfig.config, project);
      });
    }

    for (const file of this._project.setupScripts) {
      if (this._teardownPromise)
        return;
      const setupScript = await loadProjectHook(fullConfig, file);
      const result = await setupScript(fullConfig.config, project);
      if (typeof result === 'function')
        this._teardownSteps.push(async () => { await result(); });
    }
  }

  // Runs teardown once. Safe to call many times, and while setup is in progress.
  teardown(): Promise<void> {
    if (!this._teardownPromise)
      this._teardownPromise = this._teardown();
    return this._teardownPromise;
  }

  private async _teardown() {
    while (this._teardownSteps.length) {
      const step = this._teardownSteps.pop()!;
      try {
        await step();
      } catch (e) {
        this._reportError(e);
      }
    }
  }

  private _reportError(e: unknown) {
    this._testRun.hasProjectErrors = true;
    this._testRun.reporter.onError?.(serializeError(e as Error));
  }
}
