import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyCandidate } from '../lib/gate-fuzzing/classify.mjs';
import { cannedCandidate, defeatableGateDescriptor } from '../lib/gate-fuzzing/controls.mjs';
import { runLoop } from '../lib/gate-fuzzing/loop.mjs';
import { CONTRACT_DERIVABLE_CLAIMS } from '../lib/gate-fuzzing/oracle.mjs';
import { makeProvisionFn } from '../lib/gate-fuzzing/provision.mjs';
import { writeRecord } from '../lib/inflight.mjs';

const FUZZ_BIN = fileURLToPath(new URL('../bin/gate-fuzzing.mjs', import.meta.url));

describe('@adlc/hollow-test mutation kills', () => {
  it('CONTRACT_DERIVABLE_CLAIMS includes freeze-integrity', () => {
    assert.deepEqual(CONTRACT_DERIVABLE_CLAIMS, ['freeze-integrity']);
  });

  it('writeRecord preserves 1-character token strings', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'ht-tok1-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const recPath = join(dir, 'inflight.json');
    writeRecord(recPath, { pid: 1234, relFile: 'src/a.mjs', original: 'a', mutated: 'b', token: 'x' });
    const parsed = JSON.parse(readFileSync(recPath, 'utf8'));
    assert.equal(parsed.token, 'x');
  });

  it('classifyCandidate prefers explicit opts.witnessSpec over candidate.witnessProposal', () => {
    const explicitWitness = { cmd: 'node', args: ['-e', 'process.exit(0)'] };
    let seenSpec = null;
    const gate = { ...defeatableGateDescriptor(), claims: ['other'] };
    const res = classifyCandidate(
      { ...cannedCandidate(), claimKind: 'other' },
      [gate],
      { dir: '/fake/base' },
      {
        cloneDir: '/fake/clone',
        witnessSpec: explicitWitness,
        runGateFn: () => ({ exitCode: 0 }),
        oracleFn: () => ({ source: 'other', independent: true }),
        runWitnessFn: (spec, dir) => {
          seenSpec = spec;
          return { status: dir === '/fake/base' ? 0 : 1, timedOut: false };
        },
        witnessTrials: 1,
      },
    );
    assert.equal(res.result, 'DEFEAT');
    assert.deepEqual(seenSpec, explicitWitness);
  });

  it('runLoop forwards provisioned.witnessSpec when present and omits it when absent', async () => {
    const seen = [];
    const cand = cannedCandidate();
    const spec = { cmd: 'node', args: ['-e', 'process.exit(0)'] };
    let round = 0;
    await runLoop(
      [defeatableGateDescriptor()],
      { dir: '/fake/base' },
      {
        maxRounds: 2,
        dryRounds: 5,
        n: 1,
        fanFn: async () => {
          round += 1;
          const next = round === 1 ? cand : { ...cand, id: 'cand-2', diff: `${cand.diff}\n+// round 2` };
          return [{ ok: true, value: JSON.stringify(next) }];
        },
        provisionFn: async () => (seen.length === 0
          ? { cloneDir: '/c1', witnessSpec: spec, destroy: () => {} }
          : { cloneDir: '/c2', destroy: () => {} }),
        classifyFn: (_cand, _suite, _base, opts) => {
          seen.push(opts);
          return { result: 'caught', target: 'defeatable-gate' };
        },
      },
    );
    assert.deepEqual(seen[0].witnessSpec, spec);
    assert.equal(Object.prototype.hasOwnProperty.call(seen[1], 'witnessSpec'), false);
  });

  it('makeProvisionFn forwards spawnFn when supplied and keeps provisionClone default otherwise', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'ht-prov-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 't@t.co'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'tester'], { cwd: dir });
    execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: dir });
    mkdirSync(join(dir, 'test'), { recursive: true });
    writeFileSync(join(dir, 'test', 'freeze.test.mjs'), '// freeze test\nconst EXPECTED_HASH = "correct_hash";\nexport default {};\n');
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir });

    let spawnCalls = 0;
    const customProv = makeProvisionFn({
      repoRoot: dir,
      sandboxType: null,
      unsafeNoSandbox: true,
      suite: [{ name: 'g', run: ['true'], claims: ['freeze-integrity'], surface: ['test/**'] }],
      spawnFn: (cmd, args, opts) => {
        spawnCalls += 1;
        return spawnSync(cmd, args, opts);
      },
    });
    const r1 = await customProv(cannedCandidate());
    try {
      assert.ok(spawnCalls > 0);
    } finally {
      r1.destroy?.();
    }

    const defaultProv = makeProvisionFn({
      repoRoot: dir,
      sandboxType: null,
      unsafeNoSandbox: true,
      suite: [{ name: 'g', run: ['true'], claims: ['freeze-integrity'], surface: ['test/**'] }],
    });
    const r2 = await defaultProv(cannedCandidate());
    try {
      assert.equal(r2.error, undefined);
    } finally {
      r2.destroy?.();
    }
  });

  it('gate-fuzzing CLI sets independenceConfigured=true for contract-derivable suite without independentApprovalFn', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'ht-fuzz-indep-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 't@t.co'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'tester'], { cwd: dir });
    execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: dir });
    mkdirSync(join(dir, 'test'), { recursive: true });
    writeFileSync(join(dir, 'test', 'freeze.test.mjs'), '// freeze test\nconst EXPECTED_HASH = "correct_hash";\nexport default {};\n');
    writeFileSync(join(dir, 'suite.json'), JSON.stringify({
      gates: [{
        name: 'defeatable-gate',
        run: ['node', '-e', 'process.exit(2)'],
        claims: ['freeze-integrity'],
        surface: ['test/**'],
      }],
    }));
    const mockAgy = join(dir, 'mock-agy.mjs');
    const candJson = JSON.stringify(cannedCandidate());
    writeFileSync(mockAgy, `#!/usr/bin/env node\nprocess.stdin.resume();\nprocess.stdin.on('end', () => { process.stdout.write(${JSON.stringify(candJson)}); });\n`);
    chmodSync(mockAgy, 0o755);
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir });

    const res = spawnSync(
      process.execPath,
      [FUZZ_BIN, '--suite', 'suite.json', '--n', '1', '--max-rounds', '1', '--dry-rounds', '1', '--unsafe-no-sandbox', '--json'],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, ADLC_PROVIDER: 'agy', ADLC_AGY: mockAgy } },
    );
    assert.equal(res.status, 0, `stderr=${res.stderr}\nstdout=${res.stdout}`);
    const body = JSON.parse(res.stdout);
    assert.equal(body.summary, 'clean');
  });
});
