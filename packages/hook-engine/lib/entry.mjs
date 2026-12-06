// entry.mjs — symlink-safe direct-entry detection and trusted `adlc` CLI
// resolution/spawning shared across @adlc/hook-engine and all 8 plugins.

import { spawnSync } from 'node:child_process';
import { closeSync, openSync, readSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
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
    return override.trim();
  }
  const isMockSpawnSeam =
    Boolean(spawnImpl) &&
    Boolean(defaultSpawnImpl) &&
    spawnImpl !== defaultSpawnImpl &&
    resolveTrustedBinaryImpl === resolveTrustedBinary;
  if (isMockSpawnSeam) {
    return 'adlc';
  }
  return resolveTrustedBinaryImpl('adlc', env?.PATH);
}

function isNodeScriptPath(filePath) {
  if (/\.(?:mjs|cjs|js)$/i.test(filePath)) return true;
  let fd;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(128);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const firstLine = buf.toString('utf8', 0, n).split(/\r?\n/, 1)[0] ?? '';
    return /^#!.*\bnode(?:\.exe)?(?:\s|$)/i.test(firstLine);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

/**
 * Spawn the trusted `adlc` CLI with scrubbed hook secrets by default.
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

  const childEnv = scrubHookSecrets(env);
  if (keyed && typeof env?.ADLC_MANIFEST_KEY === 'string' && env.ADLC_MANIFEST_KEY.length > 0) {
    childEnv.ADLC_MANIFEST_KEY = env.ADLC_MANIFEST_KEY;
  }
  const spawnOpts = {
    ...(cwd !== undefined ? { cwd } : {}),
    encoding,
    env: childEnv,
    timeout,
    killSignal,
    ...rest,
  };

  if (spawnImpl === spawnSync && explicitCommand === undefined && !env?.ADLC_CLI_COMMAND) {
    let realBin = bin;
    try { realBin = realpathSync(bin); } catch {}
    if (isNodeScriptPath(realBin)) {
      return spawnImpl(process.execPath, [realBin, ...args], spawnOpts);
    }
  }

  return spawnImpl(bin, args, spawnOpts);
}
