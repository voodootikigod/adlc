import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import {
  ADMIN_PUB_FILENAME,
  MARKER_FORMAT,
  MARKER_VERSION,
  MAX_FIRST_LINE_BYTES,
  SIG_ALG_ED25519,
  canonicalEntryBytes,
  generateEd25519KeyPair,
  generateSegmentUlid,
  lineagePath,
  markerPath,
  recoverOpenSegment,
  segmentDirPath,
  segmentPath,
  signEntryEd25519,
  verifyManifestForest,
  writeEd25519EpochCheckpoint,
} from '@adlc/tickets/lib/manifest-primitives.mjs';
import {
  COMPACTION_BATCH_GATE,
  COMPACTION_GATE,
  COMPACTION_RETAINED_BATCH_GATE,
  DirectoryTicketStore,
  compactManifestSegments,
  discoverSegments,
  doctorTicketStore,
  initializeDirectoryStore,
  planManifestCompaction,
  readCompactedSegments,
  repoDeclaresRails,
  sha256,
} from '../index.mjs';

function initGitRepo(root, branch = 'feature/compact-test') {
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

function makeSignedEntry(seq, prevRawLine, key, extra = {}) {
  const entry = {
    seq,
    gate: 'p4-build',
    ts: '2026-01-01T00:00:00.000Z',
    data: { ok: true },
    files: {},
    prev: prevRawLine ? sha256(prevRawLine) : null,
    ...extra,
  };
  if (key !== null) {
    entry.sigVersion = 2;
    if (key.startsWith('ed25519-priv:')) {
      entry.sigAlg = SIG_ALG_ED25519;
      entry.sig = signEntryEd25519(key, entry);
    } else {
      entry.sig = createHmac('sha256', key).update(canonicalEntryBytes(entry)).digest('hex');
    }
  }
  return entry;
}

function writeJsonl(filePath, entries) {
  const lines = entries.map((e) => JSON.stringify(e));
  writeFileSync(filePath, `${lines.join('\n')}\n`);
  return lines;
}

function makeForest(root, { auth = 'keyed', publicKey = null, rootKey = null } = {}) {
  const dir = join(root, '.adlc');
  mkdirSync(segmentDirPath(dir), { recursive: true });
  writeFileSync(markerPath(dir), JSON.stringify({ format: MARKER_FORMAT, version: MARKER_VERSION, auth }));
  if (publicKey) writeFileSync(join(dir, ADMIN_PUB_FILENAME), publicKey);
  const r1 = makeSignedEntry(1, null, rootKey, { gate: 'manifest-cutover' });
  const [r1Line] = writeJsonl(join(dir, 'manifest.jsonl'), [r1]);
  return { dir, rootAnchor: { segment: 'root', seq: 1, lineHash: sha256(r1Line) } };
}

test('F08: compactManifestSegments defaults to dryRun: true and executes cleanly in HMAC, Ed25519, and keyless modes', (t) => {
  // 1. HMAC mode
  const hmacKey = 'compact-hmac-secret';
  const rootH = tmp(t, 'f08-hmac-');
  const { dir: dirH, rootAnchor: anchorH } = makeForest(rootH, { auth: 'keyed', rootKey: hmacKey });
  for (let i = 0; i < 4; i += 1) {
    const seg = `seg-${i}-${generateSegmentUlid(1_700_000_000_000 + i * 1000)}.jsonl`;
    writeJsonl(segmentPath(dirH, seg), [makeSignedEntry(1, null, hmacKey, { anchor: anchorH, data: { i } })]);
  }
  const beforeFiles = discoverSegments(dirH).valid;
  assert.equal(beforeFiles.length, 4);

  // Default call (dryRun omitted -> defaults to true) mutates zero files
  const preview = compactManifestSegments(dirH, { key: hmacKey });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.applied, false);
  assert.equal(preview.compactedSegmentCount, 4);
  assert.equal(preview.compactedEntryCount, 4);
  assert.ok(preview.compactedBytes > 0);
  assert.equal(preview.checkpoint.gate, COMPACTION_GATE);
  assert.deepEqual(discoverSegments(dirH).valid, beforeFiles);

  // planManifestCompaction always stays non-destructive even if dryRun: false is passed
  const plan = planManifestCompaction(dirH, { key: hmacKey, dryRun: false });
  assert.equal(plan.dryRun, true);
  assert.equal(plan.applied, false);
  assert.deepEqual(discoverSegments(dirH).valid, beforeFiles);

  // Execute compaction
  const doneH = compactManifestSegments(dirH, { dryRun: false, key: hmacKey });
  assert.equal(doneH.dryRun, false);
  assert.equal(doneH.applied, true);
  assert.equal(doneH.compactedSegmentCount, 4);
  assert.equal(doneH.verified.valid, true);
  assert.equal(doneH.verified.signed, true);
  assert.deepEqual(discoverSegments(dirH).valid, [doneH.targetSegment]);
  const vH = verifyManifestForest(dirH, { key: hmacKey, requireSignatures: true });
  assert.equal(vH.valid, true, vH.message);
  assert.equal(vH.signed, true);

  // Idempotent re-run when only 1 segment remains (< default minSegments: 2)
  const rerun = compactManifestSegments(dirH, { dryRun: false, key: hmacKey });
  assert.equal(rerun.applied, false);
  assert.equal(rerun.reason, 'below-min-segments');

  // 2. Ed25519 mode (zero-secret verification with admin.pub)
  const kp = generateEd25519KeyPair();
  const rootE = tmp(t, 'f08-ed25519-');
  const { dir: dirE, rootAnchor: anchorE } = makeForest(rootE, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
  for (let i = 0; i < 3; i += 1) {
    const seg = `legacy-${i}-${generateSegmentUlid(1_700_000_010_000 + i * 1000)}.jsonl`;
    writeJsonl(segmentPath(dirE, seg), [makeSignedEntry(1, null, hmacKey, { anchor: anchorE, data: { i } })]);
  }
  const doneE = compactManifestSegments(dirE, { dryRun: false, key: kp.privateKey });
  assert.equal(doneE.applied, true);
  assert.equal(doneE.verified.valid, true);
  assert.equal(doneE.verified.signed, true);
  const vE = verifyManifestForest(dirE, { key: null, requireSignatures: true });
  assert.equal(vE.valid, true, vE.message);
  assert.equal(vE.signed, true);

  // 3. Keyless mode
  const rootK = tmp(t, 'f08-keyless-');
  const { dir: dirK, rootAnchor: anchorK } = makeForest(rootK, { auth: 'keyless', rootKey: null });
  for (let i = 0; i < 3; i += 1) {
    const seg = `open-${i}-${generateSegmentUlid(1_700_000_020_000 + i * 1000)}.jsonl`;
    writeJsonl(segmentPath(dirK, seg), [makeSignedEntry(1, null, null, { anchor: anchorK })]);
  }
  const doneK = compactManifestSegments(dirK, { dryRun: false, key: null });
  assert.equal(doneK.applied, true);
  assert.equal(doneK.verified.valid, true);
  assert.equal(doneK.verified.signed, false);
});

test('F08: keepRecent, transitive anchor protection, active .lineage exclusion, and doctor verification', (t) => {
  const hmacKey = 'keep-recent-key';
  const root = tmp(t, 'f08-keep-');
  initGitRepo(root, 'feature/active');
  initializeDirectoryStore(join(root, '.adlc', 'tickets'));
  const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', rootKey: hmacKey });

  // seg0 (oldest, standalone) -> eligible
  // seg1 (older, standalone) -> eligible
  // seg2 (ancestor of seg4) -> protected by anchor-dependency when seg4 is kept!
  // seg3 (active .lineage) -> protected by open-lineage
  // seg4 (newest, anchored to seg2) -> protected by keepRecent: 1
  const seg0 = `s0-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const seg1 = `s1-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  const seg2 = `s2-${generateSegmentUlid(1_700_000_003_000)}.jsonl`;
  const ulid3 = generateSegmentUlid(1_700_000_004_000);
  const seg3 = `s3-${ulid3}.jsonl`;
  const seg4 = `s4-${generateSegmentUlid(1_700_000_005_000)}.jsonl`;

  writeJsonl(segmentPath(dir, seg0), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor })]);
  writeJsonl(segmentPath(dir, seg1), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor })]);
  const [s2Line] = writeJsonl(segmentPath(dir, seg2), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor })]);
  writeJsonl(segmentPath(dir, seg3), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor, branch: 'feature/active' })]);
  writeJsonl(segmentPath(dir, seg4), [makeSignedEntry(1, null, hmacKey, { anchor: { segment: seg2, seq: 1, lineHash: sha256(s2Line) } })]);
  writeFileSync(lineagePath(dir), JSON.stringify({ segment: seg3, ulid: ulid3, branch: 'feature/active' }));

  // Explicit request to compact active lineage segment -> SEGMENT_IN_USE
  assert.throws(
    () => compactManifestSegments(dir, { dryRun: true, key: hmacKey, segments: [seg3] }),
    (err) => err.code === 'SEGMENT_IN_USE',
  );
  // Explicit request to compact seg2 while seg4 anchors into it -> ANCHOR_DEPENDENCY
  assert.throws(
    () => compactManifestSegments(dir, { dryRun: true, key: hmacKey, segments: [seg2] }),
    (err) => err.code === 'ANCHOR_DEPENDENCY',
  );

  // Auto-compaction with keepRecent: 1 compacts [seg0, seg1], retains [seg2, seg3, seg4]
  const res = compactManifestSegments(dir, { dryRun: false, key: hmacKey, keepRecent: 1 });
  assert.equal(res.applied, true);
  assert.deepEqual(res.compactedSegments, [seg0, seg1]);
  assert.deepEqual(res.retainedSegments, [seg2, seg3, seg4].sort());
  assert.ok(res.skippedSegments.some((s) => s.segment === seg3 && s.reason === 'open-lineage'));
  assert.ok(res.skippedSegments.some((s) => s.segment === seg4 && s.reason === 'keep-recent'));
  assert.ok(res.skippedSegments.some((s) => s.segment === seg2 && s.reason === 'anchor-dependency'));

  // Doctor manifest-forest check passes cleanly
  const store = new DirectoryTicketStore(join(root, '.adlc', 'tickets'));
  const report = doctorTicketStore(store, { root, key: hmacKey });
  const forestCheck = report.checks.find((c) => c.name === 'manifest-forest');
  assert.equal(forestCheck?.ok, true, JSON.stringify(forestCheck));
});

test('F08 + F01 interop: partial Ed25519 compaction & epoch-checkpoint retirement verify cleanly and block sibling forgery', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'legacy-hmac';

  // 1. Partial Ed25519 compaction (keepRecent: 2 on 5 legacy HMAC segments)
  const root1 = tmp(t, 'f08-ed-partial-');
  const { dir: dir1, rootAnchor: anchor1 } = makeForest(root1, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
  const segs1 = [];
  for (let i = 0; i < 5; i += 1) {
    const seg = `h-${i}-${generateSegmentUlid(1_700_000_000_000 + i * 1000)}.jsonl`;
    writeJsonl(segmentPath(dir1, seg), [makeSignedEntry(1, null, hmacKey, { anchor: anchor1, data: { i } })]);
    segs1.push(seg);
  }
  const part = compactManifestSegments(dir1, { dryRun: false, key: kp.privateKey, keepRecent: 2 });
  assert.equal(part.applied, true);
  assert.equal(part.compactedSegmentCount, 3);
  assert.equal(part.retainedSegmentCount, 2);

  // Zero-secret verification succeeds!
  const v1 = verifyManifestForest(dir1, { key: null, requireSignatures: true });
  assert.equal(v1.valid, true, v1.message);
  assert.equal(v1.signed, true);

  // Forged bogus-HMAC sibling anchored to root is STILL rejected!
  const forged = `evil-${generateSegmentUlid(1_700_000_099_000)}.jsonl`;
  writeJsonl(segmentPath(dir1, forged), [makeSignedEntry(1, null, 'bogus', { anchor: anchor1 })]);
  const vForged = verifyManifestForest(dir1, { key: null, requireSignatures: true });
  assert.equal(vForged.valid, false);
  assert.equal(vForged.break.segment, forged);
  assert.equal(vForged.break.reason, 'downgrade after ed25519 entry');
  unlinkSync(segmentPath(dir1, forged));

  // Second rolling compaction retires the remaining 2 retained legacy segments cleanly!
  const roll = compactManifestSegments(dir1, { dryRun: false, key: kp.privateKey, segments: part.retainedSegments });
  assert.equal(roll.applied, true);
  const vRoll = verifyManifestForest(dir1, { key: null, requireSignatures: true });
  assert.equal(vRoll.valid, true, vRoll.message);
  assert.equal(vRoll.signed, true);

  // 2. Epoch checkpoint + mixed continuation + compaction retirement
  const root2 = tmp(t, 'f08-cp-retire-');
  const { dir: dir2, rootAnchor: anchor2 } = makeForest(root2, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
  const oldA = `olda-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const oldB = `oldb-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  const [a1Line] = writeJsonl(segmentPath(dir2, oldA), [makeSignedEntry(1, null, hmacKey, { anchor: anchor2 })]);
  writeJsonl(segmentPath(dir2, oldB), [makeSignedEntry(1, null, hmacKey, { anchor: anchor2 })]);

  const cp = writeEd25519EpochCheckpoint(dir2, { key: kp.privateKey });
  assert.equal(cp.verified.valid, true);

  // Append a legitimate Ed25519 continuation entry to oldA AFTER the epoch checkpoint
  const a2Ed = makeSignedEntry(2, a1Line, kp.privateKey, { gate: 'ed-after-cp' });
  writeJsonl(segmentPath(dir2, oldA), [JSON.parse(a1Line), a2Ed]);
  assert.equal(verifyManifestForest(dir2, { key: null, requireSignatures: true }).valid, true);

  // Now compact oldA and oldB with Ed25519 -> checkpoint retirement matches BOTH full oldB AND preEd25519 prefix of oldA!
  const comp2 = compactManifestSegments(dir2, { dryRun: false, key: kp.privateKey, segments: [oldA, oldB] });
  assert.equal(comp2.applied, true);
  const v2 = verifyManifestForest(dir2, { key: null, requireSignatures: true });
  assert.equal(v2.valid, true, v2.message);
  assert.equal(v2.signed, true);
  assert.equal(v2.ed25519Cutover.segment, cp.segment);
});

test('F08: 65-segment compaction uses manifest-compaction-batch under MAX_FIRST_LINE_BYTES and passes recoverOpenSegment', (t) => {
  const kp = generateEd25519KeyPair();
  const root = tmp(t, 'f08-batch-65-');
  initGitRepo(root, 'feature/large-forest');
  const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', publicKey: kp.publicKey, rootKey: kp.privateKey });

  for (let i = 0; i < 65; i += 1) {
    const seg = `work-${String(i).padStart(3, '0')}-${generateSegmentUlid(1_700_000_000_000 + i * 100)}.jsonl`;
    writeJsonl(segmentPath(dir, seg), [makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor, data: { i } })]);
  }

  const res = compactManifestSegments(dir, { dryRun: false, key: kp.privateKey });
  assert.equal(res.applied, true);
  assert.equal(res.compactedSegmentCount, 65);
  assert.equal(res.checkpoint.data.batchCount, 2);
  assert.equal(res.checkpoint.data.compactedSegments, undefined, 'large compaction must not inline compactedSegments on line 1');

  const rawText = readFileSync(segmentPath(dir, res.targetSegment), 'utf8');
  const lines = rawText.trim().split('\n');
  assert.ok(Buffer.byteLength(lines[0], 'utf8') < MAX_FIRST_LINE_BYTES, 'line 1 must stay strictly below MAX_FIRST_LINE_BYTES');

  const entries = lines.map((l) => JSON.parse(l));
  assert.equal(entries.filter((e) => e.gate === COMPACTION_BATCH_GATE).length, 2);
  const reconstructed = readCompactedSegments(entries);
  assert.equal(reconstructed.length, 65);

  // Tampered compactedDigest throws COMPACTION_DIGEST_MISMATCH
  const tamperedEntries = [
    { ...entries[0], data: { ...entries[0].data, compactedDigest: '0'.repeat(64) } },
    ...entries.slice(1),
  ];
  assert.throws(() => readCompactedSegments(tamperedEntries), (err) => err.code === 'COMPACTION_DIGEST_MISMATCH' || err.code === 'INVALID_COMPACTION_SEGMENT');

  // recoverOpenSegment succeeds without OVERSIZED_FIRST_ENTRY and does not mistake compaction for branch segment
  assert.equal(recoverOpenSegment(dir, { cwd: root }), null);
  assert.equal(verifyManifestForest(dir, { key: null, requireSignatures: true }).valid, true);

  // Retained-batch overflow (>50 retained pre-Ed25519 segments) emits manifest-compaction-retained-batch and verifies cleanly
  const rootRet = tmp(t, 'f08-retained-batch-');
  const { dir: dirRet, rootAnchor: anchorRet } = makeForest(rootRet, { auth: 'keyed', publicKey: kp.publicKey, rootKey: 'legacy-hmac' });
  for (let i = 0; i < 58; i += 1) {
    const seg = `ret-${String(i).padStart(3, '0')}-${generateSegmentUlid(1_700_000_000_000 + i * 100)}.jsonl`;
    writeJsonl(segmentPath(dirRet, seg), [makeSignedEntry(1, null, 'legacy-hmac', { anchor: anchorRet, data: { i } })]);
  }
  const retRes = compactManifestSegments(dirRet, { dryRun: false, key: kp.privateKey, keepRecent: 55 });
  assert.equal(retRes.applied, true);
  assert.equal(retRes.compactedSegmentCount, 3);
  assert.equal(retRes.retainedSegmentCount, 55);
  assert.equal(retRes.checkpoint.data.retainedBatchCount, 2);
  const retEntries = readFileSync(segmentPath(dirRet, retRes.targetSegment), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(retEntries.filter((e) => e.gate === COMPACTION_RETAINED_BATCH_GATE).length, 2);
  assert.equal(verifyManifestForest(dirRet, { key: null, requireSignatures: true }).valid, true);
});

test('F08: preserves terminal cross-model revocations and sticky trust-root bypass markers across compaction', (t) => {
  const kp = generateEd25519KeyPair();
  const root = tmp(t, 'f08-invariants-');
  const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', publicKey: kp.publicKey, rootKey: kp.privateKey });

  const seg1 = `rev1-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const seg2 = `rev2-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  const e1 = makeSignedEntry(1, null, kp.privateKey, {
    anchor: rootAnchor,
    gate: 'cross-model-review',
    ticket: 'T-1',
    data: { verdict: 'needs-attention', provider: 'Anthropic', authorProvider: 'openai', revision: 'abc123' },
  });
  const e1Line = JSON.stringify(e1);
  const e2 = makeSignedEntry(2, e1Line, kp.privateKey, {
    gate: 'rails-bypass',
    data: { path: 'src/frozen.mjs', reason: 'emergency' },
  });
  writeJsonl(segmentPath(dir, seg1), [e1, e2]);
  // Duplicate revocation in seg2 (different provider case) should deduplicate cleanly
  const e3 = makeSignedEntry(1, null, kp.privateKey, {
    anchor: rootAnchor,
    gate: 'cross-model-review',
    ticket: 'T-1',
    data: { verdict: 'needs-attention', provider: 'anthropic', revision: 'abc123' },
  });
  writeJsonl(segmentPath(dir, seg2), [e3]);

  const res = compactManifestSegments(dir, { dryRun: false, key: kp.privateKey });
  assert.equal(res.applied, true);
  assert.equal(res.preservedRevocations, 1);
  assert.equal(res.preservedBypassMarker, true);
  assert.equal(res.checkpoint.data.bypass, true);

  // Sticky trust-root remains true even with zero railed tickets!
  assert.equal(repoDeclaresRails(root, []), true);

  // Preserved signed revocation entry exists in the compaction segment
  const entries = readFileSync(segmentPath(dir, res.targetSegment), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const preservedRev = entries.find((e) => e.gate === 'cross-model-review');
  assert.ok(preservedRev);
  assert.equal(preservedRev.ticket, 'T-1');
  assert.equal(preservedRev.data.verdict, 'needs-attention');
  assert.equal(preservedRev.data.preservedByCompaction, true);
  assert.equal(preservedRev.sigAlg, SIG_ALG_ED25519);
});

test('F08: fail-closed refusals and crash-atomicity via faultInjector', (t) => {
  const kp1 = generateEd25519KeyPair();
  const kp2 = generateEd25519KeyPair();

  // Non-segmented repo -> NOT_SEGMENTED
  const nonSeg = join(tmp(t, 'f08-nonseg-'), '.adlc');
  mkdirSync(nonSeg, { recursive: true });
  assert.throws(() => compactManifestSegments(nonSeg, { key: null }), (err) => err.code === 'NOT_SEGMENTED');

  // Symlinked manifest.d -> UNSAFE_MANIFEST_PATH
  const symRoot = tmp(t, 'f08-sym-');
  const symDir = join(symRoot, '.adlc');
  const realSegDir = tmp(t, 'f08-sym-target-');
  mkdirSync(symDir, { recursive: true });
  symlinkSync(realSegDir, segmentDirPath(symDir));
  assert.throws(() => compactManifestSegments(symDir, { key: null }), (err) => err.code === 'UNSAFE_MANIFEST_PATH');

  // Keyed forest security refusals + key hermeticity
  const root = tmp(t, 'f08-refuse-');
  const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', publicKey: kp1.publicKey, rootKey: kp1.privateKey });
  for (let i = 0; i < 3; i += 1) {
    const seg = `s-${i}-${generateSegmentUlid(1_700_000_000_000 + i * 1000)}.jsonl`;
    writeJsonl(segmentPath(dir, seg), [makeSignedEntry(1, null, kp1.privateKey, { anchor: rootAnchor })]);
  }
  const prevEnv = process.env.ADLC_MANIFEST_KEY;
  try {
    process.env.ADLC_MANIFEST_KEY = 'ambient-should-not-leak';
    assert.throws(() => compactManifestSegments(dir, { key: '' }), TypeError);
    assert.throws(() => compactManifestSegments(dir, { dryRun: false, key: null }), (err) => err.code === 'MANIFEST_KEY_REQUIRED');
  } finally {
    if (prevEnv === undefined) delete process.env.ADLC_MANIFEST_KEY;
    else process.env.ADLC_MANIFEST_KEY = prevEnv;
  }
  assert.throws(() => compactManifestSegments(dir, { dryRun: false, key: kp2.privateKey }), (err) => err.code === 'KEY_MISMATCH');
  assert.throws(() => compactManifestSegments(dir, { dryRun: false, key: 'hmac-not-allowed-in-ed-era' }), (err) => err.code === 'ED25519_REQUIRED');

  // Crash atomicity 1: fault right after writing compaction checkpoint (before any prune)
  assert.throws(
    () => compactManifestSegments(dir, {
      dryRun: false,
      key: kp1.privateKey,
      faultInjector: (step) => { if (step === 'after-checkpoint-write') throw new Error('crash-after-write'); },
    }),
    /crash-after-write/,
  );
  // Forest is STILL 100% valid with checkpoint durable and all 3 old segments intact!
  const afterCrash1 = verifyManifestForest(dir, { key: null, requireSignatures: true });
  assert.equal(afterCrash1.valid, true, afterCrash1.message);
  assert.equal(discoverSegments(dir).valid.length, 4);

  // Crash atomicity 2: fault after pruning 1 segment
  let pruned = 0;
  assert.throws(
    () => compactManifestSegments(dir, {
      dryRun: false,
      key: kp1.privateKey,
      faultInjector: (step) => {
        if (step === 'after-prune-one' && ++pruned === 1) throw new Error('crash-mid-prune');
      },
    }),
    /crash-mid-prune/,
  );
  // Partially pruned forest is STILL 100% valid!
  const afterCrash2 = verifyManifestForest(dir, { key: null, requireSignatures: true });
  assert.equal(afterCrash2.valid, true, afterCrash2.message);
  // Re-running compaction converges cleanly to a single valid segment!
  const converged = compactManifestSegments(dir, { dryRun: false, key: kp1.privateKey });
  assert.equal(converged.applied, true);
  assert.equal(verifyManifestForest(dir, { key: null, requireSignatures: true }).valid, true);
  assert.equal(existsSync(segmentPath(dir, converged.targetSegment)), true);
});
