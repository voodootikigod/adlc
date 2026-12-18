import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ARCHIVE_DIRECTORY, ARCHIVE_MANIFEST } from './constants.mjs';
import { prettyCanonicalJson, sha256, ticketHash } from './canonical.mjs';
import { conflict, invalid, policy } from './errors.mjs';
import { ticketFilename } from './filename.mjs';
import { acquireTicketLock, releaseTicketLock } from './lock.mjs';
import { DirectoryTicketStore } from './stores/directory.mjs';
import { applyDirectoryTransaction } from './transaction.mjs';
import { durableMkdir, durableWrite } from './durability.mjs';
import { validateKeyParam } from './key-contract.mjs';
import { assertSignableTrustRootWrite } from './trust-root.mjs';

function validateArchivePath(root, path) {
  const expected = resolve(root, ARCHIVE_DIRECTORY);
  if (resolve(path) !== expected) throw invalid('UNSAFE_ARCHIVE_PATH', `archive path must be ${expected}`);
}

function ensureArchive(path) {
  let stat = null;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
    throw invalid('UNSAFE_STORE_PATH', `${path} must be a real directory`);
  }
  if (!existsSync(path)) {
    durableMkdir(path);
    durableWrite(join(path, '.store.json'), prettyCanonicalJson(ARCHIVE_MANIFEST));
  }
  const store = new DirectoryTicketStore(path, { archive: true });
  store.load();
  return store;
}

export function archiveTicket(activeStore, archivePath, id, { expectedSnapshotHash, reason = 'completed', sourceRevision = null, root = '.', authorized = false, faultInjector = null, key = null, allowUnsigned = false } = {}) {
  key = validateKeyParam(key);
  if (!authorized) throw policy('AUTHORIZATION_REQUIRED', 'archiving requires explicit authorization');
  validateArchivePath(root, archivePath);
  const lock = acquireTicketLock(root, { command: 'ticket:archive' });
  try {
    const active = activeStore.load();
    if (expectedSnapshotHash && active.hash !== expectedSnapshotHash) throw conflict('STALE_SNAPSHOT', 'active store changed before archive');
    // Ahead of ensureArchive below, not just ahead of the transaction: the
    // transaction's own check would refuse a keyless write to a trust root only
    // AFTER this function had already created .adlc/ticket-archive/.store.json,
    // leaving a refused operation with a filesystem footprint. "Refusing before
    // the write" has to mean the whole operation, not just the store.
    assertSignableTrustRootWrite(active.tickets, { key, allowUnsigned, root });
    const ticket = active.get(id);
    if (!ticket) throw invalid('TICKET_NOT_FOUND', `ticket not found: ${id}`);
    const inbound = active.tickets.filter((item) => item.id !== id && (item.edges ?? []).some((edge) => edge.to === id));
    if (inbound.length) throw policy('ARCHIVE_INBOUND_EDGE', `${id} is referenced by ${inbound.map((item) => item.id).join(', ')}`);
    ensureArchive(archivePath);
    const target = join(archivePath, ticketFilename(id));
    if (existsSync(target)) throw conflict('ARCHIVE_COLLISION', `archive already contains ${id}`);
    const archived = { ...JSON.parse(JSON.stringify(ticket)), _adlcArchive: { version: 1, archivedAt: new Date().toISOString(), reason, ticketHash: ticketHash(ticket), sourceStoreHash: active.hash, sourceRevision } };
    const remaining = active.mutableTickets().filter((item) => item.id !== id);
    const updated = applyDirectoryTransaction(activeStore, remaining, {
      key,
      allowUnsigned,
      expectedSnapshotHash: active.hash,
      operation: 'archive',
      evidenceRequired: true,
      ticketId: id,
      root,
      lock,
      faultInjector,
      auxiliaryOperations: [{ action: 'write', path: target, content: prettyCanonicalJson(archived), mustBeAbsent: true }],
      verify: () => {
        const archivedSnapshot = new DirectoryTicketStore(archivePath, { archive: true }).load();
        if (!archivedSnapshot.get(id)) throw invalid('TRANSACTION_VERIFY_FAILED', `archive transaction did not materialize ${id}`);
      },
    });
    return { active: updated, archived };
  } catch (error) {
    // Duplicate-before-removal is a detectable, recoverable failure shape; never remove
    // the archive copy here if the tracked write may have partially applied.
    throw error;
  } finally { releaseTicketLock(lock); }
}

export function restoreTicket(activeStore, archivePath, id, { expectedSnapshotHash, root = '.', authorized = false, faultInjector = null, key = null, allowUnsigned = false } = {}) {
  key = validateKeyParam(key);
  if (!authorized) throw policy('AUTHORIZATION_REQUIRED', 'restore requires explicit authorization');
  validateArchivePath(root, archivePath);
  const lock = acquireTicketLock(root, { command: 'ticket:restore' });
  try {
    const active = activeStore.load();
    if (expectedSnapshotHash && active.hash !== expectedSnapshotHash) throw conflict('STALE_SNAPSHOT', 'active store changed before restore');
    if (active.get(id)) throw conflict('TICKET_EXISTS', `active store already contains ${id}`);
    const archiveStore = new DirectoryTicketStore(archivePath, { archive: true });
    archiveStore.load();
    const source = join(archivePath, ticketFilename(id));
    if (!existsSync(source)) throw invalid('TICKET_NOT_FOUND', `archived ticket not found: ${id}`);
    const sourceText = readFileSync(source, 'utf8');
    const archived = JSON.parse(sourceText);
    const metadata = archived._adlcArchive;
    const ticket = { ...archived };
    delete ticket._adlcArchive;
    if (!metadata || ticketHash(ticket) !== metadata.ticketHash) throw invalid('ARCHIVE_HASH_MISMATCH', `archived ticket ${id} does not match recorded hash`);
    const restored = applyDirectoryTransaction(activeStore, [...active.mutableTickets(), ticket], {
      key,
      allowUnsigned,
      expectedSnapshotHash: active.hash,
      operation: 'restore',
      evidenceRequired: true,
      ticketId: id,
      root,
      lock,
      faultInjector,
      auxiliaryOperations: [{ action: 'delete', path: source, mustExist: true, expectedBeforeHash: sha256(sourceText) }],
      verify: () => {
        if (existsSync(source)) throw invalid('TRANSACTION_VERIFY_FAILED', `restore transaction did not remove archived ${id}`);
      },
    });
    return { active: restored, ticket };
  } finally { releaseTicketLock(lock); }
}

function partitionCompletedTickets(active) {
  const kept = new Set(active.tickets.filter((item) => item.completed !== true).map((item) => item.id));
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of active.tickets) {
      if (!kept.has(item.id)) continue;
      for (const edge of item.edges ?? []) {
        if (!kept.has(edge.to)) {
          kept.add(edge.to);
          changed = true;
        }
      }
    }
  }
  const archivable = [];
  const skippedIds = [];
  for (const item of active.tickets) {
    if (item.completed !== true) continue;
    if (kept.has(item.id)) {
      const referencedBy = active.tickets
        .filter((other) => kept.has(other.id) && other.id !== item.id && (other.edges ?? []).some((edge) => edge.to === item.id))
        .map((other) => other.id);
      skippedIds.push({ id: item.id, reason: 'inbound-active-edge', referencedBy });
    } else {
      archivable.push(item);
    }
  }
  return { archivable, skippedIds };
}

export function archiveCompletedTickets(activeStore, archivePath, { expectedSnapshotHash, reason = 'completed', sourceRevision = null, root = '.', authorized = false, write = false, faultInjector = null, key = null, allowUnsigned = false } = {}) {
  key = validateKeyParam(key);
  validateArchivePath(root, archivePath);
  if (!write) {
    const active = activeStore.load();
    if (expectedSnapshotHash && active.hash !== expectedSnapshotHash) throw conflict('STALE_SNAPSHOT', 'active store changed before archive');
    const { archivable, skippedIds } = partitionCompletedTickets(active);
    return {
      dryRun: true,
      archivedIds: archivable.map((item) => item.id),
      skippedIds,
      remainingCount: active.tickets.length - archivable.length,
      expectedSnapshotHash: active.hash,
    };
  }
  if (!authorized) throw policy('AUTHORIZATION_REQUIRED', 'archiving requires explicit authorization');
  const lock = acquireTicketLock(root, { command: 'ticket:archive-batch' });
  try {
    const active = activeStore.load();
    if (expectedSnapshotHash && active.hash !== expectedSnapshotHash) throw conflict('STALE_SNAPSHOT', 'active store changed before archive');
    const { archivable, skippedIds } = partitionCompletedTickets(active);
    const archivedIds = archivable.map((item) => item.id);
    if (archivable.length === 0) {
      return {
        dryRun: false,
        applied: false,
        archivedIds: [],
        skippedIds,
        remainingCount: active.tickets.length,
        storeHash: active.hash,
        active,
      };
    }
    assertSignableTrustRootWrite(active.tickets, { key, allowUnsigned, root });
    ensureArchive(archivePath);
    const archivedAt = new Date().toISOString();
    const auxiliaryOperations = [];
    for (const ticket of archivable) {
      const target = join(archivePath, ticketFilename(ticket.id));
      if (existsSync(target)) throw conflict('ARCHIVE_COLLISION', `archive already contains ${ticket.id}`);
      const archived = {
        ...JSON.parse(JSON.stringify(ticket)),
        _adlcArchive: { version: 1, archivedAt, reason, ticketHash: ticketHash(ticket), sourceStoreHash: active.hash, sourceRevision },
      };
      auxiliaryOperations.push({ action: 'write', path: target, content: prettyCanonicalJson(archived), mustBeAbsent: true });
    }
    const archivedIdSet = new Set(archivedIds);
    const remaining = active.mutableTickets().filter((item) => !archivedIdSet.has(item.id));
    const updated = applyDirectoryTransaction(activeStore, remaining, {
      key,
      allowUnsigned,
      expectedSnapshotHash: active.hash,
      operation: 'archive',
      evidenceRequired: true,
      ticketId: null,
      root,
      lock,
      faultInjector,
      auxiliaryOperations,
      verify: () => {
        const archivedSnapshot = new DirectoryTicketStore(archivePath, { archive: true }).load();
        for (const id of archivedIds) {
          if (!archivedSnapshot.get(id)) throw invalid('TRANSACTION_VERIFY_FAILED', `archive transaction did not materialize ${id}`);
        }
      },
    });
    return {
      dryRun: false,
      applied: true,
      archivedIds,
      skippedIds,
      remainingCount: updated.tickets.length,
      storeHash: updated.hash,
      active: updated,
    };
  } finally { releaseTicketLock(lock); }
}
