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

import { PassThrough } from 'stream';
import { test, expect } from '@playwright/test';
import { PipeTransport } from '../../../packages/playwright-core/src/server/pipeTransport';

import type { ProtocolResponse } from '../../../packages/playwright-core/src/server/transport';

const issue = { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44968' } as const;

async function dispatchFrames(input: Buffer): Promise<{ messages: ProtocolResponse[], uncaught: Error[] }> {
  const pipeWrite = new PassThrough();
  const pipeRead = new PassThrough();
  const transport = new PipeTransport(pipeWrite, pipeRead);
  const messages: ProtocolResponse[] = [];
  transport.onmessage = message => messages.push(message);

  const uncaught: Error[] = [];
  const onUncaught = (error: Error) => uncaught.push(error);
  process.on('uncaughtException', onUncaught);
  try {
    pipeRead.write(input);
    await new Promise<void>(f => setImmediate(f));
  } finally {
    process.off('uncaughtException', onUncaught);
  }
  return { messages, uncaught };
}

test('should ignore an empty NUL frame on the pending-buffers path', { annotation: issue }, async () => {
  const { messages, uncaught } = await dispatchFrames(Buffer.from('\0'));
  expect(uncaught).toEqual([]);
  expect(messages).toEqual([]);
});

test('should ignore an empty NUL frame between two messages', { annotation: issue }, async () => {
  const { messages, uncaught } = await dispatchFrames(Buffer.from('{"id":1}\0\0{"id":2}\0'));
  expect(uncaught).toEqual([]);
  expect(messages).toEqual([{ id: 1 }, { id: 2 }]);
});
