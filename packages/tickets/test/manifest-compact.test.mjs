import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  appendFileSync,
  cpSync,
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
  canonicalJson,
  compactManifestSegments,
  discoverSegments,
  doctorTicketStore,
  initializeDirectoryStore,
  planManifestCompaction,
  readCompactedSegments,
  repoDeclaresRails,
  sha256,
} from '../index.mjs';
import { computePruneOrder } from '../lib/manifest-compact-deps.mjs';
import { compactedMatchesRetained } from '../lib/manifest-compaction-verify.mjs';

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

test('F08 Iter 2 (B4d): keyless revocation truncation and tampering fail verifyManifestForest across Ed25519, HMAC, and keyless modes', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'rev-trunc-hmac';

  const runMode = (label, { auth, publicKey, writeKey, verifyOpts }) => {
    const root = tmp(t, `f08-rev-trunc-${label}-`);
    const { dir, rootAnchor } = makeForest(root, { auth, publicKey, rootKey: writeKey });
    const seg1 = `r1-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
    const seg2 = `r2-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
    writeJsonl(segmentPath(dir, seg1), [
      makeSignedEntry(1, null, writeKey, {
        anchor: rootAnchor,
        gate: 'cross-model-review',
        ticket: 'T-42',
        data: { verdict: 'needs-attention', provider: 'anthropic', authorProvider: 'openai', revision: 'rev-1' },
      }),
    ]);
    writeJsonl(segmentPath(dir, seg2), [makeSignedEntry(1, null, writeKey, { anchor: rootAnchor })]);

    const res = compactManifestSegments(dir, { dryRun: false, key: writeKey });
    assert.equal(res.applied, true);
    assert.equal(res.preservedRevocations, 1);
    assert.match(res.checkpoint.data.preservedRevocationsDigest, /^[0-9a-f]{64}$/);
    assert.equal(verifyManifestForest(dir, verifyOpts).valid, true);

    // Attack: keyless truncation of line 2 (the preserved revocation)
    const segFile = segmentPath(dir, res.targetSegment);
    const lines = readFileSync(segFile, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    writeFileSync(segFile, `${lines[0]}\n`);
    const afterTrunc = verifyManifestForest(dir, verifyOpts);
    assert.equal(afterTrunc.valid, false, `${label}: truncating preserved revocation must fail verifyManifestForest`);
    assert.equal(afterTrunc.break.segment, res.targetSegment);
    assert.equal(afterTrunc.break.reason, 'invalid manifest compaction');

    // Attack (keyless): replacing line 2 with an altered revocation fails preservedRevocationsDigest
    if (writeKey === null) {
      const alteredRev = JSON.parse(lines[1]);
      alteredRev.data.provider = 'fake-provider';
      writeFileSync(segFile, `${lines[0]}\n${JSON.stringify(alteredRev)}\n`);
      const afterAlter = verifyManifestForest(dir, verifyOpts);
      assert.equal(afterAlter.valid, false, 'keyless: altering preserved revocation must fail digest check');
      assert.equal(afterAlter.break.reason, 'invalid manifest compaction');
    }
  };

  runMode('ed25519', { auth: 'keyed', publicKey: kp.publicKey, writeKey: kp.privateKey, verifyOpts: { key: null, requireSignatures: true } });
  runMode('hmac', { auth: 'keyed', publicKey: null, writeKey: hmacKey, verifyOpts: { key: hmacKey, requireSignatures: true } });
  runMode('keyless', { auth: 'keyless', publicKey: null, writeKey: null, verifyOpts: { key: null, requireSignatures: false } });
});

test('F08 Iter 2 (B5c): mid-prune crash on chained segments prunes children before parents with zero dangling anchors', (t) => {
  const kp = generateEd25519KeyPair();
  const root = tmp(t, 'f08-chain-prune-');
  const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', publicKey: kp.publicKey, rootKey: kp.privateKey });

  const parentSeg = `parent-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const childSeg = `child-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  const grandSeg = `grand-${generateSegmentUlid(1_700_000_003_000)}.jsonl`;
  const [pLine] = writeJsonl(segmentPath(dir, parentSeg), [makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor })]);
  const [cLine] = writeJsonl(segmentPath(dir, childSeg), [makeSignedEntry(1, null, kp.privateKey, { anchor: { segment: parentSeg, seq: 1, lineHash: sha256(pLine) } })]);
  writeJsonl(segmentPath(dir, grandSeg), [makeSignedEntry(1, null, kp.privateKey, { anchor: { segment: childSeg, seq: 1, lineHash: sha256(cLine) } })]);

  const pruned = [];
  assert.throws(
    () => compactManifestSegments(dir, {
      dryRun: false,
      key: kp.privateKey,
      keepRecent: 0,
      faultInjector: (step, ctx) => {
        if (step === 'after-prune-one') {
          pruned.push(ctx.segment);
          if (pruned.length === 1) throw new Error('crash-after-first-prune');
        }
      },
    }),
    /crash-after-first-prune/,
  );

  // Grandchild MUST be pruned first (never parent or child before their descendants!)
  assert.deepEqual(pruned, [grandSeg]);
  assert.equal(existsSync(segmentPath(dir, grandSeg)), false);
  assert.equal(existsSync(segmentPath(dir, childSeg)), true);
  assert.equal(existsSync(segmentPath(dir, parentSeg)), true);

  const afterCrash = verifyManifestForest(dir, { key: null, requireSignatures: true });
  assert.equal(afterCrash.valid, true, afterCrash.message);

  // Retrying compaction succeeds cleanly and leaves a valid single-segment forest
  const retry = compactManifestSegments(dir, { dryRun: false, key: kp.privateKey, keepRecent: 0 });
  assert.equal(retry.applied, true);
  assert.equal(verifyManifestForest(dir, { key: null, requireSignatures: true }).valid, true);
});

test('F08 Iter 2 (Finding 1, B5d, B10): rolling compaction protects checkpoint-retirement dependencies in explicit and auto modes', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'rolling-hmac';

  // Scenario 1: Explicit compaction of comp1 while ed25519-cutover remains retained -> CHECKPOINT_DEPENDENCY, disk untouched
  const root1 = tmp(t, 'f08-roll-cp-');
  const { dir: dir1, rootAnchor: anchor1 } = makeForest(root1, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
  const oldA = `olda-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const oldB = `oldb-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  writeJsonl(segmentPath(dir1, oldA), [makeSignedEntry(1, null, hmacKey, { anchor: anchor1 })]);
  writeJsonl(segmentPath(dir1, oldB), [makeSignedEntry(1, null, hmacKey, { anchor: anchor1 })]);
  const cp1 = writeEd25519EpochCheckpoint(dir1, { key: kp.privateKey, ulid: generateSegmentUlid(1_700_000_090_000) });
  const comp1 = compactManifestSegments(dir1, { dryRun: false, key: kp.privateKey, segments: [oldA, oldB], ulid: generateSegmentUlid(1_700_000_050_000) });
  assert.equal(comp1.applied, true);
  const segsBefore1 = discoverSegments(dir1).valid;

  assert.throws(
    () => compactManifestSegments(dir1, { dryRun: false, key: kp.privateKey, segments: [comp1.targetSegment] }),
    (err) => err.code === 'CHECKPOINT_DEPENDENCY',
  );
  assert.deepEqual(discoverSegments(dir1).valid, segsBefore1, 'refused compaction must leave disk untouched');
  assert.equal(verifyManifestForest(dir1, { key: null, requireSignatures: true }).valid, true);

  // Scenario 2 (B10): Rolling partial compaction [compA (retained h3, h4), compB (compacted h3, h4)] -> explicit [compB] refused
  const root2 = tmp(t, 'f08-roll-partial-');
  const { dir: dir2, rootAnchor: anchor2 } = makeForest(root2, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
  for (let i = 0; i < 5; i += 1) {
    const seg = `h-${i}-${generateSegmentUlid(1_700_000_000_000 + i * 1000)}.jsonl`;
    writeJsonl(segmentPath(dir2, seg), [makeSignedEntry(1, null, hmacKey, { anchor: anchor2 })]);
  }
  const compA = compactManifestSegments(dir2, { dryRun: false, key: kp.privateKey, keepRecent: 2 });
  const compB = compactManifestSegments(dir2, { dryRun: false, key: kp.privateKey, segments: compA.retainedSegments });
  const ns2 = `ns-${generateSegmentUlid(1_700_000_200_000)}.jsonl`;
  writeJsonl(segmentPath(dir2, ns2), [makeSignedEntry(1, null, kp.privateKey, { anchor: anchor2 })]);
  const segsBefore2 = discoverSegments(dir2).valid;

  assert.throws(
    () => compactManifestSegments(dir2, { dryRun: false, key: kp.privateKey, segments: [compB.targetSegment, ns2] }),
    (err) => err.code === 'CHECKPOINT_DEPENDENCY',
  );
  assert.deepEqual(discoverSegments(dir2).valid, segsBefore2);
  assert.equal(verifyManifestForest(dir2, { key: null, requireSignatures: true }).valid, true);

  // Scenario 3 (B5d auto keepRecent): newer ed25519-cutover retained via keepRecent: 1 protects older compA & compB
  const root3 = tmp(t, 'f08-roll-auto-');
  const { dir: dir3, rootAnchor: anchor3 } = makeForest(root3, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
  const hA = `ha-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const hB = `hb-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  const hC = `hc-${generateSegmentUlid(1_700_000_003_000)}.jsonl`;
  writeJsonl(segmentPath(dir3, hA), [makeSignedEntry(1, null, hmacKey, { anchor: anchor3 })]);
  writeJsonl(segmentPath(dir3, hB), [makeSignedEntry(1, null, hmacKey, { anchor: anchor3 })]);
  writeJsonl(segmentPath(dir3, hC), [makeSignedEntry(1, null, hmacKey, { anchor: anchor3 })]);
  const cp3 = writeEd25519EpochCheckpoint(dir3, { key: kp.privateKey, ulid: generateSegmentUlid(1_700_000_900_000) });
  const cA = compactManifestSegments(dir3, { dryRun: false, key: kp.privateKey, segments: [hA, hB], ulid: generateSegmentUlid(1_700_000_100_000) });
  const cB = compactManifestSegments(dir3, { dryRun: false, key: kp.privateKey, segments: [hC], ulid: generateSegmentUlid(1_700_000_200_000) });
  const autoRes = compactManifestSegments(dir3, { dryRun: false, key: kp.privateKey, keepRecent: 1 });
  assert.equal(autoRes.applied, false);
  assert.equal(autoRes.reason, 'nothing-to-compact');
  assert.ok(autoRes.skippedSegments.some((s) => s.segment === cp3.segment && s.reason === 'keep-recent'));
  assert.ok(autoRes.skippedSegments.some((s) => s.segment === cA.targetSegment && s.reason === 'checkpoint-dependency'));
  assert.ok(autoRes.skippedSegments.some((s) => s.segment === cB.targetSegment && s.reason === 'checkpoint-dependency'));
  assert.equal(verifyManifestForest(dir3, { key: null, requireSignatures: true }).valid, true);

  // Mid-prune crash when compacting [cp1, comp1] together prunes cp1 strictly before comp1
  const prunedOrder = [];
  assert.throws(
    () => compactManifestSegments(dir1, {
      dryRun: false,
      key: kp.privateKey,
      segments: [cp1.segment, comp1.targetSegment],
      faultInjector: (step, ctx) => {
        if (step === 'after-prune-one') {
          prunedOrder.push(ctx.segment);
          if (prunedOrder.length === 1) throw new Error('crash-after-cp-prune');
        }
      },
    }),
    /crash-after-cp-prune/,
  );
  assert.deepEqual(prunedOrder, [cp1.segment]);
  assert.equal(verifyManifestForest(dir1, { key: null, requireSignatures: true }).valid, true);
});

test('F08 Iter 2 (B5e, B13, B2b): legacy signed forests refuse key:null and validateKeyParam rejects key:undefined and omitted key on apply', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'legacy-no-auth-hmac';

  // B5e: Legacy .store.json omitting auth + signed HMAC segments
  const rootH = tmp(t, 'f08-legacy-noauth-hmac-');
  const dirH = join(rootH, '.adlc');
  mkdirSync(segmentDirPath(dirH), { recursive: true });
  writeFileSync(markerPath(dirH), JSON.stringify({ format: MARKER_FORMAT, version: MARKER_VERSION }));
  const r1 = makeSignedEntry(1, null, hmacKey, { gate: 'manifest-cutover' });
  const [r1Line] = writeJsonl(join(dirH, 'manifest.jsonl'), [r1]);
  const rAnchor = { segment: 'root', seq: 1, lineHash: sha256(r1Line) };
  const s1 = `s1-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const s2 = `s2-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  writeJsonl(segmentPath(dirH, s1), [makeSignedEntry(1, null, hmacKey, { anchor: rAnchor })]);
  writeJsonl(segmentPath(dirH, s2), [makeSignedEntry(1, null, hmacKey, { anchor: rAnchor })]);

  assert.throws(
    () => compactManifestSegments(dirH, { dryRun: false, key: null }),
    (err) => err.code === 'MANIFEST_KEY_REQUIRED',
  );
  assert.deepEqual(discoverSegments(dirH).valid, [s1, s2].sort());
  assert.equal(verifyManifestForest(dirH, { key: hmacKey, requireSignatures: true }).valid, true);

  // B13: Legacy .store.json omitting auth + admin.pub + Ed25519 segments
  const rootE = tmp(t, 'f08-legacy-noauth-ed-');
  const dirE = join(rootE, '.adlc');
  mkdirSync(segmentDirPath(dirE), { recursive: true });
  writeFileSync(markerPath(dirE), JSON.stringify({ format: MARKER_FORMAT, version: MARKER_VERSION }));
  writeFileSync(join(dirE, ADMIN_PUB_FILENAME), kp.publicKey);
  const re1 = makeSignedEntry(1, null, kp.privateKey, { gate: 'manifest-cutover' });
  const [re1Line] = writeJsonl(join(dirE, 'manifest.jsonl'), [re1]);
  const reAnchor = { segment: 'root', seq: 1, lineHash: sha256(re1Line) };
  const se1 = `se1-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const se2 = `se2-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  writeJsonl(segmentPath(dirE, se1), [makeSignedEntry(1, null, kp.privateKey, { anchor: reAnchor })]);
  writeJsonl(segmentPath(dirE, se2), [makeSignedEntry(1, null, kp.privateKey, { anchor: reAnchor })]);

  assert.throws(
    () => compactManifestSegments(dirE, { dryRun: false, key: null }),
    (err) => err.code === 'MANIFEST_KEY_REQUIRED',
  );
  assert.deepEqual(discoverSegments(dirE).valid, [se1, se2].sort());

  // B2b: validateKeyParam strictness on key: undefined and omitted key with dryRun: false (keyed AND keyless)
  const rootK = tmp(t, 'f08-keyless-contract-');
  const { dir: dirK, rootAnchor: anchorK } = makeForest(rootK, { auth: 'keyless', rootKey: null });
  for (let i = 0; i < 2; i += 1) {
    const seg = `k-${i}-${generateSegmentUlid(1_700_000_001_000 + i * 1000)}.jsonl`;
    writeJsonl(segmentPath(dirK, seg), [makeSignedEntry(1, null, null, { anchor: anchorK })]);
  }

  for (const targetDir of [dirE, dirK]) {
    assert.throws(() => compactManifestSegments(targetDir, { key: undefined }), TypeError);
    assert.throws(() => compactManifestSegments(targetDir, { dryRun: false, key: undefined }), TypeError);
    assert.throws(() => compactManifestSegments(targetDir, { dryRun: false }), TypeError);
    assert.throws(() => planManifestCompaction(targetDir, { key: undefined }), TypeError);
    // Zero-arg dry-run default still works cleanly
    const dryPlan = compactManifestSegments(targetDir);
    assert.equal(dryPlan.dryRun, true);
    assert.equal(dryPlan.applied, false);
  }
  assert.equal(discoverSegments(dirK).valid.length, 2, 'keyless forest must remain untouched after TypeError');
});

test('F08 Iter 2 (B4c, D6, Finding 2, B3b, B11): multi-mode batch truncation, strict compaction validation, gateCounts safety & line-1 cap', (t) => {
  const hmacKey = 'batch-hmac-key';
  const kp = generateEd25519KeyPair();

  // B4c: HMAC-mode batch truncation MUST fail verifyManifestForest
  const rootH = tmp(t, 'f08-hmac-batch-trunc-');
  const { dir: dirH, rootAnchor: anchorH } = makeForest(rootH, { auth: 'keyed', rootKey: hmacKey });
  for (let i = 0; i < 55; i += 1) {
    const seg = `hb-${String(i).padStart(3, '0')}-${generateSegmentUlid(1_700_000_000_000 + i * 100)}.jsonl`;
    writeJsonl(segmentPath(dirH, seg), [makeSignedEntry(1, null, hmacKey, { anchor: anchorH })]);
  }
  const doneH = compactManifestSegments(dirH, { dryRun: false, key: hmacKey });
  assert.equal(doneH.checkpoint.data.batchCount, 2);
  const segFileH = segmentPath(dirH, doneH.targetSegment);
  const linesH = readFileSync(segFileH, 'utf8').trim().split('\n');
  assert.equal(linesH.length, 3);
  writeFileSync(segFileH, `${linesH.slice(0, 2).join('\n')}\n`);
  const afterTruncH = verifyManifestForest(dirH, { key: hmacKey, requireSignatures: true });
  assert.equal(afterTruncH.valid, false, 'truncating HMAC manifest-compaction-batch must fail');
  assert.equal(afterTruncH.break.reason, 'invalid manifest compaction');

  // Keyless-mode batch truncation MUST also fail verifyManifestForest
  const rootK = tmp(t, 'f08-keyless-batch-trunc-');
  const { dir: dirK, rootAnchor: anchorK } = makeForest(rootK, { auth: 'keyless', rootKey: null });
  for (let i = 0; i < 55; i += 1) {
    const seg = `kb-${String(i).padStart(3, '0')}-${generateSegmentUlid(1_700_000_000_000 + i * 100)}.jsonl`;
    writeJsonl(segmentPath(dirK, seg), [makeSignedEntry(1, null, null, { anchor: anchorK })]);
  }
  const doneK = compactManifestSegments(dirK, { dryRun: false, key: null });
  const segFileK = segmentPath(dirK, doneK.targetSegment);
  const linesK = readFileSync(segFileK, 'utf8').trim().split('\n');
  writeFileSync(segFileK, `${linesK.slice(0, 2).join('\n')}\n`);
  const afterTruncK = verifyManifestForest(dirK, { key: null, requireSignatures: false });
  assert.equal(afterTruncK.valid, false, 'truncating keyless manifest-compaction-batch must fail');
  assert.equal(afterTruncK.break.reason, 'invalid manifest compaction');

  // Malformed compaction headers: negative retainedBatchCount, missing retainedDigest, mixed inline+batch, malformed segment name, duplicate records
  const rootBad = tmp(t, 'f08-bad-comp-schema-');
  const { dir: dirBad, rootAnchor: anchorBad } = makeForest(rootBad, { auth: 'keyed', publicKey: kp.publicKey, rootKey: kp.privateKey });
  const validSegName = `ok-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const baseRec = { segment: validSegName, entries: 1, bytes: 10, sha256: 'a'.repeat(64), firstSeq: 1, lastSeq: 1, firstLineHash: 'b'.repeat(64), lastLineHash: 'b'.repeat(64), anchor: anchorBad };
  const badCompSeg = `compaction-${generateSegmentUlid(1_700_000_010_000)}.jsonl`;
  const rootSha = sha256(readFileSync(join(dirBad, 'manifest.jsonl')));
  const okCompDigest = sha256(canonicalJson([baseRec]));
  const retRec = { segment: validSegName, entries: 1, bytes: 10, sha256: 'a'.repeat(64) };

  const badPayloads = [
    { label: 'retainedBatchCount: -1', match: /invalid retainedBatchCount/, data: { rootLines: 1, rootSha256: rootSha, compactedSegments: [baseRec], compactedDigest: okCompDigest, batchCount: 0, retainedBatchCount: -1 } },
    { label: 'retainedBatchCount > 0 missing retainedDigest', match: /requires valid retainedDigest/, data: { rootLines: 1, rootSha256: rootSha, compactedSegments: [baseRec], compactedDigest: okCompDigest, batchCount: 0, retainedBatchCount: 1 } },
    { label: 'mixed inline retainedSegmentDigests with retainedBatchCount > 0', match: /must not mix inline retainedSegmentDigests/, data: { rootLines: 1, rootSha256: rootSha, compactedSegments: [baseRec], compactedDigest: okCompDigest, batchCount: 0, retainedBatchCount: 1, retainedDigest: sha256(canonicalJson([retRec])), retainedSegmentDigests: [retRec] } },
    { label: 'missing retainedSegmentDigests with retainedDigest', match: /missing retainedSegmentDigests array/, data: { rootLines: 1, rootSha256: rootSha, compactedSegments: [baseRec], compactedDigest: okCompDigest, batchCount: 0, retainedBatchCount: 0, retainedDigest: sha256(canonicalJson([retRec])) } },
    { label: 'duplicate retainedSegmentDigests record', match: /duplicate retained segment record/, data: { rootLines: 1, rootSha256: rootSha, compactedSegments: [baseRec], compactedDigest: okCompDigest, batchCount: 0, retainedBatchCount: 0, retainedSegmentDigests: [retRec, retRec], retainedDigest: sha256(canonicalJson([retRec, retRec])) } },
    { label: 'mixed inline compactedSegments with batchCount > 0', match: /must not mix inline compactedSegments/, data: { rootLines: 1, rootSha256: rootSha, compactedSegments: [baseRec], compactedDigest: okCompDigest, batchCount: 1 } },
    { label: 'invalid segment name in compactedSegments', match: /malformed compacted segment record/, data: { rootLines: 1, rootSha256: rootSha, compactedSegments: [{ ...baseRec, segment: '../evil.jsonl' }], compactedDigest: sha256(canonicalJson([{ ...baseRec, segment: '../evil.jsonl' }])), batchCount: 0 } },
    { label: 'duplicate compactedSegments record', match: /duplicate compacted segment record/, data: { rootLines: 1, rootSha256: rootSha, compactedSegments: [baseRec, baseRec], compactedDigest: sha256(canonicalJson([baseRec, baseRec])), batchCount: 0 } },
  ];
  for (const { label, match, data } of badPayloads) {
    writeJsonl(segmentPath(dirBad, badCompSeg), [
      makeSignedEntry(1, null, kp.privateKey, { anchor: anchorBad, gate: COMPACTION_GATE, data }),
    ]);
    const v = verifyManifestForest(dirBad, { key: null, requireSignatures: true });
    assert.equal(v.valid, false, `must reject ${label}`);
    assert.equal(v.break.reason, 'invalid manifest compaction');
    assert.match(v.message, match, `expected ${match} for ${label}, got: ${v.message}`);
  }
  assert.throws(
    () => readCompactedSegments([{ gate: COMPACTION_GATE, data: { compactedDigest: 'a'.repeat(64), batchCount: -1 } }]),
    (err) => err.code === 'INVALID_COMPACTION_SEGMENT',
  );

  // B11 + B3b: gateCounts prototype collision (toString / constructor) + reason length cap + huge gateCounts line-1 cap
  const rootProto = tmp(t, 'f08-proto-and-cap-');
  initGitRepo(rootProto, 'feature/proto-cap');
  const { dir: dirProto, rootAnchor: anchorProto } = makeForest(rootProto, { auth: 'keyed', publicKey: kp.publicKey, rootKey: kp.privateKey });
  const pSeg1 = `p1-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const pSeg2 = `p2-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  writeJsonl(segmentPath(dirProto, pSeg1), [makeSignedEntry(1, null, kp.privateKey, { anchor: anchorProto, gate: 'toString' })]);
  writeJsonl(segmentPath(dirProto, pSeg2), [makeSignedEntry(1, null, kp.privateKey, { anchor: anchorProto, gate: 'constructor' })]);

  // Oversized reason (> 4096 chars) rejected cleanly
  assert.throws(
    () => compactManifestSegments(dirProto, { dryRun: true, key: kp.privateKey, reason: 'r'.repeat(4097) }),
    (err) => err.code === 'INVALID_COMPACTION_OPTIONS',
  );

  const protoRes = compactManifestSegments(dirProto, { dryRun: false, key: kp.privateKey });
  assert.equal(protoRes.checkpoint.data.gateCounts.toString, 1);
  assert.equal(protoRes.checkpoint.data.gateCounts.constructor, 1);
  assert.equal(verifyManifestForest(dirProto, { key: null, requireSignatures: true }).valid, true);

  // Huge distinct gateCounts (> 65 KiB of unique gate names) stays < MAX_FIRST_LINE_BYTES and passes recoverOpenSegment
  const rootHuge = tmp(t, 'f08-huge-gates-');
  initGitRepo(rootHuge, 'feature/huge-gates');
  const { dir: dirHuge, rootAnchor: anchorHuge } = makeForest(rootHuge, { auth: 'keyed', publicKey: kp.publicKey, rootKey: kp.privateKey });
  const entriesA = [];
  let prevA = null;
  for (let i = 0; i < 1500; i += 1) {
    const e = makeSignedEntry(i + 1, prevA, kp.privateKey, {
      ...(i === 0 ? { anchor: anchorHuge } : {}),
      gate: `unique-very-long-custom-gate-name-${String(i).padStart(5, '0')}-padding-xyz`,
    });
    prevA = JSON.stringify(e);
    entriesA.push(e);
  }
  const hSeg1 = `hg1-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const hSeg2 = `hg2-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  writeJsonl(segmentPath(dirHuge, hSeg1), entriesA);
  writeJsonl(segmentPath(dirHuge, hSeg2), [makeSignedEntry(1, null, kp.privateKey, { anchor: anchorHuge })]);

  const hugeRes = compactManifestSegments(dirHuge, { dryRun: false, key: kp.privateKey });
  assert.equal(hugeRes.applied, true);
  assert.equal(hugeRes.checkpoint.data.gateCountsOmitted, true);
  const firstLine = readFileSync(segmentPath(dirHuge, hugeRes.targetSegment), 'utf8').split('\n')[0];
  assert.ok(Buffer.byteLength(firstLine, 'utf8') < MAX_FIRST_LINE_BYTES);
  assert.equal(recoverOpenSegment(dirHuge, { cwd: rootHuge }), null);
  assert.equal(verifyManifestForest(dirHuge, { key: null, requireSignatures: true }).valid, true);
});

test('F08 Iter 3: keyless gateCounts.__proto__ tampering fails Ed25519 verifyManifestForest', (t) => {
  const kp = generateEd25519KeyPair();
  const root = tmp(t, 'f08-gatecounts-proto-');
  const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', publicKey: kp.publicKey, rootKey: kp.privateKey });
  const s1 = `gp1-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const s2 = `gp2-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  writeJsonl(segmentPath(dir, s1), [makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor, gate: '__proto__' })]);
  writeJsonl(segmentPath(dir, s2), [makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor, gate: 'p4-build' })]);

  const res = compactManifestSegments(dir, { dryRun: false, key: kp.privateKey });
  assert.equal(res.applied, true);
  assert.equal(verifyManifestForest(dir, { key: null, requireSignatures: true }).valid, true);

  const compFile = segmentPath(dir, res.targetSegment);
  const original = readFileSync(compFile, 'utf8');
  assert.match(original, /"__proto__":1/);
  const tampered = original.replace('"__proto__":1', '"__proto__":999');
  assert.notEqual(tampered, original);
  writeFileSync(compFile, tampered);

  const v = verifyManifestForest(dir, { key: null, requireSignatures: true });
  assert.equal(v.valid, false, 'keyless tampering of gateCounts.__proto__ must fail Ed25519 signature verification');
  assert.equal(v.break.segment, res.targetSegment);
  assert.equal(v.break.reason, 'signature invalid');
});

test('F08 Iter 3: direct Ed25519 compaction crash atomicity (after-checkpoint-write & after-prune-one) on uncheckpointed legacy segments', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'direct-ed-crash-hmac';

  // 1. Crash right after writing compaction checkpoint (no prior ed25519-epoch-checkpoint, keepRecent: 0)
  const root1 = tmp(t, 'f08-direct-after-write-');
  const { dir: dir1, rootAnchor: anchor1 } = makeForest(root1, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
  const h1 = `h1-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const h2 = `h2-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  const [h1Line] = writeJsonl(segmentPath(dir1, h1), [makeSignedEntry(1, null, hmacKey, { anchor: anchor1, data: { seg: 1 } })]);
  writeJsonl(segmentPath(dir1, h2), [makeSignedEntry(1, null, hmacKey, { anchor: anchor1, data: { seg: 2 } })]);

  assert.throws(
    () => compactManifestSegments(dir1, {
      dryRun: false,
      key: kp.privateKey,
      keepRecent: 0,
      faultInjector: (step) => { if (step === 'after-checkpoint-write') throw new Error('crash-after-write-direct'); },
    }),
    /crash-after-write-direct/,
  );

  // Unpruned h1 & h2 are attested by the Ed25519 compaction checkpoint -> forest stays valid & signed!
  const vAfterWrite = verifyManifestForest(dir1, { key: null, requireSignatures: true });
  assert.equal(vAfterWrite.valid, true, vAfterWrite.message);
  assert.equal(vAfterWrite.signed, true);

  // Tampering even 1 byte of unpruned h1 MUST fail closed with ed25519 epoch checkpoint segment mismatch!
  const h1Orig = readFileSync(segmentPath(dir1, h1), 'utf8');
  writeFileSync(segmentPath(dir1, h1), `${h1Line}\n\n`);
  const vTampered = verifyManifestForest(dir1, { key: null, requireSignatures: true });
  assert.equal(vTampered.valid, false);
  assert.equal(vTampered.break.segment, h1);
  assert.equal(vTampered.break.reason, 'ed25519 epoch checkpoint segment mismatch');
  writeFileSync(segmentPath(dir1, h1), h1Orig);

  // Forged unattested sibling anchored to root is STILL rejected during the crash window!
  const evilSib = `evil-${generateSegmentUlid(1_700_000_099_000)}.jsonl`;
  writeJsonl(segmentPath(dir1, evilSib), [makeSignedEntry(1, null, 'evil-key', { anchor: anchor1 })]);
  const vEvil = verifyManifestForest(dir1, { key: null, requireSignatures: true });
  assert.equal(vEvil.valid, false);
  assert.equal(vEvil.break.segment, evilSib);
  assert.equal(vEvil.break.reason, 'downgrade after ed25519 entry');
  unlinkSync(segmentPath(dir1, evilSib));

  // Retry converges cleanly to a single valid Ed25519 compaction segment!
  const retry1 = compactManifestSegments(dir1, { dryRun: false, key: kp.privateKey, keepRecent: 0 });
  assert.equal(retry1.applied, true);
  assert.deepEqual(discoverSegments(dir1).valid, [retry1.targetSegment]);
  const vRetry1 = verifyManifestForest(dir1, { key: null, requireSignatures: true });
  assert.equal(vRetry1.valid, true, vRetry1.message);
  assert.equal(vRetry1.signed, true);

  // 2. Crash after pruning 1 legacy segment (after-prune-one) on uncheckpointed [h1, h2]
  const root2 = tmp(t, 'f08-direct-after-prune-');
  const { dir: dir2, rootAnchor: anchor2 } = makeForest(root2, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
  const a1 = `a1-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const a2 = `a2-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  writeJsonl(segmentPath(dir2, a1), [makeSignedEntry(1, null, hmacKey, { anchor: anchor2 })]);
  writeJsonl(segmentPath(dir2, a2), [makeSignedEntry(1, null, hmacKey, { anchor: anchor2 })]);

  assert.throws(
    () => compactManifestSegments(dir2, {
      dryRun: false,
      key: kp.privateKey,
      keepRecent: 0,
      faultInjector: (step) => { if (step === 'after-prune-one') throw new Error('crash-after-prune-direct'); },
    }),
    /crash-after-prune-direct/,
  );
  const vAfterPrune = verifyManifestForest(dir2, { key: null, requireSignatures: true });
  assert.equal(vAfterPrune.valid, true, vAfterPrune.message);
  assert.equal(vAfterPrune.signed, true);

  const retry2 = compactManifestSegments(dir2, { dryRun: false, key: kp.privateKey, keepRecent: 0 });
  assert.equal(retry2.applied, true);
  assert.deepEqual(discoverSegments(dir2).valid, [retry2.targetSegment]);
  assert.equal(verifyManifestForest(dir2, { key: null, requireSignatures: true }).valid, true);
});

test('F08 Iter 3: prune order removes on-disk pinned pre-Ed25519 segments strictly before checkpoint holders across all crash scenarios', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'prune-order-hmac';

  // Scenario 1 (NEW-1): [h1, ed25519-cutover] -> h1 MUST be pruned before ed25519-cutover
  const root1 = tmp(t, 'f08-prune-new1-');
  const { dir: dir1, rootAnchor: anchor1 } = makeForest(root1, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
  const h1 = `h1-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  writeJsonl(segmentPath(dir1, h1), [makeSignedEntry(1, null, hmacKey, { anchor: anchor1 })]);
  const cp1 = writeEd25519EpochCheckpoint(dir1, { key: kp.privateKey, ulid: generateSegmentUlid(1_700_000_050_000) });

  const pruned1 = [];
  assert.throws(
    () => compactManifestSegments(dir1, {
      dryRun: false,
      key: kp.privateKey,
      keepRecent: 0,
      faultInjector: (step, ctx) => {
        if (step === 'after-prune-one') {
          pruned1.push(ctx.segment);
          if (pruned1.length === 1) throw new Error('crash-new1');
        }
      },
    }),
    /crash-new1/,
  );
  assert.deepEqual(pruned1, [h1], 'on-disk pinned h1 must be pruned before ed25519-cutover');
  assert.equal(existsSync(segmentPath(dir1, cp1.segment)), true);
  assert.equal(verifyManifestForest(dir1, { key: null, requireSignatures: true }).valid, true);
  const retry1 = compactManifestSegments(dir1, { dryRun: false, key: kp.privateKey, keepRecent: 0 });
  assert.equal(retry1.applied, true);
  assert.equal(verifyManifestForest(dir1, { key: null, requireSignatures: true }).valid, true);

  // Scenario 2 (NEW-2): [h2, comp1] after partial Ed25519 compaction -> h2 pruned before comp1
  const root2 = tmp(t, 'f08-prune-new2-');
  const { dir: dir2, rootAnchor: anchor2 } = makeForest(root2, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
  const p0 = `p0-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const p1 = `p1-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  const p2 = `p2-${generateSegmentUlid(1_700_000_003_000)}.jsonl`;
  writeJsonl(segmentPath(dir2, p0), [makeSignedEntry(1, null, hmacKey, { anchor: anchor2 })]);
  writeJsonl(segmentPath(dir2, p1), [makeSignedEntry(1, null, hmacKey, { anchor: anchor2 })]);
  writeJsonl(segmentPath(dir2, p2), [makeSignedEntry(1, null, hmacKey, { anchor: anchor2 })]);
  const comp1 = compactManifestSegments(dir2, { dryRun: false, key: kp.privateKey, keepRecent: 1 });
  assert.deepEqual(comp1.retainedSegments, [p2]);

  const pruned2 = [];
  assert.throws(
    () => compactManifestSegments(dir2, {
      dryRun: false,
      key: kp.privateKey,
      keepRecent: 0,
      faultInjector: (step, ctx) => {
        if (step === 'after-prune-one') {
          pruned2.push(ctx.segment);
          if (pruned2.length === 1) throw new Error('crash-new2');
        }
      },
    }),
    /crash-new2/,
  );
  assert.deepEqual(pruned2, [p2], 'retained pre-Ed25519 p2 must be pruned before comp1');
  assert.equal(existsSync(segmentPath(dir2, comp1.targetSegment)), true);
  assert.equal(verifyManifestForest(dir2, { key: null, requireSignatures: true }).valid, true);
  assert.equal(compactManifestSegments(dir2, { dryRun: false, key: kp.privateKey, keepRecent: 0 }).applied, true);
  assert.equal(verifyManifestForest(dir2, { key: null, requireSignatures: true }).valid, true);

  // Scenario 3 (NEW-3): chained legacy [h1, h2->h1, ed25519-cutover] -> exact order [h2, h1, cp]
  const root3 = tmp(t, 'f08-prune-new3-');
  const { dir: dir3, rootAnchor: anchor3 } = makeForest(root3, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
  const c1 = `c1-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const c2 = `c2-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  const [c1Line] = writeJsonl(segmentPath(dir3, c1), [makeSignedEntry(1, null, hmacKey, { anchor: anchor3 })]);
  writeJsonl(segmentPath(dir3, c2), [makeSignedEntry(1, null, hmacKey, { anchor: { segment: c1, seq: 1, lineHash: sha256(c1Line) } })]);
  const cp3 = writeEd25519EpochCheckpoint(dir3, { key: kp.privateKey, ulid: generateSegmentUlid(1_700_000_050_000) });

  const pruned3 = [];
  assert.throws(
    () => compactManifestSegments(dir3, {
      dryRun: false,
      key: kp.privateKey,
      keepRecent: 0,
      faultInjector: (step, ctx) => {
        if (step === 'after-prune-one') {
          pruned3.push(ctx.segment);
          const vMid = verifyManifestForest(dir3, { key: null, requireSignatures: true });
          assert.equal(vMid.valid, true, `mid-prune verification failed after unlinking ${ctx.segment}: ${vMid.message}`);
          if (pruned3.length === 2) throw new Error('crash-new3-step2');
        }
      },
    }),
    /crash-new3-step2/,
  );
  assert.deepEqual(pruned3, [c2, c1], 'chained legacy segments must prune child c2 then parent c1 before checkpoint cp3');
  assert.equal(existsSync(segmentPath(dir3, cp3.segment)), true);
  assert.equal(verifyManifestForest(dir3, { key: null, requireSignatures: true }).valid, true);
  assert.equal(compactManifestSegments(dir3, { dryRun: false, key: kp.privateKey, keepRecent: 0 }).applied, true);
  assert.equal(verifyManifestForest(dir3, { key: null, requireSignatures: true }).valid, true);

  // Scenario 4 (NEW-4b): mixed present + absent pinned [h1, cp (pins h1 & absent h2), compA (proves h2 & pins h1)] -> exact order [h1, cp, compA]
  const root4 = tmp(t, 'f08-prune-new4b-');
  const { dir: dir4, rootAnchor: anchor4 } = makeForest(root4, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
  const m1 = `m1-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const m2 = `m2-${generateSegmentUlid(1_700_000_002_000)}.jsonl`;
  writeJsonl(segmentPath(dir4, m1), [makeSignedEntry(1, null, hmacKey, { anchor: anchor4 })]);
  writeJsonl(segmentPath(dir4, m2), [makeSignedEntry(1, null, hmacKey, { anchor: anchor4 })]);
  const cp4 = writeEd25519EpochCheckpoint(dir4, { key: kp.privateKey, ulid: generateSegmentUlid(1_700_000_050_000) });
  const comp4 = compactManifestSegments(dir4, { dryRun: false, key: kp.privateKey, segments: [m2], ulid: generateSegmentUlid(1_700_000_060_000) });
  assert.equal(comp4.applied, true);

  const pruned4 = [];
  assert.throws(
    () => compactManifestSegments(dir4, {
      dryRun: false,
      key: kp.privateKey,
      keepRecent: 0,
      faultInjector: (step, ctx) => {
        if (step === 'after-prune-one') {
          pruned4.push(ctx.segment);
          const vMid = verifyManifestForest(dir4, { key: null, requireSignatures: true });
          assert.equal(vMid.valid, true, `mid-prune verification failed after unlinking ${ctx.segment}: ${vMid.message}`);
          if (pruned4.length === 2) throw new Error('crash-new4b-step2');
        }
      },
    }),
    /crash-new4b-step2/,
  );
  assert.deepEqual(pruned4, [m1, cp4.segment], 'mixed present/absent retirement must prune m1, then cp4, before comp4');
  assert.equal(existsSync(segmentPath(dir4, comp4.targetSegment)), true);
  assert.equal(verifyManifestForest(dir4, { key: null, requireSignatures: true }).valid, true);
  assert.equal(compactManifestSegments(dir4, { dryRun: false, key: kp.privateKey, keepRecent: 0 }).applied, true);
  assert.equal(verifyManifestForest(dir4, { key: null, requireSignatures: true }).valid, true);
});

test('F08 Iter 3: readCompactedSegments & verifyManifestForest reject rogue batches, null batch counts, and compacted/retained overlap', (t) => {
  const kp = generateEd25519KeyPair();
  const root = tmp(t, 'f08-strict-batch-');
  const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', publicKey: kp.publicKey, rootKey: kp.privateKey });

  const segA = `sa-${generateSegmentUlid(1_700_000_001_000)}.jsonl`;
  const recA = { segment: segA, entries: 1, bytes: 10, sha256: 'a'.repeat(64), firstSeq: 1, lastSeq: 1, firstLineHash: 'b'.repeat(64), lastLineHash: 'b'.repeat(64), anchor: rootAnchor };
  const digestA = sha256(canonicalJson([recA]));

  // 1. readCompactedSegments rejects rogue manifest-compaction-batch when batchCount === 0
  assert.throws(
    () => readCompactedSegments([
      { gate: COMPACTION_GATE, data: { compactedSegments: [recA], compactedDigest: digestA, batchCount: 0 } },
      { gate: COMPACTION_BATCH_GATE, data: { compactionDigest: digestA, batchIndex: 0, batchCount: 1, segments: [recA] } },
    ]),
    (err) => err.code === 'INVALID_COMPACTION_SEGMENT' && /unexpected manifest-compaction-batch/.test(err.message),
  );

  // 2. readCompactedSegments rejects batchCount: null and mismatched compactionDigest/batchCount on batches
  assert.throws(
    () => readCompactedSegments([
      { gate: COMPACTION_GATE, data: { compactedSegments: [recA], compactedDigest: digestA, batchCount: null } },
    ]),
    (err) => err.code === 'INVALID_COMPACTION_SEGMENT' && /invalid batchCount/.test(err.message),
  );
  assert.throws(
    () => readCompactedSegments([
      { gate: COMPACTION_GATE, data: { compactedDigest: digestA, batchCount: 1 } },
      { gate: COMPACTION_BATCH_GATE, data: { compactionDigest: digestA, batchIndex: 0, batchCount: 1, segments: [recA] } },
      { gate: COMPACTION_BATCH_GATE, data: { compactionDigest: '0'.repeat(64), batchIndex: 0, batchCount: 1, segments: [recA] } },
    ]),
    (err) => err.code === 'INVALID_COMPACTION_SEGMENT' && /compactionDigest mismatch/.test(err.message),
  );
  assert.throws(
    () => readCompactedSegments([
      { gate: COMPACTION_GATE, data: { compactedDigest: digestA, batchCount: 1 } },
      { gate: COMPACTION_BATCH_GATE, data: { compactionDigest: digestA, batchIndex: 0, batchCount: 2, segments: [recA] } },
    ]),
    (err) => err.code === 'INVALID_COMPACTION_SEGMENT' && /batchCount mismatch/.test(err.message),
  );

  // 3. verifyManifestForest rejects batchCount: null, retainedBatchCount: null, preservedRevocations: null, and compacted/retained overlap
  const compSeg = `compaction-${generateSegmentUlid(1_700_000_020_000)}.jsonl`;
  const rootSha = sha256(readFileSync(join(dir, 'manifest.jsonl')));
  const retRecA = { segment: segA, entries: 1, bytes: 10, sha256: 'a'.repeat(64) };
  const strictCases = [
    {
      label: 'batchCount: null',
      match: /invalid batchCount/,
      data: { rootLines: 1, rootSha256: rootSha, compactedSegments: [recA], compactedDigest: digestA, batchCount: null },
    },
    {
      label: 'retainedBatchCount: null',
      match: /invalid retainedBatchCount/,
      data: { rootLines: 1, rootSha256: rootSha, compactedSegments: [recA], compactedDigest: digestA, batchCount: 0, retainedBatchCount: null },
    },
    {
      label: 'preservedRevocations: null',
      match: /invalid preservedRevocations/,
      data: { rootLines: 1, rootSha256: rootSha, compactedSegments: [recA], compactedDigest: digestA, batchCount: 0, preservedRevocations: null },
    },
    {
      label: 'overlapping compactedSegments & retainedSegmentDigests',
      match: /appears in both compactedSegments and retainedSegmentDigests/,
      data: {
        rootLines: 1,
        rootSha256: rootSha,
        compactedSegments: [recA],
        compactedDigest: digestA,
        batchCount: 0,
        retainedSegmentDigests: [retRecA],
        retainedDigest: sha256(canonicalJson([retRecA])),
        retainedSegmentCount: 1,
        retainedBatchCount: 0,
      },
    },
  ];
  for (const { label, match, data } of strictCases) {
    writeJsonl(segmentPath(dir, compSeg), [
      makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor, gate: COMPACTION_GATE, data }),
    ]);
    const v = verifyManifestForest(dir, { key: null, requireSignatures: true });
    assert.equal(v.valid, false, `must reject ${label}`);
    assert.equal(v.break.reason, 'invalid manifest compaction');
    assert.match(v.message, match, `expected ${match} for ${label}, got: ${v.message}`);
  }
});

test('F08 Iter 4: Repros A-D — retainedSegmentDigests truncation, tampering & deletion fail closed while post-compaction appends pass', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'iter4-retained-hmac';

  // Repro A: Retained mixed segment (1 HMAC pass + 1 Ed25519 needs-attention)
  {
    const root = tmp(t, 'f08-iter4-repro-a-');
    const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
    const h1 = `h1-${generateSegmentUlid(1_700_000_200_000)}.jsonl`;
    const h2 = `h2-${generateSegmentUlid(1_700_000_201_000)}.jsonl`;
    const m1 = `m1-${generateSegmentUlid(1_700_000_202_000)}.jsonl`;
    writeJsonl(segmentPath(dir, h1), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor, gate: 'build' })]);
    writeJsonl(segmentPath(dir, h2), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor, gate: 'test' })]);
    const l1 = makeSignedEntry(1, null, hmacKey, {
      anchor: rootAnchor,
      gate: 'cross-model-review',
      data: { verdict: 'pass', provider: 'openai', revision: 'rev1' },
    });
    const [l1Line] = writeJsonl(segmentPath(dir, m1), [l1]);

    const cp = writeEd25519EpochCheckpoint(dir, { key: kp.privateKey, now: () => 1_700_000_202_500 });
    const l2 = makeSignedEntry(2, l1Line, kp.privateKey, {
      gate: 'cross-model-review',
      data: { verdict: 'needs-attention', provider: 'openai', revision: 'rev1' },
    });
    const [, l2Line] = writeJsonl(segmentPath(dir, m1), [l1, l2]);

    const comp1 = compactManifestSegments(dir, {
      key: kp.privateKey,
      dryRun: false,
      segments: [h1, h2, cp.segment],
      now: () => 1_700_000_203_000,
    });
    assert.equal(comp1.applied, true);
    assert.equal(verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true }).valid, true);

    // Attack 1 (Repro A): truncate Ed25519 revocation line 2 -> FAIL CLOSED
    writeFileSync(segmentPath(dir, m1), `${l1Line}\n`);
    const vTrunc = verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true });
    assert.equal(vTrunc.valid, false, 'Repro A: truncating retained mixed segment Ed25519 tail must fail');
    assert.equal(vTrunc.break.segment, m1);
    assert.equal(vTrunc.break.reason, 'compaction retained segment mismatch');

    // Attack 2: replace line 2 with a different valid Ed25519 entry (same line count) -> FAIL CLOSED
    const l2Alt = makeSignedEntry(2, l1Line, kp.privateKey, {
      gate: 'cross-model-review',
      data: { verdict: 'pass', provider: 'openai', revision: 'rev1' },
    });
    writeJsonl(segmentPath(dir, m1), [l1, l2Alt]);
    const vSwap = verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true });
    assert.equal(vSwap.valid, false, 'replacing line 2 of retained mixed segment must fail digest check');
    assert.equal(vSwap.break.segment, m1);
    assert.equal(vSwap.break.reason, 'compaction retained segment mismatch');

    // Positive append-safe check: restore [l1, l2] + append valid Ed25519 l3 -> PASSES!
    const l3 = makeSignedEntry(3, l2Line, kp.privateKey, { gate: 'p4-build', data: { ok: true } });
    writeJsonl(segmentPath(dir, m1), [l1, l2, l3]);
    const vAppended = verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true });
    assert.equal(vAppended.valid, true, `append-safe mixed segment must verify: ${vAppended.message}`);
    assert.equal(vAppended.signed, true);

    // Rolling compaction of appended m1 into comp2 (while comp1 stays retained) -> PASSES!
    const comp2 = compactManifestSegments(dir, {
      key: kp.privateKey,
      dryRun: false,
      segments: [m1],
      now: () => 1_700_000_204_000,
    });
    assert.equal(comp2.applied, true);
    const vRolled = verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true });
    assert.equal(vRolled.valid, true, vRolled.message);
    assert.equal(vRolled.signed, true);
  }

  // Repro B: Retained pure-Ed25519 segment truncation, tamper & append-safe check
  {
    const root = tmp(t, 'f08-iter4-repro-b-');
    const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
    const h1 = `h1-${generateSegmentUlid(1_700_000_210_000)}.jsonl`;
    const h2 = `h2-${generateSegmentUlid(1_700_000_211_000)}.jsonl`;
    writeJsonl(segmentPath(dir, h1), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor, gate: 'build' })]);
    writeJsonl(segmentPath(dir, h2), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor, gate: 'test' })]);
    writeEd25519EpochCheckpoint(dir, { key: kp.privateKey, now: () => 1_700_000_212_000 });

    const ed1 = `ed1-${generateSegmentUlid(1_700_000_212_500)}.jsonl`;
    const l1 = makeSignedEntry(1, null, kp.privateKey, {
      anchor: rootAnchor,
      gate: 'cross-model-review',
      data: { verdict: 'pass', provider: 'openai', revision: 'rev1' },
    });
    const l1Line = JSON.stringify(l1);
    const l2 = makeSignedEntry(2, l1Line, kp.privateKey, {
      gate: 'cross-model-review',
      data: { verdict: 'needs-attention', provider: 'openai', revision: 'rev1' },
    });
    const [, l2Line] = writeJsonl(segmentPath(dir, ed1), [l1, l2]);

    const comp = compactManifestSegments(dir, { key: kp.privateKey, dryRun: false, keepRecent: 1, now: () => 1_700_000_213_000 });
    assert.equal(comp.applied, true);
    assert.deepEqual(comp.retainedSegments, [ed1]);

    // Attack (Repro B): truncate pure-Ed25519 retained segment -> FAIL CLOSED
    writeFileSync(segmentPath(dir, ed1), `${l1Line}\n`);
    const vTrunc = verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true });
    assert.equal(vTrunc.valid, false, 'Repro B: truncating retained pure-Ed25519 segment must fail');
    assert.equal(vTrunc.break.segment, ed1);
    assert.equal(vTrunc.break.reason, 'compaction retained segment mismatch');

    // Attack: 1-byte trailing newline tamper -> FAIL CLOSED
    writeFileSync(segmentPath(dir, ed1), `${l1Line}\n${l2Line}\n\n`);
    const vWs = verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true });
    assert.equal(vWs.valid, false, 'whitespace tamper on retained pure-Ed25519 segment must fail');
    assert.equal(vWs.break.reason, 'compaction retained segment mismatch');

    // Positive append-safe check: restore + append valid Ed25519 line 3 -> PASSES!
    const l3 = makeSignedEntry(3, l2Line, kp.privateKey, { gate: 'p4-build', data: { ok: true } });
    writeJsonl(segmentPath(dir, ed1), [l1, l2, l3]);
    const vAppended = verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true });
    assert.equal(vAppended.valid, true, `append-safe pure-Ed25519 segment must verify: ${vAppended.message}`);
    assert.equal(vAppended.signed, true);
  }

  // Repro C: Retained pure-Ed25519 segment wholesale deletion -> FAIL CLOSED
  {
    const root = tmp(t, 'f08-iter4-repro-c-');
    const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', publicKey: kp.publicKey, rootKey: hmacKey });
    const h1 = `h1-${generateSegmentUlid(1_700_000_220_000)}.jsonl`;
    const h2 = `h2-${generateSegmentUlid(1_700_000_221_000)}.jsonl`;
    writeJsonl(segmentPath(dir, h1), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor, gate: 'build' })]);
    writeJsonl(segmentPath(dir, h2), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor, gate: 'test' })]);
    writeEd25519EpochCheckpoint(dir, { key: kp.privateKey, now: () => 1_700_000_222_000 });

    const ed1 = `ed1-${generateSegmentUlid(1_700_000_222_500)}.jsonl`;
    writeJsonl(segmentPath(dir, ed1), [
      makeSignedEntry(1, null, kp.privateKey, {
        anchor: rootAnchor,
        gate: 'cross-model-review',
        data: { verdict: 'needs-attention', provider: 'openai', revision: 'rev1' },
      }),
    ]);
    const comp = compactManifestSegments(dir, { key: kp.privateKey, dryRun: false, keepRecent: 1, now: () => 1_700_000_223_000 });
    assert.equal(comp.applied, true);

    unlinkSync(segmentPath(dir, ed1));
    const vDel = verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true });
    assert.equal(vDel.valid, false, 'Repro C: deleting retained pure-Ed25519 segment must fail');
    assert.equal(vDel.break.segment, ed1);
    assert.equal(vDel.break.reason, 'compaction missing retained segment');
  }

  // Repro D: Retained HMAC-v2 segment truncation, deletion, append-safety, rolling compaction & Ed25519 cutover
  {
    const root = tmp(t, 'f08-iter4-repro-d-');
    const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', publicKey: null, rootKey: hmacKey });
    const h1 = `h1-${generateSegmentUlid(1_700_000_230_000)}.jsonl`;
    const h2 = `h2-${generateSegmentUlid(1_700_000_231_000)}.jsonl`;
    const s1 = `s1-${generateSegmentUlid(1_700_000_232_000)}.jsonl`;
    writeJsonl(segmentPath(dir, h1), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor, gate: 'build' })]);
    writeJsonl(segmentPath(dir, h2), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor, gate: 'test' })]);
    const l1 = makeSignedEntry(1, null, hmacKey, {
      anchor: rootAnchor,
      gate: 'cross-model-review',
      data: { verdict: 'pass', provider: 'openai', revision: 'rev1' },
    });
    const l1Line = JSON.stringify(l1);
    const l2 = makeSignedEntry(2, l1Line, hmacKey, {
      gate: 'cross-model-review',
      data: { verdict: 'needs-attention', provider: 'openai', revision: 'rev1' },
    });
    const [, l2Line] = writeJsonl(segmentPath(dir, s1), [l1, l2]);

    const comp1 = compactManifestSegments(dir, { key: hmacKey, dryRun: false, keepRecent: 1, now: () => 1_700_000_233_000 });
    assert.equal(comp1.applied, true);

    // Attack 1 (Repro D): truncate retained HMAC segment -> FAIL CLOSED
    writeFileSync(segmentPath(dir, s1), `${l1Line}\n`);
    const vTrunc = verifyManifestForest(dir, { key: hmacKey, publicKey: null, requireSignatures: true });
    assert.equal(vTrunc.valid, false, 'Repro D: truncating retained HMAC segment must fail');
    assert.equal(vTrunc.break.segment, s1);
    assert.equal(vTrunc.break.reason, 'compaction retained segment mismatch');

    // Attack 2: wholesale deletion of retained HMAC segment -> FAIL CLOSED
    unlinkSync(segmentPath(dir, s1));
    const vDel = verifyManifestForest(dir, { key: hmacKey, publicKey: null, requireSignatures: true });
    assert.equal(vDel.valid, false, 'deleting retained HMAC segment must fail');
    assert.equal(vDel.break.segment, s1);
    assert.equal(vDel.break.reason, 'compaction missing retained segment');

    // Positive append-safe check: restore + append HMAC line 3 -> PASSES!
    const l3 = makeSignedEntry(3, l2Line, hmacKey, { gate: 'p4-build', data: { ok: true } });
    writeJsonl(segmentPath(dir, s1), [l1, l2, l3]);
    const vAppended = verifyManifestForest(dir, { key: hmacKey, publicKey: null, requireSignatures: true });
    assert.equal(vAppended.valid, true, `append-safe HMAC segment must verify: ${vAppended.message}`);
    assert.equal(vAppended.signed, true);

    // Rolling HMAC compaction of appended s1 while comp1 stays retained -> PASSES!
    const comp2 = compactManifestSegments(dir, { key: hmacKey, dryRun: false, segments: [s1], now: () => 1_700_000_234_000 });
    assert.equal(comp2.applied, true);
    const vRolled = verifyManifestForest(dir, { key: hmacKey, publicKey: null, requireSignatures: true });
    assert.equal(vRolled.valid, true, vRolled.message);
    assert.equal(vRolled.signed, true);

    // Subsequent Ed25519 epoch cutover over historical rolling-HMAC-compacted forest -> PASSES!
    writeFileSync(join(dir, ADMIN_PUB_FILENAME), kp.publicKey);
    const cp = writeEd25519EpochCheckpoint(dir, { key: kp.privateKey, now: () => 1_700_000_235_000 });
    assert.equal(cp.verified.valid, true);
    const vPostCutover = verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true });
    assert.equal(vPostCutover.valid, true, vPostCutover.message);
    assert.equal(vPostCutover.signed, true);
  }

  // Keyless mode retained truncation, deletion & append-safety + HMAC crash-window compacted tamper defense
  {
    const rootK = tmp(t, 'f08-iter4-keyless-');
    const { dir: dirK, rootAnchor: anchorK } = makeForest(rootK, { auth: 'keyless', publicKey: null, rootKey: null });
    const k1 = `k1-${generateSegmentUlid(1_700_000_240_000)}.jsonl`;
    const k2 = `k2-${generateSegmentUlid(1_700_000_241_000)}.jsonl`;
    const k3 = `k3-${generateSegmentUlid(1_700_000_242_000)}.jsonl`;
    writeJsonl(segmentPath(dirK, k1), [makeSignedEntry(1, null, null, { anchor: anchorK })]);
    writeJsonl(segmentPath(dirK, k2), [makeSignedEntry(1, null, null, { anchor: anchorK })]);
    const kl1 = makeSignedEntry(1, null, null, { anchor: anchorK });
    const kl1Line = JSON.stringify(kl1);
    const kl2 = makeSignedEntry(2, kl1Line, null, { gate: 'p5-prosecute' });
    const [, kl2Line] = writeJsonl(segmentPath(dirK, k3), [kl1, kl2]);

    const compK = compactManifestSegments(dirK, { key: null, dryRun: false, keepRecent: 1, now: () => 1_700_000_243_000 });
    assert.equal(compK.applied, true);

    writeFileSync(segmentPath(dirK, k3), `${kl1Line}\n`);
    const vKTrunc = verifyManifestForest(dirK, { key: null, publicKey: null, requireSignatures: false });
    assert.equal(vKTrunc.valid, false);
    assert.equal(vKTrunc.break.reason, 'compaction retained segment mismatch');

    unlinkSync(segmentPath(dirK, k3));
    const vKDel = verifyManifestForest(dirK, { key: null, publicKey: null, requireSignatures: false });
    assert.equal(vKDel.valid, false);
    assert.equal(vKDel.break.reason, 'compaction missing retained segment');

    const kl3 = makeSignedEntry(3, kl2Line, null, { gate: 'p6-accept' });
    writeJsonl(segmentPath(dirK, k3), [kl1, kl2, kl3]);
    assert.equal(verifyManifestForest(dirK, { key: null, publicKey: null, requireSignatures: false }).valid, true);

    // Crash-window tamper on still-on-disk compacted segment in HMAC mode -> FAIL CLOSED
    const rootCrash = tmp(t, 'f08-iter4-hmac-crash-');
    const { dir: dirCrash, rootAnchor: anchorCrash } = makeForest(rootCrash, { auth: 'keyed', publicKey: null, rootKey: hmacKey });
    const c1 = `c1-${generateSegmentUlid(1_700_000_250_000)}.jsonl`;
    const c2 = `c2-${generateSegmentUlid(1_700_000_251_000)}.jsonl`;
    const cl1 = makeSignedEntry(1, null, hmacKey, { anchor: anchorCrash });
    const cl1Line = JSON.stringify(cl1);
    const cl2 = makeSignedEntry(2, cl1Line, hmacKey, { gate: 'cross-model-review', data: { verdict: 'needs-attention', provider: 'openai', revision: 'r1' } });
    writeJsonl(segmentPath(dirCrash, c1), [cl1, cl2]);
    writeJsonl(segmentPath(dirCrash, c2), [makeSignedEntry(1, null, hmacKey, { anchor: anchorCrash })]);

    assert.throws(
      () => compactManifestSegments(dirCrash, {
        key: hmacKey,
        dryRun: false,
        keepRecent: 0,
        faultInjector: (step) => { if (step === 'after-checkpoint-write') throw new Error('crash-hmac-write'); },
      }),
      /crash-hmac-write/,
    );
    assert.equal(verifyManifestForest(dirCrash, { key: hmacKey, publicKey: null, requireSignatures: true }).valid, true);
    writeFileSync(segmentPath(dirCrash, c1), `${cl1Line}\n`);
    const vCrashTamper = verifyManifestForest(dirCrash, { key: hmacKey, publicKey: null, requireSignatures: true });
    assert.equal(vCrashTamper.valid, false, 'truncating unpruned HMAC compacted segment in crash window must fail');
    assert.equal(vCrashTamper.break.segment, c1);
    assert.equal(vCrashTamper.break.reason, 'compaction segment mismatch');
  }
});

test('F08 Iter 4: rolling compaction & crash-safe prune order protect provers of retained pure-Ed25519, HMAC, and batched segments', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'iter4-rolling-hmac';

  // 1. Pure-Ed25519 rolling compaction: comp1 retains ed1 -> comp2 compacts ed1
  {
    const root = tmp(t, 'f08-iter4-roll-ed-');
    const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', publicKey: kp.publicKey, rootKey: kp.privateKey });
    const s1 = `s1-${generateSegmentUlid(1_700_000_300_000)}.jsonl`;
    const s2 = `s2-${generateSegmentUlid(1_700_000_301_000)}.jsonl`;
    const ed1 = `ed1-${generateSegmentUlid(1_700_000_302_000)}.jsonl`;
    writeJsonl(segmentPath(dir, s1), [makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor })]);
    writeJsonl(segmentPath(dir, s2), [makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor })]);
    writeJsonl(segmentPath(dir, ed1), [makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor, gate: 'p5-prosecute' })]);

    // Give comp1 a NEWER ULID than comp2 so we can test auto keepRecent: 1 protecting comp2 too
    const comp1 = compactManifestSegments(dir, {
      dryRun: false,
      key: kp.privateKey,
      segments: [s1, s2],
      ulid: generateSegmentUlid(1_700_000_500_000),
    });
    assert.deepEqual(comp1.retainedSegments, [ed1]);
    const comp2 = compactManifestSegments(dir, {
      dryRun: false,
      key: kp.privateKey,
      segments: [ed1],
      ulid: generateSegmentUlid(1_700_000_400_000),
    });
    assert.equal(comp2.applied, true);
    assert.equal(verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true }).valid, true);

    // Explicit compaction of comp2 while comp1 stays retained -> CHECKPOINT_DEPENDENCY, disk untouched
    const ed2 = `ed2-${generateSegmentUlid(1_700_000_350_000)}.jsonl`;
    writeJsonl(segmentPath(dir, ed2), [makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor })]);
    const before = discoverSegments(dir).valid;
    assert.throws(
      () => compactManifestSegments(dir, { dryRun: false, key: kp.privateKey, segments: [comp2.targetSegment, ed2] }),
      (err) => err.code === 'CHECKPOINT_DEPENDENCY',
    );
    assert.deepEqual(discoverSegments(dir).valid, before);
    assert.equal(verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true }).valid, true);

    // Auto keepRecent: 1 retains comp1 (newest ULID) -> MUST auto-protect comp2 via checkpoint-dependency!
    const autoPlan = planManifestCompaction(dir, { key: kp.privateKey, keepRecent: 1 });
    assert.ok(autoPlan.skippedSegments.some((s) => s.segment === comp1.targetSegment && s.reason === 'keep-recent'));
    assert.ok(autoPlan.skippedSegments.some((s) => s.segment === comp2.targetSegment && s.reason === 'checkpoint-dependency'));
    assert.equal(autoPlan.applied, false);

    // Full compaction of [comp1, comp2, ed2] with mid-prune crash -> comp1 pruned strictly BEFORE comp2!
    const prunedOrder = [];
    assert.throws(
      () => compactManifestSegments(dir, {
        dryRun: false,
        key: kp.privateKey,
        keepRecent: 0,
        faultInjector: (step, ctx) => {
          if (step === 'after-prune-one') {
            prunedOrder.push(ctx.segment);
            const vMid = verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true });
            assert.equal(vMid.valid, true, `mid-prune verification failed after unlinking ${ctx.segment}: ${vMid.message}`);
            if (prunedOrder.includes(comp1.targetSegment)) throw new Error('crash-after-comp1');
          }
        },
      }),
      /crash-after-comp1/,
    );
    assert.ok(prunedOrder.includes(comp1.targetSegment));
    assert.equal(prunedOrder.includes(comp2.targetSegment), false, 'comp2 must NOT be pruned before comp1');
    assert.equal(existsSync(segmentPath(dir, comp2.targetSegment)), true);
    const retry = compactManifestSegments(dir, { dryRun: false, key: kp.privateKey, keepRecent: 0 });
    assert.equal(retry.applied, true);
    assert.equal(verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true }).valid, true);
  }

  // 2. HMAC rolling compaction: explicit refusal + crash-safe prune ordering
  {
    const root = tmp(t, 'f08-iter4-roll-hmac-');
    const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', publicKey: null, rootKey: hmacKey });
    const h1 = `h1-${generateSegmentUlid(1_700_000_310_000)}.jsonl`;
    const h2 = `h2-${generateSegmentUlid(1_700_000_311_000)}.jsonl`;
    const h3 = `h3-${generateSegmentUlid(1_700_000_312_000)}.jsonl`;
    writeJsonl(segmentPath(dir, h1), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor })]);
    writeJsonl(segmentPath(dir, h2), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor })]);
    writeJsonl(segmentPath(dir, h3), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor })]);

    const comp1 = compactManifestSegments(dir, { dryRun: false, key: hmacKey, keepRecent: 1 });
    const comp2 = compactManifestSegments(dir, { dryRun: false, key: hmacKey, segments: [h3] });
    const h4 = `h4-${generateSegmentUlid(1_700_000_320_000)}.jsonl`;
    writeJsonl(segmentPath(dir, h4), [makeSignedEntry(1, null, hmacKey, { anchor: rootAnchor })]);

    assert.throws(
      () => compactManifestSegments(dir, { dryRun: false, key: hmacKey, segments: [comp2.targetSegment, h4] }),
      (err) => err.code === 'CHECKPOINT_DEPENDENCY',
    );
    assert.equal(verifyManifestForest(dir, { key: hmacKey, publicKey: null, requireSignatures: true }).valid, true);

    const prunedHmac = [];
    assert.throws(
      () => compactManifestSegments(dir, {
        dryRun: false,
        key: hmacKey,
        keepRecent: 0,
        faultInjector: (step, ctx) => {
          if (step === 'after-prune-one') {
            prunedHmac.push(ctx.segment);
            const vMid = verifyManifestForest(dir, { key: hmacKey, publicKey: null, requireSignatures: true });
            assert.equal(vMid.valid, true, `HMAC mid-prune failed after ${ctx.segment}: ${vMid.message}`);
            if (prunedHmac.includes(comp1.targetSegment)) throw new Error('crash-hmac-comp1');
          }
        },
      }),
      /crash-hmac-comp1/,
    );
    assert.equal(prunedHmac.includes(comp2.targetSegment), false, 'HMAC comp2 must NOT be pruned before comp1');
    assert.equal(compactManifestSegments(dir, { dryRun: false, key: hmacKey, keepRecent: 0 }).applied, true);
    assert.equal(verifyManifestForest(dir, { key: hmacKey, publicKey: null, requireSignatures: true }).valid, true);
  }

  // 3. Batched retainedSegmentDigests (>50 pure-Ed25519 retained segments): truncation & deletion fail closed
  {
    const root = tmp(t, 'f08-iter4-batch-ret-');
    const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', publicKey: kp.publicKey, rootKey: kp.privateKey });
    const segs = [];
    for (let i = 0; i < 58; i += 1) {
      const seg = `be-${String(i).padStart(3, '0')}-${generateSegmentUlid(1_700_000_000_000 + i * 100)}.jsonl`;
      const e1 = makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor, data: { i } });
      const e1Line = JSON.stringify(e1);
      const e2 = makeSignedEntry(2, e1Line, kp.privateKey, { gate: 'cross-model-review', data: { verdict: 'needs-attention', provider: 'openai', revision: `r${i}` } });
      writeJsonl(segmentPath(dir, seg), [e1, e2]);
      segs.push({ seg, e1Line, full: readFileSync(segmentPath(dir, seg), 'utf8') });
    }
    const res = compactManifestSegments(dir, { dryRun: false, key: kp.privateKey, keepRecent: 55 });
    assert.equal(res.applied, true);
    assert.equal(res.checkpoint.data.retainedBatchCount, 2);

    const target = segs[57];
    writeFileSync(segmentPath(dir, target.seg), `${target.e1Line}\n`);
    const vTrunc = verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true });
    assert.equal(vTrunc.valid, false, 'truncating batched retained pure-Ed25519 segment must fail');
    assert.equal(vTrunc.break.segment, target.seg);
    assert.equal(vTrunc.break.reason, 'compaction retained segment mismatch');

    unlinkSync(segmentPath(dir, target.seg));
    const vDel = verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true });
    assert.equal(vDel.valid, false, 'deleting batched retained pure-Ed25519 segment must fail');
    assert.equal(vDel.break.segment, target.seg);
    assert.equal(vDel.break.reason, 'compaction missing retained segment');

    writeFileSync(segmentPath(dir, target.seg), target.full);
    assert.equal(verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true }).valid, true);
  }
});

test('F08 exact on-disk compacted matching and cross-mode conflicting compaction rejection', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'exact-compacted-hmac-key';

  // 1. Post-crash append to still-on-disk compacted segment fails closed across Ed25519, HMAC, and keyless modes
  for (const mode of ['ed25519', 'hmac', 'keyless']) {
    const root = tmp(t, `f08-exact-comp-${mode}-`);
    const key = mode === 'ed25519' ? kp.privateKey : (mode === 'hmac' ? hmacKey : null);
    const pub = mode === 'ed25519' ? kp.publicKey : null;
    const auth = mode === 'keyless' ? 'keyless' : 'keyed';
    const { dir, rootAnchor } = makeForest(root, { auth, publicKey: pub, rootKey: key });
    const vOpts = mode === 'ed25519'
      ? { key: null, publicKey: pub, requireSignatures: true }
      : (mode === 'hmac' ? { key, publicKey: null, requireSignatures: true } : { key: null, publicKey: null, requireSignatures: false });

    const s1 = `s1-${generateSegmentUlid(1_700_000_600_000)}.jsonl`;
    const s2 = `s2-${generateSegmentUlid(1_700_000_601_000)}.jsonl`;
    const s3 = `s3-${generateSegmentUlid(1_700_000_602_000)}.jsonl`;
    const [s1Line1] = writeJsonl(segmentPath(dir, s1), [makeSignedEntry(1, null, key, { anchor: rootAnchor })]);
    writeJsonl(segmentPath(dir, s2), [makeSignedEntry(1, null, key, { anchor: rootAnchor })]);
    writeJsonl(segmentPath(dir, s3), [makeSignedEntry(1, null, key, { anchor: rootAnchor })]);

    assert.throws(
      () => compactManifestSegments(dir, {
        key,
        dryRun: false,
        keepRecent: 1,
        ulid: generateSegmentUlid(1_700_000_603_000),
        faultInjector: (phase) => { if (phase === 'after-checkpoint-write') throw new Error('crash-exact-write'); },
      }),
      /crash-exact-write/,
    );
    // Clean crash window (no append) verifies cleanly
    assert.equal(verifyManifestForest(dir, vOpts).valid, true);

    // Appending a second entry (e.g. needs-attention revocation) to unpruned compacted s1 must fail closed
    const s1Line2 = makeSignedEntry(2, s1Line1, key, {
      gate: 'cross-model-review',
      data: { verdict: 'needs-attention', provider: 'openai', revision: 'rev-post-crash' },
    });
    appendFileSync(segmentPath(dir, s1), `${JSON.stringify(s1Line2)}\n`);

    const vDiverged = verifyManifestForest(dir, vOpts);
    assert.equal(vDiverged.valid, false, `${mode}: post-crash append to compacted segment must fail verification`);
    assert.equal(vDiverged.break.segment, s1);
    assert.equal(vDiverged.break.reason, 'compaction segment mismatch');

    // Retry compaction must refuse with INVALID_MANIFEST before unlinking s1
    assert.throws(
      () => compactManifestSegments(dir, { key, dryRun: false, keepRecent: 1, ulid: generateSegmentUlid(1_700_000_604_000) }),
      (err) => err.code === 'INVALID_MANIFEST',
    );
    assert.equal(existsSync(segmentPath(dir, s1)), true, `${mode}: s1 must remain on disk when retry refuses`);
  }

  // 2. Cross-mode conflicting compactedRecords for the same segment fail closed in Ed25519, HMAC, and keyless modes
  for (const mode of ['ed25519', 'hmac', 'keyless']) {
    const root = tmp(t, `f08-conflict-comp-${mode}-`);
    const key = mode === 'ed25519' ? kp.privateKey : (mode === 'hmac' ? hmacKey : null);
    const pub = mode === 'ed25519' ? kp.publicKey : null;
    const auth = mode === 'keyless' ? 'keyless' : 'keyed';
    const { dir, rootAnchor } = makeForest(root, { auth, publicKey: pub, rootKey: key });
    const vOpts = mode === 'ed25519'
      ? { key: null, publicKey: pub, requireSignatures: true }
      : (mode === 'hmac' ? { key, publicKey: null, requireSignatures: true } : { key: null, publicKey: null, requireSignatures: false });
    const rootSha = sha256(readFileSync(join(dir, 'manifest.jsonl')));

    const targetSeg = `dup-${generateSegmentUlid(1_700_000_610_000)}.jsonl`;
    const rec1 = { segment: targetSeg, entries: 1, bytes: 100, sha256: 'a'.repeat(64) };
    const rec2 = { segment: targetSeg, entries: 2, bytes: 200, sha256: 'b'.repeat(64) };
    const makeCompData = (recs) => ({
      schemaVersion: 1,
      reason: 'compaction',
      rootLines: 1,
      rootSha256: rootSha,
      compactedSegmentCount: recs.length,
      compactedEntryCount: recs[0].entries,
      compactedBytes: recs[0].bytes,
      compactedDigest: sha256(canonicalJson(recs)),
      retainedSegmentCount: 0,
      retainedDigest: sha256(canonicalJson([])),
      retainedSegmentDigests: [],
      gateCounts: {},
      preservedRevocations: 0,
      preservedRevocationsDigest: sha256(canonicalJson([])),
      preservedBypassMarker: false,
      batchCount: 0,
      compactedSegments: recs,
    });

    const cA = `compaction-${generateSegmentUlid(1_700_000_611_000)}.jsonl`;
    const cB = `compaction-${generateSegmentUlid(1_700_000_612_000)}.jsonl`;
    writeJsonl(segmentPath(dir, cA), [makeSignedEntry(1, null, key, { anchor: rootAnchor, gate: COMPACTION_GATE, data: makeCompData([rec1]) })]);
    writeJsonl(segmentPath(dir, cB), [makeSignedEntry(1, null, key, { anchor: rootAnchor, gate: COMPACTION_GATE, data: makeCompData([rec2]) })]);

    const vConflict = verifyManifestForest(dir, vOpts);
    assert.equal(vConflict.valid, false, `${mode}: conflicting compacted records must fail verification`);
    assert.equal(vConflict.break.reason, 'conflicting compacted record');
    assert.match(vConflict.message, /conflicting compacted record/);
  }
});

test('F08 hard Phase-1 and Phase-2 dependency cycles fail closed on explicit mode and retain safely on auto mode', (t) => {
  const kp = generateEd25519KeyPair();
  const hmacKey = 'cycle-test-hmac-key';
  let tick = 1_700_000_700_000;
  const nextUlid = () => generateSegmentUlid((tick += 1000));

  // 1. Mutual Phase-2 cycle from merged parallel branch compactions across Ed25519, HMAC, and keyless modes
  for (const mode of ['ed25519', 'hmac', 'keyless']) {
    const root = tmp(t, `f08-cycle-merge-${mode}-`);
    const key = mode === 'ed25519' ? kp.privateKey : (mode === 'hmac' ? hmacKey : null);
    const pub = mode === 'ed25519' ? kp.publicKey : null;
    const auth = mode === 'keyless' ? 'keyless' : 'keyed';
    const vOpts = mode === 'ed25519'
      ? { key: null, publicKey: pub, requireSignatures: true }
      : (mode === 'hmac' ? { key, publicKey: null, requireSignatures: true } : { key: null, publicKey: null, requireSignatures: false });

    const baseRoot = join(root, 'base');
    mkdirSync(baseRoot, { recursive: true });
    const { dir: baseDir, rootAnchor } = makeForest(baseRoot, { auth, publicKey: pub, rootKey: key });
    const mkSeg = (d, slug) => {
      const seg = `${slug}-${nextUlid()}.jsonl`;
      writeJsonl(segmentPath(d, seg), [makeSignedEntry(1, null, key, { anchor: rootAnchor })]);
      return seg;
    };
    const s1 = mkSeg(baseDir, 'seg-a');
    const s2 = mkSeg(baseDir, 'seg-b');
    const s3 = mkSeg(baseDir, 'seg-c');

    const brA = join(root, 'branch-a');
    const brB = join(root, 'branch-b');
    cpSync(baseDir, brA, { recursive: true });
    cpSync(baseDir, brB, { recursive: true });
    const compA = compactManifestSegments(brA, { key, dryRun: false, segments: [s1], ulid: nextUlid() }).targetSegment;
    const compB = compactManifestSegments(brB, { key, dryRun: false, segments: [s2], ulid: nextUlid() }).targetSegment;

    const merged = join(root, 'merged');
    cpSync(brA, merged, { recursive: true });
    cpSync(segmentPath(brB, compB), segmentPath(merged, compB));
    unlinkSync(segmentPath(merged, s2));
    const s4 = mkSeg(merged, 'seg-d');
    const s5 = mkSeg(merged, 'seg-e'); // newest segment retained by keepRecent: 1
    assert.equal(verifyManifestForest(merged, vOpts).valid, true);

    // Explicit compaction of cyclic [compA, compB] refuses with CHECKPOINT_DEPENDENCY and zero disk writes
    const beforeExplicit = discoverSegments(merged).valid;
    assert.throws(
      () => compactManifestSegments(merged, { key, dryRun: false, segments: [compA, compB], ulid: nextUlid() }),
      (err) => err.code === 'CHECKPOINT_DEPENDENCY',
    );
    assert.deepEqual(discoverSegments(merged).valid, beforeExplicit);

    // Automatic compaction retains both cycle members and compacts [s3, s4] safely across mid-prune crashes
    const pruned = [];
    assert.throws(
      () => compactManifestSegments(merged, {
        key,
        dryRun: false,
        keepRecent: 1,
        ulid: nextUlid(),
        faultInjector: (phase, info) => {
          if (phase === 'after-prune-one') {
            pruned.push(info.segment);
            assert.equal(verifyManifestForest(merged, vOpts).valid, true, `${mode}: mid-prune state must verify`);
            if (pruned.length === 1) throw new Error('crash-cycle-auto');
          }
        },
      }),
      /crash-cycle-auto/,
    );
    assert.equal(existsSync(segmentPath(merged, compA)), true);
    assert.equal(existsSync(segmentPath(merged, compB)), true);
    assert.equal(existsSync(segmentPath(merged, s5)), true);
    assert.equal(verifyManifestForest(merged, vOpts).valid, true);

    const retry = compactManifestSegments(merged, { key, dryRun: false, keepRecent: 0, ulid: nextUlid() });
    assert.equal(retry.applied, true);
    assert.deepEqual(retry.retainedSegments, [compA, compB].sort());
    assert.equal(existsSync(segmentPath(merged, s3)), false);
    assert.equal(existsSync(segmentPath(merged, s4)), false);
    assert.equal(existsSync(segmentPath(merged, compA)), true);
    assert.equal(existsSync(segmentPath(merged, compB)), true);
    assert.equal(verifyManifestForest(merged, vOpts).valid, true);
  }

  // 2. Phase-1 anchor vs Phase-2 absent-pin cycle (comp2 anchored into comp1 while comp1 pins absent s2 proved only by comp2)
  {
    const root = tmp(t, 'f08-cycle-anchor-pin-');
    const { dir, rootAnchor } = makeForest(root, { auth: 'keyed', publicKey: kp.publicKey, rootKey: kp.privateKey });
    const s1 = `s1-${nextUlid()}.jsonl`;
    const s2 = `s2-${nextUlid()}.jsonl`;
    const s3 = `s3-${nextUlid()}.jsonl`;
    const s4 = `s4-${nextUlid()}.jsonl`;
    writeJsonl(segmentPath(dir, s1), [makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor })]);
    const [s2Line] = writeJsonl(segmentPath(dir, s2), [makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor })]);
    const s2Bytes = readFileSync(segmentPath(dir, s2));
    writeJsonl(segmentPath(dir, s3), [makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor })]);
    writeJsonl(segmentPath(dir, s4), [makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor })]);

    const comp1Res = compactManifestSegments(dir, { key: kp.privateKey, dryRun: false, segments: [s1], ulid: nextUlid() });
    const comp1 = comp1Res.targetSegment;
    const comp1Line1 = readFileSync(segmentPath(dir, comp1), 'utf8').trim().split('\n')[0];
    const rootSha = sha256(readFileSync(join(dir, 'manifest.jsonl')));
    const s2Rec = {
      segment: s2,
      entries: 1,
      bytes: s2Bytes.length,
      sha256: sha256(s2Bytes),
      firstSeq: 1,
      lastSeq: 1,
      firstLineHash: sha256(s2Line),
      lastLineHash: sha256(s2Line),
      anchor: rootAnchor,
    };
    const comp2 = `compaction-${nextUlid()}.jsonl`;
    writeJsonl(segmentPath(dir, comp2), [
      makeSignedEntry(1, null, kp.privateKey, {
        anchor: { segment: comp1, seq: 1, lineHash: sha256(comp1Line1) },
        gate: COMPACTION_GATE,
        data: {
          schemaVersion: 1,
          reason: 'anchored compaction',
          rootLines: 1,
          rootSha256: rootSha,
          compactedSegmentCount: 1,
          compactedEntryCount: 1,
          compactedBytes: s2Bytes.length,
          compactedDigest: sha256(canonicalJson([s2Rec])),
          retainedSegmentCount: 0,
          retainedDigest: sha256(canonicalJson([])),
          retainedSegmentDigests: [],
          gateCounts: {},
          preservedRevocations: 0,
          preservedRevocationsDigest: sha256(canonicalJson([])),
          preservedBypassMarker: false,
          batchCount: 0,
          compactedSegments: [s2Rec],
        },
      }),
    ]);
    unlinkSync(segmentPath(dir, s2));
    const s5 = `s5-${nextUlid()}.jsonl`;
    writeJsonl(segmentPath(dir, s5), [makeSignedEntry(1, null, kp.privateKey, { anchor: rootAnchor })]);
    assert.equal(verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true }).valid, true);

    const before = discoverSegments(dir).valid;
    assert.throws(
      () => compactManifestSegments(dir, { key: kp.privateKey, dryRun: false, segments: [comp1, comp2], ulid: nextUlid() }),
      (err) => err.code === 'CHECKPOINT_DEPENDENCY',
    );
    assert.deepEqual(discoverSegments(dir).valid, before);

    const autoDone = compactManifestSegments(dir, { key: kp.privateKey, dryRun: false, keepRecent: 1, ulid: nextUlid() });
    assert.equal(autoDone.applied, true);
    assert.equal(autoDone.retainedSegments.includes(comp1), true);
    assert.equal(autoDone.retainedSegments.includes(comp2), true);
    assert.equal(autoDone.retainedSegments.includes(s5), true);
    assert.equal(autoDone.compactedSegments.includes(s3), true);
    assert.equal(autoDone.compactedSegments.includes(s4), true);
    assert.equal(verifyManifestForest(dir, { key: null, publicKey: kp.publicKey, requireSignatures: true }).valid, true);
  }

  // 3. computePruneOrder rejects hard cycles directly rather than dropping edges
  {
    const a = `a-${nextUlid()}.jsonl`;
    const b = `b-${nextUlid()}.jsonl`;
    const segInfoMap = new Map([
      [a, { firstAnchor: { segment: b } }],
      [b, { firstAnchor: { segment: a } }],
    ]);
    assert.throws(
      () => computePruneOrder([a, b], segInfoMap, new Set(), { pinnedByHolder: new Map(), presentPinnedByHolder: new Map(), proofsBySegment: new Map() }),
      (err) => err.code === 'PRUNE_ORDER_CYCLE',
    );
  }
});

test('F08 monotonic signing-tier enforcement prevents unsigned compaction provers from discharging signed holders', (t) => {
  const hmacKey = 'tier-monotonic-hmac-key';
  const kp = generateEd25519KeyPair();
  let tick = 1_700_000_800_000;
  const nextUlid = () => generateSegmentUlid((tick += 1000));

  function buildSignedHolderWithUnsignedFakeProver(label, { auth, emptyRoot = false }) {
    const root = tmp(t, `f08-tier-${label}-`);
    const dir = join(root, '.adlc');
    mkdirSync(segmentDirPath(dir), { recursive: true });
    const marker = { format: MARKER_FORMAT, version: MARKER_VERSION };
    if (auth !== null) marker.auth = auth;
    writeFileSync(markerPath(dir), `${JSON.stringify(marker)}\n`);

    let anchor = null;
    if (!emptyRoot) {
      const [r1Line] = writeJsonl(join(dir, 'manifest.jsonl'), [makeSignedEntry(1, null, hmacKey, { gate: 'build' })]);
      anchor = { segment: 'root', seq: 1, lineHash: sha256(r1Line) };
    }

    const h1 = `h1-${nextUlid()}.jsonl`;
    const h2 = `h2-${nextUlid()}.jsonl`;
    const s1 = `s1-${nextUlid()}.jsonl`;
    writeJsonl(segmentPath(dir, h1), [makeSignedEntry(1, null, hmacKey, { anchor, gate: 'build' })]);
    writeJsonl(segmentPath(dir, h2), [makeSignedEntry(1, null, hmacKey, { anchor, gate: 'test' })]);
    const l1 = makeSignedEntry(1, null, hmacKey, {
      anchor,
      gate: 'cross-model-review',
      data: { verdict: 'pass', provider: 'openai', revision: 'rev1' },
    });
    const l1Line = JSON.stringify(l1);
    const l2 = makeSignedEntry(2, l1Line, hmacKey, {
      gate: 'cross-model-review',
      data: { verdict: 'needs-attention', provider: 'openai', revision: 'rev1' },
    });
    writeJsonl(segmentPath(dir, s1), [l1, l2]);

    const comp1 = compactManifestSegments(dir, { key: hmacKey, dryRun: false, keepRecent: 1, ulid: nextUlid() });
    const s1Rec = comp1.checkpoint.data.retainedSegmentDigests.find((r) => r.segment === s1);
    unlinkSync(segmentPath(dir, s1));

    const fakeComp = `compaction-${nextUlid()}.jsonl`;
    const fakeRecs = [{ segment: s1, entries: s1Rec.entries, bytes: s1Rec.bytes, sha256: s1Rec.sha256 }];
    writeJsonl(segmentPath(dir, fakeComp), [{
      seq: 1,
      anchor,
      gate: COMPACTION_GATE,
      ts: '2026-01-01T00:05:00.000Z',
      data: {
        schemaVersion: 1,
        reason: 'unsigned prover',
        compactedSegmentCount: 1,
        compactedEntryCount: s1Rec.entries,
        compactedBytes: s1Rec.bytes,
        compactedDigest: sha256(canonicalJson(fakeRecs)),
        retainedSegmentCount: 0,
        retainedDigest: sha256(canonicalJson([])),
        retainedSegmentDigests: [],
        gateCounts: {},
        preservedRevocations: 0,
        preservedRevocationsDigest: sha256(canonicalJson([])),
        preservedBypassMarker: false,
        batchCount: 0,
        compactedSegments: fakeRecs,
      },
      files: {},
      prev: null,
    }]);
    return { dir, s1, comp1, fakeComp };
  }

  // 1. Legacy no-auth store + non-cutover HMAC root: unsigned prover rejected under requireSignatures: false and cannot launder via HMAC compaction
  {
    const { dir, s1 } = buildSignedHolderWithUnsignedFakeProver('no-auth-hmac', { auth: null, emptyRoot: false });
    const vPre = verifyManifestForest(dir, { key: hmacKey, publicKey: null, requireSignatures: false });
    assert.equal(vPre.valid, false);
    assert.equal(vPre.break.segment, s1);
    assert.equal(vPre.break.reason, 'compaction missing retained segment');
    assert.throws(
      () => compactManifestSegments(dir, { key: hmacKey, dryRun: false, keepRecent: 0, ulid: nextUlid() }),
      (err) => err.code === 'INVALID_MANIFEST',
    );
  }

  // 2. auth: 'keyless' rootless forest with HMAC holder: unsigned prover rejected under requireSignatures: false and cannot launder via HMAC compaction
  {
    const { dir, s1 } = buildSignedHolderWithUnsignedFakeProver('keyless-hmac', { auth: 'keyless', emptyRoot: true });
    const vPre = verifyManifestForest(dir, { key: hmacKey, publicKey: null, requireSignatures: false });
    assert.equal(vPre.valid, false);
    assert.equal(vPre.break.segment, s1);
    assert.equal(vPre.break.reason, 'compaction missing retained segment');
    assert.throws(
      () => compactManifestSegments(dir, { key: hmacKey, dryRun: false, keepRecent: 0, ulid: nextUlid() }),
      (err) => err.code === 'INVALID_MANIFEST',
    );
  }

  // 3. auth: 'keyless' + HMAC holder: unsigned prover cannot launder via writeEd25519EpochCheckpoint
  {
    const { dir } = buildSignedHolderWithUnsignedFakeProver('keyless-ed-cutover', { auth: 'keyless', emptyRoot: true });
    writeFileSync(join(dir, ADMIN_PUB_FILENAME), kp.publicKey);
    assert.throws(
      () => writeEd25519EpochCheckpoint(dir, { key: kp.privateKey, ulid: nextUlid() }),
      /compaction missing retained segment|retained segment referenced/,
    );
  }

  // 4. auth: 'keyless' + HMAC holder: unsigned prover cannot launder via direct Ed25519 compaction
  {
    const { dir } = buildSignedHolderWithUnsignedFakeProver('keyless-ed-compact', { auth: 'keyless', emptyRoot: true });
    writeFileSync(join(dir, ADMIN_PUB_FILENAME), kp.publicKey);
    assert.throws(
      () => compactManifestSegments(dir, { key: kp.privateKey, dryRun: false, keepRecent: 0, ulid: nextUlid() }),
      (err) => err.code === 'INVALID_MANIFEST',
    );
  }

  // 5. Dependency closure refuses explicit removal of real HMAC prover comp2 when an unsigned fake prover exists
  for (const compactKey of [hmacKey, kp.privateKey]) {
    const root = tmp(t, `f08-tier-deps-${compactKey === hmacKey ? 'hmac' : 'ed'}-`);
    const dir = join(root, '.adlc');
    mkdirSync(segmentDirPath(dir), { recursive: true });
    writeFileSync(markerPath(dir), `${JSON.stringify({ format: MARKER_FORMAT, version: MARKER_VERSION, auth: 'keyless' })}\n`);
    if (compactKey === kp.privateKey) writeFileSync(join(dir, ADMIN_PUB_FILENAME), kp.publicKey);

    const h1 = `h1-${nextUlid()}.jsonl`;
    const h2 = `h2-${nextUlid()}.jsonl`;
    const s1 = `s1-${nextUlid()}.jsonl`;
    writeJsonl(segmentPath(dir, h1), [makeSignedEntry(1, null, hmacKey, { anchor: null, gate: 'build' })]);
    writeJsonl(segmentPath(dir, h2), [makeSignedEntry(1, null, hmacKey, { anchor: null, gate: 'test' })]);
    writeJsonl(segmentPath(dir, s1), [makeSignedEntry(1, null, hmacKey, {
      anchor: null,
      gate: 'cross-model-review',
      data: { verdict: 'needs-attention', provider: 'openai', revision: 'rev1' },
    })]);

    const comp1 = compactManifestSegments(dir, { key: hmacKey, dryRun: false, keepRecent: 1, ulid: nextUlid() });
    const s1Rec = comp1.checkpoint.data.retainedSegmentDigests.find((r) => r.segment === s1);
    const comp2 = compactManifestSegments(dir, { key: hmacKey, dryRun: false, segments: [s1], ulid: nextUlid() });

    const fakeComp = `compaction-${nextUlid()}.jsonl`;
    const fakeRecs = [{ segment: s1, entries: s1Rec.entries, bytes: s1Rec.bytes, sha256: s1Rec.sha256 }];
    writeJsonl(segmentPath(dir, fakeComp), [{
      seq: 1,
      anchor: null,
      gate: COMPACTION_GATE,
      ts: '2026-01-01T00:05:00.000Z',
      data: {
        schemaVersion: 1,
        reason: 'unsigned duplicate prover',
        compactedSegmentCount: 1,
        compactedEntryCount: s1Rec.entries,
        compactedBytes: s1Rec.bytes,
        compactedDigest: sha256(canonicalJson(fakeRecs)),
        retainedSegmentCount: 0,
        retainedDigest: sha256(canonicalJson([])),
        retainedSegmentDigests: [],
        gateCounts: {},
        preservedRevocations: 0,
        preservedRevocationsDigest: sha256(canonicalJson([])),
        preservedBypassMarker: false,
        batchCount: 0,
        compactedSegments: fakeRecs,
      },
      files: {},
      prev: null,
    }]);

    const before = discoverSegments(dir).valid;
    assert.throws(
      () => compactManifestSegments(dir, { key: compactKey, dryRun: false, segments: [comp2.targetSegment], ulid: nextUlid() }),
      (err) => err.code === 'CHECKPOINT_DEPENDENCY',
    );
    assert.equal(existsSync(segmentPath(dir, comp2.targetSegment)), true, 'real HMAC prover comp2 must remain untouched');
    assert.deepEqual(discoverSegments(dir).valid, before);
  }

  // 6. Direct compactedMatchesRetained signing-tier matrix (monotonic upgrades allowed, downgrades rejected)
  {
    const rec = { entries: 2, sha256: 'a'.repeat(64) };
    const unsignedProver = { holder: 'c-u.jsonl', lines: 2, sha256: 'a'.repeat(64), isEd25519: false, isHmac: false, hasSigField: false };
    const bogusHmacProver = { holder: 'c-b.jsonl', lines: 2, sha256: 'a'.repeat(64), isEd25519: false, isHmac: false, hasSigField: true };
    const verifiedHmacProver = { holder: 'c-h.jsonl', lines: 2, sha256: 'a'.repeat(64), isEd25519: false, isHmac: true, hasSigField: true };
    const edProver = { holder: 'c-e.jsonl', lines: 2, sha256: 'a'.repeat(64), isEd25519: true, isHmac: false, hasSigField: true };

    // Ed25519 holder requires Ed25519 prover
    assert.equal(compactedMatchesRetained(edProver, rec, { holderIsEd25519: true }), true);
    assert.equal(compactedMatchesRetained(verifiedHmacProver, rec, { holderIsEd25519: true }), false);
    assert.equal(compactedMatchesRetained(unsignedProver, rec, { holderIsEd25519: true }), false);

    // Verified HMAC holder rejects unsigned and bogus-HMAC provers; accepts verified HMAC and Ed25519
    assert.equal(compactedMatchesRetained(unsignedProver, rec, { holderIsHmac: true, holderHasSig: true, hasHmacKey: true }), false);
    assert.equal(compactedMatchesRetained(bogusHmacProver, rec, { holderIsHmac: true, holderHasSig: true, hasHmacKey: true }), false);
    assert.equal(compactedMatchesRetained(verifiedHmacProver, rec, { holderIsHmac: true, holderHasSig: true, hasHmacKey: true }), true);
    assert.equal(compactedMatchesRetained(edProver, rec, { holderIsHmac: true, holderHasSig: true, hasHmacKey: true }), true);

    // Signed holder without HMAC key rejects unsigned; accepts attested signed prover or Ed25519 in Ed25519 era
    assert.equal(compactedMatchesRetained(unsignedProver, rec, { holderHasSig: true, hasHmacKey: false }), false);
    assert.equal(compactedMatchesRetained(bogusHmacProver, rec, { holderHasSig: true, hasHmacKey: false, requireEd25519OrAttested: true, attestedSegments: new Set() }), false);
    assert.equal(compactedMatchesRetained(bogusHmacProver, rec, { holderHasSig: true, hasHmacKey: false, requireEd25519OrAttested: true, attestedSegments: new Set(['c-b.jsonl']) }), true);
    assert.equal(compactedMatchesRetained(edProver, rec, { holderHasSig: true, hasHmacKey: false, requireEd25519OrAttested: true, attestedSegments: new Set() }), true);

    // Unsigned holder accepts unsigned, HMAC, and Ed25519 provers (upgrade-safe)
    assert.equal(compactedMatchesRetained(unsignedProver, rec, { holderHasSig: false }), true);
    assert.equal(compactedMatchesRetained(verifiedHmacProver, rec, { holderHasSig: false }), true);
    assert.equal(compactedMatchesRetained(edProver, rec, { holderHasSig: false }), true);
  }
});
