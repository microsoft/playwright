/**
 * Copyright (c) Microsoft Corporation. All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { browserTest as it, expect } from '../config/browserTest';
import type { Route } from '@playwright/test';
import { iso } from '../../packages/playwright-core/lib/coreBundle';

const { ManualPromise } = iso;

it('RO-186 context.unroute should not wait for pending handlers to complete', async ({ page, context, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23781' });
  let secondHandlerCalled = false;
  await context.route(/.*/, async route => {
    secondHandlerCalled = true;
    await route.continue();
  });
  let routeCallback;
  const routePromise = new Promise(f => routeCallback = f);
  let continueRouteCallback;
  const routeBarrier = new Promise(f => continueRouteCallback = f);
  const handler = async route => {
    routeCallback();
    await routeBarrier;
    await route.fallback();
  };
  await context.route(/.*/, handler);
  const navigationPromise = page.goto(server.EMPTY_PAGE);
  await routePromise;
  await context.unroute(/.*/, handler);
  continueRouteCallback();
  await navigationPromise;
  expect(secondHandlerCalled).toBe(true);
});

it('RO-187 context.unrouteAll removes all handlers', async ({ page, context, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23781' });
  await context.route('**/*', route => {
    void route.abort();
  });
  await context.route('**/empty.html', route => {
    void route.abort();
  });
  await context.unrouteAll();
  await page.goto(server.EMPTY_PAGE);
});

it('RO-188 context.unrouteAll should wait for pending handlers to complete', async ({ page, context, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23781' });
  let secondHandlerCalled = false;
  await context.route(/.*/, async route => {
    secondHandlerCalled = true;
    await route.abort();
  });
  let routeCallback;
  const routePromise = new Promise(f => routeCallback = f);
  let continueRouteCallback;
  const routeBarrier = new Promise(f => continueRouteCallback = f);
  const handler = async route => {
    routeCallback();
    await routeBarrier;
    await route.fallback();
  };
  await context.route(/.*/, handler);
  const navigationPromise = page.goto(server.EMPTY_PAGE);
  await routePromise;
  let didUnroute = false;
  const unroutePromise = context.unrouteAll({ behavior: 'wait' }).then(() => didUnroute = true);
  await new Promise(f => setTimeout(f, 500));
  expect(didUnroute).toBe(false);
  continueRouteCallback();
  await unroutePromise;
  expect(didUnroute).toBe(true);
  await navigationPromise;
  expect(secondHandlerCalled).toBe(false);
});

it('RO-189 context.unrouteAll should not wait for pending handlers to complete if behavior is ignoreErrors', async ({ page, context, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23781' });
  let secondHandlerCalled = false;
  await context.route(/.*/, async route => {
    secondHandlerCalled = true;
    await route.abort();
  });
  let routeCallback;
  const routePromise = new Promise(f => routeCallback = f);
  let continueRouteCallback;
  const routeBarrier = new Promise(f => continueRouteCallback = f);
  const handler = async route => {
    routeCallback();
    await routeBarrier;
    throw new Error('Handler error');
  };
  await context.route(/.*/, handler);
  const navigationPromise = page.goto(server.EMPTY_PAGE);
  await routePromise;
  let didUnroute = false;
  const unroutePromise = context.unrouteAll({ behavior: 'ignoreErrors' }).then(() => didUnroute = true);
  await new Promise(f => setTimeout(f, 500));
  await unroutePromise;
  expect(didUnroute).toBe(true);
  continueRouteCallback();
  await navigationPromise.catch(e => void e);
  // The error in the unrouted handler should be silently caught and remaining handler called.
  expect(secondHandlerCalled).toBe(false);
});

it('RO-190 page.close should not wait for active route handlers on the owning context', async ({ page, context, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23781' });
  let routeCallback;
  const routePromise = new Promise(f => routeCallback = f);
  await context.route(/.*/, async route => {
    routeCallback();
  });
  await page.route(/.*/, async route => {
    await route.fallback();
  });
  page.goto(server.EMPTY_PAGE).catch(() => {});
  await routePromise;
  await page.close();
});

it('RO-191 context.close should not wait for active route handlers on the owned pages', async ({ page, context, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23781' });
  let routeCallback;
  const routePromise = new Promise(f => routeCallback = f);
  await page.route(/.*/, async route => {
    routeCallback();
  });
  await page.route(/.*/, async route => {
    await route.fallback();
  });
  page.goto(server.EMPTY_PAGE).catch(() => {});
  await routePromise;
  await context.close();
});

it('RO-192 page.unroute should not wait for pending handlers to complete', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23781' });
  let secondHandlerCalled = false;
  await page.route(/.*/, async route => {
    secondHandlerCalled = true;
    await route.continue();
  });
  let routeCallback;
  const routePromise = new Promise(f => routeCallback = f);
  let continueRouteCallback;
  const routeBarrier = new Promise(f => continueRouteCallback = f);
  const handler = async route => {
    routeCallback();
    await routeBarrier;
    await route.fallback();
  };
  await page.route(/.*/, handler);
  const navigationPromise = page.goto(server.EMPTY_PAGE);
  await routePromise;
  await page.unroute(/.*/, handler);
  continueRouteCallback();
  await navigationPromise;
  expect(secondHandlerCalled).toBe(true);
});

it('RO-193 page.unrouteAll removes all routes', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23781' });
  await page.route('**/*', route => {
    void route.abort();
  });
  await page.route('**/empty.html', route => {
    void route.abort();
  });
  await page.unrouteAll();
  const response = await page.goto(server.EMPTY_PAGE);
  expect(response.ok()).toBe(true);
});

it('RO-194 page.unrouteAll should wait for pending handlers to complete', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23781' });
  let secondHandlerCalled = false;
  await page.route(/.*/, async route => {
    secondHandlerCalled = true;
    await route.abort();
  });
  let routeCallback;
  const routePromise = new Promise(f => routeCallback = f);
  let continueRouteCallback;
  const routeBarrier = new Promise(f => continueRouteCallback = f);
  const handler = async route => {
    routeCallback();
    await routeBarrier;
    await route.fallback();
  };
  await page.route(/.*/, handler);
  const navigationPromise = page.goto(server.EMPTY_PAGE);
  await routePromise;
  let didUnroute = false;
  const unroutePromise = page.unrouteAll({ behavior: 'wait' }).then(() => didUnroute = true);
  await new Promise(f => setTimeout(f, 500));
  expect(didUnroute).toBe(false);
  continueRouteCallback();
  await unroutePromise;
  expect(didUnroute).toBe(true);
  await navigationPromise;
  expect(secondHandlerCalled).toBe(false);
});

it('RO-195 page.unrouteAll should not wait for pending handlers to complete if behavior is ignoreErrors', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23781' });
  let secondHandlerCalled = false;
  await page.route(/.*/, async route => {
    secondHandlerCalled = true;
    await route.abort();
  });
  let routeCallback;
  const routePromise = new Promise(f => routeCallback = f);
  let continueRouteCallback;
  const routeBarrier = new Promise(f => continueRouteCallback = f);
  const handler = async route => {
    routeCallback();
    await routeBarrier;
    throw new Error('Handler error');
  };
  await page.route(/.*/, handler);
  const navigationPromise = page.goto(server.EMPTY_PAGE);
  await routePromise;
  let didUnroute = false;
  const unroutePromise = page.unrouteAll({ behavior: 'ignoreErrors' }).then(() => didUnroute = true);
  await new Promise(f => setTimeout(f, 500));
  await unroutePromise;
  expect(didUnroute).toBe(true);
  continueRouteCallback();
  await navigationPromise.catch(e => void e);
  // The error in the unrouted handler should be silently caught.
  expect(secondHandlerCalled).toBe(false);
});

it('RO-196 page.close does not wait for active route handlers', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23781' });
  let secondHandlerCalled = false;
  await page.route(/.*/, () => secondHandlerCalled = true);
  let routeCallback;
  const routePromise = new Promise(f => routeCallback = f);
  await page.route(/.*/, async route => {
    routeCallback();
    await new Promise(() => {});
  });
  page.goto(server.EMPTY_PAGE).catch(() => {});
  await routePromise;
  await page.close();
  await new Promise(f => setTimeout(f, 500));
  expect(secondHandlerCalled).toBe(false);
});

it('RO-197 route.continue should not throw if page has been closed', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23781' });
  let routeCallback;
  const routePromise = new Promise<Route>(f => routeCallback = f);
  await page.route(/.*/, async route => {
    routeCallback(route);
  });
  page.goto(server.EMPTY_PAGE).catch(() => {});
  const route = await routePromise;
  await page.close();
  // Should not throw.
  await route.continue();
});

it('RO-198 route.fallback should not throw if page has been closed', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23781' });
  let routeCallback;
  const routePromise = new Promise<Route>(f => routeCallback = f);
  await page.route(/.*/, async route => {
    routeCallback(route);
  });
  page.goto(server.EMPTY_PAGE).catch(() => {});
  const route = await routePromise;
  await page.close();
  // Should not throw.
  await route.fallback();
});

it('RO-199 route.fulfill should not throw if page has been closed', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/23781' });
  let routeCallback;
  const routePromise = new Promise<Route>(f => routeCallback = f);
  await page.route(/.*/, async route => {
    routeCallback(route);
  });
  page.goto(server.EMPTY_PAGE).catch(() => {});
  const route = await routePromise;
  await page.close();
  // Should not throw.
  await route.fulfill();
});

it('RO-200 should not continue requests in flight (page)', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43878' } }, async ({ page, server }) => {
  const routePromise = new ManualPromise();
  let started = 0;
  await page.goto(server.EMPTY_PAGE);
  await page.route('**/*', async route => {
    if (++started === 2)
      routePromise.resolve();
    await routePromise;
    await new Promise(f => setTimeout(f, route.request().url().endsWith('/a') ? 100 : 1000));
    const response = await route.fetch();
    await route.fulfill({ response, body: 'mocked' });
  });
  const fetchPromise = page.evaluate(() => Promise.all(['/a', '/b'].map(async path => (await fetch(path)).text())));
  await routePromise;
  const [, bodies] = await Promise.all([page.unrouteAll({ behavior: 'wait' }), fetchPromise]);
  expect(bodies).toEqual(['mocked', 'mocked']);
});

it('RO-201 should not continue requests in flight (context)', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43878' } }, async ({ page, context, server }) => {
  const routePromise = new ManualPromise();
  let started = 0;
  await page.goto(server.EMPTY_PAGE);
  await context.route('**/*', async route => {
    if (++started === 2)
      routePromise.resolve();
    await routePromise;
    await new Promise(f => setTimeout(f, route.request().url().endsWith('/a') ? 100 : 1000));
    const response = await route.fetch();
    await route.fulfill({ response, body: 'mocked' });
  });
  const fetchPromise = page.evaluate(() => Promise.all(['/a', '/b'].map(async path => (await fetch(path)).text())));
  await routePromise;
  const [, bodies] = await Promise.all([context.unrouteAll({ behavior: 'wait' }), fetchPromise]);
  expect(bodies).toEqual(['mocked', 'mocked']);
});

it('RO-207 unrouteAll should not wait if route call fails after unrouteAll starts (page)', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44723' } }, async ({ page, server }) => {
  const routeStarted = new ManualPromise<void>();
  const unrouteStarted = new ManualPromise<void>();
  const handlerDone = new ManualPromise<void>();
  await page.route('**/*', async route => {
    routeStarted.resolve();
    await unrouteStarted;
    await expect(route.continue({ url: 'file:///tmp/foo' })).rejects.toThrow('New URL must have same protocol as overridden URL');
    handlerDone.resolve();
  });
  page.goto(server.EMPTY_PAGE).catch(() => {});
  await routeStarted;
  // Start unrouteAll before the route call fails so stop('wait') is already waiting.
  const unroutePromise = page.unrouteAll({ behavior: 'wait' });
  unrouteStarted.resolve();
  await unroutePromise;
  await handlerDone;
});

it('RO-208 unrouteAll should not wait if route call fails after unrouteAll starts (context)', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44723' } }, async ({ page, context, server }) => {
  const routeStarted = new ManualPromise<void>();
  const unrouteStarted = new ManualPromise<void>();
  const handlerDone = new ManualPromise<void>();
  await context.route('**/*', async route => {
    routeStarted.resolve();
    await unrouteStarted;
    await expect(route.continue({ url: 'file:///tmp/foo' })).rejects.toThrow('New URL must have same protocol as overridden URL');
    handlerDone.resolve();
  });
  page.goto(server.EMPTY_PAGE).catch(() => {});
  await routeStarted;
  // Start unrouteAll before the route call fails so stop('wait') is already waiting.
  const unroutePromise = context.unrouteAll({ behavior: 'wait' });
  unrouteStarted.resolve();
  await unroutePromise;
  await handlerDone;
});

it('RO-209 unrouteAll should wait for fallback handler when previous handler had a late route failure', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44723' } }, async ({ page, server }, testInfo) => {
  const secondHandlerStarted = new ManualPromise<void>();
  const allowSecondHandler = new ManualPromise<void>();
  const firstError = new ManualPromise<Error>();
  await page.route('**/*', async route => {
    secondHandlerStarted.resolve();
    await allowSecondHandler;
    await route.fulfill({ body: 'from second handler' });
  });
  await page.route('**/*', async route => {
    void route.fulfill({ path: testInfo.outputPath('nonexistent') }).catch(e => firstError.resolve(e));
    await route.fallback();
  });
  const navigationPromise = page.goto(server.EMPTY_PAGE);
  await secondHandlerStarted;
  let didUnroute = false;
  const unroutePromise = page.unrouteAll({ behavior: 'wait' }).then(() => didUnroute = true);
  expect((await firstError).message).toContain('ENOENT');
  await new Promise(f => setTimeout(f, 100));
  expect(didUnroute).toBe(false);
  allowSecondHandler.resolve();
  await unroutePromise;
  expect(didUnroute).toBe(true);
  expect(await (await navigationPromise)?.text()).toBe('from second handler');
});
