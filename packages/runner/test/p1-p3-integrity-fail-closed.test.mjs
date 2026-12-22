import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hollowTestIntegrityErrors, railAuditIntegrityErrors } from '../lib/p1-p3-integrity.mjs';

test('railAuditIntegrityErrors fails closed when pass flags are missing, false, or non-boolean', () => {
  assert.deepEqual(railAuditIntegrityErrors([], 'T1', undefined), []);

  for (const entry of [
    { gate: 'rail-audit', ticket: 'T1' },
    { gate: 'rail-audit', ticket: 'T1', data: {} },
    { gate: 'rail-audit', ticket: 'T1', data: { violations: [] } },
    { gate: 'rail-audit', ticket: 'T1', data: { ok: 'true' } },
    { gate: 'rail-audit', ticket: 'T1', data: { ok: true, passed: 'yes' } },
    { gate: 'rail-audit', ticket: 'T1', data: { ok: true, pass: 1 } },
    { gate: 'rail-audit', ticket: 'T1', ok: null, data: { ok: true } },
    { gate: 'rail-audit', ticket: 'T1', data: { ok: false } },
    { gate: 'rail-audit', ticket: 'T1', passed: false, data: { ok: true } },
    { gate: 'rail-audit', ticket: 'T1', data: { ok: true, violations: [{ reason: 'bad' }] } },
  ]) {
    const errors = railAuditIntegrityErrors([entry], 'T1', undefined);
    assert.equal(errors.length, 1, `expected failure for ${JSON.stringify(entry)}`);
    assert.match(errors[0], /rail-audit/);
  }

  for (const okEntry of [
    { gate: 'rail-audit', ticket: 'T1', data: { ok: true } },
    { gate: 'rail-audit', ticket: 'T1', data: { passed: true, violations: [] } },
    { gate: 'rail-audit', ticket: 'T1', pass: true, data: {} },
  ]) {
    assert.deepEqual(railAuditIntegrityErrors([okEntry], 'T1', undefined), []);
  }
});

test('hollowTestIntegrityErrors fails closed on missing, non-numeric, negative, or non-finite survived counts', () => {
  assert.deepEqual(hollowTestIntegrityErrors([], 'T1', undefined), []);

  for (const entry of [
    { gate: 'hollow-test', ticket: 'T1' },
    { gate: 'hollow-test', ticket: 'T1', data: {} },
    { gate: 'hollow-test', ticket: 'T1', data: { survived: '0' } },
    { gate: 'hollow-test', ticket: 'T1', data: { survived: null } },
    { gate: 'hollow-test', ticket: 'T1', data: { survived: Number.NaN } },
    { gate: 'hollow-test', ticket: 'T1', data: { survived: Number.POSITIVE_INFINITY } },
    { gate: 'hollow-test', ticket: 'T1', data: { survived: -1 } },
    { gate: 'hollow-test', ticket: 'T1', data: { summary: { survived: '2' } } },
  ]) {
    assert.deepEqual(
      hollowTestIntegrityErrors([entry], 'T1', undefined),
      ['hollow-test entry is missing a valid numeric survived count'],
      `expected missing/invalid error for ${JSON.stringify(entry)}`,
    );
  }

  assert.deepEqual(
    hollowTestIntegrityErrors([{ gate: 'hollow-test', ticket: 'T1', data: { survived: 2 } }], 'T1', undefined),
    ['hollow-test recorded 2 surviving mutant(s)'],
  );
  assert.deepEqual(
    hollowTestIntegrityErrors([{ gate: 'hollow-test', ticket: 'T1', data: { summary: { survived: 3 } } }], 'T1', undefined),
    ['hollow-test recorded 3 surviving mutant(s)'],
  );
  assert.deepEqual(
    hollowTestIntegrityErrors([{ gate: 'hollow-test', ticket: 'T1', survived: 0 }], 'T1', undefined),
    [],
  );
  assert.deepEqual(
    hollowTestIntegrityErrors([{ gate: 'hollow-test', ticket: 'T1', data: { survived: 0 } }], 'T1', undefined),
    [],
  );
  assert.deepEqual(
    hollowTestIntegrityErrors([{ gate: 'hollow-test', ticket: 'T1', data: { summary: { survived: 0 } } }], 'T1', undefined),
    [],
  );
});
