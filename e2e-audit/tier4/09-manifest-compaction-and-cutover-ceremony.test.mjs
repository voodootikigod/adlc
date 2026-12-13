// Tier 4 — Scenario 9: Legacy HMAC -> Ed25519 Cutover Ceremony -> Forged-Sibling Rejection -> Compaction
// Exercises the real-world operator migration ceremony end-to-end: legacy HMAC root -> install .adlc/admin.pub ->
// gate-manifest migrate -> post-cutover Ed25519 segments -> forged-sibling rejection -> compactManifestSegments,
// plus dual-mode forged-sibling rejection and historical HMAC revocation preservation in attestation-store.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { importTarget, importTargetOptional } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, writeActiveTicket } from '../lib/git-repo.mjs';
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

describe('Tier 4 — Scenario 9: Manifest Compaction & Ed25519 Cutover Ceremony', () => {
  it('Scenario 9a: legacy HMAC root -> gate-manifest migrate Ed25519 cutover -> post-cutover segments -> forged-sibling rejection -> compactManifestSegments', async () => {
    const tickets = await importTarget('packages/tickets/index.mjs');
    const compactMod = await importTargetOptional('packages/tickets/lib/manifest-compact.mjs');
    const compactManifestSegments = compactMod?.compactManifestSegments ?? tickets?.compactManifestSegments;

    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t4-s9a-',
      initialFiles: {
        'README.md': '# cutover test\n',
        '.gitignore': '.adlc/manifest.d/.lineage\n.adlc/manifest.d/*.lock\n',
      },
    });
    track(repo.dir);

    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    writeActiveTicket(repo.dir, { id: 'T2', rails: ['test/frozen.test.mjs'], setCurrentTicket: false });

    const hmacKey = generateSyntheticHmacKey();
    const ed = generateSyntheticEd25519();
    const adlcDir = join(repo.dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });

    // Write legacy HMAC-signed root manifest (2 entries, no manifest.d/, no admin.pub yet)
    const r1 = signHmacEntry(
      { seq: 1, gate: 'p0', ts: '2026-06-01T00:00:01.000Z', ticket: 'T1', data: { ok: true }, files: {}, prev: null },
      hmacKey,
    );
    const raw1 = JSON.stringify(r1);
    const r2 = signHmacEntry(
      { seq: 2, gate: 'p4', ts: '2026-06-01T00:00:02.000Z', ticket: 'T1', data: { ok: true }, files: {}, prev: sha256Hex(raw1) },
      hmacKey,
    );
    const raw2 = JSON.stringify(r2);
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${raw1}\n${raw2}\n`, 'utf8');
    repo.commit('legacy HMAC root');

    // Step 1 — Positive control (runs FIRST — passes GREEN on origin/main):
    const baseVerify = runTargetBin(
      'packages/gate-manifest/bin/gate-manifest.mjs',
      ['verify', '--json'],
      { cwd: repo.dir, env: { ADLC_MANIFEST_KEY: hmacKey } },
    );
    assert.equal(baseVerify.status, 0, `positive control: legacy HMAC root verifies (stderr=${baseVerify.stderr})`);
    const baseJson = JSON.parse(baseVerify.stdout);
    assert.equal(baseJson.valid, true, 'positive control: legacy HMAC valid === true');
    assert.equal(baseJson.signed, true, 'positive control: legacy HMAC signed === true');
    assert.equal(baseJson.count, 2, 'positive control: legacy HMAC count === 2');

    // Collect all ceremony failures non-maskingly
    const failures = [];

    // Step 2 — Install .adlc/admin.pub + real gate-manifest migrate with Ed25519 private key
    writeFileSync(join(adlcDir, 'admin.pub'), ed.publicKeyPem, 'utf8');
    const migRes = runTargetBin(
      'packages/gate-manifest/bin/gate-manifest.mjs',
      ['migrate', '--reason', 'ed25519 cutover ceremony', '--write', '--json'],
      { cwd: repo.dir, env: { ADLC_MANIFEST_KEY: ed.privateKeyEnv } },
    );
    let migJson = null;
    try {
      migJson = JSON.parse(migRes.stdout);
    } catch {
      migJson = null;
    }
    if (migRes.status !== 0 || migJson?.written !== true) {
      failures.push(`F09 gate-manifest migrate failed (status=${migRes.status}, stdout=${migRes.stdout.trim()}, stderr=${migRes.stderr.trim()})`);
    }

    const rootLines = readFileSync(join(adlcDir, 'manifest.jsonl'), 'utf8').trim().split('\n').filter(Boolean);
    const cutoverEntry = JSON.parse(rootLines[rootLines.length - 1]);
    if (cutoverEntry.gate !== 'manifest-cutover' || cutoverEntry.sigAlg !== 'ed25519') {
      failures.push(`F09 migrate cutover entry missing gate:"manifest-cutover" or sigAlg:"ed25519" (got ${JSON.stringify(cutoverEntry)})`);
    }

    // Step 3 — Append 3 post-cutover Ed25519 segments (on main, feat/seg2, and active open-lineage feat/seg3)
    if (migRes.status === 0 && migJson?.written === true) {
      const rec1 = runTargetBin(
        'packages/gate-manifest/bin/gate-manifest.mjs',
        ['record', 'p5', '--ticket', 'T1', '--data', '{"verdict":"approve"}', '--json'],
        { cwd: repo.dir, env: { ADLC_MANIFEST_KEY: ed.privateKeyEnv } },
      );
      if (rec1.status !== 0 || JSON.parse(rec1.stdout).sigAlg !== 'ed25519') {
        failures.push(`gate-manifest record seg1 failed (status=${rec1.status}, out=${rec1.stdout.trim()})`);
      }

      repo.git(['checkout', '-b', 'feat/seg2']);
      const rec2 = runTargetBin(
        'packages/gate-manifest/bin/gate-manifest.mjs',
        ['record', 'p4', '--ticket', 'T2', '--data', '{"ok":true}', '--json'],
        { cwd: repo.dir, env: { ADLC_MANIFEST_KEY: ed.privateKeyEnv } },
      );
      if (rec2.status !== 0 || JSON.parse(rec2.stdout).sigAlg !== 'ed25519') {
        failures.push(`gate-manifest record seg2 failed (status=${rec2.status}, out=${rec2.stdout.trim()})`);
      }

      repo.git(['checkout', '-b', 'feat/seg3']);
      const rec3 = runTargetBin(
        'packages/gate-manifest/bin/gate-manifest.mjs',
        ['record', 'p4', '--ticket', 'T2', '--data', '{"ok":true}', '--json'],
        { cwd: repo.dir, env: { ADLC_MANIFEST_KEY: ed.privateKeyEnv } },
      );
      if (rec3.status !== 0 || JSON.parse(rec3.stdout).sigAlg !== 'ed25519') {
        failures.push(`gate-manifest record seg3 failed (status=${rec3.status}, out=${rec3.stdout.trim()})`);
      }
      repo.commit('post-cutover Ed25519 segments');

      const segDir = join(adlcDir, 'manifest.d');
      const segFiles = readdirSync(segDir).filter((f) => f.endsWith('.jsonl')).sort();
      if (segFiles.length < 3) {
        failures.push(`expected >=3 .jsonl segments after three records, got ${segFiles.length}`);
      }

      // Zero-secret verification
      const zeroVer = tickets.verifyManifestForest(adlcDir, { key: null, requireSignatures: true });
      if (zeroVer.valid !== true || zeroVer.signed !== true) {
        failures.push(`F01 zero-secret verifyManifestForest failed post-cutover (got ${JSON.stringify(zeroVer)})`);
      }
      const cliZeroVer = runTargetBin('packages/gate-manifest/bin/gate-manifest.mjs', ['verify', '--json'], { cwd: repo.dir });
      if (cliZeroVer.status !== 0 || JSON.parse(cliZeroVer.stdout).valid !== true) {
        failures.push(`F01 zero-secret gate-manifest verify failed post-cutover (status=${cliZeroVer.status}, out=${cliZeroVer.stdout.trim()})`);
      }
      try {
        const own = tickets.readOwnChains(adlcDir, { cwd: repo.dir, key: null });
        if (!Array.isArray(own) || own.length === 0) {
          failures.push(`F01 readOwnChains returned empty in zero-secret Ed25519 mode (got ${JSON.stringify(own)})`);
        }
      } catch (err) {
        failures.push(`F01 readOwnChains threw in zero-secret Ed25519 mode: ${err.message}`);
      }

      // Step 4 — Forged-sibling injection & rejection (unsigned + bogus-HMAC)
      const rootAnchor = {
        segment: 'root',
        seq: rootLines.length,
        lineHash: sha256Hex(rootLines[rootLines.length - 1]),
      };
      const forgedUnsignedPath = join(segDir, `forged-unsigned-${generateSyntheticUlid(Date.now() + 1000)}.jsonl`);
      const forgedHmacPath = join(segDir, `forged-hmac-${generateSyntheticUlid(Date.now() + 2000)}.jsonl`);
      try {
        writeFileSync(
          forgedUnsignedPath,
          `${JSON.stringify({ seq: 1, gate: 'p5', ts: '2026-06-03T00:00:01.000Z', ticket: 'T1', data: { verdict: 'approve' }, files: {}, prev: null, anchor: rootAnchor, branch: 'feat/attack' })}\n`,
          'utf8',
        );
        const verUns = tickets.verifyManifestForest(adlcDir, { key: null, requireSignatures: true });
        const cliUns = runTargetBin('packages/gate-manifest/bin/gate-manifest.mjs', ['verify'], { cwd: repo.dir });
        if (verUns.valid !== false || cliUns.status !== 2) {
          failures.push(`F01 forged unsigned sibling not rejected zero-secret (lib=${verUns.valid}, cli=${cliUns.status})`);
        }
        rmSync(forgedUnsignedPath, { force: true });

        writeFileSync(
          forgedHmacPath,
          `${JSON.stringify({ seq: 1, gate: 'p5', ts: '2026-06-03T00:00:02.000Z', ticket: 'T1', data: { verdict: 'approve' }, files: {}, prev: null, anchor: rootAnchor, branch: 'feat/attack', sigVersion: 2, sig: 'deadbeef'.repeat(8) })}\n`,
          'utf8',
        );
        const verHmac = tickets.verifyManifestForest(adlcDir, { key: null, requireSignatures: true });
        const cliHmac = runTargetBin('packages/gate-manifest/bin/gate-manifest.mjs', ['verify'], { cwd: repo.dir });
        if (verHmac.valid !== false || cliHmac.status !== 2) {
          failures.push(`F01 forged bogus-HMAC sibling not rejected zero-secret (lib=${verHmac.valid}, cli=${cliHmac.status})`);
        }
      } finally {
        rmSync(forgedUnsignedPath, { force: true });
        rmSync(forgedHmacPath, { force: true });
      }
    }

    // Step 5 — Manifest compaction ceremony (compactManifestSegments)
    if (typeof compactManifestSegments !== 'function') {
      failures.push('F08 compactManifestSegments is not exported from packages/tickets/lib/manifest-compact.mjs or packages/tickets/index.mjs');
    } else if (migRes.status === 0 && migJson?.written === true) {
      const segDir = join(adlcDir, 'manifest.d');
      const beforeFiles = readdirSync(segDir).filter((f) => f.endsWith('.jsonl')).sort();
      const beforeSnap = Object.fromEntries(beforeFiles.map((f) => [f, readFileSync(join(segDir, f), 'utf8')]));
      const lineageFile = join(segDir, '.lineage');
      const activeLineageSeg = existsSync(lineageFile) ? JSON.parse(readFileSync(lineageFile, 'utf8')).segment : null;
      if (!activeLineageSeg || !/^feat-seg3-.*\.jsonl$/.test(activeLineageSeg)) {
        failures.push(`F08 expected active .lineage segment matching feat-seg3-*.jsonl, got ${JSON.stringify(activeLineageSeg)}`);
      }

      // Dry-run (omitted write/dryRun default AND explicit write:false, dryRun:true)
      await compactManifestSegments(adlcDir, { key: ed.privateKeyEnv });
      await compactManifestSegments(adlcDir, { key: ed.privateKeyEnv, write: false, dryRun: true });
      const afterDryFiles = readdirSync(segDir).filter((f) => f.endsWith('.jsonl')).sort();
      const afterDrySnap = Object.fromEntries(afterDryFiles.map((f) => [f, readFileSync(join(segDir, f), 'utf8')]));
      if (JSON.stringify(beforeSnap) !== JSON.stringify(afterDrySnap)) {
        failures.push('F08 compactManifestSegments dry-run mutated segment files on disk');
      }

      // Apply compaction (compacts closed main + feat/seg2 segments while preserving active open-lineage feat/seg3)
      await compactManifestSegments(adlcDir, { key: ed.privateKeyEnv, write: true, dryRun: false });
      const afterApplyFiles = readdirSync(segDir).filter((f) => f.endsWith('.jsonl')).sort();
      const reducedOrReplaced = afterApplyFiles.length < beforeFiles.length
        || beforeFiles.some((f) => !existsSync(join(segDir, f)));
      if (!reducedOrReplaced || afterApplyFiles.length !== beforeFiles.length - 1) {
        failures.push(`F08 compactManifestSegments(write:true) did not reduce segments 3->2 (before=${beforeFiles.length}, after=${afterApplyFiles.length})`);
      }
      if (activeLineageSeg && !existsSync(join(segDir, activeLineageSeg))) {
        failures.push(`F08 compactManifestSegments pruned active open-lineage segment ${activeLineageSeg}`);
      }

      // Find Ed25519 compaction/checkpoint entry across root + segments
      const allEntries = [
        ...readFileSync(join(adlcDir, 'manifest.jsonl'), 'utf8').trim().split('\n').filter(Boolean),
        ...afterApplyFiles.flatMap((f) => readFileSync(join(segDir, f), 'utf8').trim().split('\n').filter(Boolean)),
      ].map((l) => JSON.parse(l));
      const hasCompactCheckpoint = allEntries.some(
        (e) => /compact|checkpoint/i.test(String(e.gate ?? '')) && e.sigAlg === 'ed25519' && typeof e.sig === 'string' && e.sig.length > 0,
      );
      if (!hasCompactCheckpoint) {
        failures.push('F08 compactManifestSegments did not emit an Ed25519-signed compaction/checkpoint entry');
      }

      const postCompVerify = tickets.verifyManifestForest(adlcDir, { key: null, requireSignatures: true });
      const postCompCli = runTargetBin('packages/gate-manifest/bin/gate-manifest.mjs', ['verify', '--json'], { cwd: repo.dir });
      if (postCompVerify.valid !== true || postCompCli.status !== 0) {
        failures.push(`F08 post-compaction zero-secret verification failed (lib=${JSON.stringify(postCompVerify)}, cli=${postCompCli.status})`);
      }
    }

    assert.deepEqual(failures, [], `Scenario 9a cutover & compaction failures:\n- ${failures.join('\n- ')}`);
  });

  it('Scenario 9b: dual-mode legacy HMAC root + Ed25519 segment rejects unattested forged sibling & preserves historical HMAC revocations in attestation-store', async () => {
    const tickets = await importTarget('packages/tickets/index.mjs');
    const attStore = await importTarget('packages/prosecute/lib/attestation-store.mjs');

    const ed = generateSyntheticEd25519();
    const hmacKey = generateSyntheticHmacKey();

    // Positive control 1 (run FIRST): pure-Ed25519 forest without forged sibling verifies cleanly
    const cleanRepo = createScratchRepo({ prefix: 'adlc-e2e-t4-s9b-clean-' });
    track(cleanRepo.dir);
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
    const cleanVer = tickets.verifyManifestForest(cleanForest.dir, { key: null, requireSignatures: true });
    assert.equal(cleanVer.valid, true, `positive control: clean Ed25519 forest verifies (got ${JSON.stringify(cleanVer)})`);

    // Positive control 2 (run FIRST): attestation-store assertNoTruncation passes when PR retains historical HMAC revocation
    const revision = cleanRepo.headSha();
    const hmacRevoke = signHmacEntry(
      {
        seq: 1,
        gate: 'cross-model-review',
        ts: '2026-06-01T00:00:01.000Z',
        ticket: 'T1',
        data: { verdict: 'needs-attention', provider: 'openai', authorProvider: 'anthropic', revision },
        files: {},
        prev: null,
      },
      hmacKey,
    );
    const edApprove = signEd25519Entry(
      {
        seq: 2,
        gate: 'cross-model-review',
        ts: '2026-06-02T00:00:01.000Z',
        ticket: 'T1',
        data: { verdict: 'approve', provider: 'openai', authorProvider: 'anthropic', revision },
        files: {},
        prev: sha256Hex(JSON.stringify(hmacRevoke)),
      },
      ed.privateKey,
    );
    const keptRes = attStore.assertNoTruncation({
      prEntries: [hmacRevoke, edApprove],
      observedEntries: [hmacRevoke, edApprove],
      revision,
      key: null,
      publicKey: ed.publicKeyPem,
      ticket: 'T1',
    });
    assert.equal(keptRes.ok, true, `positive control: assertNoTruncation passes when historical HMAC entry is retained (got ${JSON.stringify(keptRes)})`);

    // Bug assertions (non-masking):
    const failures = [];

    // 1. F01 dual-mode forest forged-sibling attack
    const dualRepo = createScratchRepo({ prefix: 'adlc-e2e-t4-s9b-dual-' });
    track(dualRepo.dir);
    const dualForest = createSyntheticForest(dualRepo.dir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      hmacKey,
      rootMode: 'hmac',
      segments: [
        {
          slug: 'main-ed',
          branch: 'main',
          mode: 'ed25519',
          entries: [{ gate: 'p5', ticket: 'T1', data: { verdict: 'approve' } }],
        },
        {
          slug: 'forged-hmac',
          branch: 'feat/attack',
          mode: 'bogus-hmac',
          entries: [{ gate: 'cross-model-review', ticket: 'T1', data: { verdict: 'approve', provider: 'openai' } }],
        },
      ],
    });
    const dualVer = tickets.verifyManifestForest(dualForest.dir, { key: null, requireSignatures: true });
    if (dualVer.valid !== false) {
      failures.push(`F01 verifyManifestForest accepted forged bogus-HMAC sibling in dual-mode forest (got ${JSON.stringify(dualVer)})`);
    }

    // 2. F09 attestation-store must detect truncated historical HMAC revocation in pure-Ed25519 mode
    const truncRes = attStore.assertNoTruncation({
      prEntries: [edApprove],
      observedEntries: [hmacRevoke, edApprove],
      revision,
      key: null,
      publicKey: ed.publicKeyPem,
      ticket: 'T1',
    });
    if (truncRes.ok !== false) {
      failures.push(`F09 assertNoTruncation dropped historical HMAC needs-attention revocation in pure-Ed25519 mode (got ${JSON.stringify(truncRes)})`);
    }

    assert.deepEqual(failures, [], `Scenario 9b dual-mode & revocation failures:\n- ${failures.join('\n- ')}`);
  });
});
