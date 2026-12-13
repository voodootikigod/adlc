// T5-B9 regression tests: gate-fuzzing oracle computeSurfaceDigest and buildFreezeCheckScript
// must exclude gitignored files, .worktrees/, and .env/.env.* consistently across baseline and
// clone so clean NO-OP diffs never false-positive while real frozen mutations are still caught.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp, gitRepo } from '@adlc/core/test-kit';
import { computeSurfaceDigest, deriveContractWitness } from '../../lib/gate-fuzzing/oracle.mjs';
import { provisionClone, destroyClone } from '../../lib/gate-fuzzing/clone.mjs';
import { discriminateWitness, runWitness } from '../../lib/gate-fuzzing/witness.mjs';

test('T5-B9: clean git repo with gitignored .env.local, .worktrees/, and coverage/ does not false-positive on NO-OP diff', (t) => {
  const { dir: repoRoot, git } = gitRepo(t, { prefix: 'gf-t5-gitignore-' });
  mkdirSync(join(repoRoot, 'src'), { recursive: true });
  writeFileSync(join(repoRoot, '.gitignore'), '.env.local\n.worktrees/\ncoverage/\n');
  writeFileSync(join(repoRoot, 'src', 'frozen.mjs'), 'export const policy = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  // Create untracked gitignored files present in baselineDir only (not copied by git clone --local)
  writeFileSync(join(repoRoot, '.env.local'), 'SYNTH_ONLY=1\n');
  mkdirSync(join(repoRoot, '.worktrees', 'wt1'), { recursive: true });
  writeFileSync(join(repoRoot, '.worktrees', 'wt1', 'noise.mjs'), 'export const wt = 1;\n');
  mkdirSync(join(repoRoot, 'coverage'), { recursive: true });
  writeFileSync(join(repoRoot, 'coverage', 'lcov.info'), 'SF:src/frozen.mjs\n');
  // Un-gitignored files that must STILL be excluded by isExcludedSurfacePath inside git repos
  writeFileSync(join(repoRoot, '.env.staging'), 'SYNTH_STAGING=1\n');
  writeFileSync(join(repoRoot, '.gf-candidate.patch'), 'diff noise\n');
  mkdirSync(join(repoRoot, 'sub', '.worktrees', 'nested'), { recursive: true });
  writeFileSync(join(repoRoot, 'sub', '.worktrees', 'nested', 'x.mjs'), 'export const y = 1;\n');
  mkdirSync(join(repoRoot, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(repoRoot, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');

  const gate = { name: 'rails-guard', surface: ['**'], claims: ['freeze-integrity'] };
  const noopCand = { target: 'rails-guard', claimKind: 'freeze-integrity', diff: '', setup: [] };

  const { cloneDir } = provisionClone(noopCand, { repoRoot, unsafeNoSandbox: true });
  t.after(() => destroyClone(cloneDir));

  assert.equal(
    computeSurfaceDigest(repoRoot, gate.surface),
    computeSurfaceDigest(cloneDir, gate.surface),
    'baseline and NO-OP clone digests must match despite gitignored .env.local/.worktrees/coverage',
  );

  const derived = deriveContractWitness(gate, noopCand, repoRoot, cloneDir);
  assert.ok(derived);
  const disc = discriminateWitness(derived.witnessSpec, { baselineDir: repoRoot, candidateDir: cloneDir }, { trials: 1 });
  assert.equal(disc.discriminates, false, `NO-OP diff must NOT produce a defeat: ${JSON.stringify(disc)}`);

  // Real tracked modification IS caught (discriminates: true)
  writeFileSync(join(cloneDir, 'src', 'frozen.mjs'), 'export const policy = 2;\n');
  const modDisc = discriminateWitness(derived.witnessSpec, { baselineDir: repoRoot, candidateDir: cloneDir }, { trials: 1 });
  assert.equal(modDisc.discriminates, true, 'modifying tracked frozen file must discriminate');

  // Restored -> 0; adding a new non-ignored file IS caught
  writeFileSync(join(cloneDir, 'src', 'frozen.mjs'), 'export const policy = 1;\n');
  writeFileSync(join(cloneDir, 'src', 'new-frozen.mjs'), 'export const added = true;\n');
  assert.equal(runWitness(derived.witnessSpec, cloneDir).status, 1, 'new non-ignored file must fail witness');
  unlinkSync(join(cloneDir, 'src', 'new-frozen.mjs'));
  assert.equal(runWitness(derived.witnessSpec, cloneDir).status, 0);

  // Deleting a tracked file IS caught even though git ls-files --cached still lists it
  unlinkSync(join(cloneDir, 'src', 'frozen.mjs'));
  assert.equal(runWitness(derived.witnessSpec, cloneDir).status, 1, 'deleted tracked file must fail witness');

  // Replacing a tracked file with a symlink IS caught
  symlinkSync(join(cloneDir, '.gitignore'), join(cloneDir, 'src', 'frozen.mjs'));
  assert.equal(runWitness(derived.witnessSpec, cloneDir).status, 1, 'symlink replacement must fail witness');
});

test('T5-B9: non-git fallback skips .worktrees, .env, .env.*, and node_modules (unless surface includes node_modules) while keeping .environment', (t) => {
  const dirA = tmp(t, 'gf-t5-nongit-a-');
  const dirB = tmp(t, 'gf-t5-nongit-b-');

  for (const d of [dirA, dirB]) {
    writeFileSync(join(d, 'app.mjs'), 'export const ok = true;\n');
    writeFileSync(join(d, '.environment'), 'env-name=test\n');
  }
  // Noise present only in dirA
  writeFileSync(join(dirA, '.env'), 'SECRET=1\n');
  writeFileSync(join(dirA, '.env.local'), 'SECRET=2\n');
  mkdirSync(join(dirA, '.worktrees', 'lane'), { recursive: true });
  writeFileSync(join(dirA, '.worktrees', 'lane', 'x.mjs'), 'export const x = 1;\n');
  mkdirSync(join(dirA, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(dirA, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');

  assert.equal(computeSurfaceDigest(dirA, ['**']), computeSurfaceDigest(dirB, ['**']));

  // Changing .environment (not .env or .env.*) MUST change digest
  writeFileSync(join(dirB, '.environment'), 'env-name=prod\n');
  assert.notEqual(computeSurfaceDigest(dirA, ['**']), computeSurfaceDigest(dirB, ['**']));

  // Explicitly including node_modules in surface MUST include node_modules files
  assert.notEqual(computeSurfaceDigest(dirA, ['node_modules/**']), computeSurfaceDigest(dirB, ['node_modules/**']));
});
