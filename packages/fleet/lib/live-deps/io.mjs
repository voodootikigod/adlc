// Low-level I/O, log paths, status parsing, and flail execution adapters for live-deps.

import { defaultGit } from '../worktrees.mjs';
import { MAX_OUTPUT_BYTES } from '../gates.mjs';
import { resolveTrustedBin, sanitizeTrustedPath } from '../review-runner.mjs';
import { spawnAsync } from '../spawn-async.mjs';
import { resolveSandboxBinary, isUnderOrEqual, realpathSafe } from '@adlc/core';
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, existsSync, writeFileSync, mkdirSync, appendFileSync, cpSync, rmSync, lstatSync } from 'node:fs';
import { join, dirname, isAbsolute } from 'node:path';
import { homedir } from 'node:os';

export function defaultBoundedReadOnlyPaths({
  exists = existsSync,
  realpath = realpathSafe,
  execPath = process.execPath,
  homeDir = homedir(),
  extra = [],
} = {}) {
  const realExec = execPath ? realpath(execPath) : '';
  const realPrefix = realExec ? realpath(dirname(dirname(realExec))) : '';
  const realHome = homeDir ? realpath(homeDir) : '';
  const allowPrefix =
    realPrefix !== '' &&
    realPrefix !== '/' &&
    !(realHome !== '' && isUnderOrEqual(realHome, realPrefix));
  const roots = ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc', allowPrefix ? realPrefix : '', ...extra]
    .filter((p) => Boolean(p) && exists(p));
  return [...new Set(roots)];
}

export function ensureLocalExclude(repoDir) {
  let gitDir;
  try {
    gitDir = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: repoDir, encoding: 'utf8' }).trim();
  } catch { return; }
  if (!gitDir) return;
  const p = join(isAbsolute(gitDir) ? gitDir : join(repoDir, gitDir), 'info', 'exclude');
  const want = ['.worktrees/', '.adlc/fleet-status.json', '.adlc/fleet-logs/', '.adlc/fleet.lock/'];
  let cur = '';
  try { cur = existsSync(p) ? readFileSync(p, 'utf8') : ''; } catch { return; }
  const lines = cur.split('\n');
  const missing = want.filter((l) => !lines.includes(l));
  if (missing.length) {
    try { appendFileSync(p, (cur.endsWith('\n') || cur === '' ? '' : '\n') + missing.join('\n') + '\n'); } catch { /* best effort */ }
  }
}

/**
 * The `exec` runner `checkFlail` uses in production (#284).
 * Signal-killed or null-status executions fail cleanly as unverifiable.
 */
export function flailExec(io, remaining = null, cwd = undefined) {
  return (bin, args) => {
    const r = io.adlc(args, {
      bin,
      ...(cwd !== undefined ? { cwd } : {}),
      maxBuffer: MAX_OUTPUT_BYTES,
      ...(typeof remaining === 'function' ? { timeout: remaining() } : {}),
    });
    if (r?.error) throw r.error;
    if (r?.signal != null) {
      const e = new Error(`flail-detector killed by signal ${r.signal}`);
      e.signal = r.signal;
      throw e;
    }
    if (typeof r?.status !== 'number') throw new Error('flail-detector did not run');
    if (r.status !== 0) {
      const e = new Error(`flail-detector exited ${r.status}`);
      e.status = r.status;
      e.stdout = r.stdout ?? '';
      throw e;
    }
    return r.stdout ?? '';
  };
}

/** Path of the accumulated worker transcript flail-detector analyzes. */
export function fleetLogPath(statusDir, repo, ticketId) {
  return join(statusDir ?? join(repo, '.adlc'), 'fleet-logs', `${ticketId}.log`);
}

/** Path of the per-strike structured JSONL tool-event transcript (Wave 3 T-P22). */
export function fleetTranscriptPath(statusDir, repo, ticketId, strike) {
  return join(statusDir ?? join(repo, '.adlc'), 'tmp', 'fleet-transcripts', `${ticketId}-strike-${strike}.jsonl`);
}

export function defaultIo() {
  const io = {
    git: (dir) => defaultGit(dir),
    adlc: (args, opts = {}) => {
      const { bin = 'adlc', env: optEnv, cwd, ...rest } = opts;
      const sourceEnv = optEnv ?? io.env ?? process.env;
      const resolved = resolveTrustedBin(bin, sourceEnv?.PATH, cwd);
      if (!resolved) {
        return {
          status: null,
          stdout: '',
          stderr: '',
          error: new Error(`no trusted adlc binary resolved for ${JSON.stringify(bin)}`),
        };
      }
      const safeEnv = { ...sourceEnv, PATH: sanitizeTrustedPath(sourceEnv?.PATH, cwd) };
      return spawnSync(resolved, args, { encoding: 'utf8', cwd, env: safeEnv, ...rest });
    },
    adlcAsync: async (args, opts = {}) => {
      const { bin = 'adlc', env: optEnv, cwd, ...rest } = opts;
      const sourceEnv = optEnv ?? io.env ?? process.env;
      const resolved = resolveTrustedBin(bin, sourceEnv?.PATH, cwd);
      if (!resolved) {
        return {
          status: null,
          stdout: '',
          stderr: `no trusted adlc binary resolved for ${JSON.stringify(bin)}`,
          timedOut: false,
          error: new Error(`no trusted adlc binary resolved for ${JSON.stringify(bin)}`),
        };
      }
      const safeEnv = { ...sourceEnv, PATH: sanitizeTrustedPath(sourceEnv?.PATH, cwd) };
      return spawnAsync(resolved, args, { encoding: 'utf8', cwd, env: safeEnv, ...rest });
    },
    spawnWorker: (cmd, args, opts) => {
      if (cmd === 'bwrap' || cmd === 'sandbox-exec') {
        const trusted = resolveSandboxBinary(cmd, { pathEnv: opts?.env?.PATH ?? io.env?.PATH ?? process.env.PATH });
        if (!trusted) {
          return Promise.resolve({
            status: null,
            stdout: '',
            stderr: `no trusted root-owned sandbox binary resolved for ${cmd}`,
            timedOut: false,
            error: new Error(`no trusted root-owned sandbox binary resolved for ${cmd}`),
          });
        }
        return spawnAsync(trusted, args, { encoding: 'utf8', ...opts });
      }
      return spawnAsync(cmd, args, { encoding: 'utf8', ...opts });
    },
    readFile: (p) => readFileSync(p, 'utf8'),
    exists: (p) => existsSync(p),
    isFile: (p) => { try { return lstatSync(p).isFile(); } catch { return false; } },
    mkdirp: (p) => mkdirSync(p, { recursive: true }),
    writeJson: (p, obj) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(obj, null, 2) + '\n'); },
    appendLog: (p, text, { reset = false } = {}) => {
      try {
        mkdirSync(dirname(p), { recursive: true });
        if (reset) writeFileSync(p, text); else appendFileSync(p, text);
      } catch { /* best effort */ }
    },
    ensureGitignore: (repoDir) => ensureLocalExclude(repoDir),
    copyTree: (src, dest) => {
      rmSync(dest, { recursive: true, force: true });
      cpSync(src, dest, { recursive: true, verbatimSymlinks: true, force: true, errorOnExist: false });
    },
    now: () => Date.now(),
    env: process.env,
    hasGh: () => { try { execFileSync('gh', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } },
  };
  return io;
}

export const PRE_STRIKE_MAX_MS = 120_000;
export const PRE_STRIKE_MAX_OUTPUT_BYTES = 1024 * 1024;
export const STATUS_ARGS = ['status', '--porcelain=v1', '-z', '--ignored', '--untracked-files=all'];

function splitStatusRecord(record) {
  return record[2] === ' '
    ? { xy: record.slice(0, 2), path: record.slice(3) }
    : { xy: record.slice(0, 1), path: record.slice(2) };
}

export function parseStatusPaths(out) {
  const fields = String(out || '').split('\0');
  const paths = [];
  for (let i = 0; i < fields.length; i += 1) {
    if (fields[i] === '') continue;
    const { xy, path } = splitStatusRecord(fields[i]);
    paths.push(path);
    if (/[RC]/.test(xy)) {
      i += 1;
      paths.push(fields[i]);
    }
  }
  return paths.filter(Boolean);
}
