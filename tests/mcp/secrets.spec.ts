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

import fs from 'node:fs';

import { test, expect, parseResponse, consoleEntries } from './fixtures';

test('browser_type', async ({ startClient, server }) => {
  const secretsFile = test.info().outputPath('secrets.env');
  await fs.promises.writeFile(secretsFile, 'X-PASSWORD=password123');

  const { client } = await startClient({
    args: ['--secrets', secretsFile],
  });

  server.setContent('/', `
    <!DOCTYPE html>
    <html>
      <input type='keypress' onkeypress="console.log('Key pressed:', event.key, ', Text:', event.target.value)"></input>
    </html>
  `, 'text/html');

  await client.callTool({
    name: 'browser_navigate',
    arguments: {
      url: server.PREFIX,
    },
  });

  {
    const response = await client.callTool({
      name: 'browser_type',
      arguments: {
        element: 'textbox',
        target: 'e2',
        text: 'X-PASSWORD',
        submit: true,
      },
    });
    expect(response).toHaveResponse({
      code: `await page.getByRole('textbox').fill(process.env['X-PASSWORD']);
await page.getByRole('textbox').press('Enter');`,
      snapshot: expect.stringMatching(/textbox (\[active\] )?\[ref=e2\]: <secret>X-PASSWORD<\/secret>/),
    });
  }

  expect(await client.callTool({
    name: 'browser_console_messages',
  })).toHaveResponse({
    result: expect.stringContaining(`[LOG] Key pressed: Enter , Text: <secret>X-PASSWORD</secret>`),
  });
});


test('secrets are redacted in console log artifact', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41509' } }, async ({ startClient, server }) => {
  const secretsFile = test.info().outputPath('secrets.env');
  await fs.promises.writeFile(secretsFile, 'X-PASSWORD=password123');

  const { client } = await startClient({
    args: ['--secrets', secretsFile],
  });

  server.setContent('/', `
    <!DOCTYPE html>
    <html>
      <input type='keypress' onkeypress="console.log('Key pressed:', event.key, ', Text:', event.target.value)"></input>
    </html>
  `, 'text/html');

  await client.callTool({
    name: 'browser_navigate',
    arguments: {
      url: server.PREFIX,
    },
  });

  const response = parseResponse(await client.callTool({
    name: 'browser_type',
    arguments: {
      element: 'textbox',
      target: 'e2',
      text: 'X-PASSWORD',
      submit: true,
    },
  }));

  const consoleLog = await consoleEntries(response);
  expect(consoleLog).not.toContain('password123');
  expect(consoleLog).toContain('<secret>X-PASSWORD</secret>');
});

test('browser_fill_form', async ({ startClient, server }) => {
  const secretsFile = test.info().outputPath('secrets.env');
  await fs.promises.writeFile(secretsFile, 'X-PASSWORD=password123');

  const { client } = await startClient({
    args: ['--secrets', secretsFile],
  });

  server.setContent('/', `
    <!DOCTYPE html>
    <html>
      <body>
        <form>
          <label>
            <input type="email" id="email" name="email" />
            Email
          </label>
          <label>
            <input type="password" id="name" name="password" />
            Password
          </label>
        </form>
      </body>
    </html>
  `, 'text/html');

  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  expect(await client.callTool({
    name: 'browser_fill_form',
    arguments: {
      fields: [
        {
          name: 'Email textbox',
          type: 'textbox',
          target: 'e4',
          value: 'John Doe'
        },
        {
          name: 'Password textbox',
          type: 'textbox',
          target: 'e6',
          value: 'X-PASSWORD'
        },
      ]
    },
  })).toHaveResponse({
    code: `await page.getByRole('textbox', { name: 'Email' }).fill('John Doe');
await page.getByRole('textbox', { name: 'Password' }).fill(process.env['X-PASSWORD']);`,
  });

  expect(await client.callTool({
    name: 'browser_snapshot',
    arguments: {},
  })).toHaveResponse({
    inlineSnapshot: expect.stringContaining(`- textbox \"Password\" [active] [ref=e6]: <secret>X-PASSWORD</secret>`),
  });
});

test('empty secret value is ignored', async ({ startClient, server }) => {
  const secretsFile = test.info().outputPath('secrets.env');
  await fs.promises.writeFile(secretsFile, 'EMPTY_SECRET=\nX-PASSWORD=password123');

  const { client } = await startClient({
    args: ['--secrets', secretsFile],
  });

  server.setContent('/', `
    <!DOCTYPE html>
    <html>
      <body><p>hello password123</p></body>
    </html>
  `, 'text/html');

  const response = await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  // Response should not be mangled by empty secret replacement
  expect(response).toHaveResponse({
    snapshot: expect.stringContaining(`<secret>X-PASSWORD</secret>`),
  });
});

test('redacts sensitive headers in request error call logs', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1931' },
}, async ({ startClient, server }) => {
  server.setRoute('/unauthorized', (req, res) => {
    res.writeHead(401, {
      'Set-Cookie': ['session=RESPONSE_CANARY; Path=/', 'refresh=REFRESH_CANARY; Path=/'],
      'Content-Type': 'text/plain',
    });
    res.end('Unauthorized');
  });

  const { client } = await startClient({
    config: {
      browser: {
        contextOptions: {
          extraHTTPHeaders: {
            'Authorization': 'Bearer AUTH_CANARY',
            'pRoXy-AuThOrIzAtIoN': 'Basic PROXY_CANARY',
            'X-Diagnostic': 'keep-me',
          },
        },
      },
    },
  });

  const setup = await client.callTool({
    name: 'browser_run_code_unsafe',
    arguments: {
      code: `async (page) => {
        await page.context().addCookies([{ name: 'session', value: 'COOKIE_CANARY', url: '${server.PREFIX}' }]);
      }`,
    },
  });
  expect(setup.isError).toBeFalsy();

  const response = await client.callTool({
    name: 'browser_run_code_unsafe',
    arguments: {
      code: `async (page) => {
        await page.context().request.get('${server.PREFIX}/unauthorized', { failOnStatusCode: true });
      }`,
    },
  });
  expect(response).toHaveResponse({
    isError: true,
    error: expect.stringContaining('401 Unauthorized'),
  });
  const error = parseResponse(response).error;
  expect(error).toContain('Call log:');
  expect(error).toContain('cookie: <redacted>');
  expect(error).toContain('Authorization: <redacted>');
  expect(error).toContain('pRoXy-AuThOrIzAtIoN: <redacted>');
  expect(error).toContain('set-cookie: <redacted>');
  expect(error).toContain('X-Diagnostic: keep-me');
  expect(error).toContain('content-type: text/plain');
  expect(JSON.stringify(response)).not.toContain('CANARY');
});

test('can show sensitive headers without disabling configured secrets', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1931' },
}, async ({ startClient, server }) => {
  server.setRoute('/unauthorized', (req, res) => {
    res.writeHead(401, { 'Set-Cookie': 'session=RESPONSE_CANARY; Path=/' });
    res.end('Unauthorized');
  });
  const { client } = await startClient({
    args: ['--show-sensitive-headers'],
    config: {
      secrets: { TOKEN: 'AUTH_CANARY' },
      browser: {
        contextOptions: {
          extraHTTPHeaders: {
            Cookie: 'session=COOKIE_CANARY',
            Authorization: 'Bearer AUTH_CANARY',
          },
        },
      },
    },
  });
  const response = await client.callTool({
    name: 'browser_run_code_unsafe',
    arguments: {
      code: `async (page) => {
        await page.context().request.get('${server.PREFIX}/unauthorized', { failOnStatusCode: true });
      }`,
    },
  });
  expect(response).toHaveResponse({ isError: true });
  const error = parseResponse(response).error;
  expect(error).toContain('Cookie: session=COOKIE_CANARY');
  expect(error).toContain('set-cookie: session=RESPONSE_CANARY; Path=/');
  expect(error).toContain('Authorization: Bearer <secret>TOKEN</secret>');
  expect(JSON.stringify(response)).not.toContain('AUTH_CANARY');
});

test('redacts url parameter values', { annotation: [
  { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1791' },
  { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43799' },
] }, async ({ startClient, server }) => {
  const { client } = await startClient({
    args: ['--redact-url-params=code,access_token'],
  });

  server.setRedirect('/login', '/app?code=abc123&state=s1#access_token=jwt.payload.sig&token_type=bearer');
  server.setContent('/app?code=abc123&state=s1', `<title>App</title><a href="/next?code=def456">Next</a>`, 'text/html');

  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX + '/login' },
  })).toHaveResponse({
    page: `- Page URL: ${server.PREFIX}/app?code=<redacted>&state=s1#access_token=<redacted>&token_type=bearer
- Page Title: App`,
    snapshot: expect.stringContaining(`/url: /next?code=<redacted>`),
  });

  expect(await client.callTool({
    name: 'browser_tabs',
    arguments: { action: 'list' },
  })).toHaveResponse({
    result: `- 0: (current) [App](${server.PREFIX}/app?code=<redacted>&state=s1#access_token=<redacted>&token_type=bearer)`,
  });

  const network = await client.callTool({
    name: 'browser_network_requests',
    arguments: { static: true },
  });
  expect(network).toHaveResponse({
    result: expect.stringContaining(`[GET] ${server.PREFIX}/app?code=<redacted>&state=s1 => [200] OK`),
  });

  const index = Number(parseResponse(network).result.match(/^(\d+)\. \[GET\] .*\/app\?/m)![1]);
  expect(await client.callTool({
    name: 'browser_network_request',
    arguments: { index },
  })).toHaveResponse({
    result: expect.stringContaining(`#${index} [GET] ${server.PREFIX}/app?code=<redacted>&state=s1`),
  });

  await client.callTool({
    name: 'browser_network_requests',
    arguments: { static: true, filename: 'network.log' },
  });
  const networkLog = await fs.promises.readFile(test.info().outputPath('network.log'), 'utf-8');
  expect(networkLog).toContain(`[GET] ${server.PREFIX}/app?code=<redacted>&state=s1 => [200] OK`);
  expect(networkLog).not.toContain('abc123');
});
