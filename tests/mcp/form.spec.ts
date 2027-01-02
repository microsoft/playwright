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

test('browser_fill_form (textbox)', async ({ client, server }) => {
  server.setContent('/', `
    <!DOCTYPE html>
    <html>
      <body>
        <form>
          <label>
            <input type="text" id="name" name="name" />
            Name
          </label>
          <label>
            <input type="email" id="email" name="email" />
            Email
          </label>
          <label>
            <input type="range" id="age" name="age" min="18" max="100" />
            Age
          </label>
          <label>
            <select id="country" name="country">
              <option value="">Choose a country</option>
              <option value="us">United States</option>
              <option value="uk">United Kingdom</option>
            </select>
            Country
          </label>
          <label>
            <input type="checkbox" name="subscribe" value="newsletter" />
            Subscribe to newsletter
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
          name: 'Name textbox',
          type: 'textbox',
          target: 'e4',
          value: 'John Doe'
        },
        {
          name: 'Email textbox',
          type: 'textbox',
          target: 'e6',
          value: 'john.doe@example.com'
        },
        {
          name: 'Age textbox',
          type: 'slider',
          target: 'e8',
          value: '25'
        },
        {
          name: 'Country select',
          type: 'combobox',
          target: 'e10',
          value: 'United States'
        },
        {
          name: 'Subscribe checkbox',
          type: 'checkbox',
          target: 'e12',
          value: 'true'
        },
      ]
    },
  })).toHaveResponse({
    code: `await page.getByRole('textbox', { name: 'Name' }).fill('John Doe');
await page.getByRole('textbox', { name: 'Email' }).fill('john.doe@example.com');
await page.getByRole('slider', { name: 'Age' }).fill('25');
await page.getByLabel('Choose a country United').selectOption('United States');
await page.getByRole('checkbox', { name: 'Subscribe to newsletter' }).check();`,
  });

  const response = await client.callTool({
    name: 'browser_snapshot',
    arguments: {
    },
  });
  expect.soft(response).toHaveResponse({
    inlineSnapshot: expect.stringMatching(/textbox "Name".*John Doe/),
  });
  expect.soft(response).toHaveResponse({
    inlineSnapshot: expect.stringMatching(/textbox "Email".*john.doe@example.com/),
  });
  expect.soft(response).toHaveResponse({
    inlineSnapshot: expect.stringMatching(/slider "Age".*"25"/),
  });
  expect.soft(response).toHaveResponse({
    inlineSnapshot: expect.stringContaining('option \"United States\" [selected]'),
  });
  expect.soft(response).toHaveResponse({
    inlineSnapshot: expect.stringContaining('checkbox \"Subscribe to newsletter\" [checked]'),
  });
});

test('browser_fill_form should stop when dialog opens', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44585' } }, async ({ client, server }) => {
  server.setContent('/', `
    <input id="name" oninput="confirm('Name changed')">
    <input id="email" value="initial">
  `, 'text/html');
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  expect(await client.callTool({
    name: 'browser_fill_form',
    arguments: {
      fields: [
        { name: 'Name', type: 'textbox', target: '#name', value: 'Jane Doe' },
        { name: 'Email', type: 'textbox', target: '#email', value: 'jane.doe@example.com' },
      ],
    },
  })).toHaveResponse({
    code: `await page.locator('#name').fill('Jane Doe');`,
    modalState: `- ["confirm" dialog with message "Name changed"]: can be handled by browser_handle_dialog`,
  });

  await client.callTool({
    name: 'browser_handle_dialog',
    arguments: { accept: true },
  });

  expect(await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: `() => document.querySelector('#email').value` },
  })).toHaveResponse({
    result: `"initial"`,
  });
});

test('browser_fill_form reports all invalid checkbox and radio button values', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1946' } }, async ({ client, server }) => {
  server.setContent('/', `
    <label><input type="checkbox">News</label>
    <label><input type="radio" name="color" value="red">Red</label>
  `, 'text/html');
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  expect(await client.callTool({
    name: 'browser_fill_form',
    arguments: {
      fields: [
        { name: 'News checkbox', type: 'checkbox', target: 'getByLabel("News")', value: 'checked' },
        { name: 'Red color', type: 'radio', target: 'getByLabel("Red")', value: 'Red' },
      ],
    },
  })).toHaveResponse({
    isError: true,
    error: [
      'Invalid value "checked" for the checkbox "News checkbox", expected "true" or "false".',
      'Invalid value "Red" for the radio "Red color", expected "true" or "false".',
    ].join('\n'),
  });
});

test('browser_fill_form does not fill any field when a value is invalid', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1946' } }, async ({ client, server }) => {
  server.setContent('/', `
    <input type="text" aria-label="Name">
    <input type="checkbox" aria-label="News" checked>
  `, 'text/html');
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  expect(await client.callTool({
    name: 'browser_fill_form',
    arguments: {
      fields: [
        { name: 'Name textbox', type: 'textbox', target: 'getByLabel("Name")', value: 'John' },
        { name: 'News checkbox', type: 'checkbox', target: 'getByLabel("News")', value: 'checked' },
      ],
    },
  })).toHaveResponse({
    isError: true,
    code: undefined,
  });
  expect(await client.callTool({
    name: 'browser_snapshot',
  })).toHaveResponse({
    inlineSnapshot: `- generic [active] [ref=e1]:
  - textbox "Name" [ref=e2]
  - checkbox "News" [checked] [ref=e3]`,
  });
});

test('browser_fill_form sets a radio button and clears a checkbox', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1946' } }, async ({ client, server }) => {
  server.setContent('/', `
    <label><input type="checkbox" checked>News</label>
    <label><input type="radio" name="color" value="red">Red</label>
  `, 'text/html');
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: server.PREFIX },
  });

  expect(await client.callTool({
    name: 'browser_fill_form',
    arguments: {
      fields: [
        { name: 'News checkbox', type: 'checkbox', target: 'getByLabel("News")', value: 'false' },
        { name: 'Red color', type: 'radio', target: 'getByLabel("Red")', value: 'true' },
      ],
    },
  })).toHaveResponse({
    code: `await page.getByLabel('News').uncheck();
await page.getByLabel('Red').check();`,
  });
});
