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

import { ManualPromise } from '@isomorphic/manualPromise';
import { monotonicTime } from '@isomorphic/time';
import { raceAgainstDeadline } from '@isomorphic/timeoutRunner';
import { gracefullyCloseAll } from '@utils/processLauncher';

import { configLoader, ipc, processRunner, ProcessRunner, transform } from '../common';
import { serializeError } from '../util';

import type { config as commonConfig } from '../common';

// When the test run is stopped, a setup script that is still running gets this much time to finish.
const kFinishSetupTimeout = 5000;

// Runs setup and teardown scripts of a single project. The process stays alive between them,
// to call the functions that setup scripts return.
export class ProjectScriptsMain extends ProcessRunner {
  private _params: ipc.ProjectScriptsInitParams;
  private _projectPromise: Promise<commonConfig.FullProjectInternal> | undefined;
  // Results of the setup scripts, including the ones that are still running.
  private _setupResults = new Map<number, Promise<any>>();
  // Each promise fails one of the scripts that are running.
  private _failures = new Set<ManualPromise<void>>();

  constructor(params: ipc.ProjectScriptsInitParams) {
    super();
    this._params = params;
    this.redirectStdio();
    // The process must stay alive until the teardown, so that it can call the returned functions.
    process.on('unhandledRejection', reason => this._onUnhandledError(reason));
    process.on('uncaughtException', error => this._onUnhandledError(error));
    // Do not let browsers launched by the scripts exit this process upon Ctrl+C.
    require('playwright-core')._defaultLaunchOptions = { handleSIGINT: false };
  }

  private _onUnhandledError(error: any) {
    const failure = [...this._failures].pop();
    if (failure)
      failure.reject(error);
    else
      this.dispatchEvent('unhandledError', serializeError(error));
  }

  override async gracefullyClose() {
    await gracefullyCloseAll();
  }

  private _project() {
    if (!this._projectPromise)
      this._projectPromise = this._loadProject();
    return this._projectPromise;
  }

  private async _loadProject() {
    const config = await configLoader.deserializeConfig(this._params.config);
    const project = config.projects.find(p => p.id === this._params.projectId);
    if (!project)
      throw new Error(`Project "${this._params.projectId}" not found in the project scripts process. Make sure project name does not change.`);
    config.config.filteredProjects = config.projects.filter(p => this._params.filteredProjectIds.includes(p.id)).map(p => p.project);
    return project;
  }

  private async _run(callback: (project: commonConfig.FullProjectInternal) => Promise<void>): Promise<ipc.ProjectScriptResult> {
    let startingEnv = { ...process.env };
    const errors: ipc.TestInfoErrorPayload[] = [];
    const failure = new ManualPromise<void>();
    this._failures.add(failure);
    const run = async () => {
      const project = await this._project();
      // Only report variables set by the script. The runner has loaded the config as well.
      startingEnv = { ...process.env };
      await callback(project);
    };
    try {
      await Promise.race([run(), failure]);
    } catch (e) {
      errors.push(serializeError(e));
    } finally {
      this._failures.delete(failure);
    }
    // A script that fails could have set some variables that are needed for the cleanup.
    return { errors, producedEnv: processRunner.producedEnv(startingEnv) };
  }

  async runSetupScript({ id, file }: ipc.ProjectScriptParams) {
    return await this._run(async project => {
      const runScript = async () => {
        const script = await transform.requireOrImportDefaultFunction(file, false);
        return await script(project.fullConfig.config, project.project);
      };
      const result = runScript();
      this._setupResults.set(id, result.catch(() => {}));
      await result;
    });
  }

  async runReturnedFunction({ id }: ipc.ProjectScriptParams) {
    return await this._run(async () => {
      const setup = await raceAgainstDeadline(async () => await this._setupResults.get(id), monotonicTime() + kFinishSetupTimeout);
      if (!setup.timedOut && typeof setup.result === 'function')
        await setup.result();
    });
  }

  async runTeardownScript({ file }: ipc.ProjectScriptParams) {
    return await this._run(async project => {
      const script = await transform.requireOrImportDefaultFunction(file, false);
      await script(project.fullConfig.config, project.project);
    });
  }
}

export const create = (params: ipc.ProjectScriptsInitParams) => new ProjectScriptsMain(params);
