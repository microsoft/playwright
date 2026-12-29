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

import * as path from 'path';
import { test, expect } from './playwright-test-fixtures';
import { parseApi } from '../../utils/doclint/api_parser';
import * as md from '../../utils/markdown';

test('should filter language-specific tracing notes', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45093' } }, async ({}) => {
  const documentation = parseApi(path.join(__dirname, '../../docs/src/api'));
  for (const lang of ['python', 'java', 'csharp', 'js']) {
    const filtered = documentation.clone();
    filtered.filterForLanguage(lang);
    const tracing = filtered.classes.get('Tracing')!;
    const start = tracing.members.get('start')!;
    for (const spec of [tracing.spec, start.spec]) {
      expect(spec!.filter(node => node.type === 'note')).toHaveLength(lang === 'js' ? 1 : 0);
      expect(md.render(spec!)).not.toContain('langs:');
    }
    expect(md.render(tracing.spec!)).toContain('Start recording a trace before performing actions.');
    expect(md.render(start.spec!)).toContain('Start tracing.');
  }
});
