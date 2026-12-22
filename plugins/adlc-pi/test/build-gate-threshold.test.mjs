import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBuildGate, DEFAULT_CONTEXT_PERCENT_THRESHOLD } from '../lib/build-gate.mjs';

const highRiskTicket = { id: 'T-PI-1', risk: 'high', scope: ['src/**'], rails: [] };

test('ADLC_BUILD_GATE_CONTEXT_PCT rejects invalid values and falls back to default 80', () => {
  assert.equal(DEFAULT_CONTEXT_PERCENT_THRESHOLD, 80);

  for (const raw of ['', '   ', 'abc', '-5', '0', '105', 'NaN', 'Infinity', '-Infinity']) {
    const at79 = checkBuildGate({
      ticket: highRiskTicket,
      usage: { percent: 79, tokens: 100 },
      compacted: false,
      env: { ADLC_BUILD_GATE_CONTEXT_PCT: raw },
    });
    assert.equal(at79.decision, 'allow', `raw=${JSON.stringify(raw)} should fall back to 80 (allow at 79%)`);

    const at80 = checkBuildGate({
      ticket: highRiskTicket,
      usage: { percent: 80, tokens: 100 },
      compacted: false,
      env: { ADLC_BUILD_GATE_CONTEXT_PCT: raw },
    });
    assert.equal(at80.decision, 'deny', `raw=${JSON.stringify(raw)} should fall back to 80 (deny at 80%)`);
  }
});

test('ADLC_BUILD_GATE_CONTEXT_PCT accepts valid trimmed values in (0, 100]', () => {
  const allow74 = checkBuildGate({
    ticket: highRiskTicket,
    usage: { percent: 74, tokens: 100 },
    compacted: false,
    env: { ADLC_BUILD_GATE_CONTEXT_PCT: ' 75 ' },
  });
  assert.equal(allow74.decision, 'allow');

  const deny75 = checkBuildGate({
    ticket: highRiskTicket,
    usage: { percent: 75, tokens: 100 },
    compacted: false,
    env: { ADLC_BUILD_GATE_CONTEXT_PCT: ' 75 ' },
  });
  assert.equal(deny75.decision, 'deny');

  const allow99At100 = checkBuildGate({
    ticket: highRiskTicket,
    usage: { percent: 99, tokens: 100 },
    compacted: false,
    env: { ADLC_BUILD_GATE_CONTEXT_PCT: '100' },
  });
  assert.equal(allow99At100.decision, 'allow');

  const deny100At100 = checkBuildGate({
    ticket: highRiskTicket,
    usage: { percent: 100, tokens: 100 },
    compacted: false,
    env: { ADLC_BUILD_GATE_CONTEXT_PCT: '100' },
  });
  assert.equal(deny100At100.decision, 'deny');
});
