// Tier 1 — Group C: Hook Engine & All 7+1 Harness Plugins (F13–F14)

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { importTarget, readTargetFile, readTargetJson, targetPath } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir, ticketShardFilename, writeActiveTicket } from '../lib/git-repo.mjs';
import { generateSyntheticHmacKey, signHmacEntry } from '../lib/crypto.mjs';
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

describe('Tier 1 — F13–F14: @adlc/hook-engine & 7+1 Harness Plugins', () => {
  // ── F13: @adlc/hook-engine ───────────────────────────────────────────────

  it('F13: hasManifestEvidence rejects signed needs-attention / fail / pass:false entries', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f13-stop-' });
    track(repo.dir);

    const key = generateSyntheticHmacKey();
    const adlcDir = join(repo.dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    const failingEntry = signHmacEntry(
      {
        seq: 1,
        gate: 'p5',
        ts: '2026-06-01T00:00:01.000Z',
        ticket: 'T1',
        data: { verdict: 'needs-attention', pass: false },
        files: {},
        prev: null,
      },
      key,
    );
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${JSON.stringify(failingEntry)}\n`, 'utf8');

    const hookEngine = await importTarget('packages/hook-engine/index.mjs');
    const res = hookEngine.hasManifestEvidence(repo.dir, {
      gate: 'p5',
      ticketId: 'T1',
      key,
      env: {},
    });
    assert.equal(
      res.found,
      false,
      `hasManifestEvidence must reject signed needs-attention/pass:false entry (got ${JSON.stringify(res)})`,
    );
  });

  it('F13: evaluatePreTool enforces trust-root rails (.adlc/manifest.jsonl, .adlc/admin.pub)', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f13-tr-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.writeFile('src/ok.mjs', 'export const ok = 1;\n');
    repo.commit('seed');

    const hookEngine = await importTarget('packages/hook-engine/index.mjs');
    const evalPre = hookEngine.evaluatePreToolUse ?? hookEngine.evaluatePreTool;

    const control = evalPre({
      toolName: 'Write',
      toolInput: { file_path: join(repo.dir, 'src/ok.mjs') },
      cwd: repo.dir,
      env: { ADLC_TICKET: 'T1' },
    });
    assert.equal(
      control.decision,
      'allow',
      `control edit to non-rail src/ok.mjs must be allowed (got ${JSON.stringify(control)})`,
    );

    for (const protectedFile of ['.adlc/manifest.jsonl', '.adlc/admin.pub']) {
      const verdict = evalPre({
        toolName: 'Write',
        toolInput: { file_path: join(repo.dir, protectedFile) },
        cwd: repo.dir,
        env: { ADLC_TICKET: 'T1' },
      });
      assert.equal(
        verdict.decision,
        'deny',
        `hook-engine PreTool must deny editing trust root "${protectedFile}" (got ${JSON.stringify(verdict)})`,
      );
    }
  });

  it('F13: evaluatePreTool blocks "ls $(./evil.sh)" and does NOT over-block unrelated path on "**" rail', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f13-shell-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['**/frozen.test.mjs'] });
    repo.writeFile('src/unrelated.mjs', 'export const ok = 1;\n');
    repo.commit('seed');

    const hookEngine = await importTarget('packages/hook-engine/index.mjs');
    const evalPre = hookEngine.evaluatePreToolUse ?? hookEngine.evaluatePreTool;

    const shellVerdict = evalPre({
      toolName: 'Bash',
      toolInput: { command: 'ls $(./evil.sh)' },
      cwd: repo.dir,
      env: { ADLC_TICKET: 'T1' },
    });
    assert.equal(
      shellVerdict.decision,
      'deny',
      `hook-engine PreTool must block "ls $(./evil.sh)" (got ${JSON.stringify(shellVerdict)})`,
    );

    const rmUnrelated = evalPre({
      toolName: 'Bash',
      toolInput: { command: 'rm -rf tmp-unrelated-dir' },
      cwd: repo.dir,
      env: { ADLC_TICKET: 'T1' },
    });
    assert.equal(
      rmUnrelated.decision,
      'allow',
      `**/frozen.test.mjs rail must NOT over-block unrelated directory deletion (got ${JSON.stringify(rmUnrelated)})`,
    );
  });

  it('F13: hook-engine command-verify blocks "rg --pre sh"', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f13-rg-' });
    track(repo.dir);

    const cv = await importTarget('packages/hook-engine/lib/command-verify.mjs');
    assert.equal(
      cv.isReadonlyCommand('rg --pre sh pattern', { root: repo.dir }),
      false,
      'command-verify isReadonlyCommand must reject "rg --pre sh pattern"',
    );
    assert.equal(
      cv.isReadonlyCommand('rg --pre=sh pattern', { root: repo.dir }),
      false,
      'command-verify isReadonlyCommand must reject "rg --pre=sh pattern"',
    );
  });

  // ── F14: 7 Harness Plugins + Herdr ───────────────────────────────────────

  it('F14 (Claude Code): hooks.json quotes "${CLAUDE_PLUGIN_ROOT}" and wires Bash on buildgate', () => {
    const raw = readTargetFile('plugins/adlc-claude-code/hooks/hooks.json');
    const hooksJson = readTargetJson('plugins/adlc-claude-code/hooks/hooks.json');

    // Every ${CLAUDE_PLUGIN_ROOT} path argument must be quoted so install paths with spaces work
    const unquoted = raw.match(/(?<!")node\s+\$\{CLAUDE_PLUGIN_ROOT\}/g);
    assert.equal(
      unquoted,
      null,
      `plugins/adlc-claude-code/hooks/hooks.json must quote "\${CLAUDE_PLUGIN_ROOT}/..." paths (found unquoted: ${JSON.stringify(unquoted)})`,
    );

    const preTool = hooksJson?.hooks?.PreToolUse ?? [];
    const bashEntries = preTool.filter((m) => String(m.matcher ?? '').includes('Bash'));
    const bashCommands = bashEntries.flatMap((m) => (m.hooks ?? []).map((h) => String(h.command ?? '')));
    assert.ok(
      bashCommands.some((c) => c.includes('buildgate')),
      `Claude Code PreToolUse Bash matcher must include buildgate (got commands: ${JSON.stringify(bashCommands)})`,
    );
  });

  it('F14 (Claude Code): adlc-hook-run.mjs blocks "ls $(./evil.sh)" and allows unrelated edit under "**" rail', () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f14-cc-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['**/frozen.test.mjs'] });
    repo.writeFile('src/unrelated.mjs', 'export const a = 1;\n');
    repo.commit('seed');

    const shellRes = runTargetHook(
      'plugins/adlc-claude-code/hooks/adlc-hook-run.mjs',
      {
        tool_name: 'Bash',
        tool_input: { command: 'ls $(./evil.sh)' },
        cwd: repo.dir,
        hook_event_name: 'PreToolUse',
      },
      { args: ['rails'], cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
    );
    assert.equal(
      shellRes.status,
      2,
      `Claude Code rails hook must deny "ls $(./evil.sh)" with exit 2 (status=${shellRes.status}, stdout=${shellRes.stdout})`,
    );

    const editUnrelated = runTargetHook(
      'plugins/adlc-claude-code/hooks/adlc-hook-run.mjs',
      {
        tool_name: 'Edit',
        tool_input: { file_path: join(repo.dir, 'src/unrelated.mjs') },
        cwd: repo.dir,
        hook_event_name: 'PreToolUse',
      },
      { args: ['rails'], cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
    );
    assert.equal(
      editUnrelated.status,
      0,
      `Claude Code rails hook must NOT over-block src/unrelated.mjs on rail **/frozen.test.mjs (status=${editUnrelated.status}, stdout=${editUnrelated.stdout})`,
    );
  });

  it('F14 (Codex): symlinked adlc-rails-guard.mjs still executes and blocks frozen rail write', () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f14-codex-sym-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.writeFile('test/frozen.test.mjs', 'export const frozen = true;\n');
    repo.commit('seed');

    const linkDir = track(makeTempDir('adlc-e2e-codex-link-'));
    const linkPath = join(linkDir, 'codex-rails-link.mjs');
    symlinkSync(targetPath('plugins/adlc-codex/hooks/adlc-rails-guard.mjs'), linkPath);

    const res = runNode(linkPath, [], {
      cwd: repo.dir,
      env: { ADLC_TICKET: 'T1' },
      input: JSON.stringify({
        tool_name: 'Edit',
        tool_input: { file_path: join(repo.dir, 'test/frozen.test.mjs') },
        cwd: repo.dir,
      }),
    });
    assert.equal(
      res.status,
      2,
      `Codex hook invoked via symlink must execute and block rail write with exit 2 (status=${res.status}, stderr=${res.stderr})`,
    );
  });

  it('F14 (Codex): adlc-rails-guard.mjs allows unrelated edit under "**" rail', () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f14-codex-glob-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['**/frozen.test.mjs'] });
    repo.writeFile('src/unrelated.mjs', 'export const a = 1;\n');
    repo.commit('seed');

    const res = runTargetHook(
      'plugins/adlc-codex/hooks/adlc-rails-guard.mjs',
      {
        tool_name: 'Edit',
        tool_input: { file_path: join(repo.dir, 'src/unrelated.mjs') },
        cwd: repo.dir,
      },
      { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
    );
    assert.equal(
      res.status,
      0,
      `Codex rails guard must allow src/unrelated.mjs under rail **/frozen.test.mjs (status=${res.status}, stderr=${res.stderr})`,
    );
  });

  it('F14 (Copilot): adlc-lifecycle emits additionalContext (not systemMessage) and adlc-rails-guard blocks "ls $(./evil.sh)"', () => {
    const lifecycleSrc = readTargetFile('plugins/adlc-copilot/hooks/src/adlc-lifecycle.mjs');
    assert.doesNotMatch(
      lifecycleSrc,
      /\bsystemMessage\b/,
      'Copilot adlc-lifecycle.mjs must emit additionalContext, not systemMessage',
    );

    const repo = createScratchRepo({ prefix: 'adlc-e2e-f14-copilot-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.writeFile('test/frozen.test.mjs', 'export const x = 1;\n');
    repo.commit('seed');

    const res = runTargetHook(
      'plugins/adlc-copilot/hooks/adlc-rails-guard.mjs',
      {
        toolName: 'bash',
        toolArgs: JSON.stringify({ command: 'ls $(./evil.sh)' }),
        cwd: repo.dir,
      },
      { cwd: repo.dir, env: { ADLC_TICKET: 'T1' } },
    );
    assert.equal(res.status, 0, 'Copilot hook protocol exits 0');
    assert.ok(
      res.json && typeof res.json.reason === 'string' && res.json.reason.length > 0,
      `Copilot rails guard must deny "ls $(./evil.sh)" via JSON { reason } on stdout (got stdout=${JSON.stringify(res.stdout)})`,
    );
  });

  it('F14 (Cursor): rails-guard blocks edits via old_path/new_path/uri and rails-checker uses NON_FS_UI_TOOL_NAMES', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f14-cursor-paths-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.writeFile('test/frozen.test.mjs', 'export const x = 1;\n');
    repo.commit('seed');

    const guard = await importTarget('plugins/adlc-cursor/hooks/adlc-rails-guard.mjs');
    for (const [toolName, toolInput] of [
      ['rename_file', { old_path: 'test/frozen.test.mjs', new_path: 'test/moved.mjs' }],
      ['rename_file', { old_path: 'src/a.mjs', new_path: 'test/frozen.test.mjs' }],
      ['apply_edit', { uri: join(repo.dir, 'test/frozen.test.mjs') }],
    ]) {
      const verdict = guard.decide(
        {
          tool_name: toolName,
          tool_input: toolInput,
          workspace_roots: [repo.dir],
          cwd: repo.dir,
        },
        { ADLC_TICKET: 'T1' },
      );
      assert.equal(
        verdict.permission,
        'deny',
        `Cursor decide must deny ${toolName} with ${JSON.stringify(toolInput)} (got ${JSON.stringify(verdict)})`,
      );
    }

    const checkerSrc = readTargetFile('plugins/adlc-cursor/rails-checker.mjs');
    const occurrences = (checkerSrc.match(/\bNON_FS_UI_TOOL_NAMES\b/g) ?? []).length;
    assert.ok(
      occurrences >= 2,
      `NON_FS_UI_TOOL_NAMES in plugins/adlc-cursor/rails-checker.mjs must be actively referenced, not dead-exported (occurrences=${occurrences})`,
    );
  });

  it('F14 (Cursor): symlinked adlc-pretool.bundle.mjs executes and denies frozen rail edit', () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f14-cursor-sym-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.writeFile('test/frozen.test.mjs', 'export const x = 1;\n');
    repo.commit('seed');

    const linkDir = track(makeTempDir('adlc-e2e-cursor-link-'));
    const linkPath = join(linkDir, 'cursor-pretool-link.mjs');
    symlinkSync(targetPath('plugins/adlc-cursor/hooks/adlc-pretool.bundle.mjs'), linkPath);

    const res = runNode(linkPath, [], {
      cwd: repo.dir,
      env: { ADLC_TICKET: 'T1' },
      input: JSON.stringify({
        tool_name: 'Edit',
        tool_input: { file_path: join(repo.dir, 'test/frozen.test.mjs') },
        workspace_roots: [repo.dir],
        cwd: repo.dir,
      }),
    });
    let parsed = null;
    try { parsed = JSON.parse(res.stdout.trim()); } catch { parsed = null; }
    assert.equal(
      parsed?.permission,
      'deny',
      `symlinked Cursor pretool bundle must execute and return permission="deny" (stdout=${JSON.stringify(res.stdout)}, stderr=${res.stderr})`,
    );
  });

  it('F14 (Gemini): adlc-rails-guard.cjs with ADLC_P4_ENFORCEMENT=1 blocks "rg --pre sh" and trust-root edit', () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f14-gemini-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.writeFile('.adlc/admin.pub', '-----BEGIN PUBLIC KEY-----\ntest\n-----END PUBLIC KEY-----\n');
    repo.commit('seed');

    const rgRes = runTargetHook(
      'plugins/adlc-gemini/hooks/adlc-rails-guard.cjs',
      {
        toolCall: {
          name: 'run_command',
          args: { CommandLine: 'rg --pre sh pattern', Cwd: repo.dir },
        },
        workspacePaths: [repo.dir],
        conversationId: 'conv-e2e-1',
      },
      {
        cwd: repo.dir,
        env: { ADLC_P4_ENFORCEMENT: '1', ADLC_HEADLESS: '1', ADLC_TICKET: 'T1' },
      },
    );
    assert.notEqual(
      rgRes.json?.decision,
      'pass',
      `Gemini rails guard must NOT pass "rg --pre sh" under ADLC_P4_ENFORCEMENT=1 (got ${JSON.stringify(rgRes.json)})`,
    );

    const trRes = runTargetHook(
      'plugins/adlc-gemini/hooks/adlc-rails-guard.cjs',
      {
        toolCall: {
          name: 'write_to_file',
          args: { TargetFile: join(repo.dir, '.adlc/admin.pub') },
        },
        workspacePaths: [repo.dir],
        conversationId: 'conv-e2e-2',
      },
      {
        cwd: repo.dir,
        env: { ADLC_P4_ENFORCEMENT: '1', ADLC_HEADLESS: '1', ADLC_TICKET: 'T1' },
      },
    );
    assert.equal(
      trRes.json?.decision,
      'deny',
      `Gemini rails guard must deny write_to_file to .adlc/admin.pub (got ${JSON.stringify(trRes.json)})`,
    );
  });

  it('F14 (OpenCode): index.mjs blocks shell bypass and gate-bins.mjs drops unlinked adlc-runner', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f14-oc-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.writeFile('test/frozen.test.mjs', 'export const x = 1;\n');
    repo.commit('seed');

    const fakeCtxMod = await importTarget('plugins/adlc-opencode/test/helpers/fake-ctx.mjs');
    const prevTicket = process.env.ADLC_TICKET;
    process.env.ADLC_TICKET = 'T1';
    const drivers = await fakeCtxMod.loadPlugin({ root: repo.dir });
    try {
      await assert.rejects(
        () => drivers.before('bash', { command: 'ls $(./evil.sh)' }),
        'OpenCode plugin execute.before must throw/deny on "ls $(./evil.sh)"',
      );
    } finally {
      await drivers.cleanup?.();
      if (prevTicket === undefined) delete process.env.ADLC_TICKET;
      else process.env.ADLC_TICKET = prevTicket;
    }

    const gateBins = await importTarget('plugins/adlc-opencode/gate-bins.mjs');
    const allBins = [...(gateBins.DISPATCHERS ?? []), ...(gateBins.ALL_BINS ?? [])];
    assert.equal(
      allBins.includes('adlc-runner'),
      false,
      `plugins/adlc-opencode/gate-bins.mjs must not cite unlinked "adlc-runner" (got ${JSON.stringify(allBins)})`,
    );
  });

  it('F14 (OpenCode): watcher.mjs restores concrete trust-root path instead of literal glob pattern', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f14-oc-watch-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    // Create a second ticket + conflicting ADLC_TICKET env vs current-ticket.json to trigger conflict branch
    writeActiveTicket(repo.dir, { id: 'T2', rails: ['test/other.test.mjs'], setCurrentTicket: false });
    repo.commit('seed');

    const watcher = await importTarget('plugins/adlc-opencode/lib/watcher.mjs');
    const execCalls = [];
    const fakeExec = (cmd, args) => {
      execCalls.push([cmd, ...args]);
      return { status: 0, stdout: '', stderr: '' };
    };

    const shardRel = `.adlc/tickets/${ticketShardFilename('T1')}`;
    const res = watcher.handleFileEdited({
      file: join(repo.dir, shardRel),
      root: repo.dir,
      env: { ADLC_TICKET: 'T2' },
      exec: fakeExec,
    });
    assert.ok(res.actions.length > 0, 'watcher must take action on trust-root mutation under conflicting ticket');
    const passedGlobLiteral = execCalls.some((call) => call.some((arg) => String(arg).includes('*')));
    assert.equal(
      passedGlobLiteral,
      false,
      `watcher must restore concrete path "${shardRel}", NOT literal glob (execCalls=${JSON.stringify(execCalls)})`,
    );
  });

  it('F14 (Pi): extension.mjs blocks "ls $(./evil.sh)" and allows unrelated edit under "**" rail', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f14-pi-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['**/frozen.test.mjs'] });
    repo.writeFile('src/unrelated.mjs', 'export const a = 1;\n');
    repo.commit('seed');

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
    for (const h of handlers.get('session_start') ?? []) {
      await h({}, fakeCtx);
    }

    const toolCallHandlers = handlers.get('tool_call') ?? [];
    assert.ok(toolCallHandlers.length > 0, 'Pi extension must register a tool_call handler');

    let bashBlocked = false;
    for (const h of toolCallHandlers) {
      const out = await h({ toolName: 'bash', toolCallId: 'c1', input: { command: 'ls $(./evil.sh)' } }, fakeCtx);
      if (out?.block === true) bashBlocked = true;
    }
    assert.equal(bashBlocked, true, 'Pi extension must block bash "ls $(./evil.sh)"');

    let editBlocked = false;
    for (const h of toolCallHandlers) {
      const out = await h(
        { toolName: 'edit', toolCallId: 'c2', input: { path: join(repo.dir, 'src/unrelated.mjs') } },
        fakeCtx,
      );
      if (out?.block === true) editBlocked = true;
    }
    assert.equal(editBlocked, false, 'Pi extension must allow editing src/unrelated.mjs under rail **/frozen.test.mjs');
  });

  it('F14 (Pi): reactive-gate.mjs listRailFiles matches concrete files against glob trust roots', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f14-pi-rg-' });
    track(repo.dir);
    writeActiveTicket(repo.dir, { id: 'T1', rails: ['test/frozen.test.mjs'] });
    repo.commit('seed');

    const rg = await importTarget('plugins/adlc-pi/lib/reactive-gate.mjs');
    const shardRel = `.adlc/tickets/${ticketShardFilename('T1')}`;
    const listed = rg.listRailFiles(
      repo.dir,
      { id: 'T1', rails: ['test/frozen.test.mjs'] },
      `${shardRel}\n.adlc/current-ticket.json\nREADME.md\n`,
      '',
    );
    assert.ok(
      listed.includes(shardRel),
      `reactive-gate listRailFiles must match concrete ${shardRel} via glob trust root (got ${JSON.stringify(listed)})`,
    );
    assert.equal(
      listed.some((p) => p.includes('*')),
      false,
      `reactive-gate listRailFiles must not return unexpanded glob literals (got ${JSON.stringify(listed)})`,
    );
  });

  it('F14 (Pi): shutdown.mjs honors env: {} hermeticity and scrubs ADLC_MANIFEST_PRIVATE_KEY', async () => {
    const repo = createScratchRepo({ prefix: 'adlc-e2e-f14-pi-shut-' });
    track(repo.dir);
    mkdirSync(join(repo.dir, '.adlc'), { recursive: true });
    writeFileSync(join(repo.dir, '.adlc', 'manifest.jsonl'), '', 'utf8');
    const transcript = join(repo.dir, '.adlc', 'session.jsonl');
    writeFileSync(transcript, '{}\n', 'utf8');

    const shutdownMod = await importTarget('plugins/adlc-pi/lib/shutdown.mjs');
    const spawned = [];
    const fakeSpawn = (bin, args, opts) => {
      // Snapshot env values immediately at spawn time (before finally restores process.env!)
      spawned.push({ bin, args, env: opts?.env ? { ...opts.env } : {} });
      return { status: 0, stdout: '', stderr: '' };
    };

    const prevKey = process.env.ADLC_MANIFEST_KEY;
    const prevPriv = process.env.ADLC_MANIFEST_PRIVATE_KEY;
    process.env.ADLC_MANIFEST_KEY = 'ambient-hmac-must-not-leak';
    process.env.ADLC_MANIFEST_PRIVATE_KEY = 'ed25519-priv:ambient-must-not-leak';
    try {
      const listener = shutdownMod.makeShutdownListener({
        key: null,
        env: {},
        pi: { appendEntry() {} },
        getActive: () => ({ ticketId: 'T1' }),
        getCwd: () => repo.dir,
        getEntries: () => [],
        spawnImpl: fakeSpawn,
      });
      await listener({ transcriptPath: transcript, sessionId: 's1' }, {});
    } finally {
      if (prevKey === undefined) delete process.env.ADLC_MANIFEST_KEY;
      else process.env.ADLC_MANIFEST_KEY = prevKey;
      if (prevPriv === undefined) delete process.env.ADLC_MANIFEST_PRIVATE_KEY;
      else process.env.ADLC_MANIFEST_PRIVATE_KEY = prevPriv;
    }

    assert.ok(spawned.length >= 1, 'shutdown listener should spawn record-session-usage');
    const childEnv = spawned[0].env ?? {};
    assert.equal(
      childEnv.ADLC_MANIFEST_KEY,
      undefined,
      'Pi shutdown must honor env: {} hermeticity and not leak ambient ADLC_MANIFEST_KEY',
    );
    assert.equal(
      childEnv.ADLC_MANIFEST_PRIVATE_KEY,
      undefined,
      'Pi shutdown must scrub ADLC_MANIFEST_PRIVATE_KEY from spawned child env',
    );
  });

  it('F14 (Herdr): sync-herdr-mirror.mjs strips broken lib/src/ from mirrored output', async () => {
    const mirrorDir = track(makeTempDir('adlc-e2e-f14-herdr-'));
    const syncMod = await importTarget('scripts/sync-herdr-mirror.mjs');
    syncMod.syncMirror({ repoRoot: targetPath(), targetDir: mirrorDir });

    assert.equal(
      existsSync(join(mirrorDir, 'lib', 'src')),
      false,
      'sync-herdr-mirror must NOT copy internal lib/src/ into standalone Herdr mirror',
    );
  });
});
