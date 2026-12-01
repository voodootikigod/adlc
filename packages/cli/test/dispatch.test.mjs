import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { classifyPackageJson, findPackageJsonUpward, notInstalledMessage, packageJsonFromEntry, packageJsonPath, resolveBin, resolveBinDiagnostic, resolvePackageBinDiagnostic, resolveRunnerBin } from '../lib/dispatch.mjs';
import { isTool, suggest, TOOLS } from '../lib/registry.mjs';
import { renderHelp } from '../lib/help.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'adlc.mjs');

function runAdlc(args, options = {}) {
  try {
    const stdout = execFileSync(process.execPath, [BIN, ...args], {
      encoding: 'utf8',
      cwd: options.cwd,
      input: options.input,
      stderr: 'pipe',
    });
    return { code: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      code: err.status ?? 1,
      stdout: err.stdout?.toString() ?? '',
      stderr: err.stderr?.toString() ?? '',
    };
  }
}

function withTempSpec(contents, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-cli-'));
  try {
    const path = join(dir, 'spec.md');
    writeFileSync(path, contents);
    return fn(path, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('registry exposes the suite tools and omits internal packages', () => {
  // 32 as of decision's registration — bump deliberately when a tool is
  // intentionally added/removed from the registry.
  assert.equal(TOOLS.length, 32);
  assert.equal(isTool('decision'), true);
  assert.equal(isTool('autopilot'), true);
  assert.equal(isTool('backlog-groom'), true);
  assert.equal(isTool('spec-lint'), true);
  assert.equal(isTool('prosecute'), true);
  assert.equal(isTool('ticket'), true);
  assert.equal(isTool('review'), true);
  assert.equal(isTool('ticket-prune'), true);
  assert.equal(isTool('build-gate'), true);
  assert.equal(isTool('handoff'), true);
  assert.equal(isTool('fleet'), true);
  assert.equal(isTool('init'), true);
  assert.equal(isTool('spend'), true);
  assert.equal(isTool('rails-guard-ci'), true);
  assert.equal(isTool('core'), false);
  assert.equal(isTool('runner'), false);
});

test('suggest returns near misses only', () => {
  assert.equal(suggest('spec-lnt'), 'spec-lint');
  assert.equal(suggest('railsguard'), 'rails-guard');
  assert.equal(suggest('zzzzzzzz'), null);
});

test('resolves package-local tool bins without PATH lookup', () => {
  assert.match(resolveBin('spec-lint') ?? '', /packages\/spec-lint\/bin\/spec-lint\.mjs$/);
  assert.match(resolveBin('prosecute') ?? '', /packages\/prosecute\/bin\/adlc-prosecute\.mjs$/);
  assert.match(resolveBin('ticket') ?? '', /packages\/tickets\/bin\/adlc-tickets\.mjs$/);
  assert.match(resolveBin('ticket-prune') ?? '', /packages\/fleet\/bin\/ticket-prune\.mjs$/);
  assert.match(resolveBin('handoff') ?? '', /packages\/context-handoff\/bin\/handoff\.mjs$/);
  assert.match(resolveBin('init') ?? '', /packages\/init\/bin\/adlc-init\.mjs$/);
  // spend shares the gate-manifest package but resolves to its OWN bin entry
  // (binName: 'adlc-spend'), not gate-manifest's default 'gate-manifest' bin —
  // proves multi-bin resolution picks the requested binName, not the first key.
  assert.match(resolveBin('spend') ?? '', /packages\/gate-manifest\/bin\/spend\.mjs$/);
  assert.equal(resolveBin('definitely-not-real'), null);
});

test('adlc spend end-to-end: records usage via gate-manifest, then aggregates it by phase', () => {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-cli-spend-'));
  try {
    const recorded = runAdlc([
      'gate-manifest', 'record', 'coldstart',
      '--dir', dir,
      '--data', JSON.stringify({ usage: { inputTokens: 500, outputTokens: 100, cachedTokens: 0, provider: 'anthropic', model: 'claude-haiku-4-5', tier: 'cheap' } }),
    ]);
    assert.equal(recorded.code, 0, recorded.stderr);

    const spend = runAdlc(['spend', '--dir', dir, '--json']);
    assert.equal(spend.code, 0, spend.stderr);
    const parsed = JSON.parse(spend.stdout);
    assert.equal(parsed.entriesWithUsage, 1);
    assert.equal(parsed.byPhase.P2.inputTokens, 500);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('umbrella package declares both local ticket and external-sync dispatch targets', () => {
  const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies['@adlc/tickets'], pkg.version);
  assert.equal(pkg.dependencies['@adlc/fleet'], pkg.version);
  assert.equal(pkg.dependencies['@adlc/init'], pkg.version);
});

// A workspace checkout resolves every package through the hoisted node_modules, so a
// verb whose package @adlc/cli does not depend on passes every local test and fails on
// a real `npm i -g @adlc/cli`.
test('umbrella package depends on the package behind every routed verb', () => {
  const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
  for (const tool of TOOLS.filter((t) => !t.external)) {
    assert.equal(pkg.dependencies[tool.packageName], pkg.version, `${tool.name} routes to ${tool.packageName}`);
  }
});

test('external verbs like "review" have no local bin to resolve (they are npx passthroughs)', () => {
  assert.equal(resolveBin('review'), null);
});

test('resolves runner bin for run and accept verbs', () => {
  assert.match(resolveRunnerBin() ?? '', /packages\/runner\/bin\/adlc\.mjs$/);
});

test('help lists every routed tool and exits 0', () => {
  const { code, stdout } = runAdlc(['--help']);
  assert.equal(code, 0);
  for (const tool of TOOLS) assert.match(stdout, new RegExp(`\\b${tool.name}\\b`));
});

test('renderHelp embeds version and tool count', () => {
  const output = renderHelp('9.9.9');
  assert.match(output, /adlc 9\.9\.9/);
  // Derived from the live registry rather than a hardcoded literal: a
  // hardcoded count (e.g. `/Tools \(22\)/`) silently goes stale every time a
  // tool is registered/removed (this exact test was still asserting 22 after
  // build-gate's registration bumped TOOLS.length to 23 — closes #48 CI red).
  assert.match(output, new RegExp(`Tools \\(${TOOLS.length}\\)`));
});

test('version prints a semver-shaped string', () => {
  const { code, stdout } = runAdlc(['--version']);
  assert.equal(code, 0);
  assert.match(stdout.trim(), /^\d+\.\d+\.\d+/);
});

test('unknown tool exits 1 with suggestion', () => {
  const { code, stderr } = runAdlc(['spec-lnt']);
  assert.equal(code, 1);
  assert.match(stderr, /unknown tool/);
  assert.match(stderr, /did you mean "spec-lint"/);
});

test('routes to spec-lint and propagates exit 0', () => {
  withTempSpec('## Acceptance Criteria\n- Returns 200, verified by `curl -sf localhost`\n', (path) => {
    assert.equal(runAdlc(['spec-lint', path]).code, 0);
  });
});

test('routes to spec-lint and propagates exit 2', () => {
  withTempSpec('## Acceptance Criteria\n- It should feel fast and delightful\n', (path) => {
    assert.equal(runAdlc(['spec-lint', path]).code, 2);
  });
});

test('routes run verb to runner', () => {
  const { code, stdout } = runAdlc(['run', 'p5', '--help']);
  assert.equal(code, 0);
  assert.match(stdout, /adlc run <phase>/);
});

test('routes accept verb to runner', () => {
  const { code, stdout } = runAdlc(['accept', '--help']);
  assert.equal(code, 0);
  assert.match(stdout, /adlc accept --ticket id/);
});

test('mcp-server is a stable hidden entrypoint that initializes and lists ADLC tools', () => {
  const input = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  ].map((request) => JSON.stringify(request)).join('\n');
  const { code, stdout, stderr } = runAdlc(['mcp-server'], { input: `${input}\n` });
  assert.equal(code, 0, stderr);
  const responses = stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(responses[0].result.serverInfo.name, 'adlc-codex');
  assert.deepEqual(responses[1].result.tools.map((tool) => tool.name), ['adlc_gate', 'adlc_prosecute']);
});

test('resolveBin resolves tool bins and returns null for non-existent tools', () => {
  const bin = resolveBin('spec-lint');
  assert.ok(bin && bin.includes('spec-lint'));
  assert.equal(resolveBin('nonexistent-tool-xyz'), null);
});

test('packageJsonPath resolves local worktree devPath directly without escaping to parent repo node_modules', () => {
  const devPath = packageJsonPath('@adlc/spec-lint');
  assert.ok(devPath);
  const worktreeRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  assert.ok(devPath.startsWith(worktreeRoot), `packageJsonPath (${devPath}) must resolve within current worktree (${worktreeRoot})`);
});

test('packageJsonPath falls back to require.resolve if the local package.json has a mismatched name', () => {
  const worktreeRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const fakePkgDir = join(worktreeRoot, 'packages', 'fake-mismatch');
  try {
    mkdirSync(fakePkgDir, { recursive: true });
    writeFileSync(join(fakePkgDir, 'package.json'), JSON.stringify({ name: 'wrong-name' }));
    
    const result = packageJsonPath('@adlc/fake-mismatch');
    assert.equal(result, null);
  } finally {
    rmSync(fakePkgDir, { recursive: true, force: true });
  }
});

test('packageJsonFromEntry finds package.json for a package whose exports map omits it (regression)', () => {
  // @adlc/context-handoff's exports map lists many `./lib/*.mjs` subpaths but
  // never `./package.json`, so Node's exports encapsulation makes the naive
  // `require.resolve('@adlc/context-handoff/package.json')` throw
  // ERR_PACKAGE_PATH_NOT_EXPORTED. That subpath call is exactly what the old
  // packageJsonPath() fallback used — unreachable in this monorepo (the devPath
  // rung always wins first), so it was undetected until a real install (global
  // `npm i -g @adlc/cli`) hit it and `adlc handoff <verb>` failed with
  // "tool not installed: @adlc/context-handoff".
  const require = createRequire(import.meta.url);
  assert.throws(
    () => require.resolve('@adlc/context-handoff/package.json'),
    /ERR_PACKAGE_PATH_NOT_EXPORTED/,
    'this pins the Node behavior that motivated the fix — if it stops throwing, the fix (and this test) can be simplified',
  );

  const found = packageJsonFromEntry('@adlc/context-handoff');
  assert.ok(found, 'packageJsonFromEntry must locate the package.json without using the exports-restricted subpath');
  assert.match(found, /context-handoff\/package\.json$/);
  const pkg = JSON.parse(readFileSync(found, 'utf8'));
  assert.equal(pkg.name, '@adlc/context-handoff');
});

test('packageJsonFromEntry must never be the ONLY rung for a bin-only package with no root entry (regression)', () => {
  // Most tools in this suite (@adlc/rails-guard, @adlc/fleet, @adlc/hollow-test,
  // ...) declare only `bin`, no `main` and no `exports` — no `.` entry point at
  // all. `require.resolve(packageName)` (bare, no subpath) throws
  // MODULE_NOT_FOUND for these, so packageJsonFromEntry alone returns null for
  // them. An earlier version of packageJsonPath() tried this rung
  // unconditionally as the sole fallback and broke `adlc <tool>` dispatch for
  // every bin-only tool in a real (non-monorepo-devPath) install — the fix it
  // was meant to deliver for @adlc/context-handoff regressed far more tools
  // than it fixed. Pin both halves: the entry-only rung fails for a bin-only
  // package, and the full packageJsonPath() ladder (subpath-first, entry-based
  // fallback only on ERR_PACKAGE_PATH_NOT_EXPORTED) still succeeds for it.
  const require = createRequire(import.meta.url);
  assert.doesNotThrow(
    () => require.resolve('@adlc/rails-guard/package.json'),
    'this pins that rails-guard has no exports map — if it grows one without listing ./package.json, this test (not packageJsonPath) should start failing here',
  );
  assert.equal(
    packageJsonFromEntry('@adlc/rails-guard'),
    null,
    'the entry-based rung alone must fail for a bin-only package (no `.` entry) — it must never be the sole resolution path',
  );

  const found = packageJsonPath('@adlc/rails-guard');
  assert.ok(found, 'packageJsonPath must still resolve a bin-only package via the direct subpath rung');
  assert.match(found, /rails-guard\/package\.json$/);
});

// D2/D3 (#970): dispatch.mjs used to collapse EVERY resolution failure into
// the identical "tool not installed ... npm i -g @adlc/cli" message, whether
// the package was never installed or was installed but had a packaging
// defect (the exact #970 scenario) — reinstalling the suite reinstalls the
// identical broken exports map, so that advice cannot fix what it names.
test('AC1/AC2: notInstalledMessage distinguishes a packaging fault from genuine absence', () => {
  const faultMsg = notInstalledMessage('@adlc/context-handoff', 'packaging-fault');
  const absentMsg = notInstalledMessage('@adlc/nonexistent-xyz', 'not-a-dependency');
  const undefinedCodeMsg = notInstalledMessage('@adlc/nonexistent-xyz', undefined);
  assert.notEqual(faultMsg, absentMsg, 'the two failure classes must not read identically');
  assert.doesNotMatch(
    faultMsg,
    /npm i -g @adlc\/cli/,
    'a packaging fault must never suggest reinstalling — reinstalling ships the identical broken package',
  );
  assert.match(faultMsg, /packaging fault/i);
  assert.match(absentMsg, /npm i -g @adlc\/cli/, 'genuine absence keeps the existing reinstall advice');
  // An unrecognized/undefined code must default to the ORIGINAL wording exactly
  // (byte-for-byte) — this is the compatibility floor for every caller that
  // predates classification.
  assert.equal(undefinedCodeMsg, absentMsg);
  assert.equal(undefinedCodeMsg, 'tool not installed: @adlc/nonexistent-xyz - run "npm i -g @adlc/cli" to install the suite');
});

test('AC1: classifyPackageJson resolves normally when the primary rung succeeds', () => {
  const result = classifyPackageJson('@adlc/whatever', {
    resolveSubpath: () => '/fake/path/package.json',
  });
  assert.deepEqual(result, { path: '/fake/path/package.json', code: 'resolved' });
});

test('AC1: classifyPackageJson reports not-a-dependency when the package is not resolvable at all (bare resolve also fails)', () => {
  const err = Object.assign(new Error('nope'), { code: 'MODULE_NOT_FOUND' });
  const result = classifyPackageJson('@adlc/nonexistent-xyz', {
    resolveSubpath: () => { throw err; },
    resolveEntry: () => null,
    resolveBare: () => { throw err; },
  });
  assert.deepEqual(result, { path: null, code: 'not-a-dependency' });
});

// Round-6 review: the bare rung's catch used to treat EVERY thrown error the
// same as genuine absence — the exact #970 misclassification class, one rung
// deeper than the subpath rung it already guards against above. A package
// whose own exports map omits `.` throws ERR_PACKAGE_PATH_NOT_EXPORTED from
// the BARE probe too (Node found the package directory; it could not resolve
// this specific spec from its exports map) — that is evidence the package IS
// installed, not evidence it is absent.
test('AC1: classifyPackageJson reports packaging-fault (not not-a-dependency) when the bare rung fails with something other than MODULE_NOT_FOUND', () => {
  const subpathErr = Object.assign(new Error('not exported'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  const bareErr = Object.assign(new Error('not exported'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  const result = classifyPackageJson('@adlc/no-root-export', {
    resolveSubpath: () => { throw subpathErr; },
    resolveEntry: () => null,
    resolveBare: () => { throw bareErr; },
  });
  assert.deepEqual(
    result,
    { path: null, code: 'packaging-fault' },
    'a non-MODULE_NOT_FOUND bare failure means the package was found, not absent',
  );
});

// Round-7 review: MODULE_NOT_FOUND itself is overloaded. Measured directly
// (see the comment at classifyPackageJson's bare-rung catch): an installed
// package whose package.json declares a "main"/entry file that does not
// exist on disk ALSO throws MODULE_NOT_FOUND from require.resolve(bareName)
// — Node found the package directory and failed on a specific file within
// it. That thrown error carries a `.path` naming the missing target file;
// genuine absence (the package directory itself was never found) does not.
test('AC1: classifyPackageJson reports packaging-fault (not not-a-dependency) when the bare rung fails with MODULE_NOT_FOUND but names a specific missing target file (installed package, broken main/export entry)', () => {
  const subpathErr = Object.assign(new Error('nope'), { code: 'MODULE_NOT_FOUND' });
  const bareErr = Object.assign(
    new Error("Cannot find module '/fake/node_modules/@adlc/broken-main/dist/index.js'"),
    { code: 'MODULE_NOT_FOUND', path: '/fake/node_modules/@adlc/broken-main/dist/index.js' },
  );
  const result = classifyPackageJson('@adlc/broken-main', {
    resolveSubpath: () => { throw subpathErr; },
    resolveEntry: () => null,
    resolveBare: () => { throw bareErr; },
  });
  assert.deepEqual(
    result,
    { path: null, code: 'packaging-fault' },
    'a MODULE_NOT_FOUND naming a specific missing target file means the package was found installed, not absent',
  );

  // Negative control: the SAME code with no `.path` (genuine absence, the
  // shape the pre-existing not-a-dependency test above uses) must still
  // classify as not-a-dependency — this fix narrows, it does not invert.
  const trulyAbsentErr = Object.assign(new Error("Cannot find module 'nope'"), { code: 'MODULE_NOT_FOUND' });
  const absent = classifyPackageJson('@adlc/genuinely-absent', {
    resolveSubpath: () => { throw subpathErr; },
    resolveEntry: () => null,
    resolveBare: () => { throw trulyAbsentErr; },
  });
  assert.deepEqual(absent, { path: null, code: 'not-a-dependency' });
});

test('AC1: classifyPackageJson reports packaging-fault when an exports map omits ./package.json AND the entry-based fallback also fails to locate it (the #970 shape)', () => {
  const err = Object.assign(new Error('not exported'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  const result = classifyPackageJson('@adlc/broken-exports', {
    resolveSubpath: () => { throw err; },
    resolveEntry: () => null,
    resolveBare: () => '/fake/node_modules/@adlc/broken-exports/index.mjs',
  });
  assert.deepEqual(result, { path: null, code: 'packaging-fault' });
});

// Round-2 review, finding 5: the ORIGINAL classifier trusted the specific
// error CODE (only ERR_PACKAGE_PATH_NOT_EXPORTED fell through to the entry
// rung) as a proxy for "the package is genuinely installed" — but any OTHER
// subpath failure (e.g. MODULE_NOT_FOUND for a reason that is not "the
// package itself is absent") was classified as not-a-dependency without
// ever actually checking whether the BARE package resolves. That is the
// same misclassification class #970 exists to fix, one level up.
test('AC1: classifyPackageJson reports packaging-fault (not not-a-dependency) when the subpath rung throws something OTHER than ERR_PACKAGE_PATH_NOT_EXPORTED but the bare package still resolves', () => {
  const err = Object.assign(new Error('module not found'), { code: 'MODULE_NOT_FOUND' });
  const result = classifyPackageJson('@adlc/oddly-broken', {
    resolveSubpath: () => { throw err; },
    resolveEntry: () => null,
    resolveBare: () => '/real/node_modules/@adlc/oddly-broken/index.mjs',
  });
  assert.deepEqual(
    result,
    { path: null, code: 'packaging-fault' },
    'the bare package resolving proves it is installed — the missing package.json is a fault in it, not an absence',
  );
});

test('AC1: classifyPackageJson still resolves via the entry-based fallback when it succeeds (regression: must not always report packaging-fault on ERR_PACKAGE_PATH_NOT_EXPORTED)', () => {
  const err = Object.assign(new Error('not exported'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  const result = classifyPackageJson('@adlc/context-handoff', {
    resolveSubpath: () => { throw err; },
    resolveEntry: () => '/real/context-handoff/package.json',
  });
  assert.deepEqual(result, { path: '/real/context-handoff/package.json', code: 'resolved' });
});

test('AC1: classifyPackageJson defaults to the real require.resolve/packageJsonFromEntry rungs and resolves the real @adlc/context-handoff package (end-to-end, no injection)', () => {
  const result = classifyPackageJson('@adlc/context-handoff');
  assert.equal(result.code, 'resolved');
  assert.match(result.path, /context-handoff\/package\.json$/);
});

test('resolvePackageBinDiagnostic classifies a resolved package.json with no matching bin entry as bin-not-declared, not resolved (adversarial review, round 1; round-5 review: distinct code from packaging-fault)', () => {
  // @adlc/spec-lint is real and bin-only; its package.json resolves cleanly
  // (devPath rung), but it does not declare a bin named this. The old code
  // returned { bin: null, code: 'resolved' } for this — runBin then printed
  // the generic "tool not installed: ... npm i -g @adlc/cli" message for a
  // package that IS installed and DOES resolve, misattributing a bin-field
  // defect in the package itself to a missing install. A later fix reused
  // 'packaging-fault' for this case too, which misdiagnosed it as a broken
  // exports map — package.json resolved FINE here; only the bin field
  // didn't. 'bin-not-declared' is its own code with its own message.
  const result = resolvePackageBinDiagnostic('@adlc/spec-lint', 'this-bin-name-does-not-exist-in-the-manifest');
  assert.equal(result.bin, null);
  assert.equal(result.code, 'bin-not-declared');
  const message = notInstalledMessage('@adlc/spec-lint', result.code);
  assert.doesNotMatch(message, /package\.json could not be resolved/, 'package.json DID resolve here');
  assert.match(message, /does not declare the bin/);
  assert.doesNotMatch(message, /npm i -g @adlc\/cli/, 'reinstalling will not add a bin field the package does not declare');
});

test('resolvePackageBinDiagnostic still reports resolved with a real bin path for the correct bin name (control)', () => {
  const result = resolvePackageBinDiagnostic('@adlc/spec-lint', 'spec-lint');
  assert.equal(result.code, 'resolved');
  assert.ok(result.bin && result.bin.includes('spec-lint'));
});

test('AC1: resolveBinDiagnostic threads packaging-fault vs not-a-dependency through to dispatch()', () => {
  assert.deepEqual(resolveBinDiagnostic('nonexistent-tool-xyz'), { bin: null, code: 'not-a-dependency' });
  const bin = resolveBinDiagnostic('spec-lint');
  assert.equal(bin.code, 'resolved');
  assert.ok(bin.bin && bin.bin.includes('spec-lint'));
});

test('AC3: every @adlc/* package under packages/* that declares an exports map resolves its package.json via packageJsonPath (systematic in-repo sweep, generalizes the #965 hand-picked cases)', () => {
  const worktreeRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const packagesDir = join(worktreeRoot, 'packages');
  const entries = readdirSync(packagesDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  let checked = 0;
  for (const entry of entries) {
    const pkgJsonPath = join(packagesDir, entry.name, 'package.json');
    if (!existsSync(pkgJsonPath)) continue;
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
    } catch {
      continue;
    }
    if (!pkg.exports || typeof pkg.name !== 'string') continue;
    checked += 1;
    const found = packageJsonPath(pkg.name);
    assert.ok(found, `${pkg.name} declares an exports map but packageJsonPath() could not resolve its package.json`);
    assert.match(found, new RegExp(`${entry.name}/package\\.json$`));
  }
  assert.ok(
    checked > 0,
    'sanity: at least one @adlc/* package under packages/* must declare an exports map for this sweep to mean anything',
  );
});

// Round-5 review: the sweep above proves only that packageJsonPath() (via
// packageJsonDiagnostic's devPath rung) finds these local files — every
// @adlc/* package in THIS monorepo satisfies that shortcut, so the test
// above never reaches classifyPackageJson()'s actual resolveSubpath/
// resolveEntry/resolveBare rungs at all. Those are exactly the rungs an
// INSTALLED (non-monorepo, e.g. `npm i -g @adlc/cli`) layout depends on —
// a regression there could pass the sweep above while `adlc handoff <verb>`
// fails for every real user. classifyPackageJson() called directly here
// (bypassing packageJsonDiagnostic and its devPath shortcut) uses its
// default, REAL resolveSubpath/resolveEntry/resolveBare seams — the same
// require.resolve/packageJsonFromEntry semantics the earlier
// 'packageJsonFromEntry finds package.json ... (regression)' test proved
// necessary for @adlc/context-handoff specifically. This generalizes that
// proof to every exports-map package the monorepo's workspace symlinks make
// really resolvable, the same way an installed layout would.
test('AC3: every @adlc/* package under packages/* that declares an exports map resolves via REAL Node module resolution, not the devPath shortcut (round-5 review)', () => {
  const worktreeRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const packagesDir = join(worktreeRoot, 'packages');
  const entries = readdirSync(packagesDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  let checked = 0;
  for (const entry of entries) {
    const pkgJsonPath = join(packagesDir, entry.name, 'package.json');
    if (!existsSync(pkgJsonPath)) continue;
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
    } catch {
      continue;
    }
    if (!pkg.exports || typeof pkg.name !== 'string') continue;
    checked += 1;
    const result = classifyPackageJson(pkg.name);
    assert.equal(
      result.code,
      'resolved',
      `${pkg.name} declares an exports map but real Node module resolution could not resolve its ` +
        `package.json (code: ${result.code}) — this is the installed-layout path, not the devPath shortcut`,
    );
    assert.ok(result.path, `${pkg.name}: resolved but path is falsy`);
    assert.match(result.path, new RegExp(`${entry.name}/package\\.json$`));
  }
  assert.ok(
    checked > 0,
    'sanity: at least one @adlc/* package under packages/* must declare an exports map for this sweep to mean anything',
  );
});

test('findPackageJsonUpward respects its depth cap at the boundary (mutation regression)', () => {
  // A synthetic tree, independent of Node's own module resolution, so the cap
  // itself is directly testable. `for (let i = 0; i < maxDepth; i += 1)` checks
  // the START dir on i=0, then walks up on each subsequent iteration — with
  // maxDepth=8 that's 8 checks covering 0..7 levels up, never 8. So a
  // package.json 7 levels up is the last one still found; 8 levels up is one
  // past the cap.
  const root = mkdtempSync(join(tmpdir(), 'adlc-cli-depth-'));
  try {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@adlc/depth-fixture' }));
    let deepDir = root;
    for (let i = 0; i < 8; i += 1) {
      deepDir = join(deepDir, `d${i}`);
    }
    mkdirSync(deepDir, { recursive: true });
    // deepDir is 8 levels below root; its parent (d0..d6) is 7 levels below.
    const sevenLevelsUp = dirname(deepDir);

    assert.equal(
      findPackageJsonUpward(sevenLevelsUp, '@adlc/depth-fixture', 8),
      join(root, 'package.json'),
      'a package.json exactly 7 directories up (the last level the cap reaches) must still be found',
    );
    assert.equal(
      findPackageJsonUpward(deepDir, '@adlc/depth-fixture', 8),
      null,
      'one directory PAST the cap (8 levels up) must not be found — proves the loop bound is live, not decorative',
    );
    // The DEFAULT `maxDepth = 8` specifically — every real caller (e.g.
    // packageJsonFromEntry) omits the third argument, so a test that always
    // passes 8 explicitly never observes a mutation to the default itself.
    // Must use the DEEP (one-past-cap) case, not the shallow one: a package
    // 7 levels up is found whether the default is 8, 9, or higher, so only
    // asserting THAT survives a mutated (too-generous) default undetected.
    assert.equal(
      findPackageJsonUpward(sevenLevelsUp, '@adlc/depth-fixture'),
      join(root, 'package.json'),
      'a package.json exactly 7 directories up must still be found via the default maxDepth',
    );
    assert.equal(
      findPackageJsonUpward(deepDir, '@adlc/depth-fixture'),
      null,
      'one directory PAST the cap must not be found via the default maxDepth either — pins the default at exactly 8, not 9+',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('`adlc <tool> --help` answers for tools that declare no usage of their own (#107)', () => {
  // These seven crashed with a raw ERR_PARSE_ARGS_UNKNOWN_OPTION stack trace,
  // through this dispatcher as much as directly — the first command a new npm
  // consumer runs. @adlc/core now synthesizes a listing for them.
  for (const tool of [
    'behavior-diff', 'consensus-fix', 'lesson-foundry', 'model-router',
    'preflight', 'rejection-mining', 'skill-rot',
  ]) {
    const run = runAdlc([tool, '--help']);
    assert.equal(run.code, 0, `adlc ${tool} --help exited ${run.code}\n${run.stderr}`);
    assert.doesNotMatch(run.stderr, /ERR_PARSE_ARGS_UNKNOWN_OPTION/);
    // The listing names the TOOL, not the dispatcher that spawned it: the child
    // carries its own argv[1], and a listing headed `usage: adlc` would send the
    // reader back to the wrong command.
    assert.match(run.stdout, new RegExp(`^usage: ${tool} \\[options\\]\\n`));
  }
});

test('renderHelp and README document adlc mcp-server and carve out review npx passthrough (#591, #593)', () => {
  const help = renderHelp('1.12.0');
  assert.match(help, /adlc mcp-server\s+run the MCP stdio server entrypoint/);
  const readme = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'README.md'), 'utf8');
  assert.match(readme, /adlc mcp-server/);
  assert.match(readme, /adlc review/);
  assert.match(readme, /adversarial-review/);
  assert.match(readme, /not package-local/i);
  const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
  assert.equal(pkg.exports?.['./lib/mcp-server.mjs'], './lib/mcp-server.mjs');
});

test('adlc ticket pull/push/sync/doctor delegates to @adlc/fleet adlc-ticket-sync bin', () => {
  const run = runAdlc(['ticket', 'pull', '--help']);
  assert.equal(run.code, 0, `adlc ticket pull --help exited ${run.code}\n${run.stderr}`);
  assert.match(run.stdout, /usage: adlc ticket <pull\|push\|sync\|doctor>/);
});
