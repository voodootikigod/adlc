# ADLC Toolkit Documentation

This directory documents the Agentic Development Lifecycle toolkit: a workspace of
zero-dependency Node.js packages for specifying, gating, routing, reviewing, and
ratcheting agentic software work.

The package READMEs remain the source of truth for full CLI flag details, JSON schemas,
and examples. These docs provide the toolkit-level map that is missing from individual
package READMEs.

## Start here

- [Toolkit guide](./toolkit.md) explains how the packages fit into the ADLC flow.
- [Harness capability matrix](./integrations/harness-capability-matrix.md) compares all
  seven native harness integrations side by side.
- [Codex integration](./integrations/codex.md) explains installation, usage, and the
  current gaps against the formal ADLC doctrine.
- [Claude Code integration](./integrations/claude-code.md) explains how to install and
  use the Claude Code plugin, including lifecycle coverage and known gaps.
- [Cursor integration](./integrations/cursor.md) explains the Cursor marketplace plugin,
  hooks, MCP tools, and rules.
- [GitHub Copilot integration](./integrations/copilot.md) explains the GitHub Copilot
  CLI native plugin and live-verified headless deny posture.
- [Pi integration](./integrations/pi.md) explains the pi coding-agent harness integration (`@earendil-works/pi-coding-agent`).
- [opencode integration](./integrations/opencode.md) explains how to install and use the
  OpenCode plugin (rails-guard hook, command suite, keyless gate bridge, session hooks,
  prosecutor lenses) — all six plan phases shipped.
- [Google Gemini integration](./integrations/gemini.md) explains how to install
  and use the Gemini plugin (Antigravity and JetSki), including the advisory in-session
  hook and unbypassable CI gate.
- [herdr cockpit integration plan](./herdr-integration-plan.md) describes the
  `plugins/adlc-herdr/` terminal-multiplexer cockpit observing `.adlc/` across all seven
  harnesses.
- [Package reference](./package-reference.md) lists every package, binary, phase, and
  primary README source.
- [Models by phase](./models-by-phase.md) maps abstract tiers to `@adlc/core` built-in
  defaults and operator catalog recommendations.
- [Interrogation protocol](./interrogation-protocol.md) defines the normative P0/P1
  human-interrogation loop shared across harnesses.
- [Active-ticket pointer](./active-ticket-pointer.md) defines `ADLC_TICKET` /
  `.adlc/current-ticket.json` resolution and conflict fail-closed semantics.
- [Lifecycle threat model](./lifecycle-threat-model.md) documents the security model
  and trust boundaries across phases.
- [Ticket authoring](./ticket-authoring.md) defines the canonical ticket schema that
  all gates and all native harness integrations read.
- [Ticket store migration](./ticket-store-migration.md) and
  [ADLC 1.3 ticket-store release notes](./releases/1.3-sharded-ticket-store.md) explain
  the sharded default, legacy compatibility bridge, migration approval, and 2.0 removal.

## Architecture decision records

- [ADR 0001](./adr/0001-codex-native-adlc-integration.md) — Codex-native integration
  plan and dispatcher contract.
- [ADR 0002](./adr/0002-adlc-command-reconciliation.md) — `adlc` command
  reconciliation across integrations (Option D: separate concern-focused bins).
- [ADR 0003](./adr/0003-adlc-claude-code-plugin.md) — Claude Code plugin design,
  hook strategy, and rail-guard enforcement model.
- [ADR 0004](./adr/0004-adlc-opencode-integration.md) — OpenCode integration and v2
  plugin contract.
- [ADR 0005](./adr/0005-adversarial-design-review-gate.md) — Risk-gated adversarial
  design-review gate at the P1→P2 boundary.
- [ADR 0006](./adr/0006-adlc-cursor-integration.md) — Cursor native integration and
  marketplace plugin parity.
- [ADR 0007](./adr/0007-multimodel-adversarial-review.md) — Risk-tiered multi-model
  adversarial review.
- [ADR 0008](./adr/0008-adversarial-review-coverage-map.md) — Adversarial-review
  coverage map across the ADLC.
- [ADR 0009](./adr/0009-universal-install-via-plugins.md) — Universal install via the
  `plugins` installer — accepted supply-chain tradeoff.
- [ADR 0010](./adr/0010-sharded-ticket-store.md) — Sharded, Git-native ticket storage
  behind a domain boundary.
- [ADR 0011](./adr/0011-release-gates-validate-the-artifact.md) — Release gates validate
  the published artifact, not the source tree.
- [ADR 0012](./adr/0012-version-only-rail-exemption.md) — Version-only manifest edit
  exemption from rail-freeze.
- [ADR 0013](./adr/0013-adlc-copilot-integration.md) — GitHub Copilot CLI native
  integration.
- [ADR 0014](./adr/0014-track-the-findings-ledger.md) — Tracking the P7 findings ledger
  (`.adlc/findings.jsonl`) in git.
- [ADR 0015](./adr/0015-segmented-gate-manifest.md) — Segmented gate-manifest chain
  forest (`.adlc/manifest.d/`).
- [ADR 0016](./adr/0016-issue-autopilot-local-substrate.md) — Issue autopilot on a
  local, quota-gated substrate.
- [ADR 0017](./adr/0017-adlc-fleet-orchestration.md) — `@adlc/fleet`: parallel ticket
  orchestration on the ADLC *(formerly ADR 0010)*.
- [ADR 0018](./adr/0018-first-party-curl-installer.md) — First-party `curl | sh`
  installer — accepted trust root with controls *(formerly ADR 0010)*.
- [ADR 0019](./adr/0019-manifest-segment-compaction.md) — Verified manifest-segment
  compaction with Ed25519 epoch interop and crash-safe pruning.

## CI templates

- [`ci/rails-guard.yml`](./ci/rails-guard.yml) — required check blocking PRs that
  touch frozen rails. Works with all harness integrations. **Private-repo caveat:** on a
  private repo on GitHub's free plan, both required-status-check APIs (branch
  protection, rulesets) return 403 — see
  [`ci/rails-guard-private-repo-fallback.md`](./ci/rails-guard-private-repo-fallback.md)
  for folding this check into an already-required job instead.
- [`ci/adlc-maintenance.yml`](./ci/adlc-maintenance.yml) — weekly advisory cron for
  skill-rot, model-ratchet, and gate-fuzzing checks.
- [`ci/adversarial-review.yml`](./ci/adversarial-review.yml) — risk-gated PR check that
  runs the `adversarial-review` multi-provider quorum on ADR-0007 high-blast-radius paths
  (auth/trust boundary, deny paths, secrets, data-loss ops, schema/migration, CI/CD) and a
  cheap single-model pass otherwise; records the verdict via `gate-manifest`.

## Repository shape

- `packages/*` contains one npm workspace package per tool (with `packages/core`
  providing shared primitives, `packages/tickets` providing the ticket/manifest domain
  boundary, and `packages/hook-engine` providing shared in-session hook enforcement).
- `plugins/adlc-claude-code/` contains the Claude Code plugin (skill, commands, hooks, agents, MCP).
- `plugins/adlc-codex/` contains the Codex integration (hooks, agents, skills, MCP).
- `plugins/adlc-copilot/` contains the GitHub Copilot CLI integration (hooks, agents, skills, MCP).
- `plugins/adlc-cursor/` contains the Cursor marketplace plugin (hooks, rules, commands, agents, MCP).
- `plugins/adlc-gemini/` contains the Google Gemini (Antigravity/JetSki) integration (hooks, commands, skills, agents, MCP).
- `plugins/adlc-opencode/` contains the OpenCode v2 plugin (native tools, hooks, commands, skill).
- `plugins/adlc-pi/` contains the pi coding-agent harness integration (TypeScript extension, skills, tests).
- `plugins/adlc-herdr/` contains the herdr terminal-multiplexer cockpit observing `.adlc/` across all seven harnesses.
- `skills/` contains the harness-neutral [skills.sh](https://skills.sh) skill catalog.
- `apps/docs/` contains the public Next.js / Fumadocs documentation site and served `install.sh`.
- `.adlc/` is the runtime convention used by several tools for tickets, ledgers, lessons,
  and gate evidence.
- `docs/` contains toolkit-level documentation and long-form lifecycle material.
- `.claude-plugin/marketplace.json`, `.cursor-plugin/marketplace.json`, and
  `.agents/plugins/marketplace.json` are three distinct plugin marketplace manifests,
  not duplicates: Claude Code lists `plugins/adlc-claude-code`, Cursor lists
  `plugins/adlc-cursor`, and the generic agents marketplace lists `plugins/adlc-codex`
  and `plugins/adlc-gemini`.

## Runtime baseline

The workspace requires Node.js 18 or newer. Package manifests expose CLIs through each
package's `bin` field, and the root test script runs each package test suite with
`node --test`.

```sh
npm test
```

## Archive

- [archive/](./archive/README.md) — superseded proposals retained for historical reference.
