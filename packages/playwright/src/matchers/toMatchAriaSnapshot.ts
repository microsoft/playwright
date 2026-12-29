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


import fs from 'fs';
import path from 'path';

import { escapeTemplateString, isString } from '@isomorphic/stringUtils';
import { existsAsync } from '@utils/fileUtils';

import { expectTypes, formatMatcherMessage, printReceivedStringContainExpectedSubstring } from './matcherHint';
import { expectConfig } from './expect';

import type { MatcherResult } from './matcherHint';
import type { ExpectMatcherStateInternal, FrameEx, LocatorEx } from './matchers';
import type { MatcherReceived } from '@injected/ariaSnapshot';
import type { Page } from 'playwright-core';


type ToMatchAriaSnapshotExpected = {
  name?: string;
  path?: string;
  timeout?: number;
  signal?: AbortSignal;
} | string;

const kImpossibleAriaMatch = `- none "Generating new baseline"`;

export async function toMatchAriaSnapshot(
  this: ExpectMatcherStateInternal,
  receiver: LocatorEx | Page,
  expectedParam?: ToMatchAriaSnapshotExpected,
  options: { timeout?: number, signal?: AbortSignal } = {},
): Promise<MatcherResult<string | RegExp, string>> {
  const matcherName = 'toMatchAriaSnapshot';
  expectTypes(receiver, ['Page', 'Locator'], matcherName);
  const locator = (receiver as any)._apiName === 'Page' ? undefined : receiver as LocatorEx;

  const testInfo = expectConfig().testInfo;
  if (!testInfo)
    throw new Error(`${matcherName}() must be called during the test`);

  if (expectConfig().ignoreSnapshots)
    return { pass: !this.isNot, message: () => '', name: 'toMatchAriaSnapshot', expected: '' };

  const updateSnapshots = expectConfig().updateSnapshots;

  let expected: string;
  let timeout: number;
  let signal: AbortSignal | undefined;
  let expectedPath: string | undefined;
  if (isString(expectedParam)) {
    expected = expectedParam;
    timeout = options.timeout ?? this.timeout;
    signal = options.signal;
  } else {
    const legacyPath = testInfo._resolveSnapshotPaths('aria', expectedParam?.name, 'dontUpdateSnapshotIndex', '.yml').absoluteSnapshotPath;
    expectedPath = testInfo._resolveSnapshotPaths('aria', expectedParam?.name, 'updateSnapshotIndex').absoluteSnapshotPath;
    // in 1.51, we changed the default template to use .aria.yml extension
    // for backwards compatibility, we check for the legacy .yml extension
    if (!(await existsAsync(expectedPath)) && await existsAsync(legacyPath))
      expectedPath = legacyPath;
    expected = await fs.promises.readFile(expectedPath, 'utf8').catch(() => '');
    timeout = expectedParam?.timeout ?? this.timeout;
    signal = expectedParam?.signal;
  }

  const isMissingBaseline = (updateSnapshots === 'missing' || updateSnapshots === 'default') && !expected;
  if (isMissingBaseline && this.isNot) {
    const message = `Matchers using ".not" can't generate new baselines`;
    return { pass: this.isNot, message: () => message, name: 'toMatchAriaSnapshot' };
  }
  const generateBaseline = !this.isNot && (updateSnapshots === 'all' || isMissingBaseline);
  if (generateBaseline) {
    // When generating new baseline, run entire pipeline against impossible match.
    expected = kImpossibleAriaMatch;
  }

  expected = unshift(expected);

  const globalChildren = expectConfig().toMatchAriaSnapshot?.children;
  if (globalChildren && !expected.match(/^- \/children:/m))
    expected = `- /children: ${globalChildren}\n` + expected;

  const expectParams = { expectedValue: expected, isNot: this.isNot, timeout, signal, title: this.title };
  const { matches: pass, received, log, timedOut, errorMessage } = locator ?
    await (locator as LocatorEx)._expect('to.match.aria', expectParams) :
    await ((receiver as Page).mainFrame() as FrameEx)._expect('to.match.aria', expectParams);
  const typedReceived = received?.value as MatcherReceived;

  const message = () => {
    let printedExpected: string | undefined;
    let printedReceived: string | undefined;
    let printedDiff: string | undefined;
    if (errorMessage) {
      printedExpected = `Expected: ${this.isNot ? 'not ' : ''}${this.utils.printExpected(expected)}`;
    } else if (pass) {
      const receivedString = printReceivedStringContainExpectedSubstring(this.utils, typedReceived.raw, typedReceived.raw.indexOf(expected), expected.length);
      printedExpected = `Expected: not ${this.utils.printExpected(expected)}`;
      printedReceived = `Received: ${receivedString}`;
    } else {
      printedDiff = this.utils.printDiffOrStringify(expected, typedReceived.raw, 'Expected', 'Received', false);
    }
    return formatMatcherMessage(this.utils, {
      isNot: this.isNot,
      promise: this.promise,
      matcherName,
      expectation: 'expected',
      locator: locator?.toString(),
      timeout,
      timedOut,
      printedExpected,
      printedReceived,
      printedDiff,
      errorMessage,
      log,
    });
  };

  if (errorMessage)
    return { pass: this.isNot, message, name: 'toMatchAriaSnapshot', expected };

  if (!this.isNot && !signal?.aborted) {
    if (generateBaseline || (updateSnapshots === 'changed' && pass === this.isNot)) {
      if (expectedPath) {
        await fs.promises.mkdir(path.dirname(expectedPath), { recursive: true });
        await fs.promises.writeFile(expectedPath, typedReceived.regex, 'utf8');
        const relativePath = path.relative(process.cwd(), expectedPath);
        if (isMissingBaseline) {
          const message = `A snapshot doesn't exist at ${relativePath}, writing actual.`;
          if (updateSnapshots === 'default')
            return { pass: true, message: () => '', name: 'toMatchAriaSnapshot', softError: new Error(message), shouldNotRetryTest: true };
          /* eslint-disable no-console */
          console.log(message);
          return { pass: true, message: () => '', name: 'toMatchAriaSnapshot' };
        }
        const message = `A snapshot is generated at ${relativePath}.`;
        /* eslint-disable no-console */
        console.log(message);
        return { pass: true, message: () => '', name: 'toMatchAriaSnapshot' };
      } else {
        const suggestedRebaseline = `\`\n${escapeTemplateString(indent(typedReceived.regex, '{indent}  '))}\n{indent}\``;
        if (isMissingBaseline && updateSnapshots === 'default') {
          const message = 'A snapshot is not provided, generating new baseline.';
          return { pass: true, message: () => '', name: 'toMatchAriaSnapshot', suggestedRebaseline, softError: new Error(message), shouldNotRetryTest: true };
        }
        return { pass: true, message: () => '', name: 'toMatchAriaSnapshot', suggestedRebaseline };
      }
    }
  }

  return {
    name: matcherName,
    expected,
    message,
    pass,
    actual: typedReceived?.raw,
    log,
    timeout: timedOut ? timeout : undefined,
  };
}

function unshift(snapshot: string): string {
  const lines = snapshot.split('\n');
  let whitespacePrefixLength = 100;
  for (const line of lines) {
    if (!line.trim())
      continue;
    const match = line.match(/^(\s*)/);
    if (match && match[1].length < whitespacePrefixLength)
      whitespacePrefixLength = match[1].length;
  }
  return lines.filter(t => t.trim()).map(line => line.substring(whitespacePrefixLength)).join('\n');
}

function indent(snapshot: string, indent: string): string {
  return snapshot.split('\n').map(line => indent + line).join('\n');
}
