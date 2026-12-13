# preflight (`@adlc/fleet`)

Permissions and environment preflight check before fan-out (ADLC D2 Phase 0).

Runs isolated checks to verify that every operation class the agent fleet needs
actually works in the current environment — so permission prompts and
configuration failures front-load into one batch instead of stalling mid-flight.

From the ADLC D2 field notes:

> A permission prompt mid-flight is a hidden serialization point: one blocked
> agent × N teammates = N stalls, racing siblings, and half-started state.
> Environment determinism is a precondition of parallel wall-clock math.

## Platform support

`adlc preflight` (`@adlc/fleet`) requires a POSIX environment (`darwin`, `linux`, or a POSIX
shell on Windows such as Git Bash / WSL) because the `bash` (`sh -c 'echo preflight-ok'`) and
`test-cmd` (`sh -c`) checks invoke POSIX `sh`.

## Usage

```
preflight [--dir <path>] [--test-cmd "..."] [--gh] [--llm] [--worktrees] [--json]
```

### No flags — required checks only

```
preflight
```

Runs the four required checks (bash, git, write, branch) and prints a table plus
a verdict line. Exit 0 if all pass; exit 2 if any fail.

### With optional checks

```
preflight --dir .sdlc/.adlc --test-cmd "npm test" --gh --llm --worktrees
```

## Flags

| Flag | Type | Description |
|------|------|-------------|
| `--dir <path>` | string | ADLC directory used for write checks and temporary files (default: `.adlc` or `$ADLC_DIR`). |
| `--test-cmd "CMD"` | string | Run CMD via `sh -c`, expect exit 0. Tail of output shown on failure. A passed-but-empty value (e.g. an unset `$TEST_CMD`) is rejected with exit 1 — `--test-cmd requires a non-empty command` — never silently skipped. |
| `--gh` | boolean | Run `gh auth status`; expect exit 0. |
| `--llm` | boolean | Call `detectProvider()` and assert it is non-null. No API call made. Reports which provider was found. |
| `--worktrees` | boolean | `git -c core.hooksPath=/dev/null worktree add --detach .worktrees/preflight-test HEAD` then remove (repository hooks disabled). |
| `--json` | boolean | Machine-readable output: `{ checks, verdict, failedNames }`. |

## Checks

### Required (always run)

| Name | What it tests |
|------|---------------|
| `bash` | `echo preflight-ok` succeeds |
| `git` | `git status` in cwd succeeds (cwd must be a git repo) |
| `write` | Write + delete `.adlc/tmp/preflight-test` (mkdir -p as needed) |
| `branch` | Create and delete `preflight-test-branch`; always cleans up in finally |

### Optional (run only when flag given)

| Name | Flag | What it tests |
|------|------|---------------|
| `worktrees` | `--worktrees` | `git worktree add/remove` cycle; always cleans up in finally |
| `test-cmd` | `--test-cmd "CMD"` | Runs CMD via sh, expects exit 0 |
| `gh` | `--gh` | `gh auth status` exits 0 |
| `llm` | `--llm` | `detectProvider()` returns non-null (no API call) |

## Exit codes

| Code | Meaning |
|------|---------|
| 0 | Gate passes — all checks (required + explicitly requested optional) passed |
| 1 | Operational / internal error |
| 2 | Gate fails — one or more required or explicitly requested checks failed |

Note: optional checks that are NOT requested are not run and cannot fail.
When a flag like `--gh` is passed, that check becomes required for this run.
A `--test-cmd` that is passed but empty or whitespace-only (what
`preflight --test-cmd "$TEST_CMD"` produces in CI when the variable is unset)
is neither skipped nor run: it is an operational error — preflight prints
`error: --test-cmd requires a non-empty command …` to stderr, prints nothing on
stdout (no table, no verdict, no `--json` document), and exits 1. A requested
check that cannot run must never look like a pass.

## Output

### Human-readable (default)

```
──────────────────────
check      status  detail
──────────────────────
bash       ✓ PASS    echo preflight-ok succeeded
git        ✓ PASS    git status succeeded
write      ✓ PASS    .adlc/tmp/preflight-test written and removed
branch     ✓ PASS    branch 'preflight-test-branch' created and removed
worktrees  ✓ PASS    worktree add/remove succeeded
test-cmd   ✓ PASS    exited 0
──────────────────────

verdict: ALL CHECKS PASSED — environment is ready.
```

### JSON (`--json`)

```json
{
  "checks": [
    { "name": "bash",   "status": "pass", "detail": "echo preflight-ok succeeded", "required": true },
    { "name": "git",    "status": "pass", "detail": "git status succeeded",          "required": true },
    { "name": "write",  "status": "pass", "detail": ".adlc/tmp/preflight-test written and removed", "required": true },
    { "name": "branch", "status": "pass", "detail": "branch 'preflight-test-branch' created and removed", "required": true }
  ],
  "verdict": "pass",
  "failedNames": []
}
```

## ADLC phase served

**D2 Phase 0** (pre-fan-out environment gate). Run once before spawning the
parallel agent fleet to ensure every operation class succeeds. Integrates with
`team-develop` as Phase 0 of the parallel build pipeline.

## Cleanup guarantees

Every check that creates a side effect (branch, worktree, tmp file) performs
best-effort cleanup (`unlink`, `git branch -D`, `git worktree remove --force`)
in a `finally` block (cleanup errors are caught and ignored), while the parent
directories created for the probes (`.adlc/tmp/` and `.worktrees/`) are left in
place.

## Relationship to sibling tools

- `merge-forecast` — uses after preflight confirms the environment is ready; validates the ticket DAG and forecasts conflict probability before the fan-out.
- `gate-manifest` — records gate passage events into the ADLC manifest ledger; preflight should record its passage there in orchestrated flows.

## Core gaps

None. All required core APIs (`detectProvider`, `git`, `parseArgs`, `printJson`)
are available in `@adlc/core`.
