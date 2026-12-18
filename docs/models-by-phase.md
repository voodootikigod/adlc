# Recommended Models by Phase

> **Snapshot date: 2026-07-14.** Model lineups, prices, and benchmark standings decay
> fast — this document is a cache, and caches need invalidation
> ([ADLC Principle 10](../ADLC.md)). Re-verify against provider pricing pages before
> committing budget, run [`adlc model-ratchet`](../packages/prosecute/docs/model-ratchet.md) after any
> model swap, and let your own [`gate-manifest`](../packages/gate-manifest/README.md) first-pass
> ledger override every static prior on this page once build entries carrying tier/model,
> category, and boolean `firstPass` accumulate ≥3 samples per `(tier, category)` bucket
> (interactive `--prompt-only` sessions stay on static cold-start defaults until build
> outcomes are logged).

The [ADLC theory series](https://voodootikigod.com/series/adlc) argues that using the
most expensive model everywhere is the wrong default: **model tier is a function of
the cost of detecting an error, not of task prestige** (Principle 7). The toolkit
makes that mechanical — [`adlc model-router`](../packages/model-router/README.md) reads rail
density and DAG float and emits an abstract tier (`cheap` / `mid` / `frontier`) per
ticket. What neither the theory nor the router resolves is the binding from abstract
tier to a concrete model. This document is that binding: recommended models per tier,
per phase, for the major providers and for open-weight/local deployment.

In the [5-layer operating stack](../ADLC.md#the-5-layer-operating-stack), abstract tiers
are mapped to concrete operational channels by [quartermaster](../packages/fleet/docs/quartermaster.md)
(inside `@adlc/fleet`) via an operator-local channel registry (`quartermaster.json`),
balancing flat-rate subscriptions, metered APIs, and gateways with rate-window tracking
and gateway family collapsing. Meanwhile, [`@adlc/autopilot`](../packages/autopilot/README.md)
governs the outer loop with a 50% subscription quota start-gate (`five_hour < 50 && seven_day < 50`),
and [`adlc decision`](../packages/prosecute/docs/decision-layer.md) provides fast calibrated
probabilistic triage heads (E7) in shadow-only mode (`--mode off|shadow`; observation only,
never alters gate outcomes).

## The three tiers

| Tier | Definition | Belongs on |
| --- | --- | --- |
| `cheap` | Errors are caught instantly and deterministically by dense rails; regeneration costs pennies | Codemods, mechanical refactors under test, formatting, dedup with green suites, triage classification, ladder starts |
| `mid` | Errors are caught by rails + prosecution; paying for single-pass perfection is waste | The build phase proper, rail authoring, prosecution passes, distillation mining |
| `frontier` | Errors are *expensive to detect* — a subtly wrong artifact sails through every gate | Specs, decomposition, interface contracts, final verdicts |

Two doctrine points shape everything below:

1. **"Frontier" means the best model you are allowed to run — not the most expensive
   model that exists.** The [Frontier-Free Doctrine](../ADLC.md#appendix-e--the-frontier-free-doctrine)
   sets an Opus-class ceiling as the *design center*: the lifecycle must hit its
   accuracy targets without depending on any provider's preview or special-access
   tier. Above-ceiling models are optional headroom, never a requirement. You never
   need a model smarter than the gate it must pass.
2. **Measure the stack, not the model.** A 3-pass mid-tier prosecution stack with
   0.85 planted-bug recall *is* the more capable reviewer than a 1-pass frontier
   model at 0.6 — [`adlc review-calibration`](../packages/review-calibration/README.md) makes
   that exchange rate a number. Tier labels are cold-start estimates only.

## Phase → tier map

| Phase | Tier | Why |
| --- | --- | --- |
| **P0 Triage** | cheap | Classification with low escaped-error cost — a mis-triaged ticket is caught by the lifecycle it's routed into. Route-by-risk logic itself is deterministic code. |
| **P1 Interrogate** | **frontier** | The spec is the least-verified artifact in the system; a subtly wrong requirement poisons everything downstream. *"Do not economize in this phase"* (ADLC.md). [`parallax`](../packages/fleet/docs/parallax.md) divergence readings can run on mid — the signal is disagreement between readings, not the brilliance of any one; pass `--providers <a,b>` (≥2 distinct vendor families) on architectural/security specs to counter shared-family priors (`F10`). |
| **P2 Decompose** | **frontier** for contracts and boundaries; **cheap** as the gate probe | Interface contracts are frontier work for the same reason as specs. The [`coldstart`](../packages/coldstart/README.md) gate *deliberately* uses a cheap model as the probe: if a cheap model can enumerate what's missing from a ticket, the ticket is underspecified for the mid model that will build it. |
| **P3 Rail** | mid | Tests, stubs, and contract skeletons authored from spec alone in fresh context. [`hollow-test`](../packages/hollow-test/README.md) audits rail adequacy statically pre-build (`--audit-rails <file>`) and runs diff-scoped implementation mutation post-P4 / pre-P5 (`--test-cmd "..."`), so frontier is unnecessary; go frontier only for contract-heavy rails on low-coverage surfaces. |
| **P4 Build** | router-decided: **ladder cheap→mid** with float, **direct best-tier** on the critical path | This is [`model-router`](../packages/model-router/README.md)'s home turf. Float > 0 and rail density ≥ 0.5 → start cheap and ladder up on gate failure (escalation is regeneration, never rescue — F8). Float = 0 → skip the ladder, use the tier with the best first-pass rate from your manifest. Rail density below the floor → frontier, and treat it as a P3 finding. |
| **P5 Prosecute** | **mid, stacked** — plus a **two-family quorum** on high blast radius | Search replaces insight (E2): N fresh-context mid passes with loop-until-dry beat one frontier pass, and the cost model favors fanning out cheap readers. For trust-boundary, deny-path, auth, secrets, data-loss, schema, or CI/CD changes, run an independent **two-family quorum** of ≥2 distinct-family providers ([ADR-0007](./adr/0007-multimodel-adversarial-review.md), [ADR-0012](./adr/0012-version-only-rail-exemption.md)). Quartermaster enforces a closed transport taxonomy (`subscription:`, `api:`, `gateway:`): reviewer seats sharing a `gateway:*` transport collapse to **1 family**, and `directAuth: true` is required on direct (`subscription:`/`api:`) seats and forbidden on `gateway:*` seats. |
| **P6 Integrate** | none (human gate) | [`behavior-diff`](../packages/hollow-test/docs/behavior-diff.md) and [`gate-manifest`](../packages/gate-manifest/README.md) are deterministic. The human is the frontier tier here. |
| **P7 Distill** | mid for mining; **rent one frontier pass to mint structure** | Banking replaces presence (E4): lesson mining and rejection mining run fine on mid. Occasionally rent the frontier model to crystallize judgment into artifacts — a skill, a contract template, an interrogation template — then spend mid inside that structure indefinitely. |

The barbell (Principle 9) falls out of this table: heavy spend at P1–P2 and P5, light
in the middle where rails make building cheap.

## Built-in CLI/API defaults (`@adlc/core`)

When LLM-backed CLI tools run directly without explicit `ADLC_MODEL_CHEAP`, `ADLC_MODEL_MID`, or `ADLC_MODEL_FRONTIER` overrides, `@adlc/core` (`packages/core/lib/model-defaults.mjs`, shared by HTTP API `llm.mjs` and headless CLI `cli-providers.mjs`) selects these built-in defaults:

| Provider (`ADLC_PROVIDER`) | Env Enable / Key | `cheap` (`ADLC_MODEL_CHEAP`) | `mid` (`ADLC_MODEL_MID`) | `frontier` (`ADLC_MODEL_FRONTIER`) |
| --- | --- | --- | --- | --- |
| `anthropic` | `ANTHROPIC_API_KEY` | `claude-haiku-4-5` | `claude-sonnet-4-6` | `claude-opus-4-8` |
| `claude-cli` | `ADLC_CLAUDE_CLI` | `claude-haiku-4-5` | `claude-sonnet-4-6` | `claude-opus-4-8` |
| `openai` | `OPENAI_API_KEY` | `gpt-5-mini` | `gpt-5.1` | `gpt-5.1` |
| `codex-cli` | `ADLC_CODEX_CLI` | `gpt-5-mini` | `gpt-5.1` | `gpt-5.1` |
| `gemini` | `GEMINI_API_KEY` | `gemini-2.5-flash` | `gemini-2.5-pro` | `gemini-2.5-pro` |
| `agy` | `ADLC_AGY` | `Gemini 3.5 Flash (Medium)` | `Claude Sonnet 4.6 (Thinking)` | `Claude Opus 4.6 (Thinking)` |

Override per tier via `ADLC_MODEL_CHEAP`, `ADLC_MODEL_MID`, and `ADLC_MODEL_FRONTIER` (and tune timeouts via `ADLC_HTTP_TIMEOUT_MS`, `ADLC_AGY_TIMEOUT`, `ADLC_AGY_SANDBOX`). The provider tables below are **operator catalog recommendations** for teams configuring `ADLC_MODEL_*`, harness selection, or `quartermaster.json` — distinct from the shipped `@adlc/core` fallback table above.

## Tier → model, by provider

Prices are USD per million tokens, input/output, standard API rates (batch and cache
discounts excluded). Benchmark numbers are directional only — **SWE-bench Verified
and SWE-bench Pro are different benchmarks with non-comparable scores.**

### Anthropic

| Tier | Model | Price (in/out) | Context | Notes |
| --- | --- | --- | --- | --- |
| cheap | Claude Haiku 4.5 (`claude-haiku-4-5`) | $1 / $5 | 200K | The reference cheap tier; 200K context reinforces the E3 rule that cheap-tier tickets must be small |
| mid | Claude Sonnet 4.6 (`claude-sonnet-4-6`) | $3 / $15 | 1M | Matches `@adlc/core` built-in `mid` default; near-Opus on coding/agentic work; default build and prosecution model |
| frontier | Claude Opus 4.8 (`claude-opus-4-8`) | $5 / $25 | 1M | The doctrine's design-center ceiling; specs, contracts, verdicts |
| above ceiling | Claude Fable 5 (`claude-fable-5`) | $10 / $50 | 1M | Optional headroom for the hardest long-horizon P1/P2 work; the lifecycle must not *require* it |

### OpenAI

| Tier | Model | Price (in/out) | Context | Notes |
| --- | --- | --- | --- | --- |
| cheap | GPT-5.4 nano or mini | Verify in the current catalog | Verify in the current catalog | Use the smallest model that clears your repository's rail-backed calibration |
| mid | GPT-5.4 | Verify in the current catalog | Verify in the current catalog | Repository-default choice for routine coding, tests, debugging, and prosecution |
| frontier | GPT-5.4 with the highest suitable reasoning setting | Verify in the current catalog | Verify in the current catalog | Repository-default choice for specs, contracts, architecture, and security review |

The ADLC Codex plugin does not select or pin a Codex model. Model availability,
context, and pricing are account- and release-dependent; verify them in the
[official OpenAI model catalog](https://developers.openai.com/api/docs/models)
before binding a router tier. Do not route production gates to previews merely
because a preview has a higher benchmark headline.

GPT-5.4 is this repository's operator default, not a claim that it is the newest
model in OpenAI's catalog. At this snapshot the official catalog also documents
the GPT-5.6 family; teams may calibrate an available newer model, but the plugin
never silently retargets the repository policy.

### Google

| Tier | Model | Price (in/out) | Context | Notes |
| --- | --- | --- | --- | --- |
| cheap | Gemini 3.1 Flash-Lite | $0.25 / $1.50 | ~1M | Gemini 2.5 Flash-Lite ($0.10 / $0.40) is the absolute price floor for triage-class work |
| mid | Gemini 3.5 Flash | $1.50 / $9 | ~1M | Strong quality-for-price mid; Gemini 3 Flash ($0.50 / $3) is the budget mid |
| frontier evaluation only | [Gemini 3.1 Pro Preview](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-pro-preview) | Verify in the current catalog | 1M input | Preview endpoint; calibrate experimentally, but do not make it a production gate dependency until Google marks it stable |

### xAI

| Tier | Model | Price (in/out) | Context | Notes |
| --- | --- | --- | --- | --- |
| cheap | Grok 4.1 Fast | $0.20 / $0.50 | 2M | Huge context at cheap-tier price |
| mid / frontier | Grok 4.3 | $1.25 / $2.50 | 1M | The price/performance outlier of this snapshot: ~73.6% SWE-bench, notably strong on long-chain agentic loops. Frontier-priced work at mid-tier cost — a good P5 cross-family pick |

### Mistral

| Tier | Model | Price (in/out) | Context | Notes |
| --- | --- | --- | --- | --- |
| cheap | [Mistral Small 4](https://docs.mistral.ai/models/overview) | Verify in the current catalog | Verify in the current catalog | Current replacement for deprecated Mistral Small 3.2; calibrate against your rail-backed cheap tier before routing |
| mid | Mistral Medium 3.5 | ~$1 / $3 (verify) | 256K | 77.6% SWE-bench Verified (vendor); also open-weight — see below. Mistral's Large/Medium price tiering was inconsistent across sources at snapshot time — verify before routing |

### Open-weight, hosted APIs

These matter for two reasons: they are the cheapest capable tiers available, and they
are *distinct model families* — exactly what the P5 multi-provider quorum needs.

| Tier | Model | Price (in/out) | Context | Notes |
| --- | --- | --- | --- | --- |
| cheap | DeepSeek V4 Flash | $0.14 / $0.28 | 1M | Extreme cache discount (~98%); arguably the best cheap-tier value of the snapshot |
| cheap/mid | MiniMax M3 | ~$0.30 / $1.20 (launch promo) | 1M | ~59% SWE-bench Pro (vendor); verify steady-state pricing |
| mid | Kimi K2.6 (Moonshot) | $0.55 / $2.65 | ~256K | ~58.6% SWE-bench Pro; the strongest open agentic/tool-use pick — good P4 builder and P5 reviewer |
| mid | GLM-5.2 (Z.ai) | $1.40 / $4.40 (cheaper via OpenRouter) | 1M | Vendor-reported 62.1% SWE-bench Pro; MIT license; verify before routing |
| frontier-adjacent | DeepSeek V4 Pro | $1.74 / $3.48 (promo $0.44 / $0.87) | 1M | ~80% SWE-bench Verified (semi-verified) — the highest open-weight coding score of the snapshot |

### Local / self-hosted

Local models are a legitimate **cheap tier** — and on strong hardware a legitimate
**mid tier** — for rail-dense work where the gates do the verification. The practical
ceiling for a single machine at this snapshot is ~71–72% SWE-bench Verified
(Qwen3-Coder-Next). Do **not** assign local models frontier duties (P1/P2 specs and
contracts): those phases exist precisely because their errors escape gates, and
escaped-error cost is where the capability gap bites.

| Hardware | Recommended | Tier it can serve |
| --- | --- | --- |
| 16GB RAM / GPU | gpt-oss-20b (Apache 2.0); Qwen2.5-Coder 7B/14B | cheap: formatting, codemods, triage, coldstart probe |
| 24–32GB GPU (RTX 4090/5090) | Qwen3-Coder-30B-A3B (Apache 2.0, 262K ctx); Devstral Small 2 (24B, Apache 2.0) | cheap, and ladder starts on rail-dense P4 tickets |
| 64–128GB unified (Mac Studio) or 96GB GPU | **Qwen3-Coder-Next (80B/A3B, Apache 2.0)** — ~70.6% Verified, the sweet spot; Devstral 2 (123B) / gpt-oss-120b at Q4 | mid: P4 builds, P3 rails, P5 fan-out passes |
| Multi-GPU cluster | GLM-5.2 (~372GB INT4), Kimi K2.x, DeepSeek V4 | usually better rented via API unless data-residency forces self-hosting |

Notes for local routing:

- The coldstart gate's "hand the ticket to a fresh cheap model" probe is a perfect
  local job — free, private, and the *weaker* the probe the more honest the gate.
- Skip Llama 4 for coding work (~24% Verified at snapshot); the Llama line is no
  longer competitive on this axis.
- A local cheap tier changes the ladder math: when the ladder start costs ~$0,
  `--floor` can be more permissive for float-rich tickets, because failed cheap
  attempts cost only wall-clock that float absorbs.

## Suggested P5 cross-family quorums

Anchor on your primary family, then add one *different* family per ADR-0007 and ADR-0012.
On trust-root and high-blast-radius surfaces, an independent **two-family quorum** is
mandatory. Quartermaster enforces a closed transport taxonomy (`subscription:`, `api:`,
`gateway:`): all reviewer seats sharing a `gateway:*` transport (or the same underlying
provider) collapse into a **single family** for quorum purposes, and `directAuth: true`
is required on direct (`subscription:`/`api:`) seats and **forbidden** on `gateway:*` seats.
In `adlc prosecute`, trust-root tier requires a signed `cross-model-review` `approve` from
a canonical provider family distinct from the author's family (`--provider` ≠ `--author-provider`).
Pairs that work at this snapshot:

| Primary stack | Cross-family second | Budget alternative |
| --- | --- | --- |
| Claude Sonnet 4.6 / Opus 4.8 | GPT-5.4 | GLM-5.2 or Kimi K2.6 |
| GPT-5.4 | Claude Opus 4.8 | Gemini 3.5 Flash |
| Open-weight (Qwen/DeepSeek) | Claude Sonnet 4.6 or Gemini 3.5 Flash | Grok 4.3 |

A single provider's clean approve on high-blast-radius paths is advisory, not a
gate-pass — this repo's own history includes ~17 deny-path bypasses found only by the
second family.

## Keeping this honest

- **Your ledger beats this page — once build outcomes are logged.** `model-router`
  reads build entries (`gate: "p4" | "p4-build" | "build"` or legacy `type: "build"`)
  from `.adlc/manifest.jsonl` and `.adlc/manifest.d/*.jsonl` carrying tier/model,
  category (or ticket-store lookup), and boolean `firstPass`, preferring empirical
  per-repo priors over any static table once `>= 3` samples accumulate per bucket.
  Interactive `--prompt-only` workflows stay on static cold-start defaults until build
  outcomes are recorded.
- **Re-verify on model churn.** New model ships → [`adlc model-ratchet`](../packages/prosecute/docs/model-ratchet.md)
  schedules re-prosecution; [`adlc review-calibration`](../packages/review-calibration/README.md)
  re-measures reviewer recall before you trust a swap.
- **Benchmark hygiene.** Vendor-reported numbers, promo pricing, and preview models
  were all flagged inline; treat every number here as directional and every price as
  perishable.
