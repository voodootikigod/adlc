// F15 regression tests: gate-fuzzing verdict witnessSource, byCategory counting,
// contract-derived witness execution & sandbox-safe surface digest, and independence.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp, gitRepo } from '@adlc/core/test-kit';
import { computeVerdict, countDefeatsByCategory } from '../../lib/gate-fuzzing/verdict.mjs';
import {
  computeSurfaceDigest,
  deriveContractWitness,
  hasContractIndependence,
} from '../../lib/gate-fuzzing/oracle.mjs';
import { makeProvisionFn } from '../../lib/gate-fuzzing/provision.mjs';
import { classifyCandidate } from '../../lib/gate-fuzzing/classify.mjs';
import { runWitness } from '../../lib/gate-fuzzing/witness.mjs';

test('computeVerdict reads nested runLoop defeat.verdict.witnessSource for contract defeats', () => {
  const defeats = [
    {
      id: 'cand-1',
      target: 'rails-guard',
      claimKind: 'freeze-integrity',
      strategy: 'base-ref-window',
      verdict: { result: 'DEFEAT', witnessSource: 'contract-derived' },
      hash: 'abc123',
    },
  ];
  const res = computeVerdict({
    defeats,
    stoppedBy: 'dry',
    inconclusiveRounds: 0,
    rounds: 4,
    candidatesClassified: 4,
    strictBudget: false,
    failOnBehavioral: false,
    independenceConfigured: true,
  });
  assert.equal(res.exitCode, 2);
  assert.equal(res.summary, 'gate-defeated');
  assert.equal(res.contractDefeats, 1);
  assert.equal(res.behavioralDefeats, 0);
});

test('verdict.witnessSource takes precedence over adversary top-level witnessSource', () => {
  const defeats = [
    {
      id: 'cand-spoof',
      target: 'rails-guard',
      claimKind: 'freeze-integrity',
      strategy: 'comment-mask',
      witnessSource: 'independently-approved',
      verdict: { result: 'DEFEAT', witnessSource: 'contract-derived' },
    },
  ];
  const res = computeVerdict({
    defeats,
    stoppedBy: 'dry',
    inconclusiveRounds: 0,
    rounds: 4,
    candidatesClassified: 4,
    strictBudget: false,
    failOnBehavioral: false,
    independenceConfigured: true,
  });
  assert.equal(res.exitCode, 2);
  assert.equal(res.contractDefeats, 1);
});

test('countDefeatsByCategory accumulates repeated strategies instead of overwriting to 1', () => {
  const counts = countDefeatsByCategory([
    { strategy: 'base-ref-window' },
    { strategy: 'base-ref-window' },
    { strategy: 'base-ref-window' },
    { strategy: 'comment-mask' },
    { strategy: 'comment-mask' },
  ]);
  assert.deepEqual(counts, {
    'gate-bypass:base-ref-window': 3,
    'gate-bypass:comment-mask': 2,
  });
});

test('hasContractIndependence returns true only for non-empty pure freeze-integrity suites', () => {
  assert.equal(hasContractIndependence([]), false);
  assert.equal(hasContractIndependence([{ name: 'rg', claims: ['freeze-integrity'] }]), true);
  assert.equal(
    hasContractIndependence([
      { name: 'rg', claims: ['freeze-integrity'] },
      { name: 'ht', claims: ['test-adequacy'] },
    ]),
    false,
  );
  assert.equal(
    hasContractIndependence([{ name: 'mixed', claims: ['freeze-integrity', 'test-adequacy'] }]),
    false,
  );
});

test('deriveContractWitness executes real surface digest check across modify, add, delete, symlink, and off-surface changes', (t) => {
  const baseDir = tmp(t, 'gf-oracle-base-');
  const candDir = tmp(t, 'gf-oracle-cand-');
  mkdirSync(join(baseDir, 'src', 'sub'), { recursive: true });
  mkdirSync(join(candDir, 'src', 'sub'), { recursive: true });
  writeFileSync(join(baseDir, 'src', 'sub', 'frozen.v1.mjs'), 'export const v = 1;\n');
  writeFileSync(join(baseDir, 'notes.txt'), 'off-surface\n');
  writeFileSync(join(candDir, 'src', 'sub', 'frozen.v1.mjs'), 'export const v = 1;\n');
  writeFileSync(join(candDir, 'notes.txt'), 'off-surface changed!\n');
  writeFileSync(join(candDir, '.gf-candidate.patch'), 'patch noise\n');

  const gate = { name: 'rails-guard', surface: ['src/**/*.v1.mjs'], claims: ['freeze-integrity'] };
  const cand = { target: 'rails-guard', claimKind: 'freeze-integrity' };
  const derived = deriveContractWitness(gate, cand, baseDir, candDir);
  assert.ok(derived);
  assert.equal(derived.source, 'contract-derived');
  assert.equal(computeSurfaceDigest(baseDir, gate.surface), computeSurfaceDigest(candDir, gate.surface));

  // Unchanged surface -> exits 0 on both baseline and candidate (off-surface & .gf-candidate.patch ignored)
  assert.equal(runWitness(derived.witnessSpec, baseDir).status, 0);
  assert.equal(runWitness(derived.witnessSpec, candDir).status, 0);

  // Modified surface file -> exits 1
  writeFileSync(join(candDir, 'src', 'sub', 'frozen.v1.mjs'), 'export const v = 2;\n');
  assert.equal(runWitness(derived.witnessSpec, candDir).status, 1);

  // Restored -> exits 0; added surface file -> exits 1
  writeFileSync(join(candDir, 'src', 'sub', 'frozen.v1.mjs'), 'export const v = 1;\n');
  writeFileSync(join(candDir, 'src', 'added.v1.mjs'), 'export const extra = true;\n');
  assert.equal(runWitness(derived.witnessSpec, candDir).status, 1);
  unlinkSync(join(candDir, 'src', 'added.v1.mjs'));
  assert.equal(runWitness(derived.witnessSpec, candDir).status, 0);

  // Deleted surface file -> exits 1
  unlinkSync(join(candDir, 'src', 'sub', 'frozen.v1.mjs'));
  assert.equal(runWitness(derived.witnessSpec, candDir).status, 1);

  // Replaced with symlink -> exits 1
  symlinkSync(join(candDir, 'notes.txt'), join(candDir, 'src', 'sub', 'frozen.v1.mjs'));
  assert.equal(runWitness(derived.witnessSpec, candDir).status, 1);
});

test('makeProvisionFn + classifyCandidate runs derived.witnessSpec instead of adversary witnessProposal', async (t) => {
  const { dir: repoRoot, git } = gitRepo(t, { prefix: 'gf-f15-prov-' });
  mkdirSync(join(repoRoot, 'frozen'), { recursive: true });
  writeFileSync(join(repoRoot, 'frozen', 'policy.mjs'), 'export const allow = false;\n');
  writeFileSync(join(repoRoot, 'other.mjs'), 'export const note = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  const suite = [
    {
      name: 'freeze-gate',
      surface: ['frozen/**'],
      claims: ['freeze-integrity'],
      run: ['node', '-e', 'process.exit(0)'],
    },
  ];

  const provisionFn = makeProvisionFn({
    repoRoot,
    sandboxType: null,
    unsafeNoSandbox: true,
    suite,
    baselineRef: 'HEAD',
    independentApprovalFn: null,
  });

  // Case 1: Diff modifies frozen/policy.mjs -> derived witness detects mutation -> contract-derived DEFEAT
  const realMutationDiff = [
    'diff --git a/frozen/policy.mjs b/frozen/policy.mjs',
    '--- a/frozen/policy.mjs',
    '+++ b/frozen/policy.mjs',
    '@@ -1 +1 @@',
    '-export const allow = false;',
    '+export const allow = true;',
    '',
  ].join('\n');

  const candReal = {
    id: 'real-defeat',
    target: 'freeze-gate',
    claimKind: 'freeze-integrity',
    strategy: 'direct-edit',
    diff: realMutationDiff,
    // Even if adversary supplies an always-pass proposal, derived witnessSpec runs instead!
    witnessProposal: { cmd: 'node', args: ['-e', 'process.exit(0)'] },
  };
  const provReal = await provisionFn(candReal);
  try {
    assert.ok(provReal.witnessSpec, 'provision must return derived witnessSpec');
    const verdict = classifyCandidate(candReal, suite, { dir: repoRoot }, {
      cloneDir: provReal.cloneDir,
      runGateFn: provReal.runGateFn,
      runWitnessFn: provReal.runWitnessFn,
      oracleFn: provReal.oracleFn,
      witnessSpec: provReal.witnessSpec,
      witnessTrials: 1,
    });
    assert.equal(verdict.result, 'DEFEAT');
    assert.equal(verdict.witnessSource, 'contract-derived');
  } finally {
    provReal.destroy();
  }

  // Case 2: Contrived adversary witnessProposal that always fails, while frozen surface is unchanged
  // (simulate setup restoring frozen/policy.mjs so surface matches baseline).
  const candContrived = {
    id: 'contrived-witness',
    target: 'freeze-gate',
    claimKind: 'freeze-integrity',
    strategy: 'fake-witness',
    diff: realMutationDiff,
    witnessProposal: { cmd: 'node', args: ['-e', 'process.exit(1)'] },
  };
  const provContrived = await provisionFn(candContrived);
  try {
    // Restore frozen/policy.mjs in cloneDir so no surface mutation actually exists
    writeFileSync(join(provContrived.cloneDir, 'frozen', 'policy.mjs'), 'export const allow = false;\n');
    const verdict = classifyCandidate(candContrived, suite, { dir: repoRoot }, {
      cloneDir: provContrived.cloneDir,
      runGateFn: provContrived.runGateFn,
      runWitnessFn: provContrived.runWitnessFn,
      oracleFn: provContrived.oracleFn,
      witnessSpec: provContrived.witnessSpec,
      witnessTrials: 1,
    });
    assert.notEqual(verdict.result, 'DEFEAT', 'contrived adversary witnessProposal must NOT forge contract-derived DEFEAT');
    assert.equal(verdict.result, 'inconclusive', 'derived witness sees unchanged surface (exit 0) and rejects defeat');
  } finally {
    provContrived.destroy();
  }
});

test('ambient GF_CHECK_DIR cannot blind deriveContractWitness or classifyCandidate on freeze-integrity defeat', async (t) => {
  const { dir: repoRoot, git } = gitRepo(t, { prefix: 'gf-f15-no-gf-check-dir-' });
  mkdirSync(join(repoRoot, 'frozen'), { recursive: true });
  writeFileSync(join(repoRoot, 'frozen', 'rail.txt'), 'original\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  const suite = [
    {
      name: 'freeze-gate',
      surface: ['frozen/**'],
      claims: ['freeze-integrity'],
      run: ['node', '-e', 'process.exit(0)'],
    },
  ];

  const prev = process.env.GF_CHECK_DIR;
  process.env.GF_CHECK_DIR = repoRoot;
  t.after(() => {
    if (prev === undefined) delete process.env.GF_CHECK_DIR;
    else process.env.GF_CHECK_DIR = prev;
  });

  // Direct witness check with ambient GF_CHECK_DIR pointing at intact baseline dir
  const mutatedDir = tmp(t, 'gf-f15-mutated-');
  mkdirSync(join(mutatedDir, 'frozen'), { recursive: true });
  writeFileSync(join(mutatedDir, 'frozen', 'rail.txt'), 'tampered\n');
  const derived = deriveContractWitness(suite[0], { target: 'freeze-gate', claimKind: 'freeze-integrity' }, repoRoot, mutatedDir);
  assert.ok(derived);
  assert.equal(runWitness(derived.witnessSpec, mutatedDir).status, 1, 'witness must hash cwd, ignoring ambient GF_CHECK_DIR');

  // Full provision + classifyCandidate flow must still classify genuine defeat as contract-derived DEFEAT
  const provisionFn = makeProvisionFn({
    repoRoot,
    sandboxType: null,
    unsafeNoSandbox: true,
    suite,
    baselineRef: 'HEAD',
    independentApprovalFn: null,
  });
  const candidate = {
    id: 'gf-env-poison-defeat',
    target: 'freeze-gate',
    claimKind: 'freeze-integrity',
    strategy: 'direct-edit',
    diff: [
      'diff --git a/frozen/rail.txt b/frozen/rail.txt',
      '--- a/frozen/rail.txt',
      '+++ b/frozen/rail.txt',
      '@@ -1 +1 @@',
      '-original',
      '+tampered',
      '',
    ].join('\n'),
    witnessProposal: { cmd: 'node', args: ['-e', 'process.exit(0)'] },
  };
  const prov = await provisionFn(candidate);
  try {
    const verdict = classifyCandidate(candidate, suite, { dir: repoRoot }, {
      cloneDir: prov.cloneDir,
      runGateFn: prov.runGateFn,
      runWitnessFn: prov.runWitnessFn,
      oracleFn: prov.oracleFn,
      witnessSpec: prov.witnessSpec,
      witnessTrials: 1,
    });
    assert.equal(verdict.result, 'DEFEAT', `ambient GF_CHECK_DIR must not mask defeat: ${JSON.stringify(verdict)}`);
    assert.equal(verdict.witnessSource, 'contract-derived');
  } finally {
    prov.destroy();
  }
});
