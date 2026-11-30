// tier.mjs — trust-root-tier classifier (T39).
//
// Pure, offline, deterministic. Decides whether a change (its changed-file set
// plus the ticket table) is "trust-root tier": the high-risk surface where a
// clean same-model P5 is not enough and a cross-model adversarial approve is
// REQUIRED. This is the binary trust-root decision only — NOT the model
// frontier/direct/ladder taxonomy in @adlc/core's risk-tier.mjs (a different
// concept that this file deliberately does not touch; core is frozen).

import { globMatch } from '@adlc/core';

// 1. Exact trust-root files: the rails-guard CI backstop, its workflow template,
//    and the workflow hash pin — the code/config surfaces whose meaning a
//    same-model review of the author's own change cannot independently check.
//
// The ticket STORE (`.adlc/tickets.json`, the sharded `.adlc/tickets/`, and
// `.adlc/ticket-archive/`) is deliberately NOT here (#326). rails-guard-ci already
// owns that surface with an add-vs-alter contract: a PR may ADD a ticket (which
// grants no privilege over existing rails) but can never ALTER or REMOVE an
// existing ticket's contract — only the protected-base admin ceremony can. So a
// ticket-store change is either privilege-neutral (an addition) or already blocked
// (an alteration); routing it through the cross-model tier as well made every
// ADLC-ticketed PR trust-root tier for no added protection, and — because the
// reviewed revision excludes the ticket store — could not even be soundly
// attested. Producer packages that WRITE the store still tier (below).
const TRUST_ROOT_FILES = [
  'scripts/rails-guard-ci.mjs',
  'docs/ci/rails-guard.yml',
  'scripts/test/rails-guard-workflow-hashes.json',
  // The ROOT install manifests (#326 Codex F1). CI runs candidate `npm install`
  // BEFORE the gate, so a `scripts.postinstall` in the root package.json — or a
  // dependency repointed by the lockfile — executes inside the gate's own job and
  // could poison the toolchain the gate imports. Neither file is a tier surface by
  // package-prefix and (verified) neither is in CODEOWNERS, so a PR touching only
  // them would otherwise merge with no cross-model review. EXACT-match only: a
  // NESTED package.json tiers solely via its package prefix, not this rule. The gate
  // step additionally reinstalls with --ignore-scripts as defense-in-depth.
  // The root .gitignore (#619): untrackedNonIgnoredPaths in @adlc/core runs
  // `git ls-files --others --exclude-standard`, which honours the repo's own
  // .gitignore when deciding whether an untracked working-tree file refuses
  // attestation. Widening the ignore set can hide an untracked file from that
  // refusal, so any reviewed change that modifies .gitignore is trust-root tier.
  ...['package.json', '.npmrc', 'package-lock.json', '.gitignore'],
  // A required CI gate whose own source and test control both the enforcement
  // logic and the tests that verify it in the same change — declared a trust root
  // in scripts/rails-guard-ci.mjs's REPO_TRUST_ROOTS and CODEOWNERS, but neither
  // mechanism alone makes a future PR editing only this file cross-model tier;
  // this classifier is what actually gates that requirement. Not under
  // packages/, so it does not match an ENFORCEMENT_PREFIXES entry either.
  'scripts/check-reviewer-directed-comments.mjs',
  'scripts/test/check-reviewer-directed-comments.test.mjs',
  // The toolkit-floor enforcement inputs (#489, T-01KZXG6XAYFZ62TF4P6YBW6WXG):
  // the protected rails-guard CI job delegates its floor verdict to the checker
  // and the value it reads from the floor file, and the checker's own test is
  // what proves the verdict is load-bearing. Same shape as the
  // check-reviewer-directed-comments trio above: not under packages/, so the
  // prefix rules never reach them, and a PR lowering the floor or rewriting the
  // checker plus its test in one change would otherwise merge with no
  // cross-model review.
  'scripts/toolkit-floor.json',
  'scripts/toolkit-floor-check.mjs',
  'scripts/test/toolkit-floor.test.mjs',
  // The floor's enforcement CALLER and the test that pins its wiring: an edit
  // to preflight alone can suppress the check (drop the call, feed the probe
  // an empty PATH) while every protected file above stays untouched.
  'scripts/preflight.mjs',
  'scripts/test/preflight.test.mjs',
  // Who may approve a trust-root change. GitHub reads the first of these that
  // exists, so every location it honours is a trust root.
  'CODEOWNERS',
  '.github/CODEOWNERS',
  'docs/CODEOWNERS',
  // The /tmp fixture-boundary guard is permanently locked (its allowlist must
  // stay empty); a change to its detector needs the same second model as a
  // change to the gates.
  'scripts/test/tmp-fixture-boundary.test.mjs',
  // Harness plugin rails-checker modules and hook manifests (T-P06 / S7).
  'plugins/adlc-cursor/rails-checker.mjs',
  'plugins/adlc-opencode/rails-checker.mjs',
  'plugins/adlc-cursor/hooks.json',
  'plugins/adlc-gemini/hooks.json',
  // Required CI gate scripts and gate declarations (T-P06 / S7).
  'scripts/mutation-gate.mjs',
  'scripts/run-tests.mjs',
  'scripts/preflight-fast.mjs',
  'scripts/build-hooks.mjs',
  'scripts/scan-findings-ledger.mjs',
  'scripts/guard-findings-ledger-append-only.mjs',
  'packages/lesson-foundry/bin/ledger-guard.mjs',
  'packages/lesson-foundry/lib/ledger-guard.mjs',
  'scripts/gate-liveness.mjs',
  'docs/ci/required-gates.json',
];

// 1b. CI control surfaces: the workflows and composite actions that define
//     every required status check except the base-controlled `gate`. A pull
//     request runs its OWN copy of these, so editing one can make a required
//     check report success without running; only this classifier makes such an
//     edit need a distinct-provider attestation. Tiered unconditionally — the
//     test-path exemption below never applies to them.
const CI_CONTROL_PREFIXES = [
  '.github/workflows/',
  '.github/actions/',
];

// 1c. Policy/lens knowledge surfaces consumed by automated reviewers and gates
//     (T-P06 / S7). Tiered unconditionally — tampering with lessons or lenses
//     alters what future reviewers check.
const POLICY_PREFIXES = [
  '.adlc/lessons/',
  '.adlc/lenses/',
];

// 2. Enforcement packages: each emits an exit-2 gate or provides foundational
//    enforcement primitives / harness hook enforcement cores. Editing them
//    changes what "the gate passes" means, so a same-model review of the
//    author's own tests is exactly the blind spot cross-model review exists to
//    cover.
const ENFORCEMENT_PREFIXES = [
  'packages/rails-guard/',
  'packages/prosecute/',
  'packages/gate-manifest/',
  'packages/build-gate/',
  'packages/core/',
  'packages/tickets/',
  'packages/hollow-test/',
  'packages/hook-engine/',
  'plugins/adlc-pi/lib/',
  'plugins/adlc-opencode/lib/',
  'plugins/adlc-claude-code/hooks/',
  'plugins/adlc-codex/hooks/',
  'plugins/adlc-copilot/hooks/',
  'plugins/adlc-cursor/hooks/',
  'plugins/adlc-gemini/hooks/',
];

// 3. Producers of a gated artifact: they write .adlc/tickets.json, so a bug here
//    poisons the input every gate trusts.
const PRODUCER_PREFIXES = [
  'packages/ticket-prune/',
  'packages/ticket-sync/',
  'packages/fleet/lib/ticket-prune/',
  'packages/fleet/lib/ticket-sync/',
  'packages/fleet/bin/ticket-prune.mjs',
  'packages/fleet/bin/ticket-sync.mjs',
];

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
