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

import net from 'net';

import type http from 'http';
import type stream from 'stream';

export type RequestCheckOptions = {
  // The host that the server listens on.
  host: string;
  // Names that the user adds to the default list. A name without a port accepts any port. '*' accepts any name.
  allowedHosts?: string[];
  // Where the user sets allowedHosts, for the error message.
  allowedHostsOption?: string;
  // By default, the server refuses all browsers. A server with pages uses isOwnPage().
  isAllowedOrigin?: (origin: string, request: http.IncomingMessage) => boolean;
  // By default, all pages can link to the pages of the server, and can show them in a frame. A server must refuse this
  // when its page starts work as soon as it loads.
  refuseCrossOriginRequests?: boolean;
};

// Returns the reason to refuse the request.
export type RequestCheck = (request: http.IncomingMessage) => string | undefined;

// Protects a server from the web pages in the browser of the user. It is not access control: all other clients can
// send any header. Every server must do this check before all other work, for HTTP requests and WebSocket upgrades.
// See docs/design/server-security.md.
export function createRequestCheck(options: RequestCheckOptions): RequestCheck {
  // Loopback names and the name that the user listens on do not get to a different server through DNS rebinding.
  const allowedHosts = new Set(['localhost', options.host, ...options.allowedHosts ?? []].map(host => host.toLowerCase()));

  return request => {
    const host = request.headers.host?.toLowerCase();
    // Browsers always send Host.
    if (host && !allowedHosts.has('*') && !allowedHosts.has(host)) {
      const hostname = hostnameFromHostHeader(host);
      // DNS rebinding needs a DNS name, so IP addresses are safe.
      if (!allowedHosts.has(hostname) && !net.isIP(hostname.replace(/^\[|\]$/g, '')))
        return `Host "${host}" is not allowed.` + (options.allowedHostsOption ? ` To allow it, add "${hostname}" to ${options.allowedHostsOption}.` : '');
    }

    // The same-origin policy and CORS do not apply to WebSockets. Browsers always send Origin with an upgrade and
    // with a POST, and a page cannot change it. Clients that are not browsers do not send it.
    const origin = request.headers.origin;
    if (origin !== undefined && !options.isAllowedOrigin?.(origin, request))
      return `Web pages from "${origin}" are not allowed.`;
    // A GET can come from a page without Origin. 'none' is a navigation by the user.
    const site = request.headers['sec-fetch-site'] ?? 'none';
    if (!options.isAllowedOrigin && site !== 'none')
      return `Web pages are not allowed.`;
    // 'same-site' is also a different origin, for example another port of localhost.
    if (options.refuseCrossOriginRequests && site !== 'none' && site !== 'same-origin')
      return `Links and frames of other web pages are not allowed. To open this page, paste its address into the address bar.`;
  };
}

// For servers with pages. Their GET and HEAD requests must not change state and must not send CORS headers.
export function isOwnPage(origin: string, request: http.IncomingMessage): boolean {
  // Browsers send Origin for the module scripts of our own pages, and it is not the same as Host when a proxy changes
  // Host. A WebSocket upgrade is also a GET.
  if (['GET', 'HEAD'].includes(request.method ?? '') && request.headers.upgrade === undefined)
    return true;
  // Compare the host and the port, because other servers on localhost have a different port.
  // A proxy can pass the public host in X-Forwarded-Host.
  const hosts = [request.headers.host, request.headers['x-forwarded-host']].flat().join(',').toLowerCase().split(',');
  return hosts.some(host => [`http://${host.trim()}`, `https://${host.trim()}`].includes(origin));
}

export function isLoopbackHost(host: string): boolean {
  return ['localhost', '::1', '[::1]'].includes(host.toLowerCase()) || (net.isIPv4(host) && host.startsWith('127.'));
}

export function parseAllowedHosts(value: string): string[] {
  return value.split(',').map(host => host.trim()).filter(Boolean);
}

function hostnameFromHostHeader(host: string): string {
  return host.replace(/:\d*$/, '');
}

export function refuseRequest(response: http.ServerResponse, reason: string) {
  response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
  response.end(reason);
}

export function refuseUpgrade(request: http.IncomingMessage, socket: stream.Duplex, reason: string) {
  // Nobody else listens for errors on this socket.
  socket.on('error', () => {});
  socket.write(`HTTP/${request.httpVersion} 403 Forbidden\r\n\r\n${reason}`);
  socket.destroy();
}
