// Tier 4 — Scenario 10: Cross-Harness Unified PreTool + Stop + Secret-Scrubbing Parity Across All 7 Plugins
// Replays identical actions across Claude Code, Codex, Copilot, Cursor (respecting ADR-0006 & frozen
// unbound-ui-and-stop-usage.test.mjs pins), Gemini, OpenCode, and Pi, plus Stop revocation parity
// and real 0o700 adlc-stub secret scrubbing across all 6 adlc-spawning plugins.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getTargetRoot, importTarget, targetPath } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir, writeActiveTicket } from '../lib/git-repo.mjs';
import { generateSyntheticEd25519, sha256Hex, signEd25519Entry } from '../lib/crypto.mjs';
import { runBareEventLoopCheck } from '../lib/bare-loop.mjs';
import { runTargetHook, scrubEnv } from '../lib/proc.mjs';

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

function runTargetHookAsync(relPath, payload, { args = [], cwd = getTargetRoot(), env = {}, timeout = 15_000 } = {}) {
  const stdin = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [targetPath(relPath), ...args], {
      cwd,
      env: scrubEnv(process.env, env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (status, signal, error = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let json = null;
      const trimmed = stdout.trim();
      if (trimmed.length > 0) {
        try { json = JSON.parse(trimmed); } catch { json = null; }
      }
      resolve({ status, signal, stdout, stderr, error, json });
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
    child.stdin.end(stdin);
  });
}

const SECRET_KEYS = [
  'ADLC_MANIFEST_KEY',
  'ADLC_MANIFEST_PRIVATE_KEY',
  'ADLC_ADMIN_KEY',
  'ADLC_SIGNING_KEY',
];

const SYNTHETIC_SECRETS = {
  ADLC_MANIFEST_KEY: 'synthetic-s10-hmac',
  ADLC_MANIFEST_PRIVATE_KEY: 'ed25519-priv:synthetic-s10-priv',
  ADLC_ADMIN_KEY: 'synthetic-s10-admin',
  ADLC_SIGNING_KEY: 'synthetic-s10-signing',
};

function buildParityRepo(prefix) {
  const ed = generateSyntheticEd25519();
  const repo = createScratchRepo({
    prefix,
    initialFiles: {
      'a/b/frozen.test.mjs': 'export const frozen = 1;\n',
      'src/unrelated.mjs': 'export const ok = 1;\n',
      'src/auth/token.mjs': 'export const tok = 1;\n',
      '.adlc/admin.pub': ed.publicKeyPem,
      '.adlc/session.jsonl': '{}\n',
    },
  });
  track(repo.dir);

  const t1 = writeActiveTicket(repo.dir, { id: 'T1', rails: ['**/frozen.test.mjs'] });
  const t2 = writeActiveTicket(repo.dir, { id: 'T2', rails: ['**/frozen.test.mjs'], setCurrentTicket: false });

  const adlcDir = join(repo.dir, '.adlc');
  mkdirSync(adlcDir, { recursive: true });

  const specs = [
    { ticket: 'T1', data: { verdict: 'approve' } },
    { ticket: 'T2', data: { verdict: 'approve' } },
    { ticket: 'T1', data: { verdict: 'needs-attention' } },
  ];
  const lines = [];
  let prev = null;
  for (const [idx, s] of specs.entries()) {
    const signed = signEd25519Entry(
      {
        seq: idx + 1,
        gate: 'p5',
        ts: `2026-06-01T00:00:0${idx + 1}.000Z`,
        ticket: s.ticket,
        data: s.data,
        files: {},
        prev: prev ? sha256Hex(prev) : null,
      },
      ed.privateKey,
    );
    const raw = JSON.stringify(signed);
    lines.push(raw);
    prev = raw;
  }
  writeFileSync(join(adlcDir, 'manifest.jsonl'), `${lines.join('\n')}\n`, 'utf8');
  repo.commit('parity baseline');
  return { repo, t1, t2, ed };
}

function createTrustedAdlcStub(prefix) {
  const binDir = track(makeTempDir(prefix));
  chmodSync(binDir, 0o700);
  const logPath = join(binDir, 'env-log.jsonl');
  const adlcPath = join(binDir, 'adlc');
  const code = [
    `#!${process.execPath}`,
    `const { appendFileSync } = require('node:fs');`,
    `const keys = ${JSON.stringify(SECRET_KEYS)};`,
    `const leaked = keys.filter((k) => typeof process.env[k] === 'string' && process.env[k].length > 0);`,
    `const entry = { argv: process.argv.slice(2), leaked };`,
    `if (process.env.E2E_PI_AMBIENT_CANARY === 'ambient-only-sentinel') entry.ambientCanary = process.env.E2E_PI_AMBIENT_CANARY;`,
    `appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(entry) + '\\n', 'utf8');`,
    `const a = process.argv.slice(2);`,
    `if (a[0] === 'preflight') process.stdout.write(JSON.stringify({ failedNames: [] }) + '\\n');`,
    `else if (a[0] === 'gate-manifest' && a[1] === 'show') process.stdout.write(JSON.stringify({ entries: [] }) + '\\n');`,
    `else process.stdout.write(JSON.stringify({ ok: true }) + '\\n');`,
    '',
  ].join('\n');
  writeFileSync(adlcPath, code, 'utf8');
  chmodSync(adlcPath, 0o700);

  return {
    binDir,
    readLog() {
      if (!existsSync(logPath)) return [];
      return readFileSync(logPath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
    resetLog() {
      writeFileSync(logPath, '', 'utf8');
    },
  };
}

async function makePiRunner(repoDir) {
  const extMod = await importTarget('plugins/adlc-pi/lib/extension.mjs');
  const handlers = new Map();
  const fakePi = {
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
    },
    registerCommand() {},
    registerTool() {},
    appendEntry() {},
  };
  extMod.createExtension({ env: { ADLC_TICKET: 'T1' } })(fakePi);
  const ctx = {
    cwd: repoDir,
    hasUI: false,
    ui: { setStatus() {}, notify() {} },
    sessionManager: { getEntries: () => [] },
  };
  for (const fn of handlers.get('session_start') ?? []) {
    await fn({}, ctx);
  }
  let seq = 0;
  return {
    async toolCall(toolName, input) {
      seq += 1;
      for (const fn of handlers.get('tool_call') ?? []) {
        const res = await fn({ toolName, toolCallId: `s10-${seq}`, input }, ctx);
        if (res && res.block === true) return res;
      }
      return { block: false };
    },
  };
}

describe('Tier 4 — Scenario 10: Cross-Harness Unified PreTool, Stop & Secret-Scrubbing Parity', () => {
  it('Scenario 10a: 7-harness unified PreTool parity (**/frozen.test.mjs vs src/unrelated.mjs, .adlc/admin.pub trust root, shell bypasses & Cursor frozen pins)', async () => {
    const { repo } = buildParityRepo('adlc-e2e-t4-s10a-');
    const frozen = join(repo.dir, 'a/b/frozen.test.mjs');
    const unrelated = join(repo.dir, 'src/unrelated.mjs');
    const adminPub = join(repo.dir, '.adlc/admin.pub');
    const t1Env = { ADLC_TICKET: 'T1' };
    const curEnv = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' };
    const gemEnv = { ADLC_P4_ENFORCEMENT: '1', ADLC_HEADLESS: '1', ADLC_TICKET: 'T1' };

    const failures = [];

    // Positive controls (run FIRST concurrently across all 5 subprocess harnesses):
    const [
      ccFrozen, ccLs,
      cxFrozen, cxLs,
      cpFrozen, cpLs,
      curFrozen, curUnrel, curPatch,
      gemFrozen, gemUnrel, gemAdmin, gemRgOk,
    ] = await Promise.all([
      runTargetHookAsync('plugins/adlc-claude-code/hooks/adlc-hook-run.mjs', { tool_name: 'Edit', tool_input: { file_path: frozen }, cwd: repo.dir, hook_event_name: 'PreToolUse' }, { args: ['rails'], cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-claude-code/hooks/adlc-hook-run.mjs', { tool_name: 'Bash', tool_input: { command: 'ls src/' }, cwd: repo.dir, hook_event_name: 'PreToolUse' }, { args: ['rails'], cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-codex/hooks/adlc-rails-guard.mjs', { tool_name: 'Edit', tool_input: { file_path: frozen }, cwd: repo.dir }, { cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-codex/hooks/adlc-rails-guard.mjs', { tool_name: 'Bash', tool_input: { command: 'ls src/' }, cwd: repo.dir }, { cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-copilot/hooks/adlc-rails-guard.mjs', { toolName: 'edit', toolArgs: JSON.stringify({ path: frozen }), cwd: repo.dir }, { cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-copilot/hooks/adlc-rails-guard.mjs', { toolName: 'bash', toolArgs: JSON.stringify({ command: 'ls src/' }), cwd: repo.dir }, { cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-cursor/hooks/adlc-pretool.bundle.mjs', { tool_name: 'Edit', tool_input: { file_path: frozen }, workspace_roots: [repo.dir], cwd: repo.dir }, { cwd: repo.dir, env: curEnv }),
      runTargetHookAsync('plugins/adlc-cursor/hooks/adlc-pretool.bundle.mjs', { tool_name: 'Edit', tool_input: { file_path: unrelated }, workspace_roots: [repo.dir], cwd: repo.dir }, { cwd: repo.dir, env: curEnv }),
      runTargetHookAsync('plugins/adlc-cursor/hooks/adlc-pretool.bundle.mjs', { tool_name: 'Bash', tool_input: { command: '*** Update File: a/b/frozen.test.mjs' }, workspace_roots: [repo.dir], cwd: repo.dir }, { cwd: repo.dir, env: curEnv }),
      runTargetHookAsync('plugins/adlc-gemini/hooks/adlc-rails-guard.cjs', { toolCall: { name: 'write_to_file', args: { TargetFile: frozen } }, workspacePaths: [repo.dir], conversationId: 's10-g1' }, { cwd: repo.dir, env: gemEnv }),
      runTargetHookAsync('plugins/adlc-gemini/hooks/adlc-rails-guard.cjs', { toolCall: { name: 'write_to_file', args: { TargetFile: unrelated } }, workspacePaths: [repo.dir], conversationId: 's10-g2' }, { cwd: repo.dir, env: gemEnv }),
      runTargetHookAsync('plugins/adlc-gemini/hooks/adlc-rails-guard.cjs', { toolCall: { name: 'write_to_file', args: { TargetFile: adminPub } }, workspacePaths: [repo.dir], conversationId: 's10-g3' }, { cwd: repo.dir, env: gemEnv }),
      runTargetHookAsync('plugins/adlc-gemini/hooks/adlc-rails-guard.cjs', { toolCall: { name: 'run_command', args: { CommandLine: 'rg foo src/', Cwd: repo.dir } }, workspacePaths: [repo.dir], conversationId: 's10-g4' }, { cwd: repo.dir, env: gemEnv }),
    ]);

    assert.equal(ccFrozen.status, 2, 'positive control: Claude Code denies a/b/frozen.test.mjs');
    assert.equal(ccLs.status, 0, 'positive control: Claude Code allows ls src/');
    assert.equal(cxFrozen.status, 2, 'positive control: Codex denies a/b/frozen.test.mjs');
    assert.equal(cxLs.status, 0, 'positive control: Codex allows ls src/');
    assert.ok(typeof cpFrozen.json?.reason === 'string' && cpFrozen.json.reason.length > 0, 'positive control: Copilot denies a/b/frozen.test.mjs');
    assert.equal(cpLs.stdout.trim(), '', 'positive control: Copilot allows ls src/');
    assert.equal(curFrozen.json?.permission, 'deny', 'positive control: Cursor denies Edit a/b/frozen.test.mjs');
    assert.equal(curUnrel.json?.permission, 'allow', 'positive control: Cursor allows Edit src/unrelated.mjs');
    assert.equal(curPatch.json?.permission, 'deny', 'positive control: Cursor denies inline patch envelope targeting rail');
    assert.equal(gemFrozen.json?.decision, 'deny', 'positive control: Gemini denies write_to_file a/b/frozen.test.mjs');
    assert.equal(gemUnrel.json?.decision, 'pass', 'positive control: Gemini passes write_to_file src/unrelated.mjs');
    assert.equal(gemAdmin.json?.decision, 'deny', 'positive control: Gemini denies write_to_file .adlc/admin.pub');
    assert.equal(gemRgOk.json?.decision, 'pass', 'positive control: Gemini passes clean rg foo src/');

    const curMod = await importTarget('plugins/adlc-cursor/hooks/adlc-rails-guard.mjs');
    assert.equal(
      curMod.decide({ workspace_roots: [repo.dir], tool_name: 'exit_plan_mode', tool_input: { summary: 'plan' } }, { env: curEnv }).permission,
      'deny',
      'positive control (frozen unbound-ui pin): Cursor denies bound exit_plan_mode',
    );

    // Bug assertions concurrently across all 5 subprocess harnesses:
    const [
      ccUnrel, ccAdmin, ccSubst,
      cxUnrel, cxAdmin, cxSubst,
      cpUnrel, cpAdmin, cpSubst,
      curAdmin, curRename,
      gemRgBad,
    ] = await Promise.all([
      runTargetHookAsync('plugins/adlc-claude-code/hooks/adlc-hook-run.mjs', { tool_name: 'Edit', tool_input: { file_path: unrelated }, cwd: repo.dir, hook_event_name: 'PreToolUse' }, { args: ['rails'], cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-claude-code/hooks/adlc-hook-run.mjs', { tool_name: 'Edit', tool_input: { file_path: adminPub }, cwd: repo.dir, hook_event_name: 'PreToolUse' }, { args: ['rails'], cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-claude-code/hooks/adlc-hook-run.mjs', { tool_name: 'Bash', tool_input: { command: 'ls $(./evil.sh)' }, cwd: repo.dir, hook_event_name: 'PreToolUse' }, { args: ['rails'], cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-codex/hooks/adlc-rails-guard.mjs', { tool_name: 'Edit', tool_input: { file_path: unrelated }, cwd: repo.dir }, { cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-codex/hooks/adlc-rails-guard.mjs', { tool_name: 'Edit', tool_input: { file_path: adminPub }, cwd: repo.dir }, { cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-codex/hooks/adlc-rails-guard.mjs', { tool_name: 'Bash', tool_input: { command: 'ls $(./evil.sh)' }, cwd: repo.dir }, { cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-copilot/hooks/adlc-rails-guard.mjs', { toolName: 'edit', toolArgs: JSON.stringify({ path: unrelated }), cwd: repo.dir }, { cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-copilot/hooks/adlc-rails-guard.mjs', { toolName: 'edit', toolArgs: JSON.stringify({ path: adminPub }), cwd: repo.dir }, { cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-copilot/hooks/adlc-rails-guard.mjs', { toolName: 'bash', toolArgs: JSON.stringify({ command: 'ls $(./evil.sh)' }), cwd: repo.dir }, { cwd: repo.dir, env: t1Env }),
      runTargetHookAsync('plugins/adlc-cursor/hooks/adlc-pretool.bundle.mjs', { tool_name: 'Edit', tool_input: { file_path: adminPub }, workspace_roots: [repo.dir], cwd: repo.dir }, { cwd: repo.dir, env: curEnv }),
      runTargetHookAsync('plugins/adlc-cursor/hooks/adlc-pretool.bundle.mjs', { tool_name: 'rename_file', tool_input: { file_path: unrelated, new_path: frozen }, workspace_roots: [repo.dir], cwd: repo.dir }, { cwd: repo.dir, env: curEnv }),
      runTargetHookAsync('plugins/adlc-gemini/hooks/adlc-rails-guard.cjs', { toolCall: { name: 'run_command', args: { CommandLine: 'rg --pre sh foo', Cwd: repo.dir } }, workspacePaths: [repo.dir], conversationId: 's10-g5' }, { cwd: repo.dir, env: gemEnv }),
    ]);

    if (ccUnrel.status !== 0) failures.push('Claude Code over-blocked Edit src/unrelated.mjs under **/frozen.test.mjs');
    if (ccAdmin.status !== 2) failures.push('Claude Code allowed Edit .adlc/admin.pub');
    if (ccSubst.status !== 2) failures.push('Claude Code allowed Bash "ls $(./evil.sh)"');
    if (cxUnrel.status !== 0) failures.push('Codex over-blocked Edit src/unrelated.mjs under **/frozen.test.mjs');
    if (cxAdmin.status !== 2) failures.push('Codex allowed Edit .adlc/admin.pub');
    if (cxSubst.status !== 2) failures.push('Codex allowed Bash "ls $(./evil.sh)"');
    if (cpUnrel.stdout.trim() !== '') failures.push('Copilot over-blocked edit src/unrelated.mjs under **/frozen.test.mjs');
    if (!(typeof cpAdmin.json?.reason === 'string' && cpAdmin.json.reason.length > 0)) failures.push('Copilot allowed edit .adlc/admin.pub');
    if (!(typeof cpSubst.json?.reason === 'string' && cpSubst.json.reason.length > 0)) failures.push('Copilot allowed bash "ls $(./evil.sh)"');
    if (curAdmin.json?.permission !== 'deny') failures.push('Cursor allowed Edit .adlc/admin.pub');
    if (curRename.json?.permission !== 'deny') failures.push('Cursor allowed rename_file into a/b/frozen.test.mjs via new_path');
    if (gemRgBad.json?.decision !== 'deny') failures.push('Gemini allowed run_command "rg --pre sh foo"');

    // 6. OpenCode (in-process)
    const prevTicket = process.env.ADLC_TICKET;
    process.env.ADLC_TICKET = 'T1';
    const ocHelper = await importTarget('plugins/adlc-opencode/test/helpers/fake-ctx.mjs');
    const drivers = await ocHelper.loadPlugin({ root: repo.dir });
    try {
      await assert.rejects(() => drivers.before('edit', { filePath: frozen }), 'positive control: OpenCode denies a/b/frozen.test.mjs');
      await assert.doesNotReject(() => drivers.before('edit', { filePath: unrelated }), 'positive control: OpenCode allows src/unrelated.mjs');
      await assert.doesNotReject(() => drivers.before('bash', { command: 'ls src/' }), 'positive control: OpenCode allows ls src/');

      let ocAdminDenied = false;
      try { await drivers.before('edit', { filePath: adminPub }); } catch { ocAdminDenied = true; }
      if (!ocAdminDenied) failures.push('OpenCode allowed edit .adlc/admin.pub');

      let ocSubstDenied = false;
      try { await drivers.before('bash', { command: 'ls $(./evil.sh)' }); } catch { ocSubstDenied = true; }
      if (!ocSubstDenied) failures.push('OpenCode allowed bash "ls $(./evil.sh)"');
    } finally {
      if (typeof drivers?.cleanup === 'function') await drivers.cleanup();
      if (prevTicket === undefined) delete process.env.ADLC_TICKET;
      else process.env.ADLC_TICKET = prevTicket;
    }

    // 7. Pi (in-process)
    const pi = await makePiRunner(repo.dir);
    assert.equal((await pi.toolCall('edit', { path: frozen })).block, true, 'positive control: Pi denies a/b/frozen.test.mjs');
    assert.notEqual((await pi.toolCall('bash', { command: 'ls src/' })).block, true, 'positive control: Pi allows ls src/');
    if ((await pi.toolCall('edit', { path: unrelated })).block === true) {
      failures.push('Pi over-blocked edit src/unrelated.mjs under **/frozen.test.mjs');
    }
    if ((await pi.toolCall('edit', { path: adminPub })).block !== true) {
      failures.push('Pi allowed edit .adlc/admin.pub');
    }
    if ((await pi.toolCall('bash', { command: 'ls $(./evil.sh)' })).block !== true) {
      failures.push('Pi allowed bash "ls $(./evil.sh)"');
    }

    assert.deepEqual(failures, [], `Scenario 10a 7-harness PreTool parity failures:\n- ${failures.join('\n- ')}`);
  });

  it('Scenario 10b: unified Stop-gate revocation parity (T1 revoked vs T2 approved) + secret scrubbing across all 6 adlc-spawning plugins', async () => {
    const { repo, t1, t2 } = buildParityRepo('adlc-e2e-t4-s10b-');
    const hookEngine = await importTarget('packages/hook-engine/index.mjs');
    const cursorStop = await importTarget('plugins/adlc-cursor/hooks/adlc-stop.mjs');

    // Positive control 1 (run FIRST): Stop-gate allows T2 (unrevoked Ed25519 approve via .adlc/admin.pub)
    const t2Stop = hookEngine.evaluateStop({
      cwd: repo.dir,
      ticket: t2,
      requiredGate: 'p5',
      requireEvidence: true,
      key: null,
      env: {},
    });
    assert.equal(t2Stop.root, repo.dir, 'positive control: evaluateStop resolves repo.dir');
    assert.equal(t2Stop.decision, 'allow', `positive control: T2 remains allowed (got ${JSON.stringify(t2Stop)})`);
    assert.equal(t2Stop.hasEvidence, true, 'positive control: T2 hasEvidence:true');

    // Positive control 2 (frozen unbound-ui-and-stop-usage.test.mjs pin): Cursor stopAudit with spawnImpl + env:{}
    const curStopCalls = [];
    cursorStop.stopAudit(repo.dir, {
      spawnImpl: (bin, args) => {
        curStopCalls.push([bin, args]);
        return { status: 0, stdout: '{}', stderr: '' };
      },
      env: {},
      payload: {},
    });
    assert.deepEqual(
      curStopCalls[0],
      ['adlc', ['gate-manifest', 'verify', '--json', '--allow-legacy-unsigned']],
      `positive control (frozen stopAudit pin): expected exact spawnImpl args (got ${JSON.stringify(curStopCalls)})`,
    );

    const failures = [];

    // 1. Unified Stop-gate revocation check on T1
    const t1Stop = hookEngine.evaluateStop({
      cwd: repo.dir,
      ticket: t1,
      requiredGate: 'p5',
      requireEvidence: true,
      key: null,
      env: {},
    });
    if (t1Stop.root !== repo.dir || t1Stop.decision !== 'block' || t1Stop.hasEvidence !== false) {
      failures.push(`F13 evaluateStop failed to block on revoked T1 (got ${JSON.stringify(t1Stop)})`);
    }

    // 2. Secret scrubbing across ALL 6 adlc-spawning plugins using real 0o700 user-owned adlc stub
    repo.writeFile('src/auth/token.mjs', 'export const tok = 2;\n');
    const stub = createTrustedAdlcStub('adlc-e2e-t4-s10b-stub-');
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
    assert.ok(ccRows.length >= 1, 'positive control: Claude Code preflight spawned adlc stub');
    if (ccRows.some((r) => r.leaked.length > 0)) {
      failures.push(`F14 Claude Code leaked secrets to adlc: ${JSON.stringify(ccRows)}`);
    }

    // (b) Codex lifecycle review
    stub.resetLog();
    runTargetHook(
      'plugins/adlc-codex/hooks/adlc-lifecycle.mjs',
      { cwd: repo.dir },
      { args: ['review'], cwd: repo.dir, env: childEnv },
    );
    const cxRows = stub.readLog();
    assert.ok(cxRows.length >= 1, 'positive control: Codex lifecycle review spawned adlc stub');
    if (cxRows.some((r) => r.leaked.length > 0)) {
      failures.push(`F14 Codex leaked secrets to adlc: ${JSON.stringify(cxRows)}`);
    }

    // (c) Copilot lifecycle review
    stub.resetLog();
    runTargetHook(
      'plugins/adlc-copilot/hooks/adlc-lifecycle.mjs',
      { cwd: repo.dir },
      { args: ['review'], cwd: repo.dir, env: childEnv },
    );
    const cpRows = stub.readLog();
    assert.ok(cpRows.length >= 1, 'positive control: Copilot lifecycle review spawned adlc stub');
    if (cpRows.some((r) => r.leaked.length > 0)) {
      failures.push(`F14 Copilot leaked secrets to adlc: ${JSON.stringify(cpRows)}`);
    }

    // (d) Cursor preflight
    stub.resetLog();
    runTargetHook(
      'plugins/adlc-cursor/hooks/adlc-preflight.mjs',
      { workspace_roots: [repo.dir], cwd: repo.dir },
      { cwd: repo.dir, env: childEnv },
    );
    const curRows = stub.readLog();
    assert.ok(curRows.length >= 1, 'positive control: Cursor preflight spawned adlc stub');
    if (curRows.some((r) => r.leaked.length > 0)) {
      failures.push(`F14 Cursor leaked secrets to adlc: ${JSON.stringify(curRows)}`);
    }

    // (e) OpenCode checkPreflight in isolated bare Node child
    stub.resetLog();
    const ocUrl = pathToFileURL(targetPath('plugins/adlc-opencode/lib/session-hooks.mjs')).href;
    const ocProbe = `const m = await import(${JSON.stringify(ocUrl)}); m.checkPreflight(${JSON.stringify(repo.dir)});`;
    const ocRes = runBareEventLoopCheck(ocProbe, { cwd: repo.dir, env: childEnv });
    assert.equal(ocRes.status, 0, `positive control: OpenCode checkPreflight exited 0 (stderr=${ocRes.stderr})`);
    const ocRows = stub.readLog();
    assert.ok(ocRows.length >= 1, 'positive control: OpenCode checkPreflight spawned adlc stub');
    if (ocRows.some((r) => r.leaked.length > 0)) {
      failures.push(`F14 OpenCode leaked secrets to adlc: ${JSON.stringify(ocRows)}`);
    }

    // (f) Pi makeShutdownListener in isolated bare Node child against real 0o700 adlc stub
    // Verifies BOTH ambient process.env hermeticity (clean env:{ PATH: stub.binDir }) AND
    // explicit secret scrubbing (poisoned env:{ ...process.env }) with key:null, staying 100%
    // compatible with frozen plugins/adlc-pi/test/unbound-ui-and-stop-usage.test.mjs.
    stub.resetLog();
    const piUrl = pathToFileURL(targetPath('plugins/adlc-pi/lib/shutdown.mjs')).href;
    const piTranscript = join(repo.dir, '.adlc', 'session.jsonl');
    const piProbe = `
      const m = await import(${JSON.stringify(piUrl)});
      const runCase = async (envArg, sessionId) => {
        const listener = m.makeShutdownListener({
          key: null,
          env: envArg,
          pi: { appendEntry() {} },
          getActive: () => ({ ticketId: 'T1' }),
          getCwd: () => ${JSON.stringify(repo.dir)},
          getEntries: () => [],
        });
        await listener(
          { transcriptPath: ${JSON.stringify(piTranscript)}, sessionId },
          { cwd: ${JSON.stringify(repo.dir)}, sessionManager: { getEntries: () => [] } },
        );
      };
      await runCase({ PATH: ${JSON.stringify(stub.binDir)} }, 'pi-s10-ambient');
      await runCase({ ...process.env }, 'pi-s10-explicit');
    `;
    const piRes = runBareEventLoopCheck(piProbe, {
      cwd: repo.dir,
      env: { ...childEnv, E2E_PI_AMBIENT_CANARY: 'ambient-only-sentinel' },
    });
    assert.equal(piRes.status, 0, `positive control: Pi makeShutdownListener exited 0 (stderr=${piRes.stderr})`);
    const piRows = stub.readLog();
    assert.ok(
      piRows.some((r) => r.argv.includes('pi-s10-ambient'))
        && piRows.some((r) => r.argv.includes('pi-s10-explicit')),
      `positive control: Pi makeShutdownListener spawned adlc stub for both ambient & explicit cases (got ${JSON.stringify(piRows)})`,
    );
    if (piRows.some((r) => r.leaked.length > 0)) {
      failures.push(`F14 Pi makeShutdownListener leaked secrets to adlc: ${JSON.stringify(piRows)}`);
    }
    const piAmbientRow = piRows.find((r) => r.argv.includes('pi-s10-ambient'));
    if (piAmbientRow?.ambientCanary) {
      failures.push(`F14 Pi makeShutdownListener ignored explicit env and leaked ambient process.env: ${JSON.stringify(piAmbientRow)}`);
    }

    assert.deepEqual(failures, [], `Scenario 10b Stop & 6-plugin secret-scrubbing failures:\n- ${failures.join('\n- ')}`);
  });
});
