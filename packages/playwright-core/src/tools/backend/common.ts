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
import { defineTabTool, defineTool } from './tool';
import { renderTabsMarkdown } from './response';

const close = defineTool({
  capability: 'core',

  schema: {
    name: 'browser_close',
    title: 'Close browser',
    description: 'Close the browser. In extension mode, disconnect from the browser; session tabs stay open unless --close-tabs-on-disconnect is set.',
    inputSchema: z.object({}),
    type: 'action',
  },

  handle: async (context, params, response) => {
    if (context.config.sharedBrowserContext)
      throw new Error('The browser context is shared between clients and cannot be closed.');
    response.addTextResult(context.config.extension
      ? 'Disconnected from the browser. Tabs may remain open.'
      : renderTabsMarkdown([]).join('\n'));
    response.addCode(`await browser.close();`);
    response.setClose();
  },
});

const resize = defineTabTool({
  capability: 'core',
  schema: {
    name: 'browser_resize',
    title: 'Resize browser window',
    description: 'Resize the browser window',
    inputSchema: z.object({
      width: z.number().describe('Width of the browser window'),
      height: z.number().describe('Height of the browser window'),
    }),
    type: 'action',
  },

  handle: async (tab, params, response) => {
    response.addCode(`await page.setViewportSize({ width: ${params.width}, height: ${params.height} });`);
    await tab.page.setViewportSize({ width: params.width, height: params.height });
  },
});

export default [
  close,
  resize
];
