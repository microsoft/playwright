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

import { gracefullyProcessExitDoNotHang } from '@utils/processLauncher';
import { parseAllowedHosts } from '@utils/requestCheck';

import { builtInReporters, configLoader, ipc } from '../common';
import { base, projectUtils, testServer, watchMode, testRunner, runnerReporters } from '../runner';
import type { ReporterDescription } from '../../types/test';
import type { TestRunOptions } from '../runner/tasks';

export async function runTests(args: string[], opts: { [key: string]: any }) {
  const cliOverrides = overridesFromOptions(opts);
  cliOverrides.argv = process.argv;

  const config = await configLoader.loadConfigFromFile(opts.config, cliOverrides, opts.deps === false);
  const options: TestRunOptions = {
    locations: args.length ? args : undefined,
    grep: opts.grep,
    grepInvert: opts.grepInvert,
    onlyChanged: opts.onlyChanged === true ? 'HEAD' : opts.onlyChanged,
    listMode: !!opts.list,
    projectFilter: opts.project || undefined,
    passWithNoTests: !!opts.passWithNoTests,
    lastFailed: !!opts.lastFailed,
    lastFailedFile: opts.lastFailedFile,
    testList: opts.testList ? path.resolve(process.cwd(), opts.testList) : undefined,
    testListInvert: opts.testListInvert ? path.resolve(process.cwd(), opts.testListInvert) : undefined,
    shardWeights: resolveShardWeightsOption(),
  };

  // Evaluate project filters against config before starting execution. This enables a consistent error message across run modes
  projectUtils.filterProjects(config.projects, options.projectFilter);

  if (opts.ui || opts.uiHost || opts.uiPort) {
    if (opts.onlyChanged)
      throw new Error(`--only-changed is not supported in UI mode. If you'd like that to change, see https://github.com/microsoft/playwright/issues/15075 for more details.`);

    const status = await testServer.runUIMode(opts.config, cliOverrides, {
      host: opts.uiHost,
      port: opts.uiPort ? +opts.uiPort : undefined,
      allowedHosts: opts.uiAllowedHosts ? parseAllowedHosts(opts.uiAllowedHosts) : undefined,
      args,
      grep: opts.grep as string | undefined,
      grepInvert: opts.grepInvert as string | undefined,
      project: opts.project || undefined,
      reporter: Array.isArray(opts.reporter) ? opts.reporter : opts.reporter ? [opts.reporter] : undefined,
    });
    const exitCode = status === 'interrupted' ? 130 : (status === 'passed' ? 0 : 1);
    gracefullyProcessExitDoNotHang(exitCode);
    return;
  }

  // By default, Node.js ends the process on these signals without the 'exit' event, and the
  // processes that we launched in their own process group, for example web servers, stay alive.
  process.on('SIGTERM', () => gracefullyProcessExitDoNotHang(143));
  process.on('SIGHUP', () => gracefullyProcessExitDoNotHang(129));

  if (process.env.PWTEST_WATCH) {
    if (opts.onlyChanged)
      throw new Error(`--only-changed is not supported in watch mode. If you'd like that to change, file an issue and let us know about your usecase for it.`);

    const status = await watchMode.runWatchModeLoop(
        configLoader.resolveConfigLocation(opts.config),
        {
          projects: opts.project,
          files: args,
          grep: opts.grep
        }
    );
    const exitCode = status === 'interrupted' ? 130 : (status === 'passed' ? 0 : 1);
    gracefullyProcessExitDoNotHang(exitCode);
    return;
  }

  const status = await testRunner.runAllTestsWithConfig(config, options);
  const exitCode = status === 'interrupted' ? 130 : (status === 'passed' ? 0 : 1);
  gracefullyProcessExitDoNotHang(exitCode);
}

export async function runTestServerAction(opts: { [key: string]: any }) {
  const host = opts.host;
  const port = opts.port ? +opts.port : undefined;
  const status = await testServer.runTestServer(opts.config, { }, { host, port, allowedHosts: opts.allowedHosts });
  const exitCode = status === 'interrupted' ? 130 : (status === 'passed' ? 0 : 1);
  gracefullyProcessExitDoNotHang(exitCode);
}

export async function clearCache(opts: { [key: string]: any }) {
  const runner = new testRunner.TestRunner(configLoader.resolveConfigLocation(opts.config), {});
  const { status } = await runner.clearCache(runnerReporters.createErrorCollectingReporter(base.terminalScreen));
  const exitCode = status === 'interrupted' ? 130 : (status === 'passed' ? 0 : 1);
  gracefullyProcessExitDoNotHang(exitCode);
}

function overridesFromOptions(options: { [key: string]: any }): ipc.ConfigCLIOverrides {
  if (options.ui) {
    options.debug = undefined;
    options.trace = undefined;
  }

  const overrides: ipc.ConfigCLIOverrides = {
    debug: options.debug,
    failOnFlakyTests: options.failOnFlakyTests ? true : undefined,
    forbidOnly: options.forbidOnly ? true : undefined,
    fullyParallel: options.fullyParallel ? true : undefined,
    globalTimeout: resolveNonNegativeNumberOption('--global-timeout', options.globalTimeout),
    maxFailures: options.x ? 1 : resolveNonNegativeNumberOption('--max-failures', options.maxFailures),
    outputDir: options.output ? path.resolve(process.cwd(), options.output) : undefined,
    quiet: options.quiet ? options.quiet : undefined,
    repeatEach: resolveNonNegativeNumberOption('--repeat-each', options.repeatEach),
    retries: resolveNonNegativeNumberOption('--retries', options.retries),
    reporter: resolveReporterOption(options.reporter),
    additionalReporters: resolveReporterOption(options.addReporter),
    shard: resolveShardOption(options.shard),
    shuffle: resolveShuffleOption(options.shuffle),
    timeout: resolveNonNegativeNumberOption('--timeout', options.timeout),
    tsconfig: options.tsconfig ? path.resolve(process.cwd(), options.tsconfig) : undefined,
    ignoreSnapshots: options.ignoreSnapshots ? !!options.ignoreSnapshots : undefined,
    updateSnapshots: options.updateSnapshots,
    updateSourceMethod: options.updateSourceMethod,
    use: {
      trace: options.trace,
    },
    workers: options.workers,
  };

  if (options.browser) {
    const browserOpt = options.browser.toLowerCase();
    if (!['all', 'chromium', 'firefox', 'webkit'].includes(browserOpt))
      throw new Error(`Unsupported browser "${options.browser}", must be one of "all", "chromium", "firefox" or "webkit"`);
    const browserNames = browserOpt === 'all' ? ['chromium', 'firefox', 'webkit'] : [browserOpt];
    overrides.projects = browserNames.map(browserName => {
      return {
        name: browserName,
        use: { browserName },
      };
    });
  }

  if (options.headed)
    overrides.use.headless = false;
  if (options.debug === 'inspector') {
    overrides.use.headless = false;
    process.env.PWDEBUG = '1';
  }
  if (overrides.tsconfig && !fs.existsSync(overrides.tsconfig))
    throw new Error(`--tsconfig "${options.tsconfig}" does not exist`);

  return overrides;
}

function resolveNonNegativeNumberOption(option: string, value: string | undefined): number | undefined {
  if (value === undefined)
    return undefined;
  const result = Number(value);
  if (!value.trim() || !Number.isFinite(result) || result < 0)
    throw new Error(`${option} must be a non-negative number`);
  return result;
}

function resolveReporterOption(reporter?: string): ReporterDescription[] | undefined {
  if (!reporter || !reporter.length)
    return undefined;
  return reporter.split(',').map((r: string) => [resolveReporter(r)]);
}

function resolveShuffleOption(shuffle?: string | boolean): string | undefined {
  if (!shuffle)
    return undefined;
  if (shuffle === true)
    return String(Math.floor(Math.random() * 1e9));
  return shuffle;
}

function resolveShardOption(shard?: string): ipc.ConfigCLIOverrides['shard'] {
  if (!shard)
    return undefined;

  const shardPair = shard.split('/');

  if (shardPair.length !== 2) {
    throw new Error(
        `--shard "${shard}", expected format is "current/all", 1-based, for example "3/5".`,
    );
  }

  const current = Number(shardPair[0]);
  const total = Number(shardPair[1]);

  if (!Number.isInteger(total) || total < 1)
    throw new Error(`--shard "${shard}" total must be a positive number`);


  if (!Number.isInteger(current) || current < 1 || current > total) {
    throw new Error(
        `--shard "${shard}" current must be a positive number, not greater than shard total`,
    );
  }

  return { current, total };
}

function resolveShardWeightsOption(): TestRunOptions['shardWeights'] {
  const shardWeights = process.env.PWTEST_SHARD_WEIGHTS;
  if (!shardWeights)
    return undefined;

  return shardWeights.split(':').map(w => {
    const weight = parseInt(w, 10);
    if (isNaN(weight) || weight < 0)
      throw new Error(`PWTEST_SHARD_WEIGHTS="${shardWeights}" weights must be non-negative numbers`);
    return weight;
  });
}

function resolveReporter(id: string) {
  if (builtInReporters.includes(id as any))
    return id;
  const localPath = path.resolve(process.cwd(), id);
  if (fs.existsSync(localPath))
    return localPath;
  return require.resolve(id, { paths: [process.cwd()] });
}
