// entry.mjs — symlink-safe direct-entry detection and trusted `adlc` CLI
// resolution/spawning shared across @adlc/hook-engine and all 8 plugins.

import { spawnSync } from 'node:child_process';
import { closeSync, lstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveTrustedBinary, scrubHookSecrets } from '@adlc/core';

/**
 * Symlink-safe check for whether `importMetaUrl` is the directly invoked script
 * (`process.argv[1]`). Resolves symlinks on both sides with a safe URL fallback.
 *
 * @param {string} importMetaUrl
 * @param {string | undefined | null} [argv1]
 * @param {{ realpath?: (p: string) => string }} [opts]
 * @returns {boolean}
 */
export function isDirectEntry(importMetaUrl, argv1, { realpath = realpathSync } = {}) {
  const effectiveArgv1 = arguments.length >= 2 ? argv1 : process.argv[1];
  if (!importMetaUrl || !effectiveArgv1 || typeof effectiveArgv1 !== 'string') return false;
  let selfPath;
  try {
    selfPath = fileURLToPath(importMetaUrl);
  } catch {
    return false;
  }
  if (selfPath === effectiveArgv1) return true;
  try {
    return realpath(selfPath) === realpath(resolve(effectiveArgv1));
  } catch {
    try {
      const resolvedHref = pathToFileURL(resolve(effectiveArgv1)).href;
      return importMetaUrl === resolvedHref || importMetaUrl === pathToFileURL(effectiveArgv1).href;
    } catch {
      return false;
    }
  }
}

/**
 * True when a single PATH directory entry is untrusted: empty (POSIX cwd),
 * relative (resolves inside child cwd), inside `node_modules` (case-insensitive),
 * or contains `.` / `..` dot segments. Strictly a superset of
 * `@adlc/core`'s `candidateRejection` path-location checks.
 *
 * @param {unknown} dir
 * @returns {boolean}
 */
export function isUntrustedPathDir(dir) {
  if (typeof dir !== 'string' || dir.length === 0) return true;
  if (!isAbsolute(dir)) return true;
  if (dir.toLowerCase().includes('node_modules')) return true;
  if (dir.split(/[\\/]/).some((seg) => seg === '.' || seg === '..')) return true;
  return false;
}

function stripTrailingPathSeparators(dir) {
  if (dir.length <= 1) return dir;
  const trimmed = dir.replace(/(?<![\\/])[\\/]+$/, '');
  if (trimmed.length === 0) return dir[0];
  if (/^[A-Za-z]:$/.test(trimmed)) return `${trimmed}${dir[trimmed.length]}`;
  return trimmed;
}

/**
 * Strip untrusted directories (empty, relative, `node_modules`, `.`/`..`
 * segments, and existing POSIX world-writable dirs like `/tmp` or `0777`)
 * from a PATH string so child processes and `#!/usr/bin/env` wrappers can
 * never resolve repository-planted binaries like `<repo>/node_modules/.bin/node`.
 *
 * Uses `statSync` (follows symlinks so Debian `/bin -> usr/bin` checks
 * `usr/bin`'s `0755`, NOT the symlink's `0777`), keeps `0700` `mkdtempSync`
 * test dirs, keeps nonexistent absolute dirs (for pure unit tests), and
 * skips POSIX mode bits on `win32`.
 *
 * @param {unknown} pathEnv
 * @param {{ sep?: string }} [opts]
 * @returns {string}
 */
export function sanitizeTrustedPath(pathEnv, { sep = delimiter, execDir = dirname(process.execPath) } = {}) {
  if (typeof pathEnv !== 'string' || pathEnv.length === 0) return '';
  let realExecDir = null;
  try {
    realExecDir = realpathSync(execDir);
  } catch {
    // unavailable or non-string execDir
  }
  const kept = [];
  for (const dir of pathEnv.split(sep)) {
    if (isUntrustedPathDir(dir)) continue;
    let realDir = dir;
    try {
      realDir = realpathSync(dir);
    } catch (err) {
      // Strip cyclic symlinks (ELOOP) and dangling symlinks (including trailing-
      // slash forms like `<dangling_sym>/`); keep genuinely nonexistent absolute
      // directories so pure unit tests stay deterministic.
      if (err?.code === 'ELOOP') continue;
      try {
        if (lstatSync(stripTrailingPathSeparators(dir)).isSymbolicLink()) continue;
      } catch {
        // nonexistent path
      }
      kept.push(dir);
      continue;
    }
    if (isUntrustedPathDir(realDir)) continue;
    if (process.platform !== 'win32') {
      try {
        const st = statSync(realDir);
        if ((st.mode & 0o002) !== 0 && realDir !== realExecDir) continue;
      } catch {
        continue;
      }
    }
    kept.push(dir);
  }
  return kept.join(sep);
}

/**
 * Non-mutating child env builder:
 * 1. Scrubs all 4 ADLC signing/admin secrets via `scrubHookSecrets(env)`.
 * 2. Sanitizes `PATH` (and Windows case-insensitive `Path`) via
 *    `sanitizeTrustedPath` whenever present, deleting `PATH` when all entries
 *    are stripped (never leaving `PATH=""`, which triggers POSIX `.` cwd
 *    fallback), and never synthesizing `PATH` on hermetic `env: {}` inputs.
 * 3. Re-attaches ONLY `ADLC_MANIFEST_KEY` when an explicit non-empty `key`
 *    is passed, or when `keyed: true` and `env.ADLC_MANIFEST_KEY` is non-empty.
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {{ keyed?: boolean, key?: string | null }} [opts]
 * @returns {Record<string, string | undefined>}
 */
export function buildTrustedChildEnv(env = process.env, { keyed = false, key = undefined } = {}) {
  const childEnv = scrubHookSecrets(env);
  for (const k of Object.keys(childEnv)) {
    if (k === 'PATH' || (process.platform === 'win32' && k.toUpperCase() === 'PATH')) {
      if (typeof childEnv[k] === 'string') {
        const sanitized = sanitizeTrustedPath(childEnv[k]);
        if (sanitized.length > 0) childEnv[k] = sanitized;
        else delete childEnv[k];
      }
    }
  }
  const effectiveKey = key !== undefined ? key : (keyed ? env?.ADLC_MANIFEST_KEY : null);
  if (typeof effectiveKey === 'string' && effectiveKey.length > 0) {
    childEnv.ADLC_MANIFEST_KEY = effectiveKey;
  }
  return childEnv;
}

/**
 * Build an allowlist-only child environment, sanitizing `PATH` (and Windows
 * case-insensitive `Path`) through `sanitizeTrustedPath` and omitting `PATH`
 * entirely when sanitization strips all entries (so `PATH=""` never triggers
 * POSIX `.` cwd fallback in spawned helpers such as `git`).
 *
 * @param {Record<string, string | undefined> | null | undefined} sourceEnv
 * @param {readonly string[]} allowlist
 * @returns {Record<string, string | undefined>}
 */
export function buildAllowlistedChildEnv(sourceEnv, allowlist) {
  const out = {};
  if (!sourceEnv || typeof sourceEnv !== 'object') return out;
  const allowSet = new Set(allowlist);
  for (const [k, v] of Object.entries(sourceEnv)) {
    if (v === undefined) continue;
    const isPath = k === 'PATH' || (process.platform === 'win32' && k.toUpperCase() === 'PATH');
    if (isPath && allowSet.has('PATH')) {
      if (typeof v === 'string') {
        const cleanPath = sanitizeTrustedPath(v);
        if (cleanPath.length > 0) out.PATH = cleanPath;
      }
      continue;
    }
    if (allowSet.has(k)) out[k] = v;
  }
  return out;
}

/**
 * Resolve a trusted executable `name` from `pathEnv` AFTER stripping untrusted
 * PATH entries (empty, relative, case-insensitive `node_modules`, `.`/`..`
 * segments, dangling symlinks, symlinks into untrusted/world-writable dirs,
 * and POSIX world-writable dirs) via `sanitizeTrustedPath`.
 *
 * - When `impl === resolveTrustedBinary` (production), sanitizes `pathEnv`
 *   first and returns `null` immediately if empty (NEVER falls back to raw
 *   `pathEnv`).
 * - When a custom mock `impl !== resolveTrustedBinary` is injected by tests,
 *   passes `(name, pathEnv)` straight through to preserve mock assertions.
 *
 * @param {string} name
 * @param {unknown} pathEnv
 * @param {(name: string, pathEnv: unknown) => string | null} [impl]
 * @returns {string | null}
 */
export function resolveTrustedBin(name, pathEnv, impl = resolveTrustedBinary) {
  if (impl !== resolveTrustedBinary) {
    return impl(name, pathEnv);
  }
  const cleanPath = sanitizeTrustedPath(pathEnv);
  if (!cleanPath) return null;
  return impl(name, cleanPath);
}

/**
 * Resolve the trusted `adlc` executable path for hook/lifecycle subprocesses.
 *
 * - Honours an explicit command override (`explicitCommand`, defaulting to
 *   `env?.ADLC_CLI_COMMAND`) when non-empty.
 * - Preserves the unit-test mock seam: when a custom `spawnImpl` is injected
 *   and `resolveTrustedBinaryImpl` is left at the default `resolveTrustedBinary`,
 *   returns `'adlc'` so existing mock-spawn tests stay deterministic without PATH.
 * - In production (real `spawnSync` or explicit `resolveTrustedBinaryImpl`),
 *   resolves strictly through `resolveTrustedBinaryImpl('adlc', env?.PATH)` and
 *   returns `null` (NEVER bare `'adlc'`) when absent or untrusted.
 *
 * @param {object} [opts]
 * @returns {string | null}
 */
export function resolveTrustedAdlcCommand({
  env = process.env,
  explicitCommand = undefined,
  spawnImpl = null,
  defaultSpawnImpl = null,
  resolveTrustedBinaryImpl = resolveTrustedBinary,
} = {}) {
  const override = explicitCommand !== undefined ? explicitCommand : env?.ADLC_CLI_COMMAND;
  if (typeof override === 'string' && override.trim().length > 0) {
    if (/[\0\r\n]/.test(override)) {
      return null;
    }
    const trimmed = override.trim();
    if (!isAbsolute(trimmed) || trimmed.split(/[\\/]/).includes('..')) {
      return null;
    }
    try {
      if (!statSync(trimmed).isFile()) {
        return null;
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        return null;
      }
    }
    return trimmed;
  }
  const isMockSpawnSeam =
    Boolean(spawnImpl) &&
    Boolean(defaultSpawnImpl) &&
    spawnImpl !== defaultSpawnImpl &&
    resolveTrustedBinaryImpl === resolveTrustedBinary;
  if (isMockSpawnSeam) {
    return 'adlc';
  }
  return resolveTrustedBin('adlc', env?.PATH, resolveTrustedBinaryImpl);
}

const NODE_SHEBANG_RE =
  /^#!\s*(?:\/\S*\/env\s+(?:-[^\s]+\s+)*node(?:\.exe)?|\/\S*\/node(?:\.exe)?)(?:\s|$)/i;

function isNodeScriptPath(filePath) {
  if (/\.(?:mjs|cjs|js)$/i.test(filePath)) return true;
  let fd;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(256);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const firstLine = buf.toString('utf8', 0, n).split(/\r?\n/, 1)[0] ?? '';
    return NODE_SHEBANG_RE.test(firstLine);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

/**
 * Convert a resolved `adlc` (or Node CLI) binary path into a direct
 * `{ command: process.execPath, args: [realBin, ...args] }` invocation when
 * `bin` is an existing file on disk whose realpath is a Node script
 * (`.mjs`/`.cjs`/`.js` or `#!.../env node` / `#!.../node` shebang).
 *
 * Preserves ALL mock seams and non-Node binaries:
 * - Bare command names without `/` or `\` (e.g. `'adlc'` from an injected
 *   `spawnImpl`/`exec` mock seam) return `{ command: bin, args }` immediately
 *   without touching the filesystem.
 * - Nonexistent mock paths (e.g. `'/opt/mock/adlc'`) return `{ command: bin, args }`.
 * - Non-Node executables / `#!/bin/sh` stubs return `{ command: bin, args }`.
 *
 * @param {string} bin
 * @param {string[]} [args]
 * @param {{ execPath?: string }} [opts]
 * @returns {{ command: string, args: string[] }}
 */
export function resolveTrustedNodeInvocation(bin, args = [], { execPath = process.execPath } = {}) {
  if (typeof bin !== 'string' || bin.length === 0) return { command: bin, args };
  if (!bin.includes('/') && !bin.includes('\\')) return { command: bin, args };
  let realBin;
  try {
    realBin = realpathSync(bin);
  } catch {
    return { command: bin, args };
  }
  if (isNodeScriptPath(realBin)) {
    return { command: execPath, args: [realBin, ...args] };
  }
  return { command: bin, args };
}

/**
 * Spawn the trusted `adlc` CLI with scrubbed hook secrets and sanitized PATH by default.
 * Returns `null` without spawning when no trusted `adlc` binary is available.
 *
 * @param {string[]} args
 * @param {object} [opts]
 */
export function spawnTrustedAdlc(args, {
  env = process.env,
  cwd = undefined,
  timeout = 5000,
  killSignal = 'SIGKILL',
  keyed = false,
  encoding = 'utf8',
  explicitCommand = undefined,
  spawnImpl = spawnSync,
  resolveTrustedBinaryImpl = resolveTrustedBinary,
  ...rest
} = {}) {
  const bin = resolveTrustedAdlcCommand({
    env,
    explicitCommand,
    spawnImpl,
    defaultSpawnImpl: spawnSync,
    resolveTrustedBinaryImpl,
  });
  if (!bin) return null;

  const childEnv = buildTrustedChildEnv(env, { keyed });
  const spawnOpts = {
    ...(cwd !== undefined ? { cwd } : {}),
    encoding,
    env: childEnv,
    timeout,
    killSignal,
    ...rest,
  };
  const inv = resolveTrustedNodeInvocation(bin, args);
  return spawnImpl(inv.command, inv.args, spawnOpts);
}
