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

import { test, expect } from './playwright-test-fixtures';
import { getAsBooleanFromENV } from '../../packages/utils/env';

test('getAsBooleanFromENV parses boolean values case-insensitively', () => {
  const name = 'PLAYWRIGHT_TEST_BOOLEAN_ENV';
  const original = process.env[name];
  try {
    for (const value of ['false', 'False', 'FALSE', ' false ', '0', ' 0 ']) {
      process.env[name] = value;
      expect(getAsBooleanFromENV(name), value).toBe(false);
    }
    for (const value of ['true', 'True', 'TRUE', '1', 'yes']) {
      process.env[name] = value;
      expect(getAsBooleanFromENV(name), value).toBe(true);
    }
    delete process.env[name];
    expect(getAsBooleanFromENV(name)).toBe(false);
    expect(getAsBooleanFromENV(name, true)).toBe(true);
  } finally {
    if (original === undefined)
      delete process.env[name];
    else
      process.env[name] = original;
  }
});
