import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkAll } from '../lib/gate.mjs';

describe('@adlc/coldstart mutation kills', () => {
  it('checkAll with force=true skips reading admin.pub even without mock seam active', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'cs-force-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const adlcDir = join(dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    writeFileSync(join(adlcDir, 'admin.pub'), 'NOT A VALID PEM KEY\n');

    const res = await checkAll(
      [{ id: 'T-1', title: 't', scope: ['src/**'], rails: [] }],
      'cheap',
      {
        force: true,
        dir: adlcDir,
        env: {},
        resolveModelFn: () => 'claude-haiku-4-5',
        checkTicketFn: async (ticket) => ({ id: ticket.id, gaps: [], usage: null }),
        loadAllCacheEntriesFn: () => [],
      },
    );
    assert.equal(res.length, 1);
    assert.equal(res[0].id, 'T-1');
    assert.equal(res[0].cached, false);
  });
});
