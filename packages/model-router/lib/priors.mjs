/**
 * Prior success rate computation from the manifest ledger.
 *
 * Accepts both real gate-manifest build entries (`gate: 'p4' | 'p4-build' | 'build'`
 * with fields under `entry.data` / `entry.data.usage`) and legacy `{ type: 'build', ... }`
 * entries. Concrete model IDs are mapped to canonical tiers (`cheap`, `mid`, `frontier`)
 * so Laplace-smoothed success rates pool cleanly per tier:
 *   rate = (passes + 1) / (n + 2)
 *
 * Per-category rates are only returned when a (tier, category) bucket has >= 3 samples.
 * The global (per-tier) rate is always available.
 */

import { canonicalJson, DEFAULT_PROVIDER_MODELS } from '@adlc/core';

const TIERS = ['cheap', 'mid', 'frontier'];
const BUILD_GATES = new Set(['p4', 'p4-build', 'build']);

const EXACT_MODEL_TIER = new Map();
for (const tier of TIERS) {
  for (const models of Object.values(DEFAULT_PROVIDER_MODELS)) {
    const modelId = models?.[tier];
    if (typeof modelId === 'string' && modelId.trim()) {
      const normalized = modelId.trim().toLowerCase();
      if (!EXACT_MODEL_TIER.has(normalized)) {
        EXACT_MODEL_TIER.set(normalized, tier);
      }
    }
  }
}

const HAIKU_RE = /(?:^|[\s/:._-])haiku(?:$|[\s/:._0-9-])/;
const SONNET_RE = /(?:^|[\s/:._-])sonnet(?:$|[\s/:._0-9-])/;
const OPUS_RE = /(?:^|[\s/:._-])(?:opus|fable)(?:$|[\s/:._0-9-])/;
const GPT_RE = /(?:^|[\s/:._-])gpt(?:$|[\s/:._0-9-])/;
const O_SERIES_RE = /(?:^|[\s/:._-])o[134](?:$|[\s/:._-])/;
const GEMINI_RE = /(?:^|[\s/:._-])gemini(?:$|[\s/:._0-9-])/;
const MINI_NANO_RE = /(?:^|[\s/:._-])(?:mini|nano)(?:$|[\s/:._0-9-])/;
const PRO_RE = /(?:^|[\s/:._-])pro(?:$|[\s/:._0-9-])/;
const FLASH_RE = /(?:^|[\s/:._-])flash(?:$|[\s/:._0-9-])/;
const PRO_ULTRA_RE = /(?:^|[\s/:._-])(?:pro|ultra)(?:$|[\s/:._0-9-])/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isBuildEntry(entry) {
  return entry.type === 'build' || (typeof entry.gate === 'string' && BUILD_GATES.has(entry.gate));
}

/**
 * Map a tier literal or concrete model identifier to its canonical ADLC tier.
 *
 * @param {string} raw
 * @returns {'cheap'|'mid'|'frontier'|null}
 */
export function modelToTier(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (TIERS.includes(s)) return s;

  const exact = EXACT_MODEL_TIER.get(s);
  if (exact) return exact;

  if (HAIKU_RE.test(s)) return 'cheap';
  if (SONNET_RE.test(s)) return 'mid';
  if (OPUS_RE.test(s)) return 'frontier';

  if (GPT_RE.test(s)) {
    if (MINI_NANO_RE.test(s)) return 'cheap';
    if (PRO_RE.test(s)) return 'frontier';
    return 'mid';
  }
  if (O_SERIES_RE.test(s)) {
    return MINI_NANO_RE.test(s) ? 'cheap' : 'frontier';
  }
  if (GEMINI_RE.test(s)) {
    if (FLASH_RE.test(s)) return 'cheap';
    if (PRO_ULTRA_RE.test(s)) return 'mid';
    return null;
  }

  return null;
}

function buildCategoryIndex(opts) {
  const catByTicket = new Map();
  if (!isPlainObject(opts)) return catByTicket;

  const { ticketCategories, tickets } = opts;
  if (ticketCategories instanceof Map) {
    for (const [id, cat] of ticketCategories.entries()) {
      const cleanId = nonEmptyString(id);
      const cleanCat = nonEmptyString(cat);
      if (cleanId && cleanCat) catByTicket.set(cleanId, cleanCat);
    }
  } else if (isPlainObject(ticketCategories)) {
    for (const [id, cat] of Object.entries(ticketCategories)) {
      const cleanId = nonEmptyString(id);
      const cleanCat = nonEmptyString(cat);
      if (cleanId && cleanCat) catByTicket.set(cleanId, cleanCat);
    }
  }

  if (Array.isArray(tickets)) {
    for (const ticket of tickets) {
      if (!isPlainObject(ticket)) continue;
      const cleanId = nonEmptyString(ticket.id);
      const cleanCat = nonEmptyString(ticket.category);
      if (cleanId && cleanCat && !catByTicket.has(cleanId)) {
        catByTicket.set(cleanId, cleanCat);
      }
    }
  }
  return catByTicket;
}

function resolveBucketKey(entry, data, usage) {
  const candidates = [
    data?.tier,
    usage?.tier,
    data?.model,
    usage?.model,
    entry.tier,
    entry.model,
  ];
  for (const candidate of candidates) {
    const mapped = modelToTier(candidate);
    if (mapped) return mapped;
  }
  for (const fallback of [data?.model, usage?.model, entry.model]) {
    const raw = nonEmptyString(fallback);
    if (raw) return raw;
  }
  return null;
}

function safeSet(obj, key, value) {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Build a prior success map from manifest entries.
 *
 * @param {Array} entries - All manifest ledger entries
 * @param {object} [opts]
 * @param {Array} [opts.tickets] - Optional ticket list for ticket-id -> category fallback
 * @param {Map|object} [opts.ticketCategories] - Optional explicit ticket-id -> category map
 * @returns {{
 *   global: { [model]: { passes, n, rate } },
 *   byCategory: { [category]: { [model]: { passes, n, rate } } }
 * }}
 */
export function buildPriors(entries, opts = {}) {
  const global = new Map();
  const byCat = new Map();
  const seen = new Set();
  const catByTicket = buildCategoryIndex(opts);

  for (const entry of entries ?? []) {
    if (!isPlainObject(entry) || !isBuildEntry(entry)) continue;
    const data = isPlainObject(entry.data) ? entry.data : null;
    const usage = isPlainObject(data?.usage) ? data.usage : null;

    const firstPass = typeof data?.firstPass === 'boolean'
      ? data.firstPass
      : typeof entry.firstPass === 'boolean'
        ? entry.firstPass
        : null;
    if (firstPass === null) continue;

    const bucketKey = resolveBucketKey(entry, data, usage);
    if (!bucketKey) continue;

    const fingerprint = canonicalJson(entry);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);

    let globalBucket = global.get(bucketKey);
    if (!globalBucket) {
      globalBucket = { passes: 0, n: 0 };
      global.set(bucketKey, globalBucket);
    }
    globalBucket.n += 1;
    if (firstPass) globalBucket.passes += 1;

    const ticketId = nonEmptyString(entry.ticket) ?? nonEmptyString(data?.ticket);
    const category = nonEmptyString(data?.category)
      ?? nonEmptyString(entry.category)
      ?? (ticketId ? catByTicket.get(ticketId) ?? null : null);

    if (category) {
      let catModels = byCat.get(category);
      if (!catModels) {
        catModels = new Map();
        byCat.set(category, catModels);
      }
      let catBucket = catModels.get(bucketKey);
      if (!catBucket) {
        catBucket = { passes: 0, n: 0 };
        catModels.set(bucketKey, catBucket);
      }
      catBucket.n += 1;
      if (firstPass) catBucket.passes += 1;
    }
  }

  const globalRates = {};
  for (const [model, bucket] of global.entries()) {
    safeSet(globalRates, model, {
      passes: bucket.passes,
      n: bucket.n,
      rate: (bucket.passes + 1) / (bucket.n + 2),
    });
  }

  const catRates = {};
  for (const [cat, models] of byCat.entries()) {
    const rates = {};
    for (const [model, bucket] of models.entries()) {
      if (bucket.n >= 3) {
        safeSet(rates, model, {
          passes: bucket.passes,
          n: bucket.n,
          rate: (bucket.passes + 1) / (bucket.n + 2),
        });
      }
    }
    safeSet(catRates, cat, rates);
  }

  return { global: globalRates, byCategory: catRates };
}

/**
 * Given priors and an optional category, find the best tier (highest rate)
 * among tiers with >= 3 samples. Falls back to 'mid' if no tier qualifies.
 *
 * @param {{ global, byCategory }} priors
 * @param {string} [category]
 * @returns {'cheap'|'mid'|'frontier'}
 */
export function bestTierFromPriors(priors, category) {
  if (category && priors?.byCategory && Object.hasOwn(priors.byCategory, category)) {
    const best = pickBestTier(priors.byCategory[category]);
    if (best) return best;
  }

  const best = pickBestTier(priors?.global);
  if (best) return best;

  return 'mid';
}

function pickBestTier(modelMap) {
  if (!isPlainObject(modelMap)) return null;
  const pooled = Object.create(null);
  for (const [key, bucket] of Object.entries(modelMap)) {
    if (!isPlainObject(bucket)) continue;
    const tier = modelToTier(key);
    if (!tier) continue;
    if (!pooled[tier]) {
      pooled[tier] = { passes: 0, n: 0, rate: null, count: 0 };
    }
    const target = pooled[tier];
    target.count += 1;
    if (typeof bucket.passes === 'number' && typeof bucket.n === 'number') {
      target.passes += bucket.passes;
      target.n += bucket.n;
      target.rate = target.count === 1 && typeof bucket.rate === 'number' ? bucket.rate : null;
    } else if (typeof bucket.n === 'number' && typeof bucket.rate === 'number') {
      if (target.count === 1 || bucket.rate > (target.rate ?? -1)) {
        target.n = bucket.n;
        target.rate = bucket.rate;
      }
    }
  }

  let bestTier = null;
  let bestRate = -1;
  for (const tier of TIERS) {
    const bucket = pooled[tier];
    if (!bucket || bucket.n < 3) continue;
    const rate = bucket.rate !== null ? bucket.rate : (bucket.passes + 1) / (bucket.n + 2);
    if (rate > bestRate) {
      bestRate = rate;
      bestTier = tier;
    }
  }
  return bestTier;
}
