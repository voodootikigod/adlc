import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inferModelProviderFamily, normalizeProviderFamily } from '../lib/model-family.mjs';
import { normalizeProviderFamily as fromLlm } from '../lib/llm.mjs';

test('normalizeProviderFamily is re-exported identically from llm.mjs and resolves all canonical vendor families', () => {
  assert.equal(fromLlm, normalizeProviderFamily);

  for (const input of [
    'anthropic',
    'claude',
    'claude-code',
    'claude-cli',
    'anthropic/claude-3-7-sonnet',
    'openrouter/anthropic/claude-3-5-sonnet',
    'aws/bedrock/anthropic.claude-3',
    'Claude Opus 4.6 (Thinking)',
    'claudesonnet4.6(thinking)',
    'claudeopus4.6(thinking)',
    'claudehaiku4.5',
    '  Ｃｌａｕｄｅ  4  ',
    'opus-4-6',
    'sonnet-4-6',
    'haiku-4-5',
  ]) {
    assert.equal(normalizeProviderFamily(input), 'anthropic', input);
  }

  for (const input of [
    'openai',
    'open ai',
    'ｏｐｅｎａｉ',
    'codex',
    'codex-cli',
    'chatgpt',
    'gpt-5.1',
    'gpt4',
    'openai/o3-mini',
    'o1-preview',
    'o3-mini',
    'o4-mini',
  ]) {
    assert.equal(normalizeProviderFamily(input), 'openai', input);
  }

  for (const input of [
    'google',
    'gemini',
    'gemini-2.5-pro',
    'google/gemini-2.5-flash',
    'gemma-3-27b-it',
    'vertex',
    'vertexai',
    'vertex/gemini-2.5-pro',
  ]) {
    assert.equal(normalizeProviderFamily(input), 'google', input);
  }
});

test('bare or unknown-model multi-family routers (agy, antigravity, jetski) ALWAYS fail closed to empty string', () => {
  for (const ambiguous of ['agy', 'AGY', 'antigravity', 'jetski', 'agy:', 'agy:unknown-model', 'jetski:custom-x']) {
    assert.equal(normalizeProviderFamily(ambiguous), '', `strict: ${ambiguous}`);
    assert.equal(normalizeProviderFamily(ambiguous, { allowUnknown: true }), '', `allowUnknown: ${ambiguous}`);
  }

  assert.equal(normalizeProviderFamily('agy', { model: 'Claude Sonnet 4.6 (Thinking)' }), 'anthropic');
  assert.equal(normalizeProviderFamily('antigravity', { model: 'Gemini 3.5 Flash (Medium)' }), 'google');
  assert.equal(normalizeProviderFamily('jetski', { model: 'gpt-5.1' }), 'openai');
  assert.equal(normalizeProviderFamily('agy:Claude Opus 4.6 (Thinking)'), 'anthropic');
  assert.equal(normalizeProviderFamily('antigravity:gpt-5.1'), 'openai');
  assert.equal(normalizeProviderFamily('jetski:Gemini 2.5 Pro'), 'google');
  assert.equal(normalizeProviderFamily('agy:', { model: 'claude-sonnet-4-6' }), 'anthropic');
});

test('boundary non-matches, unknown providers, and prototype keys behave safely', () => {
  for (const unknown of ['gptx', 'codexx', 'foo1-custom', 'llama-3.3-70b', 'mistral-large', 'deepseek-r1', 'moonshot', '__proto__']) {
    assert.equal(inferModelProviderFamily(unknown), '', unknown);
    assert.equal(normalizeProviderFamily(unknown), '', unknown);
  }
  assert.equal(normalizeProviderFamily('Mistral AI', { allowUnknown: true }), 'mistralai');
  assert.equal(normalizeProviderFamily('moonshot', { allowUnknown: true }), 'moonshot');
  assert.equal(normalizeProviderFamily('__proto__', { allowUnknown: true }), '__proto__');
  assert.equal(normalizeProviderFamily('custom-gateway', { model: 'claude-sonnet-4-6' }), 'anthropic');
  assert.equal(normalizeProviderFamily(null), '');
  assert.equal(normalizeProviderFamily(undefined), '');
  assert.equal(normalizeProviderFamily('   '), '');
});

test('strips zero-width characters, prioritizes concrete model families over cloud hosts, and closes slash/spaced router and trailing-boundary gaps', () => {
  // Concrete model families override cloud host prefixes
  assert.equal(normalizeProviderFamily('vertex/claude-3-5-sonnet'), 'anthropic');
  assert.equal(normalizeProviderFamily('vertexai/claude-opus-4-6'), 'anthropic');
  assert.equal(normalizeProviderFamily('google-vertex/anthropic/claude-3-5-sonnet'), 'anthropic');
  assert.equal(normalizeProviderFamily('vertex/gemini-2.5-pro'), 'google');

  // Zero-width format characters and spaced/slash ambiguous routers fail closed
  for (const ambiguous of [
    'agy\u200B',
    'a\u200Bgy',
    'a g y:unknown',
    'agy/unknown-model',
    'agy/',
    'antigravity/unknown',
    'jetski/unknown',
    'agy unknown-model',
  ]) {
    assert.equal(normalizeProviderFamily(ambiguous), '', `strict: ${ambiguous}`);
    assert.equal(normalizeProviderFamily(ambiguous, { allowUnknown: true }), '', `allowUnknown: ${ambiguous}`);
  }

  assert.equal(normalizeProviderFamily('anthro\u200Bpic'), 'anthropic');
  assert.equal(normalizeProviderFamily('a g y:claude-opus-4-6'), 'anthropic');
  assert.equal(normalizeProviderFamily('agy/claude-opus-4-6'), 'anthropic');
  assert.equal(normalizeProviderFamily('agy claude-opus-4-6'), 'anthropic');

  // Folded model regexes require trailing boundaries
  assert.equal(normalizeProviderFamily('claudeopusx'), '');
  assert.equal(normalizeProviderFamily('geminiprox'), '');
});

test('concrete model families override multi-model cloud hosts across options.model, colons, Bedrock IDs, Unicode format chars, and transport prefixes', () => {
  assert.equal(normalizeProviderFamily('vertex', { model: 'claude-3-5-sonnet' }), 'anthropic');
  assert.equal(normalizeProviderFamily('vertexai', { model: 'claude-opus-4-6' }), 'anthropic');
  assert.equal(normalizeProviderFamily('google-vertex', { model: 'claude-3-5-sonnet' }), 'anthropic');
  assert.equal(normalizeProviderFamily('vertex:claude-3-5-sonnet'), 'anthropic');
  assert.equal(normalizeProviderFamily('vertexai:claude-opus-4-6'), 'anthropic');
  assert.equal(normalizeProviderFamily('google-vertex:claude-3-5-sonnet'), 'anthropic');
  assert.equal(normalizeProviderFamily('agy', { model: 'vertex:claude-3-5-sonnet' }), 'anthropic');
  assert.equal(normalizeProviderFamily('openrouter:claude-3-5-sonnet'), 'anthropic');
  assert.equal(normalizeProviderFamily('agy', { model: 'agy:claude-opus-4-6' }), 'anthropic');
  assert.equal(normalizeProviderFamily('bedrock:anthropic.claude-3-5-sonnet'), 'anthropic');
  assert.equal(normalizeProviderFamily('us.anthropic.claude-3-7-sonnet-20250219-v1:0'), 'anthropic');
  assert.equal(normalizeProviderFamily('api:anthropic:claude-opus-4-6'), 'anthropic');
  assert.equal(normalizeProviderFamily('a g y claude-opus-4-6'), 'anthropic');
  assert.equal(normalizeProviderFamily('anthro\u200Epic'), 'anthropic');
  assert.equal(normalizeProviderFamily('vertex', { model: 'gemini-2.5-pro' }), 'google');
  assert.equal(normalizeProviderFamily('vertex'), 'google');

  for (const ambiguous of [
    'agy\u200E',
    'a\u200Fgy',
    'a\u034Fgy',
    'a g y unknown',
    'subscription:agy',
    'gateway:agy/unknown',
    'subscription:a g y unknown',
  ]) {
    assert.equal(normalizeProviderFamily(ambiguous), '', `strict: ${ambiguous}`);
    assert.equal(normalizeProviderFamily(ambiguous, { allowUnknown: true }), '', `allowUnknown: ${ambiguous}`);
  }
});

test('supports @-versioned model IDs, variation selectors, spaced transport prefixes, and -cli/path-embedded ambiguous routers', () => {
  assert.equal(normalizeProviderFamily('vertex', { model: 'claude@20240620' }), 'anthropic');
  assert.equal(normalizeProviderFamily('agy', { model: 'claude@20240620' }), 'anthropic');
  assert.equal(normalizeProviderFamily('vertex/claude@20240620'), 'anthropic');
  assert.equal(normalizeProviderFamily('vertex', { model: 'gemini-2.5-pro@001' }), 'google');
  assert.equal(normalizeProviderFamily('anthro\uFE0Fpic'), 'anthropic');
  assert.equal(normalizeProviderFamily('agy-cli', { model: 'claude-opus-4-6' }), 'anthropic');
  assert.equal(normalizeProviderFamily('openrouter/agy/claude-opus-4-6'), 'anthropic');

  for (const ambiguous of [
    's u b s c r i p t i o n : agy',
    'a p i : g a t e w a y : a g y',
    'agy-cli',
    'agy_cli',
    'antigravity-cli',
    'jetski-cli',
    'openrouter/agy',
    'gateway/agy',
    'openrouter/agy/unknown',
    'agy\uFE0F',
    'agy\uFE0E',
  ]) {
    assert.equal(normalizeProviderFamily(ambiguous), '', `strict: ${ambiguous}`);
    assert.equal(normalizeProviderFamily(ambiguous, { allowUnknown: true }), '', `allowUnknown: ${ambiguous}`);
  }
});

test('normalizeProviderFamily stays linear (<500ms) on 50KB whitespace-separated tokens and repeated transport prefixes', () => {
  assert.equal(normalizeProviderFamily('a g y claude-sonnet-4-6'), 'anthropic');
  assert.equal(normalizeProviderFamily('a n t i g r a v i t y - c l i'), '');

  for (const [label, input] of [
    ['50KB spaced tokens', 'a '.repeat(25_000)],
    ['50KB repeated transport prefixes', 'api:'.repeat(12_500)],
  ]) {
    const t0 = performance.now();
    assert.equal(normalizeProviderFamily(input), '', label);
    const ms = performance.now() - t0;
    assert.ok(ms < 500, `${label} took ${ms.toFixed(1)}ms (expected <500ms)`);
  }
});

