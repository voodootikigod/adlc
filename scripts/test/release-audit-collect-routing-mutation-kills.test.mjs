import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ISSUE_EXCERPT, stripBody } from '../lib/release-audit-collect-routing.mjs';

describe('release-audit-collect-routing mutation kills', () => {
  it('caps issue body excerpt strictly at ISSUE_EXCERPT = 200 characters plus ellipsis', () => {
    assert.strictEqual(ISSUE_EXCERPT, 200);
    const out = stripBody({ number: 1, body: 'x'.repeat(205) });
    assert.strictEqual(out.excerpt.length, 201);
  });
});
