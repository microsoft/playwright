#!/usr/bin/env node
/**
 * Copyright (c) Microsoft Corporation.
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

// Rolls tests/playwright-test/stable-test-runner to the newest version of
// @playwright/test that was published at least MIN_AGE_DAYS days ago. A version
// that is only a few days old has not been looked at by anyone yet, see
// utils/check_dependency_age.js.
//
// "Newest" is the highest version in semver order: alpha, beta and release
// versions all count. The script never rolls to a lower version.
//
// Changes package.json and package-lock.json only. Run `npm run build` to
// install the new version. On GitHub Actions the new version goes to the
// "version" step output; there is no output when there is nothing to roll.
//
// Usage: node utils/roll_stable_test_runner.mjs

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIN_AGE_DAYS = 8;
const PACKAGE = '@playwright/test';
const REGISTRY = 'https://registry.npmjs.org/';
const DAY = 24 * 60 * 60 * 1000;
const directory = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'playwright-test', 'stable-test-runner');

/**
 * @param {string[]} args
 * @param {import('node:child_process').ExecFileSyncOptions} options
 */
function npm(args, options) {
  // On Windows npm is a .cmd file, and that needs a shell.
  return execFileSync('npm', args, { cwd: directory, shell: process.platform === 'win32', ...options });
}

/**
 * @param {string} version
 * @returns {{ release: number[], prerelease: string[] } | undefined}
 */
function parseVersion(version) {
  const match = version.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/);
  if (!match)
    return undefined;
  return { release: [+match[1], +match[2], +match[3]], prerelease: match[4] ? match[4].split('.') : [] };
}

/**
 * Semver precedence: negative when a is lower than b.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareVersions(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (va.release[i] !== vb.release[i])
      return va.release[i] - vb.release[i];
  }
  // 1.2.3-alpha is lower than 1.2.3.
  if (!va.prerelease.length || !vb.prerelease.length)
    return vb.prerelease.length - va.prerelease.length;
  for (let i = 0; i < Math.max(va.prerelease.length, vb.prerelease.length); i++) {
    const ia = va.prerelease[i];
    const ib = vb.prerelease[i];
    if (ia === ib)
      continue;
    if (ia === undefined || ib === undefined)
      return ia === undefined ? -1 : 1;
    const na = /^\d+$/.test(ia);
    const nb = /^\d+$/.test(ib);
    if (na && nb)
      return +ia - +ib;
    if (na !== nb)
      return na ? -1 : 1;
    return ia < ib ? -1 : 1;
  }
  return 0;
}

const readLock = () => JSON.parse(fs.readFileSync(path.join(directory, 'package-lock.json'), 'utf8'));
const current = readLock().packages[`node_modules/${PACKAGE}`].version;

/** @type {Record<string, string>} */
const time = JSON.parse(npm(['view', PACKAGE, 'time', '--json'], { encoding: 'utf8', maxBuffer: 64 << 20 }));
const cutoff = Date.now() - MIN_AGE_DAYS * DAY;
const newest = Object.keys(time)
    .filter(version => parseVersion(version) && new Date(time[version]).getTime() <= cutoff)
    .sort(compareVersions)
    .pop();

if (!newest || compareVersions(newest, current) <= 0) {
  console.log(`Nothing to roll: stable-test-runner is at ${current}, and the newest version of ${PACKAGE} that is at least ${MIN_AGE_DAYS} days old is ${newest}.`);
  process.exit(0);
}

console.log(`Rolling stable-test-runner from ${current} to ${newest}, published on ${time[newest].slice(0, 10)}.`);
npm(['install', `${PACKAGE}@${newest}`, '--package-lock-only', '--no-audit', '--no-fund'], { stdio: 'inherit' });

// npm writes the URLs of the registry that it is configured with. Only the public registry can be committed.
const foreign = Object.values(readLock().packages).map(entry => entry.resolved).filter(resolved => resolved && !resolved.startsWith(REGISTRY));
if (foreign.length) {
  console.error(`package-lock.json points at another registry than ${REGISTRY}, do not commit it:\n  ${foreign.join('\n  ')}`);
  process.exit(1);
}
if (process.env.GITHUB_OUTPUT)
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `version=${newest}\n`);
