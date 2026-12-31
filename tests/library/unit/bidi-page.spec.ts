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

import { test, expect } from '@playwright/test';
import { server as coreServer } from '../../../packages/playwright-core/lib/coreBundle';

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => resolve = r);
  return { promise, resolve };
}

test('BP-001 should invalidate stale utility world when a new main realm is created', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43644' },
}, async () => {
  const utilityEvaluations: Deferred<{ realm: string }>[] = [];
  const contexts = new Map<'main' | 'utility', any>();
  const destroyed: any[] = [];

  const fakePage = {
    delegate: {},
    frameManager: {
      frame: (id: string) => id === 'frame-1' ? frame : undefined,
    },
    removeWorker: () => {},
  };
  const frame = {
    _page: fakePage,
    contextCreated(world: 'main' | 'utility', context: any) {
      const existing = contexts.get(world);
      if (existing) {
        destroyed.push(existing);
        contexts.delete(world);
      }
      contexts.set(world, context);
    },
    contextDestroyed(context: any) {
      destroyed.push(context);
      for (const [world, current] of contexts) {
        if (current === context)
          contexts.delete(world);
      }
    },
    async mainContext() {
      return contexts.get('main');
    },
  };

  const bidiPage = Object.create(coreServer.BidiPage.prototype) as any;
  bidiPage._contextIdToContext = new Map();
  bidiPage._realmToWorkerContext = new Map();
  bidiPage._page = fakePage;
  bidiPage._session = {
    send: (method: string) => {
      if (method === 'script.evaluate') {
        const deferred = createDeferred<{ realm: string }>();
        utilityEvaluations.push(deferred);
        return deferred.promise;
      }
      throw new Error(`Unexpected method: ${method}`);
    },
  };

  // First document creates main-1 and util-1.
  bidiPage._onRealmCreated({ realm: 'main-1', origin: 'http://example.com', type: 'window', context: 'frame-1' });
  utilityEvaluations[0].resolve({ realm: 'util-1' });
  await Promise.resolve();
  await Promise.resolve();

  const main1 = bidiPage._contextIdToContext.get('main-1');
  const util1 = bidiPage._contextIdToContext.get('util-1');
  expect(main1).toBeTruthy();
  expect(util1).toBeTruthy();
  expect(contexts.get('main')).toBe(main1);
  expect(contexts.get('utility')).toBe(util1);

  // Navigation creates main-2 before realmDestroyed arrives for main-1 / util-1.
  bidiPage._onRealmCreated({ realm: 'main-2', origin: 'http://example.com', type: 'window', context: 'frame-1' });

  // Stale main-1 and util-1 must already be invalidated while util-2 is pending.
  expect(destroyed).toContain(main1);
  expect(destroyed).toContain(util1);
  expect(bidiPage._contextIdToContext.has('main-1')).toBe(false);
  expect(bidiPage._contextIdToContext.has('util-1')).toBe(false);
  expect(contexts.get('utility')).toBeUndefined();
  const main2 = bidiPage._contextIdToContext.get('main-2');
  expect(contexts.get('main')).toBe(main2);

  // Late realmDestroyed notifications for old realms must be no-ops.
  expect(bidiPage._onRealmDestroyed({ realm: 'main-1' })).toBe(false);
  expect(bidiPage._onRealmDestroyed({ realm: 'util-1' })).toBe(false);
  expect(contexts.get('main')).toBe(main2);

  // When util-2 finishes initializing, it becomes the active utility world.
  utilityEvaluations[1].resolve({ realm: 'util-2' });
  await Promise.resolve();
  await Promise.resolve();

  const util2 = bidiPage._contextIdToContext.get('util-2');
  expect(util2).toBeTruthy();
  expect(contexts.get('utility')).toBe(util2);
});
