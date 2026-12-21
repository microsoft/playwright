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

export type TypedArrayKind = 'i8' | 'ui8' | 'ui8c' | 'i16' | 'ui16' | 'i32' | 'ui32' | 'f16' | 'f32' | 'f64' | 'bi64' | 'bui64';

// All typed arrays of ECMAScript. The name is both the name of the global constructor
// and the value of %TypedArray%.prototype[Symbol.toStringTag].
const typedArrayNames: Record<TypedArrayKind, string> = {
  i8: 'Int8Array',
  ui8: 'Uint8Array',
  ui8c: 'Uint8ClampedArray',
  i16: 'Int16Array',
  ui16: 'Uint16Array',
  i32: 'Int32Array',
  ui32: 'Uint32Array',
  f16: 'Float16Array',
  f32: 'Float32Array',
  f64: 'Float64Array',
  bi64: 'BigInt64Array',
  bui64: 'BigUint64Array',
};

const typedArrayKinds = new Map<string, TypedArrayKind>();
for (const kind in typedArrayNames)
  typedArrayKinds.set(typedArrayNames[kind as TypedArrayKind], kind as TypedArrayKind);

type TypedArrayGetters = {
  name: (this: any) => string | undefined;
  buffer: (this: any) => ArrayBuffer;
  byteOffset: (this: any) => number;
  byteLength: (this: any) => number;
};

let typedArrayGettersCache: TypedArrayGetters | undefined;

// The getters of %TypedArray%.prototype read the internal slots of a typed array. Unlike
// `instanceof` and property reads, they give the correct answer for a typed array
//   - of a subclass, for example Buffer in Node.js;
//   - from another realm, for example from an iframe;
//   - behind a Firefox Xray wrapper, where a Float16Array has no properties at all;
//   - with the properties that the page has redefined.
// The page can break Object.getPrototypeOf and Object.getOwnPropertyDescriptor, so Reflect is used.
function typedArrayGetters(): TypedArrayGetters {
  if (!typedArrayGettersCache) {
    const prototype = Reflect.getPrototypeOf(Uint8Array.prototype)!;
    const getter = (name: string | symbol) => Reflect.getOwnPropertyDescriptor(prototype, name)!.get!;
    typedArrayGettersCache = {
      name: getter(Symbol.toStringTag),
      buffer: getter('buffer'),
      byteOffset: getter('byteOffset'),
      byteLength: getter('byteLength'),
    };
  }
  return typedArrayGettersCache;
}

export function typedArrayKind(value: any): TypedArrayKind | undefined {
  try {
    // The getter returns undefined for everything that is not a typed array.
    return typedArrayKinds.get(typedArrayGetters().name.call(value)!);
  } catch (error) {
    return undefined;
  }
}

// The bytes of a typed array, without a copy: only the part of the buffer that the array covers.
export function typedArrayBytes(array: ArrayBufferView): Uint8Array {
  const getters = typedArrayGetters();
  return new Uint8Array(getters.buffer.call(array), getters.byteOffset.call(array), getters.byteLength.call(array));
}

// The buffer that has the given bytes and nothing else. Does not copy the bytes that are a whole buffer.
// A small Buffer in Node.js is a part of a shared pool, such bytes must not get into `typedArray.buffer`.
export function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = bytes.buffer as ArrayBuffer;
  if (bytes.byteOffset === 0 && bytes.byteLength === buffer.byteLength)
    return buffer;
  return buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

export function typedArrayFromBytes(kind: TypedArrayKind, bytes: Uint8Array): ArrayBufferView {
  const buffer = bytesToArrayBuffer(bytes);
  // eslint-disable-next-line no-restricted-globals
  const constructor = (globalThis as any)[typedArrayNames[kind]];
  if (constructor)
    return new constructor(buffer);
  // Node.js before 24 and the browsers from before 2025 have no Float16Array.
  // Float32Array has all values of Float16Array.
  if (kind === 'f16')
    return float16ToFloat32Array(buffer);
  throw new Error(`${typedArrayNames[kind] ?? `Typed array "${kind}"`} is not supported`);
}

function float16ToFloat32Array(buffer: ArrayBuffer): Float32Array {
  const source = new Uint16Array(buffer);
  const result = new Float32Array(source.length);
  for (let i = 0; i < source.length; i++) {
    const sign = source[i] & 0x8000 ? -1 : 1;
    const exponent = (source[i] >> 10) & 0x1f;
    const fraction = source[i] & 0x3ff;
    if (exponent === 0)
      result[i] = sign * fraction * 2 ** -24;
    else if (exponent === 0x1f)
      result[i] = fraction ? NaN : sign * Infinity;
    else
      result[i] = sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
  }
  return result;
}

export type Base64Codec = {
  encode(bytes: Uint8Array): string;
  decode(base64: string): Uint8Array;
};

// For the browsers. Uint8Array has the base64 methods in Chromium 140, Firefox 133 and WebKit 18.2,
// they are many times faster than the fallback. Firefox does not let the fallback read the items
// of a typed array from the page through an Xray wrapper, but Firefox always has the methods.
export const webBase64: Base64Codec = {
  encode(bytes: Uint8Array): string {
    if (typeof bytes.toBase64 === 'function')
      return bytes.toBase64();
    // The limit of the number of function arguments is different between the engines, 32K is safe.
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize)
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize) as any);
    return btoa(binary);
  },

  decode(base64: string): Uint8Array {
    if (typeof Uint8Array.fromBase64 === 'function')
      return Uint8Array.fromBase64(base64);
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++)
      bytes[i] = binary.charCodeAt(i);
    return bytes;
  },
};

// For Node.js, where Uint8Array has the base64 methods only since version 25.
export const nodeBase64: Base64Codec = {
  encode(bytes: Uint8Array): string {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  },

  decode(base64: string): Uint8Array {
    return Buffer.from(base64, 'base64');
  },
};
