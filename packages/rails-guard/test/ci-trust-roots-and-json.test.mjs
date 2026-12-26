import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRUST_ROOTS } from '@adlc/core';
import { gitRepo } from '@adlc/core/test-kit';
import { DEFAULT_IMMUTABLE_TRUST_ROOTS, resolveImmutableTrustRoots } from '../lib/ci/trust-roots.mjs';

const CI_BIN = fileURLToPath(new URL('../bin/rails-guard-ci.mjs', import.meta.url));

function runCi(args, { cwd, env = {}, maxBuffer, timeout } = {}) {
  return spawnSync(process.execPath, [CI_BIN, ...args], {
    cwd,
    encoding: 'utf8',
    ...(maxBuffer !== undefined ? { maxBuffer } : {}),
    ...(timeout !== undefined ? { timeout } : {}),
    env: {
      ...process.env,
      RAILS_BASE: '',
      BASE_REF: '',
      ADLC_MANIFEST_KEY: '',
      ADLC_MANIFEST_PRIVATE_KEY: '',
      ...env,
    },
  });
}

function makeBootstrappedRepo(t) {
  const root = gitRepo(t, { prefix: 'adlc-rg-ci-json-' }).dir;
  mkdirSync(join(root, '.adlc'), { recursive: true });
  mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'test'), { recursive: true });
  writeFileSync(join(root, 'CODEOWNERS'), '.github/workflows/adlc-rails-guard.yml @owner\n');
  writeFileSync(join(root, '.github', 'workflows', 'adlc-rails-guard.yml'), 'name: rails-guard\n');
  writeFileSync(join(root, '.gitattributes'), '* text=auto\n');
  writeFileSync(join(root, '.adlc', 'config.json'), JSON.stringify({
    acknowledgedNewRailBypass: true,
    trustedCodeownersAttested: true,
    securityMode: 'unsigned-fallback',
  }));
  writeFileSync(join(root, '.adlc', 'tickets.json'), JSON.stringify({
    tickets: [{ id: 'T1', title: 't', scope: ['src/**'], rails: ['test/rail.test.mjs'], edges: [] }],
  }));
  writeFileSync(join(root, 'src', 'app.mjs'), 'export const x = 1;\n');
  writeFileSync(join(root, 'test', 'rail.test.mjs'), 'import assert from "node:assert/strict"; assert.equal(1, 1);\n');
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });
  execFileSync('git', ['checkout', '-qb', 'feat'], { cwd: root });
  return root;
}

describe('F10.1 & F10.3 canonical trust roots and rails-guard-ci --json', () => {
  it('locks DEFAULT_IMMUTABLE_TRUST_ROOTS in exact parity with @adlc/core TRUST_ROOTS.immutableDefaults', () => {
    assert.deepEqual(DEFAULT_IMMUTABLE_TRUST_ROOTS, TRUST_ROOTS.immutableDefaults);
    const resolved = resolveImmutableTrustRoots({ bootstrapped: true });
    assert.ok(resolved.includes('.gitattributes'));
    assert.ok(resolved.includes('packages/rails-guard/lib/**'));
    assert.ok(resolved.includes('packages/core/trust-roots.json'));
    assert.ok(resolved.includes('packages/core/lib/trust-roots.mjs'));
  });

  it('rails-guard-ci --json emits a single JSON document across pass, rail violation, suppression violation, trust-root violation, bad base, arg error, and bootstrap', (t) => {
    const root = makeBootstrappedRepo(t);

    // 1. Pass (exit 0)
    writeFileSync(join(root, 'src', 'app.mjs'), 'export const x = 2;\n');
    const passRes = runCi(['--base', 'main', '--json'], { cwd: root });
    assert.equal(passRes.status, 0, passRes.stderr);
    const passJson = JSON.parse(passRes.stdout);
    assert.equal(passJson.tool, 'rails-guard-ci');
    assert.equal(passJson.passed, true);
    assert.equal(passJson.exitCode, 0);
    assert.deepEqual(passJson.violations, []);

    // 2. Rail violation (exit 2 with violations)
    writeFileSync(join(root, 'test', 'rail.test.mjs'), 'export const tampered = true;\n');
    const railRes = runCi(['--base', 'main', '--json'], { cwd: root });
    assert.equal(railRes.status, 2);
    const railJson = JSON.parse(railRes.stdout);
    assert.equal(railJson.passed, false);
    assert.equal(railJson.exitCode, 2);
    assert.ok(railJson.violations.some((v) => v.type === 'rail-edit' && v.file === 'test/rail.test.mjs'));
    execFileSync('git', ['checkout', '--', 'test/rail.test.mjs'], { cwd: root });

    // 3. Suppression violation (exit 2)
    writeFileSync(join(root, 'src', 'app.mjs'), `test('a', { ${'skip'}: true }, () => {});\n`);
    const supRes = runCi(['--base', 'main', '--json'], { cwd: root });
    assert.equal(supRes.status, 2);
    const supJson = JSON.parse(supRes.stdout);
    assert.equal(supJson.passed, false);
    assert.ok(supJson.violations.some((v) => v.type === 'suppression'));
    writeFileSync(join(root, 'src', 'app.mjs'), 'export const x = 2;\n');

    // 4. Trust-root violation on .gitattributes (exit 2)
    writeFileSync(join(root, '.gitattributes'), '*.mjs filter=evil\n');
    const trRes = runCi(['--base', 'main', '--json'], { cwd: root });
    assert.equal(trRes.status, 2);
    const trJson = JSON.parse(trRes.stdout);
    assert.equal(trJson.passed, false);
    assert.equal(trJson.exitCode, 2);
    assert.ok(
      trJson.violations.some((v) => v.file === '.gitattributes') || /\.gitattributes/.test(trJson.error ?? ''),
      `expected .gitattributes violation or error, got: ${trRes.stdout}`,
    );
    execFileSync('git', ['checkout', '--', '.gitattributes'], { cwd: root });

    // 5. Bad base ref (exit 1)
    const badBase = runCi(['--base', 'refs/heads/does-not-exist', '--json'], { cwd: root });
    assert.equal(badBase.status, 1);
    const badBaseJson = JSON.parse(badBase.stdout);
    assert.equal(badBaseJson.passed, false);
    assert.equal(badBaseJson.exitCode, 1);
    assert.ok(badBaseJson.error);

    // 6. Arg error (exit 1)
    const badArg = runCi(['--unknown-flag', '--json'], { cwd: root });
    assert.equal(badArg.status, 1);
    const badArgJson = JSON.parse(badArg.stdout);
    assert.equal(badArgJson.passed, false);
    assert.equal(badArgJson.exitCode, 1);
    assert.match(badArgJson.error, /unrecognized argument/);

    // 7. bootstrap --json pass (exit 0) and fail (exit 1)
    const bootPass = runCi(['bootstrap', '--base', 'main', '--json'], { cwd: root });
    assert.equal(bootPass.status, 0, bootPass.stderr);
    const bootPassJson = JSON.parse(bootPass.stdout);
    assert.equal(bootPassJson.command, 'bootstrap');
    assert.equal(bootPassJson.passed, true);

    const bootFail = runCi(['bootstrap', '--base', 'refs/heads/nope', '--json'], { cwd: root });
    assert.equal(bootFail.status, 1);
    assert.equal(JSON.parse(bootFail.stdout).passed, false);

    // 8. Dash-prefixed --trust-root is bound with --rails=<value>, never parsed as a child flag
    const dashRoot = runCi(['--base', 'main', '--trust-root', '--unknown-child-flag', '--json'], { cwd: root });
    assert.equal(dashRoot.status, 0, dashRoot.stderr);
    const dashRootJson = JSON.parse(dashRoot.stdout);
    assert.equal(dashRootJson.passed, true);
    assert.ok(dashRootJson.railsGuard.railGlobs.includes('--unknown-child-flag'));
  });

  it('rails-guard-ci --json surfaces child rails-guard operational error (empty stdout, non-empty stderr)', (t) => {
    if (process.platform === 'win32') return;
    const root = makeBootstrappedRepo(t);
    const binDir = mkdtempSync(join(tmpdir(), 'adlc-rg-git-shim-'));
    t.after(() => rmSync(binDir, { recursive: true, force: true }));
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const shim = join(binDir, 'git');
    writeFileSync(
      shim,
      `#!/bin/sh\nfor arg in "$@"; do\n  if [ "$arg" = "--end-of-options" ]; then\n    echo "fatal: simulated child git diff failure" >&2\n    exit 128\n  fi\ndone\nexec "${realGit}" "$@"\n`,
    );
    chmodSync(shim, 0o755);

    const childOpFail = runCi(['--base', 'main', '--json'], {
      cwd: root,
      env: { PATH: `${binDir}:${process.env.PATH}` },
    });
    assert.equal(childOpFail.status, 1, childOpFail.stderr);
    const childOpJson = JSON.parse(childOpFail.stdout);
    assert.equal(childOpJson.passed, false);
    assert.equal(childOpJson.exitCode, 1);
    assert.equal(childOpJson.railsGuard, null);
    assert.match(childOpJson.error, /simulated child git diff failure/);
  });

  it('rails-guard-ci --json drains >= 8,000 piped violations without stdout truncation or child ENOBUFS', (t) => {
    const K_SKIP = 'sk' + 'ip';
    const root = makeBootstrappedRepo(t);
    const count = 8000;
    const lines = ['import test from "node:test";'];
    for (let i = 0; i < count; i += 1) {
      lines.push(`test('v${i}', { ${K_SKIP}: true }, () => {});`);
    }
    writeFileSync(join(root, 'test', 'big.test.mjs'), `${lines.join('\n')}\n`);
    execFileSync('git', ['add', 'test/big.test.mjs'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'add large suppression fixture'], { cwd: root });

    const res = runCi(['--base', 'main', '--json'], {
      cwd: root,
      maxBuffer: 32 * 1024 * 1024,
      timeout: 30_000,
    });
    assert.equal(res.error, undefined, res.error?.message);
    assert.equal(res.status, 2, res.stderr || res.stdout.slice(0, 500));
    assert.ok(Buffer.byteLength(res.stdout, 'utf8') > 1024 * 1024, 'expected > 1 MiB piped JSON stdout');
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.tool, 'rails-guard-ci');
    assert.equal(parsed.passed, false);
    assert.equal(parsed.exitCode, 2);
    assert.equal(parsed.error, undefined);
    assert.equal(parsed.violations.length, count);
    assert.equal(parsed.railsGuard.violations.length, count);
  });
});
