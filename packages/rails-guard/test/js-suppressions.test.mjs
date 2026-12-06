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
      assert.ok(elapsed < 2000, `nested shorthand (${src.length}B) took ${elapsed.toFixed(1)}ms (expected < 2000ms)`);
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

    // 3. Real rails-guard CLI on 100KB nested shorthand & 100KB benign multi-line template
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
      { cwd: root, encoding: 'utf8', timeout: 10_000 },
    );
    let elapsed = performance.now() - t0;
    assert.equal(cleanCli.status, 0, cleanCli.stdout + cleanCli.stderr);
    assert.equal(JSON.parse(cleanCli.stdout).suppressionsClean, true);
    assert.ok(elapsed < 3000, `CLI benign 100KB template took ${elapsed.toFixed(1)}ms`);

    const leafNestedParts = [];
    for (let i = 0; i < 12_000; i += 1) leafNestedParts.push('a: {');
    leafNestedParts.push(K_SKIP);
    for (let i = 0; i < 12_000; i += 1) leafNestedParts.push('}');
    writeFileSync(join(root, 'test', 'perf.test.mjs'), `const x = {\n${leafNestedParts.join('\n')}\n};\n`);
    t0 = performance.now();
    const leafCli = spawnSync(
      process.execPath,
      [RG_BIN, '--base', 'main', '--rails', 'src/frozen.mjs', '--json'],
      { cwd: root, encoding: 'utf8', timeout: 10_000 },
    );
    elapsed = performance.now() - t0;
    assert.equal(leafCli.status, 2, leafCli.stdout + leafCli.stderr);
    const leafParsed = JSON.parse(leafCli.stdout);
    assert.equal(leafParsed.suppressionsClean, false);
    assert.equal(leafParsed.violations.length, 1);
    assert.ok(elapsed < 3000, `CLI 100KB leaf nested shorthand took ${elapsed.toFixed(1)}ms`);

    const nestedParts = [];
    for (let i = 0; i < 7700; i += 1) nestedParts.push(`a: { ${K_SKIP},`);
    nestedParts.push(K_SKIP);
    for (let i = 0; i < 7700; i += 1) nestedParts.push('}');
    writeFileSync(join(root, 'test', 'perf.test.mjs'), `const x = {\n${nestedParts.join('\n')}\n};\n`);
    t0 = performance.now();
    const dirtyCli = spawnSync(
      process.execPath,
      [RG_BIN, '--base', 'main', '--rails', 'src/frozen.mjs', '--json'],
      { cwd: root, encoding: 'utf8', timeout: 10_000, maxBuffer: 16 * 1024 * 1024 },
    );
    elapsed = performance.now() - t0;
    assert.equal(dirtyCli.status, 2, dirtyCli.stdout + dirtyCli.stderr);
    assert.equal(JSON.parse(dirtyCli.stdout).suppressionsClean, false);
    assert.ok(elapsed < 3000, `CLI 100KB nested shorthand took ${elapsed.toFixed(1)}ms`);
  });
});
