import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SMOKE = join(HERE, '..', 'ticket-sync-smoke.mjs');

test('ticket-sync-smoke resolves its fleet imports and skips cleanly when ADLC_TICKET_SYNC_LIVE is unset', () => {
  const env = { ...process.env };
  delete env.ADLC_TICKET_SYNC_LIVE;
  const stdout = execFileSync(process.execPath, [SMOKE], { env, encoding: 'utf8' });
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.skipped, true);
  assert.match(parsed.reason, /ADLC_TICKET_SYNC_LIVE=1/);
});
