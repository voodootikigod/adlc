import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractImportsFromContent, signalImportRadius, walkTree } from '../lib/signals.mjs';
import { runForecast } from '../lib/forecast.mjs';
import { computeReachability, parallelEligiblePairs, topoWaves, mergeOrder } from '../lib/reachability.mjs';

test('extractImportsFromContent detects CJS require, require.resolve, dynamic import, and rejects false matches', () => {
  const sample = `
    import a from './a.mjs';
    export { b } from './b.js';
    import './side-effect.mjs';
    const c = require('./c');
    const d = require( "./d" );
    const e = require.resolve('./e.cjs');
    const f = await import('./f.mjs');
    const g = await import('./g.json', { with: { type: 'json' } });
    // Non-matches:
    const bad1 = myrequire('./not-a-require');
    const bad2 = reimport('./not-an-import');
    const bad3 = transform './not-from';
    const bad4 = require('./mismatched");
  `;

  const specs = extractImportsFromContent(sample);
  assert.deepEqual(specs, [
    './a.mjs',
    './b.js',
    './side-effect.mjs',
    './c',
    './d',
    './e.cjs',
    './f.mjs',
    './g.json',
  ]);
});

test('signalImportRadius detects CJS require, require.resolve, dynamic import(), and .cjs target resolution', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mf-import-re-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(join(root, 'pkg-a'), { recursive: true });
  mkdirSync(join(root, 'pkg-b'), { recursive: true });
  writeFileSync(join(root, 'pkg-b/helper.cjs'), 'module.exports = { x: 1 };\n');
  writeFileSync(join(root, 'pkg-b/dyn.mjs'), 'export const y = 2;\n');

  writeFileSync(join(root, 'pkg-a/cjs.js'), "const h = require('../pkg-b/helper');\n");
  writeFileSync(join(root, 'pkg-a/resolve.js'), "const p = require.resolve('../pkg-b/helper');\n");
  writeFileSync(join(root, 'pkg-a/dyn.mjs'), "export async function load() { return await import('../pkg-b/dyn.mjs'); }\n");

  const repoFiles = walkTree(root);
  const ticketB = { id: 'B', scope: ['pkg-b/**'] };

  assert.equal(signalImportRadius({ id: 'A1', scope: ['pkg-a/cjs.js'] }, ticketB, repoFiles, root), 0.6);
  assert.equal(signalImportRadius({ id: 'A2', scope: ['pkg-a/resolve.js'] }, ticketB, repoFiles, root), 0.6);
  assert.equal(signalImportRadius({ id: 'A3', scope: ['pkg-a/dyn.mjs'] }, ticketB, repoFiles, root), 0.6);
});

test('runForecast clamps backpressureWidth and recommendedWidth >= 1 for non-empty waves and preserves 0 for empty', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mf-width-clamp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/a.mjs'), 'export const a = 1;\n');
  writeFileSync(join(root, 'src/b.mjs'), 'export const b = 2;\n');

  const tickets = [
    { id: 'T1', title: 't1', scope: ['src/a.mjs'], edges: [] },
    { id: 'T2', title: 't2', scope: ['src/b.mjs'], edges: [] },
  ];

  // Slow merge queue: 2 / 10 = 0.2 rounds to 0 unless clamped to 1
  const slowMerge = await runForecast({
    tickets,
    root,
    buildMin: 2,
    mergeMin: 10,
  });
  assert.equal(slowMerge.backpressureWidth, 1);
  assert.equal(slowMerge.recommendedWidth, 1);

  // Invalid/non-positive programmatic inputs never yield 0, negative, or NaN
  const invalidTiming = await runForecast({
    tickets,
    root,
    buildMin: 0,
    mergeMin: -5,
    width: 0,
  });
  assert.equal(invalidTiming.backpressureWidth, null);
  assert.equal(invalidTiming.recommendedWidth, 1);

  const nanTiming = await runForecast({
    tickets,
    root,
    buildMin: Number.NaN,
    mergeMin: Number.POSITIVE_INFINITY,
    width: -2,
  });
  assert.equal(nanTiming.backpressureWidth, null);
  assert.equal(nanTiming.recommendedWidth, 1);

  // Empty DAG still returns 0 across widths
  const empty = await runForecast({ tickets: [], root, buildMin: 2, mergeMin: 10 });
  assert.equal(empty.firstWaveWidth, 0);
  assert.equal(empty.recommendedWidth, 0);
});

test('reachability deduplicates parallel edges and filters unknown targets cleanly', () => {
  const dupTickets = [
    { id: 'A', edges: [{ to: 'B' }, { to: 'B' }] },
    { id: 'B', edges: [{ to: 'C' }] },
    { id: 'C', edges: [] },
  ];
  const reachable = computeReachability(dupTickets);
  assert.deepEqual([...reachable.get('A')].sort(), ['B', 'C']);
  assert.deepEqual([...reachable.get('B')], ['C']);
  assert.deepEqual(parallelEligiblePairs(dupTickets), []);
  assert.deepEqual(topoWaves(dupTickets), [['A'], ['B'], ['C']]);
  assert.deepEqual(mergeOrder(dupTickets), ['A', 'B', 'C']);

  const ghostTickets = [
    { id: 'A', edges: [{ to: 'GHOST' }, { to: 'B' }] },
    { id: 'B', edges: [{ to: 'COMPLETED_MISSING' }] },
  ];
  const rGhost = computeReachability(ghostTickets);
  assert.equal(rGhost.get('A').has('GHOST'), false);
  assert.equal(rGhost.get('A').has('B'), true);
  assert.equal(rGhost.get('B').has('COMPLETED_MISSING'), false);
  assert.deepEqual(topoWaves(ghostTickets), [['A'], ['B']]);
  assert.deepEqual(mergeOrder(ghostTickets), ['A', 'B']);
});
