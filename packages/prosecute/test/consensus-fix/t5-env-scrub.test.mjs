// T5-B7 regression tests: consensus-fix runCommand scrubs all 4 HOOK_SECRET_ENV_VARS
// before spawning candidate-patched test/rails commands while preserving event-loop liveness.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { HOOK_SECRET_ENV_VARS } from '@adlc/core';
import { runCommand } from '../../lib/consensus-fix/runner.mjs';

const SYNTH_SECRETS = {
  ADLC_MANIFEST_KEY: 'synth-m',
  ADLC_MANIFEST_PRIVATE_KEY: 'synth-p',
  ADLC_ADMIN_KEY: 'synth-a',
  ADLC_SIGNING_KEY: 'synth-s',
};

test('T5-B7: runCommand scrubs all 4 HOOK_SECRET_ENV_VARS from explicit env and ambient process.env', async () => {
  const probe = `node -e 'console.log(JSON.stringify({ leaked: ${JSON.stringify([...HOOK_SECRET_ENV_VARS])}.filter((k) => process.env[k] !== undefined), safe: process.env.SAFE_TEST_VAR ?? null }))'`;

  // 1. Explicit env passed to runCommand
  const explicit = await runCommand(probe, {
    env: { PATH: process.env.PATH, SAFE_TEST_VAR: 'kept', ...SYNTH_SECRETS },
    timeoutMs: 10_000,
  });
  assert.equal(explicit.exitCode, 0, explicit.output);
  assert.deepEqual(JSON.parse(explicit.output.trim()), { leaked: [], safe: 'kept' });

  // 2. Ambient process.env when env option is omitted
  const saved = {};
  for (const [k, v] of Object.entries({ ...SYNTH_SECRETS, SAFE_TEST_VAR: 'ambient-kept' })) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    const ambient = await runCommand(probe, { timeoutMs: 10_000 });
    assert.equal(ambient.exitCode, 0, ambient.output);
    assert.deepEqual(JSON.parse(ambient.output.trim()), { leaked: [], safe: 'ambient-kept' });
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('T5-B7: runCommand forwards scrubbed env to injected spawnFn and clears timer cleanly', async () => {
  let capturedOpts = null;
  const fakeSpawn = (_file, _args, opts) => {
    capturedOpts = opts;
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => {
      child.stdout.emit('data', Buffer.from('ok'));
      child.emit('close', 0);
    });
    return child;
  };
  const res = await runCommand('echo ok', {
    spawnFn: fakeSpawn,
    env: { PATH: '/usr/bin', KEEP: '1', ...SYNTH_SECRETS },
    timeoutMs: 5000,
  });
  assert.equal(res.exitCode, 0);
  assert.equal(res.output, 'ok');
  assert.equal(capturedOpts.detached, true);
  assert.deepEqual(capturedOpts.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(capturedOpts.env.KEEP, '1');
  for (const name of HOOK_SECRET_ENV_VARS) {
    assert.equal(capturedOpts.env[name], undefined, `${name} must not reach spawnFn`);
  }
});
