#!/usr/bin/env node
/**
 * handoff — operator/host CLI for context-rot handoff (slice 2).
 * Dispatched as `adlc handoff <subcommand>`.
 *
 * Subcommands: write | resume | bypass | repair | unlock | continue | supervise | doctor
 * Mutating `--write` requires ADLC_MANIFEST_KEY (never silent success).
 */

import { opError } from '../lib/cli-helpers.mjs';
import { runWrite, runResume } from '../lib/cli-write-resume.mjs';
import { runContinue } from '../lib/cli-continue.mjs';
import { runSupervise } from '../lib/cli-supervise.mjs';
import { runBypass, runRepair } from '../lib/cli-bypass-repair.mjs';
import { runUnlock, runDoctor } from '../lib/cli-unlock-doctor.mjs';

const USAGE = `handoff <subcommand> [options]

Operator/host CLI for context-rot handoff (F3 continuity). Dry-run by default;
pass --write to mutate. Mutating commands require ADLC_MANIFEST_KEY.

Subcommands:
  write     Create/refresh final checkpoint + ensure deny marker
  resume    Other-session consume of an open deny (writes resume-auth)
  bypass    One-shot TTY+key bypass grant (bound or unbound)
  repair    Privileged host bind: update open deny ticket_id+content_hash
  unlock    Reclaim a session lock (dead PID + same host + full field match)
  continue  Capture the denied session, bind it, and consume for one successor
  supervise Run a harness under a wrapper that continues it on every deny
  doctor    Inspect deny records and clear orphaned-unbound entries

Common options:
  --dir <path>     ledger directory (default: .adlc). Its final path segment
                   must be ".adlc" — artifacts and manifest evidence share it.
  --write          Persist changes (default: dry-run)
  --json           Machine-readable JSON output
  --help           Show this help

Exit codes:
  0  success
  1  operational error (missing args/key, I/O)
  2  gate reject (same-session resume, lock mismatch / foreign host / live PID)

ADLC phase: P4 continuity (F3)
`;

function helpAndExit() {
  console.log(USAGE);
  process.exit(0);
}

const argv = process.argv.slice(2);
if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
  helpAndExit();
}

const SYNC_COMMANDS = { write: runWrite, resume: runResume, bypass: runBypass, repair: runRepair, unlock: runUnlock, continue: runContinue, doctor: runDoctor };
const [command, ...rest] = argv;
if (Object.hasOwn(SYNC_COMMANDS, command)) {
  SYNC_COMMANDS[command](rest);
} else if (command === 'supervise') {
  await runSupervise(rest);
} else if (command === '--help' || command === '-h' || command === 'help') {
  helpAndExit();
} else {
  opError(
    `unknown subcommand "${command}" (expected write|resume|bypass|repair|unlock|continue|supervise|doctor)`,
  );
}
