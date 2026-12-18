import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDispatchOps } from '../lib/live-deps/dispatch.mjs';
import { createEvidenceAndPrOps } from '../lib/live-deps/evidence-pr.mjs';
import { resolveDeps } from '../lib/parallax/modes.mjs';
import { runFleet } from '../lib/run.mjs';

const PARALLAX_BIN = fileURLToPath(new URL('../bin/parallax.mjs', import.meta.url));

describe('@adlc/fleet mutation kills', () => {
  it('parallax CLI accepts --tier frontier under prompt-only mode', () => {
    const res = spawnSync(
      process.execPath,
      [PARALLAX_BIN, '--tier', 'frontier', '--prompt-only', '--request', 'check frontier'],
      { encoding: 'utf8' },
    );
    assert.equal(res.status, 0);
  });

  it('dispatch preStrike clamps expired deadline timeout to 1ms', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'fleet-disp-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let seenTimeout = null;
    const ops = createDispatchOps({
      repo: dir,
      config: { preStrikeArgv: ['echo', 'hi'], deadline: 100 },
      statusDir: dir,
      sandboxSpec: null,
      io: {
        spawnWorker(_cmd, _args, opts) {
          seenTimeout = opts.timeout;
          return { status: 0, stdout: 'ok', stderr: '' };
        },
        adlc: () => ({ status: 0 }),
      },
      entryFor: () => ({ route: { channel: 'cli' }, seat: { provider: 'openai', model: 'gpt-5' } }),
      attemptFor: () => ({ channel: 'cli', seat: { provider: 'openai', model: 'gpt-5' } }),
      adapterForSeat: () => ({ buildArgs: () => [], run: () => ({ status: 0 }) }),
      ladderAdaptersFor: () => [],
      dispatchedBuilders: new Set(),
      cutTips: new Set(),
      boundedMode: false,
      mirrorMode: false,
      charterAddendum: '',
      dispatchTimeoutMs: 5000,
      sandboxFor: () => null,
      repoCmdEnv: () => ({}),
      modelSandboxFor: () => null,
      now: () => 500,
    });
    const out = await ops.preStrike({ ticket: { id: 'T-1' }, strike: 1 });
    assert.equal(out.ok, true);
    assert.equal(seenTimeout, 1);
  });

  it('recordGate preserves data and usage recording defaults strike to 1', () => {
    const recorded = [];
    const seats = new Map([[
      'T-1',
      {
        route: { channel: 'cli' },
        seat: { provider: 'openai', model: 'gpt-5' },
        escalation: [{ channel: 'api', seat: { provider: 'anthropic', model: 'sonnet' } }],
      },
    ]]);
    const ops = createEvidenceAndPrOps({
      repo: '/tmp',
      io: {
        adlc(argv) {
          recorded.push(argv);
          return { status: 0, stderr: '' };
        },
      },
      adlcBin: 'adlc',
      seats,
      integrationGit: () => ({ status: 0 }),
    });
    ops.recordGate({ ticket: { id: 'T-1' }, phase: 'p5', ok: true, data: { summary: 'ok' } });
    assert.equal(recorded.length, 1);
    const dataIdx = recorded[0].indexOf('--data') + 1;
    assert.equal(JSON.parse(recorded[0][dataIdx]).pass, true);

    ops.recordDispatchUsage({ ticket: { id: 'T-1' }, result: { usageStatus: 'reported', usage: { inputTokens: 10, outputTokens: 5 } } });
    assert.equal(recorded.length, 2);
    const usageIdx = recorded[1].indexOf('--data') + 1;
    assert.equal(JSON.parse(recorded[1][usageIdx]).usage.model, 'gpt-5');
  });

  it('parallax mock resolveDeps fanProviders returns provider-annotated objects', async () => {
    const deps = resolveDeps({}, {
      NODE_ENV: 'test',
      ADLC_GATE_MOCK_RESPONSE: JSON.stringify({
        fan: [{ finding: 'none' }],
        divergence: { ok: true },
      }),
    });
    const out = await deps.fanProviders({}, ['anthropic']);
    assert.deepEqual(out, [{ finding: 'none', provider: 'anthropic' }]);
  });

  it('runFleet cleans up with state=failed when provisioning throws', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'fleet-run-fail-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const cleanups = [];
    const statusDir = join(dir, 'status');
    mkdirSync(statusDir, { recursive: true });
    writeFileSync(join(dir, '.gitignore'), '');

    await runFleet({
      all: [{ id: 'T-1', title: 't', scope: ['src/**'], rails: [], edges: [] }],
      runId: 'run-fail-1',
      config: {
        repo: dir,
        base: 'main',
        maxStrikes: 1,
        concurrency: 1,
        statusDir,
      },
      deps: {
        createIntegrationBranch: async () => {},
        createWorktree: async ({ ticket }) => ({
          branch: `wt-${ticket.id}`,
          startSha: '0'.repeat(40),
          path: join(dir, 'wt-1'),
          gatePath: join(dir, 'gate-1'),
        }),
        provision: async () => {
          throw new Error('provision failed');
        },
        cleanup: async (args) => {
          cleanups.push(args);
        },
        dispatch: async () => ({ status: 0 }),
        gate: async () => ({ ok: true }),
        prosecute: async () => ({ ok: true }),
        flail: async () => ({ flail: false }),
        mergeToIntegration: async () => ({ ok: true }),
        postMergeGate: async () => ({ ok: true }),
        revertMerge: async () => ({ ok: true }),
        completeTicket: async () => ({ completed: true }),
        revertCompletion: async () => {},
        openPR: async () => ({ opened: true }),
        log: () => {},
      },
    });
    assert.equal(cleanups.length, 1);
    assert.equal(cleanups[0].state, 'failed');
  });
});
