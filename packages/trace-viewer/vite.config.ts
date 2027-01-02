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

import path from 'path';

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

import { bundle } from './bundle';
import { istanbul } from '../../utils/build/viteIstanbul';

// https://vitejs.dev/config/
export default defineConfig({
  base: '',
  plugins: [
    react(),
    bundle(),
    ...(process.env.PWTEST_COVERAGE ? [istanbul()] : []),
  ],
  define: {
    'process.env': {},
    '__APP_VERSION__': JSON.stringify(process.env.npm_package_version),
  },
  resolve: {
    alias: {
      '@injected': path.resolve(__dirname, '../injected/src'),
      '@isomorphic': path.resolve(__dirname, '../isomorphic'),
      '@testIsomorphic': path.resolve(__dirname, '../playwright/src/isomorphic'),
      '@web': path.resolve(__dirname, '../web/src'),
    },
  },
  builder: {},
  environments: {
    client: {
      build: {
        outDir: path.resolve(__dirname, '../playwright-core/lib/vite/traceViewer'),
        emptyOutDir: false,
        rollupOptions: {
          input: {
            index: path.resolve(__dirname, 'index.html'),
            uiModeTrace: path.resolve(__dirname, 'uiModeTrace.html'),
            snapshot: path.resolve(__dirname, 'snapshot.html'),
          },
          output: {
            entryFileNames: () => '[name].[hash].js',
            assetFileNames: () => '[name].[hash][extname]',
            manualChunks: undefined,
          },
        },
      },
    },
    // Only the UI mode server has this folder. The trace viewer folder is also in HTML reports and on trace.playwright.dev.
    uiMode: {
      consumer: 'client',
      build: {
        outDir: path.resolve(__dirname, '../playwright-core/lib/vite/uiMode'),
        emptyOutDir: true,
        rollupOptions: {
          input: {
            uiMode: path.resolve(__dirname, 'uiMode.html'),
          },
          output: {
            entryFileNames: () => '[name].[hash].js',
            assetFileNames: () => '[name].[hash][extname]',
            manualChunks: undefined,
          },
        },
      },
    },
    sw: {
      consumer: 'client',
      build: {
        outDir: path.resolve(__dirname, '../playwright-core/lib/vite/traceViewer'),
        emptyOutDir: false,
        rollupOptions: {
          input: {
            sw: path.resolve(__dirname, 'src/sw-main.ts'),
          },
          output: {
            entryFileNames: () => 'sw.bundle.js',
            assetFileNames: () => 'sw.[hash][extname]',
            manualChunks: undefined,
          },
        },
      },
    },
  },
});
