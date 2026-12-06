#!/usr/bin/env node
// adlc-stop.mjs — end-of-session audit for Cursor (T18 / T47).
// Wired by default (documented Cursor `stop` event); opt out with scaffold
// `wireUnpinned: false`, `--no-unpinned`, or ADLC_CURSOR_WIRE_UNPINNED=0.
//
// What it does (advisory only, never blocks, never throws):
//   1. `adlc gate-manifest verify --json` — is the gate-evidence chain intact?
//   2. The issue-#59 mechanical adversarial-review trigger: if the working
//      tree/branch diff is risk-gated (@adlc/core classifyRiskTier) and no
//      satisfying adversarial-review gate-manifest record exists
//      (@adlc/core decideAdversarialReviewNotice), emit a notice.
// Mirrors plugins/adlc-opencode/lib/session-hooks.mjs's session.idle audits.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  classifyRiskTier,
  decideAdversarialReviewNotice,
  resolveTrustedBinary,
  ticketStoreExists,
} from '@adlc/core';
import {
  buildTrustedChildEnv,
  isDirectEntry,
  resolveTrustedAdlcCommand,
  resolveTrustedNodeInvocation,
} from '@adlc/hook-engine/entry';
import { resolveActiveTicketId } from '../rails-checker.mjs';
import { resolveOwning } from './adlc-rails-guard.mjs';

/**
 * Every child this hook spawns is bounded. An unbounded spawnSync waits forever
 * on a child that never exits, and Cursor's per-hook timeout is the only other
 * bound, which nothing calling these exports directly gets. A timed-out child
 * reports `error` with no exit status, which each caller already treats as a
 * failed call, so a wedged `adlc` or `git` degrades exactly like a missing one.
 * A safety bound, not a tuning knob: not overridable from the environment.
 */
const SPAWN_TIMEOUT_MS = 5000;

/** One budget for the WHOLE changed-path scan, which issues up to eight git calls. */
const GIT_SCAN_DEADLINE_MS = 5000;

// spawnSync treats `timeout: 0` as NO timeout and throws on a negative one, so
// an exhausted budget must still hand the next call a real, tiny bound.
const MIN_SPAWN_TIMEOUT_MS = 1;

// Exported for test/stop-preflight.test.mjs (T18 P5 hollow-test amendment):
// the status/stdout/stderr mapping below is otherwise unobservable.
export function run(spawnImpl, bin, args, cwd, timeoutMs = SPAWN_TIMEOUT_MS, spawnEnv = undefined) {
  try {
    const r = spawnImpl(bin, args, {
      cwd,
      encoding: 'utf8',
      ...(spawnEnv ? { env: spawnEnv } : {}),
      timeout: Math.max(MIN_SPAWN_TIMEOUT_MS, timeoutMs),
      killSignal: 'SIGKILL',
    });
    return { status: r.status ?? (r.error ? 1 : 0), stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error };
  } catch (err) {
    return { status: 1, stdout: '', stderr: String(err), error: err };
  }
}

/**
 * Repo-relative changed paths: working tree (`git status --porcelain -z`, the
 * -z form is NUL-separated and never C-quotes paths), untracked files, and the
 * committed diff against the merge-base of the first reachable trunk
 * candidate. Best-effort: any git failure contributes nothing.
 */
// Exported for test/stop-preflight.test.mjs (T18 F1): the porcelain slice(3)
// parse and merge-base fallback are otherwise only reachable through stopAudit's
// risk-tier branch. Directly testable seam — this hook is T18 scope, not a rail.
export function gitChangedPaths(root, { spawnImpl = spawnSync, base, env = undefined } = {}) {
  const paths = new Set();
  // Each call gets whatever is left of one scan budget, so a wedged git costs
  // the budget once rather than once per call; once it is spent the remaining
  // calls fail at once and the paths gathered so far are returned.
  const startMs = Date.now();
  const childEnv = env ? buildTrustedChildEnv(env) : undefined;
  const git = (args) => run(spawnImpl, 'git', args, root, GIT_SCAN_DEADLINE_MS - (Date.now() - startMs), childEnv);

  const status = git(['status', '--porcelain', '--no-renames', '-z']);
  if (!status.error && status.status === 0 && status.stdout) {
    for (const rec of status.stdout.split('\0')) {
      const p = rec.slice(3).trim();
      if (p) paths.add(p);
    }
  }

  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z']);
  if (!untracked.error && untracked.status === 0 && untracked.stdout) {
    for (const p of untracked.stdout.split('\0')) if (p.trim()) paths.add(p.trim());
  }

  const baseCandidates = base ? [base] : ['main', 'master', 'origin/main', 'origin/master'];
  for (const c of baseCandidates) {
    const exists = git(['rev-parse', '--verify', '--quiet', `${c}^{commit}`]);
    if (exists.error || exists.status !== 0) continue;
    const mergeBase = git(['merge-base', c, 'HEAD']);
    if (mergeBase.error || mergeBase.status !== 0 || !mergeBase.stdout.trim()) continue;
    const diff = git(['diff', '--name-only', '-z', mergeBase.stdout.trim(), '--']);
    if (!diff.error && diff.status === 0 && diff.stdout) {
      for (const p of diff.stdout.split('\0')) if (p.trim()) paths.add(p.trim());
    }
    break;
  }

  return [...paths];
}

/**
 * The stop-time audit. Advisory only. Returns { skipped, warnings: string[] }.
 */
export function stopAudit(root, {
  spawnImpl = spawnSync,
  env = process.env,
  base,
  payload = null,
  resolveTrustedBinaryImpl = resolveTrustedBinary,
} = {}) {
  if (!ticketStoreExists(root, env.ADLC_TICKET_STORE ?? env.ADLC_TICKETS ?? null)) {
    return { skipped: true, warnings: [] }; // not ADLC-initialized → no-op
  }
  const warnings = [];
  const childEnv = buildTrustedChildEnv(env);
  const adlcBin = resolveTrustedAdlcCommand({
    env,
    explicitCommand: env.ADLC_CLI_COMMAND,
    spawnImpl,
    defaultSpawnImpl: spawnSync,
    resolveTrustedBinaryImpl,
  });

  // 1. Gate-evidence chain integrity. --allow-legacy-unsigned tolerates a repo's
  // honest pre-signing history without weakening detection of real tampering —
  // see packages/gate-manifest/lib/verify.mjs.
  const hasManifest = existsSync(join(root, '.adlc', 'manifest.jsonl')) || existsSync(join(root, '.adlc', 'manifest.d'));
  if (hasManifest && adlcBin) {
    const tp = payload?.transcript_path ?? payload?.transcriptPath;
    if (typeof tp === 'string' && tp.trim() !== '') {
      try {
        const active = resolveActiveTicketId(root, env);
        const ticketId = active.conflict ? null : active.id;
        const sessionId = payload?.session_id ?? payload?.sessionId;
        const usageInv = resolveTrustedNodeInvocation(adlcBin, [
          'gate-manifest',
          'record-session-usage',
          '--transcript',
          tp.trim(),
          ...(typeof sessionId === 'string' && sessionId.trim() ? ['--session-id', sessionId.trim()] : []),
          ...(ticketId ? ['--ticket', ticketId] : []),
        ]);
        run(
          spawnImpl,
          usageInv.command,
          usageInv.args,
          root,
          SPAWN_TIMEOUT_MS,
          childEnv,
        );
      } catch { /* advisory telemetry must never block stopAudit */ }
    }
    const verifyInv = resolveTrustedNodeInvocation(adlcBin, ['gate-manifest', 'verify', '--json', '--allow-legacy-unsigned']);
    const verify = run(spawnImpl, verifyInv.command, verifyInv.args, root, SPAWN_TIMEOUT_MS, childEnv);
    if (!verify.error && verify.status !== 0) {
      warnings.push(`gate-manifest verify reported a problem: ${(verify.stderr || verify.stdout || '').trim().slice(0, 300)}`);
    }
    // verifier unreachable → stay silent (advisory)
  }

  // 2. Risk-gated adversarial-review check (issue #59).
  const changed = gitChangedPaths(root, { spawnImpl, base, env });
  const { gated } = classifyRiskTier(changed);
  if (gated) {
    const active = resolveActiveTicketId(root, env);
    const ticketId = active.conflict ? null : active.id; // advisory: degrade, never fail closed

    let manifestEntries = [];
    if (hasManifest && adlcBin) {
      const showInv = resolveTrustedNodeInvocation(adlcBin, ['gate-manifest', 'show', '--json']);
      const show = run(spawnImpl, showInv.command, showInv.args, root, SPAWN_TIMEOUT_MS, childEnv);
      if (!show.error && show.status === 0 && show.stdout) {
        try {
          const parsed = JSON.parse(show.stdout);
          if (Array.isArray(parsed.entries)) manifestEntries = parsed.entries;
        } catch { /* unparseable → no provable entries */ }
      }
    }

    const decision = decideAdversarialReviewNotice({ changedPaths: changed, manifestEntries, ticketId });
    if (decision.needed) {
      const tiers = [...new Set(decision.matches.map((m) => m.tier))].join(', ');
      warnings.push(
        `risk-gated change (${tiers}) with no adversarial-review gate-manifest record` +
        `${ticketId ? ` for ticket ${ticketId}` : ''}. Run \`npx adversarial-review --providers\` and record ` +
        `the verdict via \`adlc gate-manifest record adversarial-review --ticket ${ticketId ?? '<id>'} ` +
        `--files '<paths>' --data '{...}'\` before merging.`,
      );
    }
  }

  return { skipped: false, warnings };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  let payload = {};
  const raw = await readStdin();
  if (raw.trim()) {
    try { payload = JSON.parse(raw); } catch { /* advisory: ignore */ }
  }
  try {
    const root = resolveOwning(payload, undefined, undefined, process.env).root ?? process.cwd();
    const { warnings } = stopAudit(root, { env: process.env, payload });
    for (const w of warnings) process.stderr.write(`adlc-stop: ${w}\n`);
  } catch { /* advisory: never crash */ }
  // The stop event's stdout contract is unpinned; emit an empty no-op object.
  process.stdout.write('{}');
}

if (isDirectEntry(import.meta.url, process.argv[1])) {
  main();
}
