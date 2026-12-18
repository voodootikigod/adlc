// Tier 3 — File 3: Ed25519 Manifest Forest, Migrate/Repair/Adopt, Attestation-Store, Stop & Bootstrap
// Cross-feature boundary: @adlc/tickets (index.mjs barrel) <-> @adlc/gate-manifest <->
// @adlc/prosecute (attestation-store, cross-model) <-> @adlc/hook-engine (stop) <->
// @adlc/rails-guard (rails-guard-ci, ci/bootstrap).

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { importTarget } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir, writeActiveTicket } from '../lib/git-repo.mjs';
import {
  createSyntheticForest,
  generateSyntheticEd25519,
  generateSyntheticHmacKey,
  generateSyntheticUlid,
  sha256Hex,
  signEd25519Entry,
  signHmacEntry,
} from '../lib/crypto.mjs';
import { runTargetBin } from '../lib/proc.mjs';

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

describe('Tier 3 — File 3: Ed25519 Forest, Gate-Manifest, Attestation-Store, Stop & Bootstrap', () => {
  it('T3-03.1: Dual-mode Ed25519 forest forgery rejected in lockstep across @adlc/tickets, rails-guard-ci, and hook-engine evaluateStop', async () => {
    const tickets = await importTarget('packages/tickets/index.mjs');
    const hookEngine = await importTarget('packages/hook-engine/index.mjs');

    const ed = generateSyntheticEd25519();
    const hmacKey = generateSyntheticHmacKey();

    // Positive controls (run FIRST — clean pure-Ed25519 repo passes across all 3 layers):
    const cleanRepo = createScratchRepo({
      prefix: 'adlc-e2e-t3-03-clean-',
      initialFiles: {
        'src/ok.mjs': 'export const ok = 1;\n',
        'test/frozen.test.mjs': 'export const frozen = 1;\n',
        '.gitignore': '.adlc/manifest.d/.lineage\n.adlc/manifest.d/*.lock\n',
      },
    });
    track(cleanRepo.dir);
    const t1Clean = writeActiveTicket(cleanRepo.dir, {
      id: 'T1',
      rails: ['test/frozen.test.mjs'],
      config: { securityMode: 'unsigned-fallback', acknowledgedNewRailBypass: true },
    });
    const cleanForest = createSyntheticForest(cleanRepo.dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      hmacKey,
      rootMode: 'ed25519',
      segments: [
        {
          slug: 'main',
          branch: 'main',
          mode: 'ed25519',
          entries: [{ gate: 'p5', ticket: 'T1', data: { verdict: 'approve' } }],
        },
      ],
    });
    cleanRepo.commit('clean base');
    cleanRepo.git(['checkout', '-b', 'feat/clean']);
    cleanRepo.writeFile('src/ok.mjs', 'export const ok = 2;\n');
    cleanRepo.commit('clean change');

    const cleanVerify = tickets.verifyManifestForest(cleanForest.dir, { key: null, requireSignatures: true });
    assert.equal(cleanVerify.valid, true, `positive control: clean Ed25519 forest verifies (got ${JSON.stringify(cleanVerify)})`);

    const cleanCi = runTargetBin('packages/rails-guard/bin/rails-guard-ci.mjs', ['--base', 'main'], { cwd: cleanRepo.dir });
    assert.equal(cleanCi.status, 0, `positive control: clean Ed25519 branch passes rails-guard-ci (stderr=${cleanCi.stderr})`);

    const cleanStop = hookEngine.evaluateStop({
      cwd: cleanRepo.dir,
      ticket: t1Clean,
      requiredGate: 'p5',
      requireEvidence: true,
      key: null,
      env: {},
    });
    assert.equal(cleanStop.root, cleanRepo.dir, 'positive control: evaluateStop resolves cleanRepo.dir');
    assert.equal(cleanStop.decision, 'allow', `positive control: evaluateStop allows clean Ed25519 approve (got ${JSON.stringify(cleanStop)})`);
    assert.equal(cleanStop.hasEvidence, true, 'positive control: evaluateStop reports hasEvidence:true');

    // Dual-mode forged sibling attack (valid Crockford ULID, bogus-HMAC sig anchored to frozen HMAC root):
    const attackRepo = createScratchRepo({
      prefix: 'adlc-e2e-t3-03-attack-',
      initialFiles: {
        'src/ok.mjs': 'export const ok = 1;\n',
        'test/frozen.test.mjs': 'export const frozen = 1;\n',
        '.gitignore': '.adlc/manifest.d/.lineage\n.adlc/manifest.d/*.lock\n',
      },
    });
    track(attackRepo.dir);
    const t1Attack = writeActiveTicket(attackRepo.dir, {
      id: 'T1',
      rails: ['test/frozen.test.mjs'],
      config: { securityMode: 'unsigned-fallback', acknowledgedNewRailBypass: true },
    });
    const attackForest = createSyntheticForest(attackRepo.dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      hmacKey,
      rootMode: 'hmac',
      segments: [
        {
          slug: 'main',
          branch: 'main',
          mode: 'ed25519',
          entries: [{ gate: 'p5', ticket: 'T1', data: { verdict: 'approve' } }],
        },
      ],
    });
    attackRepo.commit('base with ed25519 segment');

    attackRepo.git(['checkout', '-b', 'feat/forge']);
    const forgedName = `feat-forge-${generateSyntheticUlid(Date.now() + 1000)}.jsonl`;
    const forgedEntry = {
      seq: 1,
      gate: 'cross-model-review',
      ts: '2026-06-03T00:00:01.000Z',
      ticket: 'T1',
      data: { verdict: 'approve', provider: 'openai' },
      files: {},
      prev: null,
      anchor: attackForest.rootAnchor,
      branch: 'feat/forge',
      sigVersion: 2,
      sig: 'deadbeef'.repeat(8),
    };
    writeFileSync(join(attackForest.segDir, forgedName), `${JSON.stringify(forgedEntry)}\n`, 'utf8');
    attackRepo.commit('inject forged bogus-HMAC sibling');

    const failures = [];

    const verifyAttack = tickets.verifyManifestForest(attackForest.dir, { key: null, requireSignatures: true });
    if (verifyAttack.valid !== false) {
      failures.push(`tickets.verifyManifestForest accepted forged bogus-HMAC sibling (got ${JSON.stringify(verifyAttack)})`);
    }

    const ciAttack = runTargetBin('packages/rails-guard/bin/rails-guard-ci.mjs', ['--base', 'main'], { cwd: attackRepo.dir });
    if (ciAttack.status !== 2) {
      failures.push(`rails-guard-ci accepted forged bogus-HMAC sibling (status=${ciAttack.status}, stderr=${ciAttack.stderr.trim()})`);
    }

    const stopAttack = hookEngine.evaluateStop({
      cwd: attackRepo.dir,
      ticket: t1Attack,
      requiredGate: 'p5',
      requireEvidence: true,
      key: null,
      env: {},
    });
    if (stopAttack.root !== attackRepo.dir || stopAttack.decision !== 'block' || stopAttack.hasEvidence !== false) {
      failures.push(`hook-engine evaluateStop failed to block on forged forest (got ${JSON.stringify(stopAttack)})`);
    }

    assert.deepEqual(failures, [], `T3-03.1 dual-mode forgery lockstep failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-03.2: gate-manifest migrate -> verifyManifestForest & readOwnChains -> planAdopt (keyless admin.pub) -> evaluateStop', async () => {
    const tickets = await importTarget('packages/tickets/index.mjs');
    const migrateMod = await importTarget('packages/gate-manifest/lib/migrate.mjs');
    const adoptMod = await importTarget('packages/gate-manifest/lib/adopt.mjs');
    const hookEngine = await importTarget('packages/hook-engine/index.mjs');

    const ed = generateSyntheticEd25519();
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t3-03-mig-',
      initialFiles: {
        'test/frozen.test.mjs': 'export const frozen = 1;\n',
        '.gitignore': '.adlc/manifest.d/.lineage\n.adlc/manifest.d/*.lock\n',
      },
    });
    track(repo.dir);
    const t1 = writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    const adlcDir = join(repo.dir, '.adlc');
    writeFileSync(join(adlcDir, 'admin.pub'), ed.publicKeyPem, 'utf8');
    const rootEntry = signEd25519Entry(
      {
        seq: 1,
        gate: 'p0',
        ts: '2026-06-01T00:00:01.000Z',
        ticket: 'T1',
        data: { ok: true },
        files: {},
        prev: null,
      },
      ed.privateKey,
    );
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${JSON.stringify(rootEntry)}\n`, 'utf8');
    repo.commit('initial ed25519 root');

    // Positive control: pre-migration root verifies cleanly with key: null via .adlc/admin.pub
    const preMig = tickets.verifyManifestForest(adlcDir, { key: null, requireSignatures: true });
    assert.equal(preMig.valid, true, `positive control: pre-migration Ed25519 root verifies (got ${JSON.stringify(preMig)})`);

    // Cross-package chain (non-masking):
    const failures = [];
    let migSucceeded = false;
    try {
      const migRes = migrateMod.migrate(adlcDir, {
        key: ed.privateKeyEnv,
        reason: 'tier3 ed25519 migrate',
        write: true,
      });
      if (!migRes?.written) {
        failures.push(`migrate did not write cutover (${JSON.stringify(migRes)})`);
      } else {
        migSucceeded = true;
      }
    } catch (err) {
      failures.push(`migrate threw on Ed25519 key (missing sigAlg:"ed25519"): ${err.message}`);
    }

    if (migSucceeded) {
      const rootLines = readFileSync(join(adlcDir, 'manifest.jsonl'), 'utf8').trim().split('\n').filter(Boolean);
      const cutover = JSON.parse(rootLines[rootLines.length - 1]);
      if (cutover.sigAlg !== 'ed25519') {
        failures.push(`migrate cutover entry omitted sigAlg:"ed25519" (got ${JSON.stringify(cutover)})`);
      }

      const postMigVerify = tickets.verifyManifestForest(adlcDir, { key: null, requireSignatures: true });
      if (postMigVerify.valid !== true) {
        failures.push(`verifyManifestForest failed after Ed25519 migrate (got ${JSON.stringify(postMigVerify)})`);
      }

      const recRes = runTargetBin(
        'packages/gate-manifest/bin/gate-manifest.mjs',
        ['record', 'p5', '--ticket', 'T1', '--data', '{"verdict":"approve"}'],
        { cwd: repo.dir, env: { ADLC_MANIFEST_KEY: ed.privateKeyEnv } },
      );
      if (recRes.status !== 0) {
        failures.push(`gate-manifest record failed post-migrate (status=${recRes.status}, stderr=${recRes.stderr.trim()})`);
      }

      try {
        const chains = tickets.readOwnChains(adlcDir, { cwd: repo.dir, key: null });
        if (!Array.isArray(chains) || chains.length === 0) {
          failures.push(`readOwnChains returned empty chains post-migrate (got ${JSON.stringify(chains)})`);
        }
      } catch (err) {
        failures.push(`readOwnChains threw in zero-secret Ed25519 mode: ${err.message}`);
      }

      const adoptPlan = adoptMod.planAdopt(adlcDir, { cwd: repo.dir, key: null });
      if (adoptPlan.decision !== 'list' || !(adoptPlan.candidates?.length >= 1) || adoptPlan.candidates[0]?.authenticated !== true) {
        failures.push(`planAdopt failed in keyless admin.pub mode (got ${JSON.stringify(adoptPlan)})`);
      }

      const stopRes = hookEngine.evaluateStop({
        cwd: repo.dir,
        ticket: t1,
        requiredGate: 'p5',
        requireEvidence: true,
        key: null,
        env: {},
      });
      if (stopRes.root !== repo.dir || stopRes.decision !== 'allow' || stopRes.hasEvidence !== true) {
        failures.push(`evaluateStop failed to allow post-migrate Ed25519 p5 approve (got ${JSON.stringify(stopRes)})`);
      }
    } else {
      // Independent keyless planAdopt probe on a valid synthetic Ed25519 forest so planAdopt is never masked
      const adoptRepo = createScratchRepo({
        prefix: 'adlc-e2e-t3-03-adopt-',
        initialFiles: { '.gitignore': '.adlc/manifest.d/.lineage\n.adlc/manifest.d/*.lock\n' },
      });
      track(adoptRepo.dir);
      const adoptForest = createSyntheticForest(adoptRepo.dir, {
        auth: 'keyed',
        writeAdminPub: true,
        ed25519: ed,
        rootMode: 'ed25519',
        segments: [
          {
            slug: 'main',
            branch: 'main',
            mode: 'ed25519',
            entries: [{ gate: 'p5', ticket: 'T1', data: { verdict: 'approve' } }],
          },
        ],
      });
      adoptRepo.commit('synthetic ed25519 forest');
      const adoptPlan = adoptMod.planAdopt(adoptForest.dir, { cwd: adoptRepo.dir, key: null });
      if (adoptPlan.decision !== 'list' || !(adoptPlan.candidates?.length >= 1) || adoptPlan.candidates[0]?.authenticated !== true) {
        failures.push(`planAdopt failed in keyless admin.pub mode (got ${JSON.stringify(adoptPlan)})`);
      }
    }

    assert.deepEqual(failures, [], `T3-03.2 migrate->verify->adopt->stop failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-03.3: gate-manifest repairChain (Ed25519) -> verifyManifestForest -> evaluateStop terminal revocation without cross-ticket bleed', async () => {
    const tickets = await importTarget('packages/tickets/index.mjs');
    const repairMod = await importTarget('packages/gate-manifest/lib/repair.mjs');
    const hookEngine = await importTarget('packages/hook-engine/index.mjs');

    const ed = generateSyntheticEd25519();

    // Separate intact Ed25519 repo to run positive controls AND independent Stop revocation check without masking
    const cleanRepo = createScratchRepo({
      prefix: 'adlc-e2e-t3-03-stop-rev-',
      initialFiles: { 'test/frozen.test.mjs': 'export const frozen = 1;\n' },
    });
    track(cleanRepo.dir);
    const t1Clean = writeActiveTicket(cleanRepo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    const t2Clean = writeActiveTicket(cleanRepo.dir, { id: 'T2', rails: ['test/frozen.test.mjs'], setCurrentTicket: false });
    const cleanAdlc = join(cleanRepo.dir, '.adlc');
    writeFileSync(join(cleanAdlc, 'admin.pub'), ed.publicKeyPem, 'utf8');
    const intactLines = [];
    let intactPrev = null;
    for (const [idx, item] of [
      { ticket: 'T2', data: { verdict: 'approve' } },
      { ticket: 'T1', data: { verdict: 'approve' } },
      { ticket: 'T1', data: { verdict: 'needs-attention' } },
    ].entries()) {
      const signed = signEd25519Entry(
        {
          seq: idx + 1,
          gate: 'p5',
          ts: `2026-06-01T00:00:0${idx + 1}.000Z`,
          ticket: item.ticket,
          data: item.data,
          files: {},
          prev: intactPrev ? sha256Hex(intactPrev) : null,
        },
        ed.privateKey,
      );
      const raw = JSON.stringify(signed);
      intactLines.push(raw);
      intactPrev = raw;
    }
    writeFileSync(join(cleanAdlc, 'manifest.jsonl'), `${intactLines.join('\n')}\n`, 'utf8');

    // Positive controls (run FIRST): intact Ed25519 chain verifies & T2 stays allowed
    assert.equal(
      tickets.verifyManifestForest(cleanAdlc, { key: null, requireSignatures: true }).valid,
      true,
      'positive control: intact Ed25519 manifest verifies',
    );
    const t2StopClean = hookEngine.evaluateStop({
      cwd: cleanRepo.dir,
      ticket: t2Clean,
      requiredGate: 'p5',
      requireEvidence: true,
      key: null,
      env: {},
    });
    assert.equal(t2StopClean.root, cleanRepo.dir, 'positive control: evaluateStop resolves cleanRepo.dir');
    assert.equal(t2StopClean.decision, 'allow', `positive control: T2 remains allowed (got ${JSON.stringify(t2StopClean)})`);
    assert.equal(t2StopClean.hasEvidence, true, 'positive control: T2 hasEvidence:true');

    // Now test repairChain on a broken Ed25519 root manifest
    const brokenRepo = createScratchRepo({
      prefix: 'adlc-e2e-t3-03-repair-',
      initialFiles: { 'test/frozen.test.mjs': 'export const frozen = 1;\n' },
    });
    track(brokenRepo.dir);
    const t1Broken = writeActiveTicket(brokenRepo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    const t2Broken = writeActiveTicket(brokenRepo.dir, { id: 'T2', rails: ['test/frozen.test.mjs'], setCurrentTicket: false });
    const brokenAdlc = join(brokenRepo.dir, '.adlc');
    writeFileSync(join(brokenAdlc, 'admin.pub'), ed.publicKeyPem, 'utf8');

    const brokenRaw = [
      JSON.stringify({ seq: 1, gate: 'p5', ts: '2026-06-01T00:00:01.000Z', ticket: 'T2', data: { verdict: 'approve' }, files: {}, prev: null }),
      JSON.stringify({ seq: 2, gate: 'p5', ts: '2026-06-01T00:00:02.000Z', ticket: 'T1', data: { verdict: 'approve' }, files: {}, prev: '0'.repeat(64) }),
      JSON.stringify({ seq: 3, gate: 'p5', ts: '2026-06-01T00:00:03.000Z', ticket: 'T1', data: { verdict: 'needs-attention' }, files: {}, prev: '0'.repeat(64) }),
    ];
    writeFileSync(join(brokenAdlc, 'manifest.jsonl'), `${brokenRaw.join('\n')}\n`, 'utf8');

    const failures = [];

    repairMod.repairChain({
      dir: brokenAdlc,
      reason: 'tier3 ed25519 repair chain',
      write: true,
      attestUnsigned: true,
      key: ed.privateKeyEnv,
    });

    const repairedEntries = readFileSync(join(brokenAdlc, 'manifest.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    if (!repairedEntries.every((e) => e.sigAlg === 'ed25519')) {
      failures.push(`repairChain omitted sigAlg:"ed25519" on repaired entries (${JSON.stringify(repairedEntries.map((e) => e.sigAlg))})`);
    }

    const repVerify = tickets.verifyManifestForest(brokenAdlc, { key: null, requireSignatures: true });
    if (repVerify.valid !== true) {
      failures.push(`verifyManifestForest failed after Ed25519 repairChain (got ${JSON.stringify(repVerify)})`);
    } else {
      const t2RepStop = hookEngine.evaluateStop({
        cwd: brokenRepo.dir,
        ticket: t2Broken,
        requiredGate: 'p5',
        requireEvidence: true,
        key: null,
        env: {},
      });
      if (t2RepStop.decision !== 'allow' || t2RepStop.hasEvidence !== true) {
        failures.push(`post-repair T2 stop should allow (got ${JSON.stringify(t2RepStop)})`);
      }
      const t1RepStop = hookEngine.evaluateStop({
        cwd: brokenRepo.dir,
        ticket: t1Broken,
        requiredGate: 'p5',
        requireEvidence: true,
        key: null,
        env: {},
      });
      if (t1RepStop.decision !== 'block' || t1RepStop.hasEvidence !== false) {
        failures.push(`post-repair T1 revoked stop must block (got ${JSON.stringify(t1RepStop)})`);
      }
    }

    // Independent revocation check on intact Ed25519 repo (guarantees zero masking on origin/main!)
    const t1StopClean = hookEngine.evaluateStop({
      cwd: cleanRepo.dir,
      ticket: t1Clean,
      requiredGate: 'p5',
      requireEvidence: true,
      key: null,
      env: {},
    });
    if (t1StopClean.root !== cleanRepo.dir || t1StopClean.decision !== 'block' || t1StopClean.hasEvidence !== false) {
      failures.push(`evaluateStop failed to block on revoked T1 Ed25519 entry (got ${JSON.stringify(t1StopClean)})`);
    }

    assert.deepEqual(failures, [], `T3-03.3 repairChain->verify->stop failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-03.4: prosecute attestation-store + cross-model preserve historical HMAC & unscoped/cross-author revocations in pure-Ed25519 mode', async () => {
    const attStore = await importTarget('packages/prosecute/lib/attestation-store.mjs');
    const crossModel = await importTarget('packages/prosecute/lib/cross-model.mjs');

    const ed = generateSyntheticEd25519();
    const hmacKey = generateSyntheticHmacKey();
    const tmpDir = track(makeTempDir('adlc-e2e-t3-03-att-'));
    const storePath = join(tmpDir, 'attestations.jsonl');

    const rev1 = 'a'.repeat(40);
    const rev2 = 'b'.repeat(40);
    const rev3 = 'c'.repeat(40);

    const e1 = signEd25519Entry(
      {
        seq: 1,
        gate: 'cross-model-review',
        ts: '2026-06-01T00:00:01.000Z',
        ticket: 'T2',
        data: { verdict: 'approve', provider: 'openai', authorProvider: 'anthropic', revision: rev2 },
        files: {},
        prev: null,
      },
      ed.privateKey,
    );
    const raw1 = JSON.stringify(e1);

    const e2 = signHmacEntry(
      {
        seq: 2,
        gate: 'cross-model-review',
        ts: '2026-06-01T00:00:02.000Z',
        ticket: 'T1',
        data: { verdict: 'needs-attention', provider: 'openai', authorProvider: 'anthropic', revision: rev1 },
        files: {},
        prev: sha256Hex(raw1),
      },
      hmacKey,
    );
    const raw2 = JSON.stringify(e2);

    const e3 = signEd25519Entry(
      {
        seq: 3,
        gate: 'cross-model-review',
        ts: '2026-06-01T00:00:03.000Z',
        ticket: 'T3',
        data: { verdict: 'needs-attention', provider: 'openai', authorProvider: 'google', revision: rev3 },
        files: {},
        prev: sha256Hex(raw2),
      },
      ed.privateKey,
    );
    const raw3 = JSON.stringify(e3);
    writeFileSync(storePath, `${[raw1, raw2, raw3].join('\n')}\n`, 'utf8');

    const observed = attStore.readObservedAttestations(storePath, { key: null, publicKey: ed.publicKeyPem });

    // Positive control (run FIRST): T2 Ed25519 approve passes cleanly
    const t2Eval = crossModel.evaluateCrossModelRevision({
      prEntries: [e1],
      observedEntries: observed,
      revision: rev2,
      authorProvider: 'anthropic',
      key: null,
      publicKey: ed.publicKeyPem,
      ticket: 'T2',
    });
    assert.equal(t2Eval.satisfied, true, `positive control: T2 approve satisfied (got ${JSON.stringify(t2Eval)})`);
    assert.equal(t2Eval.truncationDetected, false, 'positive control: T2 has no truncation');

    // Bug assertions (non-masking):
    const failures = [];

    // (a) Historical HMAC needs-attention revocation in pure-Ed25519 mode (key: null)
    const t1Approve = signEd25519Entry(
      {
        seq: 1,
        gate: 'cross-model-review',
        ts: '2026-06-02T00:00:01.000Z',
        ticket: 'T1',
        data: { verdict: 'approve', provider: 'openai', authorProvider: 'anthropic', revision: rev1 },
        files: {},
        prev: null,
      },
      ed.privateKey,
    );
    const truncT1 = attStore.assertNoTruncation({
      prEntries: [t1Approve],
      observedEntries: observed,
      revision: rev1,
      key: null,
      publicKey: ed.publicKeyPem,
      ticket: 'T1',
    });
    if (truncT1.ok !== false) {
      failures.push(`assertNoTruncation dropped historical HMAC needs-attention in pure-Ed25519 mode (got ${JSON.stringify(truncT1)})`);
    }
    const t1Eval = crossModel.evaluateCrossModelRevision({
      prEntries: [t1Approve],
      observedEntries: observed,
      revision: rev1,
      authorProvider: 'anthropic',
      key: null,
      publicKey: ed.publicKeyPem,
      ticket: 'T1',
    });
    if (t1Eval.satisfied !== false) {
      failures.push(`evaluateCrossModelRevision allowed T1 despite truncated historical HMAC revocation (got ${JSON.stringify(t1Eval)})`);
    }

    // (b) Cross-author observed revocation must not be dropped before assertNoTruncation
    const t3Approve = signEd25519Entry(
      {
        seq: 1,
        gate: 'cross-model-review',
        ts: '2026-06-02T00:00:02.000Z',
        ticket: 'T3',
        data: { verdict: 'approve', provider: 'openai', authorProvider: 'anthropic', revision: rev3 },
        files: {},
        prev: null,
      },
      ed.privateKey,
    );
    const t3Eval = crossModel.evaluateCrossModelRevision({
      prEntries: [t3Approve],
      observedEntries: observed,
      revision: rev3,
      authorProvider: 'anthropic',
      key: null,
      publicKey: ed.publicKeyPem,
      ticket: 'T3',
    });
    if (t3Eval.satisfied !== false || t3Eval.truncationDetected !== true) {
      failures.push(`evaluateCrossModelRevision dropped cross-author observed revocation for T3 (got ${JSON.stringify(t3Eval)})`);
    }

    assert.deepEqual(failures, [], `T3-03.4 attestation-store/cross-model revocation failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-03.5: tickets/evidence.mjs Ed25519 admin.pub verification <-> rails-guard bootstrap.mjs .adlc/manifest.d/ seeding guard', async () => {
    const tickets = await importTarget('packages/tickets/index.mjs');
    const bootstrapMod = await importTarget('packages/rails-guard/lib/ci/bootstrap.mjs');

    const ed = generateSyntheticEd25519();

    // Part A — Positive control: real signed Ed25519 ticket evidence records and verifies
    const evRepo = createScratchRepo({ prefix: 'adlc-e2e-t3-03-ev-' });
    track(evRepo.dir);
    const evAdlc = join(evRepo.dir, '.adlc');
    mkdirSync(evAdlc, { recursive: true });
    writeFileSync(join(evAdlc, 'admin.pub'), ed.publicKeyPem, 'utf8');

    const recEntry = tickets.recordTicketEvidence(evRepo.dir, {
      key: ed.privateKeyEnv,
      gate: 'ticket-mutation',
      operation: 'create',
      action: 'apply',
      ticketId: 'T1',
      ticketHash: 'a'.repeat(64),
      storeHash: 'b'.repeat(64),
      transactionId: 'tx-1',
    });
    assert.equal(recEntry.sigAlg, 'ed25519', 'positive control: recordTicketEvidence writes Ed25519 signature');
    const evVerify = tickets.verifyManifestForest(evAdlc, { key: null, requireSignatures: true });
    assert.equal(evVerify.valid, true, `positive control: Ed25519 ticket evidence verifies (got ${JSON.stringify(evVerify)})`);

    // Part B — Positive control: clean first-bootstrap PR (only .adlc/config.json) passes runBootstrapCheck
    const bootRepo = createScratchRepo({ prefix: 'adlc-e2e-t3-03-boot-' });
    track(bootRepo.dir);
    bootRepo.git(['checkout', '-b', 'feat/clean-boot']);
    bootRepo.writeFile(
      '.adlc/config.json',
      `${JSON.stringify({ securityMode: 'unsigned-fallback', acknowledgedNewRailBypass: true }, null, 2)}\n`,
    );
    bootRepo.commit('clean bootstrap');
    const cleanBoot = bootstrapMod.runBootstrapCheck({ cwd: bootRepo.dir, base: 'main', env: {} });
    assert.ok(Array.isArray(cleanBoot.messages), 'positive control: clean first bootstrap passes runBootstrapCheck');

    // Bug assertions (non-masking):
    const failures = [];

    // Bug A: forged unsigned duplicate entry in a repo with .adlc/admin.pub MUST NOT be trusted
    // as idempotent matching evidence when key: null is passed!
    const forgedRepo = createScratchRepo({ prefix: 'adlc-e2e-t3-03-ev-forge-' });
    track(forgedRepo.dir);
    const forgedAdlc = join(forgedRepo.dir, '.adlc');
    mkdirSync(forgedAdlc, { recursive: true });
    writeFileSync(join(forgedAdlc, 'admin.pub'), ed.publicKeyPem, 'utf8');
    const forgedLine = JSON.stringify({
      seq: 1,
      gate: 'ticket-mutation',
      ts: '2026-06-01T00:00:01.000Z',
      ticket: 'T1',
      data: {
        operation: 'create',
        action: 'apply',
        transactionId: 'tx-forge',
        revision: null,
        ticketHash: 'a'.repeat(64),
        storeHash: 'b'.repeat(64),
        bindingScope: 'ticket',
      },
      files: {},
      prev: null,
    });
    writeFileSync(join(forgedAdlc, 'manifest.jsonl'), `${forgedLine}\n`, 'utf8');

    try {
      const res = tickets.recordTicketEvidence(forgedRepo.dir, {
        key: null,
        gate: 'ticket-mutation',
        operation: 'create',
        action: 'apply',
        ticketId: 'T1',
        ticketHash: 'a'.repeat(64),
        storeHash: 'b'.repeat(64),
        transactionId: 'tx-forge',
        revision: null,
      });
      // If it returned seq:1 without appending or throwing, it blindly trusted the forged unsigned line despite admin.pub!
      const linesAfter = readFileSync(join(forgedAdlc, 'manifest.jsonl'), 'utf8').trim().split('\n').filter(Boolean);
      if (res?.seq === 1 && linesAfter.length === 1) {
        failures.push('recordTicketEvidence(key:null) trusted forged unsigned entry as idempotent match despite .adlc/admin.pub');
      }
    } catch {
      // Throwing / refusing unsigned evidence under admin.pub is valid fail-closed behavior!
    }

    // Bug B: first-bootstrap PR seeding .adlc/manifest.d/<segment>.jsonl MUST throw
    bootRepo.git(['checkout', 'main']);
    bootRepo.git(['checkout', '-b', 'feat/seeded-boot']);
    bootRepo.writeFile(
      '.adlc/config.json',
      `${JSON.stringify({ securityMode: 'unsigned-fallback', acknowledgedNewRailBypass: true }, null, 2)}\n`,
    );
    const segName = `main-${generateSyntheticUlid()}.jsonl`;
    bootRepo.writeFile(
      `.adlc/manifest.d/${segName}`,
      `${JSON.stringify({ seq: 1, gate: 'p5', ts: '2026-06-01T00:00:01.000Z', ticket: 'T1', data: { verdict: 'approve' }, files: {}, prev: null, anchor: null, branch: 'main' })}\n`,
    );
    bootRepo.commit('seeded manifest.d bootstrap');

    let seededRejected = false;
    try {
      bootstrapMod.runBootstrapCheck({ cwd: bootRepo.dir, base: 'main', env: {} });
    } catch {
      seededRejected = true;
    }
    if (!seededRejected) {
      failures.push('runBootstrapCheck accepted first-bootstrap PR that seeded .adlc/manifest.d/ evidence segment');
    }

    assert.deepEqual(failures, [], `T3-03.5 evidence/bootstrap failures:\n- ${failures.join('\n- ')}`);
  });
});
