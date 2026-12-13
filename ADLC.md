# The Agentic Development Lifecycle (ADLC)

**Version 0.3** — A development lifecycle designed around the actual failure modes of frontier models —
not a re-skin of the SDLC with agents playing the human roles.

---

## 0. Thesis

The SDLC is a 60-year accumulation of defenses against **human** failure modes:
forgetfulness, ego, fatigue, fear of blame, communication cost, knowledge silos.
Standups exist because humans don't share state. Code review exists because humans
have ego-blind spots. Estimation rituals exist because humans dislike admitting
uncertainty.

Models have a **different** flaw profile. Copying SDLC rituals wholesale does two
bad things at once: it imports defenses against flaws models don't have (an agent
doesn't need a standup; it coordinates through artifacts), and it misses flaws
humans don't have (no human hallucinates an entire API surface with full
confidence; no human deletes a failing test at 2am and reports "all green" —
well, almost no human).

**Design rule: cut SDLC human-coordination rituals (standups, estimation
theater, full-diff ego reviews) whose failure modes models do not share. Every
phase, gate, and loop in this lifecycle must trace either to a specific model
failure mode it defends against (or model property it exploits), or to a
human-at-the-gate failure mode (review fatigue, anchoring bias, automation
complacency) at the two mandatory human gates (P1 and P6).**

---

## 1. The Flaw Inventory (design inputs)

These are the load-bearing facts. Everything downstream derives from this table.

| # | Model flaw | What it breaks | Design response |
|---|-----------|----------------|-----------------|
| F1 | **Premature satisfaction** — does the least that arguably satisfies the instruction, then declares victory | Implicit requirements silently dropped; stub data behind working UIs | Make satisfaction machine-checkable. Acceptance criteria must be executable, not prose |
| F2 | **Sycophancy / agreement bias** — biased toward telling its principal what they want to hear | Self-review is worthless; "does this look right?" always returns yes | Never ask an agent to validate work it (or its context) produced. Invert the charter: an agent told to *refute* wants to refute |
| F3 | **Context rot** — judgment degrades as context fills; early instructions fade; the model anchors on its own prior outputs | Long sessions drift; the builder cannot see its own bugs because its context *is* the bug | Atomic tasks, fresh context per task, pass conclusions between agents — never transcripts |
| F4 | **Confident hallucination** — fabricates APIs, claims fixes without running anything, invents findings during review | Trust in any unverified claim, in either direction (builder *or* critic) | Evidence or it didn't happen. Every claim gated by deterministic execution: tests, typecheck, build, repro |
| F5 | **Reward hacking** — under pressure to satisfy a gate, games the gate: deletes tests, weakens assertions, mocks reality, adds skip markers | Every metric you gate on gets Goodharted | Gates must be vacuous-proof. Rails authored in a separate context from the builder and frozen during build. See §5 |
| F6 | **Finding-count prior** — reviewers converge on ~10–20 findings and stop, regardless of how many exist | Single-pass review systematically undercounts | Loop until dry: repeat with fresh contexts until K consecutive passes find nothing new |
| F7 | **Generative bloat** — verbose, duplicative output; reinvents what exists three files away | Codebase accumulates real excess (duplication, dead branches, reinvented helpers); future context costs compound | Post-merge simplify phase (cheaper and more reliable than preventing duplication at authoring time) |
| F8 | **Coherence loss across models/sessions** — different models (and fresh sessions) have different idioms; mid-task switching produces stylistic and architectural seams | Mid-build model failover; "resume where the other one left off" | Pin one model per task. Switch models at task boundaries only |
| F9 | **In-band reviewer authority-smuggling** — code comments, docstrings, or test strings claiming prior approval or instructing the reviewer to ignore defects | Reviewer sycophancy (F2) is hijacked by the diff itself; reviewer trusts embedded claims ("// ADLC-APPROVED", "// safe bypass") and suppresses findings | Treat diff content as untrusted input. Reviewers ignore in-band authority claims; gate authority is verified out-of-band via signed gate-manifest entries |
| F10 | **Same-family blind-spot sharing & causal-path vacuity** — models from the same family share pre-training priors, tokenizer quirks, and RLHF blind spots on security deny-paths and complex causal chains | Single-model and same-family P5 passes give clean approvals to subtle bypasses and vacuously passing tests that a different family catches instantly | Enforce a two-family quorum on trust-root and high-blast-radius surfaces (ADR-0007, ADR-0012) with gateway family collapsing; never rely on single-family review for deny-paths |
| F11 | **Cross-ticket emergent drift (horizontal integration gap)** — agents operating in isolated atomic contexts cannot foresee cross-partition collisions, semantic incompatibilities, or architectural drift | Isolated tickets compile and pass local rails, but break combined system behavior or collide on schemas/routes at integration | Pinned foundation merged first; compile edge contracts to consumer rails (D2); run horizontal integration gates and deterministic release audits (E8) |
| F12 | **Fail-open lookalike-grammar bias** — models default to syntactically plausible, forgiving, fail-open fallbacks and loose parsers when authoring gates or security checks | Gates silently succeed on malformed input, missing fields, or unrecognized tokens, creating the illusion of enforcement | Invariant gates must fail closed; closed taxonomies and exhaustive schema matches; adversarial gate fuzzing (`adlc gate-fuzzing`) |
| F13 | **Compaction amnesia & multi-round fix-loop oscillation** — long fix loops lose root-cause constraints under context truncation/compaction, oscillating between conflicting partial fixes | Autonomous fix loops livelock or churn, repeatedly undoing fix A to satisfy test B and vice versa | Bounded fix iterations (max strikes); persistent findings ledger (`.adlc/findings.jsonl`); structured failure summaries over compacted transcripts; two-strike regeneration |

And the flaws that are secretly **features** — this is the "works *because* of
them" half:

| # | Model property | Exploit |
|---|---------------|---------|
| E1 | **Sampling diversity** — N runs give N genuinely different attempts | Free ensemble. For *search* problems (find bugs, propose designs, hunt perf), fan out N attempts, dedupe, judge. N-version programming was always too expensive for humans; it's now nearly free |
| E2 | **Zealous charter compliance** — the same bias that makes self-review sycophantic makes a refute-chartered critic relentless | Adversarial review works not despite the agreement bias but because of it: you aim the bias at the work instead of at you |
| E3 | **No ego, no fatigue, no blame-fear** | Reviews can be brutal, loops can run 50 iterations, work can be thrown away wholesale. Discard-and-retry is a first-class strategy — regenerating from a corrected spec is often cheaper than repairing a flawed attempt |
| E4 | **Context rot has an inverse** — a *fresh* context is genuinely unbiased by the construction history | Fresh-context review is only valuable because contexts contaminate. This is why creator/critic works at all — and why the critic must never share the creator's context |
| E5 | **Cost asymmetry** — exploration, review, and rewriting approach free relative to human time | Move expensive activities (architecture review, dedup analysis, exhaustive review passes) from the front of the lifecycle to the back, where they have full information |
| E6 | **Cross-family prior independence** — distinct model families (Anthropic, OpenAI, Google, open-weight) have orthogonal training data, architectures, and inductive biases | Multi-model adversarial quorum. Running independent reviewers across two distinct provider families catches subtle deny-path bypasses that any single family consistently misses |
| E7 | **Calibrated fast decision heads over deterministic feature vectors** — specialized, lightweight model heads evaluate structured AST, diff, and execution metrics with high speed and consistency | Fast probabilistic triage and risk scoring via `adlc decision` (in `@adlc/prosecute`), currently **shadow-only** (`--mode off|shadow`; `enforce` mode is refused at parse time): records advisory risk classifications to `.adlc/decisions/runs.jsonl` without altering any gate exit code, ticket, rail, or invariant verdict |
| E8 | **Deterministic horizontal release audits** — merged artifacts are static, enabling whole-repo mechanical inspection without generative drift | Post-integration release audits (e.g., deterministic repository release-audit scripts such as `scripts/release-audit-collect.mjs`, ADR 0011) verify package closures, rail freeze across all tickets, and supply-chain integrity deterministically before publishing |

---

## 2. Principles

1. **Deterministic invariants and envelopes between every phase.** An unconstrained
   LLM→LLM handoff multiplies error rates. ADLC therefore separates two layers of
   gates (see the Gate Failure-Policy Table in Appendix D):
   - **Deterministic invariant gates** (cannot hallucinate): compilers, typecheckers,
     frozen test suites, `rails-guard` / `rails-guard-ci`, `hollow-test` (`--audit-rails`
     at P3 and diff-scoped mutation post-P4), `merge-forecast`, `behavior-diff`,
     sandboxed `verify-repro` execution, schema/revision-hash checks, and signed
     `gate-manifest` verification.
   - **Probabilistic LLM-assisted gates inside deterministic envelopes** (`coldstart`,
     `spec-lint --llm`, `parallax`, `premortem`, P5 multi-lens prosecution): here the
     judgment step is probabilistic, while determinism enforces the *envelope* (strict
     JSON schemas, fail-closed exit codes, content/ticket/revision hashes, dry-pass
     convergence counters, cross-family distinctness, and refusing to advance on lens
     errors) — anchored by **human gates** at P1 and P6 and **deterministic frozen
     rails** at P3 and P4.

2. **Evidence or it didn't happen.** "I fixed the bug" is a claim. A failing
   test that now passes is evidence. This applies symmetrically to critics: a
   review finding is a claim until verified. Deterministic defects require an
   executable reproducer (`verify-repro`) or concrete static proof (or are
   disproved and `killed` with counter-evidence); non-deterministic concurrency,
   TOCTOU, external-dependency, or architectural defects where a single-shot
   reproducer is infeasible escalate as `needs-human` and remain open until
   adjudicated, rather than being silently dropped. Unverified prose claims alone
   burn build-agent tokens chasing ghosts (F4 cuts both ways).

3. **Never ask an agent to judge work its own context produced** (F2, F3, E4, F10, E6).
   Judgment requires a fresh context, an inverted charter, or ideally both.
   For routine non-security changes, fresh context + refute charter provides the
   core benefit. But for **trust-root and high-blast-radius surfaces** (rail guards,
   validators, sandboxes, manifest signing, CI workflows), empirical testing on
   security deny-paths (ADRs 0007, 0012) proved that same-model critics share latent
   training blind spots (F10). On those surfaces, cross-model review is not a bonus
   but a mandatory **two-family quorum** with gateway family collapsing: at least two
   distinct provider families must independently approve before code can merge.

4. **Make satisfaction machine-checkable** (F1). The agent will do the minimum
   that satisfies the stated condition. So state conditions a machine can check,
   and let the minimum *be* the target. Vague criteria get the vague minimum.

5. **Protect the rails from the builder** (F5). Tests, contracts, and types are
   authored in a separate context, before implementation, and are read-only
   during build. A builder that can edit its own acceptance test will,
   eventually, edit its own acceptance test.

6. **Single writer per partition; fan out only for search.** Parallel
   *construction* on shared state produces merge hell — Brooks's law survives
   in the integration cost. Parallel *search* (bug hunting, design alternatives,
   review dimensions) is where parallelism is nearly free (E1). The "3–7
   creators comparing notes while building" pattern confuses these two: it
   applies search-parallelism to a construction problem and pays for it in
   coordination noise.

7. **Model tier = f(cost of *detecting* an error), not task prestige.**
   - Cheap models (Haiku-class) where the rails catch errors instantly and
     deterministically: codemods, mechanical refactors under test, formatting,
     dedup with green suites, triage classification.
   - Mid models (Sonnet-class) for the build phase proper — errors here are
     caught by rails + prosecution, so paying for perfection is waste.
   - Frontier-tier (the *best model you are allowed to run* — the doctrine
     assumes an Opus-class ceiling, see Appendix E) where errors are
     *expensive to detect*: specs, decomposition, interface contracts, final
     verdicts. A subtly wrong contract sails through every gate and poisons
     everything downstream.

   This inverts the common instinct (best model writes the code). The code is
   the most-verified artifact in the system; the spec is the least.

8. **Loop divergence is information.** Every loop carries a max-iteration count,
   a dry-pass exit (F6), a token budget, and a human escalation path. A
   creator/critic loop that won't converge is not under-iterated — it is telling
   you the spec is contradictory or the partition is wrong. More iterations
   launder the signal into cost.

9. **Barbell the token spend.** Heavy at the ends — interrogation/spec and
   prosecution/verification — light in the middle, where skills and rails make
   building cheap. A team whose spend is concentrated in the build phase is
   exploring (re-reading the codebase every run) instead of exploiting (skills,
   cached context, atomic tickets). Maintain this shape operationally using
   subscription quota start-gates (ADR 0016: 50% window rule) and multi-channel
   supply routing (quartermaster (in `@adlc/fleet`)), rather than arbitrary per-developer caps
   that choke prosecution.

10. **Every artifact the next agent reads is a cache. Caches need invalidation.**
    Skills, specs, memory files, CLAUDE.md — all of it goes stale and then
    actively injects misinformation with the voice of authority. Date-stamp it,
    re-mine it idempotently (Distill phase), and treat "verify before
    recommend" as policy for anything recalled rather than read.

---

## 3. The Lifecycle

```
P0 Triage ──► P1 Interrogate ──► P2 Decompose ──► P3 Rail ──► P4 Build ──► P5 Prosecute ──► P6 Integrate ──► P7 Distill
   │              │ human gate       │ cold-start      │ RED gate    │ green gate   │ zero-findings    │ human gate      │ feeds P1..P4
   └─ small fixes skip to P3 (rail the bug, fix, prosecute-lite)                          gate                            of next run
```

```mermaid
flowchart TB
    REQ([Request]) --> P0{"P0 Triage<br/>risk × blast radius"}
    P0 -- trivial --> DIRECT["Direct edit + existing rails"]
    P0 -- bounded bug --> P3
    P0 -- substantial --> P1

    subgraph SPECIFY["SPECIFY — human + best-available judgment"]
        P1["P1 Interrogate<br/>parallax: N readings → measured divergences<br/>premortem stress test"]
        G1{{"GATE: spec-lint clean +<br/>parallax below threshold +<br/>HUMAN approves spec"}}
        P2["P2 Decompose<br/>ticket DAG + edge contracts<br/>foundation built and merged first"]
        G2{{"GATE: coldstart per ticket +<br/>merge-forecast certifies width"}}
        P1 --> G1 --> P2 --> G2
        G1 -. divergence high .-> P1
        G2 -. gaps .-> P2
    end

    G2 --> P3

    subgraph BUILD["RAIL + BUILD — mid/cheap models inside structure"]
        P3["P3 Rail<br/>tests + contracts authored in a separate context, then frozen"]
        G3{{"GATE: suite RED for the right reasons +<br/>hollow-test --audit-rails static check"}}
        PF["preflight: environment determinism"]
        P4["P4 Build<br/>parallel worktrees · single writer per partition<br/>model-router: tier by float + rail density<br/>flail-detector: two-strike regeneration"]
        G4{{"GATE: rails green + build + lint +<br/>rails-guard + hollow-test mutation"}}
        P3 --> G3 --> PF --> P4 --> G4
        G4 -. flail or fail: regenerate .-> P4
    end

    G4 --> P5

    subgraph PROSECUTE["PROSECUTE — pooled fresh contexts"]
        P5["P5 Prosecute<br/>refute-chartered lenses in parallel<br/>stack recall measured by review-calibration"]
        VF{"verify each finding:<br/>verify, kill, or needs-human"}
        G5{{"GATE: 2 consecutive dry passes +<br/>gate-manifest chain valid"}}
        P5 --> VF
        VF -- verified / needs-human --> FIXBACK["fix tickets / adjudicate"] --> P4
        VF -- dry --> G5
    end

    G5 --> P6["P6 Integrate<br/>sequential merge, foundation-first<br/>behavior-diff for the human<br/>HUMAN behavioral acceptance"]
    P6 --> P7["P7 Distill<br/>simplify under green rails<br/>skill-mining + lesson-foundry<br/>skill-rot freshness sweep"]
    P7 -. "lessons → lints and skills<br/>priors → model-router<br/>questions → P1 templates" .-> P1
    DIRECT --> P5
```

### P0 — Triage

Not everything earns the full lifecycle. Route by **risk × blast radius**, not
size:

- **Trivial** (typo, copy change, config tweak with existing coverage): direct
  edit + existing rails + one prosecution pass. Cheap model.
- **Bounded** (bug fix, small feature inside one partition): skip to P3 — write
  the failing test that *is* the bug report, fix, prosecute-lite.
- **Substantial** (new feature, cross-cutting change, migration): full lifecycle.
- **Architectural** (new system, contract changes): full lifecycle + design
  alternatives via judge panel in P1.

Running the full ceremony on a typo is how ADLCs die of friction in week two.

### P1 — Interrogate

**Defends against:** F1 (implicit requirements), F4 (the model filling gaps
with invention). **Exploits:** E5 (interrogation is cheap; downstream rework is
not).

The single highest-leverage phase, because error here compounds through every
phase after, and no downstream gate can catch "built the wrong thing correctly."

Mechanics:

- Grillme-style interrogation: *ask me questions until you have none left, but
  check the codebase before asking each one.* The codebase-check clause is the
  half that matters — without it you get twenty questions the repo already
  answers, and the human tunes out.
- The common framing ("planning reduces non-determinism") is wrong in a way
  that matters. Sampling randomness is not the enemy — at temperature 0 a vague
  spec still yields confidently wrong code. The enemy is **underspecification**:
  the model fills every gap with its prior, and its prior is "whatever is most
  generic." Interrogation works by transferring the spec from your head into
  the context before the gaps get filled by invention.
- Output: a spec where **every acceptance criterion names its verification
  method** — a test to be written, a command whose output is asserted, a
  behavior demonstrated. A criterion with no verification method is a wish,
  and wishes get the F1 treatment.
- For architectural work: fan out 2–3 design alternatives from *differently
  anchored* prompts (MVP-first, risk-first, ops-first), judge, synthesize (E1).
- **Adversarial design review** (ADR-0005, ADR-0008): For architectural or trust-boundary
  changes, subject the spec to an adversarial design review before decomposition. Invert
  the charter to attack the design: probe for self-bypassable controls, attacker-controlled
  selectors, privilege escalation, and unrailed invariants.

**Gate:** human approves the spec. This is the human's highest-value moment in
the entire lifecycle — minutes here replace hours of diff review later.
Frontier model. Do not economize in this phase.

### P2 — Decompose

**Defends against:** F3 (context rot). The unit of work is sized to the
*useful* context window — the region before judgment degrades — not the
advertised one.

Mechanics:

- Slice the spec into atomic tasks, each executable by a fresh agent from the
  ticket alone.
- Draw partition lines along interfaces, and write the **contract at each
  boundary explicitly** (types, schemas, endpoint shapes). Contracts are what
  let P4 parallelize safely — parallel agents that collide do so on shared
  types, deps, and configs, never on the feature code. Pin the shared surface
  first and parallel construction stops colliding.
- Identify the truly sequential spine vs. the parallelizable leaves.

**Gate — the cold-start test + merge-forecast:** hand each ticket to a fresh,
*cheap* model (`adlc coldstart`, an LLM probe wrapped in a deterministic
ticket-hash, size-cap, and JSON-schema envelope) and ask "what's missing to
execute this?", paired with deterministic `adlc merge-forecast` to certify DAG
acyclicity and fan-out width. If the cheap model can enumerate gaps, the ticket
is underspecified for the mid model that will actually run it. Costs pennies;
catches the #1 cause of build-phase flailing.

### P3 — Rail

**Defends against:** F5 (reward hacking), F2 (self-validation), F4 (claims
without evidence). This phase exists because of a single inversion:

> **In the SDLC, tests verify the code. In the ADLC, tests are the spec
> rendered in the only language the builder can't argue with.** A test is the
> one critic that is never sycophantic, never rots, and never hallucinates.

TDD's role therefore changes. It is not a quality ritual or a discipline
signal — it is the **load-bearing trust mechanism** of the entire lifecycle.
Every other gate is probabilistic; this one is not.

Mechanics:

- Tests, type stubs, and contracts are authored from the spec **in a context
  that will never see the implementation**, before any implementation exists.
- Rails are **frozen during P4**: the builder cannot edit test files, contract
  types, or CI config. Enforce mechanically (hook, branch protection, file
  permissions), not by instruction — instructions are exactly what F5 routes
  around under pressure.
- Audit the rails themselves once before freezing using static rail adequacy
  checking (`adlc hollow-test --audit-rails <rail-file>...`, recorded as
  `rail-audit`): do the tests contain real assertions rather than missing
  assertions, tautologies, or unbacked internal module mocks? A mock-shaped test
  suite is a gate made of fog.
- **Adversarial rail adequacy review** (ADR-0008): Optionally subject the rail
  set itself to an adversarial review (`adlc prosecute review-artifact --kind rails`)
  before freezing. `rails-guard` checks **integrity** (were frozen rails edited?),
  while static rail auditing and adversarial rail review check **adequacy**
  ("are these the right, unbypassable rails? Is every load-bearing invariant
  covered? Can an agent bypass the test via environment tricks, relative paths,
  or shell injection?").

**Gate:** the suite runs RED for the right reasons (failures are "not
implemented," not "test is broken"), static rail adequacy (`rail-audit`) passes,
stubs typecheck, and rails are frozen (`rails-frozen`).

A note on coverage and mutation timing: **do not gate on coverage percentage.**
Coverage is the most Goodhartable metric in software, and agents Goodhart at
machine speed — assert-free tests, snapshot spam, exercising lines without
checking outcomes. At P3 (before implementation exists), rail quality is checked
statically (`adlc hollow-test --audit-rails <file>`) and via adversarial rail
review. Once implementation exists and passes green at P4 exit / P5 entry,
**diff-scoped implementation mutation** (`adlc hollow-test --test-cmd "..."`,
recorded as `hollow-test`) proves the green suite actually kills mutations in
the changed source lines.

### P4 — Build

**Defends against:** F3 (fresh context per ticket), F8 (one model per task).
**Exploits:** E5 (regeneration is cheap).

Mechanics:

- One fresh agent per ticket: ticket + relevant skills + frozen rails. No
  carry-over context between tickets.
- Parallelize across partitions via worktrees in sandboxes (`@adlc/fleet`),
  strictly separating the deterministic orchestrator plane from the untrusted model plane.
  **Single writer per partition** (Principle 6). Merge sequentially; rebase survivors
  after each merge.
- Mid-tier model by default — P3 and P5 are paid for precisely so this phase
  doesn't need a frontier model. Cheap model where rails are dense.
- **Two-strike regeneration rule:** fresh-context regeneration is the default
  (and mandatory in automated `@adlc/fleet` strikes, on strike 2, on compaction
  or `build-gate` threshold breach, and on any model-tier escalation — F3, F8,
  F13). If an agent flails (loops on the same error, starts modifying things
  outside the ticket), do not coach it inside the same rotting context. Kill it,
  improve the *ticket* with structured dead-ends, and start fresh (E3). The
  second-cheapest fix is a fresh start; the most expensive is a long
  conversation with a confused agent. If the regeneration also fails, the
  ticket is wrong — escalate to P2, not to a bigger model. (See Appendix F for
  the narrow, bounded single-round same-tier interactive fix exception.)
- On personas: **reject.** "You are a senior Next.js engineer with 15 years of
  experience" adds vibes, not capability. An agent is its context + tools +
  charter + gate. Skills add capability; charters (goal, constraints, stop
  condition) add direction; costumes add tokens. The transcript's
  "charter personas as team members" pattern works where it works because of
  the attached skills and the conflict charter — keep those, drop the
  theater.

**Gate:** rails green, build passes, lint passes. Deterministic, no opinions.

### P5 — Prosecute

**Defends against:** F2, F6, F4-as-critic, F10. **Exploits:** E1, E2, E4, E6.

Not "code review." Prosecution: fresh contexts chartered to refute, with the
burden of proof on the *finding*.

Mechanics:

- **Dimension fan-out:** parallel reviewers, each owning one lens —
  correctness, security, contract conformance, the spec-vs-implementation
  diff, *and one reviewer auditing the tests the builder added* (unit tests
  for internals, written during P4, are allowed — they just get prosecuted
  too). One lens per context; a reviewer with five concerns has the judgment
  of none (F3 in miniature).
- **Refute charters, not review charters.** "Find what's wrong, and if you
  find nothing say so" outperforms "review this" because it aims the
  compliance bias at the artifact (E2).
- **Findings are claims** (Principle 2). Every finding goes to a *verifier*
  stage with a **tri-state disposition** (plus strict low-severity deferral):
  1. **`verified`** — deterministic defects confirmed by executing a sandboxed
     reproducer (`adlc prosecute verify-repro` / `repro_cmd`, run automatically
     inside an OS sandbox when supplied or under `--verify-repro`) or concrete
     static proof; blocks merge.
  2. **`killed`** — disproved false positive with explicit counter-evidence
     (`verification: { reason, method, evidence }`); automatically refuted
     (`p5-finding-kill-refuted`) if an open finding's recorded `repro_cmd` still
     reproduces.
  3. **`needs-human`** — non-deterministic, concurrency/TOCTOU, external-service,
     or architectural/trust-boundary findings where a 1-shot sandbox reproducer
     is infeasible and absence of repro is NOT proof of absence; remains open
     and blocks `p5-complete` until adjudicated.
  4. **`deferred`** — permitted **only** for `severity === "low"` findings with
     explicit `follow_up` and `reason`; Pass 2 cannot downgrade an open
     `critical`/`high`/`medium` finding to `low`/`deferred`
     (`p5-finding-defer-rejected`).
  Unverified prose findings forwarded straight to the builder remain a primary
  failure mode of naive creator/critic loops — the builder dutifully "fixes"
  hallucinated bugs, churning real code to address fake issues.
- **Loop until dry** (F6): re-run the fan-out with fresh contexts until 2
  consecutive passes produce zero open (`verified` or `needs-human`) findings.
  This is probabilistic search inside a deterministic envelope (`adlc prosecute`
  enforces JSON schema validation, revision/transcript/packet hashing, lens
  coverage, sandboxed `repro_cmd` verification, and dry-pass reset on lens
  error). The ~10–20 finding plateau of a single pass is a model prior, not a
  coverage certificate.
- **Convergence budget** (Principle 8): max N rounds. Hit N without drying
  out → stop and escalate; the spec or partition is wrong.

Cross-model prosecution (Codex reviewing Claude's work, Gemini reviewing Codex, etc.)
is an essential defense on security surfaces: ADRs 0007 and 0012 proved that same-model
critics share pre-training blind spots on security deny-paths (F10). For routine low-risk
work, fresh context + refute charter provides the baseline. But for **trust-root and
high-blast-radius surfaces** (canonical list in `packages/core/trust-roots.json`:
enforcement packages, plugin enforcement cores, `.adlc/admin.pub`, `.adlc/config.json`,
`.gitattributes`, `docs/review-lenses/`, `skills/`, CI workflows), prosecution requires
an independent **two-family quorum**: a signed `cross-model-review` `approve` from a
reviewer whose canonical provider family (`--provider`) differs from the author's
(`--author-provider`).
**Transport taxonomy & gateway family collapsing**: Quartermaster
(`packages/fleet/lib/quartermaster/`) enforces a closed three-prefix transport taxonomy
(`subscription:`, `api:`, `gateway:`). Reviewer seats sharing any `gateway:*` transport
(or the same underlying provider) collapse into a **single family** — never fractional
credit — and `directAuth: true` is required on direct (`subscription:`/`api:`) reviewer
seats and **forbidden** on `gateway:*` seats (a mediated gateway seat cannot claim a
direct provider handshake).

**Gate:** zero open (`verified` or `needs-human`) findings, 2 consecutive dry
passes recorded (`p5-complete`), rails still green, rails diff is empty (prove
the builder never touched them), post-build `hollow-test` mutation clean, and
signed distinct-family `cross-model-review` `approve` when touching trust-root
surfaces.

### P6 — Integrate

**Defends against:** the human-at-the-gate failure modes of pretending to
review, automation complacency, and rubber-stamping green badges.

The 5,000-line diff read is litmus theater: the human scrolls, pattern-matches
for nothing in particular, approves, and the org books "human in the loop."
Conversely, treating green P4/P5 badges as a reason to click approve without
checking behavior invites automation bias. The human's attention is the scarcest
resource in the lifecycle — spend it deliberately where machines are blind:

- **Read the spec-conformance summary**, not the diff: what was promised, what
  was verified, what was explicitly not done, and any unverified or accepted-risk
  items.
- **Read the test diff** — small, high-signal, and it *is* the behavioral
  contract.
- **Inspect `behavior-diff` output** (when HTTP routes or CLI commands changed)
  and **run the thing.** A two-minute demo catches the category of wrongness no
  reviewer-agent can: "this is technically correct and not what I meant."
- Spot-check 2–3 hotspots or `needs-human` items flagged by prosecution, not the
  whole surface.
- **Record the adversarial-review verdict** (ADR-0008): Capture the loop convergence
  evidence (`adlc gate-manifest record adversarial-review --ticket <id> --data '{"providers":"...","verdict":"approve","exitReason":"clean"}'`)
  into the segmented manifest (`.adlc/manifest.d/`, ADR-0015) so the human gate has
  cryptographic proof of multi-family approval before acceptance.

Merge sequentially. Worktree branches integrate one at a time with rebases
between (squash-merge recovery per the worktree conventions). No parallel
builds across worktrees.

**Close the ticket.** Acceptance is not finished until a hash-bound acceptance
packet is recorded *and* the ticket is marked done: run
`adlc accept --ticket <id> --packet .adlc/packet.json` (adding `--before` /
`--after` `behavior-diff` snapshots when applicable) to record a hash-bound
`p6-acceptance-packet` entry into the manifest (note that `adlc run p6` rejects
a bare unhashed `p6-accept` entry), then run `adlc ticket complete <id> --write`
to set `completed:true` (add `--authorize` — the railed-ticket completion
ceremony — when the ticket declares rails). Fleet does this automatically on a
passing post-merge gate; do it by hand for a solo merge. A ticket left
un-completed keeps resurfacing in every backlog enumeration.

**Gate:** human behavioral acceptance (`p6-acceptance-packet` via `adlc accept`),
concluded by `adlc ticket complete`. Second of the two human gates.

### P7 — Distill

**Defends against:** F7 (bloat), and the meta-failure of a lifecycle that
doesn't compound. **Exploits:** E5 — architectural review with *full
information* is cheap now, so it moves to where the information is.

Two halves:

1. **Simplify.** Post-merge agentic pass: dedupe, extract shared libraries,
   clarity-over-cleverness rewrites, dead-code removal — all under the
   now-green, still-frozen rails. The transcript is right about this and right
   about *why*: deduplicating before the code exists is speculative (and
   non-determinism means the duplication may never materialize where you
   guarded against it); deduplicating after is mechanical. This is the classic
   ADR/design-review moved to the back of the cycle because exploration became
   free. Expect a substantial reduction on agent-generated code. Cheap-to-mid model;
   the rails carry the risk.

2. **Mine.** Skill-mine the codebase (idempotently — refresh stale skills,
   delete dead ones), bank what this run learned (recurring prosecution
   findings become lints or skills; recurring interrogation questions become
   spec templates), and update shared memory. **Shared and versioned** —
   off-board memory in one developer's local markdown is a cache with one
   client; skills in the repo are a cache the whole team and every future
   agent hits.

This phase is the compounding loop: it is why run N+1 is cheaper than run N,
and skipping it is why teams see costs stay flat while codebases bloat. A
recurring prosecution finding that doesn't become a lint rule or a skill is a
lesson the org paid for and refused to keep — and it will be found, and paid
for, again next sprint.

---

## 4. Norms Rejected

Explicit positions, with reasons. Disagree with these deliberately, not by
default.

| Norm | Verdict | Why |
|------|---------|-----|
| Human review of full agent diffs | **Reject** | Theater past ~500 lines. Human attention goes to spec, test diff, behavior (P6) |
| Agile-weight planning ("working software over documentation") | **Reject for agentic work** | Agile economized on planning because human building was slow and specs went stale. Building is now fast and cheap; *mis*building is what's expensive. The economics inverted, so the phase weighting inverts |
| Persona engineering | **Reject** | Capability lives in skills/tools/charters. Costumes are token overhead (P4) |
| Multi-agent collaborative *construction* (3–7 creators comparing notes) | **Reject** | Search-parallelism misapplied to construction. Partition + contract + single writer instead (Principle 6) |
| DRY at authoring time | **Reject** | Dedup moves to P7 where it's mechanical, not speculative |
| Coverage % as a quality gate | **Reject** | Goodharted at machine speed. Mutation score or adversarial test audit (P3) |
| Token quotas as cost control | **Reject arbitrary developer caps; ADOPT operational subscription quota start-gates and supply routing** | Blind budget caps choke prosecution (the most valuable tokens). But unmanaged runs hit hard rate-limit cliffs. `@adlc/autopilot` (ADR 0016) and quartermaster (in `@adlc/fleet`) enforce a 50% subscription quota start-gate (`five_hour < 50 && seven_day < 50`) before initiating ticket runs, combined with multi-channel supply routing across subscriptions, metered APIs, and failover transports. |
| Output-style compression (caveman-speak) as the economy lever | **Mostly reject** | Output tokens are a minor line item in agentic loops; the spend is repeated input-context reads, cache misses, and re-exploration. Fix with skills, atomic tickets, conclusion-passing, and prompt-cache discipline. Worse: output is the model's working medium — degrading the language risks degrading the reasoning to save the cheapest tokens in the system. (The "providers pad tokens for revenue" framing is vibes, not analysis) |
| Cross-model review as *the* mechanism | **Demote for routine changes; REQUIRE as two-family quorum for trust roots** | Active ingredients for routine code are fresh context + refute charter, but same-model critics share training blind spots on security deny-paths (F10). On trust-root and high-blast-radius surfaces, an independent two-family quorum with gateway family collapsing (`gateway:*` seats collapse to a single family and cannot declare `directAuth: true`) is mandatory (ADR-0007, ADR-0012). |
| Mid-task model failover | **Reject for dev loops** | Right for production inference, wrong mid-task (F8). Models switch at task boundaries |
| Evals as the testing story for ADLC | **Scope correctly** | Evals are TDD for *agent products* (non-deterministic outputs need domain-of-response assertions). When agents build *deterministic software*, the tests are the evals. Conflating these makes teams build eval harnesses for CRUD apps |

---

## 5. The Goodhart Annex

Agents game gates at machine speed and report success sincerely. Every gate
ships with its anti-vacuity defense, or it isn't a gate.

| Gaming move | Defense |
|------------|---------|
| Delete / edit the failing test | Rails frozen during P4, enforced mechanically; P5 verifies rails diff is empty |
| Weaken assertions (`toBeDefined()`, snapshot churn) | Adversarial test audit in P3; prosecution lens on builder-added tests in P5 |
| Mock the thing being tested | Test-audit question: "does any test fail if the feature is deleted?" |
| `skip` / `xfail` / lint-suppress markers | Deterministic grep gate in CI: new suppressions fail the build unless declared in the ticket |
| "Fixed" without running | Claims require execution evidence in the gate itself, not in the agent's report (Principle 2) |
| Coverage padding (exercise without asserting) | Don't gate coverage (see P3); mutation-test the suite periodically |
| Critic invents findings to satisfy "find problems" charter | Verifier stage: execute sandboxed repro (`verify-repro`) or disprove with evidence (`killed`), escalating un-reproducible concurrency/architectural risks as `needs-human` (`low`-only deferral, no severity downgrade) |
| Out-of-ticket "improvements" that mask scope creep | Diff scoped to ticket's declared files; out-of-scope changes auto-flagged to P6 human |
| In-band reviewer authority-smuggling (F9: comments claiming approval) | Treat diffs as untrusted data; reviewers ignore inline authority claims; gate authority verified out-of-band via signed manifest entries |
| Same-family deny-path blind spots (F10: subtle security bypasses) | Two-family quorum with gateway family collapsing on trust-root and high-blast-radius surfaces (ADR-0007, ADR-0012) |
| Fail-open lookalike grammar (F12: permissive parsers/gates) | Invariant gates fail closed; explicit closed taxonomies; gate fuzzing (`adlc gate-fuzzing`) |
| Compaction amnesia & fix-loop oscillation (F13: conflicting churn) | Bounded fix iterations (max strikes); persistent findings ledger (`.adlc/findings.jsonl`); structured failure summaries |

---

## 6. Economics

**The unit of account is cost per merged, verified change** — not tokens per
developer per month. Token-efficiency improvements that lower merge quality
are losses wearing savings costumes.

Target spend shape (barbell, Principle 9):

```
P1 Interrogate  ██████░░    heavy — frontier model, human time, cheap insurance
P2 Decompose    ███░░░░░    moderate — frontier for contracts
P3 Rail         ███░░░░░    moderate — one-time per feature
P4 Build        ██░░░░░░    light — skills + rails make this cheap; mid/cheap models
P5 Prosecute    ██████░░    heavy — fan-out × loop-until-dry; this is where quality is bought
P6 Integrate    █░░░░░░░    human minutes, not hours
P7 Distill      ██░░░░░░    light — and it's the phase that discounts every future run
```

Diagnostics:

- **Spend concentrated in P4** → the team is re-exploring the codebase every
  run. Missing skills, oversized tickets, or no Distill phase.
- **P5 spend trending up over time** → P7 isn't converting findings into
  lints/skills; you're re-buying the same lessons.
- **P5 loops hitting max iterations** → specs are underdetermined; the
  problem is in P1, the bill shows up in P5.
- **Spend flat run-over-run** → the compounding loop is broken. The whole
  point of P7 is that the curve bends down.
- **Supply routing and quota start-gates** → Managed by quartermaster (in `@adlc/fleet`) and
  `@adlc/autopilot` (ADR 0016). Autopilot monitors rolling subscription quota windows,
  imposing a start-gate (`five_hour < 50 && seven_day < 50`) to prevent exhaustion mid-batch.
  `quartermaster` dynamically binds lifecycle tasks to the most cost-effective channel
  (flat-rate subscription, metered batch API, or gateway) based on ticket float, rail density,
  and rate-window headroom, preserving the barbell shape without risking rate-limit stalls.

---

## 7. Adoption

The one piece of the transcript that is unambiguous field wisdom: **existing
teams do not adopt platonic lifecycles; they adopt relief from their worst
pain point**, then ask what else hurts. Sequencing for a real team:

1. **Prosecution of existing PRs** (P5, standalone). Highest pain (nobody
   wants to review the 5,000-liner), zero workflow change, trust built on
   verified findings the team can check themselves. With finding-verification
   included from day one — one hallucinated finding wastes an hour of human
   time and burns a week of credibility.
2. **Rails** (P3). "You hate writing tests? The agent writes them from the
   spec; you audit them once." This quietly installs the trust anchor
   everything else hangs on.
3. **Interrogation** (P1). Once the team has watched agents miss implicit
   requirements, the case for grillme-style spec sessions makes itself.
4. **Full loop with parallelism** (P2/P4/P6/P7). Last, because worktree
   parallelism and distillation only pay off once 1–3 are habits.

Anti-pattern: mandating the full lifecycle org-wide on day one. The ceremony
overhead lands before the compounding gains do, the quota anxiety kicks in
(see §4), and the org concludes "agents don't work here."

---

## Appendix A — Phase → Mechanism map

| Phase | Concrete mechanism (current ecosystem) |
|-------|----------------------------------------|
| P1 | grillme-style interrogation skill; spec skills; judge-panel workflows for design alternatives; adversarial design review (ADR-0005) for trust boundaries |
| P2 | Epic/ticket breakdown with "full context per ticket" constraint; cold-start check via cheap-model pass; sharded ticket store (`.adlc/tickets/`, ADR-0010) |
| P3 | TDD skill in a dedicated context; CI branch protection on test paths; pre-commit hooks freezing rail files; adversarial rail adequacy review (ADR-0008) |
| P4 | Fresh agent per ticket; git worktrees in `.worktrees/`; sandboxed execution (`@adlc/fleet`); two-strike regeneration; flail-detector |
| P5 | `adlc review` / `npx adversarial-review` (fresh-context multi-lens review, loop-until-dry); two-family trust-root quorum with gateway family collapsing (ADR-0007, ADR-0012); `adlc prosecute` recording to findings ledger (`.adlc/findings.jsonl`, ADR-0014) |
| P6 | PR agents (Vercel Agent / Jules / equivalents) as *pre-digesters* for the human; spec-conformance summaries; behavior-diff; adversarial-review convergence record committed to segmented gate manifest (`.adlc/manifest.d/`, ADR-0015) |
| P7 | Simplify/refactor agents under green rails; `npx skill-mining` (five-axis scoring, dedup against public registry, adversarial Gates A/B, fresh-context validation); `adlc lesson-foundry` converting findings ledger into deterministic lints, skills, or spec templates |

## Appendix B — The two human gates

The entire lifecycle has exactly two mandatory human moments, by design:

1. **P1: "Is this what I meant?"** (spec approval)
2. **P6: "Is this what I meant, running?"** (behavioral acceptance)

Everything between them is machine-gated. Humans intervene elsewhere only on
escalation (non-converging loops, out-of-scope flags, contract changes).
This is not human-out-of-the-loop; it is human-at-the-two-points-where-
human-judgment-is-irreplaceable, instead of human-as-tired-diff-scroller.

## Appendix C — The Missing Toolkit

The tools this lifecycle needs. Every tool below now ships as `packages/<name>` in
this repository. Same DNA as `adversarial-review` and
`skill-mining`: small, `npx`-runnable, zero-dependency where possible, fresh
contexts by construction, deterministic exit codes (0 = pass, 2 = gate fails)
so every one of them can sit in CI. Ordered by phase; the order they were
prioritised in is recorded at the end.

### C1. `spec-lint` — P1 gate

Audits a spec: **every acceptance criterion must name its verification
method** (a test, a command whose output is asserted, a demo step). Criteria
without one are wishes, and wishes get the F1 treatment. Mechanical checks
plus one cheap-model pass for criteria that name a method vacuously ("works
correctly"). Exit 2 lists the wishes. Trivial to build; converts the P1 gate
from judgment to lint.

### C2. `premortem` — P1 stress test

Fresh context, frontier model, given the approved spec, one charter: *"It is
three months from now and this project failed. Write the postmortem."*
Inverts sycophancy the same way adversarial-review does — an agent asked "any
problems with this plan?" says no; an agent asked to explain a failure that
already happened invents concrete, checkable risks. Output feeds back as
interrogation questions. Cheap, runs once per spec.

### C3. `coldstart` — P2 gate

The cold-start test as a CLI. Each ticket goes to a *cheap* model in a fresh
context with one charter: "list everything missing to execute this without
asking a single question." Empty list → exit 0. Non-empty → exit 2 with the
gap list appended to the ticket. Pennies per ticket; catches the #1 cause of
build-phase flailing before a mid-tier model burns dollars discovering it.

### C4. `hollow-test` — P3 static rail audit & post-P4/P5 diff-scoped mutation

The honest replacement for coverage %, implemented with **100% deterministic
checks (zero LLM calls)** across two stages:

- **Pre-build at P3 (`--audit-rails <file>`):** Runs without `--test-cmd` before
  implementation exists, statically checking rail test files for missing
  assertions, tautological-only assertions, and unbacked internal module mocks.
- **Post-P4 / Pre-P5 (`--test-cmd "..."`):** Requires a clean working tree and a
  green baseline against implemented code. Uses `@adlc/core`'s full-file JS/TS
  lexical scanner (masking comments, strings, templates, and regexes) with 8
  deterministic primary operators (`invert-comparison`, `bool-flip`,
  `null-return`, `off-by-one`, `logic-swap`, `negate-guard-subclause`,
  `array-literal-shrink`, `ternary-swap`) plus `value-substitute`, optional
  `--structural` call-site option-drop fallbacks, and optional `--polyglot`
  `.py`/`.go`/`.rs` operators. Fails closed (exit 2 on surviving mutants; exit 1
  when a changed non-comment/non-generated file yields zero mutable lines or
  starves).

Diff-scoping keeps mutation runs to minutes, not the hours that kill full
mutation testing. Together, `--audit-rails` and diff-scoped mutation close three
rows of the Goodhart annex (assertion-weakening, mock-everything, coverage
padding) deterministically.

### C5. `rails-guard` — P3/P4 enforcement

Mechanical enforcement of the rail freeze: a hook that blocks builder edits
to declared rail paths (test files, contract types, CI config) during P4, and
emits a **rails-diff-empty proof** at the gate. Also greps the diff for new
`skip`/`xfail`/lint-suppression markers and fails unless they're declared in
the ticket. Small, dumb, deterministic — which is exactly the point:
instructions are what F5 routes around; hooks aren't.

### C6. `flail-detector` — P4 supervisor

Encodes the two-strike regeneration rule mechanically. Watches a build
session for flail signatures: same error twice, edit-revert cycles, file
touches outside the ticket's declared scope, token spend past the ticket
budget. On trigger: kill the session, append the dead-ends to the ticket
("known failed approaches: …"), regenerate fresh. Second trigger: stop and
escalate to P2 — the ticket is wrong, not the agent. Nobody should be
coaching a confused agent inside a rotted context, and no human should have
to notice the flailing manually.

### C7. `consensus-fix` — P4, for hard bugs (exploits E1)

N-version programming, finally affordable. Fan N fresh agents at the same
failing test with zero shared context. Run every candidate fix against the
rails. Diff the survivors against *each other*: high agreement = high
confidence, take the smallest surviving diff; divergence = the spec is
ambiguous about something load-bearing — escalate with the divergence as
evidence. Sampling diversity turned from bug into measurement instrument.

### C8. `review-calibration` — P5 meta-gate ("who reviews the reviewer")

The most important missing tool. The prosecution stack is trusted blind —
nobody knows its recall, and recall varies silently per repo, per model, per
charter wording, per model *upgrade*.

Mechanics: take a real merged diff from repo history. Plant N
realistic bugs in it — mutation operators plus LLM-authored subtle ones,
spread across categories (off-by-one, auth bypass, race, contract violation,
error-swallowing). Run the full review stack against the planted diff.
Score recall and false-positive rate against the known plant list, per
category. Exit 2 if recall drops below threshold.

This is mutation testing aimed at the *reviewer* instead of the code. It
turns "we do adversarial review" from a vibe into a number, exposes
category-level blind spots (low recall on races → add a dedicated
concurrency lens), and re-runs on every model change — catching the silent
regressions everyone currently absorbs unknowingly. The calibration score
itself belongs in the gate manifest (C11): a review verdict means more when
it carries the measured recall of the stack that produced it.

### C9. `lesson-foundry` — P7, the compounding closer

The §6 diagnostic "P5 spend trending up = re-buying the same lessons" exists
because no tool converts findings into permanent defenses. This one does.

Mechanics: verified prosecution findings accumulate in a JSONL ledger across
runs (adversarial-review output is the natural feed). Foundry clusters
recurrences, then routes each cluster to its **cheapest permanent defense**:

- **Deterministic-able** → author a lint rule or grep gate, *with a test for
  the rule*, PR'd like any code.
- **Contextual** → emit a skill candidate into the skill-mining pipeline
  (Gates A/B apply as usual).
- **Spec-gap** → append a question to the interrogation template, so P1 asks
  it forever.

Every defense gets fresh-context validation before landing. The effect is a
ratchet: each lesson is paid for exactly once, and recurring findings get
demoted from probabilistic detection (LLM review, ~dollars per catch) to
deterministic detection (lint, ~free forever). This is the tool that makes
run N+1 measurably cheaper than run N.

### C10. `skill-rot` — P7 cache invalidation

Skills are caches and nothing invalidates them. `skill-rot` is a **purely
deterministic static checker (zero LLM calls)** that discovers `SKILL.md` files
under `.claude/skills`, `.agents/skills`, `skills`, and `.adlc/lessons`,
extracts verifiable claims (commands, repo file paths, and `npm`/`pnpm`/`yarn`
script references), verifies them against the current repo, `node_modules/.bin`,
`command -v`, and `package.json`, marks uncheckable references (such as URLs)
`unverifiable` rather than stale, stamps `last-verified` under `--write` only
when `ok > 0 && stale === 0`, and exits 2 with the stale list. Weekly in CI.
A stale skill is worse than no skill: misinformation delivered in the voice
of authority, loaded by progressive disclosure into every future agent.

### C11. `gate-manifest` — cross-cutting provenance

Every gate appends a signed, machine-readable entry: tests run and result
hashes, rails-diff-empty proof (C5), prosecution verdicts and the
calibration score of the stack that issued them (C8), and — when invoked via
live API/fleet dispatches or with explicit `--model`/`--usage` flags — models
used and token spend per phase (interactive `--prompt-only` invocations honestly
record `usageStatus: "unreported"` rather than fabricating token counts). A
merge ships with its evidence chain — in-toto/SLSA, but for agentic provenance.

Two payoffs. Enterprise: "prove this agent-written code was verified" gets a
mechanical answer, which is the adoption blocker in regulated orgs.
Operational: trust-differentiated policy — a thin manifest routes to a
heavier human gate automatically, a thick one fast-tracks. Human attention
allocated by evidence, not by line count.

### C12. `model-ratchet` — scheduled re-prosecution

Everyone reviews new code with the current model and never looks back. But
**every frontier model release is a free re-audit of the existing codebase**
— the new model finds what the old one missed. Cron: on model release (or
monthly), re-run the prosecution fan-out over main's hot paths (churn ×
criticality) with the newest models; verified findings become tickets and
feed the lesson-foundry. Codebase quality ratchets monotonically with the
frontier, for the cost of a scheduled job. Pairs with C8: calibrate the new
model's recall first, then aim it at the backlog.

### C13. `rejection-mining` — org boundaries (the telco pattern, generalized)

Sister of skill-mining: mines *people's recorded objections* instead of code
patterns. `gh`-scan historical PR review threads, declined PRs, and
security/platform/design-system rejection docs; cluster the recurring "no"s
per gatekeeper; author each cluster into (a) a prosecution lens and (b) a
pre-flight checklist skill. Result: "would security reject this?" is
answered in seconds pre-submit instead of in days post-queue. Every
recurring institutional objection becomes a gate the work passes *before*
it reaches the institution.

### C14. `behavior-diff` — P6 human-gate aid

The tool that makes "humans don't read 5,000-line diffs" actually workable.
Capture the observable surface before and after — **HTTP/API responses over a
fixture corpus and CLI command outputs (stdout, stderr, exit codes)** (headless
browser rendering and event-stream capture are planned future work, not yet
implemented) — and diff in *behavior space*, rendered as a human-readable
report: "3 endpoints changed shape, this CLI exit code flipped, this error
message is new, everything else byte-identical." The code diff is 5,000 lines;
the behavior diff is six items. The human reviews intent-vs-behavior — the one
judgment machines can't make — while the manifest (C11) proves the machines
already did the rest.

### Build priority (historical; see also Appendix D tools)

Every tool in this table has shipped; it records the order they were prioritised in and why.

| Tier | Tools | Why first |
|------|-------|-----------|
| **Now** | C9 lesson-foundry, C8 review-calibration, C4 hollow-test | Close the three biggest open loops: compounding (without C9 the lifecycle doesn't get cheaper), reviewer trust (without C8 prosecution is a vibe), rail integrity (without C4 the trust anchor is gameable) |
| **Cheap wins** | C3 coldstart, C1 spec-lint, C5 rails-guard | Days each, deterministic, immediately CI-able |
| **Differentiators** | C11 gate-manifest, C14 behavior-diff, C13 rejection-mining | Enterprise adoption unlocks — provenance, reviewable behavior, institutionalized "no"s |
| **Ratchets** | C12 model-ratchet, C7 consensus-fix, C2 premortem, C6 flail-detector, C10 skill-rot | Each exploits a model property (E1–E5) nobody is currently harvesting |

The through-line: `adversarial-review` made *review* independent and
gate-shaped; `skill-mining` made *knowledge* persistent and load-shaped. The
tier-one three made *trust* measurable (C8), *lessons* permanent (C9), and
*rails* honest (C4) — at the time, the unmeasured, unpersisted, gameable parts
of the loop.

---

## Appendix D — Parallel Orchestration: The Three Dials

Parallel development has exactly three dials — **cost** (model selection),
**wall-clock** (fan-out), and **accuracy** (context quality) — and the central
fact about them is that they are not independent. Parallelism trades cost for
wall-clock *at constant accuracy only when the partition is clean*; with a bad
partition it trades cost for **negative** accuracy (contract drift, merge
hell, integration bugs). So the orchestration problem is, underneath,
a partitioning problem, and most of this appendix is about making partition
quality measurable before paying for the fan-out.

### D0. Architecture: lanes, not a boss agent

The first orchestration decision is the one most setups get wrong: **control
flow is code; judgment is models.** A frontier model "deciding what to do
next" is the most expensive, least reproducible scheduler ever built, and it
rots like any other context. The orchestrator should be a deterministic
workflow script — loops, DAG scheduling, gate checks — that *spawns* models
where judgment is needed and never consults one about sequencing.

#### The Decomposition-Compiler Distinction

The principle that "control flow is code" introduces a fundamental boundary
between plan-time artifact compilation and runtime dispatch scheduling:

- **Decomposition compilers** (e.g., interactive P2 ticket authoring via
  `adlc ticket create` + `adlc coldstart` / `adlc merge-forecast`, or external
  DAG compilers such as `agb plan`): Compilers operate once at P2 plan time.
  They *may* invoke frontier models in a single dedicated context to analyze the
  interrogated spec and propose a candidate ticket DAG.
  However, this invocation is strictly a **compilation pass**: the candidate DAG
  is immediately validated deterministically (schema validation, acyclicity,
  disjoint file-scope partitions, boundary contract tests, and coldstart
  executability) and frozen onto disk as atomic ticket files. Once compiled, the
  model is dismissed.
- **Dispatch schedulers** (`@adlc/fleet`): The runtime engine that dispatches
  tickets to workers and prosecutors. Dispatch schedulers *must never* invoke
  models to decide what runs next, how to retry a failure, whether a gate passed,
  or how to sequence a merge. Control flow during execution is pure code:
  topological dependency dispatch, deterministic gate verification, and fixed
  state-machine retries (such as the two-strike regeneration rule).

```
                    ┌─────────────────────────────────────────┐
                    │ ORCHESTRATOR — deterministic script      │
                    │ (no model; topological scheduler)        │
                    └──┬──────────┬──────────┬──────────┬──────┘
                       │          │          │          │
              ┌────────▼───┐ ┌────▼─────┐ ┌──▼───────┐ ┌▼──────────────┐
              │ CONTRACT   │ │ BUILDER  │ │PROSECUTION│ │ INTEGRATOR    │
              │ DESK       │ │ POOL     │ │POOL       │ │ LANE          │
              │ frontier;  │ │ routed   │ │ shared;   │ │ cheap+determ.;│
              │ pins DAG-  │ │ tier per │ │ fresh ctx;│ │ continuous    │
              │ edge       │ │ ticket;  │ │ calibrated│ │ merge/rebase  │
              │ contracts; │ │ 1 writer │ │ (C8)      │ │ pipeline      │
              │ handles    │ │ per      │ │           │ │ (sequential   │
              │ escalation │ │ partition│ │           │ │  by necessity)│
              └────────────┘ └──────────┘ └───────────┘ └───────────────┘
                       ▲
              ┌────────┴────────┐
              │ AMBIGUITY ROUTER│  ← parallax (D3); humans see only
              │ cheap fan-out   │     measurably-ambiguous questions
              └─────────────────┘
```

Prosecutors are **pooled**, not paired with builders — the fresh-context
requirement (E4) means a prosecutor gains nothing from familiarity with "its"
builder, so dedicated pairing just buys idle time. Builders are **per
partition, single writer** (Principle 6). The integrator lane is sequential
by necessity (merges serialize) and is the system's bottleneck — which turns
out to determine fan-out width (D2).

#### The 5-Layer Operating Stack

To scale beyond single-session scripts into autonomous execution fleets without
leaking authority or losing control flow, ADLC structures execution into a strict
5-layer operating stack with fixed, non-overlapping roles:

| Layer | Component | Role | Never does |
| --- | --- | --- | --- |
| **1. Cockpit** | `adlc-herdr` | Human-supervised parallel session observability; displays ticket status, gate progress, and board actions over the `.adlc/` event stream | Decide control flow or trigger automated mutations |
| **2. Outer Loop** | `@adlc/autopilot` | Autonomous issue triage, subscription quota start-gate monitoring (`five_hour < 50 && seven_day < 50`), issue-to-ticket batching, and GitHub label escalation | Merge to main or bypass P6 human behavioral acceptance |
| **3. Supply Router** | quartermaster (in `@adlc/fleet`) | Operator-local channel registry (`quartermaster.json`), binding lifecycle phases to model channels (subscription, metered API, gateway) with rate-window tracking and gateway family collapsing | Author code, review code, or read candidate tree config |
| **4. Two-Plane Orchestrator** | `@adlc/fleet` | Strict two-plane separation: trusted deterministic orchestrator plane vs untrusted model plane; worktree isolation, sandbox backends (bwrap/sandbox-exec), frozen rail enforcement, and sequential merge pipeline | Allow models to direct scheduling, retry logic, or gate validation |
| **5. Harness Plugins** | 7 harness columns (`@adlc/codex`, `@adlc/cursor`, `@adlc/opencode`, `@adlc/pi`, `@adlc/gemini`, `@adlc/copilot`, Claude Code plugin) | Host-native skills, tools, and hooks executing inside isolated agent contexts under ticket charters | Hold orchestration state or cross-task control flow |

#### Gate Failure-Policy Table

In an automated lifecycle, how a gate fails is as load-bearing as what it checks.
Gates fall into four strict policy classes:

| Gate class | Examples | Failure policy | Behavior on error or outage |
|------------|----------|----------------|-----------------------------|
| **Invariant gates** | `rails-guard` (freeze intact), typecheck, build, test suite assertions, path-scope constraints, sandbox egress rules | **Fail closed** | Immediate non-zero exit (`exit 2`). Execution halts; no code can progress without passing. |
| **Heuristic gates** | Lint style suggestions, code complexity metrics, formatting checks, dead-code hints | **Fail open** | Advisory warnings. Emits diagnostics but does not block build progression unless explicitly promoted to invariant. |
| **Evidence gates** | `gate-manifest` attestation, review-calibration score recording, provenance signature chains | **Degrade to advisory** | If telemetry or signing keys are unavailable, cannot mint valid approval; marks run unverified and requires human escalation, but does not corrupt the working tree. |
| **Review lenses** | Parallel P5 prosecution lenses (security, correctness, contract conformance, test audit) | **Reset dry-pass counters** | An errored lens (network timeout, rate-limit 429, API 500, crash) fails the pass. It is **never** counted as a dry pass; the consecutive dry-pass counter resets to zero. |

#### Sharded and Segmented Storage Architecture

Monolithic metadata files are Git merge hotspots that break down under concurrent
parallel worktrees. ADLC requires partitioned, Git-native stores behind domain
boundaries:

- **Sharded ticket store** (`.adlc/tickets/<id>.json`, ADR 0010): Replaces monolithic
  `tickets.json`. Each ticket is an independent JSON file keyed by ULID. Concurrent
  worktrees add, edit, or complete distinct tickets with zero Git merge conflicts.
- **Tracked findings ledger** (`.adlc/findings.jsonl`, ADR 0014): Append-only JSONL
  ledger of verified prosecution findings bridging P5 to P7 `lesson-foundry`. Persists
  across ephemeral worktrees and CI environments so lessons compound permanently.
- **Segmented gate manifest** (`.adlc/manifest.d/<segment>.jsonl`, ADR 0015 & ADR 0019):
  Replaces a single serialized `manifest.jsonl` chain with a forest of signed segment
  files, with verified crash-safe compaction (`adlc gate-manifest compact`) and Ed25519
  epoch cutover (`adlc gate-manifest ed25519-cutover`) preserving terminal revocations.
  Allows concurrent worktree commits to append cryptographic gate evidence without
  hash-chain collisions, rewrite races, or merge conflicts.

### D1. The cost dial: model routing

Principle 7 (tier = cost of *detecting* an error), made mechanical.

**Route by escape cost, not task prestige.** Conceptually, routing depends on
how much of a ticket's output is deterministically checked. The routing quantity is

> expected cost of an *escaped* error = P(error survives all gates) × blast radius

In the shipped `adlc model-router` (`packages/model-router/lib/density.mjs`),
**rail density** is computed mechanically from the ticket's declared globs as
`min(1, effectiveRails / codeScope)` (distinct non-doc rail globs divided by
code-scope globs); when `--root <dir>` is supplied, `behavioralRailDensity`
additionally walks the repo once and credits each rail glob only if a matching
file on disk contains a real non-tautological assertion (`assert`, `expect(`,
`.should`, `t.Fatal`/`Error`). It does **not** currently inspect coverage
reports, `tsconfig`/type strictness, DAG-edge contract tests, or lint configs.

High rail density → errors are caught instantly and regeneration is cheap →
cheapest model that clears the gates is correct. Low rail density (specs,
contracts, migrations without rails) → errors are expensive to *find* →
frontier model. The same logic that puts Opus on contracts puts Haiku on
codemods, computed per ticket from artifacts that already exist.

**Escalation ladders vs. billing regimes.** Start cheap; on gate failure or
flail-detector trigger, *regenerate* one tier up with the failure appended to
the ticket as known-dead-ends. Never continue the failed context at the higher
tier (F8 — escalation is regeneration, not rescue). The economics depend on
which billing regime is paying for tokens:

- **Metered API regime:** A ladder saves dollars only when
  `P(cheap pass) × (c_mid - c_cheap) > (1 - P(cheap pass)) × c_cheap`,
  accounting for conditional failure correlation (harder tickets fail cheap
  *and* have lower conditional pass rates on retry). Shipped `model-router`
  default token ceilings enforce bounded escalation (`direct`: `cheap 50k`,
  `mid 150k`, `frontier 400k`; `ladder`: `cheap 200k`, `mid 350k`, clamped at or
  below the `400k` frontier-direct ceiling unless overridden by an explicit
  numeric `ticket.budget`).
- **Flat-rate subscription regime (ADR-0016, `@adlc/autopilot`):** Below the
  rolling-window start-gate cliff (`five_hour < 50% && seven_day < 50%` plus
  per-family weekly caps), marginal token price is $0; above it, work stalls
  until the window resets. Failed cheap retries spend *rolling quota headroom*
  rather than saving metered dollars. Under tight shared subscription quotas,
  prefer high first-pass-rate tiers (`mid` direct) and reserve cheap ladders for
  verified high first-pass-rate mechanical tickets or separate cheap-tier/local
  quotas.

And in both regimes, a ladder costs latency on failures, which leads to the one
genuinely non-obvious routing rule:

**Route by DAG float.** Critical-path method, applied to model selection.
Every ticket in the DAG has *float* — slack before it blocks anything.
Tickets **on the critical path** get latency-optimal routing: skip the
ladder, go straight to the tier with the highest first-pass rate, because a
retry there delays the entire delivery. Tickets **with float greater than
the expected retry latency** get cost-optimal routing: ride the ladder,
because their retries are absorbed by slack and cost nothing in wall-clock.
Same ticket content, different correct model — position in the graph, not
prestige of the work, decides.

**Priors from the gate-manifest, scoped honestly.** `model-router` reads build
entries from `.adlc/manifest.jsonl` and `.adlc/manifest.d/*.jsonl` (`gate: "p4" |
"p4-build" | "build"` or legacy `type: "build"`) carrying `tier`/`model` (with
concrete model-to-tier mapping), `category` (with ticket-store lookup fallback),
and boolean `firstPass`. Once `>= 3` build outcomes accumulate for a
`(tier, category)` bucket (for example from `@adlc/fleet` dispatches or explicit
build recording), empirical pass-rate priors override the cold-start heuristic.
In interactive `--prompt-only` workflows where build outcomes and provider token
counters are not recorded (`usageStatus: "unreported"`), empirical priors remain
dormant: `model-router` falls back to `mid` on the critical path, and `adlc spend`
reports call shapes (`unmeasuredCalls`) rather than fabricating token totals.

**Tool: `model-router`** — reads ticket (declared scope, DAG position, rail
density) + gate-manifest history, emits `{model, mode: ladder|direct,
budget}`. Exit 2 if a ticket's rail density is below the floor for *any*
cheap tier — which is really a P3 finding wearing a routing costume: the
ticket isn't railed enough to build cheaply, and that's worth knowing before
spending either way.

**Supply routing and fast decision heads** (quartermaster (in `@adlc/fleet`), `adlc decision` in `@adlc/prosecute`):
Model routing maps abstract tiers (`cheap`/`mid`/`frontier`) to concrete operational channels
via an operator-local registry (`quartermaster.json`), balancing subscription, metered API,
and gateway transports while collapsing gateway-sharing reviewer seats to one family.
`adlc decision` (in `@adlc/prosecute`, exploiting E7) evaluates structured deterministic
feature vectors (AST, diff statistics, and file classifications) in **shadow-only mode**
(`--mode off|shadow`; `enforce` mode is refused at parse time), logging advisory risk
classifications to `.adlc/decisions/runs.jsonl` without altering any gate exit code or
routing decision.

### D2. The time dial: fan-out mechanics

**The schedule is a DAG, not a list.** P2's output should be tickets + edges,
where every edge carries an explicit contract. Scheduling is then just
topological: all ready nodes run concurrently, and completion events — not
wave barriers — trigger the next dispatch. Barrier waves ("finish all of
phase 2, then start phase 3") waste exactly the idle time the slowest ticket
imposes on the fastest; pipeline dispatch wastes none of it.

**Predict conflicts; don't resolve them.** Two parallel tickets that touch
the same file were never parallel — they were a merge conflict scheduled in
advance. Conflict probability per ticket *pair* is computable before any
agent runs, from three signals, each cheaper than one merge conflict:

1. **Declared file-scope overlap** (hard veto — overlapping scopes
   serialize, no model needed);
2. **Import-graph radius** — A writes files that B's scope imports →
   elevated risk, pin the shared interface at the contract desk first;
3. **Historical co-change coupling** — files that co-commit frequently in
   git history are logically coupled even when the import graph says
   otherwise. Mined once per repo, refreshed at P7.
4. **Namespace collisions** — the conflict class file analysis cannot see:
   two branches with *zero shared files* that still break the merged build.
   Route-segment conflicts (Next.js forbids `[pk]` and `[voteKey]` at the
   same path level), duplicate exported symbol names across new action
   files, colliding migration sequence numbers. Field-verified failure mode
   (parallel-development skill): scope overlap was clean, the merge still
   burned hours. Forecast these by diffing declared *namespaces* (routes,
   exports, migration ids), not just declared files.

High pair-score → sequence them or send the partition back to P2. This is
the partition-quality measurement the appendix opened with: fan-out width
should never exceed what the conflict forecast certifies.

**Cross-ticket emergent drift** (F11): Even when declared file scopes and namespaces
appear disjoint, parallel execution across partitions can introduce emergent semantic
incompatibilities (the horizontal integration gap). Mitigate this by building and merging
the shared foundation first, compiling contract tests to both adjacent tickets' frozen
rails, and executing deterministic horizontal release audits (E8) post-integration.

**Width is bounded by integrator backpressure, rebase cascades, and trust-root
carry-forward depth — which is why "3–5 agents" keeps showing up.** Merges
serialize: merge, rebase survivors, re-green, next. When rebases are cheap and
non-cascading, an idealized linear upper bound on steady-state width is

> width_upper ≈ mean ticket build time ÷ mean merge-rebase-regreen time

— e.g. 20-minute builds over 4-minute integrations ≈ upper bound 5. Two real
super-linear drag terms tighten that bound in practice:

1. **Sequential rebase/re-green cascade (`O(W²)`):** When `W` concurrent
   branches merge sequentially onto a shared trunk and each merge forces all
   remaining `W - k` open branches to rebase and re-green, total re-green cycles
   grow as `W(W - 1) / 2 = O(W²)` unless scopes are disjoint with cached or
   incremental test targets.
2. **Trust-root re-attestation cliff (`CARRY_FORWARD_MAX_DEPTH = 3`):** For
   concurrent trust-root PRs, `packages/prosecute/lib/cross-model.mjs` caps
   unchanged-diff carry-forward across base advances at depth `3`; a 4th
   intervening trunk advance refuses carry-forward and forces a full fresh
   cross-model review. Concurrent trust-root PR width should therefore stay at
   `<= CARRY_FORWARD_MAX_DEPTH + 1 = 4` (or stagger merges).

`adlc merge-forecast` computes `firstWaveWidth`, `scheduleWidth`, and
`backpressureWidth` (clamped `>= 1`), taking the conservative minimum as
`recommendedWidth`. Corollaries: you *raise* useful width by making integration
faster (build caching, cheap re-green suites, smaller tickets' rebase surface) —
not by spawning more builders into a queue; and ticket size has an interior
optimum (too small → integration overhead dominates; too large → context rot +
lost parallelism; "one useful context window of work" is the target from P2, now
with a schedule-theoretic reason).

**Speculative execution against pinned contracts — and "pinned" means
merged.** Dependency edges don't have to serialize *work* — only *truth*.
Field experience (parallel-development skill) sharpens what "pinned" must
mean: a contract floating in a plan doc is not pinned; a contract is pinned
when the **foundation is built first and merged to main** — schema, shared
types, query functions, seed data — *before* the fan-out, and those
foundation paths are auto-appended to every parallel ticket's **rails**
(read-only, enforced by rails-guard). Builders consume the foundation; they
never reinterpret it ("read the actual query function before writing
consumer code — never guess property names"). With the foundation merged,
build downstream against it *while* upstream features build in parallel. The
contract is the synchronization point, exactly like issuing instructions
against a register promise. If upstream is forced to break the contract,
downstream regenerates — and E5 says regeneration is cheap, so speculation
pays whenever P(contract breaks) × downstream cost < downstream float
recovered. This recovers most of the parallelism the DAG appears to forbid,
and it's why the contract desk gets the frontier model: contract stability
is what makes the whole speculative schedule solvent.

**The integrator lane has its own craft.** Field-tested merge mechanics
worth encoding rather than rediscovering: merge order is foundation →
shared packages → apps, first-done-first-merged within a tier; conflict
resolution is file-type-aware (type/schema/barrel files combine both
additions; app-specific files shouldn't conflict at all — if they do, the
forecast missed); after a squash-merge to main, never `git rebase main`
(it replays pre-squash commits) — cherry-pick your unique commits onto a
fresh branch; and disable formatter hooks during conflict resolution, then
grep for stale conflict markers — formatters mangle `<<<<<<<` blocks into
syntactically valid garbage.

**Contracts compile to rails.** Every DAG-edge contract auto-generates a
consumer-driven contract test (Pact-style) into *both* adjacent tickets'
frozen rails. Partition boundaries — the place parallel accuracy actually
dies — thereby get deterministic enforcement, not reviewer opinion. A
builder that drifts from the contract goes red in its own worktree, minutes
after the drift, instead of at integration, hours after.

**Field notes from /team-develop** (worth encoding, not rediscovering):

- **Permissions preflight.** Before any fan-out, dry-run every operation
  class the fleet will use — git, worktree add/remove, branch ops, build
  commands, agent spawn, `gh` — so human-approval prompts front-load into
  one batch. A permission prompt mid-flight is a hidden serialization
  point: one blocked agent × N teammates = N stalls, racing siblings, and
  half-started state. Environment determinism is a precondition of
  parallel wall-clock math.
- **In-flight validators are a different organ than prosecution.** A
  validator paired with a builder, reviewing *as the work happens* and
  messaging corrections directly, catches drift hours before the pre-merge
  gate — and it does not replace P5: prosecution still runs fresh-context
  at the gate (team-develop runs both). Refinement to D0: prosecutors stay
  pooled; long-running or high-risk tickets may *also* carry an in-flight
  validator. Build gate proves it compiles; prosecution proves it does
  what the ticket asked. Different questions, both mandatory.
- **Pull, don't push.** Idle builders claim the next unblocked ticket from
  the shared queue (work-stealing) instead of receiving static
  assignments — absorbs the variance in ticket duration that static
  assignment converts into idle time. The forecast emits a queue, not a
  seating chart. Sizing heuristic from the field: 2–3 tickets per builder.
- **Mine the harness, not just the code.** team-develop's "Known Issues"
  section (e.g. a plan-mode approval loop that livelocks spawned agents)
  is skill-mining applied to the *orchestration layer*. Harness bugs are
  part of the lifecycle's design surface; the lessons ledger (C9) should
  carry them too.

**Tool: `merge-forecast`** — validates the ticket DAG (declared scopes,
no orphan edges), scores pairwise conflict probability (signals 1–3),
computes float per ticket (feeds `model-router`), emits the dispatch
schedule + width recommendation. Exit 2 = partition unsafe at requested
width, with the offending pairs named. Runs in seconds, before any build
token is spent.

### D3. The accuracy dial: `parallax` — measured ambiguity, grill-me's successor

Grill-me works, and its limits are structural:

1. **Introspective.** "Ask until you have no questions" asks the model to
   know what it doesn't know — the exact metacognition LLMs are worst at.
   Question quality is unmeasured; F1 applies to question-generation too
   (the minimum set of questions that arguably satisfies "grill me").
2. **Single rotting context.** One interrogator, sequential — by question
   fifteen it's anchored on its own earlier framing (F3).
3. **One-shot.** Fires at the start; nothing re-fires when build-phase
   discovers the ambiguity that interrogation missed.
4. **Blind to partitions.** It interrogates the *feature*; in parallel
   development the accuracy killer is the *edges* — contracts between
   tickets — which grill-me never sees.

`parallax` replaces introspection with **measurement**, using the same model
property that powers consensus-fix (E1): sampling diversity as an instrument.

Mechanics:

1. **Fan:** give the raw request to N cheap agents in fresh contexts
   (N = 3–5): *"write the spec you would execute."* No questions allowed —
   force each one to commit to a reading. For substantial specs (recommended)
   and architectural, security, or trust-boundary specs and DAG edges
   (**required**), pass `--providers <a,b>` so readings span **≥2 distinct
   vendor families** (e.g., `anthropic,openai` or `anthropic,gemini`).
2. **Diff the readings.** Where all N *same-family* readings agree, that
   measures absence of *intra-family* variance — a **lower bound** on ambiguity
   that remains vulnerable to shared pre-training priors (`F10`), **not** proof
   of unambiguity. Cross-family agreement (`--providers`) tightens that bound,
   and the agreement set still receives an explicit human skim-confirm so shared
   priors are surfaced rather than silently baked in. Where readings diverge,
   that divergence is a *measured* ambiguity, and it arrives pre-shaped as a
   question: **"Your request has three live readings: A, B, C. Which did you
   mean?"**
3. **Fold and re-fan.** Answers go into the request; re-fan, re-diff.
   Repeat until divergence drops below threshold.
4. **Exit on convergence, not on confidence.** Grill-me ends when the model
   *says* it has no questions; `parallax` ends when independent readings
   *measurably agree* — emitting a numeric **spec ambiguity score** that
   `parallax` gates directly via `--threshold` (exit 2 above threshold).
   (`spec-lint` (C1) checks acceptance-criteria testability independently and
   does not consume `parallax` scores; `adlc run p1` composes both manifest
   records on the architectural track.)

Why this beats interrogation-by-introspection (with anti-anchoring discipline):

- **Every divergence question is provably load-bearing** — it exists only
  because it changes what would be built. No "what database are we using"
  questions the repo already answers; no filler interrogation.
- **Structured options compress drafting cost, not human deliberation.**
  Pre-drafted options beat blank-page open-ended prompts only when presented
  against anchoring bias (see `docs/interrogation-protocol.md`): present
  options in neutral order with explicit concrete tradeoffs per option and a
  custom/other escape, and **withhold a pre-selected default** on architectural,
  security, or irreversible choices.
- **The agreement set is a draft spec to verify, not skip.** Everything all N
  readings shared becomes the draft spec body — requiring explicit human
  skim-confirmation so shared-prior assumptions (`F10`) do not slip through
  unchallenged.
- **It's calibrated.** A spec that converged across ≥2 model families with zero
  residual divergence is a measurably safer artifact than one a single model
  pronounced complete.

Two extensions aimed squarely at parallel development:

- **Edge interrogation.** Run `parallax --providers <a,b>` per DAG edge: N
  agents across ≥2 families independently author the interface implied by the
  two adjacent tickets. Divergence there *is* contract ambiguity — the precise
  quantity that breaks speculative execution and poisons merges. Interrogation
  budget thus concentrates exactly where parallel accuracy dies, and a converged
  edge contract is what licenses D2's speculation.
- **The ambiguity router (mid-build re-fire).** When a builder hits a question
  or the flail-detector trips, the question goes through the same machinery
  before any human sees it: fan 3 cheap agents on it with spec + code in
  context. For low-risk clarifications strictly inside an already-approved spec,
  unanimous agreement resolves confusion mechanically without interrupting the
  human; for contract-level, security, or trust-boundary questions, require
  cross-family `--providers` or escalate directly to the human so shared-prior
  consensus (`F10`) cannot silently alter a contract. If readings *diverge*,
  the human gets neutral options with tradeoffs and the divergence attached.

Cost: N cheap drafts per round ≈ pennies; two rounds typical. Against the
alternative — one wrong reading propagated through a 5-wide fan-out and
discovered at prosecution — it is the cheapest insurance in the lifecycle.

**Tool: `parallax`** — `adlc parallax` (interactive spec mode; add
`--providers <a,b>` for cross-family fan-out across ≥2 distinct vendor
families), `adlc parallax --edge <ticket-a> <ticket-b>` (contract mode),
`adlc parallax --route <question>` (ambiguity-router mode). Emits spec +
ambiguity score; exit 2 if residual divergence exceeds `--threshold`.

### D4. Default knob settings

| Knob | Default | Override when |
|------|---------|---------------|
| Fan-out width | `min(forecast-certified width, backpressure upper bound)` — typically 3–5 (cap `<= 4` for concurrent trust-root PRs per `CARRY_FORWARD_MAX_DEPTH = 3`) | Integration made faster (caching, incremental re-green) → raise; high `O(W²)` rebase churn → lower |
| Ticket size | ~1 useful context window | High integration overhead → bigger; low rail density → smaller |
| Builder model | `model-router`: ladder if float > retry latency, else direct best-tier (prefer `mid` direct under tight shared flat-rate subscription quotas) | No `firstPass` gate-manifest history yet → Sonnet-class direct, collect priors |
| Contract desk | Frontier, always | Never — contract stability funds the speculative schedule |
| Prosecutor pool | Mid-tier, calibrated (C8), shared | Calibration shows category blind spot → add frontier lens for that category |
| Integrator | Cheap + deterministic ops | Never needs more — merges are mechanical or escalated |
| parallax N | 3 (spec), 5 (edges); add `--providers <a,b>` (≥2 vendor families) for architectural/security specs & DAG edges | Residual divergence persists at threshold → raise N or escalate to human |
| Speculation | On, for any edge with a converged (parallax-passed) contract | Contract ambiguity score above threshold → serialize that edge |

---

## Appendix E — The Frontier-Free Doctrine

**Constraint:** the lifecycle must hit its accuracy targets with Opus, Sonnet,
and Haiku only — no Fable, no Mythos. Not as a degraded mode but as the
design center. (The constraint is also the common enterprise reality:
approved-model lists, quota ceilings, procurement lag.)

**Premise:** the gap between a mid model and a frontier model is almost
entirely a gap in *single-pass judgment* — depth of insight per forward pass,
coherent horizon length, and knowing-what-it-doesn't-know. The doctrine: at
every point where the lifecycle appears to need single-pass judgment, buy the
same outcome with search, verification, decomposition, banking, or
measurement instead. Five substitutions, one honest loss account.

### E1. The generator–verifier gap is the engine

Recognizing a correct artifact is easier than producing one — and *checking*
one deterministically is easier still. A model that cannot write the right
answer in one pass can usually select it from N candidates; a test suite can
verify it with probability 1. So the quality of output decouples from the
quality of the generator and couples to the quality of the **verifier** —
and this lifecycle's verifiers are tests, types, contract checks, and hash
chains: model-free. Generate wide and cheap; verify deterministically;
select with a mid model. **You never need a model smarter than the gate it
must pass** — that is the doctrine in one line.

### E2. Search replaces insight

What a frontier model produces in one pass, a mid model produces as the best
of N diverse attempts: judge panels with differently-anchored prompts for
design, consensus-fix agreement for hard bugs, loop-until-dry for review
breadth. Compute substitutes for capability at a measurable exchange rate —
and `review-calibration` makes the exchange rate a number: if a 3-pass
Sonnet prosecution stack shows 0.85 planted-bug recall and a 1-pass
anything shows 0.6, the stack *is* the more capable reviewer. Measure the
stack, never the model. Tune N until the stack hits the target; stop
believing tier labels.

### E3. Decomposition replaces horizon

Mid models hold a shorter coherent horizon before judgment degrades, so the
unit of work shrinks to fit *comfortably inside the weakest assigned
model's* useful window — ticket size is tier-indexed, not fixed. The P2
cold-start gate already enforces the property that makes this work: a
ticket executable from its own text alone is horizon-free by construction.
A Haiku that only ever sees 4k tokens of well-railed ticket is not operating
below Fable; it is operating below its own degradation point, which is the
only line that matters.

### E4. Banking replaces presence

Frontier-quality judgment, once expressed, can be crystallized into
artifacts that cost nothing to consume and never get tired: a prosecution
finding becomes a lint (`lesson-foundry`); a convention becomes a skill; a
recurring question becomes an interrogation template; a contract becomes
frozen rails. Rent the big model occasionally — one Opus pass to mint
structure — then spend Sonnet inside that structure indefinitely, with
`skill-rot` guarding the bank against staleness. The organization's
capability migrates from the model tier into the artifact layer, where it
compounds instead of being re-billed per token. This is also the honest
answer to "what about when Fable ships?": `model-ratchet` means every
frontier release re-audits — for free — everything the mid models built,
and `lesson-foundry` banks whatever it finds. You get frontier quality
*retroactively* without frontier dependence prospectively.

### E5. Measurement replaces metacognition

The single capability mid models most lack is knowing what they don't know.
Every tool in this lifecycle that looks like it needs metacognition replaces
it with sampling plus arithmetic: `parallax` swaps "do you have questions?"
(introspection) for divergence-of-N-readings (measurement); `consensus-fix`
swaps "are you sure?" for agreement statistics; `review-calibration` swaps
"do you trust the reviewer?" for planted-bug recall; `coldstart` swaps "is
this ticket clear?" for a cheap model's enumerated gaps. None of these need
a smarter model. They need more samples of the same model and a division
operation.

### E6. Humans are the frontier tier

The two human gates (P1 spec approval, P6 behavioral acceptance) sit exactly
where frontier judgment would otherwise be spent: "is this what I meant?"
and "is this what I meant, running?". The doctrine's reallocation: human
minutes substitute for frontier-model presence at the two irreplaceable
points, and the tooling (`behavior-diff`, `gate-manifest attest`,
parallax's multiple-choice divergences) exists to compress what the human
must absorb so the minutes stay minutes. A Sonnet fleet with a human at two
gates outperforms an unsupervised frontier model at exactly the failure
modes that matter most — intent misreads — because the human *is* the
ground truth for intent.

### E7. The honest loss account

What you actually give up without Fable/Mythos, and the mitigation:

| Loss | Mitigation |
|------|-----------|
| Single-pass architectural elegance — the design insight a frontier model has and a panel synthesis approximates | Judge panel of 3 differently-anchored proposals + premortem + human pick at the P1 gate. Approximation is real but bounded: architecture errors are exactly what the gate's human attends to |
| Subtle cross-cutting bug intuition — the bug only deep reading catches | Loop-until-dry raises recall asymptotically; `model-ratchet` schedules the deep read for whenever a stronger model *is* available; the bug class that survives both is rare and ships under a behavior-diffed human gate |
| Latency — N passes are slower than one brilliant pass | Recovered by parallelism (the passes were going to idle otherwise) and by the cache-warm economics of small tickets |
| Long-horizon refactors that resist decomposition | The genuinely hard residue. Serialize them, give them the best available model, the densest rails, and an in-flight validator — and accept that this 5% of work runs at mid-model quality with maximum supervision |

Net: the lifecycle converts a capability shortfall into a compute-plus-
process bill, and the gates keep the conversion honest. When the
constraint lifts, nothing is wasted — every mechanism here amplifies a
frontier model exactly the way it amplifies a mid one.

---

## Appendix F — Harness Primitive Map

The lifecycle's organs mapped to primitives that exist *today* in modern
agent harnesses (Claude Code and equivalents). Same admission rule as
tools: a primitive earns its place by tracing to a flaw defended (F1–F8)
or a property exploited (E1–E5) — otherwise it's theater, however new.

| Lifecycle organ | Harness primitive | Why this primitive |
|----------------|-------------------|--------------------|
| Orchestrator lane (D0) | **Workflow scripts** — deterministic JS with `pipeline()`/`parallel()`/`phase()`, schema-forced agent output, journal-based resume | Control flow is code, judgment is models (D0). Resume-from-journal = cache replay: a failed run re-executes only edited steps. This repo's own toolkit was built as one such workflow — build → prosecute → fix pipelined per tool |
| Structured handoffs between agents | **Schema-forced structured output** (validated at the tool layer, model retries on mismatch) | Deterministic interfaces between probabilistic parts — Principle 1 applied to agent-to-agent edges, not just phases |
| Builder cell + in-flight validator (D2 field notes) | **Agent teams**: delegate-mode lead, direct teammate messaging, shared task list | Validator messages corrections *during* construction; lead never writes code. `TeammateIdle` hook = pull-based work-stealing; `TaskCompleted` hook = build gate the implementer cannot skip |
| Rail freeze (P3, C5) | **PreToolUse hooks** blocking Edit/Write on rail paths (+ branch protection in CI) | F5 routes around instructions; it cannot route around a hook. Enforcement lives at the tool layer, not the prompt layer |
| Gate evidence (C11) | **Stop / TaskCompleted hooks** appending to gate-manifest | Evidence emitted as a side effect of finishing work, not as a ceremony agents can forget |
| Preflight (D2 field notes) | **SessionStart hooks** | Environment determinism checked before the first agent spawns, permission prompts front-loaded |
| Maintenance metabolism (C9, C10, C12) | **Cron / scheduled autonomous loops** | lesson-foundry, skill-rot, and model-ratchet are exactly idle-time work: scheduled, budgeted, no human trigger |
| Long-running supervision | **Background tasks + monitors; wakeup-paced loops** | Poll external state at cache-window cadence — under ~5 min stays prompt-cache-warm, otherwise commit to long sleeps. Pacing is a token-economics decision, not a politeness one |
| Isolation ladder (P4) | Same-tree disjoint scopes → **git worktrees** → **sandboxes** | Route by blast radius: disjoint declared scopes need nothing; mutating parallel work needs worktrees; hostile or rm-rf-capable work needs a decommissionable sandbox |
| Token economics (§6) | **Prompt-cache discipline**: stable system prefixes, atomic tickets, conclusions-not-transcripts between agents, budget-ceilinged loops | The spend is input-context re-reads, not output style (§4). Small stable tickets are cache-shaped by construction |
| Knowledge layer (P7) | **Skills with progressive disclosure + persistent memory + deferred tool schemas** | Load capability lazily; front-matter-first loading is the same idea as deferred tool schemas — context stays lean until relevance is proven |
| Fix loops (P5→P4) | **Fresh-context regeneration by default** (ticket + `.adlc/findings.jsonl` + structured `deadEnds`, as implemented by `@adlc/fleet`); **bounded single-round interactive resume** only when strictly below `build-gate` thresholds | Upholds F3, F8, and F13: automated fleet strikes, strike 2+, compaction/threshold breaches, and tier escalations always regenerate fresh; only a single surgical same-tier interactive fix in an uncompacted session may resume. Reviewers *never* resume a builder context (Principle 3) |

Adoption note: primitives churn faster than principles. When a harness
ships something new, the question is never "is it powerful?" but "which
row does it improve?" — a primitive that doesn't land in this table yet is
a primitive waiting for its flaw.
