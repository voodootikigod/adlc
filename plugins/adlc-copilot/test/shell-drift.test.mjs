// AC3 pin (#242 / W5-T2): the Copilot and Codex hook adapters must NOT
// re-implement rail or risk-tier logic — they import ./generated-shell.mjs and
// ./generated-risk-tier.mjs (built from @adlc/core via
// scripts/generate-canonical-readers.mjs) rather than keeping hand-inlined
// copies. This test pins both the source-level wire-up and behavioral parity
// across @adlc/core, adlc-codex, and adlc-copilot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHooks } from '../../../scripts/build-hooks.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(here, '..', '..', '..');
const CORE_SHELL = join(REPO_ROOT, 'packages', 'core', 'lib', 'shell.mjs');

const CLASSIFIERS = [
  // boolean classifiers — signature (text)
  'shellHasMutation',
  'hasUnquotedFileRedirect',
  'shellHasOpaqueMutation',
  'shellIsPositivelyReadOnly',
  'shellHasWriteOption',
  'shellChangesCwd',
  'shellHasExpansion',
  // path extraction — these decide which literal paths get matched against rails
  'shellTokens',
  'collectShellPaths',
  'collectPatchPaths',
  'looksPathLike',
  'looksBarePathLike',
  'keyValuePath',
];

const RISK_TIER_FNS = [
  'matchRiskTier',
  'classifyRiskTier',
  'decideAdversarialReviewNotice',
];

test('copilot and codex hooks use canonical @adlc/core shell and risk-tier modules (no inline re-implementation)', () => {
  const core = readFileSync(CORE_SHELL, 'utf8');
  const extract = (src, fn) => {
    const m = src.match(new RegExp(`function ${fn}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
    assert.ok(m, `${fn} found`);
    return m[0].replace(/\s+/g, ' ');
  };

  // adlc-copilot compiles standalone bundles via scripts/build-hooks.mjs from hooks/src/ importing @adlc/core directly
  const copilotSrcDir = join(REPO_ROOT, 'plugins', 'adlc-copilot', 'hooks', 'src');
  const copilotHook = readFileSync(join(copilotSrcDir, 'adlc-rails-guard.mjs'), 'utf8');
  const copilotLifecycle = readFileSync(join(copilotSrcDir, 'adlc-lifecycle.mjs'), 'utf8');
  assert.match(copilotHook, /from ['"].*packages\/core\/lib\/shell\.mjs['"]/, 'adlc-copilot/hooks/src/adlc-rails-guard.mjs must import packages/core/lib/shell.mjs');
  for (const fn of CLASSIFIERS) {
    assert.doesNotMatch(copilotHook, new RegExp(`function ${fn}\\s*\\(`), `adlc-copilot/hooks/src/adlc-rails-guard.mjs must not define inline function ${fn}`);
  }
  assert.match(copilotLifecycle, /from ['"].*packages\/core\/lib\/risk-tier\.mjs['"]/, 'adlc-copilot/hooks/src/adlc-lifecycle.mjs must import packages/core/lib/risk-tier.mjs');
  assert.doesNotMatch(copilotLifecycle, /const RISK_TIER_PATTERNS\s*=/, 'adlc-copilot/hooks/src/adlc-lifecycle.mjs must not define inline RISK_TIER_PATTERNS');
  for (const fn of RISK_TIER_FNS) {
    assert.doesNotMatch(copilotLifecycle, new RegExp(`function ${fn}\\s*\\(`), `adlc-copilot/hooks/src/adlc-lifecycle.mjs must not define inline function ${fn}`);
  }
  const built = buildHooks({ root: REPO_ROOT, write: false });
  for (const rel of [
    'plugins/adlc-copilot/hooks/adlc-rails-guard.mjs',
    'plugins/adlc-copilot/hooks/adlc-build-gate.mjs',
    'plugins/adlc-copilot/hooks/adlc-lifecycle.mjs',
  ]) {
    assert.ok(
      Buffer.from(readFileSync(join(REPO_ROOT, rel))).equals(built.bundles[rel]),
      `${rel} drifted from hooks/src/; run node scripts/build-hooks.mjs`,
    );
  }

  // Symlink invocation of compiled rails-guard must still run main() and fail-closed on malformed JSON.
  const tmpDir = mkdtempSync(join(tmpdir(), 'adlc-copilot-symlink-'));
  try {
    const linkPath = join(tmpDir, 'linked-rails-guard.mjs');
    symlinkSync(join(REPO_ROOT, 'plugins', 'adlc-copilot', 'hooks', 'adlc-rails-guard.mjs'), linkPath);
    const res = spawnSync(process.execPath, [linkPath], {
      input: '{not-valid-json',
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout.trim());
    assert.match(out.reason, /malformed hook payload JSON/);
  } catch (err) {
    if (err.code !== 'EPERM') throw err;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  // adlc-codex still imports ./generated-shell.mjs and ./generated-risk-tier.mjs
  const hooksDir = join(REPO_ROOT, 'plugins', 'adlc-codex', 'hooks');
  const hook = readFileSync(join(hooksDir, 'adlc-rails-guard.mjs'), 'utf8');
  const genShell = readFileSync(join(hooksDir, 'generated-shell.mjs'), 'utf8');
  const lifecycle = readFileSync(join(hooksDir, 'adlc-lifecycle.mjs'), 'utf8');

  assert.match(hook, /from ['"]\.\/generated-shell\.mjs['"]/, 'adlc-codex/adlc-rails-guard.mjs must import ./generated-shell.mjs');
  for (const fn of CLASSIFIERS) {
    assert.doesNotMatch(
      hook,
      new RegExp(`function ${fn}\\s*\\(`),
      `adlc-codex/adlc-rails-guard.mjs must not define inline function ${fn}`,
    );
    assert.equal(
      extract(genShell, fn),
      extract(core, fn),
      `${fn} drifted between adlc-codex/generated-shell.mjs and @adlc/core`,
    );
  }

  assert.match(lifecycle, /from ['"]\.\/generated-risk-tier\.mjs['"]/, 'adlc-codex/adlc-lifecycle.mjs must import ./generated-risk-tier.mjs');
  assert.doesNotMatch(lifecycle, /const RISK_TIER_PATTERNS\s*=/, 'adlc-codex/adlc-lifecycle.mjs must not define inline RISK_TIER_PATTERNS');
  for (const fn of RISK_TIER_FNS) {
    assert.doesNotMatch(
      lifecycle,
      new RegExp(`function ${fn}\\s*\\(`),
      `adlc-codex/adlc-lifecycle.mjs must not define inline function ${fn}`,
    );
  }
});

test('behavioral parity across @adlc/core, adlc-codex, and adlc-copilot for shell and risk-tier classifiers', async () => {
  const coreShell = await import('../../../packages/core/lib/shell.mjs');
  const codexRailsGuard = await import('../../adlc-codex/hooks/adlc-rails-guard.mjs');
  const codexGenShell = await import('../../adlc-codex/hooks/generated-shell.mjs');
  const copilotRailsGuard = await import('../hooks/adlc-rails-guard.mjs');

  const commands = [
    'git status',
    'echo x > test/frozen.test.mjs',
    'cat payload.txt>test/frozen.test.mjs',
    'git diff "--output=.adlc/handoffs/x"',
    "sed -n '10w test/frozen.test.mjs' /dev/null",
    'cd sub && echo x > f',
    'echo $HOME > f',
    'git checkout -- test/x.mjs',
  ];

  for (const mod of [codexRailsGuard, codexGenShell, copilotRailsGuard]) {
    for (const cmd of commands) {
      assert.deepEqual(mod.classifyShellCommand(cmd), coreShell.classifyShellCommand(cmd));
      for (const fn of [
        'shellHasMutation',
        'hasUnquotedFileRedirect',
        'shellHasOpaqueMutation',
        'shellIsPositivelyReadOnly',
        'shellHasWriteOption',
        'shellChangesCwd',
        'shellHasExpansion',
      ]) {
        assert.equal(mod[fn](cmd), coreShell[fn](cmd), `${fn}(${cmd})`);
      }
      assert.deepEqual(mod.shellTokens(cmd), coreShell.shellTokens(cmd));
      const p1 = new Set();
      const p2 = new Set();
      mod.collectShellPaths(cmd, p1);
      coreShell.collectShellPaths(cmd, p2);
      assert.deepEqual([...p1], [...p2]);
    }
    const patch = '*** Update File: src/a.mjs\n*** Add File: test/b.mjs\n';
    const pp1 = new Set();
    const pp2 = new Set();
    mod.collectPatchPaths(patch, pp1);
    coreShell.collectPatchPaths(patch, pp2);
    assert.deepEqual([...pp1], [...pp2]);
    for (const tok of ['src/a.mjs', 'Makefile', '--output=test/x.mjs', '-f']) {
      assert.equal(mod.looksPathLike(tok), coreShell.looksPathLike(tok));
      assert.equal(mod.looksBarePathLike(tok), coreShell.looksBarePathLike(tok));
      assert.equal(mod.keyValuePath(tok), coreShell.keyValuePath(tok));
    }
  }

  const coreRisk = await import('../../../packages/core/lib/risk-tier.mjs');
  const codexLifecycle = await import('../../adlc-codex/hooks/adlc-lifecycle.mjs');
  const copilotLifecycle = await import('../hooks/adlc-lifecycle.mjs');

  const paths = ['src/auth/login.js', '.env', 'src/security/guard.mjs', 'README.md', '.github/workflows/ci.yml'];
  for (const mod of [codexLifecycle, copilotLifecycle]) {
    assert.deepEqual(mod.RISK_TIER_PATTERNS, coreRisk.RISK_TIER_PATTERNS);
    for (const p of paths) {
      assert.deepEqual(mod.matchRiskTier(p), coreRisk.matchRiskTier(p));
    }
    assert.deepEqual(mod.classifyRiskTier(paths), coreRisk.classifyRiskTier(paths));
    const noticeInput = { changedPaths: paths, manifestEntries: [], ticketId: 'T1' };
    assert.deepEqual(mod.decideAdversarialReviewNotice(noticeInput), coreRisk.decideAdversarialReviewNotice(noticeInput));
  }
});
