// T5-B5 & T5-CB2 regression tests: all non-frozen @adlc/fleet boundaries must refuse
// and scrub all 4 canonical HOOK_SECRET_ENV_VARS without modifying frozen env-scrub.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOOK_SECRET_ENV_VARS } from '@adlc/core';
import { tmp } from '@adlc/core/test-kit';
import { parsePreStrike, resolveRunConfig } from '../lib/config.mjs';
import { createSandboxBuilders } from '../lib/live-deps/sandboxes.mjs';
import { createDispatchOps } from '../lib/live-deps/dispatch.mjs';
import { makeReviewRunner } from '../lib/review-runner.mjs';
import { checkTestCmd } from '../lib/preflight/checks.mjs';
import { runLive } from '../bin/fleet.mjs';

const ALL_SYNTH_SECRETS = Object.freeze({
  ADLC_MANIFEST_KEY: 'synth-manifest',
  ADLC_MANIFEST_PRIVATE_KEY: 'synth-priv',
  ADLC_ADMIN_KEY: 'synth-admin',
  ADLC_SIGNING_KEY: 'synth-signing',
});

test('T5-B5: parsePreStrike rejects all 4 HOOK_SECRET_ENV_VARS', () => {
  for (const name of HOOK_SECRET_ENV_VARS) {
    assert.throws(
      () => parsePreStrike({ argvJson: '["/bin/true"]', envJson: JSON.stringify({ [name]: 'synth' }) }),
      new RegExp(name),
      `parsePreStrike must reject ${name}`,
    );
  }
  const clean = parsePreStrike({ argvJson: '["/bin/true"]', envJson: '{"SAFE":"1"}' });
  assert.deepEqual(clean.env, { SAFE: '1' });
});

test('T5-B5: resolveRunConfig strips all 4 HOOK_SECRET_ENV_VARS from envPassthrough and refuses them as --model-auth-key', () => {
  const cfg = resolveRunConfig(
    { envPassthrough: ['SAFE_VAR', ...HOOK_SECRET_ENV_VARS] },
    {},
  );
  assert.deepEqual(cfg.envPassthrough, ['SAFE_VAR']);
  for (const name of HOOK_SECRET_ENV_VARS) {
    assert.ok(
      cfg.warnings.some((w) => w.includes('SECURITY:') && w.includes(name)),
      `expected SECURITY warning for envPassthrough ${name}`,
    );
  }

  for (const name of HOOK_SECRET_ENV_VARS) {
    const authCfg = resolveRunConfig({}, { modelAuthKey: name });
    assert.equal(authCfg.modelAuthKey, null, `--model-auth-key ${name} must be rejected to null`);
    assert.ok(authCfg.warnings.some((w) => w.includes('SECURITY:') && w.includes(name)));
  }

  const allowedAuth = resolveRunConfig({}, { modelAuthKey: 'ANTHROPIC_API_KEY' });
  assert.equal(allowedAuth.modelAuthKey, 'ANTHROPIC_API_KEY');
});

test('T5-B5: sandboxes.repoCmdEnv scrubs all 4 HOOK_SECRET_ENV_VARS even when config.envPassthrough is passed directly', (t) => {
  const wt = tmp(t, 'fleet-t5-sb-');
  const { repoCmdEnv } = createSandboxBuilders({
    config: { envPassthrough: ['SAFE_VAR', ...HOOK_SECRET_ENV_VARS] },
    io: {
      env: {
        PATH: process.env.PATH,
        SAFE_VAR: 'kept',
        ADLC_TICKET: 'T1',
        ...ALL_SYNTH_SECRETS,
      },
      mkdirp: () => {},
      spawnWorker: async () => ({ status: 0, stdout: '', stderr: '' }),
    },
    sandboxSpec: { mode: 'env-scrub-only', backend: null },
  });

  const env = repoCmdEnv(wt);
  for (const name of HOOK_SECRET_ENV_VARS) {
    assert.equal(env[name], undefined, `repoCmdEnv must not leak ${name}`);
  }
  assert.equal(env.SAFE_VAR, 'kept');
  assert.equal(env.ADLC_TICKET, 'T1');
});

test('T5-B5: dispatch preStrike and modelPlaneEnv scrub all 4 HOOK_SECRET_ENV_VARS and refuse trust-root modelAuthKey', async (t) => {
  const repo = tmp(t, 'fleet-t5-disp-');
  const captured = [];

  for (const secretName of HOOK_SECRET_ENV_VARS) {
    captured.length = 0;
    const ops = createDispatchOps({
      repo,
      statusDir: join(repo, '.status'),
      sandboxSpec: { mode: 'env-scrub-only', backend: null },
      config: {
        adapter: 'claude-code',
        model: null,
        gate: { test: 'true' },
        modelAuthKey: secretName,
        preStrikeArgv: ['/bin/true'],
        preStrikeEnv: { SAFE_PRE: '1', ...ALL_SYNTH_SECRETS },
        deadline: null,
      },
      io: {
        env: { PATH: process.env.PATH, HOME: repo, ...ALL_SYNTH_SECRETS },
        exists: () => false,
        git: () => () => '',
        writeJson: () => {},
        appendLog: () => {},
        writeText: () => {},
        spawnWorker: async (_cmd, _args, opts) => {
          captured.push(opts.env);
          return { status: 0, stdout: '', stderr: '' };
        },
      },
      entryFor: () => null,
      attemptFor: () => null,
      adapterForSeat: () => ({
        name: 'claude-code',
        dispatch: async ({ env, exec }) => {
          await exec('/bin/true', [], { env });
          return { exitCode: 0, output: '', timedOut: false, usageStatus: 'unreported' };
        },
      }),
      ladderAdaptersFor: () => [],
      dispatchedBuilders: new Map(),
      cutTips: new Map(),
      boundedMode: false,
      mirrorMode: false,
      charterAddendum: null,
      dispatchTimeoutMs: () => 5000,
      sandboxFor: () => null,
      repoCmdEnv: () => ({}),
      modelSandboxFor: () => ({
        sandbox: {
          run: async (_argv, opts) => {
            captured.push(opts.env);
            return { status: 0, stdout: '', stderr: '' };
          },
        },
        tmpEnv: {},
        cleanup: () => {},
      }),
      now: () => 0,
    });

    const preRes = await ops.preStrike({ ticket: { id: 'T1' }, strike: 1 });
    assert.equal(preRes.ok, true);
    assert.equal(captured[0].SAFE_PRE, '1');
    for (const k of HOOK_SECRET_ENV_VARS) {
      assert.equal(captured[0][k], undefined, `preStrike must not leak ${k}`);
    }

    await ops.dispatch({ ticket: { id: 'T1', title: 't', body: 'b' }, worktree: repo, strike: 1, branch: 'b' });
    const workerEnv = captured[1];
    assert.ok(workerEnv, 'worker sandbox run must receive env');
    for (const k of HOOK_SECRET_ENV_VARS) {
      assert.equal(workerEnv[k], undefined, `dispatch modelPlaneEnv must not leak ${k} when modelAuthKey=${secretName}`);
    }
  }

  // Non-secret modelAuthKey MUST still be passed through to the model worker (kills ternary-swap)
  captured.length = 0;
  const allowOps = createDispatchOps({
    repo,
    statusDir: join(repo, '.status'),
    sandboxSpec: { mode: 'env-scrub-only', backend: null },
    config: { adapter: 'claude-code', model: null, gate: { test: 'true' }, modelAuthKey: 'ANTHROPIC_API_KEY', deadline: null },
    io: {
      env: { PATH: process.env.PATH, HOME: repo, ANTHROPIC_API_KEY: 'sk-ok-key', ...ALL_SYNTH_SECRETS },
      exists: () => false,
      git: () => () => '',
      writeJson: () => {},
      appendLog: () => {},
      writeText: () => {},
      spawnWorker: async () => ({ status: 0, stdout: '', stderr: '' }),
    },
    entryFor: () => null,
    attemptFor: () => null,
    adapterForSeat: () => ({
      name: 'claude-code',
      dispatch: async ({ env, exec }) => {
        await exec('/bin/true', [], { env });
        return { exitCode: 0, output: '', timedOut: false, usageStatus: 'unreported' };
      },
    }),
    ladderAdaptersFor: () => [],
    dispatchedBuilders: new Map(),
    cutTips: new Map(),
    boundedMode: false,
    mirrorMode: false,
    charterAddendum: null,
    dispatchTimeoutMs: () => 5000,
    sandboxFor: () => null,
    repoCmdEnv: () => ({}),
    modelSandboxFor: () => ({
      sandbox: {
        run: async (_argv, opts) => {
          captured.push(opts.env);
          return { status: 0, stdout: '', stderr: '' };
        },
      },
      tmpEnv: {},
      cleanup: () => {},
    }),
    now: () => 0,
  });
  await allowOps.dispatch({ ticket: { id: 'T1', title: 't', body: 'b' }, worktree: repo, strike: 1, branch: 'b' });
  assert.equal(captured[0]?.ANTHROPIC_API_KEY, 'sk-ok-key');
});

test('T5-B5: makeReviewRunner scrubs all 4 HOOK_SECRET_ENV_VARS while preserving PATH and provider key', async (t) => {
  const binDir = tmp(t, 'fleet-t5-revbin-');
  const fakeReview = join(binDir, 'adversarial-review');
  writeFileSync(fakeReview, '#!/bin/sh\necho "{}"\n');
  chmodSync(fakeReview, 0o755);

  let seenEnv = null;
  const runReview = makeReviewRunner({
    reviewBin: fakeReview,
    env: {
      PATH: binDir,
      OPENAI_API_KEY: 'sk-provider-ok',
      ...ALL_SYNTH_SECRETS,
    },
    spawn: async (_bin, _args, opts) => {
      seenEnv = opts.env;
      return { status: 0, stdout: '{"verdict":"approve","findings":[]}', stderr: '' };
    },
  });

  const res = await runReview({ worktree: tmp(t, 'fleet-t5-wt-'), base: 'HEAD' });
  assert.equal(res.ok, true);
  assert.equal(seenEnv.OPENAI_API_KEY, 'sk-provider-ok');
  for (const name of HOOK_SECRET_ENV_VARS) {
    assert.equal(seenEnv[name], undefined, `review-runner must not leak ${name}`);
  }
});

test('T5-CB2: preflight checkTestCmd scrubs all 4 HOOK_SECRET_ENV_VARS for both explicit and ambient env', async (t) => {
  const dir = tmp(t, 'fleet-t5-preflight-');
  const script = `node -e 'console.log(JSON.stringify({ leaked: ${JSON.stringify([...HOOK_SECRET_ENV_VARS])}.filter((k) => process.env[k] !== undefined), custom: process.env.EXPLICIT_ONLY_T5 ?? null }))'`;

  // 1. Explicit env with all 4 secrets + explicit-only safe var (kills env ?? process.env -> env && process.env)
  const explicit = await checkTestCmd(script, dir, {
    env: { PATH: process.env.PATH, EXPLICIT_ONLY_T5: 'yes-explicit', ...ALL_SYNTH_SECRETS },
    timeoutMs: 10_000,
  });
  assert.equal(explicit.status, 'pass', explicit.detail);
  assert.match(explicit.detail, /"leaked":\[\]/);
  assert.match(explicit.detail, /"custom":"yes-explicit"/);

  // 2. Ambient process.env with all 4 secrets (env omitted)
  const saved = {};
  for (const [k, v] of Object.entries(ALL_SYNTH_SECRETS)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    const ambient = await checkTestCmd(script, dir, { timeoutMs: 10_000 });
    assert.equal(ambient.status, 'pass', ambient.detail);
    assert.match(ambient.detail, /"leaked":\[\]/);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('T5-B5: cli-live dispatchCanary scrubs all 4 HOOK_SECRET_ENV_VARS from canary subprocess env', async () => {
  let canaryOpts = null;
  let canaryRes = null;
  const runCanary = async (extraConfig = {}) => {
    canaryOpts = null;
    canaryRes = null;
    return runLive(
      { repo: '/repo', dir: '/repo/.adlc', all: [], config: { base: 'main', ...extraConfig }, onlyIds: undefined },
      {
        io: {
          git: () => () => 'SHA',
          env: { PATH: '/usr/bin:/bin', ...ALL_SYNTH_SECRETS },
          pathExists: (p) => p === '/usr' || p === '/bin',
          spawnWorker: async (_cmd, _args, opts) => {
            canaryOpts = opts;
            return { status: 0, stdout: '__fleet_canary_ok__\n', stderr: '' };
          },
        },
        preflight: async ({ dispatchCanary }) => {
          canaryRes = await dispatchCanary({ sandboxSpec: { mode: 'env-scrub-only', backend: null } });
          return { ok: canaryRes.ok, warnings: [], sandboxSpec: { mode: 'env-scrub-only', backend: null } };
        },
        build: () => ({}),
        run: async () => ({ contaminated: false, results: {}, merged: 0, prCount: 0, integrationBranch: 'fleet/run-t5' }),
        loadPrior: () => null,
        reconcile: () => ({}),
        release: () => {},
      },
    );
  };

  assert.equal(await runCanary(), 0);
  assert.equal(canaryRes?.ok, true);
  assert.ok(canaryOpts?.env, 'canary spawn must receive env');
  assert.equal(canaryOpts.timeout, undefined);
  for (const name of HOOK_SECRET_ENV_VARS) {
    assert.equal(canaryOpts.env[name], undefined, `dispatchCanary must not leak ${name}`);
  }

  assert.equal(await runCanary({ wallClockMinutes: 1 }), 0);
  assert.ok(Number.isFinite(canaryOpts?.timeout) && canaryOpts.timeout > 0, 'wallClockMinutes must bound canary timeout');
});
