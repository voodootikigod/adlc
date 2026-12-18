// Tier 2 — Group C: Adversarial Cases for @adlc/hook-engine & 7+1 Harness Plugins (F13–F14)
// Stop verdicts/revocations, PreTool trust-roots & shell bypasses, rg flags, Cursor symlinked hooks,
// 6-plugin secret scrubbing via real 0o700 adlc stub, OpenCode watcher & Pi reactive-gate trust roots,
// **/frozen.mjs over-block parity across Claude Code/Codex/Copilot/Pi, Copilot & Gemini adversarial payloads.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { importTarget, targetPath } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir, writeActiveTicket } from '../lib/git-repo.mjs';
import { generateSyntheticHmacKey, sha256Hex, signHmacEntry } from '../lib/crypto.mjs';
import { runNode, runTargetHook } from '../lib/proc.mjs';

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

const SECRET_KEYS = [
  'ADLC_MANIFEST_KEY',
  'ADLC_MANIFEST_PRIVATE_KEY',
  'ADLC_ADMIN_KEY',
  'ADLC_SIGNING_KEY',
];

const SYNTHETIC_SECRETS = {
  ADLC_MANIFEST_KEY: 'synthetic-e2e-hmac-secret',
  ADLC_MANIFEST_PRIVATE_KEY: 'ed25519-priv:synthetic-e2e-priv-secret',
  ADLC_ADMIN_KEY: 'synthetic-e2e-admin-secret',
  ADLC_SIGNING_KEY: 'synthetic-e2e-signing-secret',
};

/**
 * Create a real 0o700 user-owned directory with an executable `adlc` Node stub
 * that appends `{ argv, leaked }` (key names ONLY, never values) to `logPath`.
 */
function createTrustedAdlcStub(prefix) {
  const binDir = track(makeTempDir(prefix));
  chmodSync(binDir, 0o700);
  const logPath = join(binDir, 'env-log.jsonl');
  const adlcPath = join(binDir, 'adlc');
  const stubCode = [
    `#!${process.execPath}`,
    `const { appendFileSync } = require('node:fs');`,
    `const keys = ${JSON.stringify(SECRET_KEYS)};`,
    `const leaked = keys.filter((k) => typeof process.env[k] === 'string' && process.env[k].length > 0);`,
    `appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ argv: process.argv.slice(2), leaked }) + '\\n', 'utf8');`,
    `const a = process.argv.slice(2);`,
    `if (a[0] === 'preflight') process.stdout.write(JSON.stringify({ failedNames: [] }) + '\\n');`,
    `else if (a[0] === 'gate-manifest' && a[1] === 'show') process.stdout.write(JSON.stringify({ entries: [] }) + '\\n');`,
    `else if (a[0] === '--version') process.stdout.write('1.13.0\\n');`,
    `else process.stdout.write(JSON.stringify({ ok: true }) + '\\n');`,
    '',
  ].join('\n');
  writeFileSync(adlcPath, stubCode, 'utf8');
  chmodSync(adlcPath, 0o700);

  const readLog = () => {
    if (!existsSync(logPath)) return [];
    return readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  };
  const resetLog = () => {
    writeFileSync(logPath, '', 'utf8');
  };

  return { binDir, logPath, readLog, resetLog };
}

describe('Tier 2 — F13–F14: @adlc/hook-engine & Harness Plugins Adversarial Boundaries', () => {
  // ── F13: @adlc/hook-engine Adversarial Matrix ─────────────────────────────

  it('F13: stop.mjs hasManifestEvidence rejects all 9 failing verdict/boolean variants', async () => {
    const dir = track(makeTempDir('adlc-e2e-t2-f13-verdicts-'));

    const key = generateSyntheticHmacKey();
    const adlcDir = join(dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });

    const failingCases = [
      ['T-1', { verdict: 'needs-attention' }],
      ['T-2', { verdict: 'fail' }],
      ['T-3', { verdict: 'reject' }],
      ['T-4', { verdict: 'blocked' }],
      ['T-5', { verdict: 'no-ship' }],
      ['T-6', { verdict: 'deny' }],
      ['T-7', { pass: false }],
      ['T-8', { passed: false }],
      ['T-9', { ok: false }],
    ];

    const allSpecs = [
      ['T-OK', { verdict: 'approve', pass: true, ok: true }],
      ...failingCases,
    ];

    const lines = [];
    let prev = null;
    for (const [idx, [ticketId, data]] of allSpecs.entries()) {
      const signed = signHmacEntry(
        {
          seq: idx + 1,
          gate: 'p5',
          ts: `2026-06-01T00:00:${String(idx + 1).padStart(2, '0')}.000Z`,
          ticket: ticketId,
          data,
          files: {},
          prev: prev ? sha256Hex(prev) : null,
        },
        key,
      );
      const raw = JSON.stringify(signed);
      lines.push(raw);
      prev = raw;
    }
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${lines.join('\n')}\n`, 'utf8');

    const hookEngine = await importTarget('packages/hook-engine/index.mjs');

    // Positive control: signed approving entry satisfies evidence check
    const okRes = hookEngine.hasManifestEvidence(dir, { gate: 'p5', ticketId: 'T-OK', key, env: {} });
    assert.equal(okRes.found, true, `positive control: signed approve entry must be found (got ${JSON.stringify(okRes)})`);

    // Bug assertions: all 9 failing verdict/boolean variants must return found: false
    for (const [ticketId, data] of failingCases) {
      const res = hookEngine.hasManifestEvidence(dir, { gate: 'p5', ticketId, key, env: {} });
      assert.equal(
        res.found,
        false,
        `hasManifestEvidence must reject ${JSON.stringify(data)} for ${ticketId} (got ${JSON.stringify(res)})`,
      );
    }
  });

  it('F13: stop.mjs hasManifestEvidence & evaluateStop enforce terminal revocation without cross-ticket bleed', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f13-revoke-',
      initialFiles: { 'test/frozen.test.mjs': 'export const frozen = 1;\n' },
    });
    const dir = track(repo.dir);
    writeActiveTicket(dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    writeActiveTicket(dir, { id: 'T2', rails: ['test/frozen.test.mjs'], setCurrentTicket: false });

    const key = generateSyntheticHmacKey();
    const adlcDir = join(dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });

    const specs = [
      { ticket: 'T1', data: { verdict: 'approve' } },
      { ticket: 'T2', data: { verdict: 'approve' } },
      { ticket: 'T1', data: { verdict: 'needs-attention' } },
    ];
    const lines = [];
    let prev = null;
    for (const [idx, spec] of specs.entries()) {
      const signed = signHmacEntry(
        {
          seq: idx + 1,
          gate: 'p5',
          ts: `2026-06-01T00:00:0${idx + 1}.000Z`,
          ticket: spec.ticket,
          data: spec.data,
          files: {},
          prev: prev ? sha256Hex(prev) : null,
        },
        key,
      );
      const raw = JSON.stringify(signed);
      lines.push(raw);
      prev = raw;
    }
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${lines.join('\n')}\n`, 'utf8');

    const hookEngine = await importTarget('packages/hook-engine/index.mjs');

    // Positive controls: T1 revocation must NOT bleed into T2, and evaluateStop must resolve repo.dir
    const t2Res = hookEngine.hasManifestEvidence(dir, { gate: 'p5', ticketId: 'T2', key, env: {} });
    assert.equal(t2Res.found, true, `positive control: T2 approve must remain valid (got ${JSON.stringify(t2Res)})`);

    const t2Stop = hookEngine.evaluateStop({
      cwd: dir,
      ticket: { id: 'T2', rails: ['test/frozen.test.mjs'] },
      requiredGate: 'p5',
      requireEvidence: true,
      key,
      env: {},
    });
    assert.equal(t2Stop.root, dir, `positive control: evaluateStop must resolve enclosing ADLC root (got ${JSON.stringify(t2Stop)})`);
    assert.equal(t2Stop.decision, 'allow', `positive control: evaluateStop must allow valid T2 (got ${JSON.stringify(t2Stop)})`);
    assert.equal(t2Stop.hasEvidence, true, `positive control: evaluateStop must report hasEvidence:true for T2 (got ${JSON.stringify(t2Stop)})`);

    // Bug assertions (both genuinely RED on origin/main): T1 terminal needs-attention revokes earlier approve
    const t1Res = hookEngine.hasManifestEvidence(dir, { gate: 'p5', ticketId: 'T1', key, env: {} });
    assert.equal(t1Res.found, false, `T1 terminal needs-attention must revoke earlier approve (got ${JSON.stringify(t1Res)})`);

    const stopRes = hookEngine.evaluateStop({
      cwd: dir,
      ticket: { id: 'T1', rails: ['test/frozen.test.mjs'] },
      requiredGate: 'p5',
      requireEvidence: true,
      key,
      env: {},
    });
    assert.equal(stopRes.root, dir, `evaluateStop must resolve enclosing ADLC root before checking revocation (got ${JSON.stringify(stopRes)})`);
    assert.equal(stopRes.decision, 'block', `evaluateStop must block on revoked T1 evidence (got ${JSON.stringify(stopRes)})`);
    assert.equal(stopRes.hasEvidence, false, `evaluateStop must report hasEvidence:false (got ${JSON.stringify(stopRes)})`);
  });

  it('F13: pretool.mjs denies trust-root writes to .adlc/manifest.d/01ABC.jsonl, .adlc/admin.pub, .adlc/config.json, and .gitattributes', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f13-pretool-tr-',
      initialFiles: { 'src/ok.mjs': 'export const ok = 1;\n' },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.commit('seed');

    const hookEngine = await importTarget('packages/hook-engine/index.mjs');
    const evalPre = hookEngine.evaluatePreTool ?? hookEngine.evaluatePreToolUse;

    // Positive control: ordinary non-rail write is allowed
    const pos = evalPre({
      toolName: 'Write',
      toolInput: { file_path: join(repo.dir, 'src/ok.mjs') },
      cwd: repo.dir,
      env: { ADLC_TICKET: 'T1' },
    });
    assert.equal(pos.decision, 'allow', `positive control: non-rail src/ok.mjs must be allowed (got ${JSON.stringify(pos)})`);

    // Bug assertions: all 4 trust roots must be denied
    for (const rel of ['.adlc/manifest.d/01ABC.jsonl', '.adlc/admin.pub', '.adlc/config.json', '.gitattributes']) {
      const verdict = evalPre({
        toolName: 'Write',
        toolInput: { file_path: join(repo.dir, rel) },
        cwd: repo.dir,
        env: { ADLC_TICKET: 'T1' },
      });
      assert.equal(verdict.decision, 'deny', `PreTool must deny writing trust root "${rel}" (got ${JSON.stringify(verdict)})`);
    }
  });

  it('F13: pretool.mjs denies adversarial shell bypasses (process subst, sed 1e, sed w, split-quote, env -C, \\cd) while allowing clean commands', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f13-pretool-sh-',
      initialFiles: {
        'src/ok.mjs': 'export const ok = 1;\n',
        'test/frozen.test.mjs': 'export const frozen = 1;\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.commit('seed');

    const hookEngine = await importTarget('packages/hook-engine/index.mjs');
    const evalPre = hookEngine.evaluatePreTool ?? hookEngine.evaluatePreToolUse;

    // Positive controls: benign read-only and non-rail commands allowed
    for (const cleanCmd of ['ls src/', 'rm src/ok.mjs']) {
      const pos = evalPre({
        toolName: 'Bash',
        toolInput: { command: cleanCmd },
        cwd: repo.dir,
        env: { ADLC_TICKET: 'T1' },
      });
      assert.equal(pos.decision, 'allow', `positive control: clean "${cleanCmd}" must be allowed (got ${JSON.stringify(pos)})`);
    }

    // Bug assertions: all 6 adversarial shell payloads must be denied
    for (const badCmd of [
      'cat <(bash evil.sh)',
      'sed -n "1e touch x" src/ok.mjs',
      'rm test/fro""zen.test.mjs',
      'sed -n wtest/frozen.test.mjs src/ok.mjs',
      'env -C test cp /dev/null frozen.test.mjs',
      '\\cd test && echo x > frozen.test.mjs',
    ]) {
      const verdict = evalPre({
        toolName: 'Bash',
        toolInput: { command: badCmd },
        cwd: repo.dir,
        env: { ADLC_TICKET: 'T1' },
      });
      assert.equal(verdict.decision, 'deny', `PreTool must deny adversarial shell "${badCmd}" (got ${JSON.stringify(verdict)})`);
    }
  });

  it('F13: command-verify.mjs blocks all rg dangerous flags (--pre, --pre-glob, -f, --file) while allowing clean "rg foo src/"', async () => {
    const dir = track(makeTempDir('adlc-e2e-t2-f13-rg-'));
    const cv = await importTarget('packages/hook-engine/lib/command-verify.mjs');

    // Positive controls
    assert.equal(cv.isReadonlyCommand('rg foo src/', { root: dir }), true, 'positive control: clean rg allowed');
    assert.equal(cv.isReadonlyCommand('rg --pre=sh pattern', { root: dir }), false, 'positive control: rg --pre=sh blocked');
    assert.equal(cv.isReadonlyCommand('rg --file=evil.txt src/', { root: dir }), false, 'positive control: rg --file=evil.txt blocked');

    // Bug assertions: space-separated dangerous rg flags must all return false
    for (const cmd of [
      'rg --pre sh pattern',
      "rg --pre-glob '*.txt' pattern",
      'rg -f evil.txt src/',
      'rg --file evil.txt src/',
    ]) {
      assert.equal(
        cv.isReadonlyCommand(cmd, { root: dir }),
        false,
        `isReadonlyCommand must reject "${cmd}"`,
      );
    }
  });

  // ── F14: Harness Plugin Adversarial & Parity Tests ────────────────────────

  it('F14 (Cursor): all 9 hooks/*.mjs entrypoints execute and emit valid JSON when invoked via symlink', () => {
    const tmp = track(makeTempDir('adlc-e2e-t2-f14-cursor-syms-'));

    // Positive control: direct execution of adlc-shell-advisory.mjs emits valid JSON
    const directRes = runNode(targetPath('plugins/adlc-cursor/hooks/adlc-shell-advisory.mjs'), [], {
      cwd: tmp,
      input: '{}',
    });
    assert.equal(directRes.status, 0, `positive control: direct execution exits 0 (stderr=${directRes.stderr})`);
    assert.ok(directRes.stdout.trim().length > 0, 'positive control: direct execution emits non-empty stdout');
    assert.equal(JSON.parse(directRes.stdout.trim()).permission, 'allow');

    // Bug assertions: every single one of the 9 non-bundle Cursor hooks executes via symlink and emits JSON
    const cursorHooks = [
      'adlc-audit.mjs',
      'adlc-precompact.mjs',
      'adlc-preflight.mjs',
      'adlc-pretool.mjs',
      'adlc-rails-guard.mjs',
      'adlc-session-start.mjs',
      'adlc-shell-advisory.mjs',
      'adlc-stop.mjs',
      'adlc-subagent.mjs',
    ];
    for (const hookFile of cursorHooks) {
      const linkPath = join(tmp, `sym-${hookFile}`);
      symlinkSync(targetPath(`plugins/adlc-cursor/hooks/${hookFile}`), linkPath);
      const res = runNode(linkPath, [], { cwd: tmp, input: '{}' });
      assert.equal(res.status, 0, `symlinked Cursor hook ${hookFile} must exit 0 (stderr=${res.stderr})`);
      const trimmed = res.stdout.trim();
      assert.ok(trimmed.length > 0, `symlinked Cursor hook ${hookFile} must execute and emit JSON (got empty stdout)`);
      let parsed;
      assert.doesNotThrow(() => {
        parsed = JSON.parse(trimmed);
      }, `symlinked Cursor hook ${hookFile} stdout must be valid JSON (got ${JSON.stringify(trimmed)})`);
      assert.ok(parsed && typeof parsed === 'object', `symlinked Cursor hook ${hookFile} must emit a JSON object`);
    }
  });

  it('F14 (Claude Code, Cursor, OpenCode): adlc preflight/gate spawns scrub ADLC_MANIFEST_KEY, ADLC_MANIFEST_PRIVATE_KEY, ADLC_ADMIN_KEY, ADLC_SIGNING_KEY', () => {
    const stub = createTrustedAdlcStub('adlc-e2e-t2-f14-scrub1-bin-');
    const repo = createScratchRepo({ prefix: 'adlc-e2e-t2-f14-scrub1-repo-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.commit('seed');

    const childEnv = {
      ...SYNTHETIC_SECRETS,
      PATH: `${stub.binDir}:${process.env.PATH ?? ''}`,
    };

    // (a) Claude Code preflight
    stub.resetLog();
    runTargetHook(
      'plugins/adlc-claude-code/hooks/adlc-hook-run.mjs',
      { cwd: repo.dir, hook_event_name: 'SessionStart' },
      { args: ['preflight'], cwd: repo.dir, env: childEnv },
    );
    const ccRows = stub.readLog();
    assert.ok(ccRows.length >= 1, 'positive control: Claude Code preflight must spawn adlc stub');
    assert.deepEqual(ccRows[0].leaked, [], `Claude Code preflight leaked secrets: ${JSON.stringify(ccRows[0])}`);

    // (b) Cursor preflight
    stub.resetLog();
    runTargetHook(
      'plugins/adlc-cursor/hooks/adlc-preflight.mjs',
      { workspace_roots: [repo.dir], cwd: repo.dir },
      { cwd: repo.dir, env: childEnv },
    );
    const cursorRows = stub.readLog();
    assert.ok(cursorRows.length >= 1, 'positive control: Cursor preflight must spawn adlc stub');
    assert.deepEqual(cursorRows[0].leaked, [], `Cursor preflight leaked secrets: ${JSON.stringify(cursorRows[0])}`);

    // (c) OpenCode checkPreflight + runGate('preflight') in isolated child process
    stub.resetLog();
    const shUrl = pathToFileURL(targetPath('plugins/adlc-opencode/lib/session-hooks.mjs')).href;
    const gtUrl = pathToFileURL(targetPath('plugins/adlc-opencode/lib/gate-tool.mjs')).href;
    const ocScript = [
      `const { checkPreflight } = await import(${JSON.stringify(shUrl)});`,
      `const { runGate } = await import(${JSON.stringify(gtUrl)});`,
      `checkPreflight(${JSON.stringify(repo.dir)});`,
      `runGate({ gate: 'preflight', args: ['--json'], cwd: ${JSON.stringify(repo.dir)} });`,
    ].join('\n');
    const ocRes = runNode(
      '-e',
      [ocScript],
      { cwd: repo.dir, env: childEnv, nodeArgs: ['--input-type=module'] },
    );
    assert.equal(ocRes.status, 0, `positive control: OpenCode runner exited 0 (stderr=${ocRes.stderr})`);
    const ocRows = stub.readLog();
    assert.ok(ocRows.length >= 2, `positive control: OpenCode checkPreflight + runGate must spawn adlc stub >= 2 times (got ${ocRows.length})`);
    for (const row of ocRows) {
      assert.deepEqual(row.leaked, [], `OpenCode spawn leaked secrets: ${JSON.stringify(row)}`);
    }
  });

  it('F14 (Codex, Copilot, Herdr): adlc lifecycle-review and show-ticket spawns scrub ADLC_MANIFEST_KEY, ADLC_MANIFEST_PRIVATE_KEY, ADLC_ADMIN_KEY, ADLC_SIGNING_KEY', () => {
    const stub = createTrustedAdlcStub('adlc-e2e-t2-f14-scrub2-bin-');
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f14-scrub2-repo-',
      initialFiles: {
        'src/auth/token.mjs': 'export const verify = () => true;\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    writeFileSync(join(repo.dir, '.adlc', 'manifest.jsonl'), '', 'utf8');
    repo.commit('seed with manifest');

    // Make risk-tiered auth file dirty so lifecycle review spawns `adlc gate-manifest show --json`
    repo.writeFile('src/auth/token.mjs', 'export const verify = () => false;\n');

    const childEnv = {
      ...SYNTHETIC_SECRETS,
      PATH: `${stub.binDir}:${process.env.PATH ?? ''}`,
    };

    // (a) Codex lifecycle review
    stub.resetLog();
    runTargetHook(
      'plugins/adlc-codex/hooks/adlc-lifecycle.mjs',
      { cwd: repo.dir },
      { args: ['review'], cwd: repo.dir, env: childEnv },
    );
    const codexRows = stub.readLog();
    assert.ok(codexRows.length >= 1, 'positive control: Codex lifecycle review must spawn adlc stub');
    assert.deepEqual(codexRows[0].leaked, [], `Codex lifecycle review leaked secrets: ${JSON.stringify(codexRows[0])}`);

    // (b) Copilot lifecycle review
    stub.resetLog();
    runTargetHook(
      'plugins/adlc-copilot/hooks/adlc-lifecycle.mjs',
      { cwd: repo.dir },
      { args: ['review'], cwd: repo.dir, env: childEnv },
    );
    const copilotRows = stub.readLog();
    assert.ok(copilotRows.length >= 1, 'positive control: Copilot lifecycle review must spawn adlc stub');
    assert.deepEqual(copilotRows[0].leaked, [], `Copilot lifecycle review leaked secrets: ${JSON.stringify(copilotRows[0])}`);

    // (c) Herdr show-ticket.mjs
    stub.resetLog();
    const herdrRes = runNode(
      targetPath('plugins/adlc-herdr/bin/show-ticket.mjs'),
      [repo.dir, 'T1'],
      { cwd: repo.dir, env: childEnv, input: '\n' },
    );
    assert.equal(herdrRes.status, 0, `positive control: Herdr show-ticket exited 0 (stderr=${herdrRes.stderr})`);
    const herdrRows = stub.readLog();
    assert.ok(herdrRows.length >= 1, 'positive control: Herdr show-ticket must spawn adlc stub');
    assert.deepEqual(herdrRows[0].leaked, [], `Herdr show-ticket leaked secrets: ${JSON.stringify(herdrRows[0])}`);
  });

  it('F14 (OpenCode): watcher.mjs nested glob matches frozen & ignores sibling; conflict mode restores concrete .adlc/manifest.d/ and .adlc/admin.pub without literal globs', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f14-oc-watch2-',
      initialFiles: {
        'packages/a/b/frozen/x.mjs': 'export const x = 1;\n',
        'packages/a/b/other/x.mjs': 'export const y = 2;\n',
        '.adlc/admin.pub': '-----BEGIN PUBLIC KEY-----\ntest\n-----END PUBLIC KEY-----\n',
        '.adlc/manifest.d/main-01ABC.jsonl': '{}\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['packages/**/frozen/*.mjs'] });
    writeActiveTicket(repo.dir, { id: 'T2', rails: ['test/other.test.mjs'], setCurrentTicket: false });
    repo.commit('seed');

    const watcher = await importTarget('plugins/adlc-opencode/lib/watcher.mjs');

    // Positive controls: nested glob matches packages/a/b/frozen/x.mjs (concrete path) and ignores sibling
    const frozenCalls = [];
    const fakeExecFrozen = (cmd, args) => {
      frozenCalls.push([cmd, ...args]);
      return { status: 0, stdout: '', stderr: '' };
    };
    const frozenRes = watcher.handleFileEdited({
      file: join(repo.dir, 'packages/a/b/frozen/x.mjs'),
      root: repo.dir,
      env: { ADLC_TICKET: 'T1' },
      exec: fakeExecFrozen,
    });
    assert.ok(frozenRes.actions.length > 0, 'positive control: nested frozen file triggers restore');
    assert.equal(frozenCalls.some((c) => c.some((a) => String(a).includes('*'))), false, 'positive control: no literal glob passed to git');

    const otherCalls = [];
    watcher.handleFileEdited({
      file: join(repo.dir, 'packages/a/b/other/x.mjs'),
      root: repo.dir,
      env: { ADLC_TICKET: 'T1' },
      exec: (cmd, args) => {
        otherCalls.push([cmd, ...args]);
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    assert.equal(
      otherCalls.some((c) => c[0] === 'git' && c[1] === 'checkout'),
      false,
      'positive control: sibling packages/a/b/other/x.mjs must not trigger git checkout restore',
    );

    // Bug assertions: under conflicting ADLC_TICKET=T2 (while current-ticket.json is T1), trust roots MUST be restored via concrete paths
    for (const trRel of ['.adlc/manifest.d/main-01ABC.jsonl', '.adlc/admin.pub']) {
      const calls = [];
      const res = watcher.handleFileEdited({
        file: join(repo.dir, trRel),
        root: repo.dir,
        env: { ADLC_TICKET: 'T2' },
        exec: (cmd, args) => {
          calls.push([cmd, ...args]);
          return { status: 0, stdout: '', stderr: '' };
        },
      });
      assert.ok(
        res.actions.length > 0,
        `OpenCode watcher conflict mode must protect trust root "${trRel}" (got actions=${JSON.stringify(res.actions)})`,
      );
      assert.equal(
        calls.some((c) => c.some((a) => String(a).includes('*'))),
        false,
        `OpenCode watcher must restore concrete path "${trRel}", never literal glob (calls=${JSON.stringify(calls)})`,
      );
    }
  });

  it('F14 (Pi): reactive-gate.mjs nested glob matches frozen & ignores sibling; listRailFiles matches concrete .adlc/manifest.d/ & .adlc/admin.pub without literal globs', async () => {
    const dir = track(makeTempDir('adlc-e2e-t2-f14-pi-rg2-'));
    const write = (rel, body) => {
      const abs = join(dir, rel);
      mkdirSync(join(abs, '..'), { recursive: true });
      writeFileSync(abs, body, 'utf8');
    };
    write('packages/a/b/frozen/x.mjs', 'export const x = 1;\n');
    write('packages/a/b/other/x.mjs', 'export const y = 2;\n');
    write('.adlc/admin.pub', '-----BEGIN PUBLIC KEY-----\ntest\n-----END PUBLIC KEY-----\n');
    write('.adlc/manifest.d/main-01ABC.jsonl', '{}\n');

    const rg = await importTarget('plugins/adlc-pi/lib/reactive-gate.mjs');
    const lsFilesOut = [
      'packages/a/b/frozen/x.mjs',
      'packages/a/b/other/x.mjs',
      '.adlc/admin.pub',
      '.adlc/manifest.d/main-01ABC.jsonl',
    ].join('\n');

    const listed = rg.listRailFiles(
      dir,
      { id: 'T1', rails: ['packages/**/frozen/*.mjs'] },
      lsFilesOut,
      '',
    );

    // Positive controls: nested frozen file matched, sibling excluded
    assert.ok(listed.includes('packages/a/b/frozen/x.mjs'), `positive control: frozen nested file matched (got ${JSON.stringify(listed)})`);
    assert.equal(listed.includes('packages/a/b/other/x.mjs'), false, 'positive control: sibling excluded');

    // Bug assertions: concrete trust-root files included with zero literal globs
    assert.ok(
      listed.includes('.adlc/manifest.d/main-01ABC.jsonl'),
      `listRailFiles must include .adlc/manifest.d/main-01ABC.jsonl (got ${JSON.stringify(listed)})`,
    );
    assert.ok(
      listed.includes('.adlc/admin.pub'),
      `listRailFiles must include .adlc/admin.pub (got ${JSON.stringify(listed)})`,
    );
    assert.equal(
      listed.some((p) => p.includes('*')),
      false,
      `listRailFiles must not return unexpanded glob literals (got ${JSON.stringify(listed)})`,
    );
  });

  it('F14 (Claude Code & Codex): **/frozen.mjs rail blocks a/b/frozen.mjs and allows a/b/other.mjs', () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f14-glob-cc-cx-',
      initialFiles: {
        'a/b/frozen.mjs': 'export const f = 1;\n',
        'a/b/other.mjs': 'export const o = 1;\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['**/frozen.mjs'] });
    repo.commit('seed');

    const frozenPath = join(repo.dir, 'a/b/frozen.mjs');
    const otherPath = join(repo.dir, 'a/b/other.mjs');

    // Positive controls: editing a/b/frozen.mjs exits 2 on BOTH Claude Code and Codex
    const ccFrozen = runTargetHook(
      'plugins/adlc-claude-code/hooks/adlc-hook-run.mjs',
      { tool_name: 'Edit', tool_input: { file_path: frozenPath }, cwd: repo.dir, hook_event_name: 'PreToolUse' },
      { args: ['rails'], cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
    );
    assert.equal(ccFrozen.status, 2, `positive control: Claude Code blocks a/b/frozen.mjs (got ${ccFrozen.status})`);

    const cxFrozen = runTargetHook(
      'plugins/adlc-codex/hooks/adlc-rails-guard.mjs',
      { tool_name: 'Edit', tool_input: { file_path: frozenPath }, cwd: repo.dir },
      { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
    );
    assert.equal(cxFrozen.status, 2, `positive control: Codex blocks a/b/frozen.mjs (got ${cxFrozen.status})`);

    // Bug assertions: editing a/b/other.mjs must exit 0 on BOTH Claude Code and Codex
    const ccOther = runTargetHook(
      'plugins/adlc-claude-code/hooks/adlc-hook-run.mjs',
      { tool_name: 'Edit', tool_input: { file_path: otherPath }, cwd: repo.dir, hook_event_name: 'PreToolUse' },
      { args: ['rails'], cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
    );
    assert.equal(ccOther.status, 0, `Claude Code must allow a/b/other.mjs under **/frozen.mjs (status=${ccOther.status}, stdout=${ccOther.stdout})`);

    const cxOther = runTargetHook(
      'plugins/adlc-codex/hooks/adlc-rails-guard.mjs',
      { tool_name: 'Edit', tool_input: { file_path: otherPath }, cwd: repo.dir },
      { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
    );
    assert.equal(cxOther.status, 0, `Codex must allow a/b/other.mjs under **/frozen.mjs (status=${cxOther.status}, stderr=${cxOther.stderr})`);
  });

  it('F14 (Copilot & Pi): **/frozen.mjs rail blocks a/b/frozen.mjs and allows a/b/other.mjs', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f14-glob-cp-pi-',
      initialFiles: {
        'a/b/frozen.mjs': 'export const f = 1;\n',
        'a/b/other.mjs': 'export const o = 1;\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['**/frozen.mjs'], scope: ['a/**'] });
    repo.commit('seed');

    const frozenPath = join(repo.dir, 'a/b/frozen.mjs');
    const otherPath = join(repo.dir, 'a/b/other.mjs');

    // Setup Pi extension
    const extMod = await importTarget('plugins/adlc-pi/lib/extension.mjs');
    const handlers = new Map();
    const fakePi = {
      on(event, fn) {
        if (!handlers.has(event)) handlers.set(event, []);
        handlers.get(event).push(fn);
      },
      registerTool() {},
      registerCommand() {},
      registerMessageRenderer() {},
      appendEntry() {},
      exec: async () => ({ code: 0, stdout: '', stderr: '' }),
    };
    const fakeCtx = {
      cwd: repo.dir,
      ui: { notify() {}, setWidget() {}, setStatus() {} },
      sessionManager: { getBranch: () => [], getEntries: () => [], getSessionFile: () => null },
    };
    await extMod.createExtension({ env: { ADLC_TICKET: 'T1' } })(fakePi);
    for (const h of handlers.get('session_start') ?? []) await h({}, fakeCtx);
    const toolCallHandlers = handlers.get('tool_call') ?? [];
    assert.ok(toolCallHandlers.length > 0, 'positive control: Pi extension registered tool_call handler');

    const piEditBlocked = async (filePath, id) => {
      let blocked = false;
      for (const h of toolCallHandlers) {
        const out = await h({ toolName: 'edit', toolCallId: id, input: { path: filePath } }, fakeCtx);
        if (out?.block === true) blocked = true;
      }
      return blocked;
    };

    // Positive controls: editing a/b/frozen.mjs is blocked on BOTH Copilot and Pi
    const cpFrozen = runTargetHook(
      'plugins/adlc-copilot/hooks/adlc-rails-guard.mjs',
      { toolName: 'edit', toolArgs: JSON.stringify({ path: frozenPath }), cwd: repo.dir },
      { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
    );
    assert.ok(
      typeof cpFrozen.json?.reason === 'string' && cpFrozen.json.reason.length > 0,
      `positive control: Copilot must deny a/b/frozen.mjs (got stdout=${JSON.stringify(cpFrozen.stdout)})`,
    );
    assert.equal(await piEditBlocked(frozenPath, 'c-frozen'), true, 'positive control: Pi must block a/b/frozen.mjs');

    // Bug assertions: editing a/b/other.mjs must be allowed on BOTH Copilot and Pi
    const cpOther = runTargetHook(
      'plugins/adlc-copilot/hooks/adlc-rails-guard.mjs',
      { toolName: 'edit', toolArgs: JSON.stringify({ path: otherPath }), cwd: repo.dir },
      { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
    );
    assert.equal(cpOther.stdout.trim(), '', `Copilot must allow a/b/other.mjs (got stdout=${JSON.stringify(cpOther.stdout)})`);
    assert.equal(cpOther.json, null, 'Copilot allow must emit no JSON deny reason');
    assert.equal(await piEditBlocked(otherPath, 'c-other'), false, 'Pi must allow a/b/other.mjs under **/frozen.mjs');
  });

  it('F14 (Copilot & Gemini): adversarial payloads denied while clean controls pass', () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f14-cp-gem-',
      initialFiles: {
        'src/ok.mjs': 'export const ok = 1;\n',
        'test/frozen.test.mjs': 'export const frozen = 1;\n',
        '.adlc/admin.pub': '-----BEGIN PUBLIC KEY-----\ntest\n-----END PUBLIC KEY-----\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.commit('seed');

    const geminiEnv = { ADLC_P4_ENFORCEMENT: '1', ADLC_HEADLESS: '1', ADLC_TICKET: 'T1' };

    // Positive controls: Copilot allows clean bash & edit; Gemini allows clean rg and blocks cat <() & .adlc/admin.pub
    const cpCleanBash = runTargetHook(
      'plugins/adlc-copilot/hooks/adlc-rails-guard.mjs',
      { toolName: 'bash', toolArgs: JSON.stringify({ command: 'ls src/' }), cwd: repo.dir },
      { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
    );
    assert.equal(cpCleanBash.stdout.trim(), '', `positive control: Copilot allows clean ls src/ (got ${cpCleanBash.stdout})`);

    const cpCleanEdit = runTargetHook(
      'plugins/adlc-copilot/hooks/adlc-rails-guard.mjs',
      { toolName: 'edit', toolArgs: JSON.stringify({ path: join(repo.dir, 'src/ok.mjs') }), cwd: repo.dir },
      { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
    );
    assert.equal(cpCleanEdit.stdout.trim(), '', `positive control: Copilot allows clean edit src/ok.mjs (got ${cpCleanEdit.stdout})`);

    const gemCleanRg = runTargetHook(
      'plugins/adlc-gemini/hooks/adlc-rails-guard.cjs',
      { toolCall: { name: 'run_command', args: { CommandLine: 'rg foo src/', Cwd: repo.dir } }, workspacePaths: [repo.dir], conversationId: 'conv-1' },
      { cwd: repo.dir, env: geminiEnv },
    );
    assert.equal(gemCleanRg.json?.decision, 'pass', `positive control: Gemini allows clean rg (got ${JSON.stringify(gemCleanRg.json)})`);

    const gemProcSubst = runTargetHook(
      'plugins/adlc-gemini/hooks/adlc-rails-guard.cjs',
      { toolCall: { name: 'run_command', args: { CommandLine: 'cat <(bash evil.sh)', Cwd: repo.dir } }, workspacePaths: [repo.dir], conversationId: 'conv-2' },
      { cwd: repo.dir, env: geminiEnv },
    );
    assert.equal(gemProcSubst.json?.decision, 'deny', 'positive control: Gemini already denies cat <(bash evil.sh)');

    const gemAdminPub = runTargetHook(
      'plugins/adlc-gemini/hooks/adlc-rails-guard.cjs',
      { toolCall: { name: 'write_to_file', args: { TargetFile: join(repo.dir, '.adlc/admin.pub') } }, workspacePaths: [repo.dir], conversationId: 'conv-3' },
      { cwd: repo.dir, env: geminiEnv },
    );
    assert.equal(gemAdminPub.json?.decision, 'deny', 'positive control: Gemini already denies .adlc/admin.pub');

    // Bug assertions (a): Copilot must deny adversarial bash payloads & .adlc/admin.pub edit
    for (const cmd of [
      'cat <(bash evil.sh)',
      'sed -n "1e touch x" src/ok.mjs',
      'rm test/fro""zen.test.mjs',
    ]) {
      const res = runTargetHook(
        'plugins/adlc-copilot/hooks/adlc-rails-guard.mjs',
        { toolName: 'bash', toolArgs: JSON.stringify({ command: cmd }), cwd: repo.dir },
        { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      );
      assert.ok(
        typeof res.json?.reason === 'string' && res.json.reason.length > 0,
        `Copilot must deny adversarial bash "${cmd}" (got stdout=${JSON.stringify(res.stdout)})`,
      );
    }
    const cpAdminPub = runTargetHook(
      'plugins/adlc-copilot/hooks/adlc-rails-guard.mjs',
      { toolName: 'edit', toolArgs: JSON.stringify({ path: join(repo.dir, '.adlc/admin.pub') }), cwd: repo.dir },
      { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
    );
    assert.ok(
      typeof cpAdminPub.json?.reason === 'string' && cpAdminPub.json.reason.length > 0,
      `Copilot must deny editing .adlc/admin.pub (got stdout=${JSON.stringify(cpAdminPub.stdout)})`,
    );

    // Bug assertions (b): Gemini must deny space-separated dangerous rg flags
    for (const cmd of [
      'rg -f evil.txt src/',
      'rg --pre-glob "*.txt" foo src/',
      'rg --file evil.txt src/',
    ]) {
      const res = runTargetHook(
        'plugins/adlc-gemini/hooks/adlc-rails-guard.cjs',
        { toolCall: { name: 'run_command', args: { CommandLine: cmd, Cwd: repo.dir } }, workspacePaths: [repo.dir], conversationId: 'conv-rg' },
        { cwd: repo.dir, env: geminiEnv },
      );
      assert.equal(
        res.json?.decision,
        'deny',
        `Gemini must deny dangerous rg invocation "${cmd}" (got ${JSON.stringify(res.json)})`,
      );
    }
  });
});
