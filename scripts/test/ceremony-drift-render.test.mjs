import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LABEL,
  MARKER,
  MAX_BODY,
  isRenderableHash,
  isRenderableRef,
  renderIssueBody,
  renderIssueTitle,
  resolveDriftBaseRef,
  reviewCommand,
} from '../lib/ceremony-drift-render.mjs';

test('ref and hash allowlists accept valid values and reject shell metacharacters', () => {
  assert.equal(isRenderableRef('origin/main'), true);
  assert.equal(isRenderableRef('HEAD'), true);
  assert.equal(isRenderableRef('main; rm -rf /'), false);
  assert.equal(isRenderableRef('HEAD~1'), false);
  assert.equal(isRenderableRef('a'.repeat(257)), false);

  assert.equal(isRenderableHash('a'.repeat(64)), true);
  assert.equal(isRenderableHash('g'.repeat(64)), false);
  assert.equal(isRenderableHash('a'.repeat(63)), false);
});

test('resolveDriftBaseRef and reviewCommand sanitize unsafe refs', () => {
  assert.equal(resolveDriftBaseRef({}), 'origin/main');
  assert.equal(resolveDriftBaseRef({ BASE_REF: 'HEAD' }), 'HEAD');
  assert.match(reviewCommand('HEAD'), /--base-ref HEAD --infer-scope/);
  assert.match(reviewCommand('bad;ref'), /--base-ref UNRENDERABLE-BASE-REF --infer-scope/);
});

test('renderIssueTitle handles singular and plural counts', () => {
  assert.equal(renderIssueTitle([{}]), 'Ticket ceremony drift: 1 shipped ticket awaiting completion');
  assert.equal(renderIssueTitle([{}, {}]), 'Ticket ceremony drift: 2 shipped tickets awaiting completion');
  assert.equal(LABEL, 'ceremony-drift');
});

test('renderIssueBody partitions active, explicit-done, unconfirmed, unsafe-id, manual, and clamps oversized bodies', () => {
  const hash = 'b'.repeat(64);
  const body = renderIssueBody(
    [
      { id: 'T-ACT', blocker: 'rails-freeze', reason: 'explicit status: "done"', rails: ['a.mjs'] },
      { id: 'T-DONE', blocker: 'rails-freeze', reason: 'explicit status: "done"', rails: ['b.mjs'], ticketHash: hash },
      { id: 'T;evil', blocker: 'rails-freeze', reason: 'explicit status: "done"', rails: ['c.mjs'] },
      { id: 'T-INF', blocker: 'rails-freeze', reason: 'inferred: scope exists', rails: ['d.mjs'] },
      { id: 'T-MAN', blocker: 'preexisting-completed-field', reason: 'completed: false', rails: [] },
    ],
    { activeTicketId: 'T-ACT', baseRef: 'HEAD' }
  );
  assert.ok(body.startsWith(MARKER));
  assert.match(body, /Currently active — do NOT complete \(1\)/);
  assert.match(body, /Explicitly done \(2\)/);
  assert.match(body, /Needs confirmation before completing \(1\)/);
  assert.match(body, /Needs a manual decision \(1\)/);
  assert.match(body, new RegExp(`adlc ticket complete T-DONE --expect ${hash} --write --authorize --json`));
  assert.doesNotMatch(body, /adlc ticket complete T;evil/);
  assert.match(body, /1 confirmed ticket\(s\) have an id that cannot be safely/);

  const huge = Array.from({ length: 400 }, (_, i) => ({
    id: `T-${String(i).padStart(4, '0')}`,
    blocker: 'rails-freeze',
    reason: 'inferred: ' + 'x'.repeat(180),
    rails: Array.from({ length: 30 }, (_, j) => `packages/p${i}/f${j}.mjs`),
  }));
  const clamped = renderIssueBody(huge, { baseRef: 'HEAD' });
  assert.ok(clamped.length <= MAX_BODY);
  assert.ok(clamped.startsWith(MARKER));
  assert.match(clamped, /This issue was truncated/);
});
