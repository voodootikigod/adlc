import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isEscapingRelative, safeRelativePath } from '../lib/mcp-validation.mjs';

test('isEscapingRelative rejects parent traversal, backslash traversal, and absolute paths', () => {
  assert.equal(isEscapingRelative('..'), true);
  assert.equal(isEscapingRelative('../outside'), true);
  assert.equal(isEscapingRelative('..\\outside'), true);
  assert.equal(isEscapingRelative('/etc/passwd'), true);
  assert.equal(isEscapingRelative('..hidden'), false);
  assert.equal(isEscapingRelative('src/file.mjs'), false);
  assert.equal(isEscapingRelative(''), false);
});

test('safeRelativePath rejects escaping relative paths and escaping symlinks while permitting contained paths', (t) => {
  const prevCwd = process.cwd();
  const root = mkdtempSync(join(tmpdir(), 'mcp-val-root-'));
  const outside = mkdtempSync(join(tmpdir(), 'mcp-val-out-'));
  t.after(() => {
    process.chdir(prevCwd);
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'ok.mjs'), 'export {};\n');
  writeFileSync(join(outside, 'secret.txt'), 'secret\n');
  symlinkSync(outside, join(root, 'link-out'));
  process.chdir(root);

  assert.equal(safeRelativePath('src/ok.mjs', 'path'), 'src/ok.mjs');
  assert.throws(() => safeRelativePath('..', 'path'), /escapes the repository/);
  assert.throws(() => safeRelativePath('../outside.txt', 'path'), /escapes the repository/);
  assert.throws(() => safeRelativePath('link-out/secret.txt', 'path'), /escapes the repository/);
  assert.throws(() => safeRelativePath('/etc/passwd', 'path'), /must be repository-relative/);
});
