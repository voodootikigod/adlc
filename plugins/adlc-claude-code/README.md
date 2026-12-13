# ADLC for Claude Code

Native [ADLC](../../ADLC.md) plugin for Claude Code (`plugins/adlc-claude-code`,
plugin manifest `.claude-plugin/plugin.json` — installed through the root
`.claude-plugin/marketplace.json`, not as an npm package).

Requires **Node.js 18+** and `@adlc/cli` installed globally at a matching
`major.minor` version (see
[version requirements](../../docs/toolkit.md#version-requirements)). Every
LLM-backed gate supports `--prompt-only`, so no external provider API keys are
required inside Claude Code.

## Install

### One-command installer (recommended)

```sh
curl -fsSL https://www.agenticlifecycle.ai/install.sh | sh
```

Installs `@adlc/cli` and detects Claude Code (delegating to pinned `plugins` for
the marketplace install — see [ADR-0018](../../docs/adr/0018-first-party-curl-installer.md)),
then run `/adlc:adlc-init` inside your repository.

### Universal `plugins` installer

```sh
npx plugins add voodootikigod/adlc
npm install -g @adlc/cli
/adlc:adlc-init
```

### Native Claude Code marketplace

```sh
npm install -g @adlc/cli
/plugin marketplace add voodootikigod/adlc
/plugin install adlc@adlc
/adlc:adlc-init
```

## What it wires

| Surface | Count / Entry | Purpose |
| --- | --- | --- |
| **Commands** (`commands/`) | 8 namespaced commands | `/adlc:adlc-init` (bootstrap `.adlc/`), `/adlc:adlc-ticket` (P0 ticket + `coldstart`), `/adlc:adlc-spec` (P1 `spec-lint` / `premortem` / `parallax`), `/adlc:adlc-approve-spec` (P1 Gate 1 `spec-approval`), `/adlc:adlc-prosecute` (P5 5-lens + verifier fresh-context loop), `/adlc:adlc-distill` (P7 `lesson-foundry` / `rejection-mining`), `/adlc:adlc-maintain` (C10/C12 `skill-rot`, `model-ratchet`, `ticket-prune`, `review-calibration`, `gate-fuzzing`), `/adlc:adlc-autopilot` (inspect/drive `@adlc/autopilot` local quota-gated loop) |
| **Discovery skill** (`skills/adlc/`) | `SKILL.md` + `references/trust-root.md` | Generated phase-routing flowchart (`scripts/router/gen-routers.mjs`) and on-demand trust-root quorum reference |
| **Agents** (`agents/`) | 7 agents | `prosecutor` (`Read, Grep, Glob, Bash` — mechanical `hollow-test`, `behavior-diff`, `review-calibration`) plus 6 read-only P5 subagents (`Read, Grep, Glob`): `prosecutor-contract`, `prosecutor-correctness`, `prosecutor-diff`, `prosecutor-security`, `prosecutor-tests`, `prosecutor-verifier` |
| **MCP server** (`.mcp.json`) | `adlc mcp-server` (`mcp/server.mjs`) | Model-callable `adlc_gate` and `adlc_prosecute` tools |
| **Hooks** (`hooks/hooks.json`) | 8 event types via `"${CLAUDE_PLUGIN_ROOT}"/hooks/adlc-hook-run.mjs` | **Enforcing `PreToolUse`:** `rails` and `buildgate` on both `Edit\|Write\|MultiEdit\|NotebookEdit` **and** `Bash`. **Advisory:** `SessionStart` (`preflight`, `context`), `PreCompact`/`PostCompact`/`SubagentStart`/`SubagentStop` (`context`), `PostToolUse` (`flail` on edits and `Bash`), `Stop` (`manifest` chain audit and `review` ADR-0007 risk-tier notice; set `ADLC_ADVERSARIAL_REVIEW_ENFORCEMENT=1` to block on `Stop`) |

> **Context-rot handoff gate status (not wired since 1.11.1, #966):**
> `hooks/hooks.json` intentionally wires no `handoff` entry, so the context-rot
> handoff deny gate is inactive by default. Its implementation remains tested in
> `hooks/handoff-gate.mjs` and `hooks/test/`.

## Enforcement posture

- **Default-enforcing when rails exist:** Unlike Gemini, Claude Code does not
  require `ADLC_P4_ENFORCEMENT=1` — `rails` enforces automatically whenever
  `.adlc/` holds an active ticket or declared rails, and `buildgate` enforces on
  high-risk active tickets past session context-fitness thresholds.
- **In-session `Bash` gating:** Both `rails` and `buildgate` hook `PreToolUse`
  `Bash`. Shell commands are classified via `@adlc/core` `classifyShellCommand`
  and `@adlc/hook-engine`, failing closed on opaque, expanding, cwd-changing, or
  rail/trust-root-targeting commands and running `buildgate` on non-readonly
  shell commands.
- **Crash/timeout handling:** `hooks/adlc-hook-run.mjs` and `hooks/adlc-hook.mjs`
  exit `2` (fail-closed) on timeout, signal kill, entry-point resolution failure,
  or uncaught exceptions in enforcing modes (`rails`, `buildgate`, `handoff`). A
  missing `adlc-hook.mjs` or spawn failure still exits `1` (fail-open, #567).
- **Unbypassable CI backstop:** Wire
  [`docs/ci/rails-guard.yml`](../../docs/ci/rails-guard.yml) (`adlc rails-guard-ci`)
  as a required check in branch protection; commit-time diff verification
  remains authoritative regardless of in-session hook state.

## Local verification & development

Run from the repository root:

```sh
node scripts/claude-code-plugin-smoke.mjs .
node --test plugins/adlc-claude-code/hooks/test/*.test.mjs plugins/adlc-claude-code/lib/test/*.test.mjs
node scripts/build-hooks.mjs --check
```

## Docs

- [Claude Code integration guide](../../docs/integrations/claude-code.md)
- [ADR 0003 — ADLC as a Claude Code plugin](../../docs/adr/0003-adlc-claude-code-plugin.md)
- [Harness capability matrix](../../docs/integrations/harness-capability-matrix.md)
