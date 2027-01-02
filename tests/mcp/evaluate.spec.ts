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
import path from 'path';

import { test, expect } from './fixtures';

test('browser_evaluate', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43752' } }, async ({ client, server }) => {
  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  })).toHaveResponse({
    page: expect.stringContaining(`- Page Title: Title`),
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: '() => document.title',
    },
  })).toHaveResponse({
    result: `"Title"`,
    code: `await page.evaluate('() => document.title');`,
  });

  server.setRoute('/sandboxed', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/plain',
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; sandbox`,
    });
    res.end('Hello, sandbox');
  });
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX + '/sandboxed' },
  });
  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: '() => document.body.textContent' },
  })).toHaveResponse({
    result: `"Hello, sandbox"`,
  });
});

test('browser_evaluate (element)', async ({ client, server }) => {
  server.setContent('/', `
    <body style="background-color: red">Hello, world!</body>
  `, 'text/html');
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: 'element => element.style.backgroundColor',
      element: 'body',
      target: 'e1',
    },
  })).toHaveResponse({
    result: `"red"`,
    code: `await page.getByText('Hello, world!').evaluate('element => element.style.backgroundColor');`,
  });
});

test('browser_evaluate object', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1838' } }, async ({ client, server }) => {
  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  })).toHaveResponse({
    page: expect.stringContaining(`- Page Title: Title`),
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: '() => ({ title: document.title, url: document.URL })',
    },
  })).toHaveResponse({
    result: JSON.stringify({ title: 'Title', url: server.HELLO_WORLD }, null, 2),
    code: `await page.evaluate('() => ({ title: document.title, url: document.URL })');`,
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `() => {
        window.evaluationCount = (window.evaluationCount || 0) + 1;
        const result = {
          bigint: 10n,
          regexp: /ab+c/i,
          date: new Date('2026-01-01T00:00:00Z'),
          numbers: [NaN, Infinity, -Infinity, -0],
          missing: undefined,
          nested: { a: { b: { c: { d: 'value' } } } },
        };
        result.self = result;
        return result;
      }`,
    },
  })).toHaveResponse({
    result: `<ref *1> {
  bigint: 10n,
  regexp: /ab+c/i,
  date: 2026-01-01T00:00:00.000Z,
  numbers: [
    NaN,
    Infinity,
    -Infinity,
    -0
  ],
  missing: undefined,
  nested: {
    a: {
      b: {
        c: {
          d: 'value'
        }
      }
    }
  },
  self: [Circular *1]
}`,
    isError: undefined,
  });
  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: '() => window.evaluationCount' },
  })).toHaveResponse({ result: '1' });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: `() => new Date('2026-01-01T00:00:00Z')`, format: 'json' },
  })).toHaveResponse({ result: '"2026-01-01T00:00:00.000Z"' });
});

test('browser_evaluate expression', async ({ client, server }) => {
  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  })).toHaveResponse({
    page: expect.stringContaining(`- Page Title: Title`),
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: '(1+1)',
    },
  })).toHaveResponse({
    result: `2`,
    code: `await page.evaluate('() => ((1+1))');`,
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: '[1,2,3].map(x => x*2)',
    },
  })).toHaveResponse({
    result: `[\n  2,\n  4,\n  6\n]`,
    code: `await page.evaluate('() => ([1,2,3].map(x => x*2))');`,
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: 'function foo() { return 1; }',
    },
  })).toHaveResponse({
    result: `1`,
    code: `await page.evaluate('function foo() { return 1; }');`,
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: 'async () => 42',
    },
  })).toHaveResponse({
    result: `42`,
    code: `await page.evaluate('async () => 42');`,
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: 'Promise.resolve(42)',
    },
  })).toHaveResponse({
    result: `42`,
    code: `await page.evaluate('() => (Promise.resolve(42))');`,
  });
});

test('browser_evaluate format', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44295' } }, async ({ client, server }, testInfo) => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  const expression = `() => 'first line\\nsecond line\\n'`;
  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: expression, filename: 'eval-out.txt' },
  })).toHaveResponse({
    result: expect.stringContaining('eval-out.txt'),
  });
  expect(await fs.promises.readFile(testInfo.outputPath('eval-out.txt'), 'utf8')).toBe(JSON.stringify('first line\nsecond line\n'));

  await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: expression, filename: 'eval-out.json', format: 'string' },
  });
  expect(await fs.promises.readFile(testInfo.outputPath('eval-out.json'), 'utf8')).toBe('first line\nsecond line\n');

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: expression, format: 'string' },
  })).toHaveResponse({ result: 'first line\nsecond line' });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: expression, format: 'default' },
  })).toHaveResponse({ result: JSON.stringify('first line\nsecond line\n') });

  await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: `() => ({ a: 1 })`, filename: 'eval-object.txt', format: 'json' },
  });
  expect(await fs.promises.readFile(testInfo.outputPath('eval-object.txt'), 'utf8')).toBe(JSON.stringify({ a: 1 }, null, 2));
});

test('browser_evaluate shared object reference', async ({ client, server }) => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: '() => { const shared = { x: 1 }; return { a: shared, b: shared }; }',
    },
  })).toHaveResponse({
    result: JSON.stringify({ a: { x: 1 }, b: { x: 1 } }, null, 2),
  });
});

test('browser_evaluate shared array reference', async ({ client, server }) => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: '() => { const shared = [1, 2]; return { a: shared, b: shared }; }',
    },
  })).toHaveResponse({
    result: JSON.stringify({ a: [1, 2], b: [1, 2] }, null, 2),
  });
});

test('browser_evaluate circular reference', async ({ client, server }) => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: '() => { const result = { x: 1 }; result.self = result; return result; }',
    },
  })).toHaveResponse({
    result: `<ref *1> {
  x: 1,
  self: [Circular *1]
}`,
  });
});

test('browser_evaluate rejects dangling output symlinks outside the workspace', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44825' } }, async ({ startClient }, testInfo) => {
  test.skip(process.platform === 'win32', 'Creating symlinks requires elevated privileges on Windows');

  const workspace = testInfo.outputPath('workspace');
  await fs.promises.mkdir(workspace);
  await fs.promises.symlink('../outside.txt', path.join(workspace, 'dangling.txt'));

  const { client } = await startClient({
    cwd: workspace,
    args: ['--output-dir', workspace, '--isolated'],
  });
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: 'about:blank' },
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: `() => 'marker'`, format: 'string', filename: 'dangling.txt' },
  })).toHaveResponse({
    isError: true,
    error: expect.stringMatching('File access denied: .* is outside allowed roots'),
  });
  expect(fs.existsSync(testInfo.outputPath('outside.txt'))).toBe(false);
});

test('browser_evaluate rejects dangling output symlinks that leave the workspace through a linked folder', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44825' } }, async ({ startClient }, testInfo) => {
  test.skip(process.platform === 'win32', 'Creating symlinks requires elevated privileges on Windows');

  const workspace = testInfo.outputPath('workspace');
  await fs.promises.mkdir(workspace);
  await fs.promises.mkdir(testInfo.outputPath('outside', 'nested'), { recursive: true });
  await fs.promises.symlink('../outside/nested', path.join(workspace, 'folder'));
  await fs.promises.symlink('folder/../created.txt', path.join(workspace, 'dangling.txt'));

  const { client } = await startClient({
    cwd: workspace,
    args: ['--output-dir', workspace, '--isolated'],
  });
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: 'about:blank' },
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: `() => 'marker'`, format: 'string', filename: 'dangling.txt' },
  })).toHaveResponse({
    isError: true,
    error: expect.stringMatching('File access denied: .* is outside allowed roots'),
  });
  expect(fs.existsSync(testInfo.outputPath('outside', 'created.txt'))).toBe(false);
});

test('browser_evaluate (error)', async ({ client, server }) => {
  expect(await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.HELLO_WORLD },
  })).toHaveResponse({
    page: expect.stringContaining(`- Page Title: Title`),
  });

  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: '() => nonExistentVariable',
    },
  });

  expect(result.isError).toBe(true);
  expect(result.content?.[0]?.text).toContain('nonExistentVariable');
  // Check for common error patterns across browsers
  const errorText = result.content?.[0]?.text || '';
  expect(errorText).toMatch(/not defined|Can't find variable/);

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: '() => undefined', format: 'json' },
  })).toHaveResponse({
    isError: true,
    error: 'Evaluation result cannot be represented as JSON.',
  });
});
