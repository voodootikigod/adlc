import test from 'node:test';
import assert from 'node:assert/strict';
import { checkProviderIndependence } from '../lib/judge.mjs';

test('checkProviderIndependence maps claude-cli, codex, codex-cli, and disambiguated agy to canonical vendor families', () => {
  assert.equal(checkProviderIndependence('claude-cli', 'anthropic').same, true);
  assert.equal(checkProviderIndependence('claude-cli', 'claude').same, true);
  assert.equal(checkProviderIndependence('codex', 'openai').same, true);
  assert.equal(checkProviderIndependence('codex-cli', 'openai').same, true);
  assert.equal(checkProviderIndependence('codex-cli', 'gpt').same, true);
  assert.equal(checkProviderIndependence('claude-cli', 'codex-cli').same, false);

  // Bare multi-family router fails closed against every concrete provider.
  for (const concrete of ['gemini', 'google', 'anthropic', 'codex-cli']) {
    const res = checkProviderIndependence('agy', concrete);
    assert.equal(res.same, true, `bare agy vs ${concrete} must fail closed`);
    assert.equal(res.ambiguous, true, `bare agy vs ${concrete} must mark ambiguous`);
  }

  // Disambiguated multi-family specs resolve to their underlying vendor family.
  assert.equal(checkProviderIndependence('agy:gemini-3.5-flash', 'codex-cli').same, false);
  assert.equal(checkProviderIndependence('agy:gemini-3.5-flash', 'google').same, true);
  assert.equal(checkProviderIndependence('agy:claude-sonnet-4-6', 'anthropic').same, true);
});
