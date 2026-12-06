// Cross-family provider parsing and vendor-family validation for parallax.
// Pure module — intentionally does NOT import prompt-sending functions (fan/fanProviders/complete).

import {
  PROVIDER_NAMES,
  CLI_PROVIDER_NAMES,
  DEFAULT_PROVIDER_MODELS,
  normalizeProviderFamily,
} from '@adlc/core';

export const SUPPORTED_PARALLAX_PROVIDERS = Object.freeze([
  ...new Set([...PROVIDER_NAMES, ...CLI_PROVIDER_NAMES]),
]);

/**
 * Resolve the canonical vendor family (`'anthropic' | 'openai' | 'google' | ''`)
 * for a parallax provider at the given tier, consulting ADLC_MODEL_<TIER> overrides
 * and DEFAULT_PROVIDER_MODELS so multi-family routers (e.g. `agy`) resolve honestly
 * and fail closed when ambiguous.
 */
export function resolveProviderFamily(provider, { tier = 'cheap', env = process.env } = {}) {
  if (typeof provider !== 'string' || provider.trim().length === 0) return '';
  const name = provider.trim().toLowerCase();
  const tierKey = String(tier || 'cheap').toUpperCase();
  const envOverride = env?.[`ADLC_MODEL_${tierKey}`];
  const model =
    (typeof envOverride === 'string' && envOverride.trim().length > 0 ? envOverride.trim() : null) ??
    DEFAULT_PROVIDER_MODELS[name]?.[tier] ??
    undefined;
  return normalizeProviderFamily(name, { model });
}

/**
 * Parse and validate `--providers <a,b,...>` enforcing >= 2 distinct vendor families.
 * Fails closed on empty segments, unknown providers, unresolvable/ambiguous families,
 * or same-family pairs (e.g., `anthropic,claude-cli` or `openai,codex-cli`).
 */
export function parseProvidersFlag(raw, { tier = 'cheap', env = process.env } = {}) {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new Error('--providers must be a comma-separated list of at least 2 providers from distinct vendor families');
  }
  const segments = raw.split(',');
  const providers = [];
  for (const seg of segments) {
    const trimmed = seg.trim().toLowerCase();
    if (!trimmed) {
      throw new Error(`--providers contains an empty entry: ${JSON.stringify(raw)}`);
    }
    providers.push(trimmed);
  }
  if (providers.length < 2) {
    throw new Error(`--providers requires at least 2 providers from distinct vendor families, got ${providers.length}`);
  }
  const unknown = providers.filter((p) => !SUPPORTED_PARALLAX_PROVIDERS.includes(p));
  if (unknown.length > 0) {
    throw new Error(
      `--providers contains unsupported provider(s): ${unknown.join(', ')} ` +
      `(supported: ${SUPPORTED_PARALLAX_PROVIDERS.join(', ')})`
    );
  }

  const pairs = [];
  const familySet = new Set();
  for (const p of providers) {
    const family = resolveProviderFamily(p, { tier, env });
    if (!family) {
      throw new Error(
        `--providers cannot resolve a concrete vendor family for "${p}" at tier "${tier}" — ` +
        'refusing ambiguous cross-family fan'
      );
    }
    pairs.push(`${p}=${family}`);
    familySet.add(family);
  }

  const families = [...familySet].sort();
  if (families.length < 2) {
    throw new Error(
      `--providers requires at least 2 distinct vendor families, got ${families.length} (${pairs.join(', ')})`
    );
  }

  return { providers, families };
}

/**
 * Expand a validated provider list to fan width `n` (defaulting to `providers.length`).
 * Refuses `n < providers.length` so no named provider is silently dropped.
 */
export function expandProviderFanList(providers, n) {
  if (!Array.isArray(providers) || providers.length === 0) {
    throw new Error('providers list must be non-empty');
  }
  if (n === undefined || n === null) {
    return [...providers];
  }
  if (!Number.isInteger(n) || n < providers.length) {
    throw new Error(`--n (${n}) cannot be smaller than the number of --providers (${providers.length})`);
  }
  return Array.from({ length: n }, (_, i) => providers[i % providers.length]);
}
