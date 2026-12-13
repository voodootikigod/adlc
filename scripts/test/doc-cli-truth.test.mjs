import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from '@adlc/core/test-kit';
import {
  checkDocCliTruth,
  introspectWorkspaceCli,
  splitShellCommands,
} from '../check-doc-cli-truth.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = join(ROOT, 'scripts/check-doc-cli-truth.mjs');

function write(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

/** Build a lightweight synthetic ADLC workspace fixture for offline doc-vs-CLI tests. */
function makeWorkspaceFixture(t) {
  const root = tmp(t, 'adlc-doc-cli-truth-');

  // Umbrella CLI registry + dispatcher
  write(root, 'packages/cli/package.json', JSON.stringify({
    name: '@adlc/cli',
    version: '1.0.0',
    bin: { adlc: 'bin/adlc.mjs' },
  }));
  write(root, 'packages/cli/bin/adlc.mjs', `
    const first = process.argv[2];
    if (first === 'run' || first === 'accept' || first === 'triage' || first === 'simplify') {}
    if (first === 'mcp-server' || first === 'help') {}
  `);
  write(root, 'packages/cli/lib/registry.mjs', `
    export const GROUPS = [{ tools: [
      { name: 'hollow-test', packageName: '@adlc/hollow-test' },
      { name: 'gate-fuzzing', packageName: '@adlc/hollow-test', binName: 'gate-fuzzing' },
      { name: 'prosecute', packageName: '@adlc/prosecute', binName: 'adlc-prosecute' },
      { name: 'gate-manifest', packageName: '@adlc/gate-manifest' },
      { name: 'backlog-groom', packageName: '@adlc/backlog-groom' },
      { name: 'review', packageName: 'adversarial-review', external: true },
    ]}];
  `);

  // Multi-bin package: hollow-test vs gate-fuzzing (tests zero flag cross-bleed!)
  write(root, 'packages/hollow-test/package.json', JSON.stringify({
    name: '@adlc/hollow-test',
    version: '1.0.0',
    bin: {
      'hollow-test': 'bin/hollow-test.mjs',
      'gate-fuzzing': 'bin/gate-fuzzing.mjs',
    },
  }));
  write(root, 'packages/hollow-test/bin/hollow-test.mjs', `
    import { parseHollow } from '../lib/hollow-opts.mjs';
    parseHollow();
  `);
  write(root, 'packages/hollow-test/lib/hollow-opts.mjs', `
    export const parseHollow = () => ({ options: { base: { type: 'string' }, json: { type: 'boolean' }, 'audit-rails': { type: 'boolean' } } });
  `);
  write(root, 'packages/hollow-test/bin/gate-fuzzing.mjs', `
    export const opts = { options: { record: { type: 'boolean' }, ticket: { type: 'string' } } };
  `);

  // Prosecute bin (with --review-cmd)
  write(root, 'packages/prosecute/package.json', JSON.stringify({
    name: '@adlc/prosecute',
    version: '1.0.0',
    bin: { 'adlc-prosecute': 'bin/adlc-prosecute.mjs' },
  }));
  write(root, 'packages/prosecute/bin/adlc-prosecute.mjs', `
    export const opts = { options: { base: { type: 'string' }, 'review-cmd': { type: 'string' }, json: { type: 'boolean' } } };
  `);

  // Gate-manifest bin
  write(root, 'packages/gate-manifest/package.json', JSON.stringify({
    name: '@adlc/gate-manifest',
    version: '1.0.0',
    bin: { 'gate-manifest': 'bin/gate-manifest.mjs' },
  }));
  write(root, 'packages/gate-manifest/bin/gate-manifest.mjs', `
    export const opts = { options: { ticket: { type: 'string' }, json: { type: 'boolean' } } };
  `);

  // Table-driven backlog-groom bin
  write(root, 'packages/backlog-groom/package.json', JSON.stringify({
    name: '@adlc/backlog-groom',
    version: '1.0.0',
    bin: { 'backlog-groom': 'bin/backlog-groom.mjs' },
  }));
  write(root, 'packages/backlog-groom/bin/backlog-groom.mjs', `
    import { FLAGS } from '../lib/usage.mjs';
    void FLAGS;
  `);
  write(root, 'packages/backlog-groom/lib/usage.mjs', `
    export const FLAGS = [{ name: 'apply', type: 'boolean' }, { name: 'prompt-only', help: 'print prompt' }];
  `);

  // Runner bin + p6-acceptance-packet assertion contract
  write(root, 'packages/runner/package.json', JSON.stringify({
    name: '@adlc/runner',
    version: '1.0.0',
    bin: { 'adlc-runner': 'bin/adlc-runner.mjs' },
  }));
  write(root, 'packages/runner/bin/adlc-runner.mjs', `
    export const opts = { options: { ticket: { type: 'string' }, json: { type: 'boolean' } } };
  `);
  write(root, 'packages/runner/lib/assertions.mjs', `
    export const P6_GATE = 'p6-acceptance-packet';
  `);

  return root;
}

test('clean synthetic workspace exits 0 with zero findings (quoted nested flags, -- delimiter, standalone README, symlinked plugin dir)', (t) => {
  const root = makeWorkspaceFixture(t);
  write(root, 'ADLC.md', [
    '# ADLC',
    'Use `adlc hollow-test --base origin/main --json` and `adlc backlog-groom --apply --prompt-only`.',
    '```bash',
    'adlc prosecute --base origin/main --review-cmd "npx adversarial-review --base {base} --bogus-inside-quotes" --json \\',
    '  && adlc gate-manifest record p6-acceptance-packet --ticket T1 -- --not-a-flag',
    '# adlc decompose --commented-out',
    'npx @adlc/cli --help',
    'adlc review --any-external-flag',
    '```',
  ].join('\n'));
  write(root, 'packages/runner/README.md', 'Standalone usage: `adlc-runner run p4 --ticket T1`\n');
  write(root, 'plugins/adlc-cursor/command/run.md', 'Use `adlc run p4 --ticket T1`.\n');
  symlinkSync(join(root, 'plugins/adlc-cursor/command'), join(root, 'plugins/adlc-cursor/commands'), 'dir');

  const res = checkDocCliTruth(root);
  assert.equal(res.ok, true, JSON.stringify(res.findings));
  assert.equal(res.exitCode, 0);
  assert.equal(res.findings.length, 0);
  // Symlink deduplication ensures plugins/adlc-cursor/command/run.md is counted once.
  assert.equal(res.scannedFiles, 3);
});

test('catches all 5 phantom classes with exact file, line, and zero cross-bin flag bleed', (t) => {
  const root = makeWorkspaceFixture(t);

  write(root, 'ADLC.md', [
    '# Phantom commands',
    'Line 2: `adlc decompose`',
    'Line 3: `adlc release-audit`',
    'Line 4: `adlc quartermaster`',
    'Line 5: `adlc gate-manifest record p6-accept --ticket T1`',
  ].join('\n'));

  write(root, 'docs/toolkit.md', [
    '# Flags',
    '```sh',
    'adlc hollow-test --record \\',
    '  --ticket T1 && adlc prosecute --require-direct-provider',
    '```',
    '```text',
    'adlc bogus-from-text-fence',
    '```',
  ].join('\n'));

  write(root, 'plugins/adlc-gemini/commands/adlc-init.md', 'Run `npx @adlc/rails-guard-ci --base origin/main`\n');
  write(root, 'skills/adlc/SKILL.md', 'Run `adlc-runner run p4 --ticket T1`\n');

  const res = checkDocCliTruth(root);
  assert.equal(res.ok, false);
  assert.equal(res.exitCode, 2);

  const byKind = (kind) => res.findings.filter((f) => f.kind === kind);
  assert.deepEqual(
    byKind('unknown-adlc-subcommand').map((f) => [f.file, f.line]),
    [['ADLC.md', 2], ['ADLC.md', 3], ['ADLC.md', 4], ['docs/toolkit.md', 7]]
  );
  assert.deepEqual(
    byKind('deprecated-gate-name').map((f) => [f.file, f.line]),
    [['ADLC.md', 5]]
  );
  // Proves gate-fuzzing's --record / --ticket did NOT cross-bleed into hollow-test!
  const unknownFlags = byKind('unknown-flag');
  assert.ok(unknownFlags.some((f) => f.file === 'docs/toolkit.md' && f.line === 3 && f.detail.includes('--record')));
  assert.ok(unknownFlags.some((f) => f.file === 'docs/toolkit.md' && f.line === 3 && f.detail.includes('--ticket')));
  assert.ok(unknownFlags.some((f) => f.file === 'docs/toolkit.md' && f.line === 3 && f.detail.includes('--require-direct-provider')));

  assert.deepEqual(
    byKind('unknown-package').map((f) => [f.file, f.line]),
    [['plugins/adlc-gemini/commands/adlc-init.md', 1]]
  );
  assert.deepEqual(
    byKind('unlinked-runner-bin').map((f) => [f.file, f.line]),
    [['skills/adlc/SKILL.md', 1]]
  );

  // Confirm introspectWorkspaceCli kept hollow-test and gate-fuzzing flags separate.
  const truth = introspectWorkspaceCli(root);
  assert.equal(truth.bins.get('hollow-test').flags.has('record'), false);
  assert.equal(truth.bins.get('gate-fuzzing').flags.has('record'), true);
});

test('CLI supports --root, --json, --help, and fails closed (exit 1) on invalid root or unknown flag', (t) => {
  const root = makeWorkspaceFixture(t);
  write(root, 'README.md', 'Run `adlc hollow-test --base origin/main`.\n');

  const okCli = spawnSync(process.execPath, [SCRIPT, '--root', root, '--json'], { encoding: 'utf8' });
  assert.equal(okCli.status, 0, okCli.stderr);
  assert.equal(JSON.parse(okCli.stdout).ok, true);

  const helpCli = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.equal(helpCli.status, 0);
  assert.match(helpCli.stdout, /Usage: check-doc-cli-truth\.mjs/);

  const badRoot = spawnSync(process.execPath, [SCRIPT, '--root', join(root, 'does-not-exist')], { encoding: 'utf8' });
  assert.equal(badRoot.status, 1);

  const badFlag = spawnSync(process.execPath, [SCRIPT, '--no-such-flag'], { encoding: 'utf8' });
  assert.equal(badFlag.status, 1);
});

test('O(N) anti-DoS sanity: scans a 100KB doc with repeated quotes/flags well under 500ms', (t) => {
  const root = makeWorkspaceFixture(t);
  const line = 'Use `adlc hollow-test --base origin/main --json && adlc prosecute --review-cmd "a && b"`.\n';
  write(root, 'README.md', line.repeat(1200));

  assert.deepEqual(splitShellCommands('a "x && y" && b # c && d'), ['a "x && y"', 'b']);
  const start = performance.now();
  const res = checkDocCliTruth(root);
  const elapsed = performance.now() - start;
  assert.equal(res.ok, true);
  assert.ok(elapsed < 500, `expected < 500ms on 100KB doc, took ${elapsed.toFixed(1)}ms`);
});

test('quoted env-var prefixes do not blind unknown-subcommand or unknown-flag checks (M5-I2-06)', (t) => {
  const root = makeWorkspaceFixture(t);
  write(root, 'docs/env-prefix.md', [
    '```sh',
    'FOO=1 BAR="a b" adlc decompose',
    'FOO=1 BAR="a b" adlc hollow-test --bogus',
    'FOO=1 BAR="a b" adlc prosecute --review-cmd "npx foo --unknown" --json',
    'FOO=1 BAR="a b" adlc prosecute --review-cmd="npx foo --unknown" --json',
    '```',
  ].join('\n'));

  const res = checkDocCliTruth(root);
  assert.equal(res.ok, false);
  assert.equal(res.exitCode, 2);
  assert.deepEqual(
    res.findings.map((f) => [f.line, f.kind]),
    [
      [2, 'unknown-adlc-subcommand'],
      [3, 'unknown-flag'],
    ],
    `expected only lines 2 & 3 flagged (0 FPs on lines 4 & 5): ${JSON.stringify(res.findings)}`
  );
});

