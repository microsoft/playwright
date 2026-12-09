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

import * as z from 'zod';
import { escapeWithQuotes } from '@isomorphic/stringUtils';
import { isHttpUrl } from '@isomorphic/urlMatch';
import { defineTool } from './tool';

import type * as playwright from '../../..';
import type { RouteEntry } from './context';

const abortErrorCodes = ['failed', 'aborted', 'accessdenied', 'addressunreachable', 'blockedbyclient', 'blockedbyresponse', 'connectionaborted', 'connectionclosed', 'connectionfailed', 'connectionrefused', 'connectionreset', 'internetdisconnected', 'namenotresolved', 'timedout'] as const;
const resourceTypes = ['document', 'stylesheet', 'image', 'media', 'font', 'script', 'texttrack', 'xhr', 'fetch', 'eventsource', 'manifest', 'beacon', 'ping', 'cspreport', 'other'] as const;

const route = defineTool({
  capability: 'network',

  schema: {
    name: 'browser_route',
    title: 'Mock network requests',
    description: 'Set up a route to mock, abort or modify network requests matching a URL pattern',
    inputSchema: z.object({
      pattern: z.string().describe('URL pattern to match (e.g., "**/api/users", "**/*.{png,jpg}")'),
      resourceType: z.enum(resourceTypes).optional().describe('Only handle requests of this resource type'),
      abort: z.enum(abortErrorCodes).optional().describe('Abort matching requests with this error code, "failed" is the generic one'),
      status: z.number().optional().describe('HTTP status code to return (default: 200)'),
      body: z.string().optional().describe('Response body (text or JSON string)'),
      bodyFile: z.string().optional().describe('Path to a file with the response body, read again for each request. Content-Type follows the file extension. Relative file names are resolved against the workspace root.'),
      contentType: z.string().optional().describe('Content-Type header (e.g., "application/json", "text/html")'),
      headers: z.array(z.string()).optional().describe('Headers to add in "Name: Value" format: to the response when it is mocked, to the request otherwise'),
      removeHeaders: z.string().optional().describe('Comma-separated list of header names to remove from request'),
      allowOrigin: z.string().optional().describe('Access-Control-Allow-Origin header to set on the response, "*" or an origin like "https://example.com". Applies to mocked, upstream and real responses.'),
      upstream: z.string().optional().describe('Absolute http(s) URL to fetch the response from, in place of the requested URL'),
    }),
    type: 'action',
  },

  handle: async (context, params, response) => {
    let addHeaders: Record<string, string> | undefined;
    if (params.headers) {
      addHeaders = {};
      for (const h of params.headers) {
        const colonIndex = h.indexOf(':');
        if (colonIndex <= 0) {
          response.addError(`Invalid header "${h}": expected "Name: Value"`);
          return;
        }
        addHeaders[h.substring(0, colonIndex).trim()] = h.substring(colonIndex + 1).trim();
      }
    }
    const removeHeaders = params.removeHeaders ? params.removeHeaders.split(',').map(h => h.trim()) : undefined;

    const responseSources = (['abort', 'body', 'bodyFile', 'upstream'] as const).filter(name => params[name] !== undefined);
    if (responseSources.length > 1) {
      response.addError(`Options ${responseSources.map(name => `"${name}"`).join(' and ')} are mutually exclusive`);
      return;
    }
    if (params.upstream !== undefined) {
      if (!isHttpUrl(params.upstream)) {
        response.addError(`Invalid upstream "${params.upstream}": expected an absolute http(s) URL`);
        return;
      }
      context.checkUrlAllowed(params.upstream);
      if (!context.isOriginAllowed(params.upstream)) {
        response.addError(`Upstream "${params.upstream}" is blocked by the allowed or blocked origins`);
        return;
      }
    }
    const bodyFile = params.bodyFile !== undefined ? await response.resolveClientFilename(params.bodyFile) : undefined;
    const corsHeaders = params.allowOrigin !== undefined ? { 'access-control-allow-origin': params.allowOrigin } : undefined;

    const respond = async (route: playwright.Route) => {
      if (params.abort) {
        await route.abort(params.abort);
        return;
      }

      if (params.upstream === undefined && (params.status !== undefined || params.body !== undefined || bodyFile !== undefined)) {
        await route.fulfill({
          status: params.status ?? 200,
          contentType: params.contentType,
          headers: { ...addHeaders, ...corsHeaders },
          body: params.body,
          path: bodyFile,
        });
        return;
      }

      const headers = { ...route.request().headers() };
      if (addHeaders) {
        // Header names are case-insensitive, and request headers use lowercase names.
        for (const [key, value] of Object.entries(addHeaders))
          headers[key.toLowerCase()] = value as string;
      }
      if (removeHeaders) {
        for (const header of removeHeaders)
          delete headers[header.toLowerCase()];
      }

      // route.fetch() does not run the origin filter routes, route.fallback() does.
      if (params.upstream !== undefined || (corsHeaders && context.isOriginAllowed(route.request().url()))) {
        const fetched = await route.fetch({ url: params.upstream, headers });
        await route.fulfill({
          response: fetched,
          status: params.status,
          contentType: params.contentType,
          headers: { ...fetched.headers(), ...corsHeaders },
        });
        return;
      }
      await route.fallback({ headers });
    };

    const entry: RouteEntry = {
      pattern: params.pattern,
      resourceType: params.resourceType,
      abort: params.abort,
      status: params.status,
      body: params.body,
      bodyFile: params.bodyFile,
      contentType: params.contentType,
      addHeaders,
      removeHeaders,
      allowOrigin: params.allowOrigin,
      upstream: params.upstream,
      hits: 0,
      handler: async route => {
        if (params.resourceType && route.request().resourceType() !== params.resourceType) {
          await route.fallback();
          return;
        }
        ++entry.hits;
        try {
          await respond(route);
        } catch (error) {
          const requestIsAlive = await route.abort().then(() => true, () => false);
          if (requestIsAlive)
            entry.lastError = String(error instanceof Error ? error.message : error).split('\n')[0];
        }
      },
    };

    await context.addRoute(entry);
    response.addTextResult(`Route added for pattern: ${params.pattern}`);
    response.addCode(`await page.context().route(${escapeWithQuotes(params.pattern)}, async route => { /* route handler */ });`);
  },
});

const routeList = defineTool({
  capability: 'network',

  schema: {
    name: 'browser_route_list',
    title: 'List network routes',
    description: 'List all active network routes',
    inputSchema: z.object({}),
    type: 'readOnly',
  },

  handle: async (context, params, response) => {
    const routes = context.routes();
    if (routes.length === 0) {
      response.addTextResult('No active routes');
      return;
    }

    const lines: string[] = [];
    for (let i = 0; i < routes.length; i++) {
      const route = routes[i];
      const details: string[] = [];
      if (route.resourceType)
        details.push(`resourceType=${route.resourceType}`);
      if (route.abort)
        details.push(`abort=${route.abort}`);
      if (route.status !== undefined)
        details.push(`status=${route.status}`);
      if (route.body !== undefined)
        details.push(`body=${route.body.length > 50 ? route.body.substring(0, 50) + '...' : route.body}`);
      if (route.bodyFile !== undefined)
        details.push(`bodyFile=${route.bodyFile}`);
      if (route.contentType)
        details.push(`contentType=${route.contentType}`);
      if (route.addHeaders)
        details.push(`addHeaders=${JSON.stringify(route.addHeaders)}`);
      if (route.removeHeaders)
        details.push(`removeHeaders=${route.removeHeaders.join(',')}`);
      if (route.allowOrigin !== undefined)
        details.push(`allowOrigin=${route.allowOrigin}`);
      if (route.upstream !== undefined)
        details.push(`upstream=${route.upstream}`);
      details.push(`hits=${route.hits}`);
      if (route.lastError)
        details.push(`lastError=${route.lastError}`);

      lines.push(`${i + 1}. ${route.pattern} (${details.join(', ')})`);
    }
    response.addTextResult(lines.join('\n'));
  },
});

const unroute = defineTool({
  capability: 'network',

  schema: {
    name: 'browser_unroute',
    title: 'Remove network routes',
    description: 'Remove network routes matching a pattern (or all routes if no pattern specified)',
    inputSchema: z.object({
      pattern: z.string().optional().describe('URL pattern to unroute (omit to remove all routes)'),
    }),
    type: 'action',
  },

  handle: async (context, params, response) => {
    const removed = await context.removeRoute(params.pattern);
    if (params.pattern)
      response.addTextResult(`Removed ${removed} route(s) for pattern: ${params.pattern}`);
    else
      response.addTextResult(`Removed all ${removed} route(s)`);
  },
});

export default [
  route,
  routeList,
  unroute,
];
