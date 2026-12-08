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

import fs from 'fs';

import { test, expect } from './fixtures';

const TONE_PAGE = `
  <button>Play</button>
  <script>
    document.querySelector('button').onclick = () => {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      osc.frequency.value = 440;
      osc.connect(ctx.destination);
      osc.start();
    };
  </script>
`;

test('browser_listen unavailable without audio capability', async ({ startClient, server }) => {
  const { client } = await startClient();
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.HELLO_WORLD } });
  expect(await client.callTool({ name: 'browser_listen' })).toHaveResponse({
    error: 'Tool "browser_listen" not found',
    isError: true,
  });
});

test('browser_listen records page audio', async ({ startClient, server }, testInfo) => {
  server.setContent('/tone', TONE_PAGE, 'text/html');
  const outputDir = testInfo.outputPath('output');
  const { client } = await startClient({ config: { outputDir, capabilities: ['audio'] } });

  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/tone' } });
  await client.callTool({ name: 'browser_click', arguments: { element: 'Play button', target: 'e2' } });

  expect(await client.callTool({
    name: 'browser_listen',
    arguments: { duration: 1 },
  })).toHaveResponse({
    result: expect.stringMatching(/- \[Page audio\]\(.*audio-[^:]+\.wav\)\nRecorded 1s from 1 audio source\(s\), peak (0\.[1-9]|1\.)\d*\./),
  });

  const files = fs.readdirSync(outputDir).filter(f => f.endsWith('.wav'));
  expect(files).toHaveLength(1);
  const data = fs.readFileSync(testInfo.outputPath('output', files[0]));
  expect(data.subarray(0, 4).toString()).toBe('RIFF');
  expect(data.subarray(8, 12).toString()).toBe('WAVE');
  expect(data.length).toBeGreaterThan(44 + 8000);
});

test('browser_listen reports silence', async ({ startClient, server }) => {
  const { client } = await startClient({ config: { capabilities: ['audio'] } });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.HELLO_WORLD } });

  expect(await client.callTool({
    name: 'browser_listen',
    arguments: { duration: 0.5, filename: 'quiet.wav' },
  })).toHaveResponse({
    result: '- [Page audio](./quiet.wav)\nRecorded 0.5s from 0 audio source(s), peak 0.000 (silence).',
  });
});

test('browser_listen records audio that starts during the recording', async ({ startClient, server }) => {
  server.setContent('/delayed', TONE_PAGE.replace('document.querySelector(\'button\').onclick = () => {', 'document.querySelector(\'button\').onclick = () => setTimeout(() => {').replace('osc.start();\n    };', 'osc.start();\n    }, 500);'), 'text/html');
  const { client } = await startClient({ config: { capabilities: ['audio'] } });
  await client.callTool({ name: 'browser_navigate', arguments: { url: server.PREFIX + '/delayed' } });
  await client.callTool({ name: 'browser_click', arguments: { element: 'Play button', target: 'e2' } });

  expect(await client.callTool({
    name: 'browser_listen',
    arguments: { duration: 1.5 },
  })).toHaveResponse({
    result: expect.stringMatching(/Recorded 1\.5s from 1 audio source\(s\), peak (0\.[1-9]|1\.)\d*\./),
  });
});
