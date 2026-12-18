// F16 regression tests: worktrees.mjs aborts failed rebase, merge, and revert
// without leaving REBASE_HEAD/MERGE_HEAD behind or masking original errors.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitRepo } from '@adlc/core/test-kit';
import {
  defaultGit,
  ensureIntegrationWorktree,
  createWorktree,
  mergeToIntegration,
  revertMerge,
  INTEGRATION_WORKTREE,
} from '../lib/worktrees.mjs';

test('mergeToIntegration runs rebase --abort on real rebase conflict and leaves ticket worktree clean', (t) => {
  const { dir: repo, git } = gitRepo(t, { prefix: 'fleet-rebase-abort-' });
  writeFileSync(join(repo, 'shared.txt'), 'line 1\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  const baseSha = git('rev-parse', 'HEAD').trim();

  const repoGit = defaultGit(repo);
  const integrationBranch = 'fleet/run-conflict';
  const { path: intPath } = ensureIntegrationWorktree(repo, integrationBranch, { baseSha, git: repoGit });
  const integrationGit = defaultGit(intPath);

  const wt = createWorktree(repo, 'T-CONF', { integrationBranch, git: repoGit });
  const ticketGit = defaultGit(wt.path);

  // Conflicting edits on both ticket branch and integration branch
  writeFileSync(join(wt.path, 'shared.txt'), 'ticket change\n');
  ticketGit('add', 'shared.txt');
  ticketGit('commit', '-q', '-m', 'ticket edit');

  writeFileSync(join(intPath, 'shared.txt'), 'integration change\n');
  integrationGit('add', 'shared.txt');
  integrationGit('commit', '-q', '-m', 'integration edit');

  assert.throws(
    () => mergeToIntegration({ branch: wt.branch, integrationBranch, ticketGit, integrationGit }),
  );

  // Ticket worktree must NOT be stuck mid-rebase
  const wtGitDir = ticketGit('rev-parse', '--git-dir');
  assert.equal(existsSync(join(wt.path, wtGitDir, 'rebase-merge')), false, 'rebase-merge dir must be aborted');
  assert.equal(existsSync(join(wt.path, wtGitDir, 'REBASE_HEAD')), false, 'REBASE_HEAD must not remain');
  assert.equal(ticketGit('status', '--porcelain'), '', 'ticket worktree must be clean after rebase --abort');
});

test('mergeToIntegration aborts failed merge and never masks original error if --abort throws', () => {
  const ticketCalls = [];
  const intCalls = [];

  // Rebase failure where rebase --abort also throws -> original error preserved
  assert.throws(
    () => mergeToIntegration({
      branch: 'ticket/t1',
      integrationBranch: 'fleet/run-1',
      ticketGit: (...args) => {
        ticketCalls.push(args);
        if (args[0] === 'rebase' && args[1] === '--abort') throw new Error('abort failed');
        throw new Error('original rebase conflict');
      },
      integrationGit: (...args) => {
        intCalls.push(args);
        return 'abc123';
      },
    }),
    /original rebase conflict/,
  );
  assert.deepEqual(ticketCalls, [['rebase', 'fleet/run-1'], ['rebase', '--abort']]);

  // Merge failure calls merge --abort and preserves original merge error
  const intMergeCalls = [];
  assert.throws(
    () => mergeToIntegration({
      branch: 'ticket/t2',
      integrationBranch: 'fleet/run-2',
      ticketGit: () => '',
      integrationGit: (...args) => {
        intMergeCalls.push(args);
        if (args[0] === 'rev-parse') return 'pre123';
        if (args[0] === 'merge' && args[1] === '--abort') throw new Error('merge abort failed');
        throw new Error('original merge conflict');
      },
    }),
    /original merge conflict/,
  );
  assert.deepEqual(intMergeCalls, [
    ['rev-parse', 'fleet/run-2'],
    ['merge', '--no-ff', '--no-edit', 'ticket/t2'],
    ['merge', '--abort'],
  ]);
});

test('revertMerge calls revert --abort when git revert fails', () => {
  const calls = [];
  const res = revertMerge('/repo', 'fleet/run-1', { mergeSha: 'm1', preMergeSha: 'p0' }, (...args) => {
    calls.push(args);
    if (args[0] === 'rev-parse') return 'moved-head';
    if (args[0] === 'revert' && args[1] === '--no-edit') throw new Error('revert conflict');
    return '';
  });
  assert.equal(res.method, 'refused');
  assert.equal(res.ok, false);
  assert.ok(calls.some((c) => c[0] === 'revert' && c[1] === '--abort'));
  assert.ok(INTEGRATION_WORKTREE.includes('fleet-integration'));
});
