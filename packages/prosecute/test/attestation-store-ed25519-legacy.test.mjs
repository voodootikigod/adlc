import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import { ADMIN_PUB_FILENAME, generateEd25519KeyPair, SIG_ALG_ED25519, signEntry } from '@adlc/gate-manifest/lib/sign.mjs';
import { writeEd25519EpochCheckpoint } from '@adlc/gate-manifest';
import { assertNoTruncation, readObservedAttestations } from '../lib/attestation-store.mjs';
import { carryForwardCrossModelReview, evaluateCrossModelRevision, recordCrossModelReview } from '../lib/cross-model.mjs';

const HMAC_KEY = 'retired-legacy-hmac-secret';

function makeSignedEntry({ seq, ticket = 'T1', data, key, ed25519 = false }) {
  const entry = {
    seq,
    gate: 'cross-model-review',
    ticket,
    ts: '2026-01-01T00:00:00.000Z',
    data,
    files: {},
    prev: null,
    sigVersion: 2,
    ...(ed25519 ? { sigAlg: SIG_ALG_ED25519 } : {}),
  };
  entry.sig = signEntry(key, entry);
  return entry;
}

describe('F09.6 attestation-store legacy HMAC revocation preservation in pure-Ed25519 mode', () => {
  it('preserves historical HMAC needs-attention revocation and detects truncation in pure-Ed25519 mode', (t) => {
    const dir = tmp(t, 'adlc-att-store-ed25519-');
    const storePath = join(dir, 'attestations.jsonl');
    const pair = generateEd25519KeyPair();

    const legacyRevoke = makeSignedEntry({
      seq: 1,
      data: { provider: 'openai', authorProvider: 'anthropic', verdict: 'needs-attention', revision: 'rev-1' },
      key: HMAC_KEY,
    });
    const edApprove = makeSignedEntry({
      seq: 2,
      data: { provider: 'google', authorProvider: 'anthropic', verdict: 'approve', revision: 'rev-1' },
      key: pair.privateKey,
      ed25519: true,
    });
    writeFileSync(storePath, `${JSON.stringify(legacyRevoke)}\n${JSON.stringify(edApprove)}\n`);

    for (const verifier of [{ key: null, publicKey: pair.publicKey }, { key: pair.privateKey, publicKey: null }]) {
      const observed = readObservedAttestations(storePath, verifier);
      assert.equal(observed.length, 2);

      // Truncated PR (legacy revocation dropped) -> MUST fail closed
      const truncated = assertNoTruncation({
        prEntries: [edApprove],
        observedEntries: observed,
        revision: 'rev-1',
        ticket: 'T1',
        ...verifier,
      });
      assert.equal(truncated.ok, false);
      assert.deepEqual(truncated.missing, [legacyRevoke.sig]);

      // Tampered copy of legacy revocation keeping same sig -> MUST fail closed via canonicalEntryBytes
      const tampered = {
        ...legacyRevoke,
        data: { ...legacyRevoke.data, verdict: 'approve' },
      };
      const tamperedRes = assertNoTruncation({
        prEntries: [tampered, edApprove],
        observedEntries: observed,
        revision: 'rev-1',
        ticket: 'T1',
        ...verifier,
      });
      assert.equal(tamperedRes.ok, false);

      // Untampered legacy revocation retained alongside Ed25519 approve -> passes assertNoTruncation
      const retained = assertNoTruncation({
        prEntries: [legacyRevoke, edApprove],
        observedEntries: observed,
        revision: 'rev-1',
        ticket: 'T1',
        ...verifier,
      });
      assert.equal(retained.ok, true);
    }
  });

  it('propagates carriedFrom and changeSetDigest for historical HMAC revocations', () => {
    const pair = generateEd25519KeyPair();
    const digest = 'a'.repeat(64);
    const rev1 = `git-change:${'1'.repeat(40)}:${digest}`;
    const rev2 = `git-change:${'2'.repeat(40)}:${digest}`;
    const rev3 = 'rev-carried-child';

    const legacyRevokeDigest = makeSignedEntry({
      seq: 1,
      data: { provider: 'openai', authorProvider: 'anthropic', verdict: 'needs-attention', revision: rev1 },
      key: HMAC_KEY,
    });
    const legacyRevokeAncestor = makeSignedEntry({
      seq: 2,
      data: { provider: 'openai', authorProvider: 'anthropic', verdict: 'needs-attention', revision: 'rev-root' },
      key: HMAC_KEY,
    });
    const legacyCarry = makeSignedEntry({
      seq: 3,
      data: { provider: 'openai', authorProvider: 'anthropic', verdict: 'approve', revision: rev3, carriedFrom: 'rev-root' },
      key: HMAC_KEY,
    });

    const digestCheck = assertNoTruncation({
      prEntries: [],
      observedEntries: [legacyRevokeDigest],
      revision: rev2,
      ticket: 'T1',
      key: null,
      publicKey: pair.publicKey,
    });
    assert.equal(digestCheck.ok, false);
    assert.deepEqual(digestCheck.missing, [legacyRevokeDigest.sig]);

    const carryCheck = assertNoTruncation({
      prEntries: [],
      observedEntries: [legacyRevokeAncestor, legacyCarry],
      revision: rev3,
      ticket: 'T1',
      key: null,
      publicKey: pair.publicKey,
    });
    assert.equal(carryCheck.ok, false);
    assert.deepEqual(carryCheck.missing, [legacyRevokeAncestor.sig]);
  });

  it('fails closed when store contains an unsigned legacy entry in pure-Ed25519 mode', (t) => {
    const dir = tmp(t, 'adlc-att-store-unsigned-');
    const storePath = join(dir, 'attestations.jsonl');
    const pair = generateEd25519KeyPair();

    const unsigned = {
      seq: 1,
      gate: 'cross-model-review',
      ticket: 'T1',
      ts: '2026-01-01T00:00:00.000Z',
      data: { provider: 'openai', authorProvider: 'anthropic', verdict: 'needs-attention', revision: 'rev-1' },
      files: {},
      prev: null,
    };
    writeFileSync(storePath, `${JSON.stringify(unsigned)}\n`);

    assert.throws(
      () => readObservedAttestations(storePath, { key: null, publicKey: pair.publicKey }),
      /unsigned entry/,
    );
  });

  it('D4: carryForwardCrossModelReview refuses retained legacy HMAC same-digest revocation in pure-Ed25519 mode', (t) => {
    const root = tmp(t, 'adlc-d4-carry-legacy-');
    const dir = join(root, '.adlc');
    mkdirSync(dir, { recursive: true });
    const pair = generateEd25519KeyPair();
    writeFileSync(join(dir, ADMIN_PUB_FILENAME), pair.publicKey);

    const digest = '2'.repeat(64);
    const revA = `git-change:${'1'.repeat(40)}:${digest}`;
    const revB = `git-change:${'2'.repeat(40)}:${digest}`;
    const revC = `git-change:${'3'.repeat(40)}:${digest}`;

    const legacyRevoke = recordCrossModelReview({
      ticket: 'T-1',
      revision: revA,
      provider: 'openai',
      authorProvider: 'anthropic',
      verdict: 'needs-attention',
      dir,
      key: HMAC_KEY,
    });
    writeEd25519EpochCheckpoint(dir, { key: pair.privateKey, reason: 'ed25519 epoch cutover' });
    const edApprove = recordCrossModelReview({
      ticket: 'T-1',
      revision: revB,
      provider: 'google',
      authorProvider: 'anthropic',
      verdict: 'approve',
      dir,
      key: pair.privateKey,
    });

    const beforeBytes = readFileSync(join(dir, 'manifest.jsonl'));

    // With observedEntries (retained legacy HMAC revocation in store + manifest)
    assert.throws(
      () => carryForwardCrossModelReview({
        ticket: 'T-1',
        fromRevision: revB,
        revision: revC,
        dir,
        key: pair.privateKey,
        publicKey: pair.publicKey,
        observedEntries: [legacyRevoke, edApprove],
      }),
      /revoked|needs-attention/i,
    );

    // Without observedEntries (forest-level same-digest check)
    assert.throws(
      () => carryForwardCrossModelReview({
        ticket: 'T-1',
        fromRevision: revB,
        revision: revC,
        dir,
        key: pair.privateKey,
        publicKey: pair.publicKey,
      }),
      /revoked|needs-attention/i,
    );

    assert.ok(readFileSync(join(dir, 'manifest.jsonl')).equals(beforeBytes), 'refused carry-forward must not append');
  });

  it('D5: evaluateCrossModelRevision detects multi-hop legacy HMAC carriedFrom + cross-author/unscoped revocation truncation', () => {
    const pair = generateEd25519KeyPair();
    const w0 = `git-change:${'1'.repeat(40)}:${'a'.repeat(64)}`;
    const w1 = `git-change:${'2'.repeat(40)}:${'b'.repeat(64)}`;
    const w2 = `git-change:${'3'.repeat(40)}:${'c'.repeat(64)}`;

    const crossAuthorRevoc = makeSignedEntry({
      seq: 1,
      ticket: 'T-1',
      data: { provider: 'openai', authorProvider: 'google', verdict: 'needs-attention', revision: w0 },
      key: HMAC_KEY,
    });
    const unscopedRevoc = makeSignedEntry({
      seq: 1,
      ticket: 'T-1',
      data: { provider: 'openai', verdict: 'needs-attention', revision: w0 },
      key: HMAC_KEY,
    });
    const legacyCarry = makeSignedEntry({
      seq: 2,
      ticket: 'T-1',
      data: { provider: 'openai', authorProvider: 'anthropic', verdict: 'approve', revision: w1, carriedFrom: w0 },
      key: HMAC_KEY,
    });
    const edApprove = makeSignedEntry({
      seq: 3,
      ticket: 'T-1',
      data: { provider: 'google', authorProvider: 'anthropic', verdict: 'approve', revision: w2, carriedFrom: w1 },
      key: pair.privateKey,
      ed25519: true,
    });

    for (const revoc of [crossAuthorRevoc, unscopedRevoc]) {
      for (const prEntries of [[legacyCarry, edApprove], [edApprove]]) {
        for (const ticket of [undefined, 'T-1']) {
          const res = evaluateCrossModelRevision({
            prEntries,
            observedEntries: [revoc, legacyCarry, edApprove],
            revision: w2,
            authorProvider: 'anthropic',
            key: null,
            publicKey: pair.publicKey,
            ticket,
          });
          assert.deepEqual(res, { satisfied: false, truncationDetected: true });
        }
      }
    }
  });
});
