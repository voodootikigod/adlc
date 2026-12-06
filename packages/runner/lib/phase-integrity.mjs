// phase-integrity.mjs — P4/P5/P6 evidence integrity validators and re-exports
// from p1-p3-integrity.mjs so all runner modules remain < 400 lines.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { findingIdentity as coreFindingIdentity, hashFiles, sha256 } from '@adlc/core';
import {
  entryType,
  isEvidencePath,
  matchesRevision,
  matchesTicket,
  reviewPacketIntegrityErrors,
} from './p5-evidence.mjs';
import {
  CURRENT_COLDSTART_CAP,
  LEGACY_COLDSTART_CAP,
  coldstartIntegrityErrors,
  entryEffectiveDry,
  entryEffectiveRevision,
  freshContextIntegrityErrors,
  hollowTestIntegrityErrors,
  matchesEffectiveRevision,
  parallaxIntegrityErrors,
  railAuditIntegrityErrors,
  serializeTicketForColdstart,
} from './p1-p3-integrity.mjs';

export {
  CURRENT_COLDSTART_CAP,
  LEGACY_COLDSTART_CAP,
  coldstartIntegrityErrors,
  entryEffectiveDry,
  entryEffectiveRevision,
  freshContextIntegrityErrors,
  hollowTestIntegrityErrors,
  matchesEffectiveRevision,
  parallaxIntegrityErrors,
  railAuditIntegrityErrors,
  serializeTicketForColdstart,
};

export const P5_EPOCH_TYPES = new Set([
  'p5-pass-completed',
  'p5-dry-pass',
  'p5-finding-verified',
  'p5-finding-needs-human',
  'p5-finding-kill-refuted',
  'p5-finding-killed',
  'p5-complete',
]);

function findingObject(entry) {
  return entry?.finding ?? entry?.data?.finding;
}

function findingId(entry) {
  const f = findingObject(entry);
  return typeof f?.id === 'string' && f.id.length > 0 ? f.id : null;
}

function entryFindingIdentity(entry) {
  return coreFindingIdentity(findingObject(entry));
}

export function openP5FindingErrors(entries, ticket, revision, completionIndex) {
  const openTypes = new Set(['p5-finding-verified', 'p5-finding-needs-human', 'p5-finding-kill-refuted']);
  const errors = [];
  entries.forEach((entry, index) => {
    const type = entryType(entry);
    if (!openTypes.has(type) || !matchesTicket(entry, ticket) || !matchesEffectiveRevision(entry, revision)) return;
    const id = findingId(entry);
    if (!id) {
      errors.push(`P5 evidence is contradictory: unresolved ${type} without finding.id`);
      return;
    }
    const identity = entryFindingIdentity(entry);
    const killedBeforeCompletion = entries.slice(index + 1, completionIndex).some((candidate) =>
      entryType(candidate) === 'p5-finding-killed' &&
      matchesTicket(candidate, ticket) &&
      matchesEffectiveRevision(candidate, revision) &&
      entryFindingIdentity(candidate) === identity,
    );
    if (!killedBeforeCompletion) {
      errors.push(`P5 evidence is contradictory: unresolved ${type} ${id}`);
    }
  });
  return errors;
}

export function p5CompletionIntegrityErrors(entries, entry, ticket, revision, cwd = process.cwd()) {
  if (!entry) return [];
  const errors = [];
  const dryLenses = Array.isArray(entry.dryLenses) ? new Set(entry.dryLenses.filter((lens) => typeof lens === 'string' && lens)) : new Set();
  if (!entry.provenance || typeof entry.provenance !== 'object') {
    errors.push('P5 evidence is incomplete: p5-complete missing provenance');
  } else {
    if (typeof entry.provenance.reviewer !== 'string' || entry.provenance.reviewer.length === 0) {
      errors.push('P5 evidence is incomplete: p5-complete missing provenance.reviewer');
    }
    if (typeof entry.provenance.command !== 'string' || entry.provenance.command.length === 0) {
      errors.push('P5 evidence is incomplete: p5-complete missing provenance.command');
    }
  }
  if (!entry.transcript?.path || !entry.transcript?.hash) {
    errors.push('P5 evidence is incomplete: p5-complete missing transcript path/hash');
  }
  errors.push(...reviewPacketIntegrityErrors(entry, revision, cwd));
  if (!Number.isInteger(entry.consecutiveDry) || entry.consecutiveDry < 2) {
    errors.push('P5 evidence is incomplete: p5-complete requires consecutiveDry >= 2');
  }
  if (dryLenses.size < 3) {
    errors.push('P5 evidence is incomplete: p5-complete requires at least three distinct dry lenses');
  }

  const dryPasses = entries.filter((candidate) =>
    entryType(candidate) === 'p5-dry-pass' &&
    matchesTicket(candidate, ticket) &&
    matchesRevision(candidate, revision),
  );
  const completedDryPasses = entries.filter((candidate) =>
    entryType(candidate) === 'p5-pass-completed' &&
    matchesTicket(candidate, ticket) &&
    matchesRevision(candidate, revision) &&
    candidate.dry === true,
  );
  for (const lens of dryLenses) {
    if (!dryPasses.some((pass) => pass.lens === lens)) {
      errors.push(`P5 evidence is incomplete: missing p5-dry-pass for lens ${lens}`);
    }
    if (!completedDryPasses.some((pass) => pass.lens === lens)) {
      errors.push(`P5 evidence is incomplete: missing dry p5-pass-completed for lens ${lens}`);
    }
  }
  if (!dryPasses.some((pass) => Number.isInteger(pass.consecutiveDry) && pass.consecutiveDry >= 2)) {
    errors.push('P5 evidence is incomplete: no supporting p5-dry-pass has consecutiveDry >= 2');
  }
  const completedBeforeEntry = entries.slice(0, entries.indexOf(entry)).filter((candidate) =>
    entryType(candidate) === 'p5-pass-completed' &&
    matchesTicket(candidate, ticket) &&
    matchesRevision(candidate, revision),
  );
  const finalDryLenses = new Set();
  for (let index = completedBeforeEntry.length - 1; index >= 0; index -= 1) {
    const candidate = completedBeforeEntry[index];
    if (candidate.dry !== true) break;
    if (typeof candidate.lens === 'string' && candidate.lens) finalDryLenses.add(candidate.lens);
  }
  for (const lens of dryLenses) {
    if (!finalDryLenses.has(lens)) {
      errors.push(`P5 evidence is incomplete: dry lens ${lens} is not in the final dry streak`);
    }
  }
  if (finalDryLenses.size < 3) {
    errors.push('P5 evidence is incomplete: final dry streak requires at least three distinct dry lenses');
  }
  errors.push(...openP5FindingErrors(entries, ticket, revision, entries.indexOf(entry)));
  return errors;
}

export function p6ArtifactPaths(entries, ticket, cwd) {
  return [
    ...entries
      .filter((entry) => entryType(entry) === 'p6-acceptance-packet' && matchesTicket(entry, ticket))
      .map((entry) => entry.packet)
      .filter(Boolean)
      .filter((path) => isEvidencePath(cwd, path)),
    ...entries
      .filter((entry) => entryType(entry) === 'p6-acceptance-packet' && matchesTicket(entry, ticket))
      .flatMap((entry) => Array.isArray(entry.artifactPaths) ? entry.artifactPaths : [])
      .filter(Boolean)
      .filter((path) => isEvidencePath(cwd, path)),
  ];
}

export function latestP6Entry(entries, ticket, revision) {
  return entries
    .filter((entry) => entryType(entry) === 'p6-acceptance-packet' && matchesTicket(entry, ticket))
    .filter((entry) => revision === undefined || entry.revision === revision)
    .at(-1);
}

function hashIntegrityError(label, path, expectedHash, cwd = process.cwd()) {
  try {
    const content = readFileSync(resolve(cwd, path));
    if (sha256(content) === expectedHash) return null;
    return `P6 evidence is stale: ${label} hash changed after acceptance: ${path}`;
  } catch (err) {
    return `P6 evidence is stale: ${label} cannot be read: ${path}: ${err.message}`;
  }
}

export function p6IntegrityErrors(entry, currentBinding, cwd = process.cwd()) {
  if (!entry) return [];
  const errors = [];
  if (entry.bindingScope !== 'ticket' || typeof entry.ticketHash !== 'string' || typeof entry.storeHash !== 'string') {
    errors.push('P6 evidence is incomplete: acceptance packet requires ticketHash, storeHash, and ticket bindingScope');
  } else if (!currentBinding || entry.ticketHash !== currentBinding.ticketHash) {
    errors.push('P6 evidence is stale: accepted ticket definition changed or is absent');
  }
  if (!entry.packet || typeof entry.packet !== 'string') {
    errors.push('P6 evidence is incomplete: acceptance packet missing packet path');
  }
  if (!entry.packetHash || typeof entry.packetHash !== 'string') {
    errors.push('P6 evidence is incomplete: acceptance packet missing packetHash');
  }
  if (entry.packet && entry.packetHash) {
    const error = hashIntegrityError('packet', entry.packet, entry.packetHash, cwd);
    if (error) errors.push(error);
  }
  const artifactPaths = Array.isArray(entry.artifactPaths) ? entry.artifactPaths : [];
  const artifactHashes = Array.isArray(entry.artifactHashes) ? entry.artifactHashes : [];
  if (artifactPaths.length !== artifactHashes.length) {
    errors.push('P6 evidence is incomplete: artifact paths and hashes differ');
  }
  for (const artifact of artifactHashes) {
    if (!artifact?.path || typeof artifact.path !== 'string') {
      errors.push('P6 evidence is incomplete: artifact hash entry missing path');
      continue;
    }
    if (!artifact.hash || typeof artifact.hash !== 'string') {
      errors.push(`P6 evidence is incomplete: artifact hash entry missing hash: ${artifact.path}`);
      continue;
    }
    const error = hashIntegrityError('artifact', artifact.path, artifact.hash, cwd);
    if (error) errors.push(error);
  }
  return errors;
}

export function hasBareP6Accept(entries, ticket, revision) {
  return entries.some((entry) => {
    if (entryType(entry) !== 'p6-accept' || !matchesTicket(entry, ticket)) return false;
    const rev = entryEffectiveRevision(entry);
    return rev === undefined || revision === undefined || rev === revision;
  });
}

function latestRailCheckEntry(entries, ticket, revision, allowUnrevisioned = false) {
  return entries
    .filter((entry) => entryType(entry) === 'rails-check' && matchesTicket(entry, ticket))
    .filter((entry) => (allowUnrevisioned && entryEffectiveRevision(entry) === undefined) || matchesEffectiveRevision(entry, revision))
    .at(-1);
}

export function p4IntegrityErrors(entries, ticket, revision, cwd, allowUnrevisioned = false) {
  const entry = latestRailCheckEntry(entries, ticket, revision, allowUnrevisioned);
  if (!entry) return [];
  const rc =
    allowUnrevisioned && entry.railsDiffEmpty === undefined && entry.data && typeof entry.data === 'object' && !Array.isArray(entry.data)
      ? entry.data
      : entry;
  const errors = [];
  if (rc.railsDiffEmpty !== true) errors.push('P4 evidence is incomplete: rails-check missing railsDiffEmpty=true');
  if (rc.suppressionsClean !== true) errors.push('P4 evidence is incomplete: rails-check missing suppressionsClean=true');
  if (!rc.railFiles || typeof rc.railFiles !== 'object' || Array.isArray(rc.railFiles)) {
    errors.push('P4 evidence is incomplete: rails-check missing railFiles hash snapshot');
    return errors;
  }
  const railPaths = Object.keys(rc.railFiles);
  if (railPaths.length === 0) {
    errors.push('P4 evidence is incomplete: rails-check railFiles snapshot is empty');
    return errors;
  }
  const currentHashes = hashFiles(railPaths, (path) => readFileSync(resolve(cwd, path)));
  for (const path of railPaths) {
    if (typeof rc.railFiles[path] !== 'string') {
      errors.push(`P4 evidence is incomplete: rails-check missing hash for ${path}`);
      continue;
    }
    if (currentHashes[path] !== rc.railFiles[path]) {
      errors.push(`P4 evidence is stale: rail file hash changed after rails-check: ${path}`);
    }
  }
  return errors;
}

const TREE_BOUND_MARKERS = ['p4-build', 'flail-check'];

function markerBindingErrors(marker, entry, cwd) {
  const files = entry.files;
  const paths = files && typeof files === 'object' && !Array.isArray(files) ? Object.keys(files) : [];
  if (paths.length === 0) {
    return [`P4 evidence is incomplete: ${marker} binds no files (record it with --files and the changed paths)`];
  }
  const current = hashFiles(paths, (path) => readFileSync(resolve(cwd, path)));
  const errors = [];
  for (const path of paths) {
    if (typeof files[path] !== 'string') {
      errors.push(`P4 evidence is incomplete: ${marker} missing hash for ${path}`);
    } else if (current[path] === null) {
      errors.push(`P4 evidence is stale: file cannot be read since ${marker} was recorded: ${path}`);
    } else if (current[path] !== files[path]) {
      errors.push(`P4 evidence is stale: file changed after ${marker} was recorded: ${path}`);
    }
  }
  return errors;
}

export function p4EvidenceBindingErrors(entries, ticket, cwd) {
  const scoped = entries.filter((entry) => matchesTicket(entry, ticket));
  return TREE_BOUND_MARKERS.flatMap((marker) => {
    const index = scoped.findLastIndex((entry) => entryType(entry) === marker);
    return index === -1 ? [] : markerBindingErrors(marker, scoped[index], cwd);
  });
}
