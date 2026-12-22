import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRailFreezeGate } from '../lib/ci/rail-freeze.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = resolve(HERE, '../bin/rails-guard.mjs');
const REPO = resolve(HERE, '../../..');

function initRepo(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  return { dir, git };
}

test('runRailFreezeGate binds dash-prefixed --rails and --sanctioned-add values with =', (t) => {
  const { dir, git } = initRepo(t, 'rg-dash-flags-');
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(join(dir, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{
      id: 'T1',
      title: 'Dash rail',
      scope: ['src/**'],
      rails: ['--help', '-dash/**'],
      edges: [],
    }],
  }, null, 2));
  writeFileSync(join(dir, 'README.md'), 'init\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'feature');

  // Adding a new file matching a dash-prefixed ticket rail exercises both
  // --rails=<glob> and --sanctioned-add=<path>.
  mkdirSync(join(dir, '-dash'), { recursive: true });
  writeFileSync(join(dir, '-dash', 'guard.test.mjs'), 'export const ok = true;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'add dash rail file');

  const res = runRailFreezeGate({
    cwd: dir,
    base: 'main',
    env: {},
    stdio: 'pipe',
    json: true,
  });
  assert.equal(res.status, 0, JSON.stringify(res));
  assert.equal(res.railsGuard?.tool, 'rails-guard');
  assert.equal(res.railsGuard?.passed, true);
  assert.ok(
    res.railsGuard?.sanctionedAdditions?.includes('-dash/guard.test.mjs'),
    `expected sanctionedAdditions to include -dash/guard.test.mjs, got ${JSON.stringify(res.railsGuard)}`,
  );
});

test('rails-guard clean-pass advisory differs between monorepo and external consumer repos', (t) => {
  const monorepoRun = spawnSync(
    process.execPath,
    [BIN, '--base', 'HEAD', '--rails=no/such/path/**'],
    { cwd: REPO, encoding: 'utf8' },
  );
  assert.equal(monorepoRun.status, 0, monorepoRun.stderr);
  assert.match(monorepoRun.stderr, /scripts\/rails-guard-ci\.mjs/);
  assert.match(monorepoRun.stderr, /npm run preflight/);

  const { dir, git } = initRepo(t, 'rg-consumer-advisory-');
  writeFileSync(join(dir, 'a.txt'), 'ok\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  const consumerRun = spawnSync(
    process.execPath,
    [BIN, '--base', 'HEAD', '--rails=no/such/path/**'],
    { cwd: dir, encoding: 'utf8' },
  );
  assert.equal(consumerRun.status, 0, consumerRun.stderr);
  assert.equal(
    consumerRun.stderr.trim(),
    'note: CI also runs `adlc rails-guard-ci`, which is stricter (it rejects changes to existing tickets in the ticket store).',
  );
  assert.doesNotMatch(consumerRun.stderr, /scripts\/rails-guard-ci\.mjs/);
});
