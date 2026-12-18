// router-model.mjs — canonical single source for the seven ADLC phase routers (T13/T14).
//
// GENERATED SHAPE, HUMAN-OWNED CONTENT. This ES module is the ONE place the router
// content lives; scripts/router/gen-routers.mjs imports it directly and renders each
// harness file. No YAML/JSON parser and no dependency (see docs/specs/router-consolidation.md):
// content strings are plain JS string literals, so gate text containing `:`, backticks
// or `|` cannot be truncated by a block-scalar parser.
//
// TWO ROUTER CLASSES (see spec):
//   full-map  — enumerate the P0-P7 -> gate map: claude-code, antigravity (format 'prose');
//               opencode, cursor (format 'table'). include the phase map + adversarial note.
//   minimal   — short delegating routers with NO per-phase map: codex, pi (format 'minimal').
//               include the adversarial note only.
//
// Each harness renders an ordered `layout` of section ids; ids resolve to a `shared`
// block (drift-prone content defined once) or a harness-local block. `{{P3_NOTE}}` in the
// shared phase detail is substituted per-harness from `slots` (claude-code joins with
// " and "; antigravity injects its advisory-hook note). Editing a shared block updates
// every harness that includes it — that is the anti-drift guarantee.
//
// To regenerate the seven files after an edit:  node scripts/router/gen-routers.mjs
// The committed files are byte-identically drift-gated against this module in CI.

export const routerModel = {
  shared: {
    "prose:intro": "\n# ADLC — phase routing\n\nThe Agentic Development Lifecycle treats agentic development as phases with\nexplicit, machine-checkable **gates**. Each gate is a CLI invoked through the\numbrella dispatcher: `adlc <tool> [args]`. Every tool exits `0` = gate passes,\n`1` = operational error, `2` = gate fails. Identify the phase, run the gate.\n\n{{MODEL_PROMPT_NOTE}}\n\nPrerequisite: the toolkit must be installed (`adlc --version` works). If not,\nthe user runs `npm i -g @adlc/cli`. Run `{{CMD_INIT}}` once per repo to create the\n`.adlc/` workspace.\n\n",
    "prose:where-am-i": "## Where am I? → which gate\n\n```\nVague request, no ticket yet? ───────────────→ P0  {{CMD_TICKET}} (interrogate, then write)\nHave a spec / acceptance criteria? ──────────→ P1  {{P1_ROUTE}}\nHave tickets, planning fan-out? ─────────────→ P2  adlc coldstart · model-router · merge-forecast\nAbout to build, want to freeze tests? ───────→ P3  adlc rails-guard · adversarial-review\nMid-build, agent looping or drifting? ───────→ P4  adlc flail-detector\nHard failing test, need a repair? ───────────→ P4  adlc consensus-fix\nChange done, pre-merge prosecution? ─────────→ P5  adlc hollow-test · behavior-diff · review-calibration · adversarial-review\nRecording / showing gate evidence? ──────────→ —   adlc gate-manifest\nRepeated review findings to bank? ───────────→ P7  {{CMD_DISTILL}} (lesson-foundry · rejection-mining)\nMine the repo for reusable skills? ──────────→ P7  skill-mining (npx skills add voodootikigod/skill-mining)\nIdle-time / post-drift maintenance? ─────────→ —   {{CMD_MAINTAIN}} (skill-rot · model-ratchet · gate-fuzzing)\n```\n\n",
    "prose:adversarial-loop": "**The adversarial-review loop.** A cross-model, fresh-context ship/no-ship review that\nloops review→fix→re-review until clean (`exit 0 = SHIP`). It only reviews a git diff/branch\ntoday (positional args are focus text, not a file path) — it is recommended practice at\n**P1** (design review of the ticket/spec) and **P3** (attack the declared rail *set* for\nadequacy — is every invariant covered and unbypassable) via `--prompt-only` or diff review,\npending the deferred `--input` mode, and at **P5** (built code; ≥2 distinct providers on the\nrisk gate) it runs directly. Flags: `--verify` (refute stale findings), `--loop` (autonomous\nfix loop over working-tree code changes only, needs a write sandbox), `--providers`\n(multi-provider quorum). Installed separately — invoke via `npx adversarial-review` if not\non PATH. See ADR-0008 (adversarial-review coverage map) in the ADLC repo.\n\n",
    "prose:phases": "## The phases\n\n### P0 — Triage → `{{CMD_TICKET}}`\nClassify proportionality first with `adlc triage` (trivial / bounded / substantial /\narchitectural track), then turn the request into a self-contained ticket through the unified ticket service. New repositories\nuse one canonical shard per ticket under `.adlc/tickets/`; legacy\n`.adlc/tickets.json` remains supported until an approved migration. Everything\ndownstream reads the logical store. The mechanism is **human interrogation\nbefore the store write** ({{INTERROGATION_DOC}} in the ADLC repo):\nfrontier rounds of numbered questions, each codebase-checked before it is\nasked; applicable `.adlc/lessons/interrogation-template.md` checkboxes are\nmandatory candidates. After the write, coldstart gaps drive the loop until\nnone remain, and the verdict is recorded (`--record-verdict`) so the p0 gate\nhas evidence.\n\n### P1 — Interrogate (spec is testable and stress-tested){{P1_HEADER_ROUTE}}\nThe phase's mechanism is the interrogation loop ({{INTERROGATION_DOC}}\nin the ADLC repo): parallax divergences, premortem questions, and applicable\n`.adlc/lessons/interrogation-template.md` checkboxes form the frontier; each\nquestion is codebase-checked before it reaches the human; answers fold into the\nspec and parallax re-runs, capped at 3 rounds with an approved-assumptions\nescape hatch. {{P1_GATE1}} The tools:\n- `adlc spec-lint SPEC.MD` — every acceptance criterion needs a concrete\n  verification method; a \"wish\" with no method gate-fails (exit 2). Add `--llm`\n  (or `--prompt-only`) to also catch vacuous methods. Once it\n  passes, record the evidence Gate 1 needs:\n  `adlc spec-lint SPEC.MD --record --ticket ID`.\n- `adlc premortem SPEC.MD [--prompt-only]` — stress-test the approved spec for\n  failure modes before implementation. Recording the verdict for Gate 1\n  requires `--prompt-only --record-verdict FILE-OR-DASH --ticket ID`.\n- `adlc parallax --request \"…\"` (or `--file req.md`, plus `--repo <dir>` for\n  repo-grounded file context) — fan out readers to expose\n  ambiguity, edge conflicts, or route conflicts. The accuracy dial (D3).\n  `--questions-json` emits the divergences as structured\n  `{questions: [{point, options}]}` for the interrogation loop.\n- Design review is recommended practice today via `adversarial-review --prompt-only`\n  (feed the ticket/spec to a model yourself) or `adversarial-review --base REF`\n  (review the diff that introduces it); `exit 0 = SHIP`. First-class artifact input\n  (`--input`) is a deferred follow-on — see ADR-0008 (adversarial-review coverage map).\n\n### P2 — Decompose (an agent can execute without guessing)\n- `adlc coldstart TICKET-ID --prompt-only` (or `--all`) — gate ticket\n  executability. LLM-backed: {{COLDSTART_LLM_NOTE}}\n- `adlc model-router [--floor N] [--root <dir>]` — assign tickets to frontier/direct/ladder\n  model strategies (pass `--root <dir>` for assertion-weighted behavioral rail density). The cost dial (D1).\n- `adlc merge-forecast` — estimate fan-out width, dependency pressure, and merge\n  backpressure. The time dial (D2).\n\n### P3 — Rail (frozen paths are protected)\n- `adlc rails-guard --base REF --ticket ID` — diff-based check that no\n  committed change touched a frozen rail (exit 2 = a rail was edited). This is the\n  **unbypassable commit-time backstop**; run it in CI. The plugin's **PreToolUse\n  rail hook** is the in-session layer: it precisely denies Edit/Write/MultiEdit to\n  declared rail paths{{P3_NOTE}}freezes the active ticket store itself once rails exist.\n  {{P3_BASH_NOTE}}\n  Wire that gate with the template at `docs/ci/rails-guard.yml` and make it a\n  required check. Override deliberately with `ADLC_RAILS_BYPASS=1` (recorded to\n  the manifest).\n- Rail-set adequacy review — is every invariant covered and unbypassable — is\n  recommended practice today via `adversarial-review --prompt-only` (feed the declared\n  rail set + ticket + invariants to a model); `exit 0 = SHIP`. `--loop` reviews\n  working-tree code changes, not a not-yet-built rail set, so there is no runnable\n  `--loop` command at P3 yet. First-class artifact input (`--input`) is a deferred\n  follow-on — see ADR-0008 (adversarial-review coverage map).\n\n### P4 — Build (supervised execution)\n- `adlc flail-detector LOG-FILE [--scope GLOB]` — detect repeated errors,\n  scope violations, edit churn, oversized logs.\n- `adlc consensus-fix --test-cmd \"…\" --files a.mjs,b.mjs` — for a hard failing\n  test, fan out independent candidate repairs and select a gated consensus\n  winner. Exploits the generator–verifier gap (E1).\n\n### P5 — Prosecute (the change earns the merge)\n- `adlc hollow-test --test-cmd \"node --test test/\" [--structural] [--polyglot]` (or static rail audit `adlc hollow-test --audit-rails <file>`) — mutate changed code (or audit rail assertions statically without running `--test-cmd`) to find\n  tests that pass without actually testing the behavior.\n- `adlc behavior-diff capture …` / `compare before.json after.json` — make\n  behavior change visible for the P6 human gate.\n- `adlc review-calibration --review-cmd \"… {base} …\"` — measure reviewer recall\n  by scoring whether review catches injected mutants (\"who reviews the reviewer\").\n- `adlc prosecute verify-repro` — verify that prosecutor findings reproduce against the target revision before blocking.\n- `adversarial-review --providers A,B [--verify]` — ≥2 distinct providers, cross-model\n  and fresh-context, on the risk gate; loop review→fix→re-review until `exit 0 = SHIP`.\n- **Cross-model is GATED (not just advised) for the trust-root tier.** If the change\n  touches an enforcement package (`packages/rails-guard|prosecute|gate-manifest|build-gate|core|tickets|hollow-test|hook-engine/`\n  or plugin enforcement cores under `plugins/adlc-*/`), a gated-artifact producer\n  (`packages/fleet/{bin,lib}/ticket-{prune,sync}`), a rails deny-path, a CI control or policy\n  surface (`.github/workflows/`, `skills/`, `docs/review-lenses/`), or a trust-root file\n  (`scripts/rails-guard-ci.mjs`, `docs/ci/rails-guard.yml`, `CODEOWNERS`, `.adlc/config.json`,\n  `.adlc/admin.pub`, `.gitattributes`, `package.json`, `scripts/preflight.mjs` — canonical list\n  in `packages/core/trust-roots.json`), a clean\n  **same-model** P5 is NOT enough: the P5 prosecute runner (given `--base REF`) exits 2\n  until the manifest holds a `cross-model-review` approve from a provider DISTINCT from the\n  author, bound to the reviewed revision. Record it with the runner's `record-cross-model`\n  subcommand (`--ticket ID --provider PROVIDER --author-provider AUTHOR-PROVIDER --verdict approve\n  [--input PASSES.JSON]`) (T39).\n\n### P6 — Integrate (the human gate)\nThis gate is a human decision, not something an agent passes. Surface the\nevidence: `adlc gate-manifest show`, `adlc spend` (with §6 barbell metrics), and the `behavior-diff compare` output, then\nlet the human decide. Record outcomes with `adlc gate-manifest record GATE`.\n\n### P7 — Distill (turn findings into defenses) → `{{CMD_DISTILL}}`\n- `adlc lesson-foundry --prompt-only [--verify-checks]` — mine repeated findings into deterministic\n  defenses (lint checks, skills) and verify generated check commands. LLM-backed: answer the printed prompt yourself.\n- `adlc simplify` — audit and prune unnecessary complexity across changed code after landing.\n- `adlc rejection-mining --prompt-only` — mine human PR rejections into reusable\n  review lenses (needs the `gh` CLI). `{{CMD_DISTILL}}` runs both.\n\nP7 has a second, complementary axis — mining the *codebase itself* (not its review\nfindings) for reusable capabilities:\n- **skill-mining** (`npx skills add voodootikigod/skill-mining`, then \"mine this\n  repo for skills\") — surveys git churn/conventions/patterns, scores candidates on\n  a five-axis rubric, dedups against installed skills + the `skills.sh` registry,\n  red-teams each authored `SKILL.md` with a fresh-context agent (Gate B), and emits\n  a `SKILLS_MINED.md` report. It is an agentic skill, not a deterministic `adlc`\n  gate (no `--prompt-only`/exit codes). Two uses: (a) standalone, to bootstrap a\n  repo's skill portfolio; (b) as the validation/registry step for `SKILL.md` stubs\n  that `{{CMD_DISTILL}}`'s lesson-foundry scaffolds — dedup + Gate B before they PR.\n  lesson-foundry emits stubs; skill-mining manages the registry.\n\n### Maintenance (decay-driven, no human trigger) → `{{CMD_MAINTAIN}}`\n- `adlc skill-rot [path…]` — flag skill files with stale validation metadata.\n- `adlc model-ratchet --dry-run` — identify hot files to re-prosecute after model\n  or repo drift (a plan, not a gate).\n- `adlc gate-fuzzing --suite .adlc/gate-suite.json --prompt-only` — play the\n  adversary against the gate suite to find calibration gaps (needs a suite file).\n- `{{CMD_MAINTAIN}}` runs these; the deterministic two also run on a cron\n  (`docs/ci/adlc-maintenance.yml`).\n\n",

    "prose:notes": "## Notes\n\n- Add `--json` to any tool for machine-readable output when orchestrating.\n- Writers default to dry-run; pass the documented `--write`/`--record`/`--append`\n  flag to actually mutate.\n- Run `adlc <tool> --help` for a tool's exact flags and exit-code specifics.\n",
    "minimal:adversarial-loop": "## The adversarial-review loop\n\nReference `adversarial-review` at **P1** (design review of the ticket/spec) and **P3**\n(attack the declared rail *set* for adequacy — is every invariant covered and\nunbypassable) — recommended practice today via `--prompt-only` or diff review, since it\nonly reviews a git diff/branch and first-class artifact input (`--input`) is a deferred\nfollow-on — and at **P5** (built code; ≥2 distinct providers on the risk gate), where it\nruns directly. It is a cross-model, fresh-context ship/no-ship review that loops\nreview→fix→re-review until clean (`exit 0 = SHIP`). Flags: `--verify` (refute stale\nfindings), `--loop` (autonomous fix loop over working-tree code changes only, needs a\nwrite sandbox), `--providers` (multi-provider quorum). Installed separately — invoke via\n`npx adversarial-review` if not on PATH. See ADR-0008 (adversarial-review coverage map)\nin the ADLC repo.\n",
    "table:head": "\n| You're trying to… | Phase | Gate |\n| --- | --- | --- |\n",
    "table:rows-rest": "| Pin down a vague spec | P1 | `adlc spec-lint`, `adlc premortem`, `adlc parallax` (`--repo`), `adversarial-review` (today via `--prompt-only`) |\n| Slice work across models | P2 | `adlc coldstart`, `adlc merge-forecast`, `adlc model-router` (`--root`) |\n| Freeze tests/contracts as rails | P3 | `adlc rails-guard` + the in-session rails-guard hook, `adversarial-review` (today via `--prompt-only`) |\n| Build under supervision | P4 | `adlc flail-detector`, `adlc consensus-fix` |\n| Prosecute before merge | P5 | `adlc hollow-test` (`--audit-rails <file>`, `--structural`, `--polyglot`), `adlc behavior-diff`, `adlc review-calibration`, `adlc prosecute verify-repro`, `adversarial-review` |\n| Decide to integrate | P6 | `adlc gate-manifest`, `adlc spend` (human gate + barbell metrics) |\n| Distill findings into defenses | P7 | `adlc lesson-foundry` (`--verify-checks`), `adlc simplify`, `adlc rejection-mining` |\n| Cross-model ship/no-ship loop | P1 · P3 · P5 | `adversarial-review` — fresh-context review, loop review→fix→re-review until `exit 0 = SHIP` |\n\n",
    "table:adversarial": "`adversarial-review` only reviews a git diff/branch today (no file/artifact input yet), so\nat **P1** (design review) and **P3** (attacking the declared rail *set* for adequacy — is\nevery invariant covered and unbypassable) it is recommended practice via `--prompt-only`\n(feed it the ticket/spec or rail set yourself) or by reviewing the diff that introduces\nthe change; first-class artifact input (`--input`) is a deferred follow-on. At **P5** it\nruns directly: ≥2 distinct providers on the risk gate. Flags: `--verify` (refute stale\nfindings), `--loop` (autonomous fix loop over working-tree code changes only, needs a\nwrite sandbox), `--providers` (multi-provider quorum). Installed separately — invoke via\n`npx adversarial-review` if not on PATH. See ADR-0008 (adversarial-review coverage map) in\nthe ADLC repo.\n\n",
  },
  harnesses: {
    "claude-code": {
      path: "plugins/adlc-claude-code/skills/adlc/SKILL.md",
      format: "prose",
      frontmatter: "---\nname: adlc\ndescription: Routes agentic development work to the right Agentic Development Lifecycle (ADLC) gate. Use when shaping a spec or ticket, deciding how to fan out work to models, protecting frozen rails during a build, prosecuting a change before merge, or distilling repeated review findings into defenses. Triggers on \"shape this spec\", \"is this ticket ready\", \"freeze these tests\", \"prosecute this change\", \"is this safe to merge\", \"ADLC\", \"which gate\", \"spec-lint\", \"premortem\", \"coldstart\", \"rails-guard\", \"hollow-test\", \"behavior-diff\".\n---\n",
      // Plugin name is "adlc" (plugins/adlc-claude-code/.claude-plugin/plugin.json), so the
      // actual invocable form of a plugin command inside Claude Code is the namespaced
      // "/adlc:adlc-<name>" — see issue #50. Only claude-code needs this scoped form; the
      // other five harnesses have no plugin-namespace convention (see their slots below).
      slots: {
        "MODEL_PROMPT_NOTE": "**Claude is the model.** Every LLM-backed gate supports `--prompt-only`: it\nprints the exact prompt and exits without calling any provider. Inside Claude\nCode you do not need API keys — run the tool with `--prompt-only`, answer the\nprinted prompt yourself, and apply the judgment. Prefer this over wiring keys.",
        "COLDSTART_LLM_NOTE": "in Claude, use `--prompt-only` and answer the\n  printed audit yourself (the bare form needs an API key and exits 1 without one).",
        "P3_NOTE":" and ",
        "P3_BASH_NOTE":"In-session **Bash** tool calls are also rail-gated via the canonical shell classifier\n  (read-only allowlist, opaque/expansion fail-closed, literal targets checked against\n  frozen rails); rail mutations via any spelling remain caught by the CI diff gate.",
        "INTERROGATION_DOC":"`docs/interrogation-protocol.md`",
        "CMD_INIT":"/adlc:adlc-init","CMD_TICKET":"/adlc:adlc-ticket","CMD_DISTILL":"/adlc:adlc-distill","CMD_MAINTAIN":"/adlc:adlc-maintain",
        "P1_ROUTE":"/adlc:adlc-spec → /adlc:adlc-approve-spec (parallax · spec-lint · premortem · adversarial-review)",
        "P1_HEADER_ROUTE":" → `/adlc:adlc-spec`",
        "P1_GATE1":"`/adlc:adlc-spec` runs the loop;\n`/adlc:adlc-approve-spec` records Gate 1 with the interrogation summary\n(`adlc run p1` requires and validates the `spec-approval` record).",
      },
      includes: ["prose:intro","prose:where-am-i","prose:adversarial-loop","prose:phases","prose:notes"],
      local: {
        "sentinel": "<!-- ADLC_CC_SENTINEL_PHASE_ROUTER_V1 -->\n",
      },
      layout: ["sentinel","prose:intro","prose:where-am-i","prose:adversarial-loop","prose:phases","prose:notes"],
    },
    "gemini": {
      path: "plugins/adlc-gemini/skills/adlc/SKILL.md",
      // This router moved when the Antigravity and JetSki plugins were unified
      // into adlc-gemini. The consolidation check reads the baseline from here
      // so the routing/frontmatter comparison still runs across the rename
      // instead of skipping a router it cannot resolve.
      baselinePath: "plugins/adlc-antigravity/skills/adlc/SKILL.md",
      // The unified plugin serves both Antigravity and JetSki, so its description
      // names both hosts. That supersedes the Antigravity-only text below. Pinning
      // the exact superseded block keeps the baseline frontmatter check active:
      // the drift is accepted only while the baseline still reads exactly this,
      // and the replacing text stays pinned to disk byte-for-byte by `frontmatter`.
      supersedesBaselineFrontmatter: "---\nname: adlc\ndescription: Routes agentic development work to the right Agentic Development Lifecycle (ADLC) gate in Antigravity. Use when shaping a spec or ticket, deciding how to fan out work to models, protecting frozen rails during a build, prosecuting a change before merge, or distilling repeated review findings into defenses. Triggers on \"shape this spec\", \"is this ticket ready\", \"freeze these tests\", \"prosecute this change\", \"is this safe to merge\", \"ADLC\", \"which gate\", \"spec-lint\", \"premortem\", \"coldstart\", \"rails-guard\", \"hollow-test\", \"behavior-diff\".\n---\n",
      format: "prose",
      frontmatter: "---\nname: adlc\ndescription: Routes agentic development work to the right Agentic Development Lifecycle (ADLC) gate in Gemini (Antigravity/JetSki). Use when shaping a spec or ticket, deciding how to fan out work to models, protecting frozen rails during a build, prosecuting a change before merge, or distilling repeated review findings into defenses. Triggers on \"shape this spec\", \"is this ticket ready\", \"freeze these tests\", \"prosecute this change\", \"is this safe to merge\", \"ADLC\", \"which gate\", \"spec-lint\", \"premortem\", \"coldstart\", \"rails-guard\", \"hollow-test\", \"behavior-diff\".\n---\n",
      // Gemini has no plugin-namespace command convention (commands/ are auto-converted to
      // skills, invoked bare) — keep these unscoped. See docs/integrations/gemini.md.
      slots: {
        "MODEL_PROMPT_NOTE": "**You provide the judgment.** Every LLM-backed gate supports `--prompt-only`: it\nprints the exact prompt and exits without calling any provider. Inside an\nAntigravity (`agy`) session you do not need external API keys — run the tool\nwith `--prompt-only`, evaluate the printed prompt yourself, and apply the\njudgment. Prefer this over wiring keys.",
        "COLDSTART_LLM_NOTE": "in Antigravity, use `--prompt-only` and answer the\n  printed audit yourself (the bare form needs an API key and exits 1 without one).",
        "P3_NOTE":". **Gemini note:** In this plugin the in-session\n  PreToolUse hook is **advisory** — the host (agy/jetski) fails OPEN on a non-zero hook exit, so it\n  is best-effort, not a guarantee. The unbypassable control is the CI diff gate\n  (`scripts/rails-guard-ci.mjs`). See the \"Rails in Gemini (Antigravity/JetSki)\" section\n  below. It ",
        "P3_BASH_NOTE":"In-session **shell** tool calls (`run_command` / `run_shell_command`) are also\n  rail-gated: shell writes to protected `.adlc/**`, `.booster/**`, and `.gitattributes`\n  roots (and trust-root secret access) are `deny`, while mutating, ambiguous, or\n  out-of-workspace shell commands under `ADLC_P4_ENFORCEMENT=1` escalate to `force_ask`\n  (hard-`deny` under `ADLC_HEADLESS=1`). Because the host fails open on hook crash/timeout,\n  rail mutations via any spelling remain caught by the CI diff gate (`scripts/rails-guard-ci.mjs`).",
        "INTERROGATION_DOC":"`docs/interrogation-protocol.md`",
        "CMD_INIT":"/adlc-init","CMD_TICKET":"/adlc-ticket","CMD_DISTILL":"/adlc-distill","CMD_MAINTAIN":"/adlc-maintain",
        "P1_ROUTE":"adlc spec-lint · premortem · parallax · adversarial-review",
        "P1_HEADER_ROUTE":"",
        "P1_GATE1":"Gate 1 is recorded as a `spec-approval` manifest entry through the\n`adlc` dispatcher:\n```\nadlc \\\n  gate-manifest record spec-approval --ticket ID --files SPEC.MD --data '{\n  \"approver\":…,\"verdict\":\"approved\",\"spec_hash\":…,\"rounds\":…,\"questions\":…,\n  \"sources\":[…],\"unresolved\":0,\"approved_assumptions\":[]}'\n```\n(the trailing `\\` is a shell line-continuation — paste both lines as one\ncommand) — and `adlc run p1` requires and validates that record: it\nrejects a missing `--ticket`/`--files` binding, a non-`\"approved\"` verdict, a\n`spec_hash` that does not match the file's actual hash, and an approval\nrecorded before the ticket's own spec-lint/premortem evidence.",
      },
      includes: ["prose:intro","prose:where-am-i","prose:adversarial-loop","prose:phases","prose:notes"],
      local: {
        "sentinel": "<!-- ADLC_GEMINI_SENTINEL_PHASE_ROUTER_V1 -->\n",
        "rails-gemini": "\n## Rails in Gemini (Antigravity/JetSki)\n\nThis plugin installs a `PreToolUse` rails-guard hook. On Antigravity `>= 1.5.17`,\nnative guardrails layer three mechanisms alongside the commit-time CI gate:\n- **`PreToolUse` `force_ask` & `ask_permission`:** Enforces `deny > force_ask > ask > pass`\n  (never emitting `\"allow\"`). Protected `.adlc/**` and `.booster/**` roots are\n  unconditionally `deny`; interactive ambiguous shell syntax and out-of-workspace\n  mutations escalate to `force_ask` (blocking silent `--yolo` auto-approval), while\n  headless workers hard-`deny`. `ask_permission` tool calls are mediated through\n  the same guardrail boundary.\n- **Native `--settings` `action(target)` permission rules:** Role profiles emit\n  `allowNonWorkspaceAccess: false` and `permissions.deny` rules (including\n  compiled `write_file(<rail>)` entries) as defense-in-depth.\n- **Unbypassable commit-time CI gate:** Because hook failures can still fail open\n  on crash/timeout, `scripts/rails-guard-ci.mjs` remains the unbypassable guarantee.\n  In-session enforcement activates when `ADLC_P4_ENFORCEMENT=1` and an active ticket\n  declares `rails[]` (`ADLC_RAILS_BYPASS=1` overrides only the CLI `adlc rails-guard`\n  gate — the in-session Gemini hook has no per-call bypass other than unsetting\n  `ADLC_P4_ENFORCEMENT`).\n",
      },
      layout: ["sentinel","prose:intro","prose:where-am-i","prose:adversarial-loop","prose:phases","prose:notes","rails-gemini"],
    },
    "codex": {
      path: "plugins/adlc-codex/skills/adlc/SKILL.md",
      format: "minimal",
      frontmatter: "---\nname: adlc\ndescription: Route software work through the Agentic Development Lifecycle in Codex. Use when the user asks to apply ADLC, operate in ADLC, triage work, or choose the next ADLC gate.\n---\n",
      slots: {
        MODEL_PROMPT_NOTE: "",
        COLDSTART_LLM_NOTE: "",
      },
      includes: ["minimal:adversarial-loop"],
      local: {
        "body": "\nADLC_CODEX_SENTINEL_PHASE_ROUTER_V1\n\n# ADLC Router\n\nClassify the work before acting:\n\n- Trivial: direct edit, existing rails, one prosecution pass.\n- Bounded: write or identify rails, build, prosecute-lite.\n- Substantial: P1-P7 full lifecycle.\n- Architectural: P1 design alternatives, then full lifecycle.\n\nUse deterministic ADLC CLIs for pass/fail. Skills may recommend commands; they do not\ndeclare gates complete unless the relevant CLI and `.adlc/manifest.jsonl` evidence pass.\n\nStart with:\n\n```sh\nadlc preflight --json\n```\n\nFor strict phase assertions, use:\n\n```sh\nadlc run <p0|p1|p2|p3|p4|p5|p6|p7> --dir .adlc --json\n```\n\nP0, P1, P2, P3, P4, P5, and P6 assertions are ticket-scoped; include `--ticket <ticket-id>` for\nthose phases.\n\n",
        // Codex-specific (T50): the native Stop hook this plugin ships. NOT shared
        // with pi's "minimal" layout below -- pi has no equivalent hook, so this is
        // a codex-only local section, not a `shared` block.
        "codex:review-nudge": "\nAt session Stop, a native hook automatically checks whether the session's changed\nfiles fall in a risk-gated category (auth/trust-boundary, security-control deny-path,\nsecrets, data-loss/destructive, schema-migration, CI/CD supply-chain) with no\nrecorded `adversarial-review` gate-manifest entry, and surfaces an advisory nudge\nnaming the command to run and record. This is advisory only — it never blocks — and\nis scoped to the active ticket (a record for a different ticket does not silence it).\n",
      },
      layout: ["body","minimal:adversarial-loop","codex:review-nudge"],
    },
    "pi": {
      path: "plugins/adlc-pi/skills/adlc/SKILL.md",
      format: "minimal",
      frontmatter: "---\nname: adlc\ndescription: Route software work through the Agentic Development Lifecycle in Pi. Use when the user asks to apply ADLC, operate in ADLC, triage work, or choose the next ADLC gate.\n---\n",
      slots: {
        MODEL_PROMPT_NOTE: "",
        COLDSTART_LLM_NOTE: "",
      },
      includes: ["minimal:adversarial-loop"],
      local: {
        "body": "\n# ADLC Router (Pi Integration)\n\nClassify the work before acting:\n\n- Trivial: direct edit, existing rails, one prosecution pass.\n- Bounded: write or identify rails, build, prosecute-lite.\n- Substantial: P1-P7 full lifecycle.\n- Architectural: P1 design alternatives, then full lifecycle.\n\nUse deterministic ADLC CLIs for pass/fail. Skills may recommend commands; they do not declare gates complete unless the relevant CLI and `.adlc/manifest.jsonl` evidence pass.\n\nStart with:\n\n```sh\nadlc preflight --json\n```\n\nFor strict phase assertions, use:\n\n```sh\nadlc run <p0|p1|p2|p3|p4|p5|p6|p7> --dir .adlc --json\n```\n\nP0, P1, P2, P3, P4, P5, and P6 assertions are ticket-scoped; include `--ticket <ticket-id>` for those phases.\n\n",
      },
      layout: ["body","minimal:adversarial-loop"],
    },
    "opencode": {
      path: "plugins/adlc-opencode/skill/adlc.md",
      format: "table",
      frontmatter: "---\nname: adlc\ndescription: >-\n  Routes agentic development work to the right Agentic Development Lifecycle\n  (ADLC) gate from inside OpenCode. Use when shaping a spec or ticket, deciding\n  how to fan work out to models, protecting frozen rails during a build,\n  prosecuting a change before merge, or distilling repeated findings into\n  defenses. Triggers on \"shape this spec\", \"is this ticket ready\", \"freeze these\n  tests\", \"prosecute this change\", \"is this safe to merge\", \"ADLC\", \"which gate\",\n  \"spec-lint\", \"premortem\", \"coldstart\", \"rails-guard\", \"hollow-test\".\n---\n",
      slots: {
        MODEL_PROMPT_NOTE: "",
        COLDSTART_LLM_NOTE: "",
      },
      includes: ["table:head","table:rows-rest","table:adversarial"],
      local: {
        "intro": "\n# ADLC phase router (OpenCode)\n\nDescribe what you're doing; this routes you to the gate that fits. Gates run via\nthe `adlc <tool>` dispatcher (`npm i -g @adlc/cli`). LLM-backed gates support\n`--prompt-only` — inside OpenCode, the model answers the printed prompt, so no\nAPI key is required.\n",
        "p0-row": "| Triage / author a ticket | P0 | `adlc preflight`, `/adlc-ticket` |\n",
        "rail-enforcement": "## Rail enforcement in this harness\n\nThe bundled plugin wires a tool `execute.before` hook that denies structured\n`edit`/`write` and mutating shell (`bash`) commands targeting frozen rails declared\nby the active ticket. It **enforces by default** (a thrown error aborts the tool call;\n`ADLC_P4_ENFORCEMENT=0` opts down to inactive, and `ADLC_ALLOW_ADVISORY_HOOKS=1` or the\n`advisoryHooks` plugin option downgrades it to a warning). The unbypassable layer is\nstill the commit-time CI gate (`docs/ci/rails-guard.yml`). See\n[`docs/integrations/opencode.md`](../../../docs/integrations/opencode.md).\n",
      },
      layout: ["intro","table:head","p0-row","table:rows-rest","table:adversarial","rail-enforcement"],
    },
    "cursor": {
      path: "plugins/adlc-cursor/rules/adlc.mdc",
      format: "table",
      frontmatter: "---\ndescription: >-\n  Routes agentic development work to the right Agentic Development Lifecycle\n  (ADLC) gate from inside Cursor. Use when shaping a spec or ticket, deciding how\n  to fan work out to models, protecting frozen rails during a build, prosecuting a\n  change before merge, or distilling repeated findings into defenses. Triggers on\n  \"shape this spec\", \"is this ticket ready\", \"freeze these tests\", \"prosecute this\n  change\", \"is this safe to merge\", \"ADLC\", \"which gate\", \"spec-lint\", \"premortem\",\n  \"coldstart\", \"rails-guard\", \"hollow-test\".\nalwaysApply: false\n---\n",
      slots: {
        MODEL_PROMPT_NOTE: "",
        COLDSTART_LLM_NOTE: "",
      },
      includes: ["table:head","table:rows-rest","table:adversarial"],
      local: {
        "intro": "\n# ADLC phase router (Cursor)\n\nDescribe what you're doing; this routes you to the gate that fits. Gates run via\nthe `adlc <tool>` dispatcher (`npm i -g @adlc/cli`). LLM-backed gates support\n`--prompt-only` — inside Cursor the model answers the printed prompt, so no API\nkey is required. Run `/adlc-init` once per repo to create the `.adlc/` workspace\nand deploy the `/adlc-*` command palette into `.cursor/commands/`.\n",
        "p0-row": "| Triage / author a ticket | P0 | `adlc preflight`, `/adlc-ticket` |\n",
        // Cursor has NO plugin-namespace convention: commands are the bare
        // "/adlc-<name>" form, never Claude Code's "/adlc:adlc-<name>" (spec
        // cursor-native-parity.md, binding decision 1).
        "commands": "## Cursor command palette\n\nThe scaffolder (`/adlc-init`) deploys these commands into `.cursor/commands/` —\nbare `/adlc-<name>` form (Cursor has no plugin namespace):\n\n- `/adlc-init` — bootstrap the `.adlc/` workspace + Cursor wiring.\n- `/adlc-ticket` — P0 triage through the canonical ticket store.\n- `/adlc-spec` · `/adlc-approve-spec` — P1 interrogation + the human approval gate.\n- `/adlc-decompose` — P2 slicing + merge forecast.\n- `/adlc-verify-build` — P4 deterministic build gate (targeted tests + flail check).\n- `/adlc-prosecute` — P5 prosecution: the five sequential lenses → dedupe → verifier → loop-until-dry, plus the deterministic gates (`hollow-test` · `behavior-diff`) and a cross-model `adversarial-review`. Sequential same-context lenses have **weaker independence** than the siblings' fresh-context fan-out.\n- `/adlc-distill` — P7 lesson-foundry + rejection-mining.\n- `/adlc-maintain` — decay-driven maintenance (`skill-rot` · `model-ratchet` · `ticket-prune` · `gate-fuzzing`).\n\n",
        "rail-enforcement": "## Rail enforcement in this harness\n\nThe bundled hooks wire ONE `preToolUse` dispatcher that runs the rails decision\nfirst — denying structured `Write`/`Edit` to frozen rails declared by the active\nticket — and only on rails-allow **and** `ADLC_BUILD_GATE_ENFORCEMENT=1` consults\nthe advisory buildgate; `afterFileEdit` surfaces a post-edit audit + flail notice\n(it cannot block); `beforeShellExecution` emits an advisory shell reminder that\nnever denies. The rails path is **best-effort / advisory** in-session — Cursor's\n`permission: \"deny\"` is not guaranteed. The buildgate is **advisory, default-off,\nwith NO unbypassable backstop**. The **unbypassable** layer (rails only) is the\ncommit-time CI gate (`docs/ci/rails-guard.yml`). See\n[`docs/integrations/cursor.md`](../../../docs/integrations/cursor.md).\n",
      },
      layout: ["intro","table:head","p0-row","table:rows-rest","table:adversarial","commands","rail-enforcement"],
    },
    "copilot": {
      path: "plugins/adlc-copilot/skills/adlc/SKILL.md",
      format: "prose",
      frontmatter: "---\nname: adlc\ndescription: Routes agentic development work to the right Agentic Development Lifecycle (ADLC) gate. Use when shaping a spec or ticket, deciding how to fan out work to models, protecting frozen rails during a build, prosecuting a change before merge, or distilling repeated review findings into defenses. Triggers on \"shape this spec\", \"is this ticket ready\", \"freeze these tests\", \"prosecute this change\", \"is this safe to merge\", \"ADLC\", \"which gate\", \"spec-lint\", \"premortem\", \"coldstart\", \"rails-guard\", \"hollow-test\", \"behavior-diff\".\n---\n",
      slots: {
        "MODEL_PROMPT_NOTE": "**Copilot is the model.** Every LLM-backed gate supports `--prompt-only`: it\nprints the exact prompt and exits without calling any provider. Inside GitHub\nCopilot CLI you do not need API keys — run the tool with `--prompt-only`, answer\nthe printed prompt yourself, and apply the judgment. Prefer this over wiring keys.",
        "COLDSTART_LLM_NOTE": "in Copilot, use `--prompt-only` and answer the\n  printed audit yourself (the bare form needs an API key and exits 1 without one).",
        "P3_NOTE": " and ",
        "P3_BASH_NOTE": "In-session **shell** tool calls are also rail-gated via the canonical shell classifier\n  (read-only allowlist, opaque/expansion fail-closed, literal targets checked against\n  frozen rails). The deny is a permission ask that **enforces headless** (defaults to\n  deny, overrides `--allow-tool`) — **unless the session runs with `--allow-all-tools`**,\n  which auto-approves the ask, or the hook crashes/times out; in those two fail-open\n  windows it is **not a boundary**.",
        "INTERROGATION_DOC": "[`docs/interrogation-protocol.md`](https://github.com/voodootikigod/adlc/blob/main/docs/interrogation-protocol.md)",
        "CMD_INIT": "/adlc-init",
        "CMD_TICKET": "/adlc-ticket",
        "CMD_DISTILL": "/adlc-distill",
        "CMD_MAINTAIN": "/adlc-maintain",
        "P1_ROUTE": "adlc spec-lint · premortem · parallax · adversarial-review",
        "P1_HEADER_ROUTE": "",
        "P1_GATE1": "Gate 1 is recorded through the `adlc` dispatcher:\n```\nadlc \\\n  gate-manifest record spec-approval --ticket ID --files SPEC.MD --data '{\n  \"approver\":…,\"verdict\":\"approved\",\"spec_hash\":…,\"rounds\":…,\"questions\":…,\n  \"sources\":[…],\"unresolved\":0,\"approved_assumptions\":[]}'\n```\n(the trailing `\\` is a shell line-continuation — paste both lines as one\ncommand) — `adlc run p1` requires and validates that record: it\nrejects a missing `--ticket`/`--files` binding, a non-`\"approved\"` verdict, a\n`spec_hash` that does not match the file's actual hash, and an approval\nrecorded before the ticket's own spec-lint/premortem evidence.",
      },
      includes: ["prose:intro","prose:where-am-i","prose:adversarial-loop","prose:phases","prose:notes"],
      local: {
        "sentinel": "<!-- ADLC_COPILOT_SENTINEL_PHASE_ROUTER_V1 -->\n",
      },
      layout: ["sentinel","prose:intro","prose:where-am-i","prose:adversarial-loop","prose:phases","prose:notes"],
    },
  },
};

export default routerModel;
