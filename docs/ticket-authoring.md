# ADLC Ticket Authoring

> ADLC 1.3 stores new tickets as independently mergeable JSON shards under
> `.adlc/tickets/`. Use `adlc ticket create|update|edit`; mutations are dry-run by
> default and require `--write`. Existing `.adlc/tickets.json` repositories remain
> supported during the 1.x consent-based migration bridge. See
> [the migration guide](ticket-store-migration.md).

Tickets are the executable contract between P2 decomposition, P3 rails, P4 build, and
P5/P6 evidence. Keep them small enough for one fresh agent context.

## Schema fields

- `id`: stable ticket identifier. Omit `id` on `adlc ticket create` and the store
  mints a ULID (`T-01K...`) by default; supply an explicit `T<n>` only when
  preserving an existing legacy id. Once synced to an external tracker the id
  becomes the tracker-qualified form (see *Synced ids* below).
- `title`: concise human label.
- `body`: self-contained task text with verification commands and any allowed suppressions.
- `scope`: file globs this ticket may edit.
- `rails`: frozen file globs the builder must not edit during P4.
- `edges`: downstream ticket dependencies with explicit contracts.
- `duration`: rough relative effort for merge forecasting.
- `category`: task type such as `feature`, `bug`, `bugfix`, `refactor`, `docs`,
  `chore`, `test`, `spec`, `contract`, or `architecture` (`contract`, `spec`, and
  `architecture` route to frontier in `model-router`).
- `budget`: optional positive numeric token ceiling (e.g. `150000`). `model-router`
  and `flail-detector` honour a positive number and ignore non-numeric strings;
  omit it to take the tier default.

## Rules

- Every acceptance criterion in `body` needs a command, test file, or assertion method.
- Rails must be behavior-bearing files: tests, schemas, contract types, or CI checks.
- Suppressions are denied unless the ticket body declares the exact marker using
  `allow-suppression: <marker>`.
- Edges mean this ticket completes before `edge.to`; each edge must state the contract.

## Synced ids (external trackers)

When a ticket is synced with an external tracker via
[`adlc ticket pull|push|sync`](./ticket-sync.md) (provided by `@adlc/fleet`'s
`adlc-ticket-sync` binary; see [`packages/fleet/docs/ticket-sync.md`](../packages/fleet/docs/ticket-sync.md)),
its `id` lives in a **single id space**:

- A purely local ticket is a ULID (`T-01K...`) or legacy `T<n>` (e.g. `T-01K...` or `T7`).
- On the first push that **creates** the issue, the id is reassigned to the
  tracker-qualified form — `gh:<owner>/<repo>#<n>` for GitHub (e.g.
  `gh:acme/app#42`). Every `edges[].to` that referenced the old local id is
  rewritten store-wide in the same atomic write, so edges never dangle. A
  transferred/renumbered issue runs the same reassignment path.
- Author edges to a not-yet-synced dependency by its local id (`T-01K...` or `T<n>`);
  it resolves to the `gh:` id automatically when that dependency is created. An edge
  to an id that resolves to nothing **fails closed** — it is never silently dropped.

Do not hand-edit a `gh:` id or hand-rename a local id that has been synced; let
`push`/`sync` perform the reassignment so the edge rewrite and evidence migration
stay consistent.

## The sync sidecar is not authored

Sync bookkeeping (tracker node ids, the 3-way base hash, create keys) lives in
`.adlc/ticket-sync.state.json` — a **gitignored sidecar**, never authored by hand and
read by no gate. Ordinary tracker metadata is rebuildable; `pendingCreates` is a
durably written recovery handle while a remote create, local ID rewrite, and evidence
re-attestation converge. It is deliberately *not* part of the rails trust root,
so routine syncs leave `.adlc/tickets/` (or legacy `tickets.json` prior to migration)
byte-identical and never trip the rails-guard.
Only genuine ticket-**content** changes land in `.adlc/tickets/` (or legacy `tickets.json`)
and go through the normal human + CI review. Missing state forces conservative reconciliation, and write
commands fail closed on corrupt state so they cannot discard an in-flight handle. Do
not delete a sidecar while `pendingCreates` is non-empty. See
[docs/ticket-sync.md](./ticket-sync.md) for the full sync model.

Run `adlc ticket schema` to print the live JSON Schema (`packages/tickets/schemas/ticket.schema.json`),
or see `.adlc/tickets.example.json` for a legacy fixture.
