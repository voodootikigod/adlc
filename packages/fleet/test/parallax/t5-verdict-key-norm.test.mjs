// T5-CB3 regression tests: parallax recordVerdict normalizes undefined/empty key to null
// (never throws validateKeyParam and stays hermetic against ambient process.env.ADLC_MANIFEST_KEY).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import { recordVerdict } from '../../lib/parallax/verdict.mjs';

test('T5-CB3: parallax recordVerdict normalizes undefined/empty/null key hermetically without throwing', (t) => {
  const saved = process.env.ADLC_MANIFEST_KEY;
  process.env.ADLC_MANIFEST_KEY = 'ambient-should-never-leak';
  try {
    for (const key of [undefined, '', null]) {
      const dir = join(tmp(t, 'parallax-t5-key-'), '.adlc');
      const entry = recordVerdict({ ticket: 'T1', verdict: 'pass', dir, key });
      assert.equal(entry.gate, 'parallax');
      assert.equal(entry.sig, undefined, `unsigned entry expected for key=${JSON.stringify(key)}`);
    }

    const signedDir = join(tmp(t, 'parallax-t5-signed-'), '.adlc');
    const signed = recordVerdict({ ticket: 'T1', verdict: 'pass', dir: signedDir, key: 'k' });
    assert.equal(typeof signed.sig, 'string');
    assert.ok(signed.sig.length === 64, '1-char explicit key must still produce HMAC-SHA256 signature');
  } finally {
    if (saved === undefined) delete process.env.ADLC_MANIFEST_KEY;
    else process.env.ADLC_MANIFEST_KEY = saved;
  }
});
