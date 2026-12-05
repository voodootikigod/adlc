import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from '@adlc/core/test-kit';
import * as primitives from '@adlc/tickets/lib/manifest-primitives.mjs';
import {
  ADMIN_PUB_FILENAME,
  ED25519_EPOCH_CHECKPOINT_BATCH_GATE,
  ED25519_EPOCH_CHECKPOINT_GATE,
  MARKER_FORMAT,
  MARKER_VERSION,
  MAX_FIRST_LINE_BYTES,
  SIG_ALG_ED25519,
  buildEd25519EpochCheckpointData,
  canonicalEntryBytes,
  generateEd25519KeyPair,
  generateSegmentUlid,
  lineagePath,
  markerPath,
  recoverOpenSegment,
  segmentDirPath,
  segmentPath,
  signEntryEd25519,
  validateEd25519EpochCheckpointData,
  verifyChain,
  verifyManifestForest,
  writeEd25519EpochCheckpoint,
} from '@adlc/tickets/lib/manifest-primitives.mjs';
import { canonicalJson, canonicalValue, readOwnChains, recordTicketEvidence, sha256 } from '../index.mjs';

const LIB_DIR = fileURLToPath(new URL('../lib', import.meta.url));

function initGitRepo(root, branch = 'feature/ed25519-sec') {
  const env = {
    ...process.env,
    ADLC_MANIFEST_KEY: '',
    ADLC_MANIFEST_PRIVATE_KEY: '',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  execFileSync('git', ['init', '-b', branch], { cwd: root, env, stdio: 'ignore' });
  writeFileSync(join(root, 'README.md'), 'test\n');
  execFileSync('git', ['add', 'README.md'], { cwd: root, env, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: root, env, stdio: 'ignore' });
}

function makeUnsigned(seq, prevRawLine, extra = {}) {
  return {
    seq,
    gate: 'test-gate',
    ts: '2026-01-01T00:00:00.000Z',
    files: {},
    prev: prevRawLine ? sha256(prevRawLine) : null,
    ...extra,
  };
}

function makeHmac(seq, prevRawLine, hmacKey, extra = {}) {
  const entry = {
    seq,
    gate: 'test-gate',
    ts: '2026-01-01T00:00:00.000Z',
    files: {},
    prev: prevRawLine ? sha256(prevRawLine) : null,
    ...extra,
  };
  entry.sig = createHmac('sha256', hmacKey).update(canonicalEntryBytes(entry)).digest('hex');
  return entry;
}

function makeEd(seq, prevRawLine, privateKey, extra = {}) {
  const entry = {
    seq,
    gate: 'test-gate',
    ts: '2026-01-01T00:00:00.000Z',
    files: {},
    prev: prevRawLine ? sha256(prevRawLine) : null,
    sigVersion: 2,
    sigAlg: SIG_ALG_ED25519,
    ...extra,
  };
  entry.sig = signEntryEd25519(privateKey, entry);
  return entry;
}

function writeJsonl(filePath, entries) {
  const lines = entries.map((e) => JSON.stringify(e));
  writeFileSync(filePath, `${lines.join('\n')}\n`);
  return lines;
}

function setupKeyedForest(root, publicKey = null) {
  const dir = join(root, '.adlc');
  mkdirSync(segmentDirPath(dir), { recursive: true });
  writeFileSync(markerPath(dir), JSON.stringify({ format: MARKER_FORMAT, version: MARKER_VERSION, auth: 'keyed' }));
  if (publicKey !== null) writeFileSync(join(dir, ADMIN_PUB_FILENAME), publicKey);
  return dir;
}

test('F01: keyed forest rejects unsigned segments and 100%-unsigned roots across ALL verifier modes', (t) => {
  const kp = generateEd25519KeyPair();

  // 1. auth: keyed + admin.pub + key: null (both requireSignatures true & false): unsigned segment
  const dir1 = setupKeyedForest(tmp(t, 'f01-keyed-seg-'), kp.publicKey);
  const segU = 'forged-01ARZ3NDEKTSV4RRFFQ69G5FAV.jsonl';
  writeJsonl(segmentPath(dir1, segU), [makeUnsigned(1, null, { anchor: null })]);
  for (const requireSignatures of [true, false]) {
    const r = verifyManifestForest(dir1, { key: null, requireSignatures });
    assert.equal(r.valid, false);
    assert.equal(r.break.segment, segU);
    assert.equal(r.break.reason, 'unsigned entry');
  }

  // 2. auth: keyed + key: ed25519PrivKey: unsigned segment rejected even with requireSignatures: false
  for (const requireSignatures of [true, false]) {
    const r = verifyManifestForest(dir1, { key: kp.privateKey, requireSignatures });
    assert.equal(r.valid, false);
    assert.equal(r.break.segment, segU);
    assert.equal(r.break.reason, 'unsigned entry');
  }

  // 3. auth: keyed + 0 segments + 100%-unsigned root: rejected under admin.pub, Ed25519 privkey, and keyless
  const dir2 = setupKeyedForest(tmp(t, 'f01-keyed-root-'), kp.publicKey);
  writeJsonl(join(dir2, 'manifest.jsonl'), [makeUnsigned(1, null)]);
  for (const opts of [
    { key: null, requireSignatures: false },
    { key: null, requireSignatures: true },
    { key: kp.privateKey, requireSignatures: false },
    { key: null, publicKey: null, requireSignatures: false },
  ]) {
    const r = verifyManifestForest(dir2, opts);
    assert.equal(r.valid, false, `must reject 100%-unsigned keyed root for ${JSON.stringify(opts)}`);
    assert.equal(r.break.segment, 'root');
    assert.equal(r.break.reason, 'unsigned entry');
  }

  // 4. Monolithic [HMAC, unsigned, Ed25519] rejected in Ed25519-only mode (monotone era)
  const dir3 = join(tmp(t, 'f01-monotone-'), '.adlc');
  mkdirSync(dir3, { recursive: true });
  writeFileSync(join(dir3, ADMIN_PUB_FILENAME), kp.publicKey);
  const e1 = makeHmac(1, null, 'legacy');
  const l1 = JSON.stringify(e1);
  const e2 = makeUnsigned(2, l1);
  const l2 = JSON.stringify(e2);
  const e3 = makeEd(3, l2, kp.privateKey);
  writeJsonl(join(dir3, 'manifest.jsonl'), [e1, e2, e3]);
  const rMono = verifyManifestForest(dir3, { key: null, requireSignatures: false });
  assert.equal(rMono.valid, false);
  assert.equal(rMono.break.reason, 'unsigned entry');

  // 5. Empty sig: '' rejected in Ed25519-only mode (closes #544 regression)
  const emptySigEntry = { ...makeUnsigned(1, null), sig: '' };
  const rEmpty = verifyChain([{ line: JSON.stringify(emptySigEntry), lineNo: 1 }], {
    key: null,
    publicKey: kp.publicKey,
    requireSignatures: false,
    anchorOnFirst: false,
  });
  assert.equal(rEmpty.valid, false);
  assert.equal(rEmpty.break.reason, 'signature invalid');
});

test('F01: dual-mode sibling forgery anchored to frozen HMAC root is rejected; attested epoch checkpoint passes and pins history', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'legacy-hmac-secret';

  // Case A: Without epoch checkpoint — forged bogus-HMAC sibling anchored to frozen root MUST FAIL
  const dirA = setupKeyedForest(tmp(t, 'f01-sibling-'), kp.publicKey);
  const r1 = makeUnsigned(1, null, { gate: 'legacy' });
  const r1Line = JSON.stringify(r1);
  const r2 = makeHmac(2, r1Line, hmacKey, { gate: 'manifest-cutover' });
  const [, r2Line] = writeJsonl(join(dirA, 'manifest.jsonl'), [r1, r2]);
  const rootTipAnchor = { segment: 'root', seq: 2, lineHash: sha256(r2Line) };

  const edSeg = 'main-01ARZ3NDEKTSV4RRFFQ69G5FAV.jsonl';
  writeJsonl(segmentPath(dirA, edSeg), [makeEd(1, null, kp.privateKey, { anchor: rootTipAnchor })]);

  // Baseline passes (root tip pinned by pure-Ed25519 segment, 0 unattested non-Ed25519 siblings)
  const baseOk = verifyManifestForest(dirA, { key: null, requireSignatures: true });
  assert.equal(baseOk.valid, true, baseOk.message);
  assert.equal(baseOk.signed, true);
  assert.equal(Object.hasOwn(baseOk, 'ed25519Cutover'), false, 'ed25519Cutover must be omitted without a checkpoint');

  // Attacker injects forged bogus-HMAC sibling anchored to frozen root:2
  const forgedSeg = 'evil-01BRZ3NDEKTSV4RRFFQ69G5FAW.jsonl';
  writeJsonl(segmentPath(dirA, forgedSeg), [
    makeHmac(1, null, 'bogus-attacker-key', { sigVersion: 2, anchor: rootTipAnchor }),
  ]);
  for (const requireSignatures of [true, false]) {
    const forgedRes = verifyManifestForest(dirA, { key: null, requireSignatures });
    assert.equal(forgedRes.valid, false, `forged sibling must fail (requireSignatures=${requireSignatures})`);
    assert.equal(forgedRes.break.segment, forgedSeg);
    assert.equal(forgedRes.break.reason, 'downgrade after ed25519 entry');
  }
  unlinkSync(segmentPath(dirA, forgedSeg));

  // Attacker appends a bogus-HMAC line onto root beyond the Ed25519 anchor (no epoch checkpoint)
  const r3 = makeHmac(3, r2Line, 'bogus-attacker-key', { gate: 'evil-root-append' });
  writeJsonl(join(dirA, 'manifest.jsonl'), [r1, r2, r3]);
  const rootTamper = verifyManifestForest(dirA, { key: null, requireSignatures: true });
  assert.equal(rootTamper.valid, false);
  assert.equal(rootTamper.break.segment, 'root');
  assert.equal(rootTamper.break.reason, 'downgrade after ed25519 entry');

  // Case B: Checkpointed forest with legacy unsigned root prefix + HMAC cutover + historical HMAC segments
  const dirB = setupKeyedForest(tmp(t, 'f01-checkpoint-'), kp.publicKey);
  const [, bRootLast] = writeJsonl(join(dirB, 'manifest.jsonl'), [r1, r2]);
  const bRootAnchor = { segment: 'root', seq: 2, lineHash: sha256(bRootLast) };
  const histSeg = 'hist-01ARZ3NDEKTSV4RRFFQ69G5FAA.jsonl';
  const h1 = makeHmac(1, null, hmacKey, { sigVersion: 2, anchor: bRootAnchor });
  const [h1Line] = writeJsonl(segmentPath(dirB, histSeg), [h1]);

  // Write attested Ed25519 epoch checkpoint
  const cpResult = writeEd25519EpochCheckpoint(dirB, { key: kp.privateKey, reason: 'cutover test' });
  assert.equal(cpResult.verified.valid, true);
  assert.equal(cpResult.verified.signed, true);
  assert.equal(cpResult.verified.ed25519Cutover.segment, cpResult.segment);
  assert.equal(cpResult.verified.ed25519Cutover.rootLines, 2);
  assert.equal(cpResult.verified.ed25519Cutover.attestedSegments, 1);

  // Add a fresh Ed25519 segment -> still passes zero-secret verify
  const newEdSeg = 'feat-01CRZ3NDEKTSV4RRFFQ69G5FBB.jsonl';
  writeJsonl(segmentPath(dirB, newEdSeg), [makeEd(1, null, kp.privateKey, { anchor: bRootAnchor })]);
  const okWithNew = verifyManifestForest(dirB, { key: null, requireSignatures: true });
  assert.equal(okWithNew.valid, true, okWithNew.message);
  assert.equal(okWithNew.signed, true);

  // Legitimate Ed25519 entry appended onto attested historical HMAC segment -> ACCEPTED
  const h2Ed = makeEd(2, h1Line, kp.privateKey, { gate: 'ed-continuation' });
  writeJsonl(segmentPath(dirB, histSeg), [h1, h2Ed]);
  const okContinue = verifyManifestForest(dirB, { key: null, requireSignatures: true });
  assert.equal(okContinue.valid, true, okContinue.message);
  assert.equal(okContinue.signed, true);

  // Restore original histSeg, then test attacks:
  writeJsonl(segmentPath(dirB, histSeg), [h1]);

  // Attack 1: Forged bogus-HMAC sibling anchored to root -> REJECTED
  const evilSib = 'evil-01DRZ3NDEKTSV4RRFFQ69G5FCC.jsonl';
  writeJsonl(segmentPath(dirB, evilSib), [makeHmac(1, null, 'evil', { sigVersion: 2, anchor: bRootAnchor })]);
  const rAtt1 = verifyManifestForest(dirB, { key: null, requireSignatures: true });
  assert.equal(rAtt1.valid, false);
  assert.equal(rAtt1.break.segment, evilSib);
  assert.equal(rAtt1.break.reason, 'downgrade after ed25519 entry');
  unlinkSync(segmentPath(dirB, evilSib));

  // Attack 2: Forged bogus-HMAC child anchored to historical HMAC segment -> REJECTED
  const evilChild = 'child-01ERZ3NDEKTSV4RRFFQ69G5FDD.jsonl';
  writeJsonl(segmentPath(dirB, evilChild), [
    makeHmac(1, null, 'evil', { sigVersion: 2, anchor: { segment: histSeg, seq: 1, lineHash: sha256(h1Line) } }),
  ]);
  const rAtt2 = verifyManifestForest(dirB, { key: null, requireSignatures: true });
  assert.equal(rAtt2.valid, false);
  assert.equal(rAtt2.break.segment, evilChild);
  unlinkSync(segmentPath(dirB, evilChild));

  // Attack 3: Appended bogus-HMAC line onto attested historical HMAC segment -> REJECTED (segment mismatch)
  const h2Bogus = makeHmac(2, h1Line, 'evil', { sigVersion: 2 });
  writeJsonl(segmentPath(dirB, histSeg), [h1, h2Bogus]);
  const rAtt3 = verifyManifestForest(dirB, { key: null, requireSignatures: true });
  assert.equal(rAtt3.valid, false);
  assert.equal(rAtt3.break.segment, histSeg);
  assert.equal(rAtt3.break.reason, 'ed25519 epoch checkpoint segment mismatch');

  // Attack 4: Tampered byte inside attested historical HMAC segment -> REJECTED
  const h1Tampered = makeHmac(1, null, 'evil', { sigVersion: 2, anchor: bRootAnchor, gate: 'tampered' });
  writeJsonl(segmentPath(dirB, histSeg), [h1Tampered]);
  const rAtt4 = verifyManifestForest(dirB, { key: null, requireSignatures: true });
  assert.equal(rAtt4.valid, false);
  assert.equal(rAtt4.break.segment, histSeg);
  assert.equal(rAtt4.break.reason, 'ed25519 epoch checkpoint segment mismatch');

  // Attack 5: Deleted attested historical HMAC segment without compaction -> REJECTED
  unlinkSync(segmentPath(dirB, histSeg));
  const rAtt5 = verifyManifestForest(dirB, { key: null, requireSignatures: true });
  assert.equal(rAtt5.valid, false);
  assert.equal(rAtt5.break.segment, histSeg);
  assert.equal(rAtt5.break.reason, 'ed25519 epoch checkpoint missing attested segment');
  writeJsonl(segmentPath(dirB, histSeg), [h1]);

  // Attack 6a: Tampered root entry -> REJECTED (caught at anchor verification)
  const r1Tampered = makeUnsigned(1, null, { gate: 'tampered-root' });
  const r2Rebuilt = makeHmac(2, JSON.stringify(r1Tampered), hmacKey, { gate: 'manifest-cutover' });
  writeJsonl(join(dirB, 'manifest.jsonl'), [r1Tampered, r2Rebuilt]);
  const rAtt6a = verifyManifestForest(dirB, { key: null, requireSignatures: true });
  assert.equal(rAtt6a.valid, false);
  // Attack 6b: Extra raw bytes appended to root (preserving parsed lines & anchor lineHash) -> REJECTED on root by epoch checkpoint!
  writeFileSync(join(dirB, 'manifest.jsonl'), `${JSON.stringify(r1)}\n${JSON.stringify(r2)}\n\n`);
  const rAtt6b = verifyManifestForest(dirB, { key: null, requireSignatures: true });
  assert.equal(rAtt6b.valid, false);
  assert.equal(rAtt6b.break.segment, 'root');
  assert.equal(rAtt6b.break.reason, 'ed25519 epoch checkpoint root mismatch');
  writeJsonl(join(dirB, 'manifest.jsonl'), [r1, r2]);

  // Attack 7: Forged HMAC-signed ed25519-epoch-checkpoint entry is never trusted
  const fakeCpSeg = 'fakecp-01FRZ3NDEKTSV4RRFFQ69G5FEE.jsonl';
  const fakeCpData = buildEd25519EpochCheckpointData(dirB);
  writeJsonl(segmentPath(dirB, fakeCpSeg), [
    makeHmac(1, null, 'evil', { sigVersion: 2, anchor: bRootAnchor, gate: ED25519_EPOCH_CHECKPOINT_GATE, data: fakeCpData }),
  ]);
  const rAtt7 = verifyManifestForest(dirB, { key: null, requireSignatures: true });
  assert.equal(rAtt7.valid, false);
  assert.equal(rAtt7.break.segment, fakeCpSeg);
  unlinkSync(segmentPath(dirB, fakeCpSeg));

  // Attack 8: Conflicting Ed25519-signed epoch checkpoints -> REJECTED fail-closed
  const conflictCpSeg = 'conflictcp-01GRZ3NDEKTSV4RRFFQ69G5FFF.jsonl';
  const conflictCpData = { ...fakeCpData, rootSha256: '0'.repeat(64) };
  writeJsonl(segmentPath(dirB, conflictCpSeg), [
    makeEd(1, null, kp.privateKey, { anchor: bRootAnchor, gate: ED25519_EPOCH_CHECKPOINT_GATE, data: conflictCpData }),
  ]);
  const rAtt8 = verifyManifestForest(dirB, { key: null, requireSignatures: true });
  assert.equal(rAtt8.valid, false);
  assert.equal(rAtt8.break.reason, 'conflicting ed25519 epoch checkpoints');
  unlinkSync(segmentPath(dirB, conflictCpSeg));
});

test('F01: large-forest (>48 KiB) writeEd25519EpochCheckpoint batches cleanly below MAX_FIRST_LINE_BYTES', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'legacy-large-hmac';
  const root = tmp(t, 'f01-large-cp-');
  initGitRepo(root, 'feature/large-cp');
  const dir = setupKeyedForest(root, kp.publicKey);
  const r1 = makeHmac(1, null, hmacKey, { gate: 'manifest-cutover' });
  const [r1Line] = writeJsonl(join(dir, 'manifest.jsonl'), [r1]);
  const rootAnchor = { segment: 'root', seq: 1, lineHash: sha256(r1Line) };

  // 420 long-named segments exceed 48 KiB inline budget (~145 bytes each => ~61 KiB)
  for (let i = 0; i < 420; i += 1) {
    const seg = `feature-long-branch-segment-${String(i).padStart(4, '0')}-${generateSegmentUlid(1_700_000_000_000 + i * 10)}.jsonl`;
    writeJsonl(segmentPath(dir, seg), [makeHmac(1, null, hmacKey, { sigVersion: 2, anchor: rootAnchor })]);
  }

  const cp = writeEd25519EpochCheckpoint(dir, { key: kp.privateKey });
  assert.equal(cp.verified.valid, true);
  assert.equal(cp.verified.signed, true);
  assert.equal(cp.verified.ed25519Cutover.attestedSegments, 420);
  assert.ok(cp.entries.length > 1, 'must emit batched checkpoint entries when > 48 KiB');
  assert.ok(cp.entries.some((e) => e.gate === ED25519_EPOCH_CHECKPOINT_BATCH_GATE));

  const firstLine = readFileSync(segmentPath(dir, cp.segment), 'utf8').split('\n')[0];
  assert.ok(Buffer.byteLength(firstLine, 'utf8') < MAX_FIRST_LINE_BYTES);
  assert.equal(recoverOpenSegment(dir, { cwd: root }), null);
});

test('F01: validateEd25519EpochCheckpointData and writeEd25519EpochCheckpoint validate schemas & monolithic root', (t) => {
  assert.equal(validateEd25519EpochCheckpointData(null).ok, false);
  assert.equal(validateEd25519EpochCheckpointData({ version: 2, rootLines: 0, rootSha256: null, segments: {} }).ok, false);
  assert.equal(validateEd25519EpochCheckpointData({ version: 1, rootLines: 1, rootSha256: null, segments: {} }).ok, false);
  assert.equal(validateEd25519EpochCheckpointData({ version: 1, rootLines: 0, rootSha256: 'a'.repeat(64), segments: {} }).ok, false);
  assert.equal(validateEd25519EpochCheckpointData({ version: 1, rootLines: 0, rootSha256: null, segments: { 'bad.jsonl': { sha256: 'a'.repeat(64), lines: 1 } } }).ok, false);
  assert.equal(validateEd25519EpochCheckpointData({ version: 1, rootLines: 0, rootSha256: null, segments: {} }).ok, true);

  const kp1 = generateEd25519KeyPair();
  const kp2 = generateEd25519KeyPair();
  const dir = join(tmp(t, 'f01-mono-cp-'), '.adlc');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ADMIN_PUB_FILENAME), kp1.publicKey);
  writeJsonl(join(dir, 'manifest.jsonl'), [makeHmac(1, null, 'hmac-secret')]);

  assert.throws(() => writeEd25519EpochCheckpoint(dir, { key: 'hmac-secret' }), TypeError);
  assert.throws(() => writeEd25519EpochCheckpoint(dir, { key: '' }), TypeError);
  assert.throws(() => writeEd25519EpochCheckpoint(dir, { key: kp2.privateKey }), /does not match admin\.pub/);

  const res = writeEd25519EpochCheckpoint(dir, { key: kp1.privateKey });
  assert.equal(res.segment, 'root');
  assert.equal(res.verified.valid, true);
  assert.equal(res.verified.signed, true);
  assert.equal(res.verified.ed25519Cutover.rootLines, 1);
});

test('F01: readOwnChains handles legacy HMAC root under zero-secret and Ed25519 key while refusing 100%-unsigned or broken roots', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'legacy-hmac';
  const root = tmp(t, 'f01-readown-');
  initGitRepo(root, 'feature/own-ed25519');
  const dir = setupKeyedForest(root, kp.publicKey);

  const r1 = makeUnsigned(1, null, { gate: 'legacy' });
  const r2 = makeHmac(2, JSON.stringify(r1), hmacKey, { gate: 'manifest-cutover' });
  const [, r2Line] = writeJsonl(join(dir, 'manifest.jsonl'), [r1, r2]);
  const segName = 'feature-own-ed25519-01ARZ3NDEKTSV4RRFFQ69G5FAV.jsonl';
  const s1 = makeEd(1, null, kp.privateKey, {
    anchor: { segment: 'root', seq: 2, lineHash: sha256(r2Line) },
    branch: 'feature/own-ed25519',
    data: { marker: 'trusted-ed' },
  });
  writeJsonl(segmentPath(dir, segName), [s1]);
  writeFileSync(lineagePath(dir), JSON.stringify({ segment: segName, ulid: '01ARZ3NDEKTSV4RRFFQ69G5FAV', branch: 'feature/own-ed25519' }));

  // Peeked path under key: null + admin.pub -> returns [[], [s1]] (never unverified HMAC root!)
  const [rootZero, segZero] = readOwnChains(dir, { cwd: root, key: null, allowRecovery: true });
  assert.deepEqual(rootZero, []);
  assert.equal(segZero.length, 1);
  assert.equal(segZero[0].data.marker, 'trusted-ed');

  // Recovered path (no .lineage) under key: null + admin.pub AND under key: kp.privateKey
  unlinkSync(lineagePath(dir));
  const [rootRecZero, segRecZero] = readOwnChains(dir, { cwd: root, key: null, allowRecovery: true });
  assert.deepEqual(rootRecZero, []);
  assert.equal(segRecZero.length, 1);

  const [rootRecPriv, segRecPriv] = readOwnChains(dir, { cwd: root, key: kp.privateKey, allowRecovery: true });
  assert.deepEqual(rootRecPriv, []);
  assert.equal(segRecPriv.length, 1);

  // 100%-unsigned root MUST STILL throw even under key: null + admin.pub
  writeJsonl(join(dir, 'manifest.jsonl'), [makeUnsigned(1, null)]);
  assert.throws(
    () => readOwnChains(dir, { cwd: root, key: null, allowRecovery: true }),
    /root manifest has no signed entries/,
  );

  // Broken legacy HMAC root chain MUST STILL throw
  const brokenR2 = { ...r2, prev: '0'.repeat(64) };
  writeJsonl(join(dir, 'manifest.jsonl'), [r1, brokenR2]);
  assert.throws(
    () => readOwnChains(dir, { cwd: root, key: null, allowRecovery: true }),
    /root manifest failed chain or signature verification/,
  );
});

test('F01: evidence.mjs verifies idempotency via admin.pub on root & segmented paths and preserves { key, env } hermeticity', (t) => {
  const kp = generateEd25519KeyPair();

  // Root mode: Ed25519 evidence recognized under HMAC key & key: null when admin.pub exists; forged unsigned ignored
  const root1 = tmp(t, 'f01-ev-root-');
  const dir1 = join(root1, '.adlc');
  mkdirSync(dir1, { recursive: true });
  writeFileSync(join(dir1, ADMIN_PUB_FILENAME), kp.publicKey);

  // Plant forged unsigned entry matching tx-forged/apply
  const forged = makeUnsigned(1, null, {
    gate: 'ticket-create',
    data: {
      operation: 'create',
      action: 'apply',
      transactionId: 'tx-forged',
      revision: null,
      ticketHash: null,
      storeHash: '1'.repeat(64),
      bindingScope: 'store',
    },
  });
  writeJsonl(join(dir1, 'manifest.jsonl'), [forged]);

  // With admin.pub present and key: null, forged unsigned entry is NOT trusted -> appends a new entry (seq: 2)
  const appended = recordTicketEvidence(root1, {
    key: null,
    transactionId: 'tx-forged',
    operation: 'create',
    storeHash: '1'.repeat(64),
  });
  assert.equal(appended.seq, 2, 'forged unsigned entry must be ignored when admin.pub is present');

  // Record genuine Ed25519 entry, then verify idempotent match & conflict detection under HMAC key AND key: null
  const edEv = recordTicketEvidence(root1, {
    key: kp.privateKey,
    transactionId: 'tx-ed-1',
    operation: 'create',
    storeHash: '2'.repeat(64),
  });
  const matchHmac = recordTicketEvidence(root1, {
    key: 'legacy-hmac-key',
    transactionId: 'tx-ed-1',
    operation: 'create',
    storeHash: '2'.repeat(64),
  });
  assert.equal(matchHmac.seq, edEv.seq);
  const matchNull = recordTicketEvidence(root1, {
    key: null,
    transactionId: 'tx-ed-1',
    operation: 'create',
    storeHash: '2'.repeat(64),
  });
  assert.equal(matchNull.seq, edEv.seq);
  assert.throws(
    () => recordTicketEvidence(root1, {
      key: 'legacy-hmac-key',
      transactionId: 'tx-ed-1',
      operation: 'create',
      storeHash: '3'.repeat(64),
    }),
    (err) => err.code === 'EVIDENCE_IDEMPOTENCY_CONFLICT',
  );

  // Corrupt or symlinked admin.pub fails closed with INVALID_MANIFEST even when key: null or HMAC key
  writeFileSync(join(dir1, ADMIN_PUB_FILENAME), 'not-a-valid-key');
  for (const k of [null, 'legacy-hmac-key']) {
    assert.throws(
      () => recordTicketEvidence(root1, { key: k, transactionId: 'tx-c', operation: 'create', storeHash: '4'.repeat(64) }),
      (err) => err.code === 'INVALID_MANIFEST',
    );
  }
  unlinkSync(join(dir1, ADMIN_PUB_FILENAME));
  const decoy = join(root1, 'decoy.pub');
  writeFileSync(decoy, kp.publicKey);
  symlinkSync(decoy, join(dir1, ADMIN_PUB_FILENAME));
  assert.throws(
    () => recordTicketEvidence(root1, { key: null, transactionId: 'tx-sym', operation: 'create', storeHash: '5'.repeat(64) }),
    (err) => err.code === 'INVALID_MANIFEST',
  );

  // Segmented mode: Ed25519 evidence recognized under HMAC key via admin.pub
  const root2 = tmp(t, 'f01-ev-seg-');
  initGitRepo(root2, 'feature/ev-seg');
  setupKeyedForest(root2, kp.publicKey);
  const segEv = recordTicketEvidence(root2, {
    key: kp.privateKey,
    transactionId: 'tx-seg-ed',
    operation: 'create',
    storeHash: '6'.repeat(64),
  });
  const segMatch = recordTicketEvidence(root2, {
    key: 'legacy-hmac-key',
    transactionId: 'tx-seg-ed',
    operation: 'create',
    storeHash: '6'.repeat(64),
  });
  assert.equal(segMatch.seq, segEv.seq);
  assert.throws(
    () => recordTicketEvidence(root2, {
      key: 'legacy-hmac-key',
      transactionId: 'tx-seg-ed',
      operation: 'create',
      storeHash: '7'.repeat(64),
    }),
    (err) => err.code === 'EVIDENCE_IDEMPOTENCY_CONFLICT',
  );

  // { key, env } hermeticity: ambient process.env keys must NEVER leak into recordTicketEvidence
  const root3 = tmp(t, 'f01-ev-hermetic-');
  mkdirSync(join(root3, '.adlc'), { recursive: true });
  const prevHmac = process.env.ADLC_MANIFEST_KEY;
  const prevPriv = process.env.ADLC_MANIFEST_PRIVATE_KEY;
  try {
    process.env.ADLC_MANIFEST_KEY = 'ambient-hmac-leak';
    process.env.ADLC_MANIFEST_PRIVATE_KEY = kp.privateKey;
    assert.throws(
      () => recordTicketEvidence(root3, { key: undefined, transactionId: 'tx-h1', operation: 'create', storeHash: '8'.repeat(64) }),
      TypeError,
    );
    assert.throws(
      () => recordTicketEvidence(root3, { key: '', transactionId: 'tx-h2', operation: 'create', storeHash: '8'.repeat(64) }),
      TypeError,
    );
    const unsignedEntry = recordTicketEvidence(root3, {
      key: null,
      transactionId: 'tx-h3',
      operation: 'create',
      storeHash: '8'.repeat(64),
    });
    assert.equal(unsignedEntry.sig, undefined, 'key: null must never sign using ambient process.env keys');
  } finally {
    if (prevHmac === undefined) delete process.env.ADLC_MANIFEST_KEY;
    else process.env.ADLC_MANIFEST_KEY = prevHmac;
    if (prevPriv === undefined) delete process.env.ADLC_MANIFEST_PRIVATE_KEY;
    else process.env.ADLC_MANIFEST_PRIVATE_KEY = prevPriv;
  }
});

test('F01: manifest-primitives.mjs preserves all 61 legacy exports and every lib/manifest-*.mjs stays <400 lines', () => {
  const expectedLegacyExports = [
    'ADMIN_PUB_FILENAME', 'ED25519_PRIV_PREFIX', 'SIG_ALG_ED25519',
    'canonicalEntryBytes', 'generateEd25519KeyPair', 'isEd25519PrivateKey',
    'derivePublicKeyPem', 'signEntryEd25519', 'verifyEntryEd25519',
    'readAdminPublicKey', 'entrySigValid', 'verifyEntrySig',
    'SEGMENT_DIRNAME', 'SEGMENT_NAME_RE', 'RESERVED_NAMES', 'MARKER_NAME',
    'LINEAGE_NAME', 'MARKER_FORMAT', 'MARKER_VERSION', 'LOCK_SUFFIX',
    'MAX_LOCAL_JSON_BYTES', 'MAX_LOCK_OWNER_BYTES', 'MAX_FIRST_LINE_BYTES',
    'ULID_ALPHABET', 'OVERSIZED_FIRST_ENTRY', 'MALFORMED_FIRST_ENTRY',
    'segmentDirPath', 'segmentPath', 'markerPath', 'lineagePath',
    'looksLikeGenuineLedgerLock', 'isSymlinkOrOtherNonRegular',
    'readBoundedJsonNoFollow', 'hasActivationMarker', 'rootEndsInCutover',
    'isSegmentedRepo', 'discoverSegments', 'encodeUlidPart',
    'generateSegmentUlid', 'ulidOf', 'deriveSlug', 'readRawLines',
    'validateForestMarker', 'hasManifestCutoverTail',
    'resolveAnchor', 'detectAnchorCycle', 'orderSegmentNames',
    'checkForestSignedEra', 'checkForestEd25519Era', 'isUnsignedKeyedRoot',
    'verifyChain', 'verifyManifestForest',
    'currentBranch', 'readLineageToken', 'writeLineageToken',
    'normalizeManifestDirAndCwd', 'peekOpenSegment', 'firstEntryOf',
    'recoverOpenSegment', 'assertSegmentPathCommittable', 'resolveOpenSegment',
  ];
  assert.equal(expectedLegacyExports.length, 61);
  for (const name of expectedLegacyExports) {
    assert.notEqual(primitives[name], undefined, `manifest-primitives.mjs missing export '${name}'`);
  }

  const manifestFiles = readdirSync(LIB_DIR).filter((f) => f.startsWith('manifest-') && f.endsWith('.mjs'));
  assert.ok(manifestFiles.length >= 8);
  for (const file of manifestFiles) {
    const lines = readFileSync(join(LIB_DIR, file), 'utf8').split('\n').length;
    assert.ok(lines < 400, `${file} has ${lines} lines (must be <400 per CONVENTIONS.md Rule 10)`);
  }
});

test('F01 Iter 2 (Finding 2, D2, Finding 5, Finding 7): writeEd25519EpochCheckpoint validates ulid/reason/symlinks, pre-verifies before mutating disk, handles missing newline', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'cutover-hmac';

  // 1. Path traversal / malformed ulid rejected with zero escaped file written
  const root1 = tmp(t, 'f01-cp-ulid-');
  const dir1 = setupKeyedForest(root1, kp.publicKey);
  const r1 = makeHmac(1, null, hmacKey, { gate: 'manifest-cutover' });
  writeJsonl(join(dir1, 'manifest.jsonl'), [r1]);
  assert.throws(
    () => writeEd25519EpochCheckpoint(dir1, { key: kp.privateKey, ulid: '/../../../escaped' }),
    (err) => err.code === 'INVALID_CHECKPOINT_OPTIONS',
  );
  assert.throws(
    () => writeEd25519EpochCheckpoint(dir1, { key: kp.privateKey, ulid: 'not-a-valid-ulid' }),
    (err) => err.code === 'INVALID_CHECKPOINT_OPTIONS',
  );
  assert.equal(readdirSync(segmentDirPath(dir1)).filter((n) => n.endsWith('.jsonl')).length, 0);

  // 2. Empty or oversized reason (> 4096) rejected before touching disk
  assert.throws(
    () => writeEd25519EpochCheckpoint(dir1, { key: kp.privateKey, reason: '   ' }),
    (err) => err.code === 'INVALID_CHECKPOINT_OPTIONS',
  );
  assert.throws(
    () => writeEd25519EpochCheckpoint(dir1, { key: kp.privateKey, reason: 'x'.repeat(4097) }),
    (err) => err.code === 'INVALID_CHECKPOINT_OPTIONS',
  );

  // 3. Symlinked .adlc directory rejected
  const symParent = tmp(t, 'f01-cp-sym-');
  const realDir = join(symParent, 'real-adlc');
  mkdirSync(realDir, { recursive: true });
  const symDir = join(symParent, '.adlc');
  symlinkSync(realDir, symDir);
  assert.throws(
    () => writeEd25519EpochCheckpoint(symDir, { key: kp.privateKey }),
    (err) => err.code === 'UNSAFE_MANIFEST_PATH',
  );

  // 4. Pre-verify invalid segmented forest (dangling anchor) -> throws with ZERO orphan checkpoint file
  const segBad = `bad-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  writeJsonl(segmentPath(dir1, segBad), [
    makeHmac(1, null, hmacKey, { sigVersion: 2, anchor: { segment: 'root', seq: 99, lineHash: '0'.repeat(64) } }),
  ]);
  assert.throws(() => writeEd25519EpochCheckpoint(dir1, { key: kp.privateKey }), /invalid manifest forest/);
  assert.deepEqual(readdirSync(segmentDirPath(dir1)).filter((n) => n.endsWith('.jsonl')), [segBad]);

  // 5. Pre-verify invalid monolithic manifest ([HMAC, unsigned]) -> throws with ZERO mutation to manifest.jsonl
  const rootMonoBad = tmp(t, 'f01-cp-mono-bad-');
  const dirMonoBad = join(rootMonoBad, '.adlc');
  mkdirSync(dirMonoBad, { recursive: true });
  writeFileSync(join(dirMonoBad, ADMIN_PUB_FILENAME), kp.publicKey);
  const m1 = makeHmac(1, null, hmacKey);
  const m2 = makeUnsigned(2, JSON.stringify(m1));
  writeJsonl(join(dirMonoBad, 'manifest.jsonl'), [m1, m2]);
  const beforeMono = readFileSync(join(dirMonoBad, 'manifest.jsonl'), 'utf8');
  assert.throws(() => writeEd25519EpochCheckpoint(dirMonoBad, { key: kp.privateKey }), /invalid manifest forest/);
  assert.equal(readFileSync(join(dirMonoBad, 'manifest.jsonl'), 'utf8'), beforeMono);

  // 6. Monolithic manifest.jsonl missing trailing newline -> appends clean newline and verifies validly
  const rootNoNl = tmp(t, 'f01-cp-mono-nonl-');
  const dirNoNl = join(rootNoNl, '.adlc');
  mkdirSync(dirNoNl, { recursive: true });
  writeFileSync(join(dirNoNl, ADMIN_PUB_FILENAME), kp.publicKey);
  const mn1 = makeHmac(1, null, hmacKey);
  writeFileSync(join(dirNoNl, 'manifest.jsonl'), JSON.stringify(mn1)); // intentionally NO trailing '\n'
  const cpNoNl = writeEd25519EpochCheckpoint(dirNoNl, { key: kp.privateKey });
  assert.equal(cpNoNl.verified.valid, true);
  assert.equal(cpNoNl.verified.signed, true);
  assert.equal(readFileSync(join(dirNoNl, 'manifest.jsonl'), 'utf8').trim().split('\n').length, 2);
});

test('F01 Iter 2 (D1, D3, D4, B5g): forked attested child after Ed25519 continuation, disjoint checkpoint conflict, v1 Ed25519 rejection, and trailing blank lines', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'd1-d3-hmac';

  // D1 + B5g: attested hist1 (with trailing blank line!) + attested hist2 anchored to hist1:1, then Ed25519 continuation on hist1
  const dir1 = setupKeyedForest(tmp(t, 'f01-d1-fork-'), kp.publicKey);
  const r1 = makeHmac(1, null, hmacKey, { gate: 'manifest-cutover' });
  const [r1Line] = writeJsonl(join(dir1, 'manifest.jsonl'), [r1]);
  const rootAnchor = { segment: 'root', seq: 1, lineHash: sha256(r1Line) };

  const hist1 = `hist1-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const hist2 = `hist2-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  const h1 = makeHmac(1, null, hmacKey, { sigVersion: 2, anchor: rootAnchor });
  const h1Line = JSON.stringify(h1);
  // B5g: hist1 ends with a trailing blank line BEFORE epoch checkpoint
  writeFileSync(segmentPath(dir1, hist1), `${h1Line}\n\n`);
  const h2 = makeHmac(1, null, hmacKey, { sigVersion: 2, anchor: { segment: hist1, seq: 1, lineHash: sha256(h1Line) } });
  writeJsonl(segmentPath(dir1, hist2), [h2]);

  const cp = writeEd25519EpochCheckpoint(dir1, { key: kp.privateKey });
  assert.equal(cp.verified.valid, true);

  // Append legitimate Ed25519 continuation entry onto hist1 (preserving the trailing blank line before seq 2)
  const h1Ed = makeEd(2, h1Line, kp.privateKey, { gate: 'ed-cont' });
  const h1EdLine = JSON.stringify(h1Ed);
  writeFileSync(segmentPath(dir1, hist1), `${h1Line}\n\n${h1EdLine}\n`);
  const okAfterCont = verifyManifestForest(dir1, { key: null, requireSignatures: true });
  assert.equal(okAfterCont.valid, true, okAfterCont.message);
  assert.equal(okAfterCont.signed, true);

  // Unattested non-Ed25519 child anchored to hist1:1 is STILL rejected
  const unattestedChild = `evil-${generateSegmentUlid(1_700_000_010_000)}.jsonl`;
  writeJsonl(segmentPath(dir1, unattestedChild), [
    makeHmac(1, null, 'evil', { sigVersion: 2, anchor: { segment: hist1, seq: 1, lineHash: sha256(h1Line) } }),
  ]);
  const rUnatt = verifyManifestForest(dir1, { key: null, requireSignatures: true });
  assert.equal(rUnatt.valid, false);
  assert.equal(rUnatt.break.segment, unattestedChild);
  unlinkSync(segmentPath(dir1, unattestedChild));

  // Non-Ed25519 child anchored to hist1:2 (Ed25519 seq!) is ALWAYS rejected
  const postEdChild = `evil2-${generateSegmentUlid(1_700_000_011_000)}.jsonl`;
  writeJsonl(segmentPath(dir1, postEdChild), [
    makeHmac(1, null, 'evil', { sigVersion: 2, anchor: { segment: hist1, seq: 2, lineHash: sha256(h1EdLine) } }),
  ]);
  const rPostEd = verifyManifestForest(dir1, { key: null, requireSignatures: true });
  assert.equal(rPostEd.valid, false);
  assert.equal(rPostEd.break.segment, postEdChild);
  unlinkSync(segmentPath(dir1, postEdChild));

  // D3: Two conflicting signed epoch checkpoints with disjoint segment sets MUST fail closed
  const dir3 = setupKeyedForest(tmp(t, 'f01-d3-disjoint-'), kp.publicKey);
  const [d3rLine] = writeJsonl(join(dir3, 'manifest.jsonl'), [r1]);
  const d3Anchor = { segment: 'root', seq: 1, lineHash: sha256(d3rLine) };
  const sA = `sa-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const sB = `sb-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  writeJsonl(segmentPath(dir3, sA), [makeHmac(1, null, hmacKey, { sigVersion: 2, anchor: d3Anchor })]);
  writeJsonl(segmentPath(dir3, sB), [makeHmac(1, null, hmacKey, { sigVersion: 2, anchor: d3Anchor })]);
  const fullData = buildEd25519EpochCheckpointData(dir3);
  const cpA = `cpa-${generateSegmentUlid(1_700_000_003_000)}.jsonl`;
  const cpB = `cpb-${generateSegmentUlid(1_700_000_004_000)}.jsonl`;
  writeJsonl(segmentPath(dir3, cpA), [
    makeEd(1, null, kp.privateKey, { anchor: d3Anchor, gate: ED25519_EPOCH_CHECKPOINT_GATE, data: { ...fullData, segments: { [sA]: fullData.segments[sA] } } }),
  ]);
  writeJsonl(segmentPath(dir3, cpB), [
    makeEd(1, null, kp.privateKey, { anchor: d3Anchor, gate: ED25519_EPOCH_CHECKPOINT_GATE, data: { ...fullData, segments: { [sB]: fullData.segments[sB] } } }),
  ]);
  const rDisjoint = verifyManifestForest(dir3, { key: null, requireSignatures: true });
  assert.equal(rDisjoint.valid, false);
  assert.equal(rDisjoint.break.reason, 'conflicting ed25519 epoch checkpoints');

  // D4: sigAlg: 'ed25519' without sigVersion: 2 MUST be rejected (prevents unsigned anchor tampering)
  const v1Ed = {
    seq: 1,
    anchor: { segment: 'root', seq: 2, lineHash: 'a'.repeat(64) },
    gate: 'test-gate',
    ts: '2026-01-01T00:00:00.000Z',
    files: {},
    prev: null,
    sigAlg: SIG_ALG_ED25519,
  };
  v1Ed.sig = signEntryEd25519(kp.privateKey, v1Ed);
  const tamperedV1Ed = { ...v1Ed, anchor: { segment: 'root', seq: 1, lineHash: 'b'.repeat(64) } };
  assert.equal(primitives.entrySigValid(null, v1Ed, { publicKey: kp.publicKey }), false);
  assert.equal(primitives.entrySigValid(null, tamperedV1Ed, { publicKey: kp.publicKey }), false);
  const v1Check = verifyChain([{ line: JSON.stringify(tamperedV1Ed), lineNo: 1 }], {
    key: null,
    publicKey: kp.publicKey,
    requireSignatures: true,
    anchorOnFirst: true,
  });
  assert.equal(v1Check.valid, false);
  assert.equal(v1Check.break.reason, 'signature invalid');
});

test('F01 Iter 2 (D5): recordTicketEvidence refuses non-Ed25519 appends into active Ed25519 forest/root while preserving idempotent retries', (t) => {
  const kp = generateEd25519KeyPair();

  // 1. Segmented active Ed25519 forest
  const rootSeg = tmp(t, 'f01-d5-seg-');
  initGitRepo(rootSeg, 'feature/d5-seg');
  const dirSeg = setupKeyedForest(rootSeg, kp.publicKey);
  const segEd = recordTicketEvidence(rootSeg, {
    key: kp.privateKey,
    transactionId: 'tx-d5-seg-1',
    operation: 'create',
    storeHash: '1'.repeat(64),
  });
  // Idempotent retry under HMAC key & key: null still succeeds
  assert.equal(
    recordTicketEvidence(rootSeg, { key: 'legacy-hmac', transactionId: 'tx-d5-seg-1', operation: 'create', storeHash: '1'.repeat(64) }).seq,
    segEd.seq,
  );
  // New transaction under HMAC key or key: null MUST throw ED25519_REQUIRED without bricking forest
  for (const badKey of ['legacy-hmac', null]) {
    assert.throws(
      () => recordTicketEvidence(rootSeg, { key: badKey, transactionId: `tx-d5-new-${String(badKey)}`, operation: 'create', storeHash: '2'.repeat(64) }),
      (err) => err.code === 'ED25519_REQUIRED',
    );
  }
  assert.equal(verifyManifestForest(dirSeg, { key: null, requireSignatures: true }).valid, true);

  // 2. Monolithic active Ed25519 root
  const rootMono = tmp(t, 'f01-d5-mono-');
  const dirMono = join(rootMono, '.adlc');
  mkdirSync(dirMono, { recursive: true });
  writeFileSync(join(dirMono, ADMIN_PUB_FILENAME), kp.publicKey);
  const monoEd = recordTicketEvidence(rootMono, {
    key: kp.privateKey,
    transactionId: 'tx-d5-mono-1',
    operation: 'create',
    storeHash: '3'.repeat(64),
  });
  // Idempotent retries under HMAC key & key: null still succeed
  assert.equal(
    recordTicketEvidence(rootMono, { key: 'legacy-hmac', transactionId: 'tx-d5-mono-1', operation: 'create', storeHash: '3'.repeat(64) }).seq,
    monoEd.seq,
  );
  assert.equal(
    recordTicketEvidence(rootMono, { key: null, transactionId: 'tx-d5-mono-1', operation: 'create', storeHash: '3'.repeat(64) }).seq,
    monoEd.seq,
  );
  // New transaction under HMAC key or key: null MUST throw ED25519_REQUIRED without bricking root
  for (const badKey of ['legacy-hmac', null]) {
    assert.throws(
      () => recordTicketEvidence(rootMono, { key: badKey, transactionId: `tx-d5-mono-new-${String(badKey)}`, operation: 'create', storeHash: '4'.repeat(64) }),
      (err) => err.code === 'ED25519_REQUIRED',
    );
  }
  assert.equal(verifyManifestForest(dirMono, { key: null, requireSignatures: true }).valid, true);
});

test('F01 Iter 3: canonicalJson/canonicalValue preserve __proto__ without prototype pollution and block keyless Ed25519/HMAC-v2 injection', (t) => {
  // 1. canonicalJson & canonicalValue preserve own enumerable "__proto__" without mutating prototype
  const parsedPrim = JSON.parse('{"a":1,"__proto__":2}');
  assert.equal(canonicalJson(parsedPrim), '{"__proto__":2,"a":1}');
  assert.equal(canonicalJson({ ['__proto__']: 1 }), '{"__proto__":1}');

  const parsedObj = JSON.parse('{"verdict":"pass","__proto__":{"polluted":true,"bypass":"yes"}}');
  const norm = canonicalValue(parsedObj);
  assert.equal(Object.getPrototypeOf(norm), Object.prototype);
  assert.equal(norm.polluted, undefined);
  assert.equal(norm.bypass, undefined);
  assert.equal(Object.hasOwn(norm, '__proto__'), true);
  assert.deepEqual(Object.getOwnPropertyDescriptor(norm, '__proto__').value, { bypass: 'yes', polluted: true });
  assert.equal(canonicalJson(parsedObj), '{"__proto__":{"bypass":"yes","polluted":true},"verdict":"pass"}');

  // 2. Keyless "__proto__" injection into ANY Ed25519-signed entry MUST fail verifyManifestForest
  const kp = generateEd25519KeyPair();
  const dirEd = setupKeyedForest(tmp(t, 'f01-proto-ed-'), kp.publicKey);
  const segEd = `ed-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const edEntry = makeEd(1, null, kp.privateKey, { anchor: null, data: { verdict: 'pass' } });
  writeJsonl(segmentPath(dirEd, segEd), [edEntry]);
  assert.equal(verifyManifestForest(dirEd, { key: null, requireSignatures: true }).valid, true);

  const rawEd = readFileSync(segmentPath(dirEd, segEd), 'utf8');
  const tamperedEd = rawEd.replace('"verdict":"pass"', '"verdict":"pass","__proto__":{"injected":true}');
  assert.notEqual(tamperedEd, rawEd);
  writeFileSync(segmentPath(dirEd, segEd), tamperedEd);
  const vEd = verifyManifestForest(dirEd, { key: null, requireSignatures: true });
  assert.equal(vEd.valid, false, 'keyless __proto__ injection into Ed25519 entry must fail verification');
  assert.equal(vEd.break.reason, 'signature invalid');

  // 3. Keyless "__proto__" injection into HMAC-v2 entry MUST fail verifyManifestForest
  const hmacKey = 'hmac-v2-proto-secret';
  const dirHmac = setupKeyedForest(tmp(t, 'f01-proto-hmac-'));
  const segHmac = `hm-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  const hmEntry = makeHmac(1, null, hmacKey, { sigVersion: 2, anchor: null, data: { ok: true } });
  writeJsonl(segmentPath(dirHmac, segHmac), [hmEntry]);
  assert.equal(verifyManifestForest(dirHmac, { key: hmacKey, requireSignatures: true }).valid, true);

  const rawHmac = readFileSync(segmentPath(dirHmac, segHmac), 'utf8');
  const tamperedHmac = rawHmac.replace('"ok":true', '"ok":true,"__proto__":12345');
  assert.notEqual(tamperedHmac, rawHmac);
  writeFileSync(segmentPath(dirHmac, segHmac), tamperedHmac);
  const vHmac = verifyManifestForest(dirHmac, { key: hmacKey, requireSignatures: true });
  assert.equal(vHmac.valid, false, 'keyless __proto__ injection into HMAC-v2 entry must fail verification');
  assert.equal(vHmac.break.reason, 'signature invalid');
});


