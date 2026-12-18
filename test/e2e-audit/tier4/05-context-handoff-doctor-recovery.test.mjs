// Tier 4 — Scenario 5: Context-Handoff Session Lock Recovery, Doctor Clear & Supervise Secret Scrubbing
// Exercises session lock TOCTOU reclaim race, clearing the last orphan without bricking loadDenyRecords,
// clean-repo doctorClear, handoff doctor --json CLI, and real nodeSpawner subprocess secret scrubbing.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { importTarget } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir } from '../lib/git-repo.mjs';
import { generateSyntheticHmacKey } from '../lib/crypto.mjs';
import { runTargetBin } from '../lib/proc.mjs';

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

describe('Tier 4 — Scenario 5: Context-Handoff Doctor Recovery & Supervise Secret Scrubbing', () => {
  it('Scenario 5a: Session lock TOCTOU reclaim race, last-orphan doctorClear, clean-repo doctorClear & handoff doctor --json', async () => {
    const lockMod = await importTarget('packages/context-handoff/lib/lock.mjs');
    const pathsMod = await importTarget('packages/context-handoff/lib/paths.mjs');
    const doctorMod = await importTarget('packages/context-handoff/lib/doctor.mjs');
    const denyMod = await importTarget('packages/context-handoff/lib/deny-marker.mjs');

    const hmacKey = generateSyntheticHmacKey();

    // Scratch repo with 1 active session + 48h-old unbound orphan deny
    const repo = createScratchRepo({ prefix: 'adlc-e2e-t4-s5-doc-' });
    track(repo.dir);
    const adlcDir = join(repo.dir, '.adlc');
    const deniesDir = join(adlcDir, 'handoffs', 'denies');
    mkdirSync(deniesDir, { recursive: true });

    const oldTs = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
    writeFileSync(
      join(deniesDir, 'orphan-1.json'),
      `${JSON.stringify({
        schema: 1,
        session_id: 'orphan-1',
        status: 'open',
        since: oldTs,
        ticket_id: null,
        content_hash: null,
        host: hostname(),
        pid: 99999,
      }, null, 2)}\n`,
      'utf8',
    );
    writeFileSync(
      join(adlcDir, '.deny-store'),
      `${JSON.stringify({ schema: 1, sessions: ['orphan-1'] })}\n`,
      'utf8',
    );

    const cleanRepo = createScratchRepo({ prefix: 'adlc-e2e-t4-s5-clean-' });
    track(cleanRepo.dir);
    mkdirSync(join(cleanRepo.dir, '.adlc'), { recursive: true });

    // Positive controls (run FIRST — all pass GREEN on origin/main):
    const acq1 = lockMod.acquireSessionLock(repo.dir, 'sess-active', { pid: process.pid });
    assert.equal(acq1.ok, true, `positive control: acquireSessionLock succeeds (got ${JSON.stringify(acq1)})`);
    const acq2 = lockMod.acquireSessionLock(repo.dir, 'sess-active', { pid: process.pid + 1 });
    assert.equal(acq2.ok, false, 'positive control: live session lock refuses second acquirer');
    assert.equal(acq2.exitCode, 2, 'positive control: live contention returns exitCode 2');
    assert.equal(lockMod.releaseSessionLock(repo.dir, 'sess-active', acq1.lock.nonce), true, 'positive control: releaseSessionLock cleans up');

    // Uncontested dead-PID reclaim succeeds
    const deadLp = pathsMod.lockPath(repo.dir, 'sess-dead');
    mkdirSync(join(adlcDir, 'handoffs', 'locks'), { recursive: true });
    writeFileSync(
      deadLp,
      `${JSON.stringify({ schema: 1, session_id: 'sess-dead', pid: 99998, started_at: oldTs, host: hostname(), nonce: 'dead-nonce-1' })}\n`,
      'utf8',
    );
    const reclaimOk = lockMod.acquireSessionLock(repo.dir, 'sess-dead', { pid: process.pid }, { alive: () => false });
    assert.equal(reclaimOk.ok, true, 'positive control: uncontested dead-PID lock reclaim succeeds');
    lockMod.releaseSessionLock(repo.dir, 'sess-dead', reclaimOk.lock.nonce);

    const repBefore = doctorMod.doctorReport(repo.dir);
    assert.equal(repBefore.ok, true, `positive control: doctorReport ok (got ${JSON.stringify(repBefore)})`);
    assert.equal(repBefore.orphans.length, 1, 'positive control: doctorReport finds 1 orphan');

    const loadedBefore = denyMod.loadDenyRecords(repo.dir);
    assert.equal(loadedBefore.ok, true, 'positive control: loadDenyRecords ok before clear');
    assert.equal(Boolean(loadedBefore.denyStoreUnavailable), false, 'positive control: denyStoreUnavailable is false before clear');

    const cliBefore = runTargetBin(
      'packages/context-handoff/bin/handoff.mjs',
      ['doctor', '--dir', adlcDir],
      { cwd: repo.dir },
    );
    assert.equal(cliBefore.status, 2, `positive control: handoff doctor exits 2 when orphan exists (stdout=${cliBefore.stdout})`);

    // Bug checks (all 4 evaluated non-maskingly):
    const failures = [];

    // 1. F17: session lock TOCTOU reclaim race
    const raceLp = pathsMod.lockPath(repo.dir, 'sess-race');
    writeFileSync(
      raceLp,
      `${JSON.stringify({ schema: 1, session_id: 'sess-race', pid: 99999, started_at: oldTs, host: hostname(), nonce: 'stale-nonce-0' })}\n`,
      'utf8',
    );
    const loser = lockMod.acquireSessionLock(
      repo.dir,
      'sess-race',
      { pid: process.pid, nonce: 'loser-nonce' },
      {
        alive: (pid) => {
          if (pid === 99999) {
            const tmpWinner = `${raceLp}.winner.tmp`;
            writeFileSync(
              tmpWinner,
              `${JSON.stringify({ schema: 1, session_id: 'sess-race', pid: 424242, started_at: new Date().toISOString(), host: hostname(), nonce: 'winner-live-nonce' })}\n`,
              'utf8',
            );
            renameSync(tmpWinner, raceLp);
            return false;
          }
          return true;
        },
      },
    );
    const diskLock = existsSync(raceLp) ? JSON.parse(readFileSync(raceLp, 'utf8')) : null;
    if (loser.ok !== false || diskLock?.nonce !== 'winner-live-nonce') {
      failures.push(
        `F17 acquireSessionLock TOCTOU race overwrote concurrent winner (loser=${JSON.stringify(loser)}, diskLock=${JSON.stringify(diskLock)})`,
      );
    }

    // 2. F17: doctorClear clearing LAST orphan must NOT brick loadDenyRecords
    const clearLast = doctorMod.doctorClear(repo.dir, { key: hmacKey, dir: adlcDir });
    const loadedAfterLast = denyMod.loadDenyRecords(repo.dir);
    const manifestPath = join(adlcDir, 'manifest.jsonl');
    const manifestEntries = existsSync(manifestPath)
      ? readFileSync(manifestPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : [];
    const hasAudit = manifestEntries.some((e) => e.gate === 'handoff-doctor-clear' && typeof e.sig === 'string');
    if (clearLast.ok !== true || !clearLast.cleared?.includes('orphan-1') || loadedAfterLast.ok !== true || Boolean(loadedAfterLast.denyStoreUnavailable) !== false || !hasAudit) {
      failures.push(
        `F17 doctorClear(last orphan) bricked deny store or missed audit (clear=${JSON.stringify(clearLast)}, loaded=${JSON.stringify(loadedAfterLast)}, hasAudit=${hasAudit})`,
      );
    }

    // 3. F17: handoff doctor --dir <cleanRepo>/.adlc --json emits valid JSON on stdout
    const cleanJsonRes = runTargetBin(
      'packages/context-handoff/bin/handoff.mjs',
      ['doctor', '--dir', join(cleanRepo.dir, '.adlc'), '--json'],
      { cwd: cleanRepo.dir },
    );
    let parsedDoc = null;
    try {
      parsedDoc = JSON.parse(cleanJsonRes.stdout);
    } catch {
      parsedDoc = null;
    }
    if (cleanJsonRes.status !== 0 || !parsedDoc || typeof parsedDoc !== 'object') {
      failures.push(
        `F17 handoff doctor --json failed to emit valid JSON (status=${cleanJsonRes.status}, stdout=${JSON.stringify(cleanJsonRes.stdout)})`,
      );
    }

    // 4. F17: clean-repo doctorClear must NOT create empty .deny-store bricking loadDenyRecords
    const clearClean = doctorMod.doctorClear(cleanRepo.dir, { key: hmacKey, dir: join(cleanRepo.dir, '.adlc') });
    const sentinelExists = existsSync(join(cleanRepo.dir, '.adlc', '.deny-store'));
    const loadedClean = denyMod.loadDenyRecords(cleanRepo.dir);
    if (clearClean.ok !== true || sentinelExists || loadedClean.ok !== true || Boolean(loadedClean.denyStoreUnavailable) !== false) {
      failures.push(
        `F17 clean-repo doctorClear wrote empty .deny-store or bricked loadDenyRecords (sentinelExists=${sentinelExists}, loaded=${JSON.stringify(loadedClean)})`,
      );
    }

    assert.deepEqual(failures, [], `Scenario 5a handoff doctor/lock failures:\n- ${failures.join('\n- ')}`);
  });

  it('Scenario 5b: secret-scrub & supervise nodeSpawner strip ADLC_MANIFEST_PRIVATE_KEY across real subprocess chain', async () => {
    const scrubMod = await importTarget('packages/context-handoff/lib/secret-scrub.mjs');
    const supMod = await importTarget('packages/context-handoff/lib/supervise.mjs');
    const rtMod = await importTarget('packages/context-handoff/lib/supervise-runtime.mjs');

    const workDir = track(makeTempDir('adlc-e2e-t4-s5-sub-'));
    const outJson = join(workDir, 'child-env.json');
    const probeBin = join(workDir, 'probe-child.mjs');

    const trackedSecretKeys = ['ADLC_MANIFEST_KEY', 'ADLC_MANIFEST_PRIVATE_KEY', 'ADLC_ADMIN_KEY'];
    const probeCode = [
      `#!${process.execPath}`,
      `import { writeFileSync } from 'node:fs';`,
      `const secretKeys = ${JSON.stringify(trackedSecretKeys)};`,
      `const leaked = secretKeys.filter((k) => typeof process.env[k] === 'string' && process.env[k].length > 0);`,
      `writeFileSync(${JSON.stringify(outJson)}, JSON.stringify({`,
      `  leaked,`,
      `  supervised: process.env.ADLC_HANDOFF_SUPERVISED ?? null,`,
      `  safe: process.env.SAFE_NON_SECRET ?? null,`,
      `  claudeCode: process.env.CLAUDECODE ?? null,`,
      `  argv: process.argv.slice(2),`,
      `}), 'utf8');`,
      '',
    ].join('\n');
    writeFileSync(probeBin, probeCode, 'utf8');
    chmodSync(probeBin, 0o755);

    const parentEnv = {
      ...process.env,
      ADLC_MANIFEST_KEY: 'synthetic-handoff-hmac',
      ADLC_MANIFEST_PRIVATE_KEY: 'ed25519-priv:synthetic-handoff-priv',
      ADLC_ADMIN_KEY: 'synthetic-handoff-admin',
      CLAUDECODE: '1',
      SAFE_NON_SECRET: 'preserved-value',
    };

    // Positive control 1: scrubHookSecrets already strips ADLC_MANIFEST_KEY & ADLC_ADMIN_KEY while preserving safe env
    const copy1 = { ...parentEnv };
    scrubMod.scrubHookSecrets(copy1);
    assert.equal(copy1.ADLC_MANIFEST_KEY, undefined, 'positive control: scrubHookSecrets deletes ADLC_MANIFEST_KEY');
    assert.equal(copy1.ADLC_ADMIN_KEY, undefined, 'positive control: scrubHookSecrets deletes ADLC_ADMIN_KEY');
    assert.equal(copy1.SAFE_NON_SECRET, 'preserved-value', 'positive control: scrubHookSecrets preserves SAFE_NON_SECRET');

    // Spawn real child via nodeSpawner
    const spawner = rtMod.nodeSpawner({
      command: probeBin,
      args: ['--probe'],
      cwd: workDir,
      env: parentEnv,
    });
    const handle = spawner({ sessionId: 'sess-sub-1', prompt: '' });
    const exitInfo = await handle.exited;

    // Positive control 2: real child ran cleanly with expected supervision env & argv
    assert.equal(exitInfo.code, 0, `positive control: real supervised child exited 0 (got ${JSON.stringify(exitInfo)})`);
    assert.equal(exitInfo.signal, null, 'positive control: real supervised child had null signal');
    const observed = JSON.parse(readFileSync(outJson, 'utf8'));
    assert.equal(observed.supervised, '1', 'positive control: child sees ADLC_HANDOFF_SUPERVISED=1');
    assert.equal(observed.safe, 'preserved-value', 'positive control: child preserves SAFE_NON_SECRET');
    assert.equal(observed.claudeCode, null, 'positive control: child strips CLAUDECODE');
    assert.deepEqual(observed.argv.slice(0, 3), ['--session-id', 'sess-sub-1', '--probe'], 'positive control: childArgv matches');
    assert.equal(observed.leaked.includes('ADLC_MANIFEST_KEY'), false, 'positive control: child does not leak ADLC_MANIFEST_KEY');
    assert.equal(observed.leaked.includes('ADLC_ADMIN_KEY'), false, 'positive control: child does not leak ADLC_ADMIN_KEY');

    // Bug checks (all 3 evaluated non-maskingly):
    const failures = [];
    if (!scrubMod.HOOK_SECRET_ENV_VARS.includes('ADLC_MANIFEST_PRIVATE_KEY') || copy1.ADLC_MANIFEST_PRIVATE_KEY !== undefined) {
      failures.push('F17 secret-scrub.mjs failed to include/strip ADLC_MANIFEST_PRIVATE_KEY');
    }
    const supEnv = supMod.superviseChildEnv(parentEnv);
    if (!supMod.CHILD_SECRET_ENV_VARS.includes('ADLC_MANIFEST_PRIVATE_KEY') || supEnv.ADLC_MANIFEST_PRIVATE_KEY !== undefined) {
      failures.push('F17 supervise.mjs CHILD_SECRET_ENV_VARS/superviseChildEnv failed to strip ADLC_MANIFEST_PRIVATE_KEY');
    }
    if (observed.leaked.length !== 0) {
      failures.push(`F17 real nodeSpawner child process leaked secret key(s): ${JSON.stringify(observed.leaked)}`);
    }

    assert.deepEqual(failures, [], `Scenario 5b secret-scrubbing failures:\n- ${failures.join('\n- ')}`);
  });
});
