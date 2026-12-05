import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canDeferFinding, findingIdentity } from '../lib/finding-identity.mjs';

test('findingIdentity includes severity by default so severity downgrades cannot alias higher-severity findings', () => {
  const high = {
    id: 'F1',
    file: 'src/auth.mjs',
    line_start: 10,
    line_end: 20,
    category: 'security',
    severity: 'high',
    claim: 'missing signature check',
    evidence: 'line 12 skips verify()',
  };
  const downgraded = { ...high, severity: 'low' };

  const idHigh = findingIdentity(high);
  const idLow = findingIdentity(downgraded);
  assert.equal(typeof idHigh, 'string');
  assert.equal(idHigh.length, 64);
  assert.notEqual(idHigh, idLow, 'downgrading severity must produce a distinct identity');

  // Same fields + same severity produce identical hash regardless of key order or extra metadata
  const reordered = {
    evidence: high.evidence,
    claim: high.claim,
    severity: 'high',
    category: high.category,
    line_end: high.line_end,
    line_start: high.line_start,
    file: high.file,
    id: high.id,
    verified_status: 'killed',
  };
  assert.equal(findingIdentity(reordered), idHigh);

  // Diagnostic mode excluding severity links the two for downgrade detection
  assert.equal(
    findingIdentity(high, { includeSeverity: false }),
    findingIdentity(downgraded, { includeSeverity: false }),
  );
});

test('findingIdentity returns null on non-objects and arrays', () => {
  for (const bad of [null, undefined, 'finding', 42, true, []]) {
    assert.equal(findingIdentity(bad), null);
  }
});

test('canDeferFinding fails closed unless BOTH openSeverity and nextSeverity are low', () => {
  assert.equal(canDeferFinding('low', 'low'), true);
  assert.equal(canDeferFinding('LOW', ' low '), true);

  for (const [openSev, nextSev] of [
    ['high', 'low'],
    ['critical', 'low'],
    ['medium', 'low'],
    ['low', 'high'],
    ['low', 'medium'],
    ['low', ''],
    ['', 'low'],
    [null, 'low'],
    ['low', undefined],
    [undefined, undefined],
    [123, 'low'],
  ]) {
    assert.equal(
      canDeferFinding(openSev, nextSev),
      false,
      `canDeferFinding(${JSON.stringify(openSev)}, ${JSON.stringify(nextSev)}) must be false`,
    );
  }
});
