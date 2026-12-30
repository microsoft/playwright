/**
 * Copyright (c) Microsoft Corporation.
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

import fs from 'fs';
import path from 'path';

import mime from 'mime';
import { assert } from '@isomorphic/assert';
import { raceUncancellableOperationWithCleanup } from './progress';
import type { WritableStreamDispatcher } from './dispatchers/writableStreamDispatcher';
import type { InputFilesItems } from './dom';
import type { Frame } from './frames';
import type { Progress } from './progress';
import type * as types from './types';
import type * as channels from './channels';

// Keep in sync with the client.
export const fileUploadSizeLimit = 50 * 1024 * 1024;

async function filesExceedUploadLimit(files: string[]) {
  const sizes = await Promise.all(files.map(async file => (await fs.promises.stat(file)).size));
  return sizes.reduce((total, size) => total + size, 0) >= fileUploadSizeLimit;
}

async function browserSeesSameFiles(progress: Progress, frame: Frame, files: string[]): Promise<boolean> {
  const stats = await progress.race(Promise.all(files.map(file => fs.promises.stat(file))));
  const expected = stats.map(({ size, mtimeMs }) => ({ size, mtimeMs }));
  return await frame.retryWithProgressAndBackoff(progress, async progress => {
    const context = await progress.race(frame.utilityContext());
    try {
      // This input is never attached to the document, so the page does not see the files or the events.
      const input = await raceUncancellableOperationWithCleanup(progress, () => context.evaluateHandle(() => {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        return input;
      }), input => input.dispose());
      try {
        await frame._page.delegate.setInputFilePaths(progress, input, files);
        return await progress.race(input.evaluate(async (input, expected) => {
          const files = [...input.files!];
          // Browsers round the timestamp, sometimes to seconds.
          if (files.length !== expected.length || files.some((file, i) => file.size !== expected[i].size || Math.abs(file.lastModified - expected[i].mtimeMs) > 1000))
            return false;
          // Throws when the browser is not allowed to read the file.
          await Promise.all(files.map(file => file.slice(0, 1).arrayBuffer()));
          return true;
        }, expected));
      } finally {
        input.dispose();
      }
    } catch {
      // Throws when the page has navigated or closed, to retry or to report the actual error.
      await progress.race(context.evaluate(() => {}));
      return false;
    }
  });
}

export async function prepareFilesForUpload(progress: Progress, frame: Frame, method: 'setInputFiles' | 'drop', params: Omit<channels.ElementHandleSetInputFilesParams, 'timeout'>): Promise<InputFilesItems> {
  const { payloads, streams, directoryStream } = params;
  let { localPaths, localDirectory } = params;
  if (localPaths && !frame.attribution.playwright.options.isClientCollocatedWithServer)
    throw new Error('localPaths are not allowed when the client is not local');

  if ([payloads, localPaths, localDirectory, streams, directoryStream].filter(Boolean).length !== 1)
    throw new Error('Exactly one of payloads, localPaths and streams must be provided');

  if (streams)
    localPaths = streams.map(c => (c as WritableStreamDispatcher).path());
  if (directoryStream)
    localDirectory = (directoryStream as WritableStreamDispatcher).path();

  if (localPaths) {
    for (const p of localPaths)
      assert(path.isAbsolute(p) && path.resolve(p) === p, 'Paths provided to localPaths must be absolute and fully resolved.');
  }

  let fileBuffers: {
    name: string,
    mimeType?: string,
    buffer: Buffer,
    lastModifiedMs?: number,
  }[] | undefined = payloads;

  if (!frame._page.browserContext._browser._isBrowserCollocatedWithServer) {
    // If the browser is on a different machine read files into buffers.
    if (localPaths) {
      if (await progress.race(filesExceedUploadLimit(localPaths))) {
        // Drop always sends the content of the files, so paths do not help there.
        if (method === 'setInputFiles' && await browserSeesSameFiles(progress, frame, localPaths))
          return { localPaths, localDirectory, filePayloads: undefined };
        throw new Error('Cannot transfer files larger than 50Mb to a browser not co-located with the server');
      }
      fileBuffers = await progress.race(Promise.all(localPaths.map(async item => {
        return {
          name: path.basename(item),
          buffer: await fs.promises.readFile(item),
          lastModifiedMs: (await fs.promises.stat(item)).mtimeMs,
        };
      })));
      localPaths = undefined;
    }
  }

  const filePayloads: types.FilePayload[] | undefined = fileBuffers?.map(payload => ({
    name: payload.name,
    mimeType: payload.mimeType || mime.getType(payload.name) || 'application/octet-stream',
    buffer: payload.buffer.toString('base64'),
    lastModifiedMs: payload.lastModifiedMs
  }));

  return { localPaths, localDirectory, filePayloads };
}
