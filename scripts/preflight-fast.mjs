#!/usr/bin/env node
// preflight-fast.mjs — fail-fast local preflight runner.
// Runs sub-second static gates first (toolkit floor, rail-freeze, findings
// ledger scan + append-only, reviewer-directed comments) before spending time
// on the parallel test suite and diff-scoped mutation gate.

import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * Ordered gate plan with sub-second static checks first, followed by tests and
 * mutation-gate.
 */
export function buildFastPreflightGates(base = 'origin/main') {
  return [
    { name: 'toolkit-floor', argv: ['node', ['scripts/toolkit-floor-check.mjs', 'global']] },
    { name: 'rail-freeze', argv: ['node', ['scripts/rails-guard-ci.mjs', base]] },
    { name: 'findings-ledger', argv: ['node', ['scripts/scan-findings-ledger.mjs']] },
    { name: 'findings-append-only', argv: ['node', ['scripts/guard-findings-ledger-append-only.mjs', base]] },
    { name: 'reviewer-directed-comments', argv: ['node', ['scripts/check-reviewer-directed-comments.mjs', base]] },
    { name: 'lesson-checks', argv: ['node', ['scripts/run-lesson-checks.mjs']] },
    { name: 'tests', argv: ['node', ['scripts/run-tests.mjs']] },
    { name: 'mutation-gate', argv: ['node', ['scripts/mutation-gate.mjs', base, '--max', '12']] },
  ];
}

function defaultFetch(branch, cwd) {
  execFileSync('git', ['fetch', '--no-tags', 'origin', `${branch}:refs/remotes/origin/${branch}`], {
    cwd,
    stdio: 'pipe',
  });
}

/**
 * Refresh the remote base ref before diff-based gates run so a stale
 * `origin/<branch>` cannot produce a misleading local green. Local refs (not
 * prefixed with `origin/`) do not require fetching unless a custom `run` hook
 * is supplied for testing.
 */
export function refreshBase(base = 'origin/main', run = defaultFetch, { cwd = REPO_ROOT } = {}) {
  const raw = String(base ?? '');
  let branch;
  if (raw.startsWith('origin/')) {
    branch = raw.slice('origin/'.length);
  } else if (run !== defaultFetch) {
    branch = raw;
  } else {
    return raw.length > 0 && !raw.startsWith('-');
  }
  if (!branch || branch.startsWith('-')) {
    console.error(`preflight-fast: invalid base ref ${JSON.stringify(base)} — refusing to fetch.`);
    return false;
  }
  try {
    run(branch, cwd);
    return true;
  } catch (e) {
    console.error(`preflight-fast: could not fetch origin/${branch} — gates would compare against a stale base.`);
    console.error(`  ${String(e.stderr ?? e.message).trim()}`);
    return false;
  }
}

export function runFastPreflight({
  base = 'origin/main',
  staticOnly = false,
  noFetch = false,
  spawn = spawnSync,
  refresh = refreshBase,
  cwd = REPO_ROOT,
} = {}) {
  if (!noFetch && !refresh(base, undefined, { cwd })) {
    return { ok: false, failedGate: 'refresh-base', status: 1 };
  }
  const all = buildFastPreflightGates(base);
  const gates = staticOnly ? all.slice(0, 6) : all;
  for (const gate of gates) {
    const [cmd, args] = gate.argv;
    const bin = cmd === 'node' ? process.execPath : cmd;
    const res = spawn(bin, args, { cwd, stdio: 'inherit' });
    if (res.error) return { ok: false, failedGate: gate.name, status: 1, error: res.error.message };
    if (res.signal || res.status !== 0) {
      return {
        ok: false,
        failedGate: gate.name,
        status: res.status || 1,
        ...(res.signal ? { signal: res.signal } : {}),
      };
    }
  }
  return { ok: true, failedGate: null, status: 0 };
}

export function isDirectEntry(metaUrl = import.meta.url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1);
  } catch {
    return metaUrl === pathToFileURL(argv1).href;
  }
}

if (isDirectEntry()) {
  const args = process.argv.slice(2);
  const staticOnly = args.includes('--static-only');
  const noFetch = args.includes('--no-fetch');
  const base = args.find((a) => !a.startsWith('--')) ?? 'origin/main';
  const result = runFastPreflight({ base, staticOnly, noFetch });
  process.exit(result.status);
}
