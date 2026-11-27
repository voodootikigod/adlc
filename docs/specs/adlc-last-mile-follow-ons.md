# Feature Specification: ADLC Last-Mile Follow-Ons

**Base:** `feat/adlc-last-mile` \
**Gate:** `{"test": "npm test"}` \
**Authoritative Worktree Root:** `/home/voodootikigod/Projects/voodootikigod/adlc/.worktrees/adlc-last-mile` *(at `origin/main` `fc8c95ad`, with PR #1427 and PR #1433 already merged — reviewers and builders MUST inspect files under `/home/voodootikigod/Projects/voodootikigod/adlc/.worktrees/adlc-last-mile`, NEVER the stale outer checkout `/home/voodootikigod/Projects/voodootikigod/adlc`, where `packages/hook-engine/test/scoped-lockdown-and-spend.test.mjs`, `packages/model-router/test/behavioral-density.test.mjs`, and `runRouter({ ..., root })` in `packages/model-router/lib/router.mjs` already exist on `fc8c95ad`)*

--------------------------------------------------------------------------------

## 1. Overview & Objectives

PR #1427 and PR #1433 delivered the core 8-ticket ADLC reality enhancements (`T-ENH-1A` through `T-ENH-7`) and banked their P7 lessons. Four last-mile surfaces remain to expose those library capabilities uniformly across the CLI, the 7 shipped harness plugins, and the 3 documentation layers:

1. **`adlc spend` Human Barbell Metrics & Canonical Session-Usage CLI Bridge (`@adlc/gate-manifest` + `@adlc/hook-engine`)**: `aggregateSpend(entries)` already computes `metrics: { barbellRatio, p4Share, cacheHitRate, measuredCallShare }` for `adlc spend --json`, while `renderSpendReport(aggregate)` does not yet render those §6 barbell metrics in human-readable CLI output. In addition, standalone `node_modules`-free harness hooks (`adlc-claude-code`, `adlc-codex`, `adlc-copilot`, `adlc-gemini`) and `spawnImpl`-driven hooks (`adlc-cursor`, `adlc-opencode`) need a canonical CLI subcommand (`adlc gate-manifest record-session-usage --transcript <path>`) backed by the same idempotent session-delta harvester used by `@adlc/hook-engine`.
2. **Opt-In `adlc model-router --root <dir>` CLI Flag (`@adlc/model-router`)**: `runRouter({ ..., root })` already activates assertion-weighted `behavioralRailDensity(ticket, { root })` when `root` is supplied, while `packages/model-router/bin/model-router.mjs` does not yet parse or forward `--root <dir>`. Keeping `--root <dir>` opt-in preserves exact glob-ratio `railDensity` when omitted and discounts missing or zero-assertion rail files when provided.
3. **Targeted Additive 7-Harness Plugin Hook Wiring (`plugins/adlc-*`)**: Without prematurely executing the full Wave 3 `T-P21b` 7-plugin esbuild rewrite, wire two targeted additive capabilities into the shipped harness hooks:
   - Allow verified non-filesystem UI/planning tools (`update_steps`, `todo_write`, `task_boundary`, `enter_plan_mode`, `exit_plan_mode`) when no active ticket is bound (`boundTicket === false`) and no file-mutation, command-line, or code-execution payload is present.
   - Harvest session token usage on `Stop` / `agentStop` / `session.idle` / `session_shutdown` whenever a session transcript path is exposed, delegating persistence to `adlc gate-manifest record-session-usage` on an advisory, bounded, fail-safe path that never blocks session termination.
4. **Full 3-Surface Router & Documentation Sync (`scripts/router/router-model.mjs`, `packages/*/README.md`, `docs/package-reference.md`, and `apps/docs/content/docs/toolkit/*.mdx`)**: Synchronize all 7 generated harness phase routers, workspace package READMEs, `docs/package-reference.md`, and Next.js toolkit MDX pages (strictly using `adlc <tool>` dispatcher syntax) for `adlc triage`, `adlc simplify`, `adlc prosecute verify-repro`, `adlc hollow-test --audit-rails --structural --polyglot`, `adlc lesson-foundry --verify-checks`, `adlc parallax --repo`, `adlc model-router --root`, `adlc spend` barbell metrics, `adlc gate-manifest record-session-usage`, and `ADLC_CLAUDE_CLI` / `ADLC_CODEX_CLI`.
5. **CRITICAL HEADLESS BUILDER EXECUTION RULES (`agb run` Workers — READ FIRST):**
   - **NEVER run full `npm test` inside your builder session!** Full `npm test` buffers 36 workspace suites for >6 minutes and WILL kill your builder session via `agb`'s 5-minute streaming `event progress watchdog`! The `agb` orchestrator runs the scoped workspace gate automatically in its post-builder sandbox gate AFTER you reply `TICKET-DONE`.
   - Inside your builder session, verify ONLY using fast (<5 second) single-command package tests: `node --test <explicit-test-file-path>` or `npm -w @adlc/<pkg> test` (run `npm run build:cursor-mcp` only in `T-LM-3B` and `node scripts/router/gen-routers.mjs` only in `T-LM-4A`).
   - **NEVER** call `update_steps` or `schedule` (denied by ADLC pre-tool hook), **NEVER** use `*` wildcard globs in shell commands (denied by frozen-rail glob filter), and **NEVER** chain shell commands with `&&` or `;` (denied by headless worker P4 policy — run one simple command per `run_command` call!). As soon as your ticket verification commands pass, output `TICKET-DONE` immediately.

### Resolved Trade-Offs & Design Invariants

1. **Single Session-Usage Implementation & `{ key }` Hermeticity**: `packages/gate-manifest/lib/session-usage.mjs` owns `harvestTranscriptUsage(transcriptPath, opts)` and `recordSessionUsage({ transcriptPath, sessionId, ticket, gate, dir, key })`, accepting `key` explicitly (`null` for keyless, non-empty string for HMAC signing; never reading `process.env.ADLC_MANIFEST_KEY` inside library code; throwing/refusing if `key === undefined` or `key === ''`). `packages/gate-manifest/bin/gate-manifest.mjs` resolves `getKey(process.env)` at the CLI boundary, and `packages/hook-engine/lib/{spend-harvest,stop}.mjs` delegates directly to `@adlc/gate-manifest/lib/session-usage.mjs` so zero duplicate logic or `package.json` edits are introduced.
2. **Honest Unmeasured Spend Rendering**: `renderSpendReport(aggregate)` renders `barbell metrics (ADLC.md §6):` after the `total:` summary line. When `aggregate.total.calls === 0` (all-unmeasured ledger), `barbellRatio`, `p4Share`, and `cacheHitRate` render as `n/a` and `measuredCallShare` renders as `0/<N> measured (tokens unknown)` — emitting zero `%` characters and zero `0 tokens` substrings so `packages/gate-manifest/test/spend-unmeasured.test.mjs` invariants hold unconditionally.
3. **Fail-Closed Active Rails, Relief Only for Unbound Non-FS UI Tools**: Non-FS UI tool relief (`update_steps`, `todo_write`, `task_boundary`, `enter_plan_mode`, `exit_plan_mode`) applies only when no file-path, mutating-content, command-line, or code-execution arguments are present and no active ticket is bound (`boundTicket === false`), preserving every harness's fail-closed rail and secret-state enforcement when a railed ticket is active.
4. **Advisory, Bounded Stop Usage Harvesting**: Every harness `Stop` / `agentStop` / `session.idle` / `session_shutdown` hook invokes `record-session-usage` only when a non-empty transcript path and initialized `.adlc` manifest ledger (`manifest.jsonl` or `manifest.d`) exist, using a bounded subprocess timeout (`<= 5000ms`, `shell: false`) and catching all errors so telemetry never blocks session completion or alters existing unit-test spawn sequences when `transcript_path` is absent.
5. **Byte-Identical Generated Artifacts & Dispatcher Docs**: All 7 phase routers are regenerated exclusively from `scripts/router/router-model.mjs` via `node scripts/router/gen-routers.mjs` (preserving every `scripts/test/router-drift.test.mjs` substring and sentinel invariant); Cursor hook bundles are rebuilt via `npm run build:cursor-mcp`; all `apps/docs/content/docs/toolkit/*.mdx` shell blocks dispatch via `adlc <tool>` per `apps/docs/test/toolkit-usage-dispatcher.test.mjs`.

--------------------------------------------------------------------------------

## 2. Architecture & Ticket DAG

```mermaid
graph TD
    TLM1["T-LM-1: Spend Barbell Report & Session-Usage CLI Bridge<br/>(packages/gate-manifest/**, packages/hook-engine/lib/{spend-harvest,stop}.mjs)"]
    TLM2["T-LM-2: Model-Router Opt-In --root CLI Flag<br/>(packages/model-router/**)"]
    TLM3A["T-LM-3A: Additive Hooks (Claude Code, Codex, Copilot, Gemini)<br/>(plugins/adlc-{claude-code,codex,copilot,gemini}/**)"]
    TLM3B["T-LM-3B: Additive Hooks (Cursor, OpenCode, Pi)<br/>(plugins/adlc-{cursor,opencode,pi}/**)"]
    TLM4A["T-LM-4A: 7-Harness Phase Routers & Package Reference<br/>(scripts/router/router-model.mjs, plugins/adlc-*/skills|skill|rules, docs/package-reference.md)"]
    TLM4B["T-LM-4B: Workspace Package READMEs<br/>(packages/{cli,core,prosecute,parallax,model-router,gate-manifest}/README.md)"]
    TLM4C["T-LM-4C: Next.js Docs Toolkit MDX Pages<br/>(apps/docs/content/docs/toolkit/*.mdx)"]

    TLM1 --> TLM3A
    TLM1 --> TLM3B
    TLM1 --> TLM4A
    TLM2 --> TLM4A
    TLM1 --> TLM4B
    TLM2 --> TLM4B
    TLM1 --> TLM4C
    TLM2 --> TLM4C
```

--------------------------------------------------------------------------------

## 3. Component Details & Ticket Specifications

### Ticket 1: `T-LM-1` — Spend Barbell Report & Session-Usage CLI Bridge

- **Scope**: `packages/gate-manifest/lib/spend.mjs`, `packages/gate-manifest/lib/session-usage.mjs`, `packages/gate-manifest/index.mjs`, `packages/gate-manifest/bin/gate-manifest.mjs`, `packages/gate-manifest/test/spend.test.mjs`, `packages/gate-manifest/test/session-usage.test.mjs`, `packages/hook-engine/lib/spend-harvest.mjs`, `packages/hook-engine/lib/stop.mjs`
- **Rails**: `packages/gate-manifest/test/spend-unmeasured.test.mjs`, `packages/hook-engine/test/scoped-lockdown-and-spend.test.mjs`
- **Edges**: `T-LM-1 -> T-LM-3A`, `T-LM-1 -> T-LM-3B`, `T-LM-1 -> T-LM-4A`, `T-LM-1 -> T-LM-4B`, `T-LM-1 -> T-LM-4C`
- **Tier**: `frontier`
- **Pool Hint**: `gemini`
- **Acceptance Criteria**:
  1. In `packages/gate-manifest/lib/spend.mjs`, update `renderSpendReport(aggregate)` (keeping `PHASE_BY_GATE` untouched) to append a `barbell metrics (ADLC.md §6):` section immediately after the `total:` summary line (and before `diagnostics (ADLC.md §6):`):
     - Compute `const m = aggregate.metrics ?? computeBarbellMetrics(aggregate);`.
     - Render `  barbellRatio:      ` as `${m.barbellRatio.toFixed(2)}x ((P1+P2+P5)/P4)` when `m.barbellRatio !== null`, else `n/a (no measured P4 spend)`.
     - Render `  p4Share:           ` as `${(m.p4Share * 100).toFixed(1)}%` when `m.p4Share !== null`, else `n/a`.
     - Render `  cacheHitRate:      ` as `${(m.cacheHitRate * 100).toFixed(1)}%` when `m.cacheHitRate !== null`, else `n/a`.
     - Render `  measuredCallShare: ` as `${(m.measuredCallShare * 100).toFixed(1)}% (${aggregate.total.calls}/${aggregate.total.calls + (aggregate.unmeasuredCalls ?? 0)})` when `aggregate.total.calls > 0 && m.measuredCallShare !== null`, else `0/${aggregate.unmeasuredCalls ?? 0} measured (tokens unknown)` (so an all-unmeasured ledger emits zero `%` characters and zero `0 tokens` substrings).
  2. Create `packages/gate-manifest/lib/session-usage.mjs` exporting `harvestTranscriptUsage(transcriptPath, opts)` (moved verbatim from `packages/hook-engine/lib/spend-harvest.mjs`) and hermetic `recordSessionUsage({ transcriptPath, sessionId = null, ticket = undefined, gate = 'p4', dir = ADLC_DIR, key })`:
     - Enforce `{ key }` hermeticity: require `key === null || (typeof key === 'string' && key.length > 0)` (throw if `key === undefined` or `key === ''`; never read `process.env.ADLC_MANIFEST_KEY` inside `lib/session-usage.mjs`).
     - Deduplicate by `transcriptSha256`, compute monotonic per-session token deltas (`session:${sessionId}` or `transcript:${sha256(transcriptPath)}`) across bounded scans of `manifest.jsonl` and `manifest.d/*.jsonl`, refuse unsigned appends into signed/keyed forests (`!hasSigningKey && (hasSignedEntry || isKeyedForest)`), and append via `./record.mjs` `record({ gate, ticket, dir, key, rawData })`, returning `{ recorded: boolean, reason: string, harvestedUsage, delta }`.
     - Re-export `harvestTranscriptUsage` and `recordSessionUsage` from `packages/gate-manifest/index.mjs`, re-export `harvestTranscriptUsage` from `packages/hook-engine/lib/spend-harvest.mjs`, and delegate `evaluateStop`'s session-usage persistence in `packages/hook-engine/lib/stop.mjs` to `recordSessionUsage` (preserving `evaluateStop`'s catch-all non-aborting contract).
  3. In `packages/gate-manifest/bin/gate-manifest.mjs`, add verb `record-session-usage` (and list it in `USAGE` and `expectedVerbs`) accepting `--transcript <path> [--session-id <id>] [--ticket <id>] [--gate <phaseGate>] [--dir <adlcDir>] [--json]`:
     - Validate non-empty `--transcript` via `opError` (exit `1`), resolve `key: getKey(process.env)` at the CLI boundary, check `validateRecordTicket({ ticket: flags.ticket, dir: flags.dir, allowUnknownTicket: false })` and degrade stale/unknown advisory `--ticket` pointers to `ticket: undefined` rather than aborting telemetry, invoke `recordSessionUsage`, print JSON or concise status line, and call `pass()`.
  4. Add unit and CLI subprocess tests in `packages/gate-manifest/test/spend.test.mjs` and `packages/gate-manifest/test/session-usage.test.mjs` (covering `{ key: null }`, `{ key: 'valid-secret' }`, `{ key: undefined }` / `{ key: '' }` rejection, keyed-forest refusal without key, duplicate `transcriptSha256` idempotency, multi-turn session delta calculation, and CLI subprocess execution).
  5. Verify via `node --test packages/gate-manifest/test/spend.test.mjs packages/gate-manifest/test/spend-unmeasured.test.mjs packages/gate-manifest/test/session-usage.test.mjs packages/hook-engine/test/scoped-lockdown-and-spend.test.mjs packages/hook-engine/test/posttool-stop-session.test.mjs`.

### Ticket 2: `T-LM-2` — Model-Router Opt-In `--root` CLI Flag

- **Scope**: `packages/model-router/bin/model-router.mjs`, `packages/model-router/test/cli-root-flag.test.mjs`
- **Rails**: `packages/model-router/test/behavioral-density.test.mjs`, `packages/model-router/test/floor-zero.test.mjs`
- **Edges**: `T-LM-2 -> T-LM-4A`, `T-LM-2 -> T-LM-4B`, `T-LM-2 -> T-LM-4C`
- **Tier**: `mid`
- **Pool Hint**: `claude`
- **Acceptance Criteria**:
  1. In `packages/model-router/bin/model-router.mjs`, add `root: { type: 'string' }` to `parseFlags(argv)` options and update the usage comment (`Usage: model-router [--tickets <path>] [--ticket <id>] [--floor <number>] [--root <dir>] [--json]`).
  2. Validate `if (values.root !== undefined && values.root.trim() === '') opError('--root requires a non-empty directory path');` and forward `...(values.root !== undefined ? { root: values.root } : {})` to `runRouter(...)`.
  3. Create `packages/model-router/test/cli-root-flag.test.mjs` driving the real `packages/model-router/bin/model-router.mjs` subprocess across four cases: (a) `--root <dir>` discounts a zero-assertion rail file below floor and exits `2` with a P3 finding, (b) `--root <dir>` passes (exit `0`) when the rail file contains real assertions, (c) omitting `--root` preserves glob-ratio `railDensity` (exit `0` on the same zero-assertion rail fixture), and (d) `--root ""` exits `1` via `opError`.
  4. Verify via `node --test packages/model-router/test/cli-root-flag.test.mjs packages/model-router/test/behavioral-density.test.mjs packages/model-router/test/floor-zero.test.mjs packages/model-router/test/model-router.test.mjs`.

### Ticket 3: `T-LM-3A` — Additive Hooks for Claude Code, Codex, Copilot & Gemini

- **Scope**: `plugins/adlc-claude-code/hooks/adlc-hook.mjs`, `plugins/adlc-claude-code/hooks/test/stop-usage-harvest.test.mjs`, `plugins/adlc-codex/hooks/adlc-lifecycle.mjs`, `plugins/adlc-codex/hooks/test/stop-usage-harvest.test.mjs`, `plugins/adlc-copilot/hooks/adlc-rails-guard.mjs`, `plugins/adlc-copilot/hooks/adlc-lifecycle.mjs`, `plugins/adlc-copilot/hooks/test/unbound-ui-and-stop-usage.test.mjs`, `plugins/adlc-gemini/rails-checker.mjs`, `plugins/adlc-gemini/hooks/adlc-rails-guard.mjs`, `plugins/adlc-gemini/test/unbound-ui-and-stop-usage.test.mjs`
- **Rails**: `plugins/adlc-gemini/test/tool-classification.test.mjs`, `plugins/adlc-gemini/test/packaging.test.mjs`, `scripts/test/handoff-wiring-drift.test.mjs`
- **Edges**: `T-LM-1 -> T-LM-3A`
- **Tier**: `frontier`
- **Pool Hint**: `gemini`
- **Acceptance Criteria**:
  1. **Unbound Non-FS UI Tool Relief (`adlc-gemini` & `adlc-copilot`)**:
     - In `plugins/adlc-gemini/rails-checker.mjs`, export `NON_FS_UI_TOOL_NAMES = new Set(['updatesteps', 'todowrite', 'taskboundary', 'enterplanmode', 'exitplanmode'])` and `isNonFsUiTool(name, args = null)` returning `true` iff `NON_FS_UI_TOOL_NAMES.has(normalizeToolName(name))` and `!hasMutatingPayloadDeep(args) && !hasCommandLineArgs(args) && !hasCodeExecutionArgs(args)` (leaving `classifyTool(name, args)` return values unchanged for existing pinned tests in `tool-classification.test.mjs`). In `plugins/adlc-gemini/hooks/adlc-rails-guard.mjs`, when `!paths.length && isNonFsUiTool(tool, args)` and the resolved workspace root has no bound active ticket and no conflict (`!active.id && !active.conflict`), allow the call in `decide()` and do not count it as a mutating tool call in `runFromStdin` (when `!active.id && !active.conflict`) or in `onStop`'s transcript replay loop (`!filePaths.length && isNonFsUiTool(name, args) && !initialActiveId && !active.id && !active.conflict`), keeping `mutatingCallSeq` and `trackedDepth` in exact lockstep. When a ticket IS bound (`active.id` or `initialActiveId`) or `active.conflict` is true, preserve existing fail-closed behavior.
     - In `plugins/adlc-copilot/hooks/adlc-rails-guard.mjs`, keep `NON_MUTATING_TOOL_NAMES` (`['adlc_gate', 'adlc_prosecute', 'todo_write', 'fetch']`) untouched so bound railed tickets continue denying `update_steps`, `task_boundary`, `enter_plan_mode`, and `exit_plan_mode`. Define `const NON_FS_UI_TOOL_NAMES = new Set(['update_steps', 'todo_write', 'task_boundary', 'enter_plan_mode', 'exit_plan_mode']);` and inside the `!primaryState.active && nestedStates.size === 0` block, exit `0` cleanly (even under `ADLC_P4_ENFORCEMENT=1`) only when `!shellTool && structuredTargets.length === 0 && !hasShellWorkdirConflict(payload, toolCwd) && NON_FS_UI_TOOL_NAMES.has(String(toolName(payload)).trim().toLowerCase()) && primaryState.reason === 'no-ticket' && [...allNestedStates.values()].every((st) => st.reason === 'no-ticket')`.
  2. **Advisory Stop Transcript Usage Harvesting (`adlc-claude-code`, `adlc-codex`, `adlc-copilot`, `adlc-gemini`)**:
     - Across all four harnesses, invoke `record-session-usage` ONLY when `existsSync(join(root, '.adlc', 'manifest.jsonl')) || existsSync(join(root, '.adlc', 'manifest.d'))` already holds and the transcript path is a non-empty string (never minting an unsigned root `manifest.jsonl` on greenfield repos where `adlc gate-manifest enable` would then refuse with exit `2`).
     - `plugins/adlc-claude-code/hooks/adlc-hook.mjs`: pass `input` to `manifest(input)` in `main()` (keeping the top-of-file mode header comment intact for `handoff-wiring-drift.test.mjs`). Inside `manifest(input = {})`, after the existing `if (!existsSync(join('.adlc', 'manifest.jsonl')) && !existsSync(join('.adlc', 'manifest.d'))) return;` guard, when `tp = input?.transcript_path ?? input?.transcriptPath` is a non-empty string, resolve `const ticketId = resolveActiveTicketIdAdvisory();` and best-effort invoke `runAdlc(['gate-manifest', 'record-session-usage', '--transcript', tp, ...(lastKnownSessionId ? ['--session-id', lastKnownSessionId] : []), ...(ticketId ? ['--ticket', ticketId] : [])], { keyed: true })` before running `gate-manifest verify`.
     - `plugins/adlc-codex/hooks/adlc-lifecycle.mjs` & `plugins/adlc-copilot/hooks/adlc-lifecycle.mjs`: pass `payload` to `verifyOutput(root, payload)` and, when `(existsSync(join(root, '.adlc', 'manifest.jsonl')) || existsSync(join(root, '.adlc', 'manifest.d')))` holds and `tp = payload?.transcript_path ?? payload?.transcriptPath` is a non-empty string, resolve `const ticketId = resolveActiveTicketIdAdvisory(root, process.env);` and best-effort spawn `command` (`['gate-manifest', 'record-session-usage', '--transcript', tp, ...(ticketId ? ['--ticket', ticketId] : [])]`, `timeout: SPAWN_TIMEOUT_MS`, `shell: false`) before `gate-manifest verify`.
     - `plugins/adlc-gemini/hooks/adlc-rails-guard.mjs`: add a `try/catch`-wrapped helper invoked on the verified `{ decision: 'stop' }` paths of `onStop(payload, { env = process.env } = {})` (including `!enforcing`, unbound `!active.id` at line ~2018, and bound `active.id` at line ~2271) that, when `transcriptPath` is non-empty and `(existsSync(join(root, '.adlc', 'manifest.jsonl')) || existsSync(join(root, '.adlc', 'manifest.d')))` holds, best-effort spawns `env.ADLC_CLI_COMMAND` or a `PATH`-resolved `adlc` outside `node_modules` (`['gate-manifest', 'record-session-usage', '--transcript', transcriptPath, '--session-id', sessionID, ...(active?.id ? ['--ticket', active.id] : [])]`, `timeout: 3000`, `shell: false`) without ever altering `{ decision: 'stop' }`.
  3. Add focused integration tests in `plugins/adlc-claude-code/hooks/test/stop-usage-harvest.test.mjs`, `plugins/adlc-codex/hooks/test/stop-usage-harvest.test.mjs`, `plugins/adlc-copilot/hooks/test/unbound-ui-and-stop-usage.test.mjs`, and `plugins/adlc-gemini/test/unbound-ui-and-stop-usage.test.mjs`.
  4. Verify via `node --test plugins/adlc-claude-code/hooks/test/stop-usage-harvest.test.mjs plugins/adlc-codex/hooks/test/stop-usage-harvest.test.mjs plugins/adlc-copilot/hooks/test/unbound-ui-and-stop-usage.test.mjs plugins/adlc-gemini/test/unbound-ui-and-stop-usage.test.mjs plugins/adlc-gemini/test/tool-classification.test.mjs plugins/adlc-gemini/test/packaging.test.mjs scripts/test/handoff-wiring-drift.test.mjs`.

### Ticket 4: `T-LM-3B` — Additive Hooks for Cursor, OpenCode & Pi

- **Scope**: `plugins/adlc-cursor/rails-checker.mjs`, `plugins/adlc-cursor/hooks/adlc-rails-guard.mjs`, `plugins/adlc-cursor/hooks/adlc-stop.mjs`, `plugins/adlc-cursor/hooks/*.bundle.mjs`, `plugins/adlc-cursor/test/unbound-ui-and-stop-usage.test.mjs`, `plugins/adlc-opencode/rails-checker.mjs`, `plugins/adlc-opencode/index.mjs`, `plugins/adlc-opencode/lib/session-hooks.mjs`, `plugins/adlc-opencode/test/unbound-ui-and-stop-usage.test.mjs`, `plugins/adlc-pi/lib/rails-checker.mjs`, `plugins/adlc-pi/lib/shutdown.mjs`, `plugins/adlc-pi/test/unbound-ui-and-stop-usage.test.mjs`
- **Rails**: `plugins/adlc-cursor/test/packaging.test.mjs`, `plugins/adlc-pi/test/classifier-single-source.test.mjs`
- **Edges**: `T-LM-1 -> T-LM-3B`
- **Tier**: `frontier`
- **Pool Hint**: `claude`
- **Acceptance Criteria**:
  1. **Unbound Non-FS UI Tool Relief (`adlc-cursor`, `adlc-opencode`, `adlc-pi`)**:
     - `plugins/adlc-cursor/rails-checker.mjs` & `plugins/adlc-cursor/hooks/adlc-rails-guard.mjs`: export `NON_FS_UI_TOOL_NAMES = new Set(['updatesteps', 'todowrite', 'taskboundary', 'enterplanmode', 'exitplanmode'])` from `rails-checker.mjs`. In `adlc-rails-guard.mjs` `decide()` when `!filePaths.length`, already-inactive roots return `{ permission: 'allow' }`, and ensure `NON_FS_UI_TOOL_NAMES` with no file paths allows cleanly when no root is in `'deny'` or `'active'` state while still denying when an active railed ticket is bound (except `'todowrite'` / `'creatediagram'` which remain in `NON_MUTATING_STRUCTURED_TOOL_NAMES` per `#816`).
     - `plugins/adlc-opencode/rails-checker.mjs`: add `'todo_write'`, `'update_steps'`, `'task_boundary'`, `'enter_plan_mode'`, `'exit_plan_mode'` to `NON_FS_UI_TOOLS` allowed when `resolveRailsInForce` is inactive (`!active`) and carrying no spoofed file-path arguments (while keeping bound-ticket fail-closed checks for unrecognized mutators).
     - `plugins/adlc-pi/lib/rails-checker.mjs`: export `NON_FS_UI_TOOLS = new Set(['update_steps', 'todo_write', 'task_boundary', 'enter_plan_mode', 'exit_plan_mode'])` and in `checkCustomTool`, after checking `hasConflictingToolWorkdirs(input, baseCwd)` and before heuristic `extractToolPaths` runs, if `NON_FS_UI_TOOLS.has(name)` and `input` carries no explicit `PATH_KEY` (`path|file|file_path|filepath|target` at any nested object/array level) and `explicitWorkdirs.length === 0`, return `{ decision: 'allow', reason: 'unbound non-fs ui tool' }` when `!ticket` (`boundTicket === false`), and return `{ decision: 'deny', reason: 'custom tool "' + toolName + '" has no extractable file targets — failing closed while a railed ticket is active', unvetted: true }` when `ticket && Array.isArray(ticket.rails) && ticket.rails.length > 0` (preventing step prose mentioning an existing non-rail `.mjs`/`.md` filename from bypassing fail-closed active-ticket checks).
  2. **Advisory Stop / Idle / Shutdown Transcript Usage Harvesting (`adlc-cursor`, `adlc-opencode`, `adlc-pi`)**:
     - `plugins/adlc-cursor/hooks/adlc-stop.mjs`: accept optional `payload` in `stopAudit(root, { spawnImpl = spawnSync, env = process.env, base, payload = null } = {})` (and pass `payload` from `main()`). When `hasManifest` (`existsSync(join(root, '.adlc', 'manifest.jsonl')) || existsSync(join(root, '.adlc', 'manifest.d'))`) is true and `tp = payload?.transcript_path ?? payload?.transcriptPath` is a non-empty string, invoke `run(spawnImpl, 'adlc', ['gate-manifest', 'record-session-usage', '--transcript', tp, ...(ticketId ? ['--ticket', ticketId] : [])], root)` best-effort before `verify` (emitting zero extra `spawnImpl` calls when `payload` has no transcript path!). Run `npm run build:cursor-mcp` to regenerate `plugins/adlc-cursor/hooks/*.bundle.mjs` lockstep.
     - `plugins/adlc-opencode/lib/session-hooks.mjs` & `plugins/adlc-opencode/index.mjs`: accept optional `transcriptPath = null`, `sessionId = null`, `ticketId = null` in `auditGateManifest(root, opts)` (forwarding `{ env, transcriptPath: ev?.data?.transcriptPath ?? ev?.data?.transcript_path ?? ev?.properties?.transcriptPath ?? ev?.properties?.transcript_path ?? ev?.transcriptPath ?? ev?.transcript_path ?? null, sessionId: sessionID ?? null, ticketId: activeTicketIdOrNull() }` from `onEvent(ev)`'s `session.idle` branch in `index.mjs`) and, after `auditGateManifest`'s existing `manifest.jsonl || manifest.d` guard, when `transcriptPath` is a non-empty string, run `adlc gate-manifest record-session-usage --transcript <transcriptPath> ...` via `run(spawnImpl, ...)` before `verify` (emitting zero extra `spawnImpl` calls when `transcriptPath` is null/omitted).
     - `plugins/adlc-pi/lib/shutdown.mjs`: in `makeShutdownListener`, accept optional `spawnImpl = spawnSync` and when `tp = _event?.transcriptPath ?? _event?.transcript_path ?? ctx?.sessionManager?.getSessionFile?.()` is a non-empty string and `.adlc/manifest.jsonl` or `.adlc/manifest.d` exists under `cwd`, best-effort spawn `adlc gate-manifest record-session-usage --transcript <tp> ...` (`timeout: 5000`, `shell: false`, key passed via env if `key` was injected) inside `try/catch` before checking `if (!ticketId) return undefined;`, never throwing into `pi`'s shutdown path.
  3. Add tests in `plugins/adlc-cursor/test/unbound-ui-and-stop-usage.test.mjs`, `plugins/adlc-opencode/test/unbound-ui-and-stop-usage.test.mjs`, and `plugins/adlc-pi/test/unbound-ui-and-stop-usage.test.mjs`.
  4. Verify via `npm run build:cursor-mcp` followed by `node --test plugins/adlc-cursor/test/unbound-ui-and-stop-usage.test.mjs plugins/adlc-cursor/test/packaging.test.mjs plugins/adlc-opencode/test/unbound-ui-and-stop-usage.test.mjs plugins/adlc-pi/test/unbound-ui-and-stop-usage.test.mjs plugins/adlc-pi/test/classifier-single-source.test.mjs`.

### Ticket 5: `T-LM-4A` — Sync 7-Harness Phase Routers & Package Reference

- **Scope**: `scripts/router/router-model.mjs`, `plugins/adlc-claude-code/skills/adlc/SKILL.md`, `plugins/adlc-gemini/skills/adlc/SKILL.md`, `plugins/adlc-codex/skills/adlc/SKILL.md`, `plugins/adlc-pi/skills/adlc/SKILL.md`, `plugins/adlc-opencode/skill/adlc.md`, `plugins/adlc-cursor/rules/adlc.mdc`, `plugins/adlc-copilot/skills/adlc/SKILL.md`, `docs/package-reference.md`
- **Rails**: `scripts/test/router-drift.test.mjs`, `scripts/test/package-reference-coverage.test.mjs`, `plugins/adlc-claude-code/lib/test/plugin-footprint.test.mjs`
- **Edges**: `T-LM-1 -> T-LM-4A`, `T-LM-2 -> T-LM-4A`
- **Tier**: `mid`
- **Pool Hint**: `gemini`
- **Acceptance Criteria**:
  1. Edit `scripts/router/router-model.mjs` (never hand-editing the 7 generated router targets) to surface `adlc triage` (P0 proportionality track classification), `adlc parallax --repo` (repo-grounded P1 context), `adlc model-router --root` (behavioral rail density at P2), `adlc hollow-test --audit-rails --structural --polyglot` and `adlc prosecute verify-repro` (P5), `adlc spend` barbell metrics (P6 / evidence), and `adlc simplify` + `adlc lesson-foundry --verify-checks` (P7) inside `shared['prose:phases']`, `table:rows-rest`, and/or after `adversarial-review` in `shared['prose:where-am-i']`, while keeping EVERY pinned contiguous positive substring (`adlc spec-lint · premortem · parallax · adversarial-review`, `adlc rails-guard · adversarial-review`, `adlc hollow-test · behavior-diff · review-calibration · adversarial-review`, `Rail-set adequacy review`, `adversarial-review --providers`, `exit 0 = SHIP`, `## Rails in Gemini (Antigravity/JetSki)`, `ADLC_RAILS_BYPASS=1\` overrides only the CLI`, `ADLC_GEMINI_SENTINEL_PHASE_ROUTER_V1`), frontmatter, and negative regex (`!/adversarial-review +<?spec/`, `!/adversarial-review --loop\b/`) in `scripts/test/router-drift.test.mjs` completely intact.
  2. Run `node scripts/router/gen-routers.mjs` to regenerate all 7 harness routers byte-identically (`claude-code`, `gemini`, `codex`, `pi`, `opencode`, `cursor`, `copilot`) and verify `node scripts/router/gen-routers.mjs --check` exits `0`.
  3. Update `docs/package-reference.md` (`@adlc/gate-manifest`, `@adlc/prosecute`, `@adlc/runner` rows and `## Command forms`) to document `adlc triage`, `adlc simplify`, `adlc gate-manifest record-session-usage`, `adlc hollow-test` (`--audit-rails`, `--structural`, `--polyglot`), `adlc lesson-foundry` (`--verify-checks`), `adlc model-router` (`--root <dir>`), `adlc parallax` (`--repo <dir>`), and `adlc prosecute verify-repro`.
  4. Verify via `node --test scripts/test/router-drift.test.mjs scripts/test/package-reference-coverage.test.mjs plugins/adlc-claude-code/lib/test/plugin-footprint.test.mjs`.

### Ticket 6: `T-LM-4B` — Sync Workspace Package READMEs

- **Scope**: `packages/cli/README.md`, `packages/core/README.md`, `packages/prosecute/README.md`, `packages/parallax/README.md`, `packages/model-router/README.md`, `packages/gate-manifest/README.md`
- **Rails**: `scripts/test/package-reference-coverage.test.mjs`, `packages/gate-manifest/test/spend-unmeasured.test.mjs`
- **Edges**: `T-LM-1 -> T-LM-4B`, `T-LM-2 -> T-LM-4B`
- **Tier**: `mid`
- **Pool Hint**: `claude`
- **Acceptance Criteria**:
  1. Update `packages/cli/README.md` to document `adlc triage` and `adlc simplify` dispatcher subcommands.
  2. Update `packages/core/README.md` and `packages/prosecute/README.md` to document `ADLC_CLAUDE_CLI` / `ADLC_CODEX_CLI` zero-API-key subscription CLI providers and `adlc prosecute verify-repro`.
  3. Update `packages/parallax/README.md` to document `--repo <dir>` repository-grounded file context, and `packages/model-router/README.md` to document opt-in `--root <dir>` and assertion-weighted `behavioralRailDensity`.
  4. Update `packages/gate-manifest/README.md` to document `metrics: { barbellRatio, p4Share, cacheHitRate, measuredCallShare }`, the `barbell metrics (ADLC.md §6):` human report block, and `adlc gate-manifest record-session-usage --transcript <path>`, preserving every existing heading and phrase asserted by `packages/gate-manifest/test/spend.test.mjs`.
  5. Verify via `node --test packages/gate-manifest/test/spend.test.mjs packages/gate-manifest/test/spend-unmeasured.test.mjs scripts/test/package-reference-coverage.test.mjs`.

### Ticket 7: `T-LM-4C` — Sync Next.js Docs Toolkit MDX Pages

- **Scope**: `apps/docs/content/docs/toolkit/cli.mdx`, `apps/docs/content/docs/toolkit/runner.mdx`, `apps/docs/content/docs/toolkit/core.mdx`, `apps/docs/content/docs/toolkit/prosecute.mdx`, `apps/docs/content/docs/toolkit/parallax.mdx`, `apps/docs/content/docs/toolkit/hollow-test.mdx`, `apps/docs/content/docs/toolkit/lesson-foundry.mdx`, `apps/docs/content/docs/toolkit/model-router.mdx`, `apps/docs/content/docs/toolkit/gate-manifest.mdx`
- **Rails**: `apps/docs/test/toolkit-packages.test.mjs`, `apps/docs/test/toolkit-usage-dispatcher.test.mjs`, `apps/docs/test/check-links.test.mjs`
- **Edges**: `T-LM-1 -> T-LM-4C`, `T-LM-2 -> T-LM-4C`
- **Tier**: `mid`
- **Pool Hint**: `gemini`
- **Acceptance Criteria**:
  1. Update the 9 toolkit MDX pages (`cli.mdx`, `runner.mdx`, `core.mdx`, `prosecute.mdx`, `parallax.mdx`, `hollow-test.mdx`, `lesson-foundry.mdx`, `model-router.mdx`, `gate-manifest.mdx`) to document `adlc triage`, `adlc simplify`, `ADLC_CLAUDE_CLI` / `ADLC_CODEX_CLI`, `adlc prosecute verify-repro`, `adlc parallax --repo`, `adlc hollow-test --audit-rails --structural --polyglot`, `adlc lesson-foundry --verify-checks`, `adlc model-router --root`, `adlc spend` barbell metrics, and `adlc gate-manifest record-session-usage`.
  2. Strictly prefix every CLI invocation inside ```` ```sh ```` blocks with `adlc <tool>` (never bare tool binaries like `hollow-test ...` or `model-router ...`) so `apps/docs/test/toolkit-usage-dispatcher.test.mjs` passes with zero violations, and keep all internal links valid for `apps/docs/test/check-links.test.mjs`.
  3. Verify via `node --test apps/docs/test/toolkit-packages.test.mjs apps/docs/test/toolkit-usage-dispatcher.test.mjs apps/docs/test/check-links.test.mjs`.

--------------------------------------------------------------------------------

## 4. Acceptance Criteria

- `renderSpendReport(aggregate)` in `packages/gate-manifest/lib/spend.mjs` renders `barbellRatio`, `p4Share`, `cacheHitRate`, and `measuredCallShare` without emitting `%` or `0 tokens` on 0-measured-call ledgers, verified by `node --test packages/gate-manifest/test/spend.test.mjs packages/gate-manifest/test/spend-unmeasured.test.mjs`.
- `packages/gate-manifest/lib/session-usage.mjs` and `packages/gate-manifest/bin/gate-manifest.mjs` provide hermetic `recordSessionUsage` and `adlc gate-manifest record-session-usage --transcript <path>`, consumed by `@adlc/hook-engine`, verified by `node --test packages/gate-manifest/test/session-usage.test.mjs packages/hook-engine/test/scoped-lockdown-and-spend.test.mjs`.
- `packages/model-router/bin/model-router.mjs` exposes opt-in `--root <dir>` and rejects empty `--root ""` via `opError` (exit `1`), verified by `node --test packages/model-router/test/cli-root-flag.test.mjs packages/model-router/test/behavioral-density.test.mjs`.
- All applicable shipped harness plugins (`adlc-gemini`, `adlc-copilot`, `adlc-cursor`, `adlc-opencode`, `adlc-pi`) allow `update_steps`, `todo_write`, `task_boundary`, `enter_plan_mode`, and `exit_plan_mode` when no ticket is bound and no file-target/command payload is present, and all 7 harnesses best-effort harvest session transcript usage on `Stop` / `agentStop` / `session.idle` / `session_shutdown` when a transcript path and `.adlc` manifest ledger exist, verified by `node --test plugins/adlc-claude-code/hooks/test/stop-usage-harvest.test.mjs plugins/adlc-codex/hooks/test/stop-usage-harvest.test.mjs plugins/adlc-copilot/hooks/test/unbound-ui-and-stop-usage.test.mjs plugins/adlc-gemini/test/unbound-ui-and-stop-usage.test.mjs plugins/adlc-cursor/test/unbound-ui-and-stop-usage.test.mjs plugins/adlc-opencode/test/unbound-ui-and-stop-usage.test.mjs plugins/adlc-pi/test/unbound-ui-and-stop-usage.test.mjs`.
- All 7 harness routers (`scripts/router/router-model.mjs`), `docs/package-reference.md`, `packages/{cli,core,prosecute,parallax,model-router,gate-manifest}/README.md`, and `apps/docs/content/docs/toolkit/{cli,runner,core,prosecute,parallax,hollow-test,lesson-foundry,model-router,gate-manifest}.mdx` are synchronized and pass `node scripts/router/gen-routers.mjs --check` and `node --test scripts/test/router-drift.test.mjs scripts/test/package-reference-coverage.test.mjs apps/docs/test/toolkit-packages.test.mjs apps/docs/test/toolkit-usage-dispatcher.test.mjs apps/docs/test/check-links.test.mjs`.
