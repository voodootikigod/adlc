import { ADLC_DIR } from '@adlc/core';
// Scoped to root + this checkout's own segment, NOT the whole forest: every
// `.at(-1)`, `indexOf`, and `slice` below reads array position as chronology,
// which is only true of a chain this checkout can place in sequence. See
// own-chain.mjs for why the forest's own order cannot carry that weight.
import { readOwnManifestChain } from '@adlc/gate-manifest/lib/own-chain.mjs';
import { readAdminPublicKey } from '@adlc/gate-manifest/lib/sign.mjs';
import { verify } from '@adlc/gate-manifest/lib/verify.mjs';
import { specApprovalIntegrityErrors, validateSpecApprovalRecord } from '@adlc/gate-manifest';
import {
  entryType,
  historicalTranscriptIntegrityErrors,
  latestP5Entry,
  latestP5Revision,
  manifestArtifactPaths,
  matchesRevision,
  matchesTicket,
  p5ReviewPacketPaths,
  p5TranscriptPaths,
  resolveLiveP5WorktreeRevision,
  resolveRunnerDirAndCwd,
  staleTicketDefinitionError,
  ticketDefinitionBinding,
  transcriptIntegrityErrors,
} from './p5-evidence.mjs';
import {
  CURRENT_COLDSTART_CAP,
  LEGACY_COLDSTART_CAP,
  P5_EPOCH_TYPES,
  coldstartIntegrityErrors,
  entryEffectiveRevision,
  freshContextIntegrityErrors,
  hasBareP6Accept,
  hollowTestIntegrityErrors,
  latestP6Entry,
  matchesEffectiveRevision,
  p4EvidenceBindingErrors,
  p4IntegrityErrors,
  p5CompletionIntegrityErrors,
  p6ArtifactPaths,
  p6IntegrityErrors,
  parallaxIntegrityErrors,
  railAuditIntegrityErrors,
  serializeTicketForColdstart,
} from './phase-integrity.mjs';
import { assertTrivialPhase } from './trivial-phase.mjs';

export {
  CURRENT_COLDSTART_CAP,
  LEGACY_COLDSTART_CAP,
  p4EvidenceBindingErrors,
  serializeTicketForColdstart,
  specApprovalIntegrityErrors,
  validateSpecApprovalRecord,
};

const PHASE_REQUIREMENTS = {
  p0: ['coldstart'],
  p1: ['spec-lint', 'premortem', 'spec-approval'],
  p2: ['coldstart', 'merge-forecast'],
  p3: ['rails-red', 'rail-audit', 'rails-frozen'],
  p4: ['p4-build', 'rails-check', 'flail-check'],
  p5: ['p5-complete'],
  p6: ['p5-complete', 'p6-acceptance-packet'],
  p7: ['lesson-foundry', 'rejection-mining', 'skill-rot'],
};

export const TRACK_REQUIREMENTS = Object.freeze({
  trivial: ['rails-check', 'hollow-test', 'p5-pass-completed'],
  bounded: ['rails-red', 'hollow-test', 'rails-check', 'p5-complete'],
  substantial: ['coldstart', 'premortem', 'rails-red', 'hollow-test', 'rails-check', 'p5-complete'],
  architectural: ['coldstart', 'premortem', 'parallax', 'rails-red', 'hollow-test', 'rails-check', 'p5-complete'],
});

export function allTracks() {
  return ['trivial', 'bounded', 'substantial', 'architectural'];
}

export function requiresTicket(phase) {
  return (
    phase === 'bounded' ||
    phase === 'p0' ||
    phase === 'p1' ||
    phase === 'p2' ||
    phase === 'p3' ||
    phase === 'p4' ||
    phase === 'p5' ||
    phase === 'p6'
  );
}

function requiresRevision(phase) {
  return phase === 'trivial' || phase === 'bounded' || phase === 'p5' || phase === 'p6';
}

export function requirementsForPhase(phase) {
  if (Object.hasOwn(PHASE_REQUIREMENTS, phase)) return PHASE_REQUIREMENTS[phase];
  if (phase === 'trivial' || phase === 'bounded') return TRACK_REQUIREMENTS[phase];
  return null;
}

export function allPhases() {
  return Object.keys(PHASE_REQUIREMENTS);
}

const REVISION_BOUND_TYPES = new Set(['p5-pass-completed', 'p5-dry-pass', 'p5-complete', 'p6-acceptance-packet']);

export function assertPhase(
  phase,
  { dir = ADLC_DIR, ticket, revision, key, cwd, track, requireFreshContext } = {},
) {
  const baseRequirements = requirementsForPhase(phase);
  if (baseRequirements === null) {
    return { ok: false, operational: true, phase, missing: [], errors: [`unknown phase: ${phase}`] };
  }
  if (track !== undefined) {
    if (!allTracks().includes(track) || ((phase === 'trivial' || phase === 'bounded') && track !== phase)) {
      return { ok: false, phase, missing: [], errors: ['invalid --track'], operational: true };
    }
  }
  if (requiresTicket(phase) && !ticket) {
    return { ok: false, operational: true, phase, missing: [], errors: [`${phase} requires --ticket`] };
  }

  const requirements =
    phase === 'p1' && track === 'architectural'
      ? [...baseRequirements, 'parallax']
      : baseRequirements;

  const { dir: normalizedDir, cwd: normalizedCwd } = resolveRunnerDirAndCwd(dir, cwd);
  const { entries, skipped, identityError } = readOwnManifestChain(normalizedDir, { cwd: normalizedCwd });
  const adminPub = readAdminPublicKey(normalizedDir);
  if (adminPub.status === 'error') {
    return {
      ok: false,
      operational: false,
      phase,
      ticket,
      missing: [],
      errors: [`manifest verification failed: admin.pub: ${adminPub.reason}`],
    };
  }
  const normalizedKey = typeof key === 'string' && key.length > 0 ? key : null;
  if ((normalizedKey !== null || adminPub.publicKey !== null) && skipped.length === 0 && !identityError) {
    const verified = verify(normalizedDir, {
      requireSignatures: false,
      key: normalizedKey,
      publicKey: adminPub.publicKey,
    });
    if (!verified.valid) {
      return {
        ok: false,
        operational: false,
        phase,
        ticket,
        missing: [],
        errors: [`manifest verification failed: ${verified.message}`],
      };
    }
  }

  const hasExplicitRevision = revision !== undefined && revision !== null && String(revision).trim() !== '';
  const explicitRevision = hasExplicitRevision ? String(revision) : undefined;

  if (phase === 'trivial') {
    return assertTrivialPhase({
      entries,
      skipped,
      identityError,
      ticket,
      explicitRevision,
      normalizedDir,
      normalizedCwd,
      requirements,
    });
  }

  const latestScopedP5Revision = requiresRevision(phase) ? latestP5Revision(entries, ticket) : null;
  const p5Revision = phase === 'p6' && !explicitRevision ? latestScopedP5Revision : null;
  const assertedP5Entry = requiresRevision(phase)
    ? latestP5Entry(entries, ticket, explicitRevision ?? latestScopedP5Revision ?? undefined)
    : null;
  const p5TranscriptEvidencePaths = p5TranscriptPaths(assertedP5Entry, normalizedCwd);
  const p5ReviewPacketEvidencePaths = p5ReviewPacketPaths(assertedP5Entry, normalizedCwd);
  const ignoredEvidencePaths = phase === 'p6'
    ? [...manifestArtifactPaths(normalizedCwd, normalizedDir), ...p5TranscriptEvidencePaths, ...p5ReviewPacketEvidencePaths, ...p6ArtifactPaths(entries, ticket, normalizedCwd)]
    : [...manifestArtifactPaths(normalizedCwd, normalizedDir), ...p5TranscriptEvidencePaths, ...p5ReviewPacketEvidencePaths];
  const recordedP5Revision = assertedP5Entry?.revision ?? latestScopedP5Revision;
  const liveWorktreeRevision = requiresRevision(phase)
    ? resolveLiveP5WorktreeRevision({
        cwd: normalizedCwd,
        explicitRevision,
        recordedP5Revision,
        ignorePaths: ignoredEvidencePaths,
      })
    : null;
  const currentRevision = requiresRevision(phase)
    ? explicitRevision ?? liveWorktreeRevision
    : revision;
  const p5TicketHash = assertedP5Entry?.ticketHash ?? null;
  const currentBinding = assertedP5Entry ? ticketDefinitionBinding(normalizedCwd, ticket, normalizedDir) : null;
  const currentTicketHash = currentBinding?.ticketHash ?? null;
  const ticketStaleError = assertedP5Entry
    ? staleTicketDefinitionError(p5TicketHash, currentTicketHash)
    : null;
  const transcriptErrors = [
    ...transcriptIntegrityErrors(assertedP5Entry, normalizedCwd),
    ...historicalTranscriptIntegrityErrors(entries, assertedP5Entry, ticket, normalizedCwd),
  ];
  const p5CompletionErrors = p5CompletionIntegrityErrors(entries, assertedP5Entry, ticket, assertedP5Entry?.revision, normalizedCwd);
  const assertedRevisionForLiveCheck = requiresRevision(phase) && !explicitRevision
    ? latestScopedP5Revision
    : null;
  const failPhase = (errors, extra = {}) => ({
    ok: false,
    operational: false,
    phase,
    ticket,
    missing: [],
    errors,
    ...extra,
  });

  if (requiresRevision(phase) && assertedRevisionForLiveCheck && !liveWorktreeRevision) {
    return failPhase(
      [`current worktree revision could not be resolved while P5 evidence exists at ${assertedRevisionForLiveCheck}`],
      { operational: true, revision: assertedRevisionForLiveCheck, currentRevision: liveWorktreeRevision },
    );
  }
  if (requiresRevision(phase) && assertedRevisionForLiveCheck && liveWorktreeRevision && assertedRevisionForLiveCheck !== liveWorktreeRevision) {
    return failPhase(
      [`P5 evidence is stale: recorded ${assertedRevisionForLiveCheck}, current worktree is ${liveWorktreeRevision}`],
      { revision: assertedRevisionForLiveCheck, currentRevision: liveWorktreeRevision },
    );
  }
  if (requiresRevision(phase) && ticketStaleError) {
    return failPhase([ticketStaleError], { revision: p5Revision ?? currentRevision, currentRevision });
  }
  if (requiresRevision(phase) && transcriptErrors.length > 0) {
    return failPhase(transcriptErrors, { revision: p5Revision ?? currentRevision, currentRevision });
  }
  if (requiresRevision(phase) && p5CompletionErrors.length > 0) {
    return failPhase(p5CompletionErrors, { revision: p5Revision ?? currentRevision, currentRevision });
  }

  const resolvedRevision = phase === 'p6' && !revision
    ? p5Revision ?? currentRevision
    : requiresRevision(phase)
      ? currentRevision
      : revision;
  const latestP6 = phase === 'p6' && assertedP5Entry
    ? latestP6Entry(entries, ticket, resolvedRevision)
    : null;
  const p6Errors = phase === 'p6' && assertedP5Entry
    ? p6IntegrityErrors(latestP6, currentBinding, normalizedCwd)
    : [];
  const lastOtherRevBoundedCompleteIdx = phase === 'bounded'
    ? entries.findLastIndex(
        (entry) =>
          matchesTicket(entry, ticket) &&
          P5_EPOCH_TYPES.has(entryType(entry)) &&
          Boolean(entryEffectiveRevision(entry)) &&
          !matchesEffectiveRevision(entry, resolvedRevision),
      )
    : -1;
  const boundedEpochEntries = phase === 'bounded'
    ? entries.filter(
        (entry, idx) =>
          matchesTicket(entry, ticket) &&
          (entryEffectiveRevision(entry) !== undefined
            ? matchesEffectiveRevision(entry, resolvedRevision)
            : idx > lastOtherRevBoundedCompleteIdx),
      )
    : entries;
  const p4Errors = phase === 'p4' || phase === 'bounded'
    ? p4IntegrityErrors(phase === 'bounded' ? boundedEpochEntries : entries, ticket, resolvedRevision, normalizedCwd, phase === 'bounded')
    : [];
  const railAuditErrors = phase === 'p3'
    ? railAuditIntegrityErrors(entries, ticket, resolvedRevision)
    : [];
  const hollowErrors = phase === 'bounded' || phase === 'p3' || phase === 'p4' || phase === 'p5'
    ? hollowTestIntegrityErrors(phase === 'bounded' ? boundedEpochEntries : entries, ticket, resolvedRevision, true)
    : [];
  const enforceFresh =
    Object.hasOwn(PHASE_REQUIREMENTS, phase) &&
    (requireFreshContext === true || track === 'substantial' || track === 'architectural');
  const freshErrors = enforceFresh ? freshContextIntegrityErrors(entries, ticket, phase, track) : [];
  const parallaxErrors = phase === 'p1' && track === 'architectural'
    ? parallaxIntegrityErrors(entries, ticket, phase)
    : [];

  const p1Errors = phase === 'p1'
    ? [...specApprovalIntegrityErrors(entries, ticket, normalizedCwd), ...freshErrors, ...parallaxErrors]
    : [];
  if (p1Errors.length > 0) {
    return { ok: false, operational: false, phase, ticket, missing: [], errors: p1Errors };
  }
  const p0Errors = (phase === 'p0' || phase === 'p2') && ticket
    ? [...coldstartIntegrityErrors(entries, ticket, normalizedCwd, normalizedDir, phase), ...freshErrors]
    : [];
  if (p0Errors.length > 0) {
    return { ok: false, operational: false, phase, ticket, missing: [], errors: p0Errors };
  }
  if (p6Errors.length > 0) {
    return { ok: false, operational: false, phase, ticket, revision: resolvedRevision, currentRevision, missing: [], errors: p6Errors };
  }
  if (phase === 'p6' && assertedP5Entry && !latestP6 && hasBareP6Accept(entries, ticket, resolvedRevision)) {
    return {
      ok: false,
      operational: false,
      phase,
      ticket,
      revision: resolvedRevision,
      currentRevision,
      missing: ['p6-acceptance-packet'],
      errors: [
        'P6 evidence is incomplete: bare p6-accept does not satisfy P6 — record a hash-bound acceptance packet via `adlc accept` (p6-acceptance-packet)',
      ],
    };
  }
  if (p4Errors.length > 0) {
    return { ok: false, operational: false, phase, ticket, revision: resolvedRevision, missing: [], errors: p4Errors };
  }
  if (railAuditErrors.length > 0) {
    return { ok: false, operational: false, phase, ticket, missing: [], errors: railAuditErrors };
  }
  if (hollowErrors.length > 0) {
    return {
      ok: false,
      operational: false,
      phase,
      ticket,
      ...(resolvedRevision ? { revision: resolvedRevision } : {}),
      missing: [],
      errors: hollowErrors,
    };
  }
  const p4BindingErrors = phase === 'p4' ? p4EvidenceBindingErrors(entries, ticket, normalizedCwd) : [];
  if (p4BindingErrors.length > 0) {
    return { ok: false, operational: false, phase, ticket, missing: [], errors: p4BindingErrors };
  }
  if (requiresRevision(phase) && !resolvedRevision) {
    return {
      ok: false,
      operational: true,
      phase,
      ticket,
      missing: [],
      errors: [`${phase} requires a git worktree revision or --revision`],
    };
  }

  const present = new Set(
    entries
      .filter((entry, idx) => {
        if (!matchesTicket(entry, ticket)) return false;
        const type = entryType(entry);
        if (phase === 'bounded' && !REVISION_BOUND_TYPES.has(type)) {
          if (entryEffectiveRevision(entry) !== undefined) return matchesEffectiveRevision(entry, resolvedRevision);
          if (type === 'rails-red') return true;
          return idx > lastOtherRevBoundedCompleteIdx;
        }
        return matchesRevision(entry, resolvedRevision);
      })
      .map((entry) => entryType(entry))
      .filter(Boolean),
  );
  // P3 backward-compatible bridge: legacy P3 manifests that recorded clean
  // hollow-test before rail-audit existed still satisfy the P3 audit slot.
  const missing = requirements.filter((type) => {
    if (present.has(type)) return false;
    if (phase === 'p3' && type === 'rail-audit' && present.has('hollow-test')) return false;
    return true;
  });

  return {
    ok: missing.length === 0 && skipped.length === 0,
    operational: false,
    phase,
    ticket,
    revision: resolvedRevision,
    required: requirements,
    present: Array.from(present).sort(),
    missing,
    errors: [],
    skipped,
    identityError,
  };
}
