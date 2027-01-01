/**
 * Copyright 2018 Google Inc. All rights reserved.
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

import { attachFrame, detachFrame } from '../config/utils';
import { test as it, expect } from './pageTest';

it('EV-001 should work @smoke', async ({ page }) => {
  const result = await page.evaluate(() => 7 * 3);
  expect(result).toBe(21);
});

it('EV-002 should transfer NaN', async ({ page }) => {
  const result = await page.evaluate(a => a, NaN);
  expect(Object.is(result, NaN)).toBe(true);
});

it('EV-003 should transfer -0', async ({ page }) => {
  const result = await page.evaluate(a => a, -0);
  expect(Object.is(result, -0)).toBe(true);
});

it('EV-004 should transfer Infinity', async ({ page }) => {
  const result = await page.evaluate(a => a, Infinity);
  expect(Object.is(result, Infinity)).toBe(true);
});

it('EV-005 should transfer -Infinity', async ({ page }) => {
  const result = await page.evaluate(a => a, -Infinity);
  expect(Object.is(result, -Infinity)).toBe(true);
});

it('EV-006 should roundtrip unserializable values', async ({ page }) => {
  const value = {
    infinity: Infinity,
    nInfinity: -Infinity,
    nZero: -0,
    nan: NaN,
  };
  const result = await page.evaluate(value => value, value);
  expect(result).toEqual(value);
});

it('EV-007 should roundtrip promise to value', async ({ page }) => {
  {
    const result = await page.evaluate(value => Promise.resolve(value), null);
    expect(result === null).toBeTruthy();
  }
  {
    const result = await page.evaluate(value => Promise.resolve(value), Infinity);
    expect(result === Infinity).toBeTruthy();
  }
  {
    const result = await page.evaluate(value => Promise.resolve(value), -0);
    expect(result === -0).toBeTruthy();
  }
  {
    const result = await page.evaluate(value => Promise.resolve(value), undefined);
    expect(result === undefined).toBeTruthy();
  }
});

it('EV-008 should roundtrip promise to unserializable values', async ({ page }) => {
  const value = {
    infinity: Infinity,
    nInfinity: -Infinity,
    nZero: -0,
    nan: NaN,
  };
  const result = await page.evaluate(value => Promise.resolve(value), value);
  expect(result).toEqual(value);
});

it('EV-009 should transfer arrays', async ({ page }) => {
  const result = await page.evaluate(a => a, [1, 2, 3]);
  expect(result).toEqual([1, 2, 3]);
});

it('EV-010 should transfer arrays as arrays, not objects', async ({ page }) => {
  const result = await page.evaluate(a => Array.isArray(a), [1, 2, 3]);
  expect(result).toBe(true);
});

it('EV-011 should transfer typed arrays', async ({ page }) => {
  const testCases = [
    new Int8Array([1, 2, 3]),
    new Uint8Array([1, 2, 3]),
    new Uint8ClampedArray([1, 2, 3]),
    new Int16Array([1, 2, 3]),
    new Uint16Array([1, 2, 3]),
    new Int32Array([1, 2, 3]),
    new Uint32Array([1, 2, 3]),
    new Float32Array([1.1, 2.2, 3.3]),
    new Float64Array([1.1, 2.2, 3.3]),
    new BigInt64Array([1n, 2n, 3n]),
    new BigUint64Array([1n, 2n, 3n])
  ];

  for (const typedArray of testCases) {
    const result = await page.evaluate(a => a, typedArray);
    expect(result).toEqual(typedArray);
  }
});

it('EV-139 should transfer Float16Array', async ({ page, isAndroid }) => {
  it.skip(isAndroid, 'Android WebView does not support Float16Array');

  // The largest value, the smallest value, the values without a number.
  const values = [1.5, -2.25, 65504, 2 ** -24, -0, Infinity, -Infinity, NaN];
  const result = await page.evaluate(values => new Float16Array(values), values);
  // Node.js before 24 has no Float16Array. Float32Array has all values of Float16Array.
  const expected = typeof Float16Array === 'function' ? new Float16Array(values) : new Float32Array(values);
  expect(result).toEqual(expected);
  expect(await page.evaluate(a => [a.constructor.name, ...a], result)).toEqual([expected.constructor.name, ...values]);
});

it('EV-140 should transfer a part of a typed array', async ({ page }) => {
  const result = await page.evaluate(() => new Uint16Array([1, 256, 65535, 4]).subarray(1, 3));
  expect(result).toEqual(new Uint16Array([256, 65535]));
  expect(await page.evaluate(a => [...a], new Float64Array([1.5, 2.5, 3.5, 4.5]).subarray(1, 3))).toEqual([2.5, 3.5]);
});

it('EV-141 should transfer an empty typed array', async ({ page }) => {
  const result = await page.evaluate(a => a, new Int32Array(0));
  expect(result).toEqual(new Int32Array(0));
});

it('EV-142 should return a typed array with its own buffer', async ({ page }) => {
  const result = await page.evaluate(() => new Uint8Array([1, 2, 3, 4, 5]).subarray(1, 4));
  expect(result.byteOffset).toBe(0);
  expect(new Uint8Array(result.buffer)).toEqual(new Uint8Array([2, 3, 4]));
});

it('EV-143 should transfer a large typed array', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44906' } }, async ({ page }) => {
  // The size of a 1920x1080 RGBA frame.
  const length = 1920 * 1080;
  const result = await page.evaluate(length => {
    const array = new Uint32Array(length);
    for (let i = 0; i < length; i++)
      array[i] = i * 2654435761;
    return array;
  }, length);
  const expected = new Uint32Array(length);
  for (let i = 0; i < length; i++)
    expected[i] = i * 2654435761;
  expect(result.length).toBe(length);
  expect(Buffer.from(result.buffer).equals(Buffer.from(expected.buffer))).toBe(true);
  const firstDifference = await page.evaluate(array => {
    for (let i = 0; i < array.length; i++) {
      if (array[i] !== (i * 2654435761) % 2 ** 32)
        return i;
    }
    return -1;
  }, expected);
  expect(firstDifference).toBe(-1);
});

it('EV-144 should transfer a typed array of a subclass', async ({ page }) => {
  const result = await page.evaluate(() => {
    class Vector extends Float32Array {}
    return new Vector([1.5, 2.5]);
  });
  expect(result).toEqual(new Float32Array([1.5, 2.5]));
  // Buffer is a subclass of Uint8Array.
  expect(await page.evaluate(a => [a.constructor.name, ...a], Buffer.from([1, 2, 3]))).toEqual(['Uint8Array', 1, 2, 3]);
});

it('EV-145 should return a typed array from another frame', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  const result = await page.evaluate(() => {
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    return new (iframe.contentWindow as any).Float64Array([1.5, 2.5]);
  });
  expect(result).toEqual(new Float64Array([1.5, 2.5]));
});

it('EV-146 should return a typed array with redefined properties', async ({ page }) => {
  const result = await page.evaluate(() => {
    const array = new Int16Array([1, -2, 3]);
    Object.defineProperty(array, 'constructor', { value: Uint8Array });
    Object.defineProperty(array, 'buffer', { value: new ArrayBuffer(1) });
    Object.defineProperty(array, 'byteLength', { value: 1 });
    return array;
  });
  expect(result).toEqual(new Int16Array([1, -2, 3]));
});

it('EV-147 should return a typed array over a shared buffer', async ({ page }) => {
  const result = await page.evaluate(() => {
    // The memory of WebAssembly gives a SharedArrayBuffer without the cross-origin isolation.
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    const array = new Uint8Array(memory.buffer, 16, 3);
    array.set([1, 2, 3]);
    return array;
  });
  expect(result).toEqual(new Uint8Array([1, 2, 3]));
});

it('EV-148 should transfer typed arrays in a browser without base64 methods', async ({ page }) => {
  // Chromium before 140, Firefox before 133 and WebKit before 18.2.
  await page.evaluate(() => {
    delete (Uint8Array.prototype as any).toBase64;
    delete (Uint8Array as any).fromBase64;
  });
  const array = new Uint16Array(100_000).map((_, i) => i * 31);
  expect(await page.evaluate(a => a, array)).toEqual(array);
});

it('EV-012 should transfer bigint', async ({ page }) => {
  expect(await page.evaluate(() => 42n)).toBe(42n);
  expect(await page.evaluate(a => a, 17n)).toBe(17n);
});

it('EV-013 should transfer maps as empty objects', async ({ page }) => {
  const result = await page.evaluate(a => a.x.constructor.name + ' ' + JSON.stringify(a.x), { x: new Map([[1, 2]]) });
  expect(result).toBe('Object {}');
  expect(await page.evaluate(() => new Map([[1, 2]]))).toEqual({});
});

it('EV-014 should transfer sets as empty objects', async ({ page }) => {
  const result = await page.evaluate(a => a.x.constructor.name + ' ' + JSON.stringify(a.x), { x: new Set([1, 2]) });
  expect(result).toBe('Object {}');
  expect(await page.evaluate(() => new Set([1, 2]))).toEqual({});
});

it('EV-015 should modify global environment', async ({ page }) => {
  await page.evaluate(() => window['globalVar'] = 123);
  expect(await page.evaluate('globalVar')).toBe(123);
});

it('EV-016 should evaluate in the page context', async ({ page, server }) => {
  await page.goto(server.PREFIX + '/global-var.html');
  expect(await page.evaluate('globalVar')).toBe(123);
});

it('EV-017 should return undefined for objects with symbols', async ({ page }) => {
  expect(await page.evaluate(() => [Symbol('foo4')])).toEqual([undefined]);
  expect(await page.evaluate(() => {
    const a = {};
    a[Symbol('foo4')] = 42;
    return a;
  })).toEqual({});
  expect(await page.evaluate(() => {
    return { foo: [{ a: Symbol('foo4') }] };
  })).toEqual({ foo: [{ a: undefined }] });
});

it('EV-018 should work with function shorthands', async ({ page }) => {
  const a = {
    sum([a, b]: number[]) { return a + b; },
    async mult([a, b]: number[]) { return a * b; }
  };
  expect(await page.evaluate(a.sum, [1, 2])).toBe(3);
  expect(await page.evaluate(a.mult, [2, 4])).toBe(8);
});

it('EV-019 should work with unicode chars', async ({ page }) => {
  const result = await page.evaluate(a => a['中文字符'], { '中文字符': 42 });
  expect(result).toBe(42);
});

it('EV-020 should work with large strings', async ({ page, isAndroid }) => {
  it.skip(isAndroid, 'string is too long :(');

  const expected = 'x'.repeat(40000);
  expect(await page.evaluate(data => data, expected)).toBe(expected);
});

it('EV-021 should work with large unicode strings', async ({ page, browserName, platform, isAndroid }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/16367' });
  it.skip(isAndroid, 'string is too long :(');

  const expected = '🎭'.repeat(10000);
  expect(await page.evaluate(data => data, expected)).toBe(expected);
});

it('EV-022 should throw when evaluation triggers reload', async ({ page }) => {
  let error = null;
  await page.evaluate(() => {
    location.reload();
    return new Promise(() => { });
  }).catch(e => error = e);
  expect(error.message).toContain('navigation');
});

it('EV-023 should await promise', async ({ page }) => {
  const result = await page.evaluate(() => Promise.resolve(8 * 7));
  expect(result).toBe(56);
});

it('EV-024 should work right after framenavigated', async ({ page, server }) => {
  let frameEvaluation = null;
  page.on('framenavigated', async frame => {
    frameEvaluation = frame.evaluate(() => 6 * 7);
  });
  await page.goto(server.EMPTY_PAGE);
  expect(await frameEvaluation).toBe(42);
});

it('EV-025 should work right after a cross-origin navigation', async ({ page, server }) => {
  await page.goto(server.EMPTY_PAGE);
  let frameEvaluation = null;
  page.on('framenavigated', async frame => {
    frameEvaluation = frame.evaluate(() => 6 * 7);
  });
  await page.goto(server.CROSS_PROCESS_PREFIX + '/empty.html');
  expect(await frameEvaluation).toBe(42);
});

it('EV-026 should work from-inside an exposed function', async ({ page }) => {
  // Setup inpage callback, which calls Page.evaluate
  await page.exposeFunction('callController', async function(a, b) {
    return await page.evaluate(({ a, b }) => a * b, { a, b });
  });
  const result = await page.evaluate(async function() {
    return await window['callController'](9, 3);
  });
  expect(result).toBe(27);
});

it('EV-027 should reject promise with exception', async ({ page }) => {
  let error = null;
  // @ts-ignore
  await page.evaluate(() => not_existing_object.property).catch(e => error = e);
  expect(error).toBeTruthy();
  expect(error.message).toContain('not_existing_object');
});

it('EV-028 should support thrown strings as error messages', async ({ page }) => {
  let error = null;
  await page.evaluate(() => { throw 'qwerty'; }).catch(e => error = e);
  expect(error).toBeTruthy();
  expect(error.message).toContain('qwerty');
});

it('EV-029 should support thrown numbers as error messages', async ({ page }) => {
  let error = null;
  await page.evaluate(() => { throw 100500; }).catch(e => error = e);
  expect(error).toBeTruthy();
  expect(error.message).toContain('100500');
});

it('EV-030 should reject when a falsy value is thrown', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42661' },
}, async ({ page }) => {
  for (const value of ['null', 'undefined', '0', `''`, 'false', 'NaN', '-0', '0n']) {
    const error = await page.evaluate(`(() => { throw ${value}; })()`).then(() => null, e => e);
    expect(error, `throw ${value}`).toBeInstanceOf(Error);
    const rejection = await page.evaluate(`Promise.reject(${value})`).then(() => null, e => e);
    expect(rejection, `Promise.reject(${value})`).toBeInstanceOf(Error);
  }
});

it('EV-031 should include a non-error rejection value in the error message', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/42661' },
}, async ({ page }) => {
  const error = await page.evaluate(() => Promise.reject(7)).then(() => null, e => e);
  expect(error.message).toContain('7');
  const nullError = await page.evaluate(() => { throw null; }).then(() => null, e => e);
  expect(nullError.message).toContain('null');
});

it('EV-032 should return complex objects', async ({ page }) => {
  const object = { foo: 'bar!' };
  const result = await page.evaluate(a => a, object);
  expect(result).not.toBe(object);
  expect(result).toEqual(object);
});

it('EV-138 should pass a deeply nested argument', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44060' }
}, async ({ page }) => {
  let argument: unknown = 0;
  for (let i = 0; i < 100; i++)
    argument = { children: [argument] };
  expect(await page.evaluate(value => JSON.stringify(value), argument)).toBe(JSON.stringify(argument));
});

it('EV-033 should return NaN', async ({ page }) => {
  const result = await page.evaluate(() => NaN);
  expect(Object.is(result, NaN)).toBe(true);
});

it('EV-034 should return -0', async ({ page }) => {
  const result = await page.evaluate(() => -0);
  expect(Object.is(result, -0)).toBe(true);
});

it('EV-035 should return Infinity', async ({ page }) => {
  const result = await page.evaluate(() => Infinity);
  expect(Object.is(result, Infinity)).toBe(true);
});

it('EV-036 should return -Infinity', async ({ page }) => {
  const result = await page.evaluate(() => -Infinity);
  expect(Object.is(result, -Infinity)).toBe(true);
});

it('EV-037 should work with overwritten Promise', async ({ page }) => {
  await page.evaluate(() => {
    const originalPromise = window.Promise;
    class Promise2 {
      _promise: Promise<any>;
      static all(arg) {
        return wrap(originalPromise.all(arg));
      }
      static race(arg) {
        return wrap(originalPromise.race(arg));
      }
      static resolve(arg) {
        return wrap(originalPromise.resolve(arg));
      }
      constructor(f) {
        this._promise = new originalPromise(f);
      }
      then(f, r) {
        return wrap(this._promise.then(f, r));
      }
      catch(f) {
        return wrap(this._promise.catch(f));
      }
      finally(f) {
        return wrap(this._promise.finally(f));
      }
    }
    const wrap = p => {
      const result = new Promise2(() => { });
      result._promise = p;
      return result;
    };
    // @ts-ignore;
    window.Promise = Promise2;
    window['__Promise2'] = Promise2;
  });

  // Sanity check.
  expect(await page.evaluate(() => {
    const p = Promise.all([Promise.race([]), new Promise(() => { }).then(() => { })]);
    return p instanceof window['__Promise2'];
  })).toBe(true);

  // Now, the new promise should be awaitable.
  expect(await page.evaluate(() => Promise.resolve(42))).toBe(42);
  // No page timers below: the frozen-clock project never fires them.
  const handle = await page.evaluateHandle(() => new Promise(f => queueMicrotask(() => f(42))));
  expect(await handle.jsonValue()).toBe(42);
  const error = await page.waitForFunction(() => false, undefined, { timeout: 500 }).catch(e => e);
  expect(error.message).toContain('Timeout 500ms exceeded');
  await page.evaluate(() => (window as any).__done = true);
  await page.waitForFunction(() => (window as any).__done);
});

it('EV-038 should throw when passed more than one parameter', async ({ page }) => {
  const expectThrow = async f => {
    let error;
    await f().catch(e => error = e);
    expect('' + error).toContain('Too many arguments');
  };
  // @ts-ignore
  await expectThrow(() => page.evaluate((a, b) => false, 1, 2));
  // @ts-ignore
  await expectThrow(() => page.evaluateHandle((a, b) => false, 1, 2));
  // @ts-ignore
  await expectThrow(() => page.$eval('sel', (a, b) => false, 1, 2));
  // @ts-ignore
  await expectThrow(() => page.$$eval('sel', (a, b) => false, 1, 2));
  // @ts-ignore
  await expectThrow(() => page.evaluate((a, b) => false, 1, 2));
  const frame = page.mainFrame();
  // @ts-ignore
  await expectThrow(() => frame.evaluate((a, b) => false, 1, 2));
  // @ts-ignore
  await expectThrow(() => frame.evaluateHandle((a, b) => false, 1, 2));
  // @ts-ignore
  await expectThrow(() => frame.$eval('sel', (a, b) => false, 1, 2));
  // @ts-ignore
  await expectThrow(() => frame.$$eval('sel', (a, b) => false, 1, 2));
  // @ts-ignore
  await expectThrow(() => frame.evaluate((a, b) => false, 1, 2));
});

it('EV-039 should accept "undefined" as one of multiple parameters', async ({ page }) => {
  const result = await page.evaluate(({ a, b }) => Object.is(a, undefined) && Object.is(b, 'foo'), { a: undefined, b: 'foo' });
  expect(result).toBe(true);
});

it('EV-040 should properly serialize undefined arguments', async ({ page }) => {
  expect(await page.evaluate(x => ({ a: x }), undefined)).toEqual({});
});

it('EV-041 should properly serialize undefined fields', async ({ page }) => {
  expect(await page.evaluate(() => ({ a: undefined }))).toEqual({});
});

it('EV-042 should return undefined properties', async ({ page }) => {
  const value = await page.evaluate(() => ({ a: undefined }));
  expect('a' in value).toBe(true);
});

it('EV-043 should properly serialize null arguments', async ({ page }) => {
  expect(await page.evaluate(x => x, null)).toEqual(null);
});

it('EV-044 should properly serialize null fields', async ({ page }) => {
  expect(await page.evaluate(() => ({ a: null }))).toEqual({ a: null });
});

it('EV-045 should properly serialize PerformanceMeasure object', async ({ page }) => {
  expect(await page.evaluate(() => {
    window.builtins.performance.mark('start');
    window.builtins.performance.mark('end');
    window.builtins.performance.measure('my-measure', 'start', 'end');
    return window.builtins.performance.getEntriesByType('measure');
  })).toEqual([expect.objectContaining({
    duration: expect.any(Number),
    entryType: 'measure',
    name: 'my-measure',
    startTime: expect.any(Number),
  })]);
});

it('EV-046 should properly serialize window.performance object', async ({ page }) => {
  it.skip(!!process.env.PW_CLOCK);

  expect(await page.evaluate(() => performance)).toEqual(expect.objectContaining({
    'navigation': {
      'redirectCount': 0,
      'type': expect.any(Number),
    },
    'timeOrigin': expect.any(Number),
    'timing': {
      'connectEnd': expect.any(Number),
      'connectStart': expect.any(Number),
      'domComplete': expect.any(Number),
      'domContentLoadedEventEnd': expect.any(Number),
      'domContentLoadedEventStart': expect.any(Number),
      'domInteractive': expect.any(Number),
      'domLoading': expect.any(Number),
      'domainLookupEnd': expect.any(Number),
      'domainLookupStart': expect.any(Number),
      'fetchStart': expect.any(Number),
      'loadEventEnd': expect.any(Number),
      'loadEventStart': expect.any(Number),
      'navigationStart': expect.any(Number),
      'redirectEnd': expect.any(Number),
      'redirectStart': expect.any(Number),
      'requestStart': expect.any(Number),
      'responseEnd': expect.any(Number),
      'responseStart': expect.any(Number),
      'secureConnectionStart': expect.any(Number),
      'unloadEventEnd': expect.any(Number),
      'unloadEventStart': expect.any(Number),
    }
  }));
});

it('EV-047 should return undefined for non-serializable objects', async ({ page }) => {
  expect(await page.evaluate(() => function() {})).toBe(undefined);
  expect(await page.evaluate(() => [function() {}, 1])).toStrictEqual([undefined, 1]);
  expect(await page.evaluate(() => ({ f: function() {}, n: 1 }))).toStrictEqual({ f: undefined, n: 1 });
});

it('EV-048 should throw for too deep reference chain', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/33997' }
}, async ({ page, browserName, isBidi }) => {
  it.fixme(browserName === 'firefox' && !isBidi, 'Firefox Juggler -> Playwright serialiser does not throw for deep references.\nThis causes large objects to get serialised back to the Playwright client.\nThere our validators throw \'Maximum call stack size exceeded\'.');
  await expect(page.evaluate(depth => {
    const obj = {};
    let temp = obj;
    for (let i = 0; i < depth; i++) {
      temp[i] = {};
      temp = temp[i];
    }
    return obj;
  }, 1000)).rejects.toThrow('Cannot serialize result: object reference chain is too long.');
});

it('EV-049 should throw for too deep reference chain 2', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/40940' }
}, async ({ page, browserName, isAndroid }) => {
  it.skip(browserName !== 'chromium', 'this is a chromium-only limitation');
  it.skip(isAndroid, 'something fails there');

  await expect(page.evaluate(depth => {
    let node = {};
    for (let i = 0; i < depth; i++)
      node = { child: node };
    return node;
  }, 400)).rejects.toThrow('Cannot serialize result: object reference chain is too long.');
});

it('EV-050 should throw usable message for unserializable shallow function', async ({ page }) => {
  await expect(() => page.evaluate(arg => arg, () => { }))
      .rejects.toThrow(/Attempting to serialize unexpected value: \(\) => {}/);
});

it('EV-051 should throw usable message for unserializable object one deep function', async ({ page }) => {
  await expect(() => page.evaluate(arg => arg, { aProperty: () => { } }))
      .rejects.toThrow(/Attempting to serialize unexpected value at position "aProperty": \(\) => {}/);
});

it('EV-052 should throw usable message for unserializable object nested function', async ({ page }) => {
  await expect(() => page.evaluate(arg => arg, { a: { inner: { property: () => { } } } }))
      .rejects.toThrow(/Attempting to serialize unexpected value at position "a\.inner\.property": \(\) => {}/);
});

it('EV-053 should throw usable message for unserializable array nested function', async ({ page }) => {
  await expect(() => page.evaluate(arg => arg, { a: { inner: ['firstValue', { property: () => { } }] } }))
      .rejects.toThrow(/Attempting to serialize unexpected value at position "a\.inner\[1\]\.property": \(\) => {}/);
});

it('EV-054 should alias Window, Document and Node', async ({ page }) => {
  const object = await page.evaluate('[window, document, document.body]');
  expect(object).toEqual(['ref: <Window>', 'ref: <Document>', 'ref: <Node>']);
});

it('EV-055 should work for circular object', async ({ page }) => {
  const result = await page.evaluate(() => {
    const a = {} as any;
    a.b = a;
    return a;
  });
  const a = {} as any;
  a.b = a;
  expect(result).toEqual(a);
});

it('EV-056 should be able to throw a tricky error', async ({ page }) => {
  const windowHandle = await page.evaluateHandle(() => window);
  const errorText = await windowHandle.jsonValue().catch(e => e.message);
  const error = await page.evaluate(errorText => {
    throw new Error(errorText);
  }, errorText).catch(e => e);
  expect(error.message).toContain(errorText);
});

it('EV-057 should accept a string', async ({ page }) => {
  const result = await page.evaluate('1 + 2');
  expect(result).toBe(3);
});

it('EV-058 should accept a string with semi colons', async ({ page }) => {
  const result = await page.evaluate('1 + 5;');
  expect(result).toBe(6);
});

it('EV-059 should accept a string with comments', async ({ page }) => {
  const result = await page.evaluate('2 + 5;\n// do some math!');
  expect(result).toBe(7);
});

it('EV-060 should accept element handle as an argument', async ({ page }) => {
  await page.setContent('<section>42</section>');
  const element = await page.$('section');
  const text = await page.evaluate(e => e.textContent, element);
  expect(text).toBe('42');
});

it('EV-061 should throw if underlying element was disposed', async ({ page }) => {
  await page.setContent('<section>39</section>');
  const element = await page.$('section');
  expect(element).toBeTruthy();
  await element.dispose();
  let error = null;
  await page.evaluate(e => e.textContent, element).catch(e => error = e);
  expect(error.message).toContain('no object with guid');
});

it('EV-062 should simulate a user gesture', async ({ page }) => {
  const result = await page.evaluate(() => {
    document.body.appendChild(document.createTextNode('test'));
    document.execCommand('selectAll');
    return document.execCommand('copy');
  });
  expect(result).toBe(true);
});

it('EV-063 should throw a nice error after a navigation', async ({ page }) => {
  it.skip(process.env.PW_CLOCK === 'frozen');
  const navigationPromise = page.waitForNavigation();
  const error = await page.evaluate(() => new Promise(f => setTimeout(() => {
    window.location.reload();
    setTimeout(() => f(42), 1000);
  }, 0))).catch(e => e) as Error;
  await navigationPromise;
  expect(error.message).toContain('navigation');
});

it('EV-064 should not throw an error when evaluation does a navigation', async ({ page, server }) => {
  await page.goto(server.PREFIX + '/one-style.html');
  const result = await page.evaluate(() => {
    window.location.href = '/empty.html';
    return [42];
  });
  expect(result).toEqual([42]);
});

it('EV-065 should not throw an error when evaluation does a synchronous navigation and returns an object', async ({ page, server, browserName }) => {
  // It is important to be on about:blank for sync reload.
  const result = await page.evaluate(() => {
    window.location.reload();
    return { a: 42 };
  });
  expect(result).toEqual({ a: 42 });
});

it('EV-066 should not throw an error when evaluation does a synchronous navigation and returns undefined', async ({ page }) => {
  // It is important to be on about:blank for sync reload.
  const result = await page.evaluate(() => {
    window.location.reload();
    return undefined;
  });
  expect(result).toBe(undefined);
});

it('EV-067 should transfer 100Mb of data from page to node.js', async ({ mode, page }) => {
  it.skip(mode !== 'default');

  // This is too slow with wire.
  const a = await page.evaluate(() => Array(100 * 1024 * 1024 + 1).join('a'));
  expect(a.length).toBe(100 * 1024 * 1024);
});

it('EV-068 should throw error with detailed information on exception inside promise ', async ({ page }) => {
  let error = null;
  await page.evaluate(() => new Promise(() => {
    throw new Error('Error in promise');
  })).catch(e => error = e);
  expect(error.message).toContain('Error in promise');
});

it('EV-069 should work even when JSON is set to null', async ({ page }) => {
  await page.evaluate(() => { window.JSON.stringify = null; window.JSON = null; });
  const result = await page.evaluate(() => ({ abc: 123 }));
  expect(result).toEqual({ abc: 123 });
});

it('EV-070 should await promise from popup', async ({ page, server }) => {
  // Something is wrong about the way Firefox waits for the chained promise
  await page.goto(server.EMPTY_PAGE);
  const result = await page.evaluate(() => {
    const win = window.open('about:blank');
    return new win['Promise'](f => f(42));
  });
  expect(result).toBe(42);
});

it('EV-071 should work with new Function() and CSP', async ({ page, server }) => {
  server.setCSP('/empty.html', 'script-src ' + server.PREFIX);
  await page.goto(server.PREFIX + '/empty.html');
  expect(await page.evaluate(() => new Function('return true')())).toBe(true);
});

it('EV-072 should work with non-strict expressions', async ({ page, server }) => {
  expect(await page.evaluate(() => {
    // @ts-ignore
    y = 3.14;
    // @ts-ignore
    return y;
  })).toBe(3.14);
});

it('EV-073 should respect use strict expression', async ({ page }) => {
  const error = await page.evaluate(() => {
    'use strict';
    // @ts-ignore
    variableY = 3.14;
    // @ts-ignore
    return variableY;
  }).catch(e => e);
  expect(error.message).toContain('variableY');
});

it('EV-074 should not leak utility script', async function({ page }) {
  expect(await page.evaluate('this === window')).toBe(true);
});

it('EV-075 should not leak handles', async ({ page }) => {
  const error = await page.evaluate('handles.length').catch(e => e);
  expect((error as Error).message).toContain('handles');
});

it('EV-076 should work with CSP', async ({ page, server }) => {
  server.setCSP('/empty.html', `script-src 'self'`);
  await page.goto(server.EMPTY_PAGE);
  expect(await page.evaluate(() => 2 + 2)).toBe(4);
});

it('EV-077 should evaluate exception with a function on the stack', async ({ page }) => {
  const error = await page.evaluate(() => {
    return (function functionOnStack() {
      return new Error('error message');
    })();
  });
  expect(error.message).toBe('error message');
  expect(error.stack).toContain('functionOnStack');
});

it('EV-078 should evaluate exception', async ({ page }) => {
  const error = await page.evaluate(() => {
    function innerFunction() {
      const e = new Error('error message');
      e.name = 'foobar';
      return e;
    }
    return innerFunction();
  });
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe('error message');
  expect((error as Error).name).toBe('foobar');
  expect((error as Error).stack).toContain('innerFunction');
});

it('EV-079 should pass exception argument', async ({ page }) => {
  function innerFunction() {
    const e = new Error('error message');
    e.name = 'foobar';
    return e;
  }
  const received = await page.evaluate(e => {
    return { message: e.message, name: e.name, stack: e.stack };
  }, innerFunction());
  expect(received.message).toBe('error message');
  expect(received.name).toBe('foobar');
  expect(received.stack).toContain('innerFunction');
});

it('EV-080 should evaluate date', async ({ page }) => {
  const result = await page.evaluate(() => ({ date: new Date('2020-05-27T01:31:38.506Z') }));
  expect(result).toEqual({ date: new Date('2020-05-27T01:31:38.506Z') });
});

it('EV-081 should roundtrip date', async ({ page }) => {
  const date = new Date('2020-05-27T01:31:38.506Z');
  const result = await page.evaluate(date => date, date);
  expect(result.toUTCString()).toEqual(date.toUTCString());
});

it('EV-082 should roundtrip regex', async ({ page }) => {
  const regex = /hello/im;
  const result = await page.evaluate(regex => regex, regex);
  expect(result.toString()).toEqual(regex.toString());
});

it('EV-083 should jsonValue() date', async ({ page }) => {
  const resultHandle = await page.evaluateHandle(() => ({ date: new Date('2020-05-27T01:31:38.506Z') }));
  expect(await resultHandle.jsonValue()).toEqual({ date: new Date('2020-05-27T01:31:38.506Z') });
});

it('EV-084 should evaluate url', async ({ page }) => {
  const result = await page.evaluate(() => ({ url: new URL('https://example.com') }));
  expect(result).toEqual({ url: new URL('https://example.com') });
});

it('EV-085 should roundtrip url', async ({ page }) => {
  const url = new URL('https://example.com');
  const result = await page.evaluate(url => url, url);
  expect(result.toString()).toEqual(url.toString());
});

it('EV-086 should jsonValue() url', async ({ page }) => {
  const resultHandle = await page.evaluateHandle(() => ({ url: new URL('https://example.com') }));
  expect(await resultHandle.jsonValue()).toEqual({ url: new URL('https://example.com') });
});

it('EV-087 should not use toJSON when evaluating', async ({ page }) => {
  const result = await page.evaluate(() => ({ toJSON: () => 'string', data: 'data' }));
  expect(result).toEqual({ data: 'data', toJSON: {} });
});

it('EV-088 should not use Array.prototype.toJSON when evaluating', async ({ page }) => {
  const result = await page.evaluate(() => {
    (Array.prototype as any).toJSON = () => 'busted';
    return [1, 2, 3];
  });
  expect(result).toEqual([1, 2, 3]);
});

it('EV-089 should not add a toJSON property to newly created Arrays after evaluation', async ({ page, browserName }) => {
  await page.evaluate(() => []);
  const hasToJSONProperty = await page.evaluate(() => 'toJSON' in []);
  expect(hasToJSONProperty).toEqual(false);
});

it('EV-090 should not use toJSON in jsonValue', async ({ page }) => {
  const resultHandle = await page.evaluateHandle(() => ({ toJSON: () => 'string', data: 'data' }));
  expect(await resultHandle.jsonValue()).toEqual({ data: 'data', toJSON: {} });
});

it('EV-091 should ignore buggy toJSON', async ({ page }) => {
  const result = await page.evaluate(() => {
    class Foo {
      toJSON() {
        throw new Error('Bad');
      }
    }
    class Bar {
      get toJSON() {
        throw new Error('Also bad');
      }
    }
    return { foo: new Foo(), bar: new Bar() };
  });
  expect(result).toEqual({ foo: {}, bar: {} });
});

it('EV-092 should not expose the injected script export', async ({ page }) => {
  expect(await page.evaluate('typeof pwExport === "undefined"')).toBe(true);
});

it('EV-093 should throw when frame is detached', async ({ page, server }) => {
  await attachFrame(page, 'frame1', server.EMPTY_PAGE);
  const frame = page.frames()[1];
  const promise = frame.evaluate(() => new Promise<void>(() => {})).catch(e => e);
  await detachFrame(page, 'frame1');
  const error = await promise;
  expect(error).toBeTruthy();
  expect(error.message).toMatch(/(Frame was detached|Execution context was destroyed)/);
});

it('EV-094 should work with overridden Object.defineProperty', async ({ page, server }) => {
  server.setRoute('/test', (req, res) => {
    res.writeHead(200, {
      'content-type': 'text/html',
    });
    res.end(`<script>
    Object.create = null;
    Object.defineProperty = null;
    Object.getOwnPropertyDescriptor = null;
    Object.getOwnPropertyNames = null;
    Object.getPrototypeOf = null;
    Object.prototype.hasOwnProperty = null;
    </script>`);
  });
  await page.goto(server.PREFIX + '/test');
  expect(await page.evaluate('1+2')).toBe(3);
});

it('EV-095 should work with busted Array.prototype.map/push', async ({ page, server }) => {
  server.setRoute('/test', (req, res) => {
    res.writeHead(200, {
      'content-type': 'text/html',
    });
    res.end(`<script>
      Array.prototype.map = null;
      Array.prototype.push = null;
    </script>`);
  });
  await page.goto(server.PREFIX + '/test');
  expect(await page.evaluate('1+2')).toBe(3);
  expect(await ((await page.evaluateHandle('1+2')).jsonValue())).toBe(3);
});

it('EV-096 should work with overridden globalThis.Window/Document/Node', async ({ page, server }) => {
  const testCases = [
    // @ts-ignore
    () => globalThis.Window = {},
    // @ts-ignore
    () => globalThis.Document = {},
    // @ts-ignore
    () => globalThis.Node = {},
    () => globalThis.Window = null,
    () => globalThis.Document = null,
    () => globalThis.Node = null,
  ];
  for (const testCase of testCases) {
    await it.step(testCase.toString(), async () => {
      await page.goto(server.EMPTY_PAGE);
      await page.evaluate(testCase);
      expect(await page.evaluate('1+2')).toBe(3);
      expect(await page.evaluate(() => ['foo'])).toEqual(['foo']);
    });
  }
});

it('EV-097 should work with overridden URL/Date/RegExp', async ({ page, server }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/21109' });
  const testCases = [
    // @ts-ignore
    () => globalThis.URL = 'foo',
    // @ts-ignore
    () => globalThis.RegExp = 'foo',
    // @ts-ignore
    () => globalThis.Date = 'foo',
  ];
  for (const testCase of testCases) {
    await it.step(testCase.toString(), async () => {
      await page.goto(server.EMPTY_PAGE);
      await page.evaluate(testCase);
      expect(await page.evaluate('1+2')).toBe(3);
      expect(await page.evaluate(() => ({ 'a': 2023 }))).toEqual({ 'a': 2023 });
    });
  }
});

it('EV-098 should work with Array.from/map', async ({ page }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/28520' });
  expect(await page.evaluate(() => {
    const r = (str, amount) => Array.from(Array(amount)).map(() => str).join('');
    return r('([a-f0-9]{2})', 3);
  })).toBe('([a-f0-9]{2})([a-f0-9]{2})([a-f0-9]{2})');
});

it('EV-099 should work with a using declaration', async ({ page, nodeVersion, browserName, browserMajorVersion }) => {
  it.info().annotations.push({ type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41511' });
  it.skip(nodeVersion.major < 24, 'using is lowered to a module-scope helper that does not survive evaluate serialization on Node < 24');
  it.skip(browserName === 'webkit', 'WebKit does not support using declarations');
  it.skip(browserName === 'chromium' && browserMajorVersion < 134, 'Chromium supports using declarations since 134');
  const disposed = await page.evaluate(() => {
    let disposed = false;
    {
      using r = { [Symbol.dispose]: () => { disposed = true; } };
      void r;
    }
    return disposed;
  });
  expect(disposed).toBe(true);
});

it('EV-100 should ignore dangerous object keys', async ({ page }) => {
  const input = {
    __proto__: { polluted: true },
    safeKey: 'safeValue'
  };
  const result = await page.evaluate(arg => arg, input);
  expect(result).toEqual({ safeKey: 'safeValue' });
});
