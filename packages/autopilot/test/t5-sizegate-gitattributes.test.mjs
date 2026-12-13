// NB-1 regression test: autopilot sizeGate measures real textual bytes and numstat lines
// even when .gitattributes marks files with `-diff`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import { sizeGate } from '../lib/review.mjs';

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

test('NB-1: sizeGate rejects large diff under .gitattributes *.mjs -diff and reports real line count', async (t) => {
  const repo = tmp(t, 'ap-t5-sizegate-');
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, '.gitattributes'), '*.mjs -diff\n');
  writeFileSync(join(repo, 'src', 'big.mjs'), 'export const x = 0;\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  const baseOid = git(repo, 'rev-parse', 'HEAD').trim();

  const lines = Array.from({ length: 40 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';
  writeFileSync(join(repo, 'src', 'big.mjs'), lines);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'grow');

  const ctx = {
    config: { autopilot: { reviewMaxBytes: 256 } },
    git: {
      local: async (cwd, args) => {
        const stdout = git(cwd, ...args);
        return { status: 0, stdout, stderr: '', truncated: false };
      },
    },
  };

  const res = await sizeGate({ ctx, cwd: repo, baseOid });
  assert.equal(res.ok, false, 'real textual diff bytes exceed 256 despite *.mjs -diff');
  assert.equal(res.code, 'diff-too-large');
  assert.ok(res.bytes > 800, `expected > 800 textual bytes (40 lines), got ${res.bytes}`);
  assert.equal(res.largest[0]?.path, 'src/big.mjs');
});
