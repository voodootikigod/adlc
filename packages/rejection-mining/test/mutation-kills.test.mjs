import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractBodies } from '../lib/signal.mjs';

describe('@adlc/rejection-mining mutation kills', () => {
  it('resolveAuthor returns unknown for callable non-plain items with body properties', () => {
    const fnItem = Object.assign(() => {}, { body: 'avoid touching rails', author: 'alice' });
    const items = extractBodies({ reviews: [fnItem] }, 123);
    assert.equal(items.length, 1);
    assert.equal(items[0].author, 'unknown');
  });
});
