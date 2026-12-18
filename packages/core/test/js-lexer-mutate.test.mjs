import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanJsLexemes } from '../lib/js-lexer.mjs';
import {
  OPERATORS,
  generateMutants,
  scanJsLexemes as fromMutate,
} from '../lib/mutate.mjs';
import { isTuningIdentifier, maskTuningAssignments } from '../lib/mutate-tuning.mjs';
import { dropObjectArgKey } from '../lib/structural-mutate.mjs';

test('scanJsLexemes is re-exported identically from mutate.mjs and satisfies lossless partition and length invariants', () => {
  assert.equal(fromMutate, scanJsLexemes);

  const sources = [
    '',
    '#!/usr/bin/env node\nconst x = 1; // tail\n',
    'const a = "hello\\r\\n";\r\n/* block\r\nline */\r\nconst b = `tpl ${a === "x"}`;\r\n',
    'export default /[/\\]\'"`]/gi;\nconst n = 10 / 2;\n',
    '/* unterminated block\nconst x = 1;',
    'const s = "unterminated\nconst y = 2;',
    'const t = `unterminated ${1 + 2}\nline',
  ];

  for (const src of sources) {
    const scan = scanJsLexemes(src);
    assert.equal(scan.spans.map((s) => s.text).join(''), src, 'spans must losslessly partition source');
    assert.equal(scan.codeMask.length, src.length, 'codeMask must preserve exact length');
    assert.equal(scan.commentFreeMask.length, src.length, 'commentFreeMask must preserve exact length');
    const rawLines = src.split('\n');
    assert.equal(scan.codeLines.length, rawLines.length);
    assert.equal(scan.commentFreeLines.length, rawLines.length);
    for (let i = 0; i < rawLines.length; i += 1) {
      assert.equal(scan.codeLines[i].length, rawLines[i].length);
      assert.equal(scan.commentFreeLines[i].length, rawLines[i].length);
    }
    assert.deepEqual(
      scan.comments,
      scan.spans.filter((s) => s.kind === 'line-comment' || s.kind === 'block-comment'),
    );
  }
});

test('scanJsLexemes tracks exact 1-based line/column coordinates, hashbangs, and comment-like strings', () => {
  const src = [
    '#!/usr/bin/env node',
    'const url = "https://example.com/#tag";',
    'const glob = \'src/critical/**\'; // trailing',
    '/* multi',
    '   block */ const z = 1;',
  ].join('\n');

  const scan = scanJsLexemes(src);
  assert.equal(scan.unterminated, false);
  assert.equal(scan.comments.length, 3);
  assert.equal(scan.comments[0].kind, 'line-comment');
  assert.equal(scan.comments[0].startLine, 1);
  assert.equal(scan.comments[0].startCol, 1);
  assert.equal(scan.comments[1].text, '// trailing');
  assert.equal(scan.comments[1].startLine, 3);
  assert.equal(scan.comments[2].kind, 'block-comment');
  assert.equal(scan.comments[2].startLine, 4);
  assert.equal(scan.comments[2].endLine, 5);
  assert.ok(scan.commentFreeMask.includes('"https://example.com/#tag"'));
  assert.ok(!scan.codeMask.includes('https://example.com'));
});

test('scanJsLexemes handles nested template interpolations, objects, strings with braces, comments, and regexes', () => {
  const src = [
    'const msg = `static line 1',
    'if (a < b) return true;',
    '${fn({ a: 1, b: "}" }) /* inner comment */}',
    'outer ${`nested ${a < b}`}',
    '`;',
  ].join('\n');

  const scan = scanJsLexemes(src);
  assert.equal(scan.unterminated, false);
  assert.equal(scan.comments.length, 1);
  assert.equal(scan.comments[0].text, '/* inner comment */');
  assert.equal(scan.comments[0].startLine, 3);
  assert.equal(scan.codeLines[1].trim(), '', 'static template line must be blanked in codeMask');
  assert.ok(scan.codeLines[3].includes('a < b'), 'nested template interpolation must stay live code');
});

test('scanJsLexemes accurately disambiguates regex literals from division, postfix operators, TS non-null, and JSX', () => {
  const regexCases = [
    'return /a < b/g;',
    'case /x/: break;',
    'throw /\'/;',
    'typeof /a/;',
    'void /a/;',
    'delete /a/;',
    'x in /a/;',
    'for (const k of /a/) {}',
    'x instanceof /a/;',
    'yield /a/;',
    'await /"/;',
    'new /a/;',
    'if (ok) /foo/.test(s);',
    'if (ok) {} else /foo/.test(s);',
    'while (ok) /foo/.test(s);',
    'with (obj) /foo/.test(s);',
    'export default /===/;',
    'const r1 = /[/]/;',
    'const r2 = /[\'"`]/gi;',
    'const fn = () => /a?b:c/;',
    'return /* note */ /abc/;',
    'const a = 1\n!/foo/.test(s);',
  ];
  for (const src of regexCases) {
    const scan = scanJsLexemes(src);
    assert.ok(
      scan.spans.some((s) => s.kind === 'regex'),
      `expected regex span in: ${src}`,
    );
  }

  const divisionCases = [
    'const q = a / b / c;',
    'const n = 10 / 2;',
    'const f = 60000 / 2;',
    'const p = (a + b) / 2;',
    'const arr = items[0] / 2;',
    'const m = this / 2;',
    'const t = true / 2;',
    'const z = null / 2;',
    'const prop = obj.return / 2;',
    'const opt = obj?.in / 2;',
    'const inc = n++ / 1; // "',
    'const ts = x! / 2;',
    'x /= 2;',
    'const jsx1 = <div>{x}</div>;',
    'const jsx2 = <Comp a={1} />;',
    'const jsx3 = <Button label="x" />;',
  ];
  for (const src of divisionCases) {
    const scan = scanJsLexemes(src);
    assert.equal(
      scan.spans.some((s) => s.kind === 'regex'),
      false,
      `unexpected regex span in: ${src}`,
    );
  }
});

test('generateMutants ignores trailing comments, unstarred block comments, multi-line templates, and regexes while mutating live code', () => {
  const commentOnly = [
    'const x = f(); // a < b && true; [1, 2]; a ? b : c',
    '/*',
    'if (a < b) return true;',
    'const arr = [1, 2];',
    'const val = fn();',
    '*/',
  ].join('\n');

  const m1 = generateMutants(commentOnly);
  // Only line 1's `const x = f();` fallback value-substitute should fire (zero primary comment mutations!)
  assert.equal(m1.length, 1);
  assert.equal(m1[0].line, 1);
  assert.equal(m1[0].operator, 'value-substitute');
  assert.equal(m1[0].mutated, 'const x = undefined; // a < b && true; [1, 2]; a ? b : c');

  const tplSrc = [
    'const tpl = `',
    'if (a < b) return true;',
    'const arr = [1, 2];',
    'const y = x ? 1 : 2;',
    'const z = compute();',
    '${a < b}',
    '`;',
  ].join('\n');
  const m2 = generateMutants(tplSrc);
  assert.deepEqual(
    m2.map((m) => [m.line, m.operator, m.mutated]),
    [[6, 'invert-comparison', '${a >= b}']],
  );

  // Regex literals must never trigger primary comparison/bool/logic/array/ternary/off-by-one operators
  const regexLines = [
    'const r1 = /a < b/;',
    'const r2 = /true/;',
    'const r3 = /\\d{1,3}/;',
    'const r4 = /[a, b]/;',
    'const r5 = /a||b/;',
    'const r6 = /a?b:c/;',
  ];
  for (const line of regexLines) {
    for (const op of OPERATORS) {
      assert.equal(op.apply(line), null, `${op.name} must ignore regex in: ${line}`);
    }
  }
});

test('array-literal-shrink, ternary-swap, null-return, and object-arg-key-drop respect full-file lexical masks', () => {
  const arrOp = OPERATORS.find((o) => o.name === 'array-literal-shrink');
  assert.equal(arrOp.apply('const s = "use [a, b]";'), null);
  assert.equal(arrOp.apply('const x = 1; // [a, b]'), null);
  assert.equal(arrOp.apply('const re = /[a, b]/;'), null);
  assert.equal(arrOp.apply("const arr = ['a, b', 'c'];"), "const arr = ['a, b'];");
  assert.equal(arrOp.apply("const arr = ['a', /* keep */ 'b'];"), "const arr = ['a'];");

  const ternOp = OPERATORS.find((o) => o.name === 'ternary-swap');
  assert.equal(ternOp.apply('const u = "https://a.com?x=1:2";'), null);
  assert.equal(ternOp.apply('const re = /a?b:c/;'), null);
  assert.equal(ternOp.apply('const v = cond ? "a:b" : "c?d";'), 'const v = cond ? "c?d" : "a:b";');
  assert.equal(
    ternOp.apply('const result = Array.isArray(item) ? flatten(item) : item; // keep going'),
    null,
  );

  const nullOp = OPERATORS.find((o) => o.name === 'null-return');
  assert.equal(nullOp.apply('  return; // comment'), null);
  assert.equal(nullOp.apply('  return // comment'), null);
  assert.equal(nullOp.apply('  return val; // note'), '  return null; // note');
  assert.equal(nullOp.apply('  /* x */ return val;'), '  /* x */ return null;');

  const structTpl = [
    'const doc = `',
    'run({ mode: "strict", retries: 2 });',
    '`;',
    'run({ mode: "strict", flag: true });',
  ].join('\n');
  const mStruct = generateMutants(structTpl, { includeStructural: true });
  assert.ok(mStruct.every((m) => m.line === 4), `expected no mutations inside template: ${JSON.stringify(mStruct)}`);
});

test('contextual identifiers divide cleanly without false regexes, unterminated template interpolation flags EOF, ternary-swap rejects ?? and trailing comments, and off-by-one accepts partial ctx', () => {
  for (const divSrc of [
    'const pct = get / total; // a < b',
    'const ratio = get / total + count / limit;',
    'const avg = set / count; // true',
    'const r = from / to; // [1, 2]',
    'const x = as / y; // a < b',
  ]) {
    const scan = scanJsLexemes(divSrc);
    assert.equal(scan.spans.some((s) => s.kind === 'regex'), false, `unexpected regex in: ${divSrc}`);
    const mutants = generateMutants(divSrc);
    assert.ok(
      mutants.every((m) => !m.mutated.includes('// a >= b') && !m.mutated.includes('// false')),
      `must not mutate comment in: ${divSrc}`,
    );
  }

  assert.equal(scanJsLexemes('const t = `unterminated ${a < b').unterminated, true);

  const ternOp = OPERATORS.find((o) => o.name === 'ternary-swap');
  assert.equal(ternOp.apply('const x = cond ? a : b // comment'), null);
  assert.equal(ternOp.apply('const x = cond ? a : b /* comment */'), null);
  assert.equal(ternOp.apply('case a ?? b: break;'), null);
  assert.equal(ternOp.apply('const x = a?.b ? c : d;'), 'const x = a?.b ? d : c;');

  const offOp = OPERATORS.find((o) => o.name === 'off-by-one');
  const fullScan = scanJsLexemes('const limit = 3;');
  assert.equal(offOp.apply('const limit = 3;', { codeMask: fullScan.codeMask }), 'const limit = 4;');
  assert.equal(offOp.apply('const limit = 3;', { commentFreeMask: fullScan.commentFreeMask }), 'const limit = 4;');
  assert.equal(offOp.apply('const limit = 3;', {}), 'const limit = 4;');
});

test('negate-guard-subclause preserves inline comments, private #ident and for await lex cleanly, astral identifiers preserve UTF-16 mask indices, and dropObjectArgKey skips comment-only trailing segments', () => {
  const negOp = OPERATORS.find((o) => o.name === 'negate-guard-subclause');
  assert.equal(negOp.apply('if (/* not! */ !ok) doThing();'), 'if (/* not! */ ok) doThing();');
  assert.equal(negOp.apply('if (ok /* comment */) doThing();'), 'if (!ok /* comment */) doThing();');
  assert.equal(negOp.apply('if (/* comment */ ok) doThing();'), 'if (/* comment */ !ok) doThing();');
  assert.ok(generateMutants('if (ok /* comment */) doThing();').some((m) => m.mutated === 'if (!ok /* comment */) doThing();'));

  for (const field of ['#return', '#default', '#in', '#delete', '#new', '#of']) {
    const src = `this.${field} / total; // a < b`;
    const scan = scanJsLexemes(src);
    assert.equal(scan.spans.some((s) => s.kind === 'regex'), false, `unexpected regex for ${field}`);
    assert.equal(generateMutants(src).length, 0, `must not mutate trailing comment for ${field}`);
  }

  const forAwaitSrc = 'for await (const x of items) /a < b/.test(x);';
  assert.equal(scanJsLexemes(forAwaitSrc).spans.some((s) => s.kind === 'regex'), true);
  assert.equal(generateMutants(forAwaitSrc).length, 0);

  const astralLine = 'const 𠮷𠮷𠮷𠮷𠮷 = fn(); const timeoutMs = 5000; const retries = 3;';
  const maskedAstral = maskTuningAssignments(astralLine);
  assert.equal(maskedAstral.length, astralLine.length);
  const offOp = OPERATORS.find((o) => o.name === 'off-by-one');
  assert.equal(
    offOp.apply(astralLine),
    'const 𠮷𠮷𠮷𠮷𠮷 = fn(); const timeoutMs = 5000; const retries = 4;',
  );

  assert.equal(dropObjectArgKey('fn({ a: 1, /* trailing */ });'), null);
  assert.equal(dropObjectArgKey('fn({ a: 1, b: 2, /* trailing */ });'), 'fn({ a: 1 });');
});

test('value-substitute skips commented undefined/null, dropObjectArgKey ignores inline key comments, and js-lexer handles of division, radix literals, and Unicode whitespace', () => {
  // value-substitute checks masked RHS rather than raw text containing trailing comments
  assert.deepEqual(generateMutants('const x = undefined /* keep */;'), []);
  assert.deepEqual(generateMutants('const x = null /* keep */;'), []);
  assert.deepEqual(generateMutants('export const x = undefined /* keep */;'), []);
  assert.ok(generateMutants("const x = 'undefined';").some((m) => m.operator === 'value-substitute'));

  // dropObjectArgKey extracts keys from commentFreeMask
  for (const exempt of [
    "fn({ /* comment */ encoding: 'utf8', recursive: true });",
    "fn({ encoding /* comment */: 'utf8', recursive: true });",
    "fn({ maxWaitMs /* comment */: 5000, encoding: 'utf8' });",
    'fn({ /* c */ encoding, recursive });',
  ]) {
    assert.equal(dropObjectArgKey(exempt), null, exempt);
  }
  assert.equal(dropObjectArgKey('fn({ a: 1, /* timeout */ b: 2 });'), 'fn({ a: 1 });');

  // Contextual `of` divides outside `for (...)` headers and starts regex inside `for (... of /re/)`
  const ofDiv = 'const ratio = of / total; // a < b';
  assert.equal(scanJsLexemes(ofDiv).spans.some((s) => s.kind === 'regex'), false);
  assert.ok(generateMutants(ofDiv).every((m) => !m.mutated.includes('// a >= b')));

  for (const forOfRe of [
    'for (const x of /a < b/.exec(s)) {}',
    'for await (const x of /a < b/.exec(s)) {}',
  ]) {
    assert.equal(scanJsLexemes(forOfRe).spans.some((s) => s.kind === 'regex'), true, forOfRe);
    assert.ok(generateMutants(forOfRe).every((m) => !m.mutated.includes('/a >= b/')), forOfRe);
  }

  // Hex/binary/octal literals do not consume +/- after e/E as scientific exponents
  for (const hexRe of [
    'const n = 0x1e-/a < b/.source.length;',
    'const n = 0X1E+/a < b/.source.length;',
  ]) {
    assert.equal(scanJsLexemes(hexRe).spans.some((s) => s.kind === 'regex'), true, hexRe);
    assert.ok(generateMutants(hexRe).every((m) => !m.mutated.includes('/a >= b/')), hexRe);
  }
  const sciDiv = 'const n = 1e-5 / total; // a < b';
  assert.equal(scanJsLexemes(sciDiv).spans.some((s) => s.kind === 'regex'), false);
  assert.ok(generateMutants(sciDiv).every((m) => !m.mutated.includes('// a >= b')));

  // ES2022 Unicode whitespace separates keywords from regex literals
  for (const ws of ['\u00A0', '\u3000', '\u2028']) {
    const src = `return${ws}/a < b/.test(x);`;
    assert.equal(scanJsLexemes(src).spans.some((s) => s.kind === 'regex'), true, JSON.stringify(src));
    assert.ok(generateMutants(src).every((m) => !m.mutated.includes('/a >= b/')), JSON.stringify(src));
  }
});

test('scanJsLexemes completes in linear time (<500ms) on 50KB unclosed regex-class and escaped-slash inputs while preserving later valid regexes', () => {
  scanJsLexemes('const warm = /ok/;');

  const afterUnclosed = scanJsLexemes('/[ /foo/');
  assert.equal(afterUnclosed.spans.map((s) => s.text).join(''), '/[ /foo/');
  assert.ok(afterUnclosed.spans.some((s) => s.kind === 'regex' && s.text === '/foo/'));

  for (const [label, src] of [
    ['50KB unclosed slash-bracket', '/['.repeat(25_000)],
    ['50KB closed trailing bracket without slash', `${'/['.repeat(25_000)}]`],
    ['50KB escaped slashes', '\\/'.repeat(25_000)],
    ['50KB escaped slash + char class', '\\/[a]'.repeat(10_000)],
    ['50KB escaped slash + empty bracket', '\\/[]'.repeat(12_500)],
  ]) {
    const t0 = performance.now();
    const scan = scanJsLexemes(src);
    const elapsedMs = performance.now() - t0;
    assert.equal(scan.spans.map((s) => s.text).join(''), src, `${label} must partition losslessly`);
    assert.equal(scan.codeMask.length, src.length, `${label} must preserve length`);
    assert.ok(elapsedMs < 500, `${label} took ${elapsedMs.toFixed(1)}ms (expected <500ms)`);
  }
});

test('mutate-tuning and dropObjectArgKey complete in linear time (<500ms) on 50KB adversarial inputs while preserving quoted/unquoted masking', () => {
  // Exact functional parity on quoted keys, unquoted keys, and zero sentinels
  const quoted = `const cfg = { 'timeoutMs': 5000, retries: 3 };`;
  const maskedQuoted = maskTuningAssignments(quoted);
  assert.equal(maskedQuoted.length, quoted.length);
  assert.doesNotMatch(maskedQuoted, /5000/);
  assert.match(maskedQuoted, /3/);

  const zeroSentinel = 'const timeoutMs = 0;';
  assert.match(maskTuningAssignments(zeroSentinel), /0/);

  const inString = 'const s = "timeoutMs = 5000"; const count = 2;';
  assert.match(maskTuningAssignments(inString), /2/);

  for (const [label, fn] of [
    ['50KB string literal via generateMutants', () => generateMutants(`const s = "${'a'.repeat(50_000)}";`)],
    ['50KB identifier via generateMutants', () => generateMutants(`const ${'a'.repeat(50_000)} = 1;`)],
    ['50KB segmented isTuningIdentifier', () => assert.equal(isTuningIdentifier(`${'a_'.repeat(25_000)}b`), false)],
    ['50KB uppercase isTuningIdentifier', () => assert.equal(isTuningIdentifier('A'.repeat(50_000)), false)],
    ['50KB nested braces dropObjectArgKey', () => assert.equal(dropObjectArgKey(`fn(${'{'.repeat(25_000)}${'}'.repeat(25_000)})`), null)],
    ['50KB nested exempt calls dropObjectArgKey', () => {
      let s = '1';
      for (let i = 0; i < 2000; i += 1) s = `fn({encoding:${s},force:1})`;
      assert.equal(dropObjectArgKey(s), null);
    }],
  ]) {
    const t0 = performance.now();
    fn();
    const ms = performance.now() - t0;
    assert.ok(ms < 500, `${label} took ${ms.toFixed(1)}ms (expected <500ms)`);
  }
});

test('parseTernary runs in linear time (<500ms) on 50KB block-comment, object-literal, and string ternaries while preserving valid swaps', () => {
  const ternOp = OPERATORS.find((o) => o.name === 'ternary-swap');
  assert.equal(ternOp.apply('const x = cond ? /* c */ a : b;'), 'const x = cond ? b : a;');
  assert.equal(ternOp.apply('const x = cond ? a /* c */ : b;'), 'const x = cond ? b : a;');
  assert.equal(ternOp.apply('const x = a?.b ? c : d;'), 'const x = a?.b ? d : c;');
  assert.equal(ternOp.apply('const x = a ? { b: 1 } : c ? d : e;'), 'const x = a ? { b: 1 } : c ? e : d;');
  assert.equal(ternOp.apply('const x = a ? b?.c : d;'), null);
  assert.equal(ternOp.apply('const x = a ? b : c ? d : e;'), null);

  for (const [label, code] of [
    ['50KB multiline block-comment ternary', `const x = cond\n  ? /*${'a'.repeat(50_000)}*/ y\n  : z;\n`],
    ['50KB same-line block-comment before obj ternary', `const x = cond ? /*${'a'.repeat(50_000)}*/ { a: 1 } : null;\n`],
    ['50KB multiline string ternary', `const x = cond\n  ? "${'a'.repeat(50_000)}" + y\n  : z;\n`],
  ]) {
    const t0 = performance.now();
    generateMutants(code);
    const ms = performance.now() - t0;
    assert.ok(ms < 500, `${label} took ${ms.toFixed(1)}ms (expected <500ms)`);
  }
});

test('dropObjectArgKey does not falsely exempt computed keys and runs in linear time (<500ms) on 50KB nested computed-key calls', () => {
  assert.equal(dropObjectArgKey('fn({ [key + timeout_]: y, force: z })'), 'fn({ force: z })');
  assert.equal(dropObjectArgKey("fn({ [key + delay]: y, encoding: 'utf8' })"), "fn({ encoding: 'utf8' })");
  assert.equal(dropObjectArgKey('fn({ timeoutMs: 100, force: true })'), null);
  assert.equal(dropObjectArgKey("fn({ 'timeoutMs': 100, 'force': true })"), null);
  assert.equal(dropObjectArgKey('fn({ " delay ": 100, "recursive": true })'), null);
  assert.equal(dropObjectArgKey("fn({ ['timeoutMs']: 100, force: true })"), 'fn({ force: true })');

  const nestedComputed = `${'fn({ ['.repeat(1500)}x${' + timeout_]: y, force: z })'.repeat(1500)}`;
  const t0 = performance.now();
  const mutants = generateMutants(nestedComputed, { includeStructural: true });
  const ms = performance.now() - t0;
  assert.ok(ms < 500, `50KB nested computed-key generateMutants took ${ms.toFixed(1)}ms (expected <500ms)`);
  assert.ok(mutants.some((m) => m.operator === 'object-arg-key-drop'), 'expected structural mutant on nested computed key');
});

test('null-return preserves trailing comments/CR, rejects embedded line terminators, and runs in linear time (<500ms)', () => {
  const nullRetOp = OPERATORS.find((o) => o.name === 'null-return');
  assert.equal(nullRetOp.apply('  return x;\r'), '  return null;\r');
  assert.equal(nullRetOp.apply('  return x; // comment\r'), '  return null; // comment\r');
  assert.equal(nullRetOp.apply('  return null;'), null);
  assert.equal(nullRetOp.apply('  return;'), null);
  assert.equal(nullRetOp.apply('  return x\r  return y;'), null);
  assert.equal(nullRetOp.apply('  return x\u2028  return y;'), null);
  assert.equal(nullRetOp.apply('  return x\u2029  return y;'), null);
  assert.equal(nullRetOp.apply('  return x\n  return y;'), null);

  for (const [label, code] of [
    ['50KB CR block-comment return', `return x /*${' '.repeat(50_000)}*/\r y;\n`],
    ['50KB U+2028 string return', `return "${'a'.repeat(50_000)}"\u2028 + y;\n`],
    ['50KB U+2029 spaces return', `return x${' '.repeat(50_000)}\u2029 y;\n`],
  ]) {
    const t0 = performance.now();
    generateMutants(code);
    const ms = performance.now() - t0;
    assert.ok(ms < 500, `${label} took ${ms.toFixed(1)}ms (expected <500ms)`);
  }
});

test('F07: live-code bool-flip preserves trailing // comment verbatim after column shift and regex/string literals emit 0 primary-operator mutants', () => {
  const trailingLine = '  const x = a === b && true; // trailing comment: a === b && true || 1\n';
  const origComment = '// trailing comment: a === b && true || 1';
  const trailingMutants = generateMutants(trailingLine, { maxMutants: 100 });
  assert.deepEqual(
    trailingMutants.map((m) => m.operator).sort(),
    ['bool-flip', 'invert-comparison', 'logic-swap'],
  );
  for (const m of trailingMutants) {
    const idx = m.mutated.indexOf('//');
    assert.ok(idx !== -1, `mutant ${m.operator} must preserve trailing // delimiter`);
    assert.equal(
      m.mutated.slice(idx),
      origComment,
      `mutant ${m.operator} must preserve trailing comment text byte-identically`,
    );
  }

  const constLiterals = '  const re = /true|false|<1|[a, b]/g;\n  const str = "[a, b, c]";\n';
  const constMutants = generateMutants(constLiterals, { maxMutants: 100 });
  assert.equal(
    constMutants.filter((m) => m.operator !== 'value-substitute').length,
    0,
    'zero primary OPERATORS may mutate inside regex or string literals',
  );
  assert.deepEqual(
    constMutants.map((m) => [m.line, m.operator, m.mutated]),
    [
      [1, 'value-substitute', '  const re = undefined;'],
      [2, 'value-substitute', '  const str = undefined;'],
    ],
  );

  const letLiterals = '  let re = /true|false|<1|[a, b]/g;\n  let str = "[a, b, c]";\n';
  assert.equal(generateMutants(letLiterals, { maxMutants: 100 }).length, 0);
});



