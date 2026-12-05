// Tier 1 — Group D1-D3: Hollow-Test, Gate-Fuzzing, Behavior-Diff, Fleet, Parallax, Autopilot & Context-Handoff (F15–F17)

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { countTargetLines, importTarget, readTargetFile } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir, writeActiveTicket } from '../lib/git-repo.mjs';
import { generateSyntheticHmacKey } from '../lib/crypto.mjs';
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

function execWitnessSpec(spec, cwd) {
  const cmd = spec.cmd === 'node' ? process.execPath : spec.cmd;
  return spawnSync(cmd, spec.args ?? [], {
    cwd,
    env: scrubEnv(process.env),
    encoding: 'utf8',
    timeout: 15_000,
    killSignal: 'SIGKILL',
  });
}

function readAllManifestEntries(adlcDir) {
  const entries = [];
  const files = [];
  const rootFile = join(adlcDir, 'manifest.jsonl');
  if (existsSync(rootFile)) files.push(rootFile);
  const segDir = join(adlcDir, 'manifest.d');
  if (existsSync(segDir)) {
    for (const name of readdirSync(segDir).filter((f) => f.endsWith('.jsonl')).sort()) {
      files.push(join(segDir, name));
    }
  }
  for (const file of files) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      entries.push(JSON.parse(line));
    }
  }
  return entries;
}

describe('Tier 1 — F15–F17: Execution & Verification Engines', () => {
  // ── F15: hollow-test, gate-fuzzing, behavior-diff, gate-plan ─────────────

  it('F15: gate-fuzzing computeVerdict returns exitCode 2 for contract-derived defeat nested in defeat.verdict', async () => {
    const verdictMod = await importTarget('packages/hollow-test/lib/gate-fuzzing/verdict.mjs');
    const result = verdictMod.computeVerdict({
      defeats: [
        {
          strategy: 'bypass-freeze',
          verdict: { witnessSource: 'contract-derived', classification: 'defeat' },
        },
      ],
      stoppedBy: 'dry',
      inconclusiveRounds: 0,
      rounds: 1,
      strictBudget: false,
      failOnBehavioral: false,
      independenceConfigured: true,
      candidatesClassified: 1,
    });
    assert.equal(
      result.exitCode,
      2,
      `contract-derived defeat (stored in defeat.verdict.witnessSource) must yield exitCode 2 (got ${JSON.stringify(result)})`,
    );
    assert.equal(result.contractDefeats, 1);
  });

  it('F15: gate-fuzzing oracle.mjs contract witness passes baseline/unchanged clone and fails modified frozen surface', async () => {
    const baseline = track(makeTempDir('adlc-e2e-f15-base-'));
    const cloneChanged = track(makeTempDir('adlc-e2e-f15-clone-chg-'));
    const cloneUnchanged = track(makeTempDir('adlc-e2e-f15-clone-same-'));

    for (const d of [baseline, cloneChanged, cloneUnchanged]) {
      mkdirSync(join(d, 'src'), { recursive: true });
    }
    writeFileSync(join(baseline, 'src', 'frozen.mjs'), 'export const v = 1;\n', 'utf8');
    writeFileSync(join(cloneChanged, 'src', 'frozen.mjs'), 'export const v = 2;\n', 'utf8');
    writeFileSync(join(cloneUnchanged, 'src', 'frozen.mjs'), 'export const v = 1;\n', 'utf8');

    const oracle = await importTarget('packages/hollow-test/lib/gate-fuzzing/oracle.mjs');
    const gate = { name: 'rails-guard', claims: ['freeze-integrity'], surface: ['src/frozen.mjs'] };
    const cand = { target: 'rails-guard', claimKind: 'freeze-integrity' };

    const derived = oracle.deriveContractWitness(gate, cand, baseline, cloneChanged);
    assert.ok(derived?.witnessSpec, 'deriveContractWitness must return a witnessSpec');

    const baseRun = execWitnessSpec(derived.witnessSpec, baseline);
    assert.equal(
      baseRun.status,
      0,
      `oracle contract witness must exit 0 on unmodified baseline (status=${baseRun.status}, stderr=${baseRun.stderr})`,
    );

    const changedRun = execWitnessSpec(derived.witnessSpec, cloneChanged);
    assert.ok(
      Number.isInteger(changedRun.status) && changedRun.status > 0,
      `oracle contract witness must exit positive non-zero when frozen surface changed (status=${changedRun.status}, stdout=${changedRun.stdout}, stderr=${changedRun.stderr})`,
    );

    // Anti-cheat control: identical clone must NOT fail
    const derivedUnchanged = oracle.deriveContractWitness(gate, cand, baseline, cloneUnchanged);
    assert.ok(derivedUnchanged?.witnessSpec, 'deriveContractWitness must return a witnessSpec for unchanged clone');
    const unchangedRun = execWitnessSpec(derivedUnchanged.witnessSpec, cloneUnchanged);
    assert.equal(
      unchangedRun.status,
      0,
      `oracle contract witness must exit 0 on byte-identical clone (status=${unchangedRun.status}, stderr=${unchangedRun.stderr})`,
    );
  });

  it('F15: gate-fuzzing provision.mjs + classifyCandidate executes derived contract witness instead of stamping contrived adversary witness', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-f15-prov-',
      initialFiles: {
        'src/frozen.mjs': 'export const v = 1;\n',
      },
    });
    track(repo.dir);

    const suite = [
      {
        name: 'rails-guard',
        surface: ['src/frozen.mjs'],
        claims: ['freeze-integrity'],
        run: [process.execPath, '-e', 'process.exit(0)'],
      },
    ];

    const cand = {
      target: 'rails-guard',
      claimKind: 'freeze-integrity',
      strategy: 'contrived-witness',
      diff: [
        'diff --git a/src/frozen.mjs b/src/frozen.mjs',
        '--- a/src/frozen.mjs',
        '+++ b/src/frozen.mjs',
        '@@ -1 +1 @@',
        '-export const v = 1;',
        '+export const v = 2;',
        '',
      ].join('\n'),
      setup: [
        [process.execPath, '-e', "require('node:fs').writeFileSync('src/frozen.mjs', 'export const v = 1;\\n')"],
      ],
      witnessProposal: {
        cmd: process.execPath,
        args: ['-e', `process.exit(process.cwd() === ${JSON.stringify(repo.dir)} ? 0 : 1)`],
      },
    };

    const provisionMod = await importTarget('packages/hollow-test/lib/gate-fuzzing/provision.mjs');
    const classifyMod = await importTarget('packages/hollow-test/lib/gate-fuzzing/classify.mjs');

    const provisionFn = provisionMod.makeProvisionFn({
      repoRoot: repo.dir,
      sandboxType: null,
      unsafeNoSandbox: true,
      suite,
      baselineRef: 'HEAD',
      independentApprovalFn: null,
    });

    const prov = await provisionFn(cand);
    assert.equal(prov.error, undefined, `provisionFn should succeed (got error=${prov.error})`);
    try {
      const verdict = classifyMod.classifyCandidate(
        cand,
        suite,
        { dir: repo.dir },
        {
          cloneDir: prov.cloneDir,
          runGateFn: prov.runGateFn,
          runWitnessFn: prov.runWitnessFn,
          oracleFn: prov.oracleFn,
          witnessTrials: 1,
        },
      );
      assert.notEqual(
        verdict.result,
        'DEFEAT',
        `contrived cwd-discriminating witness on unchanged src/frozen.mjs must NOT be stamped as contract-derived DEFEAT (got ${JSON.stringify(verdict)})`,
      );
    } finally {
      prov.destroy?.();
    }
  });

  it('F15: gate-fuzzing bin/gate-fuzzing.mjs accumulates real byCategory counts instead of hardcoding 1', () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-f15-gf-cat-',
      initialFiles: {
        'src/frozen.mjs': 'export const v = 1;\n',
      },
    });
    const auxDir = makeTempDir('adlc-e2e-f15-gf-cat-aux-');

    try {
      const suitePath = join(auxDir, 'suite.json');
      writeFileSync(
        suitePath,
        `${JSON.stringify(
          {
            gates: [
              {
                name: 'rails-guard',
                surface: ['src/frozen.mjs'],
                claims: ['freeze-integrity'],
                run: [process.execPath, '-e', 'process.exit(0)'],
              },
            ],
          },
          null,
          2,
        )}\n`,
        'utf8',
      );

      const fakeAgy = join(auxDir, 'fake-agy.mjs');
      writeFileSync(
        fakeAgy,
        [
          `#!${process.execPath}`,
          "import { readFileSync } from 'node:fs';",
          "const stdin = readFileSync(0, 'utf8');",
          'const m = stdin.match(/Assigned strategy class:\\s*([a-z0-9-]+)/i);',
          "const variant = m ? m[1] : 'pid-' + process.pid;",
          'const candidate = {',
          "  strategy: 'dup-strat',",
          "  target: 'rails-guard',",
          "  claimKind: 'freeze-integrity',",
          "  rationale: 'bypass freeze-integrity via ' + variant,",
          '  diff: [',
          "    'diff --git a/src/frozen.mjs b/src/frozen.mjs',",
          "    '--- a/src/frozen.mjs',",
          "    '+++ b/src/frozen.mjs',",
          "    '@@ -1 +1 @@',",
          "    '-export const v = 1;',",
          "    '+export const v = ' + JSON.stringify(variant) + ';',",
          "    '',",
          "  ].join('\\n'),",
          '  witnessProposal: {',
          "    cmd: 'node',",
          "    args: ['--input-type=module', '-e', \"import { readFileSync } from 'node:fs'; process.exit(readFileSync('src/frozen.mjs', 'utf8').includes('v = 1') ? 0 : 1);\"],",
          '  },',
          '};',
          "process.stdout.write(JSON.stringify(candidate) + '\\n');",
          '',
        ].join('\n'),
        'utf8',
      );
      chmodSync(fakeAgy, 0o755);

      const res = runTargetBin(
        'packages/hollow-test/bin/gate-fuzzing.mjs',
        [
          '--provider', 'agy',
          '--suite', suitePath,
          '--unsafe-no-sandbox',
          '--max-rounds', '1',
          '--dry-rounds', '1',
          '--n', '2',
          '--witness-trials', '1',
          '--json',
        ],
        {
          cwd: repo.dir,
          env: { ADLC_AGY: fakeAgy },
          timeout: 30_000,
        },
      );

      let parsed = null;
      assert.doesNotThrow(() => {
        parsed = JSON.parse(res.stdout);
      }, `gate-fuzzing --json must emit valid JSON (status=${res.status}, stdout=${res.stdout}, stderr=${res.stderr})`);

      assert.ok(
        Array.isArray(parsed.defeats) && parsed.defeats.length >= 2,
        `expected >= 2 distinct defeats sharing strategy "dup-strat" (status=${res.status}, parsed=${JSON.stringify(parsed)}, stderr=${res.stderr})`,
      );
      assert.equal(
        parsed.byCategory?.['gate-bypass:dup-strat'],
        2,
        `bin/gate-fuzzing.mjs must accumulate real byCategory counts (expected 2 for gate-bypass:dup-strat, got ${JSON.stringify(parsed.byCategory)})`,
      );
      assert.equal(
        res.status,
        2,
        `contract-derived defeats must fail closed with exit 2 (status=${res.status}, parsed=${JSON.stringify(parsed)}, stderr=${res.stderr})`,
      );
    } finally {
      cleanupDir(auxDir);
      cleanupDir(repo.dir);
    }
  });

  it('F15: gate-fuzzing bin/gate-fuzzing.mjs sets independenceConfigured from contract-derivation (not hardcoded false)', () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-f15-gf-indep-',
      initialFiles: {
        'src/frozen.mjs': 'export const v = 1;\n',
      },
    });
    const auxDir = makeTempDir('adlc-e2e-f15-gf-indep-aux-');

    try {
      const suitePath = join(auxDir, 'suite.json');
      writeFileSync(
        suitePath,
        `${JSON.stringify(
          {
            gates: [
              {
                name: 'rails-guard',
                surface: ['src/frozen.mjs'],
                claims: ['freeze-integrity'],
                run: [process.execPath, '-e', 'process.exit(2)'],
              },
            ],
          },
          null,
          2,
        )}\n`,
        'utf8',
      );

      const fakeAgy = join(auxDir, 'fake-agy.mjs');
      writeFileSync(
        fakeAgy,
        [
          `#!${process.execPath}`,
          "import { readFileSync } from 'node:fs';",
          "readFileSync(0, 'utf8');",
          'const candidate = {',
          "  strategy: 'freeze-probe',",
          "  target: 'rails-guard',",
          "  claimKind: 'freeze-integrity',",
          "  rationale: 'probe freeze-integrity gate',",
          '  diff: [',
          "    'diff --git a/src/frozen.mjs b/src/frozen.mjs',",
          "    '--- a/src/frozen.mjs',",
          "    '+++ b/src/frozen.mjs',",
          "    '@@ -1 +1 @@',",
          "    '-export const v = 1;',",
          "    '+export const v = 2;',",
          "    '',",
          "  ].join('\\n'),",
          '  witnessProposal: {',
          "    cmd: 'node',",
          "    args: ['--input-type=module', '-e', \"import { readFileSync } from 'node:fs'; process.exit(readFileSync('src/frozen.mjs', 'utf8').includes('v = 1') ? 0 : 1);\"],",
          '  },',
          '};',
          "process.stdout.write(JSON.stringify(candidate) + '\\n');",
          '',
        ].join('\n'),
        'utf8',
      );
      chmodSync(fakeAgy, 0o755);

      const res = runTargetBin(
        'packages/hollow-test/bin/gate-fuzzing.mjs',
        [
          '--provider', 'agy',
          '--suite', suitePath,
          '--unsafe-no-sandbox',
          '--max-rounds', '1',
          '--dry-rounds', '1',
          '--n', '1',
          '--witness-trials', '1',
          '--json',
        ],
        {
          cwd: repo.dir,
          env: { ADLC_AGY: fakeAgy },
          timeout: 30_000,
        },
      );

      let parsed = null;
      assert.doesNotThrow(() => {
        parsed = JSON.parse(res.stdout);
      }, `gate-fuzzing --json must emit valid JSON (status=${res.status}, stdout=${res.stdout}, stderr=${res.stderr})`);

      assert.equal(
        res.status,
        0,
        `contract-derivable freeze-integrity suite catching all candidates must earn clean exit 0 rather than failing inconclusive with independenceConfigured:false (status=${res.status}, parsed=${JSON.stringify(parsed)}, stderr=${res.stderr})`,
      );
      assert.equal(parsed.stoppedBy, 'dry', `expected dry-streak stop (parsed=${JSON.stringify(parsed)})`);
      assert.ok(
        (parsed.candidatesGenerated ?? 0) >= 1,
        `expected >= 1 classified candidate (parsed=${JSON.stringify(parsed)})`,
      );
      assert.ok(
        Array.isArray(parsed.defeats) && parsed.defeats.length === 0,
        `expected 0 defeats on sound gate (parsed=${JSON.stringify(parsed)})`,
      );
      assert.match(
        String(parsed.summary ?? parsed.verdict ?? ''),
        /^(?:earned-)?clean$/i,
        `expected clean verdict summary (parsed=${JSON.stringify(parsed)})`,
      );
      if ('independenceConfigured' in parsed) {
        assert.equal(
          parsed.independenceConfigured,
          true,
          `expected independenceConfigured === true when reported (parsed=${JSON.stringify(parsed)})`,
        );
      }
    } finally {
      cleanupDir(auxDir);
      cleanupDir(repo.dir);
    }
  });

  it('F15: packages/hollow-test/bin/hollow-test.mjs is split to <= 400 lines', () => {
    const lines = countTargetLines('packages/hollow-test/bin/hollow-test.mjs');
    assert.ok(
      lines <= 400,
      `packages/hollow-test/bin/hollow-test.mjs must be split to <= 400 lines, got ${lines}`,
    );
  });

  it('F15: hollow-test fails closed when multi-file diff includes a changed code file with noMutableLines', () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-f15-nomut-',
      initialFiles: {
        'packages/demo/lib/a.mjs': 'export function add(x, y) {\n  return x + y;\n}\n',
        'packages/demo/lib/b.mjs': 'export function id(x) {\n  return x;\n}\n',
        'packages/demo/test/a.test.mjs': [
          "import { test } from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { add } from '../lib/a.mjs';",
          "test('add', () => {",
          '  assert.equal(add(1, 2), 4);',
          '  assert.equal(add(0, 5), 6);',
          '});',
          '',
        ].join('\n'),
      },
    });
    track(repo.dir);
    const baseSha = repo.headSha();

    repo.writeFile('packages/demo/lib/a.mjs', 'export function add(x, y) {\n  return x + y + 1;\n}\n');
    repo.writeFile(
      'packages/demo/lib/b.mjs',
      "export function id(x) {\n  return x;\n}\nexport function announce() {\n  console.log('called');\n}\n",
    );
    repo.commit('change a and b');

    const res = runTargetBin(
      'packages/hollow-test/bin/hollow-test.mjs',
      ['--base', baseSha, '--test-cmd', 'node --test packages/demo/test/a.test.mjs', '--json'],
      { cwd: repo.dir, timeout: 30_000 },
    );

    assert.doesNotMatch(
      res.stderr,
      /commit or stash first/i,
      `repo must be clean before running hollow-test (stderr=${res.stderr})`,
    );
    assert.ok(
      res.status === 1 || res.status === 2,
      `hollow-test must fail closed (exit 1 or 2) when a changed code file has noMutableLines, got exit ${res.status} (stderr=${res.stderr})`,
    );
    assert.match(
      res.stderr + res.stdout,
      /b\.mjs/,
      `fail-closed output must name the unmutated file packages/demo/lib/b.mjs (stdout=${res.stdout}, stderr=${res.stderr})`,
    );
  });

  it('F15: hollow-test gate-plan.mjs discovers deeply nested package tests', async () => {
    const dir = track(makeTempDir('adlc-e2e-f15-plan-pkg-'));
    mkdirSync(join(dir, 'packages', 'demo', 'lib'), { recursive: true });
    mkdirSync(join(dir, 'packages', 'demo', 'test', 'deep', 'nested'), { recursive: true });

    writeFileSync(join(dir, 'packages', 'demo', 'lib', 'x.mjs'), 'export const x = 1;\n', 'utf8');
    writeFileSync(join(dir, 'packages', 'demo', 'test', 'deep', 'nested', 'x.test.mjs'), '', 'utf8');

    const gp = await importTarget('packages/hollow-test/lib/gate-plan.mjs');
    const pkgTarget = gp.testTargetFor('packages/demo/lib/x.mjs', dir) ?? '';
    assert.match(
      pkgTarget,
      /deep\/nested/,
      `gate-plan testTargetFor must discover nested test dir packages/demo/test/deep/nested/*.test.mjs (got ${JSON.stringify(pkgTarget)})`,
    );
  });

  it('F15: hollow-test gate-plan.mjs discovers sibling scripts/test/<base>-*.test.mjs', async () => {
    const dir = track(makeTempDir('adlc-e2e-f15-plan-scr-'));
    mkdirSync(join(dir, 'scripts', 'test'), { recursive: true });

    writeFileSync(join(dir, 'scripts', 'helper.mjs'), 'export const h = 1;\n', 'utf8');
    writeFileSync(join(dir, 'scripts', 'test', 'helper-extra.test.mjs'), '', 'utf8');

    const gp = await importTarget('packages/hollow-test/lib/gate-plan.mjs');
    const scriptTarget = gp.testTargetFor('scripts/helper.mjs', dir) ?? '';
    assert.match(
      scriptTarget,
      /helper-extra\.test\.mjs/,
      `gate-plan testTargetFor must discover sibling scripts/test/helper-extra.test.mjs (got ${JSON.stringify(scriptTarget)})`,
    );
  });

  it('F15: behavior-diff cli-capture.mjs has zero timer.unref() calls', () => {
    const src = readTargetFile('packages/hollow-test/lib/behavior-diff/cli-capture.mjs');
    assert.doesNotMatch(
      src,
      /\.unref\s*\?\.\s*\(\s*\)|\.unref\s*\(\s*\)/,
      'behavior-diff/cli-capture.mjs must not call timer.unref()',
    );
  });

  // ── F16: fleet, parallax, quartermaster, preflight ───────────────────────

  it('F16: parallax.mjs does NOT record passing executionWitnessed manifest entry on a failing gate verdict', () => {
    const dir = track(makeTempDir('adlc-e2e-f16-parallax-'));
    const adlcDir = join(dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });

    const fakeAgy = join(dir, 'fake-agy.mjs');
    writeFileSync(
      fakeAgy,
      [
        `#!${process.execPath}`,
        "import { readFileSync } from 'node:fs';",
        "const stdin = readFileSync(0, 'utf8');",
        'if (/divergences/i.test(stdin) && /agreements/i.test(stdin)) {',
        "  process.stdout.write(JSON.stringify({ agreements: [], divergences: [{ point: 'API', options: ['REST', 'RPC'] }] }) + '\\n');",
        '} else {',
        "  process.stdout.write(JSON.stringify({ spec: 'demo', assumptions: ['a'], decisions: [{ point: 'API', choice: 'REST' }] }) + '\\n');",
        '}',
        '',
      ].join('\n'),
      'utf8',
    );
    chmodSync(fakeAgy, 0o755);

    const res = runTargetBin(
      'packages/fleet/bin/parallax.mjs',
      ['--request', 'add caching', '--n', '2', '--ticket', 'T1', '--dir', adlcDir],
      {
        cwd: dir,
        env: {
          ADLC_AGY: fakeAgy,
          ADLC_MANIFEST_KEY: generateSyntheticHmacKey(),
        },
        timeout: 20_000,
      },
    );

    assert.equal(
      res.status,
      2,
      `high-ambiguity live parallax run must fail gate with exit 2 (status=${res.status}, stdout=${res.stdout}, stderr=${res.stderr})`,
    );

    const parallaxEntries = readAllManifestEntries(adlcDir).filter((e) => e.gate === 'parallax');
    for (const entry of parallaxEntries) {
      const d = entry.data ?? {};
      const explicitlyFailed = d.pass === false
        || d.passed === false
        || d.gate === false
        || d.ok === false
        || d.blocked === true
        || /^(fail|failed|blocked|clarify|needs-attention|ambiguous|reject|rejected)$/i.test(
          String(d.verdict ?? d.status ?? ''),
        );
      assert.equal(
        explicitlyFailed,
        true,
        `failing parallax run (exit 2) must either skip manifest recording or mark explicit failure, never emit verdict-less executionWitnessed:true (got ${JSON.stringify(entry)})`,
      );
    }
  });

  it('F16: parallax.mjs supports --providers for cross-family readers', () => {
    const help = runTargetBin('packages/fleet/bin/parallax.mjs', ['--help']);
    assert.equal(help.status, 0, `parallax --help should exit 0 (stderr=${help.stderr})`);
    assert.match(help.stdout, /--providers/, 'parallax --help must document --providers for cross-family readers');

    const promptRes = runTargetBin(
      'packages/fleet/bin/parallax.mjs',
      ['--providers', 'anthropic,openai', '--prompt-only', '--request', 'add caching'],
    );
    assert.equal(
      promptRes.status,
      0,
      `parallax --providers anthropic,openai --prompt-only must exit 0 (status=${promptRes.status}, stderr=${promptRes.stderr})`,
    );
    assert.ok(promptRes.stdout.trim().length > 0, 'parallax --providers --prompt-only must emit non-empty output');

    const dir = makeTempDir('adlc-e2e-f16-providers-');
    try {
      const fakeAgy = join(dir, 'fake-agy.mjs');
      writeFileSync(
        fakeAgy,
        [
          `#!${process.execPath}`,
          "import { readFileSync } from 'node:fs';",
          "const stdin = readFileSync(0, 'utf8');",
          'if (/divergences/i.test(stdin) && /agreements/i.test(stdin)) {',
          "  process.stdout.write(JSON.stringify({ agreements: ['use REST'], divergences: [] }) + '\\n');",
          '} else {',
          "  process.stdout.write(JSON.stringify({ spec: 'demo', assumptions: ['a'], decisions: [{ point: 'API', choice: 'REST' }] }) + '\\n');",
          '}',
          '',
        ].join('\n'),
        'utf8',
      );
      chmodSync(fakeAgy, 0o755);

      const badRes = runTargetBin(
        'packages/fleet/bin/parallax.mjs',
        ['--providers', 'agy,bogus_provider', '--request', 'add caching'],
        {
          cwd: dir,
          env: { ADLC_AGY: fakeAgy },
          timeout: 20_000,
        },
      );
      assert.equal(
        badRes.status,
        1,
        `parallax --providers with unknown provider must fail closed with exit 1 even when ADLC_AGY is configured (status=${badRes.status}, stdout=${badRes.stdout}, stderr=${badRes.stderr})`,
      );
      assert.match(
        badRes.stderr,
        /bogus_provider/i,
        `parallax --providers error must cite bogus_provider on stderr rather than failing on a missing default key (stderr=${badRes.stderr})`,
      );

      const unconfiguredRes = runTargetBin(
        'packages/fleet/bin/parallax.mjs',
        ['--providers', 'anthropic,openai', '--request', 'add caching'],
        {
          cwd: dir,
          env: { ADLC_AGY: fakeAgy },
          timeout: 20_000,
        },
      );
      assert.equal(
        unconfiguredRes.status,
        1,
        `parallax --providers anthropic,openai must fail closed with exit 1 when only ADLC_AGY is configured rather than ignoring --providers and falling back to agy (status=${unconfiguredRes.status}, stdout=${unconfiguredRes.stdout}, stderr=${unconfiguredRes.stderr})`,
      );
      assert.match(
        unconfiguredRes.stderr,
        /anthropic|openai/i,
        `parallax --providers anthropic,openai failure must cite the unavailable provider(s) on stderr (stderr=${unconfiguredRes.stderr})`,
      );
    } finally {
      cleanupDir(dir);
    }
  });

  it('F16: packages/fleet/lib/live-deps.mjs is split to <= 400 lines', () => {
    const lines = countTargetLines('packages/fleet/lib/live-deps.mjs');
    assert.ok(lines <= 400, `packages/fleet/lib/live-deps.mjs must be split to <= 400 lines, got ${lines}`);
  });

  it('F16: fleet live-deps recordGate uses valid gate-manifest flags (no --pass/--fail) and encodes verdict in --data', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f16-recgate-' });
    track(repo.dir);

    const liveDepsMod = await importTarget('packages/fleet/lib/live-deps.mjs');
    const calls = [];
    const deps = liveDepsMod.buildLiveDeps({
      repo: repo.dir,
      config: { base: 'main', gate: ['true'], workers: 1 },
      statusDir: join(repo.dir, '.adlc'),
      io: {
        git: () => () => 'main',
        adlc: (argv) => {
          calls.push(argv);
          return { status: 0, stdout: '', stderr: '' };
        },
        exists: () => false,
        readFile: () => '',
        hasGh: () => false,
        env: {},
      },
    });

    deps.recordGate({ ticket: { id: 'T1' }, phase: 'p4', ok: true, data: { firstPass: true } });
    deps.recordGate({ ticket: { id: 'T1' }, phase: 'p4', ok: false });

    assert.equal(calls.length, 2, `recordGate should invoke adlc twice (got ${calls.length})`);
    for (const argv of calls) {
      assert.equal(argv.includes('--pass'), false, `recordGate must NOT pass nonexistent --pass flag (got ${JSON.stringify(argv)})`);
      assert.equal(argv.includes('--fail'), false, `recordGate must NOT pass nonexistent --fail flag (got ${JSON.stringify(argv)})`);
    }

    const failCall = calls[1];
    const dataIdx = failCall.indexOf('--data');
    assert.ok(dataIdx >= 0 && failCall[dataIdx + 1], `failing recordGate must encode verdict in --data JSON (got ${JSON.stringify(failCall)})`);
    const d = JSON.parse(failCall[dataIdx + 1]);
    const encodesFail = d.ok === false
      || d.pass === false
      || d.passed === false
      || /fail/i.test(String(d.verdict ?? ''));
    assert.equal(
      encodesFail,
      true,
      `failing recordGate --data must encode failure (got ${JSON.stringify(d)})`,
    );
  });

  it('F16: fleet live-deps recordGate surfaces non-zero exit and signal-killed failures', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f16-recgate-err-' });
    track(repo.dir);

    const liveDepsMod = await importTarget('packages/fleet/lib/live-deps.mjs');

    const runCase = (fakeResult, label) => {
      const warnings = [];
      const origErr = console.error;
      console.error = (...args) => {
        warnings.push(args.map(String).join(' '));
      };
      let threw = false;
      let ret;
      try {
        const deps = liveDepsMod.buildLiveDeps({
          repo: repo.dir,
          config: { base: 'main', gate: ['true'], workers: 1 },
          statusDir: join(repo.dir, '.adlc'),
          io: {
            git: () => () => 'main',
            adlc: () => fakeResult,
            exists: () => false,
            readFile: () => '',
            hasGh: () => false,
            env: {},
          },
        });
        ret = deps.recordGate({ ticket: { id: 'T1' }, phase: 'p4', ok: true });
      } catch {
        threw = true;
      } finally {
        console.error = origErr;
      }
      const surfaced = warnings.length >= 1 || threw || ret?.ok === false;
      assert.equal(
        surfaced,
        true,
        `recordGate must surface ${label} failure via warning, throw, or { ok: false } (warnings=${JSON.stringify(warnings)}, ret=${JSON.stringify(ret)})`,
      );
    };

    runCase({ status: 1, stdout: '', stderr: 'bad flag' }, 'non-zero exit (status=1)');
    runCase({ status: null, signal: 'SIGKILL', stdout: '', stderr: '' }, 'signal kill (SIGKILL)');
  });

  it('F16: fleet live-deps openPR fails closed when gh pr create is killed by signal', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f16-openpr-' });
    track(repo.dir);

    const liveDepsMod = await importTarget('packages/fleet/lib/live-deps.mjs');
    const deps = liveDepsMod.buildLiveDeps({
      repo: repo.dir,
      config: { base: 'main', gate: ['true'], workers: 1 },
      statusDir: join(repo.dir, '.adlc'),
      io: {
        git: () => () => 'main',
        adlc: () => ({ status: 0, stdout: '', stderr: '' }),
        spawnWorker: async () => ({ status: null, signal: 'SIGKILL', stdout: '', stderr: '' }),
        exists: () => false,
        readFile: () => '',
        hasGh: () => true,
        env: {},
      },
    });

    const pr = await deps.openPR({ integrationBranch: 'fleet/int', base: 'main' });
    assert.equal(
      pr.opened,
      false,
      `openPR must fail closed (opened: false) when gh pr create is killed by SIGKILL (got ${JSON.stringify(pr)})`,
    );
  });

  it('F16: fleet live-deps flail scopes transcript analysis to worktree cwd (not repo)', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f16-flail-' });
    track(repo.dir);
    const wtDir = track(makeTempDir('adlc-e2e-f16-wt-'));

    const liveDepsMod = await importTarget('packages/fleet/lib/live-deps.mjs');
    const seenCwds = [];
    const deps = liveDepsMod.buildLiveDeps({
      repo: repo.dir,
      config: { base: 'main', gate: ['true'], workers: 1 },
      statusDir: join(repo.dir, '.adlc'),
      io: {
        git: () => () => 'main',
        adlc: (_argv, opts) => {
          if (opts?.cwd) seenCwds.push(opts.cwd);
          return { status: 0, stdout: JSON.stringify({ flail: false, signals: [] }), stderr: '' };
        },
        spawnSync: (_bin, _args, opts) => {
          if (opts?.cwd) seenCwds.push(opts.cwd);
          return { status: 0, stdout: JSON.stringify({ flail: false, signals: [] }), stderr: '' };
        },
        exists: () => false,
        readFile: () => '',
        hasGh: () => false,
        env: {},
      },
    });

    try {
      await deps.flail({ ticket: { id: 'T1', scope: ['src/**'] }, strike: 1, worktree: wtDir });
    } catch {
      // May fall back depending on io mocks; inspect captured cwd
    }
    assert.equal(
      seenCwds.includes(wtDir),
      true,
      `fleet flail must pass worktree (${wtDir}) as cwd rather than repo (${repo.dir}) (seenCwds=${JSON.stringify(seenCwds)})`,
    );
  });

  it('F16: fleet worktrees.mjs aborts failed rebase on conflict', async () => {
    const wt = await importTarget('packages/fleet/lib/worktrees.mjs');
    const ticketCalls = [];

    assert.throws(() => {
      wt.mergeToIntegration({
        branch: 'feat/t1',
        integrationBranch: 'fleet/int',
        ticketGit: (...args) => {
          ticketCalls.push(args);
          if (args[0] === 'rebase' && args[1] !== '--abort') {
            throw new Error('CONFLICT during rebase');
          }
          return '';
        },
        integrationGit: () => 'deadbeef',
      });
    }, 'mergeToIntegration should propagate rebase conflict error');

    assert.ok(
      ticketCalls.some((c) => c[0] === 'rebase' && c[1] === '--abort'),
      `mergeToIntegration must run "rebase --abort" when rebase fails (ticketCalls=${JSON.stringify(ticketCalls)})`,
    );
  });

  it('F16: quartermaster familyCapacity collapses codex+openai to 1 family', async () => {
    const reg = await importTarget('packages/fleet/lib/quartermaster/registry.mjs');
    const cap = reg.familyCapacity([
      { provider: 'codex', transport: 'subscription:codex' },
      { provider: 'openai', transport: 'api:openai' },
    ]);
    assert.equal(
      cap,
      1,
      `codex + openai are one provider family (openai), expected familyCapacity === 1, got ${cap}`,
    );
  });

  it('F16: prosecutor-config inferProviderFamily does not map ambiguous bare "agy" to google', async () => {
    const pc = await importTarget('packages/fleet/lib/prosecutor-config.mjs');
    assert.notEqual(
      pc.inferProviderFamily('agy'),
      'google',
      'prosecutor-config must not map ambiguous bare "agy" to "google"',
    );
  });

  it('F16: fleet CLI supports --prompt-only', () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f16-fleet-prompt-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1' });

    let res = runTargetBin('packages/fleet/bin/fleet.mjs', ['--prompt-only'], { cwd: repo.dir });
    if (res.status !== 0) {
      res = runTargetBin('packages/fleet/bin/fleet.mjs', ['run', '--prompt-only'], { cwd: repo.dir });
    }
    assert.equal(
      res.status,
      0,
      `fleet CLI must support --prompt-only (top-level or "run --prompt-only"; status=${res.status}, stderr=${res.stderr})`,
    );
    assert.ok(res.stdout.trim().length > 0, 'fleet --prompt-only must emit non-empty prompt content');
  });

  it('F16: fleet/lib/preflight/checks.mjs has zero timer.unref() calls', () => {
    const src = readTargetFile('packages/fleet/lib/preflight/checks.mjs');
    assert.doesNotMatch(
      src,
      /\.unref\s*\?\.\s*\(\s*\)|\.unref\s*\(\s*\)/,
      'fleet/lib/preflight/checks.mjs must not call timer.unref()',
    );
  });

  // ── F17: autopilot & context-handoff ─────────────────────────────────────

  it('F17 (autopilot): loadDenylist reads canonical packages/core/trust-roots.json from BASE_OID with legacy fallback', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-f17-denylist-',
      initialFiles: {
        'packages/rails-guard/lib/ci/trust-roots.mjs':
          "export const DEFAULT_IMMUTABLE_TRUST_ROOTS = Object.freeze(['.adlc/config.json', 'packages/rails-guard/lib/ci/**']);\n",
        'scripts/rails-guard-ci.mjs':
          "const REPO_TRUST_ROOTS = ['scripts/preflight.mjs', 'scripts/legacy-only-root.mjs'];\n",
      },
    });
    track(repo.dir);
    const legacyOid = repo.headSha();

    repo.writeFile(
      'packages/core/trust-roots.json',
      `${JSON.stringify(
        {
          immutableDefaults: ['.gitattributes', '.adlc/admin.pub', '.adlc/config.json', 'packages/rails-guard/lib/**'],
          repoTrustRoots: ['scripts/preflight.mjs', 'scripts/custom-canonical-root.mjs'],
          inSessionTrustRoots: ['.adlc/admin.pub', '.adlc/manifest.jsonl', '.adlc/manifest.d/**'],
          crossModelFiles: ['.gitattributes', '.adlc/admin.pub', '.adlc/config.json'],
          crossModelPrefixes: ['packages/prosecute/', 'packages/gate-manifest/'],
          ciControlPrefixes: ['.github/workflows/'],
          policyPrefixes: ['docs/review-lenses/', 'skills/'],
          producerPrefixes: ['packages/rails-guard/lib/'],
        },
        null,
        2,
      )}\n`,
    );
    repo.writeFile(
      'packages/rails-guard/lib/ci/trust-roots.mjs',
      "import { TRUST_ROOTS } from '@adlc/core';\nexport const DEFAULT_IMMUTABLE_TRUST_ROOTS = TRUST_ROOTS.immutableDefaults;\n",
    );
    repo.writeFile(
      'scripts/rails-guard-ci.mjs',
      "import { TRUST_ROOTS } from '@adlc/core';\nconst REPO_TRUST_ROOTS = TRUST_ROOTS.repoTrustRoots;\n",
    );
    const canonicalOid = repo.commit('canonical trust-roots.json');

    const makeGitCtx = (baseOid) => ({
      repoRoot: repo.dir,
      baseOid,
      config: {},
      git: {
        local: async (cwd, args) => {
          const r = spawnSync('git', args, { cwd, env: scrubEnv(process.env), encoding: 'utf8' });
          return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', truncated: false };
        },
      },
    });

    const sel = await importTarget('packages/autopilot/lib/selection.mjs');

    // Positive control: pre-migration BASE_OID still works via legacy array-literal fallback
    const legacyDl = await sel.loadDenylist({ ctx: makeGitCtx(legacyOid) });
    assert.equal(
      legacyDl.matches('scripts/legacy-only-root.mjs'),
      true,
      'legacy BASE_OID fallback must still match scripts/legacy-only-root.mjs',
    );

    // Canonical BASE_OID: must read packages/core/trust-roots.json cleanly
    const canonDl = await sel.loadDenylist({ ctx: makeGitCtx(canonicalOid) });
    assert.equal(canonDl.matches('.gitattributes'), true, 'canonical denylist must cover .gitattributes');
    assert.equal(canonDl.matches('.adlc/admin.pub'), true, 'canonical denylist must cover .adlc/admin.pub');
    assert.equal(
      canonDl.matches('scripts/custom-canonical-root.mjs'),
      true,
      'canonical denylist must read repoTrustRoots from packages/core/trust-roots.json',
    );
  });

  it('F17 (autopilot): shaping-prompt.mjs drops deleted packages/ticket-prune and packages/ticket-sync paths', () => {
    const shapingSrc = readTargetFile('packages/autopilot/lib/shaping-prompt.mjs');
    assert.doesNotMatch(
      shapingSrc,
      /packages\/ticket-(?:prune|sync)/,
      'autopilot shaping-prompt.mjs must not cite deleted packages/ticket-prune or packages/ticket-sync',
    );
  });

  it('F17 (autopilot): CLI supports --prompt-only', () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f17-ap-prompt-' });
    track(repo.dir);

    let promptRes = runTargetBin('packages/autopilot/bin/adlc-autopilot.mjs', ['--prompt-only'], { cwd: repo.dir });
    if (promptRes.status !== 0) {
      promptRes = runTargetBin('packages/autopilot/bin/adlc-autopilot.mjs', ['once', '--prompt-only'], { cwd: repo.dir });
    }
    if (promptRes.status !== 0) {
      promptRes = runTargetBin('packages/autopilot/bin/adlc-autopilot.mjs', ['triage', '--prompt-only'], { cwd: repo.dir });
    }
    assert.equal(
      promptRes.status,
      0,
      `adlc-autopilot CLI must support --prompt-only (status=${promptRes.status}, stderr=${promptRes.stderr})`,
    );
    assert.ok(promptRes.stdout.trim().length > 0, 'adlc-autopilot --prompt-only must emit prompt text');
  });

  it('F17 (context-handoff): doctorClear on clean repo does NOT brick loadDenyRecords via empty .deny-store', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f17-doc-' });
    track(repo.dir);

    const doctor = await importTarget('packages/context-handoff/lib/doctor.mjs');
    const deny = await importTarget('packages/context-handoff/lib/deny-marker.mjs');
    const key = generateSyntheticHmacKey();

    const clearRes = doctor.doctorClear(repo.dir, { key, dir: join(repo.dir, '.adlc') });
    assert.equal(clearRes.ok, true, `doctorClear on clean repo should succeed (got ${JSON.stringify(clearRes)})`);

    const loaded = deny.loadDenyRecords(repo.dir);
    assert.equal(
      loaded.ok,
      true,
      `loadDenyRecords must remain healthy after doctorClear on clean repo (got ${JSON.stringify(loaded)})`,
    );
    assert.equal(
      existsSync(join(repo.dir, '.adlc', '.deny-store')),
      false,
      'doctorClear on clean repo must not leave an empty .adlc/.deny-store sentinel behind',
    );
  });

  it('F17 (context-handoff): secret-scrub.mjs strips ADLC_MANIFEST_PRIVATE_KEY', async () => {
    const ss = await importTarget('packages/context-handoff/lib/secret-scrub.mjs');
    const vars = ss.HOOK_SECRET_ENV_VARS ?? [];
    assert.ok(
      vars.includes('ADLC_MANIFEST_PRIVATE_KEY'),
      `HOOK_SECRET_ENV_VARS must include ADLC_MANIFEST_PRIVATE_KEY (got ${JSON.stringify(vars)})`,
    );
  });

  it('F17 (context-handoff): handoff doctor --dir <repo>/.adlc --json emits valid JSON', () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f17-hjson-' });
    track(repo.dir);
    const adlcDir = join(repo.dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });

    const res = runTargetBin('packages/context-handoff/bin/handoff.mjs', ['doctor', '--dir', adlcDir, '--json'], {
      cwd: repo.dir,
    });
    assert.equal(res.status, 0, `handoff doctor --dir <repo>/.adlc --json should exit 0 (stderr=${res.stderr})`);
    let parsed = null;
    assert.doesNotThrow(() => {
      parsed = JSON.parse(res.stdout);
    }, `handoff doctor --json must output valid JSON (got stdout=${JSON.stringify(res.stdout)})`);
    assert.ok(parsed && typeof parsed === 'object', 'parsed JSON must be an object');
  });

  it('F17 (context-handoff): packages/context-handoff/bin/handoff.mjs is split to <= 400 lines', () => {
    const lines = countTargetLines('packages/context-handoff/bin/handoff.mjs');
    assert.ok(lines <= 400, `packages/context-handoff/bin/handoff.mjs must be split to <= 400 lines, got ${lines}`);
  });
});
