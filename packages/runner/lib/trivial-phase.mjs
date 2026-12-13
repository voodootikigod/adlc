// trivial-phase.mjs — trivial-track assertion flow extracted from assertions.mjs.

import {
  entryType,
  manifestArtifactPaths,
  resolveLiveP5WorktreeRevision,
} from './p5-evidence.mjs';
import {
  P5_EPOCH_TYPES,
  entryEffectiveDry,
  entryEffectiveRevision,
  hollowTestIntegrityErrors,
  matchesEffectiveRevision,
  openP5FindingErrors,
  p4IntegrityErrors,
} from './phase-integrity.mjs';

export function assertTrivialPhase({
  entries,
  skipped,
  identityError,
  ticket,
  explicitRevision,
  normalizedDir,
  normalizedCwd,
  requirements,
}) {
  const phase = 'trivial';
  const matchesTrivialScope = (entry) => (ticket !== undefined ? entry?.ticket === ticket : !entry?.ticket);
  const trivialEntries = entries.filter(matchesTrivialScope);
  const ignoredPaths = manifestArtifactPaths(normalizedCwd, normalizedDir);
  const latestTrivialPass = trivialEntries
    .filter((entry) => entryType(entry) === 'p5-pass-completed' && Boolean(entryEffectiveRevision(entry)))
    .at(-1);
  const recordedPassRev = entryEffectiveRevision(latestTrivialPass) ?? null;
  const liveRev = explicitRevision
    ? null
    : resolveLiveP5WorktreeRevision({
        cwd: normalizedCwd,
        explicitRevision,
        recordedP5Revision: recordedPassRev,
        ignorePaths: ignoredPaths,
      });
  const resolvedRev = explicitRevision ?? liveRev;

  if (!resolvedRev) {
    return {
      ok: false,
      operational: true,
      phase,
      ticket,
      missing: [],
      errors: ['trivial requires a git worktree revision or --revision'],
    };
  }
  if (!explicitRevision && recordedPassRev && recordedPassRev !== resolvedRev) {
    return {
      ok: false,
      operational: false,
      phase,
      ticket,
      revision: recordedPassRev,
      currentRevision: resolvedRev,
      missing: [],
      errors: [`P5 evidence is stale: recorded ${recordedPassRev}, current worktree is ${resolvedRev}`],
    };
  }

  const lastOtherRevPassIdx = trivialEntries.findLastIndex(
    (entry) =>
      P5_EPOCH_TYPES.has(entryType(entry)) &&
      Boolean(entryEffectiveRevision(entry)) &&
      !matchesEffectiveRevision(entry, resolvedRev),
  );
  const epochEntries = trivialEntries.filter((entry, idx) =>
    entryEffectiveRevision(entry) !== undefined ? matchesEffectiveRevision(entry, resolvedRev) : idx > lastOtherRevPassIdx,
  );

  const p4Errors = p4IntegrityErrors(epochEntries, ticket, resolvedRev, normalizedCwd, true);
  if (p4Errors.length > 0) {
    return {
      ok: false,
      operational: false,
      phase,
      ticket,
      revision: resolvedRev,
      missing: [],
      errors: p4Errors,
    };
  }

  const openFindings = openP5FindingErrors(trivialEntries, ticket, resolvedRev, trivialEntries.length);
  if (openFindings.length > 0) {
    return {
      ok: false,
      operational: false,
      phase,
      ticket,
      revision: resolvedRev,
      missing: [],
      errors: openFindings,
    };
  }

  const hollowErrors = hollowTestIntegrityErrors(epochEntries, ticket, resolvedRev, true);
  if (hollowErrors.length > 0) {
    return {
      ok: false,
      operational: false,
      phase,
      ticket,
      revision: resolvedRev,
      missing: [],
      errors: hollowErrors,
    };
  }

  const passesAtRev = epochEntries.filter(
    (entry) =>
      entryType(entry) === 'p5-pass-completed' &&
      Boolean(entryEffectiveRevision(entry)) &&
      matchesEffectiveRevision(entry, resolvedRev),
  );
  const latestPassAtRev = passesAtRev.at(-1);
  if (passesAtRev.length > 0 && entryEffectiveDry(latestPassAtRev) !== true) {
    return {
      ok: false,
      operational: false,
      phase,
      ticket,
      revision: resolvedRev,
      missing: [],
      errors: ['P5 evidence is incomplete: trivial requires the latest p5-pass-completed entry at this revision to have dry=true'],
    };
  }

  const present = new Set();
  if (entryEffectiveDry(latestPassAtRev) === true) {
    present.add('p5-pass-completed');
  }
  for (const entry of epochEntries) {
    const type = entryType(entry);
    if (!type || type === 'p5-pass-completed') continue;
    present.add(type);
  }
  const missing = requirements.filter((type) => !present.has(type));
  return {
    ok: missing.length === 0 && skipped.length === 0,
    operational: false,
    phase,
    ticket,
    revision: resolvedRev,
    required: requirements,
    present: Array.from(present).sort(),
    missing,
    errors: [],
    skipped,
    identityError,
  };
}
