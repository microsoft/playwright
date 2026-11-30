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

/* eslint-disable no-console */

import { msToString } from '@isomorphic/formatUtils';
import { collectTraceActions } from './traceActions';
import { collectTraceErrors } from './traceErrors';
import { isFailedRequest } from './traceRequests';
import { loadTrace } from './traceUtils';

export async function traceSummary(options: { json?: boolean }) {
  const trace = await loadTrace();
  const model = trace.model;
  const actions = collectTraceActions(trace);
  const failedActions = actions.filter(action => action.status === 'failed');
  const firstFailed = failedActions[0];
  const errors = collectTraceErrors(trace);
  const summary = {
    metadata: {
      browser: model.browserName || null,
      viewport: model.options.viewport ?? null,
      platform: model.platform || null,
      testTitle: model.title || null,
      duration: Math.max(0, model.endTime - model.startTime),
    },
    actions: {
      total: actions.length,
      passed: actions.length - failedActions.length,
      failed: failedActions.length,
      firstFailed: firstFailed ? { ordinal: firstFailed.ordinal, title: firstFailed.title } : null,
    },
    network: {
      total: model.resources.length,
      ok: model.resources.filter(resource => !isFailedRequest(resource) && resource.response.status >= 200 && resource.response.status < 400).length,
      errors: model.resources.filter(isFailedRequest).length,
    },
    console: {
      errors: errors.filter(error => error.type === 'console').length,
    },
    errors: {
      total: errors.length,
      pageErrors: errors.filter(error => error.type === 'pageError').length,
    },
  };
  if (options.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  console.log('');
  console.log(`  Browser:      ${summary.metadata.browser || 'unknown'}`);
  console.log(`  Platform:     ${summary.metadata.platform || 'unknown'}`);
  const viewport = summary.metadata.viewport;
  console.log(`  Viewport:     ${viewport ? `${viewport.width}x${viewport.height}` : 'default'}`);
  if (summary.metadata.testTitle)
    console.log(`  Title:        ${summary.metadata.testTitle}`);
  console.log(`  Duration:     ${msToString(summary.metadata.duration)}`);
  console.log(`  Actions:      ${summary.actions.total} total (${summary.actions.passed} passed, ${summary.actions.failed} failed)`);
  if (firstFailed)
    console.log(`  First failed: #${firstFailed.ordinal} ${firstFailed.title}`);
  console.log(`  Network:      ${summary.network.total} requests (${summary.network.ok} successful, ${summary.network.errors} errors)`);
  console.log(`  Console:      ${summary.console.errors} errors`);
  console.log(`  Errors:       ${summary.errors.total} total (${summary.errors.pageErrors} page errors)`);
  console.log('');
}
