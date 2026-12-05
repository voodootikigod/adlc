import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitRepo } from '@adlc/core/test-kit';
import { gitDiff } from '../lib/git.mjs';

function setupRepo(t, prefix, files) {
  const { dir, git } = gitRepo(t, prefix);
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  const base = git('rev-parse', 'HEAD').trim();
  return { dir, git, base };
}

test('gitDiff emits textual unified hunks even when .gitattributes marks files -diff', (t) => {
  const { dir, base } = setupRepo(t, 'git-diff-nodiff-', {
    '.gitattributes': '*.mjs -diff\n',
    'src/app.mjs': 'export const count = 1;\n',
  });
  writeFileSync(join(dir, 'src/app.mjs'), 'export const count = 2;\n');

  const diff = gitDiff(base, dir);
  assert.match(diff, /^\+export const count = 2;$/m);
  assert.doesNotMatch(diff, /^Binary files/m);
});

test('gitDiff emits textual unified hunks even when .gitattributes marks files binary', (t) => {
  const { dir, base } = setupRepo(t, 'git-diff-binary-', {
    '.gitattributes': '*.mjs binary\n',
    'src/app.mjs': 'export const ok = true;\n',
  });
  writeFileSync(join(dir, 'src/app.mjs'), 'export const ok = false;\n');

  const diff = gitDiff(base, dir);
  assert.match(diff, /^\+export const ok = false;$/m);
  assert.doesNotMatch(diff, /^Binary files/m);
});

test('gitDiff ignores configured diff.external commands', (t) => {
  const { dir, git, base } = setupRepo(t, 'git-diff-ext-', {
    'src/app.mjs': 'export const value = 10;\n',
  });
  git('config', 'diff.external', `${process.execPath} -e "process.exit(0)"`);
  writeFileSync(join(dir, 'src/app.mjs'), 'export const value = 20;\n');

  const diff = gitDiff(base, dir);
  assert.match(diff, /^\+export const value = 20;$/m);
});

test('gitDiff ignores .gitattributes textconv filters', (t) => {
  const { dir, git, base } = setupRepo(t, 'git-diff-textconv-', {
    '.gitattributes': '*.mjs diff=masker\n',
    'src/app.mjs': 'export const secretLine = 1;\n',
  });
  git('config', 'diff.masker.textconv', `${process.execPath} -e "process.stdout.write('identical\\n')"`);
  writeFileSync(join(dir, 'src/app.mjs'), 'export const secretLine = 2;\n');

  const diff = gitDiff(base, dir);
  assert.match(diff, /^\+export const secretLine = 2;$/m);
});

test('gitDiff disambiguates ref names that also exist as tracked paths via --', (t) => {
  const { dir, git } = setupRepo(t, 'git-diff-ambiguous-', {
    'conflict-ref': 'original\n',
  });
  git('tag', 'conflict-ref');
  writeFileSync(join(dir, 'conflict-ref'), 'updated\n');

  const diff = gitDiff('conflict-ref', dir);
  assert.match(diff, /^\+updated$/m);
});
