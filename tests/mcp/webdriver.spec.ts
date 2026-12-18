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

import { test, expect } from './fixtures';

test('do not falsely advertise user agent as a test driver', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1915' },
}, async ({ client, server, mcpBrowser }) => {
  test.skip(mcpBrowser === 'firefox');
  test.skip(mcpBrowser === 'webkit');
  server.setRoute('/', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`
      <body></body>
      <script>
        document.body.textContent = 'webdriver: ' + navigator.webdriver + ', userAgent: ' + navigator.userAgent;
      </script>
    `);
  });

  const request = server.waitForRequest('/');
  const response = await client.callTool({
    name: 'browser_navigate',
    arguments: {
      url: server.PREFIX,
    },
  });
  expect(response).toHaveResponse({
    snapshot: expect.stringContaining(`webdriver: false`),
  });
  expect(response).toHaveResponse({
    snapshot: expect.not.stringContaining('HeadlessChrome'),
  });
  expect((await request).headers['user-agent']).not.toContain('HeadlessChrome');
});
