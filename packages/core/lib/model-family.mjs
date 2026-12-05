// Pure, zero-dependency model-id and provider -> vendor-family normalization.
// Shared across prosecution, fleet, autopilot, quartermaster, and calibration
// so multi-family routers and provider aliases map identically everywhere.

const AMBIGUOUS_ROUTERS = new Set(['agy', 'antigravity', 'jetski']);
const INVISIBLE_CHARS_RE = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;

function cleanModelText(raw) {
  return raw.normalize('NFKC').replace(INVISIBLE_CHARS_RE, '').trim().toLowerCase();
}

function matchConcreteFamilySegment(spaced, folded) {
  if (
    /^(?:claude|anthropic)(?:$|[\s._/:0-9-])/.test(spaced) ||
    /^(?:claude(?:opus|sonnet|haiku)|claude|anthropic)(?:$|[-._/:0-9])/.test(folded) ||
    /^(?:opus|sonnet|haiku)(?:$|[\s._/:0-9-])/.test(spaced)
  ) {
    return 'anthropic';
  }
  if (
    /^(?:openai|chatgpt|codex|gpt|o1|o3|o4)(?:$|[\s._/:0-9-])/.test(spaced) ||
    /^(?:openai|chatgpt|codex|gpt|o1|o3|o4)(?:$|[-._/:0-9])/.test(folded)
  ) {
    return 'openai';
  }
  if (
    /^(?:gemini|gemma)(?:$|[\s._/:0-9-])/.test(spaced) ||
    /^(?:gemini(?:pro|flash|ultra|nano)|gemini|gemma)(?:$|[-._/:0-9])/.test(folded)
  ) {
    return 'google';
  }
  return '';
}

function matchHostVendorSegment(spaced, folded) {
  if (
    /^(?:google|vertex(?:ai)?)(?:$|[\s._/:0-9-])/.test(spaced) ||
    /^(?:google|vertex(?:ai)?)(?:$|[-._/:0-9])/.test(folded)
  ) {
    return 'google';
  }
  return '';
}

/**
 * Infer the canonical vendor provider family from a model or provider slug.
 * Normalizes via NFKC, strips zero-width format characters, and inspects
 * slash-delimited segments right-to-left so concrete model families override
 * multi-model cloud hosting prefixes such as `vertex/` or `google-vertex/`.
 *
 * @param {unknown} modelId
 * @returns {'anthropic' | 'google' | 'openai' | ''}
 */
export function inferModelProviderFamily(modelId) {
  if (typeof modelId !== 'string') return '';
  const cleaned = cleanModelText(modelId);
  if (!cleaned) return '';
  const spaced = cleaned.replace(/\s+/g, ' ');
  const folded = cleaned.replace(/\s+/g, '');

  if (spaced.includes('/')) {
    const parts = spaced.split('/').map((p) => p.trim()).filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const seg = parts[i];
      const fam = matchConcreteFamilySegment(seg, seg.replace(/\s+/g, ''));
      if (fam) return fam;
    }
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const seg = parts[i];
      const fam = matchHostVendorSegment(seg, seg.replace(/\s+/g, ''));
      if (fam) return fam;
    }
  }

  return matchConcreteFamilySegment(spaced, folded) || matchHostVendorSegment(spaced, folded);
}

/**
 * Normalize a provider identifier (and optional model id) to its canonical vendor
 * family ('anthropic' | 'openai' | 'google'), or '' when unknown/ambiguous.
 *
 * - Bare or unknown-model multi-family routers (`agy`, `antigravity`, `jetski`)
 *   across `:`, `/`, and whitespace-separated forms ALWAYS fail closed to ''
 *   even when `allowUnknown: true`.
 * - When `allowUnknown: true`, non-ambiguous unknown concrete providers return
 *   their NFKC-folded, invisible-stripped, whitespace-stripped lowercase string.
 *
 * @param {unknown} provider
 * @param {{ model?: unknown; allowUnknown?: boolean }} [options]
 * @returns {string}
 */
export function normalizeProviderFamily(provider, { model, allowUnknown = false } = {}) {
  if (typeof provider !== 'string') return '';
  const cleaned = cleanModelText(provider);
  if (!cleaned) return '';

  const delimIdx = cleaned.search(/[:/]/);
  if (delimIdx !== -1) {
    const prefixFolded = cleaned.slice(0, delimIdx).replace(/\s+/g, '');
    if (AMBIGUOUS_ROUTERS.has(prefixFolded)) {
      const embeddedModel = cleaned.slice(delimIdx + 1).trim();
      return inferModelProviderFamily(embeddedModel || model);
    }
  }

  const folded = cleaned.replace(/\s+/g, '');
  if (AMBIGUOUS_ROUTERS.has(folded)) {
    return inferModelProviderFamily(model);
  }

  const spaceRouterMatch = /^(agy|antigravity|jetski)\s+(.+)$/.exec(cleaned);
  if (spaceRouterMatch) {
    const embeddedModel = spaceRouterMatch[2].trim();
    return inferModelProviderFamily(embeddedModel || model);
  }

  const fromProvider = inferModelProviderFamily(cleaned);
  if (fromProvider) return fromProvider;

  if (typeof model === 'string' && model.trim() !== '') {
    const fromModel = inferModelProviderFamily(model);
    if (fromModel) return fromModel;
  }

  return allowUnknown ? folded : '';
}
