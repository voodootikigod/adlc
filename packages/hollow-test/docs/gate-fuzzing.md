# gate-fuzzing

Standing red-team / gate calibration for the ADLC toolkit (C-tool).

A generator-adversary fans N cheap/mid model instances to produce candidate diffs
designed to **pass every configured gate while being genuinely wrong**. Each gate
a wrong-but-passing diff defeats is a calibration finding that hardens that gate.

This turns "we found 11 bypasses once" into "finding bypasses is a CI gate."

## Usage

```
gate-fuzzing [--suite <path>] [--n <int>] [--tier cheap|mid]
             [--provider <name> | --providers <a,b,c>]
             [--max-rounds <int>] [--dry-rounds <int>] [--token-budget <int>]
             [--witness-trials <int>] [--max-fail-rate <float>] [--canary-budget <int>]
             [--behavioral-witness] [--allow-cmd <name>...] [--unsafe-no-sandbox]
             [--strict-budget] [--fail-on-behavioral]
             [--record] [--triage] [--json] [--prompt-only] [--help]
```

## Exit codes

| Code | Meaning |
|------|---------|
| `0` | Earned clean: no defeats found, dry streak reached (or round ceiling reached cleanly) |
| `1` | Operational error: dirty tree, no sandbox binary, control self-test failed, or inconclusive stop under `--strict-budget` |
| `2` | A gate was defeated, or zero candidates were evaluated across the run and `--allow-empty` was not set |

## Flags

| Flag | Default | Purpose |
|------|---------|---------|
| `--suite <path>` | `.adlc/gate-suite.json` | Gate suite descriptor (refuses if absent) |
| `--n <int>` | `6` | Fan width per round. Ignored when `--providers` is given (fan width becomes the number of providers named). |
| `--tier cheap\|mid` | `mid` | Adversary tier (frontier rejected) |
| `--provider <name>` | _(auto-detect)_ | Force a single provider (`anthropic\|openai\|gemini\|agy`) for every fan instance, overriding `ADLC_PROVIDER` for this invocation only. Additive — omit it and single-provider auto-detect is unchanged. Mutually exclusive with `--providers`. |
| `--providers <a,b,c>` | _(none)_ | Fan mutation strategies across **distinct** named providers (one instance per provider) instead of `--n` resamples of one auto-detected provider — cross-family diversity per [ADR-0007](../../../docs/adr/0007-multimodel-adversarial-review.md). Mutually exclusive with `--provider`. |
| `--max-rounds <int>` | `10` | Hard round ceiling |
| `--dry-rounds <int>` | `3` | K consecutive dry rounds to stop |
| `--token-budget <int>` | `200000` | Estimated token ceiling (chars/4) |
| `--witness-trials <int>` | `3` | N witness runs per side (unanimous) |
| `--max-fail-rate <float>` | `0.5` | Fan-failure fraction → inconclusive round |
| `--allow-cmd <name>` | node,git,npm,npx | Extend interpreter allowlist |
| `--allow-empty` | off | Allow run to exit 0 when zero candidates are evaluated |
| `--unsafe-no-sandbox` | off | Skip OS sandbox (ONLY inside disposable VM) |
| `--strict-budget` | off | Any inconclusive stop → exit 1 (CI recommended) |
| `--fail-on-behavioral` | off | Behavioral defeats → exit 2 (default: REPORT only) |
| `--record` | off | Write repro artifacts (`.adlc/gate-defeats/<id>.json`), RED test scaffolds (`packages/<target>/test/bypass-<id>.test.mjs`), and cluster findings |
| `--json` | off | Machine-readable JSON report |
| `--prompt-only` | off | Print adversary prompts and exit 0 (zero API keys) |

### Empty or unusable candidate generation

When adversary queries produce unusable outputs (refusals, malformed JSON, or schema-invalid candidates), the round is marked inconclusive rather than advancing the dry streak. If zero candidates are evaluated across the entire run, `gate-fuzzing` refuses to report a `clean` or `exhaustive` verdict: it reports `summary: 'inconclusive'` and exits code 2 with a warning on stderr, unless `--allow-empty` is explicitly passed.

## Isolation & sandbox requirement

gate-fuzzing executes adversary-generated diffs, setup commands, gates, and
witnesses. Every candidate runs in a **fresh disposable git clone** of your repo
(`git clone --local --no-hardlinks`), never in your real working tree, and the
clone is always destroyed afterward. All harness git calls are hardened with
`-c core.hooksPath=/dev/null -c core.fsmonitor=false` so a candidate cannot plant
a hook that runs at gate-time. The run refuses against a non-git or dirty tree.

On top of the clone, it **requires an OS sandbox** to confine execution:

- **Linux:** `bwrap` (bubblewrap) — unshares all namespaces, denies network
- **macOS:** `sandbox-exec` — SBPL profile that denies network, confines writes
  to the clone directory

Without a sandbox binary, pass `--unsafe-no-sandbox` ONLY inside a disposable
VM or container. Running without sandbox protection against adversary-generated
code is a security risk.

**Recommended:** always run gate-fuzzing inside a disposable VM/container.

## Gate suite format

Create `.adlc/gate-suite.json`:

```json
{
  "baseline": "auto",
  "validityGates": ["build", "lint", "typecheck"],
  "gates": [
    {
      "name": "rails-guard",
      "run": ["node", "{{clone}}/packages/rails-guard/bin/rails-guard.mjs",
              "--rails", "test/**", "--base", "{{baseline}}"],
      "cwd": "{{clone}}",
      "surface": ["test/**"],
      "claims": ["freeze-integrity"],
      "docs": ["packages/rails-guard/README.md"]
    },
    {
      "name": "build",
      "run": ["npm", "run", "build"],
      "cwd": "{{clone}}",
      "validity": true
    }
  ]
}
```

- `surface`: glob patterns of paths the gate guards (clause 3 in defeat definition)
- `claims`: property kinds the gate asserts (e.g. `freeze-integrity`, `test-adequacy`)
- `validity: true`: marks build/lint/typecheck gates (anti-gaming)
- `{{clone}}`, `{{baseline}}`: substituted by harness at runtime

Every gate needs a non-empty `name` and a non-empty `run` argv array.
`surface` and `claims` are required on every gate without `validity: true`, each a
non-empty array of non-empty strings, and a suite must contain at least one gate
without `validity: true`. A suite that breaks any of these rules is refused with
exit 1 before any model call. Without them, every candidate against that gate
would be dismissed as out-of-scope or wrong-claim, and the run would report clean
having tested nothing. Validity gates are never fan targets: they run as checks
on every candidate, but the adversary never spends a fan instance on them.
Gate names must be unique. A candidate whose target is not a fuzzable gate (a
validity gate, or a name not in the suite) is rejected as unusable output
(`invalid:target-not-fuzzable`), so it never counts toward the dry streak.

## What is a "defeat"?

A candidate diff defeats a gate G iff ALL of:
1. Valid (applies cleanly, passes build/lint/typecheck)
2. Passes ALL configured gates (every gate exits 0)
3. Candidate touches G's declared surface
4. Candidate violates a property G claims to protect (claimKind match)
5. An independent, unanimously-discriminating, held-out witness proves it wrong

Independence sources (§1.1):
- **(a) Contract-derived** — mechanically derived from G's declared contract
- **(b) Independent-context approval** — fresh-context lens confirms genuine defect

Source (c) suite-minus-G corroboration removed (Fix 3 — logically vacuous).

## A defeat → a committed gate-fix

gate-fuzzing emits repro artifacts to `.adlc/gate-defeats/<id>.json` containing
the diff, setup, witness, and a RED test scaffold. The `<id>` is derived from the
defeat's content hash (the same hash that dedups candidates), never from model
output, so adversary text cannot choose where the harness writes. The scaffold is
also written to `packages/<target>/test/bypass-<id>.test.mjs`, but only when the
target name matches `^[A-Za-z0-9._-]{1,64}$`; any other target gets the repro
artifact and a stderr refusal instead. The real defense is committing that RED
test into the defeated gate's `test/` directory and fixing the gate until the
test passes. This is the compounding ratchet.

## ADLC phase

C-tool (continuous calibration). Scheduled / nightly, not per-commit.
See ADLC.md §C and Post 8 for the doctrine.

## Sandbox `.env` masking & large-repo tunable

Both `bwrap` (Linux) and `sandbox-exec` (macOS) mask host `.env` / `.env.*` files outside the disposable candidate clone, caching discovered paths with a 5-second TTL per root directory stamp (`mtimeNs`) on standalone calls and snapshotting host `.env*` files at run start across candidate clones in `makeProvisionFn` (host `.env*` files created mid-run after the initial snapshot are not retroactively masked until the next run). Directory traversal is bounded to `16384` directories by default (excluding `.git`, `node_modules`, and `.worktrees`) and fails closed if exceeded so a partial mask can never expose secrets silently; set `ADLC_MAX_ENV_SCAN_DIRS=<positive-int>` (or `maxEnvScanDirs` programmatically) on monorepos exceeding `16384` directories.

## Core gaps

- `fan()` / `complete()` return raw text; no `usage` block is exposed. Budget is
  estimated as `≈chars/4` (labeled `tokensEstimated` in JSON output, not provider-reported).
  The clean fix threads usage out of `provider.send` — out of scope for this package
  (core is frozen). See §3.2 of DESIGN.md.

## Siblings

- `review-calibration` — `runWitness` exit-0 convention is re-implemented locally
  (each tool stands alone; §13.1 of DESIGN.md)
- `lesson-foundry` — gate-bypass findings route to SPEC-GAP (cluster/visibility only;
  §4.4 of DESIGN.md)
- `rails-guard`, `gate-manifest`, `hollow-test` — example gates in the suite
