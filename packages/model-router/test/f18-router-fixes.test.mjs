import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assignTicket,
  assignAll,
  DEFAULT_TIER_BUDGET,
  DEFAULT_LADDER_BUDGET,
} from '../lib/assign.mjs';
import { buildPriors, bestTierFromPriors, modelToTier } from '../lib/priors.mjs';
import {
  behavioralRailDensity,
  createDensityContext,
  walkRepoFiles,
} from '../lib/density.mjs';
import { runRouter } from '../lib/router.mjs';

const emptyPriors = { global: {}, byCategory: {} };

// ── Ladder token budget invariants ───────────────────────────────────────────

test('ladder budgets never exceed frontier direct and preserve strict ordering', () => {
  const highDensity = { id: 'T-CH', title: 'cheap', category: 'feature', rails: ['a', 'b'], scope: ['a', 'b'] };
  const midDensity = { id: 'T-MID', title: 'mid', category: 'feature', rails: ['a'], scope: ['a', 'b', 'c', 'd'] };
  const frontierTicket = { id: 'T-FR', title: 'frontier', category: 'contract', rails: ['a'], scope: ['a'] };

  const cheapDirect = assignTicket(
    highDensity,
    0,
    buildPriors(Array.from({ length: 4 }, (_, i) => ({ gate: 'p4', seq: i, data: { tier: 'cheap', firstPass: true } }))),
    0.2,
  );
  const midDirect = assignTicket(highDensity, 0, emptyPriors, 0.2);
  const cheapLadder = assignTicket(highDensity, 2, emptyPriors, 0.2);
  const midLadder = assignTicket(midDensity, 2, emptyPriors, 0.2);
  const frontierDirect = assignTicket(frontierTicket, 2, emptyPriors, 0.2);

  assert.equal(cheapDirect.tier, 'cheap');
  assert.equal(cheapDirect.mode, 'direct');
  assert.equal(cheapDirect.budget, 50_000);

  assert.equal(midDirect.tier, 'mid');
  assert.equal(midDirect.mode, 'direct');
  assert.equal(midDirect.budget, 150_000);

  assert.equal(cheapLadder.tier, 'cheap');
  assert.equal(cheapLadder.mode, 'ladder');
  assert.equal(cheapLadder.budget, 200_000);

  assert.equal(midLadder.tier, 'mid');
  assert.equal(midLadder.mode, 'ladder');
  assert.equal(midLadder.budget, 350_000);

  assert.equal(frontierDirect.tier, 'frontier');
  assert.equal(frontierDirect.mode, 'direct');
  assert.equal(frontierDirect.budget, 400_000);

  assert.ok(cheapDirect.budget < midDirect.budget);
  assert.ok(midDirect.budget < cheapLadder.budget);
  assert.ok(cheapLadder.budget < midLadder.budget);
  assert.ok(midLadder.budget < frontierDirect.budget);
  assert.ok(DEFAULT_LADDER_BUDGET.cheap <= DEFAULT_TIER_BUDGET.frontier);
  assert.ok(DEFAULT_LADDER_BUDGET.mid <= DEFAULT_TIER_BUDGET.frontier);
  assert.ok(DEFAULT_LADDER_BUDGET.frontier <= DEFAULT_TIER_BUDGET.frontier);
});

test('explicit finite positive ticket.budget wins while Infinity/NaN/0/-1 fall back', () => {
  const base = { id: 'T1', title: 't', category: 'feature', rails: ['a', 'b'], scope: ['a', 'b'] };

  assert.equal(assignTicket({ ...base, budget: 99_000 }, 2, emptyPriors, 0.2).budget, 99_000);
  for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '50000']) {
    assert.equal(
      assignTicket({ ...base, budget: invalid }, 2, emptyPriors, 0.2).budget,
      DEFAULT_LADDER_BUDGET.cheap,
    );
  }
});

// ── Priors real manifest schema & concrete model mapping ─────────────────────

test('modelToTier maps canonical tiers, provider defaults, prefixed slugs, and returns null on unknown', () => {
  const cases = [
    ['cheap', 'cheap'],
    ['mid', 'mid'],
    ['frontier', 'frontier'],
    ['claude-haiku-4-5', 'cheap'],
    ['anthropic/claude-haiku-3-5', 'cheap'],
    ['claude-sonnet-4-6', 'mid'],
    ['Claude Sonnet 4.6 (Thinking)', 'mid'],
    ['claude-opus-4-8', 'frontier'],
    ['Claude Opus 4.6 (Thinking)', 'frontier'],
    ['gpt-5-mini', 'cheap'],
    ['gpt-4o-mini', 'cheap'],
    ['openai/gpt-5.4-nano', 'cheap'],
    ['gpt-5.1', 'mid'],
    ['gpt-5.4', 'mid'],
    ['gpt-5-pro', 'frontier'],
    ['o3-mini', 'cheap'],
    ['o4-mini', 'cheap'],
    ['o3', 'frontier'],
    ['gemini-2.5-flash', 'cheap'],
    ['gemini-3.1-flash-lite', 'cheap'],
    ['Gemini 3.5 Flash (Medium)', 'cheap'],
    ['gemini-2.5-pro', 'mid'],
    ['google/gemini-3.1-pro-preview', 'mid'],
    ['unknown-local-model', null],
    ['', null],
    [null, null],
  ];
  for (const [input, expected] of cases) {
    assert.equal(modelToTier(input), expected, `expected modelToTier(${JSON.stringify(input)}) === ${expected}`);
  }
});

test('buildPriors ingests real gate-manifest schemas (p4, p4-build, build) and explicit tier overrides model', () => {
  const entries = [
    { seq: 1, gate: 'p4', ticket: 'T1', data: { tier: 'cheap', category: 'bug', firstPass: true } },
    { seq: 2, gate: 'p4-build', ticket: 'T2', data: { usage: { tier: 'cheap', model: 'claude-haiku-4-5' }, category: 'bug', firstPass: true } },
    { seq: 3, gate: 'build', ticket: 'T3', data: { usage: { model: 'gpt-5-mini' }, category: 'bug', firstPass: true } },
    // Explicit frontier tier overrides gpt-5.1 (mid default)
    { seq: 4, gate: 'p4-build', ticket: 'T4', data: { tier: 'frontier', usage: { model: 'gpt-5.1' }, category: 'bug', firstPass: false } },
    { seq: 5, gate: 'p4-build', ticket: 'T5', data: { tier: 'frontier', model: 'gpt-5.1', category: 'bug', firstPass: false } },
    { seq: 6, gate: 'p4', ticket: 'T6', data: { usage: { tier: 'frontier', model: 'gpt-5.1' }, category: 'bug', firstPass: false } },
    // Non-build gates and entries without boolean firstPass must be ignored
    { seq: 7, gate: 'coldstart', ticket: 'T7', data: { tier: 'mid', category: 'bug', firstPass: true } },
    { seq: 8, gate: 'prosecute', ticket: 'T8', data: { tier: 'mid', category: 'bug', firstPass: true } },
    { seq: 9, gate: 'cross-model-review', ticket: 'T9', data: { tier: 'mid', category: 'bug', firstPass: true } },
    { seq: 10, gate: 'p4-build', ticket: 'T10', data: { tier: 'mid', category: 'bug', pass: true } },
    // Duplicate of seq 1 must deduplicate
    { seq: 1, gate: 'p4', ticket: 'T1', data: { tier: 'cheap', category: 'bug', firstPass: true } },
  ];

  const priors = buildPriors(entries);
  assert.equal(priors.global.cheap.n, 3);
  assert.equal(priors.global.cheap.passes, 3);
  assert.equal(priors.global.frontier.n, 3);
  assert.equal(priors.global.frontier.passes, 0);
  assert.equal(priors.global.mid, undefined);
  assert.equal(priors.byCategory.bug.cheap.n, 3);
  assert.equal(priors.byCategory.bug.frontier.n, 3);
  assert.equal(bestTierFromPriors(priors, 'bug'), 'cheap');
});

test('buildPriors and runRouter fall back to ticket store categories (including completed tickets)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-router-priors-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const adlcDir = join(dir, '.adlc');
  mkdirSync(adlcDir, { recursive: true });
  const ticketsPath = join(adlcDir, 'tickets.json');

  const tickets = [
    { id: 'T-DONE-1', title: 'done 1', category: 'refactor', completed: true, rails: ['a'], scope: ['a'] },
    { id: 'T-DONE-2', title: 'done 2', category: 'refactor', completed: true, rails: ['a'], scope: ['a'] },
    { id: 'T-DONE-3', title: 'done 3', category: 'refactor', completed: true, rails: ['a'], scope: ['a'] },
    { id: 'T-OPEN', title: 'open', category: 'refactor', rails: ['a', 'b'], scope: ['a', 'b'] },
  ];
  writeFileSync(ticketsPath, JSON.stringify({ tickets }, null, 2));

  // Manifest entries omit data.category; router must inherit category from completed tickets
  const manifestLines = [
    { seq: 1, gate: 'p4-build', ticket: 'T-DONE-1', data: { usage: { model: 'claude-haiku-4-5' }, firstPass: true } },
    { seq: 2, gate: 'p4-build', ticket: 'T-DONE-2', data: { model: 'gemini-2.5-flash', firstPass: true } },
    { seq: 3, gate: 'p4', ticket: 'T-DONE-3', data: { usage: { model: 'gpt-5-mini' }, firstPass: true } },
    // Global mid entries with lower rate in another category
    { seq: 4, gate: 'p4-build', ticket: 'T-OTHER-1', data: { model: 'claude-sonnet-4-6', category: 'feature', firstPass: false } },
    { seq: 5, gate: 'p4-build', ticket: 'T-OTHER-2', data: { model: 'claude-sonnet-4-6', category: 'feature', firstPass: false } },
    { seq: 6, gate: 'p4-build', ticket: 'T-OTHER-3', data: { model: 'claude-sonnet-4-6', category: 'feature', firstPass: false } },
  ];
  writeFileSync(join(adlcDir, 'manifest.jsonl'), manifestLines.map((e) => JSON.stringify(e)).join('\n') + '\n');

  const directPriors = buildPriors(manifestLines, { tickets });
  assert.equal(directPriors.byCategory.refactor.cheap.n, 3);
  assert.equal(bestTierFromPriors(directPriors, 'refactor'), 'cheap');

  const res = await runRouter({ ticketsPath, adlcDir });
  assert.equal(res.assignments.length, 1);
  assert.equal(res.assignments[0].id, 'T-OPEN');
  assert.equal(res.assignments[0].tier, 'cheap');
  assert.equal(res.assignments[0].mode, 'direct');
});

test('bestTierFromPriors pools hand-crafted concrete model maps cleanly', () => {
  const priors = {
    global: {
      'claude-haiku-4-5': { passes: 2, n: 2, rate: 3 / 4 },
      'gpt-5-mini': { passes: 2, n: 2, rate: 3 / 4 },
      'claude-sonnet-4-6': { passes: 0, n: 4, rate: 1 / 6 },
    },
    byCategory: {},
  };
  assert.equal(bestTierFromPriors(priors), 'cheap');
});

// ── Hoisted walkRepoFiles & shared assertionCache ────────────────────────────

test('assignAll walks repository at most once across multiple tickets and shares assertionCache', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'adlc-router-walk-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(join(root, 'test'), { recursive: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'test', 'shared.test.mjs'), 'import assert from "node:assert";\nassert.equal(1 + 1, 2);\n');
  writeFileSync(join(root, 'test', 'hollow.test.mjs'), 'import assert from "node:assert";\nassert.ok(true);\n');
  writeFileSync(join(root, 'src', 'a.mjs'), 'export const a = 1;\n');

  let walkCount = 0;
  const spyWalk = (r) => {
    walkCount += 1;
    return walkRepoFiles(r);
  };
  const sharedCache = new Map();

  const tickets = Array.from({ length: 5 }, (_, i) => ({
    id: `T${i + 1}`,
    title: `ticket ${i + 1}`,
    category: 'feature',
    rails: ['test/shared.test.mjs', 'test/hollow.test.mjs'],
    scope: ['src/a.mjs', 'src/b.mjs'],
  }));
  const cpm = { floats: Object.fromEntries(tickets.map((tk) => [tk.id, 1])) };

  const assignments = assignAll(tickets, cpm, emptyPriors, 0.2, {
    root,
    walk: spyWalk,
    assertionCache: sharedCache,
  });

  assert.equal(walkCount, 1, 'assignAll must walk repo exactly once across 5 tickets');
  assert.equal(sharedCache.size, 2, 'assertionCache must contain only the 2 unique rail files');
  assert.equal(sharedCache.get('test/shared.test.mjs'), true);
  assert.equal(sharedCache.get('test/hollow.test.mjs'), false);
  for (const a of assignments) {
    assert.equal(a.railDensity, 0.5);
  }
});

test('assignAll performs zero repo walks when all tickets have empty rails', () => {
  let walkCount = 0;
  const tickets = [
    { id: 'T1', title: 't1', category: 'feature', rails: [], scope: ['src/a.mjs'] },
    { id: 'T2', title: 't2', category: 'feature', rails: [], scope: ['src/b.mjs'] },
  ];
  const cpm = { floats: { T1: 0, T2: 1 } };

  assignAll(tickets, cpm, emptyPriors, 0.2, {
    root: '/nonexistent-should-not-be-walked',
    walk: () => {
      walkCount += 1;
      return [];
    },
  });
  assert.equal(walkCount, 0);
});

test('standalone behavioralRailDensity honors explicit repoFiles and createDensityContext', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'adlc-density-ctx-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(join(root, 'test'), { recursive: true });
  writeFileSync(join(root, 'test', 'real.test.mjs'), 'assert.strictEqual(2 + 2, 4);\n');

  const ticket = { id: 'T1', title: 't', rails: ['test/*.test.mjs'], scope: ['src/a.mjs'] };
  assert.equal(behavioralRailDensity(ticket, { root }), 1);
  assert.equal(behavioralRailDensity(ticket, { root, repoFiles: ['test/real.test.mjs'] }), 1);
  assert.equal(behavioralRailDensity(ticket, { root, repoFiles: [] }), 0);

  let walks = 0;
  const ctx = createDensityContext(root, {
    walk: (r) => {
      walks += 1;
      return walkRepoFiles(r);
    },
  });
  assert.equal(behavioralRailDensity(ticket, { densityContext: ctx }), 1);
  assert.equal(behavioralRailDensity(ticket, { densityContext: ctx }), 1);
  assert.equal(walks, 1);
});

test('buildPriors and bestTierFromPriors never pollute Object.prototype or throw on __proto__/toString keys', () => {
  const entries = [
    { seq: 1, gate: 'p4', data: { model: 'cheap', category: '__proto__', firstPass: true } },
    { seq: 2, gate: 'p4', data: { model: 'cheap', category: '__proto__', firstPass: true } },
    { seq: 3, gate: 'p4', data: { model: 'cheap', category: '__proto__', firstPass: true } },
    { seq: 4, gate: 'p4', data: { model: '__proto__', category: 'bug', firstPass: true } },
    { seq: 5, gate: 'p4', data: { model: '__proto__', category: '__proto__', firstPass: false } },
    { seq: 6, gate: 'p4', data: { model: 'toString', category: 'constructor', firstPass: true } },
    { seq: 7, gate: 'p4', data: { model: 'prototype', category: 'valueOf', firstPass: false } },
  ];

  const priors = buildPriors(entries);

  assert.equal(({}).cheap, undefined, 'Object.prototype.cheap must remain undefined');
  assert.equal(({}).n, undefined, 'Object.prototype.n must remain undefined');
  assert.equal(({}).passes, undefined, 'Object.prototype.passes must remain undefined');
  assert.equal(Object.prototype.toString.n, undefined, 'Object.prototype.toString must not be mutated');
  assert.equal(Object.hasOwn(priors.global, '__proto__'), true);
  assert.equal(priors.global['__proto__'].n, 2);
  assert.equal(priors.global['__proto__'].passes, 1);
  assert.equal(priors.global.toString.n, 1);
  assert.equal(Object.hasOwn(priors.byCategory, '__proto__'), true);
  assert.equal(priors.byCategory['__proto__'].cheap.n, 3);
  assert.equal(bestTierFromPriors(priors, '__proto__'), 'cheap');
  assert.equal(bestTierFromPriors({ global: {}, byCategory: {} }, 'toString'), 'mid');
  assert.equal(bestTierFromPriors({ global: {}, byCategory: {} }, '__proto__'), 'mid');
});

