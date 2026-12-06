/**
 * `handoff unlock` and `handoff doctor` CLI subcommand handlers.
 */

import { parseArgs } from '@adlc/core';
import { unlockSession } from './lock.mjs';
import { doctorReport, doctorClear } from './doctor.mjs';
import { resolveManifestKey } from './evidence.mjs';
import {
  commonOrExit,
  exitFrom,
  finish,
  opError,
  requireSafeSession,
} from './cli-helpers.mjs';

export function runUnlock(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      session: { type: 'string' },
      pid: { type: 'string' },
      'started-at': { type: 'string' },
      host: { type: 'string' },
      nonce: { type: 'string' },
      dir: { type: 'string' },
      write: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(`handoff unlock --session <id> --pid <n> --started-at <iso> --host <h> --nonce <n> [--dir .adlc] [--write] [--json]

Reclaim a session lock only when the PID is dead, the lock belongs to this host,
and all lock fields match. Live PID, foreign host, or any field mismatch exits 2.
`);
    process.exit(0);
  }
  const sessionId = requireSafeSession(values.session, '--session');
  if (values.pid === undefined) opError('--pid is required');
  if (values['started-at'] === undefined) opError('--started-at is required');
  if (values.host === undefined) opError('--host is required');
  if (values.nonce === undefined) opError('--nonce is required');
  const pid = Number(values.pid);
  if (!Number.isInteger(pid) || pid <= 0) opError('--pid must be a positive integer');

  const { root, write, json } = commonOrExit(values);
  const result = unlockSession(root, {
    sessionId,
    pid,
    startedAt: values['started-at'],
    host: values.host,
    nonce: values.nonce,
    write,
  });

  if (!result.ok) exitFrom(result);

  finish({
    json,
    payload: {
      tool: 'handoff',
      command: 'unlock',
      dryRun: result.dryRun === true,
      session: sessionId,
      lock: result.lock,
    },
    human: result.dryRun
      ? `handoff unlock: dry-run session=${sessionId} reclaimable (pass --write to remove lock)`
      : `handoff unlock: reclaimed lock for session=${sessionId}`,
  });
}

const DOCTOR_USAGE = `handoff doctor [--dir .adlc] [--clear] [--write] [--json] [--help]

Inspect handoff deny markers and optionally clear orphaned-unbound records
(open, no ticket, no content hash, no capture, older than 24h).
Read-only by default; --clear --write requires ADLC_MANIFEST_KEY.

Exit codes:
  0  clean store (no open denies and no invalid records remain)
  1  operational error (bad flags, missing key, I/O error)
  2  open deny record(s) or invalid record(s) remain
`;

export function runDoctor(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      dir: { type: 'string' },
      clear: { type: 'boolean', default: false },
      write: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(DOCTOR_USAGE);
    process.exit(0);
  }
  const { root, adlcDir, write, json } = commonOrExit(values);
  const clear = values.clear === true;

  const report = doctorReport(root);
  if (!report.ok) opError(`doctor: ${report.reason}`);

  if (clear && write) {
    const key = resolveManifestKey();
    const cleared = doctorClear(root, { key, dir: adlcDir });
    if (!cleared.ok) opError(`doctor: ${cleared.reason}`);
    const exitCode = cleared.remainingOpen > 0 || report.invalidRecords.length > 0 ? 2 : 0;
    if (json) {
      finish({
        json: true,
        payload: {
          tool: 'handoff',
          command: 'doctor',
          dryRun: false,
          records: report.records,
          orphans: report.orphans,
          open: report.open,
          invalidRecords: report.invalidRecords,
          cleared: cleared.cleared,
          remainingOpen: cleared.remainingOpen,
        },
        code: exitCode,
      });
    }
    for (const r of report.records) {
      const w = r.writer
        ? ` writer={pid:${r.writer.pid} argv0:${r.writer.argv0} cwd:${r.writer.cwd} at:${r.writer.wroteAt}}`
        : ' writer=(none recorded)';
      process.stdout.write(`doctor: ${r.session_id} ${r.kind} since=${r.since ?? '?'} host=${r.host ?? '?'}${w}\n`);
    }
    if (report.invalidRecords.length) {
      process.stdout.write(`doctor: ${report.invalidRecords.length} invalid record(s) retained (fail-closed)\n`);
    }
    process.stdout.write(
      `doctor: cleared ${cleared.cleared.length} orphaned-unbound record(s): ${cleared.cleared.join(', ') || '(none)'}\n`,
    );
    process.exit(exitCode);
  }

  const exitCode = report.open.length > 0 || report.invalidRecords.length > 0 ? 2 : 0;
  if (json) {
    finish({
      json: true,
      payload: {
        tool: 'handoff',
        command: 'doctor',
        dryRun: true,
        clearRequested: clear,
        records: report.records,
        orphans: report.orphans,
        open: report.open,
        invalidRecords: report.invalidRecords,
        clearCommand: report.clearCommand,
      },
      code: exitCode,
    });
  }

  for (const r of report.records) {
    const w = r.writer
      ? ` writer={pid:${r.writer.pid} argv0:${r.writer.argv0} cwd:${r.writer.cwd} at:${r.writer.wroteAt}}`
      : ' writer=(none recorded)';
    process.stdout.write(`doctor: ${r.session_id} ${r.kind} since=${r.since ?? '?'} host=${r.host ?? '?'}${w}\n`);
  }
  if (report.invalidRecords.length) {
    process.stdout.write(`doctor: ${report.invalidRecords.length} invalid record(s) retained (fail-closed)\n`);
  }
  if (clear && !write) {
    process.stdout.write(
      `doctor: dry-run — pass --write (with ADLC_MANIFEST_KEY) to clear ${report.orphans.length} orphaned-unbound record(s)\n`,
    );
  }
  if (report.orphans.length) {
    process.stdout.write(`doctor: ${report.orphans.length} orphaned-unbound record(s); clear with: ${report.clearCommand}\n`);
  }
  process.exit(exitCode);
}
