# ADLC Tool Conventions — READ BEFORE BUILDING

Every tool in `packages/` follows these rules. They are the contract that
makes independently built tools feel like one product.

## Layout

```
packages/<name>/
├── package.json        # see template below
├── bin/<name>.mjs      # CLI entry — thin: parse args, call lib, exit
├── lib/*.mjs           # logic — pure functions wherever possible
├── test/*.test.mjs     # node:test — MUST pass offline (no network, no API keys)
└── README.md           # what it does, usage, exit codes, ADLC phase it serves
```

package.json template:

```json
{
  "name": "@adlc/<name>",
  "version": "0.1.0",
  "type": "module",
  "bin": { "<name>": "./bin/<name>.mjs" },
  "scripts": { "test": "node --test test/*.test.mjs" },
  "engines": { "node": ">=18" },
  "license": "MIT"
}
```

## Hard rules

1. **Zero external runtime dependencies.** Node 18+ built-ins and internal
   `@adlc/*` workspace packages only. Import internal workspace packages by
   their `@adlc/*` package specifier (e.g. `import { … } from '@adlc/core'`) and
   declare every direct workspace dependency in `package.json` — never use
   relative cross-package paths like `../../core/index.mjs`.
2. **Shared helpers live in core.** When a second package needs a helper,
   promote it into `packages/core/` and import it from there: never keep a
   copy, and never re-implement something core already exports. An addition
   to core ships with a test in `packages/core/test/` and a declaration in
   `packages/core/index.d.ts`, and adds no runtime dependency to core.
   Dependencies form a strict acyclic DAG: `@adlc/tickets` is the leaf (no
   workspace deps), `@adlc/core` depends only on `@adlc/tickets`, and
   higher-layer enforcement, runtime, and orchestration packages
   (`@adlc/gate-manifest`, `@adlc/hook-engine`, `@adlc/fleet`, `@adlc/autopilot`,
   etc.) import only lower-layer `@adlc/*` packages. A helper that needs a
   higher-layer package is promoted into that layer instead, on the same terms.

   **A defect in a core primitive is fixed in core**, not worked around
   locally: a local patch leaves every other caller broken. Worked example —
   #1005: `fence()`'s delimiter was forgeable by the content it fenced. It
   was patched locally in `@adlc/autopilot`, and seventeen other call sites
   kept the defect until it was fixed in core. A core defect fix ships a
   regression test in `packages/core/test/` and names the issue it closes.
3. **Scope discipline.** Write ONLY inside your own `packages/<name>/`.
   Never touch other packages, ADLC.md, root files, or `.adlc/`. The one
   exception is a helper promotion under rule 2, made as its own change,
   which touches core and the packages that drop their copy.
4. **Exit codes:** 0 = gate passes · 1 = operational error (bad input,
   missing binary, network) · 2 = gate fails. Use `pass/gateFail/opError`
   from core. CI gating depends on this.
5. **`--prompt-only` on every LLM-backed tool.** Print the exact prompt(s)
   and exit 0 — the tool must be usable with zero API keys (paste into any
   harness). Use `promptOnly()` from core. The one exception is an input the
   tool can prove unauditable before any prompt exists (coldstart: a ticket
   whose serialization exceeds the fenced cap, so the model could only see a
   prefix): print the gap on stderr, emit no prompt, record nothing, exit 2.
   A truncated prompt that exits 0 would let an operator certify text they
   never saw.
6. **`--json` flag** on every tool: machine-readable output for
   orchestrators (in addition to default human-readable output).
7. **Tests run offline and leave no trace.** Test pure logic with fixtures;
   use `mkdtempSync` temp dirs (and init scratch git repos inside them when
   git behavior is under test); always clean up. NEVER call LLM providers
   in tests.
8. **Never mutate the user's working tree without a flag.** Tools that
   write (e.g. `--write`, `--append`) default to dry-run reporting.
   Mutation-testing tools must restore files in a `finally` block and
   refuse to run on a dirty tree.
9. **Error handling:** no silent swallowing. Operational failures →
   `opError` with a clear message. Partial data (e.g. skipped ledger
   lines) → surface in output.
10. **File size:** keep production `.mjs` files under `bin/` and `lib/` under 400 lines; split `lib/` by concern.
11. **README is part of the tool.** Usage examples, every flag, exit code
    semantics, which ADLC phase (P0–P7 / D1–D3) it serves, and its
    relationship to sibling tools.

## Producer→consumer round-trip tests (gated artifacts)

**Rule: any tool that WRITES an artifact a gate VALIDATES must own a test that runs
the tool's REAL output through the REAL gate** — not a re-encoding of the gate's
rule, the actual gate binary/script on the actual committed diff.

Worked example (#104, originally targeting legacy `.adlc/tickets.json`, now
sharded under `.adlc/tickets/`): `ticket-prune` (the PRODUCER) tombstones a shipped ticket
by adding `completed: true` to the ticket store, and `scripts/rails-guard-ci.mjs`
(the CONSUMER gate) exempts *exactly* an add-only `completed: true` on a rails-less
base ticket. The two predicates were encoded INDEPENDENTLY, in different packages,
with no shared test — so `ticket-prune --write` could emit a PR the very gate it
exists to satisfy would DENY (it rewrote a pre-existing `completed: false` → `true`,
a mutation the add-only gate rejects). Only cross-model review, reasoning across both
files, caught it. A deterministic round-trip test would have caught it for free.

How to write one (see `packages/fleet/test/ticket-prune/roundtrip.test.mjs` and
`packages/fleet/test/ticket-sync/roundtrip.test.mjs`):

1. In a `mkdtempSync` scratch git repo, commit a base, branch, and run the REAL
   producer (`ticket-prune --write` / ticket-sync `pull --write`) so it writes its
   ACTUAL output.
2. Commit that diff, then run the REAL consumer (`node scripts/rails-guard-ci.mjs
   main`) as a subprocess and assert its exit code (0 = accepted, 2 = denied).
3. Cover BOTH directions: the accepted case (real output merges) AND that anything
   the producer REFUSES corresponds to a case the gate DENIES.

The **requirement** is the round-trip pattern itself, and it is enforced by **review**.
As a backstop, `scripts/test/roundtrip-coverage.test.mjs` is a **best-effort heuristic
tripwire**, NOT a formal proof: it lexically scans `packages/*/` for genuine
ticket-store writers (both sharded `.adlc/tickets/` writers and legacy `.adlc/tickets.json`
spellings gated on a `{ tickets }` envelope write)
and FAILS if any lacks a test that BOTH names `rails-guard-ci` AND spawns a subprocess.
It catches the common in-repo spellings; a fully-indirected writer (path assembled by a
helper in another file, exotic serialization, a wrapper that hides the primitive) can
still evade a text scan — so do not treat a green tripwire as proof the pattern was
followed. A new gated-artifact producer must add its round-trip test (and, if it writes
a *different* gated artifact, extend that scan); reviewers must still verify the pattern
is present rather than relying on the tripwire alone.

## Shared data (read via core, never reinvent)

- Tickets: sharded `.adlc/tickets/` (`packages/tickets/schemas/ticket.schema.json`,
  with legacy 1.x `.adlc/tickets.json` fallback) — `loadTickets()` from `@adlc/core`
  or `@adlc/tickets`.
- Ledgers: `.adlc/<name>.jsonl` (and segmented `.adlc/manifest.d/*.jsonl` forest per
  ADR-0015 & ADR-0019) — `appendEntry/readEntries`. Well-known:
  `manifest` (gate entries), `findings` (prosecution findings:
  `{ ts, tool, file, line, category, severity, desc, verdict }`).
- Foundation rails: tickets may carry `rails` paths — these are read-only
  to builders; tools that check or enforce this read them from the ticket.

## CLI shape

```
<name> [verb] [--flags]
```

Common flags where applicable: `--base <ref>` (git base, default HEAD),
`--ticket-store <path>` (default `.adlc/tickets/`, legacy alias `--tickets <path>`),
`--json`, `--prompt-only`, `--n <int>` (fan width), `--tier cheap|mid|frontier`.
