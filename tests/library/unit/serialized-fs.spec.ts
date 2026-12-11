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
import { test, expect } from '@playwright/test';
import { SerializedFS } from '@utils/serializedFS';

test('SF-001 should skip only existing files', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44425' },
}, async ({}, testInfo) => {
  const serializedFS = new SerializedFS();
  const file = testInfo.outputPath('resource.txt');
  serializedFS.writeFile(file, 'original', true);
  serializedFS.writeFile(file, 'replacement', true);
  await serializedFS.sync();
  expect(await fs.promises.readFile(file, 'utf8')).toBe('original');

  serializedFS.writeFile(testInfo.outputPath('missing', 'resource.txt'), 'content', true);
  await expect(serializedFS.sync()).rejects.toMatchObject({ code: 'ENOENT' });
});
