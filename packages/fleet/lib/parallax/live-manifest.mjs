// Live manifest recording & recorded-verdict classification for parallax.
// Library helper: honors explicit `key` only (never reads ambient process.env).

export const FAILING_VERDICT_VALUES = new Set([
  'fail', 'failed', 'blocked', 'clarify', 'needs-attention', 'ambiguous', 'reject', 'rejected',
]);

export function isFailingRecordedVerdict(verdict) {
  const raw = typeof verdict === 'string' ? verdict.trim() : '';
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const v = typeof parsed.verdict === 'string' ? parsed.verdict.trim().toLowerCase() : '';
      const s = typeof parsed.status === 'string' ? parsed.status.trim().toLowerCase() : '';
      if (FAILING_VERDICT_VALUES.has(v) || FAILING_VERDICT_VALUES.has(s)) return true;
      if (parsed.pass === false || parsed.passed === false || parsed.gate === false || parsed.blocked === true) return true;
      return false;
    }
  } catch { /* plain text verdict */ }
  return /^\s*(?:verdict\s*:\s*)?(?:fail|failed|blocked|clarify|needs-attention|ambiguous|reject|rejected)\b/i.test(raw);
}

export function sumUsageMetas(metas) {
  const withUsage = (metas ?? []).filter((m) => m && m.usage);
  if (withUsage.length === 0) return null;
  return withUsage.reduce(
    (acc, m) => ({
      inputTokens: acc.inputTokens + (m.usage.inputTokens ?? 0),
      outputTokens: acc.outputTokens + (m.usage.outputTokens ?? 0),
      cachedTokens: acc.cachedTokens + (m.usage.cachedTokens ?? 0),
    }),
    { inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
  );
}

/**
 * Record a live parallax gate verdict into `.adlc/manifest.jsonl` strictly AFTER
 * gate evaluation. Passing runs record `executionWitnessed: true, pass: true,
 * gate: true, verdict: 'pass'`; failing runs record `executionWitnessed: false,
 * pass: false, gate: false, verdict: 'fail'` so a failed parallax check can never
 * satisfy downstream P1 architectural assertions while still accounting for usage.
 */
export async function recordLiveManifest({
  mode,
  ticket,
  dir = '.adlc',
  key = null,
  metas = [],
  passed,
  verdictDetails = null,
  providers = null,
  families = null,
  recordFn = null,
} = {}) {
  if (!ticket || !Array.isArray(metas) || metas.length === 0) {
    return null;
  }
  const normalizedKey = typeof key === 'string' && key.length > 0 ? key : null;
  const lastMeta = metas[metas.length - 1];
  const summedUsage = sumUsageMetas(metas);
  const gatePassed = passed === true;
  const data = {
    mode,
    provider: lastMeta.provider,
    model: lastMeta.model,
    tier: lastMeta.tier ?? 'mid',
    attestationMode: lastMeta.attestationMode,
    executionWitnessed: gatePassed,
    pass: gatePassed,
    gate: gatePassed,
    verdict: gatePassed ? 'pass' : 'fail',
    usageStatus: summedUsage ? 'reported' : 'unreported',
    ...(summedUsage ? { usage: summedUsage } : {}),
    ...(verdictDetails && typeof verdictDetails === 'object' ? verdictDetails : {}),
    ...(Array.isArray(providers) && providers.length > 0
      ? {
          providers,
          families: Array.isArray(families) ? families : [],
          crossFamily: Array.isArray(families) && families.length >= 2,
        }
      : {}),
  };

  let doRecord = recordFn;
  if (typeof doRecord !== 'function') {
    const mod = await import('@adlc/gate-manifest/lib/record.mjs');
    doRecord = mod.record;
  }

  return doRecord({
    gate: 'parallax',
    ticket,
    dir: dir || '.adlc',
    key: normalizedKey,
    rawData: JSON.stringify(data),
  });
}
