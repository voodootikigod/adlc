// T5-B4 regression tests for OpenCode: .gitattributes `-diff` must not blind
// OpenCode watcher suppression auditing or captureDiff in prosecute-tool.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import { captureDiff } from '../lib/prosecute-tool.mjs';
import { handleFileEdited, createWatcherState } from '../lib/watcher.mjs';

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

test('T5-B4 (OpenCode): captureDiff returns full textual hunk under .gitattributes *.mjs -diff and textconv', (t) => {
  const repo = tmp(t, 'oc-t5-diff-');
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, '.gitattributes'), '*.mjs -diff\n*.js diff=redact\n');
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const a = 1;\n');
  writeFileSync(join(repo, 'src', 'conv.js'), 'export const b = 1;\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'diff.redact.textconv', 'echo REDACTED_TEXTCONV');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  const base = git(repo, 'rev-parse', 'HEAD').trim();

  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const a = 999;\n');
  writeFileSync(join(repo, 'src', 'conv.js'), 'export const b = 888;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'mutate');

  const res = captureDiff({ base, cwd: repo });
  assert.equal(res.error, null);
  assert.match(res.diff, /\+export const a = 999;/);
  assert.match(res.diff, /\+export const b = 888;/);
  assert.doesNotMatch(res.diff, /Binary files/);
  assert.doesNotMatch(res.diff, /REDACTED_TEXTCONV/);
});

test('T5-B4 (OpenCode): watcher handleFileEdited detects suppression under *.mjs -diff and scopes diff to edited file', (t) => {
  const repo = tmp(t, 'oc-t5-watch-');
  mkdirSync(join(repo, '.adlc'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, '.gitattributes'), '*.mjs -diff\n');
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const a = 1;\n');
  writeFileSync(join(repo, 'src', 'clean.mjs'), 'export const c = 1;\n');
  writeFileSync(
    join(repo, '.adlc', 'tickets.json'),
    JSON.stringify({ tickets: [{ id: 'T1', title: 'app', body: 'test', status: 'in-progress', rails: [] }] }),
  );
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');

  const marker = 'eslint' + '-disable-next-line';
  writeFileSync(join(repo, 'src', 'app.mjs'), `// ${marker}\nexport const a = 2;\n`);
  writeFileSync(join(repo, 'src', 'clean.mjs'), 'export const c = 2;\n');
  const audit = handleFileEdited({
    root: repo,
    file: join(repo, 'src', 'app.mjs'),
    env: { ...process.env, ADLC_TICKET: 'T1' },
    state: createWatcherState(),
  });
  assert.ok(
    audit.actions.some((a) => a.check === 'suppression'),
    `expected suppression action, got: ${JSON.stringify(audit)}`,
  );

  // Auditing clean.mjs must NOT see suppression marker from dirty app.mjs (kills dropping `rel` from git diff -- rel)
  const cleanAudit = handleFileEdited({
    root: repo,
    file: join(repo, 'src', 'clean.mjs'),
    env: { ...process.env, ADLC_TICKET: 'T1' },
    state: createWatcherState(),
  });
  assert.equal(
    cleanAudit.actions.some((a) => a.check === 'suppression'),
    false,
    `clean file must not inherit suppression from unrelated dirty file: ${JSON.stringify(cleanAudit)}`,
  );
});
