// The rail-freeze gate: the unbypassable commit-time backstop (#140).
//
// The in-session PreToolUse rail hook blocks Edit/Write/MultiEdit to frozen paths, but a
// shell write form it does not recognize (node -e, python, cp, perl -i, …) still lands
// in the PR diff. This gate rejects that PR. It is therefore the enforcement boundary,
// and every read it trusts comes from the BASE ref rather than the PR's working tree —
// otherwise a PR could edit the ticket store to drop its own rails and self-disable the
// gate in the same change.
//
// Exit contract: 0 = nothing frozen was touched · 2 = a rail or trust root was modified
// · 1 = operational error or unverifiable input (fails the CI job).

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DirectoryTicketStore, GitTreeTicketStore, detectTicketStore, storeHash, validateTickets } from '@adlc/tickets';
import { globMatch } from '@adlc/core/tickets';
import { isManifestFile, isVersionOnlyChange, resolveManifestRevisionPair } from '../version-only.mjs';
import { classifyTrustRootAuthorization } from '../trust-root-authorization.mjs';
import { deny, fail } from './errors.mjs';
import { createGit, parseJson, resolveMergeBase, resolveTrustedBase, trackedAt } from './git.mjs';
import { ownersForPaths } from './codeowners.mjs';
import {
  assertRootTransition,
  baseForestBytes,
  baseManifestBytes,
  committedEvidenceAtHead,
  manifestRawLines,
  validateMigrationEvidence,
  validateNewSegments,
  validateReservedFiles,
  validateSegmentAppendOnly,
  validateSegmentedMigrationEvidence,
  rootTextEndsInCutover,
} from './manifest.mjs';
import { assertEntriesEd25519Signed, readBaseAdminPublicKey } from './manifest-ed25519.mjs';
import { assertArraySuperset, assertExistingSignersUnchanged, rejectNewSigners, stable } from './json-contract.mjs';
import { resolveImmutableTrustRoots } from './trust-roots.mjs';

const RAILS_GUARD_TIMEOUT_MS = 120_000;
export const RAILS_GUARD_MAX_BUFFER = 64 * 1024 * 1024;

// Paths a verified legacy-to-directory migration is allowed to touch. Anything else in
// the same diff means the migration is carrying a payload, and the ceremony is void.
const MIGRATION_ALLOWED_EXACT = new Set([
  '.adlc/tickets.json',
  '.adlc/tickets.archive.json',
  '.adlc/manifest.jsonl',
  '.gitignore',
]);
// manifest.d/ is allowed because a SEGMENTED repo's migration records its
// evidence there (the frozen root cannot carry it); those files are still
// held to the full §9.2/§9.3 and segmented-evidence validation.
const MIGRATION_ALLOWED_PREFIXES = ['.adlc/ticket-archive/', '.adlc/tickets/', '.adlc/manifest.d/'];

/** Whether a migration-only diff may touch `path` — exported so the allowlist
 *  itself is directly testable (its wiring is otherwise reachable only via
 *  the railed entrypoint suite). */
export function migrationDiffAllowsPath(path) {
  return MIGRATION_ALLOWED_EXACT.has(path) || MIGRATION_ALLOWED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/**
 * Run the rail-freeze gate.
 *
 * @param {object} options
 * @param {string} options.cwd repository root (the PR checkout)
 * @param {string} options.base base REF NAME, e.g. `origin/main`
 * @param {NodeJS.ProcessEnv} options.env
 * @param {string[]} [options.additionalTrustRoots] repo-specific trust roots on top of
 *   the defaults. Safe from the command line because the caller that supplies them is
 *   itself a default trust root — see trust-roots.mjs.
 * @param {'inherit'|'pipe'} [options.stdio] how to wire the rails-guard subprocess
 * @returns {{messages: string[], status: number}}
 * @throws {import('./errors.mjs').GateFail|import('./errors.mjs').GateDeny}
 */
export function runRailFreezeGate({ cwd, base, env, additionalTrustRoots = [], stdio = 'inherit', json = false }) {
  const git = createGit(cwd);
  const messages = [];
  const trustedBase = resolveTrustedBase(git, base);
  // A push to the default branch is judged as the protected-base ceremony, but only the
  // push the event describes: its new tip must be the HEAD this run is judging.
  const pushed = readPushContext(env);
  const push = pushed && pushed.head === headObjectId(git) ? pushed : null;

  const baseHasConfig = trackedAt(git, trustedBase, '.adlc/config.json', `git ls-tree '${base}' config`);
  if (baseHasConfig) validateConfigIntegrity({ git, cwd, base, trustedBase });

  // ---- the trusted rail set -------------------------------------------------------
  let baseSnapshot = null;
  try {
    baseSnapshot = new GitTreeTicketStore({ cwd, revision: trustedBase }).load();
  } catch (error) {
    if (error.code !== 'STORE_NOT_FOUND') {
      fail(`cannot load trusted-base ticket store: ${error.code ?? 'UNEXPECTED'}: ${error.message}`);
    }
    if (baseHasConfig) {
      messages.push(`no ticket store at ${base} — protecting ADLC trust roots only.`);
    } else {
      // Nothing is frozen yet, so the only thing left to check is that this PR is not
      // seeding evidence — via the ROOT or via SEGMENTS. Same diff-not-filesystem
      // rule as the main manifest block (#314): an untracked gitignored manifest is
      // in zero commits and does not count. The root check alone leaves
      // segments as a seeding vector in exactly the branch a hostile
      // bootstrap PR would arrive through, so both are checked.
      const bootstrap = committedEvidenceAtHead(git);
      if (bootstrap.root.text.trim()) {
        fail('first bootstrap PR cannot introduce pre-populated .adlc/manifest.jsonl evidence');
      }
      if (bootstrap.segments.size > 0) {
        fail('first bootstrap PR cannot introduce pre-populated .adlc/manifest.d/ segment evidence');
      }
      validateReservedFiles({ baseMarker: null, headMarker: bootstrap.marker });
      messages.push(`no ticket store at ${base} — nothing was frozen.`);
      return { messages, status: 0 };
    }
  }
  const baseTickets = baseSnapshot?.mutableTickets() ?? [];

  // T36 — rails completion lifecycle. A completed ticket's build-time rails auto-expire,
  // so a merged ticket no longer needs a manual admin rail lift.
  //
  // TRUST ANCHOR: the `completed: true` field on the ticket in the BASE TIP store. This
  // is forge-resistant WITHOUT trusting the manifest — which this gate CANNOT verify (it
  // holds no signing key, and append-only does not stop a two-PR append of a fake
  // completion entry). Instead it reuses the gate's own enforced trust: base ticket
  // contracts cannot change in a PR (below), so only the protected-base admin ceremony
  // can set `completed`, and it is read from the BASE TIP, never HEAD, so a builder
  // cannot self-unfreeze in their own PR. FAIL CLOSED: only a strict boolean `true`
  // lifts, and a path frozen by any still-in-flight ticket stays frozen via the union of
  // the rest.
  //
  // The TIP is deliberate, and it did NOT follow the store comparison down to the
  // merge-base (T-01M0122YKBY211SPJNFGPCH4TN). Reading completion from the tip is the
  // forge-resistance design above; reading rails from the tip can only WIDEN the frozen
  // set for a stale PR, which is the fail-safe direction. The comparison below asks a
  // different question — what did THIS PR change — and only the merge-base answers it.
  //
  // Nor does the merge-base comparison loosen this anchor — but only because the bounded
  // completion allowance below reads the tip's RAILS too. An earlier draft argued that a
  // conflict-free merge implies the base never touched the same ticket, so the two bases
  // must agree. That is FALSE and was measured to be false: git merges a `rails` array
  // added near the top of a ticket shard with a `completed: true` appended at the bottom
  // without a conflict, yielding a ticket that carries both. See
  // isCompletionAnnotationOnly for the guard that closes it.
  const rails = [];
  for (const ticket of baseTickets) {
    if (ticket.completed === true) continue;
    for (const rail of ticket.rails ?? []) rails.push(rail);
  }

  // ---- ticket-store integrity, including the migration ceremony ---------------------
  const migration = baseSnapshot
    ? verifyTicketStore({ git, cwd, trustedBase, baseSnapshot, baseTickets, push })
    : { verified: false, storeHash: null, archiveHash: null };

  // ---- manifest evidence ------------------------------------------------------------
  verifyManifest({ git, trustedBase, base, migration });

  // ---- the frozen set ---------------------------------------------------------------
  const immutableTrustRoots = resolveImmutableTrustRoots({
    additional: additionalTrustRoots,
    verifiedMigration: migration.verified,
    bootstrapped: Boolean(rails.length || baseHasConfig),
  });
  let unique = [...new Set([...rails, ...immutableTrustRoots])];
  if (unique.length === 0) {
    messages.push(`no rails declared at ${base} — nothing frozen.`);
    return { messages, status: 0 };
  }

  if (immutableTrustRoots.length) {
    unique = enforceTrustRoots({ git, env, trustedBase, immutableTrustRoots, unique, rails, messages, cwd });
  }

  // ---- sanctioned rail AUTHORING (T-01M0122Y3JYM04D2VZC3026G3B) ---------------------
  const sanctionedAdds = sanctionedRailAdditions({ git, trustedBase, baseTickets, immutableTrustRoots, messages });

  // ---- render the verdict -----------------------------------------------------------
  const railFlags = unique.map((rail) => `--rails=${rail}`);
  const sanctionedFlags = sanctionedAdds.map((path) => `--sanctioned-add=${path}`);
  const argv = [
    '--base', trustedBase,
    ...railFlags,
    ...sanctionedFlags,
    ...(json ? ['--json'] : []),
  ];
  const bin = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'rails-guard.mjs');
  const spawnOpts = json
    ? { cwd, stdio: 'pipe', encoding: 'utf8', timeout: RAILS_GUARD_TIMEOUT_MS, maxBuffer: RAILS_GUARD_MAX_BUFFER }
    : { cwd, stdio, timeout: RAILS_GUARD_TIMEOUT_MS, maxBuffer: RAILS_GUARD_MAX_BUFFER };
  const result = spawnSync(process.execPath, [bin, ...argv], spawnOpts);
  if (result.error) fail(`could not run rails-guard: ${result.error.message}`);
  if (result.signal) fail(`rails-guard timed out or was killed by ${result.signal}`);
  const status = typeof result.status === 'number' ? result.status : 1;
  if (json) {
    let railsGuard = null;
    const rawStdout = typeof result.stdout === 'string' ? result.stdout.trim() : '';
    const rawStderr = typeof result.stderr === 'string' ? result.stderr.trim() : '';
    if (rawStdout) {
      try {
        railsGuard = JSON.parse(rawStdout);
      } catch {
        railsGuard = { rawStdout, rawStderr: typeof result.stderr === 'string' ? result.stderr : '' };
      }
    }
    const error = status !== 0 && !rawStdout && rawStderr ? rawStderr : undefined;
    return { messages, status, railsGuard, ...(error ? { error } : {}) };
  }
  return { messages, status };
}

/**
 * Config-integrity checks that need no GitHub Actions context.
 *
 * Deliberately NARROWER than the bootstrap step: it does not verify CODEOWNERS coverage,
 * probe the signed runner, or run the first-bootstrap ceremony, because none of those
 * are answerable outside a pull_request event. A non-GitHub CI integration must run the
 * bootstrap step too before treating this as a complete enforcement boundary.
 */
function validateConfigIntegrity({ git, cwd, base, trustedBase }) {
  const shown = git(['show', `${trustedBase}:.adlc/config.json`], 'git show base config');
  if (shown.status !== 0) fail('git show failed for an existing base config file (operational error) — failing closed.');
  const headConfigPath = join(cwd, '.adlc/config.json');
  if (!existsSync(headConfigPath)) {
    fail('missing .adlc/config.json; standalone config-integrity gate cannot verify downgrade safety');
  }
  const trusted = parseJson(shown.stdout, `${base}:.adlc/config.json`);
  const head = parseJson(readFileSync(headConfigPath, 'utf8'), 'head .adlc/config.json');

  if (trusted.acknowledgedNewRailBypass !== true) fail('acknowledgedNewRailBypass must already be set on the base branch');
  if (head.acknowledgedNewRailBypass !== true) fail('missing acknowledgedNewRailBypass: true');
  if (trusted.trustedCodeownersAttested === true && head.trustedCodeownersAttested !== true) {
    fail('trustedCodeownersAttested cannot be removed in a PR');
  }
  if (!['signed', 'unsigned-fallback'].includes(trusted.securityMode)) {
    fail('base .adlc/config.json has an unrecognized securityMode; cannot verify downgrade safety');
  }
  if (!['signed', 'unsigned-fallback'].includes(head.securityMode)) fail('head .adlc/config.json has an unrecognized securityMode');
  if (trusted.securityMode === 'signed' && head.securityMode !== 'signed') {
    fail('cannot downgrade securityMode from signed to unsigned-fallback');
  }
  if (trusted.signedEvidenceRequired === true && head.signedEvidenceRequired !== true) {
    fail('cannot remove signedEvidenceRequired from a base config that requires it');
  }
  if ((head.securityMode === 'signed' || head.signedEvidenceRequired === true)
    && trusted.securityMode !== 'signed' && trusted.signedEvidenceRequired !== true) {
    fail('signed mode upgrade requires a protected-base runner ceremony');
  }
  if (typeof trusted.runnerBinarySha256 === 'string' && head.runnerBinarySha256 !== trusted.runnerBinarySha256) {
    fail('runnerBinarySha256 cannot change in a PR');
  }
  if (trusted.signers && typeof trusted.signers === 'object' && !Array.isArray(trusted.signers)) {
    assertExistingSignersUnchanged(trusted.signers, head.signers);
  }
  if (head.signers !== undefined) rejectNewSigners(trusted.signers ?? {}, head.signers);
  assertArraySuperset('revokedKeys', trusted.revokedKeys, head.revokedKeys);
  assertArraySuperset('securitySensitivePatterns', trusted.securitySensitivePatterns, head.securitySensitivePatterns);
  if (typeof trusted.maxBundleAgeDays === 'number'
    && (typeof head.maxBundleAgeDays !== 'number' || head.maxBundleAgeDays > trusted.maxBundleAgeDays)) {
    fail('maxBundleAgeDays can only decrease or stay the same');
  }
}

/**
 * The HEAD ticket store must either preserve every base ticket contract, or BE a
 * verified legacy-to-directory migration.
 *
 * @returns {{verified: boolean, storeHash: string|null, archiveHash: string|null}}
 */
function verifyTicketStore({ git, cwd, trustedBase, baseSnapshot, baseTickets, push }) {
  let headSnapshot;
  try {
    headSnapshot = detectTicketStore({ root: cwd }).load();
  } catch (error) {
    if (error.code === 'STORE_NOT_FOUND') deny('base ticket store was removed or renamed at HEAD');
    return fail(`cannot load HEAD ticket store: ${error.code ?? 'UNEXPECTED'}: ${error.message}`);
  }

  const isMigration = baseSnapshot.formatVersion === 0 && headSnapshot.formatVersion === 1;
  if (!isMigration) {
    if (baseSnapshot.formatVersion !== headSnapshot.formatVersion) {
      deny('ticket store backend changed outside the supported legacy-to-directory migration');
    }
    // Name the ACTUAL backend in the denial. A repo on the sharded directory store that
    // is told its ticket "cannot change in .adlc/tickets.json" is being sent to a file it
    // does not have.
    //
    // The comparison basis is the MERGE-BASE store, not the base tip — this check asks
    // what THIS PR did to the store, and only the merge-base answers that (see
    // ticketsAtMergeBase). Resolved HERE rather than at the top of the gate so a
    // migration PR, which never reaches this branch, gains no new failure mode.
    //
    // The BASE TIP still supplies one input: which tickets declare rails. The bounded
    // completion allowance needs both anchors to stay bounded — see
    // isCompletionAnnotationOnly.
    assertBaseTicketContractsPreserved(
      ticketsAtMergeBase({ git, cwd, trustedBase }),
      headSnapshot.mutableTickets(),
      headSnapshot.formatVersion === 0 ? '.adlc/tickets.json' : 'the .adlc/tickets/ store',
      new Set(baseTickets.filter((ticket) => (ticket.rails?.length ?? 0) > 0).map((ticket) => ticket.id)),
      Boolean(push)
    );
    return { verified: false, storeHash: null, archiveHash: null };
  }

  // A migration may only RESHAPE. The logical content on both sides must hash identically,
  // so the ceremony can never be a cover for editing a ticket.
  if (baseSnapshot.hash !== headSnapshot.hash) deny('legacy-to-directory migration changed logical ticket content');

  const baseHasLegacyArchive = trackedAt(git, trustedBase, '.adlc/tickets.archive.json', 'git ls-tree base legacy archive');
  let baseArchivedTickets = [];
  if (baseHasLegacyArchive) {
    const shown = git(['show', `${trustedBase}:.adlc/tickets.archive.json`], 'git show base legacy archive');
    if (shown.status !== 0) fail('cannot read existing trusted-base legacy archive');
    const parsed = parseJson(shown.stdout, `${trustedBase}:.adlc/tickets.archive.json`);
    if (!parsed || !Array.isArray(parsed.tickets)) fail('base legacy archive has no tickets array');
    try {
      validateTickets(parsed.tickets, { archive: true, validateGraph: false });
    } catch (error) {
      fail(`base legacy archive is invalid: ${error.message}`);
    }
    baseArchivedTickets = parsed.tickets;
  }

  let headArchive;
  try {
    headArchive = new DirectoryTicketStore(join(cwd, '.adlc/ticket-archive'), { archive: true }).load();
  } catch (error) {
    return fail(`cannot load migrated ticket archive: ${error.code ?? 'UNEXPECTED'}: ${error.message}`);
  }
  if (headArchive.hash !== storeHash(baseArchivedTickets)) deny('legacy-to-directory migration changed logical archive content');

  const diff = git(['diff', '--name-only', `${trustedBase}...HEAD`], 'git diff migration shape');
  if (diff.status !== 0) fail('cannot verify migration diff shape');
  const allowed = diff.stdout.trim().split('\n').filter(Boolean).every((path) =>
    migrationDiffAllowsPath(path));
  if (!allowed) deny('legacy-to-directory transition must be a dedicated migration-only diff');

  return { verified: true, storeHash: headSnapshot.hash, archiveHash: headArchive.hash };
}

/**
 * #104/T36 — the ONE change to an existing base ticket a PR may make is adding
 * `completed: true` to a ticket that froze NO rails at base.
 *
 * Rationale: the only effect of `completed` is to expire that ticket's rails, so
 * annotating a RAILS-LESS ticket grants ZERO privilege — nothing to unfreeze — which
 * lets `ticket-prune` tombstone a shipped ticket in an ordinary PR instead of removing
 * it destructively. Strictly bounded: base must have declared no rails and no
 * `completed` field, and head must be EXACTLY base plus `completed: true`. Any other
 * field change, a non-`true` value, or a railed ticket stays denied, so T36's forge
 * resistance is fully intact for anything that could unfreeze a path.
 *
 * `railedAtBaseTip` is a FACT the caller must supply, not an option. It defaults to
 * `true` — the conservative verdict — so a caller that omits it is denied the allowance
 * rather than silently granted it; an omission must never be the fail-open direction.
 */
export function isCompletionAnnotationOnly(baseTicket, headTicket, railedAtBaseTip = true) {
  const baseRails = Array.isArray(baseTicket.rails) ? baseTicket.rails : [];
  if (baseRails.length > 0) return false;
  // RAILLESS AT BOTH ANCHORS, not just at the branch point. Once the comparison is
  // merge-base-anchored, the merge-base copy alone stops being sufficient: the base can
  // ADD rails to a ticket after the branch point, and git merges a `rails` array
  // inserted near the top of a shard with a `completed: true` appended at the bottom
  // WITHOUT a conflict — measured, not assumed. The merged ticket would then carry rails
  // AND completion, and T36 reads completion from the tip, expiring a rail no ceremony
  // ever lifted. A ticket railed at the BASE TIP therefore never qualifies, whatever the
  // branch point said (codex cross-model review R1). This only ever DENIES more than the
  // merge-base check alone, and never more than the base-tip check it replaced.
  if (railedAtBaseTip) return false;
  return gainsOnlyCompletion(baseTicket, headTicket);
}

/**
 * True when `headTicket` is exactly `baseTicket` plus `completed: true`. A base that
 * already carries a `completed` field never qualifies: without that field the head can
 * never equal it. Any other difference, or a value other than `true`, is not a completion.
 */
function gainsOnlyCompletion(baseTicket, headTicket) {
  if (headTicket.completed !== true) return false;
  const { completed, ...headWithoutCompleted } = headTicket;
  return stable(headWithoutCompleted) === stable(baseTicket);
}

/**
 * The ticket store as it stood at the BRANCH POINT — the only basis on which
 * "did this PR alter a ticket" is answerable (T-01M0122YKBY211SPJNFGPCH4TN).
 *
 * Anchored to the base TIP instead, every store change the base absorbed after the
 * branch point shows up as a reverse-direction difference: PR #509 batch-marked 42
 * tickets `completed: true` on main, and PR #493 — nine added shards, no ticket touched —
 * was then denied for "altering" one of them, because its stale tree carried the
 * un-annotated copy. A base-side ADD reads as a removal the same way. Only a rebase
 * cleared it, and every long-lived PR re-hits it after the next store change on base.
 * This is the #506 defect class one gate over, and it takes #506's fix.
 *
 * Merge semantics say the same thing: a ticket the PR leaves at its merge-base content
 * contributes nothing when the change merges (three-way merge resolves to the base side),
 * and a ticket added only on the base is kept by the merge, never deleted by it.
 *
 * WHAT THIS DOES NOT WEAKEN: the rails union and the T36 `completed` trust anchor still
 * read the BASE TIP (see runRailFreezeGate), so a PR cannot expire a rail by editing the
 * store at HEAD no matter what this comparison concludes. This check is the store's own
 * integrity backstop, not the mechanism that keeps a path frozen.
 *
 * STORE ABSENT AT THE MERGE-BASE (a branch that predates the store) → no contracts
 * existed to preserve, so the comparison is vacuous rather than a mass false removal.
 * Safe for the same reason: nothing is unfrozen by it. Any OTHER load error is
 * unverifiable input and fails closed, exactly as the base-tip load does.
 */
function ticketsAtMergeBase({ git, cwd, trustedBase }) {
  const mergeBase = resolveMergeBase(git, trustedBase, 'git merge-base (ticket-store comparison)');
  try {
    return new GitTreeTicketStore({ cwd, revision: mergeBase }).load().mutableTickets();
  } catch (error) {
    if (error.code === 'STORE_NOT_FOUND') return [];
    return fail(`cannot load merge-base ticket store: ${error.code ?? 'UNEXPECTED'}: ${error.message}`);
  }
}

/**
 * Every base ticket must survive unchanged, except for a completion.
 *
 * In a PR only a railless ticket may be completed (isCompletionAnnotationOnly). A push to
 * the default branch is the protected-base ceremony T36 names as the one place a railed
 * ticket may be completed, so there any ticket may gain `completed: true` and nothing
 * else. Rails are still read from the base tip, so a push that completes a ticket cannot
 * also edit the paths that ticket freezes.
 */
function assertBaseTicketContractsPreserved(baseTickets, headTickets, storeLabel, railedAtBaseTip, protectedBasePush) {
  const where = protectedBasePush ? 'in a push to the default branch' : 'in a PR';
  const headById = new Map(headTickets.map((ticket) => [ticket.id, ticket]));
  for (const baseTicket of baseTickets) {
    const headTicket = headById.get(baseTicket.id);
    if (!headTicket) deny(`base ticket ${baseTicket.id} cannot be removed from ${storeLabel} ${where}`);
    if (stable(headTicket) === stable(baseTicket)) continue;
    const completed = protectedBasePush
      ? gainsOnlyCompletion(baseTicket, headTicket)
      : isCompletionAnnotationOnly(baseTicket, headTicket, railedAtBaseTip.has(baseTicket.id));
    if (!completed) deny(`base ticket ${baseTicket.id} contract cannot change in ${storeLabel} ${where}`);
  }
}

/**
 * Manifest evidence must be append-only once it exists, and un-seeded before
 * it does — for the root AND (spec §9.1–9.3) every committed segment file
 * under `.adlc/manifest.d/`. Root and forest are read from ONE pinned rev:
 * separate pins would be the #314 round-7 TOCTOU spread across files.
 */
export function verifyManifest({ git, trustedBase, base, migration }) {
  const baseHasManifest = trackedAt(git, trustedBase, '.adlc/manifest.jsonl', `git ls-tree '${base}' manifest`);
  const snapshot = committedEvidenceAtHead(git);
  const baseSegments = baseForestBytes(git, trustedBase);
  // ONE base-root read, kept as the RAW buffer (utf8 is non-injective; the
  // append-only compare must see the real bytes). Read before any validator
  // so every consumer shares the same snapshot.
  const baseRootBytes = baseHasManifest ? baseManifestBytes(git, trustedBase) : null;
  const baseRootText = baseRootBytes === null ? '' : baseRootBytes.toString('utf8');

  // The marker is a trust file: frozen byte-identical once it exists at base;
  // a NEW one may only arrive greenfield (no base evidence) or alongside a
  // cutover in this same PR (a committed .lineage was already denied inside
  // the snapshot read).
  const headRootCutover = snapshot.root.present && rootTextEndsInCutover(snapshot.root.text);
  const baseRootCutover = rootTextEndsInCutover(baseRootText);
  validateReservedFiles({
    baseMarker: baseSegments.marker,
    headMarker: snapshot.marker,
    baseRootHasEntries: baseRootText.trim().length > 0,
    headRootCutover,
    headRootGainedEntries: (snapshot.root.bytes?.length ?? 0) > (baseRootBytes?.length ?? 0),
    newlyCutover: headRootCutover && !baseRootCutover,
  });

  // The forest's declared authentication mode, read leniently from the HEAD
  // marker (frozen equal to base above once one exists). 'keyed' turns on
  // presence-only signature discipline for new segments and continuations.
  let forestAuth = null;
  if (snapshot.marker !== null) {
    try { forestAuth = JSON.parse(snapshot.marker.toString('utf8'))?.auth ?? null; } catch { forestAuth = null; }
  }
  // A cutover-tailed root implies a KEYED forest: the ceremony refuses to
  // run without a key (§8 step 1) and always writes auth "keyed", so a
  // keyless marker beside a cutover root is a state no producer creates —
  // the stronger signal wins, and losing the marker does not drop the
  // discipline either.
  if (headRootCutover) forestAuth = 'keyed';

  // Lazily resolve trustedBase:.adlc/admin.pub ONLY when this PR actually adds
  // or extends a segment or appends to root so non-manifest trust-root PRs with
  // placeholder admin.pub fixtures fall through to enforceTrustRoots (exit 2).
  const hasNewSegment = [...snapshot.segments.keys()].some((name) => !baseSegments.segments.has(name));
  const hasExtendedSegment = [...baseSegments.segments.entries()].some(
    ([name, baseBytes]) => (snapshot.segments.get(name)?.length ?? 0) > baseBytes.length,
  );
  const hasRootAppend = baseHasManifest
    ? (snapshot.root.bytes?.length ?? 0) > (baseRootBytes?.length ?? 0)
    : snapshot.root.text.trim().length > 0;
  let publicKey = null;
  if (hasNewSegment || hasExtendedSegment || hasRootAppend) {
    const baseAdminPub = readBaseAdminPublicKey(git, trustedBase);
    if (baseAdminPub.status === 'error') {
      fail(`base .adlc/admin.pub: ${baseAdminPub.reason} — failing closed.`);
    }
    publicKey = baseAdminPub.publicKey;
  }

  // §9.2 — committed segments are append-only, per file; deletion/rename denies.
  validateSegmentAppendOnly(baseSegments.segments, snapshot.segments, {
    forestAuth,
    publicKey,
    headRootBytes: snapshot.root.bytes ?? null,
  });

  // §9.3 — segments new in this PR: grammar, internal chain, anchor
  // resolution within the HEAD forest, cycle check. anchor:null is judged
  // against the BASE tree's root (§7.1's two-branch fork rule).
  validateNewSegments({
    headSegments: snapshot.segments,
    baseSegmentNames: new Set(baseSegments.segments.keys()),
    // Entry presence, not file existence: bootstrap creates the root EMPTY
    // by design, and the writer mints anchor:null when there is no head
    // line to anchor to — an empty tracked root must not deny it.
    baseRootPresent: baseRootText.trim().length > 0,
    headRootText: snapshot.root.present ? snapshot.root.text : null,
    headRootBytes: snapshot.root.bytes ?? null,
    forestAuth,
    publicKey,
  });

  // Once the BASE is segmented, evidence — including the ticket-store
  // migration's — lives in segments: the frozen root cannot carry it, and
  // assertRootTransition's frozen path deliberately does not look for it.
  const baseSegmented = baseSegments.marker !== null || rootTextEndsInCutover(baseRootText);
  if (migration.verified && baseSegmented) {
    validateSegmentedMigrationEvidence({
      baseSegments: baseSegments.segments,
      headSegments: snapshot.segments,
      storeHash: migration.storeHash,
      archiveHash: migration.archiveHash,
    });
  }

  if (baseHasManifest) {
    // §9.1 — byte-prefix pre-cutover (ordinary appends stay legal; a region
    // containing cutover/seal entries must be a valid set), byte-identical
    // after. Root-carried migration evidence keeps its existing conditional
    // validation for repos that are NOT yet segmented.
    assertRootTransition({
      basePresent: true,
      baseBytes: baseRootBytes,
      headPresent: snapshot.root.present,
      headBytes: snapshot.root.bytes ?? null,
      migration: baseSegmented ? { verified: false } : migration,
      baseMarkerPresent: baseSegments.marker !== null,
      publicKey,
      headSegments: snapshot.segments,
    });
    return;
  }

  if (migration.verified && baseSegmented) {
    // The evidence was validated against segments above — but this branch is
    // only reached when the BASE HAS NO ROOT, and returning here skipped the
    // un-seeded rule entirely: a segmented 'migration' PR could create a
    // root pre-loaded with arbitrary evidence. A segmented repo's migration
    // writes nothing to the root; at most an EMPTY root may appear.
    if (snapshot.root.text.trim()) {
      fail('a segmented ticket-store migration cannot introduce a populated .adlc/manifest.jsonl — its evidence lives in segments');
    }
    return;
  }

  if (migration.verified) {
    // One snapshot for presence AND validation (#314 round 4) — and the SAME
    // snapshot the forest checks above used, keeping the whole verdict pinned
    // to one rev.
    if (publicKey !== null && snapshot.root.text.trim()) {
      assertEntriesEd25519Signed(manifestRawLines(snapshot.root.text), '.adlc/manifest.jsonl', publicKey);
    }
    validateMigrationEvidence('', snapshot.root.text, migration.storeHash, migration.archiveHash);
    return;
  }

  // Ordinary PR: only a TRACKED manifest ADDED by this diff, carrying evidence, denies.
  if (snapshot.root.text.trim()) {
    deny('.adlc/manifest.jsonl cannot be created with evidence in a PR; create it empty during bootstrap or use the protected-base runner ceremony');
  }
}

/**
 * The one sanctioned escape from the rail freeze: AUTHORING a rail file that the
 * declaring ticket froze before it existed (T-01M0122Y3JYM04D2VZC3026G3B).
 *
 * Once a railed ticket merges, its rail globs freeze paths that may not exist yet,
 * and the build PR that creates the rail test then fails this gate with no escape:
 * T36 expires rails only on `completed: true`, a PR may complete only RAILLESS
 * tickets, and the #141 ceremony never lifts ticket rails. In-session the PreToolUse
 * hook has ADLC_RAILS_BYPASS for exactly this authoring act; this is its CI
 * equivalent, strictly narrower — the FIRST ADDITION only.
 *
 * A path qualifies only when ALL hold, each computed from the PINNED trustedBase:
 *   1. PURE ADDITION — status `A` in every diff view it appears in (worktree AND
 *      --cached, both with rename detection on), so a rename/copy destination is
 *      disqualified by its own `R`/`C` status. An UNDETECTED rename (similarity
 *      below git's threshold surfaces as A+D) cannot slip through either: the `D`
 *      of the source is itself a rail violation, so the gate still denies.
 *   2. ABSENT AT BASE — `git ls-tree <trustedBase> -- <path>` proves the freeze
 *      never covered real content here. Any git failure → not sanctioned.
 *   3. TICKET RAILS ONLY — every matching frozen glob is an in-flight base
 *      ticket's rail; matching ANY immutable trust root disqualifies (the #141
 *      surface is untouched by this exemption).
 *
 * SECURITY: what the freeze protects — an existing rail's CONTENT — stays frozen.
 * The authored file's content faces the same defenses the in-session bypass
 * already relies on: P5 prosecution, the mutation gate, and cross-model review.
 * Every sanction is reported loudly with the declaring ticket id(s), never silent.
 *
 * Fail-closed throughout: any unparseable/failed git output yields NO sanctions,
 * which leaves today's denial in place.
 */
function sanctionedRailAdditions({ git, trustedBase, baseTickets, immutableTrustRoots, messages }) {
  // status per path across both views; a path seen with two DIFFERENT statuses
  // (or any non-A status anywhere) is disqualified.
  const statusByPath = new Map();
  const note = (path, kind) => {
    statusByPath.set(path, statusByPath.has(path) && statusByPath.get(path) !== kind ? 'mixed' : kind);
  };
  for (const cached of [[], ['--cached']]) {
    const res = git(
      ['diff', '--name-status', '-z', '-M', ...cached, trustedBase, '--'],
      `git diff --name-status${cached.length ? ' --cached' : ''} (sanctioned-addition scan)`
    );
    if (res.status !== 0) return []; // fail closed — no sanctions
    const tokens = res.stdout.split('\0').filter((t) => t !== '');
    for (let index = 0; index < tokens.length;) {
      const status = tokens[index++];
      const pathCount = /^[RC]\d*$/.test(status) ? 2 : 1;
      const kind = pathCount === 2 ? 'rename-or-copy' : status;
      for (let p = 0; p < pathCount && index < tokens.length; p++) note(tokens[index++], kind);
    }
  }

  const inFlightRailOwners = new Map(); // glob → ticket ids (completed tickets excluded)
  for (const ticket of baseTickets) {
    if (ticket.completed === true) continue;
    for (const rail of ticket.rails ?? []) {
      if (typeof rail !== 'string' || !rail) continue;
      inFlightRailOwners.set(rail, [...(inFlightRailOwners.get(rail) ?? []), ticket.id]);
    }
  }

  const sanctioned = [];
  for (const [path, status] of statusByPath) {
    if (status !== 'A') continue;
    const owningTickets = new Set();
    for (const [glob, ids] of inFlightRailOwners) {
      if (globMatch(glob, path)) for (const id of ids) owningTickets.add(id);
    }
    if (owningTickets.size === 0) continue; // matches no in-flight ticket rail
    if (immutableTrustRoots.some((root) => root === path || globMatch(root, path))) continue;
    const atBase = git(['--literal-pathspecs', 'ls-tree', trustedBase, '--', path], 'git ls-tree (sanctioned-addition scan)');
    if (atBase.status !== 0 || atBase.stdout.trim() !== '') continue; // exists at base, or unknowable → not an authoring act
    sanctioned.push(path);
    messages.push(
      `sanctioned rail authoring: ${path} — first addition of a declared rail `
      + `(ticket ${[...owningTickets].sort().join(', ')})`
    );
  }
  return sanctioned;
}

function isExemptManifestTrustRoot(path, base, head, cwd) {
  if (!isManifestFile(path)) return false;
  const contents = resolveManifestRevisionPair({ base, head, cwd, file: path });
  return Boolean(contents && isVersionOnlyChange(contents.before, contents.after, path));
}

/**
 * Deny a trust-root change unless the #141 ceremony authorizes it.
 *
 * Returns the rail set with authorized paths LIFTED — otherwise the rails-guard bin
 * below would deny the very change the ceremony just approved. Ticket-declared rails are
 * never lifted; only the specific trust-root paths this PR was authorized to change.
 */
function enforceTrustRoots({ git, env, trustedBase, immutableTrustRoots, unique, rails, messages, cwd }) {
  const headOid = headObjectId(git);

  const diff = git(['diff', '--name-status', '-M', `${trustedBase}...${headOid}`, '--', ...immutableTrustRoots], 'git diff trust roots');
  if (diff.status !== 0) fail('git diff trust roots failed (operational error) — failing closed.');
  if (!diff.stdout.trim()) return unique;

  const changedTrustRoots = diff.stdout
    .trim()
    .split('\n')
    // Capture EVERY path column, not just the last: a rename row is `R100\t<old>\t<new>`,
    // and the frozen path is the OLD one, so both must be considered for owner lookup and
    // for the lift — otherwise a legitimately authorized rename is denied because only
    // <new> was seen.
    .flatMap((line) => line.split('\t').slice(1).map((part) => part.trim()))
    .filter(Boolean);

  // #501 / ADR 0012: a manifest trust root (such as root package.json) whose ONLY
  // differences are version fields and lockstep repins is not an unauthorized
  // trust-root change. Filter it out before checking ceremony authorization.
  const nonExemptChangedRoots = changedTrustRoots.filter(
    (path) => !isExemptManifestTrustRoot(path, trustedBase, headOid, cwd)
  );

  if (nonExemptChangedRoots.length === 0) return unique;

  const decision = authorizeTrustRootChange({ git, env, changedPaths: nonExemptChangedRoots, trustedBase });
  if (!decision.authorized) {
    deny(
      'ADLC trust root changed, deleted, or renamed and the change is NOT authorized '
      + `(${decision.reason}). To authorize: apply the "trust-root-change" label and obtain a `
      + 'non-author CODEOWNER approval; otherwise use the protected-base admin path.\n'
      + diff.stdout.trim()
    );
  }

  // A convenience pointer, NOT the authorization record: the approver is derived from the
  // workflow-provided ADLC_PR_REVIEWS and is therefore self-reported and forgeable from
  // the PR branch. The authoritative record is GitHub's own review data plus
  // branch-protection CODEOWNERS review, which is what actually gates the merge.
  messages.push(
    'trust-root change AUTHORIZED via the #141 ceremony.\n'
    + `  ${decision.reason}\n`
    + `  approver (self-reported; authoritative source is GitHub's review record): ${decision.approver}\n`
    + `  changed: ${changedTrustRoots.join(', ')}`
  );
  // Lift by MATCH, not by equality. A trust root may be a GLOB
  // (`packages/rails-guard/lib/ci/**`), while the ceremony authorizes CONCRETE paths from
  // the diff. Exact equality never removed the glob, so an authorized change to a
  // glob-covered trust root was still denied by the rails-guard bin below — the #141
  // escape hatch could not open for the gate's own source.
  //
  // Only entries drawn from immutableTrustRoots are eligible. Filtering `unique` directly
  // by glob match would also lift a TICKET rail that happens to cover an authorized path,
  // and the ceremony authorizes trust-root changes only — never a ticket's rails.
  // A rail a TICKET declared is never lifted, even when it is the same STRING as a trust
  // root. `unique` is a Set, so an identical rail and trust root collapse to one entry, and
  // lifting it would silently unfreeze the ticket's rail too (cross-model review, #363
  // round 3). The ceremony authorizes trust roots; a path a ticket froze stays frozen.
  const ticketRails = new Set(rails);
  const lifted = new Set(
    immutableTrustRoots.filter((root) => !ticketRails.has(root)
      && changedTrustRoots.some((path) => root === path || globMatch(root, path)))
  );
  return unique.filter((rail) => !lifted.has(rail));
}

/**
 * Read the PR authorization context from the GitHub event payload.
 *
 * Returns null when this is not a PR CI context (a local run), so the caller fails closed
 * to the existing deny. Inputs the decision cannot forge from the PR: author and labels
 * come from the event payload; reviews are passed by the workflow as ADLC_PR_REVIEWS (it
 * makes the one `gh api pulls/<n>/reviews` call); owners are parsed from CODEOWNERS at
 * the BASE ref, so a PR cannot add itself as an owner.
 */
export function readPrContext(env) {
  const pr = readEventPayload(env.GITHUB_EVENT_PATH)?.pull_request;
  if (!pr) return null;

  let reviews = [];
  const raw = env.ADLC_PR_REVIEWS;
  if (raw && raw.trim()) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null; // malformed review payload → fail closed (treated as no context)
    }
    if (!Array.isArray(parsed)) return null;
    reviews = parsed.map((review) => ({
      user: review?.user?.login ?? review?.user,
      state: review?.state,
      submittedAt: review?.submitted_at ?? review?.submittedAt,
    }));
  }

  return {
    author: pr.user?.login,
    labels: (Array.isArray(pr.labels) ? pr.labels : []).map((label) => label?.name ?? label),
    reviews,
  };
}

/**
 * The pushed commit when this run judges a push to the repository's default branch;
 * null otherwise.
 *
 * Read only from the GitHub event: GITHUB_EVENT_NAME is `push` and the payload's `ref`
 * is `refs/heads/<repository.default_branch>`. A push there lands either a merged pull
 * request, which pull-request rules already judged, or an admin's direct push, so it is
 * the protected-base ceremony. The caller accepts the context only when `head` is the
 * HEAD it is judging.
 */
export function readPushContext(env) {
  if (env.GITHUB_EVENT_NAME !== 'push') return null;
  const event = readEventPayload(env.GITHUB_EVENT_PATH);
  const branch = event?.repository?.default_branch;
  if (typeof branch !== 'string' || event.ref !== `refs/heads/${branch}`) return null;
  return { head: event.after };
}

/**
 * The GitHub event payload at `path`, or null when it is unset or unreadable.
 *
 * No existsSync pre-check: the read is wrapped in a catch that returns null on ANY
 * failure (missing file, EISDIR, permissions), so a set-but-unreadable path fails closed
 * there. A guard would be exactly redundant with that catch — an unkillable equivalent
 * mutant — so it is deliberately absent.
 */
function readEventPayload(path) {
  if (!path) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function headObjectId(git) {
  const headRes = git(['rev-parse', 'HEAD'], 'git rev-parse HEAD');
  if (headRes.status !== 0 || !headRes.stdout.trim()) fail('git rev-parse HEAD failed (operational error) — failing closed.');
  return headRes.stdout.trim();
}

function authorizeTrustRootChange({ git, env, changedPaths, trustedBase }) {
  const context = readPrContext(env);
  if (!context) {
    return {
      authorized: false,
      approver: null,
      reason: 'no PR CI context (labels/reviews unavailable); run in CI on a pull_request or use the protected-base admin path',
    };
  }
  const owners = ownersForPaths(git, trustedBase, changedPaths);
  return classifyTrustRootAuthorization({
    labels: context.labels,
    reviews: context.reviews,
    author: context.author,
    owners,
  });
}
