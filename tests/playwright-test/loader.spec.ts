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

import { test, expect } from './playwright-test-fixtures';
import fs from 'fs';
import path from 'path';
import url from 'url';

test('should return the location of a syntax error', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'error.spec.js': `
      const x = {
        foo: 'bar';
      };
    `
  });
  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(0);
  expect(result.failed).toBe(0);
  expect(result.output).toContain('error.spec.js');
  expect(result.output).toContain(`> 3 |         foo: 'bar';\n    |                   ^`);
});

test('should return the location of a syntax error with deep stack', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'error.ts': `
      const x = {
        foo: 'bar';
      };
    `,
    'qux.ts': `
      import { error } from './error';
      export function qux() { error() }
    `,
    'baz.ts': `
      import { qux } from './qux';
      export function baz() { qux() }
    `,
    'bar.ts': `
      import { baz } from './baz';
      export function bar() { baz() }
    `,
    'foo.ts': `
      import { bar } from './bar';
      export function foo() { bar() }
    `,
    'test.spec.ts': `
      import { foo } from './foo';
      foo();
    `,
  });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain('at error.ts:3');
  expect(result.output).toContain('qux.ts:2:7');
  expect(result.output).toContain('baz.ts:2:7');
  expect(result.output).toContain('bar.ts:2:7');
  expect(result.output).toContain('foo.ts:2:7');
  expect(result.output).toContain('test.spec.ts:2:7');
});

test('should print an improper error', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'error.spec.js': `
      throw 123;
    `
  });
  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(0);
  expect(result.failed).toBe(0);
  expect(result.output).toContain('123');
});

test('should spread AggregateError sub-errors', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'error.spec.js': `
      throw new AggregateError([
        new AggregateError([new Error('a'), new Error('b')], 'inner'),
        new Error('c'),
      ], 'outer');
    `
  });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain('Error: a');
  expect(result.output).toContain('Error: b');
  expect(result.output).toContain('Error: c');
});

test('should print a null error', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'error.spec.js': `
      throw null;
    `
  });
  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(0);
  expect(result.failed).toBe(0);
  expect(result.output).toContain('null');
});

test('should return the location of a syntax error in typescript', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'error.spec.ts': `
      const x = {
        foo: 'bar';
      };
    `
  }, {}, {
    FORCE_COLOR: '0'
  });
  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(0);
  expect(result.failed).toBe(0);
  expect(result.output).toContain('error.spec.ts');
  expect(result.output).toContain(`'bar';`);
});

test('should allow export default form the config file', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { timeout: 1000 };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('fails', async ({}, testInfo) => {
        await new Promise(f => setTimeout(f, 2000));
      });
    `
  });

  expect(result.exitCode).toBe(1);
  expect(result.failed).toBe(1);
  expect(result.output).toContain('Test timeout of 1000ms exceeded.');
});

test('should validate configuration object', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default { timeout: '1000' };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('works', () => {});
    `
  });

  expect(result.exitCode).toBe(1);
  expect(result.failed).toBe(0);
  expect(result.output).toContain('playwright.config.ts: config.timeout must be a non-negative number');
});

test('should match tests well', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('works', () => {});
    `,
    'hello.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('works', () => {});
    `,
    'strange.....spec.ts': `
      import { test, expect } from '@playwright/test';
      test('works', () => {});
    `,
    'badspec.ts': `
      import { test, expect } from '@playwright/test';
      test('bad', () => { throw new Error('badspec.ts')});
    `,
    'specspec.ts': `
      import { test, expect } from '@playwright/test';
      test('bad', () => { throw new Error('specspec.ts')});
    `,
    'a.testtest.ts': `
      import { test, expect } from '@playwright/test';
      test('bad', () => { throw new Error('a.testtest.ts')});
    `,
    'b.testspec.ts': `
      import { test, expect } from '@playwright/test';
      test('bad', () => { throw new Error('b.testspec.ts')});
    `
  });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(3);
});

test('should load an mjs file', async ({ runInlineTest }) => {
  const { exitCode, passed } = await runInlineTest({
    'a.spec.mjs': `
        import { test, expect } from '@playwright/test';
        test('succeeds', () => {
          expect(1 + 1).toBe(2);
        });
      `
  });
  expect(passed).toBe(1);
  expect(exitCode).toBe(0);
});

test('should allow using import', async ({ runInlineTest }) => {
  const { exitCode } = await runInlineTest({
    'a.spec.js': `
        import fs from 'fs';
        import { test, expect } from '@playwright/test';
        test('succeeds', () => {
          expect(1 + 1).toBe(2);
        });
      `
  });
  expect(exitCode).toBe(0);
});

test('should load esm when package.json has type module', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.js': `
      import * as fs from 'fs';
      export default { projects: [{name: 'foo'}] };
    `,
    'package.json': JSON.stringify({ type: 'module' }),
    'a.esm.test.js': `
      import { test, expect } from '@playwright/test';
      test('check project name', ({}, testInfo) => {
        expect(testInfo.project.name).toBe('foo');
      });
    `
  });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
});

test('should load mjs config file', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.mjs': `
      import * as fs from 'fs';
      export default { projects: [{name: 'foo'}] };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('check project name', ({}, testInfo) => {
        expect(testInfo.project.name).toBe('foo');
      });
    `
  });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
});

test('should load mts config file', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.mts': `
      import * as fs from 'fs';
      export default { projects: [{name: 'foo'}] };
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('check project name', ({}, testInfo) => {
        expect(testInfo.project.name).toBe('foo');
      });
    `
  });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
});

test('should load ts from esm when package.json has type module', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.js': `
      import * as fs from 'fs';
      export default { projects: [{name: 'foo'}] };
    `,
    'package.json': JSON.stringify({ type: 'module' }),
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      import { bar } from './bar.js';
      test('check project name', ({}, testInfo) => {
        expect(testInfo.project.name).toBe('foo');
      });
    `,
    'bar.ts': `
      import { foo } from './foo.js';
      export const bar = foo;
    `,
    'foo.ts': `
      export const foo: string = 'foo';
    `
  });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.output).not.toContain(`is an experimental feature`);
});

test('should filter stack trace for simple expect', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'expect-test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('should work', () => {
        test.expect(1+1).toEqual(3);
      });
    `
  });
  expect(result.exitCode).toBe(1);
  expect(result.output).not.toContain(path.sep + `playwright-test`);
  expect(result.output).not.toContain(path.sep + `playwright-core`);
  expect(result.output).not.toContain('internal');
});

test('should filter stack trace for web-first assertions', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'expect-test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('should work', async ({page}) => {
        await expect(page.locator('x-foo'), 'x-foo must be visible').toBeVisible({timeout: 1});
      });
    `
  });
  expect(result.exitCode).toBe(1);
  expect(result.output).not.toContain(path.sep + `playwright-test`);
  expect(result.output).not.toContain(path.sep + `playwright-core`);
  expect(result.output).not.toContain('internal');
});

test('should filter out event emitter from stack traces', async ({ runInlineTest }, testInfo) => {
  const result = await runInlineTest({
    'expect-test.spec.ts': `
      import { test, expect } from '@playwright/test';
      const EventEmitter = require('events');
      test('should work', async ({}) => {
        const emitter = new EventEmitter();
        emitter.on('event', function handle() { expect(1).toBe(2); });
        emitter.emit('event');
      });
    `
  });
  expect(result.exitCode).toBe(1);
  const outputWithoutGoodStackFrames = result.output.split('\n').filter(line => !line.includes(testInfo.outputPath())).join('\n');
  expect(outputWithoutGoodStackFrames).not.toContain('EventEmitter.emit');
});

test('should filter out syntax error stack traces', async ({ runInlineTest }, testInfo) => {
  const result = await runInlineTest({
    'expect-test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('should work', ({}) => {
        // syntax error: cannot have await in non-async function
        await Promise.resolve();
      });
    `
  });
  expect(result.exitCode).toBe(1);
  expect(result.output).not.toContain('babel');
  expect(result.output).not.toContain('    at ');
});

test('should filter stack trace for raw errors', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'expect-test.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('should work', async ({}) => {
        throw new Error('foobar!');
      });
    `
  });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain('foobar!');
  expect(result.output).not.toContain(path.sep + `playwright-test`);
  expect(result.output).not.toContain(path.sep + `playwright-core`);
  expect(result.output).not.toContain('internal');
});

test('should not filter out POM', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'helper.ts': `
      export function foo() {
        throw new Error('foo');
      }
    `,
    'expect-test.spec.ts': `
      import { test, expect } from '@playwright/test';
      const { foo } = require('./helper');
      test('should work', ({}) => {
        foo();
      });
    `
  });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain('foo');
  expect(result.output).toContain('helper.ts');
  expect(result.output).toContain('expect-test.spec.ts');
  expect(result.output).not.toContain(path.sep + `playwright-test`);
  expect(result.output).not.toContain(path.sep + `playwright-core`);
  expect(result.output).not.toContain('internal');
});

test('should work with cross-imports - 1', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'test1.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('test 1', async ({}) => {
        await new Promise(x => setTimeout(x, 500));
        console.log('running TEST-1');
      });
    `,
    'test2.spec.ts': `
      import * as _ from './test1.spec';
      import { test, expect } from '@playwright/test';
      test('test 2', async ({}) => {
        await new Promise(x => setTimeout(x, 500));
        console.log('running TEST-2');
      });
    `
  }, { workers: 2 });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(2);
  expect(result.failed).toBe(0);
  expect(result.output).toContain('TEST-1');
  expect(result.output).toContain('TEST-2');
});

test('should work with cross-imports - 2', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'test1.spec.ts': `
      import { test, expect } from '@playwright/test';
      import * as _ from './test2.spec';
      test('test 1', async ({}) => {
        await new Promise(x => setTimeout(x, 500));
        console.log('running TEST-1');
      });
    `,
    'test2.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('test 2', async ({}) => {
        await new Promise(x => setTimeout(x, 500));
        console.log('running TEST-2');
      });
    `
  }, { workers: 2, reporter: 'list' });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(2);
  expect(result.failed).toBe(0);
  expect(result.output).toContain('TEST-1');
  expect(result.output).toContain('TEST-2');
});

test('should load web server w/o esm loader in esm module', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': `
      export default {
        webServer: {
          command: 'node ws.js',
          port: 9876,
          timeout: 5000,
        },
        projects: [{name: 'foo'}]
      }`,
    'package.json': `{ "type": "module" }`,
    'ws.js': `
      console.log('NODE_OPTIONS ' + process.env.NODE_OPTIONS);
      setTimeout(() => {}, 100000);
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      test('passes', () => {});
    `
  }, {}, { DEBUG: 'pw:webserver' });

  expect(result.exitCode).toBe(1);
  expect(result.passed).toBe(0);
  expect(result.output).toContain('NODE_OPTIONS undefined');
});

const jsxRuntimeFiles = (...names: string[]) => Object.assign({ 'package.json': JSON.stringify({ name: 'test-project' }) }, ...names.map(name => ({
  [`node_modules/${name}/package.json`]: JSON.stringify({
    name,
    exports: {
      './jsx-runtime': './jsx-runtime.js',
      './jsx-dev-runtime': './jsx-dev-runtime.js',
    },
  }),
  [`node_modules/${name}/jsx-runtime.js`]: `
    exports.jsx = (type, props) => ({ runtime: '${name}', type, props });
    exports.jsxs = exports.jsx;
    exports.Fragment = '${name}-fragment';
  `,
  [`node_modules/${name}/jsx-dev-runtime.js`]: `
    exports.jsxDEV = (type, props, key, isStatic, source) => ({ runtime: '${name}-dev', type, props, fileName: source.fileName });
    exports.Fragment = '${name}-fragment';
  `,
})));

test('should load a jsx/tsx files', async ({ runInlineTest }) => {
  const { exitCode, passed } = await runInlineTest({
    ...jsxRuntimeFiles('react'),
    'a.spec.tsx': `
      import { test, expect } from '@playwright/test';
      const component = () => <div></div>;
      test('succeeds', () => {
        expect(1 + 1).toBe(2);
      });
    `,
    'b.spec.jsx': `
      import { test, expect } from '@playwright/test';
      const component = () => <div></div>;
      test('succeeds', () => {
        expect(1 + 1).toBe(2);
      });
    `
  });
  expect(passed).toBe(2);
  expect(exitCode).toBe(0);
});

test('should load a jsx/tsx files in ESM mode', async ({ runInlineTest }) => {
  const { exitCode, passed } = await runInlineTest({
    ...jsxRuntimeFiles('react'),
    'package.json': JSON.stringify({
      type: 'module'
    }),
    'playwright.config.ts': `
      import { defineConfig } from '@playwright/test';
      export default defineConfig({ projects: [{name: 'foo'}] });
    `,
    'a.spec.tsx': `
      import { test, expect } from '@playwright/test';
      const component = () => <div></div>;
      test('succeeds', () => {
        expect(1 + 1).toBe(2);
      });
    `,
    'b.spec.jsx': `
      import { test, expect } from '@playwright/test';
      const component = () => <div></div>;
      test('succeeds', () => {
        expect(1 + 1).toBe(2);
      });
    `
  });
  expect(passed).toBe(2);
  expect(exitCode).toBe(0);
});

test('should use react/jsx-runtime when tsconfig does not configure jsx', async ({ runInlineTest }) => {
  const { exitCode, passed } = await runInlineTest({
    ...jsxRuntimeFiles('react'),
    'a.spec.tsx': `
      import { test, expect } from '@playwright/test';
      test('succeeds', () => {
        expect(<div>Hello <span>world</span><>!</></div>).toEqual({
          runtime: 'react',
          type: 'div',
          props: {
            children: [
              'Hello ',
              { runtime: 'react', type: 'span', props: { children: 'world' } },
              { runtime: 'react', type: 'react-fragment', props: { children: '!' } },
            ]
          },
        });
      });
    `,
  });
  expect(passed).toBe(1);
  expect(exitCode).toBe(0);
});

test('should respect jsxImportSource from tsconfig', async ({ runInlineTest }) => {
  const { exitCode, passed } = await runInlineTest({
    ...jsxRuntimeFiles('my-jsx'),
    'tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'react-jsx', jsxImportSource: 'my-jsx' } }),
    'a.spec.tsx': `
      import { test, expect } from '@playwright/test';
      test('succeeds', () => {
        expect(<div><>!</></div>).toEqual({
          runtime: 'my-jsx',
          type: 'div',
          props: { children: { runtime: 'my-jsx', type: 'my-jsx-fragment', props: { children: '!' } } },
        });
      });
    `,
    'b.spec.jsx': `
      import { test, expect } from '@playwright/test';
      test('succeeds', () => {
        expect(<span />).toEqual({ runtime: 'my-jsx', type: 'span', props: {} });
      });
    `,
  });
  expect(passed).toBe(2);
  expect(exitCode).toBe(0);
});

test('should respect jsxImportSource from tsconfig in ESM mode', async ({ runInlineTest }) => {
  const { exitCode, passed } = await runInlineTest({
    ...jsxRuntimeFiles('my-jsx'),
    'package.json': JSON.stringify({ type: 'module' }),
    'playwright.config.ts': `export default {};`,
    'tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'react-jsx', jsxImportSource: 'my-jsx' } }),
    'a.spec.tsx': `
      import { test, expect } from '@playwright/test';
      test('succeeds', () => {
        expect(<div />).toEqual({ runtime: 'my-jsx', type: 'div', props: {} });
      });
    `,
  });
  expect(passed).toBe(1);
  expect(exitCode).toBe(0);
});

test('should respect classic jsx factory from tsconfig', async ({ runInlineTest }) => {
  const { exitCode, passed } = await runInlineTest({
    'tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'Frag' } }),
    'a.spec.tsx': `
      import { test, expect } from '@playwright/test';
      const h = (type, props, ...children) => ({ factory: 'h', type, props, children });
      const Frag = 'frag';
      test('succeeds', () => {
        expect(<div id="a">Hello <>world</></div>).toEqual({
          factory: 'h',
          type: 'div',
          props: { id: 'a' },
          children: ['Hello ', { factory: 'h', type: 'frag', props: null, children: ['world'] }],
        });
      });
    `,
  });
  expect(passed).toBe(1);
  expect(exitCode).toBe(0);
});

test('should respect react-jsxdev from tsconfig', async ({ runInlineTest }) => {
  const { exitCode, passed } = await runInlineTest({
    ...jsxRuntimeFiles('my-jsx'),
    'tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'react-jsxdev', jsxImportSource: 'my-jsx' } }),
    'a.spec.tsx': `
      import { test, expect } from '@playwright/test';
      test('succeeds', () => {
        expect(<div />).toEqual({ runtime: 'my-jsx-dev', type: 'div', props: {}, fileName: expect.stringContaining('a.spec.tsx') });
      });
    `,
  });
  expect(passed).toBe(1);
  expect(exitCode).toBe(0);
});

test('should respect jsx options from tsconfig references and extends', async ({ runInlineTest }) => {
  const { exitCode, passed } = await runInlineTest({
    ...jsxRuntimeFiles('my-jsx'),
    'tsconfig.json': JSON.stringify({ files: [], references: [{ path: './tsconfig.node.json' }, { path: './tsconfig.app.json' }] }),
    'tsconfig.node.json': JSON.stringify({ compilerOptions: { strict: true } }),
    'tsconfig.app.json': JSON.stringify({ extends: './tsconfig.base.json', compilerOptions: { jsxImportSource: 'my-jsx' } }),
    'tsconfig.base.json': JSON.stringify({ compilerOptions: { jsx: 'react-jsx', jsxImportSource: 'other-jsx' } }),
    'a.spec.tsx': `
      import { test, expect } from '@playwright/test';
      test('succeeds', () => {
        expect(<div />).toEqual({ runtime: 'my-jsx', type: 'div', props: {} });
      });
    `,
  });
  expect(passed).toBe(1);
  expect(exitCode).toBe(0);
});

test('should recompile when tsconfig jsx options change', async ({ runInlineTest }) => {
  const files = {
    ...jsxRuntimeFiles('jsx-a', 'jsx-b'),
    'a.spec.tsx': `
      import { test, expect } from '@playwright/test';
      test('succeeds', () => {
        console.log('%%' + (<div />).runtime);
      });
    `,
  };
  const result1 = await runInlineTest({
    ...files,
    'tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'react-jsx', jsxImportSource: 'jsx-a' } }),
  });
  expect(result1.exitCode).toBe(0);
  expect(result1.outputLines).toEqual(['jsx-a']);

  const result2 = await runInlineTest({
    ...files,
    'tsconfig.json': JSON.stringify({ compilerOptions: { jsx: 'react-jsx', jsxImportSource: 'jsx-b' } }),
  });
  expect(result2.exitCode).toBe(0);
  expect(result2.outputLines).toEqual(['jsx-b']);
});

test('should load a jsx/tsx files with fragments', async ({ runInlineTest }) => {
  const { exitCode, passed } = await runInlineTest({
    ...jsxRuntimeFiles('react'),
    'helper.tsx': `
      export const component = () => <><div></div></>;
      export function add(a: number, b: number) {
        return a + b;
      }
    `,
    'helper2.jsx': `
      const component = () => <><div></div></>;
      function add(a, b) {
        return a + b;
      }
      module.exports = { add, component }
    `,
    'a.spec.ts': `
      import { add } from './helper';
      import { test, expect } from '@playwright/test';
      test('succeeds', () => {
        expect(add(1, 1)).toBe(2);
      });
    `,
    'b.spec.js': `
      const { add } = require('./helper2');
      import { test, expect } from '@playwright/test';
      test('succeeds', () => {
        expect(add(1, 1)).toBe(2);
      });
    `
  });
  expect(passed).toBe(2);
  expect(exitCode).toBe(0);
});

test('should remove type imports from ts', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { Point } from 'helper';
      const p: Point = {};

      import { test, expect } from '@playwright/test';
      test('pass', ({}) => {});
    `,
    'node_modules/helper/index.d.ts': `
      export type Point = {};
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should resolve directory import to index.js file in non-ESM mode', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { gimmeAOne } from './playwright-utils';
      test('pass', ({}) => {
        expect(gimmeAOne()).toBe(1);
      });
    `,
    'playwright-utils/index.js': `
      export function gimmeAOne() {
        return 1;
      }
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should resolve directory import to index.ts file in non-ESM mode', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { gimmeAOne } from './playwright-utils';
      test('pass', ({}) => {
        expect(gimmeAOne()).toBe(1);
      });
    `,
    'playwright-utils/index.ts': `
      export function gimmeAOne() {
        return 1;
      }
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should resolve directory import to index.tsx file in non-ESM mode', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { gimmeAOne } from './playwright-utils';
      test('pass', ({}) => {
        expect(gimmeAOne()).toBe(1);
      });
    `,
    'playwright-utils/index.tsx': `
      export function gimmeAOne() {
        return 1;
      }
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should resolve directory import to index.mjs file in non-ESM mode', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { gimmeAOne } from './playwright-utils';
      test('pass', ({}) => {
        expect(gimmeAOne()).toBe(1);
      });
    `,
    'playwright-utils/index.mjs': `
      export function gimmeAOne() {
        return 1;
      }
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should resolve directory import to index.jsx file in non-ESM mode', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { gimmeAOne } from './playwright-utils';
      test('pass', ({}) => {
        expect(gimmeAOne()).toBe(1);
      });
    `,
    'playwright-utils/index.jsx': `
      export function gimmeAOne() {
        return 1;
      }
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should resolve file import before directory import in non-ESM mode', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { gimmeAOne } from './playwright-utils';
      test('pass', ({}) => {
        expect(gimmeAOne()).toBe(1);
      });
    `,
    'playwright-utils.jsx': `
      export function gimmeAOne() {
        return 1;
      }
    `,
    'playwright-utils/index.jsx': `
      export function gimmeAOne() {
        // intentionally return the wrong thing because this file shouldn't be resolved.
        return 2;
      }
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should resolve .js import to .ts file in non-ESM mode', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { gimmeAOne } from './playwright-utils.js';
      test('pass', ({}) => {
        expect(gimmeAOne()).toBe(1);
      });
    `,
    'playwright-utils.ts': `
      export function gimmeAOne() {
        return 1;
      }
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should resolve .js import to .tsx file in non-ESM mode', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { gimmeAOne } from './playwright-utils.js';
      test('pass', ({}) => {
        expect(gimmeAOne()).toBe(1);
      });
    `,
    'playwright-utils.tsx': `
      export function gimmeAOne() {
        return 1;
      }
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should import export assignment from ts', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import number from './utils.js';
      test('pass', () => {
        expect(number).toBe(1);
      });
    `,
    'utils.ts': `
      export = 1;
    `
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should resolve no-extension import to .ts file in non-ESM mode', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { gimmeAOne } from './playwright-utils';
      test('pass', ({}) => {
        expect(gimmeAOne()).toBe(1);
      });
    `,
    'playwright-utils.ts': `
      export function gimmeAOne() {
        return 1;
      }
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should resolve no-extension import to .tsx file in non-ESM mode', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { gimmeAOne } from './playwright-utils';
      test('pass', ({}) => {
        expect(gimmeAOne()).toBe(1);
      });
    `,
    'playwright-utils.tsx': `
      export function gimmeAOne() {
        return 1;
      }
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should resolve no-extension import to .jsx file in non-ESM mode', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { gimmeAOne } from './playwright-utils';
      test('pass', ({}) => {
        expect(gimmeAOne()).toBe(1);
      });
    `,
    'playwright-utils.jsx': `
      export function gimmeAOne() {
        return 1;
      }
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should not resolve .mjs import to .ts file in non-ESM mode', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { gimmeAOne } from './playwright-utils.mjs';
      test('pass', ({}) => {
        expect(gimmeAOne()).toBe(1);
      });
    `,
    'playwright-utils.ts': `
      export function gimmeAOne() {
        return 1;
      }
    `,
  });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain(`Cannot find module './playwright-utils.mjs'`);
});

test('should resolve absolute .js import to .ts file', async ({ runInlineTest }) => {
  const filePath = test.info().outputPath('playwright-utils.js');
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { gimmeAOne } from ${JSON.stringify(filePath)};
      test('pass', ({}) => {
        expect(gimmeAOne()).toBe(1);
      });
    `,
    'playwright-utils.ts': `
      export function gimmeAOne() {
        return 1;
      }
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should resolve no-extension import of module into .ts file', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'node_modules/playwright-utils/index.js': `
      exports.foo = 42;
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { gimmeAOne } from './playwright-utils';
      test('pass', ({}) => {
        expect(gimmeAOne()).toBe(1);
      });
    `,
    'playwright-utils.ts': `
      import { foo } from 'playwright-utils';
      export function gimmeAOne() {
        return foo - 41;
      }
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should resolve extensionless .ts subpath import across a workspace symlink in ESM', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/41371' },
}, async ({ runInlineTest }, testInfo) => {
  const baseDir = testInfo.outputPath();
  const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
  const link = async (target: string, linkPath: string) => {
    await fs.promises.mkdir(path.dirname(linkPath), { recursive: true });
    await fs.promises.symlink(path.join(baseDir, target), linkPath, symlinkType);
  };
  // It is important to symlink so that our belongsToNodeModules() check does not trigger.
  await link('packages/shared', path.join(baseDir, 'packages/core/node_modules/@repro/shared'));
  await link('packages/core', path.join(baseDir, 'apps/e2e/node_modules/@repro/core'));

  const result = await runInlineTest({
    // Root package.json is required for workspace:* dependencies to work.
    'package.json': JSON.stringify({ name: 'repro-root', private: true }),
    'packages/shared/package.json': JSON.stringify({ name: '@repro/shared', private: true, type: 'module' }),
    'packages/shared/lib/text.utils.ts': `
      export function greet(name: string) {
        return 'Hello, ' + name;
      }
    `,
    'packages/core/package.json': JSON.stringify({ name: '@repro/core', private: true, type: 'module', dependencies: { '@repro/shared': 'workspace:*' } }),
    'packages/core/lib/conversations.ts': `
      export { greet } from '@repro/shared/lib/text.utils';
    `,
    'apps/e2e/tests/basic.spec.ts': `
      import { test, expect } from '@playwright/test';
      import { greet } from '@repro/core/lib/conversations';
      test('greet returns expected string', () => {
        expect(greet('world')).toBe('Hello, world');
      });
    `,
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should support node imports', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'playwright.config.ts': 'export default {}',
    'package.json': JSON.stringify({
      type: 'module'
    }),
    'test.json': 'test data',
    'utils.mjs': `
      import fs from "node:fs/promises";

      export async function utilityModuleThatImportsNodeModule() {
        return await fs.readFile('test.json', 'utf8');
      }
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { utilityModuleThatImportsNodeModule } from './utils.mjs';

      test('pass', async () => {
        expect(await utilityModuleThatImportsNodeModule()).toBe('test data');
      });
    `
  });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should complain when one test file imports another', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.test.ts': `
      import { test, expect } from '@playwright/test';
      import { foo } from './b.test';

      test('pass1', async () => {
        expect(foo).toBe('foo');
      });
    `,
    'b.test.ts': `
      import { test, expect } from '@playwright/test';
      export const foo = 'foo';

      test('pass2', async () => {
      });
    `,
  });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain(`test file "a.test.ts" should not import test file "b.test.ts"`);
});

test('should support dynamic imports and requires of js, ts from js, ts and cjs', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'helper.ts': `
      export const foo: string = 'foo';
    `,
    'helper2.ts': `
      export const bar = 'bar';
    `,
    'helper3.js': `
      module.exports.baz = 'baz';
    `,
    'helper4.ts': `
      export const foo: string = 'foo';
    `,
    'passthrough.cjs': `
      module.exports.load = () => import('./helper2');
    `,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';

      test('pass', async () => {
        const { foo } = await import('./helper');
        expect(foo).toBe('foo');

        const { baz } = await import('./helper3');
        expect(baz).toBe('baz');
      });
    `,
    'b.test.ts': `
      import { test, expect } from '@playwright/test';
      import { load } from './passthrough.cjs';

      test('pass', async () => {
        const { foo } = await import('./helper');
        expect(foo).toBe('foo');

        const { bar } = await load();
        expect(bar).toBe('bar');
      });
    `,
    'c.test.js': `
      import { test, expect } from '@playwright/test';

      test('pass', async () => {
        const { foo } = await import('./helper');
        expect(foo).toBe('foo');
      });
    `,
    'd.test.js': `
      import { test, expect } from '@playwright/test';

      test('pass', async () => {
        const { foo } = require('./helper4');
        expect(foo).toBe('foo');
      });
    `,
  }, { workers: 1 });
  expect(result.passed).toBe(4);
  expect(result.exitCode).toBe(0);
});

test('should support dynamic imports of esm-only packages', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'node_modules/foo-pkg/package.json': `
      {
        "name": "foo-pkg",
        "type": "module",
        "exports": { "default": "./index.js" }
      }
    `,
    'node_modules/foo-pkg/index.js': `
      export const foo = 'bar';
    `,
    'package.json': `{ "name": "test-project" }`,
    'a.test.ts': `
      import { test, expect } from '@playwright/test';

      test('pass', async () => {
        const { foo } = await import('foo-pkg');
        expect(foo).toBe('bar');
      });
    `,
  }, { workers: 1 });
  expect(result.passed).toBe(1);
  expect(result.exitCode).toBe(0);
});

test('should allow test.extend.ts and test.ts files', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'test.extend.ts': `
      export { test, expect } from '@playwright/test';
    `,
    'test.ts': `
      export const helper = 42;
    `,
    'a.test.ts': `
      import { test, expect } from './test.extend';
      import { helper } from './test';
      test('pass1', async () => {
        expect(helper).toBe(42);
      });
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
});

test('should load css imports as empty modules', async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'index.css': `
      body { color: red; }
    `,
    'a.test.ts': `
      import './index.css';
      import foo from './index.css';
      import { bar } from './index.css';

      import { test, expect } from '@playwright/test';
      test('pass', async () => {});
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
});

test('should load css imports as empty modules in esm', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/43295' },
}, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'package.json': `{ "type": "module" }`,
    'index.css': `
      body { color: red; }
    `,
    // Extensions Playwright does not transform are left to the loaders registered in the config.
    'playwright.config.ts': `
      import { register } from 'node:module';
      register('./txt-loader.mjs', import.meta.url);
      export default {};
    `,
    'txt-loader.mjs': `
      export async function load(url, context, nextLoad) {
        if (!url.endsWith('.txt'))
          return nextLoad(url, context);
        return { format: 'module', source: 'export default "hello"', shortCircuit: true };
      }
    `,
    'hello.txt': `hello`,
    'a.test.ts': `
      import './index.css';
      import styles from './index.css';
      import text from './hello.txt';

      import { test, expect } from '@playwright/test';
      test('pass', async () => {
        expect(styles).toEqual({});
        expect(text).toBe('hello');
      });
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
});

test('should dynamically import re-exported cjs namespace', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/35812' },
}, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'node_modules/helper/package.json': `
      {
        "type": "module",
        "main": "./index.cjs",
        "exports": {
          ".": {
            "import": "./index.js",
            "require": "./index.cjs",
            "default": "./index.js"
          }
        }
      }
    `,
    'node_modules/helper/index.js': `
      import * as mod from './index.cjs'
      const { $ } = mod;
      export { $ };
    `,
    'node_modules/helper/modules.cjs': `
      "use strict";

      function __toCommonJS(props) {
        const result = {};
        Object.defineProperty(result, '__esModule', { value: true });
        for (const prop of Object.getOwnPropertyNames(props))
          Object.defineProperty(result, prop, { enumerable: true, get: props[prop] });
        return result;
      }

      function __reExport(to, from) {
        for (const prop of Object.getOwnPropertyNames(from)) {
          if (prop !== 'default' && !to.hasOwnProperty(prop))
            Object.defineProperty(to, prop, { get: () => from[prop], enumerable: true });
        }
      }

      module.exports = { __toCommonJS, __reExport };
    `,
    'node_modules/helper/index.cjs': `
      "use strict";
      const { __toCommonJS, __reExport } = require('./modules.cjs');

      module.exports = __toCommonJS({});
      __reExport(module.exports, require('./inner.cjs'));

      // Annotate the CommonJS export names for ESM import in node:
      0 && (module.exports = { ...require('./inner.cjs') });
    `,
    'node_modules/helper/inner.cjs': `
      "use strict";
      const { __toCommonJS, __reExport } = require('./modules.cjs');

      const $ = '$ value';
      module.exports = __toCommonJS({ $: () => $ });

      // Annotate the CommonJS export names for ESM import in node:
      0 && (module.exports = { $ });
    `,
    'package.json': `
      { "type": "commonjs" }
    `,
    'a.test.js': `
      const { test, expect } = require('@playwright/test');
      test('pass', async () => {
        const $ = (await import('helper')).$;
        expect($).toBe('$ value');
      });
    `,
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
});

test('should compose with a custom ESM loader before playwright', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/39172' },
}, async ({ runInlineTest }, testInfo) => {
  const result = await runInlineTest({
    'package.json': JSON.stringify({ type: 'module' }),
    'custom-loader.mjs': `
      export async function resolve(specifier, context, nextResolve) {
        console.log('%% resolve ' + specifier);
        return nextResolve(specifier, context);
      }

      export async function load(url, context, nextLoad) {
        const result = await nextLoad(url, context);
        console.log('%% load ' + url + ' source=' + result.source);
        return result;
      }
    `,
    'playwright.config.ts': `
      import { register } from 'node:module';
      register('./custom-loader.mjs', import.meta.url);

      import { defineConfig } from '@playwright/test';
      export default defineConfig({
        projects: [{ name: 'foo' }],
        build: { external: ['*'] },
      });
    `,
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test('pass', () => {
        expect(1 + 1).toBe(2);
      });
    `,
  }, {}, { PLAYWRIGHT_FORCE_ASYNC_LOADER: '1' });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  const testFile = url.pathToFileURL(testInfo.outputPath('a.test.js')).toString();
  const expectedSequence = [
    `resolve ${testFile}.esm.preflight`,
    // no load for preflight, it falls through to the node default loader which cannot resolve it and thus errors out
    `resolve ${testFile}`,
    `load ${testFile} source=`,
    `resolve @playwright/test`,
  ];
  expect(result.outputLines).toEqual([
    ...expectedSequence, // test collection
    ...expectedSequence, // worker
  ]);
});

test('should compose with a custom ESM loader after playwright', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/39172' },
}, async ({ runInlineTest }, testInfo) => {
  const result = await runInlineTest({
    'package.json': JSON.stringify({ type: 'module' }),
    'custom-loader.mjs': `
      import fs from 'node:fs';
      import { fileURLToPath } from 'url';
      const outputDir = ${JSON.stringify(url.pathToFileURL(testInfo.outputDir).toString())};
      export async function resolve(specifier, context, nextResolve) {
        if (specifier.startsWith(outputDir)) {
          console.log('%% resolve ' + specifier);
          fs.readFileSync(fileURLToPath(specifier)); // throw if file does not exist
        }
        return nextResolve(specifier, context);
      }

      export async function load(url, context, nextLoad) {
        const result = await nextLoad(url, context);
        if (url.startsWith(outputDir)) {
          console.log('%% load ' + url + ' source=' + result.source);
          fs.readFileSync(fileURLToPath(url)); // throw if file does not exist
        }
        return result;
      }
    `,
    'register-loader.mjs': `
      import { register } from 'node:module';
      register('./custom-loader.mjs', import.meta.url);
    `,
    'playwright.config.ts': `
      import { defineConfig } from '@playwright/test';
      export default defineConfig({
        projects: [{ name: 'foo' }],
        build: { external: ['*'] },
      });
    `,
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test('pass', () => {
        expect(1 + 1).toBe(2);
      });
    `,
  }, {}, {
    NODE_OPTIONS: `--import ${url.pathToFileURL(testInfo.outputPath('register-loader.mjs')).toString()}`,
    PLAYWRIGHT_FORCE_ASYNC_LOADER: '1',
  });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  const outputDir = url.pathToFileURL(testInfo.outputDir).toString();
  const expectedSequence = [
    `resolve ${outputDir}/playwright.config.ts`,
    `resolve ${outputDir}/playwright.config.ts`,
    `resolve ${outputDir}/a.test.js`,
    `resolve ${outputDir}/a.test.js`,
    `load ${outputDir}/a.test.js source=`,
  ];
  expect(result.outputLines).toEqual([
    ...expectedSequence, // test collection
    ...expectedSequence, // worker
  ]);
});

test('preflight should survive faulty ESM loader ahead of playwright', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/39172' },
}, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'package.json': JSON.stringify({ type: 'module' }),
    'custom-loader.mjs': `
      export async function resolve(specifier, context, nextResolve) {
        if (specifier.endsWith('.esm.preflight'))
          throw new Error('could not find file, what the heck is preflight?');
        return nextResolve(specifier, context);
      }

      export async function load(url, context, nextLoad) {
        return await nextLoad(url, context);
      }
    `,
    'playwright.config.ts': `
      import { register } from 'node:module';
      register('./custom-loader.mjs', import.meta.url);

      import { defineConfig } from '@playwright/test';
      export default defineConfig({
        projects: [{ name: 'foo' }],
        build: { external: ['*'] },
      });
    `,
    'a.test.js': `
      import { test, expect } from '@playwright/test';
      test('pass', () => {
        expect(1 + 1).toBe(2);
      });
    `,
  }, {}, { DEBUG: 'pw:test', PLAYWRIGHT_FORCE_ASYNC_LOADER: '1' });

  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.output).toContain('Failed to load preflight');
  expect(result.output).toContain('what the heck is preflight');
});

test('should report declaration locations when many files declare tests in turn', { annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44574' } }, async ({ runInlineTest }) => {
  const files: { [key: string]: string } = {
    'playwright.config.ts': `
      export default { reporter: './reporter.ts' };
    `,
    'reporter.ts': `
      import path from 'path';
      export default class {
        onBegin(config, suite) {
          for (const test of suite.allTests())
            console.log('%% ' + test.title + ' ' + path.basename(test.location.file) + ':' + test.location.line + ':' + test.location.column);
        }
      }
    `,
    'a.spec.ts': `
      import { test } from '@playwright/test';
      ${Array.from({ length: 20 }, (_, i) => `import { declare${i} } from './helper${i}';`).join('\n      ')}
      type Removed = { value: string };
      for (const round of [1, 2]) {
        test('spec ' + round, () => {});
        ${Array.from({ length: 20 }, (_, i) => `declare${i}(round);`).join('\n        ')}
      }
    `,
  };
  for (let i = 0; i < 20; ++i) {
    files[`helper${i}.ts`] = `
      import { test } from '@playwright/test';
      type Removed = { value: string };

      export function declare${i}(round: number) {
        test('helper ${i} ' + round, () => {});
      }
    `;
  }
  const result = await runInlineTest(files, { list: true });
  expect(result.exitCode).toBe(0);
  const expected: string[] = [];
  for (const round of [1, 2]) {
    expected.push(`spec ${round} a.spec.ts:25:9`);
    for (let i = 0; i < 20; ++i)
      expected.push(`helper ${i} ${round} helper${i}.ts:6:9`);
  }
  expect(result.outputLines).toEqual(expected);
});
