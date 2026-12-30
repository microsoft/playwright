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
import path from 'path';
import { StringDecoder } from 'string_decoder';

import { getAsBooleanFromENV } from '@utils/env';
import { toPosixPath } from '@utils/fileUtils';

import { createTestFilter, filterTests, formatError, formatFailure, nonTerminalScreen, resolveOutputFile, visitTests } from './base';
import { stripAnsiEscapes } from '../util';

import type { ReporterV2 } from './reporterV2';
import type { CommonReporterOptions, TestFilter } from './base';
import type { JUnitReporterOptions } from '../../types/test';
import type { FullConfig, FullResult, Suite, TestCase, TestError, TestResult } from '../../types/testReporter';

class JUnitReporter implements ReporterV2 {
  private config!: FullConfig;
  private configDir: string;
  private suite!: Suite;
  private timestamp!: Date;
  private totalTests = 0;
  private totalFailures = 0;
  private totalErrors = 0;
  private totalSkipped = 0;
  private globalErrors: TestError[] = [];
  private resolvedOutputFile: string | undefined;
  private stripANSIControlSequences = false;
  private includeProjectInTestName = false;
  private includeRetries = false;
  private omitTags = false;
  private addFileAttribute = false;
  private fileRoot: string;
  private testFilter: TestFilter | undefined;

  constructor(options: JUnitReporterOptions & CommonReporterOptions) {
    this.testFilter = createTestFilter(options, 'JUNIT');
    this.stripANSIControlSequences = getAsBooleanFromENV('PLAYWRIGHT_JUNIT_STRIP_ANSI', !!options.stripANSIControlSequences);
    this.includeProjectInTestName = getAsBooleanFromENV('PLAYWRIGHT_JUNIT_INCLUDE_PROJECT_IN_TEST_NAME', !!options.includeProjectInTestName);
    this.includeRetries = !!this.testFilter || getAsBooleanFromENV('PLAYWRIGHT_JUNIT_INCLUDE_RETRIES', !!options.includeRetries);
    this.omitTags = getAsBooleanFromENV('PLAYWRIGHT_JUNIT_OMIT_TAGS', !!options.omitTags);
    this.addFileAttribute = getAsBooleanFromENV('PLAYWRIGHT_JUNIT_ADD_FILE_ATTRIBUTE', !!options.addFileAttribute);
    const fileRootEnv = process.env.PLAYWRIGHT_JUNIT_FILE_ROOT;
    this.fileRoot = fileRootEnv ? path.resolve(process.cwd(), fileRootEnv) : path.resolve(options.configDir, options.fileRoot || '');
    this.configDir = options.configDir;
    this.resolvedOutputFile = resolveOutputFile('JUNIT', options)?.outputFile;
  }

  version(): 'v2' {
    return 'v2';
  }

  printsToStdio() {
    return !this.resolvedOutputFile;
  }

  onConfigure(config: FullConfig) {
    this.config = config;
  }

  onBegin(suite: Suite) {
    this.suite = suite;
    this.timestamp = new Date();
  }

  onError(error: TestError) {
    this.globalErrors.push(error);
  }

  async onEnd(result: FullResult) {
    const children: XMLEntry[] = [];
    for (const projectSuite of this.suite.suites) {
      for (const fileSuite of filterTests(projectSuite.suites, this.testFilter))
        children.push(await this._buildTestSuite(projectSuite.title, fileSuite));
    }
    if (this.globalErrors.length) {
      this.totalTests += this.globalErrors.length;
      this.totalErrors += this.globalErrors.length;
      children.push({
        name: 'testsuite',
        attributes: {
          name: 'Global errors',
          timestamp: this.timestamp.toISOString(),
          hostname: '',
          tests: this.globalErrors.length,
          failures: 0,
          skipped: 0,
          time: 0,
          errors: this.globalErrors.length,
        },
        children: this.globalErrors.map((error, index) => {
          const errorInfo = classifyError(error)!;
          return {
            name: 'testcase',
            attributes: { name: `Global error ${index + 1}`, classname: 'Global errors', time: 0 },
            children: [{
              name: 'error',
              attributes: { message: errorInfo.message, type: errorInfo.type },
              text: stripAnsiEscapes(formatError(nonTerminalScreen, error).message),
            }],
          };
        }),
      });
    }
    const tokens: string[] = [];

    const self = this;
    const root: XMLEntry = {
      name: 'testsuites',
      attributes: {
        id: process.env[`PLAYWRIGHT_JUNIT_SUITE_ID`] || '',
        name: process.env[`PLAYWRIGHT_JUNIT_SUITE_NAME`] || '',
        tests: self.totalTests,
        failures: self.totalFailures,
        skipped: self.totalSkipped,
        errors: self.totalErrors,
        time: result.duration / 1000
      },
      children
    };

    serializeXML(root, tokens, this.stripANSIControlSequences);
    const reportString = tokens.join('\n');
    if (this.resolvedOutputFile) {
      await fs.promises.mkdir(path.dirname(this.resolvedOutputFile), { recursive: true });
      await fs.promises.writeFile(this.resolvedOutputFile, reportString);
    } else {
      // eslint-disable-next-line no-console
      console.log(reportString);
    }
  }

  private async _buildTestSuite(projectName: string, suite: Suite): Promise<XMLEntry> {
    let tests = 0;
    let skipped = 0;
    let failures = 0;
    let errors = 0;
    let duration = 0;
    const children: XMLEntry[] = [];
    const testCaseNamePrefix = projectName && this.includeProjectInTestName ? `[${projectName}] ` : '';

    for (const test of visitTests(suite, this.testFilter)) {
      ++tests;
      if (test.outcome() === 'skipped')
        ++skipped;
      for (const result of test.results)
        duration += result.duration;
      const classification = await this._addTestCase(suite.title, testCaseNamePrefix, test, children);
      if (classification === 'error')
        ++errors;
      else if (classification === 'failure')
        ++failures;
    }

    this.totalTests += tests;
    this.totalSkipped += skipped;
    this.totalFailures += failures;
    this.totalErrors += errors;

    const entry: XMLEntry = {
      name: 'testsuite',
      attributes: {
        name: suite.title,
        timestamp: this.timestamp.toISOString(),
        hostname: projectName,
        tests,
        failures,
        skipped,
        time: duration / 1000,
        errors,
      },
      children
    };

    return entry;
  }

  private async _addTestCase(suiteName: string, namePrefix: string, test: TestCase, entries: XMLEntry[]): Promise<'failure' | 'error' | null> {
    const entry: XMLEntry = {
      name: 'testcase',
      attributes: {
        // Skip root, project, file
        name: namePrefix + test.titlePath().slice(3).join(' › '),
        // filename
        classname: suiteName,
      },
      children: [],
    };
    if (this.addFileAttribute)
      entry.attributes!.file = toPosixPath(path.relative(this.fileRoot, test.location.file));
    entries.push(entry);

    // Xray Test Management supports testcase level properties, where additional metadata may be provided
    // some annotations are encoded as value attributes, other as cdata content; this implementation supports
    // Xray JUnit extensions but it also agnostic, so other tools can also take advantage of this format
    const properties: XMLEntry = {
      name: 'properties',
      children: [],
    };
    for (const annotation of test.annotations) {
      const property: XMLEntry = {
        name: 'property',
        attributes: {
          name: annotation.type,
          value: (annotation?.description ? annotation.description : '')
        }
      };
      properties.children?.push(property);
    }
    if (properties.children?.length)
      entry.children!.push(properties);

    if (test.outcome() === 'skipped') {
      entry.children!.push({ name: 'skipped' });
      return null;
    }

    if (this.includeRetries && test.ok()) {
      // A serial test may fail or be skipped on a retry after it already passed.
      const passResult = test.results.findLast(result => result.status === test.expectedStatus)!;
      entry.attributes!.time = passResult.duration / 1000;
      await this._appendStdIO(entry, [passResult]);
      // Add <flakyFailure>/<flakyError> for each failed retry.
      for (const result of test.results) {
        if (result.status === test.expectedStatus || result.status === 'passed' || result.status === 'skipped')
          continue;
        entry.children!.push(await this._buildRetryEntry(result, 'flaky'));
      }
      // No <failure> element — flaky tests count as passed.
      return null;
    }

    if (this.includeRetries) {
      // A serial test can be skipped before it first runs on a retry.
      const firstIndex = Math.max(0, test.results.findIndex(result => result.status !== 'skipped'));
      const firstResult = test.results[firstIndex];
      entry.attributes!.time = firstResult.duration / 1000;
      await this._appendStdIO(entry, [firstResult]);
      // Add <rerunFailure>/<rerunError> for each subsequent retry.
      for (let i = firstIndex + 1; i < test.results.length; i++) {
        const result = test.results[i];
        if (result.status === 'passed' || result.status === 'skipped')
          continue;
        entry.children!.push(await this._buildRetryEntry(result, 'rerun'));
      }
      return this._addFailureEntry(test, classifyError(firstResult.error), entry);
    }

    entry.attributes!.time = test.results.reduce((acc, value) => acc + value.duration, 0) / 1000;
    await this._appendStdIO(entry, test.results);
    if (test.ok())
      return null;
    return this._addFailureEntry(test, classifyTestError(test), entry);
  }

  private _addFailureEntry(test: TestCase, errorInfo: ErrorInfo | null, entry: XMLEntry): 'failure' | 'error' {
    if (errorInfo) {
      entry.children!.push({
        name: errorInfo.elementName,
        attributes: { message: errorInfo.message, type: errorInfo.type },
        text: stripAnsiEscapes(formatFailure(nonTerminalScreen, this.config, test, undefined, { omitTags: this.omitTags }))
      });
      return errorInfo.elementName;
    }
    entry.children!.push({
      name: 'failure',
      attributes: {
        message: `${path.basename(test.location.file)}:${test.location.line}:${test.location.column} ${test.title}`,
        type: 'FAILURE',
      },
      text: stripAnsiEscapes(formatFailure(nonTerminalScreen, this.config, test, undefined, { omitTags: this.omitTags }))
    });
    return 'failure';
  }

  private async _appendStdIO(entry: XMLEntry, results: TestResult[]) {
    const systemOut: string[] = [];
    const systemErr: string[] = [];
    for (const result of results) {
      if (result.stdout.length)
        systemOut.push(decodeOutput(result.stdout));
      if (result.stderr.length)
        systemErr.push(decodeOutput(result.stderr));
      for (const attachment of result.attachments) {
        if (!attachment.path)
          continue;

        let attachmentPath = path.relative(this.configDir, attachment.path);
        try {
          if (this.resolvedOutputFile)
            attachmentPath = path.relative(path.dirname(this.resolvedOutputFile), attachment.path);
        } catch {
          systemOut.push(`\nWarning: Unable to make attachment path ${attachment.path} relative to report output file ${this.resolvedOutputFile}`);
        }

        try {
          await fs.promises.access(attachment.path);
          systemOut.push(`\n[[ATTACHMENT|${attachmentPath}]]\n`);
        } catch {
          systemErr.push(`\nWarning: attachment ${attachmentPath} is missing`);
        }
      }
    }
    // Note: it is important to only produce a single system-out/system-err entry
    // so that parsers in the wild understand it.
    if (systemOut.length)
      entry.children!.push({ name: 'system-out', text: systemOut.join('') });
    if (systemErr.length)
      entry.children!.push({ name: 'system-err', text: systemErr.join('') });
  }

  private async _buildRetryEntry(result: TestResult, prefix: 'flaky' | 'rerun'): Promise<XMLEntry> {
    const errorInfo = classifyError(result.error);
    const entry: XMLEntry = {
      name: `${prefix}${errorInfo?.elementName === 'error' ? 'Error' : 'Failure'}`,
      attributes: { message: errorInfo?.message || '', type: errorInfo?.type || 'FAILURE', time: result.duration / 1000 },
      children: [],
    };
    const stackTrace = result.error?.stack || result.error?.message || result.error?.value || '';
    entry.children!.push({ name: 'stackTrace', text: stripAnsiEscapes(stackTrace) });
    await this._appendStdIO(entry, [result]);
    return entry;
  }
}

function decodeOutput(chunks: (string | Buffer)[]): string {
  const decoder = new StringDecoder('utf8');
  let output = '';
  for (const chunk of chunks)
    output += typeof chunk === 'string' ? decoder.end() + chunk : decoder.write(chunk);
  return output + decoder.end();
}

type ErrorInfo = { elementName: 'failure' | 'error'; type: string; message: string };

function classifyError(error: TestError | undefined): ErrorInfo | null {
  if (!error)
    return null;

  const rawMessage = stripAnsiEscapes(error.message || error.value || '');

  // Parse "ErrorName: message" format from serialized error.
  const nameMatch = rawMessage.match(/^(\w+): /);
  const errorName = nameMatch ? nameMatch[1] : '';
  const messageBody = nameMatch ? rawMessage.slice(nameMatch[0].length) : rawMessage;
  const firstLine = messageBody.split('\n')[0].trim();

  // Check for expect/assertion failure pattern.
  const matcherMatch = rawMessage.match(/expect\(.*?\)\.(not\.)?(\w+)/);
  if (matcherMatch) {
    const matcherName = `expect.${matcherMatch[1] || ''}${matcherMatch[2]}`;
    return {
      elementName: 'failure',
      type: matcherName,
      message: firstLine,
    };
  }

  // Thrown error.
  return {
    elementName: 'error',
    type: errorName || 'Error',
    message: firstLine,
  };
}

function classifyTestError(test: TestCase): ErrorInfo | null {
  for (const result of test.results) {
    const info = classifyError(result.error);
    if (info)
      return info;
  }
  return null;
}

type XMLEntry = {
  name: string;
  attributes?: { [name: string]: string | number | boolean };
  children?: XMLEntry[];
  text?: string;
};

function serializeXML(entry: XMLEntry, tokens: string[], stripANSIControlSequences: boolean) {
  const attrs: string[] = [];
  for (const [name, value] of Object.entries(entry.attributes || {}))
    attrs.push(`${name}="${escape(String(value), stripANSIControlSequences, false)}"`);
  tokens.push(`<${entry.name}${attrs.length ? ' ' : ''}${attrs.join(' ')}>`);
  for (const child of entry.children || [])
    serializeXML(child, tokens, stripANSIControlSequences);
  if (entry.text)
    tokens.push(escape(entry.text, stripANSIControlSequences, true));
  tokens.push(`</${entry.name}>`);
}

// See https://en.wikipedia.org/wiki/Valid_characters_in_XML
const discouragedXMLCharacters = /[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f-\u0084\u0086-\u009f\ufffe-\uffff]/g;

function escape(text: string, stripANSIControlSequences: boolean, isCharacterData: boolean): string {
  if (stripANSIControlSequences)
    text = stripAnsiEscapes(text);

  text = text.replace(discouragedXMLCharacters, '');

  if (isCharacterData) {
    text = '<![CDATA[' + text.replace(/]]>/g, ']]&gt;') + ']]>';
  } else {
    const escapeRe = /[&"'<>]/g;
    text = text.replace(escapeRe, c => ({ '&': '&amp;', '"': '&quot;', "'": '&apos;', '<': '&lt;', '>': '&gt;' }[c]!));
  }

  return text;
}

export default JUnitReporter;
