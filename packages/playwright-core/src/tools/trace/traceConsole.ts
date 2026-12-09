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

import { loadTrace, formatTimestamp, stdioText } from './traceUtils';

export async function traceConsole(options: { grep?: string, errorsOnly?: boolean, warnings?: boolean, browser?: boolean, stdio?: boolean, json?: boolean }) {
  const trace = await loadTrace();
  const model = trace.model;

  type ConsoleItem = {
    type: 'browser' | 'stdout' | 'stderr';
    level: string;
    text: string;
    location?: string;
    timestamp: number;
  };

  const items: ConsoleItem[] = [];

  for (const event of model.events) {
    if (event.type === 'console') {
      const level = event.messageType;
      const url = event.location.url;
      const filename = url ? url.substring(url.lastIndexOf('/') + 1) : '<anonymous>';
      items.push({
        type: 'browser',
        level,
        text: event.text,
        location: `${filename}:${event.location.lineNumber}`,
        timestamp: event.time,
      });
    }
    if (event.type === 'event' && event.method === 'pageError') {
      const error = event.params.error;
      items.push({
        type: 'browser',
        level: 'error',
        text: error?.error?.message || String(error?.value || ''),
        timestamp: event.time,
      });
    }
  }

  for (const event of model.stdio) {
    const text = stdioText(event);
    if (!text)
      continue;
    items.push({
      type: event.type as 'stdout' | 'stderr',
      level: event.type === 'stderr' ? 'error' : 'info',
      text,
      timestamp: event.timestamp,
    });
  }

  items.sort((a, b) => a.timestamp - b.timestamp);

  let filtered = items.map((item, index) => ({ ...item, ordinal: index + 1 }));
  if (options.stdio)
    filtered = filtered.filter(item => item.type !== 'browser');
  if (options.browser)
    filtered = filtered.filter(item => item.type === 'browser');
  if (options.errorsOnly)
    filtered = filtered.filter(item => item.level === 'error');
  if (options.warnings)
    filtered = filtered.filter(item => item.level === 'error' || item.level === 'warning');
  if (options.grep) {
    const pattern = new RegExp(options.grep, 'i');
    filtered = filtered.filter(item => pattern.test(item.text));
  }

  if (options.json) {
    console.log(JSON.stringify(filtered.map(item => ({
      ordinal: item.ordinal,
      type: item.type === 'browser' ? item.level : item.type,
      text: item.text,
      location: item.location ?? null,
    })), null, 2));
    return;
  }

  if (!filtered.length) {
    console.log('  No console entries');
    return;
  }

  for (const item of filtered) {
    const ts = formatTimestamp(item.timestamp, model.startTime);
    const source = item.type === 'browser' ? '[browser]' : `[${item.type}]`;
    const level = item.level.padEnd(8);
    const location = item.location ? `  ${item.location}` : '';
    console.log(`  ${ts}  ${source.padEnd(10)} ${level} ${item.text}${location}`);
  }
}
