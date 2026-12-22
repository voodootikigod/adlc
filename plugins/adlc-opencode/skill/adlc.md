---
name: adlc
description: >-
  Routes agentic development work to the right Agentic Development Lifecycle
  (ADLC) gate from inside OpenCode. Use when shaping a spec or ticket, deciding
  how to fan work out to models, protecting frozen rails during a build,
  prosecuting a change before merge, or distilling repeated findings into
  defenses. Triggers on "shape this spec", "is this ticket ready", "freeze these
  tests", "prosecute this change", "is this safe to merge", "ADLC", "which gate",
  "spec-lint", "premortem", "coldstart", "rails-guard", "hollow-test".
---

# ADLC phase router (OpenCode)

Describe what you're doing; this routes you to the gate that fits. Gates run via
the `adlc <tool>` dispatcher (`npm i -g @adlc/cli`). LLM-backed gates support
`--prompt-only` — inside OpenCode, the model answers the printed prompt, so no
API key is required.

| You're trying to… | Phase | Gate |
| --- | --- | --- |
| Triage / author a ticket | P0 | `adlc preflight`, `/adlc-ticket` |
| Pin down a vague spec | P1 | `adlc spec-lint`, `adlc premortem`, `adlc parallax` (`--repo`), `adversarial-review` (`--prompt-only` + `adlc prosecute review-artifact`) |
| Slice work across models | P2 | `adlc coldstart`, `adlc merge-forecast`, `adlc model-router` (`--root`) |
| Freeze tests/contracts as rails | P3 | `adlc rails-guard` + the in-session rails-guard hook, `adversarial-review` (`--prompt-only` + `adlc prosecute review-artifact`) |
| Build under supervision | P4 | `adlc build-gate <ticket-id>`, `adlc flail-detector`, `adlc consensus-fix` |
| Prosecute before merge | P5 | `adlc hollow-test` (`--audit-rails <file>`, `--structural`, `--polyglot`), `adlc behavior-diff`, `adlc review-calibration`, `adlc prosecute --input <passes.json> --ticket <id>` (`verify-repro`), `adversarial-review` |
| Decide to integrate | P6 | `adlc gate-manifest`, `adlc spend`, `adlc accept --ticket <id> --packet .adlc/packet.json` (human gate + barbell metrics) |
| Distill findings into defenses | P7 | `adlc lesson-foundry` (`--verify-checks`), `adlc simplify`, `adlc rejection-mining` |
| Cross-model ship/no-ship loop | P1 · P3 · P5 | `adversarial-review` — fresh-context review, loop review→fix→re-review until `exit 0 = SHIP` |

`adversarial-review` only reviews a git diff/branch today, so at **P1** (design review)
and **P3** (attacking the declared rail *set* for adequacy — is every invariant covered
and unbypassable) run it via `--prompt-only` (or diff review) and record/verify the
result with `adlc prosecute review-artifact`. At **P5** it runs directly: ≥2 distinct
providers on the risk gate. Flags: `--verify` (refute stale findings), `--loop`
(autonomous fix loop over working-tree code changes only, needs a write sandbox),
`--providers` (multi-provider quorum). Installed separately — invoke via
`npx adversarial-review` if not on PATH. See ADR-0008 (adversarial-review coverage map)
in the ADLC repo.

## Rail enforcement in this harness

The bundled plugin wires a tool `execute.before` hook that denies structured
`edit`/`write` and mutating shell (`bash`) commands targeting frozen rails declared
by the active ticket. It **enforces by default** (a thrown error aborts the tool call;
`ADLC_P4_ENFORCEMENT=0` opts down to inactive, and `ADLC_ALLOW_ADVISORY_HOOKS=1` or the
`advisoryHooks` plugin option downgrades it to a warning). The unbypassable layer is
still the commit-time CI gate (`docs/ci/rails-guard.yml`). See
[`docs/integrations/opencode.md`](../../../docs/integrations/opencode.md).
