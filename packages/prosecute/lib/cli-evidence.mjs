// cli-evidence.mjs — evidence path safety, trusted admin.pub loading, and
// canonical ticket-table parsing for `adlc-prosecute`.

import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { opError } from '@adlc/core';
import { detectTicketStore } from '@adlc/tickets';
import { ADMIN_PUB_FILENAME, readAdminPublicKey } from '@adlc/gate-manifest/lib/sign.mjs';

export function resolveTrustedPublicKey(trustedDir) {
  if (!trustedDir) return null;
  const res = readAdminPublicKey(trustedDir);
  if (res.status === 'error') {
    opError(`${ADMIN_PUB_FILENAME} in ${trustedDir}: ${res.reason}`);
  }
  return res.publicKey;
}

export function assertSafeEvidencePath(rawPath, cwd, dir) {
  if (typeof rawPath !== 'string' || rawPath === '') return;
  const abs = resolve(cwd, rawPath);
  try {
    if (lstatSync(abs).isSymbolicLink()) opError(`evidence path must not be a symlink: ${rawPath}`);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const realCwd = realpathSync(cwd);
  const realAbs = existsSync(abs) ? realpathSync(abs) : resolve(realCwd, relative(cwd, abs));
  const rel = relative(realCwd, realAbs).replaceAll('\\', '/');
  if (rel === '' || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return;
  const ledger = relative(cwd, resolve(cwd, dir || '.adlc')).replaceAll('\\', '/');
  const inLedger = ledger !== '' && ledger !== '..' && !ledger.startsWith('../') && rel.startsWith(`${ledger}/`);
  if (rel.startsWith('.adlc/') || rel.startsWith('.omo/evidence/') || inLedger) return;
  opError(`in-repository evidence path must live under .adlc/ or .omo/evidence/: ${rawPath}`);
}

export function assertSafeInputArtifacts(input, inputPath, cwd, dir) {
  assertSafeEvidencePath(inputPath, cwd, dir);
  assertSafeEvidencePath(input?.provenance?.transcript, cwd, dir);
  assertSafeEvidencePath(input?.review_packet?.prompt, cwd, dir);
  assertSafeEvidencePath(input?.review_packet?.inputs, cwd, dir);
}

export function readTicketArray(path) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw new Error(`ticket table ${path} exists but cannot be read for tiering: ${err.message}`);
  }
  return parseTicketTable(raw, path);
}

export function parseTicketTable(raw, path) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`ticket table ${path} is not valid JSON — tiering cannot proceed: ${err.message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`ticket table ${path} does not contain a JSON object — tiering cannot proceed`);
  }
  if (!('tickets' in parsed)) return [];
  if (!Array.isArray(parsed.tickets)) {
    throw new Error(`ticket table ${path} has a non-array \`tickets\` field — tiering cannot proceed`);
  }
  return parsed.tickets;
}

export function isInsideRepo(root, resolvedDir) {
  const rel = relative(root, resolvedDir);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function readCanonicalTickets(root) {
  try {
    return detectTicketStore({ root, env: {} }).load().mutableTickets();
  } catch (err) {
    if (err.code === 'STORE_NOT_FOUND') return [];
    throw new Error(`canonical ticket store under ${root} exists but cannot be read for tiering: ${err.message}`);
  }
}
