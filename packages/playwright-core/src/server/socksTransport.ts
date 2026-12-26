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

import dns from 'dns';
import { isMainThread, parentPort, Worker, workerData } from 'worker_threads';
import { ManualPromise } from '@isomorphic/manualPromise';
import { happyEyeballsOptions } from '@utils/network';
import { ProgressController } from './progress';
import { SocksInterceptor } from './socksInterceptor';
import { WebSocketTransport } from './transport';

import type { Progress } from './progress';
import type { ConnectionTransport, ProtocolRequest, ProtocolResponse } from './transport';
import type { HeadersArray } from './types';

type SocksWorkerData = {
  playwrightSocksTransport: true;
  endpoint: string;
  pattern: string;
  redirectPortForTest?: number;
  headers: Record<string, string>;
  dnsResultOrder: ReturnType<typeof dns.getDefaultResultOrder>;
  attemptTimeout: number;
};

type WorkerMessage =
  | { type: 'ready'; headers: HeadersArray }
  | { type: 'message'; message: ProtocolResponse }
  | { type: 'log'; message: string }
  | { type: 'error'; message: string }
  | { type: 'closed'; reason?: string };

type ParentMessage =
  | { type: 'message'; message: ProtocolRequest }
  | { type: 'close' };

export class SocksTransport implements ConnectionTransport {
  onmessage?: (message: ProtocolResponse) => void;
  onclose?: (reason?: string) => void;
  headers: HeadersArray = [];

  private _worker: Worker;
  private _ready = new ManualPromise<void>();
  private _closed = false;

  static async connect(progress: Progress, endpoint: string, pattern: string, headers: Record<string, string>, redirectPortForTest?: number): Promise<SocksTransport> {
    const transport = new SocksTransport(progress, {
      playwrightSocksTransport: true,
      endpoint,
      pattern,
      headers,
      redirectPortForTest,
      dnsResultOrder: dns.getDefaultResultOrder(),
      attemptTimeout: happyEyeballsOptions.autoSelectFamilyAttemptTimeout,
    });
    try {
      await progress.race(transport._ready);
      return transport;
    } catch (error) {
      // Cleanup must finish even when progress has already been aborted.
      // eslint-disable-next-line progress/await-must-use-progress
      await transport._worker.terminate();
      throw error;
    }
  }

  private constructor(progress: Progress, data: SocksWorkerData) {
    // This module is bundled into coreBundle.js, which is also the worker's entry point.
    this._worker = new Worker(__filename, { workerData: data });
    this._worker.on('message', (message: WorkerMessage) => {
      if (message.type === 'ready') {
        this.headers = message.headers;
        this._ready.resolve();
      } else if (message.type === 'log') {
        progress.log(message.message);
      } else if (message.type === 'message') {
        try {
          this.onmessage?.(message.message);
        } catch (error) {
          progress.log(`<closing ws> Closing websocket due to failed onmessage callback. e=${error.message}`);
          this.close();
        }
      } else if (message.type === 'error') {
        this._ready.reject(new Error(message.message));
        this._didClose(message.message);
      } else {
        this._didClose(message.reason);
      }
    });
    this._worker.on('error', error => {
      this._ready.reject(error);
      this._didClose(error.message);
    });
    this._worker.on('exit', code => {
      if (!this._closed) {
        const reason = `Exposed network worker exited with code ${code}`;
        this._ready.reject(new Error(reason));
        this._didClose(reason);
      }
    });
  }

  send(message: ProtocolRequest) {
    this._worker.postMessage({ type: 'message', message } satisfies ParentMessage);
  }

  close() {
    this._worker.postMessage({ type: 'close' } satisfies ParentMessage);
  }

  private _didClose(reason?: string) {
    if (this._closed)
      return;
    this._closed = true;
    void this._worker.terminate();
    this.onclose?.(reason);
  }
}

async function runSocksWorker(data: SocksWorkerData) {
  const port = parentPort!;
  const post = (message: WorkerMessage) => port.postMessage(message);
  dns.setDefaultResultOrder(data.dnsResultOrder);
  happyEyeballsOptions.autoSelectFamilyAttemptTimeout = data.attemptTimeout;
  const controller = new ProgressController(undefined, message => post({ type: 'log', message }));
  await controller.run(async progress => {
    const transport = await WebSocketTransport.connect(progress, data.endpoint, {
      headers: data.headers,
      followRedirects: true,
      debugLogHeader: 'x-playwright-debug-log',
    });
    const interceptor = new SocksInterceptor(transport, data.pattern, data.redirectPortForTest);
    transport.onmessage = message => {
      if (!interceptor.interceptMessage(message))
        post({ type: 'message', message });
    };
    transport.onclose = reason => {
      interceptor.cleanup();
      post({ type: 'closed', reason });
      port.close();
    };
    port.on('message', (message: ParentMessage) => {
      if (message.type === 'close')
        transport.close();
      else
        transport.send(message.message);
    });
    post({ type: 'ready', headers: transport.headers });
  });
}

if (!isMainThread && workerData?.playwrightSocksTransport) {
  void runSocksWorker(workerData).catch(error => {
    parentPort!.postMessage({ type: 'error', message: error.message } satisfies WorkerMessage);
    parentPort!.close();
  });
}
