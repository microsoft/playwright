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

import { test, expect } from './cli-fixtures';

test('browser started by MCP with --bind is bound to server registry', async ({ startClient, cli, cliEnv, server }) => {
  const { client } = await startClient({
    clientName: 'My Agent',
    args: ['--bind'],
    env: cliEnv,
  });
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  const { output } = await cli('list', '--all');
  expect(output).toContain('browser "My Agent"');
});

test('--bind=name binds the browser under the name', async ({ startClient, cli, cliEnv, server }) => {
  const { client } = await startClient({
    clientName: 'My Agent',
    args: ['--bind=my-browser'],
    env: cliEnv,
  });
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  const { output } = await cli('list', '--all');
  expect(output).toContain('browser "my-browser"');
});

test('browser.bind in the config binds the browser', async ({ startClient, cli, cliEnv, server }) => {
  const { client } = await startClient({
    clientName: 'My Agent',
    config: { browser: { bind: 'my-browser' } },
    env: cliEnv,
  });
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  const { output } = await cli('list', '--all');
  expect(output).toContain('browser "my-browser"');
});
