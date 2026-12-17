import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildGates } from '../preflight.mjs';

describe('preflight mutation kills', () => {
  it('includes a non-empty why description on lesson-checks gate', () => {
    const gate = buildGates('main').find((g) => g.name === 'lesson-checks');
    assert.ok(gate);
    assert.ok(typeof gate.why === 'string' && gate.why.length > 0);
    assert.ok(gate.why.includes('lesson'));
  });
});
