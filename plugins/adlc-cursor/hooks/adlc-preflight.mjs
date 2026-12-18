#!/usr/bin/env node
// adlc-preflight.mjs — once-per-session preflight for Cursor (T18 / T47).
// Wired by default (documented Cursor `beforeSubmitPrompt` event); opt out with
// scaffold `wireUnpinned: false`, `--no-unpinned`, or ADLC_CURSOR_WIRE_UNPINNED=0.
//
// What it does (advisory only, never blocks, never throws): once per session
// (a TTL-scoped marker persisted under .adlc/ — Cursor payloads carry no
// pinned session id, so "session" is approximated by SESSION_TTL_MS of
// inactivity, same scoping as the buildgate depth counter), it runs
// `adlc preflight --json` and surfaces any warnings, plus the ADLC precedence
// assertion for repos that have opted into ADLC.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveTrustedBinary } from '@adlc/core';
import {
  buildTrustedChildEnv,
  isDirectEntry,
  resolveTrustedAdlcCommand,
  resolveTrustedNodeInvocation,
} from '@adlc/hook-engine/entry';
import { SESSION_TTL_MS, PREFLIGHT_MARKER_FILE } from '../constants.mjs';
import { resolveOwning } from './adlc-rails-guard.mjs';

const PREFLIGHT_TIMEOUT_MS = 5000;

// The precedence assertion (ADLC is the process spine; other process skills
// plug into its phases). Emitted whenever .adlc/ exists.
export const PRECEDENCE_ASSERTION =
  'ADLC precedence: route work through the ADLC gates; other process skills plug into phases.';

/**
 * Run the once-per-session preflight. Advisory only.
 * Returns { skipped, ran, notices: string[] }. `skipped` is true when the repo
 * is not ADLC-initialized or the session marker is still fresh.
 */
export function preflightOnce(root, {
  spawnImpl = spawnSync,
  now = Date.now(),
  ttlMs = SESSION_TTL_MS,
  env = process.env,
  resolveTrustedBinaryImpl = resolveTrustedBinary,
} = {}) {
  const adlcDir = join(root, '.adlc');
  if (!existsSync(adlcDir)) return { skipped: true, ran: false, notices: [] };

  // Once per session: a fresh marker means this session already ran preflight.
  const marker = join(adlcDir, PREFLIGHT_MARKER_FILE);
  try {
    const data = JSON.parse(readFileSync(marker, 'utf8'));
    if (typeof data?.ts === 'number' && now - data.ts >= 0 && now - data.ts <= ttlMs) {
      return { skipped: true, ran: false, notices: [] };
    }
  } catch { /* missing/corrupt marker → run */ }

  const notices = [PRECEDENCE_ASSERTION];
  const adlcBin = resolveTrustedAdlcCommand({
    env,
    explicitCommand: env?.ADLC_CLI_COMMAND,
    spawnImpl,
    defaultSpawnImpl: spawnSync,
    resolveTrustedBinaryImpl,
  });
  if (!adlcBin) {
    notices.push('`adlc` is not on PATH — install @adlc/cli (npm i -g @adlc/cli) before running gates.');
  } else {
    try {
      const inv = resolveTrustedNodeInvocation(adlcBin, ['preflight', '--json']);
      const r = spawnImpl(inv.command, inv.args, {
        cwd: root,
        encoding: 'utf8',
        env: buildTrustedChildEnv(env),
        timeout: PREFLIGHT_TIMEOUT_MS,
        killSignal: 'SIGKILL',
      });
      if (r.error) {
        notices.push('`adlc` is not on PATH — install @adlc/cli (npm i -g @adlc/cli) before running gates.');
      } else if ((r.status ?? 1) !== 0) {
        notices.push(`adlc preflight reported problems: ${(r.stderr || r.stdout || '').trim().slice(0, 300)}`);
      }
    } catch (err) {
      notices.push(`adlc preflight could not run: ${String(err).slice(0, 200)}`);
    }
  }

  try {
    writeFileSync(marker, `${JSON.stringify({ ts: now })}\n`);
  } catch { /* advisory: a marker write failure just means we may run again */ }

  return { skipped: false, ran: true, notices };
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
    const { notices } = preflightOnce(root, { env: process.env });
    for (const n of notices ?? []) process.stderr.write(`adlc-preflight: ${n}\n`);
  } catch { /* advisory: never crash */ }
  // The beforeSubmitPrompt stdout contract is unpinned; emit a no-op object.
  process.stdout.write('{}');
}

if (isDirectEntry(import.meta.url, process.argv[1])) {
  main();
}
