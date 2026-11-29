import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_MANIFEST_FILE_BYTES, MAX_MANIFEST_LINES } from '../lib/session-usage.mjs';

describe('session-usage manifest scan bounds', () => {
  it('exports finite positive manifest byte and line scan bounds', () => {
    assert.equal(MAX_MANIFEST_FILE_BYTES, 4 * 1024 * 1024);
    assert.equal(MAX_MANIFEST_LINES, 250_000);
  });
});
