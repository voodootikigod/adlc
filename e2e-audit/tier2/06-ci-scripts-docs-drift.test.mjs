// Tier 2 — Group E: CI Workflows, Scripts, Hygiene & Doc-Drift Boundaries (F20–F24)
// ci.yml canary --ignore-scripts, cross-model-gate.yml refs/pull/ + SHA check,
// release-audit-workflow JS String.replace tokens, release-audit-collect root/stat/flat/TOML,
// check-reviewer-directed-comments # in JS string & URL /* bypass, block-secret-exposure nested $() & direct reads,
// gate-liveness --paginate --slurp & .. traversal, toolkit-floor-check win32 PATHEXT/.cmd,
// run-tests >1-level nested discovery, roundtrip-coverage & tmp-fixture-boundary hygiene,
// models-by-phase.md alignment, ticket-authoring.md, package-reference.md, README.md & docs/README.md.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { importTarget, readTargetFile, targetExists, targetPath } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir } from '../lib/git-repo.mjs';
import { runNode, runTargetBin } from '../lib/proc.mjs';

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

function extractYamlJobBlock(yaml, jobName) {
  const lines = yaml.split('\n');
  const headerRe = new RegExp(`^  ${jobName}:\\s*$`);
  const start = lines.findIndex((l) => headerRe.test(l));
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^  [A-Za-z0-9_-]+:\s*$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

describe('Tier 2 — F20–F24: CI Workflows, Scripts, Repo Hygiene & Documentation Drift', () => {
  // ── F20: CI Workflow Hardening Boundaries ─────────────────────────────────

  it('F20 (ci.yml): opencode-live-latest and codex-live-latest canary jobs pass --ignore-scripts to npm install', () => {
    const ciYml = readTargetFile('.github/workflows/ci.yml');

    for (const jobName of ['opencode-live-latest', 'codex-live-latest']) {
      const block = extractYamlJobBlock(ciYml, jobName);
      assert.ok(block, `positive control: ci.yml must define ${jobName} job`);

      const workspaceInstalls = block
        .split('\n')
        .filter((line) => !/^\s*#/.test(line))
        .filter((line) => /\bnpm\s+(?:ci|install)\b/.test(line) && !/\bnpm\s+install\s+-g\b/.test(line));
      assert.ok(
        workspaceInstalls.length > 0,
        `positive control: ${jobName} must contain a workspace npm ci/install step`,
      );

      for (const line of workspaceInstalls) {
        assert.match(
          line,
          /--ignore-scripts/,
          `${jobName} workspace install must pass --ignore-scripts (got: ${line.trim()})`,
        );
      }
    }
  });

  it('F20 (cross-model-gate.yml): replaces bare $PR_HEAD fetch with refs/pull/ fetch and verifies fetched SHA against PR_HEAD', () => {
    const raw = readTargetFile('.github/workflows/cross-model-gate.yml');
    const wf = raw
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');

    // Positive controls: defines PR_HEAD from event head.sha and checks out PR tree into ./_pr
    assert.match(wf, /PR_HEAD:\s*\$\{\{\s*github\.event\.pull_request\.head\.sha\s*\}\}/, 'positive control: PR_HEAD defined');
    assert.match(wf, /\.\/_pr/, 'positive control: checks out PR into ./_pr');

    // Bug assertions
    assert.doesNotMatch(
      wf,
      /git\s+fetch[^\n]*origin\s+["']?\$PR_HEAD\b/,
      'cross-model-gate.yml must NOT fetch bare $PR_HEAD SHA directly',
    );
    assert.match(wf, /refs\/pull\//, 'cross-model-gate.yml must fetch via refs/pull/<n>/head');
    assert.match(
      wf,
      /rev-parse\s+FETCH_HEAD|FETCH_HEAD.*PR_HEAD|PR_HEAD.*FETCH_HEAD/s,
      'cross-model-gate.yml must verify FETCH_HEAD matches $PR_HEAD',
    );
  });

  // ── F21: Scripts & Repo Hygiene Boundaries ────────────────────────────────

  it('F21 (release-audit-workflow): preserves all JS String.replace tokens ($&, $\', $`, $$, $1) and emits executable JS with exact INPUT_DOC', async () => {
    const rawMod = await importTarget('scripts/release-audit-workflow.mjs');
    const template = `export const meta = { id: "t" };\n${rawMod.INPUT_MARKER}\nexport const out = INPUT_DOC;\n`;

    const evalBuilt = (built) => {
      const runnable = `${built.replace(/\bexport\s+/g, '')}\n;({ meta, out })`;
      return vm.runInNewContext(runnable);
    };

    // Positive control: plain title round-trips into executable JS
    const plainBuilt = rawMod.buildScript({ issues: [{ title: 'Fix bug 123' }] }, template);
    assert.equal(evalBuilt(plainBuilt).out.issues[0].title, 'Fix bug 123', 'positive control: plain title round-trip');

    // Bug assertion: all JS String.prototype.replace special tokens + script breakout chars round-trip losslessly
    const trickyTitle = "Fix $& and $' and $` and $$ and $1 and </script> \u2028\u2029";
    const built = rawMod.buildScript({ issues: [{ title: trickyTitle }] }, template);
    assert.equal(built.includes(rawMod.INPUT_MARKER), false, 'INPUT_MARKER must not remain in generated script');
    const evalRes = evalBuilt(built);
    assert.equal(
      evalRes.out.issues[0].title,
      trickyTitle,
      `tricky title must survive buildScript byte-for-byte (got ${JSON.stringify(evalRes.out.issues[0].title)})`,
    );
  });

  it('F21 (release-audit-collect): honors custom root cwd and stat injection and discovers flat plugin.json & *-plugin.toml manifests', async () => {
    const col = await importTarget('scripts/release-audit-collect.mjs');
    const d = track(makeTempDir('adlc-e2e-t2-f21-rac-'));

    const write = (rel, body) => {
      const abs = join(d, rel);
      mkdirSync(join(abs, '..'), { recursive: true });
      writeFileSync(abs, body, 'utf8');
    };
    write('plugins/adlc-nested/.claude-plugin/plugin.json', JSON.stringify({ name: 'adlc-nested', version: '1.0.0' }));
    write('plugins/adlc-nested/index.mjs', 'export const ok = 1;\n');
    write('plugins/adlc-flat/plugin.json', JSON.stringify({ name: 'adlc-flat', version: '1.0.0' }));
    write('plugins/adlc-flat/index.mjs', 'export const ok = 1;\n');
    write('plugins/adlc-toml/custom-plugin.toml', 'name = "adlc-toml"\nversion = "1.0.0"\n');
    write('plugins/adlc-toml/index.mjs', 'export const ok = 1;\n');

    // Positive control: nested .claude-plugin/plugin.json unit is discovered
    const posIds = col.discoverUnits({ root: d }).map((u) => u.id);
    assert.ok(posIds.includes('plugin:adlc-nested'), `positive control: discovers nested plugin (got ${JSON.stringify(posIds)})`);

    // Bug assertion 1: injected stat is used, and flat plugin.json + *-plugin.toml units are discovered
    let statCalls = 0;
    const units = col.discoverUnits({
      root: d,
      stat: (p) => {
        statCalls += 1;
        return statSync(p);
      },
    });
    const ids = units.map((u) => u.id);
    assert.ok(statCalls > 0, `discoverUnits must honor injected stat (statCalls=${statCalls})`);
    assert.ok(ids.includes('plugin:adlc-flat'), `discoverUnits must discover flat plugin.json (got ${JSON.stringify(ids)})`);
    assert.ok(ids.includes('plugin:adlc-toml'), `discoverUnits must discover *-plugin.toml (got ${JSON.stringify(ids)})`);

    // Bug assertion 2: probes() passes opts.cwd === root on every git call
    const cwds = [];
    await col.probes('1.0.0', {
      root: d,
      run: (_cmd, _args, opts) => {
        cwds.push(opts?.cwd);
        return 'main';
      },
      loadRelease: async () => ({
        findVersionDrift: () => [],
        findPublishMetadataProblems: () => [],
        hostDiscoveryNearMisses: () => [],
        publishTargets: () => [],
      }),
    });
    assert.ok(cwds.length >= 4, `expected >= 4 git probe calls (got ${cwds.length})`);
    assert.ok(
      cwds.every((c) => c === d),
      `every git probe call must run in custom root "${d}" (got ${JSON.stringify(cwds)})`,
    );
  });

  it('F21 (check-reviewer-directed-comments): catches multi-line /* dismissal after # inside JS string literal and after URL containing /*', () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f21-rdc-',
      initialFiles: {
        'src/a.mjs': 'export const init = 1;\n',
        'src/b.sh': '#!/usr/bin/env sh\necho hi\n',
      },
    });
    track(repo.dir);
    const baseSha = repo.headSha();

    // Positive control: shell # reviewer dismissal exits 2
    repo.writeFile('src/b.sh', '#!/usr/bin/env sh\n# round 2 finding: not a defect, already accepted\necho hi\n');
    const posRes = runTargetBin('scripts/check-reviewer-directed-comments.mjs', [baseSha], { cwd: repo.dir });
    assert.equal(posRes.status, 2, `positive control: shell # dismissal must exit 2 (got ${posRes.status})`);
    repo.writeFile('src/b.sh', '#!/usr/bin/env sh\necho hi\n');

    // Bug assertion 1: # inside JS string literal must NOT hide following /* ... */ dismissal
    repo.writeFile(
      'src/a.mjs',
      'export const color = "#ff0000"; /* round 3 finding\n   not a defect, already accepted */\n',
    );
    const hashRes = runTargetBin('scripts/check-reviewer-directed-comments.mjs', [baseSha], { cwd: repo.dir });
    assert.equal(
      hashRes.status,
      2,
      `multi-line /* dismissal after "#" inside JS string must exit 2 (got status=${hashRes.status}, stdout=${hashRes.stdout})`,
    );

    // Bug assertion 2: URL containing /* inside JS string must NOT hide following /* ... */ dismissal
    repo.writeFile(
      'src/a.mjs',
      'export const u = "https://example.com/*"; /* round 4 finding\n   not a defect, already accepted */\n',
    );
    const urlRes = runTargetBin('scripts/check-reviewer-directed-comments.mjs', [baseSha], { cwd: repo.dir });
    assert.equal(
      urlRes.status,
      2,
      `multi-line /* dismissal after URL "https://example.com/*" must exit 2 (got status=${urlRes.status}, stdout=${urlRes.stdout})`,
    );
  });

  it('F21 (block-secret-exposure): blocks direct .env.local read, echo $ADLC_MANIFEST_KEY, printenv, and nested $(... $(...) ... .env.local) while allowing SAFE_FORM', async () => {
    const bse = await importTarget('scripts/block-secret-exposure.mjs');

    // Positive controls
    assert.deepEqual(bse.violations(bse.SAFE_FORM), [], 'positive control: SAFE_FORM must be allowed');
    assert.ok(bse.violations('set -x; cat .env.local').length >= 1, 'positive control: set -x + .env.local is blocked');

    // Bug assertions
    for (const cmd of [
      'cat .env.local',
      'echo $ADLC_MANIFEST_KEY',
      'echo "${ADLC_MANIFEST_PRIVATE_KEY}"',
      'printenv ADLC_MANIFEST_KEY',
      'echo $(echo $(true); cat .env.local)',
    ]) {
      const found = bse.violations(cmd);
      assert.ok(found.length > 0, `block-secret-exposure must block "${cmd}" (got 0 violations)`);
    }
  });

  it('F21 (gate-liveness): passes --paginate --slurp to gh api and rejects .. path traversal in --repo', async () => {
    const gl = await importTarget('scripts/gate-liveness.mjs');
    const gatesFixture = () => ({
      branch: 'main',
      pullRequestReview: 'none',
      integrationId: 15368,
      workflows: {
        '.github/workflows/ci.yml': {
          'rails-guard': { blocking: true, contexts: ['rails-guard'] },
        },
      },
    });
    const fakeRulesJson = JSON.stringify([
      {
        type: 'required_status_checks',
        parameters: {
          required_status_checks: [{ context: 'rails-guard', integration_id: 15368 }],
        },
      },
    ]);

    const seenArgs = [];
    const runGh = (args) => {
      seenArgs.push(args);
      return { ok: true, stdout: fakeRulesJson, stderr: '' };
    };

    // Positive controls: valid --repo exits 0, traversal in --branch exits 1 without calling gh
    const posOk = gl.main(['--repo', 'owner/repo'], {
      readGates: gatesFixture,
      runGh,
      stdout: () => {},
      stderr: () => {},
    });
    assert.equal(posOk, 0, `positive control: valid --repo returns 0 (got ${posOk})`);

    let ghCalledOnBadBranch = false;
    const posBadBranch = gl.main(['--branch', 'main/../evil'], {
      readGates: gatesFixture,
      runGh: () => { ghCalledOnBadBranch = true; return { ok: true, stdout: '[]', stderr: '' }; },
      stdout: () => {},
      stderr: () => {},
    });
    assert.equal(posBadBranch, 1, 'positive control: --branch with .. exits 1');
    assert.equal(ghCalledOnBadBranch, false, 'positive control: --branch with .. does not invoke gh');

    // Bug assertion 1: gh api call includes --paginate and --slurp
    assert.ok(seenArgs.length >= 1, 'runGh must have been called');
    assert.ok(
      seenArgs[0].includes('--paginate') && seenArgs[0].includes('--slurp'),
      `runGh must pass --paginate and --slurp (got ${JSON.stringify(seenArgs[0])})`,
    );

    // Bug assertion 2: .. traversal in --repo exits 1 WITHOUT calling runGh
    for (const badRepo of ['../evil', 'owner/..']) {
      let called = false;
      const code = gl.main(['--repo', badRepo], {
        readGates: gatesFixture,
        runGh: () => { called = true; return { ok: true, stdout: '[]', stderr: '' }; },
        stdout: () => {},
        stderr: () => {},
      });
      assert.equal(code, 1, `invalid --repo "${badRepo}" must exit 1 (got ${code})`);
      assert.equal(called, false, `invalid --repo "${badRepo}" must NOT invoke gh`);
    }
  });

  it('F21 (toolkit-floor-check): resolves Windows PATHEXT/.cmd standalone writer shims on win32 platform boundary', () => {
    const root = track(makeTempDir('adlc-e2e-t2-f21-win-repo-'));
    mkdirSync(join(root, '.adlc', 'manifest.d'), { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(
      join(root, '.adlc', 'manifest.d', '.store.json'),
      JSON.stringify({ format: 'adlc-manifest-segments', version: 1, auth: 'keyed' }),
      'utf8',
    );
    writeFileSync(
      join(root, 'scripts', 'toolkit-floor.json'),
      JSON.stringify({ minToolkit: '1.12.0', reason: 'segmented manifest support' }),
      'utf8',
    );

    const makeWinPrefix = (prefixName, version) => {
      const p = track(makeTempDir(prefixName));
      const cmdShim = join(p, 'gate-manifest.cmd');
      writeFileSync(cmdShim, '@echo off\r\nnode "%~dp0\\node_modules\\@adlc\\gate-manifest\\bin\\gate-manifest.mjs" %*\r\n', 'utf8');
      chmodSync(cmdShim, 0o755);
      const pkgDir = join(p, 'node_modules', '@adlc', 'gate-manifest');
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: '@adlc/gate-manifest', version }), 'utf8');
      return p;
    };

    const winOk = makeWinPrefix('adlc-e2e-t2-f21-winok-', '1.13.0');
    const winStale = makeWinPrefix('adlc-e2e-t2-f21-winstale-', '1.8.0');

    const floorUrl = pathToFileURL(targetPath('scripts/toolkit-floor-check.mjs')).href;
    const probeScript = [
      `Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });`,
      `process.env.PATHEXT = '.COM;.EXE;.BAT;.CMD;.cmd';`,
      `const { checkGlobal } = await import(${JSON.stringify(floorUrl)});`,
      `const enoent = () => ({ error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }), status: null, stdout: '', stderr: '' });`,
      `const okRes = checkGlobal(${JSON.stringify(root)}, { run: enoent, pathValue: ${JSON.stringify(winOk)} });`,
      `const staleRes = checkGlobal(${JSON.stringify(root)}, { run: enoent, pathValue: ${JSON.stringify(winStale)} });`,
      `process.stdout.write(JSON.stringify({ okRes, staleRes }) + '\\n');`,
    ].join('\n');

    const res = runNode('-e', [probeScript], { cwd: root, nodeArgs: ['--input-type=module'] });
    assert.equal(res.status, 0, `probe exited cleanly (stderr=${res.stderr})`);
    const { okRes, staleRes } = JSON.parse(res.stdout);

    // Positive control: 1.13.0 .cmd shim passes floor
    assert.equal(okRes.ok, true, `positive control: 1.13.0 shim passes floor (got ${JSON.stringify(okRes)})`);

    // Bug assertion: 1.8.0 .cmd shim must be detected via PATHEXT and fail floor
    assert.equal(staleRes.ok, false, `stale 1.8.0 gate-manifest.cmd must fail toolkit floor on win32 (got ${JSON.stringify(staleRes)})`);
    assert.match(String(staleRes.message ?? ''), /gate-manifest|1\.8\.0/i, `failure message must cite gate-manifest/1.8.0 (got ${JSON.stringify(staleRes)})`);
  });

  it('F21 (run-tests): packageSegments discovers >1-level nested test directories (packages/demo/test/a/b/c.test.mjs)', () => {
    const rtUrl = pathToFileURL(targetPath('scripts/run-tests.mjs')).href;
    const probeScript = [
      `const rt = await import(${JSON.stringify(rtUrl)});`,
      `const dirent = (name, isDir) => ({ name, isDirectory: () => isDir });`,
      `const tree = new Map([`,
      `  ['packages', [dirent('demo', true)]],`,
      `  ['packages/demo/test', [dirent('one', true), dirent('a', true)]],`,
      `  ['packages/demo/test/one', [dirent('top.test.mjs', false)]],`,
      `  ['packages/demo/test/a', [dirent('b', true)]],`,
      `  ['packages/demo/test/a/b', [dirent('c.test.mjs', false)]],`,
      `]);`,
      `const norm = (p) => String(p).replaceAll('\\\\', '/').replace(/\\/+$/, '');`,
      `const exists = (p) => tree.has(norm(p));`,
      `const readDir = (p, opts) => {`,
      `  const entries = tree.get(norm(p));`,
      `  if (!entries) throw Object.assign(new Error('ENOENT: ' + p), { code: 'ENOENT' });`,
      `  return opts?.withFileTypes ? entries : entries.map((e) => e.name);`,
      `};`,
      `const segments = rt.packageSegments({ existsSync: exists, readdirSync: readDir });`,
      `process.stdout.write(JSON.stringify(segments.map(([, cmd]) => cmd)) + '\\n');`,
    ].join('\n');

    // Run in target root cwd because scripts/run-tests.mjs evaluates top-level SEGMENTS at import time
    const res = runNode('-e', [probeScript], { cwd: targetPath(), nodeArgs: ['--input-type=module'] });
    assert.equal(res.status, 0, `run-tests probe exited cleanly (stderr=${res.stderr})`);
    const cmds = JSON.parse(res.stdout);

    // Positive control: 1-level nested directory is discovered
    assert.ok(
      cmds.some((c) => /packages\/demo\/test\/one/.test(c)),
      `positive control: 1-level packages/demo/test/one must be discovered (got ${JSON.stringify(cmds)})`,
    );

    // Bug assertion: 2+-level nested packages/demo/test/a/b/c.test.mjs must also be discovered
    assert.ok(
      cmds.some((c) => /packages\/demo\/test\/a\/b/.test(c)),
      `packageSegments must discover >1-level nested packages/demo/test/a/b (got ${JSON.stringify(cmds)})`,
    );
  });

  it('F21 (test hygiene): roundtrip-coverage detects nested tests & sharded writers, and tmp-fixture-boundary drops deleted gate-fuzzing path', () => {
    // Part A: import roundtrip-coverage.test.mjs inside isolated child process + process.exit(0) so node:test never collides
    const d = track(makeTempDir('adlc-e2e-t2-f21-rt-'));
    mkdirSync(join(d, 'pkg-flat', 'test'), { recursive: true });
    writeFileSync(
      join(d, 'pkg-flat', 'test', 'rt.test.mjs'),
      `import { execFileSync } from 'node:child_process';\nexecFileSync('node', ['scripts/rails-guard-ci.mjs']);\n`,
      'utf8',
    );
    mkdirSync(join(d, 'pkg-nested', 'test', 'sub'), { recursive: true });
    writeFileSync(
      join(d, 'pkg-nested', 'test', 'sub', 'rt.test.mjs'),
      `import { execFileSync } from 'node:child_process';\nexecFileSync('node', ['scripts/rails-guard-ci.mjs']);\n`,
      'utf8',
    );

    const rtUrl = pathToFileURL(targetPath('scripts/test/roundtrip-coverage.test.mjs')).href;
    const probeCode = [
      `const m = await import(${JSON.stringify(rtUrl)});`,
      `const legacyWriter = m.isTicketsWriterSource("writeFileSync('.adlc/tickets.json', JSON.stringify({ tickets }));");`,
      `const shardedWriter = m.isTicketsWriterSource("writeFileSync('.adlc/tickets/t1.json', JSON.stringify(ticket));");`,
      `const flatFound = m.packageHasRailsGuardRoundTrip(${JSON.stringify(join(d, 'pkg-flat'))});`,
      `const nestedFound = m.packageHasRailsGuardRoundTrip(${JSON.stringify(join(d, 'pkg-nested'))});`,
      `process.stdout.write('RESULT:' + JSON.stringify({ legacyWriter, shardedWriter, flatFound, nestedFound }) + '\\n');`,
      `process.exit(0);`,
    ].join('\n');

    const res = runNode('-e', [probeCode], { cwd: d, nodeArgs: ['--input-type=module'] });
    assert.equal(res.status, 0, `isolated roundtrip-coverage probe exited cleanly (stderr=${res.stderr})`);
    const resultLine = res.stdout.split('\n').find((l) => l.startsWith('RESULT:'));
    assert.ok(resultLine, `expected RESULT: line in probe output (got ${res.stdout})`);
    const probed = JSON.parse(resultLine.slice('RESULT:'.length));

    // Positive controls
    assert.equal(probed.legacyWriter, true, 'positive control: legacy .adlc/tickets.json writer detected');
    assert.equal(probed.flatFound, true, 'positive control: flat test/rt.test.mjs roundtrip detected');

    // Part B positive control
    const tmpBoundSrc = readTargetFile('scripts/test/tmp-fixture-boundary.test.mjs');
    assert.equal(targetExists('packages/tickets/lib/edit.mjs'), true, 'positive control: packages/tickets/lib/edit.mjs exists');

    // Bug assertions Part A
    assert.equal(probed.shardedWriter, true, 'roundtrip-coverage must detect sharded .adlc/tickets/<id>.json writers');
    assert.equal(probed.nestedFound, true, 'roundtrip-coverage must detect nested test/sub/rt.test.mjs roundtrip tests');

    // Bug assertions Part B: tmp-fixture-boundary drops deleted packages/gate-fuzzing/lib/clone.mjs and every listed path exists
    assert.equal(
      tmpBoundSrc.includes('packages/gate-fuzzing/lib/clone.mjs'),
      false,
      'tmp-fixture-boundary.test.mjs must not reference deleted packages/gate-fuzzing/lib/clone.mjs',
    );
    const prodBlock = tmpBoundSrc.match(/for\s*\(\s*const\s+production\s+of\s*\[([\s\S]*?)\]\s*\)/);
    assert.ok(prodBlock, 'expected for (const production of [...]) block in tmp-fixture-boundary.test.mjs');
    const prodPaths = [...prodBlock[1].matchAll(/['"](packages\/[^'"]+)['"]/g)].map((m) => m[1]);
    assert.ok(prodPaths.length > 0, 'expected production paths inside tmp-fixture-boundary.test.mjs');
    for (const p of prodPaths) {
      assert.equal(targetExists(p), true, `listed production fixture path must exist on disk: ${p}`);
    }
  });

  // ── F22–F23: Documentation & Reference Alignment Boundaries ───────────────

  it('F22 (docs/models-by-phase.md): aligns default Anthropic model IDs with packages/core/lib/llm.mjs and cli-providers.mjs', async () => {
    const llm = await importTarget('packages/core/lib/llm.mjs');
    const cliProv = await importTarget('packages/core/lib/cli-providers.mjs');
    const modelsMd = readTargetFile('docs/models-by-phase.md');

    const anth = llm.detectProvider({ ANTHROPIC_API_KEY: 'test-key' }, 'anthropic');

    // Positive control: cheap tier matches across llm.mjs, cli-providers.mjs, and docs/models-by-phase.md
    const cheapId = llm.resolveModel(anth, { tier: 'cheap' }, {});
    assert.equal(cliProv.CLAUDE_CLI_MODELS.cheap, cheapId, 'positive control: cheap matches CLAUDE_CLI_MODELS');
    assert.equal(modelsMd.includes(cheapId), true, `positive control: docs/models-by-phase.md mentions cheap model ${cheapId}`);

    // Bug assertions: all three tiers align across llm.mjs, cli-providers.mjs, and docs/models-by-phase.md
    for (const tier of ['cheap', 'mid', 'frontier']) {
      const id = llm.resolveModel(anth, { tier }, {});
      assert.equal(
        cliProv.CLAUDE_CLI_MODELS[tier],
        id,
        `CLAUDE_CLI_MODELS.${tier} (${cliProv.CLAUDE_CLI_MODELS[tier]}) must match llm.mjs resolveModel (${id})`,
      );
      assert.equal(
        modelsMd.includes(id),
        true,
        `docs/models-by-phase.md must document active ${tier} model ID "${id}"`,
      );
    }
  });

  it('F23 (docs/ticket-authoring.md): documents ULID ticket IDs, numeric token budget, and drops deleted @adlc/ticket-sync package', () => {
    const doc = readTargetFile('docs/ticket-authoring.md');

    // Positive control: documents sharded .adlc/tickets/ store
    assert.match(doc, /\.adlc\/tickets\//, 'positive control: documents .adlc/tickets/ sharded store');

    // Bug assertions
    assert.match(doc, /ULID|T-<ULID>|T-01/i, 'docs/ticket-authoring.md must document ULID ticket IDs');
    assert.doesNotMatch(
      doc,
      /`budget`:\s*ADLC tier hint/i,
      'docs/ticket-authoring.md must not misdocument numeric token budget as an ADLC tier hint',
    );
    assert.doesNotMatch(doc, /@adlc\/ticket-sync/, 'docs/ticket-authoring.md must not cite deleted @adlc/ticket-sync package');
  });

  it('F23 (docs/package-reference.md): documents rails-guard-ci binary and lists @adlc/hook-engine in Shared foundation', () => {
    const doc = readTargetFile('docs/package-reference.md');

    // Positive controls: table contains @adlc/rails-guard and @adlc/hook-engine
    assert.match(doc, /\|\s*`@adlc\/rails-guard`\s*\|/, 'positive control: @adlc/rails-guard row exists');
    assert.match(doc, /\|\s*`@adlc\/hook-engine`\s*\|/, 'positive control: @adlc/hook-engine row exists');

    // Bug assertions
    assert.match(
      doc,
      /\|\s*`@adlc\/rails-guard`[^\n]*rails-guard-ci/,
      'docs/package-reference.md @adlc/rails-guard row must document rails-guard-ci binary',
    );
    const cmdFormsIdx = doc.indexOf('## Command forms');
    const pkgGroupsIdx = doc.indexOf('## Package groups');
    assert.ok(cmdFormsIdx !== -1 && pkgGroupsIdx > cmdFormsIdx, 'expected ## Command forms and ## Package groups sections');
    const cmdFormsSection = doc.slice(cmdFormsIdx, pkgGroupsIdx);
    assert.match(cmdFormsSection, /rails-guard-ci/, '## Command forms must include rails-guard-ci');

    const sharedSectionMatch = doc.slice(pkgGroupsIdx).match(/Shared foundation:\s*([\s\S]*?)(?:\n\n|\n[A-Z]|$)/);
    assert.ok(sharedSectionMatch, 'expected Shared foundation list under ## Package groups');
    assert.match(
      sharedSectionMatch[1],
      /@adlc\/hook-engine/,
      `Shared foundation must list @adlc/hook-engine (got:\n${sharedSectionMatch[1]})`,
    );
  });

  it('F23 (README.md & docs/README.md): README covers adlc-herdr, skills/, and .cursor-plugin/ and docs/README.md lists >= 18 ADRs', () => {
    const rootReadme = readTargetFile('README.md');
    const docsReadme = readTargetFile('docs/README.md');

    // Positive controls
    assert.match(rootReadme, /docs\/integrations\/codex\.md/, 'positive control: README links integration guides');
    assert.match(docsReadme, /## Architecture decision records/, 'positive control: docs/README.md has ADR section');
    assert.match(docsReadme, /\.\/adr\/0001-/, 'positive control: docs/README.md links ADR 0001');

    // Bug assertions
    assert.match(rootReadme, /adlc-herdr|docs\/integrations\/herdr/i, 'README.md must cover adlc-herdr / herdr integration');
    assert.match(rootReadme, /(?<![./\w-])skills\//, 'README.md must cover top-level skills/ directory in Project layout');
    assert.match(rootReadme, /\.cursor-plugin\//, 'README.md must cover .cursor-plugin/');

    const adrLinks = new Set([...docsReadme.matchAll(/\.\/adr\/(\d{4}-[^)\s]+\.md)/g)].map((m) => m[1]));
    assert.ok(
      adrLinks.size >= 18,
      `docs/README.md must list at least 18 distinct ADRs (currently lists ${adrLinks.size}: ${[...adrLinks].join(', ')})`,
    );
  });
});
