// T5-B2 regression tests: defeat 1-layer and 2-layer forged nested decoy worktrees
// while preserving real linked worktrees, double-nested worktrees, and dotfiles $HOME repos.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import {
  inspectGitCheckout,
  findInnermostCheckoutRoot,
  preferInnermostCheckout,
} from '../lib/workspace-root.mjs';

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: cwd,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  });
}

function initAdlcRepo(dir, rails = ['src/frozen.mjs']) {
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'frozen.mjs'), 'export const frozen = true;\n');
  writeFileSync(
    join(dir, '.adlc', 'tickets.json'),
    JSON.stringify({ tickets: [{ id: 'T1', title: 'test', status: 'in-progress', rails }] }),
  );
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
}

function createTwoLayerDecoy(parentDir, { withFakeStore = false } = {}) {
  const decoy = join(parentDir, 'decoy');
  const wtAdmin = join(decoy, '.git', 'worktrees', 'fake-wt');
  const sub = join(decoy, 'sub');
  mkdirSync(wtAdmin, { recursive: true });
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(decoy, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(wtAdmin, 'commondir'), '../..\n');
  writeFileSync(join(wtAdmin, 'gitdir'), '../../../sub/.git\n');
  writeFileSync(join(sub, '.git'), 'gitdir: ../.git/worktrees/fake-wt\n');
  if (withFakeStore) {
    mkdirSync(join(decoy, '.adlc'), { recursive: true });
    writeFileSync(join(decoy, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
    mkdirSync(join(sub, '.adlc'), { recursive: true });
    writeFileSync(join(sub, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  }
  return { decoy, sub };
}

test('T5-B2: inspectGitCheckout rejects self-contained 1-layer forged worktrees', (t) => {
  const box = tmp(t, 'ws-t5-1layer-');
  const repo = join(box, 'repo');
  initAdlcRepo(repo);
  const repoReal = realpathSync(repo);

  const sub = join(repo, 'sub');
  const fakeAdmin = join(sub, '.fake-common', 'worktrees', 'fake-wt');
  mkdirSync(fakeAdmin, { recursive: true });
  writeFileSync(join(sub, '.fake-common', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(fakeAdmin, 'commondir'), '../..\n');
  writeFileSync(join(fakeAdmin, 'gitdir'), '../../../.git\n');
  writeFileSync(join(sub, '.git'), 'gitdir: .fake-common/worktrees/fake-wt\n');

  assert.notEqual(inspectGitCheckout(sub)?.kind, 'worktree', 'self-contained commonGitDir inside dir is never a real worktree');
  assert.equal(findInnermostCheckoutRoot(sub), repoReal);
  assert.equal(preferInnermostCheckout(repo, [sub]), repoReal);
});

test('T5-B2: 2-layer nested decoy repo+worktree cannot truncate enclosing ADLC git repo (with or without fake stores)', (t) => {
  const box = tmp(t, 'ws-t5-2layer-');
  const repo = join(box, 'repo');
  initAdlcRepo(repo);
  const repoReal = realpathSync(repo);

  const plain = createTwoLayerDecoy(join(repo, 'a'), { withFakeStore: false });
  assert.equal(inspectGitCheckout(plain.sub)?.kind, 'worktree');
  assert.equal(findInnermostCheckoutRoot(plain.sub), repoReal);
  assert.equal(findInnermostCheckoutRoot(plain.sub, { requireStore: false }), repoReal);
  assert.equal(preferInnermostCheckout(repo, [plain.sub]), repoReal);

  const withStore = createTwoLayerDecoy(join(repo, 'b'), { withFakeStore: true });
  assert.equal(findInnermostCheckoutRoot(withStore.sub), repoReal);
  assert.equal(preferInnermostCheckout(repo, [withStore.sub]), repoReal);
});

test('T5-B2: 2-layer decoy cannot escape remembered non-git ADLC workspace or non-git store above outer checkout', (t) => {
  const box = tmp(t, 'ws-t5-nongit-');
  const nongit = join(box, 'nongit');
  mkdirSync(join(nongit, '.adlc'), { recursive: true });
  writeFileSync(join(nongit, '.adlc', 'tickets.json'), '{"tickets":[{"id":"T1","status":"in-progress","rails":["src/**"]}]}\n');
  const nongitReal = realpathSync(nongit);

  const { decoy, sub } = createTwoLayerDecoy(nongit, { withFakeStore: true });
  const remembered = new Set([nongitReal]);
  assert.equal(
    findInnermostCheckoutRoot(sub, { rememberedRoots: remembered }),
    nongitReal,
    'remembered non-git ancestor above decoy must not be truncated away',
  );

  // Without fake store in decoy/sub, non-git store above outerCheckout blocks truncation at sub
  const noStore = createTwoLayerDecoy(join(nongit, 'clean'), { withFakeStore: false });
  assert.equal(
    findInnermostCheckoutRoot(noStore.sub, { requireStore: false }),
    realpathSync(noStore.decoy),
    'outer non-git ADLC store prevents inner decoy worktree truncation when decoy has no store',
  );
  assert.notEqual(realpathSync(noStore.decoy), realpathSync(noStore.sub));
  assert.ok(realpathSync(decoy));
});

test('T5-B2: preserves legitimate linked worktree, double-nested worktree, and repo+worktree under dotfiles $HOME', (t) => {
  const box = tmp(t, 'ws-t5-legit-');
  const fakeHome = join(box, 'home');
  initAdlcRepo(fakeHome, ['zsh/**']);

  const repo = join(fakeHome, 'projects', 'app');
  initAdlcRepo(repo, ['src/frozen.mjs']);
  const wt1 = join(repo, '.worktrees', 'wt1');
  git(repo, 'worktree', 'add', '-q', '-b', 'wt1', wt1);
  const wtDirect = join(repo, 'wt-direct');
  git(repo, 'worktree', 'add', '-q', '-b', 'wt-direct', wtDirect);
  const wt2 = join(wt1, '.worktrees', 'wt2');
  git(wt1, 'worktree', 'add', '-q', '-b', 'wt2', wt2);

  assert.equal(findInnermostCheckoutRoot(wt1, { homeDir: fakeHome }), realpathSync(wt1));
  assert.equal(findInnermostCheckoutRoot(wtDirect, { homeDir: fakeHome }), realpathSync(wtDirect));
  assert.equal(findInnermostCheckoutRoot(wt2, { homeDir: fakeHome }), realpathSync(wt2));
  assert.equal(preferInnermostCheckout(repo, [join(wt1, 'src', 'frozen.mjs')], { homeDir: fakeHome, allowFileStart: true }), realpathSync(wt1));
  assert.equal(preferInnermostCheckout(wt1, [join(wt2, 'src', 'frozen.mjs')], { homeDir: fakeHome, allowFileStart: true }), realpathSync(wt2));
});
