import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import {
  ADMIN_PUB_FILENAME,
  MARKER_FORMAT,
  MARKER_VERSION,
  generateEd25519KeyPair,
  markerPath,
  segmentDirPath,
  verifyManifestForest,
} from '@adlc/tickets/lib/manifest-primitives.mjs';
import {
  ARCHIVE_MANIFEST,
  DirectoryTicketStore,
  TicketService,
  archiveCompletedTickets,
  initializeDirectoryStore,
  pendingTransactions,
  recoverDirectoryTransaction,
  repoDeclaresRails,
  restoreTicket,
  ticketFilename,
  ticketHash,
} from '../index.mjs';

function initGitRepo(root, branch = 'feature/archive-test') {
  const env = {
    ...process.env,
    ADLC_MANIFEST_KEY: '',
    ADLC_MANIFEST_PRIVATE_KEY: '',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  execFileSync('git', ['init', '-b', branch], { cwd: root, env, stdio: 'ignore' });
  writeFileSync(join(root, 'README.md'), 'test\n');
  execFileSync('git', ['add', 'README.md'], { cwd: root, env, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: root, env, stdio: 'ignore' });
}

function seedTickets(root, tickets, { key = null, allowUnsigned = true } = {}) {
  const activeDir = join(root, '.adlc', 'tickets');
  initializeDirectoryStore(activeDir);
  const store = new DirectoryTicketStore(activeDir);
  const svc = new TicketService(store, { root, key, allowUnsigned });
  for (const ticket of tickets) {
    const plan = svc.planCreate(ticket);
    svc.apply(plan);
  }
  return { store, archivePath: join(root, '.adlc', 'ticket-archive') };
}

test('F08 archive: signed batch archive with HMAC and synthetic Ed25519 (root & segmented) verifies cleanly', (t) => {
  // 1. HMAC root mode
  const hmacKey = 'archive-hmac-key';
  const rootH = tmp(t, 'f08-arch-hmac-');
  const { store: storeH, archivePath: archH } = seedTickets(rootH, [
    { id: 'T-DONE-1', title: 'Done 1', completed: true },
    { id: 'T-DONE-2', title: 'Done 2', completed: true },
    { id: 'T-OPEN-1', title: 'Open 1', completed: false },
  ], { key: hmacKey, allowUnsigned: false });

  const dry = archiveCompletedTickets(storeH, archH, { root: rootH, write: false, key: hmacKey });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.archivedIds.sort(), ['T-DONE-1', 'T-DONE-2']);
  assert.equal(existsSync(archH), false);

  const resH = archiveCompletedTickets(storeH, archH, {
    root: rootH, write: true, authorized: true, key: hmacKey, expectedSnapshotHash: dry.expectedSnapshotHash,
  });
  assert.equal(resH.applied, true);
  assert.equal(resH.remainingCount, 1);
  const vH = verifyManifestForest(join(rootH, '.adlc'), { key: hmacKey, requireSignatures: true });
  assert.equal(vH.valid, true, vH.message);
  assert.equal(vH.signed, true);

  // 2. Ed25519 segmented mode with zero-secret verifyManifestForest
  const kp = generateEd25519KeyPair();
  const rootE = tmp(t, 'f08-arch-ed-');
  initGitRepo(rootE, 'feature/arch-ed');
  const adlcE = join(rootE, '.adlc');
  mkdirSync(segmentDirPath(adlcE), { recursive: true });
  writeFileSync(markerPath(adlcE), JSON.stringify({ format: MARKER_FORMAT, version: MARKER_VERSION, auth: 'keyed' }));
  writeFileSync(join(adlcE, ADMIN_PUB_FILENAME), kp.publicKey);

  const { store: storeE, archivePath: archE } = seedTickets(rootE, [
    { id: 'T-ED-1', title: 'Done Ed 1', completed: true },
    { id: 'T-ED-2', title: 'Open Ed 2', completed: false },
  ], { key: kp.privateKey, allowUnsigned: false });

  const resE = archiveCompletedTickets(storeE, archE, {
    root: rootE, write: true, authorized: true, key: kp.privateKey,
  });
  assert.equal(resE.applied, true);
  assert.deepEqual(resE.archivedIds, ['T-ED-1']);
  const vE = verifyManifestForest(adlcE, { key: null, requireSignatures: true });
  assert.equal(vE.valid, true, vE.message);
  assert.equal(vE.signed, true);
});

test('F08 archive: trust-root refusal before creating archive dir & trust-root stickiness after archiving last railed ticket', (t) => {
  const hmacKey = 'trust-root-archive-key';
  const root = tmp(t, 'f08-arch-trust-');
  writeFileSync(join(root, 'rail-file.mjs'), 'export const x = 1;\n');
  const { store, archivePath } = seedTickets(root, [
    { id: 'T-RAILED', title: 'Railed Done', rails: ['rail-file.mjs'], completed: true },
    { id: 'T-PLAIN', title: 'Plain Open', completed: false },
  ], { key: hmacKey, allowUnsigned: false });

  // Keyless write on railed store MUST refuse BEFORE creating .adlc/ticket-archive/
  assert.throws(
    () => archiveCompletedTickets(store, archivePath, { root, write: true, authorized: true, key: null, allowUnsigned: false }),
    (err) => err.code === 'MANIFEST_KEY_REQUIRED',
  );
  assert.equal(existsSync(archivePath), false, 'refused trust-root archive must leave zero filesystem footprint');

  // Signed archive succeeds and preserves trust-root stickiness even though active store has 0 railed tickets
  const res = archiveCompletedTickets(store, archivePath, { root, write: true, authorized: true, key: hmacKey });
  assert.equal(res.applied, true);
  assert.deepEqual(res.archivedIds, ['T-RAILED']);
  assert.equal(repoDeclaresRails(root, res.active.tickets), true, 'archiving last railed ticket must keep repoDeclaresRails true');
});

test('F08 archive: STALE_SNAPSHOT, ARCHIVE_COLLISION, UNSAFE_ARCHIVE_PATH, live & dangling symlink UNSAFE_STORE_PATH', (t) => {
  const root = tmp(t, 'f08-arch-guards-');
  const { store, archivePath } = seedTickets(root, [
    { id: 'T-C1', title: 'Done 1', completed: true },
    { id: 'T-C2', title: 'Done 2', completed: true },
  ]);

  // 1. STALE_SNAPSHOT on both dry-run and write
  assert.throws(
    () => archiveCompletedTickets(store, archivePath, { root, write: false, expectedSnapshotHash: '0'.repeat(64) }),
    (err) => err.code === 'STALE_SNAPSHOT',
  );
  assert.throws(
    () => archiveCompletedTickets(store, archivePath, { root, write: true, authorized: true, expectedSnapshotHash: '0'.repeat(64) }),
    (err) => err.code === 'STALE_SNAPSHOT',
  );

  // 2. Non-canonical archive path -> UNSAFE_ARCHIVE_PATH
  assert.throws(
    () => archiveCompletedTickets(store, join(root, 'other-archive'), { root, write: false }),
    (err) => err.code === 'UNSAFE_ARCHIVE_PATH',
  );

  // 3. Dangling symlink at .adlc/ticket-archive -> UNSAFE_STORE_PATH (not raw EEXIST!)
  const outsideMissing = join(tmp(t, 'f08-arch-dangling-'), 'does-not-exist');
  symlinkSync(outsideMissing, archivePath);
  assert.throws(
    () => archiveCompletedTickets(store, archivePath, { root, write: true, authorized: true, allowUnsigned: true }),
    (err) => err.code === 'UNSAFE_STORE_PATH',
  );
  assert.equal(existsSync(outsideMissing), false, 'dangling symlink target must never be created');

  // 4. Live symlink at .adlc/ticket-archive -> UNSAFE_STORE_PATH
  const rootLive = tmp(t, 'f08-arch-livesym-');
  const { store: storeLive, archivePath: archLive } = seedTickets(rootLive, [{ id: 'T-L1', title: 'Done', completed: true }]);
  const outsideReal = tmp(t, 'f08-arch-real-');
  symlinkSync(outsideReal, archLive);
  assert.throws(
    () => archiveCompletedTickets(storeLive, archLive, { root: rootLive, write: true, authorized: true, allowUnsigned: true }),
    (err) => err.code === 'UNSAFE_STORE_PATH',
  );
  assert.equal(existsSync(join(outsideReal, '.store.json')), false);

  // 5. ARCHIVE_COLLISION leaves active store untouched
  const rootCol = tmp(t, 'f08-arch-col-');
  const { store: storeCol, archivePath: archCol } = seedTickets(rootCol, [{ id: 'T-DUP', title: 'Done', completed: true }]);
  mkdirSync(archCol, { recursive: true });
  writeFileSync(join(archCol, '.store.json'), JSON.stringify(ARCHIVE_MANIFEST));
  writeFileSync(join(archCol, ticketFilename('T-DUP')), JSON.stringify({
    id: 'T-DUP',
    title: 'Existing',
    _adlcArchive: { version: 1, archivedAt: '2026-01-01T00:00:00.000Z', reason: 'completed', ticketHash: 'a'.repeat(64), sourceStoreHash: 'b'.repeat(64), sourceRevision: null },
  }));
  assert.throws(
    () => archiveCompletedTickets(storeCol, archCol, { root: rootCol, write: true, authorized: true, allowUnsigned: true }),
    (err) => err.code === 'ARCHIVE_COLLISION',
  );
  assert.ok(storeCol.load().get('T-DUP'), 'active store must remain untouched after ARCHIVE_COLLISION');
});

test('F08 archive: forward crash recovery, key contract hermeticity, and restoreTicket round-trip', (t) => {
  const hmacKey = 'recover-archive-key';
  const root = tmp(t, 'f08-arch-recover-');
  const { store, archivePath } = seedTickets(root, [
    { id: 'T-R1', title: 'Recover 1', completed: true },
    { id: 'T-R2', title: 'Recover 2', completed: true },
    { id: 'T-R3', title: 'Open 3', completed: false },
  ], { key: hmacKey, allowUnsigned: false });

  // Invalid key '' throws TypeError side-effect-free on both dry-run and write even with ambient env
  const prevEnv = process.env.ADLC_MANIFEST_KEY;
  try {
    process.env.ADLC_MANIFEST_KEY = 'ambient-leak';
    assert.throws(() => archiveCompletedTickets(store, archivePath, { root, write: false, key: '' }), TypeError);
    assert.throws(() => archiveCompletedTickets(store, archivePath, { root, write: true, authorized: true, key: '' }), TypeError);
    assert.equal(existsSync(archivePath), false);
  } finally {
    if (prevEnv === undefined) delete process.env.ADLC_MANIFEST_KEY;
    else process.env.ADLC_MANIFEST_KEY = prevEnv;
  }

  // Mid-batch crash at operation-applied:2, then forward recovery (`direction: 'complete'`)
  assert.throws(
    () => archiveCompletedTickets(store, archivePath, {
      root,
      write: true,
      authorized: true,
      key: hmacKey,
      faultInjector: (step) => { if (step === 'operation-applied:2') throw new Error('injected-mid-batch-crash'); },
    }),
    /injected-mid-batch-crash/,
  );
  const pending = pendingTransactions(root);
  assert.equal(pending.length, 1);

  const recovered = recoverDirectoryTransaction(store, pending[0], { root, direction: 'complete', key: hmacKey });
  assert.equal(recovered.tickets.length, 1);
  assert.ok(recovered.get('T-R3'));
  assert.equal(pendingTransactions(root).length, 0);

  // Restore round-trip verifies _adlcArchive.ticketHash integrity
  const restored = restoreTicket(store, archivePath, 'T-R1', { root, authorized: true, key: hmacKey });
  assert.equal(restored.ticket.id, 'T-R1');
  assert.equal(restored.ticket.title, 'Recover 1');
  assert.ok(restored.active.get('T-R1'));
  assert.equal(verifyManifestForest(join(root, '.adlc'), { key: hmacKey, requireSignatures: true }).valid, true);
});

test('F08 Iter 3 archive: injecting __proto__ into archived ticket fails ticketHash & restoreTicket with ARCHIVE_HASH_MISMATCH', (t) => {
  const hmacKey = 'archive-proto-key';
  const root = tmp(t, 'f08-arch-proto-');
  const { store, archivePath } = seedTickets(root, [
    { id: 'T-PROTO-1', title: 'Archived Ticket', completed: true },
  ], { key: hmacKey, allowUnsigned: false });

  const res = archiveCompletedTickets(store, archivePath, {
    root, write: true, authorized: true, key: hmacKey,
  });
  assert.equal(res.applied, true);

  const archivedFile = join(archivePath, ticketFilename('T-PROTO-1'));
  const originalJson = readFileSync(archivedFile, 'utf8');
  const injectedJson = originalJson.replace('"title": "Archived Ticket"', '"title": "Archived Ticket",\n  "__proto__": { "forged": true }');
  assert.notEqual(injectedJson, originalJson);

  // ticketHash distinguishes the injected "__proto__" key
  const origObj = JSON.parse(originalJson);
  const injObj = JSON.parse(injectedJson);
  delete origObj._adlcArchive;
  delete injObj._adlcArchive;
  assert.notEqual(ticketHash(injObj), ticketHash(origObj));

  writeFileSync(archivedFile, injectedJson);
  assert.throws(
    () => restoreTicket(store, archivePath, 'T-PROTO-1', { root, authorized: true, key: hmacKey }),
    (err) => err.code === 'ARCHIVE_HASH_MISMATCH',
  );
  assert.equal(store.load().get('T-PROTO-1'), undefined);
});

