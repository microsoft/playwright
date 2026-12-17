import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./audit-deps.mjs', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));

function run(t, args, { newcomer = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-deps-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'packages/runtime/lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'packages/runtime/lib/bundle.js.txt'), 'node_modules/runtime/index.js\n');
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  const lock = {
    packages: {
      '': {},
      'node_modules/runtime': { version: '1.0.0' },
      'node_modules/vite': { version: '1.0.0', dev: true },
    },
  };
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify(lock));
  const preload = path.join(dir, 'mock-npm.mjs');
  fs.writeFileSync(preload, `
    import cp from 'node:child_process';
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';

    const base = ${JSON.stringify(lock)};
    const old = new Date(Date.now() - 20 * 86400000).toISOString();
    const fresh = new Date(Date.now() - 86400000).toISOString();
    cp.execFileSync = (command, args) => {
      if (command === 'git' && args[0] === 'show')
        return JSON.stringify(base);
      if (command !== 'npm')
        throw new Error('Unexpected command: ' + command);
      if (args[0] === 'audit') {
        return JSON.stringify({ vulnerabilities: Object.fromEntries(['runtime', 'vite'].map(name => [
          name, {
            severity: 'critical',
            via: [{ name, severity: 'critical', range: '<1.1.0', url: 'https://github.com/advisories/test' }],
            nodes: ['node_modules/' + name],
          },
        ])) });
      }
      if (args[0] === 'view') {
        if (args[1].includes('@'))
          return JSON.stringify({ dist: { tarball: 'https://registry.npmjs.org/' + args[1], integrity: 'test' } });
        return JSON.stringify({ time: { '1.0.0': old, '1.1.0': fresh } });
      }
      if (args[0] === 'install') {
        if (${newcomer}) {
          const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'));
          lock.packages['node_modules/newcomer'] = { version: '1.1.0', dev: true };
          lock.packages['node_modules/vite'].dependencies = { newcomer: '^1.1.0' };
          fs.writeFileSync('package-lock.json', JSON.stringify(lock));
        }
        return '{}';
      }
      if (args[0] === 'ls')
        return '{}';
      throw new Error('Unexpected npm call: ' + args.join(' '));
    };
    syncBuiltinESMExports();
    globalThis.fetch = async () => ({ json: async () => ({ downloads: {} }) });
  `);
  return spawnSync(process.execPath, ['--import', preload, script, ...args], { cwd: dir, encoding: 'utf8' });
}

test('skips Vite while allowing an urgent runtime fix', t => {
  const result = run(t, ['--urgent-severity=critical']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /runtime 1\.0\.0 .*roll to 1\.1\.0 .*urgent/);
  assert.match(result.stdout, /Skipped: node_modules\/vite \(not in a runtime bundle\)/);
});

test('--all does not allow an urgent age exception for Vite', t => {
  const result = run(t, ['--all', '--urgent-severity=critical']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /runtime 1\.0\.0 .*roll to 1\.1\.0 .*urgent/);
  assert.match(result.stdout, /vite 1\.0\.0 .*not rolled: fixed versions are newer than 8 days/);
});

test('rejects an age limit below seven days', t => {
  const result = run(t, ['--all', '--max-age-days=1']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--max-age-days must be at least 7/);
});

test('fails when npm installs a dev dependency with no version old enough', t => {
  const result = run(t, ['--apply', '--urgent-severity=critical'], { newcomer: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Cannot pin node_modules\/newcomer@1\.1\.0 to a version at least 8 days old/);
});
