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

import { defineTabTool } from './tool';
import { elementSchema } from './snapshot';
import { invalidCheckedValues } from './utils';

const fillForm = defineTabTool({
  capability: 'core',

  schema: {
    name: 'browser_fill_form',
    title: 'Fill form',
    description: 'Fill multiple form fields',
    inputSchema: z.object({
      fields: z.array(elementSchema.extend({
        name: z.string().describe('Human-readable field name'),
        type: z.enum(['textbox', 'checkbox', 'radio', 'combobox', 'slider']).describe('Type of the field'),
        value: z.string().describe('Value to fill in the field. If the field is a checkbox or a radio button, the value should be `true` or `false`. If the field is a combobox, the value should be the text of the option.'),
      })).describe('Fields to fill in'),
    }),
    type: 'input',
  },

  handle: async (tab, params, response, signal) => {
    const errors = invalidCheckedValues(params.fields);
    if (errors.length) {
      response.addError(errors.join('\n'));
      return;
    }

    for (const field of params.fields) {
      signal.throwIfAborted();
      const { locator, selector } = await tab.targetLocator({ element: field.name, target: field.target });
      if (field.type === 'textbox' || field.type === 'slider') {
        const secret = tab.context.lookupSecret(field.value);
        response.addAction({ name: 'fill', selector, text: secret.isSecret ? `SECRET_${field.value}` : field.value });
        await locator.fill(secret.value, tab.actionTimeoutOptions);
      } else if (field.type === 'checkbox' || field.type === 'radio') {
        response.addAction({ name: field.value === 'true' ? 'check' : 'uncheck', selector });
        await locator.setChecked(field.value === 'true', tab.actionTimeoutOptions);
      } else if (field.type === 'combobox') {
        response.addAction({ name: 'select', selector, options: [field.value] });
        await locator.selectOption({ label: field.value }, tab.actionTimeoutOptions);
      }
    }
  },
});

export default [
  fillForm,
];
