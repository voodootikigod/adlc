import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NON_FS_UI_TOOL_NAMES } from '../rails-checker.mjs';
import { decide } from '../hooks/adlc-rails-guard.mjs';
import { spawnHook } from './helpers/run-hook.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = join(HERE, '..', 'hooks');

const ALL_UI_TOOLS = [
  'update_steps',
  'todo_write',
  'task_boundary',
  'enter_plan_mode',
  'exit_plan_mode',
];

const ALL_CURSOR_BUNDLES = [
  'adlc-session-start.bundle.mjs',
  'adlc-pretool.bundle.mjs',
  'adlc-audit.bundle.mjs',
  'adlc-shell-advisory.bundle.mjs',
  'adlc-precompact.bundle.mjs',
  'adlc-subagent.bundle.mjs',
  'adlc-stop.bundle.mjs',
  'adlc-preflight.bundle.mjs',
];

function makeTmp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function stageCursorRepo(t, { withTicket = true, rails = ['src/frozen.mjs', 'src/frozen file.mjs', 'frozen/**'] } = {}) {
  const repo = makeTmp(t, 'adlc-cursor-ui-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'frozen'), { recursive: true });
  writeFileSync(join(repo, 'src', 'frozen.mjs'), 'export const frozen = true;\n');
  writeFileSync(join(repo, 'src', 'frozen file.mjs'), 'export const spaced = true;\n');
  writeFileSync(join(repo, 'src', 'allowed.mjs'), 'export const ok = true;\n');
  writeFileSync(join(repo, 'frozen', 'nested.mjs'), 'export const nested = true;\n');
  writeFileSync(
    join(repo, '.adlc', 'tickets.json'),
    JSON.stringify({ tickets: [{ id: 'T1', title: 'Cursor UI Test', rails }] }),
  );
  if (withTicket) {
    writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  }
  return repo;
}

test('NON_FS_UI_TOOL_NAMES full enforcement matrix across unbound, bound, no-root, and smuggling payloads', (t) => {
  assert.deepEqual(
    [...NON_FS_UI_TOOL_NAMES].sort(),
    ['enterplanmode', 'exitplanmode', 'taskboundary', 'todowrite', 'updatesteps'],
  );

  // 1. No workspace root + no ADLC_TICKET + ADLC_P4_ENFORCEMENT=1: all 5 clean UI tools allow, unknown tools deny
  for (const tool of ALL_UI_TOOLS) {
    const v = decide({ tool_name: tool, tool_input: {} }, { env: { ADLC_P4_ENFORCEMENT: '1' } });
    assert.equal(v.permission, 'allow', `unbound no-root ${tool} must allow`);
  }
  for (const unknownTool of ['frobnicate', 'custom_mutator']) {
    const v = decide({ tool_name: unknownTool, tool_input: {} }, { env: { ADLC_P4_ENFORCEMENT: '1' } });
    assert.equal(v.permission, 'deny', `unknown no-root tool ${unknownTool} must deny`);
  }

  // 2. No workspace root + ADLC_TICKET=T1: non-todo UI tools deny; clean pathless todo_write allows
  for (const tool of ['update_steps', 'task_boundary', 'enter_plan_mode', 'exit_plan_mode']) {
    const v = decide(
      { tool_name: tool, tool_input: {} },
      { env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' } },
    );
    assert.equal(v.permission, 'deny', `bound ADLC_TICKET no-root ${tool} must deny`);
  }
  assert.equal(
    decide(
      { tool_name: 'todo_write', tool_input: { todos: [{ id: '1', content: 'ok' }] } },
      { env: { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' } },
    ).permission,
    'allow',
  );

  // 3. Unbound ADLC repo: all 5 clean UI tools allow
  const unboundRepo = stageCursorRepo(t, { withTicket: false });
  for (const tool of ALL_UI_TOOLS) {
    const v = decide(
      { tool_name: tool, tool_input: {}, workspace_roots: [unboundRepo] },
      { env: { ADLC_P4_ENFORCEMENT: '1' } },
    );
    assert.equal(v.permission, 'allow', `unbound repo ${tool} must allow`);
  }
  // Positive non-file URI control on unbound update_steps
  assert.equal(
    decide(
      { tool_name: 'update_steps', tool_input: { uri: 'https://example.com/spec' }, workspace_roots: [unboundRepo] },
      { env: { ADLC_P4_ENFORCEMENT: '1' } },
    ).permission,
    'allow',
  );

  // 4. Bound ADLC repo: update_steps/task_boundary/enter_plan_mode/exit_plan_mode deny; clean todo_write allows
  const boundRepo = stageCursorRepo(t, { withTicket: true });
  for (const tool of ['update_steps', 'task_boundary', 'enter_plan_mode', 'exit_plan_mode']) {
    const v = decide(
      { tool_name: tool, tool_input: {}, workspace_roots: [boundRepo] },
      { env: { ADLC_P4_ENFORCEMENT: '1' } },
    );
    assert.equal(v.permission, 'deny', `bound repo ${tool} must deny`);
  }
  assert.equal(
    decide(
      { tool_name: 'todo_write', tool_input: { todos: [{ id: '1', content: 'ok' }] }, workspace_roots: [boundRepo] },
      { env: { ADLC_P4_ENFORCEMENT: '1' } },
    ).permission,
    'allow',
  );
  // Positive non-file URI control on bound todo_write
  assert.equal(
    decide(
      { tool_name: 'todo_write', tool_input: { uri: 'https://example.com/spec' }, workspace_roots: [boundRepo] },
      { env: { ADLC_P4_ENFORCEMENT: '1' } },
    ).permission,
    'allow',
  );

  // 5. Smuggling payloads across ALL 5 UI tools (including todo_write!) MUST deny
  const smugglingInputs = [
    { file_path: 'src/frozen.mjs' },
    { old_path: 'src/allowed.mjs', new_path: 'src/frozen.mjs' },
    { source: 'src/allowed.mjs', destination: 'src/frozen.mjs' },
    { destPath: 'src/frozen.mjs' },
    { AbsolutePath: join(boundRepo, 'src', 'frozen.mjs') },
    { TargetDir: 'frozen' },
    { uri: `file://${join(boundRepo, 'src', 'frozen.mjs')}` },
    { uri: `FILE://${join(boundRepo, 'src', 'frozen.mjs')}` },
    { URI: `File://${join(boundRepo, 'src', 'frozen%20file.mjs')}` },
    { workdir: boundRepo },
    { command: 'rm -rf src' },
    { code: 'process.exit(1)' },
    { patch: '*** Update File: src/frozen.mjs\n' },
    { diff: 'diff --git a/src/frozen.mjs b/src/frozen.mjs' },
  ];
  for (const tool of ALL_UI_TOOLS) {
    for (const input of smugglingInputs) {
      const v = decide(
        { tool_name: tool, tool_input: input, workspace_roots: [boundRepo] },
        { env: { ADLC_P4_ENFORCEMENT: '1' } },
      );
      assert.equal(
        v.permission,
        'deny',
        `smuggled payload on ${tool} must deny: ${JSON.stringify(input)}`,
      );
    }
    // Top-level working_dir smuggling in no-root mode must also deny
    const topWd = decide(
      { tool_name: tool, working_dir: boundRepo, tool_input: {} },
      { env: { ADLC_P4_ENFORCEMENT: '1' } },
    );
    assert.equal(topWd.permission, 'deny', `top-level working_dir on no-root ${tool} must deny`);
  }
});

test('Cursor structured mutators enforce case-insensitive FILE:// URIs and TargetDir deletion', (t) => {
  const repo = stageCursorRepo(t, { withTicket: true });
  const env = { ADLC_P4_ENFORCEMENT: '1' };

  assert.equal(
    decide(
      { tool_name: 'Edit', tool_input: { file_path: `FILE://${join(repo, 'src', 'frozen.mjs')}` }, workspace_roots: [repo] },
      { env },
    ).permission,
    'deny',
  );
  assert.equal(
    decide(
      { tool_name: 'Write', tool_input: { uri: `File://${join(repo, 'src', 'frozen%20file.mjs')}` }, workspace_roots: [repo] },
      { env },
    ).permission,
    'deny',
  );
  assert.equal(
    decide(
      { tool_name: 'Edit', tool_input: { file_path: `FILE://${join(repo, 'src', 'allowed.mjs')}` }, workspace_roots: [repo] },
      { env },
    ).permission,
    'allow',
  );
  assert.equal(
    decide(
      { tool_name: 'delete_file', tool_input: { TargetDir: 'frozen' }, workspace_roots: [repo] },
      { env },
    ).permission,
    'deny',
  );
});

test('ALL 8 compiled Cursor hooks/*.bundle.mjs emit clean single-object Cursor JSON (never Gemini double-JSON) and work via spaced-dir symlinks', (t) => {
  const repo = stageCursorRepo(t, { withTicket: true });
  const fakeHome = makeTmp(t, 'adlc-cursor-home-');
  const stateDir = makeTmp(t, 'adlc-cursor-state-');
  const baseEnv = {
    PATH: process.env.PATH,
    HOME: fakeHome,
    ADLC_CURSOR_STATE_DIR: stateDir,
    ADLC_P4_ENFORCEMENT: '1',
  };

  const runBundle = (bundlePath, payload, envOverride = {}) => {
    const res = spawnHook([bundlePath], {
      cwd: repo,
      input: JSON.stringify(payload),
      env: { ...baseEnv, ...envOverride },
      timeout: 15_000,
    });
    assert.equal(res.status, 0, `${bundlePath} exited ${res.status}, stderr=${res.stderr}`);
    let parsed;
    try {
      parsed = JSON.parse(res.stdout);
    } catch (err) {
      assert.fail(`${bundlePath} emitted invalid/double JSON (${err.message}): ${res.stdout.slice(0, 300)}`);
    }
    assert.equal(typeof parsed, 'object');
    assert.ok(parsed !== null && !Array.isArray(parsed));
    assert.equal(parsed.decision, undefined, `${bundlePath} must never emit Gemini decision field`);
    assert.equal(parsed.allow_tool, undefined, `${bundlePath} must never emit Gemini allow_tool field`);
    return parsed;
  };

  // Verify every single one of the 8 compiled Cursor bundles
  const payloadsByBundle = {
    'adlc-session-start.bundle.mjs': { workspace_roots: [repo], conversation_id: 'sess-1' },
    'adlc-pretool.bundle.mjs': {
      tool_name: 'Write',
      tool_input: { file_path: join(repo, 'src', 'frozen.mjs') },
      workspace_roots: [repo],
      conversation_id: 'sess-1',
    },
    'adlc-audit.bundle.mjs': {
      tool_name: 'Write',
      tool_input: { file_path: join(repo, 'src', 'allowed.mjs') },
      workspace_roots: [repo],
      conversation_id: 'sess-1',
    },
    'adlc-shell-advisory.bundle.mjs': {
      command: 'ls $(./evil.sh)',
      workspace_roots: [repo],
      conversation_id: 'sess-1',
    },
    'adlc-precompact.bundle.mjs': { workspace_roots: [repo], conversation_id: 'sess-1' },
    'adlc-subagent.bundle.mjs': {
      subagent_type: 'generalPurpose',
      workspace_roots: [repo],
      conversation_id: 'sess-1',
    },
    'adlc-stop.bundle.mjs': { workspace_roots: [repo], conversation_id: 'sess-1' },
    'adlc-preflight.bundle.mjs': { workspace_roots: [repo], conversation_id: 'sess-1' },
  };

  for (const name of ALL_CURSOR_BUNDLES) {
    const parsed = runBundle(join(HOOKS_DIR, name), payloadsByBundle[name]);
    if (name === 'adlc-pretool.bundle.mjs') {
      assert.equal(parsed.permission, 'deny');
      assert.match(parsed.user_message, /src\/frozen\.mjs/);
    } else if (name === 'adlc-shell-advisory.bundle.mjs') {
      assert.equal(parsed.permission, 'allow');
      assert.match(parsed.agent_message, /ADVISORY/i);
    } else if (name === 'adlc-session-start.bundle.mjs') {
      assert.match(parsed.additional_context ?? '', /T1/);
    } else if (name === 'adlc-precompact.bundle.mjs') {
      assert.match(parsed.user_message ?? '', /T1/);
    } else if (name === 'adlc-subagent.bundle.mjs') {
      assert.equal(parsed.permission, 'allow');
    } else {
      assert.deepEqual(parsed, {});
    }
  }

  // Additional real stdin-driven Cursor bundle checks
  const pretoolPath = join(HOOKS_DIR, 'adlc-pretool.bundle.mjs');
  const shellAdvPath = join(HOOKS_DIR, 'adlc-shell-advisory.bundle.mjs');

  assert.equal(
    runBundle(pretoolPath, {
      tool_name: 'Write',
      tool_input: { file_path: join(repo, 'src', 'allowed.mjs') },
      workspace_roots: [repo],
    }).permission,
    'allow',
  );
  assert.equal(
    runBundle(pretoolPath, { tool_name: 'update_steps', tool_input: {} }).permission,
    'allow',
  );
  assert.equal(
    runBundle(pretoolPath, {
      tool_name: 'Write',
      tool_input: { file_path: `FILE://${join(repo, 'src', 'frozen.mjs')}` },
      workspace_roots: [repo],
    }).permission,
    'deny',
  );

  const safeShell = runBundle(shellAdvPath, { command: 'git status', workspace_roots: [repo] });
  assert.equal(safeShell.permission, 'allow');
  assert.equal(safeShell.agent_message, undefined);

  // Spaced-directory symlink invocation of compiled bundles
  const linkBase = makeTmp(t, 'adlc-cursor-links-');
  const spacedDir = join(linkBase, 'dir with spaces');
  mkdirSync(spacedDir, { recursive: true });
  const pretoolLink = join(spacedDir, 'pretool-link.mjs');
  const shellAdvLink = join(spacedDir, 'shell-advisory-link.mjs');
  symlinkSync(pretoolPath, pretoolLink);
  symlinkSync(shellAdvPath, shellAdvLink);

  const symPretool = runBundle(pretoolLink, {
    tool_name: 'Write',
    tool_input: { file_path: join(repo, 'src', 'frozen.mjs') },
    workspace_roots: [repo],
  });
  assert.equal(symPretool.permission, 'deny');
  assert.match(symPretool.user_message, /src\/frozen\.mjs/);

  const symShell = runBundle(shellAdvLink, {
    command: 'ls $(./evil.sh)',
    workspace_roots: [repo],
  });
  assert.equal(symShell.permission, 'allow');
  assert.match(symShell.agent_message, /ADVISORY/i);
});

test('Iteration 3 (I3-04): Cursor decide() and compiled adlc-pretool.bundle.mjs block nested todo_write path/URI/workdir/depth>5 smuggling', (t) => {
  const boundRepo = stageCursorRepo(t, { withTicket: true });
  const env = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T1' };
  const pretoolPath = join(HOOKS_DIR, 'adlc-pretool.bundle.mjs');

  const runPretool = (payload) => {
    const res = spawnHook([pretoolPath], {
      cwd: boundRepo,
      input: JSON.stringify(payload),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
      timeout: 15_000,
    });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };

  const smuggled = [
    { label: 'nested items[].file_path', tool_input: { items: [{ file_path: join(boundRepo, 'src', 'frozen.mjs') }] } },
    { label: 'nested items[].file (NB-1)', tool_input: { items: [{ file: join(boundRepo, 'src', 'frozen.mjs') }] } },
    { label: 'nested items[].filename (NB-1)', tool_input: { items: [{ filename: join(boundRepo, 'src', 'frozen.mjs') }] } },
    { label: 'nested payload.uri uppercase FILE://', tool_input: { payload: { uri: `FILE://${join(boundRepo, 'src', 'frozen.mjs')}` } } },
    { label: 'nested payload.Uri mixed File://', tool_input: { payload: { Uri: `File://${join(boundRepo, 'src', 'frozen.mjs')}` } } },
    { label: 'nested items[].workdir', tool_input: { items: [{ workdir: boundRepo }] } },
    { label: 'depth-5 nested file_path', tool_input: { a: { b: { c: { d: { file_path: 'src/frozen.mjs' } } } } } },
    { label: 'depth-6 fail-closed', tool_input: { a: { b: { c: { d: { e: { f: { x: 1 } } } } } } } },
  ];
  for (const { label, tool_input } of smuggled) {
    const payload = { tool_name: 'todo_write', tool_input, workspace_roots: [boundRepo], cwd: boundRepo };
    assert.equal(decide(payload, { env }).permission, 'deny', `decide must deny ${label}`);
    assert.equal(runPretool(payload).permission, 'deny', `compiled pretool bundle must deny ${label}`);
  }

  // Positive controls on active bound repo: clean todo_write with content and https:// URI remains allowed
  for (const cleanInput of [
    { todos: [{ id: '1', content: 'fix bug', status: 'pending' }] },
    { todos: [{ id: '1', content: 'check spec', uri: 'https://example.com/spec' }] },
  ]) {
    const payload = { tool_name: 'todo_write', tool_input: cleanInput, workspace_roots: [boundRepo], cwd: boundRepo };
    assert.equal(decide(payload, { env }).permission, 'allow');
    assert.equal(runPretool(payload).permission, 'allow');
  }
});
