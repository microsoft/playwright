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

// Wire format passed through the page binding (JSON-only; binary is base64url).
export type CreateRequest = {
  type: 'create',
  origin: string,
  challenge: string,
  rp: { id?: string, name: string },
  user: { id: string, name: string, displayName: string },
  pubKeyCredParams: { type: string, alg: number }[],
  excludeCredentials?: { type: string, id: string }[],
  userVerification?: string,
  residentKey?: string,
};

export type GetRequest = {
  type: 'get',
  origin: string,
  challenge: string,
  rpId: string,
  allowCredentials?: { type: string, id: string }[],
  userVerification?: string,
};

export type CreateResponse = {
  ok: true,
  id: string,
  clientDataJSON: string,
  attestationObject: string,
  authenticatorData: string,
  publicKey: string,
} | { ok: false, name: string, message: string };

export type GetResponse = {
  ok: true,
  id: string,
  clientDataJSON: string,
  authenticatorData: string,
  signature: string,
  userHandle: string | null,
} | { ok: false, name: string, message: string };

type GlobalThis = typeof globalThis;

export function inject(globalThis: GlobalThis) {
  if ((globalThis as any).__pwWebAuthnInstalled)
    return;
  (globalThis as any).__pwWebAuthnInstalled = true;

  const binding = (globalThis as any).__pwWebAuthnBinding as (payload: any) => Promise<any>;
  if (!binding || !globalThis.navigator)
    return;
  if (!globalThis.navigator.credentials) {
    Object.defineProperty(globalThis.navigator, 'credentials', {
      value: { create: async () => null, get: async () => null },
      writable: true,
      configurable: true,
    });
  }

  function toBase64Url(buf: ArrayBuffer | ArrayBufferView): string {
    const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    let s = '';
    for (let i = 0; i < bytes.length; i++)
      s += String.fromCharCode(bytes[i]);
    return globalThis.btoa(s).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  }

  function fromBase64Url(s: string): ArrayBuffer {
    let str = s.replaceAll('-', '+').replaceAll('_', '/');
    while (str.length % 4)
      str += '=';
    const bin = globalThis.atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++)
      out[i] = bin.charCodeAt(i);
    return out.buffer;
  }

  const PublicKeyCredentialCtor: any = (globalThis as any).PublicKeyCredential;
  const AuthAttestationResponseCtor: any = (globalThis as any).AuthenticatorAttestationResponse;
  const AuthAssertionResponseCtor: any = (globalThis as any).AuthenticatorAssertionResponse;

  function defineReadonly(target: any, props: Record<string, any>) {
    for (const k of Object.keys(props))
      Object.defineProperty(target, k, { value: props[k], enumerable: true, configurable: true });
  }

  function makeAttestationResponse(clientDataJSON: ArrayBuffer, attestationObject: ArrayBuffer, authenticatorData: ArrayBuffer, publicKey: ArrayBuffer) {
    const proto = AuthAttestationResponseCtor?.prototype || Object.prototype;
    const r = Object.create(proto);
    defineReadonly(r, { clientDataJSON, attestationObject });
    r.getTransports = () => ['internal'];
    r.getAuthenticatorData = () => authenticatorData;
    r.getPublicKey = () => publicKey;
    r.getPublicKeyAlgorithm = () => -7;
    return r;
  }

  function makeAssertionResponse(clientDataJSON: ArrayBuffer, authenticatorData: ArrayBuffer, signature: ArrayBuffer, userHandle: ArrayBuffer | null) {
    const proto = AuthAssertionResponseCtor?.prototype || Object.prototype;
    const r = Object.create(proto);
    defineReadonly(r, { clientDataJSON, authenticatorData, signature, userHandle });
    return r;
  }

  function makePublicKeyCredential(id: string, response: any, responseToJSON: () => Record<string, any>) {
    const proto = PublicKeyCredentialCtor?.prototype || Object.prototype;
    const cred = Object.create(proto);
    defineReadonly(cred, {
      id,
      rawId: fromBase64Url(id),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      response,
    });
    cred.getClientExtensionResults = () => ({});
    // https://w3c.github.io/webauthn/#dom-publickeycredential-tojson
    cred.toJSON = () => ({
      id,
      rawId: id,
      response: responseToJSON(),
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      type: 'public-key',
    });
    return cred;
  }

  function toBuf(x: ArrayBuffer | ArrayBufferView | undefined): ArrayBuffer {
    if (!x)
      return new ArrayBuffer(0);
    if (x instanceof ArrayBuffer)
      return x;
    const v = x as ArrayBufferView;
    const out = new Uint8Array(v.byteLength);
    out.set(new Uint8Array(v.buffer as ArrayBuffer, v.byteOffset, v.byteLength));
    return out.buffer;
  }

  function failure(name: string, message: string): never {
    const Ctor: any = (globalThis as any).DOMException || Error;
    throw new Ctor(message, name);
  }

  function parseBuffer(value: string): ArrayBuffer {
    if (!/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1)
      failure('EncodingError', 'Invalid base64url string');
    return fromBase64Url(value);
  }

  function parseDescriptors(descriptors: PublicKeyCredentialDescriptorJSON[] = []): PublicKeyCredentialDescriptor[] {
    return descriptors.map(descriptor => ({
      ...descriptor,
      id: parseBuffer(descriptor.id),
      type: descriptor.type as PublicKeyCredentialType,
      transports: descriptor.transports as AuthenticatorTransport[] | undefined,
    }));
  }

  function parsePRFValues(values: AuthenticationExtensionsPRFValuesJSON): AuthenticationExtensionsPRFValues {
    return {
      first: parseBuffer(values.first),
      ...(values.second !== undefined ? { second: parseBuffer(values.second) } : {}),
    };
  }

  function parseExtensions(extensions: AuthenticationExtensionsClientInputsJSON): AuthenticationExtensionsClientInputs {
    const { largeBlob, prf, ...rest } = extensions;
    return {
      ...rest,
      ...(largeBlob ? { largeBlob: {
        ...largeBlob,
        write: largeBlob.write !== undefined ? parseBuffer(largeBlob.write) : undefined,
      } } : {}),
      ...(prf ? { prf: {
        ...(prf.eval ? { eval: parsePRFValues(prf.eval) } : {}),
        ...(prf.evalByCredential ? { evalByCredential: Object.fromEntries(Object.entries(prf.evalByCredential).map(([id, values]) => [id, parsePRFValues(values)])) } : {}),
      } } : {}),
    };
  }

  // PublicKeyCredential.parseCreationOptionsFromJSON() and parseRequestOptionsFromJSON() are static
  // methods. The page calls them before navigator.credentials.create() and get(), so these calls do
  // not go through the overrides below. Keep the native parsers where the browser has them (`??=`):
  // - Chromium and Firefox: native.
  // - WebKit on macOS: native.
  // - WebKit on Linux: WebAuthn is compiled in, but the WebAuthenticationEnabled setting hides it
  //   and is off by default. PublicKeyCredential is the fallback class from wkPage.ts, which has
  //   no parsers, so the parsers here apply.
  // - WebKit on Windows: WebAuthn is not compiled in. The same fallback class, the parsers here apply.
  // Like Chromium, the parsers here throw EncodingError for invalid base64url, padded input included.
  if (PublicKeyCredentialCtor) {
    const ctor = PublicKeyCredentialCtor as typeof PublicKeyCredential;
    ctor.parseCreationOptionsFromJSON ??= (options: PublicKeyCredentialCreationOptionsJSON): PublicKeyCredentialCreationOptions => ({
      ...options,
      challenge: parseBuffer(options.challenge),
      user: { ...options.user, id: parseBuffer(options.user.id) },
      excludeCredentials: parseDescriptors(options.excludeCredentials),
      ...(options.extensions ? { extensions: parseExtensions(options.extensions) } : {}),
    }) as PublicKeyCredentialCreationOptions;
    ctor.parseRequestOptionsFromJSON ??= (options: PublicKeyCredentialRequestOptionsJSON): PublicKeyCredentialRequestOptions => ({
      ...options,
      challenge: parseBuffer(options.challenge),
      allowCredentials: parseDescriptors(options.allowCredentials),
      ...(options.extensions ? { extensions: parseExtensions(options.extensions) } : {}),
    }) as PublicKeyCredentialRequestOptions;
  }

  const origCreate = globalThis.navigator.credentials.create.bind(globalThis.navigator.credentials);
  const origGet = globalThis.navigator.credentials.get.bind(globalThis.navigator.credentials);

  globalThis.navigator.credentials.create = async function(options?: CredentialCreationOptions): Promise<Credential | null> {
    if (!options || !(options as any).publicKey)
      return origCreate(options);
    const pk = (options as any).publicKey;
    const req: CreateRequest = {
      type: 'create',
      origin: globalThis.location.origin,
      challenge: toBase64Url(toBuf(pk.challenge)),
      rp: { id: pk.rp?.id, name: pk.rp?.name || '' },
      user: {
        id: toBase64Url(toBuf(pk.user?.id)),
        name: pk.user?.name || '',
        displayName: pk.user?.displayName || '',
      },
      pubKeyCredParams: (pk.pubKeyCredParams || []).map((p: any) => ({ type: p.type, alg: p.alg })),
      excludeCredentials: (pk.excludeCredentials || []).map((c: any) => ({ type: c.type, id: toBase64Url(toBuf(c.id)) })),
      userVerification: pk.authenticatorSelection?.userVerification,
      residentKey: pk.authenticatorSelection?.residentKey,
    };
    const result: CreateResponse = await binding(req);
    if (!result.ok)
      failure(result.name, result.message);
    const resp = makeAttestationResponse(
        fromBase64Url(result.clientDataJSON),
        fromBase64Url(result.attestationObject),
        fromBase64Url(result.authenticatorData),
        fromBase64Url(result.publicKey),
    );
    return makePublicKeyCredential(result.id, resp, () => ({
      clientDataJSON: result.clientDataJSON,
      authenticatorData: result.authenticatorData,
      transports: resp.getTransports(),
      publicKey: result.publicKey,
      publicKeyAlgorithm: resp.getPublicKeyAlgorithm(),
      attestationObject: result.attestationObject,
    }));
  };

  globalThis.navigator.credentials.get = async function(options?: CredentialRequestOptions): Promise<Credential | null> {
    if (!options || !(options as any).publicKey)
      return origGet(options);
    const pk = (options as any).publicKey;
    const req: GetRequest = {
      type: 'get',
      origin: globalThis.location.origin,
      challenge: toBase64Url(toBuf(pk.challenge)),
      rpId: pk.rpId || new URL(globalThis.location.origin).hostname,
      allowCredentials: (pk.allowCredentials || []).map((c: any) => ({ type: c.type, id: toBase64Url(toBuf(c.id)) })),
      userVerification: pk.userVerification,
    };
    const result: GetResponse = await binding(req);
    if (!result.ok)
      failure(result.name, result.message);
    const resp = makeAssertionResponse(
        fromBase64Url(result.clientDataJSON),
        fromBase64Url(result.authenticatorData),
        fromBase64Url(result.signature),
        result.userHandle ? fromBase64Url(result.userHandle) : null,
    );
    return makePublicKeyCredential(result.id, resp, () => ({
      clientDataJSON: result.clientDataJSON,
      authenticatorData: result.authenticatorData,
      signature: result.signature,
      ...(result.userHandle ? { userHandle: result.userHandle } : {}),
    }));
  };

  if (PublicKeyCredentialCtor) {
    PublicKeyCredentialCtor.isUserVerifyingPlatformAuthenticatorAvailable = async () => true;
    PublicKeyCredentialCtor.isConditionalMediationAvailable = async () => true;
  }
}
