import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runForecast } from '../lib/forecast.mjs';

describe('@adlc/merge-forecast mutation kills', () => {
  it('computes backpressureWidth when buildMin equals 1', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'mf-kill-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, 'packages', 'core'), { recursive: true });
    writeFileSync(join(dir, 'packages', 'core', 'a.mjs'), '');
    const res = await runForecast({
      root: dir,
      tickets: [{ id: 'T-1', scope: ['packages/core/**'], rails: [] }],
      buildMin: 1,
      mergeMin: 0.5,
    });
    assert.equal(res.backpressureWidth, 2);
  });
});
