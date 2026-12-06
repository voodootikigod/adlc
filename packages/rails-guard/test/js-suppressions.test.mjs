import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  findSuppressions,
  isMarkerAllowed,
  JS_CODE_SUPPRESSION_MARKERS,
} from '../lib/suppressions.mjs';

const K_SKIP = 'sk' + 'ip';
const K_ONLY = 'on' + 'ly';
const K_TODO = 'to' + 'do';
const M_SKIP = `{ ${K_SKIP}:`;
const M_ONLY = `{ ${K_ONLY}:`;
const M_TODO = `{ ${K_TODO}:`;

describe('F10.2 lexical JS/TS suppression detection', () => {
  it('detects all node:test option-object variants (boolean, string, template, object, multi-prop, multi-line, quoted key, expr)', () => {
    const cases = [
      { code: `test('a', { ${K_SKIP}: true }, () => {});`, expected: M_SKIP },
      { code: `it('a', { ${K_ONLY}: true }, () => {});`, expected: M_ONLY },
      { code: `describe('a', { ${K_TODO}: 'later' }, () => {});`, expected: M_TODO },
      { code: `test('a', { ${K_SKIP}: \`reason\` }, () => {});`, expected: M_SKIP },
      { code: `test('a', { ${K_SKIP}: { reason: 'x' } }, () => {});`, expected: M_SKIP },
      { code: `test('a', { concurrency: 1, ${K_ONLY}: 1 }, () => {});`, expected: M_ONLY },
      { code: `test('a', { '${K_SKIP}': true }, () => {});`, expected: M_SKIP },
      { code: `test('a', { "${K_TODO}": true }, () => {});`, expected: M_TODO },
      { code: `test('a', { ${K_SKIP}: cond ? true : false }, () => {});`, expected: M_SKIP },
      { code: `test('a', { ${K_SKIP}: false || true }, () => {});`, expected: M_SKIP },
    ];
    for (const { code, expected } of cases) {
      const found = findSuppressions([{ file: 'src/a.test.mjs', lineNo: 1, content: code }]);
      assert.equal(found.length, 1, `expected match for: ${code}`);
      assert.equal(found[0].marker, expected);
    }

    // Multi-line option object via readFile
    const multiLineFile = [
      `test('multi', {`,
      `  concurrency: 1,`,
      `  ${K_SKIP}: 'broken',`,
      `}, () => {});`,
    ].join('\n');
    const multiFound = findSuppressions(
      [{ file: 'src/helper.mjs', lineNo: 3, content: `  ${K_SKIP}: 'broken',` }],
      { readFile: () => multiLineFile },
    );
    assert.equal(multiFound.length, 1);
    assert.equal(multiFound[0].marker, M_SKIP);
  });

  it('detects all 6 Jest/Mocha global markers and rejects identifier/member false positives', () => {
    for (const fn of ['x' + 'it', 'x' + 'test', 'x' + 'describe', 'f' + 'it', 'f' + 'test', 'f' + 'describe']) {
      const found = findSuppressions([{ file: 'test/a.test.js', lineNo: 1, content: `${fn}('name', () => {});` }]);
      assert.equal(found.length, 1, `expected ${fn}( to be caught`);
      assert.equal(found[0].marker, `${fn}(`);
    }

    const cleanCalls = [
      'benefit("a");',
      'process.exit(1);',
      'obj.fit(data);',
      'const x = xitValue;',
    ];
    for (const code of cleanCalls) {
      const found = findSuppressions([{ file: 'test/a.test.js', lineNo: 1, content: code }]);
      assert.equal(found.length, 0, `unexpected FP for: ${code}`);
    }
  });

  it('produces zero false positives in comments, strings, templates, regexes, falsy values, and non-test option objects', () => {
    const cleanCases = [
      { file: 'test/a.test.mjs', content: `// test('a', { ${K_SKIP}: true }) ${'x' + 'it'}(` },
      { file: 'test/a.test.mjs', content: `/* ${'f' + 'it'}('x') it.${K_ONLY}( */` },
      { file: 'test/a.test.mjs', content: `const s = "it.${K_SKIP}('x') { ${K_SKIP}: true }";` },
      { file: 'test/a.test.mjs', content: `const s2 = '${'x' + 'describe'}("a")';` },
      { file: 'test/a.test.mjs', content: `const t = \`inert .${K_ONLY}( and { ${K_TODO}: true }\`;` },
      { file: 'test/a.test.mjs', content: `const re = /\\.${K_SKIP}\\(|${'x' + 'it'}\\(/;` },
      { file: 'test/a.test.mjs', content: `test('a', { ${K_SKIP}: false }, () => {});` },
      { file: 'test/a.test.mjs', content: `test('a', { ${K_ONLY}: null }, () => {});` },
      { file: 'test/a.test.mjs', content: `test('a', { ${K_TODO}: undefined }, () => {});` },
      { file: 'scripts/release-audit-collect.mjs', content: `fetchIssues({ ...deps, ${K_SKIP}: args.skipIssues });` },
      { file: 'packages/gate-manifest/lib/session-tracker.mjs', content: `return !st[sid] ? { ${K_SKIP}: true } : { ${K_SKIP}: false };` },
    ];
    for (const item of cleanCases) {
      const found = findSuppressions([{ ...item, lineNo: 1 }]);
      assert.equal(found.length, 0, `unexpected FP in ${item.file}: ${item.content}`);
    }
  });

  it('catches operative suppressions inside template ${...} interpolations and supports allow-suppression matching', () => {
    const interp = 'const s = `${' + 'x' + 'it' + '("a", () => {})}`;';
    const found = findSuppressions([{ file: 'test/interp.test.mjs', lineNo: 1, content: interp }]);
    assert.equal(found.length, 1);
    assert.equal(found[0].marker, 'x' + 'it(');

    assert.equal(isMarkerAllowed(M_SKIP, `allow-suppression: ${M_SKIP}`), true);
    assert.equal(isMarkerAllowed('x' + 'it(', 'allow-suppression: ' + 'x' + 'it('), true);
    assert.equal(isMarkerAllowed(M_ONLY, `allow-suppression: ${M_SKIP}`), false);
    assert.ok(JS_CODE_SUPPRESSION_MARKERS.includes(M_SKIP));
  });
});
