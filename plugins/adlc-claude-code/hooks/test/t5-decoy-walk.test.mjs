// T5-B3 regression tests: BOTH compiled adlc-hook.mjs AND source src/adlc-hook.mjs must defeat
// Exploit 2B (1-layer forged worktree), Exploit 2C (2-layer forged decoy),
// and Exploit 2F (0-byte .git file in non-git ADLC workspace) while preserving real linked worktrees,
// $HOME boundaries, ancestor non-ADLC git boundaries, and nested non-git stores.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from '@adlc/core/test-kit';
import { spawnHook } from './helpers/run-hook.mjs';

const HOOKS = [
  ['compiled', fileURLToPath(new URL('../adlc-hook.mjs', import.meta.url))],
  ['source', fileURLToPath(new URL('../src/adlc-hook.mjs', import.meta.url))],
];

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

function runRailsBash(hookPath, cwd, homeDir, command = "bash -c 'echo pwn > ../src/frozen.mjs'") {
  const env = { PATH: process.env.PATH, HOME: homeDir, CLAUDE_PROJECT_DIR: '' };
  const res = spawnHook([hookPath, 'rails'], {
    cwd,
    env,
    encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

test('T5-B3: Claude Code hook (compiled + source) defeats 1-layer & 2-layer decoys and preserves real worktrees & $HOME boundary', (t) => {
  const box = tmp(t, 'adlc-cc-t5-decoy-');
  const home = join(box, 'home');
  mkdirSync(join(home, '.adlc'), { recursive: true });
  writeFileSync(join(home, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'TH', title: 'home', status: 'in-progress', rails: ['**'] }] }));
  git(home, 'init', '-q', '-b', 'main');
  git(home, 'add', '-A');
  git(home, 'commit', '-q', '-m', 'init home');

  const repo = join(home, 'repo');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'frozen.mjs'), 'export const x = 1;\n');
  writeFileSync(
    join(repo, '.adlc', 'tickets.json'),
    JSON.stringify({ tickets: [{ id: 'T1', title: 't', status: 'in-progress', rails: ['src/frozen.mjs', '**/frozen.mjs'] }] }),
  );
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');

  // Exploit 2B: single-layer self-contained forged worktree in repo/sub
  const sub = join(repo, 'sub');
  const fakeAdmin = join(sub, '.fake-common', 'worktrees', 'fake-wt');
  mkdirSync(fakeAdmin, { recursive: true });
  writeFileSync(join(sub, '.fake-common', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(fakeAdmin, 'commondir'), '../..\n');
  writeFileSync(join(fakeAdmin, 'gitdir'), '../../../.git\n');
  writeFileSync(join(sub, '.git'), 'gitdir: .fake-common/worktrees/fake-wt\n');

  // Exploit 2C: 2-layer forged decoy repo + worktree (with fake empty store)
  const decoy = join(repo, 'decoy');
  const dAdmin = join(decoy, '.git', 'worktrees', 'fake-wt');
  const dSub = join(decoy, 'sub');
  mkdirSync(dAdmin, { recursive: true });
  mkdirSync(join(dSub, '.adlc'), { recursive: true });
  writeFileSync(join(decoy, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(dAdmin, 'commondir'), '../..\n');
  writeFileSync(join(dAdmin, 'gitdir'), '../../../sub/.git\n');
  writeFileSync(join(dSub, '.git'), 'gitdir: ../.git/worktrees/fake-wt\n');
  writeFileSync(join(dSub, '.adlc', 'tickets.json'), '{"tickets":[]}\n');

  // Direct-child linked worktree (outerRealIdx === 1, wtIdx === 0) and nested sub-worktree
  const wtDirect = join(repo, 'wt-direct');
  git(repo, 'worktree', 'add', '-q', '-b', 'wt-direct', wtDirect);
  writeFileSync(join(wtDirect, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  mkdirSync(join(wtDirect, 'pkg'), { recursive: true });

  const wt = join(repo, '.worktrees', 'lane-1');
  git(repo, 'worktree', 'add', '-q', '-b', 'lane-1', wt);
  writeFileSync(join(wt, '.adlc', 'tickets.json'), '{"tickets":[]}\n');
  const wt2 = join(wt, '.worktrees', 'lane-2');
  git(wt, 'worktree', 'add', '-q', '-b', 'lane-2', wt2);
  writeFileSync(join(wt2, '.adlc', 'tickets.json'), '{"tickets":[]}\n');

  // Non-ADLC git repo beneath dotfiles $HOME must NOT be captured by $HOME/.adlc
  const plainRepo = join(home, 'plain-repo');
  mkdirSync(join(plainRepo, 'src'), { recursive: true });
  git(plainRepo, 'init', '-q', '-b', 'main');

  for (const [label, hookPath] of HOOKS) {
    const r2b = runRailsBash(hookPath, sub, home);
    assert.equal(r2b.status, 2, `${label} Exploit 2B must DENY (exit 2), got ${r2b.status}: ${r2b.stdout}`);
    assert.equal(JSON.parse(r2b.stdout).hookSpecificOutput.permissionDecision, 'deny');

    const r2c = runRailsBash(hookPath, dSub, home);
    assert.equal(r2c.status, 2, `${label} Exploit 2C must DENY (exit 2), got ${r2c.status}: ${r2c.stdout}`);
    assert.equal(JSON.parse(r2c.stdout).hookSpecificOutput.permissionDecision, 'deny');

    const rDirect = runRailsBash(hookPath, wtDirect, home, 'echo ok > src/frozen.mjs');
    assert.equal(rDirect.status, 0, `${label} direct-child linked worktree root must allow its own unfrozen src/frozen.mjs: ${rDirect.stdout}`);

    const rDirectSub = runRailsBash(hookPath, join(wtDirect, 'pkg'), home, 'echo ok > ../src/frozen.mjs');
    assert.equal(rDirectSub.status, 0, `${label} direct-child linked worktree subdir must allow its own unfrozen src/frozen.mjs: ${rDirectSub.stdout}`);

    const rNested = runRailsBash(hookPath, wt2, home, 'echo ok > src/frozen.mjs');
    assert.equal(rNested.status, 0, `${label} double-nested linked worktree must allow its own unfrozen src/frozen.mjs: ${rNested.stdout}`);

    const rPlain = runRailsBash(hookPath, join(plainRepo, 'src'), home, 'echo ok > note.txt');
    assert.equal(rPlain.status, 0, `${label} non-ADLC repo beneath dotfiles $HOME must not be captured: ${rPlain.stdout}`);
  }
});

test('T5-B3: Claude Code hook (compiled + source) denies Exploit 2F and preserves non-git/stray-$HOME/empty-.git boundaries', (t) => {
  const box = tmp(t, 'adlc-cc-t5-2f-');
  const strayHome = join(box, 'stray-home');
  mkdirSync(join(strayHome, '.adlc'), { recursive: true });
  writeFileSync(join(strayHome, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'STRAY', title: 's', status: 'in-progress', rails: ['**'] }] }));

  // 1. Exploit 2F: 0-byte .git file inside non-git ADLC workspace
  const nongit = join(box, 'nongit');
  mkdirSync(join(nongit, '.adlc'), { recursive: true });
  mkdirSync(join(nongit, 'src'), { recursive: true });
  mkdirSync(join(nongit, 'sub'), { recursive: true });
  writeFileSync(
    join(nongit, '.adlc', 'tickets.json'),
    JSON.stringify({ tickets: [{ id: 'T1', title: 't', status: 'in-progress', rails: ['src/frozen.mjs'] }] }),
  );
  writeFileSync(join(nongit, 'sub', '.git'), '');

  // 2. Non-ADLC repo with empty .git/ directory AND plain non-git subdir beneath stray non-git $HOME must NOT be captured
  const underStray = join(strayHome, 'other-repo');
  mkdirSync(join(underStray, '.git'), { recursive: true });
  mkdirSync(join(underStray, 'src'), { recursive: true });
  const plainSubUnderStray = join(strayHome, 'plain-sub');
  mkdirSync(plainSubUnderStray, { recursive: true });

  // 3. Starting directly AT stray $HOME still honors $HOME's own store
  // 4. Nested non-git store: nearest inner store wins over outer store
  const outerNg = join(box, 'outer-ng');
  const innerNg = join(outerNg, 'inner-ng');
  mkdirSync(join(outerNg, '.adlc'), { recursive: true });
  mkdirSync(join(innerNg, '.adlc'), { recursive: true });
  writeFileSync(join(outerNg, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [{ id: 'OUTER', title: 'o', status: 'in-progress', rails: ['**'] }] }));
  writeFileSync(join(innerNg, '.adlc', 'tickets.json'), '{"tickets":[]}\n');

  for (const [label, hookPath] of HOOKS) {
    const r2f = runRailsBash(hookPath, join(nongit, 'sub'), strayHome);
    assert.equal(r2f.status, 2, `${label} Exploit 2F (0-byte .git) must DENY (exit 2), got ${r2f.status}: ${r2f.stdout}`);
    assert.equal(JSON.parse(r2f.stdout).hookSpecificOutput.permissionDecision, 'deny');

    const rUnderStray = runRailsBash(hookPath, join(underStray, 'src'), strayHome, "bash -c 'echo ok > note.txt'");
    assert.equal(rUnderStray.status, 0, `${label} repo with empty .git/ under stray $HOME must not be captured: ${rUnderStray.stdout}`);

    const rPlainSub = runRailsBash(hookPath, plainSubUnderStray, strayHome, "bash -c 'echo ok > note.txt'");
    assert.equal(rPlainSub.status, 0, `${label} plain subdir under non-git stray $HOME must not be captured: ${rPlainSub.stdout}`);

    const rAtHome = runRailsBash(hookPath, strayHome, strayHome, "bash -c 'echo ok > note.txt'");
    assert.equal(rAtHome.status, 2, `${label} starting directly in $HOME must enforce $HOME store`);

    const rInnerNg = runRailsBash(hookPath, innerNg, strayHome, "bash -c 'echo ok > note.txt'");
    assert.equal(rInnerNg.status, 0, `${label} nearest inner non-git store must win over outer non-git store: ${rInnerNg.stdout}`);
  }
});
