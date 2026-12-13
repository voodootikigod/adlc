# Working in this repo (agents)

Harness-agnostic on purpose: this repo ships plugins for seven agent harnesses,
so the guidance lives here rather than in a tool-specific file.

Read [CONTRIBUTING.md](./CONTRIBUTING.md) and [CONVENTIONS.md](./CONVENTIONS.md)
first — they carry the package contract and coding rules. This file only records
things that are **not derivable** from the code, and that have actually gone
wrong.

## Before you push: `npm run preflight`

Not `npm test`. CI blocks a PR on six local gates (plus cross-model review on trust-root PRs), and the suite is only one:

| gate | what it asks |
| --- | --- |
| tests | does the workspace suite pass (`scripts/run-tests.mjs`) |
| rail-freeze | did the diff edit a frozen rail, trust root, **or change an existing ticket** (`scripts/rails-guard-ci.mjs`) |
| mutation-gate | do the changed lines have tests that notice them breaking (`scripts/mutation-gate.mjs`) |
| findings-ledger | does `.adlc/findings.jsonl` carry no secret or raw dump (`scripts/scan-findings-ledger.mjs`, ADR 0014) |
| findings-append-only | was `.adlc/findings.jsonl` only extended, never deleted/truncated/rewritten (`scripts/guard-findings-ledger-append-only.mjs`, ADR 0014) |
| reviewer-directed-comments | does no added comment instruct a future reviewer how to classify a finding (`scripts/check-reviewer-directed-comments.mjs`) |

`npm run preflight` checks the global toolkit floor (`scripts/toolkit-floor-check.mjs`),
fetches a fresh base, and runs all six local PR-blocking gates in CI's order
(trust-root PRs additionally require `.github/workflows/cross-model-gate.yml`).

**`adlc rails-guard` is not the CI check.** They sound interchangeable and are
not: `scripts/rails-guard-ci.mjs` additionally forbids any change to an existing
ticket's contract in the ticket store (`.adlc/tickets/`). A clean `adlc rails-guard` has
already been reported as "ready to merge" on a branch CI then rejected. The
weaker check is the more discoverable one — prefer `npm run preflight`.

## The ticket store is the rail trust root

Anything that can rewrite the ticket store can weaken its own rails, so CI
freezes it: a PR may **add** a ticket, never alter an existing one.

The practical consequence is about ticket **ids**. They are claimed by whoever
writes first, including a concurrent session in another worktree:

```sh
git fetch origin main          # immediately before, not at task start
adlc ticket list --json        # re-read; the id you scouted may be taken
gh pr list --json number       # ...and ids claimed by OPEN PRs are not on main yet
adlc ticket create --input <file> --write
```

Checking `main` alone is not enough: an id added by an open PR is invisible
there until it merges, including a PR you opened yourself earlier in the same
session. Choosing an id from a snapshot taken earlier silently **overwrites
someone else's ticket**, which is exactly what the gate rejects. Re-read shared
mutable state at the moment you use it, not when you start.

## Undoing an experiment: copy, don't `git checkout`

Mutation testing and gate-bite checks mean deliberately breaking a file and
reverting it. `git checkout -- <file>` reverts to **HEAD**, discarding
uncommitted work in that file — which has already destroyed in-progress edits
here.

```sh
cp packages/x/lib/y.mjs /tmp/y.bak    # then mutate, test
cp /tmp/y.bak packages/x/lib/y.mjs    # restore exactly what you had
```

`git stash` has a sharper edge: the stash list is shared by every worktree of a
checkout, so it can hold entries from other branches and other sessions. `git stash push` on a clean tree saves nothing, so a later
`git stash pop` silently pops *someone else's* entry. Never pair a bare
push/pop around a checkout. If you already did, the entry is recoverable:

```sh
git fsck --unreachable | grep commit | awk '{print $3}' \
  | xargs -n1 git log -1 --format='%H %s' | grep 'On <branch>'
git stash store -m "<original message>" <sha>
```

## Always work in a worktree — never the primary checkout

**First action of any task: create a worktree.** Not "if the checkout looks
busy" — always.

```sh
git worktree add .worktrees/<name> -b <branch> origin/main
cd .worktrees/<name> && npm ci --ignore-scripts    # worktrees get no node_modules
```

Never work in the primary checkout itself (the first entry of `git worktree list`). If you need `main`,
read it by ref (`git show origin/main:<path>`) rather than checking it out.

This used to be conditional on something running. It is not, because the failure
does not require a running process. **On 2026-07-27 the primary checkout was
found on another agent's live branch** (`harden/secret-exposure-guard`, three
unmerged commits) — switched out from under an in-progress session. Every
statement that session had made about "the main checkout" silently described a
different branch. Nothing was running; the tree was clean; `git status` looked
fine.

Two sessions in the same checkout share **one index and one `HEAD`**: a `checkout`,
`commit`, `rebase`, or `stash` from either lands on the other's work. A `git worktree`
has its own index and `HEAD`, which is what isolates it.

The stakes here are higher than a merge conflict:

- `mutation-gate` requires a clean tree and mutates tracked files in place.
- `record-cross-model` derives its attestation identity from the working tree.
- `.adlc/manifest.jsonl` (frozen root) and `.adlc/manifest.d/*.jsonl` (per-lineage segments) are append-only and hash-chained.

So a concurrent write during a gate run can mint **signed evidence describing a
tree that never existed** — and the ledger cannot be corrected afterwards without
breaking the chain.

Two habits that follow:

- **Verify the branch before any commit or gate run.** Do not assume it is the one
  you created; it may have been moved.

  ```sh
  git rev-parse --abbrev-ref HEAD
  ```

- **Confirm `pwd` before trusting a `git status`.** The Bash tool's working
  directory persists between calls and can be changed by an earlier `cd`, so a
  `git status` may describe a checkout you did not mean.

Still worth checking what else is active, since a worktree does not isolate you
from a `mutation-gate` run in the same checkout:

```sh
ps -Ao pid,etime,command | grep -E "hollow-test|mutation-gate" | grep -v grep
git worktree list    # which branch is each checkout actually on?
```

## Stacking a PR

PRs here are **squash-merged**, so a base branch disappears and its commits are
rewritten into one. Before building on another PR, check it is still open
(`gh pr view <n> --json state`). If it merged, rebuilding is a cherry-pick of
your own unique commits onto fresh `main`, not a rebase — a rebase replays the
pre-squash commits and conflicts throughout.

## `ADLC_MANIFEST_KEY`: never let it become an argument

Running `tier-check` or `record-cross-model` locally needs the manifest signing
key, which lives in `.env.local`. It is the entire trust anchor — anyone who
reads it can mint cross-model approvals forever — so `cross-model-gate.yml` goes
to considerable length to keep it away from PR-controlled code. That care is
wasted if the shell prints it.

**It has already been printed once.** The command redacted the file's contents
and leaked the key anyway:

```sh
# DO NOT COPY THIS
set -x
cat .env.local | sed 's/=.*/=<redacted>/'                 # display path: redacted
env $(grep -v '^#' .env.local | xargs) node ... tier-check # trace path: NOT redacted
```

`set -x` traces every command in its **fully expanded** form. `$(...)` expands to
a literal `ADLC_MANIFEST_KEY=<value>` argument *before* `env` runs, so xtrace
printed the real value. The redaction and the leak were on different paths;
guarding the one you are thinking about does not cover the other.

Two rules, either of which alone would have prevented it:

- **Never expand a secret into an argument list.** argv is visible to xtrace, to
  `ps`, and to any harness that logs commands. Let the child read the file:

  ```sh
  set -a; . ./.env.local; set +a; node packages/prosecute/bin/adlc-prosecute.mjs tier-check ...
  ```

- **Never enable `set -x` in a command that touches `.env.local`.** It is a
  debugging reflex with nothing to debug here; `env VAR=value cmd` prints nothing
  on its own.

If it does leak, rotate — the `ADLC_MANIFEST_KEY` repository secret *and* every
worktree's `.env.local`. Check first whether the gate verifies historical
manifest entries or only the head attestation: entries signed under the old key
may need re-signing, and finding that out after rotating is the expensive order.

## Local Node 24 vs. CI Node 18 / 20 / 22: `timer.unref()` and `{ key, env }` hermeticity

Two local-green / CI-red traps have already bitten here:

- **Never `.unref()` a pending subprocess timeout timer when tests inject `EventEmitter` mocks.**
  On Node 24, `node:test` keeps the worker event loop alive while an async test's
  returned `Promise` is unsettled. On Node 18, 20, and 22 (the CI matrix and
  `mutation-gate`), `node:test` holds no keepalive handle of its own: if the
  callee calls `timer.unref()` and the test injects a pure-JS `EventEmitter` child
  with no libuv handle, `beforeExit` fires immediately and cancels the test
  (`Promise resolution is still pending but the event loop has already resolved`).
  Keep pending timeout timers referenced and `clearTimeout(timer)` on both `close`
  and `error`; verify bare event-loop behavior via `node --input-type=module -e`
  outside `node:test`.
- **Satisfy `validateKeyParam` in the outer caller and distinguish library runners from hook entrypoints.**
  `@adlc/gate-manifest`'s `record` and `appendManifestEntry` pass `key` straight
  to `validateKeyParam`, which rejects both `undefined` and `''` — callers must
  honour `opts.key` first (even against a conflicting `opts.env`) and normalize
  missing or empty (`''`) `ADLC_MANIFEST_KEY` environment values to `null`
  (`typeof raw === 'string' && raw.length > 0 ? raw : null`) *before* calling a
  manifest writer. Keep the two boundary classes distinct: **library runners**
  (e.g. `premortem`'s `run`) only consult `opts.env?.ADLC_MANIFEST_KEY` when
  `opts.env !== undefined` (never after `const env = opts.env ?? process.env`,
  which leaks ambient shell keys when both `opts.key` and `opts.env` are omitted),
  whereas **CLI bins and harness hook entrypoints** (e.g. `evaluateStop`)
  intentionally default `env = process.env` at the process boundary. Both must
  forward `env` to environment-aware callees via each callee's signature (`{ env }`
  for `readActiveTicketRails` and `hasManifestEvidence`; positional `env` for
  `detectProvider(env, provider)` and `complete(opts, env)`). Test hermeticity
  under conflicting `process.env.ADLC_MANIFEST_KEY` and `process.env.ADLC_TICKET`.

## The ADLC gates apply to this repo too

This repo is the toolkit, and it uses it: author a ticket (P0), check
executability (`adlc coldstart <id> --prompt-only`, P2), and prosecute before
merge (`/adlc:adlc-prosecute`, P5). Three rules that carry real weight:

- **Fail-open vs fail-closed is a deliberate choice, never an accident.** Several
  gates fail open on purpose so an unverifiable signal cannot kill real work.
  When you touch one, assert the direction in a test so it cannot drift.
- **A mock cannot catch drift in the thing it imitates.** #284 shipped because
  every fixture mocked a tool's output in a shape that tool has never produced.
  For contract tests, drive the real binary, and export the production adapter
  so tests use *it* rather than a copy of it.
- **An unused parameter that every caller passes is a missing check, not dead
  code.** `completeTicketOnIntegration` accepted `integrationBranch`, ignored it,
  and committed to whatever happened to be checked out. A lint cleanup read
  "declared but never read" and deleted the parameter; review later found the
  real defect underneath — a concurrent checkout switch could land a lifecycle
  commit on the wrong branch. When every call site faithfully supplies a value
  the callee ignores, the fix is to make it load-bearing (verify against it),
  not to delete it. Deleting it removes the evidence of the missing guard.

Changes under any trust-root surface in `packages/core/trust-roots.json` —
including `packages/rails-guard`, `prosecute`, `gate-manifest`, `build-gate`,
`packages/core`, `packages/tickets`, `packages/hollow-test`,
`packages/hook-engine`, gated-artifact producers under
`packages/fleet/{lib,bin}/ticket-{prune,sync}*`, CI/governance controls
(`.github/workflows/`, `.github/actions/`, `CODEOWNERS`, `.gitattributes`,
`.adlc/admin.pub`, `.adlc/config.json`, `docs/review-lenses/`, `skills/`,
`.adlc/lessons/`, `.adlc/lenses/`), and plugin enforcement cores under
`plugins/adlc-pi/{index.ts,lib}`, `plugins/adlc-opencode/{index.mjs,gate-bins.mjs,lib}`,
`plugins/adlc-claude-code/{hooks,lib,mcp}`, `plugins/adlc-codex/{hooks,lib,mcp}`,
`plugins/adlc-copilot/{hooks,lib,mcp}`, `plugins/adlc-cursor/{hooks,lib,bin,constants.mjs,hooks.json}`,
`plugins/adlc-gemini/{hooks,bin,constants.mjs,hooks.json}`,
`plugins/adlc-herdr/{lib,bin}`, and
`plugins/adlc-{cursor,opencode}/rails-checker.mjs` (plus explicit paths in
`plugins/adlc-claude-code/hooks`, `plugins/adlc-codex/hooks`,
`plugins/adlc-copilot/hooks`, `plugins/adlc-cursor/hooks`,
`plugins/adlc-gemini/hooks`, `plugins/adlc-pi/lib`, `plugins/adlc-opencode/lib`)
— are trust-root tier: a same-model P5 is not sufficient, and a cross-model
review must be recorded before merge.
