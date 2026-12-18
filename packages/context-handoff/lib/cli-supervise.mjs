/**
 * `handoff supervise` CLI subcommand handler.
 */

import { parseArgs } from '@adlc/core';
import { describeOutcome, superviseExitCode, superviseLoop } from './supervise.mjs';
import { createSuperviseDeps, splitPassthrough } from './supervise-runtime.mjs';
import { commonOrExit, finish, opError, requireKeyOrExit } from './cli-helpers.mjs';

export const SUPERVISE_USAGE = `handoff supervise [--dir .adlc] -- <command> [args...]

Run a harness session under a supervisor that performs the whole handoff
recovery for the operator: it mints the session id, watches for that session's
deny marker, waits for the session to finish writing, runs \`handoff continue\`,
and respawns the harness as the successor with the bootstrap prompt.

  adlc handoff supervise -- claude
  adlc handoff supervise --dir .adlc -- claude --model opus

ADLC_MANIFEST_KEY is required and is used ONLY for the continue step. It is
stripped from the harness child's environment, along with the CLAUDECODE and
CLAUDE_CODE_* child-session markers that silently disable transcript saving.

Exit codes:
  0  the supervised session ended (or you interrupted it)
  1  operational error (no command after \`--\`, missing key, bad --dir)
  2  continuation degraded — the session is still running and still denied,
     and the operator one-liner to continue it by hand has been printed
  3  the supervised command failed — it exited non-zero or was killed. Its own
     code is reported in the message rather than passed through, so it can
     never be mistaken for one of this command's own verdicts above
  4  the supervised command could not be started at all
`;

export async function runSupervise(argv) {
  const separatorAt = argv.indexOf('--');
  const ownArgs = separatorAt === -1 ? argv : argv.slice(0, separatorAt);
  if (ownArgs.includes('--help') || ownArgs.includes('-h')) {
    console.log(SUPERVISE_USAGE);
    process.exit(0);
  }

  const split = splitPassthrough(argv);
  if (!split.ok) opError(split.error);

  const { values } = parseArgs({
    args: split.flags,
    options: {
      dir: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  const { root, adlcDir, json } = commonOrExit(values);

  requireKeyOrExit();

  const { deps, interrupt } = createSuperviseDeps({
    root,
    adlcDir,
    command: split.command,
    args: split.args,
    env: process.env,
  });

  let outcome;
  try {
    outcome = await superviseLoop(deps);
  } finally {
    interrupt.dispose();
  }

  const code = superviseExitCode(outcome.reason);
  finish({
    json,
    payload: {
      tool: 'handoff',
      command: 'supervise',
      dryRun: false,
      reason: outcome.reason,
      sessions: outcome.sessions,
      continuations: outcome.continuations,
      childExit: outcome.childExit ?? null,
      abnormalExits: outcome.abnormalExits ?? [],
      exitCode: code,
    },
    human: `handoff supervise: ${describeOutcome(outcome)} (sessions: ${outcome.sessions.join(' → ') || 'none'})`,
    code,
  });
}
