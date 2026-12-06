import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { gitRepo } from '@adlc/core/test-kit';
import {
  findSuppressions,
  isMarkerAllowed,
  JS_CODE_SUPPRESSION_MARKERS,
} from '../lib/suppressions.mjs';
import { decodeSuppressionLiteral } from '../lib/js-string-decode.mjs';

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
});
