import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { scanJsLexemes } from '@adlc/core';
import { gitRepo } from '@adlc/core/test-kit';
import {
  findSuppressions,
  isMarkerAllowed,
  JS_CODE_SUPPRESSION_MARKERS,
} from '../lib/suppressions.mjs';
import { decodeSuppressionLiteral } from '../lib/js-string-decode.mjs';
import { reconcileLexedJs } from '../lib/js-lex-reconcile.mjs';

const RG_BIN = fileURLToPath(new URL('../bin/rails-guard.mjs', import.meta.url));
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

  it('D9: catches shorthand options, computed/escaped keys, bracket calls, and multi-line parens/colons', () => {
    const XIT = 'x' + 'it';
    const FIT = 'f' + 'it';
    const cases = [
      // 1. ES6 shorthand option properties
      { file: 'test/a.test.mjs', code: `const ${K_SKIP} = true; test('a', { ${K_SKIP} }, () => {});`, expected: M_SKIP },
      { file: 'src/helper.mjs', code: `test('a', { ${K_ONLY} }, () => {});`, expected: M_ONLY },
      { file: 'test/a.test.mjs', code: `const opts = { concurrency: 1, ${K_TODO} };`, expected: M_TODO },
      // 2. Computed property keys (single/double/template/escaped)
      { file: 'test/a.test.mjs', code: `test('a', { ['${K_SKIP}']: true }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('a', { ["${K_ONLY}"]: true }, () => {});`, expected: M_ONLY },
      { file: 'test/a.test.mjs', code: `test('a', { [\`${K_TODO}\`]: 'later' }, () => {});`, expected: M_TODO },
      { file: 'test/a.test.mjs', code: `test('a', { ['\\x73k' + 'ip']: true }, () => {});`, expected: null }, // runtime concat not static literal
      { file: 'test/a.test.mjs', code: `test('a', { ['\\x73kip']: true }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('a', { [\`\\x73kip\`]: true }, () => {});`, expected: M_SKIP },
      // 3. Escaped string literal keys (hex, unicode, brace unicode, line continuation)
      { file: 'test/a.test.mjs', code: `test('a', { '\\x73kip': true }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('a', { "\\u0073kip": true }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('a', { '\\u{6f}nly': true }, () => {});`, expected: M_ONLY },
      { file: 'test/a.test.mjs', code: `test('a', { 'to\\\ndo': true }, () => {});`, expected: M_TODO },
      // 4. Bracket member calls (single/double/template/escaped/optional-chain)
      { file: 'test/a.test.mjs', code: `test['${K_SKIP}']('a', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `it["${K_ONLY}"]('a', () => {});`, expected: `.${K_ONLY}(` },
      { file: 'test/a.test.mjs', code: `describe[\`${K_TODO}\`]('a', () => {});`, expected: `.${K_TODO}(` },
      { file: 'test/a.test.mjs', code: `test['\\x73kip']('a', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `test?.['${K_SKIP}']('a', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}?.('a', () => {});`, expected: `.${K_SKIP}(` },
      // 5. Multi-line parens and colons
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}\n  ('a', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `${XIT}\n  ('a', () => {});`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `${FIT}\n  ('a', () => {});`, expected: `${FIT}(` },
      { file: 'test/a.test.mjs', code: `test('a', {\n  ${K_SKIP}\n  : true\n}, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test['\\x73kip']\n  ('a', () => {});`, expected: `.${K_SKIP}(` },
    ];
    for (const { file, code, expected } of cases) {
      if (expected === null) continue;
      const lines = code.split('\n').map((content, idx) => ({ file, lineNo: idx + 1, content }));
      const found = findSuppressions(lines, { readFile: () => code });
      assert.ok(found.some((f) => f.marker === expected), `expected ${expected} for:\n${code}\ngot: ${JSON.stringify(found)}`);
    }
  });

  it('D9: eliminates production fit() false positives and destructuring/import/export shorthand false positives', () => {
    const FIT = 'f' + 'it';
    const cleanCases = [
      // Production fit() declarations & spaced member calls
      { file: 'src/math.mjs', code: `export function ${FIT}(x) { return x; }` },
      { file: 'src/math.mjs', code: `export async function ${FIT}(x) { return x; }` },
      { file: 'src/math.mjs', code: `export function* ${FIT}(x) { yield x; }` },
      { file: 'src/math.mjs', code: `class Model { ${FIT}(x) { return x; } }` },
      { file: 'src/math.mjs', code: `obj . ${FIT}(data);` },
      { file: 'src/math.mjs', code: `obj\n  . ${FIT}(data);` },
      { file: 'src/math.mjs', code: `obj?.${FIT}(data);` },
      // Destructuring, import/export, parameter destructuring, inert computed keys, non-test shorthand
      { file: 'test/a.test.mjs', code: `const { ${K_SKIP} } = opts;` },
      { file: 'test/a.test.mjs', code: `let { ${K_ONLY}, ${K_TODO} } = opts;` },
      { file: 'test/a.test.mjs', code: `const { nested: { ${K_SKIP} } } = opts;` },
      { file: 'test/a.test.mjs', code: `({ ${K_SKIP} } = opts);` },
      { file: 'test/a.test.mjs', code: `import { ${K_SKIP} } from './helpers.mjs';` },
      { file: 'test/a.test.mjs', code: `import def, { ${K_ONLY} } from './helpers.mjs';` },
      { file: 'test/a.test.mjs', code: `export { ${K_SKIP} };` },
      { file: 'test/a.test.mjs', code: `function helper({ ${K_SKIP} }) { return ${K_SKIP}; }` },
      { file: 'test/a.test.mjs', code: `test('a', ({ ${K_SKIP} }) => { assert.ok(${K_SKIP}); });` },
      { file: 'test/a.test.mjs', code: `for (const { ${K_SKIP} } of items) { assert.ok(${K_SKIP}); }` },
      { file: 'test/a.test.mjs', code: `test('a', { ['${K_SKIP}']: false }, () => {});` },
      { file: 'src/app.mjs', code: `export function make(${K_SKIP}) { return { ${K_SKIP} }; }` },
    ];
    for (const { file, code } of cleanCases) {
      const lines = code.split('\n').map((content, idx) => ({ file, lineNo: idx + 1, content }));
      const found = findSuppressions(lines, { readFile: () => code });
      assert.equal(found.length, 0, `unexpected FP in ${file}:\n${code}\ngot: ${JSON.stringify(found)}`);
    }
  });

  it('D9 end-to-end CLI: rails-guard catches all 5 bypass forms and passes clean production & destructuring code', (t) => {
    const FIT = 'f' + 'it';
    const XIT = 'x' + 'it';
    const root = gitRepo(t, { prefix: 'adlc-rg-d9-cli-' }).dir;
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'test'), { recursive: true });
    writeFileSync(join(root, 'src', 'frozen.mjs'), 'export const frozen = 1;\n');
    writeFileSync(join(root, 'src', 'math.mjs'), 'export const v = 1;\n');
    writeFileSync(join(root, 'test', 'sample.test.mjs'), 'import test from "node:test";\n');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });

    const runRg = () => spawnSync(
      process.execPath,
      [RG_BIN, '--base', 'main', '--rails', 'src/frozen.mjs', '--json'],
      { cwd: root, encoding: 'utf8' },
    );

    // 1. Clean production code + destructuring -> exit 0
    writeFileSync(join(root, 'src', 'math.mjs'), `export function ${FIT}(x) { return x; }\nexport const call = (o, d) => o . ${FIT}(d);\n`);
    writeFileSync(join(root, 'test', 'sample.test.mjs'), `import test from "node:test";\nconst { ${K_SKIP} } = { ${K_SKIP}: false };\n`);
    const clean = runRg();
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
    assert.equal(JSON.parse(clean.stdout).suppressionsClean, true);

    // 2. Each of the 5 bypass forms -> exit 2 (suppressionsClean: false)
    const bypasses = [
      `import test from "node:test";\nconst ${K_SKIP} = true;\ntest('a', { ${K_SKIP} }, () => {});\n`,
      `import test from "node:test";\ntest('a', { ['${K_SKIP}']: true }, () => {});\n`,
      `import test from "node:test";\ntest.${K_SKIP}\n  ('a', () => {});\n`,
      `import test from "node:test";\ntest['${K_SKIP}']('a', () => {});\n`,
      `import test from "node:test";\ntest('a', { '\\x73kip': true }, () => {});\n`,
      `import test from "node:test";\n${XIT}\n  ('a', () => {});\n`,
    ];
    for (const content of bypasses) {
      writeFileSync(join(root, 'test', 'sample.test.mjs'), content);
      const res = runRg();
      assert.equal(res.status, 2, `expected exit 2 for bypass:\n${content}\ngot: ${res.stdout}`);
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.suppressionsClean, false);
      assert.ok(parsed.violations.some((v) => v.type === 'suppression'));
    }
  });

  it('catches ternary shorthand, equality shorthand, ASI block calls, and getter option smuggling without false positives', (t) => {
    const XIT = 'x' + 'it';
    const FIT = 'f' + 'it';
    const XTEST = 'x' + 'test';
    const FTEST = 'f' + 'test';

    const mustCatch = [
      // Ternary consequent & alternate shorthand (including parens, logical ops, nested ternaries, equality)
      { file: 'test/a.test.mjs', code: `const ${K_SKIP} = true;\ntest('t', cond ? { ${K_SKIP} } : {}, () => {});`, expected: M_SKIP },
      { file: 'src/helper.mjs', code: `const ${K_SKIP} = true;\ntest('t', cond ? { ${K_SKIP} } : {}, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', cond ? { ${K_SKIP} } : { ${K_ONLY} }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', cond ? ({ ${K_SKIP} }) : {}, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', cond ? a && { ${K_SKIP} } : {}, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', cond ? ({ ${K_SKIP} }) : x => x, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', ({ ${K_SKIP} } == x) ? { ${K_ONLY} } : {}, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', ({ ${K_SKIP} } === x) ? {} : {}, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { ${K_SKIP} }, () => {})\n{}`, expected: M_SKIP },
      // ASI block bypasses across top-level, describe, function, class method, bare block, labeled block, comment newline
      { file: 'test/a.test.mjs', code: `${XIT}('b', () => {})\n{}`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `${FIT}('b', () => {})\n{}`, expected: `${FIT}(` },
      { file: 'test/a.test.mjs', code: `${XTEST}('b', () => {})\n{}`, expected: `${XTEST}(` },
      { file: 'test/a.test.mjs', code: `${FTEST}('b', () => {})\n{}`, expected: `${FTEST}(` },
      { file: 'test/a.test.mjs', code: `describe('s', () => {\n  ${XIT}('b', () => {})\n  {}\n});`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `function run() {\n  ${FIT}('b', () => {})\n  {}\n}`, expected: `${FIT}(` },
      { file: 'test/a.test.mjs', code: `class Suite {\n  run() {\n    ${XIT}('b', () => {})\n    {}\n  }\n}`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `class Suite {\n  static {\n    ${XIT}('b', () => {})\n    {}\n  }\n}`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `{\n  ${XIT}('b', () => {})\n  {}\n}`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `lbl: {\n  ${FIT}('b', () => {})\n  {}\n}`, expected: `${FIT}(` },
      { file: 'test/a.test.mjs', code: `${XIT}('b', () => {}) /*\n*/ {}`, expected: `${XIT}(` },
      // Getter-based option smuggling (unquoted, string, escaped, computed)
      { file: 'test/a.test.mjs', code: `test('t', { get ${K_SKIP}() { return true; } }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { get ${K_ONLY}() { return true; } }, () => {});`, expected: M_ONLY },
      { file: 'test/a.test.mjs', code: `test('t', { get ${K_TODO}() { return 'later'; } }, () => {});`, expected: M_TODO },
      { file: 'src/helper.mjs', code: `test('t', { get ${K_SKIP}() { return true; } }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { get ['${K_SKIP}']() { return true; } }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { get '\\x73kip'() { return true; } }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { get [\`\\x73kip\`]() { return true; } }, () => {});`, expected: M_SKIP },
    ];
    for (const { file, code, expected } of mustCatch) {
      const lines = code.split('\n').map((content, idx) => ({ file, lineNo: idx + 1, content }));
      const found = findSuppressions(lines, { readFile: () => code });
      assert.ok(found.some((f) => f.marker === expected), `expected ${expected} for:\n${code}\ngot: ${JSON.stringify(found)}`);
    }

    const mustBeClean = [
      // Allman & K&R class/object methods + TS return types + TS destructuring + class getters
      { file: 'src/model.mjs', code: `class Model {\n  ${FIT}(x)\n  {\n    return x;\n  }\n}` },
      { file: 'src/model.mjs', code: `class Model {\n  static ${FIT}(x)\n  {\n    return x;\n  }\n}` },
      { file: 'src/model.mjs', code: `class Model extends Base {\n  ${FIT}(x)\n  {\n    return x;\n  }\n}` },
      { file: 'src/model.mjs', code: `const obj = {\n  ${FIT}(x)\n  {\n    return x;\n  }\n};` },
      { file: 'src/model.ts', code: `class Model {\n  ${FIT}(x: number): number {\n    return x;\n  }\n}` },
      { file: 'test/a.test.ts', code: `const fn = ({ ${K_SKIP} }: Opts): void => { assert.ok(${K_SKIP}); };` },
      { file: 'test/a.test.ts', code: `function helper({ ${K_SKIP} }: Opts): boolean { return Boolean(${K_SKIP}); }` },
      { file: 'test/a.test.ts', code: `const { ${K_SKIP} }: Opts = opts;` },
      { file: 'test/a.test.mjs', code: `class Helper {\n  run({ ${K_SKIP} })\n  {\n    return ${K_SKIP};\n  }\n}` },
      { file: 'test/a.test.mjs', code: `class Foo { get ${K_SKIP}() { return false; } }` },
      { file: 'test/a.test.mjs', code: `class Foo extends Bar { get ${K_ONLY}() { return false; } }` },
      { file: 'test/a.test.mjs', code: `class Foo { get ['${K_SKIP}']() { return false; } }` },
      { file: 'src/app.mjs', code: `export const cfg = { get ${K_SKIP}() { return false; } };` },
    ];
    for (const { file, code } of mustBeClean) {
      const lines = code.split('\n').map((content, idx) => ({ file, lineNo: idx + 1, content }));
      const found = findSuppressions(lines, { readFile: () => code });
      assert.equal(found.length, 0, `unexpected FP in ${file}:\n${code}\ngot: ${JSON.stringify(found)}`);
    }

    // Real rails-guard CLI verification for ternary shorthand, ASI block, and getter smuggling
    const root = gitRepo(t, { prefix: 'adlc-rg-b2-cli-' }).dir;
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'test'), { recursive: true });
    writeFileSync(join(root, 'src', 'frozen.mjs'), 'export const frozen = 1;\n');
    writeFileSync(join(root, 'test', 'sample.test.mjs'), 'import test from "node:test";\n');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });

    const cliBypasses = [
      `import test from "node:test";\nconst ${K_SKIP} = true;\ntest('t', true ? { ${K_SKIP} } : {}, () => {});\n`,
      `import test from "node:test";\n${XIT}('b', () => {})\n{}\n`,
      `import test from "node:test";\n${FIT}('b', () => {})\n{}\n`,
      `import test from "node:test";\ntest('t', { get ${K_SKIP}() { return true; } }, () => {});\n`,
    ];
    for (const content of cliBypasses) {
      writeFileSync(join(root, 'test', 'sample.test.mjs'), content);
      const res = spawnSync(
        process.execPath,
        [RG_BIN, '--base', 'main', '--rails', 'src/frozen.mjs', '--json'],
        { cwd: root, encoding: 'utf8' },
      );
      assert.equal(res.status, 2, `expected exit 2 for:\n${content}\ngot: ${res.stdout}`);
      assert.equal(JSON.parse(res.stdout).suppressionsClean, false);
    }
  });

  it('scales linearly O(N) on 100KB-200KB deeply nested shorthand and multi-line template literals (unit + CLI)', (t) => {
    // 1. 100KB & 200KB deeply nested shorthand
    for (const depth of [7700, 15400]) {
      const parts = [];
      for (let i = 0; i < depth; i += 1) parts.push(`a: { ${K_SKIP},`);
      parts.push(K_SKIP);
      for (let i = 0; i < depth; i += 1) parts.push('}');
      const src = `const x = {\n${parts.join('\n')}\n};\n`;
      assert.ok(src.length >= 100_000, `expected >= 100KB, got ${src.length}`);
      const added = src.split('\n').map((content, idx) => ({ file: 'test/nested.test.mjs', lineNo: idx + 1, content }));
      const t0 = performance.now();
      const found = findSuppressions(added, { readFile: () => src });
      const elapsed = performance.now() - t0;
      assert.equal(found.length, depth + 1);
      const unitBudgetMs = depth >= 15_000 ? 3000 : 2000;
      assert.ok(elapsed < unitBudgetMs, `nested shorthand (${src.length}B) took ${elapsed.toFixed(1)}ms (expected < ${unitBudgetMs}ms)`);
    }

    // 2. 100KB & 200KB benign multi-line template literal
    for (const nLines of [3400, 6800]) {
      const lines = ['const doc = `'];
      for (let i = 0; i < nLines; i += 1) lines.push(`benign template content line ${i}`);
      lines.push('`;');
      const src = `${lines.join('\n')}\n`;
      assert.ok(src.length >= 100_000, `expected >= 100KB, got ${src.length}`);
      const added = src.split('\n').map((content, idx) => ({ file: 'test/tmpl.test.mjs', lineNo: idx + 1, content }));
      const t0 = performance.now();
      const found = findSuppressions(added, { readFile: () => src });
      const elapsed = performance.now() - t0;
      assert.equal(found.length, 0);
      assert.ok(elapsed < 2000, `template literal (${src.length}B) took ${elapsed.toFixed(1)}ms (expected < 2000ms)`);
    }

    // 3. 100KB-200KB TypeScript interface return types, 60-member union types, ternary lists, and deep alternating nesting
    {
      const tsInterfaceSrc = `interface Evil { m(\n${`  { ${K_SKIP} }: T,\n`.repeat(3500)}): ${'A'.repeat(50_000)};\n}\n`;
      assert.ok(tsInterfaceSrc.length >= 100_000);
      const tsLines = tsInterfaceSrc.split('\n').map((content, idx) => ({ file: 'test/evil.test.ts', lineNo: idx + 1, content }));
      const tTs = performance.now();
      const tsFound = findSuppressions(tsLines, { readFile: () => tsInterfaceSrc });
      const tsElapsed = performance.now() - tTs;
      assert.equal(tsFound.length, 0);
      assert.ok(tsElapsed < 2000, `TS interface 100KB (${tsInterfaceSrc.length}B) took ${tsElapsed.toFixed(1)}ms`);

      const unionType = Array.from({ length: 60 }, (_, i) => `T${i}_${'X'.repeat(1500)}`).join(' | ');
      const tsUnionSrc = `interface UnionEvil { m(\n${`  { ${K_SKIP} }: T,\n`.repeat(6000)}): ${unionType};\n}\n`;
      const tsUnionLines = tsUnionSrc.split('\n').map((content, idx) => ({ file: 'test/union.test.ts', lineNo: idx + 1, content }));
      const tUnion = performance.now();
      const tsUnionFound = findSuppressions(tsUnionLines, { readFile: () => tsUnionSrc });
      const unionElapsed = performance.now() - tUnion;
      assert.equal(tsUnionFound.length, 0);
      assert.ok(unionElapsed < 3000, `TS union 200KB took ${unionElapsed.toFixed(1)}ms`);

      const ternaryTsSrc = `const x = cond ? (\n${`  { ${K_SKIP} }: T,\n`.repeat(3500)}): ${'A'.repeat(50_000)};\n`;
      assert.ok(ternaryTsSrc.length >= 100_000);
      const ternLines = ternaryTsSrc.split('\n').map((content, idx) => ({ file: 'test/ternary-ts.test.ts', lineNo: idx + 1, content }));
      const tTern = performance.now();
      const ternFound = findSuppressions(ternLines, { readFile: () => ternaryTsSrc });
      const ternElapsed = performance.now() - tTern;
      assert.equal(ternFound.length, 3500);
      assert.ok(ternElapsed < 2000, `ternary TS 100KB took ${ternElapsed.toFixed(1)}ms`);

      const deepAltSrc = `${'m({ '.repeat(16_000)}${K_SKIP}${' })'.repeat(16_000)};\n`;
      const tDeep = performance.now();
      const deepFound = findSuppressions([{ file: 'test/deep.test.mjs', lineNo: 1, content: deepAltSrc }], { readFile: () => deepAltSrc });
      const deepElapsed = performance.now() - tDeep;
      assert.equal(deepFound.length, 1);
      assert.ok(deepElapsed < 2000, `deep alternating nesting took ${deepElapsed.toFixed(1)}ms`);

      const parenNestSrc = `${'('.repeat(40_000)}test.${K_SKIP}${')'.repeat(40_000)}('a', () => {});\n`;
      const tParen = performance.now();
      const parenFound = findSuppressions([{ file: 'test/paren.test.mjs', lineNo: 1, content: parenNestSrc }], { readFile: () => parenNestSrc });
      const parenElapsed = performance.now() - tParen;
      assert.equal(parenFound.length, 1);
      assert.ok(parenElapsed < 2000, `deep parens took ${parenElapsed.toFixed(1)}ms`);

      const malformedUniSrc = `const s = '\\u{${'0'.repeat(100_000)}';\nconst x = { ${'\\u0073' + 'kip'}: true };\n`;
      const uniLines = malformedUniSrc.split('\n').map((content, idx) => ({ file: 'test/uni.test.mjs', lineNo: idx + 1, content }));
      const tUni = performance.now();
      const uniFound = findSuppressions(uniLines, { readFile: () => malformedUniSrc });
      const uniElapsed = performance.now() - tUni;
      assert.equal(uniFound.length, 1);
      assert.ok(uniElapsed < 2000, `malformed unicode escape 100KB took ${uniElapsed.toFixed(1)}ms`);
    }

    // 4. Real rails-guard CLI on 100KB nested shorthand & 100KB benign multi-line template
    const root = gitRepo(t, { prefix: 'adlc-rg-b3-cli-' }).dir;
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'test'), { recursive: true });
    writeFileSync(join(root, 'src', 'frozen.mjs'), 'export const frozen = 1;\n');
    writeFileSync(join(root, 'test', 'perf.test.mjs'), 'import test from "node:test";\n');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });

    const tmplLines = ['const doc = `'];
    for (let i = 0; i < 3400; i += 1) tmplLines.push(`benign template content line ${i}`);
    tmplLines.push('`;');
    writeFileSync(join(root, 'test', 'perf.test.mjs'), `${tmplLines.join('\n')}\n`);
    let t0 = performance.now();
    const cleanCli = spawnSync(
      process.execPath,
      [RG_BIN, '--base', 'main', '--rails', 'src/frozen.mjs', '--json'],
      { cwd: root, encoding: 'utf8', timeout: 15_000 },
    );
    let elapsed = performance.now() - t0;
    assert.equal(cleanCli.status, 0, cleanCli.stdout + cleanCli.stderr);
    assert.equal(JSON.parse(cleanCli.stdout).suppressionsClean, true);
    assert.ok(elapsed < 10_000, `CLI benign 100KB template took ${elapsed.toFixed(1)}ms`);

    const leafNestedParts = [];
    for (let i = 0; i < 12_000; i += 1) leafNestedParts.push('a: {');
    leafNestedParts.push(K_SKIP);
    for (let i = 0; i < 12_000; i += 1) leafNestedParts.push('}');
    writeFileSync(join(root, 'test', 'perf.test.mjs'), `const x = {\n${leafNestedParts.join('\n')}\n};\n`);
    t0 = performance.now();
    const leafCli = spawnSync(
      process.execPath,
      [RG_BIN, '--base', 'main', '--rails', 'src/frozen.mjs', '--json'],
      { cwd: root, encoding: 'utf8', timeout: 15_000 },
    );
    elapsed = performance.now() - t0;
    assert.equal(leafCli.status, 2, leafCli.stdout + leafCli.stderr);
    const leafParsed = JSON.parse(leafCli.stdout);
    assert.equal(leafParsed.suppressionsClean, false);
    assert.equal(leafParsed.violations.length, 1);
    assert.ok(elapsed < 10_000, `CLI 100KB leaf nested shorthand took ${elapsed.toFixed(1)}ms`);

    const nestedParts = [];
    for (let i = 0; i < 7700; i += 1) nestedParts.push(`a: { ${K_SKIP},`);
    nestedParts.push(K_SKIP);
    for (let i = 0; i < 7700; i += 1) nestedParts.push('}');
    writeFileSync(join(root, 'test', 'perf.test.mjs'), `const x = {\n${nestedParts.join('\n')}\n};\n`);
    t0 = performance.now();
    const dirtyCli = spawnSync(
      process.execPath,
      [RG_BIN, '--base', 'main', '--rails', 'src/frozen.mjs', '--json'],
      { cwd: root, encoding: 'utf8', timeout: 15_000, maxBuffer: 16 * 1024 * 1024 },
    );
    elapsed = performance.now() - t0;
    assert.equal(dirtyCli.status, 2, dirtyCli.stdout + dirtyCli.stderr);
    assert.equal(JSON.parse(dirtyCli.stdout).suppressionsClean, false);
    assert.ok(elapsed < 10_000, `CLI 100KB nested shorthand took ${elapsed.toFixed(1)}ms`);
  });

  it('blocks ternary alternate, ASI block/keyword, spread, method-shorthand, unicode-ident, paren/call, and split-line bypasses with zero production/TS false positives', (t) => {
    const XIT = 'x' + 'it';
    const FIT = 'f' + 'it';
    const U_SKIP = '\\u0073' + 'kip';
    const U_BRACE_SKIP = '\\u{73}' + 'kip';
    const U_TAIL_SKIP = 'ski' + '\\u{70}';
    const U_ZERO_SKIP = '\\u{000073}' + 'kip';
    const U_ONLY = '\\u{6f}' + 'nly';
    const U_XIT = '\\u0078' + 'it';
    const U_FIT = '\\u0066' + 'it';
    const U_TEST = '\\u0074' + 'est';
    const U_TAIL_TEST = 'tes' + '\\u{74}';

    // Dynamic key length bounds on decodeSuppressionLiteral
    const varKeys = new Set(['a', 'longerkey']);
    assert.equal(decodeSuppressionLiteral({ kind: 'string', text: '"a"' }, varKeys), 'a');
    assert.equal(decodeSuppressionLiteral({ kind: 'string', text: '"longerkey"' }, varKeys), 'longerkey');
    assert.equal(decodeSuppressionLiteral({ kind: 'string', text: '"ab"' }, varKeys), null);

    const mustCatch = [
      // Ternary alternate shorthand & getter inside blocks and destructuring defaults
      { file: 'test/a.test.mjs', code: `describe('s', () => {\n  const ${K_SKIP} = true;\n  const opts = false ? {} : { ${K_SKIP} };\n  test('t', opts, () => {});\n});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `describe('s', () => {\n  const opts = false ? {} : { get ${K_SKIP}() { return true; } };\n  test('t', opts, () => {});\n});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `if (true) { const opts = false ? {} : { ${K_SKIP} }; }`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `function getOpts() { return false ? {} : { ${K_SKIP} }; }`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `const { a = false ? {} : { ${K_SKIP} } } = obj;`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `const { a = cond ? foo : { ${K_SKIP} } } = obj;`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `const [a = { ${K_SKIP} }] = items;`, expected: M_SKIP },
      // Ternary call with arrow/class/function/void else-branch (JS and TS)
      { file: 'test/a.test.mjs', code: `const r = true ? test('t', { ${K_SKIP} }, () => {}) : x => x;`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `const r = true ? test('t', { ${K_SKIP} }, () => {}) : async () => {};`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `const r = true ? test('t', { ${K_SKIP} }, () => {}) : class {};`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `const r = true ? test('t', { get ${K_SKIP}() { return true; } }, () => {}) : x => x;`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', true ? Object.assign({ ${K_SKIP} }) : x => x, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `const r = true ? test('t', { ${K_SKIP} }, () => {}) : void {};`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `const r = true ? x = ({ ${K_SKIP} }) : y => y;`, expected: M_SKIP },
      { file: 'test/a.test.ts', code: `const r = true ? x = ({ ${K_SKIP} }) : y => y;`, expected: M_SKIP },
      // ASI-preceded bare/labeled blocks and declaration/switch/yield edge cases
      { file: 'test/a.test.mjs', code: `import test from 'node:test'\nlbl: {\n  test('t', { ${K_SKIP} }, () => {})\n  {}\n}`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `const a = 1\n{\n  ${XIT}('b', () => {})\n  {}\n}`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `describe('s', () => {\n  const a = 1\n  {\n    ${XIT}('b', () => {})\n    {}\n  }\n});`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `const a = 1\nlbl: {\n  ${XIT}('b', () => {})\n  {}\n}`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `import assert from 'node:assert/strict'\nlbl: {\n  ${FIT}('b', () => {})\n  {}\n}`, expected: `${FIT}(` },
      { file: 'test/a.test.mjs', code: `class A { class() {\n  ${XIT}('b', () => {})\n  {}\n} }`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `switch (1) { case getVal(): {\n  ${XIT}('b', () => {})\n  {}\n} }`, expected: `${XIT}(` },
      { file: 'test/a.test.ts', code: `function f(): Promise<void> {\n  ${XIT}('b', () => {})\n  {}\n}`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `function* g() { yield\n{\n  ${XIT}('b', () => {})\n  {}\n} }`, expected: `${XIT}(` },
      // ASI trailing of / from after object literal & for-init object
      { file: 'test/a.test.mjs', code: `const opts = { ${K_SKIP} }\nof`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `const opts = { ${K_SKIP} }\nfrom()`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `const opts = { get ${K_SKIP}() { return true; } }\nfrom`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `const opts = { get ${K_SKIP}() { return true; } }\nof()`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `for (let x = { ${K_SKIP} }; false; ) {}`, expected: M_SKIP },
      // Spread, method-name position, parenthesized & indirect global calls
      { file: 'test/a.test.mjs', code: `const _ = { ...${XIT}('b', () => {}) };`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `const _ = { ...${FIT}('b', () => {}) };`, expected: `${FIT}(` },
      { file: 'test/a.test.mjs', code: `const _ = [...${XIT}('b', () => {})];`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `const o = { a: true ? ${XIT}('b', () => {}) : class {} };`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `const o = { a: true ? ${FIT}('b', () => {}) : function() {} };`, expected: `${FIT}(` },
      { file: 'test/a.test.mjs', code: `class C { static x = true ? ${XIT}('b', () => {}) : class {}; }`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `class C { static x = true ? {} * ${XIT}('b', () => {}) : class {}; }`, expected: `${XIT}(` },
      { file: 'test/a.test.ts', code: `const r = true ? ${FIT}('b', () => {}) : void 0;`, expected: `${FIT}(` },
      { file: 'test/a.test.mjs', code: `(${XIT})('b', () => {});`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `((${FIT}))('b', () => {});`, expected: `${FIT}(` },
      { file: 'test/a.test.mjs', code: `${XIT}.call(null, 'b', () => {});`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `${FIT}.apply(null, ['b', () => {}]);`, expected: `${FIT}(` },
      { file: 'test/a.test.mjs', code: `${XIT}.bind(null)('b', () => {});`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `(0, ${XIT})('b', () => {});`, expected: `${XIT}(` },
      // Object-literal method shorthand options
      { file: 'test/a.test.mjs', code: `test('t', { ${K_SKIP}() {} }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { async ${K_SKIP}() {} }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { *${K_SKIP}() {} }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { async *${K_SKIP}() {} }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { '${K_SKIP}'() {} }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { ['${K_SKIP}']() {} }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { [('${K_SKIP}')]() {} }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { ${K_ONLY}() {} }, () => {});`, expected: M_ONLY },
      { file: 'test/a.test.mjs', code: `test('t', { ${K_TODO}() {} }, () => {});`, expected: M_TODO },
      { file: 'src/helper.mjs', code: `test('t', { ${K_SKIP}() {} }, () => {});`, expected: M_SKIP },
      // Unicode identifier escapes, parenthesized computed/member calls, and .call/.apply/.bind
      { file: 'test/a.test.mjs', code: `test('t', { ${U_SKIP}: true }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { ${U_BRACE_SKIP}: true }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { ${U_TAIL_SKIP}: true }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { ${U_ZERO_SKIP} }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { get ${U_SKIP}() { return true; } }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', { ${U_SKIP}() {} }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test.${U_SKIP}('t', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `${U_XIT}('t', () => {});`, expected: `${XIT}(` },
      { file: 'test/a.test.mjs', code: `${U_FIT}('t', () => {});`, expected: `${FIT}(` },
      { file: 'test/a.test.mjs', code: `test('t', { ${U_ONLY}: true }, () => {});`, expected: M_ONLY },
      { file: 'src/helper.mjs', code: `${U_TEST}('t', { ${K_SKIP} }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `${U_TAIL_TEST}['${K_SKIP}']('t', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `test[('${K_SKIP}')]('t', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `test[(('${K_SKIP}'))]('t', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `test('t', { [('${K_SKIP}')]: true }, () => {});`, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `(test.${K_SKIP})('t', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `((test['${K_SKIP}']))('t', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `(test?.['${K_SKIP}'])('t', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `(0, test.${K_SKIP})('t', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}.call(test, 't', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `test.${K_ONLY}.apply(test, ['t', () => {}]);`, expected: `.${K_ONLY}(` },
      { file: 'test/a.test.mjs', code: `test.${K_TODO}.bind(test)('t', () => {});`, expected: `.${K_TODO}(` },
      { file: 'test/a.test.mjs', code: `test['${K_SKIP}'].call(test, 't', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}['call'](test, 't', () => {});`, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `if (true) (test.${K_SKIP})('t', () => {});`, expected: `.${K_SKIP}(` },
    ];
    for (const { file, code, expected } of mustCatch) {
      const lines = code.split('\n').map((content, idx) => ({ file, lineNo: idx + 1, content }));
      const found = findSuppressions(lines, { readFile: () => code });
      assert.ok(found.some((f) => f.marker === expected), `expected ${expected} for:\n${code}\ngot: ${JSON.stringify(found)}`);
    }

    // Split-line single-added-line diffs
    const splitMustCatch = [
      { file: 'test/a.test.mjs', code: `test('t', {\n  ${K_SKIP}:\n    true,\n}, () => {});`, lineNo: 3, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', {\n  ${K_SKIP}:\n    0,\n}, () => {});`, lineNo: 3, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', {\n  ${K_SKIP}:\n    '',\n}, () => {});`, lineNo: 3, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', {\n  ${K_SKIP}:\n    false\n    || true,\n}, () => {});`, lineNo: 4, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', {\n  '${K_SKIP}'\n    : true,\n}, () => {});`, lineNo: 3, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', {\n  [('${K_SKIP}')]\n    : true,\n}, () => {});`, lineNo: 3, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', {\n  ${U_SKIP}\n    : true,\n}, () => {});`, lineNo: 3, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test('t', {\n  '${K_SKIP}'\n    :\n    true,\n}, () => {});`, lineNo: 4, expected: M_SKIP },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}\n  ('t', () => {});`, lineNo: 2, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}\n  .call(test, 't', () => {});`, lineNo: 2, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}\n  .call\n  (test, 't', () => {});`, lineNo: 3, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `(test.${K_SKIP})\n  ('t', () => {});`, lineNo: 2, expected: `.${K_SKIP}(` },
      { file: 'test/a.test.mjs', code: `test('t', {\n  ${K_SKIP}\n  () {}\n}, () => {});`, lineNo: 3, expected: M_SKIP },
    ];
    for (const { file, code, lineNo, expected } of splitMustCatch) {
      const content = code.split('\n')[lineNo - 1];
      const found = findSuppressions([{ file, lineNo, content }], { readFile: () => code });
      assert.ok(found.some((f) => f.marker === expected), `expected split ${expected} on line ${lineNo} for:\n${code}`);
    }

    const splitClean = [
      { file: 'test/a.test.mjs', code: `test('t', {\n  ${K_SKIP}:\n    false,\n}, () => {});`, lineNo: 3 },
      { file: 'test/a.test.mjs', code: `test('t', {\n  '${K_SKIP}'\n    : false,\n}, () => {});`, lineNo: 3 },
      { file: 'test/a.test.mjs', code: `test('t', {\n  ${K_SKIP}:\n    // note\n    true,\n}, () => {});`, lineNo: 3 },
      { file: 'src/app.mjs', code: `const cfg = {\n  ${K_SKIP}:\n    true,\n};`, lineNo: 3 },
      { file: 'test/a.test.mjs', code: `test('t', {\n  ${K_SKIP}: true,\n  timeout: 500,\n}, () => {});`, lineNo: 3 },
    ];
    for (const { file, code, lineNo } of splitClean) {
      const content = code.split('\n')[lineNo - 1];
      const found = findSuppressions([{ file, lineNo, content }], { readFile: () => code });
      assert.equal(found.length, 0, `unexpected split FP in ${file} line ${lineNo}:\n${code}`);
    }

    const mustBeClean = [
      { file: 'src/model.mjs', code: `export function makeModel(cond) {\n  return cond ? null : {\n    ${FIT}(x)\n    {\n      return x;\n    }\n  };\n}` },
      { file: 'src/model.mjs', code: `export default {\n  ${FIT}(x)\n  {\n    return x;\n  }\n};` },
      { file: 'src/model.mjs', code: `const y = 1..${FIT}(x);` },
      { file: 'src/model.mjs', code: `class M { ${U_FIT}(x) { return x; } }` },
      { file: 'test/a.test.mjs', code: `import def, { ${K_SKIP} } from './helpers.mjs';` },
      { file: 'test/a.test.ts', code: `import type { ${K_SKIP} } from './helpers.ts';` },
      { file: 'test/a.test.mjs', code: `for ({ ${K_SKIP} } of items) { assert.ok(${K_SKIP}); }` },
      { file: 'test/a.test.mjs', code: `for await ({ ${K_SKIP} } of items) { assert.ok(${K_SKIP}); }` },
      { file: 'test/a.test.mjs', code: `for ({ ${K_SKIP} } in items) { assert.ok(${K_SKIP}); }` },
      { file: 'test/a.test.mjs', code: `class Foo { ${K_SKIP}() { return false; } }` },
      { file: 'test/a.test.mjs', code: `class Foo { async ${K_SKIP}() { return false; } }` },
      { file: 'test/a.test.mjs', code: `class Foo { *${K_SKIP}() { yield false; } }` },
      { file: 'test/a.test.mjs', code: `class Foo { get ${K_SKIP}() { return false; } }` },
      { file: 'test/a.test.mjs', code: `class Foo { async ['${K_SKIP}']() {} }` },
      { file: 'test/a.test.mjs', code: `class Foo { static ['${K_SKIP}']() {} }` },
      { file: 'test/a.test.mjs', code: `class Foo { x = 1\n  ['${K_SKIP}']() {} }` },
      { file: 'test/a.test.mjs', code: `class Foo { '${K_SKIP}'() {} }` },
      { file: 'src/iter.mjs', code: `export const iter = { ${K_SKIP}() { return 1; }, async ['${K_SKIP}']() {}, get ['${K_SKIP}']() { return 1; } };` },
      { file: 'test/a.test.mjs', code: `const o = { set ${K_SKIP}(v) {}, isFile: ${K_ONLY}(a) };` },
      { file: 'test/a.test.ts', code: `type Opts = { ${K_SKIP}(): void; };` },
      { file: 'test/runner.test.ts', code: `export interface Runner { run({ ${K_SKIP} }: { ${K_SKIP}?: boolean }): void; }` },
      { file: 'test/runner.test.ts', code: `abstract class Base { abstract run({ ${K_SKIP} }: Opts): void; }` },
      { file: 'test/runner.test.ts', code: `export type Runner = { run({ ${K_SKIP} }: Opts): void; };` },
      { file: 'test/a.test.mjs', code: `const { a: { b: { ${K_SKIP} } } } = opts;` },
      { file: 'test/a.test.mjs', code: `const [{ ${K_SKIP} }] = items;` },
      { file: 'test/a.test.mjs', code: `function validateSuppressionConfig({ ${K_SKIP} }) { return ${K_SKIP}; }` },
      { file: 'test/a.test.mjs', code: `makeRunner(opts.${K_SKIP})(arg);` },
      { file: 'test/a.test.mjs', code: `fn(a)(opts.${K_SKIP})(x);` },
      { file: 'test/a.test.mjs', code: `if (opts.${K_SKIP}) (other)();` },
      { file: 'test/a.test.mjs', code: `test('a', () => { ${K_SKIP}: for (const x of xs) { break ${K_SKIP}; } });` },
      { file: 'test/a.test.mjs', code: `const foo${U_SKIP} = 1;` },
    ];
    for (const { file, code } of mustBeClean) {
      const lines = code.split('\n').map((content, idx) => ({ file, lineNo: idx + 1, content }));
      const found = findSuppressions(lines, { readFile: () => code });
      assert.equal(found.length, 0, `unexpected FP in ${file}:\n${code}\ngot: ${JSON.stringify(found)}`);
    }

    // Real rails-guard CLI end-to-end verification (clean prod/TS + live bypasses + single-line split diffs)
    const root = gitRepo(t, { prefix: 'adlc-rg-allowlist-cli-' }).dir;
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'test'), { recursive: true });
    writeFileSync(join(root, 'src', 'frozen.mjs'), 'export const frozen = 1;\n');
    writeFileSync(join(root, 'src', 'model.mjs'), 'export const v = 1;\n');
    writeFileSync(join(root, 'test', 'runner.test.ts'), 'export const r = 1;\n');
    writeFileSync(join(root, 'test', 'sample.test.mjs'), `import test from "node:test";\ntest("base", {\n  ${K_SKIP}:\n    false,\n}, () => {});\ntest("q", {\n  '${K_SKIP}'\n    : false,\n}, () => {});\n`);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });

    const runRg = () => spawnSync(
      process.execPath,
      [RG_BIN, '--base', 'main', '--rails', 'src/frozen.mjs', '--json'],
      { cwd: root, encoding: 'utf8', timeout: 15_000 },
    );

    // 1. Clean production Allman ternary alternate + TS interface/abstract -> exit 0
    writeFileSync(join(root, 'src', 'model.mjs'), `export function makeModel(cond) {\n  return cond ? null : {\n    ${FIT}(x)\n    {\n      return x;\n    }\n  };\n}\n`);
    writeFileSync(join(root, 'test', 'runner.test.ts'), `export interface Runner { run({ ${K_SKIP} }: { ${K_SKIP}?: boolean }): void; }\nabstract class Base { abstract run({ ${K_SKIP} }: Opts): void; }\n`);
    const cleanRes = runRg();
    assert.equal(cleanRes.status, 0, cleanRes.stdout + cleanRes.stderr);
    assert.equal(JSON.parse(cleanRes.stdout).suppressionsClean, true);

    // 2. Single-line split-diff edits + representative live bypasses -> exit 2
    const cliCases = [
      `import test from "node:test";\ntest("base", {\n  ${K_SKIP}:\n    true,\n}, () => {});\ntest("q", {\n  '${K_SKIP}'\n    : false,\n}, () => {});\n`,
      `import test from "node:test";\ntest("base", {\n  ${K_SKIP}:\n    false,\n}, () => {});\ntest("q", {\n  '${K_SKIP}'\n    : true,\n}, () => {});\n`,
      `import test, { describe } from "node:test";\ndescribe("s", () => {\n  const ${K_SKIP} = true;\n  const opts = false ? {} : { ${K_SKIP} };\n  test("t", opts, () => {});\n});\n`,
      `import test from "node:test";\nconst ${K_SKIP} = true;\nconst r = true ? test("t", { ${K_SKIP} }, () => {}) : x => x;\n`,
      `import test from "node:test"\nconst ${K_SKIP} = true\nlbl: {\n  test("t", { ${K_SKIP} }, () => {})\n  {}\n}\n`,
      `import test from "node:test";\nconst ${K_SKIP} = true;\nconst opts = { ${K_SKIP} }\nfrom()\n`,
      `const _ = { ...${XIT}("b", () => {}) };\n`,
      `import test from "node:test";\ntest("t", { ${K_SKIP}() {} }, () => {});\n`,
      `import test from "node:test";\ntest("t", { ${U_SKIP}: true }, () => {});\n`,
      `import test from "node:test";\ntest.${K_SKIP}.call(test, "t", () => {});\n`,
    ];
    for (const content of cliCases) {
      writeFileSync(join(root, 'test', 'sample.test.mjs'), content);
      const res = runRg();
      assert.equal(res.status, 2, `expected exit 2 for:\n${content}\ngot: ${res.stdout}`);
      assert.equal(JSON.parse(res.stdout).suppressionsClean, false);
    }
  });

  it('Iter 5 closures: post-lex reconciliation, bracket subscripts, TS ternaries/generics/assertions, indirect chains, computed exprs, split diffs, shadowed undefined, and non-test calls with 0 FPs', (t) => {
    const XIT = 'x' + 'it';
    const FIT = 'f' + 'it';
    const U_SKIP = '\\u0073' + 'kip';
    const U_UNDEF = '\\u0075' + 'ndefined';

    const mustCatch = [
      // Category A: BLOCKER-I4-1 (ECMAScript LineTerminators & expression-position `}` before `/`)
      { file: 'test/a.test.mjs', code: `// c\rtest.${K_SKIP}('b', () => {});` },
      { file: 'test/a.test.mjs', code: `// c\u2028test.${K_SKIP}('b', () => {});` },
      { file: 'test/a.test.mjs', code: `// c\u2028test('b', { ${K_SKIP}: true }, () => {});` },
      { file: 'test/a.test.mjs', code: `// c\u2029test.${K_TODO}('b', () => {});` },
      { file: 'test/a.test.mjs', code: `#!node\u2028test.${K_SKIP}('b', () => {});` },
      { file: 'test/a.test.mjs', code: `// a\u2028// b\rtest.${K_ONLY}('b', () => {});` },
      { file: 'test/a.test.mjs', code: `// c\u2028const x = \`hi\n\`; test.${K_SKIP}('b', () => {});` },
      { file: 'test/a.test.mjs', code: `({} / test.${K_SKIP}('b', () => {}) / 1);` },
      { file: 'test/a.test.mjs', code: `({} / test('b', { ${K_SKIP}: true }, () => {}) / 1);` },
      { file: 'test/a.test.mjs', code: `(function(){} / test.${K_SKIP}('b', () => {}) / 1);` },
      { file: 'test/a.test.mjs', code: `(class {} / test.${K_ONLY}('b', () => {}) / 1);` },
      { file: 'test/a.test.ts', code: `(function(): { a: number } {} / test.${K_SKIP}('b', () => {}) / 1);` },
      { file: 'test/a.test.mjs', code: `({} / "a/" + "b" + test.${K_SKIP}('b', () => {}) / 1);` },
      { file: 'test/a.test.mjs', code: `({} / \`a/\`\n + test.${K_SKIP}('b', () => {}) + \`\`);` },
      { file: 'test/a.test.mjs', code: `\`\${ {} / test.${K_SKIP}('b', () => {}) / 1 }\`;` },

      // Category B: computed member subscripts (R2-I4-B1/BLOCKER-I4-2), namespace exprs (R2-I4-B4),
      // TS ternary arrow return colons & class/fn* (R2-I4-B3/R1-I4-B2), JSX labels/switch (BLOCKER-I4-6b), NB-Iter4-1
      { file: 'test/a.test.mjs', code: `sink[{ ${K_SKIP}, toString() { return 'k'; } }] = 1;` },
      { file: 'test/a.test.mjs', code: `sink[{ get ${K_SKIP}() { return true; }, toString() { return 'k'; } }] = 1;` },
      { file: 'test/a.test.mjs', code: `sink[{ ${K_SKIP}() {}, toString() { return 'k'; } }] = 1;` },
      { file: 'test/a.test.mjs', code: `({})[{ ${K_SKIP}, toString() { return 'k'; } }] = 1;` },
      { file: 'test/a.test.mjs', code: `class {}[{ ${K_SKIP} }] = 1;` },
      { file: 'test/a.test.mjs', code: `getObj()[{ ${K_SKIP} }] = 1;` },
      { file: 'test/a.test.ts', code: `x![{ ${K_SKIP} }] = 1;` },
      { file: 'test/a.test.mjs', code: `[({})[{ ${K_SKIP} }] = 1] = [];` },
      { file: 'test/a.test.ts', code: `const o = namespace && ok && { ${K_SKIP} };` },
      { file: 'test/a.test.ts', code: `const o = (namespace, ok, { get ${K_SKIP}() { return true; } });` },
      { file: 'test/a.test.ts', code: `const o = (namespace || 0 || { ${K_SKIP} });` },
      { file: 'test/a.test.ts', code: `const g = true ? (): any => ({ ${K_SKIP} }) : x => x;` },
      { file: 'test/a.test.ts', code: `const g = true ? (): any => ({ get ${K_SKIP}() { return true; } }) : x => x;` },
      { file: 'test/a.test.ts', code: `const g = a ? b ? (): any => ({ ${K_SKIP} }) : (): any => ({ ${K_ONLY} }) : x => x;` },
      { file: 'test/a.test.ts', code: `class C { static run = true ? (): any => class {} * test('c3b', { ${K_SKIP} }, () => {}) : void {}; }` },
      { file: 'test/a.test.ts', code: `class C { static run = true ? (): any => class {} * ${XIT}('c3c', () => {}) : void {}; }` },
      { file: 'test/a.test.ts', code: `class C { static run = true ? (): any => function() {} * ${XIT}('c3d', () => {}) : void {}; }` },
      { file: 'test/a.test.tsx', code: `const el = <div>hello? <span>x</span></div>\nif (true) lbl: {\n  ${XIT}('b', () => {})\n  {}\n}` },
      { file: 'test/a.test.tsx', code: `switch (x) { case 0: <div>why? me</div> case 1: {\n  ${XIT}('b', () => {})\n  {}\n} }` },
      { file: 'src/helper.mjs', code: `(test)('b', { ${K_SKIP}: true }, () => {});` },
      { file: 'src/helper.mjs', code: `test.call(null, 'b', { ${K_SKIP}: true }, () => {});` },
      { file: 'src/helper.mjs', code: `test.apply(null, ['b', { ${K_SKIP}: true }, () => {}]);` },
      { file: 'src/helper.mjs', code: `test.bind(null)('b', { ${K_SKIP}: true }, () => {});` },
      { file: 'src/helper.mjs', code: `test('b', ...[{ ${K_SKIP}: true }], () => {});` },

      // Category C: IV4-1..4, IV4-6, R1-I4-B1/B3, R2-I4-B2, BLOCKER-I4-3/6a
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}[/* ${'x'.repeat(70)} */ 'call'](test, 'b', () => {});` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}[${' '.repeat(70)}'call'](test, 'b', () => {});` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}['\\u{${'0'.repeat(70)}63}all'](test, 'b', () => {});` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}[0, 'call'](test, 'b', () => {});` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}[(0, 'call')](test, 'b', () => {});` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}[true && 'call'](test, 'b', () => {});` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}[true ? 'call' : 'x'](test, 'b', () => {});` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}.call.call(test.${K_SKIP}, test, 'b', () => {});` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}.call.apply(test.${K_SKIP}, [test, 'b', () => {}]);` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}.bind.call(test.${K_SKIP}, test)('b', () => {});` },
      { file: 'test/a.test.mjs', code: `test['${K_SKIP}'].call.call(test['${K_SKIP}'], test, 'b', () => {});` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}['call']['call'](test.${K_SKIP}, test, 'b', () => {});` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}?.call?.call(test.${K_SKIP}, test, 'b', () => {});` },
      { file: 'test/a.test.mjs', code: `(test.${K_SKIP}.call).call(test.${K_SKIP}, test, 'b', () => {});` },
      { file: 'test/a.test.mjs', code: `${XIT}.call.call(${XIT}, 'b', () => {});` },
      { file: 'test/a.test.mjs', code: `debugger\n(test.${K_SKIP})('b', () => {});` },
      { file: 'test/a.test.mjs', code: `debugger\n(test['${K_SKIP}'])('b', () => {});` },
      { file: 'test/a.test.mjs', code: `for await (const _ of [1]) (test.${K_SKIP})('b', () => {});` },
      { file: 'test/a.test.mjs', code: `for await (const _ of [1]) (${XIT})('b', () => {});` },
      { file: 'test/a.test.mjs', code: `if (false) break\n(test.${K_SKIP})('b', () => {});` },
      { file: 'test/a.test.mjs', code: `if (false) continue\n(test.${K_SKIP})('b', () => {});` },
      { file: 'test/a.test.mjs', code: `const o = { function: 1 }; o.function * ${XIT}('b', () => {});` },
      { file: 'test/a.test.mjs', code: `o.function\n${XIT}('b', () => {});` },
      { file: 'test/a.test.mjs', code: `class C { #function = 2; run() { return this.#function * ${XIT}('b', () => {}); } }` },
      { file: 'test/a.test.mjs', code: `globalThis.${XIT}('b', () => {});` },
      { file: 'test/a.test.mjs', code: `global.${FIT}('b', () => {});` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}\`b\${() => {}}\`;` },
      { file: 'test/a.test.mjs', code: `test.${K_TODO}\`b\`;` },
      { file: 'test/a.test.mjs', code: `${XIT}\`b\`;` },
      { file: 'test/a.test.mjs', code: `test['${K_SKIP}']\`b\`;` },
      { file: 'test/a.test.ts', code: `test.${K_SKIP}!('b', () => {});` },
      { file: 'test/a.test.ts', code: `test['${K_SKIP}']!('b', () => {});` },
      { file: 'test/a.test.ts', code: `${XIT}!('b', () => {});` },
      { file: 'test/a.test.ts', code: `test.${K_SKIP}!?.('b', () => {});` },
      { file: 'test/a.test.ts', code: `(test.${K_SKIP}!)('b', () => {});` },
      { file: 'test/a.test.ts', code: `test.${K_SKIP}<void>('b', () => {});` },
      { file: 'test/a.test.ts', code: `test.${K_SKIP}?.<void>('b', () => {});` },
      { file: 'test/a.test.ts', code: `(test.${K_SKIP} as any)('b', () => {});` },
      { file: 'test/a.test.ts', code: `(test.${K_SKIP} as typeof test)('b', () => {});` },
      { file: 'test/a.test.ts', code: `(test.${K_SKIP} as unknown as typeof test)('b', () => {});` },
      { file: 'test/a.test.ts', code: `(test.${K_SKIP} as const)('b', () => {});` },
      { file: 'test/a.test.ts', code: `(test.${K_SKIP} satisfies Function)('b', () => {});` },

      // Category D: TS generic method options (R1-I4-B4/R2-I4-B5), computed bracket exprs (BLOCKER-I4-4), shadowed undefined (BLOCKER-I4-7c)
      { file: 'test/a.test.ts', code: `test('b', { ${K_SKIP}<T>() {} }, () => {});` },
      { file: 'test/a.test.ts', code: `test('b', { async ${K_SKIP}<T>() {} }, () => {});` },
      { file: 'test/a.test.ts', code: `test('b', { *${K_SKIP}<T>() {} }, () => {});` },
      { file: 'test/a.test.ts', code: `test('b', { '${K_SKIP}'<T>() {} }, () => {});` },
      { file: 'test/a.test.ts', code: `test('b', { ['${K_SKIP}']<T>() {} }, () => {});` },
      { file: 'test/a.test.ts', code: `test('b', { ${K_SKIP}<const T>() {} }, () => {});` },
      { file: 'test/a.test.mjs', code: `test[0, '${K_SKIP}']('b', () => {});` },
      { file: 'test/a.test.mjs', code: `test[(0, '${K_SKIP}')]('b', () => {});` },
      { file: 'test/a.test.mjs', code: `test[true && '${K_SKIP}']('b', () => {});` },
      { file: 'test/a.test.mjs', code: `test[false || '${K_SKIP}']('b', () => {});` },
      { file: 'test/a.test.mjs', code: `test[null ?? '${K_SKIP}']('b', () => {});` },
      { file: 'test/a.test.mjs', code: `test[true ? '${K_SKIP}' : 'x']('b', () => {});` },
      { file: 'test/a.test.mjs', code: `test('b', { [(0, '${K_SKIP}')]: true }, () => {});` },
      { file: 'test/a.test.mjs', code: `test('b', { [(0, '${K_SKIP}')]() {} }, () => {});` },
      { file: 'test/a.test.mjs', code: `test('b', { get [(0, '${K_SKIP}')]() { return true; } }, () => {});` },
      { file: 'test/a.test.mjs', code: `test('b', { [true && '${K_SKIP}']: true }, () => {});` },
      { file: 'test/a.test.mjs', code: `test('b', { [true ? '${K_SKIP}' : 'x']: true }, () => {});` },
      { file: 'test/a.test.mjs', code: `(() => { const undefined = true; test('b', { ${K_SKIP}: undefined }, () => {}); })();` },
      { file: 'test/a.test.mjs', code: `((undefined = true) => test('b', { ${K_SKIP}: undefined }, () => {}))();` },
      { file: 'test/a.test.mjs', code: `((undefined) => test('b', { ${K_SKIP}: undefined }, () => {}))(true);` },
      { file: 'test/a.test.mjs', code: `const { a: undefined } = o; test('b', { ${K_SKIP}: undefined }, () => {});` },
      { file: 'test/a.test.mjs', code: `const [undefined] = [true]; test('b', { ${K_SKIP}: undefined }, () => {});` },
      { file: 'test/a.test.mjs', code: `for (undefined of [true]) test('b', { ${K_SKIP}: undefined }, () => {});` },
      { file: 'test/a.test.mjs', code: `const ${U_UNDEF} = true; test('b', { ${K_SKIP}: undefined }, () => {});` },
    ];
    for (const { file, code } of mustCatch) {
      const lines = code.split('\n').map((content, idx) => ({ file, lineNo: idx + 1, content }));
      const found = findSuppressions(lines, { readFile: () => code });
      assert.ok(found.length > 0, `expected catch in ${file}:\n${code}`);
    }

    // Single-added-line split-diff catches (IV4-2, IV4-5, IV4-6, BLOCKER-I4-3c/4/7a/7b)
    const splitLineCatches = [
      { file: 'test/a.test.mjs', addedLine: 3, code: `test.${K_SKIP}\n  .call\n  .call(test.${K_SKIP}, test, 'b', () => {});` },
      { file: 'test/a.test.mjs', addedLine: 2, code: `(test.${K_SKIP}.call)\n(test, 'b', () => {});` },
      { file: 'test/a.test.mjs', addedLine: 2, code: `test.${K_SKIP}\n  \`b\`;` },
      { file: 'test/a.test.ts', addedLine: 2, code: `(test.${K_SKIP} as any)\n('b', () => {});` },
      { file: 'test/a.test.ts', addedLine: 2, code: `test.${K_SKIP}!\n('b', () => {});` },
      { file: 'test/a.test.ts', addedLine: 2, code: `test.${K_SKIP}\n<void>('b', () => {});` },
      { file: 'test/a.test.ts', addedLine: 3, code: `test('b', {\n  ${K_SKIP}\n  <T>() {}\n}, () => {});` },
      { file: 'test/a.test.mjs', addedLine: 2, code: `test('b', { [(0, '${K_SKIP}')]\n  : true }, () => {});` },
      { file: 'test/a.test.mjs', addedLine: 2, code: `test('t', {\n  *\n  ${K_SKIP}(_) {}\n}, () => {});` },
      { file: 'test/a.test.mjs', addedLine: 2, code: `test('t', {\n  async *\n  ${K_SKIP}() {}\n}, () => {});` },
      { file: 'test/a.test.mjs', addedLine: 2, code: `test('t', {\n  get\n  ${K_SKIP}() { return true; }\n}, () => {});` },
      { file: 'test/a.test.mjs', addedLine: 2, code: `test('t', {\n  *\n  '${K_SKIP}'() {}\n}, () => {});` },
      { file: 'test/a.test.mjs', addedLine: 2, code: `test('t', {\n  *\n  ['${K_SKIP}']() {}\n}, () => {});` },
      { file: 'test/a.test.mjs', addedLine: 3, code: `test('b', {\n  ${K_SKIP}: (\n    true\n  ),\n}, () => {});` },
      { file: 'test/a.test.mjs', addedLine: 4, code: `test('b', {\n  ${K_SKIP}:\n    !\n    false,\n}, () => {});` },
      { file: 'test/a.test.mjs', addedLine: 4, code: `test('b', {\n  ${K_SKIP}:\n    envSkip\n    || true,\n}, () => {});` },
      { file: 'test/a.test.mjs', addedLine: 4, code: `test('b', {\n  ${K_SKIP}: cond\n    ? false\n    : true,\n}, () => {});` },
    ];
    for (const { file, addedLine, code } of splitLineCatches) {
      const content = code.split('\n')[addedLine - 1];
      const found = findSuppressions([{ file, lineNo: addedLine, content }], { readFile: () => code });
      assert.ok(found.length > 0, `expected split-line catch at L${addedLine} in ${file}:\n${code}`);
    }

    // Must stay 100% clean (0 FPs)
    const mustBeClean = [
      { file: 'test/a.test.mjs', code: `if (x) {} /test\\.${K_SKIP}\\(/g;` },
      { file: 'test/a.test.mjs', code: `function f() {} /${XIT}\\(/g;` },
      { file: 'test/a.test.mjs', code: `class C {} /test\\.${K_SKIP}\\(/g;` },
      { file: 'test/a.test.mjs', code: `try {} catch {} /test\\.${K_SKIP}\\(/g;` },
      { file: 'test/a.test.mjs', code: `export default function() {} /test\\.${K_SKIP}\\(/g;` },
      { file: 'test/a.test.mjs', code: `const f = () => {}\n/test\\.${K_SKIP}\\(/g;` },
      { file: 'test/a.test.mjs', code: `// test.${K_SKIP}('x', fn)\r\nconst ok = 1;` },
      { file: 'test/a.test.mjs', code: `[a, { ${K_SKIP} }] = items;` },
      { file: 'test/a.test.mjs', code: `for ([{ ${K_SKIP} }] of arr) {}` },
      { file: 'test/a.test.ts', code: `namespace Foo.Bar { export const x = 1; }` },
      { file: 'test/a.test.ts', code: `interface A extends B, C { run({ ${K_SKIP} }: Opts): void; }` },
      { file: 'test/a.test.ts', code: `const fn = cond ? ({ ${K_SKIP} }): any => 1 : 2;` },
      { file: 'test/a.test.ts', code: `export interface Runner { run?({ ${K_SKIP} }: { ${K_SKIP}?: boolean }): void; }` },
      { file: 'test/a.test.ts', code: `export interface Runner { run?<T>({ ${K_SKIP} }: { ${K_SKIP}?: boolean }): void; }` },
      { file: 'test/a.test.ts', code: `export interface Runner { ${FIT}(x: number): number; ${FIT}<T>(x: T): T; }` },
      { file: 'test/a.test.ts', code: `export type Runner = { ${FIT}(x: number): number; };` },
      { file: 'test/a.test.ts', code: `abstract class Base { abstract ${FIT}(x: number): number; }` },
      { file: 'test/a.test.ts', code: `class Model { ${FIT}<T>(x: T): T { return x; } }` },
      { file: 'test/a.test.ts', code: `class Foo { ${K_SKIP}<T>() {} ['${K_SKIP}']<T>() {} }` },
      { file: 'test/a.test.ts', code: `type Opts = { ${K_SKIP}<T>(): void; };` },
      { file: 'test/a.test.mjs', code: `class C { m() {} *gen() {} static {} *gen2() {} }` },
      { file: 'test/a.test.ts', code: `class C { m(): void {} *gen() {} }` },
      { file: 'src/helper.mjs', code: `test('a', () => { const cfg = [{ ${K_SKIP}: true }]; });` },
      { file: 'src/helper.mjs', code: `makeRunner(opts.${K_SKIP})({ ${K_SKIP}: true });` },
      { file: 'src/helper.mjs', code: `foo([{ ${K_SKIP}: true }]);` },
      { file: 'test/a.test.mjs', code: `for await (const x of opts.${K_SKIP}) (other)();` },
      { file: 'test/a.test.mjs', code: `o.debugger(opts.${K_SKIP})(x);` },
      { file: 'test/a.test.ts', code: `opts.${K_SKIP}\n!(foo);` },
      { file: 'test/a.test.ts', code: `opts.${K_SKIP}\nas(foo);` },
      { file: 'test/a.test.ts', code: `const x = a.${K_SKIP} < b && c > (d);` },
      { file: 'test/a.test.mjs', code: `const arr = ['${K_SKIP}', '${K_ONLY}', '${K_TODO}'];` },
      { file: 'test/a.test.mjs', code: `test[fn('${K_SKIP}')](x);` },
      { file: 'test/a.test.mjs', code: `test['${K_SKIP}' + x](y);` },
      { file: 'test/a.test.mjs', code: `test['${K_SKIP}'.trim()](y);` },
      { file: 'test/a.test.mjs', code: `test[cond === '${K_SKIP}' ? 'a' : 'b'](y);` },
      { file: 'test/a.test.mjs', code: `const x = undefined; function f(a = undefined) {} const { publicKey = undefined } = {}; test('a', { ${K_TODO}: undefined }, () => {});` },
      { file: 'test/a.test.mjs', code: `class Foo {\n  *\n  ${K_SKIP}() {}\n}` },
      { file: 'test/a.test.ts', code: `interface Opts {\n  ${K_SKIP}:\n    boolean;\n}` },
    ];
    for (const { file, code } of mustBeClean) {
      const lines = code.split('\n').map((content, idx) => ({ file, lineNo: idx + 1, content }));
      const found = findSuppressions(lines, { readFile: () => code });
      assert.equal(found.length, 0, `unexpected FP in ${file}:\n${code}\ngot: ${JSON.stringify(found)}`);
    }

    // Real rails-guard.mjs CLI checks for key Iter 5 vectors (BLOCKER-I4-1, IV4-5, BLOCKER-I4-7a, TS non-FPs)
    const root = gitRepo(t, { prefix: 'adlc-rg-iter5-cli-' }).dir;
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'test'), { recursive: true });
    writeFileSync(join(root, 'src', 'frozen.mjs'), 'export const frozen = 1;\n');
    writeFileSync(join(root, 'test', 'split.test.mjs'), `import test from "node:test";\ntest("t", {\n  set\n  ${K_SKIP}(_) {}\n}, () => {});\ntest("v", {\n  ${K_SKIP}: (\n    false\n  ),\n}, () => {});\n`);
    writeFileSync(join(root, 'test', 'types.test.ts'), 'export const t = 1;\n');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });

    const runRg = () => spawnSync(
      process.execPath,
      [RG_BIN, '--base', 'main', '--rails', 'src/frozen.mjs', '--json'],
      { cwd: root, encoding: 'utf8', timeout: 15_000 },
    );

    // Clean TS interface with optional method & fit() signature -> exit 0
    writeFileSync(join(root, 'test', 'types.test.ts'), `export interface Runner { run?({ ${K_SKIP} }: { ${K_SKIP}?: boolean }): void; ${FIT}(x: number): number; }\nclass Foo { ${K_SKIP}<T>() {} }\n`);
    const cleanRes = runRg();
    assert.equal(cleanRes.status, 0, cleanRes.stdout + cleanRes.stderr);
    assert.equal(JSON.parse(cleanRes.stdout).suppressionsClean, true);

    // 1-line IV4-5 set -> * mutation -> exit 2
    writeFileSync(join(root, 'test', 'split.test.mjs'), `import test from "node:test";\ntest("t", {\n  *\n  ${K_SKIP}(_) {}\n}, () => {});\ntest("v", {\n  ${K_SKIP}: (\n    false\n  ),\n}, () => {});\n`);
    const modRes = runRg();
    assert.equal(modRes.status, 2, modRes.stdout);
    assert.equal(JSON.parse(modRes.stdout).suppressionsClean, false);

    // 1-line BLOCKER-I4-7a multi-line value flip -> exit 2
    writeFileSync(join(root, 'test', 'split.test.mjs'), `import test from "node:test";\ntest("t", {\n  set\n  ${K_SKIP}(_) {}\n}, () => {});\ntest("v", {\n  ${K_SKIP}: (\n    true\n  ),\n}, () => {});\n`);
    const flipRes = runRg();
    assert.equal(flipRes.status, 2, flipRes.stdout);
    assert.equal(JSON.parse(flipRes.stdout).suppressionsClean, false);

    // BLOCKER-I4-1 U+2028 + expression `}` before `/` -> exit 2
    for (const payload of [
      `// comment\u2028test.${K_SKIP}('b', () => {});\n`,
      `({} / test.${K_SKIP}('b', () => {}) / 1);\n`,
      `test.${K_SKIP}[0, 'call'](test, 'b', () => {});\n`,
      `test.${K_SKIP}.call.call(test.${K_SKIP}, test, 'b', () => {});\n`,
    ]) {
      writeFileSync(join(root, 'test', 'split.test.mjs'), payload);
      const res = runRg();
      assert.equal(res.status, 2, `expected exit 2 for ${JSON.stringify(payload)}, got: ${res.stdout}`);
      assert.equal(JSON.parse(res.stdout).suppressionsClean, false);
    }
  });

  it('C2-I4-B1: scales strictly O(N) on 60KB-200KB Pattern C/B/TS/reconcile adversarial inputs while preserving single-added-paren detection', (t) => {
    const XIT = 'x' + 'it';

    // Single-added-`)`-line Pattern C integrity check (must NOT break when caching!)
    const singleParenSrc = `((test.${K_SKIP}\n)\n)\n('b', () => {});\n`;
    const singleHit = findSuppressions(
      [{ file: 'test/a.test.mjs', lineNo: 3, content: ')' }],
      { readFile: () => singleParenSrc },
    );
    assert.equal(singleHit.length, 1);
    assert.equal(singleHit[0].marker, `.${K_SKIP}(`);

    const bench = (label, file, src, expectFound) => {
      const lines = src.split('\n').map((content, idx) => ({ file, lineNo: idx + 1, content }));
      const t0 = performance.now();
      const found = findSuppressions(lines, { readFile: () => src });
      const ms = performance.now() - t0;
      if (expectFound === 0) assert.equal(found.length, 0, `${label}: expected 0 hits`);
      else assert.ok(found.length > 0, `${label}: expected hits`);
      assert.ok(ms < 2_000, `${label} exceeded 2000ms budget: ${ms.toFixed(1)}ms`);
    };

    bench('atk1-60KB', 'test/a.test.mjs', '('.repeat(20_000) + '\nfoo\n' + ')\n'.repeat(20_000), 0);
    bench('atk1-150KB', 'test/a.test.mjs', '('.repeat(50_000) + '\nfoo\n' + ')\n'.repeat(50_000), 0);
    bench('atk2-78KB', 'test/a.test.mjs', '('.repeat(6_000) + '\n' + 'a'.repeat(60_000) + '\n' + ')\n'.repeat(6_000), 0);
    bench('atk3-30KB', 'test/a.test.mjs', 'x[' + '('.repeat(6_000) + '\nfoo\n' + ')\n'.repeat(6_000) + ']', 0);
    bench('atk4-32KB', 'test/a.test.mjs', '('.repeat(4_000) + '\n\\u0061' + 'a'.repeat(20_000) + '\n' + ')\n'.repeat(4_000), 0);
    bench('atk5-30KB', 'test/a.test.mjs', '('.repeat(10_000) + `\n${XIT}\n` + ')\n'.repeat(10_000) + "('a', () => {});\n", 1);
    bench('patC-bracket-call', 'test/a.test.mjs', '('.repeat(10_000) + `\ntest['${K_SKIP}']\n` + ')\n'.repeat(10_000) + ".call(test, 'a', () => {});\n", 1);
    bench('reconcile-u2028-200KB', 'test/a.test.mjs', '// c\u2028const x = 1;\n'.repeat(12_000), 0);
    bench('reconcile-brace-div-200KB', 'test/a.test.mjs', '({} / a / 1);\n'.repeat(14_000), 0);
    bench('patB-20K-lines', 'test/a.test.mjs', `const o = {\n  ${K_SKIP}: (\n` + '    a +\n'.repeat(20_000) + '    false\n  ),\n};\n', 1);
    bench('ts-unmatched-angle-50K', 'test/a.test.ts', `test.${K_SKIP} ` + '< '.repeat(50_000) + '1;\n', 0);
    bench('nested-ternary-parens', 'test/a.test.mjs', '(c ? '.repeat(3_000) + `test.${K_SKIP}` + ` : test.${K_SKIP})`.repeat(3_000) + ";\n", 0);
    bench('nested-bracket-parens', 'test/a.test.mjs', 'test[' + '('.repeat(5_000) + `'${K_SKIP}'` + ')'.repeat(5_000) + "]('b', () => {});\n", 1);

    // Real rails-guard.mjs CLI on atk1 (60KB)
    const root = gitRepo(t, { prefix: 'adlc-rg-atk1-cli-' }).dir;
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'test'), { recursive: true });
    writeFileSync(join(root, 'src', 'frozen.mjs'), 'export const f = 1;\n');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });
    writeFileSync(join(root, 'test', 'atk1.test.mjs'), '('.repeat(20_000) + '\nfoo\n' + ')\n'.repeat(20_000));

    const t0 = performance.now();
    const res = spawnSync(
      process.execPath,
      [RG_BIN, '--base', 'main', '--rails', 'src/frozen.mjs', '--json'],
      { cwd: root, encoding: 'utf8', timeout: 15_000 },
    );
    const cliMs = performance.now() - t0;
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.equal(JSON.parse(res.stdout).suppressionsClean, true);
    assert.ok(cliMs < 10_000, `CLI atk1 exceeded 10s budget: ${cliMs.toFixed(1)}ms`);
  });

  it('closes post-lex contextual/TS regex cloaking, shadowed-undefined mutations, computed-bracket exprs, split-line commas/optional chains, and TS conditional return types', (t) => {
    const mustCatch = [
      // Contextual keyword & TS postfix `!` / ternary arrow / class-extends-fn division reconciliation
      { file: 'test/a.test.mjs', code: `for (let of = 1; of / test.${K_SKIP}('b', () => {}) / 1; ) break;` },
      { file: 'test/a.test.mjs', code: `for (let of = 1; of / test('b', { ${K_SKIP}: true }, () => {}) / 1; ) break;` },
      { file: 'test/a.test.cjs', code: `var yield = 1; yield / test.${K_SKIP}('b', () => {}) / 1;` },
      { file: 'test/a.test.cjs', code: `const await = 1; await / test.${K_SKIP}('b', () => {}) / 1;` },
      { file: 'test/a.test.mjs', code: `for (let of = 1; of++ / test.${K_SKIP}('b', () => {}) / 1; ) break;` },
      { file: 'test/a.test.ts', code: `({}! / test.${K_SKIP}('b', () => {}) / 1);` },
      { file: 'test/a.test.ts', code: `(function(){}! / test.${K_SKIP}('b', () => {}) / 1);` },
      { file: 'test/a.test.ts', code: `(class {}! / test.${K_SKIP}('b', () => {}) / 1);` },
      { file: 'test/a.test.ts', code: `({}!! / test.${K_SKIP}('b', () => {}) / 1);` },
      { file: 'test/a.test.ts', code: `const x = false ? (): any => 1 : {} / test.${K_SKIP}('b', () => {}) / 1;` },
      { file: 'test/a.test.ts', code: `const x = false ? (): any => 1 : function(){} / test.${K_SKIP}('b', () => {}) / 1;` },
      { file: 'test/a.test.ts', code: `const x = false ? (): any => 1 : class {} / test.${K_SKIP}('b', () => {}) / 1;` },
      { file: 'test/a.test.ts', code: `const x = false ? (): string extends number ? string : any => 1 : {} / test.${K_SKIP}('b', () => {}) / 1;` },
      { file: 'test/a.test.ts', code: `switch (0) { case false ? (): any => 1 : {} / test.${K_SKIP}('b', () => {}) / 1: break; }` },
      { file: 'test/a.test.mjs', code: `const x = class extends function(){}\n{} / test.${K_SKIP}('b', () => {}) / 1;` },
      { file: 'test/a.test.ts', code: `const x = class extends Base<{ a: number }> implements Foo\n{} / test.${K_SKIP}('b', () => {}) / 1;` },

      // Shadowed `undefined` compound assignments, ++/--, parenthesized targets, multi-declarators
      { file: 'test/a.test.mjs', code: `(() => { let a, undefined; undefined ??= true; test('b', { ${K_SKIP}: undefined }, () => {}); })();` },
      { file: 'test/a.test.mjs', code: `(() => { let a, undefined; undefined ||= true; test('b', { ${K_SKIP}: undefined }, () => {}); })();` },
      { file: 'test/a.test.mjs', code: `(() => { let a, undefined; ++undefined; test('b', { ${K_SKIP}: undefined }, () => {}); })();` },
      { file: 'test/a.test.mjs', code: `(() => { let a, undefined; undefined++; test('b', { ${K_SKIP}: undefined }, () => {}); })();` },
      { file: 'test/a.test.mjs', code: `(() => { var a = 1, undefined; undefined += 1; test('b', { ${K_SKIP}: undefined }, () => {}); })();` },
      { file: 'test/a.test.mjs', code: `(() => { let a, undefined; (undefined) = true; test('b', { ${K_SKIP}: undefined }, () => {}); })();` },
      { file: 'test/a.test.mjs', code: `undefined ??= true; test('b', { ${K_SKIP}: undefined }, () => {});` },
      { file: 'test/a.test.mjs', code: `((undefined)) ||= true; test('b', { ${K_SKIP}: undefined }, () => {});` },
      { file: 'test/a.test.mjs', code: `--undefined; test('b', { ${K_SKIP}: undefined }, () => {});` },
      { file: 'test/a.test.mjs', code: `undefined--; test('b', { ${K_SKIP}: undefined }, () => {});` },
      { file: 'test/a.test.mjs', code: `let\n  a = fn(1, 2),\n  undefined;\ntest('b', { ${K_SKIP}: undefined }, () => {});` },

      // Computed bracket expressions with assignment, await, TS `!`, `as`, `satisfies`
      { file: 'test/a.test.mjs', code: `let k; test[k = '${K_SKIP}']('b', () => {});` },
      { file: 'test/a.test.mjs', code: `let k; test('b', { [k = '${K_SKIP}']: true }, () => {});` },
      { file: 'test/a.test.mjs', code: `let k; test[k ||= '${K_SKIP}']('b', () => {});` },
      { file: 'test/a.test.mjs', code: `let k; test[k ??= '${K_SKIP}']('b', () => {});` },
      { file: 'test/a.test.mjs', code: `test[await '${K_SKIP}']('b', () => {});` },
      { file: 'test/a.test.mjs', code: `test('b', { [await '${K_SKIP}']: true }, () => {});` },
      { file: 'test/a.test.ts', code: `test['${K_SKIP}' as any]('b', () => {});` },
      { file: 'test/a.test.ts', code: `test('b', { ['${K_SKIP}' as any]: true }, () => {});` },
      { file: 'test/a.test.ts', code: `test['${K_SKIP}'!]('b', () => {});` },
      { file: 'test/a.test.ts', code: `test['${K_SKIP}' satisfies string]('b', () => {});` },
      { file: 'test/a.test.ts', code: `test[('${K_SKIP}') as any]('b', () => {});` },
      { file: 'test/a.test.ts', code: `test[true ? '${K_SKIP}' as any : 'x']('b', () => {});` },
      { file: 'test/a.test.mjs', code: `let k; test.${K_SKIP}[k = 'call'](test, 'b', () => {});` },
      { file: 'test/a.test.mjs', code: `test.${K_SKIP}[await 'call'](test, 'b', () => {});` },
      { file: 'test/a.test.ts', code: `test.${K_SKIP}['call' as any](test, 'b', () => {});` },
      { file: 'test/a.test.ts', code: `test.${K_SKIP}['call'!]()(test, 'b', () => {});` },
      { file: 'test/a.test.ts', code: `test.${K_SKIP}['call' satisfies string](test, 'b', () => {});` },

      // Contextual `of`/`yield` computed subscript assignment + TS conditional return type
      { file: 'test/a.test.mjs', code: `const of = {}; of[{ ${K_SKIP}: true, toString() { return 'k'; } }] = 1;` },
      { file: 'test/a.test.cjs', code: `var yield = {}; yield[{ ${K_SKIP}: true, toString() { return 'k'; } }] = 1;` },
      { file: 'test/a.test.ts', code: `const ${K_SKIP} = true; const g = true ? (): string extends number ? string : any => ({ ${K_SKIP} }) : x => x;` },
    ];
    for (const { file, code } of mustCatch) {
      const isTs = /\.m?tsx?$|\.cts$/.test(file);
      const rec = reconcileLexedJs(code, scanJsLexemes(code), isTs);
      assert.equal(rec.codeMask.length, code.length, `codeMask length drift in ${file}`);
      const lines = code.split('\n').map((content, idx) => ({ file, lineNo: idx + 1, content }));
      const found = findSuppressions(lines, { readFile: () => code });
      assert.ok(found.length > 0, `expected catch in ${file}:\n${code}`);
    }

    // 1-line split-diff catches (Pattern B comma inside parens, Pattern C trailing `?.`/`.` & TS bracket `as`)
    const splitCatches = [
      { file: 'test/a.test.mjs', addedLine: 4, code: `test('b', {\n  ${K_SKIP}: (\n    false\n    , true\n  ),\n}, () => {});` },
      { file: 'test/a.test.mjs', addedLine: 2, code: `const n = test.${K_SKIP}?.\n  ('b', () => {});` },
      { file: 'test/a.test.ts', addedLine: 2, code: `const n = test.${K_SKIP}?.\n  <void>('b', () => {});` },
      { file: 'test/a.test.mjs', addedLine: 2, code: `const n = test.${K_SKIP}.\n  call(test, 'b', () => {});` },
      { file: 'test/a.test.mjs', addedLine: 2, code: `const n = test.${K_SKIP}?.\n  apply(test, ['b', () => {}]);` },
      { file: 'test/a.test.ts', addedLine: 2, code: `const n = test['${K_SKIP}' as any]\n  ('b', () => {});` },
    ];
    for (const { file, addedLine, code } of splitCatches) {
      const content = code.split('\n')[addedLine - 1];
      const found = findSuppressions([{ file, lineNo: addedLine, content }], { readFile: () => code });
      assert.ok(found.length > 0, `expected split-line catch at L${addedLine} in ${file}:\n${code}`);
    }

    // Strict non-FP checks
    const mustBeClean = [
      { file: 'test/a.test.ts', code: `if (x) {} !/test\\.${K_SKIP}\\(/g;` },
      { file: 'test/a.test.ts', code: `if (x) {}\n!/test\\.${K_SKIP}\\(/g;` },
      { file: 'test/a.test.ts', code: `switch (x) { case 1: {} /test\\.${K_SKIP}\\(/g; default: {} /test\\.${K_SKIP}\\(/g; }` },
      { file: 'test/a.test.ts', code: `if (x) lbl: {} /test\\.${K_SKIP}\\(/g;` },
      { file: 'test/a.test.mjs', code: `const { a = undefined } = {}; function f(x = undefined) {} const b = 1, c = undefined; test('a', { ${K_SKIP}: undefined }, () => {});` },
      { file: 'test/a.test.mjs', code: `const x = undefined\n++y; const a = 1\nb, undefined; for (let i = 0; i < 1; i++, undefined) {} test('a', { ${K_SKIP}: undefined }, () => {});` },
      { file: 'test/a.test.mjs', code: `test[cond === '${K_SKIP}' ? 'a' : 'b'](y); test[cond != '${K_SKIP}' ? 'a' : 'b'](y); test[cond <= '${K_SKIP}' ? 'a' : 'b'](y);` },
      { file: 'test/a.test.ts', code: `const fn = cond1 ? (a) : cond2 ? ({ ${K_SKIP} }): any => 1 : 2;` },
      { file: 'test/a.test.mjs', code: `for (const [a, { ${K_SKIP} }] of items) {} [a, { ${K_SKIP} }] = items;` },
    ];
    for (const { file, code } of mustBeClean) {
      const lines = code.split('\n').map((content, idx) => ({ file, lineNo: idx + 1, content }));
      const found = findSuppressions(lines, { readFile: () => code });
      assert.equal(found.length, 0, `unexpected FP in ${file}:\n${code}\ngot: ${JSON.stringify(found)}`);
    }
    const cleanSiblingComma = `test('b', {\n  ${K_SKIP}: false\n  , timeout: 1000\n}, () => {});`;
    assert.equal(
      findSuppressions([{ file: 'test/a.test.mjs', lineNo: 3, content: '  , timeout: 1000' }], { readFile: () => cleanSiblingComma }).length,
      0,
    );

    // Real rails-guard.mjs CLI checks for key vectors
    const root = gitRepo(t, { prefix: 'adlc-rg-iter6-cli-' }).dir;
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'test'), { recursive: true });
    writeFileSync(join(root, 'src', 'frozen.mjs'), 'export const f = 1;\n');
    writeFileSync(join(root, 'test', 'p.test.mjs'), 'export const p = 1;\n');
    writeFileSync(join(root, 'test', 'p.test.ts'), 'export const p = 1;\n');
    writeFileSync(join(root, 'test', 'split.test.mjs'), `import test from "node:test";\ntest("b", {\n  ${K_SKIP}: (\n    false\n  ),\n}, () => {});\nconst n = test.${K_SKIP}?.\n  name;\n`);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });

    const runRg = () => spawnSync(
      process.execPath,
      [RG_BIN, '--base', 'main', '--rails', 'src/frozen.mjs', '--json'],
      { cwd: root, encoding: 'utf8', timeout: 15_000 },
    );

    const cliPayloads = [
      ['test/p.test.mjs', `for (let of = 1; of / test.${K_SKIP}('b', () => {}) / 1; ) break;\n`],
      ['test/p.test.ts', `({}! / test.${K_SKIP}('b', () => {}) / 1);\n`],
      ['test/p.test.ts', `const x = false ? (): any => 1 : {} / test.${K_SKIP}('b', () => {}) / 1;\n`],
      ['test/p.test.mjs', `const x = class extends function(){}\n{} / test.${K_SKIP}('b', () => {}) / 1;\n`],
      ['test/p.test.mjs', `(() => { let a, undefined; undefined ??= true; test('b', { ${K_SKIP}: undefined }, () => {}); })();\n`],
      ['test/p.test.mjs', `let k; test[k = '${K_SKIP}']('b', () => {});\n`],
      ['test/p.test.mjs', `test[await '${K_SKIP}']('b', () => {});\n`],
      ['test/p.test.ts', `test['${K_SKIP}' as any]('b', () => {});\n`],
      ['test/p.test.mjs', `const of = {}; of[{ ${K_SKIP}: true, toString() { return 'k'; } }] = 1;\n`],
      ['test/p.test.ts', `const ${K_SKIP} = true; const g = true ? (): string extends number ? string : any => ({ ${K_SKIP} }) : x => x;\n`],
      ['test/split.test.mjs', `import test from "node:test";\ntest("b", {\n  ${K_SKIP}: (\n    false\n    , true\n  ),\n}, () => {});\nconst n = test.${K_SKIP}?.\n  name;\n`],
      ['test/split.test.mjs', `import test from "node:test";\ntest("b", {\n  ${K_SKIP}: (\n    false\n  ),\n}, () => {});\nconst n = test.${K_SKIP}?.\n  ("b", () => {});\n`],
    ];
    for (const [rel, payload] of cliPayloads) {
      writeFileSync(join(root, rel), payload);
      const res = runRg();
      assert.equal(res.status, 2, `expected exit 2 for ${rel}: ${payload}\ngot: ${res.stdout}`);
      assert.equal(JSON.parse(res.stdout).suppressionsClean, false);
      execFileSync('git', ['checkout', '--', rel], { cwd: root });
    }
  });

  it('C2-I6-B1 & NB-C2-I6-1/2: memoizes failing grouping parens, TS template/postfix chains, and long declarator lists in O(N) on 160KB-200KB inputs (unit + CLI)', (t) => {
    const bench = (label, file, src, expectFound, budgetMs = 2_000) => {
      const lines = src.split('\n').map((content, idx) => ({ file, lineNo: idx + 1, content }));
      const t0 = performance.now();
      const found = findSuppressions(lines, { readFile: () => src });
      const ms = performance.now() - t0;
      if (expectFound === 0) assert.equal(found.length, 0, `${label}: expected 0 hits`);
      else assert.equal(found.length, expectFound, `${label}: expected ${expectFound} hits, got ${found.length}`);
      assert.ok(ms < budgetMs, `${label} (${src.length}B) exceeded ${budgetMs}ms budget: ${ms.toFixed(1)}ms`);
    };

    // 1. C2-I6-B1 reproducer A: 200KB half-skip-half-tmpl (clean + real suppression + multi-line)
    const skips200 = Array(10_240).fill(`'${K_SKIP}'`).join(' || ');
    const tmpl200 = '${a}'.repeat(25_600);
    const halfSkipClean = `const x = (${skips200}) as \`${tmpl200}\` + 1;\n`;
    const halfSkipHit = `test[(${skips200}) as \`${tmpl200}\`]('b', () => {});\n`;
    assert.ok(halfSkipClean.length >= 200_000);
    bench('C2-I6-B1 half-skip-half-tmpl 200KB clean', 'test/a.test.ts', halfSkipClean, 0);
    bench('C2-I6-B1 half-skip-half-tmpl 200KB suppression', 'test/a.test.ts', halfSkipHit, 1);
    const multiSkips = Array(10_000).fill(`  '${K_SKIP}'`).join(' ||\n');
    bench('C2-I6-B1 multiline half-skip-tmpl 200KB clean', 'test/a.test.ts', `const x = (\n${multiSkips}\n) as \`${'${a}'.repeat(20_000)}\` + 1;\n`, 0);

    // 2. C2-I6-B1 reproducer B: 162KB 15-union-chain (clean + real suppression)
    const skips162 = Array(16_000).fill(`'${K_SKIP}'`).join(' || ');
    const union60 = Array(60).fill('A').join('|');
    const chain15 = Array(15).fill(`as ${union60}`).join(' ');
    const unionClean = `const x = (${skips162}) ${chain15} + 1;\n`;
    assert.ok(unionClean.length >= 160_000);
    bench('C2-I6-B1 15-union-chain 162KB clean', 'test/a.test.ts', unionClean, 0);
    bench('C2-I6-B1 15-union-chain 162KB suppression', 'test/a.test.ts', `test[(${skips162}) ${chain15}]('b', () => {});\n`, 1);

    // 3. Sweep bonus: 122KB multi-line \u{000...61} computed bracket receiver
    const longUniRecv = `\\u{${'0'.repeat(100_000)}61}[\n${Array(2_000).fill(`'${K_SKIP}'`).join('\n || ')}\n]('b', () => {});\n`;
    bench('unicode-escape-recv-multiline 122KB', 'test/a.test.mjs', longUniRecv, 2_000);

    // 4. NB-C2-I6-1: >64 declarators (70 & 25,000) shadowed `undefined` + 150KB non-decl clean
    const decls70 = Array.from({ length: 70 }, (_, i) => `a${i}`).join(', ');
    bench('NB-C2-I6-1 70-declarator shadow', 'test/a.test.mjs', `(() => { let ${decls70}, undefined; test('b', { ${K_SKIP}: undefined }, () => {}); })();\n`, 1);
    const decls25k = Array.from({ length: 25_000 }, (_, i) => `a${i}`).join(', ');
    bench('NB-C2-I6-1 25k-declarator 200KB shadow', 'test/a.test.mjs', `(() => { let ${decls25k}, undefined; test('b', { ${K_SKIP}: undefined }, () => {}); })();\n`, 1);
    const nonDecl12k = `const x = 1;\n${Array.from({ length: 12_000 }, (_, i) => `b${i}, undefined`).join(', ')};\ntest('b', { ${K_SKIP}: undefined }, () => {});\n`;
    bench('NB-C2-I6-1 12k-non-decl 160KB clean', 'test/a.test.mjs', nonDecl12k, 0);
    bench('NB-C2-I6-1 for-let 70-decl shadow', 'test/a.test.mjs', `for (let ${decls70}, undefined; false; ) {}\ntest('b', { ${K_SKIP}: undefined }, () => {});\n`, 1);
    bench('NB-C2-I6-1 for-expr 70-comma clean', 'test/a.test.mjs', `for (${decls70}, undefined; false; ) {}\ntest('b', { ${K_SKIP}: undefined }, () => {});\n`, 0);

    // 5. NB-C2-I6-2: >16 TS postfix assertions (17 & 200KB `as any` / `!`)
    bench('NB-C2-I6-2 17x as-any', 'test/a.test.ts', `test['${K_SKIP}'${' as any'.repeat(17)}]('b', () => {});\n`, 1);
    bench('NB-C2-I6-2 28k as-any 200KB', 'test/a.test.ts', `test['${K_SKIP}'${' as any'.repeat(28_000)}]('b', () => {});\n`, 1);
    bench('NB-C2-I6-2 200k bang 200KB', 'test/a.test.ts', `test.${K_SKIP}['call'${'!'.repeat(200_000)}](test, 'b', () => {});\n`, 1);
    bench('NB-C2-I6-2 28k indirect as-any 200KB', 'test/a.test.ts', `test.${K_SKIP}['call'${' as any'.repeat(28_000)}](test, 'b', () => {});\n`, 1);

    // 6. Real rails-guard.mjs CLI on 200KB half-skip-half-tmpl (clean exit 0 + suppression exit 2)
    const root = gitRepo(t, { prefix: 'adlc-rg-c2i6b1-cli-' }).dir;
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'test'), { recursive: true });
    writeFileSync(join(root, 'src', 'frozen.mjs'), 'export const f = 1;\n');
    writeFileSync(join(root, 'test', 'ts-perf.test.ts'), 'export const base = 1;\n');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'base'], { cwd: root });

    writeFileSync(join(root, 'test', 'ts-perf.test.ts'), halfSkipClean);
    let t0 = performance.now();
    const cleanCli = spawnSync(
      process.execPath,
      [RG_BIN, '--base', 'main', '--rails', 'src/frozen.mjs', '--json'],
      { cwd: root, encoding: 'utf8', timeout: 15_000 },
    );
    let cliMs = performance.now() - t0;
    assert.equal(cleanCli.status, 0, cleanCli.stdout + cleanCli.stderr);
    assert.equal(cleanCli.signal, null);
    assert.equal(JSON.parse(cleanCli.stdout).suppressionsClean, true);
    assert.ok(cliMs < 10_000, `CLI 200KB clean exceeded 10s: ${cliMs.toFixed(1)}ms`);

    writeFileSync(join(root, 'test', 'ts-perf.test.ts'), halfSkipHit);
    t0 = performance.now();
    const dirtyCli = spawnSync(
      process.execPath,
      [RG_BIN, '--base', 'main', '--rails', 'src/frozen.mjs', '--json'],
      { cwd: root, encoding: 'utf8', timeout: 15_000 },
    );
    cliMs = performance.now() - t0;
    assert.equal(dirtyCli.status, 2, dirtyCli.stdout + dirtyCli.stderr);
    assert.equal(dirtyCli.signal, null);
    assert.equal(JSON.parse(dirtyCli.stdout).suppressionsClean, false);
    assert.ok(cliMs < 10_000, `CLI 200KB suppression exceeded 10s: ${cliMs.toFixed(1)}ms`);
  });
});
