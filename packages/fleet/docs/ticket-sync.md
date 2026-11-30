# ticket-sync (`@adlc/fleet`)

Two-way sync between the canonical ADLC ticket store and an external tracker —
**GitHub Issues** first. Import issues into tickets, create issues for local-only
tickets, and write ADLC execution metadata back into the issue body. Dry-run by
default; all network I/O goes through the `gh` CLI.

```bash
npm i -g @adlc/cli   # or @adlc/fleet (adlc-ticket-sync)
gh auth login                       # the provider shells out to gh
adlc-ticket-sync --help
```

## Commands

| Command | What it does |
|---|---|
| `adlc-ticket-sync pull` | Import issues → the active ticket store (3-way reconcile; unions; fails closed on conflict). An absent remote adlc block counts as removing every local rail and scope entry, and is blocked without `--allow-rail-narrowing`. |
| `adlc-ticket-sync push` | Write tickets back: update synced issues + **idempotent create** for local-only tickets + display-only status labels/comment. |
| `adlc-ticket-sync sync` | `pull` then `push` (a non-clean pull aborts before push). |
| `adlc-ticket-sync doctor` | Read-only, offline health checks (config / tickets / schema drift / sidecar / stale lock). `config-valid` rejects a key the schema forbids and names it (`ticketSync.selct: unknown key`). |

Dry-run by default — pass `--write` to apply. `--json` on all commands.
`--limit <n>` caps how many issues `pull`/`push`/`sync` list from the tracker
(default 500). A listing that reaches the cap is refused as possibly truncated
rather than synced, so raise it (or narrow `select` in config) when that happens.
With `select.query` set, the listing goes through GitHub's search API, which
returns at most 1000 results, so 1000 rows is refused as truncated at any
`--limit`; narrow the query instead.
Exit codes: `0` ok · `1` operational · `2` blocked.

```bash
adlc-ticket-sync pull               # preview the import
adlc-ticket-sync pull --write       # apply it
adlc-ticket-sync push --write       # create/update issues + status
adlc-ticket-sync doctor             # check repo health, read-only
```

## How it works

- **Metadata** GitHub Issues lack lives in a fenced JSON **block** in the issue body,
  between `<!-- adlc:begin … -->` / `<!-- adlc:end -->` sentinels. Prose around it is
  preserved verbatim.
- **Sync bookkeeping** (node ids, the 3-way base hash, create keys) lives in a
  gitignored **sidecar** (`.adlc/ticket-sync.state.json`) — so routine syncs never
  touch the rails trust root. Its metadata is rebuildable, but writers durably retain
  and fail closed around `pendingCreates` recovery handles.
- **Storage-independent**: sharded `.adlc/tickets/` is canonical for new repos;
  legacy `.adlc/tickets.json` continues to work through the migration bridge.
- **Idempotent create**: a stable sentinel key + a pre-create adoption scan +
  `pendingCreates` crash-recovery mean a re-run never duplicates an issue. The handle
  remains until the ID rewrite and hash-chained evidence re-attestation both complete,
  so a re-run can resume either half. On create,
  the ticket id is reassigned `T<n>` → `gh:<owner>/<repo>#<n>` with a store-wide edge
  rewrite.
- **Offline-first**: all logic is tested offline via an injected `gh` runner; the one
  live edge has an opt-in smoke (`scripts/ticket-sync-smoke.mjs` in the source repository).

## Token scopes

`pull` needs `issues:read`; `push` needs `issues:write`. Prefer a fine-grained PAT
over the broad `repo` scope. `GH_HOST` is honored for GitHub Enterprise.

## Full guide

See **[docs/ticket-sync.md](https://github.com/voodootikigod/adlc/blob/main/docs/ticket-sync.md)** for the flag matrix, config
reference, the block/sidecar formats, idempotency details, the rails-trust-root
interaction, and the live smoke.

## License

MIT © Chris Williams (@voodootikigod)
