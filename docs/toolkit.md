# ADLC Toolkit Guide

ADLC treats agentic development as a lifecycle with explicit gates. The tools in this
repository are small CLIs that make those gates concrete: they inspect specs and tickets,
route work to models, protect rails, compare behavior, record evidence, and convert
review findings into reusable defenses. User-facing workflows should invoke these tools
through the stable `adlc <tool>` dispatcher.

## Lifecycle map

| Phase | Question | Primary tools |
| --- | --- | --- |
| Outer loop / Quota gate | Can an autonomous batch start without hitting subscription quota cliffs? | [`adlc autopilot`](../packages/autopilot/README.md) (ADR-0016: 50% quota start-gate) |
| Cockpit / Observability | How can an operator supervise parallel sessions across worktrees? | `adlc-herdr` (cockpit) |
| Supply routing | Which transport channel and model provider should serve this tier? | [quartermaster](../packages/fleet/docs/quartermaster.md) (channel registry inside `@adlc/fleet`, previewed via `adlc fleet run --dry-run`) |
| Triage / Fast classification | What is the probabilistic risk score and feature classification of this diff? | [`adlc decision`](../packages/prosecute/docs/decision-layer.md) (shadow-only `--mode off|shadow`; advisory observations only, never overrides gates) |
| D2 Phase 0 | Is the workspace ready for fan-out? | [`adlc preflight`](../packages/fleet/docs/preflight.md) |
| P1 / C1-C2 | Is the spec testable and stress-tested? | [`adlc spec-lint`](../packages/spec-lint/README.md), [`adlc premortem`](../packages/fleet/docs/premortem.md), [`adlc parallax`](../packages/fleet/docs/parallax.md) |
| P2 / C3 | Can an agent execute this ticket without guessing? | [`adlc coldstart`](../packages/coldstart/README.md), [`adlc merge-forecast`](../packages/merge-forecast/README.md), [`adlc model-router`](../packages/model-router/README.md) |
| P3-P4 / C5-C6 | Are rails statically adequate, frozen rails protected, and is an agent flailing? | [`adlc hollow-test --audit-rails <file>`](../packages/hollow-test/README.md) (P3 static rail audit), [`adlc rails-guard`](../packages/rails-guard/README.md), [`adlc flail-detector`](../packages/flail-detector/README.md) |
| P3→P4 / C13 | Is it safe to START a high-risk ticket's build in THIS session? | [`adlc build-gate`](../packages/build-gate/README.md) |
| P4 Orchestration | How are parallel builds isolated between orchestrator and model planes? | [`adlc fleet`](../packages/fleet/README.md) |
| P4 / C7 | Can diverse candidates resolve a hard failing test without breaking rails? | [`adlc consensus-fix`](../packages/prosecute/docs/consensus-fix.md) |
| P5-P6 / C14 | Did prosecution dry out, did post-build mutation kill weak tests, did behavior change, and can a human review the evidence? | `adlc review` (runs the model review — see [seam note](#p5-recorder-vs-reviewer-seam)), [`adlc prosecute`](../packages/prosecute/README.md) (records its evidence — it runs no model review itself), [`adlc behavior-diff`](../packages/hollow-test/docs/behavior-diff.md), [`adlc gate-manifest`](../packages/gate-manifest/README.md), [`adlc hollow-test`](../packages/hollow-test/README.md) (post-P4/P5 deterministic diff-scoped mutation, zero LLM calls) |
| C12 / maintenance | What must be re-prosecuted after model or repo drift? | [`adlc model-ratchet`](../packages/prosecute/docs/model-ratchet.md), [`adlc review-calibration`](../packages/review-calibration/README.md), [`adlc skill-rot`](../packages/lesson-foundry/docs/skill-rot.md), [`adlc ticket-prune`](../packages/fleet/docs/ticket-prune.md) |
| P7 | Which repeated findings should become deterministic defenses? | [`adlc lesson-foundry`](../packages/lesson-foundry/README.md), [`adlc rejection-mining`](../packages/rejection-mining/README.md) |
| Continuous calibration | Can hostile candidates defeat the gates? | [`adlc gate-fuzzing`](../packages/hollow-test/docs/gate-fuzzing.md) |
| Continuous / §6 | What is the recorded token spend shape, and does it match the barbell? | [`adlc spend`](../packages/gate-manifest/README.md) (aggregates recorded `data.usage` blocks and reports unmeasured `--prompt-only` calls separately without fabricating tokens) |

## Version requirements

`@adlc/cli` and every native harness plugin distributed as an npm package
(`@adlc/codex`, `@adlc/cursor`, `@adlc/opencode`, `@adlc/pi`, `@adlc/gemini`,
`@adlc/copilot`) are released in lockstep — install matching `major.minor`
versions of the CLI and whichever plugin(s) you use. A version-skewed pair (an
older CLI against a newer plugin package, or vice versa) can hit a resolution
or contract mismatch that neither side's own tests exercise, since each
package's suite only tests itself. Claude Code is the one exception: it has no
npm package of its own — it is installed as a Git/marketplace plugin (see
[docs/integrations/claude-code.md](./integrations/claude-code.md)) — but the
same lockstep principle applies to its own `@adlc/cli` dependency, and it must
be kept in step with whichever CLI version you use the same way the npm
packages are. **1.11.0 is the current practical floor** across the suite
(older releases predate fixes several plugins now assume); use `@latest`
unless you have a specific reason to pin lower.

```sh
npm install -g @adlc/cli@latest
```

reinstalls the CLI at the same version as whatever plugin(s) you install alongside
it in the same command. See each harness's own integration doc
(`docs/integrations/*.md`) for host-specific install steps.

## P5: recorder vs. reviewer seam

**This is a deliberate design decision, not a gap:** `adlc prosecute` makes zero model
calls. It is a P5 evidence ledger — it validates input, hashes and verifies artifact
paths, and appends normalized reviewer-produced pass records to `.adlc/manifest.jsonl`.
It never judges code itself. The actual model-judged adversarial review is a separate
tool, reachable from the dispatcher as `adlc review`, which passes its arguments
straight through to `npx adversarial-review` (or the Codex/OpenCode
multi-lens loop — see [ADR-0007](./adr/0007-multimodel-adversarial-review.md)). Run the
reviewer first, then feed its normalized output into `adlc prosecute --input` as the
evidence to record. Control flow (gating, dry-pass convergence, manifest evidence) is
code; judgment (finding bugs) is models — see the package summary in
[`packages/prosecute/README.md`](../packages/prosecute/README.md) for the full seam
statement.

## Typical flow

1. Run [`adlc preflight`](../packages/fleet/docs/preflight.md) before spawning parallel agents so missing tools, dirty state, or
   provider problems fail before work fans out.
2. Run [`adlc spec-lint`](../packages/spec-lint/README.md), [`adlc premortem`](../packages/fleet/docs/premortem.md), and optionally [`adlc parallax`](../packages/fleet/docs/parallax.md) while shaping the work so the
   accepted spec has verifiable criteria and known divergences.
3. Use [`adlc coldstart`](../packages/coldstart/README.md) to check ticket executability, then [`adlc merge-forecast`](../packages/merge-forecast/README.md) and [`adlc model-router`](../packages/model-router/README.md)
   to manage fan-out width and model assignment. The router emits abstract tiers
   (`cheap` / `mid` / `frontier`); [Recommended Models by Phase](./models-by-phase.md)
   maps those tiers to concrete models per provider, including open-weight and local options.
   In automated fleet operations, [quartermaster](../packages/fleet/docs/quartermaster.md) (inside `@adlc/fleet`) resolves
   those tiers into concrete transport channels, [`@adlc/autopilot`](../packages/autopilot/README.md)
   enforces the 50% subscription quota start-gate (`five_hour < 50 && seven_day < 50`), and
   [`adlc decision`](../packages/prosecute/docs/decision-layer.md) provides fast feature triage heads
   in shadow-only mode (`--mode off|shadow`, observation only).
4. During implementation, use [`adlc rails-guard`](../packages/rails-guard/README.md) for frozen-test and suppression controls,
   [`adlc build-gate`](../packages/build-gate/README.md) to deny starting a high-risk ticket's build in a degraded
   session, and [`adlc flail-detector`](../packages/flail-detector/README.md) to catch repeated error loops, scope drift, churn,
   or oversized logs.
5. For hard failing tests, use [`adlc consensus-fix`](../packages/prosecute/docs/consensus-fix.md) to fan out independent candidate repairs
   and select a gated consensus winner.
6. Before review (post-build on a green suite), use [`adlc hollow-test`](../packages/hollow-test/README.md) (`adlc hollow-test --test-cmd "..."`)
   for diff-scoped implementation mutation to prove tests are load-bearing (distinct from P3's pre-build static rail audit `adlc hollow-test --audit-rails <file>`). Run the actual
   model-judged review with [`adlc review`](#p5-recorder-vs-reviewer-seam) (passthrough to `npx adversarial-review`), then
   record its normalized output with [`adlc prosecute`](../packages/prosecute/README.md) — prosecute runs no model review of its
   own, it only records that one already happened and reached two dry passes. Use [`adlc behavior-diff`](../packages/hollow-test/docs/behavior-diff.md)
   and [`adlc gate-manifest`](../packages/gate-manifest/README.md) so behavior changes are visible and gate evidence is recorded.
   For **high-blast-radius** changes
   (trust boundary, deny path, auth, secrets, data-loss, schema/migration, CI/CD), run the
   adversarial review against **≥2 distinct-family providers** and treat a single
   provider's clean approve as advisory, not a gate-pass — different models have different
   blind spots (see [ADR-0007](./adr/0007-multimodel-adversarial-review.md)). Use
   [`adlc review-calibration`](../packages/review-calibration/README.md) to decide, on evidence, when one model's recall is too low to trust alone.
   For the **trust-root tier** — a change whose working tree vs `<base>` (tracked
   changes incl. uncommitted, unioned with untracked files) touches any path in the canonical
   trust-root manifest (`packages/core/trust-roots.json`, consumed by `packages/prosecute/lib/tier.mjs`):
   enforcement and foundation packages (`packages/rails-guard|prosecute|gate-manifest|build-gate|core|tickets|hollow-test|hook-engine/`),
   gated-artifact producers (`packages/fleet/{bin,lib}/ticket-{prune,sync}`), plugin enforcement cores,
   a rails deny-path, CI control or policy surfaces (`.github/workflows/`, `.github/actions/`, `docs/review-lenses/`, `skills/`),
   or trust-root files (`scripts/rails-guard-ci.mjs`, `docs/ci/rails-guard.yml`, `CODEOWNERS`, `.adlc/admin.pub`, `.adlc/config.json`, `.gitattributes`, root `package.json`, `scripts/preflight.mjs`) — cross-model
   review is no longer advisory but **GATED** under a **two-family trust-root quorum**
   (ADR-0007, ADR-0012). In `quartermaster`, transports follow the closed three-prefix taxonomy
   (`subscription:`, `api:`, `gateway:`): reviewer seats sharing a `gateway:*` transport collapse
   into a **single family** (never fractional credit), and `directAuth: true` is required on
   direct (`subscription:`/`api:`) seats and **forbidden** on `gateway:*` seats. `adlc prosecute` (given `--base`)
   exits 2 unless the manifest holds a `cross-model-review` **`approve`** from an independent
   provider family distinct from the author's family, bound to the reviewed revision. Record it with
   `adlc prosecute record-cross-model --ticket <id> --provider <p> --author-provider <a>
   --verdict approve [--model <m>] [--usage '{json}'] [--input <passes.json>]` (T39; classifier `packages/prosecute/lib/tier.mjs`).
7. After review, use [`adlc lesson-foundry`](../packages/lesson-foundry/README.md) and [`adlc rejection-mining`](../packages/rejection-mining/README.md) to convert repeated review
   findings into deterministic lint checks, skills, or spec-gap templates. Lenses
   that generalize past one site graduate out of the local `.adlc/lessons/` staging
   area into [`docs/review-lenses/`](./review-lenses/) — e.g.
   [text-scanning gates](./review-lenses/text-scanning-gates.md).
8. On a schedule or after model changes, use [`adlc model-ratchet`](../packages/prosecute/docs/model-ratchet.md), [`adlc review-calibration`](../packages/review-calibration/README.md),
   [`adlc skill-rot`](../packages/lesson-foundry/docs/skill-rot.md), [`adlc ticket-prune`](../packages/fleet/docs/ticket-prune.md), and [`adlc gate-fuzzing`](../packages/hollow-test/docs/gate-fuzzing.md) to re-check assumptions that can decay over time.

## Evidence conventions

Several tools use `.adlc/` as the shared workspace for machine-readable state:

- `.adlc/tickets/` stores sharded ticket files (`<id>.json`, [ADR-0010](./adr/0010-sharded-ticket-store.md), with legacy `.adlc/tickets.json` fallback) consumed by routing, cold-start, rail, and merge-forecast tools.
- `.adlc/manifest.jsonl` (frozen root) and `.adlc/manifest.d/*.jsonl` (per-lineage segments, [ADR-0015](./adr/0015-segmented-gate-manifest.md) & [ADR-0019](./adr/0019-manifest-segment-compaction.md)) store append-only gate evidence through `gate-manifest`.
- `.adlc/lessons/` is the default output location for [`adlc lesson-foundry`](../packages/lesson-foundry/README.md) (and `.adlc/lenses/` holds optional custom review lenses loaded by `adlc prosecute`).

### Recording an adversarial-review verdict (P6)

Run the review itself via `adlc review` (dispatcher passthrough to `npx
adversarial-review`) or invoke `npx adversarial-review` directly. The adversarial-review
loop emits NDJSON events (`loop_start` / `review` / `fix` /
`loop_end`); `loop_end.exitReason === "clean"` is the SHIP signal. Record the verdict as
first-class human-gate evidence. `gate-manifest record` only accepts a `--data '{json}'`
payload (there is no `--evidence 'k=v; k=v'` flag — node's strict-mode `parseArgs` throws
`ERR_PARSE_ARGS_UNKNOWN_OPTION` on it), so shape the same fields as JSON:

    adlc gate-manifest record adversarial-review \
      --data '{"providers":"<a,b>","iterations":"<n>","verdict":"<approve|needs-attention>","exitReason":"<clean|no-progress|ceiling>","surviving":"<n>","accepted":"<n>"}'

Capture: providers used, iterations, final verdict, exit reason, surviving findings, and
accepted-with-justification findings. See
[ADR-0008](./adr/0008-adversarial-review-coverage-map.md). (A helper to emit this record
directly from the loop is a deferred `adversarial-review` follow-on — the loop-convergence
summary.)

**Scope the record to what it actually covered.** The mechanical trigger
(`decideAdversarialReviewNotice` — [packages/core/lib/risk-tier.mjs](../packages/core/lib/risk-tier.mjs))
rejects completely unscoped records (an `adversarial-review` entry must carry at least `--ticket`
or `--files`/`data.files` to count), and treats a ticket-only record with no `--files` as
satisfying ANY later risk-gated change under that same ticket (unless revoked by a non-approving
verdict, in which case only an explicit `approve` for a new `revision` clears it).
Without evidence tying a record to the paths it reviewed, a single old or unrelated review on the
same ticket can silently satisfy every subsequent risk-gated change under it. Pass `--files`
naming the exact risk-gated paths the review covered so the record is path-scoped:

    adlc gate-manifest record adversarial-review --ticket <id> \
      --files 'secrets/api-key.pem,.github/workflows/deploy.yml' \
      --data '{"providers":"<a,b>","verdict":"approve","exitReason":"clean"}'

An entry with no `--files` recorded still counts under ticket-scoping alone (unchanged behavior,
for compatibility with existing records); an entry that DOES record `--files` must overlap the
currently gated paths to count.

A risk-gated CI wiring of this exact recording step — path-filtered to the ADR-0007 risk
tiers, running the full `--providers` quorum only on matching PRs and a cheap single-model
pass otherwise — ships as a documented, not-force-installed template at
[`ci/adversarial-review.yml`](./ci/adversarial-review.yml) (mirrors the
[`ci/adlc-maintenance.yml`](./ci/adlc-maintenance.yml) "template, not force-installed"
pattern). It also uses plain, non-loop review mode throughout — see the template's header
comment for why `--loop` is deliberately avoided (not because of
[voodootikigod/adversarial-review#9](https://github.com/voodootikigod/adversarial-review/issues/9),
which is fixed as of the pinned version, but because `--loop` is incompatible with the
`--base <ref>` branch-diff review this gate needs).

The package READMEs define each tool's exact schema. Treat these docs as a routing map,
then follow the linked README for command-specific details.

## Per-phase required evidence

| Phase | `--ticket` required | Required manifest markers | How recorded |
| --- | --- | --- | --- |
| `p0` | yes | `coldstart` | `adlc coldstart <id> --prompt-only --record-verdict <file\|->` |
| `p1` | yes | `spec-lint`, `premortem`, `spec-approval` | `adlc spec-lint <spec.md> --record --ticket <id>`, `adlc premortem <spec.md> --prompt-only --record-verdict <file\|-> --ticket <id>`, `adlc gate-manifest record spec-approval --ticket <id> --files <spec.md> --data '{...}'` |
| `p2` | yes | `coldstart`, `merge-forecast` | `adlc coldstart <id> --prompt-only --record-verdict <file\|->`, `adlc gate-manifest record merge-forecast --ticket <id>` |
| `p3` | yes | `rails-red`, `rail-audit`, `rails-frozen` | `adlc gate-manifest record rails-red --ticket <id>`, `adlc hollow-test --audit-rails <rail-file>...` then `adlc gate-manifest record rail-audit --ticket <id> --data '{"ok":true}'`, `adlc gate-manifest record rails-frozen --ticket <id>` |
| `p4` | yes | `p4-build`, `rails-check`, `flail-check` | `adlc gate-manifest record p4-build --ticket <id> --files <changed-files>`, `adlc rails-guard --record --ticket <id> ...`, `adlc flail-detector <log> --record --ticket <id> --files <changed-files>` |
| `p5` | yes | `p5-complete` | `adlc prosecute --input <passes.json> --ticket <id>` (after dry-pass convergence across >=3 lenses) |
| `p6` | yes | `p5-complete`, `p6-acceptance-packet` | `adlc accept --ticket <id> --packet .adlc/packet.json [--before ... --after ...]` |
| `p7` | no | `lesson-foundry`, `rejection-mining`, `skill-rot` | `adlc gate-manifest record lesson-foundry`, `adlc gate-manifest record rejection-mining`, `adlc gate-manifest record skill-rot` |

> **Post-build mutation & legacy P3 note:** Evidence from `adlc hollow-test` is logged explicitly via `adlc gate-manifest record` (there are no built-in manifest-recording flags on `hollow-test`). At P3 (before implementation exists), audit rails statically with `adlc hollow-test --audit-rails <rail-file>...` and record `rail-audit` via `adlc gate-manifest record` (an existing clean `hollow-test` manifest record still satisfies the `rail-audit` slot as a legacy P3 bridge). After P4 produces a green suite, run diff-scoped implementation mutation (`adlc hollow-test --test-cmd "..."`) and record the `hollow-test` evidence (`adlc gate-manifest record hollow-test --ticket <id> --data '{"survived":0}'`), which `adlc run` requires on `trivial`, `bounded`, `substantial`, and `architectural` execution tracks.

### Ticket argument convention

Every ticket-scoped verb accepts `--ticket <id>` so scripts and hooks can pass the
ticket id uniformly across phases without switching between positional and flag forms.
`adlc coldstart` and `adlc build-gate` accept both `<ticket-id>` positionally and
`--ticket <id>` as an alias; supplying both with different ids fails closed as a usage
error (exit `1`).

## Exit-code convention

The CLIs generally follow the same gate shape:

- `0` means the gate passed or the command completed successfully.
- `2` means the gate found a material issue that should block or be reviewed.
- `1` means the command could not complete, such as bad input, missing files, or provider
  configuration failure.

Always check an individual package README before wiring a CI gate, because some tools have
mode-specific behavior.
