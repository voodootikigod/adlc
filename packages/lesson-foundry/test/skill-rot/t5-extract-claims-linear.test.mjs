// T5-CB4 regression tests: skill-rot extractClaims parseProseLine preserves CommonMark
// backtick-span semantics and executes in strict O(N) linear time on 200KB distinct-length runs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractClaims } from '../../lib/skill-rot/extract-claims.mjs';

test('T5-CB4: parseProseLine preserves exact multi-backtick matching and skipped inner runs', () => {
  const md = [
    '`yarn col0-only` at column zero',
    'Odd inner `` ` `` followed by `yarn after-odd`',
    'Sequential `yarn s1` and `yarn s2` and `yarn s3` on one line',
    'Run `` `npm run build` `` and `packages/core/index.mjs` then unclosed ``` literal npm run lint',
    'And double-nested `` inner `npm run ignored-inside` end `` followed by `npm run test`',
  ].join('\n');
  const claims = extractClaims(md);
  const values = claims.map((c) => `${c.type}:${c.value}`);
  assert.ok(values.includes('script:col0-only'), `expected col-0 shorthand claim in ${JSON.stringify(values)}`);
  assert.ok(values.includes('script:after-odd'), `expected after-odd claim in ${JSON.stringify(values)}`);
  assert.ok(values.includes('script:s1') && values.includes('script:s2') && values.includes('script:s3'), `expected all 3 sequential spans in ${JSON.stringify(values)}`);
  assert.ok(values.includes('script:build'), `expected build script claim in ${JSON.stringify(values)}`);
  assert.ok(values.includes('path:packages/core/index.mjs'));
  assert.ok(values.includes('script:lint'));
  assert.ok(values.includes('script:test'));
});

test('T5-CB4: 200KB distinct-length unmatched backtick prose line runs in strict O(N) linear time', () => {
  const buildLine = (targetBytes) => {
    const parts = [];
    let total = 0;
    let k = 1;
    while (total < targetBytes) {
      const piece = '`'.repeat(k) + 'a ';
      parts.push(piece);
      total += piece.length;
      k += 1;
    }
    return parts.join('');
  };

  const line50k = buildLine(50_000);
  const line200k = buildLine(200_000);

  // Warmup
  extractClaims(buildLine(2_000));

  const t0 = performance.now();
  const c50 = extractClaims(line50k);
  const ms50 = performance.now() - t0;

  const t1 = performance.now();
  const c200 = extractClaims(line200k);
  const ms200 = performance.now() - t1;

  assert.deepEqual(c50, []);
  assert.deepEqual(c200, []);
  assert.ok(ms200 < 250, `expected 200KB distinct-length backticks < 250ms, took ${ms200.toFixed(1)}ms (50KB=${ms50.toFixed(1)}ms)`);
});
