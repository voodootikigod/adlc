---
name: adlc
description: Routes agentic development work to the right Agentic Development Lifecycle (ADLC) gate in Gemini (Antigravity/JetSki). Use when shaping a spec or ticket, deciding how to fan out work to models, protecting frozen rails during a build, prosecuting a change before merge, or distilling repeated review findings into defenses. Triggers on "shape this spec", "is this ticket ready", "freeze these tests", "prosecute this change", "is this safe to merge", "ADLC", "which gate", "spec-lint", "premortem", "coldstart", "rails-guard", "hollow-test", "behavior-diff".
---
<!-- ADLC_GEMINI_SENTINEL_PHASE_ROUTER_V1 -->

# ADLC — phase routing

The Agentic Development Lifecycle treats agentic development as phases with
explicit, machine-checkable **gates**. Each gate is a CLI invoked through the
umbrella dispatcher: `adlc <tool> [args]`. Every tool exits `0` = gate passes,
`1` = operational error, `2` = gate fails. Identify the phase, run the gate.

**You provide the judgment.** Every LLM-backed gate supports `--prompt-only`: it
prints the exact prompt and exits without calling any provider. Inside an
Antigravity (`agy`) session you do not need external API keys — run the tool
with `--prompt-only`, evaluate the printed prompt yourself, and apply the
judgment. Prefer this over wiring keys.

Prerequisite: the toolkit must be installed (`adlc --version` works). If not,
the user runs `npm i -g @adlc/cli`. Run `/adlc-init` once per repo to create the
`.adlc/` workspace.

## Where am I? → which gate

```
Vague request, no ticket yet? ───────────────→ P0  /adlc-ticket (interrogate, then write)
Have a spec / acceptance criteria? ──────────→ P1  adlc spec-lint · premortem · parallax · adversarial-review
Have tickets, planning fan-out? ─────────────→ P2  adlc coldstart · model-router · merge-forecast
About to build, want to freeze tests? ───────→ P3  adlc rails-guard · adversarial-review
Mid-build, agent looping or drifting? ───────→ P4  adlc flail-detector · build-gate
Hard failing test, need a repair? ───────────→ P4  adlc consensus-fix
Change done, pre-merge prosecution? ─────────→ P5  adlc hollow-test · behavior-diff · review-calibration · adversarial-review · prosecute
Recording / showing gate evidence? ──────────→ P6  adlc gate-manifest · adlc accept
Repeated review findings to bank? ───────────→ P7  /adlc-distill (lesson-foundry · rejection-mining)
Mine the repo for reusable skills? ──────────→ P7  skill-mining (npx skills add voodootikigod/skill-mining)
Idle-time / post-drift maintenance? ─────────→ —   /adlc-maintain (skill-rot · model-ratchet · gate-fuzzing)
```

**The adversarial-review loop.** A cross-model, fresh-context ship/no-ship review that
loops review→fix→re-review until clean (`exit 0 = SHIP`). It only reviews a git diff/branch
today (positional args are focus text, not a file path) — at **P1** (design review of the
ticket/spec) and **P3** (attack the declared rail *set* for adequacy — is every invariant
covered and unbypassable) use `--prompt-only` or diff review and record/verify the result
with `adlc prosecute review-artifact`; at **P5** (built code; ≥2 distinct providers on the
risk gate) it runs directly. Flags: `--verify` (refute stale findings), `--loop` (autonomous
fix loop over working-tree code changes only, needs a write sandbox), `--providers`
(multi-provider quorum). Installed separately — invoke via `npx adversarial-review` if not
on PATH. See ADR-0008 (adversarial-review coverage map) in the ADLC repo.

## The phases

### P0 — Triage → `/adlc-ticket`
Classify proportionality first with `adlc triage` (trivial / bounded / substantial /
architectural track), then turn the request into a self-contained ticket through the unified ticket service. New repositories
use one canonical shard per ticket under `.adlc/tickets/`; legacy
`.adlc/tickets.json` remains supported until an approved migration. Everything
downstream reads the logical store. The mechanism is **human interrogation
before the store write** (`docs/interrogation-protocol.md` in the ADLC repo):
frontier rounds of numbered questions, each codebase-checked before it is
asked; applicable `.adlc/lessons/interrogation-template.md` checkboxes are
mandatory candidates. After the write, coldstart gaps drive the loop until
none remain, and the verdict is recorded (`--record-verdict`) so the p0 gate
has evidence.

### P1 — Interrogate (spec is testable and stress-tested)
The phase's mechanism is the interrogation loop (`docs/interrogation-protocol.md`
in the ADLC repo): parallax divergences, premortem questions, and applicable
`.adlc/lessons/interrogation-template.md` checkboxes form the frontier; each
question is codebase-checked before it reaches the human; answers fold into the
spec and parallax re-runs, capped at 3 rounds with an approved-assumptions
escape hatch. Gate 1 is recorded as a `spec-approval` manifest entry through the
`adlc` dispatcher:
```
adlc \
  gate-manifest record spec-approval --ticket ID --files SPEC.MD --data '{
  "approver":…,"verdict":"approved","spec_hash":…,"rounds":…,"questions":…,
  "sources":[…],"unresolved":0,"approved_assumptions":[]}'
```
(the trailing `\` is a shell line-continuation — paste both lines as one
command) — and `adlc run p1` requires and validates that record: it
rejects a missing `--ticket`/`--files` binding, a non-`"approved"` verdict, a
`spec_hash` that does not match the file's actual hash, and an approval
recorded before the ticket's own spec-lint/premortem evidence. The tools:
- `adlc spec-lint SPEC.MD` — every acceptance criterion needs a concrete
  verification method; a "wish" with no method gate-fails (exit 2). Add `--llm`
  (or `--prompt-only`) to also catch vacuous methods. Once it
  passes, record the evidence Gate 1 needs:
  `adlc spec-lint SPEC.MD --record --ticket ID`.
- `adlc premortem SPEC.MD [--prompt-only]` — stress-test the approved spec for
  failure modes before implementation. Recording the verdict for Gate 1
  requires `--prompt-only --record-verdict FILE-OR-DASH --ticket ID`.
- `adlc parallax --request "…"` (or `--file req.md`, plus `--repo <dir>` for
  repo-grounded file context) — fan out readers to expose
  ambiguity, edge conflicts, or route conflicts. The accuracy dial (D3).
  `--questions-json` emits the divergences as structured
  `{questions: [{point, options}]}` for the interrogation loop.
- Design review runs via `adversarial-review --prompt-only` (feed the ticket/spec
  to a model) or `adversarial-review --base REF` (review the diff that introduces
  it); `exit 0 = SHIP`. Record and verify the artifact review with
  `adlc prosecute review-artifact --artifact SPEC.MD --kind spec --ticket ID`.
  See ADR-0008 (adversarial-review coverage map).

### P2 — Decompose (an agent can execute without guessing)
- `adlc coldstart TICKET-ID --prompt-only` (or `--all`) — gate ticket
  executability. LLM-backed: in Antigravity, use `--prompt-only` and answer the
  printed audit yourself (the bare form needs an API key and exits 1 without one).
- `adlc model-router [--floor N] [--root <dir>]` — assign tickets to frontier/direct/ladder
  model strategies (pass `--root <dir>` for assertion-weighted behavioral rail density). The cost dial (D1).
- `adlc merge-forecast` — estimate fan-out width, dependency pressure, and merge
  backpressure. The time dial (D2).

### P3 — Rail (frozen paths are protected)
- `adlc rails-guard --base REF --ticket ID` — diff-based check that no
  committed change touched a frozen rail (exit 2 = a rail was edited). This is the
  **unbypassable commit-time backstop**; run it in CI. The plugin's **PreToolUse
  rail hook** is the in-session layer: it precisely denies Edit/Write/MultiEdit to
  declared rail paths. **Gemini note:** In this plugin the in-session
  PreToolUse hook is **advisory** — the host (agy/jetski) fails OPEN on a non-zero hook exit, so it
  is best-effort, not a guarantee. The unbypassable control is the CI diff gate
  (`scripts/rails-guard-ci.mjs`). See the "Rails in Gemini (Antigravity/JetSki)" section
  below. It freezes the active ticket store itself once rails exist.
  In-session **shell** tool calls (`run_command` / `run_shell_command`) are also
  rail-gated: shell writes to protected `.adlc/**`, `.booster/**`, and `.gitattributes`
  roots (and trust-root secret access) are `deny`, while mutating, ambiguous, or
  out-of-workspace shell commands under `ADLC_P4_ENFORCEMENT=1` escalate to `force_ask`
  (hard-`deny` under `ADLC_HEADLESS=1`). Because the host fails open on hook crash/timeout,
  rail mutations via any spelling remain caught by the CI diff gate (`scripts/rails-guard-ci.mjs`).
  Wire that gate with the template at `docs/ci/rails-guard.yml` and make it a
  required check. Override deliberately with `ADLC_RAILS_BYPASS=1` (recorded to
  the manifest).
- Rail-set adequacy review — is every invariant covered and unbypassable — runs
  via `adversarial-review --prompt-only` (feed the declared rail set + ticket +
  invariants to a model); `exit 0 = SHIP`. `--loop` reviews working-tree code
  changes, not a not-yet-built rail set, so there is no runnable `--loop` command
  at P3 yet. Record and verify the artifact review with
  `adlc prosecute review-artifact --artifact <file> --kind rails --ticket ID`.
  See ADR-0008 (adversarial-review coverage map).

### P4 — Build (supervised execution)
- `adlc build-gate <ticket-id>` — deny starting a high-risk ticket build in a
  degraded (context-rot) session unless an audited override is recorded.
- `adlc flail-detector LOG-FILE [--scope GLOB]` — detect repeated errors,
  scope violations, edit churn, oversized logs.
- `adlc consensus-fix --test-cmd "…" --files a.mjs,b.mjs` — for a hard failing
  test, fan out independent candidate repairs and select a gated consensus
  winner. Exploits the generator–verifier gap (E1).

### P5 — Prosecute (the change earns the merge)
- `adlc hollow-test --test-cmd "node --test test/" [--structural] [--polyglot]` (or static rail audit `adlc hollow-test --audit-rails <file>`) — mutate changed code (or audit rail assertions statically without running `--test-cmd`) to find
  tests that pass without actually testing the behavior.
- `adlc behavior-diff capture …` / `compare before.json after.json` — make
  behavior change visible for the P6 human gate.
- `adlc review-calibration --review-cmd "… {base} …"` — measure reviewer recall
  by scoring whether review catches injected mutants ("who reviews the reviewer").
- `adlc prosecute --input <passes.json> --ticket <id>` — record ticket- and
  revision-bound P5 prosecution evidence (`adlc prosecute verify-repro` verifies
  that findings reproduce against the target revision before blocking).
- `adversarial-review --providers A,B [--verify]` — ≥2 distinct providers, cross-model
  and fresh-context, on the risk gate; loop review→fix→re-review until `exit 0 = SHIP`.
- **Cross-model is GATED (not just advised) for the trust-root tier.** If the change
  touches an enforcement package (`packages/rails-guard|prosecute|gate-manifest|build-gate|core|tickets|hollow-test|hook-engine/`
  or plugin enforcement cores under `plugins/adlc-*/`), a gated-artifact producer
  (`packages/fleet/{bin,lib}/ticket-{prune,sync}`), a rails deny-path, a CI control or policy
  surface (`.github/workflows/`, `skills/`, `docs/review-lenses/`), or a trust-root file
  (`scripts/rails-guard-ci.mjs`, `docs/ci/rails-guard.yml`, `CODEOWNERS`, `.adlc/config.json`,
  `.adlc/admin.pub`, `.gitattributes`, `package.json`, `scripts/preflight.mjs` — canonical list
  in `packages/core/trust-roots.json`), a clean
  **same-model** P5 is NOT enough: the P5 prosecute runner (given `--base REF`) exits 2
  until the manifest holds a `cross-model-review` approve from a provider DISTINCT from the
  author, bound to the reviewed revision. Record it with the runner's `record-cross-model`
  subcommand (`--ticket ID --provider PROVIDER --author-provider AUTHOR-PROVIDER --verdict approve
  [--input PASSES.JSON]`) (T39).

### P6 — Integrate (the human gate)
This gate is a human decision, not something an agent passes. Surface the
evidence: `adlc gate-manifest show`, `adlc spend` (with §6 barbell metrics), and the `behavior-diff compare` output, then
let the human decide and run `adlc accept --ticket <id> --packet .adlc/packet.json` (both flags are required, and acceptance needs complete P5 evidence on the manifest). Record other outcomes with `adlc gate-manifest record GATE`.

### P7 — Distill (turn findings into defenses) → `/adlc-distill`
- `adlc lesson-foundry --prompt-only [--verify-checks]` — mine repeated findings into deterministic
  defenses (lint checks, skills) and verify generated check commands. LLM-backed: answer the printed prompt yourself.
- `adlc simplify` — audit and prune unnecessary complexity across changed code after landing.
- `adlc rejection-mining --prompt-only` — mine human PR rejections into reusable
  review lenses (needs the `gh` CLI). `/adlc-distill` runs both.

P7 has a second, complementary axis — mining the *codebase itself* (not its review
findings) for reusable capabilities:
- **skill-mining** (`npx skills add voodootikigod/skill-mining`, then "mine this
  repo for skills") — surveys git churn/conventions/patterns, scores candidates on
  a five-axis rubric, dedups against installed skills + the `skills.sh` registry,
  red-teams each authored `SKILL.md` with a fresh-context agent (Gate B), and emits
  a `SKILLS_MINED.md` report. It is an agentic skill, not a deterministic `adlc`
  gate (no `--prompt-only`/exit codes). Two uses: (a) standalone, to bootstrap a
  repo's skill portfolio; (b) as the validation/registry step for `SKILL.md` stubs
  that `/adlc-distill`'s lesson-foundry scaffolds — dedup + Gate B before they PR.
  lesson-foundry emits stubs; skill-mining manages the registry.

### Maintenance (decay-driven, no human trigger) → `/adlc-maintain`
- `adlc skill-rot [path…]` — flag skill files with stale validation metadata.
- `adlc model-ratchet --dry-run` — identify hot files to re-prosecute after model
  or repo drift (a plan, not a gate).
- `adlc gate-fuzzing --suite .adlc/gate-suite.json --prompt-only` — play the
  adversary against the gate suite to find calibration gaps (needs a suite file).
- `/adlc-maintain` runs these; the deterministic two also run on a cron
  (`docs/ci/adlc-maintenance.yml`).

## Notes

- Add `--json` to any tool for machine-readable output when orchestrating.
- Writers default to dry-run; pass the documented `--write`/`--record`/`--append`
  flag to actually mutate.
- Run `adlc <tool> --help` for a tool's exact flags and exit-code specifics.

## Rails in Gemini (Antigravity/JetSki)

This plugin installs a `PreToolUse` rails-guard hook. On Antigravity `>= 1.5.17`,
native guardrails layer three mechanisms alongside the commit-time CI gate:
- **`PreToolUse` `force_ask` & `ask_permission`:** Enforces `deny > force_ask > ask > pass`
  (never emitting `"allow"`). Protected `.adlc/**` and `.booster/**` roots are
  unconditionally `deny`; interactive ambiguous shell syntax and out-of-workspace
  mutations escalate to `force_ask` (blocking silent `--yolo` auto-approval), while
  headless workers hard-`deny`. `ask_permission` tool calls are mediated through
  the same guardrail boundary.
- **Native `--settings` `action(target)` permission rules:** Role profiles emit
  `allowNonWorkspaceAccess: false` and `permissions.deny` rules (including
  compiled `write_file(<rail>)` entries) as defense-in-depth.
- **Unbypassable commit-time CI gate:** Because hook failures can still fail open
  on crash/timeout, `scripts/rails-guard-ci.mjs` remains the unbypassable guarantee.
  In-session enforcement activates when `ADLC_P4_ENFORCEMENT=1` and an active ticket
  declares `rails[]` (`ADLC_RAILS_BYPASS=1` overrides only the CLI `adlc rails-guard`
  gate — the in-session Gemini hook has no per-call bypass other than unsetting
  `ADLC_P4_ENFORCEMENT`).
