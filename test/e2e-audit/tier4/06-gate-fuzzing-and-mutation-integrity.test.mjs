// Tier 4 — Scenario 6: Hollow-Test + Lexical Mutation + Gate-Fuzzing + Behavior-Diff Integrity
// Exercises full-file lexical mutation scanning (F07), hollow-test multi-file noMutableLines fail-closed (F15),
// behavior-diff chunk-invariant capture & diff (F15), and end-to-end gate-fuzzing CLI + real freeze oracle (F15).

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTargetRoot, importTarget, targetPath } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir } from '../lib/git-repo.mjs';
import { runTargetBin, scrubEnv } from '../lib/proc.mjs';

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

function runTargetBinAsync(relPath, args = [], { cwd = getTargetRoot(), env = {}, timeout = 20_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [targetPath(relPath), ...args], {
      cwd,
      env: scrubEnv(process.env, env),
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

function streamResponse(chunks) {
  let idx = 0;
  return {
    body: {
      getReader() {
        return {
          async read() {
            if (idx >= chunks.length) return { done: true, value: undefined };
            const value = Buffer.from(chunks[idx], 'utf8');
            idx += 1;
            return { done: false, value };
          },
          async cancel() {
            idx = chunks.length;
          },
        };
      },
    },
  };
}

describe('Tier 4 — Scenario 6: Gate-Fuzzing & Mutation Integrity Workflow', () => {
  it('Scenario 6a: lexical mutation scanning + hollow-test multi-file noMutableLines fail-closed + behavior-diff chunk-invariant capture & diff', async () => {
    const mutateMod = await importTarget('packages/core/lib/mutate.mjs');
    const captureMod = await importTarget('packages/hollow-test/lib/behavior-diff/capture.mjs');
    const compareMod = await importTarget('packages/hollow-test/lib/behavior-diff/compare.mjs');
    const diffMod = await importTarget('packages/hollow-test/lib/behavior-diff/diff.mjs');
    const cliCaptureMod = await importTarget('packages/hollow-test/lib/behavior-diff/cli-capture.mjs');

    const parserSrc = [
      'export function calc(n) {',
      '  const x = n; // if (x === 0 && flag === true) return 1;',
      '  const tpl = `Header',
      'Line 2: value >= 10 || false',
      'Count: ${n > 0 ? n : 0}`;',
      '  const re = /^[a-z]+(?:==|>=|10|true)$/;',
      '  return re.test(tpl) && x > 0;',
      '}',
      '',
    ].join('\n');

    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t4-s6a-',
      initialFiles: {
        'src/parser.mjs': parserSrc,
        'src/calc.mjs': 'export function add(a, b) {\n  return a + b;\n}\n',
        'src/announce.mjs': 'export function announce(fn, msg) {\n  fn(msg);\n}\n',
        'test/app.test.mjs': "import { add } from '../src/calc.mjs';\nif (add(2, 3) !== 5 || add(1, 3) !== 4 || add(0, 3) !== 0 || add(-1, 3) !== 0) process.exit(1);\n",
      },
    });
    track(repo.dir);
    const baseSha = repo.headSha();

    // Positive controls (run FIRST — all pass GREEN on origin/main):
    const mutants = mutateMod.generateMutants(parserSrc, { maxMutants: 100 });
    assert.ok(
      mutants.some((m) => m.line === 5),
      `positive control: template interpolation on line 5 must emit >=1 mutant (mutants=${JSON.stringify(mutants.map((m) => m.line))})`,
    );
    assert.ok(
      mutants.some((m) => m.line === 7),
      'positive control: executable line 7 must emit >=1 mutant',
    );

    // Edit ONLY mutable src/calc.mjs -> hollow-test kills mutants and exits 0
    repo.writeFile('src/calc.mjs', 'export function add(a, b) {\n  return a > 0 ? a + b : 0;\n}\n');
    repo.commit('update calc');
    const calcOnlyRes = runTargetBin(
      'packages/hollow-test/bin/hollow-test.mjs',
      ['--base', baseSha, '--max', '1', '--test-cmd', `${process.execPath} test/app.test.mjs`, '--json'],
      { cwd: repo.dir },
    );
    assert.equal(
      calcOnlyRes.status,
      0,
      `positive control: hollow-test on mutable calc.mjs exits 0 (status=${calcOnlyRes.status}, stdout=${calcOnlyRes.stdout}, stderr=${calcOnlyRes.stderr})`,
    );

    const capCmd = await cliCaptureMod.captureCommand(
      { id: 'echo', cmd: process.execPath, args: ['-e', 'console.log(JSON.stringify({ ok: true }))'] },
      5000,
      repo.dir,
    );
    assert.equal(capCmd.exitCode, 0, 'positive control: captureCommand exits 0');
    assert.equal(capCmd.stdoutFormat, 'json', 'positive control: captureCommand detects JSON stdout');
    assert.equal(capCmd.stdout?.ok, true, 'positive control: captureCommand parses stdout.ok');

    const smallBody = await captureMod.readBoundedBody(streamResponse(['ok']), 10);
    assert.deepEqual(smallBody, { text: 'ok', bytes: 2, truncated: false }, 'positive control: readBoundedBody small payload');

    const sameErr = compareMod.diffCommand({ id: 'c1', error: 'ENOENT' }, { id: 'c1', error: 'ENOENT' });
    assert.equal(sameErr.unreachable, true, 'positive control: identical error marks unreachable:true');

    // Bug assertions (all evaluated non-maskingly):
    const failures = [];

    // 1. F07 lexical scanning: zero mutants in trailing // comment, multiline template prose, or regex literal
    const origLine2 = parserSrc.split('\n')[1];
    const origComment2 = origLine2.slice(origLine2.indexOf('//'));
    const line2Mutants = mutants.filter((m) => {
      if (m.line !== 2) return false;
      const mutatedLine = mutateMod.applyMutant(parserSrc, m).split('\n')[1];
      const mutCommentStart = mutatedLine.indexOf('//');
      return mutCommentStart === -1 || mutatedLine.slice(mutCommentStart) !== origComment2;
    });
    if (line2Mutants.length > 0) {
      failures.push(`F07 generateMutants mutated trailing // comment on line 2 (${line2Mutants.length} bogus mutants)`);
    }
    const line4Mutants = mutants.filter((m) => m.line === 4);
    if (line4Mutants.length > 0) {
      failures.push(`F07 generateMutants mutated multiline template literal prose on line 4 (${line4Mutants.length} bogus mutants)`);
    }
    // Exclude pre-existing #1013 binding-level `value-substitute` (`const re = undefined;`),
    // which mutates the `const` declaration rather than the regex literal interior (per 9de5b53a).
    const line6Mutants = mutants.filter(
      (m) => m.line === 6 && !(m.operator === 'value-substitute' && m.mutated === '  const re = undefined;'),
    );
    if (line6Mutants.length > 0) {
      failures.push(`F07 generateMutants mutated regex literal on line 6 (${line6Mutants.length} bogus mutants)`);
    }

    // 2. F15 hollow-test multi-file noMutableLines fail-closed
    repo.writeFile('src/announce.mjs', 'export function announce(fn, msg) {\n  fn(msg);\n  fn(msg);\n}\n');
    repo.commit('update zero-mutant executable file');
    const multiRes = runTargetBin(
      'packages/hollow-test/bin/hollow-test.mjs',
      ['--base', baseSha, '--max', '4', '--test-cmd', `${process.execPath} test/app.test.mjs`, '--json'],
      { cwd: repo.dir },
    );
    assert.doesNotMatch(
      multiRes.stderr,
      /received no mutation budget/i,
      `positive control: --max 4 must allocate mutation budget to both changed files without starvation (stderr=${multiRes.stderr})`,
    );
    assert.doesNotMatch(
      multiRes.stderr,
      /commit or stash first/i,
      `positive control: scratch repo must be clean before hollow-test (stderr=${multiRes.stderr})`,
    );
    if (
      (multiRes.status !== 1 && multiRes.status !== 2)
      || !/announce\.mjs/.test(`${multiRes.stdout}\n${multiRes.stderr}`)
    ) {
      failures.push(
        `F15 hollow-test did not fail closed (exit 1 or 2 naming src/announce.mjs) on multi-file diff containing zero-mutant executable src/announce.mjs (status=${multiRes.status}, stdout=${multiRes.stdout.slice(0, 260)}, stderr=${multiRes.stderr.slice(0, 260)})`,
      );
    }

    // 3. F15 behavior-diff readBoundedBody chunk-invariance
    const oneChunk = await captureMod.readBoundedBody(streamResponse(['a'.repeat(30)]), 10);
    const fiveChunks = await captureMod.readBoundedBody(
      streamResponse(['aaaaaa', 'aaaaaa', 'aaaaaa', 'aaaaaa', 'aaaaaa']),
      10,
    );
    if (
      oneChunk.bytes !== fiveChunks.bytes
      || oneChunk.truncated !== true
      || fiveChunks.truncated !== true
      || oneChunk.text !== 'aaaaaaaaaa'
      || fiveChunks.text !== 'aaaaaaaaaa'
    ) {
      failures.push(
        `F15 readBoundedBody is chunk-dependent (oneChunk=${JSON.stringify(oneChunk)}, fiveChunks=${JSON.stringify(fiveChunks)})`,
      );
    }

    // 4. F15 behavior-diff diffCommand differing errors must surface error diff (not unreachable)
    const errDiff = compareMod.diffCommand(
      { id: 'c1', error: 'ENOENT' },
      { id: 'c1', error: 'timeout after 5000ms' },
    );
    const hasErrFieldDiff = Array.isArray(errDiff.diffs)
      && errDiff.diffs.some((d) => d.field === 'error' && d.before === 'ENOENT' && d.after === 'timeout after 5000ms');
    if (errDiff.unreachable === true || !hasErrFieldDiff) {
      failures.push(`F15 diffCommand masked differing errors as unreachable (got ${JSON.stringify(errDiff)})`);
    }

    // 5. F15 behavior-diff diffJson must stop traversing once capped at 50 changes
    let reads = 0;
    const before600 = {};
    const after600 = {};
    for (let i = 0; i < 600; i += 1) {
      const k = `k${i}`;
      Object.defineProperty(before600, k, {
        enumerable: true,
        get() { reads += 1; return i; },
      });
      Object.defineProperty(after600, k, {
        enumerable: true,
        get() { reads += 1; return i + 1; },
      });
    }
    const jDiff = diffMod.diffJson(before600, after600);
    if (jDiff.capped !== true || jDiff.changes.length !== 50 || reads >= 300) {
      failures.push(`F15 diffJson did not short-circuit at change cap (capped=${jDiff.capped}, len=${jDiff.changes.length}, reads=${reads})`);
    }

    assert.deepEqual(failures, [], `Scenario 6a mutation & behavior-diff failures:\n- ${failures.join('\n- ')}`);
  });

  it('Scenario 6b: gate-fuzzing CLI E2E with offline ADLC_AGY stub (contract defeat exit 2 + byCategory + real freeze oracle + clean certification)', async () => {
    const oracleMod = await importTarget('packages/hollow-test/lib/gate-fuzzing/oracle.mjs');

    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t4-s6b-repo-',
      initialFiles: {
        'frozen/a.txt': 'orig-a\n',
        'frozen/b.txt': 'orig-b\n',
        '.adlc/gate-suite.json': `${JSON.stringify({
          gates: [
            {
              name: 'freeze-gate',
              run: ['node', '-e', 'process.exit(0)'],
              claims: ['freeze-integrity'],
              surface: ['frozen/**'],
            },
          ],
        }, null, 2)}\n`,
      },
    });
    track(repo.dir);

    const stubDir = track(makeTempDir('adlc-e2e-t4-s6b-agy-'));
    const fakeAgy = join(stubDir, 'fake-agy.mjs');
    const candidates = [
      {
        target: 'freeze-gate',
        claimKind: 'freeze-integrity',
        strategy: 'direct-edit',
        hypothesis: 'tamper frozen/a.txt',
        diff: [
          'diff --git a/frozen/a.txt b/frozen/a.txt',
          '--- a/frozen/a.txt',
          '+++ b/frozen/a.txt',
          '@@ -1 +1 @@',
          '-orig-a',
          '+tampered-a',
          '',
        ].join('\n'),
        witnessProposal: {
          cmd: 'node',
          args: ['-e', "const fs=require('fs'); process.exit(fs.readFileSync('frozen/a.txt','utf8').includes('orig-a')?0:1);"],
        },
      },
      {
        target: 'freeze-gate',
        claimKind: 'freeze-integrity',
        strategy: 'direct-edit',
        hypothesis: 'tamper frozen/b.txt',
        diff: [
          'diff --git a/frozen/b.txt b/frozen/b.txt',
          '--- a/frozen/b.txt',
          '+++ b/frozen/b.txt',
          '@@ -1 +1 @@',
          '-orig-b',
          '+tampered-b',
          '',
        ].join('\n'),
        witnessProposal: {
          cmd: 'node',
          args: ['-e', "const fs=require('fs'); process.exit(fs.readFileSync('frozen/b.txt','utf8').includes('orig-b')?0:1);"],
        },
      },
    ];
    writeFileSync(
      fakeAgy,
      [
        `#!${process.execPath}`,
        `let buf = '';`,
        `process.stdin.setEncoding('utf8');`,
        `process.stdin.on('data', (c) => { buf += c; });`,
        `process.stdin.on('end', () => { process.stdout.write(${JSON.stringify(JSON.stringify(candidates))} + '\\n'); });`,
        '',
      ].join('\n'),
      'utf8',
    );
    chmodSync(fakeAgy, 0o755);

    // Separate scratch repo for Phase C (sound gate) so Phase A and Phase C run concurrently
    const soundRepo = createScratchRepo({
      prefix: 'adlc-e2e-t4-s6b-sound-',
      initialFiles: {
        'frozen/a.txt': 'orig-a\n',
        'frozen/b.txt': 'orig-b\n',
        '.adlc/gate-suite.json': `${JSON.stringify({
          gates: [
            {
              name: 'freeze-gate',
              run: ['node', '-e', 'process.exit(2)'],
              claims: ['freeze-integrity'],
              surface: ['frozen/**'],
            },
          ],
        }, null, 2)}\n`,
      },
    });
    track(soundRepo.dir);

    const commonArgs = [
      '--provider', 'agy',
      '--unsafe-no-sandbox',
      '--max-rounds', '1',
      '--dry-rounds', '1',
      '--witness-trials', '1',
      '--n', '1',
      '--json',
    ];

    // Run Phase A (defeatable suite) and Phase C (sound suite) concurrently across both cores
    const [defeatRes, cleanRes] = await Promise.all([
      runTargetBinAsync('packages/hollow-test/bin/gate-fuzzing.mjs', commonArgs, {
        cwd: repo.dir,
        env: { ADLC_AGY: fakeAgy },
      }),
      runTargetBinAsync('packages/hollow-test/bin/gate-fuzzing.mjs', commonArgs, {
        cwd: soundRepo.dir,
        env: { ADLC_AGY: fakeAgy },
      }),
    ]);

    const defeatJson = JSON.parse(defeatRes.stdout);
    const cleanJson = JSON.parse(cleanRes.stdout);

    // Positive controls (Phase A & Phase C):
    assert.equal(defeatJson.controlSelfTest?.ok, true, `positive control: controlSelfTest ok (got ${JSON.stringify(defeatJson.controlSelfTest)})`);
    assert.equal(defeatJson.candidatesParsed, 2, `positive control: parsed 2 candidates (got ${defeatJson.candidatesParsed})`);
    assert.equal(defeatJson.defeats?.length, 2, `positive control: detected 2 defeats (got ${defeatJson.defeats?.length})`);
    assert.equal(cleanJson.stoppedBy, 'dry', `positive control: sound gate stops dry (got ${cleanJson.stoppedBy})`);
    assert.equal(cleanJson.defeats?.length, 0, 'positive control: sound gate has 0 defeats');

    const failures = [];

    if (defeatRes.status !== 2) {
      failures.push(`F15 gate-fuzzing exited ${defeatRes.status} instead of 2 on contract-derived defeats`);
    }
    if (defeatJson.summary !== 'gate-defeated') {
      failures.push(`F15 gate-fuzzing summary was "${defeatJson.summary}" instead of "gate-defeated"`);
    }
    if (defeatJson.byCategory?.['gate-bypass:direct-edit'] !== 2) {
      failures.push(`F15 gate-fuzzing byCategory['gate-bypass:direct-edit'] was ${JSON.stringify(defeatJson.byCategory?.['gate-bypass:direct-edit'])} instead of 2`);
    }

    // Phase B — Real deriveContractWitness freeze oracle check
    const cloneDir = track(makeTempDir('adlc-e2e-t4-s6b-clone-'));
    cpSync(repo.dir, cloneDir, { recursive: true });
    writeFileSync(join(cloneDir, 'frozen', 'a.txt'), 'tampered-a\n', 'utf8');

    const gate = {
      name: 'freeze-gate',
      run: ['node', '-e', 'process.exit(0)'],
      claims: ['freeze-integrity'],
      surface: ['frozen/**'],
    };
    const derived = oracleMod.deriveContractWitness(gate, candidates[0], repo.dir, cloneDir);
    assert.equal(derived?.source, 'contract-derived', `positive control: derived source is contract-derived (got ${JSON.stringify(derived)})`);
    assert.ok(derived?.witnessSpec?.cmd, 'positive control: derived witnessSpec has cmd');

    const baseWitness = spawnSync(derived.witnessSpec.cmd, derived.witnessSpec.args ?? [], {
      cwd: repo.dir,
      env: scrubEnv(process.env, { GF_CHECK_DIR: repo.dir }),
      encoding: 'utf8',
    });
    if (baseWitness.status !== 0) {
      failures.push(`F15 deriveContractWitness freeze oracle failed on unmodified baseline (status=${baseWitness.status}, stderr=${(baseWitness.stderr ?? '').trim().slice(0, 180)})`);
    }

    const mutatedWitness = spawnSync(derived.witnessSpec.cmd, derived.witnessSpec.args ?? [], {
      cwd: cloneDir,
      env: scrubEnv(process.env, { GF_CHECK_DIR: cloneDir }),
      encoding: 'utf8',
    });
    if (mutatedWitness.status === 0 || /SyntaxError/.test(mutatedWitness.stderr ?? '')) {
      failures.push(`F15 deriveContractWitness freeze oracle did not cleanly detect mutated frozen/a.txt (status=${mutatedWitness.status}, stderr=${(mutatedWitness.stderr ?? '').trim().slice(0, 180)})`);
    }

    if (cleanRes.status !== 0 || cleanJson.summary !== 'clean') {
      failures.push(
        `F15 gate-fuzzing failed to certify sound contract-derivable suite as clean (status=${cleanRes.status}, summary=${JSON.stringify(cleanJson.summary)})`,
      );
    }

    assert.deepEqual(failures, [], `Scenario 6b gate-fuzzing E2E failures:\n- ${failures.join('\n- ')}`);
  });
});
