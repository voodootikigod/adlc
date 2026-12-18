// Bare Node event-loop verifier (outside node:test) for catching Node 18/20/22 timer.unref() traps.

import { spawnSync } from 'node:child_process';
import { scrubEnv } from './proc.mjs';
import { getTargetRoot } from './target.mjs';

export function runBareEventLoopCheck(esmSource, {
  cwd = getTargetRoot(),
  env = {},
  timeout = 10_000,
} = {}) {
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', esmSource], {
    cwd,
    env: scrubEnv(process.env, { ADLC_E2E_TARGET: getTargetRoot(), ...env }),
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
    maxBuffer: 4 * 1024 * 1024,
  });
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error ?? null,
  };
}
