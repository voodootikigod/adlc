import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assignTicket } from '../lib/assign.mjs';
import { createDensityContext } from '../lib/density.mjs';
import { buildPriors, modelToTier } from '../lib/priors.mjs';

describe('@adlc/model-router mutation kills', () => {
  it('assignTicket honors fractional positive budget between 0 and 1', () => {
    const res = assignTicket(
      { id: 'T-1', category: 'bugfix', budget: 0.5, scope: ['src/**'], rails: [] },
      {},
      null,
    );
    assert.equal(res.budget, 0.5);
  });

  it('createDensityContext exposes a Map assertionCache', () => {
    const ctx = createDensityContext('.');
    assert.equal(ctx.assertionCache instanceof Map, true);
  });

  it('modelToTier recognizes frontier tier and buildPriors includes p4 entries', () => {
    assert.equal(modelToTier('frontier'), 'frontier');
    const priors = buildPriors([
      { gate: 'p4', seq: 0, data: { tier: 'frontier', firstPass: true } },
    ]);
    assert.equal(priors.global.frontier.n, 1);
  });
});
