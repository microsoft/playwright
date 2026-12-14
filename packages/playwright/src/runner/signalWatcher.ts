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

export class SignalWatcher {
  private _hadSignal: boolean = false;
  private _signalPromise: Promise<void>;
  private _signalHandler: () => void;
  constructor() {
    let signalCallback: () => void;
    this._signalPromise = new Promise<void>(f => signalCallback = f);
    this._signalHandler = () => {
      ProcessSignalHandler.off(this._signalHandler);
      this._hadSignal = true;
      signalCallback();
    };
    ProcessSignalHandler.on(this._signalHandler);
  }

  promise(): Promise<void> {
    return this._signalPromise;
  }

  hadSignal(): boolean {
    return this._hadSignal;
  }

  disarm() {
    ProcessSignalHandler.off(this._signalHandler);
  }
}

// NPM/NPX will send us duplicate SIGINT signals, so we need to ignore them.
class ProcessSignalHandler {
  private static _handlers: (() => void)[] = [];
  private static _ignoreNextSignals = false;
  private static _handlerInstalled = false;

  static _dispatch = () => {
    if (this._ignoreNextSignals)
      return;

    this._ignoreNextSignals = true;
    setTimeout(() => {
      this._ignoreNextSignals = false;
      // We remove the handler so that second Ctrl+C immediately kills the process
      // via the default sigint handler. This is handy in the case where our shutdown
      // takes a lot of time or is buggy.
      //
      // When running through NPM we might get multiple SIGINT signals
      // for a single Ctrl+C - this is an NPM bug present since NPM v6+.
      // https://github.com/npm/cli/issues/1591
      // https://github.com/npm/cli/issues/2124
      // https://github.com/npm/cli/issues/5021
      //
      // Therefore, removing the handler too soon will just kill the process
      // with default handler without printing the results.
      // We work around this by giving NPM 1000ms to send us duplicate signals.
      // The side effect is that slow shutdown or bug in our process will force
      // the user to hit Ctrl+C again after at least a second.
      if (!this._handlers.length)
        this._uninstall();
    }, 1000);
    for (const handler of this._handlers)
      handler();
  };

  static _install() {
    if (!this._handlerInstalled) {
      this._handlerInstalled = true;
      process.on('SIGINT', this._dispatch);
      process.on('SIGTERM', this._dispatch);
      process.on('SIGHUP', this._dispatch);
    }
  }

  static _uninstall() {
    if (this._handlerInstalled) {
      this._handlerInstalled = false;
      process.off('SIGINT', this._dispatch);
      process.off('SIGTERM', this._dispatch);
      process.off('SIGHUP', this._dispatch);
    }
  }

  static on(handler: () => void) {
    this._handlers.push(handler);
    if (this._handlers.length === 1)
      this._install();
  }

  static off(handler: () => void) {
    this._handlers = this._handlers.filter(h => h !== handler);
    if (!this._ignoreNextSignals && !this._handlers.length)
      this._uninstall();
  }
}
