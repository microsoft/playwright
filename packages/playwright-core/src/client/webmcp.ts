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

import { EventEmitter } from './eventEmitter';
import { Events } from './events';
import { parseResult, serializeArgument } from './jsHandle';

import type { Frame } from './frame';
import type * as api from '../../types/types';
import type * as channels from './channels';

export type WebMCPTool = channels.FrameWebmcpToolsResult['tools'][number];

type Listener = (...args: any[]) => void;

export class WebMCP extends EventEmitter implements api.WebMCP {
  private _frame: Frame;

  constructor(frame: Frame) {
    super();
    this._frame = frame;
  }

  override addListener(event: string | symbol, listener: Listener): this {
    super.addListener(event, listener);
    this._updateSubscription(event);
    return this;
  }

  override prependListener(event: string | symbol, listener: Listener): this {
    super.prependListener(event, listener);
    this._updateSubscription(event);
    return this;
  }

  override removeListener(event: string | symbol, listener: Listener): this {
    super.removeListener(event, listener);
    this._updateSubscription(event);
    return this;
  }

  private _updateSubscription(event: string | symbol) {
    if (event !== Events.WebMCP.ToolsUpdated)
      return;
    // All frames share the subscription of the page.
    const page = this._frame._page!;
    page._updateSubscription(event, page.frames().some(frame => frame.webmcp.listenerCount(event)));
  }

  async tools(options: { timeout?: number } = {}): Promise<WebMCPTool[]> {
    const { tools } = await this._frame._wrapApiCall(() => this._frame._channel.webmcpTools({}, this._frame._timeout(options)), { internal: true });
    return tools;
  }

  async callTool(name: string, input?: any, options: { timeout?: number } = {}): Promise<any> {
    const { result } = await this._frame._channel.webmcpCallTool({ name, input: serializeArgument(input) }, this._frame._timeout(options));
    return parseResult(result);
  }
}
