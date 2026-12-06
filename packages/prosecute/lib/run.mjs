import { ADLC_DIR, canDeferFinding, findingIdentity, git, resolveChangeSetRevision, untrackedNonIgnoredPaths, sha256 } from '@adlc/core';
// Two readers, deliberately: the finding-lifecycle replay needs a causal order
// and so reads only this checkout's own chain (own-chain.mjs), while the usage
// ledger asks a position-free question — "has this call already been recorded
// ANYWHERE" — where reading the whole forest is the safe direction, since
// missing a record would double-count real spend.
import { readManifestForest } from '@adlc/gate-manifest/lib/forest.mjs';
import { readOwnManifestChain } from '@adlc/gate-manifest/lib/own-chain.mjs';
import { ADMIN_PUB_FILENAME, readAdminPublicKey } from '@adlc/gate-manifest/lib/sign.mjs';
import { appendManifestEntry } from '@adlc/gate-manifest';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { validateInput } from './schema.mjs';
import { hasCrossModelApprove } from './cross-model.mjs';
import { readObservedAttestations } from './attestation-store.mjs';
import { verifyRepro } from './verify-repro.mjs';
import { loadCustomLenses } from './lenses.mjs';
import { LegacyTicketStore, loadTicketSnapshot, normalizeManifestDirAndCwd } from '@adlc/tickets';

function now() {
  return new Date().toISOString();
}

function writeEvidence(type, data, dir, cwd, key) {
  return appendManifestEntry({ ts: now(), type, ...data }, dir, { cwd, key });
}

function manifestArtifactPaths(cwd, dir) {
  const root = resolve(cwd, dir);
  // manifest.d/ (T-MANIFEST-FOREST slice 3: the segment writer) is the
  // segmented equivalent of manifest.jsonl/manifest.lock — ledger bookkeeping,
  // not reviewable code. Without this, a segmented repo's P5 evidence append
  // would change the tracked tree (new/modified segment file), moving the
  // very revision the NEXT evidence append (cross-model review, P6) has to
  // bind to — the same "evidence writes must not move the reviewed revision"
  // property manifest.jsonl already has, just unreached until a writer
  // existed to make manifest.d/ files real (adversarial-review finding).
  // Ignoring the whole directory (not just *.jsonl) also covers the
  // activation marker (.store.json) and .lineage/.lock, matching how root's
  // OWN cutover entry is likewise excluded via manifest.jsonl already being
  // ignored in full — the marker gets no separate reviewability manifest.jsonl's
  // entries don't already lack.
  return [join(root, 'manifest.jsonl'), join(root, 'manifest.lock'), join(root, 'manifest.d'), join(root, 'tickets.json')];
}

function isInsideCwd(cwd, absolute) {
  const rel = relative(cwd, absolute).replaceAll('\\', '/');
  return rel !== '' && !rel.startsWith('../') && rel !== '..';
}

function isEvidencePath(cwd, absolute, dir) {
  const rel = relative(cwd, absolute).replaceAll('\\', '/');
  if (rel.startsWith('.adlc/') || rel.startsWith('.omo/evidence/')) return true;
  if (dir === undefined) return false;
  const ledger = relative(cwd, resolve(cwd, dir || '.adlc')).replaceAll('\\', '/');
  return ledger !== '' && ledger !== '..' && !ledger.startsWith('../') && rel.startsWith(`${ledger}/`);
}

// An in-tree path that is NOT evidence (e.g. a source file named via --input or a
// review_packet field) must never be added to ignorePaths: ignoring it would exclude
// real source from the change-set identity, so it could be edited without moving the
// reviewed revision.
export function revisionIgnorePaths(cwd, dir, input, inputPath) {
  const evidence = [
    inputPath,
    input?.provenance?.transcript,
    input?.review_packet?.prompt,
    input?.review_packet?.inputs,
  ]
    .filter(Boolean)
    .map((path) => resolve(cwd, path))
    .filter((resolved) => !isInsideCwd(cwd, resolved) || isEvidencePath(cwd, resolved, dir));
  return [...manifestArtifactPaths(cwd, dir), ...evidence];
}

/**
 * Resolve the reviewed revision exactly as runProsecution does, so a cross-model
 * attestation recorded via the CLI binds to the SAME revision string the gate
 * later checks. Pass the identical { cwd, dir, base, revision, input, inputPath } to
 * all three paths (see bin/adlc-prosecute.mjs record-cross-model and tier-check) —
 * Base resolution is single-sourced here rather than re-derived per consumer.
 *
 * `base` defaults to 'main', matching the CLI's `--base` default, so a caller that
 * omits it (as most direct runProsecution() callers do) still gets the SAME base a
 * bare `adlc-prosecute` invocation would use.
 */
export function resolveProsecutionRevision({ cwd = process.cwd(), dir = ADLC_DIR, base = 'main', revision, input, inputPath } = {}) {
  const ignorePaths = revisionIgnorePaths(cwd, dir, input, inputPath);
  return resolveChangeSetRevision({ cwd, base, revision, ignorePaths });
}

function ticketDefinitionHash(cwd, ticket, dir) {
  try {
    const customPath = resolve(cwd, dir, 'tickets.json');
    const snapshot = customPath !== resolve(cwd, '.adlc/tickets.json') && existsSync(customPath)
      ? new LegacyTicketStore(customPath).load()
      : loadTicketSnapshot({ root: cwd });
    return snapshot.get(ticket) ? { ticketHash: snapshot.ticketHashes[ticket], storeHash: snapshot.hash } : null;
  } catch { return null; }
}

function transcriptReferencesTicket(text, ticket) {
  return text
    .split(/\r?\n/)
    .some((line) => {
      const match = line.match(/^\s*ticket\s*:\s*(.+?)\s*$/i);
      return match?.[1] === ticket;
    });
}

function readRegularEvidenceNoFollow(absolute, cwd, dir, label, rawPath) {
  // Reject symlinked ancestors inside the worktree as well as the leaf itself,
  // then read through a single O_NOFOLLOW fd so the validated file cannot be
  // swapped for a symlink between check and read.
  const cwdAbs = resolve(cwd);
  if (isInsideCwd(cwdAbs, absolute)) {
    if (!isEvidencePath(cwdAbs, absolute, dir)) {
      return `${label} inside the worktree must live under .adlc/ or .omo/evidence/: ${rawPath}`;
    }
    let cur = absolute;
    while (cur !== cwdAbs && cur !== dirname(cur)) {
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) return `${label} must not traverse or target a symlink: ${rawPath}`;
      cur = dirname(cur);
    }
    const realCwd = realpathSync(cwdAbs);
    const realFile = realpathSync(absolute);
    if (!isInsideCwd(realCwd, realFile) || !isEvidencePath(realCwd, realFile, dir)) {
      return `${label} resolves outside worktree evidence directory: ${rawPath}`;
    }
  } else {
    const st = lstatSync(absolute);
    if (st.isSymbolicLink()) return `${label} must not be a symlink: ${rawPath}`;
  }
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  const fd = openSync(absolute, flags);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return `${label} is not a file: ${rawPath}`;
    const content = readFileSync(fd);
    return { stat, content };
  } finally {
    closeSync(fd);
  }
}

function transcriptProof(transcript, cwd, { ticket, revision, dir }) {
  try {
    const absolute = resolve(cwd, transcript);
    const read = readRegularEvidenceNoFollow(absolute, cwd, dir, 'provenance.transcript', transcript);
    if (typeof read === 'string') return read;
    if (read.stat.size < 64) return `provenance.transcript is too small to serve as review evidence: ${transcript}`;
    const text = read.content.toString('utf8');
    if (!transcriptReferencesTicket(text, ticket)) {
      return `provenance.transcript must reference ticket ${ticket}: ${transcript}`;
    }
    if (!text.includes(revision)) {
      return `provenance.transcript must reference reviewed revision ${revision}: ${transcript}`;
    }
    return { path: absolute, hash: sha256(read.content) };
  } catch (err) {
    return `provenance.transcript cannot be read: ${transcript}: ${err.message}`;
  }
}

function artifactProof(path, expectedHash, cwd, label, dir) {
  try {
    const absolute = resolve(cwd, path);
    const read = readRegularEvidenceNoFollow(absolute, cwd, dir, label, path);
    if (typeof read === 'string') return read;
    const actualHash = sha256(read.content);
    if (actualHash !== expectedHash) {
      return `${label} hash mismatch: ${path}`;
    }
    return { path: absolute, hash: actualHash };
  } catch (err) {
    return `${label} cannot be read: ${path}: ${err.message}`;
  }
}

function reviewPacketProof(packet, cwd, revision, dir) {
  const errors = [];
  const prompt = artifactProof(packet.prompt, packet.prompt_hash, cwd, 'review_packet.prompt', dir);
  const inputs = artifactProof(packet.inputs, packet.inputs_hash, cwd, 'review_packet.inputs', dir);
  if (typeof prompt === 'string') errors.push(prompt);
  if (typeof inputs === 'string') errors.push(inputs);
  if (packet.clean_worktree !== revision) {
    errors.push(`review_packet.clean_worktree must equal reviewed revision ${revision}`);
  }
  if (errors.length > 0) return errors;
  return {
    prompt,
    inputs,
    cleanWorktree: packet.clean_worktree,
  };
}

const MANDATORY_DRY_LENSES = ['correctness', 'security'];

function verifiedHeadSha(cwd) {
  try {
    const sha = git(['rev-parse', '--verify', 'HEAD'], { cwd }).trim();
    return /^[0-9a-f]{40,}$/i.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

function finalDryLenses(passResults) {
  const lenses = new Set();
  for (let index = passResults.length - 1; index >= 0; index -= 1) {
    const pass = passResults[index];
    if (!pass.dry) break;
    lenses.add(pass.lens);
  }
  return lenses;
}

function classifyPass(pass) {
  const verified = pass.findings.filter((f) => f.verified_status === 'verified');
  const needsHuman = pass.findings.filter((f) => f.verified_status === 'needs-human');
  const killed = pass.findings.filter((f) => f.verified_status === 'killed');
  const deferred = pass.findings.filter((f) => f.verified_status === 'deferred');
  const dry = verified.length === 0 && needsHuman.length === 0;
  return { verified, needsHuman, killed, deferred, dry };
}

function openEntryIgnoringSeverity(openFindings, finding) {
  const baseKey = findingIdentity(finding, { includeSeverity: false });
  if (!baseKey) return null;
  for (const open of openFindings.values()) {
    if (findingIdentity(open.finding, { includeSeverity: false }) === baseKey) return open;
  }
  return null;
}

function extractReproSpec(f) {
  if (!f || typeof f !== 'object') return null;
  const cmd = f.repro_cmd ?? f.verification?.repro_cmd ?? f.verification?.cmd ?? null;
  if (!cmd) return null;
  const expectFail = Boolean(f.repro_expect_fail ?? f.verification?.expect_fail ?? false);
  const timeoutMs = f.repro_timeout_ms;
  return { cmd, expectFail, timeoutMs };
}

function specDedupKey(spec) {
  return `${spec.cmd}\u0000${spec.expectFail ? '1' : '0'}\u0000${spec.timeoutMs ?? ''}`;
}

function appendUniqueSpec(specs, spec) {
  if (!spec) return specs;
  const key = specDedupKey(spec);
  if (specs.some((existing) => specDedupKey(existing) === key)) return specs;
  return [...specs, spec];
}

function mergeOpenFinding(openFindings, identity, finding, { preserveFinding = false, extraSpec = null } = {}) {
  const existing = openFindings.get(identity);
  let specs = existing ? existing.specs : [];
  specs = appendUniqueSpec(specs, extractReproSpec(finding));
  specs = appendUniqueSpec(specs, extraSpec);
  openFindings.set(identity, {
    finding: preserveFinding && existing ? existing.finding : finding,
    specs,
  });
}

function cloneOpenFindings(openFindings) {
  const cloned = new Map();
  for (const [identity, entry] of openFindings.entries()) {
    cloned.set(identity, { finding: entry.finding, specs: [...entry.specs] });
  }
  return cloned;
}

function reproSpecsFor(finding, openEntry = null) {
  const claimSpec = extractReproSpec(finding);
  if (finding.verified_status !== 'killed') {
    return claimSpec ? [claimSpec] : [];
  }
  const baseSpecs = openEntry ? [...openEntry.specs] : [];
  return appendUniqueSpec(baseSpecs, claimSpec);
}

function seedOpenFindingsFromManifest(dir, ticket, revision, cwd) {
  const openFindings = new Map();
  const deferredFindings = new Map();
  const { entries, identityError } = readOwnManifestChain(dir, { cwd });
  if (identityError) {
    const remedy = identityError.includes('detached HEAD')
      ? ' (check out the branch that owns this work, or run from a named worktree)'
      : '';
    return { openFindings, deferredFindings, errors: [`refusing to prosecute: ${identityError}${remedy}`] };
  }
  for (const entry of entries) {
    if (entry.ticket !== ticket || entry.revision !== revision || !entry.finding) continue;
    const type = entry.type ?? entry.gate;
    const identity = findingIdentity(entry.finding);
    if (!identity) continue;
    if (type === 'p5-finding-verified' || type === 'p5-finding-needs-human') {
      mergeOpenFinding(openFindings, identity, entry.finding);
    } else if (type === 'p5-finding-kill-refuted') {
      const existing = openFindings.get(identity);
      const rv = entry.reproVerification;
      const hasRvSpec = rv && existing?.specs.some(
        (s) => s.cmd === rv.cmd && s.expectFail === Boolean(rv.expectFail),
      );
      const refutedSpec = !hasRvSpec && rv && typeof rv.cmd === 'string' && rv.cmd.length > 0 && rv.reproduced === true
        ? { cmd: rv.cmd, expectFail: Boolean(rv.expectFail), timeoutMs: undefined }
        : null;
      mergeOpenFinding(openFindings, identity, entry.finding, { preserveFinding: true, extraSpec: refutedSpec });
    } else if (type === 'p5-finding-killed') {
      openFindings.delete(identity);
    } else if (type === 'p5-finding-deferred') {
      const open = openFindings.get(identity) ?? openEntryIgnoringSeverity(openFindings, entry.finding);
      const allowed = open
        ? canDeferFinding(open.finding.severity, entry.finding.severity)
        : canDeferFinding(entry.finding.severity, entry.finding.severity);
      if (allowed) {
        if (open) openFindings.delete(findingIdentity(open.finding));
        deferredFindings.set(identity, entry.finding);
      }
    }
  }
  return { openFindings, deferredFindings, errors: [] };
}

/**
 * Identity of one external model call, for the usage carrier's exactly-once
 * guarantee (§8a).
 *
 * `callId` alone is not enough: two different prosecutions could reuse the same
 * caller-supplied id, and the same packet re-run against a different revision is
 * genuinely different spend. Binding the id to the revision and the packet's own
 * content hash means "the same call" is judged by what was actually reviewed.
 */
function usageCallKey(revision, packetHash, callId) {
  return `${revision ?? ''}\u0000${packetHash ?? ''}\u0000${callId}`;
}

/**
 * Usage already recorded on the ledger, keyed by call identity.
 *
 * Read once per run and consulted per pass, so a retry after a crash sees the
 * spend its predecessor recorded. Without this, every rerun of an unchanged
 * packet would append another carrier and inflate the phase total — silently,
 * because each individual entry would look perfectly well-formed.
 */
function recordedUsageByCall(dir) {
  const recorded = new Map();
  const { entries } = readManifestForest(dir);
  for (const entry of entries) {
    const key = entry?.data?.usageCallKey;
    if (typeof key === 'string' && entry?.data?.usage) recorded.set(key, entry.data.usage);
  }
  return recorded;
}

/**
 * Do two usage blocks describe the SAME call — counters AND provenance?
 *
 * Provenance is compared, not just the counters (adversarial-review). `model`
 * is what pricing multiplies the counters by, so "same tokens, different model"
 * is a genuinely different charge, not an idempotent replay. Treating it as a
 * replay silently retained the FIRST label, which both blocks a correction of a
 * mislabeled record and can suppress a real second call made after a model
 * change. Presence is significant too: gaining or losing a label is a change.
 */
function sameUsage(a, b) {
  const counters = ['inputTokens', 'outputTokens', 'cachedTokens'];
  const labels = ['provider', 'model', 'tier'];
  return counters.every((k) => (a?.[k] ?? 0) === (b?.[k] ?? 0))
    && labels.every((k) => (a?.[k] ?? null) === (b?.[k] ?? null));
}

/**
 * Decide what usage fields the pass-completed entry should carry (§8a).
 *
 * Four outcomes:
 *  - no usage reported  → `usageStatus: 'unreported'` and NO `usage` key. Never a
 *    zeroed object: `aggregateSpend` would count that as a measured free call,
 *    collapsing "unknown" into "free".
 *  - fresh usage        → the block plus `usageStatus: 'claimed'`. Never
 *    'reported' — shape validation cannot prove a provider actually emitted
 *    these counters, and 'reported' is reserved for adapter-attested telemetry.
 *  - already recorded, same spend → carry no usage again (the ledger keeps its
 *    original carrier), so a retry aggregates to exactly one call.
 *  - already recorded, different spend → conflict; the caller fails closed.
 */
/**
 * Identity of the reviewed packet, for the usage dedup key.
 *
 * BOTH hashes, not just `inputs_hash`: the review packet validates a
 * `prompt_hash` separately because the prompt is part of what was reviewed. Two
 * genuinely different model calls — same diff, revised security prompt — share
 * a revision and an inputs hash, so keying on inputs alone made them collide
 * whenever a caller reused a locally-scoped call id. The collision is not
 * benign in either direction: equal counters silently SUPPRESS the second real
 * call, and different counters REJECT it as a contradictory replay.
 *
 * `:` is a safe separator because both values are hex digests.
 */
function packetIdentity(reviewPacket) {
  const prompt = typeof reviewPacket?.prompt_hash === 'string' ? reviewPacket.prompt_hash : '';
  const inputs = typeof reviewPacket?.inputs_hash === 'string' ? reviewPacket.inputs_hash : '';
  if (prompt === '' && inputs === '') return null;
  return `${prompt}:${inputs}`;
}

/**
 * Find the first usage conflict across the WHOLE packet, touching nothing.
 *
 * Runs before any manifest append so a rejected packet is side-effect-free.
 * Checks both directions a contradiction can arrive from:
 *   - against the LEDGER, for a replay of a callId already recorded;
 *   - against EARLIER PASSES in this same packet, for two passes that claim
 *     the same callId with different counters — a packet that is internally
 *     inconsistent, which the per-pass check could never see because the first
 *     of the two had not been recorded yet when it ran.
 *
 * Returns the error string, or null when the packet is clean.
 */
function firstUsageConflict(passes, { revision, packetHash, recorded }) {
  const seen = new Map();
  for (const [index, pass] of (Array.isArray(passes) ? passes : []).entries()) {
    if (pass?.usage === undefined) continue;
    const hasCallId = typeof pass.callId === 'string' && pass.callId.trim().length > 0;
    if (!hasCallId) continue;
    const callKey = usageCallKey(revision, packetHash, pass.callId);
    const prior = seen.has(callKey) ? seen.get(callKey) : recorded.get(callKey);
    if (prior !== undefined && !sameUsage(prior, pass.usage)) {
      return `pass ${index + 1}: usage replay conflict for callId ${JSON.stringify(pass.callId)} — the ledger already `
        + `records ${JSON.stringify(prior)} for this call but the packet now reports `
        + `${JSON.stringify(pass.usage)}. Refusing to record contradictory spend for one model call.`;
    }
    if (prior === undefined) seen.set(callKey, pass.usage);
  }
  return null;
}

function usageCarrierFor({ pass, revision, packetHash, recorded }) {
  // Everything goes under `data`, because that is where the reader looks:
  // `aggregateSpend` reads `entry.data.usage`. A flat `usage` field would be
  // recorded faithfully and counted by nothing.
  const carrier = (data) => ({ payload: { gate: 'prosecute', data } });

  // `callKey`, never `key`: since T2 this module also threads `key`, the HMAC
  // key that SIGNS ledger entries. Two different secrets-adjacent meanings for
  // one name in one file is how a signing key ends up somewhere it should not
  // be. The recorded FIELD stays `usageCallKey` — that is on-ledger schema.
  if (pass?.usage === undefined) return { ...carrier({ usageStatus: 'unreported' }), callKey: null };

  const hasCallId = typeof pass.callId === 'string' && pass.callId.trim().length > 0;
  const callKey = hasCallId ? usageCallKey(revision, packetHash, pass.callId) : null;
  if (callKey && recorded.has(callKey)) {
    const recordedUsage = recorded.get(callKey);
    if (!sameUsage(recordedUsage, pass.usage)) return { conflict: true, recordedUsage, callKey };
    // Idempotent replay: the spend is already on the ledger, so this entry
    // records the status and a pointer, but NOT the counters again.
    return { ...carrier({ usageStatus: 'claimed', usageReplayOf: callKey }), callKey: null };
  }

  const data = { usage: pass.usage, usageStatus: 'claimed' };
  if (callKey) data.usageCallKey = callKey;
  return { ...carrier(data), callKey };
}

export function runProsecution(input, {
  ticket,
  key = null,
  publicKey,
  trustedDir,
  observedEntries,
  attestationStorePath,
  dir = ADLC_DIR,
  target = input?.target ?? 'working tree',
  base = 'main',
  revision,
  inputPath,
  cwd = process.cwd(),
  requireCrossModel = false,
  authorProvider,
  verifyRepro: requireExecutedRepro = false,
  unsafeNoSandbox = false,
  reproTimeoutMs = 30000,
  verifyReproFn = verifyRepro,
} = {}) {
  ({ dir, cwd } = normalizeManifestDirAndCwd(dir, { cwd: cwd ?? process.cwd() }));
  const lensErrors = [];
  let customLensNames = [];
  try {
    customLensNames = loadCustomLenses({ cwd, dir }).map((l) => l.name);
  } catch (err) {
    lensErrors.push(`cannot load custom lenses: ${err.message}`);
  }
  const errors = [...lensErrors, ...validateInput(input, { customLenses: customLensNames })];
  if (!ticket) errors.push('ticket is required for P5 evidence');
  // FAIL CLOSED: a trust-root-tier prosecution cannot prove the reviewer was a
  // DISTINCT provider without knowing who the author is. The author identity must
  // come from the prosecution invocation (--author-provider / ADLC_AUTHOR_PROVIDER),
  // never from the attestation (which the author fully controls).
  if (requireCrossModel && (typeof authorProvider !== 'string' || authorProvider.trim() === '')) {
    errors.push('trust-root-tier prosecution requires --author-provider (or ADLC_AUTHOR_PROVIDER) to anchor author identity for the cross-model gate');
  }
  let resolvedObservedEntries = observedEntries;
  if (requireCrossModel && resolvedObservedEntries === undefined && attestationStorePath) {
    let effectivePub = publicKey ?? null;
    if (publicKey === undefined && trustedDir) {
      const pubRes = readAdminPublicKey(trustedDir);
      if (pubRes.status === 'error') {
        errors.push(`${ADMIN_PUB_FILENAME}: ${pubRes.reason}`);
      } else {
        effectivePub = pubRes.publicKey;
      }
    }
    if (errors.length === 0) {
      try {
        resolvedObservedEntries = readObservedAttestations(attestationStorePath, { key, publicKey: effectivePub });
      } catch (err) {
        errors.push(`attestation store unreadable: ${err.message}`);
      }
    }
  }
  const resolvedRevision = resolveProsecutionRevision({ cwd, dir, base, revision, input, inputPath });
  // #365 Decision 2 / AC15 — refuse to attest while an untracked-and-NOT-ignored file is
  // present. The change-set identity deliberately excludes untracked files, so without this
  // runtime check an untracked scratch file could change what a review actually observed
  // without moving the identity at all. Same ignorePaths as the identity, so the manifest
  // itself, an --input file, and review evidence never trigger it.
  //
  // Skipped when `revision` is EXPLICIT (matching resolveChangeSetRevision's own short-circuit):
  // an explicit revision is not auto-resolved from the working tree at all, so the rationale for
  // this refusal — the identity silently disagreeing with what was executed — does not apply. A
  // caller naming its own revision has already taken responsibility for what it means.
  const revisionIsExplicit = revision !== undefined && revision !== null && String(revision).trim() !== '';
  if (!revisionIsExplicit) {
    try {
      const untrackedPaths = untrackedNonIgnoredPaths({ cwd, ignorePaths: revisionIgnorePaths(cwd, dir, input, inputPath) });
      if (untrackedPaths.length > 0) {
        errors.push(`refusing to attest: untracked, non-ignored file(s) present in the working tree — ${untrackedPaths.join(', ')}`);
      }
    } catch (err) {
      errors.push(`cannot verify the working tree is free of untracked files: ${err.message}`);
    }
  }
  const ticketBinding = ticket ? ticketDefinitionHash(cwd, ticket, dir) : null;
  const ticketHash = ticketBinding?.ticketHash ?? null;
  const storeHash = ticketBinding?.storeHash ?? null;
  const binding = { ticketHash, storeHash, bindingScope: 'ticket' };
  if (ticket && !ticketBinding) errors.push(`ticket definition not found for ${ticket}; define it in the active ADLC ticket store`);
  if (!resolvedRevision) errors.push('revision could not be resolved; pass --revision or run inside a git worktree');
  let transcript;
  let reviewPacket;
  if (input?.provenance?.transcript) {
    transcript = transcriptProof(input.provenance.transcript, cwd, {
      ticket: ticket ?? '',
      revision: resolvedRevision ?? '',
      dir,
    });
    if (typeof transcript === 'string') errors.push(transcript);
  }
  if (input?.review_packet && resolvedRevision) {
    reviewPacket = reviewPacketProof(input.review_packet, cwd, resolvedRevision, dir);
    if (Array.isArray(reviewPacket)) errors.push(...reviewPacket);
  }
  if (errors.length > 0) {
    return { status: 'op-error', exitCode: 1, errors };
  }
  const inputEvidencePath = inputPath ? resolve(cwd, inputPath) : null;

  let consecutiveDry = 0;
  const passResults = [];
  const seeded = seedOpenFindingsFromManifest(dir, ticket, resolvedRevision, cwd);
  // Before the first append, like every other refusal in this function — see
  // the rollback note below: a rejected run must leave no trace.
  if (seeded.errors.length > 0) return { status: 'op-error', exitCode: 1, errors: seeded.errors };
  const openFindings = seeded.openFindings;
  const deferredFindings = seeded.deferredFindings;
  // Packet identity for the usage carrier: the review packet's own inputs hash
  // when it has one, so "the same call" means the same reviewed content.
  const usagePacketHash = packetIdentity(input?.review_packet);
  const alreadyRecordedUsage = recordedUsageByCall(dir);

  // A REJECTED RUN MUST LEAVE NO TRACE. The manifest is append-only, so an
  // op-error returned from inside the pass loop cannot undo the pass-started,
  // finding, and dry-pass entries already written — and a stray
  // `p5-finding-killed` is not inert: seedOpenFindingsFromManifest consumes it
  // on the NEXT run and drops a previously verified finding, so a rejected
  // replay could retire a real finding and let a later dry pass approve.
  // Every usage conflict is therefore resolved BEFORE the first append
  // (adversarial-review CRITICAL, rollback).
  const usageConflict = firstUsageConflict(input.passes, {
    revision: resolvedRevision,
    packetHash: usagePacketHash,
    recorded: alreadyRecordedUsage,
  });
  if (usageConflict) {
    return { status: 'op-error', exitCode: 1, errors: [usageConflict] };
  }

  // Pre-append executable repro verification so operational or schema failures
  // never pollute the append-only manifest.
  const simOpen = cloneOpenFindings(openFindings);
  const reproVerifications = new Map();
  const refutedKills = new Set();
  for (const [passIdx, pass] of input.passes.entries()) {
    const passNo = passIdx + 1;
    for (const [findingIdx, finding] of pass.findings.entries()) {
      const identity = findingIdentity(finding);
      const matchingOpen = simOpen.get(identity) ?? openEntryIgnoringSeverity(simOpen, finding);
      const specs = reproSpecsFor(finding, matchingOpen);
      const keyId = `${passIdx}:${findingIdx}`;
      if (requireExecutedRepro && (finding.verified_status === 'verified' || finding.verified_status === 'killed') && specs.length === 0) {
        return {
          status: 'op-error',
          exitCode: 1,
          errors: [
            `pass ${passNo} finding ${findingIdx + 1} (${finding.id}): --verify-repro requires an executable repro_cmd (prose-only verification is not accepted)`,
          ],
        };
      }
      if (specs.length > 0) {
        let recordedVerification = null;
        let firstRefutingVerification = null;
        for (const spec of specs) {
          const res = verifyReproFn({
            cmd: spec.cmd,
            expectFail: spec.expectFail,
            timeoutMs: spec.timeoutMs ?? reproTimeoutMs,
            root: cwd,
            unsafeNoSandbox,
          });
          if (res.operationalError) {
            return {
              status: 'op-error',
              exitCode: 1,
              errors: [
                `pass ${passNo} finding ${findingIdx + 1} (${finding.id}): verifyRepro operational failure: ${res.error || res.stderr}`,
              ],
            };
          }
          if (finding.verified_status === 'verified' && !res.reproduced) {
            return {
              status: 'op-error',
              exitCode: 1,
              errors: [
                `pass ${passNo} finding ${findingIdx + 1} (${finding.id}): repro_cmd did not reproduce claimed verified finding (status ${res.status})`,
              ],
            };
          }
          const verificationRecord = {
            cmd: spec.cmd,
            expectFail: spec.expectFail,
            reproduced: res.reproduced,
            exitCode: res.exitCode,
            status: res.status,
            signal: res.signal ?? null,
            sandbox: res.sandbox ?? 'none',
          };
          if (!recordedVerification) {
            recordedVerification = verificationRecord;
          }
          if (finding.verified_status === 'killed' && res.reproduced) {
            refutedKills.add(keyId);
            if (!firstRefutingVerification) {
              firstRefutingVerification = verificationRecord;
            }
          }
        }
        reproVerifications.set(keyId, firstRefutingVerification ?? recordedVerification);
      }
      if (finding.verified_status === 'verified' || finding.verified_status === 'needs-human') {
        mergeOpenFinding(simOpen, identity, finding);
      } else if (finding.verified_status === 'killed') {
        if (refutedKills.has(keyId)) {
          if (simOpen.has(identity) || !matchingOpen) {
            mergeOpenFinding(simOpen, identity, finding, { preserveFinding: true });
          }
        } else {
          simOpen.delete(identity);
        }
      } else if (finding.verified_status === 'deferred') {
        if (!matchingOpen || canDeferFinding(matchingOpen.finding.severity, finding.severity)) {
          if (matchingOpen) simOpen.delete(findingIdentity(matchingOpen.finding));
        }
      }
    }
  }

  for (const [index, pass] of input.passes.entries()) {
    const passNo = index + 1;
    writeEvidence('p5-pass-started', {
      ticket,
      target,
      revision: resolvedRevision,
      pass: passNo,
      lens: pass.lens,
      provenance: input.provenance,
      transcript,
      reviewPacket,
      inputPath: inputEvidencePath,
      ticketHash,
      storeHash,
      bindingScope: 'ticket',
    }, dir, cwd, key);

    let passBlockedDry = false;
    for (const [findingIdx, finding] of pass.findings.entries()) {
      const keyId = `${index}:${findingIdx}`;
      const reproVerification = reproVerifications.get(keyId);
      const identity = findingIdentity(finding);
      const matchingOpen = openFindings.get(identity) ?? openEntryIgnoringSeverity(openFindings, finding);
      const deferRejected = finding.verified_status === 'deferred'
        && Boolean(matchingOpen)
        && !canDeferFinding(matchingOpen.finding.severity, finding.severity);
      const killRefuted = finding.verified_status === 'killed' && refutedKills.has(keyId);

      writeEvidence('p5-finding-raw', {
        ticket,
        target,
        revision: resolvedRevision,
        pass: passNo,
        lens: pass.lens,
        finding,
        ...(reproVerification ? { reproVerification } : {}),
        ...binding,
      }, dir, cwd, key);

      if (deferRejected) {
        passBlockedDry = true;
        writeEvidence('p5-finding-defer-rejected', {
          ticket,
          target,
          revision: resolvedRevision,
          pass: passNo,
          lens: pass.lens,
          finding,
          openSeverity: matchingOpen.finding.severity,
          ...binding,
        }, dir, cwd, key);
        continue;
      }

      if (killRefuted) {
        passBlockedDry = true;
        writeEvidence('p5-finding-kill-refuted', {
          ticket,
          target,
          revision: resolvedRevision,
          pass: passNo,
          lens: pass.lens,
          finding,
          reproVerification,
          ...binding,
        }, dir, cwd, key);
        if (openFindings.has(identity) || !matchingOpen) {
          mergeOpenFinding(openFindings, identity, finding, { preserveFinding: true });
        }
        continue;
      }

      writeEvidence(`p5-finding-${finding.verified_status}`, {
        ticket,
        target,
        revision: resolvedRevision,
        pass: passNo,
        lens: pass.lens,
        finding,
        ...(reproVerification ? { reproVerification } : {}),
        ...binding,
      }, dir, cwd, key);

      if (finding.verified_status === 'verified' || finding.verified_status === 'needs-human') {
        mergeOpenFinding(openFindings, identity, finding);
      } else if (finding.verified_status === 'killed') {
        openFindings.delete(identity);
      } else if (finding.verified_status === 'deferred') {
        if (matchingOpen) openFindings.delete(findingIdentity(matchingOpen.finding));
        deferredFindings.set(identity, finding);
      }
    }

    const result = classifyPass(pass);
    const passDry = result.dry && !passBlockedDry;
    if (passDry) {
      consecutiveDry += 1;
      writeEvidence('p5-dry-pass', {
        ticket,
        target,
        revision: resolvedRevision,
        pass: passNo,
        lens: pass.lens,
        consecutiveDry,
        dryEvidence: pass.dry_evidence ?? null,
        ...binding,
      }, dir, cwd, key);
    } else {
      consecutiveDry = 0;
    }

    // §8a usage carrier. The pass-completed entry is the SOLE carrier for this
    // pass: one prosecution pass emits pass-started, a finding entry each, and
    // this one, and `aggregateSpend` counts a call per entry carrying
    // `data.usage` — so attaching it to more than one would multiply the pass's
    // spend by its entry count.
    //
    // `gate: 'prosecute'` is what makes the spend attributable: aggregateSpend
    // derives the phase from `PHASE_BY_GATE[entry.gate]`, and an entry without
    // it lands in `unphased` instead of P5. It is safe alongside `type` because
    // every existing reader resolves `entry.type ?? entry.gate`, so `type` still
    // wins for the P5 evidence assertions.
    const usageCarrier = usageCarrierFor({
      pass,
      revision: resolvedRevision,
      packetHash: usagePacketHash,
      recorded: alreadyRecordedUsage,
    });
    if (usageCarrier.conflict) {
      return {
        status: 'op-error',
        exitCode: 1,
        errors: [
          `pass ${passNo}: usage replay conflict for callId ${JSON.stringify(pass.callId)} — the ledger already ` +
            `records ${JSON.stringify(usageCarrier.recordedUsage)} for this call but the packet now reports ` +
            `${JSON.stringify(pass.usage)}. Refusing to record contradictory spend for one model call.`,
        ],
      };
    }

    writeEvidence('p5-pass-completed', {
      ticket,
      target,
      revision: resolvedRevision,
      pass: passNo,
      lens: pass.lens,
      dry: passDry,
      verified: result.verified.length,
      killed: result.killed.length,
      needsHuman: result.needsHuman.length,
      deferred: result.deferred.length,
      consecutiveDry,
      ...binding,
      ...usageCarrier.payload,
    }, dir, cwd, key);
    if (usageCarrier.callKey) alreadyRecordedUsage.set(usageCarrier.callKey, pass.usage);

    passResults.push({
      pass: passNo,
      lens: pass.lens,
      dry: passDry,
      verified: result.verified.length,
      killed: result.killed.length,
      needsHuman: result.needsHuman.length,
      deferred: result.deferred.length,
      consecutiveDry,
    });

  }

  const deferredList = Array.from(deferredFindings.values());
  const deferredIds = deferredList.map((f) => f.id);
  const dryLenses = finalDryLenses(passResults);
  const missingMandatory = MANDATORY_DRY_LENSES.filter((lens) => !dryLenses.has(lens));
  if (consecutiveDry >= 2 && openFindings.size === 0 && dryLenses.size >= 3 && missingMandatory.length === 0) {
    // Trust-root tier: a clean same-model P5 is not sufficient. Require a
    // cross-model adversarial approve from a DISTINCT provider, bound to this
    // revision. Missing -> gate-fail (exit 2), never a silent pass.
    if (requireCrossModel && !hasCrossModelApprove({
      dir,
      ticket,
      revision: resolvedRevision,
      authorProvider,
      key,
      publicKey,
      trustedDir,
      observedEntries: resolvedObservedEntries,
    })) {
      writeEvidence('p5-cross-model-missing', {
        ticket,
        target,
        revision: resolvedRevision,
        pass: passResults.length,
        consecutiveDry,
        dryLenses: Array.from(dryLenses).sort(),
      }, dir, cwd, key);
      return {
        status: 'gate-fail',
        exitCode: 2,
        target,
        ticket,
        revision: resolvedRevision,
        passes: passResults,
        openFindings: [],
        deferredFindings: deferredList,
        deferredIds,
        message: `P5 incomplete: trust-root-tier change requires a cross-model adversarial approve from a distinct provider, recorded at revision ${resolvedRevision}`,
      };
    }
    const headSha = verifiedHeadSha(cwd);
    writeEvidence('p5-complete', {
      ticket,
      target,
      revision: resolvedRevision,
      headSha,
      pass: passResults.length,
      consecutiveDry,
      provenance: input.provenance,
      transcript,
      reviewPacket,
      inputPath: inputEvidencePath,
      dryLenses: Array.from(dryLenses).sort(),
      deferredIds,
      ticketHash,
      storeHash,
      bindingScope: 'ticket',
    }, dir, cwd, key);
    return {
      status: 'pass',
      exitCode: 0,
      target,
      ticket,
      revision: resolvedRevision,
      headSha,
      passes: passResults,
      openFindings: [],
      deferredFindings: deferredList,
      deferredIds,
      message: 'P5 review evidence complete: two consecutive dry passes and three distinct dry lenses recorded',
    };
  }

  return {
    status: 'gate-fail',
    exitCode: 2,
    target,
    ticket,
    revision: resolvedRevision,
    passes: passResults,
    openFindings: Array.from(openFindings.values(), (entry) => entry.finding),
    deferredFindings: deferredList,
    deferredIds,
    message: openFindings.size > 0
      ? 'P5 incomplete: verified or needs-human findings were seen at this revision'
      : consecutiveDry < 2
        ? 'P5 incomplete: convergence budget ended before two consecutive dry passes'
        : dryLenses.size < 3
          ? 'P5 incomplete: fewer than three distinct dry lenses were recorded'
          : `P5 incomplete: mandatory dry lens(es) missing: ${missingMandatory.join(', ')}`,
  };
}
