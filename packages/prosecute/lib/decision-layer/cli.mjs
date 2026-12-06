// `adlc decision` — the command-line front end.
import { parseCommand, validateConfig } from './config.mjs';
import { ConfigError } from './errors.mjs';
import { runEvaluate } from './evaluate.mjs';

export const USAGE = `adlc decision evaluate --mode shadow --provider <ai-gateway|jev|mock> --model <id> \\
  --pack <pack-id> [--revision <rev>] [--ticket <id>] [--pr <number>] \\
  [--mock-response <file>] [--json] [--prompt-only]

Ask a typed classifier a versioned question pack about a change and record the
answers to .adlc/decisions/runs.jsonl in the main checkout. Shadow mode only:
the answers never change an exit code, ticket, rail, routing or verdict.

  --mode            off (default: does nothing) or shadow
  --provider        mock (offline), jev (TypeSafe; needs TYPESAFE_API_KEY or JEV_API_KEY),
                    or ai-gateway (Vercel AI Gateway decisions; needs AI_GATEWAY_API_KEY)
  --model           model identifier to request (a gateway slug is vendor/model)
  --pack            question pack ID (shipped: change-risk-v1)
  --revision        revision to describe (default HEAD)
  --ticket, --pr    join keys recorded with the run; never sent to the provider
  --mock-response   with --provider mock: file holding the reply to return
  --prompt-only     print the fenced decision prompt without API keys, network, or writes
  --json            print the run record (or prompt payload with --prompt-only) as JSON

Exit codes:
  0  the run was recorded (whatever the answers), or --mode off
  1  a configuration, pack, git-output or sanitization failure before dispatch:
     nothing was sent and nothing recorded; or the record could not be written: the
     provider may have been asked, but the run was not recorded`;

/**
 * @param {string[]} argv
 * @param {{ cwd: string, env: Record<string, string|undefined>, stdout: { write: (s: string) => void }, stderr: { write: (s: string) => void } }} io
 * @returns {Promise<0|1>}
 */
export async function main(argv, { cwd, env, stdout, stderr }) {
  let config;
  let json = false;
  try {
    const { command, options } = parseCommand(argv);
    if (options.help) {
      stdout.write(`${USAGE}\n`);
      return 0;
    }
    const resolvedCommand = command === undefined && options['prompt-only'] === true ? 'evaluate' : command;
    if (resolvedCommand !== 'evaluate') {
      throw new ConfigError(resolvedCommand === undefined ? 'missing command; expected "evaluate"' : `unknown command "${resolvedCommand}"; expected "evaluate"`);
    }
    json = options.json === true;
    config = validateConfig(options, env);
  } catch (error) {
    stderr.write(`adlc decision: ${error.message}\n`);
    return 1;
  }
  const result = await runEvaluate(config, { cwd, env });
  if (result.exitCode !== 0) {
    stderr.write(`adlc decision: ${result.error.message}\n`);
    return 1;
  }
  if (result.prompt !== undefined) {
    stdout.write(json ? `${JSON.stringify(result.promptPayload)}\n` : `${result.prompt}\n`);
    return 0;
  }
  if (!result.record) return 0;
  if (json) {
    stdout.write(`${JSON.stringify(result.record)}\n`);
  } else {
    stdout.write(`decision: ${result.record.outcome} (status ${result.record.status}) recorded to ${result.path}\n`);
  }
  return 0;
}
