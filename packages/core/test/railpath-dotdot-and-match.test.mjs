import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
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
    ['**/secret.mjs', 'src/app.mjs', false, false],
    ['**/secret.mjs', 'README.md', false, false],
    ['**/secret.mjs', '.', false, true],
    ['**/secret.mjs', 'src/deep/secret.mjs', true, true],
    ['**/frozen.test.mjs', 'src/unrelated.mjs', false, false],
    ['**/frozen.test.mjs', 'pkg/frozen.test.mjs', true, true],
    ['**/secret/**', 'pkg/secret', false, true],
    ['**/secret/**', 'pkg/secret/sub', true, true],
    ['**/secret/**', 'src/unrelated.mjs', false, false],
    ['**/secret/**/frozen.mjs', 'pkg/secret/sub', false, true],
    ['**/secret/**/frozen.mjs', 'pkg/other/sub', false, false],
    ['**/test/frozen.test.mjs', 'pkg/test', false, true],
    ['**/a/b/c/frozen.mjs', 'src/a/b', false, true],
    ['**/a/b/c/frozen.mjs', 'src/a/x', false, false],
    ['*/**/frozen.test.mjs', 'src/unrelated.mjs', false, false],
    ['**/*/frozen.test.mjs', 'src/unrelated.mjs', false, false],
    ['**foo/bar.mjs', 'src', false, false],
    ['**foo/bar.mjs', 'xfoo', false, true],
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

test('isAncestorDirOfRail runs in linear O(|rail|*|dir|) time on 500-segment leading-** patterns', () => {
  const multiGlobRail = `${'**/a/'.repeat(250)}secret/frozen.mjs`;
  const singleGlobRail = `**/${'a/'.repeat(250)}secret/frozen.mjs`;
  const matchDir = `${'a/'.repeat(250)}secret`;
  const disjointMissDir = `${'b/'.repeat(250)}other`;
  const nearMissDir = `${'a/'.repeat(250)}other`;
  const t0 = performance.now();
  assert.equal(isAncestorDirOfRail(matchDir, multiGlobRail), true);
  assert.equal(isAncestorDirOfRail(disjointMissDir, multiGlobRail), false);
  assert.equal(isAncestorDirOfRail(matchDir, singleGlobRail), true);
  assert.equal(isAncestorDirOfRail(nearMissDir, singleGlobRail), false);
  const ms = performance.now() - t0;
  assert.ok(ms < 500, `500-segment leading-** ancestor check took ${ms.toFixed(1)}ms (expected <500ms)`);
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

test('resolveRailPath resolves POSIX backslash and drive-letter-shaped symlinks without splitting literal filenames', (t) => {
  if (process.platform === 'win32') return;
  const root = realpathSync(tmp(t, 'railpath-posix-special-'));
  const repoName = basename(root);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/frozen.mjs'), 'export const frozen = true;\n');

  // Backslash symlink `a\b -> src` and chained `plain_link -> a\b/frozen.mjs`
  symlinkSync('src', join(root, 'a\\b'));
  symlinkSync('a\\b/frozen.mjs', join(root, 'plain_link'));
  assert.equal(resolveRailPath('a\\b/frozen.mjs', root), 'src/frozen.mjs');
  assert.equal(resolveRailPath(join(root, 'a\\b/frozen.mjs'), root), 'src/frozen.mjs');
  assert.equal(resolveRailPath('plain_link', root), 'src/frozen.mjs');
  assert.equal(resolveRailPath(join(root, 'plain_link'), root), 'src/frozen.mjs');

  // Backslash parent-escape symlink `esc\dir -> ..`
  symlinkSync('..', join(root, 'esc\\dir'));
  assert.equal(resolveRailPath(`esc\\dir/${repoName}/src/frozen.mjs`, root), 'src/frozen.mjs');

  // Drive-letter-shaped symlinks `C: -> src`, `link_drive -> C:/frozen.mjs`, and `D: -> ..` + `plain_d -> D:/<repo>/src/frozen.mjs`
  symlinkSync('src', join(root, 'C:'));
  symlinkSync('C:/frozen.mjs', join(root, 'link_drive'));
  assert.equal(resolveRailPath('C:/frozen.mjs', root), 'src/frozen.mjs');
  assert.equal(resolveRailPath('link_drive', root), 'src/frozen.mjs');
  assert.equal(resolveRailPath(join(root, 'link_drive'), root), 'src/frozen.mjs');

  symlinkSync('..', join(root, 'D:'));
  symlinkSync(`D:/${repoName}/src/frozen.mjs`, join(root, 'plain_d'));
  assert.equal(resolveRailPath('plain_d', root), 'src/frozen.mjs');
  assert.equal(resolveRailPath(join(root, 'plain_d'), root), 'src/frozen.mjs');

  // Real literal-backslash directory preserves literal `\` on POSIX while nonexistent Windows-style lexical input stays forward-slash
  mkdirSync(join(root, 'lit\\dir'), { recursive: true });
  writeFileSync(join(root, 'lit\\dir/file.mjs'), 'export {};\n');
  assert.equal(resolveRailPath('lit\\dir/file.mjs', root), 'lit\\dir/file.mjs');
  assert.equal(resolveRailPath('lit\\dir/new.mjs', root), 'lit\\dir/new.mjs');
  assert.equal(resolveRailPath('src\\frozen.mjs', root), 'src/frozen.mjs');
});

test('POSIX literal backslash filenames preserve backslashes in resolveRailPath and never escape isRailMatch', (t) => {
  if (process.platform === 'win32') return;
  const root = tmp(t, 'railpath-posix-bs-');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/app.ts'), 'export const app = 1;\n');
  writeFileSync(join(root, 'src/frozen.mjs'), 'export const frozen = 1;\n');
  writeFileSync(join(root, 'src/..\\exist.mjs'), 'export const exist = 1;\n');
  writeFileSync(join(root, 'src/exist\\bs.mjs'), 'export const bs = 1;\n');

  for (const raw of [
    '..\\evil.mjs',
    '..\\..\\evil.mjs',
    '\\evil.mjs',
    '.\\evil.mjs',
    'foo\\bar.mjs',
    'src\\..\\frozen.mjs',
    'src/foo\\bar.mjs',
    'src/..\\evil.mjs',
    'src/..\\exist.mjs',
    'src/exist\\bs.mjs',
  ]) {
    assert.equal(resolveRailPath(raw, root), raw, `resolveRailPath must preserve POSIX literal backslash: ${raw}`);
  }
  assert.equal(resolveRailPath('src\\app.ts', root), 'src/app.ts');
  assert.equal(resolveRailPath('src\\frozen.mjs', root), 'src/frozen.mjs');

  for (const [rail, target] of [
    ['**', '..\\evil.mjs'],
    ['**', '\\evil.mjs'],
    ['*.mjs', 'foo\\bar.mjs'],
    ['src/*.mjs', 'src/foo\\bar.mjs'],
    ['src/*.mjs', 'src/..\\evil.mjs'],
    ['src/**', 'src/..\\exist.mjs'],
    ['src/*.mjs', 'src/exist\\bs.mjs'],
    ['.adlc/**', '.adlc/..\\secret.json'],
    ['.github/workflows/**', '.github/workflows/..\\ci.yml'],
    ['src\\api.d.ts', 'src/api.d.ts'],
  ]) {
    assert.equal(isRailMatch(rail, target), true, `expected isRailMatch(${rail}, ${target}) === true`);
  }

  for (const [rail, target] of [
    ['src/frozen.mjs', '..\\outside.mjs'],
    ['src/frozen.mjs', 'a\\b'],
    ['src/frozen.mjs', 'docs/foo.mjs'],
  ]) {
    assert.equal(isRailMatch(rail, target), false, `expected isRailMatch(${rail}, ${target}) === false`);
  }

  assert.equal(isAncestorDirOfRail('src', 'src\\frozen.mjs'), true);
  assert.equal(isAncestorDirOfRail('src/..\\sub', 'src/..\\sub/frozen.mjs'), true);
  assert.equal(isAncestorDirOfRail('docs', 'src\\frozen.mjs'), false);
});

test('isAncestorDirOfRail requires literal prefix before inline ** to match before opening wildcard', () => {
  assert.equal(isAncestorDirOfRail('other', 'foo**/bar.mjs'), false);
  assert.equal(isAncestorDirOfRail('src/bar', 'src/foo**/baz.mjs'), false);
  assert.equal(isAncestorDirOfRail('foo', 'foo**/bar.mjs'), true);
  assert.equal(isAncestorDirOfRail('foobar', 'foo**/bar.mjs'), true);
  assert.equal(isAncestorDirOfRail('foo/sub', 'foo**/bar.mjs'), true);
  assert.equal(isAncestorDirOfRail('src/foo', 'src/foo**/baz.mjs'), true);
  assert.equal(isAncestorDirOfRail('src/foobar', 'src/foo**/baz.mjs'), true);
  assert.equal(isAncestorDirOfRail('src/foo/sub', 'src/foo**/baz.mjs'), true);

  // Leading-globstar rails with an inline ** segment route through advanceGlobTokens token === '**'
  assert.equal(isAncestorDirOfRail('other', '**/foo**/bar.mjs'), false);
  assert.equal(isAncestorDirOfRail('src/bar', '**/src/foo**/baz.mjs'), false);
  assert.equal(isAncestorDirOfRail('foobar', '**/foo**/bar.mjs'), true);
  assert.equal(isAncestorDirOfRail('src/foo/sub', '**/src/foo**/baz.mjs'), true);
  assert.equal(isAncestorDirOfRail('xfoo', '**/**foo/bar.mjs'), true);
  assert.equal(isAncestorDirOfRail('xbar', '**/**foo/bar.mjs'), false);
});
