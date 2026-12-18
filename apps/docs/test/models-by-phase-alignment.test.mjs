import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PROVIDER_MODELS } from '../../../packages/core/lib/model-defaults.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DOCS = [
  ['docs/models-by-phase.md', readFileSync(path.join(repoRoot, 'docs/models-by-phase.md'), 'utf8')],
  [
    'apps/docs/content/docs/reference/models-by-phase.mdx',
    readFileSync(path.join(repoRoot, 'apps/docs/content/docs/reference/models-by-phase.mdx'), 'utf8'),
  ],
];

test('models-by-phase docs list every canonical @adlc/core DEFAULT_PROVIDER_MODELS entry', () => {
  for (const [docPath, content] of DOCS) {
    for (const [provider, tiers] of Object.entries(DEFAULT_PROVIDER_MODELS)) {
      assert.ok(content.includes(`\`${provider}\``), `${docPath} must document provider ${provider}`);
      for (const [tier, modelId] of Object.entries(tiers)) {
        assert.ok(
          content.includes(modelId),
          `${docPath} must include canonical default ${provider}.${tier} (${modelId})`,
        );
      }
    }
  }
});

test('models-by-phase docs reject drifted claude-sonnet-5 and phantom claims', () => {
  const forbidden = [
    ['claude-sonnet-5', /\bclaude-sonnet-5\b/i],
    ['Claude Sonnet 5', /\bClaude Sonnet 5\b/],
    ['NEVER_DELEGATE_INVARIANTS', /\bNEVER_DELEGATE_INVARIANTS\b/],
    ['--require-direct-provider', /--require-direct-provider\b/],
    ['0.5x weight', /\b0\.5x\s+weight\b/i],
    ['openrouter:* transport', /\bopenrouter:[a-z0-9_*-]+/i],
  ];

  for (const [docPath, content] of DOCS) {
    for (const [label, re] of forbidden) {
      assert.doesNotMatch(content, re, `${docPath} must not contain phantom/drifted claim: ${label}`);
    }
  }
});
