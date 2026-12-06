import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import { isAncestorDirOfRail, isRailMatch, resolveRailPath } from '../lib/railpath.mjs';

test('resolveRailPath resolves symlinks after backtracking from nonexistent, nested, dangling, or file segments', (t) => {
  const root = tmp(t, 'railpath-dotdot-');
  mkdirSync(join(root, 'test'), { recursive: true });
  writeFileSync(join(root, 'test/frozen.test.mjs'), 'export const x = 1;\n');
  writeFileSync(join(root, 'plain.txt'), 'hello\n');
  symlinkSync(join(root, 'test/frozen.test.mjs'), join(root, 'link-to-rail'));
  symlinkSync(join(root, 'missing-target'), join(root, 'dangling-link'));

  assert.equal(resolveRailPath('nonexistent/../link-to-rail', root), 'test/frozen.test.mjs');
  assert.equal(resolveRailPath('a/b/../../link-to-rail', root), 'test/frozen.test.mjs');
  assert.equal(resolveRailPath('dangling-link/../link-to-rail', root), 'test/frozen.test.mjs');
  assert.equal(resolveRailPath('plain.txt/../link-to-rail', root), 'test/frozen.test.mjs');
});

test('isRailMatch prevents ** prefix over-blocking on file edits while matching ancestor directories when checkAncestorDir=true', () => {
  const cases = [
    ['**/secret.mjs', 'src/app.mjs', false, true],
    ['**/secret.mjs', 'src/deep/secret.mjs', true, true],
    ['src/**/frozen.mjs', 'src/app.mjs', false, true],
    ['src/**/frozen.mjs', 'src/a/b/c', false, true],
    ['src/**/frozen.mjs', 'other/a', false, false],
    ['packages/*/test/**', 'packages/foo', false, true],
    ['packages/*/test/**', 'packages/foo/bar', false, false],
    ['*.test.mjs', 'src', false, false],
    ['test/auth.test.mjs', 'test', false, true],
    ['test/auth.test.mjs', '.', false, true],
    ['test/auth.test.mjs', '../outside', false, false],
    ['..secret', '..secret', true, true],
  ];

  for (const [rail, target, expectDirect, expectDir] of cases) {
    assert.equal(
      isRailMatch(rail, target),
      expectDirect,
      `direct isRailMatch(${rail}, ${target})`,
    );
    assert.equal(
      isRailMatch(rail, target, { checkAncestorDir: true }),
      expectDir,
      `dir isRailMatch(${rail}, ${target})`,
    );
  }
});

test('isAncestorDirOfRail handles Windows separators, leading ./, empty/invalid inputs, and outside paths', () => {
  assert.equal(isAncestorDirOfRail('./src\\auth/', 'src/auth/login.mjs'), true);
  assert.equal(isAncestorDirOfRail('', 'src/auth/login.mjs'), true);
  assert.equal(isAncestorDirOfRail('src', ''), false);
  assert.equal(isAncestorDirOfRail('/etc/passwd', 'src/auth/login.mjs'), false);
  assert.equal(isAncestorDirOfRail('..', 'src/auth/login.mjs'), false);
});

test('isRailMatch normalizes repeated ./, duplicate //, internal /./, and non-escaping .. while preserving outside-root rejection', () => {
  for (const target of [
    '././src/frozen.mjs',
    'src//frozen.mjs',
    'src/./frozen.mjs',
    'src/../src/frozen.mjs',
    './/src/sub/../frozen.mjs',
    'src\\..\\src\\frozen.mjs',
  ]) {
    assert.equal(isRailMatch('src/frozen.mjs', target), true, `expected direct match for ${target}`);
  }
  assert.equal(isRailMatch('src/frozen.mjs', 'src/../../outside.mjs'), false);
  assert.equal(isRailMatch('src/frozen.mjs', '../src/frozen.mjs'), false);
  assert.equal(isAncestorDirOfRail('././src//sub/..', 'src/frozen.mjs'), true);
});

test('resolveRailPath stays linear (<500ms) on 25,000 nonexistent segments while preserving backtracking into symlinks', (t) => {
  const root = tmp(t, 'railpath-linear-');
  const deep = `${'a/'.repeat(25_000)}x`;
  const t0 = performance.now();
  const resolved = resolveRailPath(deep, root);
  const ms = performance.now() - t0;
  assert.equal(resolved, deep);
  assert.ok(ms < 500, `resolveRailPath 25K segments took ${ms.toFixed(1)}ms (expected <500ms)`);
});

