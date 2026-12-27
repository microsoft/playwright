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

import { getMetainfo } from '@isomorphic/protocolMetainfo';
import { showInternalStackFrames, stringifyStackFrames } from '@utils/stackTrace';
import { isUnderTest } from '@utils/debug';
import { debugLogger } from '@utils/debugLogger';
import { currentZone } from '@utils/zones';
import { ValidationError, maybeFindValidator } from '@protocol/validator';
import { EventEmitter } from './eventEmitter';
import { captureLibraryStackTrace } from './clientStackTrace';
import { kNoTimeout } from './timeoutSettings';

import type { ClientInstrumentation } from './clientInstrumentation';
import type { Connection } from './connection';
import type { Logger } from './types';
import type { ValidatorContext } from '@protocol/validator';
import type * as channels from './channels';
import type { ListenerOptions } from './eventEmitter';
import type { ConsoleMessage } from './consoleMessage';

type Listener = (...args: any[]) => void;

export abstract class ChannelOwner<T extends channels.Channel = channels.Channel> extends EventEmitter {
  readonly _connection: Connection;
  private _parent: ChannelOwner | undefined;
  private _objects = new Map<string, ChannelOwner>();

  readonly _type: string;
  readonly _guid: string;
  readonly _channel: T;
  readonly _initializer: channels.InitializerTraits<T>;
  _logger: Logger | undefined;
  readonly _instrumentation: ClientInstrumentation;
  private _eventToSubscriptionMapping: Map<string, string> = new Map();
  private _consoleSubscriptions = new Set<string>();
  _wasCollected: boolean = false;

  constructor(parent: ChannelOwner | Connection, type: string, guid: string, initializer: channels.InitializerTraits<T>) {
    const connection = parent instanceof ChannelOwner ? parent._connection : parent;
    super();
    this.setMaxListeners(0);
    this._connection = connection;
    this._type = type;
    this._guid = guid;
    this._parent = parent instanceof ChannelOwner ? parent : undefined;
    this._instrumentation = this._connection._instrumentation;

    this._connection._objects.set(guid, this);
    if (this._parent) {
      this._parent._objects.set(guid, this);
      this._logger = this._parent._logger;
    }

    this._channel = this._createChannel(new EventEmitter());
    this._initializer = initializer;
  }

  _setEventToSubscriptionMapping(mapping: Map<string, string>) {
    this._eventToSubscriptionMapping = mapping;
  }

  _updateSubscription(event: string | symbol, enabled: boolean) {
    if (event === 'console' && (this._type === 'Page' || this._type === 'BrowserContext')) {
      for (const [protocolEvent, omitArgs] of [['console', false], ['consoleText', true]] as const) {
        const subscribed = this._hasListeners(event, options => !!options.omitArgs === omitArgs);
        if (subscribed === this._consoleSubscriptions.has(protocolEvent))
          continue;
        if (subscribed)
          this._consoleSubscriptions.add(protocolEvent);
        else
          this._consoleSubscriptions.delete(protocolEvent);
        (this._channel as T & Pick<channels.PageChannel, 'updateSubscription'>).updateSubscription({ event: protocolEvent, enabled: subscribed }, kNoTimeout).catch(() => {});
      }
      return;
    }
    const protocolEvent = this._eventToSubscriptionMapping.get(String(event));
    if (protocolEvent)
      (this._channel as any).updateSubscription({ event: protocolEvent, enabled }).catch(() => {});
  }

  override on(event: string | symbol, listener: Listener, options?: ListenerOptions): this {
    return this.addListener(event, listener, options);
  }

  override addListener(event: string | symbol, listener: Listener, options?: ListenerOptions): this {
    const hadListeners = this.listenerCount(event);
    super.addListener(event, listener, options);
    if (!hadListeners || event === 'console')
      this._updateSubscription(event, true);
    return this;
  }

  override prependListener(event: string | symbol, listener: Listener, options?: ListenerOptions): this {
    const hadListeners = this.listenerCount(event);
    super.prependListener(event, listener, options);
    if (!hadListeners || event === 'console')
      this._updateSubscription(event, true);
    return this;
  }

  override off(event: string | symbol, listener: Listener): this {
    super.off(event, listener);
    if (!this.listenerCount(event) || event === 'console')
      this._updateSubscription(event, false);
    return this;
  }

  override removeListener(event: string | symbol, listener: Listener): this {
    super.removeListener(event, listener);
    if (!this.listenerCount(event) || event === 'console')
      this._updateSubscription(event, false);
    return this;
  }

  override removeAllListeners(event?: string | symbol): this;
  override removeAllListeners(event: string | symbol | undefined, options: { behavior?: 'wait' | 'ignoreErrors' | 'default' }): Promise<void>;
  override removeAllListeners(event?: string | symbol, options?: { behavior?: 'wait' | 'ignoreErrors' | 'default' }): this | Promise<void> {
    const result = options ? super.removeAllListeners(event, options) : super.removeAllListeners(event);
    if (event === undefined || event === 'console')
      this._updateSubscription('console', false);
    return result;
  }

  _emitConsoleMessage(message: ConsoleMessage, omitArgs: boolean) {
    this._emit('console', [message], options => !!options.omitArgs === omitArgs);
  }

  _adopt(child: ChannelOwner<any>) {
    child._parent!._objects.delete(child._guid);
    this._objects.set(child._guid, child);
    child._parent = this;
  }

  _parentOfType(type: string): ChannelOwner<any> | undefined {
    let parent: ChannelOwner<any> | undefined = this._parent;
    while (parent) {
      if (parent._type === type)
        return parent;
      parent = parent._parent;
    }
    return undefined;
  }

  _dispose(reason: 'gc' | undefined) {
    // Clean up from parent and connection.
    if (this._parent)
      this._parent._objects.delete(this._guid);
    this._connection._objects.delete(this._guid);
    this._wasCollected = reason === 'gc';

    // Dispose all children.
    for (const object of [...this._objects.values()])
      object._dispose(reason);
    this._objects.clear();
  }

  _debugScopeState(): any {
    return {
      _guid: this._guid,
      objects: Array.from(this._objects.values()).map(o => o._debugScopeState()),
    };
  }

  private _validatorToWireContext(): ValidatorContext {
    return {
      tChannelImpl: tChannelImplToWire,
      binary: this._connection.rawBuffers() ? 'buffer' : 'toBase64',
      isUnderTest,
    };
  }

  private _createChannel(base: Object): T {
    const channel = new Proxy(base, {
      get: (obj: any, prop: string | symbol) => {
        if (typeof prop === 'string') {
          const validator = maybeFindValidator(this._type, prop, 'Params');
          const { internal } = getMetainfo({ type: this._type, method: prop }) || {};
          if (validator) {
            return async (params: any, options: { signal?: AbortSignal, timeout?: number } = {}) => {
              return await this._wrapApiCall(async apiZone => {
                const validatedParams = validator(params, '', this._validatorToWireContext());
                const { signal, timeout = 0 } = options;
                if (!apiZone.internal && !apiZone.reported) {
                  // Reporting/tracing/logging this api call for the first time.
                  apiZone.reported = true;
                  this._instrumentation.onApiCallBegin(apiZone, { type: this._type, method: prop, params });
                  logApiCall(this._logger, `=> ${apiZone.apiName} started`);
                  return await this._connection.sendMessageToServer(this, prop, validatedParams, { ...apiZone, signal, timeout });
                }
                // Since this api call is either internal, or has already been reported/traced once,
                // passing as internal.
                return await this._connection.sendMessageToServer(this, prop, validatedParams, { internal: true, signal, timeout });
              }, { internal });
            };
          }
        }
        return obj[prop];
      },
    });
    (channel as any)._object = this;
    return channel;
  }

  async _wrapApiCall<R>(func: (apiZone: ApiZone) => Promise<R>, options?: ApiCallOptions): Promise<R> {
    const logger = this._logger;
    const existingApiZone = currentZone().data<ApiZone>('apiZone');
    if (existingApiZone)
      return await func(existingApiZone);

    const stackTrace = captureLibraryStackTrace();
    let apiName = stackTrace.apiName;
    if (apiName.startsWith('_') || apiName.includes('._'))
      apiName = options?.title ?? apiName;
    const apiZone: ApiZone = { title: options?.title, apiName, frames: stackTrace.frames, internal: options?.internal ?? false, reported: false, userData: undefined, callId: undefined };

    try {
      const result = await currentZone().with('apiZone', apiZone).run(async () => await func(apiZone));
      if (!options?.internal) {
        logApiCall(logger, `<= ${apiZone.apiName} succeeded`);
        this._instrumentation.onApiCallEnd(apiZone);
      }
      return result;
    } catch (e) {
      const innerError = ((showInternalStackFrames() || isUnderTest()) && e.stack) ? '\n<inner error>\n' + e.stack : '';
      if (apiZone.apiName && !apiZone.apiName.includes('<anonymous>'))
        e.message = apiZone.apiName + ': ' + e.message;
      const stackFrames = '\n' + stringifyStackFrames(stackTrace.frames).join('\n') + innerError;
      if (stackFrames.trim())
        e.stack = e.message + stackFrames;
      else
        e.stack = '';
      if (!options?.internal) {
        apiZone.error = e;
        logApiCall(logger, `<= ${apiZone.apiName} failed`);
        this._instrumentation.onApiCallEnd(apiZone);
      }
      throw e;
    }
  }

  private toJSON() {
    // Jest's expect library tries to print objects sometimes.
    // RPC objects can contain links to lots of other objects,
    // which can cause jest to crash. Let's help it out
    // by just returning the important values.
    return {
      _type: this._type,
      _guid: this._guid,
    };
  }
}

export type ApiCallOptions = { title?: string, internal?: boolean };
type ApiCallScope = { _wrapApiCall<R>(func: () => Promise<R>, options?: ApiCallOptions): Promise<R> };
type ApiCallMethod<This> = (this: This, ...args: any[]) => Promise<any>;

export function apiCall(options?: { title?: string }) {
  return wrapApiCallDecorator(options);
}

export const internal = wrapApiCallDecorator({ internal: true });

function wrapApiCallDecorator(options: ApiCallOptions | undefined) {
  return function<This extends ApiCallScope, T extends ApiCallMethod<This>>(method: T, context: ClassMethodDecoratorContext<This, T>): T {
    const wrapper = function(this: This, ...args: any[]) {
      return this._wrapApiCall(() => method.apply(this, args), options);
    };
    // Stack traces name the wrapper after the method, api name is derived from the stack.
    Object.defineProperty(wrapper, 'name', { value: context.name });
    return wrapper as T;
  };
}

function logApiCall(logger: Logger | undefined, message: string) {
  if (logger && logger.isEnabled('api', 'info'))
    logger.log('api', 'info', message, [], { color: 'cyan' });
  debugLogger.log('api', message);
}

function tChannelImplToWire(names: '*' | string[], arg: any, path: string, context: ValidatorContext) {
  if (arg._object instanceof ChannelOwner && (names === '*' || names.includes(arg._object._type)))
    return { guid: arg._object._guid };
  throw new ValidationError(`${path}: expected channel ${names.toString()}`);
}

type ApiZone = {
  apiName: string;
  frames: channels.StackFrame[];
  title?: string;
  internal?: boolean;
  reported: boolean;
  userData: any;
  callId?: string;
  error?: Error;
};
