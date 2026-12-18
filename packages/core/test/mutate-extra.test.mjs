import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateMutants } from '../lib/mutate.mjs';
import {
  EXTRA_FALLBACK_OPERATORS,
  computeMultilineExportLines,
  dropReexport,
  clearStringEntry,
  dropThrowStmt,
  invertConditionalSpread,
} from '../lib/mutate-extra.mjs';

test('EXTRA_FALLBACK_OPERATORS registers all four fallback operator names', () => {
  assert.deepEqual(
    EXTRA_FALLBACK_OPERATORS.map((o) => o.name),
    ['reexport-drop', 'string-entry-clear', 'throw-drop', 'conditional-spread-invert'],
  );
});

test('reexport-drop mutates wildcard, named, and multiline re-exports while preserving comments and skipping non-reexports', () => {
  assert.equal(
    dropReexport("export * from './lib/entry.mjs'; // keep"),
    '/* reexport-drop */ // keep',
  );
  assert.equal(
    dropReexport("export * as helpers from './lib/helpers.mjs';"),
    '/* reexport-drop */',
  );
  assert.equal(
    dropReexport("export { foo, bar as baz } from './mod.mjs';"),
    '/* reexport-drop */',
  );
  assert.equal(dropReexport('export { refuseCredentialText };'), '/* reexport-drop */');
  assert.equal(dropReexport('  compactManifestSegments,', { inMultilineExport: true }), '  /* reexport-drop */');
  assert.equal(dropReexport('  compactManifestSegments,', { inMultilineExport: false }), null);

  // Negatives: empty export {}, export function, export const, regular code
  assert.equal(dropReexport('export {}'), null);
  assert.equal(dropReexport('export {}; // note'), null);
  assert.equal(dropReexport('export function announce() {'), null);
  assert.equal(dropReexport('export const X = 1;'), null);
  assert.equal(dropReexport("  console.log('called');"), null);
  assert.equal(dropReexport('   // comment'), null);

  const multilineSrc = [
    "import { x } from './x.mjs';",
    'export {',
    '  alpha,',
    '  beta as gamma,',
    "} from './pkg.mjs';",
    "console.log('after');",
  ].join('\n');
  const mutants = generateMutants(multilineSrc, { maxMutants: 20 });
  assert.deepEqual(
    mutants.map((m) => [m.line, m.operator, m.mutated]),
    [
      [3, 'reexport-drop', '  /* reexport-drop */'],
      [4, 'reexport-drop', '  /* reexport-drop */'],
    ],
  );
});

test('computeMultilineExportLines tracks multiline export blocks linearly and ignores closing braces', () => {
  const lines = [
    'export {',
    '  first,',
    '  second,',
    '} from "./x.mjs";',
    'const obj = {',
    '  third,',
    '};',
  ];
  assert.deepEqual([...computeMultilineExportLines(lines)], [1, 2]);
});

test('string-entry-clear mutates array string items and object string properties while respecting negatives', () => {
  // Pattern A: standalone array elements
  assert.equal(clearStringEntry("  '.adlc/manifest.jsonl', // trail"), "  '', // trail");
  assert.equal(clearStringEntry('  "foo"'), '  ""');
  assert.equal(clearStringEntry("  '',"), null);

  // Pattern B: unquoted and quoted object property keys
  assert.equal(clearStringEntry("  cheap: 'claude-haiku-4-5',"), "  cheap: '',");
  assert.equal(clearStringEntry("  { name: 'prompt-only', arg: null },"), "  { name: '', arg: null },");
  assert.equal(clearStringEntry('  "table:rows-rest": "hello \\"world\\"",'), '  "table:rows-rest": "",');
  assert.equal(clearStringEntry("  await safeCleanup({ ticket, state: 'failed' });"), "  await safeCleanup({ ticket, state: '' });");

  // Skips exempt keys, empty values, ternaries, let/var/const/export/console, and multiline templates
  assert.equal(clearStringEntry("  fn({ encoding: 'utf8', stdio: 'pipe' });"), null);
  assert.equal(clearStringEntry("  fn({ encoding: 'utf8', cwd: '/tmp' });"), "  fn({ encoding: 'utf8', cwd: '' });");
  assert.equal(clearStringEntry("  const x = 'abc';"), null);
  assert.equal(clearStringEntry("  let cfg = { a: 'b' };"), null);
  assert.equal(clearStringEntry("  var cfg = { a: 'b' };"), null);
  assert.equal(clearStringEntry("  export const X = 'a';"), null);
  assert.equal(clearStringEntry("  console.log('called');"), null);
  assert.equal(clearStringEntry("  const r = cond ? a : 'foo';"), null);

  const tplSrc = [
    'const s = `',
    "  'array-like-line-inside-template',",
    '  key: "inside-template",',
    '`;',
  ].join('\n');
  assert.deepEqual(generateMutants(tplSrc, { maxMutants: 20 }), []);

  // F15 zero-mutant invariant preserved
  assert.deepEqual(
    generateMutants("export function announce() {\n  console.log('called');\n}\n"),
    [],
  );
});

test('throw-drop neutralizes standalone throw statements while preserving trailing comments', () => {
  assert.equal(dropThrowStmt('  throw err; // keep'), '  /* throw-drop */; // keep');
  assert.equal(dropThrowStmt("  throw new Error('boom');"), '  /* throw-drop */;');
  assert.equal(dropThrowStmt('  const x = 1;'), null);
});

test('conditional-spread-invert negates spread condition while skipping unbalanced or non-spread syntax', () => {
  assert.equal(
    invertConditionalSpread('      ...(spawnFn ? { spawn: spawnFn } : {}),'),
    '      ...(!(spawnFn) ? { spawn: spawnFn } : {}),',
  );
  assert.equal(
    invertConditionalSpread('      ...(provisioned.witnessSpec ? { witnessSpec: provisioned.witnessSpec } : {}),'),
    '      ...(!(provisioned.witnessSpec) ? { witnessSpec: provisioned.witnessSpec } : {}),',
  );
  assert.equal(invertConditionalSpread('      ...(isOk(x) ? { a: 1 } : {}),'), '      ...(!(isOk(x)) ? { a: 1 } : {}),');
  assert.equal(invertConditionalSpread('      ...(bad(x ? { a: 1 } : {}),'), null);
  assert.equal(invertConditionalSpread('      ...rest'), null);
});

test('extra operators safely re-scan when only one precomputed mask is supplied', () => {
  assert.equal(dropReexport("export { a } from './x.mjs';", { commentFreeMask: "export { a } from './x.mjs';" }), '/* reexport-drop */');
  assert.equal(clearStringEntry("  key: 'val',", { codeMask: "  key: '   '," }), "  key: '',");
});
