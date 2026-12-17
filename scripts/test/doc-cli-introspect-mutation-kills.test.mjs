import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asciiSort } from '../lib/doc-cli-introspect.mjs';

describe('doc-cli-introspect mutation kills', () => {
  it('asciiSort returns exact -1 when first argument precedes second', () => {
    assert.strictEqual(asciiSort('a', 'b'), -1);
  });
});
