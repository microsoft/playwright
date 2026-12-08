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

import * as z from 'zod';

import { defineTabTool } from './tool';

import type * as playwright from '../../..';

// Runs in the page. Taps every sound source the page can produce without changing what the user hears:
// Web Audio graphs that reach a destination, <audio>/<video> elements, and remote WebRTC tracks.
// Must run before the page builds its audio graph, so the context installs it as an init script when the
// 'audio' capability is on.
type AudioTap = { streams(): MediaStream[], ignore(ctx: BaseAudioContext): void, onSource(listener: (() => void) | undefined): void };
type TapWindow = Window & { __pwAudioTap?: AudioTap, RTCPeerConnection: typeof RTCPeerConnection };
type CapturableMediaElement = HTMLMediaElement & { captureStream?(): MediaStream, mozCaptureStream?(): MediaStream };
type ConnectFunction = (this: AudioNode, target: AudioNode | AudioParam, ...rest: number[]) => unknown;

export function installAudioTap() {
  const w = window as unknown as TapWindow;
  if (w.__pwAudioTap)
    return;
  const streams = new Set<MediaStream>();
  const destinations = new WeakMap<BaseAudioContext, MediaStreamAudioDestinationNode>();
  const ignoredContexts = new WeakSet<BaseAudioContext>();
  const capturedElements = new WeakMap<HTMLMediaElement, MediaStream>();
  // Tells a running recorder that a source started, so that it does not lose the first syllable.
  let sourceListener: (() => void) | undefined;
  const notifySource = () => queueMicrotask(() => sourceListener?.());
  const tapDestination = (ctx: BaseAudioContext) => {
    if (!(ctx instanceof AudioContext) || ignoredContexts.has(ctx))
      return undefined;
    let dest = destinations.get(ctx);
    if (!dest) {
      dest = originalCreateMediaStreamDestination.call(ctx);
      destinations.set(ctx, dest!);
      streams.add(dest!.stream);
      notifySource();
    }
    return dest;
  };
  const originalCreateMediaStreamDestination = AudioContext.prototype.createMediaStreamDestination;
  const originalConnect = AudioNode.prototype.connect as unknown as ConnectFunction;
  const tappedConnect: ConnectFunction = function(this: AudioNode, target, ...rest) {
    const result = originalConnect.call(this, target, ...rest);
    if (target instanceof AudioDestinationNode) {
      const dest = tapDestination(this.context);
      if (dest)
        originalConnect.call(this, dest, ...rest);
    }
    return result;
  };
  AudioNode.prototype.connect = tappedConnect as unknown as AudioNode['connect'];
  // Elements created with `new Audio()` play without being in the document.
  const mediaElements = new Set<HTMLMediaElement>();
  // WebKit has no captureStream(), so its elements are routed through an AudioContext that still plays them.
  // A page can call createMediaElementSource() only once per element, so this runs only when nothing else works.
  const routedElements = new WeakSet<HTMLMediaElement>();
  let elementContext: AudioContext | undefined;
  const routeElement = (el: CapturableMediaElement) => {
    if (el.captureStream || el.mozCaptureStream || el.srcObject || routedElements.has(el))
      return;
    routedElements.add(el);
    try {
      elementContext ??= new AudioContext();
      void elementContext.resume().catch(() => {});
      // Plays the element and copies it into the tap.
      tappedConnect.call(elementContext.createMediaElementSource(el), elementContext.destination);
    } catch {
    }
  };
  const originalPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function(this: HTMLMediaElement) {
    if (!mediaElements.has(this))
      this.addEventListener('playing', notifySource);
    mediaElements.add(this);
    routeElement(this);
    return originalPlay.call(this);
  };
  if (typeof RTCPeerConnection !== 'undefined') {
    const OriginalPC = RTCPeerConnection;
    w.RTCPeerConnection = class extends OriginalPC {
      constructor(configuration?: RTCConfiguration) {
        super(configuration);
        this.addEventListener('track', event => {
          if (event.track.kind === 'audio')
            streams.add(new MediaStream([event.track]));
          notifySource();
        });
      }
    };
  }
  w.__pwAudioTap = {
    onSource(listener: (() => void) | undefined) {
      sourceListener = listener;
    },
    ignore(ctx: BaseAudioContext) {
      ignoredContexts.add(ctx);
    },
    // Returns the same stream object for the same source, so that a recorder can poll it.
    streams(): MediaStream[] {
      const result = [...streams];
      const elements = new Set<CapturableMediaElement>([...document.querySelectorAll<CapturableMediaElement>('audio, video'), ...mediaElements]);
      for (const el of elements) {
        if (el.paused && !el.srcObject)
          continue;
        if (el.srcObject instanceof MediaStream) {
          result.push(el.srcObject);
          continue;
        }
        let captured = capturedElements.get(el);
        const capture = el.captureStream ?? el.mozCaptureStream;
        if (!captured && capture) {
          try {
            captured = capture.call(el);
            capturedElements.set(el, captured);
          } catch {
          }
        }
        if (captured)
          result.push(captured);
      }
      return result.filter(s => s.getAudioTracks().some(t => t.readyState === 'live'));
    },
  };
}

async function recordPage(page: playwright.Page, durationMs: number) {
  return await page.evaluate(async ({ durationMs }) => {
    const tap = (window as unknown as TapWindow).__pwAudioTap;
    const ctx = new AudioContext();
    tap?.ignore(ctx);
    await ctx.resume().catch(() => {});
    const mixer = ctx.createGain();
    // Sources that start during the recording, such as a reply that the page plays after a delay, join it.
    const sources = new Set<MediaStream>();
    const connectNewSources = () => {
      for (const stream of tap ? tap.streams() : []) {
        if (sources.has(stream))
          continue;
        sources.add(stream);
        ctx.createMediaStreamSource(stream).connect(mixer);
      }
    };
    connectNewSources();
    tap?.onSource(connectNewSources);
    const poll = setInterval(connectNewSources, 50);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const chunks: Float32Array[] = [];
    processor.onaudioprocess = e => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    const sink = ctx.createGain();
    sink.gain.value = 0;
    mixer.connect(processor);
    processor.connect(sink);
    sink.connect(ctx.destination);
    await new Promise(f => setTimeout(f, durationMs));
    clearInterval(poll);
    tap?.onSource(undefined);
    processor.disconnect();
    const state = ctx.state;
    const sampleRate = ctx.sampleRate;
    await ctx.close();
    const length = chunks.reduce((sum, c) => sum + c.length, 0);
    const pcm = new Int16Array(length);
    let offset = 0;
    let peak = 0;
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.length; i++) {
        const v = Math.max(-1, Math.min(1, chunk[i]));
        peak = Math.max(peak, Math.abs(v));
        pcm[offset++] = v * 0x7fff;
      }
    }
    let binary = '';
    const bytes = new Uint8Array(pcm.buffer);
    for (let i = 0; i < bytes.length; i += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { base64: btoa(binary), sampleRate, sourceCount: sources.size, peak, state };
  }, { durationMs });
}

function wav(pcm: Buffer, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

const listen = defineTabTool({
  capability: 'audio',

  schema: {
    name: 'browser_listen',
    title: 'Listen to page audio',
    description: 'Record the audio that the page plays (Web Audio, <audio>/<video>, remote WebRTC tracks) for the given duration and save it as a WAV file.',
    inputSchema: z.object({
      duration: z.number().min(0.1).max(120).default(5).describe('Recording duration in seconds, defaults to 5'),
      filename: z.string().optional().describe('File name to save the recording to. Relative file names are resolved against the workspace root. If not specified, the recording is saved into the output directory as `audio-{timestamp}.wav`.'),
    }),
    type: 'readOnly',
  },

  handle: async (tab, params, response) => {
    // Pages that existed before the context got the init script, such as a connected browser's tabs.
    await tab.page.evaluate(installAudioTap);
    const result = await recordPage(tab.page, Math.round(params.duration * 1000));
    const data = wav(Buffer.from(result.base64, 'base64'), result.sampleRate);
    const file = await response.resolveClientOutputFile({ prefix: 'audio', ext: 'wav', suggestedFilename: params.filename }, 'Page audio');
    await response.addFileResult(file, data);
    const silent = result.peak < 1e-4;
    response.addTextResult([
      `Recorded ${params.duration}s from ${result.sourceCount} audio source(s), peak ${result.peak.toFixed(3)}${silent ? ' (silence)' : ''}.`,
      ...(result.state !== 'running' ? [`Recorder AudioContext was "${result.state}": the page may need a user gesture or --autoplay-policy=no-user-gesture-required.`] : []),
    ].join('\n'));
  },
});

export default [
  listen,
];
