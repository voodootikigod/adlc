// Tests for lib/prompts.mjs — pure functions, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TICKET_BODY_CAP,
  effectiveTicketBodyCap,
  buildSpecReaderPrompt,
  buildDivergencePrompt,
  buildEdgePrompt,
  buildRouteAnswerPrompt,
  buildRouteJudgePrompt,
} from '../../lib/parallax/prompts.mjs';

test('buildSpecReaderPrompt: includes the request text', () => {
  const prompt = buildSpecReaderPrompt('Add a search feature to the homepage');
  assert.ok(prompt.includes('Add a search feature to the homepage'));
  assert.ok(prompt.includes('spec'));
  assert.ok(prompt.includes('assumptions'));
  assert.ok(prompt.includes('decisions'));
  assert.ok(prompt.includes('do NOT ask questions'));
});

test('buildSpecReaderPrompt: instructs to commit to ONE reading', () => {
  const prompt = buildSpecReaderPrompt('some request');
  assert.ok(prompt.includes('ONE reading'));
});

test('buildSpecReaderPrompt: requests JSON output', () => {
  const prompt = buildSpecReaderPrompt('some request');
  assert.ok(prompt.includes('Output JSON'));
});

test('buildDivergencePrompt: includes all readings', () => {
  const readings = [
    { spec: 'Spec A', assumptions: [], decisions: [] },
    { spec: 'Spec B', assumptions: [], decisions: [] },
  ];
  const prompt = buildDivergencePrompt(readings);
  assert.ok(prompt.includes('Reading 1'));
  assert.ok(prompt.includes('Reading 2'));
  assert.ok(prompt.includes('Spec A'));
  assert.ok(prompt.includes('Spec B'));
});

test('buildDivergencePrompt: mentions agreements and divergences', () => {
  const readings = [
    { spec: 'A', assumptions: [], decisions: [] },
    { spec: 'B', assumptions: [], decisions: [] },
  ];
  const prompt = buildDivergencePrompt(readings);
  assert.ok(prompt.includes('agreements'));
  assert.ok(prompt.includes('divergences'));
});

test('buildDivergencePrompt: count appears in prompt', () => {
  const readings = [
    { spec: 'A', assumptions: [], decisions: [] },
    { spec: 'B', assumptions: [], decisions: [] },
    { spec: 'C', assumptions: [], decisions: [] },
  ];
  const prompt = buildDivergencePrompt(readings);
  assert.ok(prompt.includes('3 independent readings'));
});

test('buildEdgePrompt: includes both ticket IDs and titles', () => {
  const ticketA = { id: 'T1', title: 'Auth Service', body: 'Build the auth service' };
  const ticketB = { id: 'T2', title: 'API Gateway', body: 'Route requests through the API' };
  const prompt = buildEdgePrompt(ticketA, ticketB);
  assert.ok(prompt.includes('T1'));
  assert.ok(prompt.includes('Auth Service'));
  assert.ok(prompt.includes('T2'));
  assert.ok(prompt.includes('API Gateway'));
  assert.ok(prompt.includes('Build the auth service'));
  assert.ok(prompt.includes('Route requests through the API'));
});

test('buildEdgePrompt: handles missing body gracefully', () => {
  const ticketA = { id: 'T1', title: 'Auth', body: undefined };
  const ticketB = { id: 'T2', title: 'Gate', body: null };
  const prompt = buildEdgePrompt(ticketA, ticketB);
  assert.ok(prompt.includes('(no body)'));
});

test('buildEdgePrompt: requests interface/contract output', () => {
  const ticketA = { id: 'T1', title: 'A', body: 'body A' };
  const ticketB = { id: 'T2', title: 'B', body: 'body B' };
  const prompt = buildEdgePrompt(ticketA, ticketB);
  assert.ok(prompt.includes('interface/contract'));
  assert.ok(prompt.includes('function signatures'));
});

test('buildRouteAnswerPrompt: includes the question', () => {
  const prompt = buildRouteAnswerPrompt('What is the retry policy?', []);
  assert.ok(prompt.includes('What is the retry policy?'));
  assert.ok(prompt.includes('commit to one answer'));
});

test('buildRouteAnswerPrompt: includes context file contents', () => {
  const contextFiles = [
    { path: 'spec.md', content: 'retry 3 times with exponential backoff' },
  ];
  const prompt = buildRouteAnswerPrompt('What is the retry policy?', contextFiles);
  assert.ok(prompt.includes('=== spec.md (38 chars, 1 lines) ==='));
  assert.ok(prompt.includes('retry 3 times with exponential backoff'));
});

test('buildRouteAnswerPrompt: no context = no context section', () => {
  const prompt = buildRouteAnswerPrompt('What is the retry policy?', []);
  assert.ok(!prompt.includes('==='));
});

// ── context capping (issue #280) ────────────────────────────────────────────

test('buildRouteAnswerPrompt: an oversized context file is capped to the default (6000 chars) and marked truncated in-prompt', () => {
  const bigContent = 'x'.repeat(20_000);
  const contextFiles = [{ path: 'big.mjs', content: bigContent }];
  const prompt = buildRouteAnswerPrompt('question', contextFiles);

  assert.ok(prompt.length < bigContent.length, 'the whole prompt must be smaller than the raw oversized file');
  assert.match(prompt, /showing last 6000 chars only/);
  // Exactly 6000 x's should appear in the embedded block, not the full 20,000.
  const embedded = prompt.match(/big\.mjs[^\n]*\n(x+)/)[1];
  assert.equal(embedded.length, 6000);
});

test('buildRouteAnswerPrompt: a file within the cap is shown whole and NOT marked truncated', () => {
  const content = 'small content';
  const contextFiles = [{ path: 'small.mjs', content }];
  const prompt = buildRouteAnswerPrompt('question', contextFiles);

  assert.ok(prompt.includes(content));
  assert.ok(!prompt.includes('truncated'));
});

test('buildRouteAnswerPrompt: every file block states its real char and line count', () => {
  const content = 'line one\nline two\nline three';
  const contextFiles = [{ path: 'f.mjs', content }];
  const prompt = buildRouteAnswerPrompt('question', contextFiles);
  assert.match(prompt, /f\.mjs \(28 chars, 3 lines\)/);
});

test('buildRouteAnswerPrompt: --context-cap override applies a different cap', () => {
  const content = 'y'.repeat(1000);
  const contextFiles = [{ path: 'f.mjs', content }];
  const prompt = buildRouteAnswerPrompt('question', contextFiles, { contextCap: 100 });

  assert.match(prompt, /showing last 100 chars only/);
  const embedded = prompt.match(/f\.mjs[^\n]*\n(y+)/)[1];
  assert.equal(embedded.length, 100);
});

test('buildRouteAnswerPrompt: keeps the TAIL of an oversized file (the relevant answer is more likely near the end of a long doc)', () => {
  const content = `${'PREFIX_NOISE'.repeat(1000)}RELEVANT_ANSWER_HERE`;
  const contextFiles = [{ path: 'f.mjs', content }];
  const prompt = buildRouteAnswerPrompt('question', contextFiles, { contextCap: 50 });
  assert.match(prompt, /RELEVANT_ANSWER_HERE/);
});

test('AC: parallax route prompts contain no direct un-capped f.content join (grep-style source assertion)', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const source = readFileSync(fileURLToPath(new URL('../../lib/parallax/prompts.mjs', import.meta.url)), 'utf8');
  assert.ok(
    !/f\.content\}/.test(source) && !/\$\{f\.content\}/.test(source),
    'prompts.mjs must not embed f.content directly without going through tail()/the cap'
  );
});

test('buildRouteJudgePrompt: includes all answers', () => {
  const answers = ['PostgreSQL is recommended', 'Use PostgreSQL', 'SQLite for testing'];
  const prompt = buildRouteJudgePrompt('Which DB?', answers);
  assert.ok(prompt.includes('PostgreSQL is recommended'));
  assert.ok(prompt.includes('Use PostgreSQL'));
  assert.ok(prompt.includes('SQLite for testing'));
  assert.ok(prompt.includes('Which DB?'));
});

test('buildRouteJudgePrompt: asks for equivalent/answer/variants JSON', () => {
  const prompt = buildRouteJudgePrompt('Q?', ['A1', 'A2']);
  assert.ok(prompt.includes('"equivalent"'));
  assert.ok(prompt.includes('"answer"'));
  assert.ok(prompt.includes('"variants"'));
});

// #1007: the contract between two adjacent tickets is implied by what each one
// states UP FRONT. Tail truncation handed the reader the trailing detail of
// each body and dropped the interface requirements at the top.
test('buildEdgePrompt keeps the OPENING of an over-cap ticket body', () => {
  const big = (id) => ({
    id,
    title: `Ticket ${id}`,
    body: `INTERFACE_CONTRACT_${id} ${'q'.repeat(65_000)} TRAILING_${id}`,
  });
  const prompt = buildEdgePrompt(big('A'), big('B'));

  for (const id of ['A', 'B']) {
    const m = new RegExp(`<<UNTRUSTED:ticket-${id}-body[^\\n]*\\n([\\s\\S]*?)\\n<<END:ticket-${id}-body`).exec(prompt);
    assert.ok(m, `ticket ${id}'s body is fenced`);
    assert.ok(m[1].startsWith(`INTERFACE_CONTRACT_${id}`), `ticket ${id} keeps its opening contract`);
    assert.ok(!m[1].includes(`TRAILING_${id}`), `ticket ${id} drops its trailing detail instead`);
  }
  assert.match(prompt, /truncated, showing first 64000 of \d+ chars/);
});

// #1196: edge-mode ticket body cap matches coldstart's TICKET_TEXT_MAX_CHARS = 64,000.
test('TICKET_BODY_CAP is 64000 and effectiveTicketBodyCap validates positive integer overrides (#1196)', () => {
  assert.equal(TICKET_BODY_CAP, 64_000);
  assert.equal(effectiveTicketBodyCap(), 64_000);
  assert.equal(effectiveTicketBodyCap(undefined), 64_000);
  assert.equal(effectiveTicketBodyCap(1), 1);
  assert.equal(effectiveTicketBodyCap(1000), 1000);
  for (const invalid of [0, -5, NaN, 1.5, null, '8000', Infinity]) {
    assert.equal(effectiveTicketBodyCap(invalid), 64_000, `invalid cap ${String(invalid)} must fall back to 64000`);
  }
});

test('buildEdgePrompt includes a 12000-char ticket body (> old 8000 cap, <= 64000) in full without truncation (#1196)', () => {
  const bodyA = `OPENING_A_${'m'.repeat(12_000)}_CLOSING_A`;
  const bodyB = `OPENING_B_${'n'.repeat(12_000)}_CLOSING_B`;
  const prompt = buildEdgePrompt(
    { id: 'T1', title: 'Ticket 1', body: bodyA },
    { id: 'T2', title: 'Ticket 2', body: bodyB },
  );
  assert.ok(!prompt.includes('truncated'), '12,000-char ticket body must not be truncated under the 64,000 cap');
  assert.ok(prompt.includes('OPENING_A_') && prompt.includes('_CLOSING_A'));
  assert.ok(prompt.includes('OPENING_B_') && prompt.includes('_CLOSING_B'));
});

test('buildEdgePrompt honors a positive-integer bodyCap override and falls back to 64000 when invalid (#1196)', () => {
  const ticketA = { id: 'T1', title: 'A', body: `HEAD_A_${'x'.repeat(1000)}_TAIL_A` };
  const ticketB = { id: 'T2', title: 'B', body: 'short B' };

  const capped = buildEdgePrompt(ticketA, ticketB, { bodyCap: 500 });
  assert.match(capped, /truncated, showing first 500 of \d+ chars/);
  assert.ok(capped.includes('HEAD_A_'));
  assert.ok(!capped.includes('_TAIL_A'));

  const fallback = buildEdgePrompt(ticketA, ticketB, { bodyCap: 0 });
  assert.ok(!fallback.includes('truncated'));
  assert.ok(fallback.includes('_TAIL_A'));
});
