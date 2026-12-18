// Orchestration logic for the coldstart gate.
// Calls the LLM (or returns prompt for --prompt-only), parses results.

import { ADLC_DIR, complete as coreComplete, extractJson as coreExtractJson, detectProvider, resolveModel } from '@adlc/core';
import { ticketHash } from '@adlc/tickets';
import { loadFiltered } from '@adlc/gate-manifest/lib/show.mjs';
import { buildPrompt, SYSTEM_PROMPT, ticketToText } from './prompt.mjs';
import {
  findCachedVerdict,
  trustedCacheEntries,
  indexManifestByTicket,
  resolveCachePublicKey,
  GATE_NAME,
} from './cache.mjs';
import { normalizeGaps, UNREADABLE_VERDICT_PREFIX } from './normalize-gaps.mjs';
import { oversizeGap, checkTicketOffline, checkAllOffline } from './offline.mjs';

export { oversizeGap, checkTicketOffline, checkAllOffline };

/**
 * Build a checkTicket function bound to specific complete/extractJson
 * implementations. Used for unit testing without network access.
 *
 * @param {Function} completeFn - async (opts) => string
 * @param {Function} extractJsonFn - (text) => object
 */
export function buildCheckTicket(completeFn, extractJsonFn, tier = 'cheap') {
  return async function checkTicketWith(ticket) {
    const oversize = oversizeGap(ticket);
    if (oversize) return { id: ticket.id, gaps: [oversize], usage: null };
    const prompt = buildPrompt(ticket);
    let usage = null;
    const raw = await completeFn({
      tier,
      system: SYSTEM_PROMPT,
      prompt,
      maxTokens: 1024,
      onUsage: (u) => { usage = u; },
    });
    const parsed = extractJsonFn(raw);
    const gaps = normalizeGaps(parsed);
    return { id: ticket.id, gaps, usage };
  };
}

/**
 * Run a single cold-start check against a ticket.
 * Returns { id, gaps: [{what, why_blocking}] }.
 * Throws on LLM/network errors (caller handles with opError).
 */
export async function checkTicket(ticket, tier = 'cheap') {
  const mockEnv = process.env.ADLC_GATE_MOCK_RESPONSE;
  if (mockEnv !== undefined && process.env.NODE_ENV === 'test') {
    let parsed;
    try {
      parsed = JSON.parse(mockEnv);
    } catch (e) {
      throw new Error(`${UNREADABLE_VERDICT_PREFIX} ADLC_GATE_MOCK_RESPONSE is not valid JSON (${e.message})`);
    }
    const gaps = normalizeGaps(parsed);
    return { id: ticket.id, gaps, usage: null, mocked: true };
  }
  return buildCheckTicket(coreComplete, coreExtractJson, tier)(ticket);
}

/**
 * Resolve the model id that a real (non-mock) checkTicket call for this tier
 * would use, WITHOUT making an LLM call.
 *
 * @param {string} tier
 * @param {object} [env]
 * @returns {string|null}
 */
export function resolveExpectedModel(tier, env = process.env) {
  const provider = detectProvider(env);
  if (!provider) return null;
  return resolveModel(provider, { tier }, env);
}

export const DEFAULT_LLM_CONCURRENCY = 4;

/**
 * Run cold-start checks for every ticket in the array.
 *
 * @param {object[]} tickets
 * @param {string} [tier]
 * @param {object} [opts]
 * @returns {Promise<Array<{id:string, gaps:object[], usage:object|null, cached:boolean, cacheSkipped:number}>>}
 */
export async function checkAll(tickets, tier = 'cheap', opts = {}) {
  const {
    force = false,
    maxAgeMs = null,
    now = Date.now(),
    dir,
    key = null,
    publicKey,
    env = process.env,
    concurrency = DEFAULT_LLM_CONCURRENCY,
    checkTicketFn = (ticket) => checkTicket(ticket, tier),
    loadCacheEntriesFn,
    loadAllCacheEntriesFn = () => loadFiltered({ dir }),
    resolveModelFn = () => resolveExpectedModel(tier, env),
  } = opts;

  const mockSeamActive = isMockSeamActive(env);
  const model = (force || mockSeamActive) ? null : resolveModelFn();
  const effectivePublicKey = publicKey !== undefined
    ? publicKey
    : (force || mockSeamActive)
      ? null
      : (typeof dir === 'string' && dir.length > 0)
        ? resolveCachePublicKey(dir)
        : (!loadCacheEntriesFn && !opts.loadAllCacheEntriesFn)
          ? resolveCachePublicKey(ADLC_DIR)
          : null;
  const lookup = cacheLookupState({ force, model, key, publicKey: effectivePublicKey, mockSeamActive }) === 'enabled';

  const results = new Array(tickets.length);
  const auditQueue = [];

  // Load the manifest forest once per checkAll() invocation (O(T + M)) when
  // no per-ticket loader was injected, attributing skipped lines only to the
  // first ticket that triggers the forest read so totals match actual skipped lines.
  let batchByTicket = null;

  for (let i = 0; i < tickets.length; i++) {
    const ticket = tickets[i];
    const oversize = oversizeGap(ticket);
    if (oversize) {
      results[i] = { id: ticket.id, gaps: [oversize], usage: null, cached: false, oversize: true, cacheSkipped: 0 };
      continue;
    }
    if (lookup) {
      const hash = ticketHash(ticket);
      let trusted;
      let skippedCount;
      if (loadCacheEntriesFn) {
        const { entries, skipped } = loadedCacheShape(loadCacheEntriesFn(ticket.id));
        trusted = trustedCacheEntries(entries, { key, publicKey: effectivePublicKey });
        skippedCount = skipped.length;
      } else {
        if (batchByTicket === null) {
          const { entries, skipped } = loadedCacheShape(loadAllCacheEntriesFn());
          const coldstartEntries = entries.filter((e) => e && e.gate === GATE_NAME);
          batchByTicket = indexManifestByTicket(
            trustedCacheEntries(coldstartEntries, { key, publicKey: effectivePublicKey }),
          );
          skippedCount = skipped.length;
        } else {
          skippedCount = 0;
        }
        trusted = batchByTicket.get(ticket.id) ?? [];
      }
      const cached = findCachedVerdict(trusted, { ticketHash: hash, model, textChars: ticketToText(ticket).length, maxAgeMs, now });
      if (cached) {
        results[i] = { id: ticket.id, gaps: cached.gaps, usage: null, cached: true, cacheSkipped: skippedCount };
        continue;
      }
      auditQueue.push({ index: i, ticket, cacheSkipped: skippedCount });
      continue;
    }
    auditQueue.push({ index: i, ticket, cacheSkipped: 0 });
  }

  if (auditQueue.length > 0) {
    const limit = Number.isInteger(concurrency) && concurrency >= 1
      ? concurrency
      : DEFAULT_LLM_CONCURRENCY;
    let nextIdx = 0;
    let firstError = null;

    async function worker() {
      while (firstError === null && nextIdx < auditQueue.length) {
        const item = auditQueue[nextIdx++];
        try {
          const result = await checkTicketFn(item.ticket);
          results[item.index] = { ...result, cached: false, cacheSkipped: item.cacheSkipped };
        } catch (err) {
          if (firstError === null) firstError = err;
          return;
        }
      }
    }

    const workerCount = Math.min(limit, auditQueue.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (firstError !== null) throw firstError;
  }

  return results;
}

/**
 * True when the test-only ADLC_GATE_MOCK_RESPONSE seam is active.
 */
export function isMockSeamActive(env = process.env) {
  return env.ADLC_GATE_MOCK_RESPONSE !== undefined && env.NODE_ENV === 'test';
}

/**
 * Decide whether the verdict cache is consulted.
 *
 *   'enabled'  — force off, provider resolved, and HMAC key or Ed25519 public key present
 *   'no-key'   — cache would be consulted, but neither HMAC key nor admin.pub is available
 *   'disabled' — --force, mock seam, or no provider
 *
 * @param {object} o
 * @param {boolean} o.force
 * @param {string|null} o.model
 * @param {string|null} o.key
 * @param {string|null} [o.publicKey]
 * @param {boolean} o.mockSeamActive
 * @returns {'enabled'|'no-key'|'disabled'}
 */
export function cacheLookupState({ force, model, key, publicKey = null, mockSeamActive }) {
  if (force || mockSeamActive || !model) return 'disabled';
  const hasKey = typeof key === 'string' && key.length > 0;
  const hasPublicKey = typeof publicKey === 'string' && publicKey.length > 0;
  if (!hasKey && !hasPublicKey) return 'no-key';
  return 'enabled';
}

function loadedCacheShape(loaded) {
  if (!loaded || !Array.isArray(loaded.entries) || !Array.isArray(loaded.skipped)) {
    throw new Error('coldstart: cache loader must return { entries, skipped } (gate-manifest loadFiltered shape)');
  }
  return loaded;
}

/**
 * Sum per-ticket usage from checkAll's results into one manifest-shaped
 * `data.usage` object.
 *
 * @param {Array<{id:string, gaps:object[], usage:object|null}>} results
 * @returns {{inputTokens:number, outputTokens:number, cachedTokens:number, provider:string, model:string, tier:string}|null}
 */
export function aggregateCheckAllUsage(results) {
  const withUsage = results.filter((r) => r.usage);
  if (withUsage.length === 0) return null;
  const { provider, model, tier } = withUsage[0].usage;
  return withUsage.reduce(
    (acc, r) => ({
      inputTokens: acc.inputTokens + (r.usage.inputTokens ?? 0),
      outputTokens: acc.outputTokens + (r.usage.outputTokens ?? 0),
      cachedTokens: acc.cachedTokens + (r.usage.cachedTokens ?? 0),
      provider,
      model,
      tier,
    }),
    { inputTokens: 0, outputTokens: 0, cachedTokens: 0, provider, model, tier },
  );
}
