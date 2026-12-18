// No `/// <reference types="node" />`. An earlier revision had one, which made
// @types/node a hard requirement of merely importing this package: a project
// with only typescript and @adlc/tickets installed failed to resolve the
// reference before it type-checked a single line of its own code. A published
// .d.ts must stand on its own.
//
// generateTicketId still needs a real Node Buffer at runtime (it calls
// Buffer.isBuffer), so `NodeBuffer` below describes one structurally instead of
// naming the global.
export type Ticket = { id: string; title: string; scope?: string[]; rails?: string[]; edges?: Array<{ to: string; [key: string]: unknown }>; [key: string]: unknown };
export type TicketErrorKind = 'operational' | 'invalid' | 'conflict' | 'policy';
export class TicketStoreError extends Error {
  constructor(kind: TicketErrorKind, code: string, message: string, details?: unknown);
  kind: TicketErrorKind;
  code: string;
  details?: unknown;
}
/** Error factories, one per kind. Exported at runtime and used by every tool
 *  that raises a store error, so they belong in the published surface. */
export type TicketErrorFactory = (code: string, message: string, details?: unknown) => TicketStoreError;
export const invalid: TicketErrorFactory;
export const conflict: TicketErrorFactory;
export const policy: TicketErrorFactory;
export const operational: TicketErrorFactory;
export class TicketSnapshot {
  readonly backend: 'legacy' | 'directory' | 'git-revision';
  readonly formatVersion: number;
  readonly hash: string;
  readonly tickets: readonly Readonly<Ticket>[];
  readonly ticketHashes: Readonly<Record<string, string>>;
  get(id: string): Readonly<Ticket> | undefined;
  mutableTickets(): Ticket[];
}
/**
 * `write` is a compatibility adapter over applyLegacyTransaction: the 1.x
 * one-argument call keeps working, but the write is journaled, verified, and held to
 * the frozen-trust-root contract (it refuses without a key on a trust root).
 *
 * `root` is where that evidence is read from. It is inferred only for the canonical
 * `<root>/.adlc/tickets.json` layout; a store configured anywhere else must pass it,
 * or the write is refused (AMBIGUOUS_STORE_ROOT) rather than consulting the wrong
 * repository.
 */
export class LegacyTicketStore { constructor(path?: string); path: string; exists(): boolean; load(): TicketSnapshot; write(tickets: Ticket[], options?: { key?: string | null; allowUnsigned?: boolean; root?: string }): TicketSnapshot }
export class DirectoryTicketStore { constructor(path?: string, options?: { archive?: boolean }); path: string; archive: boolean; exists(): boolean; load(): TicketSnapshot; loadOne(id: string): Readonly<Ticket> | null }
export class GitTreeTicketStore { constructor(options: { cwd?: string; revision: string; storePath?: string }); load(): TicketSnapshot }
export class TicketService {
  constructor(store: LegacyTicketStore | DirectoryTicketStore, options?: { root?: string; protectedIds?: string[]; key?: string | null; allowUnsigned?: boolean });
  snapshot(): TicketSnapshot;
  loadOne(id: string): Readonly<Ticket> | null;
  planCreate(input?: Partial<Ticket>): TicketPlan;
  planUpdate(id: string, input: Ticket, options?: { expect?: string; authorized?: boolean }): TicketPlan;
  planDiscard(id: string): TicketPlan;
  planComplete(id: string, options?: { expect?: string; authorized?: boolean }): TicketPlan;
  planReassign(id: string, nextId: string, options?: { authorized?: boolean }): TicketPlan;
  planReconciliation(tickets: Ticket[], options?: { authorized?: boolean; expectedSnapshotHash?: string | null }): TicketPlan;
  apply(plan: TicketPlan, options?: { lock?: unknown }): TicketSnapshot;
}
export type TicketPlan = Readonly<{ version: 1; operation: string; expectedSnapshotHash: string; afterHash: string; planHash: string; ticketId: string | null; beforeTicketId: string | null; [key: string]: unknown }>;
export function canonicalJson(value: unknown): string;
export function prettyCanonicalJson(value: unknown): string;
export function ticketHash(ticket: Ticket): string;
export function storeHash(tickets: Ticket[]): string;
export function ticketFilename(id: string): string;
/**
 * A Node Buffer, described structurally so these declarations need no
 * @types/node. readUInt8 is the discriminator: Buffer has it, a plain
 * Uint8Array does not — and generateTicketId rejects anything that is not a
 * real Buffer, so accepting Uint8Array here would declare a call that throws.
 */
export type NodeBuffer = Uint8Array & { readUInt8(offset?: number): number };
export function generateTicketId(now?: number, entropy?: NodeBuffer): string;
export function isGeneratedTicketId(id: string): boolean;
export function validateTicket(ticket: unknown, options?: { archive?: boolean }): string[];
export function validateTickets(tickets: unknown[], options?: { archive?: boolean; validateGraph?: boolean }): unknown[];
export type TicketField = Readonly<{ name: string; type: string; required: boolean; summary: string; schema: Record<string, unknown> }>;
export const TICKET_FIELDS: readonly TicketField[];
export const SCHEMA_ID: string;
/** Categories @adlc/ticket-sync round-trips; the published schema stays
 *  permissive, so this is an authoring-time check, not a stored constraint. */
export const SYNC_CATEGORIES: readonly string[];
/** A warning for a category ticket-sync would reject, or null when it is fine. */
export function categoryWarning(category: unknown): string | null;
export function renderCommandHelp(command: string | undefined): string | null;
export function renderUsage(): string;
export function ticketJsonSchema(): Record<string, unknown>;
export function serializeTicketJsonSchema(): string;
// ---- store layout and hash domains ----
export type TicketManifest = Readonly<{ format: string; version: number }>;
export const ACTIVE_MANIFEST: TicketManifest;
export const ARCHIVE_MANIFEST: TicketManifest;
export const ACTIVE_DIRECTORY: string;
export const ARCHIVE_DIRECTORY: string;
export const LEGACY_FILE: string;
export const LEGACY_ARCHIVE_FILE: string;
export const LOCK_DIRECTORY: string;
export const TRANSACTION_DIRECTORY: string;
export const TICKET_HASH_DOMAIN: string;
export const STORE_HASH_DOMAIN: string;

// ---- canonicalization ----
/** Sort order for ticket ids; negative, zero, or positive like any comparator. */
export function compareTicketIds(left: string, right: string): number;
/** The canonical (key-sorted, normalized) form of a value, before serialization. */
export function canonicalValue(value: unknown): unknown;
export function sha256(value: string | Uint8Array): string;
export function ticketSlug(id: string): string;
/** JSON-representable values — the only domain deepClone round-trips faithfully. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
/**
 * Structural clone via JSON.
 *
 * Returns `JsonValue`, NOT the input type. Four consecutive review rounds found
 * a different way `<T>(value: T): T` was false — Date became an ISO string, NaN
 * and the infinities became null, sparse arrays and undefined elements became
 * null, and non-canonical index keys like "01" or 4294967295 were dropped
 * silently. Each round added a guard; each round JSON found another gap,
 * because the promise itself is the defect: JSON round-tripping does not
 * preserve types, and no amount of input validation makes it.
 *
 * Callers that know their shape can assert it. That is one visible cast at the
 * call site instead of a compiler-blessed lie at every one.
 */
export function deepClone(value: JsonValue): JsonValue;
export function deepFreeze<T>(value: T): Readonly<T>;

// ---- store constructors ----
export function activeDirectoryStore(root?: string): DirectoryTicketStore;
export function archiveDirectoryStore(root?: string): DirectoryTicketStore;

// ---- lock ----
export type TicketLockMetadata = {
  version: number;
  pid: number;
  pidStartTime?: string | null;
  hostname: string;
  startedAt: string;
  command: string;
  transactionId: string | null;
  token?: string;
};
export type TicketLockHandle = {
  path: string;
  metadata: TicketLockMetadata;
  token: string;
  ino: number;
};
/** The current lock holder's metadata, or null when unlocked or unreadable. */
export function readTicketLock(root?: string): TicketLockMetadata | null;

// ---- active-ticket pointer ----
export const CURRENT_TICKET_FILE: string;
/** The one id key a pointer should use; the aliases below are 1.x-only. */
export const CANONICAL_ID_KEY: 'id';
/** Accepted but deprecated pointer id keys, removed in 2.0. */
export const DEPRECATED_ID_KEYS: readonly string[];
/** Every pointer read returns this discriminated union; `ok: false` is fail-closed. */
export type TicketOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; kind: TicketErrorKind; code: string; message: string };
export type ActiveTicketPointer = {
  present: boolean;
  id?: string;
  ticketHash?: string | null;
  legacyString?: boolean;
  deprecatedAlias?: string;
};
export type ActiveTicketSelection = {
  id: string;
  pointerPresent: boolean;
  ticketHash: string | null;
  legacyString: boolean;
  deprecatedAlias?: string;
};
export type ActiveTicketResolution = {
  id: string;
  ticket: Readonly<Ticket>;
  ticketHash: string;
  storeHash: string;
  warnings: string[];
  deprecatedAlias?: string;
};
export function readActiveTicketPointer(root?: string): TicketOutcome<ActiveTicketPointer>;
/** Identity only — no store is consulted, so staleness is not decidable here.
 *  `value: null` means "no active ticket", the only allow-with-no-ticket outcome. */
export function resolveActiveTicketId(options?: { root?: string; env?: Record<string, string | undefined> }): TicketOutcome<ActiveTicketSelection | null>;
/** Resolves against a loaded snapshot and verifies the pinned hash.
 *  `allowLegacyPointer` is the documented 1.x bridge for a hash-less pointer;
 *  a hash that IS present is always verified. */
export function resolveActiveTicketAgainst(
  snapshot: TicketSnapshot,
  options?: { root?: string; env?: Record<string, string | undefined>; allowLegacyPointer?: boolean },
): TicketOutcome<ActiveTicketResolution | null>;
/** Writes the canonical `{id, ticketHash}` pointer atomically; returns its path. */
export function writeActiveTicket(root: string, pointer: { id: string; ticketHash: string }): string;

// ---- O(1) active-rail hook index ----
export const ACTIVE_RAIL_INDEX_FILE: '.adlc/.active-rail-index.json';
export function computeDirectoryStoreFingerprint(storePath: string): string | null;
export type ActiveRailIndexResult = {
  ok: boolean;
  tickets: readonly Readonly<Ticket>[];
  activeTicket: Readonly<Ticket> | null;
  rails: string[];
  boundTicket: boolean;
  source: 'none' | 'memory-cache' | 'index-cache' | 'full-load' | 'error';
  error: string | null;
};
export function readActiveRailIndex(
  root: string | null | undefined,
  options?: { storeOverride?: string | null; env?: Record<string, string | undefined>; writeCache?: boolean; key?: string | null },
): ActiveRailIndexResult;

export type EditorRunner = (editor: string, path: string) => void;
export function splitEditorCommand(editor: unknown): string[];
export const spawnEditor: EditorRunner;
export type EditSession = { plan: TicketPlan; draftPath: string };
/** The draft at `draftPath` outlives this call: a dry run must not destroy the
 *  work it is previewing. Delete it once the plan is applied. */
export function planEditSession(service: TicketService, id: string, options?: { authorized?: boolean; editor?: string; runEditor?: EditorRunner; onEdited?: (edited: Ticket) => void }): EditSession;
export function detectTicketStore(options?: Record<string, unknown>): LegacyTicketStore | DirectoryTicketStore;
export function loadTicketSnapshot(options?: Record<string, unknown>): TicketSnapshot;
export function pendingTransactions(root?: string): string[];
export function resolveStoreOverride(options?: Record<string, unknown>): string | null;
export function acquireTicketLock(root?: string, options?: Record<string, unknown>): TicketLockHandle;
/** The outcome of a release. NEVER throws: release runs from `finally` blocks,
 *  where a throw would replace the real result of an operation that may already
 *  have committed. `released: false` with code LOCK_STRANDED means the lock
 *  directory is still on disk and a human has to remove it. */
export type LockReleaseOutcome =
  | { released: true }
  | { released: false; reason: 'no-lock' | 'not-ours'; path?: string }
  | { released: false; reason: 'unverifiable' | 'remove-failed'; code: 'LOCK_STRANDED'; path: string; cause?: unknown };
export function releaseTicketLock(lock: unknown, options?: { removeLock?: (path: string, options?: unknown) => void; renameLock?: (from: string, to: string) => void }): LockReleaseOutcome;
export function withTicketLock<T>(root: string | undefined, fn: (lock: TicketLockHandle) => T, options?: Record<string, unknown>): T;
export function applyDirectoryTransaction(store: DirectoryTicketStore, tickets: Ticket[], options?: Record<string, unknown>): TicketSnapshot;
export function applyLegacyTransaction(store: LegacyTicketStore, tickets: Ticket[], options?: Record<string, unknown>): TicketSnapshot;
export function recoverDirectoryTransaction(store: LegacyTicketStore | DirectoryTicketStore, transactionId: string, options: { root?: string; direction: 'complete' | 'rollback'; key?: string | null; allowUnsigned?: boolean }): TicketSnapshot;
export function initializeDirectoryStore(path: string): void;
export function initializeTicketStores(root?: string): Record<string, unknown>;
export function archiveTicket(store: DirectoryTicketStore, archivePath: string, id: string, options?: Record<string, unknown>): { active: TicketSnapshot; archived: Ticket };
export type SkippedArchiveTicket = { id: string; reason: 'inbound-active-edge'; referencedBy: string[] };
export type ArchiveCompletedResult =
  | { dryRun: true; archivedIds: string[]; skippedIds: SkippedArchiveTicket[]; remainingCount: number; expectedSnapshotHash: string }
  | { dryRun: false; applied: boolean; archivedIds: string[]; skippedIds: SkippedArchiveTicket[]; remainingCount: number; storeHash: string; active: TicketSnapshot };
export function archiveCompletedTickets(
  activeStore: DirectoryTicketStore,
  archivePath: string,
  options?: {
    expectedSnapshotHash?: string;
    reason?: string;
    sourceRevision?: string | null;
    root?: string;
    authorized?: boolean;
    write?: boolean;
    faultInjector?: ((step: string, context: unknown) => void) | null;
    key?: string | null;
    allowUnsigned?: boolean;
  },
): ArchiveCompletedResult;
export function restoreTicket(store: DirectoryTicketStore, archivePath: string, id: string, options?: Record<string, unknown>): { active: TicketSnapshot; ticket: Ticket };
export function migrationPlan(root?: string): Record<string, unknown>;
export function migrateLegacyStore(root?: string, options?: { write?: boolean; yes?: boolean; requireClean?: boolean; faultInjector?: (step: string, context: unknown) => void; key?: string | null; allowUnsigned?: boolean }): Record<string, unknown>;
export function recoverMigration(root: string, id: string, options: { direction: 'complete' | 'rollback'; key?: string | null; allowUnsigned?: boolean }): TicketSnapshot;
/** Refuses (UNSAFE_EXPORT_TARGET) when `outputPath` resolves onto any ticket store, the source store included. */
export function exportLegacyStore(store: LegacyTicketStore | DirectoryTicketStore, outputPath: string, options?: { root?: string }): TicketSnapshot;
export function doctorTicketStore(store: LegacyTicketStore | DirectoryTicketStore, options?: { root?: string; archive?: boolean; key?: string | null }): Record<string, unknown>;
/** How a `.lineage` token relates to THIS checkout, decided from the arguments
 *  alone. `foreign` is another branch's token (or any token on a detached HEAD,
 *  `branch === null`) — informational, never a doctor failure. `stale` is this
 *  branch's token naming a segment that is gone or caching a ULID the segment
 *  does not carry. */
export type LineageTokenClassification =
  | { kind: 'none' }
  | { kind: 'foreign'; segment: string; ulid: string; branch: string }
  | { kind: 'stale'; segment: string; ulid: string; reason: string }
  | { kind: 'ok'; segment: string; ulid: string };
export function classifyLineageToken(
  token: { segment: string; ulid: string; branch: string } | null | undefined,
  branch: string | null,
  validSegments: readonly string[],
): LineageTokenClassification;
export function recordTicketEvidence(root: string, options: Record<string, unknown>): Record<string, unknown>;
export function withManifestLock<T>(path: string, fn: () => T, options?: { retries?: number; delayMs?: number }): T;
export function isSegmentedRepo(dir: string): boolean;
export function resolveOpenSegment(dir: string, options?: { cwd?: string; key?: string | null; publicKey?: string | null }): { name: string; isNew: boolean; anchor?: Record<string, unknown> | null; branch?: string };
export function peekOpenSegment(dir: string, options?: { cwd?: string }): { name: string; isNew: boolean } | null;
export function recoverOpenSegment(dir: string, options?: { cwd?: string }): { name: string; isNew: false } | null;
export function discoverSegments(dir: string): { valid: string[]; invalid: { name: string; reason: string }[] };
export function readLineageToken(dir: string): { segment: string; ulid: string; branch: string } | null;
export function ulidOf(segmentName: string): string;
export function readForestEntries(dir: string): Record<string, unknown>[];
export function readOwnChains(dir: string, options?: { cwd?: string; allowRecovery?: boolean; key?: string | null; publicKey?: string | null }): Record<string, unknown>[][];
export function forestChainsIntact(dir: string, options?: { key?: string | null; publicKey?: string | null }): boolean;
export const ADMIN_PUB_FILENAME: 'admin.pub';
export const ED25519_EPOCH_CHECKPOINT_GATE: 'ed25519-epoch-checkpoint';
export const ED25519_EPOCH_CHECKPOINT_VERSION: 1;
export type Ed25519EpochCheckpointData = {
  version: 1;
  reason: string;
  rootSha256: string | null;
  rootLines: number;
  segments: Record<string, { sha256: string; lines: number }>;
  batchCount?: number;
  segmentCount?: number;
  segmentsDigest?: string;
};
export function validateEd25519EpochCheckpointData(data: unknown): { ok: true } | { ok: false; reason: string };
export function buildEd25519EpochCheckpointData(dir?: string, opts?: { reason?: string }): Ed25519EpochCheckpointData;
export function writeEd25519EpochCheckpoint(
  dir: string | undefined,
  opts: { key: string; reason?: string; branch?: string; ulid?: string; now?: () => number },
): {
  segment: string;
  entry: Record<string, unknown>;
  entries: Record<string, unknown>[];
  data: Ed25519EpochCheckpointData;
  verified: ManifestForestVerification;
};
export function readAdminPublicKey(dir?: string):
  | { status: 'absent'; publicKey: null }
  | { status: 'ok'; publicKey: string }
  | { status: 'error'; reason: string };
export function entrySigValid(key: string | null, entry: Record<string, unknown>, opts?: { publicKey?: string | null }): boolean;
export function canonicalEntryBytes(entry: Record<string, unknown>): string;
export function segmentPath(dir: string, name: string): string;
export function lineagePath(dir: string): string;
export function verifyChain(
  nonEmpty: ReadonlyArray<{ line: string; lineNo: number }>,
  opts: { key: string | null; publicKey?: string | null; requireSignatures: boolean; anchorOnFirst: boolean; allowPreEd25519Only?: boolean }
): {
  valid: boolean;
  message: string;
  count: number;
  signed: boolean;
  break: { seq: number | null; lineNo: number | null; reason: string } | null;
  lastRawLine: string | null;
  firstAnchor: Record<string, unknown> | null | undefined;
  sawSignedEntry: boolean;
  firstUnsigned: { seq: number; lineNo: number } | null;
  sawEd25519Entry: boolean;
  firstNonEd25519: { seq: number; lineNo: number } | null;
  sawSigField: boolean;
  nonEd25519Count: number;
};
export type Ed25519CutoverInfo = {
  segment: string;
  seq: number;
  rootSha256: string | null;
  rootLines: number;
  attestedSegments: number;
};
export type ManifestForestVerification = {
  valid: boolean;
  message: string;
  count: number;
  segments: number;
  signed: boolean;
  break: { seq: number | null; lineNo: number | null; reason: string; segment: string } | null;
  ed25519Cutover?: Ed25519CutoverInfo;
};
export function verifyManifestForest(
  dir?: string,
  opts?: { requireSignatures?: boolean; requireEntries?: boolean; key?: string | null; publicKey?: string | null }
): ManifestForestVerification;

// ---- manifest compaction (ADR-0015) ----
export const COMPACTION_GATE: 'manifest-compaction';
export const COMPACTION_BATCH_GATE: 'manifest-compaction-batch';
export const COMPACTION_RETAINED_BATCH_GATE: 'manifest-compaction-retained-batch';
export const COMPACTION_SCHEMA_VERSION: 1;
export type CompactedSegmentRecord = {
  segment: string;
  entries: number;
  bytes: number;
  sha256: string;
  firstSeq: number;
  lastSeq: number;
  firstLineHash: string;
  lastLineHash: string;
  anchor: Record<string, unknown> | null;
  preEd25519Lines?: number;
  preEd25519Sha256?: string;
};
export type CompactManifestOptions = {
  dryRun?: boolean;
  key?: string | null;
  publicKey?: string | null;
  cwd?: string;
  keepRecent?: number;
  segments?: readonly string[] | null;
  minSegments?: number;
  reason?: string;
  now?: () => number;
  ulid?: string;
  faultInjector?: ((step: string, context: Record<string, unknown>) => void) | null;
};
export type CompactManifestResult = {
  dryRun: boolean;
  applied: boolean;
  reason: string;
  targetSegment: string | null;
  compactedSegments: string[];
  retainedSegments: string[];
  skippedSegments: Array<{ segment: string; reason: string }>;
  compactedSegmentCount: number;
  retainedSegmentCount: number;
  compactedEntryCount: number;
  newSegmentEntryCount: number;
  compactedBytes: number;
  newSegmentBytes: number;
  bytesReclaimed: number;
  preservedRevocations: number;
  preservedBypassMarker: boolean;
  checkpoint: Record<string, unknown> | null;
  verified?: ManifestForestVerification;
};
export function planManifestCompaction(dir?: string, opts?: CompactManifestOptions): CompactManifestResult;
export function compactManifestSegments(dir?: string, opts?: CompactManifestOptions): CompactManifestResult;
export function readCompactedSegments(entries: readonly Record<string, unknown>[]): CompactedSegmentRecord[];
export function normalizeManifestDirAndCwd(dir?: string, opts?: { cwd?: string | null; [key: string]: unknown }): { dir: string; cwd: string };
export function deriveSlug(branchName: string): string;
export function generateSegmentUlid(now?: number, entropy?: NodeBuffer): string;
export function currentBranch(cwd?: string): string | null;
export function fsyncFile(path: string): void;
export function fsyncDirectory(path: string): boolean;
export function durableMkdir(path: string): void;
export function storeHashFromPairs(pairs: ReadonlyArray<readonly [string, string]>): string;
export function durableWrite(path: string, content: string | Uint8Array): void;
export function writeFileAtomic(filePath: string, content: string | Uint8Array, options?: { mode?: number }): void;
export function durableCopy(source: string, target: string): void;
export function durableRename(source: string, target: string): void;
export function durableRemove(path: string, options?: Record<string, unknown>): void;
export function resolveActiveTicket(snapshot: TicketSnapshot, options?: Record<string, unknown>): { id: string; ticket: Readonly<Ticket>; ticketHash: string; storeHash: string } | null;
export function verifyEvidenceBinding(evidence: Record<string, unknown>, snapshot: TicketSnapshot): true;
export function serializePlan(plan: TicketPlan): Record<string, unknown>;
export function asTicketResult<T>(fn: () => T): { ok: true; value: T; warnings: unknown[] } | { ok: false; kind: TicketErrorKind; code: string; message: string; details?: unknown };
export function exitCodeFor(error: { kind?: TicketErrorKind }): 1 | 2;
export function shouldOfferLegacyMigration(store: unknown, flags?: Record<string, unknown>, io?: { input?: { isTTY?: boolean }; output?: { isTTY?: boolean } }): boolean;
export function offerLegacyMigration(store: LegacyTicketStore, root: string, flags?: Record<string, unknown>, dependencies?: Record<string, unknown> & { key?: string | null; allowUnsigned?: boolean }): Promise<LegacyTicketStore | DirectoryTicketStore>;

// #235 — manifest-rail hygiene
export const MANIFEST_BASENAMES: readonly string[];
export function discoverManifests(root?: string): string[];
export function coversManifest(glob: unknown, manifestPaths: readonly string[]): boolean;
export function manifestCoveringRails(rails: unknown, manifestPaths: readonly string[]): string[];

/**
 * Whether the store is a FROZEN TRUST ROOT: at least one ticket declares a rail,
 * completed tickets included (#162). Every mutation of such a store is an audited
 * override. Fails closed — anything unreadable as a definite "no rails" is true.
 */
export function storeDeclaresRails(tickets: unknown): boolean;
/** The repo-wide predicate: rails declared in the active store OR the archive. */
export function repoDeclaresRails(root: string, tickets: unknown): boolean;
/** Throw unless this write's audit entry can be signed. For callers that have already settled the predicate. */
export function assertWriteIsSignable(options?: { key: string | null; allowUnsigned?: boolean }): void;
/** Whether the store is a trust root (so the caller owes an audit entry); throws when it is and the write cannot be signed. */
export function assertSignableTrustRootWrite(tickets: unknown, options?: { key: string | null; allowUnsigned?: boolean; root?: string }): boolean;

/**
 * The manifest-key parameter contract (spec: manifest-key-hermeticity, Layer 2).
 * A non-empty string is a key; null is "explicitly no key"; undefined, '' and
 * non-strings THROW — library code never falls back to the environment. Every
 * evidence-writing/verifying option bag above accepts `key: string | null`.
 */
export function validateKeyParam(key: string | null): string | null;
/** Bin-side env resolution: the set, non-empty ADLC_MANIFEST_KEY, else null. */
export function resolveKeyFromEnv(env?: Record<string, string | undefined>): string | null;
