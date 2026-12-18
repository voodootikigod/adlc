// T5-B4 regression tests for Pi: .gitattributes `-diff` must not blind
// Pi's enforcing suppression gate or P5 prosecution diff collector.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import { createExtension } from '../lib/extension.mjs';
import { makeProsecuteExecute } from '../lib/prosecute-tool.mjs';

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: cwd,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  });
}

function makeRealPi(cwd) {
  const handlers = {};
  const tools = new Map();
  const notifications = [];
  const pi = {
    on(name, fn) {
      (handlers[name] ??= []).push(fn);
    },
    registerTool(def) {
      tools.set(def.name, def);
    },
    registerCommand() {},
    sendMessage() {},
    async exec(cmd, args, opts = {}) {
      const r = spawnSync(cmd, args, {
        cwd: opts.cwd ?? cwd,
        encoding: 'utf8',
        env: opts.env ?? process.env,
      });
      return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
  };
  const ctx = {
    cwd,
    ui: {
      notify(msg, level) { notifications.push({ msg, level }); },
      setStatus() {},
      confirm: async () => false,
    },
    sessionManager: { getSessionFile: () => join(cwd, '.session.jsonl') },
  };
  return { pi, ctx, handlers, tools, notifications };
}

test('T5-B4 (Pi): enforcing suppression gate blocks suppression added under .gitattributes *.mjs -diff', async (t) => {
  const repo = tmp(t, 'pi-t5-gitattrs-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, '.gitattributes'), '*.mjs -diff\n');
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const a = 1;\n');
  writeFileSync(
    join(repo, '.adlc', 'tickets.json'),
    JSON.stringify({ tickets: [{ id: 'T1', title: 'app', body: 'test', status: 'in-progress', rails: [] }] }),
  );
  writeFileSync(join(repo, '.adlc', 'current-ticket.json'), JSON.stringify({ id: 'T1' }));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');

  const { pi, ctx, handlers } = makeRealPi(repo);
  createExtension({ env: { PATH: process.env.PATH, HOME: repo, ADLC_TICKET: 'T1' } })(pi);
  for (const h of handlers.session_start ?? []) {
    await h({}, ctx);
  }

  const toolCallId = 'tc-bash-1';
  const marker = 'eslint' + '-disable-next-line';
  const mutCmd = `printf '// ${marker}\\nexport const a = 2;\\n' > src/app.mjs`;
  for (const h of handlers.tool_call ?? []) {
    await h({ toolCallId, toolName: 'bash', input: { command: mutCmd } }, ctx);
  }
  writeFileSync(join(repo, 'src', 'app.mjs'), `// ${marker}\nexport const a = 2;\n`);

  let result;
  for (const h of handlers.tool_result ?? []) {
    const r = await h({ toolCallId, toolName: 'bash', input: { command: mutCmd }, isError: false, content: [] }, ctx);
    if (r) result = r;
  }
  assert.ok(result, 'suppression gate must return a blocking result under *.mjs -diff');
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /GATE FAILED/);
  assert.ok(result.content[0].text.includes('eslint' + '-disable'));

  // Scope-to-path test (kills dropping `path` from git diff -- path):
  // Keep a dirty unrelated file with a suppression marker, and touch ONLY clean src/clean.mjs.
  writeFileSync(join(repo, 'src', 'clean.mjs'), 'export const c = 1;\n');
  git(repo, 'add', 'src/clean.mjs');
  git(repo, 'commit', '-q', '-m', 'add clean');
  writeFileSync(join(repo, 'src', 'app.mjs'), `// ${marker}\nexport const a = 3;\n`);
  const cleanCmd = `printf 'export const c = 2;\\n' > src/clean.mjs`;
  for (const h of handlers.tool_call ?? []) {
    await h({ toolCallId: 'tc-clean', toolName: 'bash', input: { command: cleanCmd } }, ctx);
  }
  writeFileSync(join(repo, 'src', 'clean.mjs'), 'export const c = 2;\n');
  let cleanResult;
  for (const h of handlers.tool_result ?? []) {
    const r = await h({ toolCallId: 'tc-clean', toolName: 'bash', input: { command: cleanCmd }, isError: false, content: [] }, ctx);
    if (r) cleanResult = r;
  }
  assert.equal(cleanResult, undefined, 'pre-existing suppression in untouched src/app.mjs must not contaminate diff of src/clean.mjs');
});

test('T5-B4 (Pi): prosecute-tool collectDiff produces full textual diff under .gitattributes *.mjs -diff and textconv', async (t) => {
  const repo = tmp(t, 'pi-t5-pros-diff-');
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, '.gitattributes'), '*.mjs -diff\n*.js diff=redact\n');
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const a = 1;\n');
  writeFileSync(join(repo, 'src', 'conv.js'), 'export const b = 1;\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'diff.redact.textconv', 'echo REDACTED_TEXTCONV');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  const baseSha = git(repo, 'rev-parse', 'HEAD').trim();

  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const a = 999;\n');
  writeFileSync(join(repo, 'src', 'conv.js'), 'export const b = 888;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'change');

  const { pi } = makeRealPi(repo);
  const seenPrompts = [];
  const execute = makeProsecuteExecute({
    pi,
    getActive: () => ({ ticketId: 'T1', ticket: { id: 'T1', title: 't' } }),
    getCwd: () => repo,
    runLensFactory: () => async (prompt) => {
      seenPrompts.push(prompt);
      return '[]';
    },
  });

  await execute('tc-pros', { base: baseSha }, undefined, undefined, {});
  assert.ok(seenPrompts.length > 0, 'lenses must run on non-empty textual diff');
  assert.ok(seenPrompts[0].includes('+export const a = 999;'), 'lens prompt must contain real textual hunk');
  assert.ok(seenPrompts[0].includes('+export const b = 888;'), '--no-textconv must bypass custom textconv filter');
  assert.ok(!seenPrompts[0].includes('Binary files'), 'diff must never degrade to Binary files stub');
  assert.ok(!seenPrompts[0].includes('REDACTED_TEXTCONV'), 'textconv filter must not run');
});
