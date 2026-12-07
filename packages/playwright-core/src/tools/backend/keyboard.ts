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

import * as z from 'zod';
import { escapeWithQuotes } from '@isomorphic/stringUtils';
import { defineTabTool } from './tool';
import { elementSchema } from './snapshot';

const press = defineTabTool({
  capability: 'core-input',

  schema: {
    name: 'browser_press_key',
    title: 'Press a key',
    description: 'Press a key on the keyboard',
    inputSchema: z.object({
      key: z.string().describe('Name of the key to press or a character to generate, such as `ArrowLeft` or `a`'),
    }),
    type: 'input',
  },

  handle: async (tab, params, response) => {
    response.addCode(`// Press ${params.key}`);
    response.addCode(`await page.keyboard.press(${escapeWithQuotes(params.key)});`);
    if (params.key === 'Enter') {
      response.setIncludeSnapshot();
      await tab.waitForCompletion(async () => {
        await tab.page.keyboard.press('Enter');
      });
    } else {
      await tab.raceAgainstModalStates(() => tab.page.keyboard.press(params.key));
    }
  },
});

const pressSequentially = defineTabTool({
  capability: 'core-input',
  skillOnly: true,

  schema: {
    name: 'browser_press_sequentially',
    title: 'Type text key by key',
    description: 'Type text key by key on the keyboard',
    inputSchema: z.object({
      text: z.string().describe('Text to type'),
      submit: z.boolean().optional().describe('Whether to submit entered text (press Enter after)'),
    }),
    type: 'input',
  },

  handle: async (tab, params, response) => {
    response.addCode(`// Press ${params.text}`);
    response.addCode(`await page.keyboard.type(${escapeWithQuotes(params.text)});`);
    const modalStates = await tab.raceAgainstModalStates(() => tab.page.keyboard.type(params.text));
    if (modalStates.length)
      return;
    if (params.submit) {
      response.addCode(`await page.keyboard.press('Enter');`);
      response.setIncludeSnapshot();
      await tab.waitForCompletion(async () => {
        await tab.page.keyboard.press('Enter');
      });
    }
  },
});

const typeSchema = elementSchema.extend({
  text: z.string().describe('Text to type into the element'),
  submit: z.boolean().optional().describe('Whether to submit entered text (press Enter after)'),
  slowly: z.boolean().optional().describe('Whether to type one character at a time. Useful for triggering key handlers in the page. By default entire text is filled in at once.'),
});

const type = defineTabTool({
  capability: 'core-input',
  schema: {
    name: 'browser_type',
    title: 'Type text',
    description: 'Type text into editable element',
    inputSchema: typeSchema,
    type: 'input',
  },

  handle: async (tab, params, response) => {
    const { locator, resolved, selector } = await tab.targetLocator(params);
    const secret = tab.context.lookupSecret(params.text);

    const action = async () => {
      const modalStates = await tab.raceAgainstModalStates(async () => {
        if (params.slowly) {
          response.setIncludeSnapshot();
          response.addCode(`await page.${resolved}.pressSequentially(${secret.code});`);
          await locator.pressSequentially(secret.value, tab.actionTimeoutOptions);
        } else {
          response.addAction({ name: 'fill', selector, text: secret.isSecret ? `SECRET_${params.text}` : params.text });
          await locator.fill(secret.value, tab.actionTimeoutOptions);
        }
      });
      if (modalStates.length)
        return;

      if (params.submit) {
        response.setIncludeSnapshot();
        response.addAction({ name: 'press', selector, key: 'Enter', modifiers: 0 });
        await locator.press('Enter', tab.actionTimeoutOptions);
      }
    };

    if (params.submit || params.slowly)
      await tab.waitForCompletion(action);
    else
      await action();
  },
});

const keydown = defineTabTool({
  capability: 'core-input',
  skillOnly: true,

  schema: {
    name: 'browser_keydown',
    title: 'Press a key down',
    description: 'Press a key down on the keyboard',
    inputSchema: z.object({
      key: z.string().describe('Name of the key to press or a character to generate, such as `ArrowLeft` or `a`'),
    }),
    type: 'input',
  },

  handle: async (tab, params, response) => {
    response.addCode(`await page.keyboard.down(${escapeWithQuotes(params.key)});`);
    await tab.raceAgainstModalStates(() => tab.page.keyboard.down(params.key));
  },
});

const keyup = defineTabTool({
  capability: 'core-input',
  skillOnly: true,

  schema: {
    name: 'browser_keyup',
    title: 'Press a key up',
    description: 'Press a key up on the keyboard',
    inputSchema: z.object({
      key: z.string().describe('Name of the key to press or a character to generate, such as `ArrowLeft` or `a`'),
    }),
    type: 'input',
  },

  handle: async (tab, params, response) => {
    response.addCode(`await page.keyboard.up(${escapeWithQuotes(params.key)});`);
    await tab.raceAgainstModalStates(() => tab.page.keyboard.up(params.key));
  },
});

export default [
  press,
  type,
  pressSequentially,
  keydown,
  keyup,
];
