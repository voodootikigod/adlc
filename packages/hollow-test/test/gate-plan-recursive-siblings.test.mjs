// F15 regression tests: gate-plan recursive nested test subdirs and sibling script tests.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import { testTargetFor, ROOT } from '../lib/gate-plan.mjs';

function makeFixture(t, dirs = [], files = []) {
  const root = tmp(t, 'gp-f15-');
  for (const d of dirs) mkdirSync(join(root, d), { recursive: true });
  for (const f of files) writeFileSync(join(root, f), '// test\n');
  return root;
}

test('testTargetFor recursively discovers depth-2+ test subdirs across packages, cli-test, adapter-test, apps, and plugins', (t) => {
  const root = makeFixture(
    t,
    [
      'packages/alpha/test/a/b/c',
      'packages/alpha/test/empty-dir',
      'packages/alpha/test/node_modules/ignored',
      'packages/alpha/cli-test/sub',
      'packages/alpha/adapter-test/sub',
      'apps/web/test/nested',
      'plugins/adlc-x/test/deep/leaf',
      'plugins/adlc-x/hooks/test/sub',
    ],
    [
      'packages/alpha/test/a/b/c/deep.test.mjs',
      'packages/alpha/test/node_modules/ignored/bad.test.mjs',
      'packages/alpha/cli-test/sub/cli.test.mjs',
      'packages/alpha/adapter-test/sub/adp.test.mjs',
      'apps/web/test/nested/page.test.mjs',
      'plugins/adlc-x/test/deep/leaf/plugin.test.mjs',
      'plugins/adlc-x/hooks/test/sub/hook.test.mjs',
    ],
  );

  // Add a cyclic symlink inside packages/alpha/test to confirm symlink-loop safety
  symlinkSync(join(root, 'packages/alpha/test'), join(root, 'packages/alpha/test/loop'));

  const pkgTarget = testTargetFor('packages/alpha/lib/x.mjs', root);
  assert.equal(
    pkgTarget,
    [
      'packages/alpha/test/*.test.mjs',
      'packages/alpha/test/a/b/c/*.test.mjs',
      'packages/alpha/cli-test/*.test.mjs',
      'packages/alpha/cli-test/sub/*.test.mjs',
      'packages/alpha/adapter-test/*.test.mjs',
      'packages/alpha/adapter-test/sub/*.test.mjs',
    ].join(' '),
  );
  assert.ok(!pkgTarget.includes('node_modules'));
  assert.ok(!pkgTarget.includes('empty-dir'));

  assert.equal(
    testTargetFor('apps/web/src/index.mjs', root),
    'apps/web/test/*.test.mjs apps/web/test/nested/*.test.mjs',
  );

  assert.equal(
    testTargetFor('plugins/adlc-x/hooks/guard.mjs', root),
    [
      'plugins/adlc-x/hooks/test/*.test.mjs',
      'plugins/adlc-x/hooks/test/sub/*.test.mjs',
      'plugins/adlc-x/test/*.test.mjs',
      'plugins/adlc-x/test/deep/leaf/*.test.mjs',
    ].join(' '),
  );
});

test('testTargetFor discovers delimited sibling scripts/test/<base>*.test.mjs without prefix collisions', (t) => {
  const root = makeFixture(
    t,
    ['scripts/test/sub', 'scripts/test/fixtures', 'scripts/a', 'scripts/b'],
    [
      'scripts/foo.mjs',
      'scripts/bar.mjs',
      'scripts/test/foo.test.mjs',
      'scripts/test/foo-extra.test.mjs',
      'scripts/test/foo.edge.test.mjs',
      'scripts/test/sub/foo-nested.test.mjs',
      'scripts/test/foobar.test.mjs',
      'scripts/test/fixtures/foo-fixture.test.mjs',
      'scripts/test/bar-only-sibling.test.mjs',
      'scripts/a/dup.mjs',
      'scripts/b/dup.mjs',
      'scripts/test/dup-case.test.mjs',
    ],
  );

  const fooTarget = testTargetFor('scripts/foo.mjs', root);
  assert.equal(
    fooTarget,
    [
      'scripts/test/foo-extra.test.mjs',
      'scripts/test/foo.edge.test.mjs',
      'scripts/test/foo.test.mjs',
      'scripts/test/sub/foo-nested.test.mjs',
    ].join(' '),
  );
  assert.ok(!fooTarget.includes('foobar.test.mjs'), 'must not match undelimited prefix foobar');
  assert.ok(!fooTarget.includes('fixtures'), 'must skip scripts/test/fixtures');

  assert.equal(
    testTargetFor('scripts/bar.mjs', root),
    'scripts/test/bar-only-sibling.test.mjs',
  );

  // Ambiguous nested basename still returns null
  assert.equal(testTargetFor('scripts/a/dup.mjs', root), null);
  assert.equal(testTargetFor('scripts/b/dup.mjs', root), null);
});

test('testTargetFor discovers real repo sibling tests for ceremony-drift and gate-liveness', () => {
  const ceremony = testTargetFor('scripts/ceremony-drift.mjs', ROOT);
  assert.ok(ceremony.includes('scripts/test/ceremony-drift.test.mjs'));
  assert.ok(ceremony.includes('scripts/test/ceremony-drift-exit.test.mjs'));
  assert.ok(ceremony.includes('scripts/test/ceremony-drift-workflow.test.mjs'));

  const liveness = testTargetFor('scripts/gate-liveness.mjs', ROOT);
  assert.ok(liveness.includes('scripts/test/gate-liveness.test.mjs'));
  assert.ok(liveness.includes('scripts/test/gate-liveness-source.test.mjs'));
});
