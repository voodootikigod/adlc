// Pure, zero-dependency model-id and provider -> vendor-family normalization.
// Shared across prosecution, fleet, autopilot, quartermaster, and calibration
// so multi-family routers and provider aliases map identically everywhere.

const AMBIGUOUS_ROUTERS = new Set(['agy', 'antigravity', 'jetski']);
const TRANSPORT_NAMES = new Set(['subscription', 'api', 'gateway']);
const INVISIBLE_CHARS_RE = /[\p{Cf}\u034F\u180E\uFE00-\uFE0F]/gu;
let MAX_AMBIGUOUS_ROUTER_LEN = 0;
for (const r of AMBIGUOUS_ROUTERS) {
  if (r.length + 4 > MAX_AMBIGUOUS_ROUTER_LEN) MAX_AMBIGUOUS_ROUTER_LEN = r.length + 4;
}

function cleanModelText(raw) {
  return raw.normalize('NFKC').replace(INVISIBLE_CHARS_RE, '').trim().toLowerCase();
}

function stripTransportPrefixes(cleaned) {
  let start = 0;
  while (start < cleaned.length) {
    const colonIdx = cleaned.indexOf(':', start);
    if (colonIdx === -1) break;
    const head = cleaned.slice(start, colonIdx).replace(/\s+/g, '');
    if (!TRANSPORT_NAMES.has(head)) break;
    start = colonIdx + 1;
    while (start < cleaned.length && /\s/.test(cleaned[start])) start += 1;
  }
  return start === 0 ? cleaned : cleaned.slice(start).trim();
}

function isAmbiguousRouterToken(folded) {
  if (folded.length > MAX_AMBIGUOUS_ROUTER_LEN) return false;
  if (AMBIGUOUS_ROUTERS.has(folded)) return true;
  for (const r of AMBIGUOUS_ROUTERS) {
    if (folded === `${r}-cli` || folded === `${r}_cli`) return true;
  }
  return false;
}

function matchConcreteFamilySegment(spaced, folded) {
  if (
    /^(?:claude|anthropic)(?:$|[\s._/:@0-9-])/.test(spaced) ||
    /^(?:claude(?:opus|sonnet|haiku)|claude|anthropic)(?:$|[-._/:@0-9])/.test(folded) ||
    /^(?:opus|sonnet|haiku)(?:$|[\s._/:@0-9-])/.test(spaced)
  ) {
    return 'anthropic';
  }
  if (
    /^(?:openai|chatgpt|codex|gpt|o1|o3|o4)(?:$|[\s._/:@0-9-])/.test(spaced) ||
    /^(?:openai|chatgpt|codex|gpt|o1|o3|o4)(?:$|[-._/:@0-9])/.test(folded)
  ) {
    return 'openai';
  }
  if (
    /^(?:gemini|gemma)(?:$|[\s._/:@0-9-])/.test(spaced) ||
    /^(?:gemini(?:pro|flash|ultra|nano)|gemini|gemma)(?:$|[-._/:@0-9])/.test(folded)
  ) {
    return 'google';
  }
  return '';
}

function matchHostVendorSegment(spaced, folded) {
  if (
    /^(?:google|vertex(?:ai)?)(?:$|[\s._/:@0-9-])/.test(spaced) ||
    /^(?:google|vertex(?:ai)?)(?:$|[-._/:@0-9])/.test(folded)
  ) {
    return 'google';
  }
  return '';
}

function matchAmbiguousRouter(stripped) {
  const folded = stripped.replace(/\s+/g, '');
  if (isAmbiguousRouterToken(folded)) return { matched: true, embeddedModel: '' };
  const delimIdx = stripped.search(/[:/]/);
  if (delimIdx !== -1) {
    const headFolded = stripped.slice(0, delimIdx).replace(/\s+/g, '');
    if (isAmbiguousRouterToken(headFolded)) {
      return { matched: true, embeddedModel: stripped.slice(delimIdx + 1).trim() };
    }
    const parts = stripped.split(/[:/]/).map((p) => p.trim()).filter(Boolean);
    for (let i = 0; i < parts.length; i += 1) {
      if (isAmbiguousRouterToken(parts[i].replace(/\s+/g, ''))) {
        return { matched: true, embeddedModel: parts.slice(i + 1).join('/') };
      }
    }
  }
  let acc = '';
  let pos = 0;
  while (pos < stripped.length) {
    while (pos < stripped.length && /\s/.test(stripped[pos])) pos += 1;
    if (pos >= stripped.length) break;
    let end = pos;
    while (end < stripped.length && !/\s/.test(stripped[end])) end += 1;
    acc += stripped.slice(pos, end);
    pos = end;
    if (acc.length > MAX_AMBIGUOUS_ROUTER_LEN) break;
    if (isAmbiguousRouterToken(acc)) {
      return { matched: true, embeddedModel: stripped.slice(pos).trim() };
    }
  }
  return { matched: false, embeddedModel: '' };
}

function scanSegments(text, matcher) {
  const spaced = text.replace(/\s+/g, ' ');
  const folded = text.replace(/\s+/g, '');
  if (/[:/]/.test(spaced)) {
    const parts = spaced.split(/[:/]/).map((p) => p.trim()).filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const seg = parts[i];
      const direct = matcher(seg, seg.replace(/\s+/g, ''));
      if (direct) return direct;
      if (seg.includes('.')) {
        const dotParts = seg.split('.').map((p) => p.trim()).filter(Boolean);
        for (let j = dotParts.length - 1; j >= 0; j -= 1) {
          const sub = dotParts[j];
          const hit = matcher(sub, sub.replace(/\s+/g, ''));
          if (hit) return hit;
        }
      }
    }
  } else if (spaced.includes('.')) {
    const dotParts = spaced.split('.').map((p) => p.trim()).filter(Boolean);
    for (let j = dotParts.length - 1; j >= 0; j -= 1) {
      const sub = dotParts[j];
      const hit = matcher(sub, sub.replace(/\s+/g, ''));
      if (hit) return hit;
    }
  }
  return matcher(spaced, folded);
}

function inferConcreteProviderFamily(modelId) {
  if (typeof modelId !== 'string') return '';
  const cleaned = stripTransportPrefixes(cleanModelText(modelId));
  if (!cleaned) return '';
  const router = matchAmbiguousRouter(cleaned);
  if (router.matched) {
    return router.embeddedModel ? scanSegments(router.embeddedModel, matchConcreteFamilySegment) : '';
  }
  return scanSegments(cleaned, matchConcreteFamilySegment);
}

function inferHostVendorFamily(modelId) {
  if (typeof modelId !== 'string') return '';
  const cleaned = stripTransportPrefixes(cleanModelText(modelId));
  if (!cleaned) return '';
  const router = matchAmbiguousRouter(cleaned);
  if (router.matched) {
    return router.embeddedModel ? scanSegments(router.embeddedModel, matchHostVendorSegment) : '';
  }
  return scanSegments(cleaned, matchHostVendorSegment);
}

/**
 * Infer the canonical vendor provider family from a model or provider slug.
 * Normalizes via NFKC, strips Unicode format characters, and inspects
 * `:`, `/`, and `.`-delimited segments right-to-left so concrete model
 * families override multi-model cloud hosting prefixes (`vertex`, `bedrock`,
 * `openrouter`, `google-vertex`).
 *
 * @param {unknown} modelId
 * @returns {'anthropic' | 'google' | 'openai' | ''}
 */
export function inferModelProviderFamily(modelId) {
  return inferConcreteProviderFamily(modelId) || inferHostVendorFamily(modelId);
}

/**
 * Normalize a provider identifier (and optional model id) to its canonical vendor
 * family ('anthropic' | 'openai' | 'google'), or '' when unknown/ambiguous.
 *
 * - Bare or unknown-model multi-family routers (`agy`, `antigravity`, `jetski`)
 *   across transport prefixes, `:`, `/`, and whitespace-separated spellings ALWAYS
 *   fail closed to '' even when `allowUnknown: true`.
 * - Concrete model families (from either `provider` or `options.model`) take
 *   precedence over cloud-host fallbacks such as `vertex` or `google-vertex`.
 * - When `allowUnknown: true`, non-ambiguous unknown concrete providers return
 *   their NFKC-folded, format-stripped, whitespace-stripped lowercase string.
 *
 * @param {unknown} provider
 * @param {{ model?: unknown; allowUnknown?: boolean }} [options]
 * @returns {string}
 */
export function normalizeProviderFamily(provider, { model, allowUnknown = false } = {}) {
  if (typeof provider !== 'string') return '';
  const cleaned = cleanModelText(provider);
  if (!cleaned) return '';
  const folded = cleaned.replace(/\s+/g, '');
  const stripped = stripTransportPrefixes(cleaned);
  if (!stripped) return '';

  const router = matchAmbiguousRouter(stripped);
  if (router.matched) {
    if (router.embeddedModel) {
      return (
        inferConcreteProviderFamily(router.embeddedModel) ||
        (typeof model === 'string' && model.trim() !== '' ? inferConcreteProviderFamily(model) : '') ||
        inferHostVendorFamily(router.embeddedModel)
      );
    }
    return inferModelProviderFamily(model);
  }

  const concreteFromProvider = inferConcreteProviderFamily(stripped);
  if (concreteFromProvider) return concreteFromProvider;

  if (typeof model === 'string' && model.trim() !== '') {
    const concreteFromModel = inferConcreteProviderFamily(model);
    if (concreteFromModel) return concreteFromModel;
  }

  const hostFromProvider = inferHostVendorFamily(stripped);
  if (hostFromProvider) return hostFromProvider;

  if (typeof model === 'string' && model.trim() !== '') {
    const hostFromModel = inferHostVendorFamily(model);
    if (hostFromModel) return hostFromModel;
  }

  return allowUnknown ? folded : '';
}
