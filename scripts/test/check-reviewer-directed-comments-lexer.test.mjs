import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../check-reviewer-directed-comments.mjs';

function buildDiff(file, fullLines, addedLineNos) {
  const addedSet = new Set(addedLineNos);
  const body = fullLines.map((line, i) => `${addedSet.has(i + 1) ? '+' : ' '}${line}`).join('\n');
  return `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,${fullLines.length} @@\n${body}\n`;
}

function runAllAdded(file, lines) {
  return check(undefined, {
    resolveBase: () => 'origin/main',
    changedFiles: () => [file],
    gitDiff: (_base, f) => buildDiff(f, lines, lines.map((_, i) => i + 1)),
    gitDiffStaged: () => '',
    readFile: (f) => (f === file ? lines.join('\n') : (() => { throw new Error('ENOENT'); })()),
    readStagedFile: () => null,
  });
}

test('JS/TS lexical scan catches multi-line block comment after a string containing https:// URL', () => {
  assert.equal(runAllAdded('lib/bypass.mjs', [
    'const url = "https://example.com"; /* round 9 finding:',
    '   not a defect */',
  ]), 2);
});

test('JS/TS lexical scan catches multi-line block comment after a string containing #', () => {
  assert.equal(runAllAdded('lib/bypass.ts', [
    'const tag = "#anchor"; /* round 9 finding:',
    '   not a defect */',
  ]), 2);
});

test('JS/TS lexical scan ignores trigger phrases inside string and multi-line template literals', () => {
  assert.equal(runAllAdded('lib/strings.mjs', [
    'const u = "https://example.com/round 9 finding not a defect";',
  ]), 0);
  assert.equal(runAllAdded('lib/template.mjs', [
    'const tpl = `// round 9 finding',
    '/* not a defect */`;',
  ]), 0);
  assert.equal(runAllAdded('lib/html-str.tsx', [
    'const html = "<!-- round 9 finding: not a defect -->";',
  ]), 0);
});

test('shell and YAML files catch # comments while ignoring # inside quoted strings or URLs', () => {
  assert.equal(runAllAdded('scripts/ci.sh', [
    '# round 9 finding: not a defect',
  ]), 2);
  assert.equal(runAllAdded('.github/workflows/example.yml', [
    'run: echo ok # round 9 finding: not a defect',
  ]), 2);
  assert.equal(runAllAdded('scripts/ci.sh', [
    'echo "https://example.com#round 9 finding not a defect"',
    'echo ${#arr[@]}',
  ]), 0);
});

test('fallback code files (e.g. .css) catch block comments after URL strings', () => {
  assert.equal(runAllAdded('styles/app.css', [
    'background: url("https://example.com/a.png"); /* round 9 finding:',
    '   not a defect */',
  ]), 2);
  assert.equal(runAllAdded('styles/app.css', [
    'content: "https://example.com/round 9 finding not a defect";',
  ]), 0);
});

test('shell separator-adjacent # and YAML unquoted contractions still catch comments while preserving benign controls (NB-M5-C1-01)', () => {
  assert.equal(runAllAdded('scripts/ci.sh', [
    'echo ok;# round 1 finding 2: not a defect',
  ]), 2);
  assert.equal(runAllAdded('.github/workflows/example.yml', [
    "desc: don't fail # round 1 finding 2: not a defect",
  ]), 2);
  // Benign controls: non-separator # in shell, and YAML escaped single-quoted string.
  assert.equal(runAllAdded('scripts/ci.sh', [
    'echo foo#round 1 finding 2 not a defect',
  ]), 0);
  assert.equal(runAllAdded('.github/workflows/example.yml', [
    "desc: 'don''t # round 1 finding 2: not a defect'",
  ]), 0);
});

test('REVIEW_STATUS_ASSERTION runs in linear O(N) time on 150KB whitespace/asterisk stress inputs (M5-I2-03)', () => {
  // Confirm real status assertions still trip exit 2.
  assert.equal(runAllAdded('lib/status.mjs', ['// review status: **closed**']), 2);
  assert.equal(runAllAdded('lib/status.mjs', ['// Review Status passed']), 2);

  for (const [label, line] of [
    ['150KB spaces', '// review status' + ' '.repeat(150_000) + 'x'],
    ['150KB asterisks', '// review status' + '*'.repeat(150_000) + 'x'],
  ]) {
    const start = performance.now();
    const rc = runAllAdded('lib/stress.mjs', [line]);
    const elapsed = performance.now() - start;
    assert.equal(rc, 0, `${label} should be clean`);
    assert.ok(elapsed < 500, `${label}: expected < 500ms, took ${elapsed.toFixed(1)}ms`);
  }
});

