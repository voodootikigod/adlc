# @adlc/model-router

Deterministic per-ticket model assignment (ADLC phase D1). No LLM calls.
Reads the ticket DAG and manifest ledger history, then emits tier + mode
for every ticket so the dispatcher knows which model to invoke and whether
to ladder.

## Usage

```
model-router [--tickets <path>] [--ticket <id>] [--floor <number>] [--root <dir>] [--json]
```

### Flags

| Flag | Default | Description |
|------|---------|-------------|
| `--tickets <path>` | `.adlc/tickets.json` | Path to the tickets file |
| `--ticket <id>` | — | Scope assignments and P3 findings to a single ticket id while preserving full-DAG CPM float |
| `--floor <n>` | `0.2` | Rail-density floor: a non-frontier-category ticket whose `railDensity` is below it is forced to frontier and raises a P3 finding (exit 2). It does not move the cheap/mid ladder start, which is a fixed `railDensity >= 0.5`. `n` must be greater than 0 and at most 1 — the range is `(0, 1]`. `0` is rejected with exit 1 because it would disable the P3 rail-density gate (every ticket would pass and unrailed tickets would leave frontier, #697). |
| `--root <dir>` | — | Opt-in repository root for assertion-weighted `behavioralRailDensity` (discounts missing or zero-assertion rail files; omitting `--root` preserves exact glob-ratio `railDensity`) |
| `--json` | off | Machine-readable JSON output (for orchestrators) |

## Output

### Human table (default)

Columns: `id`, `tier`, `mode`, `railDensity`, `float`, `reason`

```
id            tier        mode      railDensity  float   reason
---------------------------------------------------------------
AUTH-1        cheap       ladder    1.000        3       float=3 → ladder starting at 'cheap' (railDensity=1.000)
AUTH-2        frontier    direct    0.000        0       category 'spec' requires frontier model
```

### JSON (--json)

```json
{
  "assignments": [
    {
      "id": "AUTH-1",
      "tier": "cheap",
      "mode": "ladder",
      "budget": 200000,
      "railDensity": 1.0,
      "float": 3,
      "reason": "..."
    },
    {
      "id": "AUTH-3",
      "tier": "cheap",
      "mode": "direct",
      "budget": 50000,
      "railDensity": 1.0,
      "float": 0,
      "reason": "float=0 (critical path) → direct 'cheap' from prior data"
    }
  ],
  "p3Findings": [],
  "skippedLedger": []
}
```

Each assignment includes `budget` (the per-ticket token cap from `resolveBudget`: default `direct` tier budgets are `cheap: 50000`, `mid: 150000`, `frontier: 400000`; default `ladder` budgets are `cheap: 200000` [50k + 150k], `mid: 350000` [150k + 200k], `frontier: 400000` — always clamped at or below the `400000` frontier-direct ceiling unless overridden by an explicit positive numeric `ticket.budget`).

## Exit codes

| Code | Meaning |
|------|---------|
| `0` | All tickets assigned; gate passes |
| `1` | Operational error (bad tickets file, JSON parse error, cycle in DAG, or `--floor` outside `(0, 1]` — `0` is refused, not treated as "no minimum") |
| `2` | Gate fails: one or more non-frontier-category tickets have `railDensity < floor` |

## Assignment rules (ADLC D1)

### Rule 1: Frontier / Direct

Applies when:
- `ticket.category` is one of `contract`, `spec`, `architecture`
- OR `railDensity < floor` (a non-frontier-category ticket below the floor is also a P3 finding and triggers exit 2; a frontier-category ticket is routed here by its category alone and raises no finding)

Result: `tier=frontier`, `mode=direct`

Rationale: These tickets produce outputs that are hard to verify deterministically (contracts, specs) or where an escaped error is expensive to find. Only the frontier model is appropriate. Tickets below the rail-density floor are also sent here because the gates are insufficient to catch regeneration failures cheaply — this is surfaced as a P3 finding (the ticket is not railed enough to build cheaply).

### Rule 2: Direct (critical path)

Applies when: `float === 0` (ticket is on the critical path)

Result: `mode=direct`, `tier` = best-performing tier from prior data with >= 3 samples, else `mid`

Rationale: A failed attempt on a critical-path ticket delays the entire delivery. Skip the escalation ladder; go straight to the highest first-pass-rate tier.

### Rule 3: Ladder (has slack)

Applies when: `float > 0`

Result: `mode=ladder`, `tier` = `cheap` if `railDensity >= 0.5` else `mid`

Rationale: Retries on tickets with DAG float are absorbed by schedule slack with no wall-clock penalty. Start cheap; the escalation harness regenerates one tier up on gate failure, appending the known-dead-ends to the ticket context.

## Concepts

### Rail density

```
railDensity = min(1, rails.length / scope.length)   # 0 when rails or scope is absent/empty
```

A ticket with rails but **no scope** (missing or empty) has density **0**, not 1:
rails without a bounded scope are unbounded, and an unbounded ticket must not
be routed to the cheapest tier on the strength of a denominator that was never
measured (#698). Give the ticket a scope to route it cheap.

`rails` is the list of frozen paths that provide deterministic checks (test files, contract files). `scope` is the set of paths the ticket may touch. High density means most outputs are covered by fast, deterministic gates; errors are caught cheaply and regeneration is inexpensive.

Density of `0` (no rails) means there are no automated gates — any error escapes to humans. Such tickets are routed to `frontier`; a non-frontier-category one also triggers a P3 gate-fail finding (exit 2), while a `contract`/`spec`/`architecture` ticket is already frontier by category and raises none.

### DAG float (CPM)

Classic critical-path-method float from `computeFloat()` in `@adlc/core`. Float is the amount of time a ticket can slip without delaying the overall delivery (`makespan`). Tickets on the critical path have `float === 0`.

### Priors from the manifest ledger

`buildPriors` reads `.adlc/manifest.jsonl` and every valid segment under `.adlc/manifest.d/` (via `readManifestForest`), consuming both real manifest build entries (`gate: 'p4' | 'p4-build' | 'build'`, reading `data.tier`, `data.usage.tier`, or mapping concrete `data.model` / `data.usage.model` IDs via `modelToTier()`, `data.category` with ticket-store fallback, and boolean `data.firstPass`) and legacy `{ type: 'build', model, category, firstPass: boolean }` entries. Success rate per tier (and per tier + category when `>= 3` samples exist) is computed with Laplace smoothing:

```
rate = (passes + 1) / (n + 2)
```

For critical-path tickets (Rule 2), empirical priors activate once `>= 3` distinct build outcomes carrying `firstPass` accumulate in a `(tier, category)` bucket (e.g., from `@adlc/fleet` dispatches or explicit build recording). In interactive `--prompt-only` workflows where build outcomes are not logged, priors remain dormant and critical-path tickets default to `mid`.

Priors are advisory, unverified input read from the repository ledger (`buildPriors` deduplicates identical entries by canonical JSON so repeated identical lines count as one sample). They affect critical-path tier choice when `>= 3` distinct samples exist, but never feed `p3Findings` or alter the P3 gate verdict.

## ADLC phase

D1 — The cost dial: model routing.

model-router is the first decision in the D-series (Dispatch). It runs before fan-out (D2) and merge-forecast. Its output drives the dispatcher's `--tier` and `--mode` arguments.

Sibling tools:
- `fan-out` (D2) — uses the tier assignments to set parallelism budgets
- `flail-detector` — triggers escalation when a running job exceeds the failure threshold, consuming the `mode=ladder` assignments
- `rails-guard` — enforces that `rails` paths exist before allowing the build to start

## Core gaps

`@adlc/core` provides `activeTickets` to filter completed tickets (dropping them and
stripping edges to them so the remaining DAG stays valid) so finished tickets are not
assigned a model or gated. Everything else (`loadTickets`,
`computeFloat`, `readEntries`, `parseArgs`, `pass`, `gateFail`, `opError`,
`printJson`) is available in `@adlc/core`.
