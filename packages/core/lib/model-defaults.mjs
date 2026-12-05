// Single canonical table of default model identifiers per provider and tier.
// Shared by HTTP API providers (llm.mjs) and headless CLI providers (cli-providers.mjs)
// so API and CLI model defaults stay aligned.

export const DEFAULT_ANTHROPIC_MODELS = Object.freeze({
  cheap: 'claude-haiku-4-5',
  mid: 'claude-sonnet-4-6',
  frontier: 'claude-opus-4-8',
});

export const DEFAULT_OPENAI_MODELS = Object.freeze({
  cheap: 'gpt-5-mini',
  mid: 'gpt-5.1',
  frontier: 'gpt-5.1',
});

export const DEFAULT_GEMINI_MODELS = Object.freeze({
  cheap: 'gemini-2.5-flash',
  mid: 'gemini-2.5-pro',
  frontier: 'gemini-2.5-pro',
});

// Antigravity CLI expects display-name model labels distinct from HTTP API slugs.
export const DEFAULT_AGY_MODELS = Object.freeze({
  cheap: 'Gemini 3.5 Flash (Medium)',
  mid: 'Claude Sonnet 4.6 (Thinking)',
  frontier: 'Claude Opus 4.6 (Thinking)',
});

export const DEFAULT_PROVIDER_MODELS = Object.freeze({
  anthropic: DEFAULT_ANTHROPIC_MODELS,
  'claude-cli': DEFAULT_ANTHROPIC_MODELS,
  openai: DEFAULT_OPENAI_MODELS,
  'codex-cli': DEFAULT_OPENAI_MODELS,
  gemini: DEFAULT_GEMINI_MODELS,
  agy: DEFAULT_AGY_MODELS,
});
