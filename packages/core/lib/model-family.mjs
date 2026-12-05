// Pure, zero-dependency model-id and provider -> vendor-family normalization.
// Shared across prosecution, fleet, autopilot, quartermaster, and calibration
// so multi-family routers and provider aliases map identically everywhere.

const AMBIGUOUS_ROUTERS = new Set(['agy', 'antigravity', 'jetski']);

function matchFamilySegment(spaced, folded) {
  if (
    /^(?:claude|anthropic)(?:$|[\s._/:0-9-])/.test(spaced) ||
    /^(?:claude(?:opus|sonnet|haiku)|(?:claude|anthropic)(?:$|[-._/:0-9]))/.test(folded) ||
    /^(?:opus|sonnet|haiku)(?:$|[\s._/:0-9-])/.test(spaced)
  ) {
    return 'anthropic';
  }
  if (
    /^(?:gemini|gemma|google|vertex(?:ai)?)(?:$|[\s._/:0-9-])/.test(spaced) ||
    /^(?:gemini(?:pro|flash|ultra|nano)|(?:gemini|gemma|google|vertex(?:ai)?)(?:$|[-._/:0-9]))/.test(folded)
  ) {
    return 'google';
  }
  if (
    /^(?:openai|chatgpt|codex|gpt|o1|o3|o4)(?:$|[\s._/:0-9-])/.test(spaced) ||
    /^(?:openai|chatgpt|codex|gpt|o1|o3|o4)(?:$|[-._/:0-9])/.test(folded)
  ) {
    return 'openai';
  }
  return '';
}

/**
 * Infer the canonical vendor provider family from a model or provider slug.
 * Normalizes via NFKC and lowercase while preserving whitespace word boundaries
 * before checking boundary-sensitive prefixes and nested router slashes.
 *
 * @param {unknown} modelId
 * @returns {'anthropic' | 'google' | 'openai' | ''}
 */
export function inferModelProviderFamily(modelId) {
  if (typeof modelId !== 'string') return '';
  const nfkc = modelId.normalize('NFKC').trim().toLowerCase();
  if (!nfkc) return '';
  const spaced = nfkc.replace(/\s+/g, ' ');
  const folded = nfkc.replace(/\s+/g, '');
  const direct = matchFamilySegment(spaced, folded);
  if (direct) return direct;

  if (spaced.includes('/')) {
    const parts = spaced.split('/').filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const seg = parts[i].trim();
      const fam = matchFamilySegment(seg, seg.replace(/\s+/g, ''));
      if (fam) return fam;
    }
  }
  return '';
}

/**
 * Normalize a provider identifier (and optional model id) to its canonical vendor
 * family ('anthropic' | 'openai' | 'google'), or '' when unknown/ambiguous.
 *
 * - Bare or unknown-model multi-family routers (`agy`, `antigravity`, `jetski`)
 *   ALWAYS fail closed to '' even when `allowUnknown: true`.
 * - When `allowUnknown: true`, non-ambiguous unknown concrete providers return
 *   their NFKC-folded, whitespace-stripped lowercase string for distinctness checks.
 *
 * @param {unknown} provider
 * @param {{ model?: unknown; allowUnknown?: boolean }} [options]
 * @returns {string}
 */
export function normalizeProviderFamily(provider, { model, allowUnknown = false } = {}) {
  if (typeof provider !== 'string') return '';
  const nfkc = provider.normalize('NFKC').trim().toLowerCase();
  if (!nfkc) return '';

  const routerMatch = /^(agy|antigravity|jetski)\s*:(.*)$/.exec(nfkc);
  if (routerMatch) {
    const embeddedModel = routerMatch[2].trim();
    return inferModelProviderFamily(embeddedModel || model);
  }

  const folded = nfkc.replace(/\s+/g, '');
  if (AMBIGUOUS_ROUTERS.has(folded)) {
    return inferModelProviderFamily(model);
  }

  const fromProvider = inferModelProviderFamily(provider);
  if (fromProvider) return fromProvider;

  if (typeof model === 'string' && model.trim() !== '') {
    const fromModel = inferModelProviderFamily(model);
    if (fromModel) return fromModel;
  }

  return allowUnknown ? folded : '';
}
