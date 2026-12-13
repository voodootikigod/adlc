import { sha256 } from '@adlc/core';
import { appendManifestEntry } from '@adlc/gate-manifest';
// Scoped to root + this checkout's own segment: `latestP5Entry`'s `.at(-1)`
// below is a chronology claim, and only this chain can carry one. See
// own-chain.mjs.
import { readOwnManifestChain } from '@adlc/gate-manifest/lib/own-chain.mjs';
import { normalizeManifestDirAndCwd } from '@adlc/gate-manifest/lib/lineage.mjs';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import {
  historicalTranscriptIntegrityErrors,
  isEvidencePath,
  latestP5Entry,
  latestP5Revision,
  manifestArtifactPaths,
  p5ReviewPacketPaths,
  p5TranscriptPaths,
  resolveLiveP5WorktreeRevision,
  reviewPacketIntegrityErrors,
  staleTicketDefinitionError,
  ticketDefinitionBinding,
  transcriptIntegrityErrors,
} from './p5-evidence.mjs';

function now() {
  return new Date().toISOString();
}

function isInsideCwd(cwd, absolute) {
  const rel = relative(cwd, absolute).replaceAll('\\', '/');
  return rel !== '' && !rel.startsWith('../') && rel !== '..';
}

function validateInWorktreeEvidencePath(cwd, label, path) {
  const absolute = resolve(cwd, path);
  if (isInsideCwd(cwd, absolute) && !isEvidencePath(cwd, absolute)) {
    return `${label} inside the worktree must live under .adlc/ or .omo/evidence/: ${path}`;
  }
  return null;
}

function readRegularNoFollow(filePath, label, rawPath) {
  const flags = constants.O_NOFOLLOW ? constants.O_RDONLY | constants.O_NOFOLLOW : constants.O_RDONLY;
  let fd;
  try {
    fd = openSync(filePath, flags);
  } catch (err) {
    if (err.code === 'ELOOP') return `${label} must not be a symlink: ${rawPath}`;
    throw err;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return `${label} is not a file: ${rawPath}`;
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function recordAcceptancePacket({
  key,
  dir = '.adlc',
  ticket,
  packet,
  before,
  after,
  revision,
  cwd = process.cwd(),
} = {}) {
  const { dir: normalizedDir, cwd: normalizedCwd } = normalizeManifestDirAndCwd(dir, { cwd });
  const errors = [];
  if (!ticket) errors.push('ticket is required for P6 acceptance evidence');
  if (!packet) errors.push('packet is required for P6 acceptance evidence');

  let packetPath;
  let packetHash;
  const artifactPaths = [];
  const artifactHashes = [];
  for (const artifact of [before, after].filter(Boolean)) {
    const error = validateInWorktreeEvidencePath(normalizedCwd, 'artifact', artifact);
    if (error) errors.push(error);
    const artifactPath = resolve(normalizedCwd, artifact);
    try {
      const content = readRegularNoFollow(artifactPath, 'artifact', artifact);
      if (typeof content === 'string') errors.push(content);
      else artifactHashes.push({ path: artifactPath, hash: sha256(content) });
    } catch (err) {
      errors.push(`artifact cannot be read: ${artifact}: ${err.message}`);
    }
    artifactPaths.push(artifactPath);
  }
  if (packet) {
    const pathError = validateInWorktreeEvidencePath(normalizedCwd, 'packet', packet);
    if (pathError) errors.push(pathError);
    try {
      packetPath = resolve(normalizedCwd, packet);
      const content = readRegularNoFollow(packetPath, 'packet', packet);
      if (typeof content === 'string') {
        errors.push(content);
      } else {
        const text = content.toString('utf8').trim();
        const isJsonExt = packet.toLowerCase().endsWith('.json');
        if (text.length === 0) {
          errors.push(`packet is empty: ${packet}`);
        } else if (isJsonExt || text.startsWith('{') || text.startsWith('[')) {
          try {
            const parsed = JSON.parse(text);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
              errors.push(`packet JSON must be a non-empty object: ${packet}`);
            }
          } catch {
            if (isJsonExt) errors.push(`packet is not valid JSON: ${packet}`);
          }
        }
        packetHash = sha256(content);
      }
    } catch (err) {
      errors.push(`packet cannot be read: ${packet}: ${err.message}`);
    }
  }

  const { entries, identityError } = readOwnManifestChain(normalizedDir, { cwd: normalizedCwd });
  if (identityError) errors.push(identityError);
  const p5Revision = latestP5Revision(entries, ticket);
  const assertedP5Entry = latestP5Entry(entries, ticket, revision ?? p5Revision);
  if (ticket && !assertedP5Entry) {
    errors.push(revision
      ? `P5 evidence is missing: no p5-complete for ticket ${ticket} at ${revision}`
      : `P5 evidence is missing: no p5-complete for ticket ${ticket}`);
  }
  const transcriptPaths = p5TranscriptPaths(assertedP5Entry, normalizedCwd);
  const reviewPacketPaths = p5ReviewPacketPaths(assertedP5Entry, normalizedCwd);
  const p5TicketHash = assertedP5Entry?.ticketHash ?? null;
  const currentBinding = assertedP5Entry ? ticketDefinitionBinding(normalizedCwd, ticket, normalizedDir) : null;
  const currentTicketHash = currentBinding?.ticketHash ?? null;
  const ticketStaleError = assertedP5Entry
    ? staleTicketDefinitionError(p5TicketHash, currentTicketHash)
    : null;
  errors.push(...transcriptIntegrityErrors(assertedP5Entry, normalizedCwd));
  errors.push(...reviewPacketIntegrityErrors(assertedP5Entry, assertedP5Entry?.revision, normalizedCwd));
  errors.push(...historicalTranscriptIntegrityErrors(entries, assertedP5Entry, ticket, normalizedCwd));
  const ignorePaths = packetPath
    ? [...manifestArtifactPaths(normalizedCwd, normalizedDir), ...transcriptPaths, ...reviewPacketPaths, ...artifactPaths, packetPath]
    : [...manifestArtifactPaths(normalizedCwd, normalizedDir), ...transcriptPaths, ...reviewPacketPaths, ...artifactPaths];
  const recordedP5Revision = assertedP5Entry?.revision ?? p5Revision;
  const liveWorktreeRevision = resolveLiveP5WorktreeRevision({
    cwd: normalizedCwd,
    explicitRevision: revision,
    recordedP5Revision,
    ignorePaths,
  });
  const assertedRevision = revision ?? p5Revision;
  if (!revision && assertedRevision && !liveWorktreeRevision) {
    errors.push(`current worktree revision could not be resolved while P5 evidence exists at ${assertedRevision}`);
  }
  if (!revision && assertedRevision && liveWorktreeRevision && assertedRevision !== liveWorktreeRevision) {
    errors.push(`P5 evidence is stale: recorded ${assertedRevision}, current worktree is ${liveWorktreeRevision}`);
  }
  if (ticketStaleError) {
    errors.push(ticketStaleError);
  }
  const resolvedRevision = assertedRevision ?? liveWorktreeRevision;
  if (!resolvedRevision) errors.push('revision could not be resolved; pass --revision or run inside a git worktree');
  if (errors.length > 0) return { ok: false, exitCode: 1, errors };

  appendManifestEntry({
    ts: now(),
    type: 'p6-acceptance-packet',
    ticket,
    revision: resolvedRevision,
    packet: packetPath,
    packetHash,
    artifactPaths,
    artifactHashes,
    ticketHash: currentBinding.ticketHash,
    storeHash: currentBinding.storeHash,
    bindingScope: 'ticket',
  }, normalizedDir, { cwd: normalizedCwd, key });

  return {
    ok: true,
    exitCode: 0,
    ticket,
    revision: resolvedRevision,
    packet: packetPath,
    packetHash,
    artifactPaths,
    artifactHashes,
    ticketHash: currentBinding.ticketHash,
    storeHash: currentBinding.storeHash,
    bindingScope: 'ticket',
  };
}
