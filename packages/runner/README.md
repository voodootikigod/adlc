# @adlc/runner

Artifact-asserting phase runner for ADLC.

## Usage

```sh
adlc triage --json
adlc simplify --root . --json
adlc run trivial --dir .adlc --json
adlc run bounded --ticket T1 --dir .adlc --json
adlc run p1 --ticket T1 --track architectural --dir .adlc --json
adlc run p5 --ticket T1 --dir .adlc --json
adlc run p6 --ticket T1 --dir .adlc
adlc accept --ticket T1 --packet .adlc/packet.json --dir .adlc
```

When `@adlc/cli` is installed (`npm i -g @adlc/cli`), invoke the runner through `adlc run`,
`adlc accept`, `adlc triage`, and `adlc simplify` (`@adlc/cli` does not link `adlc-runner` onto `PATH`).
Standalone installs (`npm i @adlc/runner`) additionally expose the underlying `adlc-runner` binary.

## P0 Triage & Execution Tracks

`adlc triage [--base HEAD] [--files a,b] [--dir .adlc] [--json]` deterministically classifies a
changeset into one of four ADLC execution tracks (`trivial`, `bounded`, `substantial`, `architectural`)
using partition count, non-test code line delta, `@adlc/core` risk-tier matches, and contract surface edits:

- `trivial`: `<= 30` code lines and `<= 2` code files in a single partition (`adlc run trivial`: `rails-check`, `hollow-test`, and a revision-matched `dry: true` `p5-pass-completed`; no ticket required).
- `bounded`: `<= 150` code lines in a single partition with no risk-tier or contract-surface edits (`adlc run bounded --ticket <id>`: `rails-red`, `hollow-test`, `rails-check`, `p5-complete`).
- `substantial`: multi-partition, `> 150` code lines, risk-tier match, or single-partition contract surface change (`--track substantial` / `--require-fresh-context`: requires witnessed fresh-context `coldstart` and `premortem` records, rejecting `--prompt-only` self-context verdicts).
- `architectural`: multi-partition contract surface change, or `>= 3` partitions with a risk-tier match (`--track architectural`: adds `parallax` to `p1` and enforces witnessed fresh-context provenance across `coldstart`, `premortem`, and `parallax`).

## P7 Simplify Radar

`adlc simplify [--root .] [--json]` deterministically scans JS/TS source files under `--root`
(excluding test, build, bundle, and dependency directories) to report 12-line normalized structural
clones across `>= 2` files (`duplicateBlocks`) and local re-implementations of `@adlc/core` helpers (`coreReinventions`).

The runner does not treat "a command ran" as a gate. It reads `.adlc/manifest.jsonl` plus,
when manifest forest mode (`gate-manifest enable`) is active, this checkout's own causal
chain of `.adlc/manifest.d/<segment>.jsonl` segments (root prefix, ancestor segments cut at
their fork points, and this branch's own segment — evidence recorded on unrelated branches'
segments does not count) for the evidence each phase requires. P0, P1, P2, P3, P4, P5, and P6 evidence must be scoped
to a ticket; `adlc run p0`, `adlc run p1`, `adlc run p2`, `adlc run p3`, `adlc run p4`,
`adlc run p5`, and `adlc run p6` fail operationally without `--ticket`.

`adlc run p2` is ticket-scoped and validates the ticket's `coldstart` record exactly as
`adlc run p0` does (no unresolved gaps, ticket definition unchanged since the audit), and its
`merge-forecast` must belong to the same ticket. `adlc run p4` binds `p4-build` to the files it
covers: record it with `--files <changed files>`, and the run is rejected (exit 2, naming the
file) when any of those files has changed since. `flail-check` is bound the same way: record it
with `flail-detector --record --files <changed files>`, and the run is rejected (exit 2, naming the
marker and file) when it binds no files or any of them has changed since. The latest entry of each
marker is judged, in any order.

For normal git worktree use, omit `--revision`. P5 and P6 use the current content
fingerprint and fail closed if reviewed content changes. Committing the exact content
reviewed at P5 does not move the fingerprint; changing tracked content, ignored ADLC
control files such as `.adlc/tickets.json`, or untracked non-artifact files after P5 makes
P6 fail closed until P5 is re-run.

Explicit `--revision` is an offline selector for recorded manifest and artifact evidence.
When supplied, the runner verifies the matching manifest entries, transcript hashes, review
packet hashes, ticket hash when available, and P6 packet/snapshot hashes without comparing
against the live git worktree.

Standard generated artifacts such as the active manifest/lock files, the exact packet path
passed to `adlc accept --packet ...`, and any exact snapshot paths passed with
`--before`/`--after` do not move the P6 fingerprint. In-worktree P6 packet and snapshot
paths must live under `.adlc/` or `.omo/evidence/`; source paths are rejected before they
can become fingerprint exclusions. The runner records hashes for the packet and snapshots
and re-verifies them at `adlc run p6`, so accepted behavior evidence is tamper-evident even
though its paths are excluded from the worktree fingerprint.

## Per-phase required evidence

| Phase | `--ticket` required | Required manifest markers | How recorded |
| --- | --- | --- | --- |
| `p0` | yes | `coldstart` | `adlc coldstart <id> --prompt-only --record-verdict <file\|->` |
| `p1` | yes | `spec-lint`, `premortem`, `spec-approval` | `adlc spec-lint <spec.md> --record --ticket <id>`, `adlc premortem <spec.md> --prompt-only --record-verdict <file\|-> --ticket <id>`, `adlc gate-manifest record spec-approval --ticket <id> --files <spec.md> --data '{...}'` |
| `p2` | yes | `coldstart`, `merge-forecast` | `adlc coldstart <id> --prompt-only --record-verdict <file\|->`, `adlc gate-manifest record merge-forecast --ticket <id>` |
| `p3` | yes | `rails-red`, `rail-audit`, `rails-frozen` | `adlc gate-manifest record rails-red --ticket <id>`, `adlc hollow-test --audit-rails <rail-file>...` then `adlc gate-manifest record rail-audit --ticket <id> --data '{"ok":true}'`, `adlc gate-manifest record rails-frozen --ticket <id>` |
| `p4` | yes | `p4-build`, `rails-check`, `flail-check` | `adlc gate-manifest record p4-build --ticket <id> --files <changed-files>`, `adlc rails-guard --record --ticket <id> ...`, `adlc flail-detector <log> --record --ticket <id> --files <changed-files>` |
| `p5` | yes | `p5-complete` | `adlc prosecute --input <passes.json> --ticket <id>` (after dry-pass convergence across >=3 lenses) |
| `p6` | yes | `p5-complete`, `p6-acceptance-packet` | `adlc accept --ticket <id> --packet .adlc/packet.json [--before ... --after ...]` |
| `p7` | no | `lesson-foundry`, `rejection-mining`, `skill-rot` | `adlc gate-manifest record lesson-foundry`, `adlc gate-manifest record rejection-mining`, `adlc gate-manifest record skill-rot` |

> **Post-build `hollow-test` mutation & legacy P3 bridge:** Evidence from `adlc hollow-test` is logged explicitly via `adlc gate-manifest record` (there are no built-in manifest-recording flags on `hollow-test`). At P3 (pre-build), run `adlc hollow-test --audit-rails <rail-file>...` and record `rail-audit` (clean legacy `hollow-test` records still satisfy the P3 `rail-audit` slot). Post-build diff-scoped mutation (`adlc hollow-test --test-cmd "..."` recorded via `adlc gate-manifest record hollow-test --ticket <id> --data '{"survived":0}'`) is required on `trivial`, `bounded`, `substantial`, and `architectural` execution tracks.

## Exit codes

- `0`: required phase artifacts are present
- `1`: operational error
- `2`: required phase evidence is missing or present-but-rejected

## ADLC phase

Cross-phase. This package gives CI and Codex skills one stable command for asserting
phase completion.
