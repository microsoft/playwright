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

import { chunkFromParams } from './dispatcher';
import { ProcessHost } from './processHost';
import { config as commonConfig, ipc } from '../common';

import type { Env } from './dispatcher';
import type { ProcessExitData } from './processHost';
import type { ReporterV2 } from '../reporters/reporterV2';
import type { TestError } from '../../types/testReporter';

type ScriptsProcess = {
  host: ProcessHost;
  started: Promise<ProcessExitData | undefined>;
  exited: Promise<void>;
};

// Runs setup and teardown scripts of a single project in a separate process. This way
// - environment variables that the scripts set do not affect unrelated projects;
// - UI mode always runs the latest version of the scripts.
export class ProjectScriptsHost {
  private _project: commonConfig.FullProjectInternal;
  private _env: Env;
  private _reporter: ReporterV2;
  private _process: ScriptsProcess | undefined;
  private _isAborted = false;
  // Errors that happened while no script was running.
  private _pendingErrors: TestError[] = [];

  // Variables set by the setup scripts are added to the env.
  constructor(project: commonConfig.FullProjectInternal, env: Env, reporter: ReporterV2) {
    this._project = project;
    this._env = env;
    this._reporter = reporter;
  }

  async runSetupScript(params: ipc.ProjectScriptParams, errors: TestError[]) {
    const result = await this._run('runSetupScript', params, errors);
    for (const [name, value] of result?.producedEnv || [])
      this._env[name] = value ?? undefined;
  }

  async runReturnedFunction(params: ipc.ProjectScriptParams, errors: TestError[]) {
    // The function is gone if the process has exited.
    if (this._process)
      await this._run('runReturnedFunction', params, errors);
  }

  async runTeardownScript(params: ipc.ProjectScriptParams, errors: TestError[]) {
    await this._run('runTeardownScript', params, errors);
  }

  async stop(errors: TestError[]) {
    await this._process?.host.stop();
    errors.push(...this._pendingErrors.splice(0));
  }

  // Stops the script that is running, and does not run any more scripts.
  async abort() {
    this._isAborted = true;
    await this._process?.host.stop();
  }

  private async _run(method: string, params: ipc.ProjectScriptParams, errors: TestError[]): Promise<ipc.ProjectScriptResult | undefined> {
    if (this._isAborted)
      return;
    const { host, started, exited } = this._ensureProcess();
    const run = async () => {
      if (await started)
        return await exited;
      return await host.sendMessage({ method, params }) as ipc.ProjectScriptResult;
    };
    const result = await Promise.race([run(), exited]) || undefined;
    errors.push(...this._pendingErrors.splice(0), ...result?.errors || []);
    return result;
  }

  // Starts the process for the first script. Teardown scripts get a new process if a setup script has crashed the first one.
  private _ensureProcess(): ScriptsProcess {
    if (this._process)
      return this._process;
    const host = new ProcessHost(require.resolve('../projectScripts/projectScriptsProcessEntry.js'), 'project-scripts', this._env);
    host.on('stdOut', (params: ipc.TestOutputPayload) => this._reporter.onStdOut?.(chunkFromParams(params)));
    host.on('stdErr', (params: ipc.TestOutputPayload) => this._reporter.onStdErr?.(chunkFromParams(params)));
    host.on('unhandledError', (error: TestError) => this._pendingErrors.push(error));
    host.on('processError', (error: TestError) => this._pendingErrors.push(error));
    const exited = new Promise<void>(resolve => host.once('exit', ({ unexpectedly, code, signal }: ProcessExitData) => {
      this._process = undefined;
      if (unexpectedly)
        this._pendingErrors.push({ message: `Error: setup and teardown scripts process of the project "${this._project.project.name}" exited unexpectedly (code=${code}, signal=${signal})` });
      resolve();
    }));
    const params: ipc.ProjectScriptsInitParams = {
      projectId: this._project.id,
      filteredProjectIds: this._project.fullConfig.config.filteredProjects.map(p => commonConfig.getProjectId(p)),
      // Do not pass the compilation cache, it can be older than the files on the disk.
      config: ipc.serializeConfig(this._project.fullConfig, false),
    };
    const started = host.startRunner(params, {
      onStdOut: chunk => host.emit('stdOut', ipc.stdioChunkToParams(chunk)),
      onStdErr: chunk => host.emit('stdErr', ipc.stdioChunkToParams(chunk)),
    });
    this._process = { host, started, exited };
    return this._process;
  }
}
