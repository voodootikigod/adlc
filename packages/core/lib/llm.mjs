// LLM provider detection and completion. Zero dependencies, native fetch.
//
// Tiers: 'cheap' | 'mid' | 'frontier'. Defaults below are overridable:
//   ADLC_PROVIDER        force provider: anthropic | openai | gemini | agy
//   ADLC_MODEL_CHEAP     model id for the cheap tier
//   ADLC_MODEL_MID       model id for the mid tier
//   ADLC_MODEL_FRONTIER  model id for the frontier tier
//
// The 'agy' provider runs completions through the Antigravity CLI (`agy --print`)
// instead of an HTTP API. Opt-in: set ADLC_AGY=1 (or a binary path) or force
// with ADLC_PROVIDER=agy. Extra knobs: ADLC_AGY_TIMEOUT (default 300s),
// ADLC_AGY_SANDBOX=1.

import {
  CLAUDE_CLI_MODELS,
  CODEX_CLI_MODELS,
  claudeCliSend,
  codexCliSend,
} from './cli-providers.mjs';
import {
  DEFAULT_HTTP_TIMEOUT_MS,
  agySend,
  extractJson,
  isAgyTimeout,
  parseAgyTimeoutMs,
} from './llm-agy.mjs';
import { DEFAULT_PROVIDER_MODELS } from './model-defaults.mjs';

export { inferModelProviderFamily, normalizeProviderFamily } from './model-family.mjs';
export { DEFAULT_PROVIDER_MODELS } from './model-defaults.mjs';
export { extractJson, isAgyTimeout, parseAgyTimeoutMs };

// Env values that explicitly disable a feature flag.
function envEnabled(v) {
  return v !== undefined && v !== '' && !['0', 'false', 'no', 'off', 'disabled'].includes(v.toLowerCase());
}

const MAX_HTTP_TIMEOUT_MS = 2_147_483_647;

function resolveHttpTimeoutMs(timeoutMs, env = process.env) {
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return Math.min(Math.max(1, Math.round(timeoutMs)), MAX_HTTP_TIMEOUT_MS);
  }
  const fromEnv = Number(env?.ADLC_HTTP_TIMEOUT_MS);
  if (Number.isFinite(fromEnv) && fromEnv > 0) {
    return Math.min(Math.max(1, Math.round(fromEnv)), MAX_HTTP_TIMEOUT_MS);
  }
  return DEFAULT_HTTP_TIMEOUT_MS;
}

function usageFromAnthropic(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    inputTokens: raw.input_tokens ?? 0,
    outputTokens: raw.output_tokens ?? 0,
    cachedTokens: (raw.cache_read_input_tokens ?? 0) + (raw.cache_creation_input_tokens ?? 0),
  };
}

function usageFromOpenAI(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    inputTokens: raw.prompt_tokens ?? 0,
    outputTokens: raw.completion_tokens ?? 0,
    cachedTokens: raw.prompt_tokens_details?.cached_tokens ?? 0,
  };
}

/** Gemini reports thinking tokens separately from candidates; both are billed output. */
export function usageFromGemini(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    inputTokens: raw.promptTokenCount ?? 0,
    outputTokens: (raw.candidatesTokenCount ?? 0) + (raw.thoughtsTokenCount ?? 0),
    cachedTokens: raw.cachedContentTokenCount ?? 0,
  };
}

const PROVIDERS = [
  {
    name: 'anthropic',
    envKey: 'ANTHROPIC_API_KEY',
    models: DEFAULT_PROVIDER_MODELS.anthropic,
    async send({ apiKey, model, system, prompt, maxTokens, cacheable, timeoutMs }, env = process.env) {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal: AbortSignal.timeout(resolveHttpTimeoutMs(timeoutMs, env)),
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          ...(system
            ? { system: cacheable ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] : system }
            : {}),
          messages: [{
            role: 'user',
            content: cacheable ? [{ type: 'text', text: prompt, cache_control: { type: 'ephemeral' } }] : prompt,
          }],
        }),
      });
      if (!res.ok) throw new Error(`anthropic ${res.status}: ${await res.text()}`);
      const data = await res.json();
      const text = (data.content ?? []).map((b) => b.text ?? '').join('');
      return { text, usage: usageFromAnthropic(data.usage) };
    },
  },
  {
    name: 'openai',
    envKey: 'OPENAI_API_KEY',
    models: DEFAULT_PROVIDER_MODELS.openai,
    async send({ apiKey, model, system, prompt, maxTokens, timeoutMs }, env = process.env) {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        signal: AbortSignal.timeout(resolveHttpTimeoutMs(timeoutMs, env)),
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          max_completion_tokens: maxTokens,
          messages: [
            ...(system ? [{ role: 'system', content: system }] : []),
            { role: 'user', content: prompt },
          ],
        }),
      });
      if (!res.ok) throw new Error(`openai ${res.status}: ${await res.text()}`);
      const data = await res.json();
      const text = data.choices?.[0]?.message?.content ?? '';
      return { text, usage: usageFromOpenAI(data.usage) };
    },
  },
  {
    name: 'gemini',
    envKey: 'GEMINI_API_KEY',
    models: DEFAULT_PROVIDER_MODELS.gemini,
    async send({ apiKey, model, system, prompt, maxTokens, timeoutMs }, env = process.env) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const res = await fetch(url, {
        method: 'POST',
        signal: AbortSignal.timeout(resolveHttpTimeoutMs(timeoutMs, env)),
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: maxTokens },
        }),
      });
      if (!res.ok) throw new Error(`gemini ${res.status}: ${await res.text()}`);
      const data = await res.json();
      const text = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
      return { text, usage: usageFromGemini(data.usageMetadata) };
    },
  },
  {
    name: 'agy',
    envKey: 'ADLC_AGY',
    isCli: true,
    models: DEFAULT_PROVIDER_MODELS.agy,
    send: agySend,
  },
];

const CLI_PROVIDERS = [
  {
    name: 'claude-cli',
    envKey: 'ADLC_CLAUDE_CLI',
    isCli: true,
    models: CLAUDE_CLI_MODELS,
    send: ({ apiKey, model, system, prompt, timeoutMs }, env = process.env) =>
      claudeCliSend(apiKey, model, system, prompt, { timeoutMs, env }),
  },
  {
    name: 'codex-cli',
    envKey: 'ADLC_CODEX_CLI',
    isCli: true,
    models: CODEX_CLI_MODELS,
    send: ({ apiKey, model, system, prompt, timeoutMs }, env = process.env) =>
      codexCliSend(apiKey, model, system, prompt, { timeoutMs, env }),
  },
];

const ALL_PROVIDERS = [...PROVIDERS, ...CLI_PROVIDERS];

/** Built-in default provider names in auto-detect priority order. */
export const PROVIDER_NAMES = PROVIDERS.map((p) => p.name);
/** All subprocess CLI provider names (including agy, claude-cli, and codex-cli). */
export const CLI_PROVIDER_NAMES = Object.freeze(ALL_PROVIDERS.filter((p) => p.isCli).map((p) => p.name));

/**
 * Detect the first available provider (or the one forced by `forceProvider` or `ADLC_PROVIDER`).
 * Returns { name, apiKey, models, ... } or null when none is available.
 */
export function detectProvider(env = process.env, forceProvider) {
  const forced = forceProvider || env.ADLC_PROVIDER;
  const candidates = forced ? ALL_PROVIDERS.filter((p) => p.name === forced) : ALL_PROVIDERS;
  for (const p of candidates) {
    const apiKey = env[p.envKey];
    if (p.isCli) {
      if (envEnabled(apiKey)) return { ...p, apiKey };
      if (forced === p.name) return { ...p, apiKey: '1' };
    } else if (apiKey) {
      return { ...p, apiKey };
    }
  }
  return null;
}

/** Resolve a tier ('cheap'|'mid'|'frontier') or explicit model id to a model id. */
export function resolveModel(provider, { tier = 'mid', model } = {}, env = process.env) {
  if (model) return model;
  const override = env[`ADLC_MODEL_${tier.toUpperCase()}`];
  if (override) return override;
  const resolved = provider.models[tier];
  if (!resolved) throw new Error(`unknown tier: ${tier}`);
  return resolved;
}

/** Single completion returning the text string. Throws on missing provider or transport error. */
export async function complete(opts, env = process.env) {
  const provider = detectProvider(env, opts.provider);
  if (!provider) {
    throw new Error(
      opts.provider
        ? `provider "${opts.provider}" is not available — set its API key ` +
          `(or ADLC_AGY for agy), or omit --provider to auto-detect`
        : 'no LLM provider configured — set ANTHROPIC_API_KEY, OPENAI_API_KEY, or GEMINI_API_KEY (or use --prompt-only)'
    );
  }
  const model = resolveModel(provider, opts, env);
  const { text, usage } = await provider.send(
    {
      apiKey: provider.apiKey,
      model,
      system: opts.system,
      prompt: opts.prompt,
      maxTokens: opts.maxTokens ?? 4096,
      cacheable: opts.cacheable ?? false,
      timeoutMs: opts.timeoutMs,
    },
    env
  );
  if (typeof opts.onUsage === 'function' && usage) {
    opts.onUsage({ ...usage, provider: provider.name, model, tier: opts.tier });
  }
  if (typeof opts.onCompleteMeta === 'function') {
    opts.onCompleteMeta({
      provider: provider.name,
      model,
      tier: opts.tier,
      attestationMode: provider.isCli ? 'headless-cli' : 'api',
      executionWitnessed: true,
      usage: usage ?? null,
    });
  }
  return text;
}

/** Fan out N independent completions of the same prompt against one provider. */
export async function fan(opts, n, env = process.env) {
  const fanOpts = { cacheable: true, ...opts };
  const results = await Promise.allSettled(
    Array.from({ length: n }, () => complete(fanOpts, env))
  );
  return results.map((r) =>
    r.status === 'fulfilled' ? { ok: true, value: r.value } : { ok: false, error: String(r.reason) }
  );
}

/** Fan a single prompt across N distinct named providers. */
export async function fanProviders(opts, providerNames, env = process.env) {
  const results = await Promise.allSettled(
    providerNames.map((name) => complete({ ...opts, provider: name }, env))
  );
  return results.map((r, i) =>
    r.status === 'fulfilled'
      ? { ok: true, value: r.value, provider: providerNames[i] }
      : { ok: false, error: String(r.reason), provider: providerNames[i] }
  );
}
