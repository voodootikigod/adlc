# ADR 0019: Verified manifest-segment compaction with Ed25519 epoch interop and crash-safe pruning

**Status:** Accepted

**Date:** 2026-12-13

**Decider:** Chris Williams

**Related:** [ADR-0015](./0015-segmented-gate-manifest.md) (segmented gate-manifest chain forest — Decision 6 revisit trigger),
[ADR-0010](./0010-sharded-ticket-store.md) (sharded ticket store),
[gate-manifest tool](../../packages/gate-manifest/README.md),
`@adlc/tickets` compaction primitives (`packages/tickets/lib/manifest-compact.mjs`, `manifest-compact-plan.mjs`, `manifest-compact-deps.mjs`, `manifest-compaction-verify.mjs`, `manifest-ed25519-epoch.mjs`, `manifest-ed25519-cutover.mjs`),
`packages/gate-manifest/lib/maintenance-cli.mjs`,
and `packages/rails-guard/lib/ci/manifest.mjs`.

## Context

[ADR-0015](./0015-segmented-gate-manifest.md) replaced the single append-only `.adlc/manifest.jsonl` with a frozen root plus per-lineage segment files in `.adlc/manifest.d/<slug>-<ulid>.jsonl`, eliminating structural merge conflicts across parallel worktrees. Decision 6 of ADR-0015 intentionally deferred compaction at launch and wrote down an explicit revisit trigger:

> more than 500 segment files, or forest verification exceeding 250 ms in CI, whichever comes first, warrants a compaction ADR.

In practice, automated CI recorders and high-frequency branch merges accumulate segments quickly (this repository already holds 357 segment files and 1,839 segment entries alongside the 271-line frozen root). Waiting until the cliff hits with no implemented compaction format would force an ad-hoc rewrite of signed history on the trust-root path.

Compacting a segmented manifest forest is harder than concatenating JSONL files:

1. **Terminal revocation must survive compaction.** ADR-0015 Decision 3 relies on terminal revocation per `(provider, revision)` across the entire forest: a `cross-model-review` entry with `verdict: "needs-attention"` anywhere in `.adlc/manifest.d/` permanently invalidates any `approve` for that tuple. Dropping a segment that carries a revocation would silently turn a revoked revision back into an approval.
2. **Fork anchors and prior checkpoints form a dependency graph.** Segments can anchor onto earlier segments rather than only the frozen root, and Ed25519 epoch checkpoints (`ed25519-epoch-checkpoint`) or earlier compaction checkpoints pin exact `{ sha256, lines }` digests of historical segments. Pruning an anchor target or a checkpoint prover out of order breaks `verifyManifestForest`.
3. **Ed25519 zero-secret verification must stay intact.** Once a repository enrolls `.adlc/admin.pub` and enters the Ed25519 era, `verifyManifestForest` verifies Ed25519 epoch bindings offline without any symmetric secret. Pruning a pre-Ed25519 segment pinned by an epoch checkpoint would fail verification unless an Ed25519-signed compaction checkpoint cryptographically attests its retired digest.
4. **A mid-operation crash must never corrupt the forest.** Unlinking source segments before durably committing and verifying the replacement checkpoint — or unlinking source segments in an unsafe order — would leave an unreadable or unverifiable forest on crash.
5. **Bypass history must remain visible.** Any `rails-bypass` / `data.bypass === true` marker in compacted history must remain surfaced rather than scrubbed away.

## Decision

### 1. Emit a self-contained compaction checkpoint segment (`compaction-<ULID>.jsonl`)

Compaction does **not** rewrite the frozen `.adlc/manifest.jsonl` root and does **not** mutate retained segments in place. Instead, it writes a single new segment file `.adlc/manifest.d/compaction-<ULID>.jsonl` (matching `SEGMENT_NAME_RE`, checked for case-insensitive collisions before write), anchored to the last line of `.adlc/manifest.jsonl` (or `null` when the root is empty).

Line 1 (`seq: 1`, `prev: null`, `gate: "manifest-compaction"`) carries a schema-versioned (`COMPACTION_SCHEMA_VERSION = 1`) header committing to both compacted and retained state:

```json
{
  "schemaVersion": 1,
  "reason": "manifest segment compaction",
  "rootLines": 271,
  "rootSha256": "<64-hex or null when rootLines===0>",
  "compactedSegmentCount": 250,
  "compactedEntryCount": 1400,
  "compactedBytes": 612000,
  "compactedDigest": "<sha256(canonicalJson(compactedRecords))>",
  "retainedSegmentCount": 12,
  "retainedDigest": "<sha256(canonicalJson(retainedSegmentDigests))>",
  "retainedSegmentDigests": [],
  "gateCounts": {},
  "preservedRevocations": 3,
  "preservedRevocationsDigest": "<sha256(canonicalJson(canonicalPreservedRevocationRecords))>",
  "preservedBypassMarker": false,
  "batchCount": 0,
  "compactedSegments": []
}
```

- Each compacted record captures `{ segment, entries, bytes, sha256, firstSeq, lastSeq, firstLineHash, lastLineHash, anchor }` plus optional `{ preEd25519Lines, preEd25519Sha256 }` for mixed-era segments where `0 < preEd25519Lines < entries`.
- Each retained digest (sorted by segment name) captures `{ segment, entries, bytes, sha256 }` plus optional `{ preEd25519Lines, preEd25519Sha256 }`.
- If any compacted entry had `gate === "rails-bypass"` or `data.bypass === true`, line 1 sets both `preservedBypassMarker: true` and `bypass: true`.
- **Bounded line size with deterministic batch spillover:** Inline arrays (`compactedSegments`, `retainedSegmentDigests`) stay on line 1 only when `<= 50` records (`MAX_INLINE_RECORDS = 50`) and the serialized first line stays within `48 KiB` (`LINE1_BUDGET_BYTES = 48 * 1024`). Above that threshold, records spill into chained `seq: 2..` continuation entries of size `BATCH_SIZE = 50`:
  - `gate: "manifest-compaction-batch"` (`{ schemaVersion: 1, compactionDigest: compactedDigest, batchIndex, batchCount, segments }`)
  - `gate: "manifest-compaction-retained-batch"` (`{ schemaVersion: 1, compactionDigest: retainedDigest, batchIndex, batchCount: retainedBatchCount, segments }`)
  - If line 1 would still reach the `64 KiB` hard cap (`MAX_FIRST_LINE_BYTES = 65536`), `gateCounts` is omitted (`gateCountsOmitted: true`); if still `>= 65536` bytes, compaction fails closed with `OVERSIZED_COMPACTION_HEADER`.

### 2. Re-emit every cross-model revocation as a chained, digest-bound entry

To uphold ADR-0015's terminal-revocation invariant across pruned segments, compaction collects every distinct `(provider.toLowerCase(), revision, ticket ?? "")` `cross-model-review` entry with `verdict: "needs-attention"` across all compacted segments and re-emits each as a chained, identically signed `cross-model-review` entry inside `compaction-<ULID>.jsonl`:

- `data`: `{ verdict: "needs-attention", provider, authorProvider?, revision, preservedByCompaction: true, sourceSegment }` (plus top-level `ticket` when present).
- Line 1 binds both the count (`preservedRevocations`) and the canonical digest (`preservedRevocationsDigest`), so `verifyCompactionSegments` fails closed if any preserved revocation is omitted, altered, or appended outside the header's commitment.

### 3. Enforce monotonic signing discipline and Ed25519 epoch interop

Compaction signing matches the cryptographic posture of the forest (`signCompactionEntry`):

- **Keyless forest** (`auth: "keyless"`, no `.adlc/admin.pub`, no existing signatures): unsigned compaction segments are permitted.
- **Keyed or signed forest** (`auth: "keyed"`, `.adlc/admin.pub` present, or any existing signature): refuses compaction without a signing key (`MANIFEST_KEY_REQUIRED`).
- **Ed25519 era** (any Ed25519 entry present in root or segments): refuses HMAC keys (`ED25519_REQUIRED`), verifies the Ed25519 private key matches `.adlc/admin.pub` (`KEY_MISMATCH`), and signs every entry in the compaction segment with `sigVersion: 2, sigAlg: "ed25519"`.
- **HMAC era:** signs every entry with `sigVersion: 2` HMAC-SHA256.

**Companion Ed25519 epoch cutover (`adlc gate-manifest ed25519-cutover`):** Repositories migrating from HMAC to Ed25519 run `adlc gate-manifest ed25519-cutover [--dir <adlcDir>] [--reason "..."] [--branch <name>] [--dry-run|--write] [--json]`, which emits an Ed25519-signed `ed25519-epoch-checkpoint` (with `ed25519-epoch-checkpoint-batch` spillover when > 48 KiB / 100-segment batches) pinning `rootLines`, `rootSha256`, and every pre-Ed25519 segment's `{ sha256, lines }`.

**Interop in `verifyManifestForest`:** When a pre-Ed25519 segment pinned by an `ed25519-epoch-checkpoint` is later compacted and pruned, `verifyEd25519EpochBindings` accepts its absence **only** when an Ed25519-signed compaction record matches the pinned `{ sha256, lines }` (`compactedMatchesPinned`). Likewise, an Ed25519-signed `manifest-compaction` header itself serves as an epoch checkpoint pinning `rootLines`/`rootSha256` and retained pre-Ed25519 segments, and subsequent compaction rounds require a monotonically signed prover (`compactedMatchesRetained` — an Ed25519-signed holder requires an Ed25519-signed prover; a signed holder requires a signed prover).

### 4. Partition safety, dependency closure, and crash-safe write-then-prune

Compaction is **dry-run by default** (`dryRun: true`) in both the library API (`compactManifestSegments` / `planManifestCompaction` in `@adlc/tickets`) and the CLI (`adlc gate-manifest compact`). Mutating runs (`--write`) acquire `withManifestLock` on `.adlc/manifest.d/.lineage`, reject symlinked `.adlc`, `manifest.jsonl`, or `manifest.d/` paths (`UNSAFE_MANIFEST_PATH`), and pre-verify the forest (`verifyManifestForest`) and `.store.json` marker before selecting partitions.

Partition selection (`selectCompactionPartitions` in `manifest-compact-deps.mjs`) protects five classes of segments from compaction:

1. **Open checkout lineage** (from `.adlc/manifest.d/.lineage`) — skipped as `"open-lineage"` in auto mode; rejected with `SEGMENT_IN_USE` in explicit `--segments` mode.
2. **Newest `keepRecent` segments** sorted by Crockford ULID (`"keep-recent"`).
3. **Transitive anchor closure** — any segment anchored by a retained segment (`"anchor-dependency"`; `ANCHOR_DEPENDENCY` in explicit mode).
4. **Checkpoint retirement closure** — any segment whose compaction record proves an already-pruned segment still pinned by root or a retained epoch/compaction checkpoint (`"checkpoint-dependency"`; `CHECKPOINT_DEPENDENCY` in explicit mode).
5. **Dependency cycles** — detected via `findGraphCycle`; explicit mode throws `CHECKPOINT_DEPENDENCY`, while auto mode iteratively retains the newest-ULID node in the cycle and re-drains closure until acyclic.

When `eligible.length === 0` or `eligible.length < minSegments` (default `2` in auto mode, `1` in explicit `--segments` mode), compaction exits `0` as an explicit no-op (`"nothing-to-compact"` / `"below-min-segments"`).

Mutating execution follows a strict write-then-prune protocol so a crash between any two filesystem operations still leaves a forest passing `verifyManifestForest`:

1. **In-memory self-verification:** `verifyChain(..., { anchorOnFirst: true, requireSignatures: key !== null })` validates the candidate compaction segment before writing a byte (`COMPACTION_SELF_VERIFY_FAILED`).
2. **Atomic commit:** `writeFileAtomic` (`0o644`) writes `compaction-<ULID>.jsonl` followed by `fsyncDirectory(manifest.d/)`.
3. **Reverse-topological prune (`computePruneOrder`):** Source segments are unlinked in dependency-safe order — anchor children before anchor ancestors, and holders of absent-segment pins before their provers — with a soft preference to prune on-disk targets before holders. Because `verifyCompactionSegments` allows compacted segments still present on disk provided they match exact line count and SHA-256 (`matchesOnDiskExact`), a crash after step 2 or after any individual `unlinkSync` leaves a valid forest.
4. **Post-compaction verification:** `fsyncDirectory(manifest.d/)`, followed by `verifyManifestForest` (`COMPACTION_VERIFY_FAILED` on any discrepancy).

### 5. Library and CLI surface

- **Library (`@adlc/tickets`):**
  - `compactManifestSegments(dir = '.adlc', opts = {})`
  - `planManifestCompaction(dir = '.adlc', opts = {})` (shorthand for `dryRun: true`)
  - `readCompactedSegments(entries)`
  - Options: `dryRun` (default `true`), `keepRecent` (`>= 0`, default `0`), `segments` (`null | string[]`), `minSegments` (`>= 1`, default `segments !== null ? 1 : 2`), `reason` (`<= 4096` chars, default `'manifest segment compaction'`), `key` (`string | null`, validated by `validateKeyParam`), `publicKey` (defaults to `.adlc/admin.pub`), `cwd`, `now`, `ulid`, and `faultInjector` (test-only hook firing `'after-checkpoint-write'` and `'after-prune-one'`).
- **CLI (`@adlc/gate-manifest`, dispatched via `@adlc/cli`):**
  ```sh
  adlc gate-manifest compact [--dir <adlcDir>] [--keep-recent <n>] [--min-segments <n>] [--segments <a,b>] [--reason "..."] [--dry-run|--write] [--json]
  adlc gate-manifest ed25519-cutover [--dir <adlcDir>] [--reason "..."] [--branch <name>] [--dry-run|--write] [--json]
  ```
  - `--write` and `--dry-run` are mutually exclusive (exit `1`).
  - Signing keys are read solely from environment variables via `getKey(process.env)` (`ADLC_MANIFEST_PRIVATE_KEY` for Ed25519, `ADLC_MANIFEST_KEY` for HMAC) and are never accepted as CLI arguments.
  - Exit `0` on dry-run plan, applied compaction, or no-op; exit `1` on operational, policy, validation, or conflict errors.

## Consequences

### Positive

- Bounds `.adlc/manifest.d/` file count and forest verification latency before hitting ADR-0015's 500-segment / 250 ms trigger, without ever rewriting `.adlc/manifest.jsonl` or invalidating retained signatures.
- Preserves terminal cross-model revocations (`verdict: "needs-attention"`) and `rails-bypass` visibility by cryptographic construction (`preservedRevocationsDigest` + chained signed re-emission).
- Works across keyless, HMAC, and Ed25519 forests, including retiring pre-Ed25519 segments pinned by an `ed25519-epoch-checkpoint` while maintaining zero-secret offline verification.
- Crash-safe at every intermediate step (`after-checkpoint-write` and `after-prune-one`), verified by fault-injection tests.

### Costs

- Historical per-entry detail from compacted segments is replaced by per-segment digests, `gateCounts`, bypass markers, and preserved revocations; recovering individual non-revocation historical entries requires consulting git history prior to the compaction commit.
- `verifyManifestForest` carries additional compaction-integrity checks (`verifyCompactionSegments`: strict `seq: 1` placement, inline/batch mutual exclusion, contiguous `batchIndex`, digest verification, cross-segment conflict detection, and on-disk prefix/exact checks).
- Operators must hold the forest's signing key (`ADLC_MANIFEST_PRIVATE_KEY` in Ed25519 mode, `ADLC_MANIFEST_KEY` in HMAC mode) to run `--write` on a signed forest.

### Residual risks

- **CI `validateSegmentAppendOnly` interaction (operator ceremony required):** `packages/rails-guard/lib/ci/manifest.mjs` (`validateSegmentAppendOnly`) enforces ADR-0015's invariant that committed files under `.adlc/manifest.d/` are never deleted or renamed in ordinary PR diffs. Consequently, while `adlc gate-manifest compact --write` produces a fully verified compacted forest locally, landing pruned `.adlc/manifest.d/` segments in a repository guarded by `rails-guard-ci` is an **operator maintenance ceremony** (requiring maintainer branch-protection override or a future dedicated CI compaction-ceremony rule verifying that every deleted segment is attested by a newly added, valid `manifest-compaction` segment), **not** an unprivileged PR mutation.
- **Root file remains frozen:** Compaction only consolidates `.adlc/manifest.d/*.jsonl` segments; `.adlc/manifest.jsonl` stays immutable per ADR-0015 Decision 1.
- **Line-1 header cap:** Extremely unusual invocations with a reason approaching 4 KiB plus hundreds of distinct gate names could hit `MAX_FIRST_LINE_BYTES` (64 KiB) even after spilling segment arrays and omitting `gateCounts`, in which case compaction fails closed (`OVERSIZED_COMPACTION_HEADER`) rather than emitting an unparseable line.

## Rejected alternatives

### Fold segments back into `.adlc/manifest.jsonl`

Rewriting the frozen root would break ADR-0015's immutability invariant, invalidate every pre-existing signature anchored to root line hashes, and force every in-flight branch to rebase and re-sign all standing entries.

### Unattested deletion of old segments after a TTL

Deleting aged segments without a signed digest commitment and revocation re-emission would violate terminal revocation (revoked revisions could silently pass again) and break `verifyEd25519EpochBindings` for any pinned pre-Ed25519 segment.

### Single-line compaction header with unbounded inline arrays

Packing thousands of compacted and retained segment records onto line 1 would produce multi-megabyte single JSONL lines that strain streaming parsers and git diffs; bounded `MAX_INLINE_RECORDS = 50` / `48 KiB` soft spill into chained 50-record batch entries keeps every line small while remaining cryptographically bound via `compactedDigest` and `retainedDigest`.
