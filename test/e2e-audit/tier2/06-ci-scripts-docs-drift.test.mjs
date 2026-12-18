// Tier 2 — Group E: CI Workflows, Scripts, Hygiene & Doc-Drift Boundaries (F20–F24)
// ci.yml canary --ignore-scripts, cross-model-gate.yml refs/pull/ + SHA check,
// release-audit-workflow JS String.replace tokens, release-audit-collect root/stat/flat/TOML,
// check-reviewer-directed-comments # in JS string & URL /* bypass, block-secret-exposure echo/printenv & nested $(),
// gate-liveness --paginate --slurp & .. traversal, toolkit-floor-check win32 PATHEXT/.cmd,
// run-tests >1-level nested discovery, roundtrip-coverage & tmp-fixture-boundary hygiene,
// models-by-phase.md alignment, ticket-authoring.md, package-reference.md, README.md & docs/README.md,
// F24 router-model --audit-rails <file> & Gemini Bash note, adlc-gemini init/docs-visibility, exhaustive plugin adlc-runner scan.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { importTarget, readTargetFile, readTargetJson, targetExists, targetPath } from '../lib/target.mjs';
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

function extractYamlStepContaining(yaml, needleRe) {
  const lines = yaml.split('\n');
  const starts = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*-\s+(?:name|id|uses|run):/.test(lines[i])) starts.push(i);
  }
  for (let idx = 0; idx < starts.length; idx++) {
    const start = starts[idx];
    const end = idx + 1 < starts.length ? starts[idx + 1] : lines.length;
    const block = lines.slice(start, end).join('\n');
    if (needleRe.test(block)) return block;
  }
  return null;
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

    // Positive controls: defines PR_HEAD from event head.sha and has Materialize step checking out ./_pr
    assert.match(wf, /PR_HEAD:\s*\$\{\{\s*github\.event\.pull_request\.head\.sha\s*\}\}/, 'positive control: PR_HEAD defined');
    const stepBlock = extractYamlStepContaining(wf, /\bgit\s+worktree\s+add[^\n#]*\.\/_pr/);
    assert.ok(stepBlock, 'positive control: Materialize step checking out ./_pr must exist');
    const runIdx = stepBlock.search(/^\s*run:\s*/m);
    assert.notEqual(runIdx, -1, 'positive control: Materialize step must have a run: block');
    const runBody = stepBlock.slice(runIdx);

    // (a) Reject bare $PR_HEAD, ${PR_HEAD}, or ${{ github.event.pull_request.head.sha }} on any git fetch
    assert.doesNotMatch(
      wf,
      /\bgit\s+fetch[^\n#]*(?:\$\{?PR_HEAD\}?\b|\$\{\{\s*github\.event\.pull_request\.head\.sha\s*\}\})/,
      'cross-model-gate.yml must NOT fetch bare $PR_HEAD / ${PR_HEAD} SHA directly',
    );

    // (b) Anchor refs/pull/<n>/head directly to git fetch inside the Materialize step
    const fetchMatch = runBody.match(
      /\bgit\s+fetch[^\n#]*refs\/pull\/(?:[^\s"'#:]+|\$\{\{[^}]+\}\})+\/head(?::([^\s"'#]+))?/,
    );
    assert.ok(
      fetchMatch,
      `Materialize step must fetch PR via git fetch ... refs/pull/<n>/head (got:\n${runBody})`,
    );
    const fetchedRefSpec = fetchMatch[1] ?? null;

    // (c) Resolve fetched commit via git rev-parse on FETCH_HEAD or the fetched refs/... / origin/... / $refspec ref
    const isValidRevParseTarget = (target) => {
      if (target === 'FETCH_HEAD' || target.startsWith('refs/')) return true;
      if (target.startsWith('origin/')) return Boolean(fetchedRefSpec && fetchedRefSpec.startsWith('refs/remotes/origin/'));
      if (target.startsWith('$')) {
        const varName = target.replace(/^\$\{?|\}?$/g, '');
        return Boolean(fetchedRefSpec && new RegExp(`\\$\\{?${varName}\\}?`).test(fetchedRefSpec));
      }
      return false;
    };
    const revParseRe = /(?:([A-Za-z_][A-Za-z0-9_]*)\s*=\s*["']?(?:\$\(\s*|`\s*))?\bgit\s+rev-parse(?:\s+-[A-Za-z0-9-]+)*\s+["']?(FETCH_HEAD|refs\/[^\s"'#)`]+|origin\/[^\s"'#)`]+|\$\{?(?!PR_HEAD\b)[A-Za-z_][A-Za-z0-9_]*\}?)(?:\^\{commit\})?["']?/g;
    const validRevParses = [];
    for (const m of runBody.matchAll(revParseRe)) {
      if (isValidRevParseTarget(m[2])) {
        validRevParses.push({ varName: m[1] ?? null, target: m[2] });
      }
    }
    assert.ok(
      validRevParses.length > 0,
      `Materialize step must resolve fetched commit via git rev-parse of FETCH_HEAD or fetched ref:\n${runBody}`,
    );

    // (d) Explicitly compare the rev-parse result against $PR_HEAD / ${PR_HEAD} in the same step
    const prHeadRe = /(?:\$\{?PR_HEAD\}?|\$\{\{\s*github\.event\.pull_request\.head\.sha\s*\}\})/;
    const capturedVars = validRevParses.map((r) => r.varName).filter(Boolean);
    const cmpLine = runBody.split('\n').find((line) => {
      const code = line.replace(/#.*$/, '');
      const hasTest = /(?:\[\[?|\btest\b)/.test(code) && /(?:!=|==|=)/.test(code);
      if (!hasTest || !prHeadRe.test(code)) return false;
      const inlineValid = [...code.matchAll(revParseRe)].some((m) => isValidRevParseTarget(m[2]));
      if (inlineValid) return true;
      return capturedVars.some((v) => new RegExp(`\\$\\{?${v}\\}?\\b`).test(code));
    });
    assert.ok(
      cmpLine,
      `Materialize step must explicitly compare resolved git rev-parse SHA against $PR_HEAD:\n${runBody}`,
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

  it('F21 (block-secret-exposure): blocks echo $ADLC_MANIFEST_KEY, echo "${ADLC_MANIFEST_PRIVATE_KEY}", printenv, and nested $(... $(...) ... .env.local) while allowing SAFE_FORM', async () => {
    const bse = await importTarget('scripts/block-secret-exposure.mjs');

    // Positive controls
    assert.deepEqual(bse.violations(bse.SAFE_FORM), [], 'positive control: SAFE_FORM must be allowed');
    assert.ok(bse.violations('set -x; cat .env.local').length >= 1, 'positive control: set -x + .env.local is blocked');

    // Bug assertions
    for (const cmd of [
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
      `const dirent = (name, isDir) => ({ name, isDirectory: () => isDir, isFile: () => !isDir, isSymbolicLink: () => false });`,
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
      `  const base = norm(p);`,
      `  const entries = tree.get(base);`,
      `  if (!entries) throw Object.assign(new Error('ENOENT: ' + p), { code: 'ENOENT' });`,
      `  if (opts?.recursive) {`,
      `    const out = [];`,
      `    const walk = (dir, relPrefix) => {`,
      `      for (const e of tree.get(dir) ?? []) {`,
      `        const rel = relPrefix ? relPrefix + '/' + e.name : e.name;`,
      `        if (opts.withFileTypes) out.push({ ...e, parentPath: dir, path: dir });`,
      `        else out.push(rel);`,
      `        if (e.isDirectory()) walk(dir + '/' + e.name, rel);`,
      `      }`,
      `    };`,
      `    walk(base, '');`,
      `    return out;`,
      `  }`,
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
    const strippedTmpBound = tmpBoundSrc
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    assert.equal(
      strippedTmpBound.includes('packages/gate-fuzzing/lib/clone.mjs'),
      false,
      'tmp-fixture-boundary.test.mjs must not reference deleted packages/gate-fuzzing/lib/clone.mjs',
    );
    const testStart = strippedTmpBound.search(/test\s*\(\s*['"`][^'"`]*production mkdtempSync[^'"`]*['"`]/i);
    assert.notEqual(testStart, -1, 'expected production mkdtempSync test block in tmp-fixture-boundary.test.mjs');
    const nextTestRel = strippedTmpBound.slice(testStart + 1).search(/\ntest\s*\(/);
    const prodBody = nextTestRel === -1
      ? strippedTmpBound.slice(testStart)
      : strippedTmpBound.slice(testStart, testStart + 1 + nextTestRel);
    const pathRe = /['"`]((?:packages|plugins)\/[^'"`\s$]+\.[cm]?js)['"`]/g;
    const prodPathSet = new Set([...prodBody.matchAll(pathRe)].map((m) => m[1]));
    const refVars = new Set([
      ...[...prodBody.matchAll(/for\s*\(\s*(?:const|let|var)\s+\w+\s+of\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]),
      ...[...prodBody.matchAll(/([A-Za-z_$][\w$]*)\s*\.\s*forEach\s*\(/g)].map((m) => m[1]),
    ]);
    for (const v of refVars) {
      const decl = strippedTmpBound.match(new RegExp(`(?:const|let|var)\\s+${v}\\s*=\\s*\\[([\\s\\S]*?)\\]`));
      if (decl) {
        for (const m of decl[1].matchAll(pathRe)) prodPathSet.add(m[1]);
      }
    }
    const prodPaths = [...prodPathSet];
    assert.ok(prodPaths.length >= 3, `expected >= 3 production file paths in tmp-fixture-boundary.test.mjs (got ${JSON.stringify(prodPaths)})`);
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
    const budgetEntry = doc.match(/^(?:-\s+`budget`:|\|\s*`budget`\s*\|)[\s\S]*?(?=\r?\n(?:-\s|\||#|\r?\n)|(?![\s\S]))/m);
    assert.ok(budgetEntry, 'docs/ticket-authoring.md must retain and document the `budget` schema field');
    assert.match(
      budgetEntry[0],
      /\b(?:token|tokens|numeric|number|integer|positive)\b/i,
      `docs/ticket-authoring.md \`budget\` entry must document numeric token budget (got: ${budgetEntry[0]})`,
    );
    assert.doesNotMatch(
      budgetEntry[0],
      /ADLC tier hint/i,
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

  // ── F24: Router Model, Generated Routers & Plugin Surface Boundaries ──────

  it('F24 (router-model & gen-routers): fixes --audit-rails <file> syntax, drops stale Gemini Bash-not-gated claim, and keeps all 7 committed routers in sync', async () => {
    const genRouters = await importTarget('scripts/router/gen-routers.mjs');
    const { routerModel } = await importTarget('scripts/router/router-model.mjs');
    const generated = genRouters.generateAll();

    // Positive controls: 7 targets generated and byte-identical to committed files on disk
    assert.equal(genRouters.TARGETS.length, 7, `positive control: expected 7 router targets (got ${genRouters.TARGETS.length})`);
    for (const [rel, content] of Object.entries(generated)) {
      assert.equal(
        readTargetFile(rel),
        content,
        `committed router ${rel} must match generateAll() byte-for-byte (run node scripts/router/gen-routers.mjs)`,
      );
    }
    const geminiCommitted = readTargetFile('plugins/adlc-gemini/skills/adlc/SKILL.md');
    assert.match(geminiCommitted, /## Rails in Gemini/, 'positive control: Gemini router documents Rails in Gemini section');

    // Bug assertion 1: --audit-rails takes a required <file> value in both prose and table templates and all 5 rendered routers
    const auditArgRe = /--audit-rails(?:=|\s+)(?!-)(?:<[^>]+>|[A-Za-z0-9._/-]+)/;
    for (const [label, text] of [
      ['routerModel.shared["prose:phases"]', routerModel.shared['prose:phases']],
      ['routerModel.shared["table:rows-rest"]', routerModel.shared['table:rows-rest']],
      ['plugins/adlc-claude-code/skills/adlc/SKILL.md', readTargetFile('plugins/adlc-claude-code/skills/adlc/SKILL.md')],
      ['plugins/adlc-gemini/skills/adlc/SKILL.md', geminiCommitted],
      ['plugins/adlc-copilot/skills/adlc/SKILL.md', readTargetFile('plugins/adlc-copilot/skills/adlc/SKILL.md')],
      ['plugins/adlc-opencode/skill/adlc.md', readTargetFile('plugins/adlc-opencode/skill/adlc.md')],
      ['plugins/adlc-cursor/rules/adlc.mdc', readTargetFile('plugins/adlc-cursor/rules/adlc.mdc')],
    ]) {
      assert.doesNotMatch(text, /\[--audit-rails\]/, `${label} must not write bare [--audit-rails] without <file>`);
      assert.doesNotMatch(text, /--audit-rails\s+--/, `${label} must not follow --audit-rails immediately with another --flag`);
      assert.match(text, auditArgRe, `${label} must document --audit-rails with a file argument (e.g. --audit-rails <file>)`);
    }

    // Bug assertion 2: Gemini P3_BASH_NOTE and committed SKILL.md drop contradictory "Bash is not gated in-session" claim
    const geminiBashSlot = String(routerModel.harnesses?.gemini?.slots?.P3_BASH_NOTE ?? '');
    for (const [label, text] of [
      ['routerModel.harnesses.gemini.slots.P3_BASH_NOTE', geminiBashSlot],
      ['plugins/adlc-gemini/skills/adlc/SKILL.md', geminiCommitted],
    ]) {
      assert.doesNotMatch(text, /Bash is not gated in-session/i, `${label} must not claim Bash is not gated in-session`);
      assert.doesNotMatch(text, /shell can['’]t be reliably parsed/i, `${label} must not claim shell cannot be parsed`);
    }

    // Bug assertion 3: all 7 committed routers drop deleted packages/ticket-prune|ticket-sync & adlc-runner
    const staleRouters = [];
    for (const rel of genRouters.TARGETS) {
      const committed = readTargetFile(rel);
      if (/packages\/ticket-(?:prune|sync)/.test(committed)) staleRouters.push(`${rel}: packages/ticket-prune|sync`);
      if (/\badlc-runner\b/.test(committed)) staleRouters.push(`${rel}: adlc-runner`);
    }
    assert.deepEqual(staleRouters, [], `committed generated routers contain stale refs: ${JSON.stringify(staleRouters)}`);
  });

  it('F24 (adlc-gemini init & docs-visibility): adlc-init.md documents a real published rails-guard-ci CLI and docs-visibility.test.mjs drops its stale @adlc/rails-guard-ci pin', () => {
    const rgPkg = readTargetJson('packages/rails-guard/package.json');
    const initMd = readTargetFile('plugins/adlc-gemini/commands/adlc-init.md');
    const docsVisSrc = readTargetFile('plugins/adlc-gemini/test/docs-visibility.test.mjs');

    // Positive controls & live post-fix consistency invariant:
    // @adlc/rails-guard ships the rails-guard-ci bin, and docs-visibility.test.mjs passes against the target tree
    assert.equal(rgPkg.name, '@adlc/rails-guard', 'positive control: published package is @adlc/rails-guard');
    assert.ok(rgPkg.bin?.['rails-guard-ci'], 'positive control: @adlc/rails-guard exposes rails-guard-ci bin');
    assert.match(initMd, /scripts\/rails-guard-ci\.mjs/, 'positive control: adlc-init.md documents scripts/rails-guard-ci.mjs');
    const visPath = targetPath('plugins/adlc-gemini/test/docs-visibility.test.mjs');
    const visRun = runNode('--test', ['--test-reporter=tap', visPath], { cwd: targetPath() });
    assert.equal(
      visRun.status,
      0,
      `plugins/adlc-gemini/test/docs-visibility.test.mjs must pass in target repo (status=${visRun.status}, stderr=${visRun.stderr})`,
    );
    assert.doesNotMatch(
      visRun.stderr,
      /skipping running files/i,
      `plugins/adlc-gemini/test/docs-visibility.test.mjs must actually execute and not be skipped recursively (stderr=${visRun.stderr})`,
    );
    assert.ok(
      !visRun.stdout.includes(`ok 1 - ${visPath}`),
      `plugins/adlc-gemini/test/docs-visibility.test.mjs must define real tests rather than running as an empty file (stdout=${visRun.stdout})`,
    );
    assert.match(
      visRun.stdout,
      /^# pass [1-9]\d*\r?$/m,
      `plugins/adlc-gemini/test/docs-visibility.test.mjs must execute at least one passing test (stdout=${visRun.stdout})`,
    );
    assert.doesNotMatch(
      visRun.stdout,
      /^# pass 0\r?$/m,
      `plugins/adlc-gemini/test/docs-visibility.test.mjs must not finish with 0 passing tests (stdout=${visRun.stdout})`,
    );
    assert.match(
      visRun.stdout,
      /^# fail 0\r?$/m,
      `plugins/adlc-gemini/test/docs-visibility.test.mjs must report 0 failing tests (stdout=${visRun.stdout})`,
    );

    // Bug assertion 1: adlc-init.md drops nonexistent @adlc/rails-guard-ci AND positively documents a real published invocation
    assert.doesNotMatch(initMd, /@adlc\/rails-guard-ci/, 'adlc-init.md must drop nonexistent @adlc/rails-guard-ci');
    assert.match(
      initMd,
      /(?:adlc\s+rails-guard-ci|@adlc\/rails-guard(?!-ci)\b|@adlc\/cli[^\n`]*rails-guard-ci|(?<![/@\w-])rails-guard-ci\s+--)/,
      'adlc-init.md must positively document a real published rails-guard-ci CLI invocation (e.g. adlc rails-guard-ci or npx -p @adlc/rails-guard rails-guard-ci)',
    );

    // Bug assertion 2: docs-visibility.test.mjs drops positive assert.match pin on @adlc/rails-guard-ci
    // (permits M6 to add an assert.doesNotMatch regression guard without false-RED)
    assert.doesNotMatch(
      docsVisSrc,
      /assert\.match\s*\(\s*(?:\((?:\([^()]*\)|[^()])*\)|[^,()])+,\s*(?:\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\[\\\n])*@adlc(?:\\\/|\[\/\])rails-guard-ci(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\[\\\n])*\/|(?:new\s+)?RegExp\s*\(\s*(?:'[^'\n]*@adlc\\{0,2}\/rails-guard-ci[^'\n]*'|"[^"\n]*@adlc\\{0,2}\/rails-guard-ci[^'\n]*"|`[^`\n]*@adlc\\{0,2}\/rails-guard-ci[^`\n]*`))/,
      'plugins/adlc-gemini/test/docs-visibility.test.mjs must drop its stale assert.match pin on nonexistent @adlc/rails-guard-ci',
    );
  });

  it('F24 (plugin commands & skills): exhaustive scan drops single-line and line-wrapped unlinked "adlc-runner <subcmd>" and documents "adlc <subcmd>" across all harness commands', () => {
    const collectMarkdown = (dir, out = []) => {
      if (!targetExists(dir)) return out;
      const walk = (absDir, relPrefix) => {
        for (const ent of readdirSync(absDir, { withFileTypes: true })) {
          if (ent.name === 'node_modules' || ent.name === '.git') continue;
          const rel = `${relPrefix}/${ent.name}`;
          const abs = join(absDir, ent.name);
          if (ent.isDirectory()) walk(abs, rel);
          else if (ent.name.endsWith('.md') || ent.name.endsWith('.mdc')) out.push(rel);
        }
      };
      walk(targetPath(dir), dir);
      return out;
    };

    const allMd = [...collectMarkdown('plugins'), ...collectMarkdown('skills')];
    assert.ok(allMd.length >= 30, `positive control: expected >= 30 plugin/skill markdown files (got ${allMd.length})`);

    // Positive control: Copilot skills already use canonical `adlc run p0` / `adlc run p1`
    const copilotTicket = readTargetFile('plugins/adlc-copilot/skills/adlc-ticket/SKILL.md');
    const copilotRouter = readTargetFile('plugins/adlc-copilot/skills/adlc/SKILL.md');
    assert.match(copilotTicket, /\badlc\s+run\s+p0\b/, 'positive control: copilot ticket skill uses adlc run p0');
    assert.match(copilotRouter, /\badlc\s+run\s+p1\b/, 'positive control: copilot router skill uses adlc run p1');

    // Bug assertion 1: zero single-line or line-wrapped `adlc-runner <run|accept|triage|simplify>` across ALL plugins/ & skills/ markdown
    const stale = [];
    for (const rel of allMd) {
      if (/\badlc-runner\s+(?:run|accept|triage|simplify)\b/.test(readTargetFile(rel))) {
        stale.push(rel);
      }
    }
    assert.deepEqual(
      stale,
      [],
      `all plugin commands/skills/rules must replace unlinked "adlc-runner <subcmd>" (including line-wrapped forms) with "adlc <subcmd>" (stale: ${JSON.stringify(stale)})`,
    );

    // Bug assertion 2 (anti-cheat): the 8 command files missed by Tier 1 positively document canonical `adlc <subcmd>`
    const expectedReplacements = [
      ['plugins/adlc-claude-code/commands/adlc-ticket.md', /\badlc\s+run\s+p0\b/],
      ['plugins/adlc-claude-code/commands/adlc-approve-spec.md', /\badlc\s+run\s+p1\b/],
      ['plugins/adlc-claude-code/commands/adlc-approve-spec.md', /\badlc\s+accept\b/],
      ['plugins/adlc-cursor/command/adlc-ticket.md', /\badlc\s+run\s+p0\b/],
      ['plugins/adlc-cursor/command/adlc-approve-spec.md', /\badlc\s+accept\b/],
      ['plugins/adlc-cursor/command/adlc-verify-build.md', /\badlc\s+run\s+p4\b/],
      ['plugins/adlc-opencode/command/adlc-ticket.md', /\badlc\s+run\s+p0\b/],
      ['plugins/adlc-opencode/command/adlc-verify-build.md', /\badlc\s+run\s+p4\b/],
      ['plugins/adlc-opencode/command/adlc-prosecute.md', /\badlc\s+run\s+p5\b/],
    ];
    const missingCanonical = [];
    for (const [rel, re] of expectedReplacements) {
      if (!re.test(readTargetFile(rel))) missingCanonical.push(`${rel} missing ${re}`);
    }
    assert.deepEqual(
      missingCanonical,
      [],
      `remediated plugin commands must retain canonical "adlc <subcmd>" guidance:\n${missingCanonical.join('\n')}`,
    );
  });
});
