import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MARKER } from '../lib/ceremony-drift-render.mjs';
import {
  decideAction,
  normalizeActorLogin,
  selectTrackingIssue,
} from '../lib/ceremony-drift-select.mjs';

test('normalizeActorLogin collapses REST, GraphQL app/, and bare bot forms', () => {
  assert.equal(normalizeActorLogin('github-actions[bot]'), 'github-actions');
  assert.equal(normalizeActorLogin('app/github-actions'), 'github-actions');
  assert.equal(normalizeActorLogin('  GitHub-Actions  '), 'github-actions');
  assert.equal(normalizeActorLogin(null), '');
});

test('selectTrackingIssue filters by marker, enforces managed-author bot evidence, and fails closed on duplicates', () => {
  const botIssue = { number: 10, body: `${MARKER}\nhi`, author: { login: 'app/github-actions', is_bot: true } };
  const humanImpostor = { number: 11, body: `${MARKER}\nhi`, author: { login: 'github-actions', is_bot: false } };
  const exactMachine = { number: 12, body: `${MARKER}\nhi`, author: { login: 'release-bot', is_bot: false } };

  assert.equal(selectTrackingIssue([humanImpostor, botIssue], { authors: ['github-actions[bot]'] })?.number, 10);
  assert.equal(selectTrackingIssue([humanImpostor], { authors: ['github-actions[bot]'] }), null);
  assert.equal(selectTrackingIssue([exactMachine], { authors: ['release-bot'] })?.number, 12);
  assert.equal(selectTrackingIssue([{ number: 20, body: 'edited', author: { login: 'app/github-actions', is_bot: true } }], { authors: ['github-actions[bot]'], requireMarker: false })?.number, 20);

  assert.throws(
    () => selectTrackingIssue([botIssue, { ...botIssue, number: 15 }], { authors: ['github-actions[bot]'] }),
    /ambiguous tracking issue/
  );
});

test('decideAction chooses noop, close, open, and update accurately', () => {
  assert.deepEqual(decideAction({ drift: [], existingIssue: null }), { action: 'noop' });
  assert.deepEqual(decideAction({ drift: [], existingIssue: { number: 7, title: 'x', body: 'y' } }), { action: 'close', number: 7 });

  const drift = [{ id: 'T1', blocker: 'rails-freeze', reason: 'explicit status: "done"', rails: ['a.mjs'] }];
  const opened = decideAction({ drift, existingIssue: null });
  assert.equal(opened.action, 'open');

  assert.deepEqual(
    decideAction({ drift, existingIssue: { number: 7, title: opened.title, body: opened.body } }),
    { action: 'noop' }
  );
  const updated = decideAction({ drift, existingIssue: { number: 7, title: 'stale', body: opened.body } });
  assert.equal(updated.action, 'update');
  assert.equal(updated.number, 7);
});
