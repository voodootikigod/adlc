// Tier 4 — Scenario 1: P0 -> P4 -> P5 -> Ed25519 Cross-Model -> P6 Acceptance -> Stop Lifecycle
// Full real-world workflow exercising F01, F09, F11, F12, F13 inside a single scratch git repo.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { importTarget } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, writeActiveTicket } from '../lib/git-repo.mjs';
import {
  createSyntheticForest,
  generateSyntheticEd25519,
  generateSyntheticHmacKey,
  sha256Hex,
} from '../lib/crypto.mjs';

const tempDirs = [];
function track(dir) {
  tempDirs.push(dir);
  return dir;
}

after(() => {
  while (tempDirs.length > 0) {
    cleanupDir(tempDirs.pop());
  }
});

function buildLifecycleProsecutionPacket(repoDir, ticketId, revision) {
  const adlcDir = join(repoDir, '.adlc');
  mkdirSync(adlcDir, { recursive: true });
  const transcriptPath = join(adlcDir, 'p5-transcript.log');
  const promptPath = join(adlcDir, 'p5-prompt.txt');
  const inputsPath = join(adlcDir, 'p5-inputs.txt');

  const transcriptBody = [
    `ticket: ${ticketId}`,
    `revision: ${revision}`,
    `Independent prosecution session for ${ticketId}.`,
    'Pass 1 (security): found F-1 on src/app.mjs multiplication overflow guard.',
    'Pass 2 (correctness): verified F-1 killed after code inspection of finite inputs (dry pass 1).',
    'Pass 3 (security): verified clean security boundary on src/app.mjs (dry pass 2).',
    'Pass 4 (tests): verified test coverage and edge assertions (dry pass 3).',
    '',
  ].join('\n');
  const promptText = `Prosecute ${ticketId} diff across security, correctness, and tests lenses.\n`;
  const inputsText = 'diff --git a/src/app.mjs b/src/app.mjs\n+export const mul = (a, b) => a * b;\n';

  writeFileSync(transcriptPath, transcriptBody, 'utf8');
  writeFileSync(promptPath, promptText, 'utf8');
  writeFileSync(inputsPath, inputsText, 'utf8');

  const baseFinding = {
    id: 'F-1',
    category: 'security',
    file: 'src/app.mjs',
    line_start: 1,
    line_end: 2,
    evidence: 'multiplication helper lacked explicit numeric guard in draft',
    claim: 'non-numeric arguments could produce NaN silently',
    recommendation: 'validate operands or confirm callers pass numbers',
    confidence: 0.85,
  };

  return {
    provenance: {
      reviewer: 'tier4-prosecutor',
      session: 'sess-t4-s1',
      command: 'adlc prosecute --input packet.json',
      transcript: transcriptPath,
    },
    review_packet: {
      prompt: promptPath,
      prompt_hash: sha256Hex(promptText),
      inputs: inputsPath,
      inputs_hash: sha256Hex(inputsText),
      clean_worktree: revision,
    },
    passes: [
      {
        lens: 'security',
        findings: [{ ...baseFinding, severity: 'high', verified_status: 'verified' }],
      },
      {
        lens: 'correctness',
        findings: [
          {
            ...baseFinding,
            severity: 'high',
            verified_status: 'killed',
            verification: {
              reason: 'All callers pass validated numeric literals covered by tests',
              method: 'code-inspection',
              evidence: 'Checked call sites in src/app.mjs and test/app.test.mjs',
            },
          },
        ],
      },
      { lens: 'security', findings: [], dry_evidence: 'Re-checked src/app.mjs security surface: clean.' },
      { lens: 'tests', findings: [], dry_evidence: 'Re-checked test/app.test.mjs assertions: clean.' },
    ],
  };
}

describe('Tier 4 — Scenario 1: P0 -> P4 -> P5 -> Ed25519 Cross-Model -> P6 -> Stop Lifecycle', () => {
  let repo;
  let adlcDir;
  let ed;
  let rev;
  let prosRes;
  let cmApprove;
  let accRes;

  let ticketsMod;
  let crossModelMod;
  let assertionsMod;
  let hookEngineMod;

  before(async () => {
    ticketsMod = await importTarget('packages/tickets/index.mjs');
    const runMod = await importTarget('packages/prosecute/lib/run.mjs');
    crossModelMod = await importTarget('packages/prosecute/lib/cross-model.mjs');
    const acceptanceMod = await importTarget('packages/runner/lib/acceptance.mjs');
    assertionsMod = await importTarget('packages/runner/lib/assertions.mjs');
    hookEngineMod = await importTarget('packages/hook-engine/index.mjs');

    ed = generateSyntheticEd25519();
    const hmacKey = generateSyntheticHmacKey();

    // P0: Scratch repo with active ticket T-LIFE-1 + legacy HMAC root + .adlc/admin.pub
    repo = createScratchRepo({
      prefix: 'adlc-e2e-t4-s1-',
      initialFiles: {
        'src/app.mjs': 'export const add = (a, b) => a + b;\n',
        'test/app.test.mjs': 'export const ok = true;\n',
        '.gitignore': '.adlc/manifest.d/.lineage\n.adlc/manifest.d/*.lock\n.adlc/p5-*.log\n.adlc/p5-*.txt\n.adlc/p6-packet.json\n',
      },
    });
    track(repo.dir);
    adlcDir = join(repo.dir, '.adlc');

    writeActiveTicket(repo.dir, {
      id: 'T-LIFE-1',
      title: 'Add mul helper with Ed25519 lifecycle',
      rails: ['test/app.test.mjs'],
      scope: ['src/**'],
      config: { securityMode: 'unsigned-fallback', acknowledgedNewRailBypass: true },
    });

    createSyntheticForest(repo.dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      hmacKey,
      rootMode: 'hmac',
      segments: [],
    });
    repo.commit('P0 baseline with legacy HMAC root and admin.pub');

    // P4: Feature branch with real code edit
    repo.git(['checkout', '-b', 'feat/t-life-1']);
    repo.writeFile('src/app.mjs', 'export const add = (a, b) => a + b;\nexport const mul = (a, b) => a * b;\n');
    repo.commit('P4 add mul helper');

    // P5: Prosecution with synthetic Ed25519 key
    rev = runMod.resolveProsecutionRevision({ cwd: repo.dir, dir: adlcDir, base: 'main' });
    const packet = buildLifecycleProsecutionPacket(repo.dir, 'T-LIFE-1', rev);
    prosRes = runMod.runProsecution(packet, {
      ticket: 'T-LIFE-1',
      key: ed.privateKeyEnv,
      dir: adlcDir,
      cwd: repo.dir,
      revision: rev,
    });

    // Ed25519 Cross-Model Attestation
    cmApprove = crossModelMod.recordCrossModelReview({
      ticket: 'T-LIFE-1',
      revision: rev,
      provider: 'openai',
      authorProvider: 'anthropic',
      verdict: 'approve',
      dir: adlcDir,
      key: ed.privateKeyEnv,
    });

    // P6 Acceptance Packet
    repo.writeFile(
      '.adlc/p6-packet.json',
      `${JSON.stringify({ ticket: 'T-LIFE-1', decision: 'accept', reviewer: 'human-e2e', summary: 'mul verified' }, null, 2)}\n`,
    );
    accRes = acceptanceMod.recordAcceptancePacket({
      key: ed.privateKeyEnv,
      dir: adlcDir,
      ticket: 'T-LIFE-1',
      packet: '.adlc/p6-packet.json',
      revision: rev,
      cwd: repo.dir,
    });
  });

  it('Scenario 1a: zero-secret forest verification, readOwnChains & runner assertPhase(p5/p6) from unrelated process.cwd()', () => {
    // Positive controls (run FIRST — all pass GREEN on origin/main):
    assert.notEqual(resolve(process.cwd()), resolve(repo.dir), 'positive control: process.cwd() is unrelated to scratch repo');
    assert.equal(prosRes.status, 'pass', `positive control: P5 prosecution passes (got ${JSON.stringify(prosRes)})`);
    assert.equal(prosRes.exitCode, 0, 'positive control: P5 prosecution exitCode === 0');
    assert.equal(cmApprove.sigAlg, 'ed25519', 'positive control: cross-model approval signed with Ed25519');
    assert.equal(accRes.ok, true, `positive control: P6 acceptance packet recorded (got ${JSON.stringify(accRes)})`);
    assert.ok(
      assertionsMod.requirementsForPhase('p6').includes('p6-acceptance-packet'),
      'positive control: P6 requires p6-acceptance-packet',
    );

    const forestVer = ticketsMod.verifyManifestForest(adlcDir, { key: null, requireSignatures: true });
    assert.equal(forestVer.valid, true, `positive control: Ed25519 forest verifies zero-secret (got ${JSON.stringify(forestVer)})`);
    assert.equal(forestVer.signed, true, 'positive control: forest reports signed:true');

    const explicitP5 = assertionsMod.assertPhase('p5', {
      dir: '.adlc',
      cwd: repo.dir,
      ticket: 'T-LIFE-1',
      revision: rev,
      key: null,
    });
    assert.equal(explicitP5.ok, true, `positive control: explicit-cwd assertPhase(p5) passes (got ${JSON.stringify(explicitP5)})`);

    const explicitP6 = assertionsMod.assertPhase('p6', {
      dir: '.adlc',
      cwd: repo.dir,
      ticket: 'T-LIFE-1',
      revision: rev,
      key: null,
    });
    assert.equal(explicitP6.ok, true, `positive control: explicit-cwd assertPhase(p6) passes (got ${JSON.stringify(explicitP6)})`);
    assert.ok(explicitP6.present.includes('p6-acceptance-packet'), 'positive control: explicit-cwd P6 sees p6-acceptance-packet');

    // Bug checks (collected non-maskingly):
    const failures = [];

    // Bug A (F01): readOwnChains in zero-secret mode must NOT throw on legacy HMAC root + Ed25519 segment
    try {
      const chains = ticketsMod.readOwnChains(adlcDir, { cwd: repo.dir, key: null });
      const flat = Array.isArray(chains) ? chains.flatMap((c) => (Array.isArray(c) ? c : c?.entries ?? [])) : [];
      const hasEdCm = flat.some((e) => e?.gate === 'cross-model-review' && e?.sigAlg === 'ed25519');
      if (!hasEdCm) {
        failures.push(`readOwnChains returned chains without Ed25519 cross-model-review entry (count=${flat.length})`);
      }
    } catch (err) {
      failures.push(`F01 readOwnChains(key:null) threw on legacy HMAC root + Ed25519 segment: ${err.message}`);
    }

    // Bug B (F12): assertPhase('p5') with absolute dir and omitted cwd (process.cwd() is unrelated!)
    const omittedCwdP5 = assertionsMod.assertPhase('p5', {
      dir: adlcDir,
      ticket: 'T-LIFE-1',
      revision: rev,
      key: null,
    });
    if (!omittedCwdP5.ok || omittedCwdP5.missing.length > 0 || omittedCwdP5.errors.length > 0) {
      failures.push(`F12 assertPhase("p5") with omitted cwd failed (got ${JSON.stringify(omittedCwdP5)})`);
    }

    // Bug C (F12): assertPhase('p6') with absolute dir and omitted cwd
    const omittedCwdP6 = assertionsMod.assertPhase('p6', {
      dir: adlcDir,
      ticket: 'T-LIFE-1',
      revision: rev,
      key: null,
    });
    if (!omittedCwdP6.ok || !omittedCwdP6.present.includes('p6-acceptance-packet')) {
      failures.push(`F12 assertPhase("p6") with omitted cwd failed (got ${JSON.stringify(omittedCwdP6)})`);
    }

    assert.deepEqual(failures, [], `Scenario 1a lifecycle failures:\n- ${failures.join('\n- ')}`);
  });

  it('Scenario 1b: Stop-gate allows valid Ed25519 approve, then blocks after terminal Ed25519 needs-attention revocation', () => {
    // Positive control (run FIRST): Stop allows valid Ed25519 approve at rev
    const beforeRevoke = hookEngineMod.evaluateStop({
      cwd: repo.dir,
      requiredGate: 'cross-model-review',
      revision: rev,
      requireEvidence: true,
      key: null,
      env: {},
    });
    assert.equal(beforeRevoke.root, repo.dir, 'positive control: evaluateStop resolves repo.dir');
    assert.equal(beforeRevoke.decision, 'allow', `positive control: evaluateStop allows Ed25519 approve (got ${JSON.stringify(beforeRevoke)})`);
    assert.equal(beforeRevoke.hasEvidence, true, 'positive control: evaluateStop reports hasEvidence:true');

    // Append terminal Ed25519 needs-attention revocation at the same revision
    const cmRevoke = crossModelMod.recordCrossModelReview({
      ticket: 'T-LIFE-1',
      revision: rev,
      provider: 'openai',
      authorProvider: 'anthropic',
      verdict: 'needs-attention',
      dir: adlcDir,
      key: ed.privateKeyEnv,
    });
    assert.equal(cmRevoke.sigAlg, 'ed25519', 'positive control: revocation signed with Ed25519');

    // Verify forest itself remains cryptographically valid so evaluateStop cannot block for a forest error
    const stillValid = ticketsMod.verifyManifestForest(adlcDir, { key: null, requireSignatures: true });
    assert.equal(stillValid.valid, true, `positive control: forest remains valid after revocation (got ${JSON.stringify(stillValid)})`);

    // Bug assertion (F13): evaluateStop MUST block on terminal needs-attention revocation
    const afterRevoke = hookEngineMod.evaluateStop({
      cwd: repo.dir,
      requiredGate: 'cross-model-review',
      revision: rev,
      requireEvidence: true,
      key: null,
      env: {},
    });
    assert.equal(afterRevoke.root, repo.dir, 'evaluateStop must still resolve repo.dir');
    assert.equal(
      afterRevoke.decision,
      'block',
      `F13 evaluateStop must block after terminal Ed25519 needs-attention revocation (got ${JSON.stringify(afterRevoke)})`,
    );
    assert.equal(afterRevoke.hasEvidence, false, 'F13 evaluateStop must report hasEvidence:false after revocation');
  });
});
