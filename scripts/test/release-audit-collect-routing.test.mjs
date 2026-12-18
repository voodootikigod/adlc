import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ESCALATE_LABELS,
  ISSUE_EXCERPT,
  SWEEP_BATCH_SIZE,
  assemble,
  globPrefix,
  isEscalated,
  linkedIssueNumbers,
  routeIssue,
  routeIssues,
  stripBody,
  sweepBatches,
  unitForPath,
  workflowArgs,
} from '../lib/release-audit-collect-routing.mjs';

const UNITS = [
  { id: 'pkg:core', dir: 'packages/core', slug: 'core', name: '@adlc/core', manifest: null },
  { id: 'pkg:core-ext', dir: 'packages/core-ext', slug: 'core-ext', name: '@adlc/core-ext', manifest: null },
  { id: 'plugin:adlc-pi', dir: 'plugins/adlc-pi', slug: 'adlc-pi', name: '@adlc/pi', manifest: null },
];

test('unitForPath prefers longest directory match and normalizes slashes', () => {
  assert.equal(unitForPath('./packages\\core-ext\\lib\\a.mjs', UNITS), 'pkg:core-ext');
  assert.equal(unitForPath('packages/core/index.mjs', UNITS), 'pkg:core');
  assert.equal(unitForPath('scripts/foo.mjs', UNITS), null);
});

test('globPrefix, linkedIssueNumbers, and isEscalated handle edge cases cleanly', () => {
  assert.equal(globPrefix('packages/core/**/*.mjs'), 'packages/core');
  assert.equal(globPrefix('*.mjs'), '');
  assert.equal(globPrefix('packages/core/index.mjs'), 'packages/core/index.mjs');
  assert.deepEqual(
    linkedIssueNumbers('See https://github.com/org/repo/issues/12 and https://github.com/org/repo/issues/12 and https://github.com/org/repo/issues/99'),
    [12, 99]
  );
  assert.equal(isEscalated({ labels: [{ name: 'security' }] }), true);
  assert.equal(isEscalated({ labels: ['P0-critical'] }), true);
  assert.equal(isEscalated({ labels: ['docs'] }), false);
  assert.ok(ESCALATE_LABELS.has('P1-high'));
});

test('routeIssue enforces 4-tier evidence precedence and refuses ambiguous claims', () => {
  assert.deepEqual(routeIssue({ number: 1, title: 'Fix packages/core/a.mjs' }, UNITS), { unit: 'pkg:core', via: 'path-mention' });
  const tickets = new Map([[2, [{ scope: ['plugins/adlc-pi/**'] }]]]);
  assert.deepEqual(routeIssue({ number: 2, title: 'Ticket linked' }, UNITS, tickets), { unit: 'plugin:adlc-pi', via: 'ticket-scope' });
  assert.deepEqual(routeIssue({ number: 3, title: 'Bug in @adlc/core' }, UNITS), { unit: 'pkg:core', via: 'package-name' });
  assert.deepEqual(routeIssue({ number: 4, title: 'Labelled', labels: ['area:core'] }, UNITS), { unit: 'pkg:core', via: 'area-label' });
  assert.deepEqual(routeIssue({ number: 5, title: 'packages/core and plugins/adlc-pi' }, UNITS), { unit: null, via: 'ambiguous-path' });
  const ambigTickets = new Map([[6, [{ scope: ['packages/core/**', 'plugins/adlc-pi/**'] }]]]);
  assert.deepEqual(routeIssue({ number: 6, title: 'Ambiguous ticket' }, UNITS, ambigTickets), { unit: null, via: 'ambiguous-ticket-scope' });
  assert.deepEqual(routeIssue({ number: 7, title: 'Unrelated' }, UNITS), { unit: null, via: 'unrouted' });
});

test('sweepBatches deduplicates, sorts numerically, and preserves non-empty batch invariant', () => {
  assert.deepEqual(sweepBatches([], []), [[]]);
  const batches = sweepBatches(
    [{ number: 10 }, { number: 2 }],
    [{ number: 2 }, { number: 5 }],
    2
  );
  assert.deepEqual(batches, [[{ number: 2 }, { number: 5 }], [{ number: 10 }]]);
  assert.equal(SWEEP_BATCH_SIZE, 12);
});

test('stripBody, routeIssues, assemble, and workflowArgs project audit documents accurately', () => {
  const long = stripBody({ number: 1, title: 't', body: 'a'.repeat(ISSUE_EXCERPT + 50) });
  assert.equal(long.body, undefined);
  assert.equal(long.excerpt.length, ISSUE_EXCERPT + 1);

  const issues = [
    { number: 1, title: 'Fix packages/core/a.mjs', body: 'details', labels: ['security'] },
    { number: 2, title: 'General question', body: 'hello', labels: [] },
  ];
  const routed = routeIssues(issues, UNITS);
  assert.equal(routed.byUnit.get('pkg:core').length, 1);
  assert.equal(routed.unmapped.length, 1);
  assert.equal(routed.escalated.length, 1);

  const doc = assemble({
    version: '1.14.0',
    since: 'v1.13.0',
    units: [{ ...UNITS[0], fileCount: 3, bytes: 100, files: ['a.mjs'] }],
    issues,
    routed,
    probeResults: { versionDrift: [], publishMetadata: [], hostDiscoveryNearMisses: [] },
    churn: new Map([['pkg:core', { commits: 1 }]]),
    issuesUnconsultable: null,
  });
  doc.currentVersion = '1.13.0';
  doc.filtered = true;
  assert.equal(doc.schema, 'release-audit-input/1');
  assert.equal(doc.issues.routed, 1);

  const projected = workflowArgs(doc);
  assert.equal(projected.filtered, true);
  assert.equal(projected.units[0].files, undefined);
  assert.equal(projected.units[0].issues[0].excerpt, undefined);
  assert.equal(projected.issues.sweepBatches[0][0].excerpt, undefined);
});
