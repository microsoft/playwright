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

import { EventEmitter } from 'events';

import * as z from 'zod';
import debug from 'debug';
import { disposeAll } from '@isomorphic/disposable';
import { eventsHelper } from '@utils/eventsHelper';
import { Context } from './context';
import { Response, terminalSafeText } from './response';
import { SessionLog } from './sessionLog';
import type { ContextConfig } from './context';
import type { IdleTimer } from './idleTimer';
import type * as playwright from '../../..';
import type { Tool } from './tool';
import type * as mcpServer from '../utils/mcp/server';
import type { ClientInfo, ServerBackend } from '../utils/mcp/server';
import type { Disposable } from '@isomorphic/disposable';

const backendDebug = debug('pw:mcp:backend');

export type BrowserBackendOptions = {
  dispose?: () => Promise<void>;
  idleTimer?: IdleTimer;
};

export class BrowserBackend extends EventEmitter<{ disconnected: [], dynamictoolschange: [] }> implements ServerBackend {
  private _tools: Tool[];
  private _context: Context | undefined;
  private _sessionLog: SessionLog | undefined;
  private _config: ContextConfig;
  private _disconnected = false;
  private _disposed = false;
  private _browserContext: playwright.BrowserContext;
  private _disposeCallback: (() => Promise<void>) | undefined;
  private _idleTimer: IdleTimer | undefined;
  private _disposables: Disposable[] = [];

  constructor(config: ContextConfig, browserContext: playwright.BrowserContext, tools: Tool[], options: BrowserBackendOptions = {}) {
    super();
    this._config = config;
    this._tools = tools;
    this._browserContext = browserContext;
    this._disposeCallback = options.dispose;
    this._idleTimer = options.idleTimer;
    const onDisconnected = () => {
      if (!this._disconnected)
        backendDebug('browser disconnected');
      this._markDisconnected();
    };
    this._disposables.push(eventsHelper.addEventListener(this._browserContext, 'close', onDisconnected));
    const browser = this._browserContext.browser();
    if (browser)
      this._disposables.push(eventsHelper.addEventListener(browser, 'disconnected', onDisconnected));
  }

  private _markDisconnected() {
    if (this._disconnected)
      return;
    this._disconnected = true;
    this.emit('disconnected');
  }

  async initialize(clientInfo: ClientInfo): Promise<void> {
    this._sessionLog = this._config.saveSession ? await SessionLog.create(this._config, clientInfo.cwd, clientInfo.clientId) : undefined;
    this._context = new Context(this._browserContext, {
      config: this._config,
      sessionLog: this._sessionLog,
      cwd: clientInfo.cwd,
      clientId: clientInfo.clientId,
      onWebMCPToolsChanged: () => this.emit('dynamictoolschange'),
    });
  }

  async dynamicTools(): Promise<mcpServer.Tool[]> {
    // Tools are collected with the page snapshot, so the cache can be older than
    // the page. Refresh before listing to include tools registered after it.
    await this._context?.currentTab()?.updateWebMCPTools();
    return this._context?.currentWebMCPTools().map(tool => tool.schema) ?? [];
  }

  async dispose() {
    if (this._disposed)
      return;
    this._disposed = true;
    await disposeAll(this._disposables);
    await this._context?.dispose().catch(e => debug('pw:tools:error')(e));
    await this._disposeCallback?.().catch(e => debug('pw:tools:error')(e));
    this._markDisconnected();
  }

  async callTool(name: string, rawArguments: mcpServer.CallToolRequest['params']['arguments'] & { _meta?: Record<string, any> } = {}, signal?: AbortSignal): Promise<mcpServer.CallToolResult> {
    this._idleTimer?.poke();
    const json = !!rawArguments._meta?.json;
    const context = this._context!;
    const formatError = (message: string): mcpServer.CallToolResult => {
      const text = json ? JSON.stringify({ isError: true, error: message }, null, 2) : `### Error\n${message}`;
      return {
        content: [{ type: 'text' as const, text: context.config.skillMode ? terminalSafeText(text, json) : text }],
        isError: true,
      };
    };
    const commandName = context.config.skillMode ? rawArguments._meta?.commandName : undefined;

    let parsedArguments: any;
    let handle: (params: any, response: Response) => Promise<void>;
    const tool = this._tools.find(tool => tool.schema.name === name);
    if (tool) {
      try {
        parsedArguments = tool.schema.inputSchema.parse(rawArguments);
      } catch (error) {
        if (error instanceof z.ZodError) {
          if (context.config.skillMode) {
            const details = error.issues.map(issue => `${issue.path.length ? `'${issue.path.join('.')}' argument: ` : ''}${issue.message}`).join('\n');
            return formatError(`Invalid arguments for ${commandName ? `command "${commandName}"` : 'command'}:\n${details}`);
          }
          return formatError(`Invalid arguments for tool "${name}":\n${z.prettifyError(error)}`);
        }
        throw error;
      }
      handle = (params, response) => tool.handle(context, params, response, signal);
    } else {
      let webmcpTool = context.currentWebMCPTools().find(tool => tool.schema.name === name);
      if (!webmcpTool) {
        // The cache can be older than the page, retry once after a refresh.
        await context.currentTab()?.updateWebMCPTools();
        webmcpTool = context.currentWebMCPTools().find(tool => tool.schema.name === name);
      }
      if (!webmcpTool)
        return formatError(`Tool "${name}" not found`);
      // Page-registered WebMCP tools validate their own input, only strip the meta.
      parsedArguments = { ...rawArguments };
      delete parsedArguments._meta;
      handle = webmcpTool.handle;
    }

    const cwd = rawArguments._meta?.cwd;
    const raw = !!rawArguments._meta?.raw;
    const response = new Response(context, name, parsedArguments, { relativeTo: cwd, raw, json, commandName });
    let responseObject: mcpServer.CallToolResult & { isClose?: boolean };
    try {
      await handle(parsedArguments, response);
      for (const reason of context.drainPendingUnhandledRejections())
        response.addError(formatRejectionReason(reason));
      responseObject = await response.serialize();
      this._sessionLog?.logResponse(name, parsedArguments, responseObject);
    } catch (error: any) {
      const message = context.config.skillMode && error instanceof Error ? error.message : String(error);
      const messages = [message, ...context.drainPendingUnhandledRejections().filter(reason => reason !== error).map(formatRejectionReason)];
      responseObject = formatError(messages.join('\n\n'));
    }
    if (this._disconnected || responseObject.isClose) {
      delete responseObject.isClose;
      await this.dispose();
    }
    return responseObject;
  }
}

function formatRejectionReason(reason: unknown): string {
  if (reason instanceof Error)
    return reason.stack ?? reason.message;
  return String(reason);
}
