import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import {
  defaultPackImpl,
  findPackagingProblems,
  normalizeNpmPackEntry,
  packedFilePaths,
} from '../lib/release-packaging.mjs';

test('normalizeNpmPackEntry accepts npm <=11 array, npm 12+ keyed object, and direct object shapes while rejecting ambiguous/empty shapes', () => {
  const sample = { id: '@adlc/tickets@1.13.0', filename: 'adlc-tickets-1.13.0.tgz', files: [{ path: 'index.mjs' }] };
  assert.deepEqual(normalizeNpmPackEntry([sample]), sample);
  assert.deepEqual(normalizeNpmPackEntry({ '@adlc/tickets': sample }), sample);
  assert.deepEqual(normalizeNpmPackEntry(sample), sample);
  assert.deepEqual(normalizeNpmPackEntry([{ filename: 'only-filename.tgz' }]), { filename: 'only-filename.tgz' });

  for (const invalid of [
    null, undefined, 'str', 42, [], [sample, sample], [null], [[]], [{}],
    {}, { a: {} }, { files: { a: 1 } }, { a: sample, b: sample }, { a: 'not-obj' }, { a: [] },
  ]) {
    assert.equal(normalizeNpmPackEntry(invalid), null, `expected null for ${JSON.stringify(invalid)}`);
  }
});

test('packedFilePaths handles both npm <=11 array and npm 12.2.2 keyed-object outputs and fails closed on invalid shapes', () => {
  const v11 = packedFilePaths('/unused', () => JSON.stringify([{ files: [{ path: 'lib\\a.mjs' }] }]));
  assert.equal(v11.ok, true);
  assert.ok(v11.files.has('lib/a.mjs'));

  const v12 = packedFilePaths('/unused', () => JSON.stringify({ '@adlc/x': { filename: 'x.tgz', files: [{ path: 'index.mjs' }] } }));
  assert.equal(v12.ok, true);
  assert.ok(v12.files.has('index.mjs'));

  assert.equal(packedFilePaths('/unused', () => JSON.stringify([{}])).ok, false);
  assert.equal(packedFilePaths('/unused', () => JSON.stringify({})).ok, false);
  assert.equal(packedFilePaths('/unused', () => 'not-json').ok, false);
  assert.equal(packedFilePaths('/unused', () => { throw new Error('boom'); }).ok, false);
});

test('findPackagingProblems verifies tarballs cleanly under both npm <=11 and npm 12+ JSON shapes', (t) => {
  const dir = tmp(t, 'adlc-release-packaging-');
  const pkgs = join(dir, 'packages');
  const plugins = join(dir, 'plugins');
  const pkgDir = join(pkgs, 'demo');
  mkdirSync(join(pkgDir, 'lib'), { recursive: true });
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: '@adlc/demo', version: '1.0.0', type: 'module', main: './index.mjs' }));
  writeFileSync(join(pkgDir, 'index.mjs'), "import './lib/ok.mjs';\n");
  writeFileSync(join(pkgDir, 'lib/ok.mjs'), 'export const ok = true;\n');

  const okV12 = findPackagingProblems({
    packagesDir: pkgs,
    pluginsDir: plugins,
    packImpl: () => JSON.stringify({ '@adlc/demo': { filename: 'demo.tgz', files: [{ path: 'index.mjs' }, { path: 'lib/ok.mjs' }] } }),
  });
  assert.deepEqual(okV12, { problems: [], consulted: ['@adlc/demo'], unconsultable: [] });

  const missingV12 = findPackagingProblems({
    packagesDir: pkgs,
    pluginsDir: plugins,
    packImpl: () => JSON.stringify({ '@adlc/demo': { filename: 'demo.tgz', files: [{ path: 'index.mjs' }] } }),
  });
  assert.equal(missingV12.problems.length, 1);
  assert.match(missingV12.problems[0], /lib\/ok\.mjs/);
});

test('defaultPackImpl passes --ignore-scripts to npm pack --dry-run --json', () => {
  const calls = [];
  defaultPackImpl('/tmp/pkg', {
    run: (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return '[]';
    },
  });
  assert.deepEqual(calls, [
    {
      cmd: 'npm',
      args: ['pack', '--dry-run', '--json', '--ignore-scripts'],
      opts: { cwd: '/tmp/pkg', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    },
  ]);
});
