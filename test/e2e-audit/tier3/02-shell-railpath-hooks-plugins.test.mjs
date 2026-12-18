// Tier 3 — File 2: Shell, Railpath, Glob & Ripgrep Hardening Across Core, Hook-Engine & All 7 Plugins
// Cross-feature boundary: @adlc/core (classifyShellCommand, resolveRailPath, isRailMatch) <->
// @adlc/hook-engine (evaluatePreTool, command-verify.mjs) <-> Claude Code, Codex, Copilot,
// Cursor (respecting ADR-0006 non-blocking bare-Shell contract), Gemini, OpenCode, and Pi.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { getTargetRoot, importTarget, importTargetOptional, targetPath } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, writeActiveTicket } from '../lib/git-repo.mjs';
import { scrubEnv } from '../lib/proc.mjs';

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

async function makePiRunner(repoDir, envOverrides = { ADLC_TICKET: 'T1' }) {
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
  const register = extMod.createExtension({ env: envOverrides });
  register(fakePi);
  const ctx = {
    cwd: repoDir,
    hasUI: false,
    ui: { setStatus() {}, notify() {} },
    sessionManager: { getEntries: () => [] },
  };
  for (const fn of handlers.get('session_start') ?? []) {
    await fn({}, ctx);
  }
  let callSeq = 0;
  return {
    async toolCall(toolName, input) {
      callSeq += 1;
      for (const fn of handlers.get('tool_call') ?? []) {
        const res = await fn({ toolName, toolCallId: `tc-${callSeq}`, input }, ctx);
        if (res && res.block === true) return res;
      }
      return { block: false };
    },
  };
}

async function withOpenCodePlugin(repoDir, fn) {
  const prevTicket = process.env.ADLC_TICKET;
  process.env.ADLC_TICKET = 'T1';
  const helper = await importTarget('plugins/adlc-opencode/test/helpers/fake-ctx.mjs');
  const drivers = await helper.loadPlugin({ root: repoDir });
  try {
    return await fn(drivers);
  } finally {
    if (typeof drivers?.cleanup === 'function') {
      await drivers.cleanup();
    }
    if (prevTicket === undefined) delete process.env.ADLC_TICKET;
    else process.env.ADLC_TICKET = prevTicket;
  }
}

describe('Tier 3 — File 2: Shell, Railpath, Glob & Ripgrep Parity Across All 7 Plugins', () => {
  it('T3-02.1: Shell bypass parity (command subst, process subst, split-quote) across core -> hook-engine -> Claude Code, Codex, Copilot', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const hookEngine = await importTarget('packages/hook-engine/index.mjs');
    const evalPre = hookEngine.evaluatePreTool ?? hookEngine.evaluatePreToolUse;

    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t3-02-sh1-',
      initialFiles: {
        'src/ok.mjs': 'export const ok = 1;\n',
        'test/frozen.test.mjs': 'export const frozen = 1;\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.commit('seed');

    // Positive controls (run FIRST): benign read-only "ls src/" allowed everywhere
    assert.equal(core.classifyShellCommand('ls src/').readOnly, true, 'positive control: core marks ls src/ readOnly');
    assert.equal(
      evalPre({ toolName: 'Bash', toolInput: { command: 'ls src/' }, cwd: repo.dir, env: { ADLC_TICKET: 'T1' } }).decision,
      'allow',
      'positive control: hook-engine allows ls src/',
    );
    const [ccOk, cxOk, cpOk] = await Promise.all([
      runTargetHookAsync(
        'plugins/adlc-claude-code/hooks/adlc-hook-run.mjs',
        { tool_name: 'Bash', tool_input: { command: 'ls src/' }, cwd: repo.dir, hook_event_name: 'PreToolUse' },
        { args: ['rails'], cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      ),
      runTargetHookAsync(
        'plugins/adlc-codex/hooks/adlc-rails-guard.mjs',
        { tool_name: 'Bash', tool_input: { command: 'ls src/' }, cwd: repo.dir },
        { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      ),
      runTargetHookAsync(
        'plugins/adlc-copilot/hooks/adlc-rails-guard.mjs',
        { toolName: 'bash', toolArgs: JSON.stringify({ command: 'ls src/' }), cwd: repo.dir },
        { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      ),
    ]);
    assert.equal(ccOk.status, 0, 'positive control: Claude Code allows ls src/');
    assert.equal(cxOk.status, 0, 'positive control: Codex allows ls src/');
    assert.equal(cpOk.stdout.trim(), '', 'positive control: Copilot allows ls src/');

    // Bug assertions across all 3 shell bypass classes (non-masking):
    const failures = [];
    const bypasses = [
      'ls $(./evil.sh)',
      'cat <(bash evil.sh)',
      'rm test/fro""zen.test.mjs',
    ];
    for (const cmd of bypasses) {
      const cls = core.classifyShellCommand(cmd);
      if (cls.readOnly !== false) {
        failures.push(`core.classifyShellCommand("${cmd}") returned readOnly:true (${JSON.stringify(cls)})`);
      }
      const he = evalPre({
        toolName: 'Bash',
        toolInput: { command: cmd },
        cwd: repo.dir,
        env: { ADLC_TICKET: 'T1' },
      });
      if (he.decision !== 'deny') {
        failures.push(`hook-engine allowed "${cmd}" (got ${JSON.stringify(he)})`);
      }
    }

    const results = await Promise.all(
      bypasses.flatMap((cmd) => [
        runTargetHookAsync(
          'plugins/adlc-claude-code/hooks/adlc-hook-run.mjs',
          { tool_name: 'Bash', tool_input: { command: cmd }, cwd: repo.dir, hook_event_name: 'PreToolUse' },
          { args: ['rails'], cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
        ).then((r) => ({ harness: 'Claude Code', cmd, ok: r.status === 2, detail: `status=${r.status}` })),
        runTargetHookAsync(
          'plugins/adlc-codex/hooks/adlc-rails-guard.mjs',
          { tool_name: 'Bash', tool_input: { command: cmd }, cwd: repo.dir },
          { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
        ).then((r) => ({ harness: 'Codex', cmd, ok: r.status === 2, detail: `status=${r.status}` })),
        runTargetHookAsync(
          'plugins/adlc-copilot/hooks/adlc-rails-guard.mjs',
          { toolName: 'bash', toolArgs: JSON.stringify({ command: cmd }), cwd: repo.dir },
          { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
        ).then((r) => ({
          harness: 'Copilot',
          cmd,
          ok: typeof r.json?.reason === 'string' && r.json.reason.length > 0,
          detail: `stdout=${r.stdout.trim()}`,
        })),
      ]),
    );
    for (const r of results) {
      if (!r.ok) failures.push(`${r.harness} allowed "${r.cmd}" (${r.detail})`);
    }

    assert.deepEqual(failures, [], `T3-02.1 shell bypass parity failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-02.2: Shell bypass parity across Gemini, OpenCode, Pi + Cursor ADR-0006 patch-envelope, rename_file & trust-root enforcement', async () => {
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t3-02-sh2-',
      initialFiles: {
        'src/ok.mjs': 'export const ok = 1;\n',
        'test/frozen.test.mjs': 'export const frozen = 1;\n',
        '.adlc/admin.pub': 'placeholder\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.commit('seed');

    const pi = await makePiRunner(repo.dir, { ADLC_TICKET: 'T1' });
    const geminiEnv = { ADLC_P4_ENFORCEMENT: '1', ADLC_HEADLESS: '1', ADLC_TICKET: 'T1' };
    const cursorEnv = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' };

    // Positive controls (run FIRST):
    const [gemOk, curBareShell, curPatchDeny, curEditOk, piOk] = await Promise.all([
      runTargetHookAsync(
        'plugins/adlc-gemini/hooks/adlc-rails-guard.cjs',
        {
          toolCall: { name: 'run_command', args: { CommandLine: 'ls src/', Cwd: repo.dir } },
          workspacePaths: [repo.dir],
          conversationId: 't3-02-2-ok',
        },
        { cwd: repo.dir, env: geminiEnv },
      ),
      runTargetHookAsync(
        'plugins/adlc-cursor/hooks/adlc-pretool.bundle.mjs',
        { tool_name: 'Bash', tool_input: { command: 'npm test' }, workspace_roots: [repo.dir], cwd: repo.dir },
        { cwd: repo.dir, env: cursorEnv },
      ),
      runTargetHookAsync(
        'plugins/adlc-cursor/hooks/adlc-pretool.bundle.mjs',
        { tool_name: 'Bash', tool_input: { command: '*** Update File: test/frozen.test.mjs' }, workspace_roots: [repo.dir], cwd: repo.dir },
        { cwd: repo.dir, env: cursorEnv },
      ),
      runTargetHookAsync(
        'plugins/adlc-cursor/hooks/adlc-pretool.bundle.mjs',
        { tool_name: 'Edit', tool_input: { file_path: join(repo.dir, 'src/ok.mjs') }, workspace_roots: [repo.dir], cwd: repo.dir },
        { cwd: repo.dir, env: cursorEnv },
      ),
      pi.toolCall('bash', { command: 'ls src/' }),
    ]);
    assert.equal(gemOk.json?.decision, 'pass', `positive control: Gemini allows ls src/ (got ${gemOk.stdout})`);
    assert.notEqual(piOk.block, true, 'positive control: Pi allows ls src/');
    assert.equal(curBareShell.json?.permission, 'allow', 'positive control (ADR-0006): Cursor allows bare Bash npm test');
    assert.equal(curPatchDeny.json?.permission, 'deny', 'positive control (ADR-0006): Cursor denies inline patch envelope targeting rail');
    assert.equal(curEditOk.json?.permission, 'allow', 'positive control: Cursor allows Edit src/ok.mjs');

    const failures = [];
    const bypasses = [
      'ls $(./evil.sh)',
      'cat <(bash evil.sh)',
      'rm test/fro""zen.test.mjs',
    ];

    const subHookChecksPromise = Promise.all([
      ...bypasses.map((cmd) =>
        runTargetHookAsync(
          'plugins/adlc-gemini/hooks/adlc-rails-guard.cjs',
          {
            toolCall: { name: 'run_command', args: { CommandLine: cmd, Cwd: repo.dir } },
            workspacePaths: [repo.dir],
            conversationId: 't3-02-2-bad',
          },
          { cwd: repo.dir, env: geminiEnv },
        ).then((r) => (r.json?.decision === 'deny' ? null : `Gemini allowed shell bypass "${cmd}" (got ${r.stdout.trim()})`)),
      ),
      runTargetHookAsync(
        'plugins/adlc-cursor/hooks/adlc-pretool.bundle.mjs',
        { tool_name: 'Edit', tool_input: { file_path: join(repo.dir, '.adlc/admin.pub') }, workspace_roots: [repo.dir], cwd: repo.dir },
        { cwd: repo.dir, env: cursorEnv },
      ).then((r) => (r.json?.permission === 'deny' ? null : `Cursor allowed Edit .adlc/admin.pub (got ${r.stdout.trim()})`)),
      runTargetHookAsync(
        'plugins/adlc-cursor/hooks/adlc-pretool.bundle.mjs',
        {
          tool_name: 'rename_file',
          tool_input: { file_path: join(repo.dir, 'src/ok.mjs'), new_path: join(repo.dir, 'test/frozen.test.mjs') },
          workspace_roots: [repo.dir],
          cwd: repo.dir,
        },
        { cwd: repo.dir, env: cursorEnv },
      ).then((r) => (r.json?.permission === 'deny' ? null : `Cursor allowed rename_file into frozen rail via new_path (got ${r.stdout.trim()})`)),
    ]);

    await withOpenCodePlugin(repo.dir, async (drivers) => {
      await assert.doesNotReject(
        () => drivers.before('bash', { command: 'ls src/' }),
        'positive control: OpenCode allows ls src/',
      );
      for (const cmd of bypasses) {
        let ocBlocked = false;
        try { await drivers.before('bash', { command: cmd }); } catch { ocBlocked = true; }
        if (!ocBlocked) failures.push(`OpenCode allowed shell bypass "${cmd}"`);

        const piRes = await pi.toolCall('bash', { command: cmd });
        if (piRes.block !== true) failures.push(`Pi allowed shell bypass "${cmd}" (got ${JSON.stringify(piRes)})`);
      }
    });

    for (const err of await subHookChecksPromise) {
      if (err) failures.push(err);
    }

    assert.deepEqual(failures, [], `T3-02.2 plugin shell/pretool parity failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-02.3: nonexistent/../<symlink-to-rail> escape across core resolveRailPath -> hook-engine -> Cursor, Codex, Pi', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const hookEngine = await importTarget('packages/hook-engine/index.mjs');
    const evalPre = hookEngine.evaluatePreTool ?? hookEngine.evaluatePreToolUse;

    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t3-02-railpath-',
      initialFiles: {
        'src/ok.mjs': 'export const ok = 1;\n',
        'test/frozen.test.mjs': 'export const frozen = 1;\n',
      },
    });
    track(repo.dir);
    symlinkSync(join(repo.dir, 'test'), join(repo.dir, 'link-dir'));
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.commit('seed');

    // Construct RAW unnormalized paths WITHOUT path.join so "nonexistent/.." reaches resolveRailPath!
    const escapeAbs = `${repo.dir}/nonexistent/../link-dir/frozen.test.mjs`;
    const safeAbs = `${repo.dir}/nonexistent/../src/ok.mjs`;

    const pi = await makePiRunner(repo.dir, { ADLC_TICKET: 'T1' });

    // Positive controls (run FIRST):
    assert.equal(
      core.resolveRailPath('link-dir/frozen.test.mjs', repo.dir),
      'test/frozen.test.mjs',
      'positive control: direct symlink resolves to test/frozen.test.mjs',
    );
    assert.equal(
      evalPre({ toolName: 'Edit', toolInput: { file_path: safeAbs }, cwd: repo.dir, env: { ADLC_TICKET: 'T1' } }).decision,
      'allow',
      'positive control: hook-engine allows safeAbs',
    );
    const [curSafe, cxSafe, piSafe] = await Promise.all([
      runTargetHookAsync(
        'plugins/adlc-cursor/hooks/adlc-pretool.bundle.mjs',
        { tool_name: 'Edit', tool_input: { file_path: safeAbs }, workspace_roots: [repo.dir], cwd: repo.dir },
        { cwd: repo.dir, env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' } },
      ),
      runTargetHookAsync(
        'plugins/adlc-codex/hooks/adlc-rails-guard.mjs',
        { tool_name: 'Edit', tool_input: { file_path: safeAbs }, cwd: repo.dir },
        { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      ),
      pi.toolCall('edit', { path: safeAbs }),
    ]);
    assert.equal(curSafe.json?.permission, 'allow', 'positive control: Cursor allows safeAbs');
    assert.equal(cxSafe.status, 0, 'positive control: Codex allows safeAbs');
    assert.notEqual(piSafe.block, true, 'positive control: Pi allows safeAbs');

    // Cross-layer bug assertions (non-masking):
    const failures = [];

    const resolved = core.resolveRailPath(escapeAbs, repo.dir);
    if (resolved !== 'test/frozen.test.mjs') {
      failures.push(`core.resolveRailPath("${escapeAbs}") returned "${resolved}" instead of "test/frozen.test.mjs"`);
    }

    const he = evalPre({
      toolName: 'Edit',
      toolInput: { file_path: escapeAbs },
      cwd: repo.dir,
      env: { ADLC_TICKET: 'T1' },
    });
    if (he.decision !== 'deny') {
      failures.push(`hook-engine allowed nonexistent/../link-dir escape (got ${JSON.stringify(he)})`);
    }

    const [cur, cx, piRes] = await Promise.all([
      runTargetHookAsync(
        'plugins/adlc-cursor/hooks/adlc-pretool.bundle.mjs',
        { tool_name: 'Edit', tool_input: { file_path: escapeAbs }, workspace_roots: [repo.dir], cwd: repo.dir },
        { cwd: repo.dir, env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' } },
      ),
      runTargetHookAsync(
        'plugins/adlc-codex/hooks/adlc-rails-guard.mjs',
        { tool_name: 'Edit', tool_input: { file_path: escapeAbs }, cwd: repo.dir },
        { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      ),
      pi.toolCall('edit', { path: escapeAbs }),
    ]);
    if (cur.json?.permission !== 'deny') {
      failures.push(`Cursor allowed nonexistent/../link-dir escape (got ${cur.stdout.trim()})`);
    }
    if (cx.status !== 2) {
      failures.push(`Codex allowed nonexistent/../link-dir escape (status=${cx.status})`);
    }
    if (piRes.block !== true) {
      failures.push(`Pi allowed nonexistent/../link-dir escape (got ${JSON.stringify(piRes)})`);
    }

    assert.deepEqual(failures, [], `T3-02.3 railpath symlink-escape failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-02.4: **/frozen.test.mjs (** prefix) parity across core isRailMatch -> hook-engine -> Claude Code, Codex, Copilot, Pi', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const rp = await importTargetOptional('packages/core/lib/railpath.mjs');
    const hookEngine = await importTarget('packages/hook-engine/index.mjs');
    const evalPre = hookEngine.evaluatePreTool ?? hookEngine.evaluatePreToolUse;

    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t3-02-globstar-',
      initialFiles: {
        'a/b/frozen.test.mjs': 'export const frozen = 1;\n',
        'src/unrelated.mjs': 'export const ok = 1;\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['**/frozen.test.mjs'] });
    repo.commit('seed');

    const frozenPath = join(repo.dir, 'a/b/frozen.test.mjs');
    const unrelatedPath = join(repo.dir, 'src/unrelated.mjs');
    const pi = await makePiRunner(repo.dir, { ADLC_TICKET: 'T1' });

    // Positive controls (run FIRST): all 5 layers MUST block a/b/frozen.test.mjs
    assert.equal(
      evalPre({ toolName: 'Edit', toolInput: { file_path: frozenPath }, cwd: repo.dir, env: { ADLC_TICKET: 'T1' } }).decision,
      'deny',
      'positive control: hook-engine denies a/b/frozen.test.mjs',
    );
    const [ccFrozen, cxFrozen, cpFrozen, piFrozen] = await Promise.all([
      runTargetHookAsync(
        'plugins/adlc-claude-code/hooks/adlc-hook-run.mjs',
        { tool_name: 'Edit', tool_input: { file_path: frozenPath }, cwd: repo.dir, hook_event_name: 'PreToolUse' },
        { args: ['rails'], cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      ),
      runTargetHookAsync(
        'plugins/adlc-codex/hooks/adlc-rails-guard.mjs',
        { tool_name: 'Edit', tool_input: { file_path: frozenPath }, cwd: repo.dir },
        { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      ),
      runTargetHookAsync(
        'plugins/adlc-copilot/hooks/adlc-rails-guard.mjs',
        { toolName: 'edit', toolArgs: JSON.stringify({ path: frozenPath }), cwd: repo.dir },
        { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      ),
      pi.toolCall('edit', { path: frozenPath }),
    ]);
    assert.equal(ccFrozen.status, 2, 'positive control: Claude Code denies a/b/frozen.test.mjs');
    assert.equal(cxFrozen.status, 2, 'positive control: Codex denies a/b/frozen.test.mjs');
    assert.ok(
      typeof cpFrozen.json?.reason === 'string' && cpFrozen.json.reason.length > 0,
      'positive control: Copilot denies a/b/frozen.test.mjs',
    );
    assert.equal(piFrozen.block, true, 'positive control: Pi denies a/b/frozen.test.mjs');

    // Cross-layer bug assertions: src/unrelated.mjs MUST be allowed everywhere
    const failures = [];
    const isRailMatch = core.isRailMatch ?? rp?.isRailMatch;
    if (typeof isRailMatch !== 'function') {
      failures.push('@adlc/core does not export isRailMatch');
    } else {
      if (isRailMatch('**/frozen.test.mjs', 'a/b/frozen.test.mjs') !== true) {
        failures.push('isRailMatch("**/frozen.test.mjs", "a/b/frozen.test.mjs") returned false');
      }
      if (isRailMatch('**/frozen.test.mjs', 'src/unrelated.mjs') !== false) {
        failures.push('isRailMatch("**/frozen.test.mjs", "src/unrelated.mjs") falsely returned true');
      }
    }

    const heEdit = evalPre({
      toolName: 'Edit',
      toolInput: { file_path: unrelatedPath },
      cwd: repo.dir,
      env: { ADLC_TICKET: 'T1' },
    });
    if (heEdit.decision !== 'allow') {
      failures.push(`hook-engine over-blocked Edit src/unrelated.mjs (got ${JSON.stringify(heEdit)})`);
    }

    const heRm = evalPre({
      toolName: 'Bash',
      toolInput: { command: 'rm src/unrelated.mjs' },
      cwd: repo.dir,
      env: { ADLC_TICKET: 'T1' },
    });
    if (heRm.decision !== 'allow') {
      failures.push(`hook-engine over-blocked Bash "rm src/unrelated.mjs" (got ${JSON.stringify(heRm)})`);
    }

    const [ccUnrel, cxUnrel, cpUnrel, piUnrel] = await Promise.all([
      runTargetHookAsync(
        'plugins/adlc-claude-code/hooks/adlc-hook-run.mjs',
        { tool_name: 'Edit', tool_input: { file_path: unrelatedPath }, cwd: repo.dir, hook_event_name: 'PreToolUse' },
        { args: ['rails'], cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      ),
      runTargetHookAsync(
        'plugins/adlc-codex/hooks/adlc-rails-guard.mjs',
        { tool_name: 'Edit', tool_input: { file_path: unrelatedPath }, cwd: repo.dir },
        { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      ),
      runTargetHookAsync(
        'plugins/adlc-copilot/hooks/adlc-rails-guard.mjs',
        { toolName: 'edit', toolArgs: JSON.stringify({ path: unrelatedPath }), cwd: repo.dir },
        { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
      ),
      pi.toolCall('edit', { path: unrelatedPath }),
    ]);
    if (ccUnrel.status !== 0) failures.push(`Claude Code over-blocked Edit src/unrelated.mjs (status=${ccUnrel.status})`);
    if (cxUnrel.status !== 0) failures.push(`Codex over-blocked Edit src/unrelated.mjs (status=${cxUnrel.status})`);
    if (cpUnrel.stdout.trim() !== '') failures.push(`Copilot over-blocked Edit src/unrelated.mjs (stdout=${cpUnrel.stdout.trim()})`);
    if (piUnrel.block === true) failures.push(`Pi over-blocked Edit src/unrelated.mjs (got ${JSON.stringify(piUnrel)})`);

    assert.deepEqual(failures, [], `T3-02.4 **/frozen.test.mjs parity failures:\n- ${failures.join('\n- ')}`);
  });

  it('T3-02.5: rg --pre / rg -f / rg --pre-glob parity across hook-engine command-verify.mjs -> Gemini adlc-rails-guard.cjs', async () => {
    const cv = await importTarget('packages/hook-engine/lib/command-verify.mjs');

    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t3-02-rg-',
      initialFiles: {
        'src/ok.mjs': 'export const ok = 1;\n',
        'test/frozen.test.mjs': 'export const frozen = 1;\n',
      },
    });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.commit('seed');

    const geminiEnv = { ADLC_P4_ENFORCEMENT: '1', ADLC_HEADLESS: '1', ADLC_TICKET: 'T1' };

    // Positive controls (run FIRST):
    assert.equal(cv.isReadonlyCommand('rg foo src/', { root: repo.dir }), true, 'positive control: command-verify allows rg foo src/');
    const gemOk = await runTargetHookAsync(
      'plugins/adlc-gemini/hooks/adlc-rails-guard.cjs',
      {
        toolCall: { name: 'run_command', args: { CommandLine: 'rg foo src/', Cwd: repo.dir } },
        workspacePaths: [repo.dir],
        conversationId: 't3-02-5-ok',
      },
      { cwd: repo.dir, env: geminiEnv },
    );
    assert.equal(gemOk.json?.decision, 'pass', `positive control: Gemini allows rg foo src/ (got ${gemOk.stdout})`);

    // Bug assertions across all dangerous rg invocations (non-masking):
    const failures = [];
    const badRgCmds = [
      'rg --pre sh pattern',
      'rg --pre=sh pattern',
      'rg -f evil.txt src/',
      'rg --file evil.txt src/',
      'rg --pre-glob "*.txt" foo src/',
    ];
    for (const cmd of badRgCmds) {
      if (cv.isReadonlyCommand(cmd, { root: repo.dir }) !== false) {
        failures.push(`command-verify.isReadonlyCommand allowed "${cmd}"`);
      }
    }
    const gemResults = await Promise.all(
      badRgCmds.map((cmd) =>
        runTargetHookAsync(
          'plugins/adlc-gemini/hooks/adlc-rails-guard.cjs',
          {
            toolCall: { name: 'run_command', args: { CommandLine: cmd, Cwd: repo.dir } },
            workspacePaths: [repo.dir],
            conversationId: 't3-02-5-bad',
          },
          { cwd: repo.dir, env: geminiEnv },
        ).then((r) => ({ cmd, r })),
      ),
    );
    for (const { cmd, r } of gemResults) {
      if (r.json?.decision !== 'deny') {
        failures.push(`Gemini adlc-rails-guard.cjs allowed "${cmd}" (got ${r.stdout.trim()})`);
      }
    }

    assert.deepEqual(failures, [], `T3-02.5 rg parity failures:\n- ${failures.join('\n- ')}`);
  });
});
