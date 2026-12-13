// Real cross-model prosecution runner (spec §8.4) — the concrete `runReview`
// that lib/prosecute.mjs's blocking gate consumes. Runs `adversarial-review`
// over the ticket-local diff (`startSha..HEAD`, N3) in the worker's worktree and
// returns parsed findings, or `{ ok:false }` (→ prosecute fails CLOSED) when no
// review provider is reachable. `spawn` is injectable so this is unit-testable
// with no live model call.
//
// SECURITY (adversarial-review L1): the prosecutor MUST run a TRUSTED binary.
// Invoking `npx` from `cwd = worktree` would let a worker plant a fake
// `node_modules/.bin/adversarial-review` and self-attest a clean review. So we
// spawn the review binary BY NAME resolved against the ORCHESTRATOR's PATH
// (never the worktree's node_modules/.bin) — the worktree cannot shadow it. The
// worktree is still the cwd, so the git diff sees the ticket branch, but the
// executable is trusted. `reviewBin` is configurable for a pinned absolute path.

import { basename, dirname, isAbsolute, join, delimiter, resolve, sep } from 'node:path';
import { accessSync, constants as fsConstants, realpathSync, statSync } from 'node:fs';
import { candidateRejection, candidateStats, ownershipRejection, scrubHookSecrets } from '@adlc/core';
import { spawnAsync } from './spawn-async.mjs';
import { denyNeverExempt } from './env-scrub.mjs';
import { REVIEW_PROVIDER_RE } from './prosecutor-config.mjs';

const NODE_MODULES_SEG_RE = /(?:^|[\\/])node_modules(?:[\\/]|$)/;

function isInsideWorktree(candidate, worktree) {
  if (!worktree) return false;
  const wt = resolve(worktree);
  const resolved = resolve(candidate);
  if (resolved === wt || resolved.startsWith(wt + sep)) return true;
  try {
    const wtReal = realpathSync(wt);
    const candReal = realpathSync(resolved);
    if (candReal === wtReal || candReal.startsWith(wtReal + sep)) return true;
  } catch { /* synthetic test paths may not exist on disk */ }
  return false;
}

function isExecutableFile(candidate) {
  try {
    if (!statSync(candidate).isFile()) return false;
    if (process.platform !== 'win32') accessSync(candidate, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isTrustedPathDir(dir, selfUid) {
  if (selfUid === null) return true;
  let st;
  try {
    st = statSync(dir);
  } catch {
    // Non-existent synthetic PATH entries in unit tests cannot hold binaries anyway.
    return true;
  }
  if (!st.isDirectory()) return false;
  if (st.uid === selfUid) return true;
  return st.uid === 0 && (st.mode & 0o022) === 0;
}

/** Sanitize a PATH string to absolute, non-node_modules, trusted-owner directories strictly outside `worktree`. */
export function sanitizeTrustedPath(pathStr, worktree) {
  const selfUid = typeof process.getuid === 'function' ? process.getuid() : null;
  return String(pathStr ?? '')
    .split(delimiter)
    .filter(
      (d) =>
        d &&
        d !== '.' &&
        isAbsolute(d) &&
        !NODE_MODULES_SEG_RE.test(d) &&
        !isInsideWorktree(d, worktree) &&
        isTrustedPathDir(d, selfUid)
    )
    .join(delimiter);
}

/**
 * Resolve a binary to an ABSOLUTE trusted executable file path (adversarial-review L1/M2).
 * Rejects empty/non-string/leading-dash inputs, relative paths containing separators,
 * `node_modules` segments, directories, non-executable files (preventing 0644 PATH shadowing),
 * untrusted ownership / world-writable root dirs (`ownershipRejection`), and any path (or
 * symlink target) inside `worktree` — even when `isAbsolute(bin)` is true.
 * Returns null if no trusted absolute executable file is found (→ fail closed).
 */
export function resolveTrustedBin(bin, pathStr, worktree) {
  if (typeof bin !== 'string' || bin.length === 0 || bin.includes('\0') || bin.startsWith('-')) return null;
  const selfUid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (isAbsolute(bin)) {
    if (NODE_MODULES_SEG_RE.test(bin) || isInsideWorktree(bin, worktree)) return null;
    if (!isExecutableFile(bin)) return null;
    if (selfUid !== null) {
      try {
        const stats = candidateStats(bin, dirname(bin), basename(bin), statSync(bin), selfUid);
        if (ownershipRejection(stats, selfUid) !== null) return null;
      } catch {
        return null;
      }
    }
    return bin;
  }
  if (bin.includes('/') || bin.includes('\\')) return null;
  const dirs = String(pathStr ?? '').split(delimiter)
    .filter((d) => d && d !== '.' && isAbsolute(d) && !NODE_MODULES_SEG_RE.test(d) && !isInsideWorktree(d, worktree));
  for (const d of dirs) {
    const p = join(d, bin);
    if (isInsideWorktree(p, worktree) || !isExecutableFile(p)) continue;
    if (selfUid !== null) {
      let stats = null;
      try {
        stats = candidateStats(p, d, bin, statSync(p), selfUid);
      } catch {
        stats = null;
      }
      if (candidateRejection(d, stats, selfUid) !== null) continue;
    }
    return p;
  }
  return null;
}

/**
 * @param opts.env       the environment to derive the child's from (default process.env);
 *                       injectable so a test never has to mutate the real one
 * @param opts.spawn     (cmd, args, options) => { status, stdout, stderr, error }
 * @param opts.reviewBin the trusted review command (default 'adversarial-review',
 *                       resolved against the orchestrator PATH — NOT via npx)
 * @param opts.trustedPath PATH used to resolve reviewBin (default the orchestrator's)
 * @param opts.provider  optional --provider passthrough (e.g. 'codex', 'openai')
 * @param opts.failOn    passed through to the CLI's deterministic gate (default medium)
 * @param opts.timeoutMs per-review timeout; a per-call `timeoutMs` (the run's remaining wall clock) can only LOWER it
 * @returns a runReview({ worktree, startSha, ticket }) => { ok, findings?, reason? }
 */
/** The effective review timeout: the configured one, lowered (never raised) by a per-call bound. */
export function boundedTimeout(base, call) {
  // A non-positive bound means "no bound" (codex r2 contract, pinned by test); an EXPIRED budget
  // never reaches here as 0 — every scheduler remainder is floored at 1 ms (agy fleet r7 c3 declined).
  return Number.isFinite(call) && call > 0 ? Math.max(1, Math.min(base, Math.floor(call))) : base;
}

/** The reviewer's own budget; a remaining wall clock only ever SHRINKS it (agy fleet3 c3). */
export const DEFAULT_REVIEW_TIMEOUT_MS = 600000;
export function makeReviewRunner({ spawn = defaultSpawn, reviewBin = 'adversarial-review', trustedPath, resolveBin = resolveTrustedBin, provider, failOn = 'medium', timeoutMs = DEFAULT_REVIEW_TIMEOUT_MS, env: source = process.env, maxBytes = null } = {}) {
  return async ({ worktree, startSha, timeoutMs: callTimeoutMs = null }) => {
    if (provider != null && (typeof provider !== 'string' || !REVIEW_PROVIDER_RE.test(provider))) {
      return { ok: false, reason: 'invalid adversarial-review provider identifier — failing closed' };
    }
    const args = ['--base', startSha, '--json', '--fail-on', failOn];
    if (provider) args.push('--provider', provider);
    // fleet-ext item 8: the reviewer's inline-diff grounding limit is forwarded
    // explicitly, and `--allow-summary-review` is NEVER passed — above the limit a
    // summary-only review silently drops every finding as ungrounded, which is a
    // false green, not a review.
    if (Number.isInteger(maxBytes) && maxBytes > 0) args.push('--max-bytes', String(maxBytes));
    const path = trustedPath ?? source.PATH;
    // Pre-resolve to an ABSOLUTE trusted path so exec never resolves relative to
    // cwd=worktree (M2). Fail closed if no trusted binary is found.
    const bin = resolveBin(reviewBin, path, worktree);
    if (!bin) {
      return { ok: false, reason: 'no trusted adversarial-review binary on a safe PATH (pass --review-bin with an absolute path) — failing closed' };
    }
    // Sanitize PATH to absolute, non-worktree dirs for the child too.
    const safePath = sanitizeTrustedPath(path, worktree);

    // #446: the PROSECUTOR must not hold the credential that could forge its own
    // verdict. `NEVER_EXEMPT` exists because a process with the ledger signing
    // key can mint the cross-model attestations the trust-root merge gate is
    // built on — the build worker is scrubbed for exactly that reason, and the
    // process whose verdict that gate TRUSTS was not scrubbed at all.
    //
    // This is a targeted DENY of that one small set, deliberately NOT a reuse of
    // `modelPlaneEnv`: that keeps only PATH/HOME/ADLC_* plus ONE named provider
    // key, while the reviewer needs whatever credential its configured model
    // uses. Swapping this for the allow-list scrubber would fail every
    // prosecution — and prosecution fails CLOSED, so that reads as "nothing can
    // merge" rather than a visible error.
    //
    // The set is ITERATED, never restated: a second copy of its members is a
    // second thing to forget when it grows, and the reviewer would silently stop
    // being protected while the worker still was.
    const env = { ...scrubHookSecrets(denyNeverExempt(source)), PATH: safePath };

    let res;
    try {
      res = await spawn(bin, args, { cwd: worktree, env, encoding: 'utf8', timeout: boundedTimeout(timeoutMs, callTimeoutMs) });
    } catch (e) {
      return { ok: false, reason: `adversarial-review spawn failed: ${e.message}` };
    }
    if (res.timedOut) return { ok: false, timedOut: true, reason: 'adversarial-review timed out — failing closed' };
    if (res.error) {
      // ENOENT here means the TRUSTED review binary is not installed — fail
      // closed rather than silently skipping prosecution.
      return { ok: false, reason: `adversarial-review binary not runnable (install it or set config.reviewBin): ${res.error.message ?? res.error}` };
    }
    // Exit codes: 0 = approve, 2 = needs-attention (both are COMPLETED reviews
    // with valid JSON). 1 = the review could not complete (no provider, git
    // collection failure, etc.) → fail closed.
    if (res.status !== 0 && res.status !== 2) {
      return { ok: false, reason: `adversarial-review could not complete (exit ${res.status}): ${String(res.stderr ?? '').slice(0, 300)}` };
    }
    let parsed;
    try {
      parsed = JSON.parse(res.stdout);
    } catch {
      // A 0/2 exit but unparseable stdout means we cannot trust the verdict.
      return { ok: false, reason: 'adversarial-review output was not valid JSON — failing closed' };
    }
    return {
      ok: true,
      findings: Array.isArray(parsed.findings) ? parsed.findings : [],
      // Review meta the --json result echoes (fleet-ext item 9): the provider that
      // judged, the tool's own verdict word, and the exit that produced it.
      review: { provider: provider ?? parsed.provider ?? null, verdict: typeof parsed.verdict === 'string' ? parsed.verdict : (res.status === 0 ? 'approve' : 'needs-attention'), exitCode: res.status },
    };
  };
}

function defaultSpawn(cmd, args, options) {
  return spawnAsync(cmd, args, options);
}
