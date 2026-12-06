import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { ADLC_DIR, ledgerPath, sha256, withLedgerLock } from '@adlc/core';
import {
  ADMIN_PUB_FILENAME,
  SIG_ALG_ED25519,
  assertEd25519KeyMatchesAdminPub,
  isEd25519PrivateKey,
  readAdminPublicKey,
  signEntry,
  verifyEntrySig,
} from './sign.mjs';
import { verify } from './verify.mjs';
import { isSegmentedRepo } from './lineage.mjs';
import { validateKeyParam } from '@adlc/tickets/lib/key-contract.mjs';

/**
 * Which ledger a repair may rewrite.
 *
 * In a segmented (forest) repository the root ledger is FROZEN: every segment's
 * first entry carries `anchor: { segment: 'root', seq, lineHash }` bound to the
 * exact raw bytes of one root line, so renumbering or re-serialising root makes
 * every anchor mismatch and turns a one-line break into a forest-wide
 * invalidation (#651). The same `isSegmentedRepo` guard every other write path
 * in this package consults decides it here; a read of the activation state only,
 * nothing is created or written.
 *
 * @param {string} [dir]  ledger directory (default ADLC_DIR)
 * @returns {'root'|'forest-refused'}
 */
export function repairTarget(dir = ADLC_DIR) {
  return isSegmentedRepo(dir) ? 'forest-refused' : 'root';
}

const FOREST_REFUSAL =
  'repair-chain refuses to rewrite the frozen root of a segmented repository: every segment anchors to '
  + "root's exact bytes, so rechaining root would invalidate every anchor in the forest; use migrate-branch "
  + 'or adopt, the forest-mode tools, instead';

const RESERVED = new Set(['seq', 'prev', 'sig', 'sigVersion', 'sigAlg']);

function payloadFrom(entry) {
  return Object.fromEntries(Object.entries(entry).filter(([key]) => !RESERVED.has(key)));
}

function chainPayloads(payloads, key) {
  let previousRaw = null;
  return payloads.map((payload, index) => {
    const normalized = {
      ...payload,
      gate: payload.gate ?? payload.type ?? 'evidence',
      ts: payload.ts ?? new Date().toISOString(),
      files: payload.files ?? {},
    };
    const entry = {
      seq: index + 1,
      ...normalized,
      prev: previousRaw === null ? null : sha256(previousRaw),
    };
    if (key) {
      entry.sigVersion = 2;
      if (isEd25519PrivateKey(key)) {
        entry.sigAlg = SIG_ALG_ED25519;
      }
      entry.sig = signEntry(key, entry);
    }
    previousRaw = JSON.stringify(entry);
    return entry;
  });
}

function durableWrite(path, content) {
  const descriptor = openSync(path, 'wx');
  try {
    writeFileSync(descriptor, content);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export function repairChain({
  dir = ADLC_DIR,
  reason,
  write = false,
  attestUnsigned = false,
  key: keyParam,
} = {}) {
  // FIRST, before a key is validated, a reason is read, or a byte is touched:
  // the forest refusal (#651). Dry-run and --write alike.
  if (repairTarget(dir) === 'forest-refused') throw new Error(FOREST_REFUSAL);
  const providedKey = validateKeyParam(keyParam);
  if (typeof reason !== 'string' || reason.trim().length < 8) {
    throw new Error('repair reason must be at least 8 characters');
  }
  const path = ledgerPath('manifest', dir);
  if (!existsSync(path)) throw new Error(`manifest does not exist: ${path}`);
  const original = readFileSync(path, 'utf8');
  const sourceLines = original
    .split('\n')
    .map((line, index) => ({ line, lineNo: index + 1 }))
    .filter(({ line }) => line.trim() !== '');
  const entries = sourceLines.map(({ line, lineNo }) => {
    try { return JSON.parse(line); }
    catch (err) { throw new Error(`manifest line ${lineNo} is malformed: ${err.message}`); }
  });
  const adminPub = readAdminPublicKey(dir);
  if (adminPub.status === 'error') {
    throw new Error(`${ADMIN_PUB_FILENAME}: ${adminPub.reason}`);
  }
  assertEd25519KeyMatchesAdminPub(dir, providedKey);
  const integrity = verify(dir, { key: providedKey, publicKey: adminPub.publicKey });
  if (integrity.valid) throw new Error('manifest chain is already valid; repair refused');
  const invalidEntryIndex = entries.findIndex(
    (entry) => !entry || typeof entry !== 'object' || Array.isArray(entry),
  );
  if (invalidEntryIndex !== -1) {
    throw new Error(`manifest line ${sourceLines[invalidEntryIndex].lineNo} must contain an entry object`);
  }
  const key = providedKey;
  const unsignedLines = sourceLines
    .filter((_, index) => typeof entries[index]?.sig !== 'string')
    .map(({ lineNo }) => lineNo);
  if (attestUnsigned && !key) {
    throw new Error('--attest-unsigned requires ADLC_MANIFEST_KEY');
  }
  if (!key && entries.some((entry) => typeof entry.sig === 'string')) {
    throw new Error('manifest contains signed entries; configure ADLC_MANIFEST_KEY before repair');
  }
  if (key) {
    if (!isEd25519PrivateKey(key) && entries.some((entry) => entry.sigAlg === SIG_ALG_ED25519)) {
      throw new Error(
        'manifest contains Ed25519 entries; refusing to downgrade to HMAC during repair — configure ADLC_MANIFEST_PRIVATE_KEY',
      );
    }
    const invalidSignedIndex = entries.findIndex(
      (entry) => typeof entry.sig === 'string' && !verifyEntrySig(key, entry, { publicKey: adminPub.publicKey }),
    );
    if (invalidSignedIndex !== -1) {
      throw new Error(
        `manifest signature at line ${invalidSignedIndex + 1} does not match ADLC_MANIFEST_KEY; repair refused`,
      );
    }
    if (unsignedLines.length > 0 && !attestUnsigned) {
      throw new Error(
        `manifest contains ${unsignedLines.length} unsigned entr${unsignedLines.length === 1 ? 'y' : 'ies'}; ` +
        'repair would cryptographically attest them; rerun with --attest-unsigned after reviewing the backup',
      );
    }
  }
  const originalHash = sha256(original);
  const backup = `${path}.pre-repair-${originalHash.slice(0, 16)}.bak`;
  const repair = {
    type: 'manifest-chain-repair',
    ts: new Date().toISOString(),
    reason: reason.trim(),
    originalHash,
    originalEntries: entries.length,
    backup,
    newlySignedEntries: key ? unsignedLines.length : 0,
    newlySignedLines: key ? unsignedLines : [],
  };
  const repaired = chainPayloads([...entries.map(payloadFrom), repair], key);
  const output = `${repaired.map((entry) => JSON.stringify(entry)).join('\n')}\n`;
  const result = {
    ok: true,
    write,
    path,
    backup,
    originalHash,
    originalEntries: entries.length,
    repairedEntries: repaired.length,
    newlySignedEntries: repair.newlySignedEntries,
    newlySignedLines: repair.newlySignedLines,
  };
  if (!write) return result;

  mkdirSync(dirname(path), { recursive: true });
  return withLedgerLock(path, () => {
    assertEd25519KeyMatchesAdminPub(dir, providedKey);
    const current = readFileSync(path, 'utf8');
    if (sha256(current) !== originalHash) {
      throw new Error('manifest changed after repair planning; retry from fresh state');
    }
    if (existsSync(backup)) {
      if (readFileSync(backup, 'utf8') !== original) {
        throw new Error(`repair backup exists with different content: ${backup}`);
      }
    } else {
      durableWrite(backup, original);
    }

    const temporary = `${path}.repair-${process.pid}-${randomUUID()}`;
    try {
      durableWrite(temporary, output);
      renameSync(temporary, path);
      if (process.platform !== 'win32') {
        const directory = openSync(dirname(path), 'r');
        try { fsyncSync(directory); }
        finally { closeSync(directory); }
      }
    } finally {
      try { unlinkSync(temporary); } catch {}
    }
    return result;
  });
}
