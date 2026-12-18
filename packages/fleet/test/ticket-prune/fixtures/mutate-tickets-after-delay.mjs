// mutate-tickets-after-delay.mjs — test-only helper spawned as a real child
// process by run.test.mjs to simulate another writer (e.g. ticket-sync) holding
// .adlc/tickets.lock, mutating .adlc/tickets.json *while* ticket-prune is blocked
// retrying for the lock, and then releasing its OWN lock handle.
//
// argv: <dir> <ticketsJsonString> <delayMs>
// Handshake: prints "LOCKED\n" on stdout once acquireLock(dir) succeeds so the
// parent test starts runTicketPrune() strictly while this child owns the lock.

import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLock, releaseLock } from '../../../lib/ticket-prune/store.mjs';

const [, , dir, ticketsJson, delayMs] = process.argv;

if (!acquireLock(dir, { retries: 5, delayMs: 20 })) {
  process.stderr.write('failed to acquire ticket lock in helper\n');
  process.exit(2);
}
process.stdout.write('LOCKED\n');

try {
  await new Promise((resolve) => setTimeout(resolve, Number(delayMs)));

  const ticketsPath = join(dir, '.adlc', 'tickets.json');
  if (ticketsJson === '__DELETE__') {
    rmSync(ticketsPath, { force: true });
  } else {
    writeFileSync(ticketsPath, `${ticketsJson}\n`);
  }
} finally {
  releaseLock(dir);
}
