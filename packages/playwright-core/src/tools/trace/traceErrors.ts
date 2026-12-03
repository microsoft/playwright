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

import { loadTrace, actionFullTitle, stdioText } from './traceUtils';

import type { LoadedTrace } from './traceUtils';
import type { StackFrame } from '@isomorphic/trace/trace';

type TraceError = {
  type: 'assertion' | 'stderr' | 'console' | 'pageError';
  message: string;
  location: string | null;
  stack?: StackFrame[] | string;
};

export function collectTraceErrors(trace: LoadedTrace): TraceError[] {
  const errors: TraceError[] = trace.model.errorDescriptors.map(error => {
    const frame = error.stack?.[0];
    return {
      type: 'assertion',
      message: error.message,
      location: frame ? `${frame.file}:${frame.line}:${frame.column}` : null,
      stack: error.stack,
    };
  });
  for (const event of trace.model.events) {
    if (event.type === 'console' && event.messageType === 'error') {
      errors.push({
        type: 'console',
        message: event.text,
        location: event.location.url ? `${event.location.url}:${event.location.lineNumber}` : null,
      });
    } else if (event.type === 'event' && event.method === 'pageError') {
      const error = event.params.error;
      errors.push({
        type: 'pageError',
        message: error?.error?.message || String(error?.value || ''),
        location: null,
        stack: error?.error?.stack,
      });
    }
  }
  for (const event of trace.model.stdio) {
    if (event.type === 'stderr') {
      const text = stdioText(event);
      if (text)
        errors.push({ type: 'stderr', message: text, location: null });
    }
  }
  return errors;
}

export async function traceErrors(options: { json?: boolean } = {}) {
  const trace = await loadTrace();
  if (options.json) {
    console.log(JSON.stringify(collectTraceErrors(trace), null, 2));
    return;
  }
  const model = trace.model;

  if (!model.errorDescriptors.length) {
    console.log('  No errors');
    return;
  }

  for (const error of model.errorDescriptors) {
    if (error.action) {
      const title = actionFullTitle(error.action);
      console.log(`\n  ✗ ${title}`);
    } else {
      console.log(`\n  ✗ Error`);
    }

    if (error.stack?.length) {
      const frame = error.stack[0];
      const file = frame.file.replace(/.*[/\\](.*)/, '$1');
      console.log(`    at ${file}:${frame.line}:${frame.column}`);
    }
    console.log('');
    const indented = error.message.split('\n').map(l => `    ${l}`).join('\n');
    console.log(indented);
  }
  console.log('');
}
