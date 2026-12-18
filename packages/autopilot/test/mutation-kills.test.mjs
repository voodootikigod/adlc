import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveOperatorLocal } from '../lib/config.mjs';
import { parseCanonicalTrustRoots } from '../lib/denylist.mjs';
import { CORE_TRUST_ROOTS_JSON_PATH } from '../lib/selection.mjs';

describe('@adlc/autopilot mutation kills', () => {
  it('resolveOperatorLocal preserves explicit issue number', () => {
    const out = resolveOperatorLocal({ issue: 42 });
    assert.equal(out.issue, 42);
  });

  it('parseCanonicalTrustRoots throws DenylistError when source text is missing', () => {
    assert.throws(
      () => parseCanonicalTrustRoots(null),
      (err) => err?.name === 'DenylistError' && /source text missing/.test(err.message),
    );
  });

  it('re-exports CORE_TRUST_ROOTS_JSON_PATH from selection', () => {
    assert.equal(CORE_TRUST_ROOTS_JSON_PATH, 'packages/core/trust-roots.json');
  });
});
