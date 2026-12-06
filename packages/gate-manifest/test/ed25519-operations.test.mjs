import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitRepo, tmp } from '@adlc/core/test-kit';
import { generateEd25519KeyPair, SIG_ALG_ED25519 } from '../lib/sign.mjs';
import { record, appendManifestEntry } from '../lib/record.mjs';
import { verify } from '../lib/verify.mjs';
import { migrate, planMigrate } from '../lib/migrate.mjs';
import { repairChain } from '../lib/repair.mjs';
import { migrateBranch, planMigrateBranch } from '../lib/migrate-branch.mjs';
import { adopt, planAdopt } from '../lib/adopt.mjs';
import { enable } from '../lib/enable.mjs';
import { lineagePath, markerPath } from '../lib/lineage.mjs';

const BIN = fileURLToPath(new URL('../bin/gate-manifest.mjs', import.meta.url));

function runCli(args, { cwd, env = {} } = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      ADLC_MANIFEST_KEY: '',
      ADLC_MANIFEST_PRIVATE_KEY: '',
      ...env,
    },
  });
}

function setupForestRepo(t, { withAdminPub = true } = {}) {
  const root = gitRepo(t, { prefix: 'adlc-ed25519-ops-' }).dir;
  const dir = join(root, '.adlc');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, '.gitignore'), '.adlc/*\n!.adlc/manifest.jsonl\n!.adlc/admin.pub\n!.adlc/manifest.d/\n.adlc/manifest.d/.lineage\n.adlc/manifest.d/*.lock\n');
  const pair = generateEd25519KeyPair();
  if (withAdminPub) {
    writeFileSync(join(dir, 'admin.pub'), pair.publicKey);
  }
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });
  return { root, dir, pair };
}

describe('F09 Ed25519 operations in gate-manifest', () => {
  it('migrate writes sigAlg: ed25519 seals & cutover, passes zero-secret verify, and refuses mismatched key', (t) => {
    const { dir, pair } = setupForestRepo(t);
    const wrongPair = generateEd25519KeyPair();

    record({
      gate: 'cross-model-review',
      ticket: 'T1',
      rawData: JSON.stringify({ provider: 'openai', authorProvider: 'anthropic', revision: 'rev-1', verdict: 'approve' }),
      dir,
      key: pair.privateKey,
    });

    assert.throws(
      () => migrate(dir, { key: wrongPair.privateKey, reason: 'cutover with wrong key', write: true }),
      /does not match admin\.pub/,
    );

    const res = migrate(dir, { key: pair.privateKey, reason: 'ed25519 cutover test', write: true });
    assert.equal(res.decision, 'applied');
    assert.equal(res.written, true);
    assert.equal(res.seals.length, 1);

    const lines = readFileSync(join(dir, 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.at(-2).sigAlg, SIG_ALG_ED25519);
    assert.equal(lines.at(-1).gate, 'manifest-cutover');
    assert.equal(lines.at(-1).sigAlg, SIG_ALG_ED25519);

    const verified = verify(dir, { key: null, requireSignatures: true });
    assert.equal(verified.valid, true, verified.message);
    assert.equal(verified.signed, true);
  });

  it('repairChain re-signs Ed25519 entries cleanly, strips sigAlg via RESERVED, and refuses HMAC downgrade or key mismatch', (t) => {
    const dir = tmp(t, 'adlc-ed25519-repair-');
    const pair = generateEd25519KeyPair();
    const wrongPair = generateEd25519KeyPair();
    writeFileSync(join(dir, 'admin.pub'), pair.publicKey);

    record({ gate: 'p1', ticket: 'T1', dir, key: pair.privateKey });
    record({ gate: 'p2', ticket: 'T1', dir, key: pair.privateKey });

    // Break prev hash on line 2 while keeping signatures valid per-entry? Wait: break seq by duplicating line 1
    // Actually simulate a valid-sig entry whose prev link broke (e.g. git merge concat of two chains).
    const rawLines = readFileSync(join(dir, 'manifest.jsonl'), 'utf8').trim().split('\n');
    writeFileSync(join(dir, 'manifest.jsonl'), `${rawLines[0]}\n${rawLines[0]}\n`);

    assert.throws(
      () => repairChain({ dir, reason: 'downgrade attempt', key: 'legacy-hmac-secret', write: true }),
      /refusing to downgrade to HMAC/,
    );
    assert.throws(
      () => repairChain({ dir, reason: 'wrong ed25519 key', key: wrongPair.privateKey, write: true }),
      /does not match admin\.pub/,
    );

    const repaired = repairChain({ dir, reason: 'repair duplicate line after merge', key: pair.privateKey, write: true });
    assert.equal(repaired.ok, true);

    const lines = readFileSync(join(dir, 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.ok(lines.every((e) => e.sigAlg === SIG_ALG_ED25519 && e.sigVersion === 2));

    const verified = verify(dir, { key: null, requireSignatures: true });
    assert.equal(verified.valid, true, verified.message);
  });

  it('migrateBranch salvages Ed25519 root-tail entries without reserved sigAlg error and refuses HMAC downgrade', (t) => {
    const { root, dir, pair } = setupForestRepo(t);
    const wrongPair = generateEd25519KeyPair();

    // Common base entry on main
    record({ gate: 'p0', ticket: 'T0', dir, key: pair.privateKey });
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base manifest'], { cwd: root });

    // Branch adds Ed25519 entry before main cuts over
    execFileSync('git', ['checkout', '-qb', 'feat/ed25519'], { cwd: root });
    record({ gate: 'p4', ticket: 'T1', dir, key: pair.privateKey });
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'branch work'], { cwd: root });
    const branchPreRebaseSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

    // Main cuts over
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: root });
    const cut = migrate(dir, { key: pair.privateKey, reason: 'main ed25519 cutover', write: true });
    assert.equal(cut.written, true);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'cutover'], { cwd: root });

    // Switch back to branch and take main's frozen root + marker
    execFileSync('git', ['checkout', '-q', 'feat/ed25519'], { cwd: root });
    execFileSync('git', ['checkout', 'main', '--', '.adlc/manifest.jsonl', '.adlc/manifest.d/.store.json'], { cwd: root });

    assert.throws(
      () => migrateBranch(dir, { key: wrongPair.privateKey, sourceRef: branchPreRebaseSha, cwd: root, write: true }),
      /does not match admin\.pub/,
    );

    const hmacRefused = migrateBranch(dir, { key: 'hmac-secret', sourceRef: branchPreRebaseSha, cwd: root, write: true });
    assert.equal(hmacRefused.decision, 'refuse-tampered');

    const salvaged = migrateBranch(dir, { key: pair.privateKey, sourceRef: branchPreRebaseSha, cwd: root, write: true });
    assert.equal(salvaged.decision, 'applied');
    assert.equal(salvaged.written, true);
    assert.ok(salvaged.segment);

    const verified = verify(dir, { key: null, requireSignatures: true });
    assert.equal(verified.valid, true, verified.message);
  });

  it('adopt supports zero-secret verification via admin.pub and rejects unsigned/wrong-key/corrupt admin.pub', (t) => {
    const { root, dir, pair } = setupForestRepo(t);
    const otherPair = generateEd25519KeyPair();

    const en = enable(dir, { write: true, auth: 'keyed' });
    assert.equal(en.written, true);

    execFileSync('git', ['checkout', '-qb', 'feat/adopt-ed'], { cwd: root });
    appendManifestEntry({ gate: 'p1', ticket: 'T1' }, dir, { cwd: root, key: pair.privateKey });
    // Remove local .lineage token to simulate fresh clone
    execFileSync('rm', ['-f', lineagePath(dir)]);

    // Zero-secret list via admin.pub
    const listed = planAdopt(dir, { cwd: root, key: null });
    assert.equal(listed.decision, 'list');
    assert.equal(listed.candidates.length, 1);
    assert.equal(listed.candidates[0].authenticated, true);

    // Zero-secret adopt via admin.pub
    const adopted = adopt(dir, { cwd: root, key: null, segment: listed.candidates[0].name, write: true });
    assert.equal(adopted.decision, 'adopted');
    assert.equal(adopted.written, true);

    // Wrong admin.pub fails authentication
    writeFileSync(join(dir, 'admin.pub'), otherPair.publicKey);
    const wrongKey = planAdopt(dir, { cwd: root, key: null, segment: listed.candidates[0].name });
    assert.equal(wrongKey.decision, 'refuse-unauthenticated');

    // Corrupt admin.pub fails closed
    writeFileSync(join(dir, 'admin.pub'), 'NOT A VALID PEM');
    const corrupt = planAdopt(dir, { cwd: root, key: null });
    assert.equal(corrupt.decision, 'refuse-nonconforming-store');
    assert.match(corrupt.reason, /admin\.pub/);
  });

  it('CLI compact and ed25519-cutover support dry-run default, --write, --json, mutual-exclusion refusal, and post-op verify', (t) => {
    const { root, dir, pair } = setupForestRepo(t);
    const hmacKey = 'legacy-hmac-test-key';

    // Write pre-Ed25519 HMAC root entry, then enable segmented mode via migrate
    record({ gate: 'p0', ticket: 'T0', dir, key: hmacKey });
    const mig = migrate(dir, { key: hmacKey, reason: 'legacy hmac cutover', write: true });
    assert.equal(mig.written, true);

    // Create 3 distinct branch segments so compaction has eligible segments
    for (const br of ['feat/a', 'feat/b', 'feat/c']) {
      execFileSync('git', ['checkout', '-qb', br], { cwd: root });
      appendManifestEntry({ gate: 'p1', ticket: br }, dir, { cwd: root, key: pair.privateKey });
      execFileSync('rm', ['-f', lineagePath(dir)]);
      execFileSync('git', ['checkout', '-q', 'main'], { cwd: root });
    }

    // Mutual exclusion checks
    assert.equal(runCli(['ed25519-cutover', '--dir', dir, '--write', '--dry-run'], { cwd: root }).status, 1);
    assert.equal(runCli(['compact', '--dir', dir, '--write', '--dry-run'], { cwd: root }).status, 1);

    // ed25519-cutover dry-run -> write -> verify
    const cutDry = runCli(['ed25519-cutover', '--dir', dir, '--json'], { cwd: root });
    assert.equal(cutDry.status, 0, cutDry.stderr);
    const cutDryJson = JSON.parse(cutDry.stdout);
    assert.equal(cutDryJson.dryRun, true);
    assert.equal(cutDryJson.applied, false);
    assert.equal(cutDryJson.adminPubPresent, true);

    const cutWrite = runCli(['ed25519-cutover', '--dir', dir, '--write', '--reason', 'cutover to ed25519', '--json'], {
      cwd: root,
      env: { ADLC_MANIFEST_PRIVATE_KEY: pair.privateKey },
    });
    assert.equal(cutWrite.status, 0, cutWrite.stderr);
    const cutWriteJson = JSON.parse(cutWrite.stdout);
    assert.equal(cutWriteJson.applied, true);
    assert.match(cutWriteJson.segment, /^ed25519-cutover-/);

    // compact dry-run -> write -> verify
    const compDry = runCli(['compact', '--dir', dir, '--keep-recent', '1', '--min-segments', '1', '--json'], { cwd: root });
    assert.equal(compDry.status, 0, compDry.stderr);
    const compDryJson = JSON.parse(compDry.stdout);
    assert.equal(compDryJson.dryRun, true);
    assert.equal(compDryJson.applied, false);
    assert.ok(compDryJson.compactedSegmentCount >= 1);

    const compWrite = runCli(['compact', '--dir', dir, '--keep-recent', '1', '--min-segments', '1', '--write', '--json'], {
      cwd: root,
      env: { ADLC_MANIFEST_PRIVATE_KEY: pair.privateKey },
    });
    assert.equal(compWrite.status, 0, compWrite.stderr);
    const compWriteJson = JSON.parse(compWrite.stdout);
    assert.equal(compWriteJson.applied, true);
    assert.match(compWriteJson.targetSegment, /^compaction-/);

    const ver = runCli(['verify', '--dir', dir, '--json'], { cwd: root });
    assert.equal(ver.status, 0, ver.stderr);
    assert.equal(JSON.parse(ver.stdout).valid, true);
  });

  it('D7: migrate refuses HMAC downgrade on Ed25519 root and corrupt admin.pub BEFORE any disk write', (t) => {
    const { dir, pair } = setupForestRepo(t);
    record({ gate: 'p0', ticket: 'T1', dir, key: pair.privateKey });

    const beforeBytes = readFileSync(join(dir, 'manifest.jsonl'));

    // Dry-run plan refuses HMAC downgrade
    const plan = planMigrate(dir, { key: 'legacy-hmac-secret', reason: 'downgrade attempt' });
    assert.equal(plan.decision, 'refuse-ed25519-downgrade');
    assert.match(plan.reason, /Ed25519/);

    // --write also refuses cleanly with ZERO disk mutation (no root append, no backup, no .store.json)
    const writeRes = migrate(dir, { key: 'legacy-hmac-secret', reason: 'downgrade attempt', write: true });
    assert.equal(writeRes.decision, 'refuse-ed25519-downgrade');
    assert.equal(writeRes.written, false);
    assert.ok(readFileSync(join(dir, 'manifest.jsonl')).equals(beforeBytes));
    assert.equal(existsSync(markerPath(dir)), false);
    assert.equal(readdirSync(dir).some((f) => f.includes('.pre-cutover-')), false);

    // Corrupt admin.pub throws BEFORE any disk mutation on both dry-run and --write
    writeFileSync(join(dir, 'admin.pub'), 'CORRUPT-NOT-A-PEM\n');
    assert.throws(() => planMigrate(dir, { key: pair.privateKey, reason: 'corrupt pub test' }), /admin\.pub/);
    assert.throws(() => migrate(dir, { key: pair.privateKey, reason: 'corrupt pub test', write: true }), /admin\.pub/);
    assert.ok(readFileSync(join(dir, 'manifest.jsonl')).equals(beforeBytes));
    assert.equal(existsSync(markerPath(dir)), false);
  });

  it('D8: migrateBranch refuses HMAC salvage onto an Ed25519-cutover working root before writing any segment', (t) => {
    const { root, dir, pair } = setupForestRepo(t);
    const hmacKey = 'legacy-hmac-key';

    // Common pre-Ed25519 HMAC base entry on main
    record({ gate: 'p0', ticket: 'T0', dir, key: hmacKey });
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base hmac'], { cwd: root });

    // Branch adds an HMAC entry before main cuts over with Ed25519
    execFileSync('git', ['checkout', '-qb', 'feat/old-hmac'], { cwd: root });
    record({ gate: 'p4', ticket: 'T1', dir, key: hmacKey });
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'branch hmac work'], { cwd: root });
    const branchSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

    // Main cuts over with Ed25519
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: root });
    const cut = migrate(dir, { key: pair.privateKey, reason: 'main ed25519 cutover', write: true });
    assert.equal(cut.written, true);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'main ed25519 cutover'], { cwd: root });

    // Branch takes main's Ed25519-cutover root + marker
    execFileSync('git', ['checkout', '-q', 'feat/old-hmac'], { cwd: root });
    execFileSync('git', ['checkout', 'main', '--', '.adlc/manifest.jsonl', '.adlc/manifest.d/.store.json'], { cwd: root });

    const plan = planMigrateBranch(dir, { key: hmacKey, sourceRef: branchSha, cwd: root });
    assert.equal(plan.decision, 'refuse-tampered');
    assert.match(plan.reason, /working root manifest contains Ed25519 entries/);

    const writeRes = migrateBranch(dir, { key: hmacKey, sourceRef: branchSha, cwd: root, write: true });
    assert.equal(writeRes.decision, 'refuse-tampered');
    assert.equal(writeRes.written, false);

    // Zero segment files stranded on disk and forest remains valid
    const segFiles = readdirSync(join(dir, 'manifest.d')).filter((f) => f.endsWith('.jsonl'));
    assert.deepEqual(segFiles, []);
    assert.equal(verify(dir, { key: null, requireSignatures: true }).valid, true);
  });

  it('C2-I4-B2: gate-manifest show --json drains > 250KB piped JSON without truncation', (t) => {
    const cwd = tmp(t, 'adlc-gm-show-drain-');
    const dir = join(cwd, '.adlc');
    mkdirSync(dir, { recursive: true });
    const note = 'x'.repeat(1000);
    const lines = [];
    for (let i = 1; i <= 300; i += 1) {
      lines.push(JSON.stringify({
        seq: i,
        ts: '2026-01-01T00:00:00.000Z',
        gate: 'p4',
        ticket: 'T1',
        data: { note },
      }));
    }
    writeFileSync(join(dir, 'manifest.jsonl'), `${lines.join('\n')}\n`);
    const res = spawnSync(process.execPath, [BIN, 'show', '--dir', dir, '--json'], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 15_000,
    });
    assert.equal(res.status, 0, res.stderr);
    assert.ok(Buffer.byteLength(res.stdout) > 250_000, `expected > 250KB stdout, got ${Buffer.byteLength(res.stdout)}`);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.entries.length, 300);
  });
});
