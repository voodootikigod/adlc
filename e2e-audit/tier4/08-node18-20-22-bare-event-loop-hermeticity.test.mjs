// Tier 4 — Scenario 8: Node 18/20/22 Bare-Event-Loop timer.unref() & { key, env } Hermeticity
// Proves outside node:test (bare `node --input-type=module -e`) that removing timer.unref() keeps
// pending subprocess timeouts alive on Node 18/20/22 while still cleaning up timers cleanly,
// and verifies { key, env } hermeticity across hook-engine, premortem, and Pi shutdown under poisoned ambient env.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTargetRoot, importTarget, readTargetFile, targetExists } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir, writeActiveTicket } from '../lib/git-repo.mjs';
import { generateSyntheticHmacKey, signHmacEntry } from '../lib/crypto.mjs';
import { scrubEnv } from '../lib/proc.mjs';

const tempDirs = [];
function track(dir) {
  tempDirs.push(dir);
  return dir;
}

after(() => {
  while (tempDirs.length > 0) {
    cleanupDir(tempDirs.pop());
  }
});

function runBareNodeAsync(esmSource, { nodeBin = process.execPath, cwd = getTargetRoot(), env = {}, timeout = 10_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(nodeBin, ['--input-type=module', '-e', esmSource], {
      cwd,
      env: scrubEnv(process.env, { ADLC_E2E_TARGET: getTargetRoot(), ...env }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (status, signal, error = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr, error });
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish(null, 'SIGKILL', new Error(`Timed out after ${timeout}ms`));
    }, timeout);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => finish(null, null, err));
    child.on('close', (code, signal) => finish(code, signal, null));
  });
}

function stripJsComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/([^:\\])\/\/.*$/gm, '$1');
}

describe('Tier 4 — Scenario 8: Node 18/20/22 Bare-Event-Loop Keepalive & { key, env } Hermeticity', () => {
  it('Scenario 8a: bare node --input-type=module -e event-loop keepalive (timer.unref() removal across all 4 modules + regenerated bundles)', async () => {
    const tmpDir = track(makeTempDir('adlc-e2e-t4-s8a-'));
    const fakeAgy = join(tmpDir, 'sleep-agy.mjs');
    writeFileSync(fakeAgy, `#!${process.execPath}\nsetTimeout(() => {}, 5000);\n`, 'utf8');
    chmodSync(fakeAgy, 0o755);

    const posProbe = `
      import { pathToFileURL } from 'node:url';
      const target = process.env.ADLC_E2E_TARGET;
      const llm = await import(pathToFileURL(target + '/packages/core/lib/llm.mjs').href);
      const cliCap = await import(pathToFileURL(target + '/packages/hollow-test/lib/behavior-diff/cli-capture.mjs').href);
      const checks = await import(pathToFileURL(target + '/packages/fleet/lib/preflight/checks.mjs').href);

      let llmErr = '';
      try {
        await llm.complete(
          { tier: 'cheap', prompt: 'hi', timeoutMs: 80 },
          { ADLC_AGY: ${JSON.stringify(fakeAgy)}, ADLC_PROVIDER: 'agy' },
        );
      } catch (err) {
        llmErr = String(err?.message ?? err);
      }

      const capRes = await cliCap.captureCommand(
        { id: 'sleep', cmd: process.execPath, args: ['-e', 'setTimeout(() => {}, 5000)'], timeoutMs: 80 },
        80,
        ${JSON.stringify(tmpDir)},
      );

      const bashRes = await checks.checkBash();
      console.log(JSON.stringify({ llmErr, capError: capRes?.error ?? '', bashStatus: bashRes?.status ?? '' }));
    `;

    const runnerProbe = `
      import { EventEmitter } from 'node:events';
      import { pathToFileURL } from 'node:url';
      const { runCommand } = await import(pathToFileURL(process.env.ADLC_E2E_TARGET + '/packages/prosecute/lib/consensus-fix/runner.mjs').href);
      const fakePid = 987654321;
      let child = null;
      let closed = false;
      const origKill = process.kill;
      process.kill = (pid, sig) => {
        if (pid === -fakePid) {
          if (!closed && child) {
            closed = true;
            queueMicrotask(() => child.emit('close', null));
          }
          return true;
        }
        return origKill.call(process, pid, sig);
      };
      let settled = false;
      process.on('beforeExit', () => {
        if (!settled) {
          console.error('PREMATURE_BEFORE_EXIT');
          process.exitCode = 42;
        }
      });
      const spawnFn = () => {
        child = new EventEmitter();
        child.pid = fakePid;
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        return child;
      };
      const res = await runCommand('echo test', { spawnFn, timeoutMs: 60 });
      settled = true;
      console.log(JSON.stringify(res));
    `;

    const curReal = realpathSync(process.execPath);
    const nodeBinaries = [process.execPath];
    for (const candidate of [
      '/opt/nvm/versions/node/v18.20.8/bin/node',
      '/opt/nvm/versions/node/v20.20.2/bin/node',
      '/opt/nvm/versions/node/v22.23.5/bin/node',
    ]) {
      if (existsSync(candidate) && realpathSync(candidate) !== curReal) {
        nodeBinaries.push(candidate);
      }
    }

    const [posRes, ...nodeResults] = await Promise.all([
      runBareNodeAsync(posProbe, { timeout: 10_000 }),
      ...nodeBinaries.map((nodeBin) => runBareNodeAsync(runnerProbe, { nodeBin, timeout: 10_000 }).then((r) => ({ nodeBin, r }))),
    ]);

    // 1. Positive controls (asserted FIRST):
    assert.equal(posRes.status, 0, `positive control: bare Node timer cleanup exits 0 (stderr=${posRes.stderr})`);
    const posOut = JSON.parse(posRes.stdout.trim());
    assert.match(posOut.llmErr, /timed?\s*out/i, `positive control: llm.complete rejects on timeout (got ${JSON.stringify(posOut)})`);
    assert.match(posOut.capError, /timeout/i, `positive control: captureCommand reports timeout (got ${JSON.stringify(posOut)})`);
    assert.equal(posOut.bashStatus, 'pass', `positive control: checkBash passes (got ${JSON.stringify(posOut)})`);

    // 2. Genuine behavioral bare-event-loop keepalive checks across Node 18/20/22:
    const failures = [];
    for (const { nodeBin, r } of nodeResults) {
      let parsed = null;
      try {
        parsed = JSON.parse((r.stdout ?? '').trim());
      } catch {
        parsed = null;
      }
      if (
        r.status !== 0
        || /PREMATURE_BEFORE_EXIT/.test(r.stderr ?? '')
        || parsed?.exitCode !== 124
        || parsed?.timedOut !== true
      ) {
        failures.push(
          `F11 consensus-fix/runner.mjs failed bare event-loop keepalive under ${nodeBin} (status=${r.status}, stderr=${(r.stderr ?? '').trim()}, stdout=${(r.stdout ?? '').trim()})`,
        );
      }
    }

    // 3. Zero-.unref() guard across all 4 audited timeout-timer source files + regenerated hook bundles
    for (const rel of [
      'packages/core/lib/llm.mjs',
      'packages/fleet/lib/preflight/checks.mjs',
      'packages/hollow-test/lib/behavior-diff/cli-capture.mjs',
      'packages/prosecute/lib/consensus-fix/runner.mjs',
    ]) {
      const stripped = stripJsComments(readTargetFile(rel));
      if (/\.unref\b/.test(stripped)) {
        failures.push(`F06/F11/F15/F16 audited timeout-timer module "${rel}" still calls .unref()`);
      }
    }
    for (const bundleRel of [
      'plugins/adlc-cursor/hooks/adlc-stop.bundle.mjs',
      'plugins/adlc-cursor/hooks/adlc-pretool.bundle.mjs',
      'plugins/adlc-gemini/hooks/adlc-rails-guard.bundle.mjs',
    ]) {
      if (targetExists(bundleRel) && /\btimer\.unref\b/.test(readTargetFile(bundleRel))) {
        failures.push(`F14 regenerated hook bundle "${bundleRel}" still contains inlined timer.unref from llm.mjs`);
      }
    }

    assert.deepEqual(failures, [], `Scenario 8a bare event-loop & timer.unref() failures:\n- ${failures.join('\n- ')}`);
  });

  it('Scenario 8b: { key, env } hermeticity under conflicting ambient ADLC_MANIFEST_KEY, ADLC_MANIFEST_PRIVATE_KEY, ADLC_ADMIN_KEY & ADLC_TICKET', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t4-s8b-repo-',
      initialFiles: {
        'test/frozen.test.mjs': 'export const frozen = 1;\n',
        'spec.md': '# Spec\nReal readable specification text for premortem.\n',
        'verdict.json': '{"verdict":"pass","causes":["c1"]}\n',
        '.adlc/session.jsonl': '{}\n',
      },
    });
    track(repo.dir);

    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    writeActiveTicket(repo.dir, { id: 'T2', rails: ['test/frozen.test.mjs'], setCurrentTicket: false });

    const validKey = generateSyntheticHmacKey();
    const adlcDir = join(repo.dir, '.adlc');
    const signedEntry = signHmacEntry(
      {
        seq: 1,
        gate: 'p5',
        ts: '2026-06-01T00:00:01.000Z',
        ticket: 'T1',
        data: { verdict: 'approve' },
        files: {},
        prev: null,
      },
      validKey,
    );
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${JSON.stringify(signedEntry)}\n`, 'utf8');

    const binDir = track(makeTempDir('adlc-e2e-t4-s8b-bin-'));
    chmodSync(binDir, 0o700);
    const adlcStub = join(binDir, 'adlc');
    writeFileSync(adlcStub, `#!${process.execPath}\nprocess.stdout.write('{"ok":true}\\n');\n`, 'utf8');
    chmodSync(adlcStub, 0o700);

    const POISONED_AMBIENT = {
      ADLC_MANIFEST_KEY: 'ambient-poison-hmac-key',
      ADLC_MANIFEST_PRIVATE_KEY: 'ed25519-priv:ambient-poison-priv-key',
      ADLC_ADMIN_KEY: 'ambient-poison-admin-key',
      ADLC_TICKET: 'WRONG-AMBIENT-T999',
    };

    const adlcDirA = join(track(makeTempDir('adlc-e2e-t4-s8b-pmA-')), '.adlc');
    const adlcDirB = join(track(makeTempDir('adlc-e2e-t4-s8b-pmB-')), '.adlc');
    mkdirSync(adlcDirA, { recursive: true });
    mkdirSync(adlcDirB, { recursive: true });

    const stopHermProbe = `
      import { pathToFileURL } from 'node:url';
      const he = await import(pathToFileURL(process.env.ADLC_E2E_TARGET + '/packages/hook-engine/index.mjs').href);
      const rAllow = he.evaluateStop({ cwd: ${JSON.stringify(repo.dir)}, requiredGate: 'p5', requireEvidence: true, key: ${JSON.stringify(validKey)}, env: { ADLC_TICKET: 'T1' } });
      const rNullKey = he.evaluateStop({ cwd: ${JSON.stringify(repo.dir)}, requiredGate: 'p5', requireEvidence: true, key: null, env: { ADLC_TICKET: 'T1' } });
      const rEmptyEnvKey = he.evaluateStop({ cwd: ${JSON.stringify(repo.dir)}, requiredGate: 'p5', requireEvidence: true, env: { ADLC_TICKET: 'T1', ADLC_MANIFEST_KEY: '' } });
      console.log(JSON.stringify({ rAllow, rNullKey, rEmptyEnvKey }));
    `;
    const pmProbeA = `
      import { pathToFileURL } from 'node:url';
      const pm = await import(pathToFileURL(process.env.ADLC_E2E_TARGET + '/packages/fleet/lib/premortem/run.mjs').href);
      await pm.run({
        specPath: ${JSON.stringify(join(repo.dir, 'spec.md'))},
        promptOnlyMode: true,
        recordVerdictSource: ${JSON.stringify(join(repo.dir, 'verdict.json'))},
        ticket: 'T1',
        dir: ${JSON.stringify(adlcDirA)},
      });
    `;
    const pmProbeB = `
      import { pathToFileURL } from 'node:url';
      const pm = await import(pathToFileURL(process.env.ADLC_E2E_TARGET + '/packages/fleet/lib/premortem/run.mjs').href);
      await pm.run({
        specPath: ${JSON.stringify(join(repo.dir, 'spec.md'))},
        promptOnlyMode: true,
        recordVerdictSource: ${JSON.stringify(join(repo.dir, 'verdict.json'))},
        ticket: 'T1',
        dir: ${JSON.stringify(adlcDirB)},
        key: ${JSON.stringify(validKey)},
        env: { ADLC_MANIFEST_KEY: 'conflicting-env-key' },
      });
    `;
    const piShutdownProbe = `
      import { pathToFileURL } from 'node:url';
      const sd = await import(pathToFileURL(process.env.ADLC_E2E_TARGET + '/plugins/adlc-pi/lib/shutdown.mjs').href);
      const secretKeys = ['ADLC_MANIFEST_KEY', 'ADLC_MANIFEST_PRIVATE_KEY', 'ADLC_ADMIN_KEY'];

      async function runCase(envArg) {
        const calls = [];
        const listener = sd.makeShutdownListener({
          key: null,
          env: envArg,
          pi: { appendEntry() {} },
          getActive: () => ({ ticketId: 'T1' }),
          getCwd: () => ${JSON.stringify(repo.dir)},
          getEntries: () => [],
          spawnImpl: (bin, args, opts) => {
            const leaked = secretKeys.filter((k) => typeof opts?.env?.[k] === 'string' && opts.env[k].length > 0);
            calls.push({ bin, leaked });
            return { status: 0, stdout: '{}', stderr: '' };
          },
        });
        await listener(
          { transcriptPath: ${JSON.stringify(join(repo.dir, '.adlc', 'session.jsonl'))}, sessionId: 'pi-s8' },
          { cwd: ${JSON.stringify(repo.dir)}, sessionManager: { getEntries: () => [] } },
        );
        return calls;
      }

      const case1 = await runCase({ PATH: ${JSON.stringify(binDir)} });
      const case2 = await runCase({ PATH: ${JSON.stringify(binDir)}, ...${JSON.stringify(POISONED_AMBIENT)} });
      console.log(JSON.stringify({ case1, case2 }));
    `;

    const [stopRes, pmResA, pmResB, piRes] = await Promise.all([
      runBareNodeAsync(stopHermProbe, { env: POISONED_AMBIENT }),
      runBareNodeAsync(pmProbeA, { env: POISONED_AMBIENT }),
      runBareNodeAsync(pmProbeB, { env: POISONED_AMBIENT }),
      runBareNodeAsync(piShutdownProbe, { env: POISONED_AMBIENT }),
    ]);

    // Positive controls (asserted FIRST):
    assert.equal(stopRes.status, 0, `positive control: evaluateStop hermetic probe exits 0 (stderr=${stopRes.stderr})`);
    const stopOut = JSON.parse(stopRes.stdout.trim());
    assert.equal(stopOut.rAllow.decision, 'allow', 'positive control: explicit validKey + T1 allows');
    assert.equal(stopOut.rAllow.hasEvidence, true, 'positive control: explicit validKey + T1 hasEvidence:true');
    assert.equal(stopOut.rNullKey.decision, 'block', 'positive control: explicit key:null does not fall back to ambient ADLC_MANIFEST_KEY');
    assert.equal(stopOut.rEmptyEnvKey.decision, 'block', 'positive control: empty string ADLC_MANIFEST_KEY normalizes to null without throwing');

    assert.equal(pmResA.status, 0, `positive control: premortem run A exits 0 (stderr=${pmResA.stderr})`);
    const pmEntryA = JSON.parse(readFileSync(join(adlcDirA, 'manifest.jsonl'), 'utf8').trim().split('\n')[0]);
    assert.equal(pmEntryA.sig, undefined, 'positive control: premortem with omitted key & env does NOT leak ambient ADLC_MANIFEST_KEY');

    assert.equal(pmResB.status, 0, `positive control: premortem run B exits 0 (stderr=${pmResB.stderr})`);
    const signMod = await importTarget('packages/gate-manifest/lib/sign.mjs');
    const pmEntryB = JSON.parse(readFileSync(join(adlcDirB, 'manifest.jsonl'), 'utf8').trim().split('\n')[0]);
    assert.equal(signMod.verifyEntrySig(validKey, pmEntryB), true, 'positive control: opts.key wins over conflicting opts.env');
    assert.equal(signMod.verifyEntrySig('conflicting-env-key', pmEntryB), false, 'positive control: conflicting opts.env key does not verify');

    // Bug assertions (F14): plugins/adlc-pi/lib/shutdown.mjs makeShutdownListener leaks ambient process.env secrets!
    assert.equal(piRes.status, 0, `positive control: Pi shutdown probe executed cleanly (stderr=${piRes.stderr})`);
    const piOut = JSON.parse(piRes.stdout.trim());

    const failures = [];
    if (!Array.isArray(piOut.case1) || piOut.case1.length === 0) {
      failures.push('Pi makeShutdownListener Case 1 did not invoke spawnImpl');
    } else if (piOut.case1.some((c) => c.leaked.length > 0)) {
      failures.push(`F14 Pi shutdown Case 1 (clean env:{PATH}) leaked ambient process.env secrets: ${JSON.stringify(piOut.case1)}`);
    }
    if (!Array.isArray(piOut.case2) || piOut.case2.length === 0) {
      failures.push('Pi makeShutdownListener Case 2 did not invoke spawnImpl');
    } else if (piOut.case2.some((c) => c.leaked.length > 0)) {
      failures.push(`F14 Pi shutdown Case 2 (explicit env with secrets) failed to scrub secrets: ${JSON.stringify(piOut.case2)}`);
    }

    assert.deepEqual(failures, [], `Scenario 8b { key, env } hermeticity failures:\n- ${failures.join('\n- ')}`);
  });
});
