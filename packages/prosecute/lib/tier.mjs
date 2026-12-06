// tier.mjs — trust-root-tier classifier (T39).
//
// Pure, offline, deterministic. Decides whether a change (its changed-file set
// plus the ticket table) is "trust-root tier": the high-risk surface where a
// clean same-model P5 is not enough and a cross-model adversarial approve is
// REQUIRED. This is the binary trust-root decision only — NOT the model
// frontier/direct/ladder taxonomy in @adlc/core's risk-tier.mjs (a different
// concept that this file deliberately does not touch; core is frozen).

import { globMatch, TRUST_ROOTS } from '@adlc/core';

// Canonical trust-root surfaces are single-sourced in @adlc/core/trust-roots.json.
const TRUST_ROOT_FILES = TRUST_ROOTS.crossModelFiles;
const CI_CONTROL_PREFIXES = TRUST_ROOTS.ciControlPrefixes;
const POLICY_PREFIXES = TRUST_ROOTS.policyPrefixes;
const ENFORCEMENT_PREFIXES = TRUST_ROOTS.crossModelPrefixes;
const PRODUCER_PREFIXES = TRUST_ROOTS.producerPrefixes;

function toPosix(file) {
  return String(file).replaceAll('\\', '/');
}

// A TEST file: under a `test/` directory segment, or a `*.test.{mjs,js,cjs}`
// basename (the repo's test conventions). Test-only changes to a producer/
// enforcement package cannot alter the produced artifact or the gate LOGIC, so
// they do not create the producer↔consumer CONTRACT mismatch the cross-model
// tier exists to gate (a hollow test is caught by P5 prosecution/mutation
// instead). This exemption applies ONLY to the package-PREFIX surfaces below —
// NOT to the exact trust-root files (a test-path file like
// scripts/test/rails-guard-workflow-hashes.json still tiers) nor to the rails
// deny-path surface (a test path that IS a declared rail still tiers). #154/T41.
//
// STATED ASSUMPTION (safety of this exemption rests on it): a `test/` path or a
// `*.test.*` basename holds TEST code that is NEVER imported by production
// `lib/`/`bin/`. A test-named module can only affect the produced artifact if a
// NON-test file imports it — and that importer edit is itself non-test, so it
// tiers. The invariant "no production code imports a test-classified module in a
// producer/enforcement package" is ENFORCED by a guard test (see
// tier.test.mjs), so a future convention violation can't silently open a bypass.
//
// FAIL-SAFE on non-canonical paths: a path containing a `..` segment is not a
// clean test path (e.g. `test/../lib/run.mjs` resolves into production); refuse
// to exempt it (tier it) rather than risk exempting production. The live caller
// feeds two-dot `git diff --name-only` output (already canonical), so this is
// defense-in-depth for out-of-contract input.
function isTestFile(path) {
  if (/(^|\/)\.\.(\/|$)/.test(path)) return false;
  return /(^|\/)test\//.test(path) || /\.test\.(mjs|js|cjs)$/.test(path);
}

/**
 * Classify a change as trust-root tier.
 *
 * The ticket STORE is intentionally not a tier surface (#326) — rails-guard-ci
 * owns it with an add-vs-alter contract, so ticket-store changes are either
 * privilege-neutral additions or already-blocked alterations. See TRUST_ROOT_FILES.
 *
 * A ticket's OWN new rails (#1180): when `ownTicket` names the ticket under
 * prosecution, a rail of THAT ticket which is absent from `ownTicket.baseRails`
 * (the rails the base tip already declares for it) does not tier the change.
 * Such a rail is added by the change itself and only applies once it merges,
 * matching rails-guard-ci's add-vs-alter contract. Rails already on the base,
 * rails of every other ticket, and every other surface class still tier.
 * Omitting `ownTicket` keeps the classification unchanged.
 *
 * @param {object} args
 * @param {string[]} [args.changedFiles]  repo-relative POSIX paths
 * @param {object[]} [args.tickets]       the ticket array (rails deny-path source)
 * @param {{ id: string, baseRails: string[] }} [args.ownTicket]
 *   the ticket under prosecution and the rails the BASE tip declares for it
 * @returns {{ isTrustRootTier: boolean, reasons: string[], skippedOwnRails: string[] }}
 */
export function classifyTrustRootTier({ changedFiles = [], tickets = [], ownTicket } = {}) {
  const reasons = [];
  const push = (reason) => { if (!reasons.includes(reason)) reasons.push(reason); };
  const skippedOwnRails = [];
  // Fail closed on a malformed ownTicket: without a usable id AND a baseRails
  // array there is no way to tell a new rail from a base one, so skip nothing.
  const usableOwn = typeof ownTicket?.id === 'string' && ownTicket.id.trim() !== '' && Array.isArray(ownTicket.baseRails);
  const ownId = usableOwn ? ownTicket.id : undefined;
  const ownBaseRails = usableOwn ? ownTicket.baseRails : [];

  for (const raw of changedFiles) {
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    const path = toPosix(raw);

    if (TRUST_ROOT_FILES.includes(path)) push(`touches trust-root file ${path}`);
    if (path.endsWith('/package.json')) push(`touches workspace package manifest ${path}`);
    for (const prefix of CI_CONTROL_PREFIXES) {
      if (path.startsWith(prefix)) push(`touches CI control surface ${prefix}`);
    }
    for (const prefix of POLICY_PREFIXES) {
      if (path.startsWith(prefix)) push(`touches policy surface ${prefix}`);
    }
    // Package-prefix surfaces gate on LOGIC/CONTRACT risk; a test-only change
    // touches neither, so it is exempt here (#154/T41). The exact-file check
    // above and the rails-deny-path check below stay unconditional.
    const contractRelevant = !isTestFile(path);
    for (const prefix of ENFORCEMENT_PREFIXES) {
      if (contractRelevant && path.startsWith(prefix)) push(`touches enforcement package ${prefix}`);
    }
    for (const prefix of PRODUCER_PREFIXES) {
      if (contractRelevant && path.startsWith(prefix)) push(`touches gated-artifact producer package ${prefix}`);
    }
    for (const ticket of Array.isArray(tickets) ? tickets : []) {
      // T36 completion lifecycle: a completed ticket's rails auto-expire, exactly
      // matching rail-freeze.mjs's own reading (`ticket.completed === true`, strict
      // boolean — not truthy, not the string 'true'). Without this, T37/T38
      // (completed, rails packages/**) tiered every change under packages/ forever
      // (#905).
      if (ticket?.completed === true) continue;
      const rails = Array.isArray(ticket?.rails) ? ticket.rails : [];
      for (const glob of rails) {
        if (typeof glob === 'string' && glob && globMatch(glob, path)) {
          if (ownId !== undefined && ticket.id === ownId && !ownBaseRails.includes(glob)) {
            if (!skippedOwnRails.includes(glob)) skippedOwnRails.push(glob);
            continue;
          }
          push(`touches rails deny-path of ticket ${ticket.id}: ${glob}`);
        }
      }
    }
  }

  return { isTrustRootTier: reasons.length > 0, reasons, skippedOwnRails };
}
