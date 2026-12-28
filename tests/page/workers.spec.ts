/**
 * Copyright 2017 Google Inc. All rights reserved.
 * Modifications copyright (c) Microsoft Corporation.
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

import { test as it, expect } from './pageTest';
import type { Worker as PwWorker } from '@playwright/test';
import { attachFrame } from '../config/utils';
import type { ConsoleMessage } from 'playwright-core';
import fs from 'fs';
import { kTargetClosedErrorMessage } from '../config/errors';

it('WO-001 Page.workers @smoke', async function({ page, server, browserName, browserMajorVersion }) {
  it.skip(browserName === 'chromium' && browserMajorVersion < 143, 'needs workerScriptLoaded event');

  await Promise.all([
    page.waitForEvent('worker'),
    page.goto(server.PREFIX + '/worker/worker.html')]);
  const worker = page.workers()[0];
  expect(worker.url()).toContain('worker.js');

  expect(await worker.evaluate(() => self['workerFunction']())).toBe('worker function result');

  await page.goto(server.EMPTY_PAGE);
  expect(page.workers().length).toBe(0);
});

it('WO-002 should emit created and destroyed events', async function({ page }) {
  const workerCreatedPromise = page.waitForEvent('worker');
  const workerObj = await page.evaluateHandle(() => new Worker(URL.createObjectURL(new Blob(['1'], { type: 'application/javascript' }))));
  const worker = await workerCreatedPromise;
  const workerThisObj = await worker.evaluateHandle('this');
  const workerDestroyedPromise = new Promise(x => worker.once('close', x));
  await page.evaluate(workerObj => workerObj.terminate(), workerObj);
  expect(await workerDestroyedPromise).toBe(worker);
  const error = await workerThisObj.getProperty('self').catch(error => error);
  expect(error.message).toContain(kTargetClosedErrorMessage);
});

it('WO-003 should reject in-flight evaluate and emit close when page closes', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43204' },
}, async function({ page, server }) {
  await page.goto(server.EMPTY_PAGE);
  const [worker] = await Promise.all([
    page.waitForEvent('worker'),
    page.evaluate(() => new Worker(URL.createObjectURL(new Blob(['1'], { type: 'application/javascript' })))),
  ]);
  const closePromise = new Promise(x => worker.once('close', x));
  const evalPromise = worker.evaluate(() => new Promise(() => {})).catch((e: Error) => e);
  await page.close();
  const error = await evalPromise as Error;
  expect(error.message).toMatch(/(Target page, context or browser has been closed|Execution context was destroyed)/);
  expect(await closePromise).toBe(worker);
});

it('WO-004 should report console logs', async function({ page }) {
  const [message] = await Promise.all([
    page.waitForEvent('console'),
    page.evaluate(() => new Worker(URL.createObjectURL(new Blob(['console.log(1)'], { type: 'application/javascript' })))),
  ]);
  expect(message.text()).toBe('1');
  // Firefox's juggler had an issue that reported worker blob urls as frame urls.
  expect(page.url()).not.toContain('blob');
});

it('WO-033 should report worker console text on page and context', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45032' } }, async ({ page, browserName, browserMajorVersion }) => {
  it.skip(browserName === 'chromium' && browserMajorVersion < 143, 'needs workerScriptLoaded event');

  const [worker] = await Promise.all([
    page.waitForEvent('worker'),
    page.evaluate(() => new Worker(URL.createObjectURL(new Blob(['42'], { type: 'application/javascript' })))),
  ]);
  const pageMessagePromise = new Promise<ConsoleMessage>(resolve => page.once('console', resolve, { omitArgs: true }));
  const contextMessagePromise = new Promise<ConsoleMessage>(resolve => page.context().once('console', resolve, { omitArgs: true }));
  const [pageMessage, contextMessage] = await Promise.all([
    pageMessagePromise,
    contextMessagePromise,
    worker.evaluate(() => console.log('worker message', { foo: 'bar' })),
  ]);

  expect(pageMessage).toBe(contextMessage);
  expect(pageMessage.text()).toContain('worker message');
  expect(pageMessage.page()).toBe(page);
  expect(pageMessage.worker()).toBe(worker);
  expect(pageMessage.args()).toEqual([]);
});

it('WO-034 should keep reporting worker console logs after another listener is removed', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/45032' } }, async ({ page, browserName, browserMajorVersion }) => {
  it.skip(browserName === 'chromium' && browserMajorVersion < 143, 'needs workerScriptLoaded event');

  const [worker] = await Promise.all([
    page.waitForEvent('worker'),
    page.evaluate(() => new Worker(URL.createObjectURL(new Blob(['42'], { type: 'application/javascript' })))),
  ]);
  const messages: string[] = [];
  worker.on('console', message => messages.push(message.text()));
  await Promise.all([
    worker.waitForEvent('console'),
    worker.evaluate(() => console.log('first')),
  ]);
  await worker.evaluate(() => console.log('second'));
  await expect.poll(() => messages).toEqual(['first', 'second']);
});

it('WO-005 should have timestamp on worker console messages', async function({ page, isAndroid, channel }) {
  it.skip(isAndroid, 'there is a time difference between android emulator and host machine');
  it.skip(channel === 'webkit-wsl', 'there is a time difference between WSL VM and host machine');

  // The clocks of the browser and of the test process differ by a few milliseconds on Windows.
  const margin = 10;
  const before = Date.now() - margin;
  const [message] = await Promise.all([
    page.waitForEvent('console'),
    page.evaluate(() => new Worker(URL.createObjectURL(new Blob(['console.log("ts")'], { type: 'application/javascript' })))),
  ]);
  const after = Date.now() + margin;
  expect(message.text()).toBe('ts');
  expect(message.timestamp()).toBeGreaterThanOrEqual(before);
  expect(message.timestamp()).toBeLessThanOrEqual(after);
});

it('WO-006 should not report console logs from workers twice', async function({ page }) {
  const messages = [];
  page.on('console', msg => messages.push(msg.text()));
  await Promise.all([
    page.evaluate(() => new Worker(URL.createObjectURL(new Blob(['console.log(1); console.log(2);'], { type: 'application/javascript' })))),
    page.waitForEvent('console', msg => msg.text() === '1'),
    page.waitForEvent('console', msg => msg.text() === '2'),
  ]);
  expect(messages).toEqual(['1', '2']);
  // Firefox's juggler had an issue that reported worker blob urls as frame urls.
  expect(page.url()).not.toContain('blob');
});

it('WO-007 should have JSHandles for console logs', async function({ page, browserName }) {
  const logPromise = new Promise<ConsoleMessage>(x => page.on('console', x));
  await page.evaluate(() => new Worker(URL.createObjectURL(new Blob(['console.log(1,2,3,this)'], { type: 'application/javascript' }))));
  const log = await logPromise;
  if (browserName !== 'firefox')
    expect(log.text()).toBe('1 2 3 DedicatedWorkerGlobalScope');
  else
    expect(log.text()).toBe('1 2 3 JSHandle@object');
  expect(log.args().length).toBe(4);
  expect(await (await log.args()[3].getProperty('origin')).jsonValue()).toBe('null');
});

it('WO-008 should evaluate', async function({ page, browserName, browserMajorVersion }) {
  it.skip(browserName === 'chromium' && browserMajorVersion < 143, 'needs workerScriptLoaded event');

  const workerCreatedPromise = page.waitForEvent('worker');
  await page.evaluate(() => new Worker(URL.createObjectURL(new Blob(['console.log(1)'], { type: 'application/javascript' }))));
  const worker = await workerCreatedPromise;
  expect(await worker.evaluate('1+1')).toBe(2);
});

it('WO-009 should report console event on the worker', async function({ page, browserName, browserMajorVersion }) {
  it.skip(browserName === 'chromium' && browserMajorVersion < 143, 'needs workerScriptLoaded event');

  const [worker] = await Promise.all([
    page.waitForEvent('worker'),
    page.evaluate(() => {
      (window as any).worker = new Worker(URL.createObjectURL(new Blob(['42'], { type: 'application/javascript' })));
    }),
  ]);
  const [message1, message2, message3] = await Promise.all([
    worker.waitForEvent('console'),
    page.waitForEvent('console'),
    page.context().waitForEvent('console'),
    worker.evaluate(() => {
      console.log('hello from worker');
    }),
  ]);
  expect(message1.text()).toBe('hello from worker');
  expect(message1).toBe(message2);
  expect(message1).toBe(message3);
});

it('WO-010 should report console event on the worker when not listening on page or context', async function({ page, browserName, browserMajorVersion }) {
  it.skip(browserName === 'chromium' && browserMajorVersion < 143, 'needs workerScriptLoaded event');

  const [worker] = await Promise.all([
    page.waitForEvent('worker'),
    page.evaluate(() => {
      (window as any).worker = new Worker(URL.createObjectURL(new Blob(['42'], { type: 'application/javascript' })));
    }),
  ]);
  const [message] = await Promise.all([
    worker.waitForEvent('console'),
    worker.evaluate(() => {
      console.log('hello from worker');
    }),
  ]);
  expect(message.text()).toBe('hello from worker');
});

it('WO-011 should report errors', async function({ page }) {
  const errorPromise = new Promise<Error>(x => page.on('pageerror', x));
  await page.evaluate(() => new Worker(URL.createObjectURL(new Blob([`
    setTimeout(() => {
      // Do a console.log just to check that we do not confuse it with an error.
      console.log('hey');
      throw new Error('this is my error');
    })
  `], { type: 'application/javascript' }))));
  const errorLog = await errorPromise;
  expect(errorLog.message).toContain('this is my error');
});

it('WO-012 should clear upon navigation', async function({ server, page }) {
  await page.goto(server.EMPTY_PAGE);
  const workerCreatedPromise = page.waitForEvent('worker');
  await page.evaluate(() => new Worker(URL.createObjectURL(new Blob(['console.log(1)'], { type: 'application/javascript' }))));
  const worker = await workerCreatedPromise;
  expect(page.workers().length).toBe(1);
  let destroyed = false;
  worker.once('close', () => destroyed = true);
  await page.goto(server.PREFIX + '/one-style.html');
  expect(destroyed).toBe(true);
  expect(page.workers().length).toBe(0);
});

it('WO-013 should clear upon cross-process navigation', async function({ server, page }) {
  await page.goto(server.EMPTY_PAGE);
  const workerCreatedPromise = page.waitForEvent('worker');
  await page.evaluate(() => new Worker(URL.createObjectURL(new Blob(['console.log(1)'], { type: 'application/javascript' }))));
  const worker = await workerCreatedPromise;
  expect(page.workers().length).toBe(1);
  let destroyed = false;
  worker.once('close', () => destroyed = true);
  await page.goto(server.CROSS_PROCESS_PREFIX + '/empty.html');
  expect(destroyed).toBe(true);
  expect(page.workers().length).toBe(0);
});

it('WO-014 should attribute network activity for worker inside iframe to the iframe', async function({ page, server, browserName, browserMajorVersion }) {
  it.skip(browserName === 'firefox' && browserMajorVersion < 114, 'https://github.com/microsoft/playwright/issues/21760');
  it.skip(browserName === 'chromium' && browserMajorVersion < 149, 'needs TargetInfo.parentFrameId for workers');

  await page.goto(server.PREFIX + '/empty.html');
  const [worker, frame] = await Promise.all([
    page.waitForEvent('worker'),
    attachFrame(page, 'frame1', server.PREFIX + '/worker/worker.html'),
  ]);
  const url = server.PREFIX + '/one-style.css';
  const [request] = await Promise.all([
    page.waitForRequest(url),
    worker.evaluate(url => fetch(url).then(response => response.text()).then(console.log), url),
  ]);
  expect(request.url()).toBe(url);
  expect(request.frame()).toBe(frame);
});

it('WO-015 should report network activity', async function({ page, server, browserName, browserMajorVersion, asset }) {
  it.skip(browserName === 'firefox' && browserMajorVersion < 114, 'https://github.com/microsoft/playwright/issues/21760');
  it.skip(browserName === 'chromium' && browserMajorVersion < 143, 'needs workerScriptLoaded event');

  const [worker] = await Promise.all([
    page.waitForEvent('worker'),
    page.goto(server.PREFIX + '/worker/worker.html'),
  ]);
  const url = server.PREFIX + '/one-style.css';
  const requestPromise = page.waitForRequest(url);
  const responsePromise = page.waitForResponse(url);
  await worker.evaluate(url => fetch(url).then(response => response.text()).then(console.log), url);
  const request = await requestPromise;
  const response = await responsePromise;
  expect(request.url()).toBe(url);
  expect(response.request()).toBe(request);
  expect(response.ok()).toBe(true);
  expect(await response.text()).toBe(fs.readFileSync(asset('one-style.css'), 'utf8'));
});

it('WO-016 should report network activity on worker creation', async function({ page, server, browserName, browserMajorVersion }) {
  it.skip(browserName === 'firefox' && browserMajorVersion < 114, 'https://github.com/microsoft/playwright/issues/21760');
  await page.goto(server.EMPTY_PAGE);
  const url = server.PREFIX + '/one-style.css';
  const requestPromise = page.waitForRequest(url);
  const responsePromise = page.waitForResponse(url);
  await page.evaluate(url => new Worker(URL.createObjectURL(new Blob([`
    fetch("${url}").then(response => response.text()).then(console.log);
  `], { type: 'application/javascript' }))), url);
  const request = await requestPromise;
  const response = await responsePromise;
  expect(request.url()).toBe(url);
  expect(response.request()).toBe(request);
  expect(response.ok()).toBe(true);
});

it('WO-017 should report worker script as network request', {
  annotation: [
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/33107' },
    { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/35678' },
  ],
}, async function({ page, server }) {
  await page.goto(server.EMPTY_PAGE);
  const [request1, request2] = await Promise.all([
    page.waitForEvent('request', r => r.url().includes('worker.js')),
    page.waitForEvent('requestfinished', r => r.url().includes('worker.js')),
    page.evaluate(() => (window as any).w = new Worker('/worker/worker.js')),
  ]);
  expect.soft(request1.url()).toBe(server.PREFIX + '/worker/worker.js');
  expect.soft(request1).toBe(request2);
  const response = await request1.response();
  const text = await response.text();
  expect(text).toContain(`console.log('hello from the worker');`);
});

it('WO-018 should report worker script as network request after redirect', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/35678' },
}, async ({ page, server, browserName }) => {
  it.fixme(browserName === 'chromium', 'Chromium does not report the redirect because it is not plumbed to the worker target');

  await page.goto(server.EMPTY_PAGE);
  server.setRedirect('/worker.js', '/worker2.js');
  server.setRoute('/worker2.js', (req, res) => {
    res.setHeader('Content-Type', 'text/javascript');
    res.end(`console.log('hello from the worker');`);
  });
  const [request] = await Promise.all([
    page.waitForEvent('request', r => r.url().includes('worker.js')),
    page.waitForEvent('console', msg => msg.text().includes('hello from the worker')),
    page.evaluate(() => (window as any).w = new Worker('/worker.js')),
  ]);
  expect(request.url()).toBe(server.PREFIX + '/worker.js');
  const redirect = request.redirectedTo();
  expect(redirect).toBeTruthy();
  expect(redirect.url()).toBe(server.PREFIX + '/worker2.js');
  const response = await redirect.response();
  const text = await response.text();
  expect(text).toContain(`console.log('hello from the worker');`);
});

it('WO-019 should dispatch console messages when page has workers', async function({ page, server }) {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/15550' });
  await page.goto(server.EMPTY_PAGE);
  await Promise.all([
    page.waitForEvent('worker'),
    page.evaluate(() => new Worker(URL.createObjectURL(new Blob(['const x = 1;'], { type: 'application/javascript' }))))
  ]);
  const [message] = await Promise.all([
    page.waitForEvent('console'),
    page.evaluate(() => console.log('foo'))
  ]);
  expect(message.text()).toBe('foo');
});

it('WO-020 should report and intercept network from nested worker', async function({ page, server, browserName, browserMajorVersion }) {
  it.fixme(browserName === 'webkit', 'https://github.com/microsoft/playwright/issues/27376');
  it.skip(browserName === 'chromium' && browserMajorVersion < 143, 'needs workerScriptLoaded event');

  await page.route('**/simple.json', async route => {
    const json = { foo: 'not bar' };
    await route.fulfill({ json });
  });

  await page.goto(server.EMPTY_PAGE);
  const url = server.PREFIX + '/simple.json';
  const workers: PwWorker[] = [];
  const messages: string[] = [];

  page.on('worker', worker => workers.push(worker));
  page.on('console', msg => messages.push(msg.text()));

  await page.evaluate(url => new Worker(URL.createObjectURL(new Blob([`
    fetch("${url}").then(response => response.text()).then(t => console.log(t.trim()));
  `], { type: 'application/javascript' }))), url);
  await expect.poll(() => workers.length).toBe(1);

  await workers[0].evaluate(url => new Worker(URL.createObjectURL(new Blob([`
    fetch("${url}").then(response => response.text()).then(t => console.log(t.trim()));
  `], { type: 'application/javascript' }))), url);

  await expect.poll(() => workers.length).toBe(2);

  await expect.poll(() => messages).toEqual(['{"foo":"not bar"}', '{"foo":"not bar"}']);
});

it('WO-021 should support extra http headers', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/31747' }
}, async ({ page, server, browserName, browserMajorVersion }) => {
  it.skip(browserName === 'chromium' && browserMajorVersion < 143, 'needs workerScriptLoaded event');

  await page.setExtraHTTPHeaders({ foo: 'bar' });
  const [worker, request1] = await Promise.all([
    page.waitForEvent('worker'),
    server.waitForRequest('/worker/worker.js'),
    page.goto(server.PREFIX + '/worker/worker.html'),
  ]);
  const [request2] = await Promise.all([
    server.waitForRequest('/one-style.css'),
    worker.evaluate(url => fetch(url), server.PREFIX + '/one-style.css'),
  ]);
  expect(request1.headers['foo']).toBe('bar');
  expect(request2.headers['foo']).toBe('bar');
});

it('WO-022 should support offline', async ({ page, server, browserName }) => {
  it.fixme(browserName === 'webkit', 'flaky on all platforms');
  it.fixme(browserName === 'firefox', 'does not plumb setOffline into WorkerNavigator::OnLine');

  const [worker] = await Promise.all([
    page.waitForEvent('worker'),
    page.waitForEvent('console', msg => msg.text().includes('hello from the worker')),
    page.goto(server.PREFIX + '/worker/worker.html'),
  ]);
  await page.context().setOffline(true);
  await expect.poll(() =>  worker.evaluate(() => navigator.onLine)).toBe(false);
  expect(await worker.evaluate(() => fetch('/one-style.css').catch(e => 'error'))).toBe('error');
  await page.context().setOffline(false);
  await expect.poll(() =>  worker.evaluate(() => navigator.onLine)).toBe(true);
  expect(await worker.evaluate(() => fetch('/one-style.css').then(response => response.status, e => 'error'))).toBe(200);
});

it('WO-023 should resolve worker script allHeaders in main frame', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/39948' },
}, async function({ page, server, browserName }) {
  const [request] = await Promise.all([
    page.waitForEvent('requestfinished', request => request.url() === server.PREFIX + '/worker/worker.js'),
    page.goto(server.PREFIX + '/worker/worker.html'),
  ]);
  const response = await request.response();
  const requestHeaders = await request.allHeaders();
  expect(requestHeaders['host']).toBeTruthy();
  const responseHeaders = await response.allHeaders();
  expect(responseHeaders['content-type']).toBeTruthy();
});

it('WO-024 should resolve worker script allHeaders in iframe', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/39948' },
}, async function({ page, server, browserName, browserMajorVersion }) {
  it.skip(browserName === 'chromium' && browserMajorVersion < 151, 'needs proper Network.requestWillBeSentExtraInfo');

  const [request] = await Promise.all([
    page.waitForEvent('requestfinished', request => request.url() === server.PREFIX + '/worker/worker.js'),
    attachFrame(page, 'frame1', server.PREFIX + '/worker/worker.html'),
  ]);
  const response = await request.response();
  const requestHeaders = await request.allHeaders();
  expect(requestHeaders['host']).toBeTruthy();
  const responseHeaders = await response.allHeaders();
  expect(responseHeaders['content-type']).toBeTruthy();
});

it('WO-025 should resolve worker script allHeaders in nested worker inside iframe', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/39948' },
}, async function({ page, server, browserName }) {
  it.fixme(browserName === 'webkit', 'cannot evaluate in nested worker');
  it.fixme(browserName === 'firefox', 'nested worker script request is not reported at all');

  const url = server.PREFIX + '/worker/worker.js';
  const [worker] = await Promise.all([
    page.waitForEvent('worker'),
    page.waitForEvent('requestfinished', request => request.url() === url),
    attachFrame(page, 'frame1', server.PREFIX + '/worker/worker.html'),
  ]);

  const [request] = await Promise.all([
    page.waitForEvent('requestfinished', request => request.url() === url),
    worker.evaluate(url => {
      (self as any).w = new Worker(url);
    }, url),
  ]);

  const response = await request.response();
  const headers = await response.allHeaders();
  expect(headers['content-type']).toBeTruthy();
});

it('WO-032 should run a shared worker after redirected dedicated workers', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44134' },
}, async ({ page, server, isAndroid }) => {
  it.skip(isAndroid, 'SharedWorker is not available on Android');

  for (const name of ['classic', 'module', 'shared']) {
    server.setRedirect(`/${name}/worker.js`, 'v2/worker.js');
    server.setRoute(`/${name}/v2/helper.js`, (req, res) => {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(name === 'module' ? `export const value = 'v2';` : `self.value = 'v2';`);
    });
    server.setRoute(`/${name}/v2/worker.js`, (req, res) => {
      res.setHeader('Content-Type', 'text/javascript');
      if (name === 'module')
        res.end(`import { value } from './helper.js'; postMessage(value);`);
      else if (name === 'shared')
        res.end(`importScripts('helper.js'); onconnect = event => event.ports[0].postMessage(self.value);`);
      else
        res.end(`importScripts('helper.js'); postMessage(self.value);`);
    });
  }
  await page.goto(server.EMPTY_PAGE);
  for (const name of ['classic', 'module', 'shared']) {
    expect(await page.evaluate(name => new Promise((resolve, reject) => {
      const url = `/${name}/worker.js`;
      const worker = name === 'shared' ? new SharedWorker(url) : new Worker(url, { type: name === 'module' ? 'module' : 'classic' });
      worker.onerror = event => reject(new Error(event.message));
      const port = worker instanceof SharedWorker ? worker.port : worker;
      port.onmessage = event => resolve(event.data);
    }), name)).toBe('v2');
  }
});
