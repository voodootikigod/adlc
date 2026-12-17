import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ESCALATE_LABELS } from '../release-audit-collect.mjs';

describe('release-audit-collect mutation kills', () => {
  it('re-exports ESCALATE_LABELS set including security', () => {
    assert.ok(ESCALATE_LABELS instanceof Set);
    assert.equal(ESCALATE_LABELS.has('security'), true);
  });
});
