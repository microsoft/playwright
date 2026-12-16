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

// Hopefully, this file is never used in injected sources,
// because it does not use `builtins.setTimeout` and similar,
// and can break when clock emulation is engaged.

/* eslint-disable no-restricted-globals */

import { monotonicTime } from './time';

export class LongTimeout {
  private _timer: NodeJS.Timeout | undefined;
  private _deadline: number;
  private _callback: () => void;

  constructor(callback: () => void, timeout: number) {
    this._deadline = monotonicTime() + timeout;
    this._callback = callback;
    if (timeout !== Infinity)
      this._schedule();
  }

  dispose() {
    clearTimeout(this._timer);
  }

  private _schedule() {
    const remaining = this._deadline - monotonicTime();
    // Node.js turns delays above 2^31-1 into 1 ms. Wait in chunks instead.
    const maxTimeout = 2147483647;
    this._timer = setTimeout(remaining > maxTimeout ? () => this._schedule() : this._callback, Math.max(0, Math.min(remaining, maxTimeout)));
  }
}

export async function raceAgainstDeadline<T>(cb: () => Promise<T>, deadline: number): Promise<{ result: T, timedOut: false } | { timedOut: true }> {
  let timer: LongTimeout | undefined;
  // Note: not including "await" here truncates the async stack inside cb(), so always include it.
  return await Promise.race([
    cb().then(result => {
      return { result, timedOut: false };
    }),
    new Promise<{ timedOut: true }>(resolve => {
      if (!deadline)
        return;
      timer = new LongTimeout(() => resolve({ timedOut: true }), Math.max(0, deadline - monotonicTime()));
    }),
  ]).finally(() => {
    timer?.dispose();
  });
}

export async function pollAgainstDeadline<T>(callback: () => Promise<{ continuePolling: boolean, result: T }>, deadline: number, [...pollIntervals]: number[] = [100, 250, 500, 1000]): Promise<{ result?: T, timedOut: boolean }> {
  const lastPollInterval = pollIntervals.pop() ?? 1000;
  let lastResult: T|undefined;
  const wrappedCallback = () => Promise.resolve().then(callback);
  while (true) {
    const time = monotonicTime();
    if (deadline && time >= deadline)
      break;
    const received = await raceAgainstDeadline(wrappedCallback, deadline);
    if (received.timedOut)
      break;
    lastResult = (received as any).result.result;
    if (!(received as any).result.continuePolling)
      return { result: lastResult, timedOut: false };
    const interval = pollIntervals!.shift() ?? lastPollInterval;
    if (deadline && deadline <= monotonicTime() + interval)
      break;
    await new Promise(x => setTimeout(x, interval));
  }
  return { timedOut: true, result: lastResult };
}
