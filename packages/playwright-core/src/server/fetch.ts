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

import http from 'http';
import https from 'https';
import { Transform, pipeline } from 'stream';
import { TLSSocket } from 'tls';
import * as zlib from 'zlib';

import { createGuid } from '@utils/crypto';
import { assert } from '@isomorphic/assert';
import { constructURLBasedOnBaseURL } from '@isomorphic/urlMatch';
import { eventsHelper } from '@utils/eventsHelper';
import { monotonicTime } from '@isomorphic/time';
import { createProxyAgent, flattenAggregateError, happyEyeballsOptions } from '@utils/network';
import { getUserAgent } from './userAgent';
import { BrowserContext, findMatchingHttpCredentials, verifyClientCertificates } from './browserContext';
import { CookieStore, parseCookieNameValue, parseRawCookie, serializeCookieNameValue } from './cookieStore';
import { MultipartFormData } from './formData';
import { cookieMatchesClearFilter, domainMatches, filterCookies, rewriteCookies } from './network';
import { TargetClosedError } from './errors';
import { SdkObject } from './instrumentation';
import { isAbortError } from './progress';
import { getMatchingTLSOptionsForOrigin, rewriteOpenSSLErrorIfNeeded } from './socksClientCertificatesInterceptor';
import { Tracing } from './trace/recorder/tracing';

import type net from 'net';

import type { Playwright } from './playwright';
import type { Progress } from './progress';
import type { ClearCookiesOptions } from './network';
import type * as types from './types';
import type { HeadersArray, ProxySettings } from './types';
import type { HttpCredentials } from '@protocol/structs';
import type { RegisteredListener } from '@utils/eventsHelper';
import type * as channels from './channels';
import type * as har from '@isomorphic/trace/versions/har';
import type { LookupAddress } from 'dns';
import type { Readable, TransformCallback } from 'stream';


type FetchRequestOptions = {
  userAgent: string;
  extraHTTPHeaders?: HeadersArray;
  failOnStatusCode?: boolean;
  httpCredentials?: HttpCredentials[];
  proxy?: ProxySettings;
  ignoreHTTPSErrors?: boolean;
  maxRedirects?: number;
  baseURL?: string;
  clientCertificates?: types.BrowserContextOptions['clientCertificates'];
};

type HeadersObject = Readonly<{ [name: string]: string }>;

export type APIRequestEvent = {
  url: URL,
  method: string,
  headers: HeadersObject,
  cookies: channels.NameValue[],
  postData?: Buffer
};

export type APIRequestFinishedEvent = {
  requestEvent: APIRequestEvent,
  httpVersion: string;
  headers: http.IncomingHttpHeaders;
  cookies: channels.NetworkCookie[];
  rawHeaders: string[];
  statusCode: number;
  statusMessage: string;
  body?: Buffer;
  timings: har.Timings;
  serverIPAddress?: string;
  serverPort?: number;
  securityDetails?: har.SecurityDetails;
};

type SendRequestOptions = Omit<https.RequestOptions, 'agent'> & {
  maxRedirects: number,
  headers: HeadersObject,
  __testHookLookup?: (hostname: string) => LookupAddress[]
};

type SendRequestResult = {
  body: Buffer,
  log: string[],
  response: Omit<channels.APIResponse, 'fetchUid'>,
};

export abstract class APIRequestContext extends SdkObject {
  static Events = {
    Dispose: 'dispose',

    Request: 'request',
    RequestFinished: 'requestfinished',
  };

  readonly fetchResponses: Map<string, Buffer> = new Map();
  readonly fetchLog: Map<string, string[]> = new Map();
  protected static allInstances: Set<APIRequestContext> = new Set();
  _closeReason: string | undefined;
  private _disposed = false;
  // Certificate details observed during a full TLS handshake are cached by endpoint, so that
  // future requests that use a resumed TLS session can report security details.
  private _certificateDetails = new Map<string, har.SecurityDetails>();
  // Custom https agent ensures that we have our own TLS connection, and not reuse an existing
  // one from the global Node.js agent.
  private _agentForProtocol = new Map<string, http.Agent>();

  static findResponseBody(guid: string): Buffer | undefined {
    for (const request of APIRequestContext.allInstances) {
      const body = request.fetchResponses.get(guid);
      if (body)
        return body;
    }
    return undefined;
  }

  constructor(parent: SdkObject) {
    super(parent, 'request-context');
    this.attribution.context = this;
    APIRequestContext.allInstances.add(this);
  }

  abstract storageState(progress: Progress, params: { indexedDB?: boolean, opfs?: boolean }): Promise<channels.APIRequestContextStorageStateResult>;

  fetchResponseBody(progress: Progress, fetchUid: string): Buffer | undefined {
    return this.fetchResponses.get(fetchUid);
  }

  fetchLogForUid(progress: Progress, fetchUid: string): string[] {
    return this.fetchLog.get(fetchUid) || [];
  }

  disposeResponse(progress: Progress, fetchUid: string) {
    this._disposeResponse(fetchUid);
  }

  abstract tracing(): Tracing;

  abstract dispose(options: { reason?: string }): Promise<void>;

  abstract _defaultOptions(): FetchRequestOptions;
  abstract addCookies(cookies: channels.SetNetworkCookie[]): Promise<void>;
  abstract cookies(progress: Progress, urls: string[]): Promise<channels.NetworkCookie[]>;
  abstract clearCookies(options: ClearCookiesOptions): Promise<void>;

  protected _disposeImpl() {
    this._disposed = true;
    APIRequestContext.allInstances.delete(this);
    this.fetchResponses.clear();
    this.fetchLog.clear();
    for (const agent of this._agentForProtocol.values())
      agent.destroy();
    this._agentForProtocol.clear();
    this._certificateDetails.clear();
    this.emit(APIRequestContext.Events.Dispose);
  }

  private _ensureAgent(protocol: string): http.Agent {
    let agent = this._agentForProtocol.get(protocol);
    if (!agent) {
      // Aligned with the default Node.js global agent options. Connection options such as
      // `lookup` stay per-request, since agent options take precedence over request ones.
      const options = { keepAlive: true, timeout: 5000 };
      agent = protocol === 'https:' ? new https.Agent(options) : new http.Agent(options);
      this._agentForProtocol.set(protocol, agent);
    }
    return agent;
  }

  _disposeResponse(fetchUid: string) {
    this.fetchResponses.delete(fetchUid);
    this.fetchLog.delete(fetchUid);
  }

  private _storeResponseBody(body: Buffer): string {
    const uid = createGuid();
    this.fetchResponses.set(uid, body);
    return uid;
  }

  async fetch(progress: Progress, params: channels.APIRequestContextFetchParams): Promise<channels.APIResponse> {
    const defaults = this._defaultOptions();
    const headers: HeadersObject = {
      'user-agent': defaults.userAgent,
      'accept': '*/*',
      'accept-encoding': 'gzip,deflate,br',
    };

    if (defaults.extraHTTPHeaders) {
      for (const { name, value } of defaults.extraHTTPHeaders)
        setHeader(headers, name, value);
    }

    if (params.headers) {
      for (const { name, value } of params.headers)
        setHeader(headers, name, value);
    }

    const requestUrl = new URL(constructURLBasedOnBaseURL(defaults.baseURL, params.url));
    if (params.encodedParams) {
      // Append to the query that the URL already has, like the object form does.
      const encodedParams = params.encodedParams.replace(/^\?/, '');
      if (encodedParams)
        requestUrl.search = requestUrl.search ? requestUrl.search + '&' + encodedParams : encodedParams;
    } else if (params.params) {
      for (const { name, value } of params.params)
        requestUrl.searchParams.append(name, value);
    }

    const credentials = this._getHttpCredentials(requestUrl);
    if (credentials?.send === 'always')
      setBasicAuthorizationHeader(headers, credentials);

    const method = params.method?.toUpperCase() || 'GET';
    let maxRedirects = params.maxRedirects ?? (defaults.maxRedirects ?? 20);
    maxRedirects = maxRedirects === 0 ? -1 : maxRedirects;

    const options: SendRequestOptions = {
      method,
      headers,
      maxRedirects,
      __testHookLookup: (params as any).__testHookLookup,
    };
    // rejectUnauthorized = undefined is treated as true in Node.js 12.
    if (params.ignoreHTTPSErrors || defaults.ignoreHTTPSErrors)
      options.rejectUnauthorized = false;

    const postData = serializePostData(params, headers);
    if (postData)
      setHeader(headers, 'content-length', String(postData.byteLength));
    const { body, log, response } = await this._sendRequestWithRetries(progress, requestUrl, options, postData, params.maxRetries);
    const failOnStatusCode = params.failOnStatusCode !== undefined ? params.failOnStatusCode : !!defaults.failOnStatusCode;
    if (failOnStatusCode && (response.status < 200 || response.status >= 400)) {
      let responseText = '';
      if (body.byteLength) {
        let text = body.toString('utf8');
        if (text.length > 1000)
          text = text.substring(0, 997) + '...';
        responseText = `\nResponse text:\n${text}`;
      }
      throw new Error(`${response.status} ${response.statusText}${responseText}`);
    }
    const fetchUid = this._storeResponseBody(body);
    this.fetchLog.set(fetchUid, log);
    return { ...response, fetchUid };
  }

  private _parseSetCookieHeader(responseUrl: string, setCookie: string[] | undefined): channels.NetworkCookie[] {
    if (!setCookie)
      return [];
    const url = new URL(responseUrl);
    // https://datatracker.ietf.org/doc/html/rfc6265#section-5.1.4
    const defaultPath = '/' + url.pathname.substr(1).split('/').slice(0, -1).join('/');
    const cookies: channels.NetworkCookie[] = [];
    for (const header of setCookie) {
      // Decode cookie value?
      const cookie: channels.NetworkCookie | null = parseCookie(header);
      if (!cookie)
        continue;
      // https://datatracker.ietf.org/doc/html/rfc6265#section-5.2.3
      if (!cookie.domain)
        cookie.domain = url.hostname;
      else
        assert(cookie.domain.startsWith('.') || !cookie.domain.includes('.'));
      if (!domainMatches(url.hostname, cookie.domain!))
        continue;
      // https://datatracker.ietf.org/doc/html/rfc6265#section-5.2.4
      if (!cookie.path || !cookie.path.startsWith('/'))
        cookie.path = defaultPath;
      cookies.push(cookie);
    }
    return cookies;
  }

  private async _updateRequestCookieHeader(progress: Progress, url: URL, headers: HeadersObject) {
    if (getHeader(headers, 'cookie') !== undefined)
      return;
    const cookies = await this.cookies(progress, [url.toString()]);
    // https://datatracker.ietf.org/doc/html/rfc6265#section-5.4: cookies with longer paths go first.
    // Servers often read only the first cookie of a name, so the order changes which value they see.
    cookies.sort((a, b) => b.path.length - a.path.length);
    if (cookies.length) {
      const valueArray = cookies.map(serializeCookieNameValue);
      setHeader(headers, 'cookie', valueArray.join('; '));
    }
  }

  private async _sendRequestWithRetries(progress: Progress, url: URL, options: SendRequestOptions, postData?: Buffer, maxRetries?: number): Promise<SendRequestResult> {
    const log: string[] = [];
    maxRetries ??= 0;
    let backoff = 250;
    for (let i = 0; i <= maxRetries; i++) {
      try {
        return await this._sendRequest(progress, log, url, options, postData);
      } catch (e) {
        if (isAbortError(e))
          throw e;
        e = rewriteOpenSSLErrorIfNeeded(e);
        if (maxRetries === 0)
          throw e;
        if (i === maxRetries)
          throw new Error(`Failed after ${i + 1} attempt(s): ${e}`);
        // Retry on connection reset only.
        if (e.code !== 'ECONNRESET')
          throw e;
        const message = `  Received ECONNRESET, will retry after ${backoff}ms.`;
        log.push(message);
        progress.log(message);
        await progress.wait(backoff);
        backoff *= 2;
      }
    }
    throw new Error('Unreachable');
  }

  private async _sendRequest(progress: Progress, log: string[], url: URL, options: SendRequestOptions, postData?: Buffer): Promise<SendRequestResult>{
    const fetchLog = (message: string) => {
      log.push(message);
      progress.log(message);
    };
    await this._updateRequestCookieHeader(progress, url, options.headers);

    const requestCookies = getHeader(options.headers, 'cookie')?.split(';').map(parseCookieNameValue) || [];
    const requestEvent: APIRequestEvent = {
      url,
      method: options.method!,
      headers: options.headers,
      cookies: requestCookies,
      postData
    };
    this.emit(APIRequestContext.Events.Request, requestEvent);

    if (this._disposed)
      throw new TargetClosedError(this._closeReason || 'Request context disposed.');

    let destroyRequest: (() => void) | undefined;
    const resultPromise = new Promise<SendRequestResult>((fulfill, reject) => {
      const requestConstructor: ((url: URL, options: http.RequestOptions, callback?: (res: http.IncomingMessage) => void) => http.ClientRequest)
        = (url.protocol === 'https:' ? https : http).request;
      // Proxy bypass rules and client certificates are resolved per hop, so that
      // a redirect target picks its own agent and TLS options. Without a proxy agent,
      // use this context's own agent (keep-alive, Happy Eyeballs).
      const requestOptions: https.RequestOptions = {
        ...options,
        ...happyEyeballsOptions,
        ...getMatchingTLSOptionsForOrigin(this._defaultOptions().clientCertificates, url.origin),
        agent: createProxyAgent(this._defaultOptions().proxy, url) ?? this._ensureAgent(url.protocol),
      };
      if (options.__testHookLookup)
        requestOptions.lookup = lookupWithTestHook(options.__testHookLookup);

      const startAt = monotonicTime();
      const startAtWallTime = Date.now();
      let reusedSocketAt: number | undefined;
      let dnsLookupAt: number | undefined;
      let tcpConnectionAt: number | undefined;
      let tlsHandshakeAt: number | undefined;
      let requestFinishAt: number | undefined;
      let serverIPAddress: string | undefined;
      let serverPort: number | undefined;

      let securityDetails: har.SecurityDetails | undefined;
      const certificateCacheKey = `${url.host}:${(options as https.RequestOptions).servername ?? ''}`;
      let responseReceived = false;

      const listeners: RegisteredListener[] = [];

      const handleRequestError = (error: Error) => {
        // Write errors after we received a response are swallowed, following undici behaviour:
        // https://github.com/nodejs/undici/blob/01a912e49a50c48009ed2639d2a457a6ec26752a/lib/dispatcher/client-h1.js#L735
        if (responseReceived && isNetworkConnectionError(error))
          return;
        reject(flattenAggregateError(error));
      };

      const request = requestConstructor(url, requestOptions as any, async response => {
        responseReceived = true;
        const responseAt = monotonicTime();

        const notifyRequestFinished = (body?: Buffer) => {
          const endAt = monotonicTime();
          // spec: http://www.softwareishard.com/blog/har-12-spec/#timings
          const connectEnd = tlsHandshakeAt ?? tcpConnectionAt;
          const requestStartAt = connectEnd ?? reusedSocketAt;
          const timings: har.Timings = {
            send: requestFinishAt! - (requestStartAt ?? startAt),
            wait: responseAt - requestFinishAt!,
            receive: endAt - responseAt,
            dns: dnsLookupAt ? dnsLookupAt - startAt : -1,
            connect: connectEnd ? connectEnd - (dnsLookupAt ?? startAt) : -1, // "If [ssl] is defined then the time is also included in the connect field "
            ssl: tlsHandshakeAt ? tlsHandshakeAt - tcpConnectionAt! : -1,
            blocked: reusedSocketAt ? reusedSocketAt - startAt : -1,
          };

          // spec: https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming
          const resourceTiming: channels.ResourceTiming = {
            startTime: startAtWallTime,
            domainLookupStart: dnsLookupAt ? 0 : -1,
            domainLookupEnd: dnsLookupAt ? dnsLookupAt - startAt : -1,
            connectStart: tcpConnectionAt ? (dnsLookupAt ?? startAt) - startAt : -1,
            secureConnectionStart: tlsHandshakeAt && tcpConnectionAt ? tcpConnectionAt - startAt : -1,
            connectEnd: connectEnd ? connectEnd - startAt : -1,
            requestStart: requestStartAt ? requestStartAt - startAt : -1,
            responseStart: responseAt - startAt,
          };

          const requestFinishedEvent: APIRequestFinishedEvent = {
            requestEvent,
            httpVersion: response.httpVersion,
            statusCode: response.statusCode || 0,
            statusMessage: response.statusMessage || '',
            headers: response.headers,
            rawHeaders: response.rawHeaders,
            cookies,
            body,
            timings,
            serverIPAddress,
            serverPort,
            securityDetails,
          };
          this.emit(APIRequestContext.Events.RequestFinished, requestFinishedEvent);
          return { resourceTiming, responseEndTiming: endAt - startAt };
        };
        fetchLog(`← ${response.statusCode} ${response.statusMessage}`);
        for (const [name, value] of Object.entries(response.headers))
          fetchLog(`  ${name}: ${value}`);

        const cookies = this._parseSetCookieHeader(response.url || url.toString(), response.headers['set-cookie']) ;
        if (cookies.length) {
          try {
            await this.addCookies(cookies);
          } catch (e) {
            // Cookie value is limited by 4096 characters in the browsers. If setCookies failed,
            // we try setting each cookie individually just in case only some of them are bad.
            await Promise.all(cookies.map(c => this.addCookies([c]).catch(() => {})));
          }
        }

        if (redirectStatus.includes(response.statusCode!) && options.maxRedirects >= 0) {
          if (options.maxRedirects === 0) {
            reject(new Error('Max redirect count exceeded'));
            request.destroy();
            return;
          }
          const headers = { ...options.headers };
          removeHeader(headers, `cookie`);

          // HTTP-redirect fetch step 13 (https://fetch.spec.whatwg.org/#http-redirect-fetch)
          const status = response.statusCode!;
          let method = options.method!;
          if ((status === 301 || status === 302) && method === 'POST' ||
              status === 303 && !['GET', 'HEAD'].includes(method)) {
            method = 'GET';
            postData = undefined;
            removeHeader(headers, `content-encoding`);
            removeHeader(headers, `content-language`);
            removeHeader(headers, `content-length`);
            removeHeader(headers, `content-location`);
            removeHeader(headers, `content-type`);
          }


          const redirectOptions: SendRequestOptions = {
            method,
            headers,
            maxRedirects: options.maxRedirects - 1,
            __testHookLookup: options.__testHookLookup,
          };
          // rejectUnauthorized = undefined is treated as true in node 12.
          if (options.rejectUnauthorized === false)
            redirectOptions.rejectUnauthorized = false;

          // HTTP-redirect fetch step 4: If locationURL is null, then return response.
          // Best-effort UTF-8 decoding, per spec it's US-ASCII only, but browsers are more lenient.
          // Node.js parses it as Latin1 via std::v8::String, so we convert it to UTF-8.
          const locationHeaderValue = Buffer.from(response.headers.location ?? '', 'latin1').toString('utf8');
          if (locationHeaderValue) {
            let locationURL;
            try {
              locationURL = new URL(locationHeaderValue, url);
            } catch (error) {
              reject(new Error(`uri requested responds with an invalid redirect URL: ${locationHeaderValue}`));
              request.destroy();
              return;
            }

            setHeader(headers, 'host', locationURL.host);

            // Drop credentials scoped to the original origin on cross-origin redirects.
            if (locationURL.origin !== url.origin)
              removeHeader(headers, 'authorization');

            notifyRequestFinished();
            fulfill(this._sendRequest(progress, log, locationURL, redirectOptions, postData));
            request.destroy();
            return;
          }
        }
        if (response.statusCode === 401 && !getHeader(options.headers, 'authorization')) {
          const credentials = this._getHttpCredentials(url);
          if (credentials && offersBasicAuthentication(response.headers['www-authenticate'])) {
            setBasicAuthorizationHeader(options.headers, credentials);
            notifyRequestFinished();
            fulfill(this._sendRequest(progress, log, url, options, postData));
            request.destroy();
            return;
          }
        }
        const chunks: Buffer[] = [];
        const notifyBodyFinished = () => {
          const body = Buffer.concat(chunks);
          const { resourceTiming, responseEndTiming } = notifyRequestFinished(body);
          fulfill({
            body,
            log,
            response: {
              url: response.url || url.toString(),
              status: response.statusCode || 0,
              statusText: response.statusMessage || '',
              headers: toHeadersArray(response.rawHeaders),
              securityDetails,
              serverAddr: serverIPAddress !== undefined && serverPort !== undefined ? { ipAddress: serverIPAddress, port: serverPort } : undefined,
              timing: resourceTiming,
              responseEndTiming,
            },
          });
        };

        let body: Readable = response;
        let transform: Transform | undefined;
        const encoding = response.headers['content-encoding']?.toLowerCase();
        if (encoding === 'gzip' || encoding === 'x-gzip') {
          transform = zlib.createGunzip({
            flush: zlib.constants.Z_SYNC_FLUSH,
            finishFlush: zlib.constants.Z_SYNC_FLUSH
          });
        } else if (encoding === 'br') {
          transform = zlib.createBrotliDecompress({
            flush: zlib.constants.BROTLI_OPERATION_FLUSH,
            finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH
          });
        } else if (encoding === 'deflate') {
          transform = zlib.createInflate();
        }
        if (transform) {
          // Brotli and deflate decompressors throw if the input stream is empty.
          const emptyStreamTransform = new SafeEmptyStreamTransform(notifyBodyFinished);
          body = pipeline(response, emptyStreamTransform, transform, e => {
            if (e) {
              if (isNetworkConnectionError(e))
                reject(e);
              else
                reject(new Error(`failed to decompress '${encoding}' encoding: ${e.message}`));
            }
          });
          body.on('error', e => {
            if (isNetworkConnectionError(e))
              reject(e);
            else
              reject(new Error(`failed to decompress '${encoding}' encoding: ${e}`));
          });
        } else {
          response.on('aborted', () => reject(new Error('aborted')));
          body.on('error', reject);
        }

        body.on('data', chunk => chunks.push(chunk));
        body.on('end', notifyBodyFinished);
      });
      request.on('error', handleRequestError);
      destroyRequest = () => request.destroy();

      listeners.push(
          eventsHelper.addEventListener(this, APIRequestContext.Events.Dispose, () => {
            reject(new TargetClosedError(this._closeReason || 'Request context disposed.'));
            request.destroy();
          })
      );
      request.on('close', () => eventsHelper.removeEventListeners(listeners));

      const captureSecurityDetails = (socket: net.Socket) => {
        if (!(socket instanceof TLSSocket))
          return;
        const protocol = socket.getProtocol() ?? undefined;
        const peerCertificate = socket.getPeerCertificate();
        // getPeerCertificate() can return null for an already-destroyed socket.
        // See https://github.com/microsoft/playwright/issues/43728.
        if (!peerCertificate)
          return;
        if (!peerCertificate.valid_from) {
          // A resumed TLS session returns an empty getPeerCertificate(), and we use the cached data.
          securityDetails = { ...this._certificateDetails.get(certificateCacheKey), protocol };
          return;
        }
        // Multi-value RDNs are reported as string arrays, take the first common name.
        const commonName = (field: string | string[] | undefined) => Array.isArray(field) ? field[0] : field;
        securityDetails = {
          protocol,
          subjectName: commonName(peerCertificate.subject?.CN),
          validFrom: new Date(peerCertificate.valid_from).getTime() / 1000,
          validTo: new Date(peerCertificate.valid_to).getTime() / 1000,
          issuer: commonName(peerCertificate.issuer?.CN)
        };
        this._certificateDetails.set(certificateCacheKey, securityDetails);
      };

      request.on('socket', socket => {
        serverIPAddress = socket.remoteAddress;
        serverPort = socket.remotePort;

        socket.on('error', handleRequestError);
        // Drop on keep-alive reuse so listeners do not accumulate. Keep if destroyed:
        // a late write EPIPE may still fire after a refused-body reset.
        request.once('close', () => {
          if (!socket.destroyed)
            socket.off('error', handleRequestError);
        });

        if (request.reusedSocket) {
          reusedSocketAt = monotonicTime();
          captureSecurityDetails(socket);
          return;
        }

        listeners.push(
            eventsHelper.addEventListener(socket, 'lookup', () => { dnsLookupAt = monotonicTime(); }),
            eventsHelper.addEventListener(socket, 'connect', () => {
              tcpConnectionAt = monotonicTime();
              serverIPAddress = socket.remoteAddress;
              serverPort = socket.remotePort;
            }),
            eventsHelper.addEventListener(socket, 'secureConnect', () => {
              tlsHandshakeAt = monotonicTime();
              captureSecurityDetails(socket);
            }),
        );
      });
      request.on('finish', () => { requestFinishAt = monotonicTime(); });

      fetchLog(`→ ${options.method} ${url.toString()}`);
      if (options.headers) {
        for (const [name, value] of Object.entries(options.headers))
          fetchLog(`  ${name}: ${value}`);
      }

      if (postData)
        request.write(postData);
      request.end();
    });

    return progress.race(resultPromise).catch(error => {
      destroyRequest?.();
      throw error;
    });
  }

  private _getHttpCredentials(url: URL) {
    return findMatchingHttpCredentials(this._defaultOptions().httpCredentials, url.toString());
  }
}

class SafeEmptyStreamTransform extends Transform {
  private _receivedSomeData: boolean = false;
  private _onEmptyStreamCallback: () => void;

  constructor(onEmptyStreamCallback: () => void) {
    super();
    this._onEmptyStreamCallback = onEmptyStreamCallback;
  }
  override _transform(chunk: any, encoding: BufferEncoding, callback: TransformCallback): void {
    this._receivedSomeData = true;
    callback(null, chunk);
  }
  override _flush(callback: TransformCallback): void {
    if (this._receivedSomeData)
      callback(null);
    else
      this._onEmptyStreamCallback();
  }
}

export class BrowserContextAPIRequestContext extends APIRequestContext {
  private readonly _context: BrowserContext;
  private readonly _tracing: Tracing;

  constructor(context: BrowserContext) {
    super(context);
    this._context = context;
    this._tracing = new Tracing(this, context._browser.options.tracesDir);
    context.once(BrowserContext.Events.Close, () => this._disposeImpl());
  }

  override tracing() {
    return this._tracing;
  }

  override async dispose(options: { reason?: string }) {
    this._closeReason = options.reason;
    await this._tracing.flush();
    this.fetchResponses.clear();
  }

  _defaultOptions(): FetchRequestOptions {
    return {
      userAgent: this._context._options.userAgent || this._context._browser.userAgent(),
      extraHTTPHeaders: this._context._options.extraHTTPHeaders,
      failOnStatusCode: undefined,
      httpCredentials: this._context._options.httpCredentials,
      proxy: this._context._options.proxy || this._context._browser.options.proxy,
      ignoreHTTPSErrors: this._context._options.ignoreHTTPSErrors,
      baseURL: this._context._options.baseURL,
      clientCertificates: this._context._options.clientCertificates,
    };
  }

  async addCookies(cookies: channels.SetNetworkCookie[]): Promise<void> {
    await this._context.addCookies(cookies);
  }

  async cookies(progress: Progress, urls: string[]): Promise<channels.NetworkCookie[]> {
    return await this._context.cookies(progress, urls);
  }

  async clearCookies(options: ClearCookiesOptions): Promise<void> {
    await this._context.clearCookies(options);
  }

  override async storageState(progress: Progress, params: { indexedDB?: boolean, opfs?: boolean }): Promise<channels.APIRequestContextStorageStateResult> {
    return this._context.storageState(progress, params);
  }
}


export class GlobalAPIRequestContext extends APIRequestContext {
  private readonly _cookieStore: CookieStore = new CookieStore();
  private readonly _options: FetchRequestOptions;
  private readonly _origins: channels.OriginStorage[] | undefined;
  private readonly _tracing: Tracing;

  constructor(playwright: Playwright, options: channels.PlaywrightNewRequestOptions) {
    super(playwright);
    if (options.storageState) {
      this._origins = options.storageState.origins?.map(origin => ({ indexedDB: [], opfs: [], ...origin }));
      this._cookieStore.addCookies(options.storageState.cookies || []);
    }
    verifyClientCertificates(options.clientCertificates);
    this._options = {
      baseURL: options.baseURL,
      userAgent: options.userAgent || getUserAgent(),
      extraHTTPHeaders: options.extraHTTPHeaders,
      failOnStatusCode: !!options.failOnStatusCode,
      ignoreHTTPSErrors: !!options.ignoreHTTPSErrors,
      maxRedirects: options.maxRedirects,
      httpCredentials: options.httpCredentials,
      clientCertificates: options.clientCertificates,
      proxy: options.proxy,
    };
    this._tracing = new Tracing(this, options.tracesDir);
  }

  override tracing() {
    return this._tracing;
  }

  override async dispose(options: { reason?: string }) {
    this._closeReason = options.reason;
    await this._tracing.flush();
    await this._tracing.deleteTmpTracesDir();
    this._disposeImpl();
  }

  _defaultOptions(): FetchRequestOptions {
    return this._options;
  }

  async addCookies(cookies: channels.SetNetworkCookie[]): Promise<void> {
    this._cookieStore.addCookies(rewriteCookies(cookies).map(c => ({
      expires: -1,
      httpOnly: false,
      secure: false,
      sameSite: 'Lax',
      ...c,
      domain: c.domain!,
      path: c.path!,
    })));
  }

  async cookies(progress: Progress, urls: string[]): Promise<channels.NetworkCookie[]> {
    return filterCookies(this._cookieStore.allCookies(), urls);
  }

  async clearCookies(options: ClearCookiesOptions): Promise<void> {
    this._cookieStore.removeCookies(cookie => cookieMatchesClearFilter(cookie, options));
  }

  override async storageState(progress: Progress, { indexedDB = false, opfs = false }: { indexedDB?: boolean, opfs?: boolean }): Promise<channels.APIRequestContextStorageStateResult> {
    return {
      cookies: this._cookieStore.allCookies(),
      origins: (this._origins || []).map(origin => ({
        ...origin,
        indexedDB: indexedDB ? origin.indexedDB : [],
        opfs: opfs ? origin.opfs : undefined,
      })),
    };
  }
}

function toHeadersArray(rawHeaders: string[]): types.HeadersArray {
  const result: types.HeadersArray = [];
  for (let i = 0; i < rawHeaders.length; i += 2)
    result.push({ name: rawHeaders[i], value: rawHeaders[i + 1] });
  return result;
}

const redirectStatus = [301, 302, 303, 307, 308];

function parseCookie(header: string): channels.NetworkCookie | null {
  const raw = parseRawCookie(header);
  if (!raw)
    return null;
  const cookie: channels.NetworkCookie = {
    domain: '',
    path: '',
    expires: -1,
    httpOnly: false,
    secure: false,
    // From https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Set-Cookie/SameSite
    // The cookie-sending behavior if SameSite is not specified is SameSite=Lax.
    sameSite: 'Lax',
    ...raw
  };
  return cookie;
}

function serializePostData(params: channels.APIRequestContextFetchParams, headers: HeadersObject): Buffer | undefined {
  assert((params.postData ? 1 : 0) + (params.jsonData ? 1 : 0) + (params.formData ? 1 : 0) + (params.multipartData ? 1 : 0) <= 1, `Only one of 'data', 'form' or 'multipart' can be specified`);
  if (params.jsonData !== undefined) {
    setHeader(headers, 'content-type', 'application/json', true);
    return Buffer.from(params.jsonData, 'utf8');
  } else if (params.formData) {
    const searchParams = new URLSearchParams();
    for (const { name, value } of params.formData)
      searchParams.append(name, value);
    setHeader(headers, 'content-type', 'application/x-www-form-urlencoded', true);
    return Buffer.from(searchParams.toString(), 'utf8');
  } else if (params.multipartData) {
    const formData = new MultipartFormData();
    for (const field of params.multipartData) {
      if (field.file)
        formData.addFileField(field.name, field.file);
      else if (field.value !== undefined)
        formData.addField(field.name, field.value);
    }
    setHeader(headers, 'content-type', formData.contentTypeHeader(), true);
    return formData.finish();
  } else if (params.postData !== undefined) {
    setHeader(headers, 'content-type', 'application/octet-stream', true);
    return params.postData;
  }
  return undefined;
}

function setHeader(headers: { [name: string]: string }, name: string, value: string, keepExisting = false) {
  const existing = Object.entries(headers).find(pair => pair[0].toLowerCase() === name.toLowerCase());
  if (!existing)
    headers[name] = value;
  else if (!keepExisting)
    headers[existing[0]] = value;
}

function getHeader(headers: HeadersObject, name: string) {
  const existing = Object.entries(headers).find(pair => pair[0].toLowerCase() === name.toLowerCase());
  return existing ? existing[1] : undefined;
}

function removeHeader(headers: { [name: string]: string }, name: string) {
  const existing = Object.entries(headers).find(pair => pair[0].toLowerCase() === name.toLowerCase());
  if (existing)
    delete headers[existing[0]];
}

function isNetworkConnectionError(e: any): boolean {
  const code = e?.code;
  return code === 'ECONNRESET' || code === 'EPIPE' || code === 'ECONNABORTED';
}

// https://datatracker.ietf.org/doc/html/rfc9110#section-11.6.1
function offersBasicAuthentication(header: string | undefined): boolean {
  // Both challenges and their parameters are separated by commas, and quoted values can contain commas too.
  const withoutQuotedValues = (header ?? '').replace(/"(?:\\.|[^"\\])*"/g, '');
  return withoutQuotedValues.split(',').some(part => /^\s*basic(\s|$)/i.test(part));
}

function setBasicAuthorizationHeader(headers: { [name: string]: string }, credentials: HttpCredentials) {
  const { username, password } = credentials;
  const encoded = Buffer.from(`${username || ''}:${password || ''}`).toString('base64');
  setHeader(headers, 'authorization', `Basic ${encoded}`);
}

function lookupWithTestHook(testHookLookup: (hostname: string) => LookupAddress[]): net.LookupFunction {
  return (hostname, options, callback) => {
    setImmediate(() => {
      let addresses: LookupAddress[];
      try {
        addresses = testHookLookup(hostname);
      } catch (error) {
        callback(error as NodeJS.ErrnoException, '');
        return;
      }
      if (options.all)
        callback(null, addresses);
      else
        callback(null, addresses[0].address, addresses[0].family);
    });
  };
}
