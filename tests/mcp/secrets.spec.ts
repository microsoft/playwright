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

test('secrets are redacted when HTML-escaped', async ({ startClient, server }) => {
  const secretsFile = test.info().outputPath('secrets.env');
  await fs.promises.writeFile(secretsFile, `X-PASSWORD=p<a&s"s'w>`);

  const { client } = await startClient({
    args: ['--secrets', secretsFile],
  });

  server.setContent('/', `<div title="p&lt;a&amp;s&#34;s&#x27;w&gt;">p&lt;a&amp;s&#34;s&#x27;w&gt;</div>`, 'text/html');
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  const response = await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: `() => document.body.innerHTML` },
  });
  expect(response).toHaveResponse({
    result: expect.stringContaining('<div title=\\"<secret>X-PASSWORD</secret>\\"><secret>X-PASSWORD</secret></div>'),
  });
});

test('secrets are redacted when URL-encoded', async ({ startClient, server }) => {
  const secretsFile = test.info().outputPath('secrets.env');
  await fs.promises.writeFile(secretsFile, 'X-EMAIL=user+tag@example.com\nX-PASSWORD=pass word!');

  const { client } = await startClient({
    args: ['--secrets', secretsFile],
  });

  // encodeURIComponent for the email; form encoding ('+' for space) for the password.
  const query = `email=${encodeURIComponent('user+tag@example.com')}&password=${new URLSearchParams({ p: 'pass word!' }).toString().slice(2)}`;
  server.setContent(`/login?${query}`, `<title>Login</title>`, 'text/html');

  const response = await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${server.PREFIX}/login?${query}` },
  });
  expect(response).toHaveResponse({
    page: `- Page URL: ${server.PREFIX}/login?email=<secret>X-EMAIL</secret>&password=<secret>X-PASSWORD</secret>
- Page Title: Login`,
  });
  const text = JSON.stringify(response);
  expect(text).not.toContain('example.com');
  expect(text).not.toContain('pass+word');
});

test('secrets are redacted when unicode-escaped in page JSON', async ({ startClient, server }) => {
  const secretsFile = test.info().outputPath('secrets.env');
  await fs.promises.writeFile(secretsFile, 'X-PASSWORD=p<a"ss');

  const { client } = await startClient({
    args: ['--secrets', secretsFile],
  });

  // Servers write "<" in inline <script> JSON as <, so that a value cannot close the tag.
  server.setContent('/', `<script id="state" type="application/json">{"password":"p\\u003ca\\"ss"}</script>`, 'text/html');
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  const response = await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: `() => document.getElementById('state').textContent` },
  });
  expect(response).toHaveResponse({
    result: expect.stringContaining('password\\":\\"<secret>X-PASSWORD</secret>\\"'),
  });
});

test('secrets are redacted in a mix of encodings', async ({ startClient, server }) => {
  const secretsFile = test.info().outputPath('secrets.env');
  await fs.promises.writeFile(secretsFile, 'X-PASSWORD=p<a s"w');

  const { client } = await startClient({
    args: ['--secrets', secretsFile],
  });

  // Raw "<", percent-encoded space and unicode-escaped quote in one value.
  server.setContent('/', `<div id="value">p&lt;a%20s\\u0022w</div>`, 'text/html');
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  const response = await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: `() => document.getElementById('value').textContent` },
  });
  expect(response).toHaveResponse({
    result: '"<secret>X-PASSWORD</secret>"',
  });
});
