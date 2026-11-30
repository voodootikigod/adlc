// Tests for lib/scoring.mjs — pure functions, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeScore, normalizeDivergences, renderReport, renderRouteConflict } from '../../lib/parallax/scoring.mjs';

test('computeScore: no agreements no divergences → 0', () => {
  assert.equal(computeScore(0, 0), 0);
});

test('computeScore: all agreements → 0', () => {
  assert.equal(computeScore(0, 5), 0);
});

test('computeScore: all divergences → 1', () => {
  assert.equal(computeScore(5, 0), 1);
});

test('computeScore: half and half → 0.5', () => {
  assert.equal(computeScore(3, 3), 0.5);
});

test('computeScore: rounds to 2 dp', () => {
  // 1 / (1+3) = 0.25 exactly
  assert.equal(computeScore(1, 3), 0.25);
});

test('computeScore: 2 divergences, 3 agreements → 0.4', () => {
  assert.equal(computeScore(2, 3), 0.4);
});

test('computeScore: rounds properly - 1/(1+2) = 0.33', () => {
  assert.equal(computeScore(1, 2), 0.33);
});

test('renderReport: agreements appear as bullets', () => {
  const report = renderReport({
    agreements: ['Users must be authenticated', 'Returns JSON'],
    divergences: [],
    score: 0,
    threshold: 0.25,
  });
  assert.ok(report.includes('## Agreement set (draft spec)'));
  assert.ok(report.includes('- Users must be authenticated'));
  assert.ok(report.includes('- Returns JSON'));
  assert.ok(report.includes('Ambiguity score:'));
  assert.ok(report.includes('PASSES'));
});

test('renderReport: divergences appear as multiple-choice questions', () => {
  const report = renderReport({
    agreements: ['Must paginate'],
    divergences: [
      {
        point: 'How should errors be returned?',
        options: [
          { label: 'A', reading: 'HTTP 4xx with error body' },
          { label: 'B', reading: 'Always 200 with error field' },
        ],
      },
    ],
    score: 0.5,
    threshold: 0.25,
  });
  assert.ok(report.includes('## Divergences — answer these'));
  assert.ok(report.includes('Q1: How should errors be returned?'));
  assert.ok(report.includes('A) HTTP 4xx with error body'));
  assert.ok(report.includes('B) Always 200 with error field'));
  assert.ok(report.includes('0.50'));
  assert.ok(report.includes('FAILS'));
});

test('renderReport: gate PASSES when score <= threshold', () => {
  const report = renderReport({ agreements: ['a', 'b', 'c'], divergences: [], score: 0.0, threshold: 0.25 });
  assert.ok(report.includes('PASSES'));
  assert.ok(!report.includes('FAILS'));
});

test('renderReport: gate FAILS when score > threshold', () => {
  const report = renderReport({ agreements: ['a'], divergences: [{ point: 'x', options: [{ label: 'A', reading: 'y' }, { label: 'B', reading: 'z' }] }], score: 0.5, threshold: 0.25 });
  assert.ok(report.includes('FAILS'));
  assert.ok(!report.includes('PASSES'));
});

test('renderReport: no agreements shows fallback text', () => {
  const report = renderReport({ agreements: [], divergences: [], score: 0, threshold: 0.25 });
  assert.ok(report.includes('no clear agreements'));
});

test('renderReport: no divergences shows fallback text', () => {
  const report = renderReport({ agreements: ['something'], divergences: [], score: 0, threshold: 0.25 });
  assert.ok(report.includes('none — all readings converged'));
});

test('renderRouteConflict: renders question and labelled variants', () => {
  const output = renderRouteConflict('Which database?', ['PostgreSQL', 'MySQL', 'SQLite']);
  assert.ok(output.includes('## Route conflict'));
  assert.ok(output.includes('Which database?'));
  assert.ok(output.includes('A) PostgreSQL'));
  assert.ok(output.includes('B) MySQL'));
  assert.ok(output.includes('C) SQLite'));
});

test('normalizeDivergences: repairs missing or malformed options to [] and drops entries without a non-empty point (#711)', () => {
  assert.deepEqual(normalizeDivergences(null), []);
  assert.deepEqual(normalizeDivergences(undefined), []);
  assert.deepEqual(normalizeDivergences("bad"), []);
  const raw = [
    null,
    "string-entry",
    [],
    { point: "" },
    { point: "   ", options: [{ label: "A", reading: "x" }] },
    { point: 123, options: [{ label: "A", reading: "x" }] },
    { point: "Missing options" },
    { point: "Null options", options: null },
    { point: "All invalid options", options: [null, "bad", [], { label: "", reading: "x" }, { label: "A", reading: "   " }, { label: 1, reading: "x" }, { label: "A", reading: 2 }] },
    {
      point: "Valid with one bad option",
      options: [
        null,
        { label: "A", reading: "First reading" },
        { label: "", reading: "Dropped" },
        { label: "B", reading: "Second reading" },
      ],
    },
  ];
  assert.deepEqual(normalizeDivergences(raw), [
    { point: "Missing options", options: [] },
    { point: "Null options", options: [] },
    { point: "All invalid options", options: [] },
    {
      point: "Valid with one bad option",
      options: [
        { label: "A", reading: "First reading" },
        { label: "B", reading: "Second reading" },
      ],
    },
  ]);
});

test('renderReport: renders divergence with missing options array without throwing (#711)', () => {
  const report = renderReport({
    agreements: ["Agreed item"],
    divergences: [
      { point: "" },
      { point: "Optionless divergence" },
      { point: "Well-formed divergence", options: [{ label: "A", reading: "Opt A" }] },
    ],
    score: 0.67,
    threshold: 0.25,
  });
  assert.ok(report.includes("Q1: Optionless divergence"));
  assert.ok(report.includes("Q2: Well-formed divergence"));
  assert.ok(report.includes("A) Opt A"));
});
