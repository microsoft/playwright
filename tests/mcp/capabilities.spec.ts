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

test('test snapshot tool list', async ({ client }) => {
  const { tools } = await client.listTools();
  expect(new Set(tools.map(t => t.name))).toEqual(new Set([
    'browser_click',
    'browser_console_messages',
    'browser_drag',
    'browser_drop',
    'browser_evaluate',
    'browser_file_upload',
    'browser_fill_form',
    'browser_find',
    'browser_handle_dialog',
    'browser_hover',
    'browser_select_option',
    'browser_type',
    'browser_close',
    'browser_emulate_media',
    'browser_navigate_back',
    'browser_navigate',
    'browser_network_request',
    'browser_network_requests',
    'browser_press_key',
    'browser_resize',
    'browser_run_code_unsafe',
    'browser_snapshot',
    'browser_tabs',
    'browser_take_screenshot',
    'browser_wait_for',
  ]));
});

test('test capabilities (pdf)', async ({ startClient }) => {
  const { client } = await startClient({
    args: ['--caps=pdf'],
  });
  const { tools } = await client.listTools();
  const toolNames = tools.map(t => t.name);
  expect(toolNames).toContain('browser_pdf_save');
});

test('test capabilities (vision)', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-mcp/issues/1816' } }, async ({ startClient }) => {
  const { client } = await startClient({
    args: ['--caps=vision'],
  });
  const { tools } = await client.listTools();
  const toolNames = tools.map(t => t.name);
  expect(toolNames).toContain('browser_mouse_move_xy');
  expect(toolNames).toContain('browser_mouse_click_xy');
  expect(toolNames).toContain('browser_mouse_drag_xy');
  expect(tools.find(t => t.name === 'browser_take_screenshot')).toMatchObject({
    description: 'Take a screenshot of the current page. Use browser_snapshot for actions by default. With the vision capability enabled, use screenshot coordinates with the coordinate-based mouse tools for elements not exposed in the accessibility snapshot.',
  });
});

test('support for legacy --vision option', async ({ startClient }) => {
  const { client } = await startClient({
    args: ['--vision'],
  });
  const { tools } = await client.listTools();
  const toolNames = tools.map(t => t.name);
  expect(toolNames).toContain('browser_mouse_move_xy');
  expect(toolNames).toContain('browser_mouse_click_xy');
  expect(toolNames).toContain('browser_mouse_drag_xy');
});

test('legacy --vision option combined with --caps', async ({ startClient }) => {
  const { client } = await startClient({
    args: ['--vision', '--caps=pdf'],
  });
  const { tools } = await client.listTools();
  const toolNames = tools.map(t => t.name);
  expect(toolNames).toContain('browser_mouse_move_xy');
  expect(toolNames).toContain('browser_pdf_save');
});

test('tools that accept filename do not advertise readOnlyHint', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44573' } }, async ({ startClient }) => {
  const { client } = await startClient({
    args: ['--caps=pdf,storage,devtools'],
  });
  const { tools } = await client.listTools();
  const byName = new Map(tools.map(t => [t.name, t]));
  const fileWritingTools = [
    'browser_console_messages',
    'browser_network_requests',
    'browser_network_request',
    'browser_take_screenshot',
    'browser_snapshot',
    'browser_find',
    'browser_pdf_save',
    'browser_storage_state',
    'browser_start_video',
  ];
  for (const name of fileWritingTools) {
    const tool = byName.get(name);
    expect(tool, `${name} should be listed`).toBeDefined();
    expect(tool!.annotations?.readOnlyHint, `${name} readOnlyHint`).toBe(false);
    expect(tool!.annotations?.destructiveHint, `${name} destructiveHint`).toBe(true);
  }
  expect(byName.get('browser_cookie_list')?.annotations?.readOnlyHint).toBe(true);
});
