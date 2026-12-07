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

test('browser started by MCP is only bound when opted in', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1884' },
}, async ({ startClient, cli, cliEnv, server }) => {
  for (const [index, options] of [
    {},
    { args: ['--isolated'] },
    { args: ['--bind'] },
    { config: { browser: { bind: true } } },
    { env: { PLAYWRIGHT_MCP_BIND: '1' } },
  ].entries()) {
    const clientName = `My Agent ${index}`;
    const { client } = await startClient({
      ...options,
      clientName,
      env: { ...cliEnv, ...options.env },
    });
    expect(await client.callTool({
      name: 'browser_navigate',
      arguments: { url: server.HELLO_WORLD },
    })).toHaveResponse({
      snapshot: expect.stringContaining('Hello, world!'),
    });

    const { output } = await cli('list', '--all');
    if (index < 2)
      expect(output).not.toContain(clientName);
    else
      expect(output).toContain(clientName);
    await client.close();
  }
});
