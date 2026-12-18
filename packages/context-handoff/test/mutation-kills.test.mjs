import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureDenyMarker } from '../lib/deny-marker.mjs';
import { doctorClear, ORPHAN_MIN_AGE_MS } from '../lib/doctor.mjs';

describe('@adlc/context-handoff mutation kills', () => {
  it('doctorClear retains non-orphan bound sessions in .deny-store sentinel', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'ch-doc-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const adlcDir = join(root, '.adlc');
    mkdirSync(adlcDir, { recursive: true });

    const oldIso = new Date(Date.now() - 2 * ORPHAN_MIN_AGE_MS).toISOString();
    ensureDenyMarker(root, { sessionId: 'orphan-1', host: 'pi' }, { now: () => oldIso });
    ensureDenyMarker(root, { sessionId: 'bound-1', ticketId: 'T-1', contentHash: 'a'.repeat(64), host: 'pi' });

    const res = doctorClear(root, {
      key: 'test-key-32-bytes-minimum-padding',
      dir: adlcDir,
      fs: {
        unlinkSync(p) {
          unlinkSync(p);
          rmSync(join(adlcDir, '.deny-store'), { force: true });
        },
      },
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.cleared, ['orphan-1']);

    const sentinel = JSON.parse(readFileSync(join(adlcDir, '.deny-store'), 'utf8'));
    assert.deepEqual(sentinel.sessions, ['bound-1']);
  });
});
