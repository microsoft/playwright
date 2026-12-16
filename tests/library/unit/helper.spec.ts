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

import { test, expect } from '@playwright/test';
import { server as coreServer } from '../../../packages/playwright-core/lib/coreBundle';

const { helper } = coreServer;

test('NE-148 should truncate large resource timings without integer overflow', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44808' },
}, async () => {
  expect(helper.secondsToRoundishMillis(3600.123456)).toBe(3600123.456);
  expect(helper.millisToRoundishMillis(3600123.456789)).toBe(3600123.456);
  expect(helper.secondsToRoundishMillis(-0.001234567)).toBe(-1.234);
  expect(helper.millisToRoundishMillis(-1.234567)).toBe(-1.234);
});
