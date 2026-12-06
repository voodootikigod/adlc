import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '@adlc/core';
import { gitRepo } from '@adlc/core/test-kit';
import { generateEd25519KeyPair, SIG_ALG_ED25519, signEntry } from '@adlc/gate-manifest/lib/sign.mjs';
import { appendManifestEntry, writeEd25519EpochCheckpoint } from '@adlc/gate-manifest';
import { verifyManifestForest } from '@adlc/tickets';
import { record } from '@adlc/gate-manifest/lib/record.mjs';
import { migrate } from '@adlc/gate-manifest/lib/migrate.mjs';
import { enable } from '@adlc/gate-manifest/lib/enable.mjs';
import { lineagePath } from '@adlc/gate-manifest/lib/lineage.mjs';

const CI_BIN = fileURLToPath(new URL('../bin/rails-guard-ci.mjs', import.meta.url));

function runCi(args, { cwd } = {}) {
  return spawnSync(process.execPath, [CI_BIN, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      RAILS_BASE: '',
      BASE_REF: '',
      ADLC_MANIFEST_KEY: '',
      ADLC_MANIFEST_PRIVATE_KEY: '',
    },
  });
}

function makeEd25519BaseRepo(t, { segmented = true } = {}) {
  const root = gitRepo(t, { prefix: 'adlc-ci-ed25519-' }).dir;
  const dir = join(root, '.adlc');
  const pair = generateEd25519KeyPair();
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(root, '.gitignore'), '.adlc/manifest.d/.lineage\n.adlc/manifest.d/*.lock\n.adlc/manifest.lock\n');
  writeFileSync(join(root, 'CODEOWNERS'), '.github/workflows/adlc-rails-guard.yml @owner\n');
  writeFileSync(join(root, '.github', 'workflows', 'adlc-rails-guard.yml'), 'name: rg\n');
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    acknowledgedNewRailBypass: true,
    trustedCodeownersAttested: true,
    securityMode: 'unsigned-fallback',
  }));
  writeFileSync(join(dir, 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', scope: ['src/**'], rails: [], edges: [] }],
  }));
  writeFileSync(join(dir, 'admin.pub'), pair.publicKey);
  record({ gate: 'p0', ticket: 'T1', dir, key: pair.privateKey });
  if (segmented) {
    const mig = migrate(dir, { key: pair.privateKey, reason: 'initial ed25519 forest cutover', write: true });
    assert.equal(mig.written, true);
    execFileSync('rm', ['-f', mig.backupPath]);
  }
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });
  return { root, dir, pair };
}

describe('F09.7 & F09.8 CI Ed25519 verification and bootstrap manifest.d guard', () => {
  it('accepts valid Ed25519 new segment, continuation, epoch checkpoint, and rejects forged/wrong-key/HMAC/unsigned/mixed/HEAD-forged-pub', (t) => {
    const { root, dir, pair } = makeEd25519BaseRepo(t);
    const attacker = generateEd25519KeyPair();

    // Valid new Ed25519 segment -> exit 0
    execFileSync('git', ['checkout', '-qb', 'feat/valid'], { cwd: root });
    appendManifestEntry({ gate: 'p1', ticket: 'T1' }, dir, { cwd: root, key: pair.privateKey });
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'valid segment'], { cwd: root });
    const okRes = runCi(['--base', 'main'], { cwd: root });
    assert.equal(okRes.status, 0, okRes.stderr);

    // Valid Ed25519 epoch checkpoint in PR -> exit 0
    const cp = writeEd25519EpochCheckpoint(dir, { key: pair.privateKey, reason: 'epoch cutover' });
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'valid checkpoint'], { cwd: root });
    const cpOk = runCi(['--base', 'main'], { cwd: root });
    assert.equal(cpOk.status, 0, cpOk.stderr);

    // Tampered epoch checkpoint digest (re-signed by real key with wrong rootLines) -> exit 2
    const cpPath = join(dir, 'manifest.d', cp.segment);
    const cpEntry = JSON.parse(readFileSync(cpPath, 'utf8').trim());
    const badCp = { ...cpEntry, data: { ...cpEntry.data, rootLines: 999, rootSha256: 'a'.repeat(64) } };
    delete badCp.sig;
    badCp.sig = signEntry(pair.privateKey, badCp);
    writeFileSync(cpPath, `${JSON.stringify(badCp)}\n`);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'tampered checkpoint'], { cwd: root });
    const cpBad = runCi(['--base', 'main'], { cwd: root });
    assert.equal(cpBad.status, 2);

    // Return to main and test forged Ed25519 signature -> exit 2
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: root });
    execFileSync('rm', ['-f', lineagePath(dir)]);
    execFileSync('git', ['checkout', '-qb', 'feat/forged'], { cwd: root });
    appendManifestEntry({ gate: 'p1', ticket: 'T1' }, dir, { cwd: root, key: pair.privateKey });
    const segFile = execFileSync('git', ['ls-files', '--others', '--exclude-standard', '.adlc/manifest.d'], { cwd: root, encoding: 'utf8' }).trim();
    const segEntry = JSON.parse(readFileSync(join(root, segFile), 'utf8').trim());
    segEntry.sig = '00'.repeat(64);
    writeFileSync(join(root, segFile), `${JSON.stringify(segEntry)}\n`);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'forged sig'], { cwd: root });
    assert.equal(runCi(['--base', 'main'], { cwd: root }).status, 2);

    // Helper to anchor adversarial segments to root tip
    const rootLines = readFileSync(join(dir, 'manifest.jsonl'), 'utf8').trim().split('\n');
    const rootLast = rootLines.at(-1);
    const rootAnchor = { segment: 'root', seq: JSON.parse(rootLast).seq, lineHash: sha256(rootLast) };

    // Wrong Ed25519 key + HEAD-swapped admin.pub -> exit 2 (must verify against trustedBase admin.pub!)
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: root });
    execFileSync('rm', ['-f', lineagePath(dir)]);
    execFileSync('git', ['checkout', '-qb', 'feat/wrong-key'], { cwd: root });
    writeFileSync(join(dir, 'admin.pub'), attacker.publicKey);
    const attackerEntry = {
      seq: 1,
      anchor: rootAnchor,
      branch: 'feat/wrong-key',
      gate: 'p1',
      ticket: 'T1',
      ts: '2026-01-01T00:00:00.000Z',
      data: {},
      files: {},
      prev: null,
      sigVersion: 2,
      sigAlg: SIG_ALG_ED25519,
    };
    attackerEntry.sig = signEntry(attacker.privateKey, attackerEntry);
    writeFileSync(join(dir, 'manifest.d', 'feat-wrong-01ARZ3NDEKTSV4RRFFQ69G5FAT.jsonl'), `${JSON.stringify(attackerEntry)}\n`);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'attacker key + forged admin.pub'], { cwd: root });
    const wrongRes = runCi(['--base', 'main'], { cwd: root });
    assert.equal(wrongRes.status, 2);
    assert.match(wrongRes.stderr, /signature invalid|Ed25519 signature verification/i);

    // Bogus HMAC entry in new segment -> exit 2
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: root });
    execFileSync('rm', ['-f', lineagePath(dir)]);
    execFileSync('git', ['checkout', '-qb', 'feat/hmac-new'], { cwd: root });
    const hmacEntry = {
      seq: 1,
      anchor: rootAnchor,
      branch: 'feat/hmac-new',
      gate: 'p1',
      ticket: 'T1',
      ts: '2026-01-01T00:00:00.000Z',
      data: {},
      files: {},
      prev: null,
      sigVersion: 2,
    };
    hmacEntry.sig = signEntry('bogus-hmac-key', hmacEntry);
    const hmacSeg = 'feat-hmac-01ARZ3NDEKTSV4RRFFQ69G5FAV.jsonl';
    writeFileSync(join(dir, 'manifest.d', hmacSeg), `${JSON.stringify(hmacEntry)}\n`);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'hmac in ed25519 repo'], { cwd: root });
    const hmacRes = runCi(['--base', 'main'], { cwd: root });
    assert.equal(hmacRes.status, 2);
    assert.match(hmacRes.stderr, /ed25519/i);

    // Mixed [HMAC, Ed25519] new segment -> exit 2
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: root });
    execFileSync('rm', ['-f', lineagePath(dir)]);
    execFileSync('git', ['checkout', '-qb', 'feat/mixed'], { cwd: root });
    const line1 = JSON.stringify(hmacEntry);
    const edEntry = {
      seq: 2,
      gate: 'p2',
      ticket: 'T1',
      ts: '2026-01-01T00:00:01.000Z',
      data: {},
      files: {},
      prev: sha256(line1),
      sigVersion: 2,
      sigAlg: SIG_ALG_ED25519,
    };
    edEntry.sig = signEntry(pair.privateKey, edEntry);
    const mixedSeg = 'feat-mixed-01ARZ3NDEKTSV4RRFFQ69G5FAW.jsonl';
    writeFileSync(join(dir, 'manifest.d', mixedSeg), `${line1}\n${JSON.stringify(edEntry)}\n`);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'mixed segment'], { cwd: root });
    const mixedRes = runCi(['--base', 'main'], { cwd: root });
    assert.equal(mixedRes.status, 2);
  });

  it('validates Ed25519 segment continuations and fails closed (exit 1) on corrupt base admin.pub when PR adds segments', (t) => {
    const { root, dir, pair } = makeEd25519BaseRepo(t);
    // Commit a base segment on main
    appendManifestEntry({ gate: 'p1', ticket: 'T1' }, dir, { cwd: root, key: pair.privateKey });
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base segment'], { cwd: root });

    // Branch extends base segment with valid Ed25519 -> exit 0
    execFileSync('git', ['checkout', '-qb', 'feat/cont-ok'], { cwd: root });
    appendManifestEntry({ gate: 'p2', ticket: 'T1' }, dir, { cwd: root, key: pair.privateKey });
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'valid continuation'], { cwd: root });
    assert.equal(runCi(['--base', 'main'], { cwd: root }).status, 0);

    // Corrupt base admin.pub on a repo where PR adds a segment -> exit 1 (fail closed)
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: root });
    writeFileSync(join(dir, 'admin.pub'), 'CORRUPT-NOT-A-PEM\n');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'corrupt base admin.pub'], { cwd: root });
    execFileSync('git', ['checkout', '-qb', 'feat/corrupt-base-pub'], { cwd: root });
    const segName = 'feat-01ARZ3NDEKTSV4RRFFQ69G5FAV.jsonl';
    writeFileSync(join(dir, 'manifest.d', segName), `${JSON.stringify({ seq: 1, gate: 'p1', anchor: null, prev: null, sigVersion: 2, sigAlg: SIG_ALG_ED25519, sig: '00'.repeat(64) })}\n`);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'new seg'], { cwd: root });
    const corruptRes = runCi(['--base', 'main'], { cwd: root });
    assert.equal(corruptRes.status, 1);
    assert.match(corruptRes.stderr, /base \.adlc\/admin\.pub/);
  });

  it('first bootstrap rejects pre-populated .adlc/manifest.d/ segments, committed .lineage, and malformed .store.json', (t) => {
    const setupUnbootstrapped = () => {
      const root = gitRepo(t, { prefix: 'adlc-boot-seg-' }).dir;
      writeFileSync(join(root, 'README.md'), 'hello\n');
      execFileSync('git', ['add', '-A'], { cwd: root });
      execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });
      execFileSync('git', ['checkout', '-qb', 'bootstrap-pr'], { cwd: root });
      mkdirSync(join(root, '.adlc', 'manifest.d'), { recursive: true });
      writeFileSync(join(root, '.adlc', 'config.json'), JSON.stringify({
        acknowledgedNewRailBypass: true,
        securityMode: 'unsigned-fallback',
      }));
      return root;
    };

    // 1. Pre-populated segment
    const r1 = setupUnbootstrapped();
    writeFileSync(join(r1, '.adlc', 'manifest.d', 'seed-01ARZ3NDEKTSV4RRFFQ69G5FAV.jsonl'), '{"seq":1}\n');
    execFileSync('git', ['add', '-A'], { cwd: r1 });
    execFileSync('git', ['commit', '-qm', 'seed segment'], { cwd: r1 });
    const res1 = runCi(['bootstrap', '--base', 'main'], { cwd: r1 });
    assert.equal(res1.status, 1);
    assert.match(res1.stderr, /manifest\.d\/ segment evidence/);

    // 2. Committed .lineage
    const r2 = setupUnbootstrapped();
    writeFileSync(join(r2, '.adlc', 'manifest.d', '.lineage'), '{"segment":"x"}\n');
    execFileSync('git', ['add', '-A'], { cwd: r2 });
    execFileSync('git', ['commit', '-qm', 'committed lineage'], { cwd: r2 });
    const res2 = runCi(['bootstrap', '--base', 'main'], { cwd: r2 });
    assert.equal(res2.status, 2);
    assert.match(res2.stderr, /\.lineage/);

    // 3. Malformed .store.json
    const r3 = setupUnbootstrapped();
    writeFileSync(join(r3, '.adlc', 'manifest.d', '.store.json'), '{not-json');
    execFileSync('git', ['add', '-A'], { cwd: r3 });
    execFileSync('git', ['commit', '-qm', 'bad marker'], { cwd: r3 });
    const res3 = runCi(['bootstrap', '--base', 'main'], { cwd: r3 });
    assert.equal(res3.status, 2);
    assert.match(res3.stderr, /\.store\.json/);
  });

  it('D6: rejects incomplete ed25519-epoch-checkpoint omitting an existing legacy non-Ed25519 segment', (t) => {
    const root = gitRepo(t, { prefix: 'adlc-ci-d6-incomplete-cp-' }).dir;
    const dir = join(root, '.adlc');
    const pair = generateEd25519KeyPair();
    const legacyKey = 'legacy-hmac-key';
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
    writeFileSync(join(root, '.gitignore'), '.adlc/manifest.d/.lineage\n.adlc/manifest.d/*.lock\n.adlc/manifest.lock\n');
    writeFileSync(join(root, 'CODEOWNERS'), '.github/workflows/adlc-rails-guard.yml @owner\n');
    writeFileSync(join(root, '.github', 'workflows', 'adlc-rails-guard.yml'), 'name: rg\n');
    writeFileSync(join(dir, 'config.json'), JSON.stringify({
      acknowledgedNewRailBypass: true,
      trustedCodeownersAttested: true,
      securityMode: 'unsigned-fallback',
    }));
    writeFileSync(join(dir, 'tickets.json'), JSON.stringify({
      tickets: [{ id: 'T1', title: 't', scope: ['src/**'], rails: [], edges: [] }],
    }));
    record({ gate: 'p0', ticket: 'T1', dir, key: legacyKey });
    const mig = migrate(dir, { key: legacyKey, reason: 'legacy hmac forest cutover', write: true });
    assert.equal(mig.written, true);
    execFileSync('rm', ['-f', mig.backupPath]);

    // Legacy non-Ed25519 segment committed on base alongside admin.pub
    appendManifestEntry({ gate: 'p1', ticket: 'T1' }, dir, { cwd: root, key: legacyKey });
    writeFileSync(join(dir, 'admin.pub'), pair.publicKey);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base with legacy segment'], { cwd: root });

    // Branch 1: incomplete checkpoint with valid root digest but segments: {} omitting legacy segment -> MUST exit 2
    execFileSync('git', ['checkout', '-qb', 'feat/incomplete-cp'], { cwd: root });
    const rootBytes = readFileSync(join(dir, 'manifest.jsonl'));
    const rootLines = rootBytes.toString('utf8').trim().split('\n');
    const rootLast = rootLines.at(-1);
    const incompleteEntry = {
      seq: 1,
      anchor: { segment: 'root', seq: JSON.parse(rootLast).seq, lineHash: sha256(rootLast) },
      branch: 'feat/incomplete-cp',
      gate: 'ed25519-epoch-checkpoint',
      ts: '2026-01-01T00:00:00.000Z',
      data: {
        version: 1,
        reason: 'incomplete checkpoint omitting legacy segment',
        rootLines: rootLines.length,
        rootSha256: sha256(rootBytes),
        segments: {},
      },
      files: {},
      prev: null,
      sigVersion: 2,
      sigAlg: SIG_ALG_ED25519,
    };
    incompleteEntry.sig = signEntry(pair.privateKey, incompleteEntry);
    writeFileSync(join(dir, 'manifest.d', 'ed25519-cutover-01ARZ3NDEKTSV4RRFFQ69G5FAV.jsonl'), `${JSON.stringify(incompleteEntry)}\n`);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'incomplete checkpoint'], { cwd: root });

    const badCi = runCi(['--base', 'main'], { cwd: root });
    assert.equal(badCi.status, 2);
    assert.match(badCi.stderr, /omits non-Ed25519 segment/);
    assert.equal(verifyManifestForest(dir, { key: null, requireSignatures: true }).valid, false);

    // Branch 2: complete checkpoint via writeEd25519EpochCheckpoint -> passes BOTH rails-guard-ci AND verifyManifestForest
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: root });
    execFileSync('git', ['checkout', '-qb', 'feat/complete-cp'], { cwd: root });
    writeEd25519EpochCheckpoint(dir, { key: pair.privateKey, reason: 'complete checkpoint' });
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'complete checkpoint'], { cwd: root });

    const goodCi = runCi(['--base', 'main'], { cwd: root });
    assert.equal(goodCi.status, 0, goodCi.stderr);
    assert.equal(verifyManifestForest(dir, { key: null, requireSignatures: true }).valid, true);
  });
});
