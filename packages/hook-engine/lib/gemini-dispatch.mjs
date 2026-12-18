// gemini-dispatch.mjs — pure side-effect-free Gemini hook dispatch helpers.
// Imported by both @adlc/hook-engine/index.mjs and cli-gemini.mjs so bundling
// @adlc/hook-engine into non-Gemini harnesses never pulls in CLI auto-execution.

import {
  preInvocation,
  postToolUse,
  onStop,
  runFromStdin,
  printStatus,
  printDoctor,
} from './gemini-guard.mjs';
import { normalizeHookInput } from './protocol-adapters.mjs';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

export function dispatchGeminiHook(raw, env = process.env) {
  let parsed = null;
  try {
    parsed = raw && raw.trim() ? JSON.parse(raw) : null;
  } catch {
    return runFromStdin(raw, env);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return runFromStdin(raw, env);
  }
  const hasEvent = Boolean(parsed.hook_event_name ?? parsed.hookEventName ?? parsed.event ?? parsed.type);
  if (!hasEvent) {
    return runFromStdin(raw, env);
  }
  const norm = normalizeHookInput('gemini', parsed);
  if (norm.event === 'session-start') return preInvocation(parsed, { env });
  if (norm.event === 'posttool') return postToolUse(parsed, { env });
  if (norm.event === 'stop') return onStop(parsed, { env });
  return runFromStdin(raw, env);
}

export async function runGeminiHookCli(argv = process.argv.slice(2), env = process.env) {
  const subcmd = argv[0];
  if (subcmd === 'status') {
    printStatus(process.cwd(), env);
    return;
  }
  if (subcmd === 'doctor') {
    printDoctor(process.cwd(), env);
    return;
  }
  const raw = await readStdin();
  const result = dispatchGeminiHook(raw, env);
  process.stdout.write(JSON.stringify(result));
}
