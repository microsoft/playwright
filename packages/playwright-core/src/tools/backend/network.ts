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

import * as z from 'zod';

import { getExtensionForMimeType, isTextualMimeType } from '@isomorphic/mimeType';
import { isRegexString } from '@isomorphic/rtti';
import { truncateDataUrl } from '@isomorphic/stringUtils';

import { defineTool, defineTabTool } from './tool';

import type { WebSocketEntry } from './tab';
import type { Response as ToolResponse } from './response';
import type * as playwright from '../../..';

const requests = defineTabTool({
  capability: 'core',

  schema: {
    name: 'browser_network_requests',
    title: 'List network requests',
    description: 'Returns a numbered list of network requests and WebSocket connections of the page and of its service workers since loading the page. Use browser_network_request with the number to get full details.',
    inputSchema: z.object({
      static: z.boolean().default(false).describe('Whether to include successful static resources like images, fonts, scripts, etc. Defaults to false.'),
      filter: z.string().optional().refine(v => !v || isRegexString(v), { message: 'Invalid regular expression' }).describe('Only return requests whose URL matches this regexp (e.g. "/api/.*user").'),
      all: z.boolean().optional().describe('Return all network requests since the beginning of the session, not just since the last navigation. Defaults to false.'),
      filename: z.string().optional().describe('File name to save the network requests to. Relative file names are resolved against the workspace root. If not provided, requests are returned as text.'),
    }),
    type: 'readOnly',
  },

  handle: async (tab, params, response) => {
    const entries = await tab.requests(params.all);
    const filter = params.filter ? new RegExp(params.filter) : undefined;
    const lines: string[] = [];
    let hiddenStaticCount = 0;
    for (const entry of entries) {
      const url = entry.kind === 'websocket' ? entry.url : entry.request.url();
      if (entry.kind === 'http' && !params.static && !isFetch(entry.request) && isSuccessfulResponse(entry.request)) {
        hiddenStaticCount++;
        continue;
      }
      if (filter) {
        filter.lastIndex = 0;
        if (!filter.test(url))
          continue;
      }
      lines.push(`${entry.index}. ${entry.kind === 'websocket' ? renderWebSocketLine(entry) : renderRequestLine(entry.request)}`);
    }
    if (hiddenStaticCount > 0) {
      const optionName = tab.context.config.skillMode ? '--static' : '"static"';
      lines.push(`\nNote: ${hiddenStaticCount} static request${hiddenStaticCount === 1 ? '' : 's'} not shown, run with ${optionName} option to see ${hiddenStaticCount === 1 ? 'it' : 'them'}.`);
    }
    await response.addResult('Network', lines.join('\n'), { prefix: 'network', ext: 'log', suggestedFilename: params.filename });
  },
});

const REQUEST_PARTS = ['request-headers', 'request-body', 'response-headers', 'response-body'] as const;
type RequestPart = typeof REQUEST_PARTS[number];

const request = defineTabTool({
  capability: 'core',

  schema: {
    name: 'browser_network_request',
    title: 'Show network request details',
    description: 'Returns full details (headers and body, or WebSocket metadata) of a single network request, or a single part if `part` is set. Use the number from browser_network_requests.',
    inputSchema: z.object({
      index: z.number().int().min(1).describe('1-based index of the request, as printed by browser_network_requests.'),
      part: z.enum(REQUEST_PARTS).optional().describe('Return only this part of the request. Omit to return full details.'),
      filename: z.string().optional().describe('File name to save the result to. Relative file names are resolved against the workspace root. If not provided, output is returned as text.'),
    }),
    type: 'readOnly',
  },

  handle: async (tab, params, response) => {
    const entry = await tab.request(params.index);
    if (!entry) {
      const hint = tab.context.config.skillMode ? 'Run requests to see available numbers.' : 'Use browser_network_requests to see available indexes.';
      response.addError(`Request #${params.index} not found. ${hint}`);
      return;
    }
    if (entry.kind === 'websocket') {
      if (params.part) {
        response.addError(`Part "${params.part}" is not available for WebSocket connections.`);
        return;
      }
      const hasNetworkCapability = !!tab.context.config.skillMode || !!tab.context.config.capabilities?.includes('network');
      await response.addResult('Request', renderWebSocketDetails(entry, !!tab.context.config.skillMode, hasNetworkCapability), { prefix: 'request', ext: 'log', suggestedFilename: params.filename });
      return;
    }
    if (params.part) {
      await renderRequestPart(entry.request, params.part, response, params.filename);
      return;
    }
    await response.addResult('Request', renderRequestDetails(params.index, entry.request, !!tab.context.config.skillMode), { prefix: 'request', ext: 'log', suggestedFilename: params.filename });
  },
});

const websocketFrames = defineTabTool({
  capability: 'network',

  schema: {
    name: 'browser_websocket_frames',
    title: 'Show WebSocket frames',
    description: 'Returns the captured frames of a WebSocket connection, or the full payload of a single frame when `frame` is set. Use the number from browser_network_requests.',
    inputSchema: z.object({
      index: z.number().int().min(1).describe('1-based index of the WebSocket connection, as printed by browser_network_requests.'),
      frame: z.number().int().min(1).optional().describe('1-based frame number to read the full payload of. Omit to list captured frames.'),
      filename: z.string().optional().describe('File name to save the result to. Relative file names are resolved against the workspace root. If not provided, output is returned as text.'),
    }),
    type: 'readOnly',
  },

  handle: async (tab, params, response) => {
    const entry = await tab.request(params.index);
    if (!entry) {
      const hint = tab.context.config.skillMode ? 'Run requests to see available numbers.' : 'Use browser_network_requests to see available indexes.';
      response.addError(`Request #${params.index} not found. ${hint}`);
      return;
    }
    if (entry.kind !== 'websocket') {
      response.addError(`Request #${params.index} is not a WebSocket connection.`);
      return;
    }
    if (params.frame !== undefined) {
      const frame = entry.frames.find(f => f.number === params.frame);
      if (!frame) {
        response.addError(`Frame #${params.frame} not found for WebSocket #${params.index}.`);
        return;
      }
      if (frame.payload === undefined) {
        response.addError(`Frame #${params.frame} payload was not stored because it exceeds the 10 MB limit.`);
        return;
      }
      if (typeof frame.payload === 'string') {
        await response.addResult('WebSocket frame', frame.payload, { prefix: 'websocket-frame', ext: 'txt', suggestedFilename: params.filename });
        return;
      }
      if (params.filename)
        await response.addResult('WebSocket frame', frame.payload, { prefix: 'websocket-frame', ext: 'bin', suggestedFilename: params.filename });
      else
        await response.addResult('WebSocket frame', frame.payload.toString('base64'), { prefix: 'websocket-frame', ext: 'txt' });
      return;
    }
    await renderWebSocketFrames(entry, response, params.filename);
  },
});

const networkClear = defineTabTool({
  capability: 'core',
  skillOnly: true,
  schema: {
    name: 'browser_network_clear',
    title: 'Clear network requests',
    description: 'Clear all network requests',
    inputSchema: z.object({}),
    type: 'readOnly',
  },
  handle: async (tab, params, response) => {
    await tab.clearRequests();
  },
});

function isSuccessfulResponse(request: playwright.Request): boolean {
  if (request.failure())
    return false;
  const response = request.existingResponse();
  return !!response && response.status() < 400;
}

export function isFetch(request: playwright.Request): boolean {
  return ['fetch', 'xhr'].includes(request.resourceType());
}

export function renderRequestLine(request: playwright.Request): string {
  const response = request.existingResponse();
  let line = `[${request.method().toUpperCase()}] ${truncateDataUrl(request.url())}`;
  if (response)
    line += ` => [${response.status()}] ${response.statusText()}`;
  else if (request.failure())
    line += ` => [FAILED] ${request.failure()?.errorText ?? 'Unknown error'}`;
  if (request.serviceWorker())
    line += ' (service worker)';
  return line;
}

function webSocketStatus(entry: WebSocketEntry): string {
  if (entry.error)
    return `[ERROR] ${entry.error}`;
  if (entry.closed)
    return '[CLOSED]';
  return '[OPEN]';
}

function renderWebSocketLine(entry: WebSocketEntry): string {
  let line = `[WS] ${truncateDataUrl(entry.url)} => ${webSocketStatus(entry)}`;
  if (entry.sentCount || entry.receivedCount)
    line += ` (${entry.sentCount} sent, ${entry.receivedCount} received)`;
  return line;
}

const kMaxWebSocketFramePreviewChars = 200;

function renderWebSocketDetails(entry: WebSocketEntry, skillMode: boolean, hasNetworkCapability: boolean): string {
  const lines: string[] = [];
  lines.push(`#${entry.index} [WS] ${truncateDataUrl(entry.url)}`);
  lines.push('');
  lines.push('  General');
  lines.push(`    status:    ${webSocketStatus(entry)}`);
  lines.push('    type:      websocket');
  lines.push(`    sent:      ${entry.sentCount}`);
  lines.push(`    received:  ${entry.receivedCount}`);
  if (hasNetworkCapability && (entry.sentCount || entry.receivedCount)) {
    const hint = skillMode
      ? `Run \`websocket-frames ${entry.index}\` to read the WebSocket frames.`
      : `Call browser_websocket_frames with index=${entry.index} to read the WebSocket frames.`;
    lines.push('', hint);
  }
  return lines.join('\n');
}

function escapeControlCharacters(text: string): string {
  return text.replace(/[\x00-\x1f\x7f]/g, ch => {
    if (ch === '\n')
      return '\\n';
    if (ch === '\r')
      return '\\r';
    if (ch === '\t')
      return '\\t';
    return `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`;
  });
}

function previewTextPayload(text: string): string {
  const codePoints = Array.from(text);
  const truncated = codePoints.length > kMaxWebSocketFramePreviewChars;
  const slice = truncated ? codePoints.slice(0, kMaxWebSocketFramePreviewChars).join('') : text;
  return `${escapeControlCharacters(slice)}${truncated ? '...' : ''}`;
}

async function renderWebSocketFrames(entry: WebSocketEntry, response: ToolResponse, suggestedFilename: string | undefined): Promise<void> {
  if (!entry.frames.length) {
    await response.addResult('WebSocket frames', 'No frames captured.', { prefix: 'websocket-frames', ext: 'log', suggestedFilename });
    return;
  }
  const lines: string[] = [];
  if (entry.droppedFrames > 0)
    lines.push(`Note: ${entry.droppedFrames} older frame${entry.droppedFrames === 1 ? '' : 's'} dropped (showing latest ${entry.frames.length}).`, '');
  for (const frame of entry.frames) {
    const relativeTime = Math.max(0, frame.wallTime - entry.wallTime);
    const direction = frame.direction === 'sent' ? 'SENT' : 'RECEIVED';
    let summary: string;
    if (frame.payload === undefined)
      summary = `${frame.size}B <payload omitted>`;
    else if (typeof frame.payload === 'string')
      summary = frame.payload.length ? `${frame.size}B ${previewTextPayload(frame.payload)}` : '0B';
    else
      summary = `<binary ${frame.size} bytes>`;
    lines.push(`#${frame.number} [+${relativeTime}ms] [${direction}] ${summary}`);
  }
  await response.addResult('WebSocket frames', lines.join('\n'), { prefix: 'websocket-frames', ext: 'log', suggestedFilename });
}

function renderRequestDetails(index: number, request: playwright.Request, skillMode: boolean): string {
  const httpResponse = request.existingResponse();
  const responseHeaders = httpResponse?.headers();
  const lines: string[] = [];
  lines.push(`#${index} [${request.method().toUpperCase()}] ${truncateDataUrl(request.url())}`);

  lines.push('');
  lines.push('  General');
  if (httpResponse)
    lines.push(`    status:    [${httpResponse.status()}] ${httpResponse.statusText()}`);
  else if (request.failure())
    lines.push(`    status:    [FAILED] ${request.failure()?.errorText ?? 'Unknown error'}`);
  const duration = computeDurationMs(request);
  if (duration !== undefined)
    lines.push(`    duration:  ${duration}ms`);
  lines.push(`    type:      ${request.resourceType()}`);
  const contentType = responseHeaders?.['content-type'];
  if (contentType)
    lines.push(`    mimeType:  ${contentType.split(';')[0].trim()}`);

  appendHeaderSection(lines, 'Request headers', request.headers());

  if (responseHeaders)
    appendHeaderSection(lines, 'Response headers', responseHeaders);

  const hints: string[] = [];
  if (request.postData())
    hints.push(partHint(skillMode, 'request-body', index));
  if (canHaveResponseBody(httpResponse) && !isOpenEventStream(request))
    hints.push(partHint(skillMode, 'response-body', index));
  if (hints.length)
    lines.push('', ...hints);

  return lines.join('\n');
}

function partHint(skillMode: boolean, part: 'request-body' | 'response-body', index: number): string {
  const subject = part === 'request-body' ? 'request body' : 'response body';
  return skillMode
    ? `Run \`${part} ${index}\` to read the ${subject}.`
    : `Call browser_network_request with part="${part}" to read the ${subject}.`;
}

// An event stream can stay open forever, reading its body would block.
function isOpenEventStream(request: playwright.Request): boolean {
  const contentType = request.existingResponse()?.headers()['content-type']?.toLowerCase();
  return contentType?.split(';')[0].trim() === 'text/event-stream' && request.timing().responseEnd < 0;
}

function canHaveResponseBody(httpResponse: playwright.Response | null): httpResponse is playwright.Response {
  if (!httpResponse)
    return false;
  const status = httpResponse.status();
  // Status codes that cannot have a response body per RFC 7230.
  return status !== 204 && status !== 304 && !(status >= 100 && status < 200);
}

function appendHeaderSection(lines: string[], title: string, headers: Record<string, string>): void {
  const entries = Object.entries(headers);
  if (!entries.length)
    return;
  lines.push('');
  lines.push(`  ${title}`);
  for (const [k, v] of entries)
    lines.push(`    ${k}: ${v}`);
}

function computeDurationMs(request: playwright.Request): number | undefined {
  const timing = request.timing();
  if (!timing || timing.responseEnd < 0)
    return undefined;
  return Math.round(timing.responseEnd);
}

async function renderRequestPart(request: playwright.Request, part: RequestPart, response: ToolResponse, suggestedFilename: string | undefined): Promise<void> {
  if (part === 'request-headers') {
    await response.addResult('Request headers', renderHeaders(request.headers()), { prefix: 'request', ext: 'txt', suggestedFilename });
    return;
  }
  if (part === 'request-body') {
    const data = request.postData();
    if (data !== null)
      await response.addResult('Request body', data, { prefix: 'request', ext: 'txt', suggestedFilename });
    return;
  }
  const httpResponse = request.existingResponse();
  if (!httpResponse)
    return;
  if (part === 'response-headers') {
    await response.addResult('Response headers', renderHeaders(httpResponse.headers()), { prefix: 'response', ext: 'txt', suggestedFilename });
    return;
  }
  // response-body
  if (isOpenEventStream(request)) {
    response.addError('Response body is not available while the text/event-stream response is open.');
    return;
  }
  const contentType = httpResponse.headers()['content-type'];
  if (isTextualMimeType(contentType ?? '')) {
    let text: string;
    try {
      text = await httpResponse.text();
    } catch {
      return;
    }
    await response.addResult('Response body', text, { prefix: 'response', ext: 'txt', suggestedFilename });
    return;
  }
  const path = await saveResponseBody(request, response, suggestedFilename);
  if (path !== undefined)
    response.addTextResult(path);
}

function renderHeaders(headers: Record<string, string>): string {
  return Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\n');
}

async function saveResponseBody(request: playwright.Request, response: ToolResponse, suggestedFilename?: string): Promise<string | undefined> {
  const httpResponse = request.existingResponse();
  if (!canHaveResponseBody(httpResponse))
    return undefined;
  let body: Buffer;
  try {
    body = await httpResponse.body();
  } catch {
    return undefined;
  }
  if (!body.length)
    return undefined;
  const ext = getExtensionForMimeType(httpResponse.headers()['content-type']);
  const resolved = await response.resolveClientOutputFile({ prefix: 'response', ext, suggestedFilename }, 'Response body');
  await fs.promises.writeFile(resolved.fileName, body);
  return resolved.relativeName;
}

const networkStateSet = defineTool({
  capability: 'network',

  schema: {
    name: 'browser_network_state_set',
    title: 'Set network state',
    description: 'Sets the browser network state to online or offline. When offline, all network requests will fail.',
    inputSchema: z.object({
      state: z.enum(['online', 'offline']).describe('Set to "offline" to simulate offline mode, "online" to restore network connectivity'),
    }),
    type: 'action',
  },

  handle: async (context, params, response) => {
    const browserContext = await context.currentBrowserContext();
    const offline = params.state === 'offline';
    await browserContext.setOffline(offline);
    response.addTextResult(`Network is now ${params.state}`);
    response.addCode(`await page.context().setOffline(${offline});`);
  },
});

export default [
  requests,
  request,
  websocketFrames,
  networkClear,
  networkStateSet,
];
