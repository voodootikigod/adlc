import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseCliArgs } from '../run-lesson-checks.mjs';

describe('run-lesson-checks mutation kills', () => {
  it('rejects scientific notation string passed to --timeout-ms', () => {
    const res = parseCliArgs(['--timeout-ms', '1e2']);
    assert.equal(res.ok, false);
  });
});
