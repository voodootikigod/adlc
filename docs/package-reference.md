# Package Reference

This reference is derived from `packages/*/README.md` and `packages/*/package.json`.
Follow each README for full options, output schemas, examples, and implementation notes.

## Packages

| Package | Binary | Role | Source |
| --- | --- | --- | --- |
| `@adlc/autopilot` | `adlc-autopilot` | Quota-gated local issue-to-PR loop: picks a GitHub issue, shapes an ADLC ticket, dispatches one sandboxed fleet run, runs the outer gates, attests with a cross-model review and opens the PR. Invoke as `adlc autopilot`. | [`packages/autopilot/README.md`](../packages/autopilot/README.md) |
| `@adlc/backlog-groom` | `backlog-groom` | Verifies each open GitHub issue's cited premise against the code at HEAD, clusters and ranks the backlog, and emits a versioned groomed set. Read-only by default; `--apply` writes gated, floored conclusions back to GitHub and needs the ledger key. Invoke as `adlc backlog-groom`. | [`packages/backlog-groom/README.md`](../packages/backlog-groom/README.md) |
| `@adlc/hollow-test` | `behavior-diff` | Captures and compares HTTP/API behavior snapshots for the P6 human gate. Invoke as `adlc behavior-diff`. | [`packages/hollow-test/docs/behavior-diff.md`](../packages/hollow-test/docs/behavior-diff.md) |
| `@adlc/build-gate` | `build-gate` | Denies starting a high-risk ticket's build in a degraded (context-rot) session unless an audited override is recorded. | [`packages/build-gate/README.md`](../packages/build-gate/README.md) |
| `@adlc/cli` | `adlc` | Provides the stable dispatcher surface for all public ADLC tool execution. | [`packages/cli/README.md`](../packages/cli/README.md) |
| `@adlc/coldstart` | `coldstart` | Checks whether tickets are executable without agent guesswork. | [`packages/coldstart/README.md`](../packages/coldstart/README.md) |
| `@adlc/prosecute` | `consensus-fix` | Fans out candidate fixes and recommends, or optionally applies, the consensus winner that passes gates. Invoke as `adlc consensus-fix`. | [`packages/prosecute/docs/consensus-fix.md`](../packages/prosecute/docs/consensus-fix.md) |
| `@adlc/context-handoff` | `handoff` | Signals context-rot bands, denies at a session terminal (D1–D3), and provides the operator CLI for write/resume/bypass/repair/unlock continuity checkpoints. Since 1.11.1 no harness wires the deny by default (opt-in on pi and OpenCode via `ADLC_CONTEXT_ROT_HANDOFF_ENABLED=1`); the bands and the CLI are unaffected. | [`packages/context-handoff/README.md`](../packages/context-handoff/README.md) |
| `@adlc/copilot` | none (Copilot plugin) | Native ADLC plugin for the GitHub Copilot CLI (`plugins/adlc-copilot`): skills, `preToolUse` rails/build-gate hooks, allowlisted MCP gate tools, and read-only prosecution agents. Rail decision delegated to `@adlc/core`; the in-session hook **enforces headless** (deny-ask defaults to deny, overrides `--allow-tool`) unless `--allow-all-tools` is used, and CI `rails-guard-ci` is the unbypassable backstop. | [`docs/integrations/copilot.md`](./integrations/copilot.md) |
| `@adlc/core` | none | Shared LLM, git, CLI, ledger, ticket, and mutation primitives. | [`packages/core/README.md`](../packages/core/README.md) |
| `@adlc/prosecute` | `adlc-decision` | Asks a typed classifier versioned questions about a change and records the answers (shadow mode: never changes an outcome). Invoke as `adlc decision`. | [`packages/prosecute/docs/decision-layer.md`](../packages/prosecute/docs/decision-layer.md) |
| `@adlc/flail-detector` | `flail-detector` | Detects repeated errors, scope violations, edit churn, oversized session logs, and token spend past the ticket budget. | [`packages/flail-detector/README.md`](../packages/flail-detector/README.md) |
| `@adlc/fleet` | `adlc-fleet` | Orchestrates parallel ticket execution — dispatches ready tickets to sandboxed workers, then gates, prosecutes, and merges to an integration branch. Operator-local extension flags (`--no-pr`, `--no-complete`, `--max-strikes`, `--wall-clock-minutes`, `--pre-strike-argv`, bounded reads, git mirror, egress allowlist, `--worker-deps`) and a `--json` result with a closed `reason` set let an orchestrator such as the issue autopilot compose it. | [`packages/fleet/README.md`](../packages/fleet/README.md) |
| `@adlc/hollow-test` | `gate-fuzzing` | Runs hostile candidates against gate suites to find defeats and calibration gaps. Invoke as `adlc gate-fuzzing`. | [`packages/hollow-test/docs/gate-fuzzing.md`](../packages/hollow-test/docs/gate-fuzzing.md) |
| `@adlc/gate-manifest` | `gate-manifest` | Records, verifies, shows, attests append-only gate evidence, runs segment maintenance (`compact`, `ed25519-cutover`), and harvests session transcript usage (`record-session-usage`). | [`packages/gate-manifest/README.md`](../packages/gate-manifest/README.md) |
| `@adlc/gate-manifest` | `adlc-spend` | Aggregates recorded token usage into per-phase spend, the barbell shape (`barbellRatio`, `p4Share`, `cacheHitRate`, `measuredCallShare`), and the §6 diagnostics. Invoke as `adlc spend`. | [`packages/gate-manifest/README.md`](../packages/gate-manifest/README.md) |
| `@adlc/hollow-test` | `hollow-test` | Mutates changed code to find tests that pass without testing the intended behavior. | [`packages/hollow-test/README.md`](../packages/hollow-test/README.md) |
| `@adlc/hook-engine` | none | Shared ADLC harness hook runtime (PreToolUse rails, PostToolUse flail detection, Stop build-gate/manifest checks, SessionStart context, and 7-harness protocol adapters). | [`packages/hook-engine/README.md`](../packages/hook-engine/README.md) |
| `@adlc/init` | `adlc-init` | Idempotently bootstraps `.adlc/` state and project-scoped harness configuration. Invoke as `adlc init`. | [`packages/init/README.md`](../packages/init/README.md) |
| `@adlc/lesson-foundry` | `lesson-foundry` | Mines repeated findings into deterministic defenses such as lint checks or skills. | [`packages/lesson-foundry/README.md`](../packages/lesson-foundry/README.md) |
| `@adlc/merge-forecast` | `merge-forecast` | Estimates fan-out width, dependency pressure, and merge backpressure. | [`packages/merge-forecast/README.md`](../packages/merge-forecast/README.md) |
| `@adlc/prosecute` | `model-ratchet` | Identifies hot files for re-prosecution after model or repository drift. Invoke as `adlc model-ratchet`. | [`packages/prosecute/docs/model-ratchet.md`](../packages/prosecute/docs/model-ratchet.md) |
| `@adlc/model-router` | `model-router` | Assigns tickets to frontier, direct, or ladder model strategies. | [`packages/model-router/README.md`](../packages/model-router/README.md) |
| `@adlc/fleet` | `parallax` | Fans out readers to expose spec ambiguity, edge conflicts, or route conflicts. Invoke as `adlc parallax`. | [`packages/fleet/docs/parallax.md`](../packages/fleet/docs/parallax.md) |
| `@adlc/fleet` | `preflight` | Checks baseline environment readiness before fan-out. Invoke as `adlc preflight`. | [`packages/fleet/docs/preflight.md`](../packages/fleet/docs/preflight.md) |
| `@adlc/fleet` | `premortem` | Stress-tests an approved spec before implementation. Invoke as `adlc premortem`. | [`packages/fleet/docs/premortem.md`](../packages/fleet/docs/premortem.md) |
| `@adlc/prosecute` | `adlc-prosecute` | Records ticket- and revision-scoped P5 review evidence, asserts distinct reviewer-produced dry lenses, and verifies finding reproductions (`verify-repro`). Invoke as `adlc prosecute` in normal workflows. | [`packages/prosecute/README.md`](../packages/prosecute/README.md) |
| `@adlc/fleet` | none (`lib/quartermaster`) | Operator-local channel registry and lifecycle-job routing — no LLM calls and no repo-side channel selection. | [`packages/fleet/docs/quartermaster.md`](../packages/fleet/docs/quartermaster.md) |
| `@adlc/rails-guard` | `rails-guard`, `rails-guard-ci` | Enforces frozen rails, declared suppressions, CI trust-root/ticket-store immutability (`rails-guard-ci`), and manifest recording. | [`packages/rails-guard/README.md`](../packages/rails-guard/README.md) |
| `@adlc/rejection-mining` | `rejection-mining` | Mines review rejections into reusable review lenses. | [`packages/rejection-mining/README.md`](../packages/rejection-mining/README.md) |
| `@adlc/review-calibration` | `review-calibration` | Measures reviewer recall by applying mutants and scoring whether review catches them. | [`packages/review-calibration/README.md`](../packages/review-calibration/README.md) |
| `@adlc/runner` | `adlc-runner` | Asserts phase completion from manifest artifacts rather than command success alone, plus proportionality triage and post-land simplification. Normal workflows reach it through `adlc run`, `adlc accept`, `adlc triage`, and `adlc simplify`. | [`packages/runner/README.md`](../packages/runner/README.md) |
| `@adlc/lesson-foundry` | `skill-rot` | Checks skill files for stale validation metadata and optional freshness stamping. Invoke as `adlc skill-rot`. | [`packages/lesson-foundry/docs/skill-rot.md`](../packages/lesson-foundry/docs/skill-rot.md) |
| `@adlc/spec-lint` | `spec-lint` | Gates specs for wishes, unverifiable acceptance criteria, and LLM-only verification. | [`packages/spec-lint/README.md`](../packages/spec-lint/README.md) |
| `@adlc/fleet` | `ticket-prune` | Reports and tombstones (`completed: true` in place) stale, already-shipped tickets in `.adlc/tickets/` (and legacy `.adlc/tickets.json`). Invoke as `adlc ticket-prune`. | [`packages/fleet/docs/ticket-prune.md`](../packages/fleet/docs/ticket-prune.md) |
| `@adlc/fleet` | `adlc-ticket-sync` | Two-way sync between ADLC tickets and external trackers (GitHub Issues first). Invoke as `adlc ticket sync`. | [`packages/fleet/docs/ticket-sync.md`](../packages/fleet/docs/ticket-sync.md) |
| `@adlc/tickets` | `adlc-tickets` | Immutable, Git-native ticket stores and policy services. Creates, inspects, migrates, archives, and synchronizes tickets; invoke as `adlc ticket`. | [`packages/tickets/README.md`](../packages/tickets/README.md) |

## Command forms

```sh
adlc autopilot <loop|once|status|select|quota|triage|reset|init> [--prompt-only] [--json]
adlc backlog-groom [--threshold <n>] [--prompt-only] [--json] [--out <path>] [--no-cache]
adlc backlog-groom --apply --set <groomed.json>
adlc behavior-diff capture --config behavior.json --out before.json
adlc behavior-diff compare before.json after.json [--json]
adlc coldstart <ticket-id> [options]
adlc coldstart --all [options]
adlc consensus-fix --test-cmd "..." --files a.mjs,b.mjs [options]
adlc decision evaluate --mode shadow --provider <ai-gateway|jev|mock> --model <id> --pack <pack-id> [--revision <rev>] [--ticket <id>] [--pr <number>] [--mock-response <file>] [--prompt-only] [--json]
adlc flail-detector <log-file> [--scope <glob>...] [--max-repeat <n>] [--max-bytes <n>] [--spent-tokens <n>] [--budget <n>] [--json]
adlc fleet <run|status|unlock> [--dry-run] [--prompt-only] [--tickets T1,T2] [--json]
adlc gate-fuzzing [--suite <path>] [--n <int>] [--tier cheap|mid] [--json]
adlc gate-manifest record <gate-name> [--ticket id] [--data '{json}'] [--files a,b,c] [--dir path] [--json]
adlc gate-manifest record-session-usage --transcript <path> [--session-id <id>] [--ticket <id>] [--gate <phaseGate>] [--dir path] [--json]
adlc gate-manifest verify [--json] [--dir path] [--allow-legacy-unsigned]
adlc gate-manifest show [--ticket id] [--json] [--dir path]
adlc gate-manifest attest [--ticket id] [--dir path]
adlc gate-manifest compact [--dir path] [--keep-recent <n>] [--min-segments <n>] [--segments <a,b>] [--reason "..."] [--dry-run|--write] [--json]
adlc gate-manifest ed25519-cutover [--dir path] [--reason "..."] [--branch <name>] [--dry-run|--write] [--json]
adlc handoff <write|resume|bypass|repair|unlock|continue|supervise|doctor> [--dir .adlc] [--write] [--json]
adlc hollow-test --test-cmd "node --test test/" [--structural] [--polyglot] [options]
adlc hollow-test --audit-rails <file> [--audit-rails <file>...] [--json]
adlc init [--root <path>] [--harness <codex|cursor|copilot|claude-code|pi|opencode|gemini>] [--no-codex-agents] [--json]
adlc lesson-foundry [--verify-checks] [options]
adlc merge-forecast [options]
adlc model-ratchet [--top <n>] [--review-cmd <cmd>] [--timeout-ms <n>] [--churn-limit <n>] [--dry-run] [--allow-empty] [--json]
adlc model-router [--tickets <path>] [--floor <number>] [--root <dir>] [--json]
adlc parallax --request "text" [--repo <dir>] [--providers <a,b>]
adlc parallax --file req.md [--repo <dir>] [--providers <a,b>]
adlc preflight [--test-cmd "..."] [--gh] [--llm] [--worktrees] [--json]
adlc premortem <spec.md> [--tier cheap|mid|frontier] [--out report.md] [--json] [--prompt-only] [--record-verdict <file|-> --ticket <id>]
adlc prosecute --input p5-passes.json --ticket id [--target label] [--revision rev] [--verify-repro] [--attestation-store <path>] [--trusted-dir <dir>] [--dir .adlc] [--json]
adlc prosecute verify-repro --cmd "<argv>" [--expect-fail] [--timeout-ms <n>] [--unsafe-no-sandbox] [--json]
adlc prosecute tier-check [--ticket id] [--base main] [--dir .adlc] [--author-provider <a>] [--attestation-store <path>] [--trusted-dir <dir>] [--json]
adlc prosecute record-cross-model --ticket id --provider <p> --author-provider <a> --verdict approve [--model <m>] [--usage '<json>'] [--base main] [--dir .adlc] [--json]
adlc prosecute review-artifact [--check] --artifact <file> [--kind spec|rails] --ticket <id> [--provider <p> --verdict approve|needs-attention] [--base <ref>] [--dir .adlc] [--json]
adlc prosecute mirror-attestations --attestation-store <path> [--dir .adlc] [--trusted-dir <dir>]
adlc prosecute lenses [--dir .adlc] [--json]
adlc rails-guard [--base <ref>] [--ticket <id>] [--tickets <path>] [--rails <glob>...] [--record] [--json]
adlc rails-guard-ci [--base <ref>] [--trust-root <path>]... [--json]
adlc rails-guard-ci bootstrap [--base <ref>] [--json]
adlc build-gate <ticket-id> [--depth <n>] [--session-bytes <n>] [--transcript <path>] [--depth-threshold <n>] [--bytes-threshold <n>] [--tickets <path>] [--reason <text>] [--json]
adlc rejection-mining [--limit N] [--min N] [--out-dir PATH] [--write] [--force] [--llm] [--prompt-only] [--json]
adlc review-calibration --review-cmd "cmd with {base} placeholder" [options]
adlc run <p0|p1|p2|p3|p4|p5|p6|p7> [--ticket id for p0-p6] [--revision rev for p5-p6] [--track <track>] [--require-fresh-context] [--dir .adlc] [--json]
adlc accept --ticket id --packet .adlc/packet.json [--before .adlc/before.json] [--after .adlc/after.json] [--revision rev] [--dir .adlc] [--json]
adlc simplify [--root <dir>] [--json]
adlc skill-rot [path ...] [--write] [--json]
adlc spec-lint <spec.md> [--llm] [--json] [--prompt-only] [--record --ticket <id>]
adlc spend [--ticket id] [--dir path] [--json]
adlc ticket <list|show|create|update|edit|discard|complete|archive|archive-completed|restore|doctor|schema|store|pull|push|sync> [options]
adlc ticket-prune [--tickets path] [--base-ref ref] [--write] [--json]
adlc triage [--base <ref>] [--files a,b] [--dir .adlc] [--json]
```

## Package groups

Spec and ticket shaping:

- `parallax`
- `spec-lint`
- `premortem`
- `coldstart`
- `ticket-prune`
- `backlog-groom`

Execution supervision and rails:

- `preflight`
- `model-router`
- `merge-forecast`
- `rails-guard` and `rails-guard-ci` (`@adlc/rails-guard`)
- `build-gate`
- `handoff` (`@adlc/context-handoff`)
- `flail-detector`
- `consensus-fix`
- `fleet`
- `autopilot`
- `runner`
  - public phase assertions are `adlc run` and `adlc accept`

Review evidence and calibration:

- `behavior-diff`
- `gate-manifest`
- `spend`
- `hollow-test`
- `prosecute`
- `review-calibration`
- `model-ratchet`
- `gate-fuzzing`
- `decision`

Compounding defenses:

- `lesson-foundry`
- `rejection-mining`
- `skill-rot`

Shared foundation:

- `@adlc/core`
- `@adlc/hook-engine`
- `@adlc/cli`

External integration:

- `init` (`@adlc/init`)
- `ticket` (`@adlc/tickets`)
- `ticket-sync` (inside `@adlc/fleet`) — external-tracker sync; runs via
  `adlc ticket pull|push|sync` or the `adlc-ticket-sync` binary
- `quartermaster` (inside `@adlc/fleet`) — operator-local channel registry
  consumed internally by `@adlc/fleet`; it ships no binary

Harness plugins (native integrations under `plugins/`, not `packages/` — they
wire the gate toolkit into a specific agentic harness and delegate core rail /
ticket / hook / prosecution logic to `@adlc/core` and `@adlc/hook-engine`):

- `@adlc/codex` — Codex (see [`docs/integrations/codex.md`](./integrations/codex.md))
- `@adlc/copilot` — GitHub Copilot CLI (see [`docs/integrations/copilot.md`](./integrations/copilot.md))
- `@adlc/cursor` — Cursor (see [`docs/integrations/cursor.md`](./integrations/cursor.md))
- `@adlc/gemini` — Google Gemini / antigravity / jetski (see [`docs/integrations/gemini.md`](./integrations/gemini.md))
- `@adlc/herdr` — herdr terminal multiplexer. Published for discovery only: herdr
  installs this plugin from the GitHub subdirectory, not from npm.
- `@adlc/opencode` — OpenCode (see [`docs/integrations/opencode.md`](./integrations/opencode.md))
- `@adlc/pi` — pi (see [`docs/integrations/pi.md`](./integrations/pi.md))

The Claude Code plugin ships from `plugins/adlc-claude-code` and is installed
through the marketplace manifest at `.claude-plugin/`, not as an npm package
(see [`docs/integrations/claude-code.md`](./integrations/claude-code.md)).
