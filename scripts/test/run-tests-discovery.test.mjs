import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from '@adlc/core/test-kit';
import {
  SEGMENTS,
  discoverNestedTestSubdirs,
  expandNestedSegments,
  packageSegments,
} from '../run-tests.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

function walkTestFiles(root, dirs) {
  const found = [];
  const walk = (abs) => {
    if (!existsSync(abs)) return;
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = join(abs, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.test.mjs')) {
        found.push(relative(root, full).replaceAll('\\', '/'));
      }
    }
  };
  for (const dir of dirs) walk(join(root, dir));
  return found.sort();
}

/** Expand non-recursive `dir/*.test.mjs` globs and explicit `.test.mjs` tokens in SEGMENTS commands. */
function coveredTestFiles(root, segments) {
  const covered = new Set();
  for (const [, cmd] of segments) {
    const idx = cmd.indexOf('node --test ');
    if (idx === -1) continue;
    const tokens = cmd.slice(idx + 'node --test '.length).trim().split(/\s+/);
    for (const tok of tokens) {
      if (tok.endsWith('/*.test.mjs')) {
        const relDir = tok.slice(0, -'/*.test.mjs'.length);
        const absDir = join(root, relDir);
        if (!existsSync(absDir)) continue;
        for (const entry of readdirSync(absDir, { withFileTypes: true })) {
          if (!entry.isDirectory() && entry.name.endsWith('.test.mjs')) {
            covered.add(`${relDir}/${entry.name}`);
          }
        }
      } else if (tok.endsWith('.test.mjs')) {
        covered.add(tok.replaceAll('\\', '/'));
      }
    }
  }
  return covered;
}

test('live workspace 100%-coverage drift gate: SEGMENTS discovers every *.test.mjs file across packages, plugins, scripts, and apps', () => {
  const onDisk = walkTestFiles(REPO_ROOT, ['packages', 'plugins', 'scripts', 'apps']);
  assert.ok(onDisk.length >= 1000, `expected >= 1000 test files on disk, got ${onDisk.length}`);
  const covered = coveredTestFiles(REPO_ROOT, SEGMENTS);
  const missed = onDisk.filter((f) => !covered.has(f));
  assert.deepEqual(missed, [], `unregistered test files missed by run-tests.mjs:\n${missed.join('\n')}`);
});

test('anti-vacuity negative check: a synthetic unlisted deep test path is flagged as missed', () => {
  const covered = coveredTestFiles(REPO_ROOT, SEGMENTS);
  const synthetic = 'packages/core/test/deep/nested/unlisted.test.mjs';
  assert.equal(covered.has(synthetic), false, 'synthetic deep file must not falsely match single-level globs');
});

test('synthetic multi-level fixture: discovers 2/3/4-deep nested subdirs, cli-test/adapter-test, nested-only packages, and plugin/script subdirs', (t) => {
  const root = tmp(t, 'adlc-run-tests-discovery-');
  const plant = (rel) => {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, '// fixture\n');
  };

  plant('packages/alpha/test/top.test.mjs');
  plant('packages/alpha/test/a/one.test.mjs');
  plant('packages/alpha/test/a/b/two.test.mjs');
  plant('packages/alpha/test/a/b/c/three.test.mjs');
  plant('packages/alpha/cli-test/sub/deep/cli.test.mjs');
  plant('packages/alpha/adapter-test/sub/adp.test.mjs');
  plant('packages/alpha/test/helpers/helper.mjs');
  plant('packages/alpha/test/node_modules/x/ignored.test.mjs');
  plant('packages/nested-only/test/only/leaf/leaf.test.mjs');
  plant('scripts/test/sub/deep/s.test.mjs');
  plant('plugins/adlc-pi/test/sub/p.test.mjs');

  const pkgSegs = packageSegments({ packagesDir: join(root, 'packages') }).map(([name, cmd]) => [
    name,
    cmd.replaceAll(`${root.replaceAll('\\', '/')}/`, ''),
  ]);
  const extraSegs = expandNestedSegments(
    [
      ['scripts', 'node --test scripts/test/*.test.mjs'],
      ['pi', 'node --test plugins/adlc-pi/test/*.test.mjs'],
    ],
    { root }
  );
  const allSegs = [...pkgSegs, ...extraSegs];

  // Nested-only package must NOT emit an empty top-level glob that fails bash expansion.
  assert.equal(pkgSegs.some(([name]) => name === 'packages/nested-only'), false);
  assert.ok(pkgSegs.some(([name]) => name === 'packages/nested-only/only/leaf'));

  // Non-test helpers and node_modules are ignored.
  assert.equal(allSegs.some(([name]) => name.includes('helpers') || name.includes('node_modules')), false);

  // Every planted real test file (outside node_modules) is 100% covered.
  const expected = walkTestFiles(root, ['packages', 'plugins', 'scripts']);
  const covered = coveredTestFiles(root, allSegs);
  assert.deepEqual(expected.filter((f) => !covered.has(f)), []);

  // Deterministic sorted order from discoverNestedTestSubdirs.
  assert.deepEqual(
    discoverNestedTestSubdirs(join(root, 'packages/alpha/test')),
    ['a', 'a/b', 'a/b/c']
  );
});

test('autopilot AC gate preservation: spec-coverage.test.mjs runs only in autopilot AC gate', () => {
  const pass1 = SEGMENTS.find(([name]) => name === 'packages/autopilot');
  const acGate = SEGMENTS.find(([name]) => name === 'autopilot AC gate');
  assert.ok(pass1 && acGate);
  assert.ok(!pass1[1].includes('spec-coverage.test.mjs'));
  assert.ok(acGate[1].includes('packages/autopilot/test/spec-coverage.test.mjs'));
});
