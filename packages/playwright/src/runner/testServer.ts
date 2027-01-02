/**
 * Copyright Microsoft Corporation. All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import path from 'path';
import util from 'util';
import debug from 'debug';
import open from 'open';

import { server as coreServer } from 'playwright-core/lib/coreBundle';
import { ManualPromise } from '@isomorphic/manualPromise';
import { isUnderTest } from '@utils/debug';
import { HttpServer } from '@utils/httpServer';
import { gracefullyProcessExitDoNotHang } from '@utils/processLauncher';

import { configLoader, ipc } from '../common';
import ListReporter from '../reporters/list';
import { SigIntWatcher } from './sigIntWatcher';
import { TestRunner, TestRunnerEvent } from './testRunner';
import UIModeReporter from './uiModeReporter';
import { loadReporter } from './loadUtils';
import { wrapReporterAsV2 } from '../reporters/reporterV2';

import type { Transport } from '@utils/httpServer';
import type * as reporterTypes from '../../types/testReporter';
import type { ConfigLocation } from '../common';
import type { ReportEntry, TestServerInterface, TestServerInterfaceEventEmitters, UIModeOptions } from '../isomorphic/testServerInterface';
import type { ReporterV2 } from '../reporters/reporterV2';

type ServerListenOptions = Pick<coreServer.TraceViewerServerOptions, 'host' | 'port' | 'allowedHosts'>;
type UIModeCLIOptions = Omit<UIModeOptions, 'pathSeparator' | 'traceViewerPort'>;

const originalDebugLog = debug.log;
// eslint-disable-next-line no-restricted-properties
const originalStdoutWrite = process.stdout.write;
// eslint-disable-next-line no-restricted-properties
const originalStderrWrite = process.stderr.write;

const originalStdinIsTTY = process.stdin.isTTY;

class TestServer {
  private _configLocation: ConfigLocation;
  private _configCLIOverrides: ipc.ConfigCLIOverrides;
  private _dispatcher: TestServerDispatcher | undefined;

  constructor(configLocation: ConfigLocation, configCLIOverrides: ipc.ConfigCLIOverrides) {
    this._configLocation = configLocation;
    this._configCLIOverrides = configCLIOverrides;
  }

  // One server has the trace viewer and the WebSocket. The client is a tool, for example an IDE.
  async start(options: ServerListenOptions): Promise<HttpServer> {
    this._dispatcher = new TestServerDispatcher(this._configLocation, this._configCLIOverrides);
    return await coreServer.startTraceViewerServer({
      host: options.host,
      port: options.port,
      allowedHosts: options.allowedHosts,
      allowedHostsOption: '--allowed-hosts',
      allowedFileRoots: () => this._allowedFileRoots(),
      transport: this._dispatcher.transport,
    });
  }

  // UI mode embeds the trace viewer, which shows content from the pages under test.
  // The trace viewer has its own server on a different port, so the browser keeps it in a different origin.
  // The UI mode server has the WebSocket, and it does not give files.
  async startUIMode(options: ServerListenOptions & UIModeCLIOptions): Promise<HttpServer> {
    const uiModeOptions = new ManualPromise<UIModeOptions>();
    this._dispatcher = new TestServerDispatcher(this._configLocation, this._configCLIOverrides, uiModeOptions);
    const [server, traceViewerServer] = await Promise.all([
      coreServer.startUIModeServer({
        host: options.host,
        port: options.port,
        allowedHosts: options.allowedHosts,
        allowedHostsOption: '--ui-allowed-hosts',
        transport: this._dispatcher.transport,
      }),
      // UI mode shows this one in a frame.
      coreServer.startTraceViewerServer({
        host: options.host,
        allowedHosts: options.allowedHosts,
        allowedHostsOption: '--ui-allowed-hosts',
        allowedFileRoots: () => this._allowedFileRoots(),
      }),
    ]);
    const { args, grep, grepInvert, project, reporter } = options;
    uiModeOptions.resolve({ args, grep, grepInvert, project, reporter, pathSeparator: path.sep, traceViewerPort: traceViewerServer.port() });
    return server;
  }

  private _allowedFileRoots(): string[] {
    const roots = new Set<string>([process.cwd(), this._configLocation.configDir]);
    const config = this._dispatcher?._testRunner.lastLoadedConfig();
    if (config) {
      for (const project of config.projects) {
        roots.add(project.project.outputDir);
        roots.add(project.project.testDir);
      }
    }
    return [...roots];
  }

  async stop() {
    await this._dispatcher?.stop();
  }
}

export type ListTestsParams = {
  projects?: string[];
  locations?: string[];
  grep?: string;
  grepInvert?: string;
};

export type RunTestsParams = {
  locations?: string[];
  grep?: string;
  grepInvert?: string;
  testIds?: string[];
  headed?: boolean;
  workers?: number | string;
  updateSnapshots?: 'all' | 'changed' | 'missing' | 'none' | 'default';
  updateSourceMethod?: 'overwrite' | 'patch' | '3way';
  reporters?: string[],
  trace?: 'on' | 'off';
  video?: 'on' | 'off';
  projects?: string[];
  reuseContext?: boolean;
  connectWsEndpoint?: string;
};

export class TestServerDispatcher implements TestServerInterface {
  readonly transport: Transport;
  private _serializer: string | undefined;
  private _closeOnDisconnect = false;
  _testRunner: TestRunner;
  private _globalSetupReport: ReportEntry[] | undefined;
  readonly _dispatchEvent: TestServerInterfaceEventEmitters['dispatchEvent'];
  private _uiModeOptions: Promise<UIModeOptions> | undefined;

  constructor(configLocation: ConfigLocation, configCLIOverrides: ipc.ConfigCLIOverrides, uiModeOptions?: Promise<UIModeOptions>) {
    this._uiModeOptions = uiModeOptions;
    this._testRunner = new TestRunner(configLocation, configCLIOverrides);
    this.transport = {
      onconnect: () => {},
      dispatch: (method, params) => (this as any)[method](params),
      onclose: () => {
        if (this._closeOnDisconnect)
          gracefullyProcessExitDoNotHang(0);
      },
    };

    this._dispatchEvent = (method, params) => this.transport.sendEvent?.(method, params);
    this._testRunner.on(TestRunnerEvent.TestFilesChanged, testFiles => this._dispatchEvent('testFilesChanged', { testFiles }));
    this._testRunner.on(TestRunnerEvent.TestPaused, params => this._dispatchEvent('testPaused', { errors: params.errors }));
  }

  private async _wireReporter(messageSink: (message: any) => void) {
    return await createReporterForTestServer(this._serializer, messageSink);
  }

  private async _collectingReporter(): Promise<{ reporter: ReporterV2, report: ReportEntry[] }> {
    const report: ReportEntry[] = [];
    return {
      reporter: await createReporterForTestServer(this._serializer, e => report.push(e)),
      report,
    };
  }

  async initialize(params: Parameters<TestServerInterface['initialize']>[0]): ReturnType<TestServerInterface['initialize']> {
    // Note: this method can be called multiple times, for example from a new connection after UI mode reload.
    this._serializer = params.serializer;
    this._closeOnDisconnect = !!params.closeOnDisconnect;
    await this._testRunner.initialize({
      ...params,
    });
    this._setInterceptStdio(!!params.interceptStdio);
  }

  async getUIModeOptions(): ReturnType<TestServerInterface['getUIModeOptions']> {
    if (!this._uiModeOptions)
      throw new Error('This server does not run UI mode');
    return await this._uiModeOptions;
  }

  async ping() {}

  async open(params: Parameters<TestServerInterface['open']>[0]): ReturnType<TestServerInterface['open']> {
    if (isUnderTest())
      return;
    // eslint-disable-next-line no-console
    open('vscode://file/' + params.location.file + ':' + params.location.line).catch(e => console.error(e));
  }

  async resizeTerminal(params: Parameters<TestServerInterface['resizeTerminal']>[0]): ReturnType<TestServerInterface['resizeTerminal']> {
    this._testRunner.resizeTerminal(params);
  }

  async checkBrowsers(): Promise<{ hasBrowsers: boolean; }> {
    return { hasBrowsers: this._testRunner.hasSomeBrowsers() };
  }

  async installBrowsers() {
    await this._testRunner.installBrowsers();
  }

  async runGlobalSetup(params: Parameters<TestServerInterface['runGlobalSetup']>[0]): ReturnType<TestServerInterface['runGlobalSetup']> {
    const { reporter, report } = await this._collectingReporter();
    this._globalSetupReport = report;
    const { status, env } = await this._testRunner.runGlobalSetup([reporter, new ListReporter()]);
    return { report, status, env };
  }

  async runGlobalTeardown() {
    const { status } = await this._testRunner.runGlobalTeardown();
    const report = this._globalSetupReport || [];
    this._globalSetupReport = undefined;
    return { status, report };
  }

  async clearCache(params: Parameters<TestServerInterface['clearCache']>[0]): ReturnType<TestServerInterface['clearCache']> {
    await this._testRunner.clearCache();
  }

  async listFiles(params: Parameters<TestServerInterface['listFiles']>[0]): ReturnType<TestServerInterface['listFiles']> {
    const { reporter, report } = await this._collectingReporter();
    const { status } = await this._testRunner.listFiles(reporter, params.projects);
    return { report, status };
  }

  async listTests(params: Parameters<TestServerInterface['listTests']>[0]): ReturnType<TestServerInterface['listTests']> {
    const { reporter, report } = await this._collectingReporter();
    const { status } = await this._testRunner.listTests(reporter, params);
    return { report, status };
  }

  async runTests(params: Parameters<TestServerInterface['runTests']>[0]): ReturnType<TestServerInterface['runTests']> {
    const wireReporter = await this._wireReporter(e => this._dispatchEvent('report', e));
    const { status } = await this._testRunner.runTests(wireReporter, {
      ...params,
      doNotRunDepsOutsideProjectFilter: true,
      pauseAtEnd: params.pauseAtEnd,
      pauseOnError: params.pauseOnError,
    });
    return { status };
  }

  async watch(params: { fileNames: string[]; }) {
    await this._testRunner.watch(params.fileNames);
  }

  async findRelatedTestFiles(params: Parameters<TestServerInterface['findRelatedTestFiles']>[0]): ReturnType<TestServerInterface['findRelatedTestFiles']> {
    return this._testRunner.findRelatedTestFiles(params.files);
  }

  async stopTests() {
    await this._testRunner.stopTests();
  }

  async stop() {
    this._setInterceptStdio(false);
    await this._testRunner.stop();
  }

  async closeGracefully() {
    await this._testRunner.closeGracefully();
  }

  private _setInterceptStdio(interceptStdio: boolean) {
    /* eslint-disable no-restricted-properties */
    if (process.env.PWTEST_DEBUG)
      return;
    if (interceptStdio) {
      if (debug.log === originalDebugLog) {
        // Only if debug.log hasn't already been tampered with, don't intercept any DEBUG=* logging
        debug.log = (...args) => {
          const string = util.format(...args) + '\n';
          return (originalStderrWrite as any).apply(process.stderr, [string]);
        };
      }
      const stdoutWrite = (chunk: string | Buffer) => {
        this._dispatchEvent('stdio', chunkToPayload('stdout', chunk));
        return true;
      };
      const stderrWrite = (chunk: string | Buffer) => {
        this._dispatchEvent('stdio', chunkToPayload('stderr', chunk));
        return true;
      };
      process.stdout.write = stdoutWrite;
      process.stderr.write = stderrWrite;

      // Override isTTY to prevent reporters from thinking they can block and wait for user SIGINT.
      // We don't have a test for this, so be careful!
      // https://github.com/microsoft/playwright/issues/37867
      // @ts-expect-error types are wrong, isTTY can be undefined
      process.stdin.isTTY = undefined;
    } else {
      debug.log = originalDebugLog;
      process.stdout.write = originalStdoutWrite;
      process.stderr.write = originalStderrWrite;
      process.stdin.isTTY = originalStdinIsTTY;
    }
    /* eslint-enable no-restricted-properties */
  }
}

export async function runUIMode(configFile: string | undefined, configCLIOverrides: ipc.ConfigCLIOverrides, options: ServerListenOptions & UIModeCLIOptions): Promise<reporterTypes.FullResult['status']> {
  const configLocation = configLoader.resolveConfigLocation(configFile);
  return await innerRunTestServer(configLocation, configCLIOverrides, async (testServer, cancelPromise) => {
    const server = await testServer.startUIMode(options);
    if (options.host !== undefined || options.port !== undefined) {
      await coreServer.openTraceInBrowser(server.urlPrefix('human-readable'));
    } else {
      const channel = await installedChromiumChannelForUI(configLocation, configCLIOverrides);
      const page = await coreServer.openTraceViewerApp(server.urlPrefix('precise'), 'chromium', {
        headless: isUnderTest() && process.env.PWTEST_HEADED_FOR_TEST !== '1',
        persistentContextOptions: {
          handleSIGINT: false,
          channel,
        },
      });
      page.on('close', () => cancelPromise.resolve());
    }
  });
}

// Pick first channel that is used by one of the projects, to ensure it is installed on the machine.
async function installedChromiumChannelForUI(configLocation: ConfigLocation, configCLIOverrides: ipc.ConfigCLIOverrides) {
  const config = await configLoader.loadConfig(configLocation, configCLIOverrides).catch(e => null);
  if (!config)
    return undefined;
  if (config.projects.some(p => (!p.project.use.browserName || p.project.use.browserName === 'chromium') && !p.project.use.channel))
    return undefined;
  for (const channel of ['chromium', 'chrome', 'msedge']) {
    if (config.projects.some(p => p.project.use.channel === channel))
      return channel;
  }
  return undefined;
}

export async function runTestServer(configFile: string | undefined, configCLIOverrides: ipc.ConfigCLIOverrides, options: ServerListenOptions): Promise<reporterTypes.FullResult['status']> {
  const configLocation = configLoader.resolveConfigLocation(configFile);
  return await innerRunTestServer(configLocation, configCLIOverrides, async testServer => {
    const server = await testServer.start(options);
    // eslint-disable-next-line no-console
    console.log('Listening on ' + server.urlPrefix('precise').replace('http:', 'ws:') + '/ws');
  });
}

async function innerRunTestServer(configLocation: ConfigLocation, configCLIOverrides: ipc.ConfigCLIOverrides, openUI: (testServer: TestServer, cancelPromise: ManualPromise<void>) => Promise<void>): Promise<reporterTypes.FullResult['status']> {
  const testServer = new TestServer(configLocation, configCLIOverrides);
  const cancelPromise = new ManualPromise<void>();
  const sigintWatcher = new SigIntWatcher();
  process.stdin.on('close', () => gracefullyProcessExitDoNotHang(0));
  void sigintWatcher.promise().then(() => cancelPromise.resolve());
  try {
    await openUI(testServer, cancelPromise);
    await cancelPromise;
  } finally {
    await testServer.stop();
    sigintWatcher.disarm();
  }
  return sigintWatcher.hadSignal() ? 'interrupted' : 'passed';
}

type StdioPayload = {
  type: 'stdout' | 'stderr';
  text?: string;
  buffer?: string;
};

function chunkToPayload(type: 'stdout' | 'stderr', chunk: Buffer | string): StdioPayload {
  if (chunk instanceof Uint8Array)
    return { type, buffer: chunk.toString('base64') };
  return { type, text: chunk };
}

async function createReporterForTestServer(file: string | undefined, messageSink: (message: any) => void): Promise<ReporterV2> {
  const reporterConstructor = file ? await loadReporter(null, file) : UIModeReporter;
  return wrapReporterAsV2(new reporterConstructor({
    _send: messageSink,
  }));
}
