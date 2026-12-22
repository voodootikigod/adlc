// cli-help.mjs — CLI help text for `adlc-prosecute`.

const PROSECUTE_HELP_BODY = `adlc-prosecute --input <passes.json> --ticket id [--target label] [--revision rev] [--base main] [--dir .adlc] [--attestation-store PATH] [--trusted-dir DIR] [--verify-repro] [--unsafe-no-sandbox] [--timeout-ms <n>] [--json]

ADLC P5 review-evidence recorder.

  Convergence requires two consecutive dry passes covering at least three distinct
  dry lenses, including both mandatory lenses: correctness and security.

  This package also ships the folded binaries consensus-fix (adlc consensus-fix),
  adlc-decision (adlc decision), and model-ratchet (adlc model-ratchet).

  When the change under prosecution is TRUST-ROOT TIER (touches an enforcement
  package, a gated-artifact producer, a rails deny-path, or a trust-root file —
  computed from the WORKING TREE vs the MERGE-BASE of <base> and HEAD (one-commit-arg
  'git diff --name-only <merge-base>' — base-side churn never tiers a change)
  unioned with untracked files, so an UNCOMMITTED trust-root edit still tiers), a
  clean P5 ALSO requires a recorded cross-model adversarial approve from a provider
  DISTINCT from the author, bound to the reviewed revision. A tiered run MUST declare
  the author via --author-provider <p> (or ADLC_AUTHOR_PROVIDER) — without it the run
  FAILS CLOSED (exit 1), since distinctness cannot be proven without the author. The
  tier reasons are printed to stderr on a tiered run. If <base> is unresolvable the
  run FAILS CLOSED (exit 1): CI must fetch/provide the base.

  Passing --verify-repro requires executable repro_cmd verification for verified
  and killed findings (prose-only verification is refused). Any finding supplying
  repro_cmd is executed through verifyRepro before manifest writes.

  A rail of the --ticket ticket that the base tip does not declare for it is that
  ticket's OWN NEW rail: it applies after merge, so it does not tier this change
  (#1180). Each skipped rail is printed to stderr as
  'tier: skipped own new rail of ticket <id>: <glob> (not on base <base>)'.
  Rails already on the base, other tickets' rails, and every other surface still tier.

  verify-repro --cmd "<argv>" [--expect-fail] [--timeout-ms <n>] [--unsafe-no-sandbox] [--json]
      Execute a candidate reproduction command inside an isolated OS sandbox
      (bwrap on Linux, sandbox-exec on macOS) over a disposable workspace copy.
      Fails closed when no OS sandbox is available unless --unsafe-no-sandbox is
      passed. Exits 0 if reproduced, 2 if refuted, 1 on operational/signal/exec error.

  lenses [--dir .adlc] [--json]
      Load and print optional fenced repository review checklists from
      <dir>/lenses/*.md (fails closed on symlinks or oversized files).

  record-cross-model --ticket id --provider <p> --author-provider <a> --verdict approve
                     [--model <m>] [--usage '<json>'] [--revision rev]
                     [--input <passes.json>] [--base main] [--dir .adlc]
                     [--allow-unsigned] [--allow-unknown-ticket]
      Register a cross-model attestation. Resolves the revision the SAME way the
      gate does (pass the same --input/--revision you use for the gate run) so the
      recorded revision matches. FAILS CLOSED if --provider === --author-provider.
      Also FAILS CLOSED without ADLC_MANIFEST_PRIVATE_KEY (Ed25519, preferred) or
      ADLC_MANIFEST_KEY (HMAC-SHA256), writing nothing: the entry would be unsigned,
      and the gate rejects unsigned attestations. Pass --allow-unsigned to write one
      deliberately anyway (forge-resistance tests); the success line is then replaced
      by a warning. --json reports "signed".
      Also FAILS CLOSED (exit 2, near-miss ids listed) when --ticket does not
      exist in the canonical ticket store — the manifest is append-only, so an
      attestation bound to a mistyped id is permanent. A repo with no ticket
      store records freely; --allow-unknown-ticket is the deliberate path for
      store-external ids (e.g. issue-number references). Applies to the
      carry-forward form below too.

  record-cross-model --ticket id --carry-forward FROM_REVISION [--base main] [--dir .adlc]
      Carry an EXISTING approve forward onto a moved base WITHOUT a fresh review, when
      the reviewed change itself is unchanged (the revision-binding carry-forward path).
      Refuses unless a prior approve is recorded for FROM_REVISION, both identities are
      change-set form with an EQUAL change-set digest (COMPUTED, never asserted), the
      base actually moved, and the resulting chain depth stays within the cap — otherwise
      a FRESH distinct-provider review is required. --provider/--author-provider/--verdict
      are not accepted here: the carried entry keeps the ORIGINAL review's identity.

  tier-check [--ticket id] [--base main] [--dir .adlc] [--author-provider <a>] [--json]
      Classify the change and, when it is trust-root tier, require a signature-
      verified distinct-provider cross-model approve for its revision. With
      --ticket, that ticket's own new rails are skipped as described above and
      listed on stderr; without --ticket, every active ticket's rails tier.
      --json always emits a single stable schema with keys: trustRootTier,
      reasons, crossModelRequired, satisfied, revision, keyAvailable,
      chainTrustworthy, truncationDetected, and skippedOwnRails.

  Note (forest-mode detached HEAD): in a repo with committed manifest segments
      (.adlc/manifest.d/*.jsonl), prosecuting from a detached HEAD refuses with
      exit 1 because branch identity is required to recover the checkout's own
      causal chain. Remedy: check out the branch that owns this work, or run
      from a named worktree.

  tier-check ... [--attestation-store PATH] [--trusted-dir DIR]
      OPTIONAL: pass a direct file path to a protected-ref attestation store to
      also detect a dropped signed entry (TRUNCATION) that the manifest alone
      cannot see. Omitting this flag reproduces prior behavior exactly — this is
      opt-in hardening, not a required capability. The store path MUST be
      OUTSIDE the tree being tiered (like the ./_pr sibling-worktree pattern), or
      its own presence perturbs the working-tree revision hash.
      Pass --trusted-dir DIR in CI to anchor Ed25519 admin.pub verification to
      the trusted base checkout rather than the PR-controlled --dir.

  mirror-attestations --attestation-store PATH [--dir .adlc] [--trusted-dir DIR]
      Append every valid (signature-verified) cross-model entry from the
      manifest under --dir not already in the store at PATH, deduped by
      signature. Requires ADLC_MANIFEST_PRIVATE_KEY / ADLC_MANIFEST_KEY or a trusted
      admin.pub. Intended for the trusted CI workflow, run BEFORE tier-check, against
      a base-controlled store path — never a PR-controlled one.

  --record-finding --file <path> --desc "<prose>" [--category <lens>] [--severity <s>] [--line <n>] [--verdict <v>] [--dir .adlc]
      Record ONE confirmed prosecution finding to <dir>/findings.jsonl for P7
      (lesson-foundry). Call once per surviving finding on a NOT-CLEAR verdict.
      Use plain-prose --desc without quoted/backticked literals so it routes to a
      spec-gap template rather than a lint rule.

  review-artifact --artifact <file> [--kind spec|rails] --ticket <id> --provider <p>
                  --verdict approve|needs-attention [--model <m>] [--base <ref>]
                  [--dir .adlc] [--allow-unsigned] [--json]
      Record a signed, hash-chained artifact review verdict for a P1 spec
      (gate: artifact-spec-review) or P3 rail set (gate: artifact-rails-review), bound to
      artifact:<kind>:<baseSha>:<contentHash> (CRLF-normalized, fail-closed on
      symlinks/dirs/missing/oversized). Refuses without a signing key unless
      --allow-unsigned is passed.

  review-artifact --check --artifact <file> [--kind spec|rails] --ticket <id>
                  [--base <ref>] [--dir .adlc] [--trusted-dir <dir>] [--json]
      Recompute the live artifact revision from disk and verify the manifest
      forest contains a signature-verified approve for the exact (gate, ticket,
      revision) with no needs-attention revocation. Exits 0 if approved, 2 if
      missing/stale/revoked/unsigned.

Exit codes:
  0  two consecutive dry passes recorded (or a finding/attestation recorded)
  1  operational error (e.g. a finding missing --file/--desc — fails closed)
  2  verified findings remain, dry-pass convergence failed, a trust-root-tier
     change lacks a matching cross-model attestation, or record-cross-model
     refused a --ticket id absent from the canonical ticket store
     (with --attestation-store: also a rollback/truncation being detected)
`;

export const PROSECUTE_HELP = PROSECUTE_HELP_BODY;
