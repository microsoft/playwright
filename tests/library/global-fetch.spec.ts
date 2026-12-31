/**
 * Copyright (c) Microsoft Corporation. All rights reserved.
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
import os from 'os';
import * as util from 'util';
import { getPlaywrightVersion, utils } from '../../packages/playwright-core/lib/coreBundle';
import { expect, playwrightTest as base } from '../config/browserTest';

const it = base.extend({
  context: async ({}, use) => {
    throw new Error('global fetch tests should not use context');
  }
});

it.skip(({ mode }) => mode !== 'default');

for (const method of ['fetch', 'delete', 'get', 'head', 'patch', 'post', 'put'] as const) {
  it(`FE-001 ${method} should work @smoke`, async ({ playwright, server }) => {
    const request = await playwright.request.newContext();
    const response = await request[method](server.PREFIX + '/simple.json');
    expect(response.url()).toBe(server.PREFIX + '/simple.json');
    expect(response.status()).toBe(200);
    expect(response.statusText()).toBe('OK');
    expect(response.ok()).toBeTruthy();
    expect(response.headers()['content-type']).toBe('application/json; charset=utf-8');
    expect(response.headersArray()).toContainEqual({ name: 'Content-Type', value: 'application/json; charset=utf-8' });
    expect(await response.text()).toBe('head' === method ? '' : '{"foo": "bar"}\n');
    await request.dispose();
  });
}


it(`FE-002 should dispose global request`, async function({ playwright, server }) {
  const request = await playwright.request.newContext();
  const response = await request.get(server.PREFIX + '/simple.json');
  expect(await response.json()).toEqual({ foo: 'bar' });
  await request.dispose();
  const error = await response.body().catch(e => e);
  expect(error.message).toContain('Response has been disposed');
  await request.dispose();
});

it('FE-003 should support global userAgent option', async ({ playwright, server }) => {
  const request = await playwright.request.newContext({ userAgent: 'My Agent' });
  const [serverRequest, response] = await Promise.all([
    server.waitForRequest('/empty.html'),
    request.get(server.EMPTY_PAGE)
  ]);
  expect(response.ok()).toBeTruthy();
  expect(response.url()).toBe(server.EMPTY_PAGE);
  expect(serverRequest.headers['user-agent']).toBe('My Agent');
  await request.dispose();
});

it('FE-004 should support global timeout option', async ({ playwright, server }) => {
  const request = await playwright.request.newContext({ timeout: 100 });
  server.setRoute('/empty.html', (req, res) => {});
  const error = await request.get(server.EMPTY_PAGE).catch(e => e);
  expect(error.message).toContain('Timeout 100ms exceeded');
  await request.dispose();
});

it('FE-193 should not schedule negative timers for a short positive timeout', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45118' },
}, async ({ request, server, mode }) => {
  it.skip(mode !== 'default', 'The warning is emitted in the process of the server');
  server.setRoute('/empty.html', (req, res) => {});
  const warnings: string[] = [];
  const onWarning = (warning: Error) => warnings.push(warning.name);
  process.on('warning', onWarning);
  try {
    const error = await request.get(server.EMPTY_PAGE, { timeout: 0.001 }).catch(e => e);
    expect(error.message).toContain('Timeout 0.001ms exceeded');
    // Node.js emits a warning for a negative timer delay on the next tick.
    await new Promise(f => setImmediate(f));
    expect(warnings).not.toContain('TimeoutNegativeWarning');
  } finally {
    process.off('warning', onWarning);
  }
});

it('FE-005 should propagate extra http headers with redirects', async ({ playwright, server }) => {
  server.setRedirect('/a/redirect1', '/b/c/redirect2');
  server.setRedirect('/b/c/redirect2', '/simple.json');
  const request = await playwright.request.newContext({ extraHTTPHeaders: { 'My-Secret': 'Value' } });
  const [req1, req2, req3] = await Promise.all([
    server.waitForRequest('/a/redirect1'),
    server.waitForRequest('/b/c/redirect2'),
    server.waitForRequest('/simple.json'),
    request.get(`${server.PREFIX}/a/redirect1`),
  ]);
  expect(req1.headers['my-secret']).toBe('Value');
  expect(req2.headers['my-secret']).toBe('Value');
  expect(req3.headers['my-secret']).toBe('Value');
  await request.dispose();
});

it('FE-006 should preserve authorization on same-origin redirect but strip on cross-origin', async ({ playwright, server }) => {
  server.setRedirect('/same/redirect', '/same/dest');
  server.setRedirect('/cross/redirect', server.CROSS_PROCESS_PREFIX + '/cross/dest');
  const request = await playwright.request.newContext({
    extraHTTPHeaders: { 'Authorization': 'Bearer secret' },
  });

  const [sameDestReq] = await Promise.all([
    server.waitForRequest('/same/dest'),
    request.get(`${server.PREFIX}/same/redirect`),
  ]);
  expect(sameDestReq.headers['authorization']).toBe('Bearer secret');

  const [crossDestReq] = await Promise.all([
    server.waitForRequest('/cross/dest'),
    request.get(`${server.PREFIX}/cross/redirect`),
  ]);
  expect(crossDestReq.headers['authorization']).toBeUndefined();

  await request.dispose();
});

it('FE-007 should support global httpCredentials option', async ({ playwright, server }) => {
  server.setAuth('/empty.html', 'user', 'pass');
  const request1 = await playwright.request.newContext();
  const response1 = await request1.get(server.EMPTY_PAGE);
  expect(response1.status()).toBe(401);
  await request1.dispose();

  const request2 = await playwright.request.newContext({ httpCredentials: { username: 'user', password: 'pass' } });
  const response2 = await request2.get(server.EMPTY_PAGE);
  expect(response2.status()).toBe(200);
  await request2.dispose();
});

it('FE-008 should return error with wrong credentials', async ({ playwright, server }) => {
  server.setAuth('/empty.html', 'user', 'pass');
  const request = await playwright.request.newContext({ httpCredentials: { username: 'user', password: 'wrong' } });
  const response = await request.get(server.EMPTY_PAGE);
  expect(response.status()).toBe(401);
  await request.dispose();
});

it('FE-009 should work with correct credentials and matching origin', async ({ playwright, server }) => {
  server.setAuth('/empty.html', 'user', 'pass');
  const request = await playwright.request.newContext({ httpCredentials: { username: 'user', password: 'pass', origin: server.PREFIX } });
  const response = await request.get(server.EMPTY_PAGE);
  expect(response.status()).toBe(200);
  await request.dispose();
});

it('FE-010 should work with correct credentials and matching origin case insensitive', async ({ playwright, server }) => {
  server.setAuth('/empty.html', 'user', 'pass');
  const request = await playwright.request.newContext({ httpCredentials: { username: 'user', password: 'pass', origin: server.PREFIX.toUpperCase() } });
  const response = await request.get(server.EMPTY_PAGE);
  expect(response.status()).toBe(200);
  await request.dispose();
});

it('FE-011 should return error with correct credentials and mismatching scheme', async ({ playwright, server }) => {
  server.setAuth('/empty.html', 'user', 'pass');
  const request = await playwright.request.newContext({ httpCredentials: { username: 'user', password: 'pass', origin: server.PREFIX.replace('http://', 'https://') } });
  const response = await request.get(server.EMPTY_PAGE);
  expect(response.status()).toBe(401);
  await request.dispose();
});

it('FE-012 should return error with correct credentials and mismatching hostname', async ({ playwright, server }) => {
  server.setAuth('/empty.html', 'user', 'pass');
  const hostname = new URL(server.PREFIX).hostname;
  const origin = server.PREFIX.replace(hostname, 'mismatching-hostname');
  const request = await playwright.request.newContext({ httpCredentials: { username: 'user', password: 'pass', origin: origin } });
  const response = await request.get(server.EMPTY_PAGE);
  expect(response.status()).toBe(401);
  await request.dispose();
});

it('FE-013 should return error with correct credentials and mismatching port', async ({ playwright, server }) => {
  server.setAuth('/empty.html', 'user', 'pass');
  const origin = server.PREFIX.replace(server.PORT.toString(), (server.PORT + 1).toString());
  const request = await playwright.request.newContext({ httpCredentials: { username: 'user', password: 'pass', origin: origin } });
  const response = await request.get(server.EMPTY_PAGE);
  expect(response.status()).toBe(401);
  await request.dispose();
});

it('FE-014 should support WWW-Authenticate: Basic', async ({ playwright, server }) => {
  let credentials;
  server.setRoute('/empty.html', (req, res) => {
    if (!req.headers.authorization) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic' });
      res.end('HTTP Error 401 Unauthorized: Access is denied');
      return;
    }
    credentials = Buffer.from((req.headers.authorization).split(' ')[1] || '', 'base64').toString();
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end();
  });
  const request = await playwright.request.newContext({ httpCredentials: { username: 'user', password: 'pass' } });
  const response = await request.get(server.EMPTY_PAGE);
  expect(response.status()).toBe(200);
  expect(credentials).toBe('user:pass');
  await request.dispose();
});

it('FE-194 should send basic credentials when the server offers other schemes first', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45199' }
}, async ({ playwright, server }) => {
  server.setRoute('/empty.html', (req, res) => {
    const authorized = req.headers.authorization === 'Basic ' + Buffer.from('user:pass').toString('base64');
    res.writeHead(authorized ? 200 : 401, { 'WWW-Authenticate': ['Negotiate', 'NTLM', 'Basic realm="site"'] });
    res.end();
  });
  const request = await playwright.request.newContext({ httpCredentials: { username: 'user', password: 'pass' } });
  const response = await request.get(server.EMPTY_PAGE);
  expect(response.status()).toBe(200);
  await request.dispose();
});

it('FE-195 should match the Basic scheme case-insensitively', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45199' }
}, async ({ playwright, server }) => {
  server.setRoute('/empty.html', (req, res) => {
    const authorized = req.headers.authorization === 'Basic ' + Buffer.from('user:pass').toString('base64');
    res.writeHead(authorized ? 200 : 401, { 'WWW-Authenticate': 'basic realm="site"' });
    res.end();
  });
  const request = await playwright.request.newContext({ httpCredentials: { username: 'user', password: 'pass' } });
  const response = await request.get(server.EMPTY_PAGE);
  expect(response.status()).toBe(200);
  await request.dispose();
});

it('FE-196 should not send basic credentials when only the realm of another scheme mentions Basic', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45199' }
}, async ({ playwright, server }) => {
  const authorizationHeaders: (string | undefined)[] = [];
  server.setRoute('/empty.html', (req, res) => {
    authorizationHeaders.push(req.headers.authorization);
    res.writeHead(401, { 'WWW-Authenticate': 'Digest realm="Not \\"this\\", Basic realm", nonce="1"' });
    res.end();
  });
  const request = await playwright.request.newContext({ httpCredentials: { username: 'user', password: 'pass' } });
  const response = await request.get(server.EMPTY_PAGE);
  expect(response.status()).toBe(401);
  expect(authorizationHeaders).toEqual([undefined]);
  await request.dispose();
});

it('FE-015 should support HTTPCredentials.send', async ({ playwright, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/30534' });
  const request = await playwright.request.newContext({
    httpCredentials: { username: 'user', password: 'pass', origin: server.PREFIX.toUpperCase(), send: 'always' }
  });
  {
    const [serverRequest, response] = await Promise.all([
      server.waitForRequest('/empty.html'),
      request.get(server.EMPTY_PAGE)
    ]);
    expect(serverRequest.headers.authorization).toBe('Basic ' + Buffer.from('user:pass').toString('base64'));
    expect(response.status()).toBe(200);
  }
  {
    const [serverRequest, response] = await Promise.all([
      server.waitForRequest('/empty.html'),
      request.get(server.CROSS_PROCESS_PREFIX + '/empty.html')
    ]);
    // Not sent to another origin.
    expect(serverRequest.headers.authorization).toBe(undefined);
    expect(response.status()).toBe(200);
  }
  await request.dispose();
});

it('FE-016 should support multiple httpCredentials', async ({ playwright, server }) => {
  server.setAuth('/empty.html', 'user1', 'pass1');
  const request = await playwright.request.newContext({
    httpCredentials: [
      { username: 'user1', password: 'pass1', origin: server.PREFIX },
      { username: 'user2', password: 'pass2', origin: server.CROSS_PROCESS_PREFIX },
    ]
  });
  const response1 = await request.get(server.EMPTY_PAGE);
  expect(response1.status()).toBe(200);
  // Wrong credentials are picked for the other origin.
  const response2 = await request.get(server.CROSS_PROCESS_PREFIX + '/empty.html');
  expect(response2.status()).toBe(401);
  await request.dispose();
});

it('FE-017 should support HTTPCredentials.send with multiple httpCredentials', async ({ playwright, server }) => {
  const request = await playwright.request.newContext({
    httpCredentials: [
      { username: 'user1', password: 'pass1', origin: server.PREFIX, send: 'always' },
      { username: 'user2', password: 'pass2', origin: server.CROSS_PROCESS_PREFIX, send: 'unauthorized' },
    ]
  });
  {
    const [serverRequest, response] = await Promise.all([
      server.waitForRequest('/empty.html'),
      request.get(server.EMPTY_PAGE)
    ]);
    expect(serverRequest.headers.authorization).toBe('Basic ' + Buffer.from('user1:pass1').toString('base64'));
    expect(response.status()).toBe(200);
  }
  {
    const [serverRequest, response] = await Promise.all([
      server.waitForRequest('/empty.html'),
      request.get(server.CROSS_PROCESS_PREFIX + '/empty.html')
    ]);
    // This origin has send: 'unauthorized', so credentials are not sent proactively.
    expect(serverRequest.headers.authorization).toBe(undefined);
    expect(response.status()).toBe(200);
  }
  await request.dispose();
});

it('FE-018 should support global ignoreHTTPSErrors option', async ({ playwright, httpsServer }) => {
  const request = await playwright.request.newContext({ ignoreHTTPSErrors: true });
  const response = await request.get(httpsServer.EMPTY_PAGE);
  expect(response.status()).toBe(200);
  await request.dispose();
});

it('FE-019 should propagate ignoreHTTPSErrors on redirects', async ({ playwright, httpsServer }) => {
  httpsServer.setRedirect('/redir', '/empty.html');
  const request = await playwright.request.newContext();
  const response = await request.get(httpsServer.PREFIX + '/redir', { ignoreHTTPSErrors: true });
  expect(response.status()).toBe(200);
  await request.dispose();
});

it('FE-020 should return server address from response', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44007' },
}, async ({ playwright, server }) => {
  const request = await playwright.request.newContext();
  // The second request reuses the keep-alive socket and should report the address as well.
  for (let i = 0; i < 2; i++) {
    const response = await request.get(server.EMPTY_PAGE);
    const addr = await response.serverAddr();
    expect(addr!.ipAddress).toMatch(/^(127\.0\.0\.1|::1)$/);
    expect(addr!.port).toBe(server.PORT);
  }
  server.setRoute('/idle', (req, res) => {
    // Keep the server socket open beyond its advertised timeout.
    res.on('finish', () => req.socket.setTimeout(30_000));
    res.setHeader('Keep-Alive', 'timeout=2');
    res.end('ok');
  });
  const [serverRequest] = await Promise.all([
    server.waitForRequest('/idle'),
    request.get(server.PREFIX + '/idle'),
  ]);
  await expect.poll(() => serverRequest.socket.destroyed, { timeout: 7000 }).toBe(true);
  const response = await request.get(server.EMPTY_PAGE);
  expect(await response.serverAddr()).toEqual({ ipAddress: expect.any(String), port: server.PORT });
  await request.dispose();
});

it('FE-021 should return security details from response', async ({ playwright, httpsServer }) => {
  const request = await playwright.request.newContext({ ignoreHTTPSErrors: true });
  // The second request reuses the keep-alive socket and should report the details as well.
  for (let i = 0; i < 2; i++) {
    const response = await request.get(httpsServer.EMPTY_PAGE);
    expect(await response.securityDetails()).toEqual({ issuer: 'playwright-test', protocol: 'TLSv1.3', subjectName: 'playwright-test', validFrom: 1691708270, validTo: 2007068270 });
  }
  await request.dispose();
});

it('FE-022 should return security details for a resumed TLS session', async ({ playwright, httpsServer }) => {
  const expected = { issuer: 'playwright-test', protocol: 'TLSv1.3', subjectName: 'playwright-test', validFrom: 1691708270, validTo: 2007068270 };
  const request = await playwright.request.newContext({ ignoreHTTPSErrors: true });
  // 'Connection: close' drops the socket, so the next request opens a new one and resumes
  // the cached TLS session. A resumed session does not carry the server certificate.
  const first = await request.get(httpsServer.EMPTY_PAGE, { headers: { connection: 'close' } });
  expect(await first.securityDetails()).toEqual(expected);
  const second = await request.get(httpsServer.EMPTY_PAGE);
  expect(await second.securityDetails()).toEqual(expected);
  await request.dispose();
});

it('FE-023 should return null security details for http response', async ({ playwright, server }) => {
  const request = await playwright.request.newContext();
  const response = await request.get(server.EMPTY_PAGE);
  expect(await response.securityDetails()).toBeNull();
  await request.dispose();
});

it('FE-024 should return security details for certificate with multiple CN attributes', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41815' },
}, async ({ playwright, asset }) => {
  const server = utils.createHttpsServer({
    key: fs.readFileSync(asset('multi-value-rdn/key.pem')),
    cert: fs.readFileSync(asset('multi-value-rdn/cert.pem')),
  }, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const request = await playwright.request.newContext({ ignoreHTTPSErrors: true });
    const response = await request.get(`https://localhost:${server.address().port}/`);
    expect(response.status()).toBe(200);
    const securityDetails = await response.securityDetails();
    expect(securityDetails.subjectName).toBe('localhost');
    expect(securityDetails.issuer).toBe('localhost');
    await request.dispose();
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

it('FE-025 should resolve url relative to global baseURL option', async ({ playwright, server }) => {
  const request = await playwright.request.newContext({ baseURL: server.PREFIX });
  const response = await request.get('/empty.html');
  expect(response.url()).toBe(server.EMPTY_PAGE);
  await request.dispose();
});

it('FE-026 should fallback to given URL if baseURL is bogus', async ({ playwright, server }) => {
  const request = await playwright.request.newContext({ baseURL: 'bogus' });
  const response = await request.get(server.PREFIX + '/empty.html');
  expect(response.url()).toBe(server.EMPTY_PAGE);
  await request.dispose();
});

it('FE-027 should set playwright as user-agent', async ({ playwright, server, isWindows, isLinux, isMac }) => {
  const request = await playwright.request.newContext();
  const [serverRequest] = await Promise.all([
    server.waitForRequest('/empty.html'),
    request.get(server.EMPTY_PAGE)
  ]);
  const userAgentMasked = serverRequest.headers['user-agent']
      .replace(os.arch(), '<ARCH>')
      .replace(getPlaywrightVersion(), 'X.X.X')
      .replace(/\d+/g, 'X');

  const tokens = [];
  if (process.env.CI)
    tokens.push('CI/X');
  const suffix = tokens.length ? ` ${tokens.join(' ')}` : '';

  if (isWindows)
    expect(userAgentMasked).toBe('Playwright/X.X.X (<ARCH>; windows X.X) node/X.X' + suffix);
  else if (isLinux)
    // on ubuntu: distro is 'ubuntu' and version is 'X.X'
    // on manjaro: distro is 'Manjaro' and version is 'unknown'
    expect(userAgentMasked.replace(/<ARCH>; \w+ [^)]+/, '<ARCH>; distro version')).toBe('Playwright/X.X.X (<ARCH>; distro version) node/X.X' + suffix);
  else if (isMac)
    expect(userAgentMasked).toBe('Playwright/X.X.X (<ARCH>; macOS X.X) node/X.X' + suffix);
  await request.dispose();
});

it('FE-028 should be able to construct with context options', async ({ playwright, browserType, server }) => {
  const defaultContextOptions = {};
  await (playwright as any)._instrumentation.runBeforeCreateRequestContext(defaultContextOptions);
  const request = await playwright.request.newContext(defaultContextOptions);
  const response = await request.get(server.EMPTY_PAGE);
  expect(response.ok()).toBeTruthy();
  await request.dispose();
});

it('FE-029 should return empty body', async ({ playwright, server }) => {
  const request = await playwright.request.newContext();
  const response = await request.get(server.EMPTY_PAGE);
  const body = await response.body();
  expect(body.length).toBe(0);
  expect(await response.text()).toBe('');
  await request.dispose();
});

it('FE-030 should abort requests when context is disposed', async ({ playwright, server }) => {
  const connectionClosed = new Promise(resolve => {
    server.setRoute('/empty.html', req => req.socket.on('close', resolve));
  });
  const request = await playwright.request.newContext();
  const results = await Promise.all([
    request.get(server.EMPTY_PAGE).catch(e => e),
    request.post(server.EMPTY_PAGE).catch(e => e),
    request.delete(server.EMPTY_PAGE).catch(e => e),
    server.waitForRequest('/empty.html').then(() => request.dispose())
  ]);
  for (const result of results.slice(0, -1)) {
    expect(result instanceof Error).toBeTruthy();
    expect(result.message).toContain('Request context disposed.');
  }
  await connectionClosed;
  await request.dispose();
});

it('FE-031 should abort redirected requests when context is disposed', async ({ playwright, server }) => {
  server.setRedirect('/redirect', '/test');
  const connectionClosed = new Promise(resolve => {
    server.setRoute('/test', req => req.socket.on('close', resolve));
  });
  const request = await playwright.request.newContext();
  const [result] = await Promise.all([
    request.get(server.PREFIX + '/redirect').catch(e => e),
    server.waitForRequest('/test').then(() => request.dispose())
  ]);
  expect(result instanceof Error).toBeTruthy();
  expect(result.message).toMatch(/Request context disposed|Target page, context or browser has been closed/);
  await connectionClosed;
  await request.dispose();
});

it('FE-032 should remove content-length from redirected post requests', async ({ playwright, server }) => {
  server.setRedirect('/redirect', '/empty.html');
  const request = await playwright.request.newContext();
  const [result, req1, req2] = await Promise.all([
    request.post(server.PREFIX + '/redirect', {
      data: {
        'foo': 'bar'
      }
    }),
    server.waitForRequest('/redirect'),
    server.waitForRequest('/empty.html')
  ]);
  expect(result.status()).toBe(200);
  expect(req1.headers['content-length']).toBe('13');
  expect(req2.headers['content-length']).toBe(undefined);
  await request.dispose();
});


const serialization: [string, any][] = [
  ['object', { 'foo': 'bar' }],
  ['array', ['foo', 'bar', 2021]],
  ['string', 'foo'],
  ['string (falsey)', ''],
  ['bool', true],
  ['bool (false)', false],
  ['number', 2021],
  ['number (falsey)', 0],
  ['null', null],
  ['literal string undefined', 'undefined'],
];
for (const [type, value] of serialization) {
  const stringifiedValue = JSON.stringify(value);
  it(`FE-033 should json stringify ${type} body when content-type is application/json`, {
    annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43388' },
  }, async ({ playwright, server }) => {
    const request = await playwright.request.newContext();
    for (const contentType of ['application/json', 'Application/JSON; charset=utf-8']) {
      const [req] = await Promise.all([
        server.waitForRequest('/empty.html'),
        request.post(server.EMPTY_PAGE, {
          headers: {
            'content-type': contentType
          },
          data: value
        })
      ]);
      const body = await req.postBody;
      expect(body.toString()).toEqual(stringifiedValue);
    }
    await request.dispose();
  });

  it(`FE-034 should not double stringify ${type} body when content-type is application/json`, async ({ playwright, server }) => {
    const request = await playwright.request.newContext();
    const [req] = await Promise.all([
      server.waitForRequest('/empty.html'),
      request.post(server.EMPTY_PAGE, {
        headers: {
          'content-type': 'application/json'
        },
        data: stringifiedValue
      })
    ]);
    const body = await req.postBody;
    expect(body.toString()).toEqual(stringifiedValue);
    await request.dispose();
  });
}

it(`FE-035 should accept already serialized data as Buffer when content-type is application/json`, async ({ playwright, server }) => {
  const request = await playwright.request.newContext();
  const value = JSON.stringify(JSON.stringify({ 'foo': 'bar' }));
  const [req] = await Promise.all([
    server.waitForRequest('/empty.html'),
    request.post(server.EMPTY_PAGE, {
      headers: {
        'content-type': 'application/json'
      },
      data: Buffer.from(value, 'utf8')
    })
  ]);
  const body = await req.postBody;
  expect(body.toString()).toEqual(value);
  await request.dispose();
});

it(`FE-036 should have nice toString`, async ({ playwright, server }) => {
  const request = await playwright.request.newContext();
  const response = await request.post(server.EMPTY_PAGE, {
    headers: {
      'content-type': 'application/json'
    },
    data: 'My post data'
  });
  const str = response[util.inspect.custom]();
  expect(str).toContain('APIResponse: 200 OK');
  for (const { name, value } of response.headersArray())
    expect(str).toContain(`  ${name}: ${value}`);
  await request.dispose();
});

it('FE-037 should not fail on empty body with encoding', async ({ playwright, server }) => {
  const request = await playwright.request.newContext();
  for (const method of ['head', 'put']) {
    for (const encoding of ['br', 'gzip', 'deflate']) {
      server.setRoute('/empty.html', (req, res) => {
        res.writeHead(200, {
          'Content-Encoding': encoding,
          'Content-Type': 'text/plain',
        });
        res.end();
      });
      const response = await request[method](server.EMPTY_PAGE);
      expect(response.status()).toBe(200);
      expect((await response.body()).length).toBe(0);
    }
  }
  await request.dispose();
});

it('FE-038 should return body for failing requests', async ({ playwright, server }) => {
  const request = await playwright.request.newContext();
  for (const method of ['head', 'put', 'trace']) {
    server.setRoute('/empty.html', (req, res) => {
      res.writeHead(404, { 'Content-Length': 10, 'Content-Type': 'text/plain' });
      res.end('Not found.');
    });
    const response = await request.fetch(server.EMPTY_PAGE, { method });
    expect(response.status()).toBe(404);
    // HEAD response returns empty body in node http module.
    expect(await response.text()).toBe(method === 'head' ? '' : 'Not found.');
  }
  await request.dispose();
});

const HTTP_METHODS = ['GET', 'PUT', 'POST', 'OPTIONS', 'HEAD', 'PATCH'] as const;

it('FE-039 should throw an error when maxRedirects is exceeded', async ({ playwright, server }) => {
  server.setRedirect('/a/redirect1', '/b/c/redirect2');
  server.setRedirect('/b/c/redirect2', '/b/c/redirect3');
  server.setRedirect('/b/c/redirect3', '/b/c/redirect4');
  server.setRedirect('/b/c/redirect4', '/simple.json');

  const request = await playwright.request.newContext();
  for (const method of HTTP_METHODS) {
    for (const maxRedirects of [1, 2, 3])
      await expect(async () => request.fetch(`${server.PREFIX}/a/redirect1`, { method: method, maxRedirects: maxRedirects })).rejects.toThrow('Max redirect count exceeded');
  }
  await request.dispose();
});

it('FE-040 should not follow redirects when maxRedirects is set to 0', async ({ playwright, server }) => {
  server.setRedirect('/a/redirect1', '/b/c/redirect2');
  server.setRedirect('/b/c/redirect2', '/simple.json');

  const request = await playwright.request.newContext();
  for (const method of HTTP_METHODS){
    const response = await request.fetch(`${server.PREFIX}/a/redirect1`, { method, maxRedirects: 0 });
    expect(response.headers()['location']).toBe('/b/c/redirect2');
    expect(response.status()).toBe(302);
  }
  await request.dispose();
});

it('FE-041 should throw an error when maxRedirects is less than 0', async ({ playwright, server }) => {
  server.setRedirect('/a/redirect1', '/b/c/redirect2');
  server.setRedirect('/b/c/redirect2', '/simple.json');

  const request = await playwright.request.newContext();
  for (const method of HTTP_METHODS)
    await expect(async () => request.fetch(`${server.PREFIX}/a/redirect1`, { method, maxRedirects: -1 })).rejects.toThrow(`'maxRedirects' must be greater than or equal to '0'`);
  await request.dispose();
});

it('FE-042 should not follow redirects when maxRedirects is set to 0 in newContext', async ({ playwright, server }) => {
  server.setRedirect('/a/redirect1', '/b/c/redirect2');
  server.setRedirect('/b/c/redirect2', '/simple.json');

  const request = await playwright.request.newContext({ maxRedirects: 0 });
  for (const method of HTTP_METHODS) {
    const response = await request.fetch(`${server.PREFIX}/a/redirect1`, { method });
    expect(response.headers()['location']).toBe('/b/c/redirect2');
    expect(response.status()).toBe(302);
  }
  await request.dispose();
});

it('FE-043 should follow redirects up to maxRedirects limit set in newContext', async ({ playwright, server }) => {
  server.setRedirect('/a/redirect1', '/b/c/redirect2');
  server.setRedirect('/b/c/redirect2', '/b/c/redirect3');
  server.setRedirect('/b/c/redirect3', '/b/c/redirect4');
  server.setRedirect('/b/c/redirect4', '/simple.json');

  for (const maxRedirects of [1, 2, 3, 4]) {
    const request = await playwright.request.newContext({ maxRedirects });
    for (const method of HTTP_METHODS) {
      if (maxRedirects < 4) {
        await expect(async () => request.fetch(`${server.PREFIX}/a/redirect1`, { method }))
            .rejects.toThrow('Max redirect count exceeded');
      } else {
        const response = await request.fetch(`${server.PREFIX}/a/redirect1`, { method });
        expect(response.status()).toBe(200);
      }
    }
    await request.dispose();
  }
});

it('FE-044 should use maxRedirects from fetch when provided, overriding newContext', async ({ playwright, server }) => {
  server.setRedirect('/a/redirect1', '/b/c/redirect2');
  server.setRedirect('/b/c/redirect2', '/b/c/redirect3');
  server.setRedirect('/b/c/redirect3', '/b/c/redirect4');
  server.setRedirect('/b/c/redirect4', '/simple.json');

  const request = await playwright.request.newContext({ maxRedirects: 1 });
  for (const method of HTTP_METHODS) {
    const response = await request.fetch(`${server.PREFIX}/a/redirect1`, { method, maxRedirects: 4 });
    expect(response.status()).toBe(200);
  }
  await request.dispose();
});

it('FE-045 should keep headers capitalization', async ({ playwright, server }) => {
  const request = await playwright.request.newContext();
  const [serverRequest, response] = await Promise.all([
    server.waitForRequest('/empty.html'),
    request.get(server.EMPTY_PAGE, {
      headers: {
        'X-fOo': 'vaLUE',
      }
    }),
  ]);
  expect(response.ok()).toBeTruthy();
  expect(serverRequest.rawHeaders).toContain('X-fOo');
  expect(serverRequest.rawHeaders).toContain('vaLUE');
  await request.dispose();
});

it('FE-046 should serialize post data on the client', async ({ playwright, server }) => {
  const request = await playwright.request.newContext();
  const serverReq = server.waitForRequest('/empty.html');
  let onStack: boolean = true;
  const postReq = request.post(server.EMPTY_PAGE, {
    data: {
      toJSON() {
        if (!onStack)
          throw new Error('Should not be called on the server');
        return { 'foo': 'bar' };
      }
    }
  });
  onStack = false;
  await postReq;
  const body = await (await serverReq).postBody;
  expect(body.toString()).toBe('{"foo":"bar"}');
  await request.dispose();
});

it('FE-047 should throw after dispose', async ({ playwright, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/27822' });
  const request = await playwright.request.newContext();
  await request.dispose();
  await expect(request.get(server.EMPTY_PAGE)).rejects.toThrow('Target page, context or browser has been closed');
});

it('FE-048 should retry ECONNRESET', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/30978' }
}, async ({ playwright, server }) => {
  const request = await playwright.request.newContext();
  let requestCount = 0;
  server.setRoute('/test', (req, res) => {
    if (requestCount++ < 3) {
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('Hello!');
  });
  const response = await request.fetch(server.PREFIX + '/test', { maxRetries: 3 });
  expect(response.status()).toBe(200);
  expect(await response.text()).toBe('Hello!');
  expect(requestCount).toBe(4);
  await request.dispose();
});

it('FE-049 should expose node error code on network errors', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42532' }
}, async ({ playwright, server }) => {
  // Reset the connection so that node reports a system error instead of a plain 'socket hang up'.
  server.setRoute('/reset', req => req.socket.resetAndDestroy());
  const request = await playwright.request.newContext();
  const error = await request.get(server.PREFIX + '/reset', { maxRetries: 0 }).catch(e => e);
  expect(error.message).toContain('ECONNRESET');
  expect(error.code).toBe('ECONNRESET');
  expect(error.syscall).toBe(undefined);
  expect(error.errno).toBe(undefined);
  await request.dispose();
});

it('FE-050 should append node error code to the message', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42532' }
}, async ({ playwright, server }) => {
  // Node reports this one as a plain 'socket hang up' that does not mention the code.
  server.setRoute('/hangup', req => req.socket.destroy());
  const request = await playwright.request.newContext();
  const error = await request.get(server.PREFIX + '/hangup', { maxRetries: 0 }).catch(e => e);
  expect(error.message).toContain('socket hang up (ECONNRESET)');
  expect(error.code).toBe('ECONNRESET');
  await request.dispose();
});

it('FE-051 should not crash when server refuses body before reading it', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42074' }
}, async ({ playwright, server }) => {
  // Respond without reading the body, then reset. Node emits a late write
  // EPIPE/ECONNRESET on the request socket; without a listener that becomes an
  // unhandled 'error' and kills the process.
  server.setRoute('/refuse', (req, res) => {
    req.pause();
    setTimeout(() => {
      res.writeHead(413, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'too large' }));
      req.socket.destroy();
    }, 50);
  });

  const request = await playwright.request.newContext();
  // Large body so the client is still writing when the reset lands.
  // Prefer CROSS_PROCESS_PREFIX (127.0.0.1) over PREFIX (localhost/::1) for a stable race.
  const result = await request.post(server.CROSS_PROCESS_PREFIX + '/refuse', {
    data: Buffer.alloc(20 * 1024 * 1024, 0x78),
    headers: { 'content-type': 'text/plain' },
    maxRetries: 0,
  }).catch(e => e);
  if (result instanceof Error) {
    expect(result.message).toMatch(/apiRequestContext\.post|ECONNRESET|EPIPE|ECONNABORTED|socket/i);
  } else {
    expect(result.status()).toBe(413);
    expect(await result.text()).toBe(JSON.stringify({ error: 'too large' }));
  }
  await request.dispose();
});

it('FE-052 should throw when failOnStatusCode is set to true inside APIRequest context options', async ({ playwright, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/34204' });
  const request = await playwright.request.newContext({ failOnStatusCode: true });
  server.setRoute('/empty.html', (req, res) => {
    res.writeHead(404, { 'Content-Length': 10, 'Content-Type': 'text/plain' });
    res.end('Not found.');
  });
  const error = await request.fetch(server.EMPTY_PAGE).catch(e => e);
  expect(error.message).toContain('404 Not Found');
  await request.dispose();
});

it('FE-053 should not throw when failOnStatusCode is set to false inside APIRequest context options', async ({ playwright, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/34204' });
  const request = await playwright.request.newContext({ failOnStatusCode: false });
  server.setRoute('/empty.html', (req, res) => {
    res.writeHead(404, { 'Content-Length': 10, 'Content-Type': 'text/plain' });
    res.end('Not found.');
  });
  const response = await request.fetch(server.EMPTY_PAGE);
  expect(response.status()).toBe(404);
  await request.dispose();
});
