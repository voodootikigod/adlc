import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveRevision, sha256 } from '@adlc/core';
import { gitRepo, tmp } from '@adlc/core/test-kit';
import { appendManifestEntry } from '@adlc/gate-manifest';
import { loadTicketSnapshot } from '@adlc/tickets';
import { assertPhase, requirementsForPhase } from '../lib/assertions.mjs';
import { recordAcceptancePacket } from '../lib/acceptance.mjs';
import { resolveRunnerDirAndCwd } from '../lib/p5-evidence.mjs';

function makeRepo(t) {
  const cwd = gitRepo(t, { prefix: 'adlc-runner-f12-' }).dir;
  const dir = join(cwd, '.adlc');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(cwd, 'src'), { recursive: true });
  writeFileSync(join(cwd, 'src', 'app.mjs'), 'export const v = 1;\n');
  writeFileSync(join(dir, 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 'Test ticket', scope: ['src/**'], rails: [], edges: [] }],
  }));
  execFileSync('git', ['add', '-A'], { cwd });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd });
  const snap = loadTicketSnapshot({ root: cwd });
  return { cwd, dir, ticketHash: snap.ticketHashes.T1, storeHash: snap.hash };
}

function recordFullP5({ cwd, dir, ticketHash, storeHash, relativePaths = false }) {
  const transcriptRel = '.adlc/p5-transcript.txt';
  const promptRel = '.adlc/p5-prompt.txt';
  const inputsRel = '.adlc/p5-inputs.txt';
  const transcriptContent = 'ticket: T1\nFull substantive P5 transcript content for runner verification.\n';
  const promptContent = 'p5 prompt body\n';
  const inputsContent = 'p5 inputs body\n';
  writeFileSync(join(cwd, transcriptRel), transcriptContent);
  writeFileSync(join(cwd, promptRel), promptContent);
  writeFileSync(join(cwd, inputsRel), inputsContent);

  const ignorePaths = [
    join(dir, 'manifest.jsonl'),
    join(dir, 'manifest.lock'),
    join(dir, 'manifest.d'),
    join(dir, 'tickets.json'),
    join(cwd, transcriptRel),
    join(cwd, promptRel),
    join(cwd, inputsRel),
  ];
  const rev = resolveRevision({ cwd, ignorePaths });
  const tPath = relativePaths ? transcriptRel : join(cwd, transcriptRel);
  const pPath = relativePaths ? promptRel : join(cwd, promptRel);
  const iPath = relativePaths ? inputsRel : join(cwd, inputsRel);
  const tHash = sha256(Buffer.from(transcriptContent));
  const pHash = sha256(Buffer.from(promptContent));
  const iHash = sha256(Buffer.from(inputsContent));

  const lenses = ['security', 'correctness', 'tests'];
  lenses.forEach((lens, idx) => {
    appendManifestEntry({ type: 'p5-dry-pass', ticket: 'T1', revision: rev, lens, consecutiveDry: idx + 1 }, dir, { cwd, key: null });
    appendManifestEntry({ type: 'p5-pass-completed', ticket: 'T1', revision: rev, lens, dry: true }, dir, { cwd, key: null });
  });
  appendManifestEntry({
    type: 'p5-complete',
    ticket: 'T1',
    revision: rev,
    consecutiveDry: 3,
    dryLenses: lenses,
    provenance: { reviewer: 'codex', command: 'adlc-prosecute' },
    transcript: { path: tPath, hash: tHash },
    reviewPacket: {
      cleanWorktree: rev,
      prompt: { path: pPath, hash: pHash },
      inputs: { path: iPath, hash: iHash },
    },
    ticketHash,
    storeHash,
    bindingScope: 'ticket',
  }, dir, { cwd, key: null });
  return { rev, transcriptRel, promptRel, inputsRel };
}

describe('F12 runner evidence & contract hardening', () => {
  it('resolves relative P5 and P6 evidence paths against cwd (not process.cwd()) and detects tampering', (t) => {
    const { cwd, dir, ticketHash, storeHash } = makeRepo(t);
    assert.notEqual(cwd, process.cwd());

    const { rev, transcriptRel } = recordFullP5({ cwd, dir, ticketHash, storeHash, relativePaths: true });
    const p5Ok = assertPhase('p5', { dir: '.adlc', ticket: 'T1', cwd });
    assert.equal(p5Ok.ok, true, JSON.stringify(p5Ok.errors));

    writeFileSync(join(cwd, '.adlc', 'packet.json'), JSON.stringify({ summary: 'accepted' }));
    writeFileSync(join(cwd, '.adlc', 'before.json'), JSON.stringify({ state: 'before' }));
    writeFileSync(join(cwd, '.adlc', 'after.json'), JSON.stringify({ state: 'after' }));
    const acc = recordAcceptancePacket({
      key: null,
      dir: '.adlc',
      ticket: 'T1',
      packet: '.adlc/packet.json',
      before: '.adlc/before.json',
      after: '.adlc/after.json',
      cwd,
    });
    assert.equal(acc.ok, true, JSON.stringify(acc.errors));

    const p6Ok = assertPhase('p6', { dir: '.adlc', ticket: 'T1', cwd });
    assert.equal(p6Ok.ok, true, JSON.stringify(p6Ok.errors));

    // Tampering relative transcript fails with hash-changed error
    writeFileSync(join(cwd, transcriptRel), 'tampered transcript\n');
    const p5Tampered = assertPhase('p5', { dir: '.adlc', ticket: 'T1', cwd, revision: rev });
    assert.equal(p5Tampered.ok, false);
    assert.match(p5Tampered.errors[0], /transcript hash changed/);
  });

  it('uses severity-aware findingIdentity so a low-severity kill cannot clear a critical/high finding', (t) => {
    const { cwd, dir, ticketHash, storeHash } = makeRepo(t);
    const findingBase = {
      id: 'F1',
      file: 'src/app.mjs',
      line_start: 1,
      line_end: 1,
      category: 'security',
      claim: 'injection',
      evidence: 'line 1',
    };

    const { rev } = recordFullP5({ cwd, dir, ticketHash, storeHash });
    // Put open critical finding BEFORE a new p5-complete, with a downgraded low-severity kill
    appendManifestEntry({ type: 'p5-finding-verified', ticket: 'T1', revision: rev, finding: { ...findingBase, severity: 'critical' } }, dir, { cwd, key: null });
    appendManifestEntry({ type: 'p5-finding-killed', ticket: 'T1', revision: rev, finding: { ...findingBase, severity: 'low' } }, dir, { cwd, key: null });
    const { rev: rev2 } = recordFullP5({ cwd, dir, ticketHash, storeHash });
    assert.equal(rev2, rev);

    const p5Rejected = assertPhase('p5', { dir, ticket: 'T1', cwd, revision: rev });
    assert.equal(p5Rejected.ok, false);
    assert.match(p5Rejected.errors.join('\n'), /unresolved p5-finding-verified F1/);

    // Matching severity kill heals it
    appendManifestEntry({ type: 'p5-finding-killed', ticket: 'T1', revision: rev, finding: { ...findingBase, severity: 'critical' } }, dir, { cwd, key: null });
    recordFullP5({ cwd, dir, ticketHash, storeHash });
    const p5Healed = assertPhase('p5', { dir, ticket: 'T1', cwd, revision: rev });
    assert.equal(p5Healed.ok, true, JSON.stringify(p5Healed.errors));
  });

  it('rejects failing/unpassed parallax verdicts and executionWitnessed: false, and heals on passing follow-up', (t) => {
    const { cwd, dir } = makeRepo(t);
    writeFileSync(join(cwd, 'spec.md'), '# Spec\n');
    const specHash = sha256(Buffer.from('# Spec\n'));
    appendManifestEntry({
      gate: 'spec-lint',
      ticket: 'T1',
      data: { spec: 'spec.md', verified: true, errors: 0 },
      files: { 'spec.md': specHash },
    }, dir, { cwd, key: null });
    appendManifestEntry({
      gate: 'premortem',
      ticket: 'T1',
      data: { spec: 'spec.md', executionWitnessed: true },
      files: { 'spec.md': specHash },
    }, dir, { cwd, key: null });
    appendManifestEntry({
      gate: 'spec-approval',
      ticket: 'T1',
      data: {
        approver: 'alice',
        verdict: 'approved',
        rounds: 1,
        questions: 2,
        sources: ['spec-lint', 'premortem'],
        unresolved: 0,
        spec: 'spec.md',
        spec_hash: specHash,
      },
      files: { 'spec.md': specHash },
    }, dir, { cwd, key: null });

    const badPayloads = [
      { executionWitnessed: true, gate: false },
      { executionWitnessed: true, gate: 'fail' },
      { executionWitnessed: true, gate: 'blocked' },
      { executionWitnessed: true, pass: false },
      { executionWitnessed: true, passed: false },
      { executionWitnessed: true, ok: false },
      { executionWitnessed: true, equivalent: false },
      { executionWitnessed: true, blocked: true },
      { executionWitnessed: true, verdict: 'fail' },
      { executionWitnessed: true, verdict: 'ambiguous' },
      { executionWitnessed: true, verdict: '{"passed":false}' },
      { executionWitnessed: true, status: 'needs-attention' },
      { executionWitnessed: true, score: 0.6, threshold: 0.25 },
      { executionWitnessed: false, usage: { provider: 'anthropic' } },
    ];
    for (const data of badPayloads) {
      appendManifestEntry({ gate: 'parallax', ticket: 'T1', data }, dir, { cwd, key: null });
      const res = assertPhase('p1', { dir, ticket: 'T1', cwd, track: 'architectural' });
      assert.equal(res.ok, false, `expected rejection for ${JSON.stringify(data)}`);
    }

    appendManifestEntry({ gate: 'parallax', ticket: 'T1', data: { executionWitnessed: true, gate: true, score: 0.1, threshold: 0.25 } }, dir, { cwd, key: null });
    const healed = assertPhase('p1', { dir, ticket: 'T1', cwd, track: 'architectural' });
    assert.equal(healed.ok, true, JSON.stringify(healed.errors));
  });

  it('enforces P3 rail-audit (with legacy clean hollow-test bridge) and checks post-P4/P5 hollow-test survivors', (t) => {
    assert.deepEqual(requirementsForPhase('p3'), ['rails-red', 'rail-audit', 'rails-frozen']);

    const { cwd, dir, ticketHash, storeHash } = makeRepo(t);
    appendManifestEntry({ gate: 'rails-red', ticket: 'T1' }, dir, { cwd, key: null });
    appendManifestEntry({ gate: 'rails-frozen', ticket: 'T1' }, dir, { cwd, key: null });
    appendManifestEntry({ gate: 'rail-audit', ticket: 'T1', data: { ok: false, violations: [{ reason: 'missing-assertions' }] } }, dir, { cwd, key: null });
    const failAudit = assertPhase('p3', { dir, ticket: 'T1', cwd });
    assert.equal(failAudit.ok, false);
    assert.match(failAudit.errors[0], /rail-audit/);

    // NB-C2-I4-1: P1/P3 parity — reject data.pass === false, latest.pass === false, latest.passed === false
    for (const badEntry of [
      { gate: 'rail-audit', ticket: 'T1', data: { pass: false, violations: [] } },
      { gate: 'rail-audit', ticket: 'T1', pass: false, data: { violations: [] } },
      { gate: 'rail-audit', ticket: 'T1', passed: false, data: { violations: [] } },
    ]) {
      appendManifestEntry(badEntry, dir, { cwd, key: null });
      const badRes = assertPhase('p3', { dir, ticket: 'T1', cwd });
      assert.equal(badRes.ok, false, `expected rejection for ${JSON.stringify(badEntry)}`);
      assert.match(badRes.errors[0], /rail-audit/);
    }

    appendManifestEntry({ gate: 'rail-audit', ticket: 'T1', data: { ok: true, pass: true, audited: 1, violations: [] } }, dir, { cwd, key: null });
    assert.equal(assertPhase('p3', { dir, ticket: 'T1', cwd }).ok, true);

    // Legacy clean hollow-test still satisfies P3, while surviving mutants fail P3/P4/P5
    const { cwd: c2, dir: d2, ticketHash: th2, storeHash: sh2 } = makeRepo(t);
    appendManifestEntry({ gate: 'rails-red', ticket: 'T1' }, d2, { cwd: c2, key: null });
    appendManifestEntry({ gate: 'rails-frozen', ticket: 'T1' }, d2, { cwd: c2, key: null });
    appendManifestEntry({ gate: 'hollow-test', ticket: 'T1', data: { survived: 0 } }, d2, { cwd: c2, key: null });
    assert.equal(assertPhase('p3', { dir: d2, ticket: 'T1', cwd: c2 }).ok, true);

    const { rev } = recordFullP5({ cwd: c2, dir: d2, ticketHash: th2, storeHash: sh2 });
    assert.equal(assertPhase('p5', { dir: d2, ticket: 'T1', cwd: c2, revision: rev }).ok, true);
    appendManifestEntry({ gate: 'hollow-test', ticket: 'T1', data: { survived: 2 } }, d2, { cwd: c2, key: null });
    const p5HollowFail = assertPhase('p5', { dir: d2, ticket: 'T1', cwd: c2, revision: rev });
    assert.equal(p5HollowFail.ok, false);
    assert.match(p5HollowFail.errors[0], /surviving mutant/);
  });

  it('explicitly rejects bare p6-accept with actionable message and heals with recordAcceptancePacket', (t) => {
    const { cwd, dir, ticketHash, storeHash } = makeRepo(t);
    recordFullP5({ cwd, dir, ticketHash, storeHash });
    appendManifestEntry({ gate: 'p6-accept', ticket: 'T1' }, dir, { cwd, key: null });

    const bare = assertPhase('p6', { dir, ticket: 'T1', cwd });
    assert.equal(bare.ok, false);
    assert.equal(bare.operational, false);
    assert.match(bare.errors[0], /p6-accept/);
    assert.match(bare.errors[0], /adlc accept/);

    writeFileSync(join(cwd, '.adlc', 'packet.json'), JSON.stringify({ verdict: 'accepted' }));
    const acc = recordAcceptancePacket({ key: null, dir, ticket: 'T1', packet: '.adlc/packet.json', cwd });
    assert.equal(acc.ok, true, JSON.stringify(acc.errors));

    const ok = assertPhase('p6', { dir, ticket: 'T1', cwd });
    assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  });

  it('D2: rejects p5-complete when an unresolved p5-finding-kill-refuted exists and heals on matching kill', (t) => {
    const { cwd, dir, ticketHash, storeHash } = makeRepo(t);
    const finding = {
      id: 'F-REFUTED',
      file: 'src/app.mjs',
      line_start: 1,
      line_end: 1,
      category: 'security',
      severity: 'high',
      claim: 'still reproduces',
      evidence: 'line 1',
    };
    const { rev } = recordFullP5({ cwd, dir, ticketHash, storeHash });
    appendManifestEntry({ type: 'p5-finding-kill-refuted', ticket: 'T1', revision: rev, finding }, dir, { cwd, key: null });
    recordFullP5({ cwd, dir, ticketHash, storeHash });

    const rejected = assertPhase('p5', { dir, ticket: 'T1', cwd, revision: rev });
    assert.equal(rejected.ok, false);
    assert.match(rejected.errors.join('\n'), /unresolved p5-finding-kill-refuted F-REFUTED/);

    appendManifestEntry({ type: 'p5-finding-killed', ticket: 'T1', revision: rev, finding }, dir, { cwd, key: null });
    recordFullP5({ cwd, dir, ticketHash, storeHash });
    const healed = assertPhase('p5', { dir, ticket: 'T1', cwd, revision: rev });
    assert.equal(healed.ok, true, JSON.stringify(healed.errors));
  });

  it('rejects p5-complete when verified -> needs-human -> kill-refuted remains unhealed', (t) => {
    const { cwd, dir, ticketHash, storeHash } = makeRepo(t);
    const finding = {
      id: 'F-NH-REF',
      file: 'src/app.mjs',
      line_start: 1,
      line_end: 1,
      category: 'security',
      severity: 'high',
      claim: 'unfixed auth check',
      evidence: 'line 1',
    };
    const { rev } = recordFullP5({ cwd, dir, ticketHash, storeHash });
    appendManifestEntry({ type: 'p5-finding-verified', ticket: 'T1', revision: rev, finding }, dir, { cwd, key: null });
    appendManifestEntry({ type: 'p5-finding-needs-human', ticket: 'T1', revision: rev, finding }, dir, { cwd, key: null });
    appendManifestEntry({ type: 'p5-finding-kill-refuted', ticket: 'T1', revision: rev, finding }, dir, { cwd, key: null });
    recordFullP5({ cwd, dir, ticketHash, storeHash });

    const rejected = assertPhase('p5', { dir, ticket: 'T1', cwd, revision: rev });
    assert.equal(rejected.ok, false);
    assert.match(rejected.errors.join('\n'), /unresolved p5-finding-kill-refuted F-NH-REF/);

    appendManifestEntry({ type: 'p5-finding-killed', ticket: 'T1', revision: rev, finding }, dir, { cwd, key: null });
    recordFullP5({ cwd, dir, ticketHash, storeHash });
    const healed = assertPhase('p5', { dir, ticket: 'T1', cwd, revision: rev });
    assert.equal(healed.ok, true, JSON.stringify(healed.errors));
  });

  it('resolveRunnerDirAndCwd derives cwd for .adlc and git-sibling manifest dirs while preserving standalone scratch dirs', (t) => {
    const nonGitParent = tmp(t, 'adlc-runner-nongit-');
    const nonGitAdlc = join(nonGitParent, '.adlc');
    mkdirSync(nonGitAdlc, { recursive: true });

    const { cwd: otherGitRepo } = makeRepo(t);
    const customGitManifest = join(otherGitRepo, '.review');
    mkdirSync(customGitManifest, { recursive: true });

    const scratchDir = tmp(t, 'adlc-runner-scratch-');

    assert.deepEqual(resolveRunnerDirAndCwd('', undefined), {
      dir: resolve(process.cwd(), '.adlc'),
      cwd: process.cwd(),
    });
    assert.deepEqual(resolveRunnerDirAndCwd(null, undefined), {
      dir: resolve(process.cwd(), '.adlc'),
      cwd: process.cwd(),
    });
    assert.deepEqual(resolveRunnerDirAndCwd(nonGitAdlc, undefined), {
      dir: nonGitAdlc,
      cwd: nonGitParent,
    });
    assert.deepEqual(resolveRunnerDirAndCwd(customGitManifest, undefined), {
      dir: customGitManifest,
      cwd: otherGitRepo,
    });
    assert.deepEqual(resolveRunnerDirAndCwd(scratchDir, undefined), {
      dir: scratchDir,
      cwd: process.cwd(),
    });
    assert.deepEqual(resolveRunnerDirAndCwd(scratchDir, null), {
      dir: scratchDir,
      cwd: process.cwd(),
    });
    assert.deepEqual(resolveRunnerDirAndCwd(scratchDir, otherGitRepo), {
      dir: scratchDir,
      cwd: otherGitRepo,
    });
  });

  it('derives cwd from dir when cwd is omitted across p4, p5, recordAcceptancePacket, and p6', (t) => {
    const { cwd, dir, ticketHash, storeHash } = makeRepo(t);
    assert.notEqual(cwd, process.cwd());

    // P4 with omitted cwd
    mkdirSync(join(cwd, 'test'), { recursive: true });
    const railRel = 'test/frozen.test.mjs';
    const srcRel = 'src/app.mjs';
    const railBody = 'export const rail = 1;\n';
    const srcBody = 'export const v = 1;\n';
    writeFileSync(join(cwd, railRel), railBody);
    const railHash = sha256(Buffer.from(railBody));
    const srcHash = sha256(Buffer.from(srcBody));

    appendManifestEntry({ gate: 'p4-build', ticket: 'T1', files: { [srcRel]: srcHash } }, dir, { cwd, key: null });
    appendManifestEntry(
      {
        gate: 'rails-check',
        ticket: 'T1',
        railsDiffEmpty: true,
        suppressionsClean: true,
        railFiles: { [railRel]: railHash },
      },
      dir,
      { cwd, key: null },
    );
    appendManifestEntry({ gate: 'flail-check', ticket: 'T1', files: { [srcRel]: srcHash } }, dir, { cwd, key: null });

    const p4Ok = assertPhase('p4', { dir, ticket: 'T1', key: null });
    assert.equal(p4Ok.ok, true, JSON.stringify(p4Ok.errors));

    // Tampering rail or bound source file in target repo fails stale even when cwd is omitted
    writeFileSync(join(cwd, railRel), 'export const rail = 2;\n');
    const p4StaleRail = assertPhase('p4', { dir, ticket: 'T1', key: null });
    assert.equal(p4StaleRail.ok, false);
    assert.match(p4StaleRail.errors.join('\n'), /rail file hash changed/);
    writeFileSync(join(cwd, railRel), railBody);

    writeFileSync(join(cwd, srcRel), 'export const v = 2;\n');
    const p4StaleSrc = assertPhase('p4', { dir, ticket: 'T1', key: null });
    assert.equal(p4StaleSrc.ok, false);
    assert.match(p4StaleSrc.errors.join('\n'), /file changed after p4-build/);
    writeFileSync(join(cwd, srcRel), srcBody);

    // P5 + recordAcceptancePacket + P6 with omitted cwd and relative evidence paths
    const { cwd: cwd2, dir: dir2, ticketHash: th2, storeHash: sh2 } = makeRepo(t);
    recordFullP5({ cwd: cwd2, dir: dir2, ticketHash: th2, storeHash: sh2, relativePaths: true });
    const p5Ok = assertPhase('p5', { dir: dir2, ticket: 'T1', key: null });
    assert.equal(p5Ok.ok, true, JSON.stringify(p5Ok.errors));

    writeFileSync(join(cwd2, '.adlc', 'packet.json'), JSON.stringify({ summary: 'accepted' }));
    const acc = recordAcceptancePacket({ dir: dir2, ticket: 'T1', packet: '.adlc/packet.json', key: null });
    assert.equal(acc.ok, true, JSON.stringify(acc.errors));

    const p6Ok = assertPhase('p6', { dir: dir2, ticket: 'T1', key: null });
    assert.equal(p6Ok.ok, true, JSON.stringify(p6Ok.errors));
  });
});

