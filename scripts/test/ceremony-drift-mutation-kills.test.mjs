import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LABEL } from '../ceremony-drift.mjs';

describe('ceremony-drift mutation kills', () => {
  it('re-exports non-empty LABEL constant', () => {
    assert.equal(typeof LABEL, 'string');
    assert.ok(LABEL.length > 0);
  });
});
