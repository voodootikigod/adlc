import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRiskTier, decideAdversarialReviewNotice, matchRiskTier } from '../lib/risk-tier.mjs';

const GATED = ['src/auth/login.mjs'];

test('revocation after approval revokes satisfaction until a distinct non-empty revision explicitly approves', () => {
  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', revision: 'rev-1' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention', revision: 'rev-1' } },
      ],
    }).needed,
    true,
  );

  // Unversioned approval after unversioned revocation stays revoked
  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve' } },
      ],
    }).needed,
    true,
  );

  // Same-revision approval after revocation stays revoked
  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention', revision: 'rev-1' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', revision: 'rev-1' } },
      ],
    }).needed,
    true,
  );

  // Legacy verdict-less entry cannot clear a revocation even with a new revision
  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention', revision: 'rev-1' } },
        { gate: 'adversarial-review', ticket: 'T1', revision: 'rev-2' },
      ],
    }).needed,
    true,
  );

  // Distinct non-empty revision with explicit approval clears revocation
  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention', revision: 'rev-1' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', revision: 'rev-2' } },
      ],
    }).needed,
    false,
  );
});

test('rejects failing flags, own-property verdict: undefined, and non-approving data payloads', () => {
  for (const entry of [
    { gate: 'adversarial-review', ticket: 'T1', data: { verdict: undefined } },
    { gate: 'adversarial-review', ticket: 'T1', verdict: undefined },
    { gate: 'adversarial-review', ticket: 'T1', data: { pass: false } },
    { gate: 'adversarial-review', ticket: 'T1', data: { passed: false } },
    { gate: 'adversarial-review', ticket: 'T1', data: { ok: false } },
    { gate: 'adversarial-review', ticket: 'T1', data: { revoked: true } },
    { gate: 'adversarial-review', ticket: 'T1', data: { blocked: true } },
    { gate: 'adversarial-review', ticket: 'T1', data: { status: 'fail' } },
    { gate: 'adversarial-review', ticket: 'T1', data: { status: 'rejected' } },
    { gate: 'adversarial-review', ticket: 'T1', data: {} },
    { gate: 'adversarial-review', ticket: 'T1', data: { note: 'in progress' } },
    { gate: 'adversarial-review', ticket: 'T1', pass: false },
  ]) {
    assert.equal(
      decideAdversarialReviewNotice({
        changedPaths: GATED,
        ticketId: 'T1',
        manifestEntries: [entry],
      }).needed,
      true,
      `entry must not satisfy: ${JSON.stringify(entry)}`,
    );
  }

  for (const entry of [
    { gate: 'adversarial-review', ticket: 'T1', data: { pass: true } },
    { gate: 'adversarial-review', ticket: 'T1', data: { passed: true } },
    { gate: 'adversarial-review', ticket: 'T1', data: { ok: true } },
  ]) {
    assert.equal(
      decideAdversarialReviewNotice({
        changedPaths: GATED,
        ticketId: 'T1',
        manifestEntries: [entry],
      }).needed,
      false,
    );
  }
});

test('rejects array files maps, normalizes ./ and backslashes, and honors requireExplicitVerdict', () => {
  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', files: ['src/auth/login.mjs'], data: { verdict: 'approve' } },
      ],
    }).needed,
    true,
  );

  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: ['./src\\auth\\login.mjs'],
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', files: { 'src/auth/login.mjs': 'abc' }, data: { verdict: 'approve' } },
      ],
    }).needed,
    false,
  );

  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      requireExplicitVerdict: true,
      manifestEntries: [{ gate: 'adversarial-review', ticket: 'T1' }],
    }).needed,
    true,
  );

  // Revocation on an unrelated ticket does not poison T1
  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve' } },
        { gate: 'adversarial-review', ticket: 'T2', data: { verdict: 'needs-attention' } },
      ],
    }).needed,
    false,
  );
});

test('data.files empty/unrelated payloads never satisfy while overlapping data.files satisfy', () => {
  for (const entry of [
    { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', files: [] } },
    { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', files: {} } },
    { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', files: ['src/unrelated.mjs'] } },
    { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', files: 'src/auth/login.mjs' } },
  ]) {
    assert.equal(
      decideAdversarialReviewNotice({
        changedPaths: GATED,
        ticketId: 'T1',
        manifestEntries: [entry],
      }).needed,
      true,
      `expected needed=true for ${JSON.stringify(entry)}`,
    );
  }

  for (const entry of [
    { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', files: ['././src//auth/./login.mjs'] } },
    { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', files: { 'src/auth/login.mjs': 'sha' } } },
    { gate: 'adversarial-review', data: { verdict: 'approve', files: ['src/auth/login.mjs'] } },
  ]) {
    assert.equal(
      decideAdversarialReviewNotice({
        changedPaths: ['././src//auth/login.mjs'],
        ticketId: 'T1',
        manifestEntries: [entry],
      }).needed,
      false,
      `expected needed=false for ${JSON.stringify(entry)}`,
    );
  }

  assert.equal(matchRiskTier('././src//auth/./login.mjs')?.tier, 'auth-trust-boundary');
});

test('multi-revision revocations prevent replaying an earlier revoked revision', () => {
  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention', revision: 'r1' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention', revision: 'r2' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', revision: 'r1' } },
      ],
    }).needed,
    true,
  );

  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention', revision: 'r1' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention', revision: 'r2' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', revision: 'r3' } },
      ],
    }).needed,
    false,
  );
});

test('matchRiskTier collapses internal .. segments and unscoped revocation blocks replaying prior approved revisions', () => {
  assert.equal(matchRiskTier('foo/../.github/workflows/ci.yml')?.tier, 'ci-cd-supply-chain');
  assert.equal(matchRiskTier('./foo/../.gitlab-ci.yml')?.tier, 'ci-cd-supply-chain');
  assert.equal(matchRiskTier('a/b/../../.circleci/config.yml')?.tier, 'ci-cd-supply-chain');

  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', revision: 'r1' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', revision: 'r1' } },
      ],
    }).needed,
    true,
  );

  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', revision: 'r1' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', revision: 'r2' } },
      ],
    }).needed,
    false,
  );
});

test('scoped revocation invalidates earlier approved revisions so pre-revocation approvals cannot be replayed', () => {
  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', revision: 'r1' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention', revision: 'r2' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', revision: 'r1' } },
      ],
    }).needed,
    true,
  );

  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', revision: 'r1' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention', revision: 'r2' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', revision: 'r3' } },
      ],
    }).needed,
    false,
  );
});

test('POSIX literal-backslash paths stay risk-gated and cannot be satisfied by spoofed collapsed approvals', () => {
  assert.equal(matchRiskTier('.github/workflows/..\\evil.yml')?.tier, 'ci-cd-supply-chain');
  assert.equal(matchRiskTier('src/auth/..\\evil.mjs')?.tier, 'auth-trust-boundary');
  assert.equal(matchRiskTier('db/migrations/..\\drop.mjs')?.tier, 'schema-migration');
  assert.equal(matchRiskTier('secrets/..\\leak.txt')?.tier, 'secrets');
  assert.equal(classifyRiskTier(['.github/workflows/..\\evil.yml']).gated, true);

  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: ['.github/workflows/..\\evil.yml'],
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', files: { '.github/evil.yml': 'abc' }, data: { verdict: 'approve' } },
      ],
    }).needed,
    true,
  );

  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: ['.github/workflows/..\\evil.yml'],
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve', files: ['.github/evil.yml'] } },
      ],
    }).needed,
    true,
  );

  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: ['.github/workflows/..\\evil.yml'],
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', files: { '.github/workflows/..\\evil.yml': 'abc' }, data: { verdict: 'approve' } },
      ],
    }).needed,
    false,
  );

  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: ['./src\\auth\\login.mjs'],
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', files: { 'src/auth/login.mjs': 'abc' }, data: { verdict: 'approve' } },
      ],
    }).needed,
    false,
  );
});

test('decideAdversarialReviewNotice defaults requireExplicitVerdict=true, honors explicit opt-out, and revokes on reject/fail', () => {
  // Default call (no requireExplicitVerdict option) rejects verdict-less entries
  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      manifestEntries: [{ gate: 'adversarial-review', ticket: 'T1' }],
    }).needed,
    true,
  );

  // Explicit opt-out allows legacy verdict-less entry when not revoked
  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      requireExplicitVerdict: false,
      manifestEntries: [{ gate: 'adversarial-review', ticket: 'T1' }],
    }).needed,
    false,
  );

  // Explicit opt-out still respects prior revocation
  assert.equal(
    decideAdversarialReviewNotice({
      changedPaths: GATED,
      ticketId: 'T1',
      requireExplicitVerdict: false,
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'needs-attention', revision: 'r1' } },
        { gate: 'adversarial-review', ticket: 'T1', revision: 'r2' },
      ],
    }).needed,
    true,
  );

  // Revocation via reject and fail after approval returns needed: true
  for (const revokingVerdict of ['reject', 'fail']) {
    assert.equal(
      decideAdversarialReviewNotice({
        changedPaths: GATED,
        ticketId: 'T1',
        manifestEntries: [
          { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve' } },
          { gate: 'adversarial-review', ticket: 'T1', data: { verdict: revokingVerdict } },
        ],
      }).needed,
      true,
      `verdict=${revokingVerdict} must revoke earlier approval`,
    );
  }
});

