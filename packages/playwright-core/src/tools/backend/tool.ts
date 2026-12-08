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

import type { z } from 'zod';
import type { Context } from './context';
import type * as playwright from '../../..';
import type { Tab } from './tab';
import type { Response } from './response';

export type { CallToolResult, CallToolRequest } from '@modelcontextprotocol/sdk/types.js';

type ToolSchema<Input extends z.Schema> = {
  name: string;
  title: string;
  description: string;
  inputSchema: Input;
  type: 'input' | 'assertion' | 'action' | 'readOnly';
};

export type ToolCapability = 'config' | 'core' | 'core-navigation' | 'core-tabs' | 'core-input' | 'core-install' | 'network' | 'pdf' | 'storage' | 'testing' | 'vision' | 'devtools';

export type FileUploadModalState = {
  type: 'fileChooser';
  description: string;
  fileChooser: playwright.FileChooser;
  clearedBy: { tool: string; skill: string };
};

export type DialogModalState = {
  type: 'dialog';
  description: string;
  dialog: playwright.Dialog;
  clearedBy: { tool: string; skill: string };
};

export type ModalState = FileUploadModalState | DialogModalState;

export type Tool<Input extends z.Schema = z.Schema> = {
  capability: ToolCapability;
  skillOnly?: boolean;
  schema: ToolSchema<Input>;
  handle: (context: Context, params: z.output<Input>, response: Response, signal?: AbortSignal) => Promise<void>;
};

export function defineTool<Input extends z.Schema>(tool: Tool<Input>): Tool<Input> {
  return tool;
}

export type TabTool<Input extends z.Schema = z.Schema> = {
  capability: ToolCapability;
  skillOnly?: boolean;
  schema: ToolSchema<Input>;
  clearsModalState?: ModalState['type'];
  handle: (tab: Tab, params: z.output<Input>, response: Response, signal: AbortSignal) => Promise<void>;
};

export function defineTabTool<Input extends z.Schema>(tool: TabTool<Input>): Tool<Input> {
  return {
    ...tool,
    handle: async (context, params, response, signal) => {
      const tab = await context.ensureTab();
      const modalStates = tab.modalStates();
      // A tool is blocked by the modal states that it does not clear. The dialog tool is
      // the exception: an open dialog blocks the page, so it must be handled first.
      const blockingStates = tool.clearsModalState === 'dialog' ? [] : modalStates.filter(state => state.type !== tool.clearsModalState);
      if (tool.clearsModalState && !modalStates.some(state => state.type === tool.clearsModalState)) {
        response.addError(context.config.skillMode
          ? `${response.commandName ?? 'This command'} requires an open ${tool.clearsModalState === 'dialog' ? 'dialog' : 'file chooser'}.`
          : `Error: The tool "${tool.schema.name}" can only be used when there is related modal state present.`);
      } else if (blockingStates.length) {
        response.addError(context.config.skillMode
          ? blockingStates.map(state => `${response.commandName ?? 'This command'} is blocked by an open ${state.description}; run ${state.clearedBy.skill} first.`).join('\n')
          : `Error: Tool "${tool.schema.name}" does not handle the modal state.`);
      } else {
        const controller = new AbortController();
        const handlerSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
        // A tool that clears a modal state starts with one, so only a new one interrupts the handler.
        await tab.raceAgainstNewModalState(() => tool.handle(tab, params, response, handlerSignal));
        if (tab.modalStates().length)
          controller.abort();
      }
    },
  };
}
