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
import vm from 'vm';

import * as z from 'zod';
import { ManualPromise } from '@isomorphic/manualPromise';

import { defineTabTool } from './tool';
import { inspectValue, isJSONValue } from './utils';

const exposedGlobals = [
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask',
  'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'AbortController', 'AbortSignal',
  'fetch', 'Headers', 'Request', 'Response', 'FormData', 'Blob',
  'Buffer', 'crypto', 'atob', 'btoa', 'structuredClone',
];

const codeSchema = z.object({
  code: z.string().optional().describe(`A JavaScript function containing Playwright code to execute. It will be invoked with a single argument, page, which you can use for any page interaction. For example: \`async (page) => { await page.getByRole('button', { name: 'Submit' }).click(); return await page.title(); }\``),
  filename: z.string().optional().describe('Load code from the specified file. Relative file names are resolved against the workspace root. If both code and filename are provided, code will be ignored.'),
});

const runCode = defineTabTool({
  capability: 'core',
  schema: {
    name: 'browser_run_code_unsafe',
    title: 'Run Playwright code (unsafe)',
    description: 'Run a Playwright code snippet. Unsafe: executes arbitrary JavaScript in the Playwright server process and is RCE-equivalent.',
    inputSchema: codeSchema,
    type: 'action',
  },

  handle: async (tab, params, response) => {
    if (!params.code && !params.filename)
      throw new Error('At least one of "code" or "filename" must be provided.');

    let code = params.code;
    if (params.filename) {
      const resolvedPath = await response.resolveClientFilename(params.filename);
      code = await fs.promises.readFile(resolvedPath, 'utf-8');
      response.addCode(`// Run code from ${params.filename}`);
    } else {
      response.addCode(`await (${code})(page);`);
    }
    const __end__ = new ManualPromise<unknown>();
    const context: any = {
      page: tab.page,
      __end__,
    };
    for (const name of exposedGlobals)
      context[name] = globalThis[name as keyof typeof globalThis];
    vm.createContext(context);
    const objectPrototype: object = vm.runInContext('Object.prototype', context);
    // User-installed callbacks (e.g. page.route handlers) can throw
    // asynchronously while __fn__ awaits an operation that depends on them
    // (e.g. a page.evaluate awaiting a fetch the route never fulfills).
    // Settle __end__ on the first such rejection so we unblock instead of
    // waiting for a timeout. The Context-level handler still records it for
    // surfacing on the response.
    const unsubscribe = tab.context.onUnhandledRejection(reason => {
      if (!__end__.isDone())
        __end__.reject(reason as Error);
    });
    try {
      await tab.waitForCompletion(async () => {
        // Compile the user function separately to avoid template literal escaping issues
        // when the code contains backticks.
        context.__fn__ = vm.runInContext('(' + code + ')', context);
        const snippet = '(async () => {\n' +
            '  try {\n' +
            '    const result = await __fn__(page);\n' +
            '    __end__.resolve(result);\n' +
            '  } catch (e) {\n' +
            '    __end__.reject(e);\n' +
            '  }\n' +
            '})()';
        const iifePromise = vm.runInContext(snippet, context) as Promise<void>;
        await Promise.race([iifePromise, __end__]);
        const result = await __end__;
        if (result !== undefined)
          response.addTextResult(isJSONValue(result, objectPrototype) ? JSON.stringify(result) : inspectValue(result));
      });
    } finally {
      unsubscribe();
    }
  },
});

export default [
  runCode,
];
