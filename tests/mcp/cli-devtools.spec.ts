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
import path from 'path';
import { spawnSync } from 'child_process';
import { registry } from '../../packages/playwright-core/lib/coreBundle';
import { test, expect } from './cli-fixtures';

test('console', async ({ cli, server }) => {
  await cli('open', server.PREFIX);
  await cli('eval', 'console.log("Hello, world!")');
  const { output } = await cli('console');
  expect(output).toContain('Total messages: 1 (Errors: 0, Warnings: 0)');
  expect(output).toContain('Hello, world!');
});

test('console error', async ({ cli, server }) => {
  await cli('open', server.PREFIX);
  await cli('eval', 'console.log("log-level")');
  await cli('eval', 'console.error("error-level")');
  const { output } = await cli('console', 'error');
  expect(output).toContain('Total messages: 2 (Errors: 1, Warnings: 0)');
  expect(output).toContain('Returning 1 messages for level "error"');
  expect(output).not.toContain('log-level');
  expect(output).toContain('error-level');
});

test('console --clear', async ({ cli, server }) => {
  await cli('open', server.PREFIX);
  await cli('eval', 'console.log("log-level")');
  await cli('console', '--clear');
  const { output } = await cli('console');
  expect(output).not.toContain('log-level');
});

test('console --all', async ({ cli, server }) => {
  await cli('open', server.PREFIX);
  await cli('eval', 'console.log("before-navigation")');
  await cli('goto', server.PREFIX);
  const { output: defaultOutput } = await cli('console');
  expect(defaultOutput).not.toContain('before-navigation');
  const { output } = await cli('console', '--all');
  expect(output).toContain('before-navigation');
});

test('console strips terminal escape sequences', async ({ cli, server }) => {
  await cli('open', server.PREFIX);
  await cli('eval', `console.log(String.fromCharCode(27) + ']0;PWNED' + String.fromCharCode(7) + String.fromCharCode(27) + '[31mX' + String.fromCharCode(27) + '[0m')`);
  const { output } = await cli('console');
  expect(output).toContain('[LOG] X @');
});

test('console --json escapes terminal escape sequences', async ({ cli, server }) => {
  await cli('open', server.PREFIX);
  await cli('eval', `console.log(String.fromCharCode(27) + ']0;PWNED' + String.fromCharCode(7) + String.fromCharCode(155) + '31mX' + String.fromCharCode(27) + '[0m')`);
  const { output } = await cli('--json', 'console');
  expect(output).toContain('[LOG] \\u001b]0;PWNED\\u0007\\u009b31mX\\u001b[0m @');
  expect(JSON.parse(output).result).toContain('[LOG] \x1b]0;PWNED\x07\x9b31mX\x1b[0m @');
});

test('console includes service worker messages', async ({ cli, server, mcpBrowser }) => {
  test.skip(!['chromium', 'chrome', 'msedge'].includes(mcpBrowser!), 'Service worker console messages are reported in Chromium only');

  const prefix = server.PREFIX + '/serviceworkers/logging';
  await cli('open', prefix + '/sw.html');
  await cli('eval', '() => fetchData()');
  const { output } = await cli('console');
  expect(output).toContain(`Total messages: 3 (Errors: 0, Warnings: 0)

[LOG] page loaded @ ${prefix}/sw.html:2
[LOG] service worker installed @ ${prefix}/sw.js:2
[LOG] service worker fetch data.json @ ${prefix}/sw.js:13`);
});

test('requests', async ({ cli, server }) => {
  await cli('open', server.PREFIX);
  await cli('eval', '() => fetch("/hello-world")');
  const { output } = await cli('requests');
  expect(output).not.toContain(`[GET] ${`${server.PREFIX}/`} => [200] OK`);
  expect(output).toMatch(new RegExp(String.raw`^\d+\. \[GET\] ${escapeRegExp(`${server.PREFIX}/hello-world`)} => \[200\] OK$`, 'm'));
  expect(output).toContain('Note: 1 static request not shown, run with --static option to see it.');
});

test('requests includes service worker requests', async ({ cli, server, mcpBrowser }) => {
  test.skip(!['chromium', 'chrome', 'msedge'].includes(mcpBrowser!), 'Service worker requests are reported in Chromium only');

  const prefix = server.PREFIX + '/serviceworkers/logging';
  await cli('open', prefix + '/sw.html');
  await cli('eval', '() => fetchData()');
  const { output } = await cli('requests');
  expect(output).toMatch(new RegExp([
    String.raw`^\d+\. \[GET\] ${escapeRegExp(`${prefix}/data.json`)} => \[200\] OK`,
    String.raw`\d+\. \[GET\] ${escapeRegExp(`${server.PREFIX}/simple.json`)} => \[200\] OK \(service worker\)$`,
  ].join('\n'), 'm'));
});

test('requests --static', async ({ cli, server }) => {
  await cli('open', server.PREFIX);
  const { output } = await cli('requests', '--static');
  expect(output).toMatch(new RegExp(String.raw`^\d+\. \[GET\] ${escapeRegExp(`${server.PREFIX}/`)} => \[200\] OK$`, 'm'));
  expect(output).not.toContain('not shown');
});

test('requests --filter', async ({ cli, server }) => {
  server.setContent('/', `<script>
    Promise.all([fetch('/api/users'), fetch('/api/orders'), fetch('/static/image.png')]);
  </script>`, 'text/html');
  await cli('open', server.PREFIX);

  const { output } = await cli('requests', '--filter=/api/', '--static');
  expect(output).toContain(`${server.PREFIX}/api/users`);
  expect(output).toContain(`${server.PREFIX}/api/orders`);
  expect(output).not.toContain(`${server.PREFIX}/static/image.png`);
});

test('requests --clear', async ({ cli, server }) => {
  await cli('open', server.PREFIX);
  await cli('eval', '() => fetch("/hello-world")');
  await cli('requests', '--clear');
  const { output } = await cli('requests');
  expect(output).not.toContain(`${server.PREFIX}/hello-world`);
});

test('requests --all', async ({ cli, server }) => {
  await cli('open', server.PREFIX);
  await cli('eval', '() => fetch("/hello-world")');
  await cli('goto', server.PREFIX);
  const { output: defaultOutput } = await cli('requests');
  expect(defaultOutput).not.toContain(`${server.PREFIX}/hello-world`);
  const { output } = await cli('requests', '--all');
  expect(output).toMatch(new RegExp(String.raw`^\d+\. \[GET\] ${escapeRegExp(`${server.PREFIX}/hello-world`)} => \[200\] OK$`, 'm'));
});

test('request shows full request and response details', async ({ cli, server }) => {
  server.setContent('/', `
    <button onclick="fetch('/api', { method: 'POST', headers: { 'X-Custom-Header': 'test-value' }, body: JSON.stringify({ key: 'value' }) })">Click me</button>
  `, 'text/html');
  server.setRoute('/api', (_req, res) => {
    res.setHeader('X-Custom-Response', 'response-value');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ name: 'John Doe' }));
  });
  await cli('open', server.PREFIX);
  await cli('click', 'e2');

  const { output: list } = await cli('requests');
  const match = list.match(/^(\d+)\. \[POST\] [^ ]+\/api =>/m);
  expect(match).not.toBeNull();

  const { output } = await cli('request', match![1]);
  expect(output).toContain(`#${match![1]} [POST] ${server.PREFIX}/api`);
  expect(output).toContain('General');
  expect(output).toContain('status:    [200] OK');
  expect(output).toContain('Request headers');
  expect(output).toContain('x-custom-header: test-value');
  expect(output).toContain('Response headers');
  expect(output).toContain('x-custom-response: response-value');
  expect(output).toContain(`Run \`request-body ${match![1]}\` to read the request body.`);
  expect(output).toContain(`Run \`response-body ${match![1]}\` to read the response body.`);
  expect(output).not.toContain('Request body');
  expect(output).not.toContain('Response body');
  expect(output).not.toContain('{"key":"value"}');
});

test('per-part commands extract individual parts', async ({ cli, server }) => {
  server.setContent('/', `
    <button onclick="fetch('/api', { method: 'POST', headers: { 'X-Custom-Header': 'test-value' }, body: JSON.stringify({ key: 'value' }) })">Click me</button>
  `, 'text/html');
  server.setRoute('/api', (_req, res) => {
    res.setHeader('X-Custom-Response', 'response-value');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ name: 'John Doe' }));
  });
  await cli('open', server.PREFIX);
  await cli('click', 'e2');

  const { output: list } = await cli('requests');
  const match = list.match(/^(\d+)\. \[POST\] [^ ]+\/api =>/m);
  expect(match).not.toBeNull();
  const num = match![1];

  expect((await cli('request-headers', num)).output).toContain('x-custom-header: test-value');
  expect((await cli('request-body', num)).output).toContain('{"key":"value"}');
  expect((await cli('response-headers', num)).output).toContain('x-custom-response: response-value');
  expect((await cli('response-body', num)).output).toContain('{"name":"John Doe"}');
});

test('request* and response* commands support --filename', async ({ cli, server }, testInfo) => {
  server.setContent('/', `
    <button onclick="fetch('/api', { method: 'POST', body: 'hello' })">Click me</button>
  `, 'text/html');
  server.setRoute('/api', (_req, res) => {
    res.setHeader('X-Custom-Response', 'response-value');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ name: 'John Doe' }));
  });
  await cli('open', server.PREFIX);
  await cli('click', 'e2');

  const { output: list } = await cli('requests');
  const match = list.match(/^(\d+)\. \[POST\] [^ ]+\/api =>/m);
  expect(match).not.toBeNull();
  const num = match![1];

  const read = (file: string) => fs.readFileSync(testInfo.outputPath(file), 'utf-8');

  expect((await cli('request', num, '--filename=req.log')).output).toContain('[Request](./req.log)');
  expect(read('req.log')).toContain(`[POST] ${server.PREFIX}/api`);

  expect((await cli('request-headers', num, '--filename=req-h.txt')).output).toContain('[Request headers](./req-h.txt)');
  expect(read('req-h.txt')).toContain('content-type: text/plain;charset=UTF-8');

  expect((await cli('request-body', num, '--filename=req-b.txt')).output).toContain('[Request body](./req-b.txt)');
  expect(read('req-b.txt')).toBe('hello');

  expect((await cli('response-headers', num, '--filename=res-h.txt')).output).toContain('[Response headers](./res-h.txt)');
  expect(read('res-h.txt')).toContain('x-custom-response: response-value');

  expect((await cli('response-body', num, '--filename=res-b.json')).output).toContain('[Response body](./res-b.json)');
  expect(read('res-b.json')).toBe('{"name":"John Doe"}');
});

test('response-body returns just the body', async ({ cli, server }) => {
  server.setContent('/', `
    <button onclick="fetch('/api')">Click me</button>
  `, 'text/html');
  server.setContent('/api', JSON.stringify({ name: 'John Doe' }), 'application/json');
  await cli('open', server.PREFIX);
  await cli('click', 'e2');

  const { output: list } = await cli('requests');
  const match = list.match(/^(\d+)\. \[GET\] [^ ]+\/api =>/m);
  expect(match).not.toBeNull();

  const { output } = await cli('response-body', match![1]);
  expect(output.trim()).toBe('{"name":"John Doe"}');
});

test('request with out-of-range index', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-cli/issues/515' } }, async ({ cli, server }) => {
  await cli('open', server.PREFIX);
  const { output } = await cli('request', '999');
  expect(output).toContain('Request #999 not found. Run requests to see available numbers.');
  const { output: invalid, exitCode } = await cli('request', '0');
  expect(invalid).toBe(`### Error\nInvalid arguments for command "request":\n'index' argument: Too small: expected number to be >=1`);
  expect(exitCode).toBe(1);
});

test('request prints websocket-frames hint for WebSocket connections', async ({ cli, server }) => {
  server.onceWebSocketConnection(ws => {
    ws.on('message', data => ws.send(`echo:${data.toString()}`));
  });
  server.setContent('/', `
    <script>
      window.__ready = new Promise(resolve => {
        const ws = new WebSocket(${JSON.stringify(`ws://localhost:${server.PORT}/ws`)});
        ws.onopen = () => ws.send('ping');
        ws.onmessage = () => resolve();
      });
    </script>
  `, 'text/html');

  await cli('open', server.PREFIX);
  await cli('eval', '() => window.__ready');

  const { output: list } = await cli('requests');
  const wsMatch = list.match(/^(\d+)\. \[WS\] ws:\/\/[^ ]+\/ws => \[OPEN\] \(1 sent, 1 received\)$/m);
  expect(wsMatch).not.toBeNull();

  const { output: wsDetail } = await cli('request', wsMatch![1]);
  expect(wsDetail).toContain(`Run \`websocket-frames ${wsMatch![1]}\` to read the WebSocket frames.`);
});

test('websocket-frames and websocket-frame print frames and save to filename', async ({ cli, server }, testInfo) => {
  const binary = Buffer.from([0x0a, 0x0b, 0x0c]);
  server.onceWebSocketConnection(ws => {
    ws.on('message', data => {
      ws.send(`echo:${data.toString()}`);
      ws.send(binary);
    });
  });
  server.setContent('/', `
    <script>
      window.__ready = new Promise(resolve => {
        let count = 0;
        const ws = new WebSocket(${JSON.stringify(`ws://localhost:${server.PORT}/ws`)});
        ws.onopen = () => ws.send('ping');
        ws.onmessage = () => {
          if (++count === 2)
            resolve();
        };
      });
    </script>
  `, 'text/html');

  await cli('open', server.PREFIX);
  await cli('eval', '() => window.__ready');

  const { output: list } = await cli('requests');
  const wsMatch = list.match(/^(\d+)\. \[WS\] ws:\/\/[^ ]+\/ws => \[OPEN\] \(1 sent, 2 received\)$/m);
  expect(wsMatch).not.toBeNull();

  const { output: framesOutput } = await cli('websocket-frames', wsMatch![1]);
  expect(framesOutput).toMatch(/^#1 \[\+\d+ms\] \[SENT\] 4B ping$/m);
  expect(framesOutput).toMatch(/^#2 \[\+\d+ms\] \[RECEIVED\] 9B echo:ping$/m);
  expect(framesOutput).toMatch(/^#3 \[\+\d+ms\] \[RECEIVED\] <binary 3 bytes>$/m);

  const { output: textFrameOutput } = await cli('websocket-frame', wsMatch![1], '2');
  expect(textFrameOutput.trim()).toBe('echo:ping');

  const { output: binaryBase64Output } = await cli('websocket-frame', wsMatch![1], '3');
  expect(binaryBase64Output.trim()).toBe(binary.toString('base64'));

  const { output: savedText } = await cli('websocket-frame', wsMatch![1], '2', '--filename=frame.txt');
  expect(savedText).toContain('[WebSocket frame](./frame.txt)');
  expect(fs.readFileSync(testInfo.outputPath('frame.txt'), 'utf-8')).toBe('echo:ping');

  const { output: savedBinary } = await cli('websocket-frame', wsMatch![1], '3', '--filename=frame.bin');
  expect(savedBinary).toContain('[WebSocket frame](./frame.bin)');
  expect(fs.readFileSync(testInfo.outputPath('frame.bin'))).toEqual(binary);

  const { output: savedList } = await cli('websocket-frames', wsMatch![1], '--filename=ws-frames.log');
  expect(savedList).toContain('[WebSocket frames](./ws-frames.log)');
  expect(fs.readFileSync(testInfo.outputPath('ws-frames.log'), 'utf-8')).toContain('[SENT] 4B ping');
});

test('websocket-frames and websocket-frame reject invalid indexes and arguments', async ({ cli, server }) => {
  server.setContent('/api/ping', 'ok', 'text/plain');
  server.setContent('/', `
    <script>
      window.__ready = fetch('/api/ping').then(() => undefined);
    </script>
  `, 'text/html');

  await cli('open', server.PREFIX);
  await cli('eval', '() => window.__ready');

  const { output: list } = await cli('requests');
  const httpMatch = list.match(/^(\d+)\. \[GET\] [^ ]+\/api\/ping =>/m);
  expect(httpMatch).not.toBeNull();

  const { output: errorOutput, exitCode: httpExit } = await cli('websocket-frames', httpMatch![1]);
  expect(errorOutput).toContain(`Request #${httpMatch![1]} is not a WebSocket connection.`);
  expect(httpExit).toBe(1);

  const { output: zeroIndex, exitCode: zeroExit } = await cli('websocket-frame', '0', '1');
  expect(zeroIndex).toContain('Invalid arguments for command "websocket-frame"');
  expect(zeroExit).toBe(1);
});

test('requests --clear keeps open WebSocket connections and resets frames and counts', async ({ cli, server }) => {
  server.onceWebSocketConnection(ws => {
    ws.on('message', data => ws.send(`echo:${data.toString()}`));
  });
  server.setContent('/api/data', 'ok', 'text/plain');
  server.setContent('/', `
    <script>
      window.__wsReady = new Promise(resolve => {
        const ws = new WebSocket(${JSON.stringify(`ws://localhost:${server.PORT}/ws?kind=open`)});
        window.__ws = ws;
        ws.onopen = () => ws.send('before-clear');
        ws.onmessage = () => resolve();
      });
    </script>
  `, 'text/html');

  await cli('open', server.PREFIX);
  await cli('eval', '() => window.__wsReady');
  await cli('eval', `async () => { await fetch('/api/data'); }`);

  server.onceWebSocketConnection(ws => ws.close());
  await cli('eval', `() => new Promise(resolve => {
    const ws = new WebSocket(${JSON.stringify(`ws://localhost:${server.PORT}/ws?kind=closed`)});
    ws.onclose = () => resolve();
  })`);

  await expect.poll(async () => {
    const { output } = await cli('requests', '--static');
    return output;
  }).toContain('kind=closed => [CLOSED]');

  await cli('requests', '--clear');

  const { output: clearedList } = await cli('requests', '--static');
  expect(clearedList).not.toContain('/api/data');
  expect(clearedList).not.toContain('kind=closed');
  const clearedWs = clearedList.match(/^(\d+)\. \[WS\] ws:\/\/[^ ]+\/ws\?kind=open => \[OPEN\]$/m);
  expect(clearedWs).not.toBeNull();

  const { output: clearedFrames } = await cli('websocket-frames', clearedWs![1]);
  expect(clearedFrames).toBe('No frames captured.');

  await cli('eval', `() => new Promise(resolve => {
    window.__ws.onmessage = () => resolve();
    window.__ws.send('after-clear');
  })`);

  const { output: afterList } = await cli('requests', '--static');
  expect(afterList).toMatch(/^\d+\. \[WS\] ws:\/\/[^ ]+\/ws\?kind=open => \[OPEN\] \(1 sent, 1 received\)$/m);
  const { output: afterFrames } = await cli('websocket-frames', clearedWs![1]);
  expect(afterFrames).not.toContain('before-clear');
  expect(afterFrames).toMatch(/^#1 \[\+\d+ms\] \[SENT\] 11B after-clear$/m);
  expect(afterFrames).toMatch(/^#2 \[\+\d+ms\] \[RECEIVED\] 16B echo:after-clear$/m);
});

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test('recording-start-stop', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-cli/issues/515' } }, async ({ cli, server }) => {
  server.setContent('/', `<title>Title</title><button>Submit</button>`, 'text/html');

  const { snapshot } = await cli('open', server.PREFIX);
  expect(snapshot).toContain(`- button "Submit" [ref=e2]`);

  const { output } = await cli('recording-start');
  expect(output).toContain('Recording started. Run recording-stop to retrieve the recorded actions.');

  await cli('click', 'e2');

  const { output: stopOutput } = await cli('recording-stop');
  expect(stopOutput).toContain(`Recording stopped. Recorded actions:

\`\`\`js
await page.getByRole('button', { name: 'Submit' }).click();
\`\`\``);

  expect((await cli('recording-stop')).output).toContain('No recording in progress, use recording-start to start one.');
});

test('tracing-start-stop', async ({ cli, server }, testInfo) => {
  await cli('open', server.HELLO_WORLD);
  const { output } = await cli('tracing-start');
  expect(output).toContain('Trace recording started');
  await cli('eval', '() => fetch("/hello-world")');

  const { output: tracingStopOutput } = await cli('tracing-stop');
  expect(tracingStopOutput).toContain('Trace recording stopped');
  const [, timestamp] = tracingStopOutput.match(/trace-(\d+)\.trace/);
  expect(tracingStopOutput).toContain(`- [Trace](.playwright-cli${path.sep}traces${path.sep}trace-${timestamp}.trace)`);
  expect(tracingStopOutput).toContain(`- [Network log](.playwright-cli${path.sep}traces${path.sep}trace-${timestamp}.network)`);
  expect(tracingStopOutput).toContain(`- [Resources](.playwright-cli${path.sep}traces${path.sep}resources)`);

  expect(fs.existsSync(testInfo.outputPath('.playwright-cli', 'traces', 'resources'))).toBeTruthy();
  expect(fs.existsSync(testInfo.outputPath('.playwright-cli', 'traces', `trace-${timestamp}.trace`))).toBeTruthy();
  expect(fs.existsSync(testInfo.outputPath('.playwright-cli', 'traces', `trace-${timestamp}.network`))).toBeTruthy();
});

test('video-start-stop', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright-cli/issues/540' } }, async ({ cli, server, mcpBrowser }, testInfo) => {
  await cli('open', server.HELLO_WORLD);
  const { output: videoStartOutput } = await cli('video-start', 'recordings/video.webm', '--size=400x300');
  expect(videoStartOutput).toContain('Video recording started.');
  const { output: tabNewOutput } = await cli('tab-new');
  expect(tabNewOutput).toContain('1: (current) [](about:blank)');
  await cli('goto', server.EMPTY_PAGE);
  await cli('tab-select', '0');
  const { output: tabCloseOutput } = await cli('tab-close');
  expect(tabCloseOutput).toContain(`0: (current) [](${server.EMPTY_PAGE})`);
  const { output: videoStopOutput } = await cli('video-stop');
  expect(videoStopOutput).toContain(`### Result\n- [Video](recordings${path.sep}video.webm)\n- [Video](recordings${path.sep}video-1.webm)`);

  await cli('close');
  const emptyBrowsersPath = testInfo.outputPath('empty-browsers');
  await fs.promises.mkdir(emptyBrowsersPath, { recursive: true });
  await cli('open', server.HELLO_WORLD, {
    env: {
      PLAYWRIGHT_BROWSERS_PATH: emptyBrowsersPath,
      PLAYWRIGHT_MCP_EXECUTABLE_PATH: registry.registry.findExecutable(mcpBrowser)!.executablePath(),
    },
  });
  const { output: missingFfmpegOutput } = await cli('video-start', 'video.webm');
  expect(missingFfmpegOutput).toContain('FFmpeg is not installed');
  expect(missingFfmpegOutput).toContain(`expected executable at ${emptyBrowsersPath}`);
  expect(missingFfmpegOutput).toContain('playwright-cli install-browser ffmpeg');
  expect(missingFfmpegOutput).not.toContain('npx playwright install ffmpeg');
});

test('video-start with fps', async ({ cli, server }, testInfo) => {
  await cli('open', server.HELLO_WORLD);
  const { output } = await cli('video-start', 'video.webm', '--fps=60');
  expect(output).toContain('Video recording started.');
  await cli('video-stop');
  const ffmpeg = registry.registry.findExecutable('ffmpeg')!.executablePath();
  const { stderr } = spawnSync(ffmpeg, ['-i', testInfo.outputPath('video.webm')]);
  expect(stderr.toString()).toContain(', 60 fps,');
});

test('video-start --cursor', async ({ boundBrowser, cli }) => {
  const page = await boundBrowser.newPage();
  await page.setContent(`<button>Submit</button>`);

  await cli('attach', 'default');
  await cli('snapshot');
  await cli('video-start', 'video.webm', '--cursor');
  await cli('click', 'e2');

  // The cursor travels to the action point, the action title stays out of the video.
  await expect(page.locator('x-pw-action-cursor')).toBeVisible();
  await expect(page.locator('x-pw-title')).toBeHidden();
  await cli('video-stop');
});

test('video-chapter', async ({ cli, server }) => {
  await cli('open', server.HELLO_WORLD);
  await cli('video-start', 'video.webm');
  const { output } = await cli('video-chapter', 'Introduction', '--description=Welcome to the demo', '--duration=100');
  expect(output).toContain(`Chapter 'Introduction' added.`);
  await cli('video-stop');
});

test('video-show-actions and video-hide-actions', async ({ cli, server }) => {
  await cli('open', server.HELLO_WORLD);
  const { output: showOutput } = await cli('video-show-actions', '--duration=200', '--position=bottom-right');
  expect(showOutput).toContain('Action annotations enabled.');
  const { output: hideOutput } = await cli('video-hide-actions');
  expect(hideOutput).toContain('Action annotations disabled.');
});

test('video-show-actions rejects invalid position', async ({ cli, server }) => {
  await cli('open', server.HELLO_WORLD);
  const { error, exitCode } = await cli('video-show-actions', '--position=middle');
  expect(exitCode).not.toBe(0);
  expect(error).toContain('position');
});

test('generate-locator', async ({ cli, server }) => {
  server.setContent('/', `<button>Submit</button>`, 'text/html');
  await cli('open', server.PREFIX);
  await cli('snapshot');

  const { output } = await cli('generate-locator', 'e2', '--raw');
  expect(output).toContain(`getByRole('button', { name: 'Submit' })`);
});

test('highlight', async ({ boundBrowser, cli }) => {
  const page = await boundBrowser.newPage();
  await page.setContent(`<button>Submit</button>`);

  await cli('attach', 'default');
  await cli('snapshot');

  const { output } = await cli('highlight', 'e2');
  expect(output).toContain(`Highlighted locator('aria-ref=e2')`);

  const highlight = page.locator('x-pw-highlight');
  const tooltip = page.locator('x-pw-tooltip-line');
  await expect(highlight).toBeVisible();
  await expect(tooltip).toHaveText(`locator('aria-ref=e2')`);
  expect(await highlight.boundingBox()).toEqual(await page.getByRole('button', { name: 'Submit' }).boundingBox());
});

test('highlight --hide', async ({ boundBrowser, cli }) => {
  const page = await boundBrowser.newPage();
  await page.setContent(`<button>Submit</button>`);

  await cli('attach', 'default');
  await cli('snapshot');

  await cli('highlight', 'e2');
  await expect(page.locator('x-pw-highlight')).toBeVisible();

  const { output } = await cli('highlight', 'e2', '--hide');
  expect(output).toContain(`Hid highlight for locator('aria-ref=e2')`);
  await expect(page.locator('x-pw-highlight')).toHaveCount(0);
});

test('highlight --hide all', async ({ boundBrowser, cli }) => {
  const page = await boundBrowser.newPage();
  await page.setContent(`<button>Submit</button><a href="#">Go</a>`);

  await cli('attach', 'default');
  await cli('snapshot');

  await cli('highlight', 'e2');
  await cli('highlight', 'e3');
  await expect(page.locator('x-pw-highlight')).toHaveCount(2);

  const { output } = await cli('highlight', '--hide');
  expect(output).toContain('Hid page highlight');
  await expect(page.locator('x-pw-highlight')).toHaveCount(0);
});

test('highlight --style', async ({ boundBrowser, cli }) => {
  const page = await boundBrowser.newPage();
  await page.setContent(`<button>Submit</button>`);

  await cli('attach', 'default');
  await cli('snapshot');

  await cli('highlight', 'e2', '--style=outline: 3px solid rgb(255, 0, 0); background-color: rgba(0, 255, 0, 0.25)');

  const highlight = page.locator('x-pw-highlight');
  await expect(highlight).toBeVisible();
  expect(await highlight.evaluate((el: HTMLElement) => ({
    outlineWidth: el.style.outlineWidth,
    outlineStyle: el.style.outlineStyle,
    outlineColor: el.style.outlineColor,
    backgroundColor: el.style.backgroundColor,
  }))).toEqual({
    outlineWidth: '3px',
    outlineStyle: 'solid',
    outlineColor: 'rgb(255, 0, 0)',
    backgroundColor: 'rgba(0, 255, 0, 0.25)',
  });
});
