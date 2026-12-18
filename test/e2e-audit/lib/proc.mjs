// Hermetic subprocess and harness hook execution helpers.
// Strictly avoids timer.unref() anywhere (Node 18/20/22 compatible).

import { spawnSync } from 'node:child_process';
import { getTargetRoot, targetPath } from './target.mjs';

export const SCRUBBED_ENV_KEYS = Object.freeze([
  'ADLC_MANIFEST_KEY',
  'ADLC_MANIFEST_PRIVATE_KEY',
  'ADLC_ADMIN_KEY',
  'ADLC_SIGNING_KEY',
  'ADLC_TICKET',
  'ADLC_TICKET_STORE',
  'ADLC_TICKETS',
  'ADLC_P4_ENFORCEMENT',
  'ADLC_RAILS_BYPASS',
  'ADLC_BUILD_GATE_BYPASS',
  'ADLC_GATE_MOCK_RESPONSE',
  'ADLC_ADVERSARIAL_REVIEW_ENFORCEMENT',
  'ADLC_HEADLESS',
  'ADLC_AUTHOR_PROVIDER',
  'ADLC_PROVIDER',
  'ADLC_AGY',
  'ADLC_CLAUDE_CLI',
  'ADLC_CODEX_CLI',
  'ADLC_CLI_COMMAND',
  'ADLC_ALLOW_ADVISORY_HOOKS',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'OPENROUTER_API_KEY',
  'TYPESAFE_API_KEY',
  'JEV_API_KEY',
  'AI_GATEWAY_API_KEY',
  'RAILS_BASE',
  'BASE_REF',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GEMINI_CONVERSATION_ID',
  'JETSKI_CONVERSATION_ID',
  'ANTIGRAVITY_CONVERSATION_ID',
  'CONVERSATION_ID',
  'ADLC_SESSION_ID',
  'AGY_SESSION_ID',
  'GEMINI_SESSION_ID',
  'ADLC_CURSOR_SESSION_ID',
  'CURSOR_PROJECT_DIR',
  'AGY_WORKSPACE',
  'NODE_TEST_CONTEXT',
]);

export function scrubEnv(baseEnv = process.env, overrides = {}) {
  const clean = { ...baseEnv };
  for (const key of Object.keys(clean)) {
    if (key.startsWith('ADLC_') && !key.startsWith('ADLC_E2E_')) {
      delete clean[key];
    }
  }
  for (const key of SCRUBBED_ENV_KEYS) {
    delete clean[key];
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) {
      delete clean[k];
    } else {
      clean[k] = String(v);
    }
  }
  return clean;
}

export function runNode(absScript, args = [], {
  cwd = process.cwd(),
  env = {},
  input = undefined,
  timeout = 15_000,
  nodeArgs = [],
} = {}) {
  const childEnv = scrubEnv(process.env, env);
  const res = spawnSync(process.execPath, [...nodeArgs, absScript, ...args], {
    cwd,
    env: childEnv,
    input,
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error ?? null,
  };
}

export function runTargetBin(relPath, args = [], opts = {}) {
  return runNode(targetPath(relPath), args, { cwd: getTargetRoot(), ...opts });
}

export function runTargetHook(relPath, payload, {
  args = [],
  cwd = getTargetRoot(),
  env = {},
  timeout = 15_000,
} = {}) {
  const stdin = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const res = runNode(targetPath(relPath), args, {
    cwd,
    env,
    input: stdin,
    timeout,
  });
  let parsed = null;
  const trimmed = res.stdout.trim();
  if (trimmed.length > 0) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parsed = null;
    }
  }
  return { ...res, json: parsed };
}
