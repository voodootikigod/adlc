#!/usr/bin/env node
// run-lesson-checks.mjs — execute committed P7 lesson guard scripts under `.adlc/lessons/check-*.mjs`.
//
// Exits:
//   0 — no check scripts exist, or every check passed (exit 0)
//   2 — one or more lesson checks reported a violation (exit 2)
//   1 — operational error (invalid CLI args, symlinked check, timeout, signal, spawn error, or exit 1)

import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scrubHookSecrets } from '@adlc/core';

export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_BUFFER = 16 * 1024 * 1024;

const USAGE = `Usage: run-lesson-checks.mjs [options]

Executes every .adlc/lessons/check-*.mjs guard script in sorted order.

Options:
  --root <dir>          Repository root containing .adlc/lessons/ (default: cwd)
  --timeout-ms <ms>     Per-check timeout in milliseconds (default: ${DEFAULT_TIMEOUT_MS})
  --json                Emit machine-readable JSON summary on stdout
  -h, --help            Show this help message and exit
`;

function parsePositiveInt(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function parseCliArgs(argv = []) {
  const opts = { root: null, json: false, timeoutMs: DEFAULT_TIMEOUT_MS, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') { opts.help = true; continue; }
    if (arg === '--json') { opts.json = true; continue; }
    if (arg === '--root') {
      if (i + 1 >= argv.length) return { ok: false, error: 'missing value for --root' };
      opts.root = argv[++i];
      continue;
    }
    if (arg.startsWith('--root=')) { opts.root = arg.slice('--root='.length); continue; }
    if (arg === '--timeout-ms') {
      if (i + 1 >= argv.length) return { ok: false, error: 'missing value for --timeout-ms' };
      const parsed = parsePositiveInt(argv[++i]);
      if (parsed === null) return { ok: false, error: 'invalid --timeout-ms (must be a positive integer)' };
      opts.timeoutMs = parsed;
      continue;
    }
    if (arg.startsWith('--timeout-ms=')) {
      const parsed = parsePositiveInt(arg.slice('--timeout-ms='.length));
      if (parsed === null) return { ok: false, error: 'invalid --timeout-ms (must be a positive integer)' };
      opts.timeoutMs = parsed;
      continue;
    }
    return { ok: false, error: `unknown option: ${arg}` };
  }
  return { ok: true, opts };
}

/**
 * Discover `.adlc/lessons/check-*.mjs` regular files in deterministic ASCII order.
 * Symlinks and non-regular files fail closed so a check cannot escape the lessons directory.
 */
export function discoverLessonChecks(lessonsDir, { expectedRoot = null } = {}) {
  let dirStat;
  try {
    dirStat = lstatSync(lessonsDir);
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: true, checks: [] };
    return { ok: false, error: `cannot inspect lessons directory: ${err.message}` };
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return { ok: false, error: `lessons path is not a regular directory: ${lessonsDir}` };
  }

  let realDir;
  let names;
  try {
    realDir = realpathSync(lessonsDir);
    if (expectedRoot !== null) {
      const expectedLessons = join(realpathSync(expectedRoot), '.adlc', 'lessons');
      if (realDir !== expectedLessons) {
        return { ok: false, error: `lessons directory escapes repository root: ${lessonsDir}` };
      }
    }
    names = readdirSync(lessonsDir).sort();
  } catch (err) {
    return { ok: false, error: `cannot read lessons directory: ${err.message}` };
  }

  const checks = [];
  for (const name of names) {
    if (!name.startsWith('check-') || !name.endsWith('.mjs')) continue;
    const full = join(lessonsDir, name);
    let st;
    try {
      st = lstatSync(full);
    } catch (err) {
      return { ok: false, error: `cannot stat lesson check ${name}: ${err.message}` };
    }
    if (st.isSymbolicLink()) {
      return { ok: false, error: `refusing symlinked lesson check: ${name}` };
    }
    if (!st.isFile()) {
      return { ok: false, error: `refusing non-regular lesson check: ${name}` };
    }
    const realFile = realpathSync(full);
    if (realFile !== join(realDir, name)) {
      return { ok: false, error: `lesson check escapes lessons directory: ${name}` };
    }
    checks.push({ name, path: full });
  }
  return { ok: true, checks };
}

function minimalChildEnv() {
  const base = {};
  for (const key of ['PATH', 'PATHEXT', 'ComSpec', 'SystemRoot', 'TMPDIR', 'TMP', 'TEMP', 'HOME']) {
    if (process.env[key] !== undefined) base[key] = process.env[key];
  }
  return base;
}

/**
 * Run every discovered `.adlc/lessons/check-*.mjs` guard under a secret-scrubbed
 * environment and return a structured verdict.
 */
export function runLessonChecks({
  root = process.cwd(),
  env,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  spawnImpl = spawnSync,
} = {}) {
  const resolvedRoot = resolve(root);
  const adlcDir = join(resolvedRoot, '.adlc');
  const lessonsDir = join(adlcDir, 'lessons');
  const emptyVerdict = (ok, exitCode, error = null) => ({
    ok,
    exitCode,
    root: resolvedRoot,
    lessonsDir,
    checked: 0,
    passed: 0,
    failed: 0,
    error,
    results: [],
  });

  let adlcStat;
  try {
    adlcStat = lstatSync(adlcDir);
  } catch (err) {
    if (err?.code === 'ENOENT') return emptyVerdict(true, 0);
    return emptyVerdict(false, 1, `cannot inspect .adlc directory: ${err.message}`);
  }
  if (adlcStat.isSymbolicLink() || !adlcStat.isDirectory()) {
    return emptyVerdict(false, 1, `refusing symlinked or non-directory .adlc directory: ${adlcDir}`);
  }

  const discovered = discoverLessonChecks(lessonsDir, { expectedRoot: resolvedRoot });
  if (!discovered.ok) {
    return emptyVerdict(false, 1, discovered.error);
  }

  const childEnv = scrubHookSecrets(env !== undefined ? env : minimalChildEnv());
  const results = [];
  let anyViolation = false;
  let anyError = false;

  for (const check of discovered.checks) {
    const r = spawnImpl(process.execPath, [check.path], {
      cwd: resolvedRoot,
      env: childEnv,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: MAX_BUFFER,
    });
    const passed = !r.error && !r.signal && r.status === 0;
    const isViolation = !r.error && !r.signal && r.status === 2;
    const status = r.error || r.signal ? 1 : (typeof r.status === 'number' ? r.status : 1);
    if (isViolation) anyViolation = true;
    else if (!passed) anyError = true;

    results.push({
      name: check.name,
      path: check.path,
      passed,
      status,
      signal: r.signal ?? null,
      error: r.error ? r.error.message : null,
      stdout: String(r.stdout ?? ''),
      stderr: String(r.stderr ?? ''),
    });
  }

  const passCount = results.filter((x) => x.passed).length;
  const failCount = results.length - passCount;
  const exitCode = anyViolation ? 2 : anyError ? 1 : 0;

  return {
    ok: exitCode === 0,
    exitCode,
    root: resolvedRoot,
    lessonsDir,
    checked: results.length,
    passed: passCount,
    failed: failCount,
    error: null,
    results,
  };
}

export function isDirectEntry(metaUrl = import.meta.url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try { return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1); }
  catch { return metaUrl === pathToFileURL(argv1).href; }
}

function main(argv = process.argv.slice(2)) {
  const parsed = parseCliArgs(argv);
  if (!parsed.ok) {
    console.error(`run-lesson-checks: ${parsed.error}`);
    return 1;
  }
  if (parsed.opts.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  const verdict = runLessonChecks({
    root: parsed.opts.root ?? process.cwd(),
    env: process.env,
    timeoutMs: parsed.opts.timeoutMs,
  });
  if (parsed.opts.json) {
    process.stdout.write(JSON.stringify(verdict, null, 2) + '\n');
    return verdict.exitCode;
  }
  if (verdict.error) {
    console.error(`run-lesson-checks: ${verdict.error}`);
    return verdict.exitCode;
  }
  if (verdict.checked === 0) {
    console.log('run-lesson-checks: no .adlc/lessons/check-*.mjs guards found (0 checked).');
    return 0;
  }
  for (const r of verdict.results) {
    if (r.passed) {
      console.log(`✔ ${r.name}`);
    } else {
      const detail = r.error ? `error: ${r.error}` : r.signal ? `signal ${r.signal}` : `exit ${r.status}`;
      console.error(`✖ ${r.name} (${detail})`);
      if (r.stdout.trim()) console.error(r.stdout.trim());
      if (r.stderr.trim()) console.error(r.stderr.trim());
    }
  }
  return verdict.exitCode;
}

if (isDirectEntry()) {
  process.exit(main());
}
