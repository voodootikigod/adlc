// F16 regression tests: provider-family unification onto @adlc/core's normalizeProviderFamily
// in prosecutor-config.mjs and quartermaster/{provider,registry}.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inferProviderFamily, inferBuilderFamily, resolveProsecutorConfig } from '../lib/prosecutor-config.mjs';
import { adapterCatalog } from '../lib/adapters/index.mjs';
import { familyCapacity, validateRegistry, RegistryValidationError } from '../lib/quartermaster/registry.mjs';
import { normalizeProviderName, isNormalizedProvider } from '../lib/quartermaster/provider.mjs';

test('prosecutor-config fails closed on ambiguous bare routers and disambiguates by model', () => {
  for (const bare of ['agy', 'jetski', 'antigravity']) {
    assert.equal(inferProviderFamily(bare), null, `bare ${bare} must fail closed`);
    assert.equal(inferBuilderFamily({ adapter: bare }), null, `bare builder ${bare} must fail closed`);
  }

  assert.equal(inferProviderFamily('agy', { model: 'Claude Opus 4.6 (Thinking)' }), 'anthropic');
  assert.equal(inferProviderFamily('agy', { model: 'Gemini 3.5 Flash (Medium)' }), 'google');
  assert.equal(inferBuilderFamily({ adapter: 'agy', model: 'Claude Sonnet 4.6' }), 'anthropic');
  assert.equal(inferBuilderFamily({ adapter: 'agy', model: 'Gemini 2.5 Pro' }), 'google');

  // Repo config reviewProvider: 'agy' must be rejected (fail closed)
  const warnings = [];
  const res = resolveProsecutorConfig({ reviewProvider: 'agy' }, {}, { warnings });
  assert.equal(res.reviewProvider, null);
  assert.ok(warnings.some((w) => w.includes('canonical model family')));
});

test('quartermaster familyCapacity collapses same-family aliases and refuses bare ambiguous routers', () => {
  assert.equal(
    familyCapacity([
      { transport: 'subscription:codex', provider: 'codex' },
      { transport: 'api:openai', provider: 'openai' },
    ]),
    1,
    'codex + openai must count as 1 family',
  );
  assert.equal(
    familyCapacity([
      { transport: 'subscription:claude', provider: 'claude-code' },
      { transport: 'api:anthropic', provider: 'anthropic' },
    ]),
    1,
    'claude-code + anthropic must count as 1 family',
  );
  assert.equal(
    familyCapacity([
      { transport: 'api:gemini', provider: 'gemini' },
      { transport: 'api:google', provider: 'google' },
    ]),
    1,
    'gemini + google must count as 1 family',
  );
  assert.equal(
    familyCapacity([
      { transport: 'api:a1', provider: 'anthropic/claude-opus-5' },
      { transport: 'api:a2', provider: 'anthropic' },
    ]),
    1,
    'anthropic/claude-* + anthropic must count as 1 family',
  );
  assert.equal(
    familyCapacity([
      { transport: 'subscription:agy', provider: 'agy' },
      { transport: 'api:anthropic', provider: 'anthropic' },
    ]),
    1,
    'bare agy cannot add an independent family',
  );
  assert.equal(
    familyCapacity([
      { transport: 'subscription:agy', provider: 'agy', model: 'Claude Opus 4.6' },
      { transport: 'api:anthropic', provider: 'anthropic' },
    ]),
    1,
    'agy running Claude + anthropic must count as 1 family',
  );
  assert.equal(
    familyCapacity([
      { transport: 'subscription:agy', provider: 'agy', model: 'Gemini 3.5 Flash' },
      { transport: 'api:anthropic', provider: 'anthropic' },
    ]),
    2,
    'agy running Gemini + anthropic are 2 distinct families',
  );

  // provider.mjs rejects unnormalized alias and bare ambiguous router
  assert.equal(normalizeProviderName('codex'), 'openai');
  assert.equal(isNormalizedProvider('codex'), false);
  assert.equal(isNormalizedProvider('agy'), false);
  assert.equal(isNormalizedProvider('openai'), true);
});

test('validateRegistry rejects quorum-2 reviewer group composed of codex + openai aliases', () => {
  const adapters = {
    'claude-code': { forcesModel: true, attestsModel: true, transports: ['subscription', 'api'] },
    codex: { forcesModel: true, attestsModel: true, transports: ['subscription', 'api'] },
  };
  const baseSeat = (adapter, model, transport, provider) => ({ adapter, model, transport, provider });
  const registry = {
    version: 3,
    channels: {
      cheap: baseSeat('codex', 'gpt-5-mini', 'subscription:codex', 'openai'),
      mid: baseSeat('claude-code', 'claude-sonnet-4-6', 'subscription:claude', 'anthropic'),
      frontier: baseSeat('claude-code', 'claude-opus-4-6', 'subscription:claude', 'anthropic'),
      'frontier-metered': baseSeat('claude-code', 'claude-opus-4-6', 'api:anthropic', 'anthropic'),
    },
    reviewerGroups: {
      'cross-model-routine': {
        quorum: 2,
        members: [
          baseSeat('codex', 'gpt-5', 'subscription:codex', 'codex'),
          baseSeat('codex', 'gpt-5', 'api:openai', 'openai'),
        ],
      },
      'cross-model-trust-root': {
        quorum: 2,
        members: [
          baseSeat('claude-code', 'claude-opus-4-6', 'subscription:claude', 'anthropic'),
          baseSeat('codex', 'gpt-5', 'subscription:codex', 'openai'),
        ],
      },
    },
    modelProviders: {
      'claude-code': { 'claude-sonnet-4-6': 'anthropic', 'claude-opus-4-6': 'anthropic' },
      codex: { 'gpt-5-mini': 'openai', 'gpt-5': 'openai' },
    },
  };
  assert.throws(
    () => validateRegistry(registry, { adapters }),
    /quorum|distinct|normal/i,
  );
});

test('quartermaster familyCapacity fails closed on gateway ambiguous routers and resolves model family on multi-model hosts', () => {
  assert.equal(
    familyCapacity([
      { transport: 'api:anthropic', provider: 'anthropic' },
      { transport: 'gateway:openrouter', provider: 'agy' },
    ]),
    1,
    'bare agy on gateway:* transport must not add an independent family',
  );
  assert.equal(
    familyCapacity([
      { transport: 'gateway:gw-a', provider: 'agy' },
      { transport: 'gateway:gw-b', provider: 'jetski' },
    ]),
    0,
    'two bare ambiguous routers on distinct gateways must yield 0 independent families',
  );
  assert.equal(
    familyCapacity([
      { transport: 'api:anthropic', provider: 'anthropic', model: 'claude-opus-4-8' },
      { transport: 'api:vertex', provider: 'vertex', model: 'claude-sonnet-4-6' },
    ]),
    1,
    'vertex running Claude + direct anthropic must count as 1 family',
  );
  assert.equal(
    familyCapacity([
      { transport: 'api:anthropic', provider: 'anthropic', model: 'claude-opus-4-8' },
      { transport: 'gateway:openrouter', provider: 'openrouter', model: 'anthropic/claude-opus-5' },
    ]),
    1,
    'openrouter running anthropic/claude-* + direct anthropic must count as 1 family',
  );
  assert.equal(
    familyCapacity([
      { transport: 'api:anthropic', provider: 'anthropic', model: 'claude-opus-4-8' },
      { transport: 'api:bedrock', provider: 'bedrock', model: 'claude-sonnet-4-6' },
    ]),
    1,
    'bedrock running Claude + direct anthropic must count as 1 family',
  );
  assert.equal(
    familyCapacity([
      { transport: 'api:anthropic', provider: 'anthropic', model: 'claude-opus-4-8' },
      { transport: 'api:google', provider: 'google', model: 'claude-sonnet-4-6' },
    ]),
    1,
    'google hosting Claude + direct anthropic must count as 1 family',
  );
  assert.equal(
    familyCapacity([
      { transport: 'api:anthropic', provider: 'anthropic', model: 'claude-opus-4-8' },
      { transport: 'gateway:openrouter', provider: 'openrouter' },
    ]),
    1,
    'bare unresolved pure aggregator openrouter must fail closed and add 0 families',
  );
  assert.equal(
    familyCapacity([
      { transport: 'api:anthropic', provider: 'anthropic', model: 'claude-opus-4-8' },
      { transport: 'api:vertex', provider: 'vertex', model: 'gemini-2.5-pro' },
    ]),
    2,
    'vertex running Gemini + direct anthropic are 2 distinct families',
  );
});

test('validateRegistry rejects quorum-2 cross-model-trust-root of direct anthropic + openrouter anthropic/claude-opus-5', () => {
  const adapters = adapterCatalog();
  const makeReg = (gatewayModel, gatewayProvider) => ({
    version: 3,
    channels: {
      frontier: { adapter: 'claude-code', model: 'claude-opus-5', transport: 'subscription:anthropic-max', provider: 'anthropic' },
      'frontier-metered': { adapter: 'claude-code', model: 'claude-opus-5', transport: 'api:anthropic-batch', provider: 'anthropic' },
      mid: { adapter: 'opencode', model: 'zai/glm-5.2', transport: 'gateway:opencode-go', provider: 'zai', rateWindow: '5h' },
      cheap: { adapter: 'opencode', model: 'deepseek/v4-flash', transport: 'gateway:opencode-go', provider: 'deepseek', rateWindow: '5h' },
    },
    reviewerGroups: {
      'cross-model-routine': {
        quorum: 1,
        members: [{ adapter: 'opencode', model: 'qwen/qwen3.7-coder', transport: 'gateway:opencode-go', provider: 'alibaba' }],
      },
      'cross-model-trust-root': {
        quorum: 2,
        members: [
          { adapter: 'claude-code', model: 'claude-opus-5', transport: 'subscription:anthropic-max', provider: 'anthropic', directAuth: true },
          { adapter: 'opencode', model: gatewayModel, transport: 'gateway:openrouter', provider: gatewayProvider },
        ],
      },
    },
    modelProviders: {
      'claude-code': { 'claude-opus-5': 'anthropic' },
      opencode: {
        'zai/glm-5.2': 'zai',
        'deepseek/v4-flash': 'deepseek',
        'qwen/qwen3.7-coder': 'alibaba',
        [gatewayModel]: gatewayProvider,
      },
    },
  });

  // Same-family Claude behind gateway:openrouter with provider: 'openrouter' MUST be rejected
  assert.throws(
    () => validateRegistry(makeReg('anthropic/claude-opus-5', 'openrouter'), { adapters }),
    (err) => err instanceof RegistryValidationError && /only 1 independent family/.test(err.message),
  );

  // Positive control: distinct concrete vendor model (openai/gpt-5.3-codex) behind openrouter validates
  assert.doesNotThrow(() => validateRegistry(makeReg('openai/gpt-5.3-codex', 'openrouter'), { adapters }));
});
