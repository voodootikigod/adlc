import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ALLOWED_GATES } from '../lib/mcp-validation.mjs';

describe('@adlc/cli mutation kills', () => {
  it('ALLOWED_GATES includes flail-detector', () => {
    assert.equal(ALLOWED_GATES.has('flail-detector'), true);
  });
});
