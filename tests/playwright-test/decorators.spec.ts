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

test('should decorate', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44065' },
}, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.spec.ts': `
      import { test, expect } from '@playwright/test';
      test('passes', () => {
        const pom = new POM();
        expect(pom.id).toBe('decorated');
        expect(pom.secret()).toBe('decorated');
        pom.greet();
      });

      function loggedMethod(originalMethod: any, _context: any) {
        function replacementMethod(this: any, ...args: any[]) {
          console.log('%% Entering method.');
          const result = originalMethod.call(this, ...args);
          console.log('%% Exiting method.');
          return result;
        }
        return replacementMethod;
      }

      function initializedField(_value: undefined, _context: ClassFieldDecoratorContext) {
        return () => 'decorated';
      }

      class POM {
        @initializedField
        id!: string;

        @initializedField
        #secret!: string;

        secret() {
          return this.#secret;
        }

        @loggedMethod
        greet() {
          console.log('%% Hello, world!');
        }
      }
    `
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
  expect(result.outputLines).toEqual([
    'Entering method.',
    'Hello, world!',
    'Exiting method.',
  ]);
});

test('should decorate class with abstract first field', {
  annotation: { type: 'issue', description: 'https://github.com/microsoft/playwright/issues/44700' },
}, async ({ runInlineTest }) => {
  const result = await runInlineTest({
    'a.spec.ts': `
      import { test, expect } from '@playwright/test';

      const log: string[] = [];
      function mark(value: unknown, context: ClassGetterDecoratorContext) {
        context.addInitializer(() => log.push('init ' + String(context.name)));
      }
      const decorators = { mark };

      abstract class Base {
        abstract readonly path: string;

        @mark
        get title() {
          return 'hello';
        }

        @decorators.mark
        get name() {
          return 'world';
        }
      }

      class Home extends Base {
        readonly path = '/';
      }

      test('passes', () => {
        const home = new Home();
        expect(home.path).toBe('/');
        expect(home.title).toBe('hello');
        expect(home.name).toBe('world');
        expect(log).toEqual(['init title', 'init name']);
      });
    `
  });
  expect(result.exitCode).toBe(0);
  expect(result.passed).toBe(1);
});
