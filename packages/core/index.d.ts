import type { ParseArgsConfig } from 'node:util';

export const ADLC_DIR: string;
export const TICKETS_PATH: string;
export const TICKET_TRUST_ROOT_RAILS: readonly string[];
export const MANIFEST_TRUST_ROOT_RAILS: readonly string[];

export type TrustRootsManifest = {
  readonly immutableDefaults: readonly string[];
  readonly repoTrustRoots: readonly string[];
  readonly inSessionTrustRoots: readonly string[];
  readonly crossModelFiles: readonly string[];
  readonly crossModelPrefixes: readonly string[];
  readonly ciControlPrefixes: readonly string[];
  readonly policyPrefixes: readonly string[];
  readonly producerPrefixes: readonly string[];
};
export const TRUST_ROOT_CATEGORIES: readonly (keyof TrustRootsManifest)[];
export const TRUST_ROOTS: TrustRootsManifest;
export function parseTrustRootsJson(rawJson: string | Record<string, unknown>): TrustRootsManifest;

export type ParsedArgs = {
  readonly values: Record<string, string | boolean | string[] | boolean[] | undefined>;
  readonly positionals: string[];
};
export function parseArgs(config?: ParseArgsConfig & { usage?: string | (() => void) }): ParsedArgs;
export function pass(message?: string): never;
export function gateFail(message?: string, details?: unknown): never;
export function opError(message?: string): never;
export function printJson(value: unknown): void;
export function isPlainObject(value: unknown): value is Record<string, unknown>;
export interface OpError extends Error {
  readonly isOpError: true;
}
export const OpError: {
  new (message?: string): OpError;
  readonly prototype: OpError;
};
export function readStdin(): Promise<string>;
export function promptOnly(prompts: string | readonly string[]): never;
export function tokenizeCommand(template: string): string[];

export type ModelTier = 'cheap' | 'mid' | 'frontier';
export type Provider = {
  readonly name: string;
  readonly apiKey?: string;
  readonly models: Record<string, string>;
  readonly send?: (options: CompletionRequest) => Promise<string>;
};
export type Usage = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens: number;
  readonly provider: string;
  readonly model: string;
  readonly tier?: ModelTier | string;
};
export type AttestationMode = 'self-context' | 'headless-cli' | 'api';
export type CompletionMeta = {
  readonly provider: string;
  readonly model: string;
  readonly tier?: ModelTier | string;
  readonly attestationMode: AttestationMode;
  readonly executionWitnessed: true;
  readonly usage: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedTokens: number;
  } | null;
};
export type CompletionOptions = {
  readonly tier?: ModelTier | string;
  readonly model?: string;
  readonly system?: string;
  readonly prompt: string;
  readonly maxTokens?: number;
  /**
   * Per-invocation provider override (e.g. a CLI `--provider` flag), mirroring
   * ADLC_PROVIDER but scoped to this one call; takes precedence over
   * ADLC_PROVIDER. Omit it and single-provider auto-detect remains the
   * default (cost/latency per ADR-0007).
   */
  readonly provider?: string;
  /**
   * Optional side-channel fired synchronously right before `complete`
   * returns, with the normalized usage the provider reported (agy never
   * calls it — there is no metered usage to report there). Additive: omit
   * it and behavior is unchanged.
   */
  readonly onUsage?: (usage: Usage) => void;
  readonly onCompleteMeta?: (meta: CompletionMeta) => void;
  /**
   * Marks the system/prompt as a prompt-cache candidate on providers that
   * support explicit cache breakpoints (currently anthropic only). Only set
   * this when the SAME {system, prompt} pair will genuinely be sent again —
   * a cache write costs more than a plain input token and only pays off on
   * a later read. `complete()` defaults this to `false`; `fan()` defaults
   * it to `true` (it exists specifically to resend one prompt N times).
   */
  readonly cacheable?: boolean;
  readonly timeoutMs?: number;
};
export type CompletionRequest = CompletionOptions & {
  readonly apiKey: string;
  readonly model: string;
};
export type FanResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: string };
export type FanProvidersResult =
  | { readonly ok: true; readonly value: string; readonly provider: string }
  | { readonly ok: false; readonly error: string; readonly provider: string };

/** Names of all known providers, in auto-detect priority order. */
export const PROVIDER_NAMES: readonly string[];
export const CLI_PROVIDER_NAMES: readonly string[];
export const CLAUDE_CLI_MODELS: Readonly<Record<ModelTier, string>>;
export const CODEX_CLI_MODELS: Readonly<Record<ModelTier, string>>;
export const DEFAULT_PROVIDER_MODELS: Readonly<Record<string, Readonly<Record<ModelTier, string>>>>;
export const VALID_ATTESTATION_MODES: readonly AttestationMode[];
export const STRUCTURAL_FALLBACK_OPERATORS: ReadonlyArray<{
  readonly name: string;
  readonly apply: (line: string, ctx?: { readonly codeMask?: string }) => string | null;
}>;
export function dropObjectArgKey(line: string, ctx?: { readonly codeMask?: string }): string | null;

export function isAgyTimeout(output: string): boolean;
export function parseAgyTimeoutMs(spec?: string): number;
export function inferModelProviderFamily(modelId: unknown): 'anthropic' | 'google' | 'openai' | '';
export function normalizeProviderFamily(
  provider: unknown,
  options?: { readonly model?: unknown; readonly allowUnknown?: boolean }
): string;
export function findingIdentity(finding: unknown, options?: { readonly includeSeverity?: boolean }): string | null;
export function canDeferFinding(openSeverity: unknown, nextSeverity: unknown): boolean;
/** Map Gemini `usageMetadata` to usage; thinking tokens count as output. */
export function usageFromGemini(raw: unknown): { inputTokens: number; outputTokens: number; cachedTokens: number } | null;
export function complete(options: CompletionOptions, env?: Record<string, string | undefined>): Promise<string>;
export function fan(options: CompletionOptions, count: number, env?: Record<string, string | undefined>): Promise<FanResult[]>;
export function fanProviders(
  options: CompletionOptions,
  providerNames: readonly string[],
  env?: Record<string, string | undefined>
): Promise<FanProvidersResult[]>;
export function extractJson(text: string): unknown;
export function detectProvider(env?: Record<string, string | undefined>, forceProvider?: string): Provider | null;
export function resolveModel(
  provider: Pick<Provider, 'models'>,
  options?: { readonly tier?: ModelTier | string; readonly model?: string },
  env?: Record<string, string | undefined>
): string;

export const GIT_MAX_BUFFER: number;
export function git(args: readonly string[], opts?: {
  cwd?: string;
  stdio?: unknown;
  encoding?: string;
  maxBuffer?: number;
  [key: string]: unknown;
}): string;
export function gitDiff(base?: string, cwd?: string): string;
export function changedFiles(base?: string, cwd?: string): string[];
/**
 * Split raw NUL-delimited `git ... -z` output into path strings, failing closed
 * on any path that does not round-trip UTF-8 (#249). Pass the Buffer, not a
 * decoded string, so lossy-decode aliasing is detectable.
 */
export function splitNulPaths(raw: Buffer | string): string[];
export function isDirty(cwd?: string): boolean;
export function isGitRepo(cwd?: string): boolean;
export function repoRoot(cwd?: string): string;
export function refExists(ref: string, cwd?: string): boolean;
export function resolveBase(cwd?: string, candidates?: string[]): string | null;
export function coChange(limit?: number, cwd?: string): {
  pairCounts: Record<string, number>;
  fileCounts: Record<string, number>;
};
export function churn(limit?: number, cwd?: string): Record<string, number>;

export function appendEntry<T = unknown>(name: string, entry: T, dir?: string): T;
export function appendEntries<T = unknown>(
  name: string,
  entriesOrFactory: T[] | ((state: { entries: unknown[]; skipped: Array<{ line: number; error: string }>; rawLines: string[]; lastRawLine: string | null }) => T[]),
  dir?: string
): T[];
export function withLedgerLock<T>(target: string, fn: () => T, options?: { retries?: number; delayMs?: number; staleMs?: number; isPidAlive?: (pid: number) => boolean; procStartTime?: (pid: number) => string | null; now?: () => number }): T;
export function readEntries<T = unknown>(
  name: string,
  dir?: string
): { entries: T[]; skipped: Array<{ line: number; error: string }> };
export function ledgerPath(name: string, dir?: string): string;
/**
 * Fail closed on a findings entry unfit for the COMMITTED ledger (ADR 0014):
 * credential shapes anywhere in the serialized entry, multi-line `desc`, or a
 * dump-length `desc`. Applied automatically by appendEntries for the `findings`
 * ledger, so every producer is covered.
 */
export function assertPublishableFinding(entry: unknown): void;

export function sha256(input: string | Uint8Array): string;
export function canonicalJson(value: unknown): string;
export function hashFiles(
  files: readonly string[],
  readFile?: (path: string) => string | Uint8Array
): Record<string, string | null>;

export function validateTicket(ticket: unknown): string[];
export function loadTickets(path?: string): { tickets: unknown[]; snapshot: unknown | null; errors: string[] };
export function ticketStoreExists(root?: string, override?: string | null): boolean;
export function topoSort(tickets: Array<{ id: string; edges?: Array<{ to: string }> }>): {
  order: string[];
  cycle: string[] | null;
};
export function activeTickets<T extends { id: string; completed?: boolean; edges?: Array<{ to: string }> }>(
  tickets: readonly T[]
): T[];
export function computeFloat(tickets: Array<{ id: string; duration?: number; edges?: Array<{ to: string }> }>): unknown;
export function globMatch(pattern: string, path: string): boolean;
export function scopesOverlap(left: unknown, right: unknown): boolean;
export function inScope(ticket: unknown, path: string): boolean;
export function pairKey(left: string, right: string): string;

export function resolveRevision(options?: {
  cwd?: string;
  revision?: string | null;
  ignorePaths?: string[];
}): string | null;

/**
 * Attestation identity bound to the REVIEWED CHANGE rather than the whole worktree (#365):
 * `git-change:<base_sha>:<sha256>`. Derived from tree objects (mode + blob sha per changed
 * path), so it does not vary with git configuration. Returns null when `base` is absent or
 * unresolvable.
 */
export function resolveChangeSetRevision(options?: {
  cwd?: string;
  base?: string;
  revision?: string | null;
  ignorePaths?: string[];
}): string | null;

export function isChangeSetRevision(revision: unknown): boolean;
export function changeSetBase(revision: unknown): string | null;
export function changeSetDigest(revision: unknown): string | null;

/**
 * Untracked-and-NOT-ignored paths present in the working tree right now (#365 Decision 2 /
 * AC15). Gitignored paths (e.g. node_modules) are always excluded. Throws if `cwd` is not a
 * git repository, matching resolveRevision's fail-closed posture.
 */
export function untrackedNonIgnoredPaths(options?: {
  cwd?: string;
  ignorePaths?: string[];
}): string[];

export const RISK_TIER_PATTERNS: Readonly<Record<string, readonly string[]>>;
export function matchRiskTier(path: string): { tier: string; pattern: string } | null;
export function classifyRiskTier(paths?: readonly string[]): {
  gated: boolean;
  matches: Array<{ path: string; tier: string; pattern: string }>;
};
export function decideAdversarialReviewNotice(options?: {
  changedPaths?: readonly string[];
  manifestEntries?: readonly unknown[];
  ticketId?: string | null;
  requireExplicitVerdict?: boolean;
}): {
  needed: boolean;
  matches: Array<{ path: string; tier: string; pattern: string }>;
};

export type ProsecutionLens = {
  readonly key: string;
  readonly agent: string;
  readonly focus: string;
};
export type ProsecutionFinding = {
  readonly severity?: 'critical' | 'high' | 'medium' | 'low' | string;
  readonly file?: string;
  readonly line_start?: number;
  readonly line_end?: number;
  readonly title?: string;
  readonly [key: string]: unknown;
};
export type VerifierVote = { readonly real?: boolean };
export const LENSES: readonly ProsecutionLens[];
export const VERIFIER: ProsecutionLens;
export const ALL_AGENTS: readonly string[];
export function findingKey(finding: ProsecutionFinding): string;
export function dedupeFindings(
  findings?: readonly ProsecutionFinding[] | null
): ProsecutionFinding[];
export function survivesVerification(
  votes?: ReadonlyArray<VerifierVote | null | undefined> | null,
  options?: { threshold?: number }
): boolean;
export function shouldContinue(state: {
  freshThisRound: number;
  dryStreak: number;
  maxDry?: number;
}): { continue: boolean; dryStreak: number };

export type RecordableFinding = {
  readonly file: string;
  readonly desc: string;
  readonly category?: string;
  readonly severity?: string;
  readonly line?: number;
  readonly verdict?: string;
};
export type LedgerFinding = {
  ts: string;
  tool: string;
  file: string;
  line: number;
  category: string;
  severity: string;
  desc: string;
  verdict: string;
};
export function recordFinding(finding: RecordableFinding, dir?: string): LedgerFinding;

export function matchFenceOpen(line: string): { char: string; len: number } | null;
export function isFenceClose(line: string, char: string, len: number): boolean;
export function computeFencedLines(content: string, opts?: { unclosedToEof?: boolean }): Set<number>;

export function ensureGitignore(root: string): { path: string; added: string[]; changed: boolean };
export function ensureTicketStore(root: string): {
  backend: 'legacy' | 'directory';
  created: boolean;
  legacyMigrationAvailable: boolean;
  activeCreated?: boolean;
  archiveCreated?: boolean;
};
export function ensureFormatterIgnores(root: string): {
  biome: { path: string | null; detected: boolean; changed: boolean; skipped?: string };
  prettier: { path: string; detected: boolean; changed: boolean };
  eslint: {
    path: string | (string | null)[] | null;
    detected: boolean;
    changed: boolean;
    skipped?: string;
    sources?: { eslintrc: unknown; eslintignore: unknown };
  };
};

export type JsLexemeKind =
  | 'code'
  | 'line-comment'
  | 'block-comment'
  | 'string'
  | 'template'
  | 'regex';
export type JsLexemeSpan = {
  readonly kind: JsLexemeKind;
  readonly start: number;
  readonly end: number;
  readonly startLine: number;
  readonly startCol: number;
  readonly endLine: number;
  readonly endCol: number;
  readonly text: string;
};
export type JsLexemeScan = {
  readonly spans: readonly JsLexemeSpan[];
  readonly comments: readonly JsLexemeSpan[];
  readonly codeMask: string;
  readonly codeLines: readonly string[];
  readonly commentFreeMask: string;
  readonly commentFreeLines: readonly string[];
  readonly unterminated: boolean;
};
export function scanJsLexemes(source: string): JsLexemeScan;

export namespace mutate {
  export const OPERATORS: ReadonlyArray<{
    readonly name: string;
    readonly apply: (line: string, ctx?: { readonly codeMask?: string; readonly commentFreeMask?: string }) => string | null;
  }>;
  export function generateMutants(...args: unknown[]): unknown;
  export function applyMutant(...args: unknown[]): unknown;
  export function changedLinesFromDiff(...args: unknown[]): unknown;
  /** Classify a unified-diff hunk body line by its first character only. */
  export function classifyDiffBodyLine(line: string): "add" | "delete" | "marker" | "context";
  /** Split an identifier into lowercase segments (snake_case and camelCase alike). */
  export function identifierSegments(name: string): string[];
  /** True when the identifier names a TUNING knob (mask it) rather than a BOUNDARY (mutate it). */
  export function isTuningIdentifier(name: string): boolean;
  /** Blank string and template literal contents while preserving exact line length. */
  export function maskStringLiterals(line: string): string;
  /** Scan JS/TS source into lossless lexical spans and length-preserving masks. */
  export function scanJsLexemes(source: string): JsLexemeScan;
}

// lib/shell.mjs — shell-command classification for in-session rail gating
export function collectPatchPaths(text: string, out: Set<string>): void;
export function shellTokens(text: string): string[];
export function looksPathLike(value: string): boolean;
export function looksBarePathLike(value: string): boolean;
export function keyValuePath(value: string): string | null;
export function hasUnquotedFileRedirect(text: string): boolean;
export function shellHasProcessSubstitution(text: string): boolean;
export function shellHasMutation(text: string): boolean;
export function shellHasOpaqueMutation(text: string): boolean;
export function shellIsPositivelyReadOnly(text: string): boolean;
export function shellHasWriteOption(text: string): boolean;
export function shellChangesCwd(text: string): boolean;
export function shellHasExpansion(text: string): boolean;
export function collectShellPaths(text: string, out: Set<string>): void;
export function classifyShellCommand(text: string): {
  readOnly: boolean;
  mutating: boolean;
  opaque: boolean;
  changesCwd: boolean;
  expands: boolean;
  writeOption: boolean;
  paths: string[];
};

// lib/railpath.mjs
export function resolveRailPath(filePath: string, root: string): string;
export function segmentsOf(p: string): string[];
export function isAncestorDirOfRail(targetPath: string, rail: string): boolean;
export function isRailMatch(rail: string, targetPath: string, options?: { readonly checkAncestorDir?: boolean }): boolean;

// lib/text.mjs — shared text-shaping helpers for capping prompt payloads
export function tail(str: string, maxChars?: number): string;
export function reasonList(heading: string, reasons: readonly string[]): string;
export function fence(label: string, content: string, maxChars: number, opts?: { bias?: 'head' | 'tail' }): string;

export type SyntaxLanguage = 'javascript' | 'typescript';
export type SyntaxCheckResult = 'valid' | 'invalid' | 'unknown';
export function syntaxLanguage(file: string): SyntaxLanguage | null;
export function resolveTypeScript(filePath: string): { path: string; version: string } | null;
export function checkSyntaxDetail(filePath: string, cwd: string, execPath?: string): {
  verdict: SyntaxCheckResult;
  detail: string | null;
};
export function checkSyntax(filePath: string, cwd: string, execPath?: string): SyntaxCheckResult;
export function syntaxCheckProblem(filePath: string): string | null;
export function createTypeScriptSyntaxWorker(execPath?: string): {
  check(filePath: string): Promise<{ verdict: SyntaxCheckResult; detail: string | null }>;
  close(): void;
};
// lib/primitives.mjs
export function writeFileAtomic(
  filePath: string,
  content: string | NodeJS.ArrayBufferView,
  options?: { mode?: number }
): void;
export function readBoundedRegularFile(
  path: string,
  maxBytes?: number,
  deps?: Record<string, unknown>
): string;
export function acquireDirLock(
  lockDir: string,
  options?: {
    staleMs?: number;
    retries?: number;
    delayMs?: number;
    now?: () => number;
    isPidAlive?: (pid: number) => boolean;
    procStartTime?: (pid: number) => string | null;
    host?: string;
  }
): (() => void) & { heartbeat: () => boolean; token: string };
export function heartbeat(
  lockDir: string,
  token: string,
  options?: { now?: () => number }
): boolean;
export function withDirLock<T>(
  lockDir: string,
  fn: (ctx: { release: () => void; heartbeat: () => boolean }) => T,
  options?: {
    staleMs?: number;
    retries?: number;
    delayMs?: number;
    now?: () => number;
    isPidAlive?: (pid: number) => boolean;
    procStartTime?: (pid: number) => string | null;
    host?: string;
  }
): T;
export function redactSecrets<T = unknown>(input: T): T;
export const MASKED_SECRET: string;
export const MASKED_PRIVATE_KEY: string;
export const MASKED_LONG_LINE: string;
export const MAX_MASKED_LINE: number;
export function maskSecretText(text: string): string;
export function maskRemovedSecrets(diff: string): string;
export function readVerdictSource(source: string): Promise<string>;
export function recordPromptOnlyVerdict<T = unknown>(options: {
  gate?: string;
  ticket?: string;
  verdict: string;
  extra?: Record<string, unknown>;
  dir?: string;
  recordFn: (params: { gate?: string; ticket?: string; rawData: string; dir?: string }) => T;
}): T;
export function escapeSeatbeltPath(pathValue: string): string;

// lib/inflight.mjs
export function makeTempPath(targetPath: string, pid?: number): string;
export function writeInflightAtomic(
  targetPath: string,
  content: string | NodeJS.ArrayBufferView,
  options?: { tempPath?: string }
): void;
export function probeOwner(
  pid: unknown,
  killFn?: (pid: number, signal: number) => void
): 'alive' | 'dead' | 'unknown';
export function ownerStateFor(
  recordPid: unknown,
  selfPid?: number,
  probe?: (pid: unknown) => 'alive' | 'dead' | 'unknown'
): 'alive' | 'dead' | 'unknown';
export function isContainedRelPath(relPath: unknown): boolean;
export function resolveTarget(repoRoot: string, relFile: unknown): string | null;
export function sweepStaleTemps(
  targetPath: string,
  options?: {
    probe?: (pid: unknown) => 'alive' | 'dead' | 'unknown';
    selfPid?: number;
  }
): number;
export function clearRecord(recordPath: string): void;

// lib/sandbox-runner.mjs
export type SandboxType = 'bwrap' | 'sandbox-exec';
export type SandboxRunResult = { exitCode: number; stdout: string; stderr: string; timedOut: boolean };
export const SENSITIVE_HOME_DIRS: readonly string[];
export const SENSITIVE_HOME_FILES: readonly string[];
export const USER_EPHEMERAL_ROOTS: readonly string[];
export const SANDBOX_PROFILES: Record<string, { binary: string; description: string }>;
export function sanitizeCandidateEnv(baseEnv?: Record<string, string | undefined>): Record<string, string>;
export function resolveSandboxBinary(name: string, opts?: Record<string, unknown>): string | null;
export function detectSandbox(opts?: { which?: (cmd: string) => string | null; pathEnv?: string; fsOps?: Record<string, unknown>; spawn?: Function }): SandboxType | null;
export function buildSandboxedArgs(
  sandboxType: SandboxType,
  cloneDir: string,
  cmdArgs: string[],
  opts?: Record<string, unknown>
): string[];
export function spawnSandboxed(
  sandboxType: string,
  cloneDir: string,
  cmdArgs: string[],
  spawnOpts?: Record<string, unknown>
): SandboxRunResult;
export function spawnCandidateCmd(
  cmdArgs: string[],
  cloneDir: string,
  opts?: Record<string, unknown>
): SandboxRunResult;
export function buildMacOSSbpl(cloneDir: string, opts?: Record<string, unknown>): string;
export const seatbeltWrap: typeof buildMacOSSbpl;
export function collectMaskedEnvFiles(
  roots: Array<string | null | undefined>,
  cloneDir: string,
  opts?: Record<string, unknown>
): string[];
export function collectWorktreeSiblingMasks(
  roots: Array<string | null | undefined>,
  cloneDir: string,
  workDir?: string
): string[];
export function collectBwrapHomeMasks(homeDir: string | null | undefined, cloneDir: string, workDir: string): string[];
export function resolveEnvMasks(
  roots: Array<string | null | undefined>,
  cloneDir: string,
  opts?: Record<string, unknown>
): string[];
export function resolveCommonGitInfo(startDir: string): { commonGitDir: string | null; commonGitRoot: string | null };
export function buildBwrapIsolationMounts(opts: Record<string, unknown>): string[];
export function realpathSafe(p: string): string;
export function isUnderOrEqual(root: string, target: string): boolean;
export function isInsideClone(cloneLogical: string, cloneReal: string, target: string): boolean;

// lib/cluster.mjs
export const BASE_STOPWORDS: ReadonlySet<string>;
export function jaccard(setA: ReadonlySet<unknown>, setB: ReadonlySet<unknown>): number;
export function clusterByTokenSets(
  tokenSets: ReadonlyArray<ReadonlySet<string>>,
  threshold?: number
): number[][];

// lib/proc.mjs
export function thisHost(): string;
export function pidAlive(pid: unknown): boolean;
export function procStartTimeOf(
  pid: unknown,
  options?: {
    platform?: string;
    readFile?: (path: string, encoding: string) => string;
    execFile?: (file: string, args: readonly string[], options: { encoding: string }) => string;
  }
): string | null;
export function selfProcessIdentity(): {
  pid: number;
  host: string;
  procStartTime: string | null;
  pidStartTime: string | null;
};
export function defaultLockProbes(): {
  host: string;
  pidAlive: typeof pidAlive;
  procStartTimeOf: typeof procStartTimeOf;
  pidStartTimeOf: typeof procStartTimeOf;
};

// lib/trusted-binary.mjs
export type TrustedBinaryStatLike = {
  readonly uid: number;
  readonly gid?: number;
  readonly mode: number;
};
export type TrustedBinaryStats = {
  file: TrustedBinaryStatLike;
  link: TrustedBinaryStatLike;
  dir: TrustedBinaryStatLike;
  ancestors?: TrustedBinaryStatLike[];
};
export function resolveTrustedBinary(name: string, pathEnv: unknown): string | null;
export function ownershipRejection(
  stats: TrustedBinaryStats,
  selfUid: number | null,
  selfGid?: number | null
): string | null;
export function ancestorDirs(file: string): string[];
export function candidateAncestors(candidate: string, dir: string, name: string): string[];
export function binaryCandidates(
  name: string,
  pathEnv: unknown
): Array<{ candidate: string; rejection: string | null }>;
export function candidateStats(
  candidate: string,
  dir: string,
  name: string,
  file: TrustedBinaryStatLike,
  selfUid: number | null
): TrustedBinaryStats;
export function candidateRejection(
  dir: string,
  stats: TrustedBinaryStats | null,
  selfUid: number | null,
  selfGid?: number | null
): string | null;
export function untrustedBinaryReason(name: string, pathEnv: unknown): string | null;
export const HOOK_SECRET_ENV_VARS: readonly string[];
export function scrubHookSecrets(
  env?: Record<string, string | undefined> | null,
  names?: readonly string[]
): Record<string, string | undefined>;
export function scrubHookSecretsInPlace(
  env?: Record<string, string | undefined> | null,
  names?: readonly string[]
): string[];

// lib/workspace-root.mjs
export const SHELL_WORKDIR_KEYS: readonly string[];
export function extractAllToolWorkdirs(args: unknown): string[];
export function extractToolWorkdir(args: unknown): string | null;
export function hasConflictingToolWorkdirs(args: unknown, baseDir?: string): boolean;
export function canonicalizePath(targetPath: string): string;
export function isPathInside(childPath: string, parentPath: string): boolean;
export type GitCheckoutInspection = {
  kind: 'repo' | 'worktree' | 'gitfile';
  gitDir: string;
  commonGitDir: string | null;
};
export function inspectGitCheckout(dir: string): GitCheckoutInspection | null;
export function hasTicketStoreAt(dir: string, storeOverride?: string | null): boolean;
export type FindCheckoutRootOptions = {
  storeOverride?: string | null;
  homeDir?: string | null;
  pluginDir?: string | null;
  rememberedRoots?: { has(dir: string): boolean } | null;
  allowFileStart?: boolean;
  requireStore?: boolean;
  preserveSpelling?: boolean;
};
export function findInnermostCheckoutRoot(
  startPath: string,
  options?: FindCheckoutRootOptions
): string | null;
export function preferInnermostCheckout(
  outerRoot: string | null | undefined,
  dynamicCandidates?: readonly (string | null | undefined)[],
  options?: FindCheckoutRootOptions
): string | null;

// Types of the @adlc/core/test-kit subpath, declared in lib/test-kit.d.mts.
export type { TestContext, GitRepoOptions, GitRepoResult, RunBinOptions } from './lib/test-kit.mjs';

