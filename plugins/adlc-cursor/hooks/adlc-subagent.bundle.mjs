#!/usr/bin/env node

// packages/hook-engine/lib/entry.mjs
import { closeSync, lstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath as fileURLToPath2, pathToFileURL } from "node:url";

// packages/core/lib/cli-providers.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

// packages/core/lib/model-defaults.mjs
var DEFAULT_ANTHROPIC_MODELS = Object.freeze({
  cheap: "claude-haiku-4-5",
  mid: "claude-sonnet-4-6",
  frontier: "claude-opus-4-8"
});
var DEFAULT_OPENAI_MODELS = Object.freeze({
  cheap: "gpt-5-mini",
  mid: "gpt-5.1",
  frontier: "gpt-5.1"
});
var DEFAULT_GEMINI_MODELS = Object.freeze({
  cheap: "gemini-2.5-flash",
  mid: "gemini-2.5-pro",
  frontier: "gemini-2.5-pro"
});
var DEFAULT_AGY_MODELS = Object.freeze({
  cheap: "Gemini 3.5 Flash (Medium)",
  mid: "Claude Sonnet 4.6 (Thinking)",
  frontier: "Claude Opus 4.6 (Thinking)"
});
var DEFAULT_PROVIDER_MODELS = Object.freeze({
  anthropic: DEFAULT_ANTHROPIC_MODELS,
  "claude-cli": DEFAULT_ANTHROPIC_MODELS,
  openai: DEFAULT_OPENAI_MODELS,
  "codex-cli": DEFAULT_OPENAI_MODELS,
  gemini: DEFAULT_GEMINI_MODELS,
  agy: DEFAULT_AGY_MODELS
});

// packages/core/lib/cli-providers.mjs
var CLAUDE_CLI_MODELS = DEFAULT_ANTHROPIC_MODELS;
var CODEX_CLI_MODELS = DEFAULT_OPENAI_MODELS;
function normalizeCliAnthropicUsage(u) {
  if (!u || typeof u !== "object" || Array.isArray(u)) return null;
  return {
    inputTokens: Number(u.input_tokens ?? u.inputTokens ?? 0),
    outputTokens: Number(u.output_tokens ?? u.outputTokens ?? 0),
    cachedTokens: Number((u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cachedTokens ?? 0))
  };
}
var MAX_TIMER_MS = 2147483647;
function sanitizeProviderEnv(envSource = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(envSource ?? {})) {
    if (k === "__adlcCliSpawn" || typeof v !== "string" || k === "ADLC_MANIFEST_KEY" || k === "ADLC_MANIFEST_PRIVATE_KEY" || k === "ADLC_SIGNING_KEY" || k.startsWith("ADLC_ADMIN_")) {
      continue;
    }
    env[k] = v;
  }
  if (!env.HOME && process.env.HOME) env.HOME = process.env.HOME;
  if (!env.PATH && process.env.PATH) env.PATH = process.env.PATH;
  return env;
}
function runCliCommand(bin, args, input, opts = {}) {
  const envSource = opts.env ?? process.env;
  const effectiveNodeEnv = Object.prototype.hasOwnProperty.call(envSource, "NODE_ENV") ? envSource.NODE_ENV : process.env.NODE_ENV;
  const isTest = effectiveNodeEnv === "test";
  const spawnFn = isTest && typeof envSource.__adlcCliSpawn === "function" ? envSource.__adlcCliSpawn : spawn;
  const env = sanitizeProviderEnv(envSource);
  const rawTimeoutMs = Number.isFinite(opts?.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 12e4;
  const timeoutMs = Math.min(rawTimeoutMs, MAX_TIMER_MS);
  const isolatedCwd = mkdtempSync(join(tmpdir(), "adlc-cli-cwd-"));
  const cleanupCwd = () => {
    try {
      rmSync(isolatedCwd, { recursive: true, force: true });
    } catch {
    }
  };
  return new Promise((resolve3, reject) => {
    let child;
    try {
      child = spawnFn(bin, args, {
        shell: false,
        cwd: isolatedCwd,
        stdio: ["pipe", "pipe", "pipe"],
        env
      });
    } catch (err) {
      cleanupCwd();
      return reject(err);
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill("SIGKILL");
      } catch {
      }
      cleanupCwd();
      reject(new Error(`Process timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    const outDecoder = new StringDecoder("utf8");
    const errDecoder = new StringDecoder("utf8");
    try {
      child.stdout.on("data", (d) => {
        stdout += outDecoder.write(d);
      });
      child.stderr.on("data", (d) => {
        stderr += errDecoder.write(d);
      });
      child.stdin.on("error", () => {
      });
      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupCwd();
        reject(err);
      });
      child.on("close", (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupCwd();
        stdout += outDecoder.end();
        stderr += errDecoder.end();
        if (code !== 0) {
          return reject(new Error(`Process exited with code ${code ?? signal}: ${stderr || stdout}`));
        }
        resolve3(stdout);
      });
      child.stdin.end(input);
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        try {
          child.kill("SIGKILL");
        } catch {
        }
        cleanupCwd();
        reject(err);
      }
    }
  });
}
async function claudeCliSend(apiKey, model, system, prompt, opts = {}) {
  const bin = apiKey === "1" || apiKey === "true" ? "claude" : apiKey;
  const args = ["--print", "--output-format", "json", "--tools", "", "--model", model];
  const input = system ? `${system}

---

${prompt}` : prompt;
  const stdout = await runCliCommand(bin, args, input, opts);
  try {
    const data = JSON.parse(stdout);
    if (data && typeof data === "object" && !Array.isArray(data) && typeof data.result === "string") {
      return {
        text: data.result,
        usage: normalizeCliAnthropicUsage(data.usage)
      };
    }
  } catch {
  }
  return { text: stdout, usage: null };
}
async function codexCliSend(apiKey, model, system, prompt, opts = {}) {
  const bin = apiKey === "1" || apiKey === "true" ? "codex" : apiKey;
  const args = ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "-m", model, "-"];
  const input = system ? `${system}

---

${prompt}` : prompt;
  const stdout = await runCliCommand(bin, args, input, opts);
  return { text: stdout, usage: null };
}

// packages/core/lib/llm-agy.mjs
import { spawn as spawn2 } from "node:child_process";
import { StringDecoder as StringDecoder2 } from "node:string_decoder";
var DEFAULT_HTTP_TIMEOUT_MS = 3e5;
var MAX_TIMEOUT_MS = 2147483647;
function isAgyTimeout(out) {
  const lines = out.split("\n").map((l) => l.trim()).filter(Boolean);
  const last = lines.at(-1) ?? "";
  return /^Error: timed out waiting for response\.?$/.test(last) && out.length < 200;
}
function parseAgyTimeoutMs(spec = "300s") {
  const m = String(spec).trim().match(/^(\d+(?:\.\d+)?)\s*(ms|s|m)?$/i);
  if (!m) return DEFAULT_HTTP_TIMEOUT_MS;
  const val = Number(m[1]);
  if (!Number.isFinite(val)) return MAX_TIMEOUT_MS;
  const unit = (m[2] ?? "s").toLowerCase();
  const mult = unit === "ms" ? 1 : unit === "m" ? 6e4 : 1e3;
  const ms = Math.round(val * mult);
  if (!Number.isFinite(ms)) return MAX_TIMEOUT_MS;
  return Math.min(Math.max(1, ms), MAX_TIMEOUT_MS);
}
function agySend({ apiKey, model, system, prompt, timeoutMs }, env = process.env) {
  const bin = apiKey === "1" || apiKey === "true" ? "agy" : apiKey;
  const timeoutSpec = env.ADLC_AGY_TIMEOUT ?? "300s";
  const args = ["--print", "--print-timeout", timeoutSpec, "--model", model];
  if (env.ADLC_AGY_SANDBOX === "1") args.push("--sandbox");
  const input = system ? `${system}

---

${prompt}` : prompt;
  const rawHostTimeoutMs = typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : parseAgyTimeoutMs(timeoutSpec) + 5e3;
  const hostTimeoutMs = Math.min(Math.max(1, Math.round(rawHostTimeoutMs)), MAX_TIMEOUT_MS);
  const effectiveNodeEnv = env && Object.prototype.hasOwnProperty.call(env, "NODE_ENV") ? env.NODE_ENV : process.env.NODE_ENV;
  const isTest = effectiveNodeEnv === "test";
  const spawnFn = isTest && typeof env?.__adlcCliSpawn === "function" ? env.__adlcCliSpawn : spawn2;
  return new Promise((resolve3, reject) => {
    let p;
    try {
      p = spawnFn(bin, args, { stdio: "pipe", env: sanitizeProviderEnv(env) });
    } catch (e) {
      return reject(new Error(`agy spawn failed: ${e.message}`));
    }
    let out = "";
    let err = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        p.kill("SIGKILL");
      } catch {
      }
      reject(new Error("agy: timed out waiting for response"));
    }, hostTimeoutMs);
    const outDecoder = new StringDecoder2("utf8");
    const errDecoder = new StringDecoder2("utf8");
    try {
      p.stdout.on("data", (d) => out += outDecoder.write(d));
      p.stderr.on("data", (d) => err += errDecoder.write(d));
      p.on("error", (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`agy spawn failed: ${e.message}`));
      });
      let stdinError = null;
      p.stdin.on("error", (e) => {
        stdinError = e;
      });
      p.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        out += outDecoder.end();
        err += errDecoder.end();
        if (code !== 0) return reject(new Error(`agy exit ${code}: ${(err || out).slice(-400)}`));
        if (stdinError) return reject(new Error(`agy did not read the full prompt: ${stdinError.message}`));
        if (isAgyTimeout(out)) {
          return reject(new Error("agy: timed out waiting for response"));
        }
        resolve3({ text: out.trimEnd(), usage: null });
      });
      p.stdin.end(input);
    } catch (e) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        try {
          p.kill("SIGKILL");
        } catch {
        }
        reject(e);
      }
    }
  });
}

// packages/core/lib/model-family.mjs
var AMBIGUOUS_ROUTERS = /* @__PURE__ */ new Set(["agy", "antigravity", "jetski"]);
var MAX_AMBIGUOUS_ROUTER_LEN = 0;
for (const r of AMBIGUOUS_ROUTERS) {
  if (r.length + 4 > MAX_AMBIGUOUS_ROUTER_LEN) MAX_AMBIGUOUS_ROUTER_LEN = r.length + 4;
}

// packages/core/lib/llm.mjs
var MAX_HTTP_TIMEOUT_MS = 2147483647;
function resolveHttpTimeoutMs(timeoutMs, env = process.env) {
  if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return Math.min(Math.max(1, Math.round(timeoutMs)), MAX_HTTP_TIMEOUT_MS);
  }
  const fromEnv = Number(env?.ADLC_HTTP_TIMEOUT_MS);
  if (Number.isFinite(fromEnv) && fromEnv > 0) {
    return Math.min(Math.max(1, Math.round(fromEnv)), MAX_HTTP_TIMEOUT_MS);
  }
  return DEFAULT_HTTP_TIMEOUT_MS;
}
function usageFromAnthropic(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    inputTokens: raw.input_tokens ?? 0,
    outputTokens: raw.output_tokens ?? 0,
    cachedTokens: (raw.cache_read_input_tokens ?? 0) + (raw.cache_creation_input_tokens ?? 0)
  };
}
function usageFromOpenAI(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    inputTokens: raw.prompt_tokens ?? 0,
    outputTokens: raw.completion_tokens ?? 0,
    cachedTokens: raw.prompt_tokens_details?.cached_tokens ?? 0
  };
}
function usageFromGemini(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    inputTokens: raw.promptTokenCount ?? 0,
    outputTokens: (raw.candidatesTokenCount ?? 0) + (raw.thoughtsTokenCount ?? 0),
    cachedTokens: raw.cachedContentTokenCount ?? 0
  };
}
var PROVIDERS = [
  {
    name: "anthropic",
    envKey: "ANTHROPIC_API_KEY",
    models: DEFAULT_PROVIDER_MODELS.anthropic,
    async send({ apiKey, model, system, prompt, maxTokens, cacheable, timeoutMs }, env = process.env) {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal: AbortSignal.timeout(resolveHttpTimeoutMs(timeoutMs, env)),
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01"
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          ...system ? { system: cacheable ? [{ type: "text", text: system, cache_control: { type: "ephemeral" } }] : system } : {},
          messages: [{
            role: "user",
            content: cacheable ? [{ type: "text", text: prompt, cache_control: { type: "ephemeral" } }] : prompt
          }]
        })
      });
      if (!res.ok) throw new Error(`anthropic ${res.status}: ${await res.text()}`);
      const data = await res.json();
      const text = (data.content ?? []).map((b) => b.text ?? "").join("");
      return { text, usage: usageFromAnthropic(data.usage) };
    }
  },
  {
    name: "openai",
    envKey: "OPENAI_API_KEY",
    models: DEFAULT_PROVIDER_MODELS.openai,
    async send({ apiKey, model, system, prompt, maxTokens, timeoutMs }, env = process.env) {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        signal: AbortSignal.timeout(resolveHttpTimeoutMs(timeoutMs, env)),
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          max_completion_tokens: maxTokens,
          messages: [
            ...system ? [{ role: "system", content: system }] : [],
            { role: "user", content: prompt }
          ]
        })
      });
      if (!res.ok) throw new Error(`openai ${res.status}: ${await res.text()}`);
      const data = await res.json();
      const text = data.choices?.[0]?.message?.content ?? "";
      return { text, usage: usageFromOpenAI(data.usage) };
    }
  },
  {
    name: "gemini",
    envKey: "GEMINI_API_KEY",
    models: DEFAULT_PROVIDER_MODELS.gemini,
    async send({ apiKey, model, system, prompt, maxTokens, timeoutMs }, env = process.env) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const res = await fetch(url, {
        method: "POST",
        signal: AbortSignal.timeout(resolveHttpTimeoutMs(timeoutMs, env)),
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          ...system ? { systemInstruction: { parts: [{ text: system }] } } : {},
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: maxTokens }
        })
      });
      if (!res.ok) throw new Error(`gemini ${res.status}: ${await res.text()}`);
      const data = await res.json();
      const text = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
      return { text, usage: usageFromGemini(data.usageMetadata) };
    }
  },
  {
    name: "agy",
    envKey: "ADLC_AGY",
    isCli: true,
    models: DEFAULT_PROVIDER_MODELS.agy,
    send: agySend
  }
];
var CLI_PROVIDERS = [
  {
    name: "claude-cli",
    envKey: "ADLC_CLAUDE_CLI",
    isCli: true,
    models: CLAUDE_CLI_MODELS,
    send: ({ apiKey, model, system, prompt, timeoutMs }, env = process.env) => claudeCliSend(apiKey, model, system, prompt, { timeoutMs, env })
  },
  {
    name: "codex-cli",
    envKey: "ADLC_CODEX_CLI",
    isCli: true,
    models: CODEX_CLI_MODELS,
    send: ({ apiKey, model, system, prompt, timeoutMs }, env = process.env) => codexCliSend(apiKey, model, system, prompt, { timeoutMs, env })
  }
];
var ALL_PROVIDERS = [...PROVIDERS, ...CLI_PROVIDERS];
var PROVIDER_NAMES = PROVIDERS.map((p) => p.name);
var CLI_PROVIDER_NAMES = Object.freeze(ALL_PROVIDERS.filter((p) => p.isCli).map((p) => p.name));

// packages/core/lib/trust-roots.mjs
var TRUST_ROOT_CATEGORIES = Object.freeze([
  "immutableDefaults",
  "repoTrustRoots",
  "inSessionTrustRoots",
  "crossModelFiles",
  "crossModelPrefixes",
  "ciControlPrefixes",
  "policyPrefixes",
  "producerPrefixes"
]);
var TRUST_ROOTS = Object.freeze({
  immutableDefaults: Object.freeze([
    ".adlc/config.json",
    ".adlc/admin.pub",
    ".adlc/tickets/.store.json",
    ".gitattributes",
    ".github/workflows/adlc-rails-guard.yml",
    "CODEOWNERS",
    ".github/CODEOWNERS",
    "docs/CODEOWNERS",
    "docs/ci/rails-guard.yml",
    "scripts/rails-guard-ci.mjs",
    "packages/core/trust-roots.json",
    "packages/core/lib/trust-roots.mjs",
    "packages/rails-guard/lib/ci/**",
    "packages/rails-guard/lib/**",
    "packages/rails-guard/bin/rails-guard-ci.mjs",
    "packages/rails-guard/lib/trust-root-authorization.mjs",
    "packages/rails-guard/bin/rails-guard.mjs"
  ]),
  repoTrustRoots: Object.freeze([
    ".github/workflows/ci.yml",
    ".github/workflows/cross-model-gate.yml",
    "scripts/check-reviewer-directed-comments.mjs",
    "scripts/test/check-reviewer-directed-comments.test.mjs",
    "scripts/toolkit-floor.json",
    "scripts/toolkit-floor-check.mjs",
    "scripts/test/toolkit-floor.test.mjs",
    "scripts/preflight.mjs",
    "scripts/test/preflight.test.mjs",
    "package.json",
    ".npmrc",
    "scripts/test/tmp-fixture-boundary.test.mjs"
  ]),
  inSessionTrustRoots: Object.freeze([
    ".adlc",
    ".adlc/**",
    ".adlc/tickets",
    ".adlc/tickets.json",
    ".adlc/tickets/.store.json",
    ".adlc/tickets/**",
    ".adlc/current-ticket.json",
    ".adlc/manifest.jsonl",
    ".adlc/manifest.d",
    ".adlc/manifest.d/**",
    ".adlc/admin.pub",
    ".adlc/config.json",
    ".adlc/sessions.json",
    ".adlc/sessions.lock",
    ".adlc/sessions.lock/**",
    ".adlc/session-ledger.jsonl",
    ".adlc/session-ledger.jsonl*",
    ".adlc/.session-secret",
    ".adlc/.session-secret*",
    ".gitattributes",
    ".booster",
    ".booster/**",
    ".env.local",
    ".env.local*"
  ]),
  crossModelFiles: Object.freeze([
    "scripts/rails-guard-ci.mjs",
    "docs/ci/rails-guard.yml",
    "scripts/test/rails-guard-workflow-hashes.json",
    "package.json",
    ".npmrc",
    "package-lock.json",
    ".gitignore",
    ".gitattributes",
    ".adlc/admin.pub",
    ".adlc/config.json",
    "scripts/check-reviewer-directed-comments.mjs",
    "scripts/test/check-reviewer-directed-comments.test.mjs",
    "scripts/toolkit-floor.json",
    "scripts/toolkit-floor-check.mjs",
    "scripts/test/toolkit-floor.test.mjs",
    "scripts/preflight.mjs",
    "scripts/test/preflight.test.mjs",
    "CODEOWNERS",
    ".github/CODEOWNERS",
    "docs/CODEOWNERS",
    "scripts/test/tmp-fixture-boundary.test.mjs",
    "plugins/adlc-cursor/rails-checker.mjs",
    "plugins/adlc-cursor/constants.mjs",
    "plugins/adlc-cursor/hooks.json",
    "plugins/adlc-opencode/rails-checker.mjs",
    "plugins/adlc-opencode/index.mjs",
    "plugins/adlc-opencode/gate-bins.mjs",
    "plugins/adlc-pi/index.ts",
    "plugins/adlc-gemini/constants.mjs",
    "plugins/adlc-gemini/hooks.json",
    "scripts/mutation-gate.mjs",
    "scripts/run-tests.mjs",
    "scripts/preflight-fast.mjs",
    "scripts/build-hooks.mjs",
    "scripts/build-cursor-mcp.mjs",
    "scripts/scan-findings-ledger.mjs",
    "scripts/guard-findings-ledger-append-only.mjs",
    "scripts/run-lesson-checks.mjs",
    "packages/lesson-foundry/bin/ledger-guard.mjs",
    "packages/lesson-foundry/lib/ledger-guard.mjs",
    "scripts/gate-liveness.mjs",
    "docs/ci/required-gates.json"
  ]),
  crossModelPrefixes: Object.freeze([
    "packages/rails-guard/",
    "packages/prosecute/",
    "packages/gate-manifest/",
    "packages/build-gate/",
    "packages/core/",
    "packages/tickets/",
    "packages/hollow-test/",
    "packages/hook-engine/",
    "plugins/adlc-pi/lib/",
    "plugins/adlc-opencode/lib/",
    "plugins/adlc-claude-code/hooks/",
    "plugins/adlc-claude-code/lib/",
    "plugins/adlc-claude-code/mcp/",
    "plugins/adlc-codex/hooks/",
    "plugins/adlc-codex/lib/",
    "plugins/adlc-codex/mcp/",
    "plugins/adlc-copilot/hooks/",
    "plugins/adlc-copilot/lib/",
    "plugins/adlc-copilot/mcp/",
    "plugins/adlc-cursor/hooks/",
    "plugins/adlc-cursor/lib/",
    "plugins/adlc-cursor/bin/",
    "plugins/adlc-gemini/hooks/",
    "plugins/adlc-gemini/bin/",
    "plugins/adlc-herdr/lib/",
    "plugins/adlc-herdr/bin/"
  ]),
  ciControlPrefixes: Object.freeze([
    ".github/workflows/",
    ".github/actions/"
  ]),
  policyPrefixes: Object.freeze([
    ".adlc/lessons/",
    ".adlc/lenses/",
    "docs/review-lenses/",
    "skills/"
  ]),
  producerPrefixes: Object.freeze([
    "packages/ticket-prune/",
    "packages/ticket-sync/",
    "packages/fleet/lib/ticket-prune/",
    "packages/fleet/lib/ticket-sync/",
    "packages/fleet/bin/ticket-prune.mjs",
    "packages/fleet/bin/ticket-sync.mjs"
  ])
});
var TRUST_ROOT_CATEGORY_SET = new Set(TRUST_ROOT_CATEGORIES);

// packages/tickets/lib/pointer.mjs
var MAX_POINTER_BYTES = 64 * 1024;
var DEPRECATED_ID_KEYS = Object.freeze(["ticket", "ticketId"]);

// packages/tickets/lib/constants.mjs
var ACTIVE_MANIFEST = Object.freeze({ format: "adlc-ticket-directory", version: 1 });
var ARCHIVE_MANIFEST = Object.freeze({ format: "adlc-ticket-archive", version: 1 });

// packages/core/lib/secret-shapes.mjs
var INLINE_ASSIGNMENT = /\b((?:[A-Za-z0-9_]{0,48}_)?(?:api[-_]?key|secret|passwd|password|token|access[-_]?key|manifest[-_]?key|private[-_]?key|signing[-_]?key|admin[-_]?key)\b(?:\\?["'])?\s*[:=]\s*(?:\\?["'])?)[^\s"'\\]{8,}/i;
var SECRET_PATTERNS = [
  [/\bAKIA[0-9A-Z]{16}\b/, "an AWS access key id"],
  [/\bASIA[0-9A-Z]{16}\b/, "an AWS temporary access key id"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/, "a GitHub token"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/, "a GitHub fine-grained token"],
  [/\bglpat-[A-Za-z0-9_-]{20,}\b/, "a GitLab token"],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}\b/, "an Anthropic API key"],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/, "an OpenAI API key"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/, "a Slack token"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, "a Google API key"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key block"],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/i, "a bearer token"],
  [INLINE_ASSIGNMENT, "an inline credential assignment"],
  [/\bed25519-priv:[A-Za-z0-9+/_-]{16,}={0,2}/i, "an ADLC Ed25519 private key"],
  [/\beyJ[A-Za-z0-9_-]{10,256}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/, "a JWT"]
];

// packages/core/lib/js-lexer.mjs
var REGEX_PRECEDING_KEYWORDS = /* @__PURE__ */ new Set([
  "return",
  "case",
  "throw",
  "typeof",
  "void",
  "delete",
  "in",
  "instanceof",
  "yield",
  "await",
  "new",
  "else",
  "do",
  "default"
]);
var CONTROL_FLOW_PAREN_KEYWORDS = /* @__PURE__ */ new Set(["if", "while", "for", "with"]);
function blankPreservingNewlines(text) {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out += code === 10 || code === 13 ? text[i] : " ";
  }
  return out;
}
function advancePos(src, from, to, pos) {
  for (let k = from; k < to; k += 1) {
    if (src.charCodeAt(k) === 10) {
      pos.line += 1;
      pos.col = 1;
    } else pos.col += 1;
  }
}
function isWhitespace(ch) {
  return ch !== "" && (/\s/.test(ch) || ch === "\uFEFF");
}
function isIdentStart(ch) {
  if (!ch || isWhitespace(ch)) return false;
  const code = ch.charCodeAt(0);
  return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 95 || code === 36 || code >= 128;
}
function isIdentPart(ch) {
  if (!ch || isWhitespace(ch)) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57 || code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 95 || code === 36 || code >= 128;
}
function isDigit(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}
function scanRegexEnd(src, start, cache) {
  if (cache.lineEnd !== -1 && start >= cache.lineEnd) {
    cache.failedOut.clear();
    cache.failedIn.clear();
    cache.lineEnd = -1;
  }
  let j = start + 1;
  let inClass = false;
  let stopAt = -1;
  while (j < src.length) {
    if (cache.lineEnd !== -1 && (inClass ? cache.failedIn : cache.failedOut).has(j)) {
      stopAt = j;
      break;
    }
    const ch = src[j];
    if (ch === "\n" || ch === "\r") {
      stopAt = j;
      break;
    }
    if (ch === "\\") {
      if (j + 1 >= src.length || src[j + 1] === "\n" || src[j + 1] === "\r") {
        stopAt = Math.min(j + 1, src.length);
        break;
      }
      j += 2;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      j += 1;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      j += 1;
      continue;
    }
    if (ch === "/") {
      const bodyEnd = j;
      j += 1;
      while (j < src.length && /[A-Za-z]/.test(src[j])) j += 1;
      return { bodyEnd, end: j };
    }
    j += 1;
  }
  if (stopAt === -1) stopAt = src.length;
  if (cache.lineEnd === -1) {
    if (!cache.failedOut) {
      cache.failedOut = /* @__PURE__ */ new Set();
      cache.failedIn = /* @__PURE__ */ new Set();
    }
    cache.lineEnd = stopAt;
  }
  let k = start + 1;
  let kInClass = false;
  while (k < stopAt) {
    const set = kInClass ? cache.failedIn : cache.failedOut;
    if (set.has(k)) break;
    set.add(k);
    const ch = src[k];
    if (ch === "\\") {
      k += 2;
      continue;
    }
    if (kInClass) {
      if (ch === "]") kInClass = false;
      k += 1;
      continue;
    }
    if (ch === "[") {
      kInClass = true;
      k += 1;
      continue;
    }
    k += 1;
  }
  return null;
}
function scanJsLexemes(source) {
  const src = String(source ?? "");
  const len = src.length;
  const spans = [];
  const comments = [];
  const codeParts = [];
  const commentFreeParts = [];
  const pos = { line: 1, col: 1 };
  let unterminated = false;
  let codeStart = -1;
  let canStartRegex = true;
  let lastSig = "";
  let afterDot = false;
  let sawNewline = false;
  let lastWord = "";
  const parenStack = [];
  const templateBraceStack = [];
  const regexCache = { lineEnd: -1, failedOut: null, failedIn: null };
  const setToken = (regex, sig, dot = false, word = "") => {
    canStartRegex = regex;
    lastSig = sig;
    afterDot = dot;
    sawNewline = false;
    lastWord = word;
  };
  const pushSpan = (kind, start, end, codeText, commentFreeText) => {
    if (end <= start) return;
    const startLine = pos.line;
    const startCol = pos.col;
    advancePos(src, start, end, pos);
    const span = {
      kind,
      start,
      end,
      startLine,
      startCol,
      endLine: pos.line,
      endCol: pos.col,
      text: src.slice(start, end)
    };
    spans.push(span);
    if (kind === "line-comment" || kind === "block-comment") comments.push(span);
    codeParts.push(codeText);
    commentFreeParts.push(commentFreeText);
  };
  const flushCode = (end) => {
    if (codeStart !== -1 && end > codeStart) {
      const slice = src.slice(codeStart, end);
      pushSpan("code", codeStart, end, slice, slice);
    }
    codeStart = -1;
  };
  const markCode = (idx) => {
    if (codeStart === -1) codeStart = idx;
  };
  const scanTemplateChunk = (startIdx, openedWithBacktick) => {
    const innerStart = openedWithBacktick ? startIdx + 1 : startIdx;
    const lead = openedWithBacktick ? "`" : "";
    let j = innerStart;
    while (j < len) {
      const ch = src[j];
      if (ch === "\\") {
        if (j + 1 >= len) {
          unterminated = true;
          j = len;
          break;
        }
        j += 2;
        continue;
      }
      if (ch === "`") {
        const end = j + 1;
        const masked2 = lead + blankPreservingNewlines(src.slice(innerStart, j)) + "`";
        pushSpan("template", startIdx, end, masked2, masked2);
        setToken(false, "`");
        return end;
      }
      if (ch === "$" && src[j + 1] === "{") {
        if (j > startIdx) {
          const masked2 = lead + blankPreservingNewlines(src.slice(innerStart, j));
          pushSpan("template", startIdx, j, masked2, masked2);
        }
        pushSpan("code", j, j + 2, "${", "${");
        templateBraceStack.push(0);
        setToken(true, "{");
        return j + 2;
      }
      j += 1;
    }
    unterminated = true;
    const masked = lead + blankPreservingNewlines(src.slice(innerStart, len));
    pushSpan("template", startIdx, len, masked, masked);
    return len;
  };
  let i = 0;
  if (len >= 2 && src[0] === "#" && src[1] === "!") {
    const nl = src.indexOf("\n");
    const end = nl === -1 ? len : nl;
    const masked = blankPreservingNewlines(src.slice(0, end));
    pushSpan("line-comment", 0, end, masked, masked);
    i = end;
  }
  while (i < len) {
    const ch = src[i];
    const next = src[i + 1] ?? "";
    if (isWhitespace(ch)) {
      markCode(i);
      if (ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029") sawNewline = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      flushCode(i);
      const nl = src.indexOf("\n", i + 2);
      const end = nl === -1 ? len : nl;
      const masked = blankPreservingNewlines(src.slice(i, end));
      pushSpan("line-comment", i, end, masked, masked);
      i = end;
      continue;
    }
    if (ch === "/" && next === "*") {
      flushCode(i);
      const close = src.indexOf("*/", i + 2);
      const end = close === -1 ? len : close + 2;
      if (close === -1) unterminated = true;
      const raw = src.slice(i, end);
      if (raw.includes("\n")) sawNewline = true;
      const masked = blankPreservingNewlines(raw);
      pushSpan("block-comment", i, end, masked, masked);
      i = end;
      continue;
    }
    if (ch === "'" || ch === '"') {
      flushCode(i);
      let j = i + 1;
      let closed = false;
      while (j < len) {
        const c = src[j];
        if (c === "\\") {
          if (j + 1 >= len) {
            unterminated = true;
            j = len;
            break;
          }
          j += src[j + 1] === "\r" && src[j + 2] === "\n" ? 3 : 2;
          continue;
        }
        if (c === "\n") {
          unterminated = true;
          break;
        }
        if (c === ch) {
          closed = true;
          j += 1;
          break;
        }
        j += 1;
      }
      if (!closed) unterminated = true;
      const raw = src.slice(i, j);
      const codeText = ch + blankPreservingNewlines(raw.slice(1, closed ? -1 : void 0)) + (closed ? ch : "");
      pushSpan("string", i, j, codeText, raw);
      setToken(false, ch);
      i = j;
      continue;
    }
    if (ch === "`") {
      flushCode(i);
      i = scanTemplateChunk(i, true);
      continue;
    }
    if (templateBraceStack.length > 0 && (ch === "{" || ch === "}")) {
      markCode(i);
      if (ch === "{") {
        templateBraceStack[templateBraceStack.length - 1] += 1;
        setToken(true, "{");
        i += 1;
        continue;
      }
      const top = templateBraceStack[templateBraceStack.length - 1];
      if (top === 0) {
        templateBraceStack.pop();
        flushCode(i + 1);
        i = scanTemplateChunk(i + 1, false);
        continue;
      }
      templateBraceStack[templateBraceStack.length - 1] = top - 1;
      setToken(true, "}");
      i += 1;
      continue;
    }
    if (ch === "/") {
      const isJsxClosingTag = lastSig === "<" && (next === ">" || /^[A-Za-z_$][\w$.:-]*\s*>/.test(src.slice(i + 1, i + 64)));
      const isJsxSelfClose = next === ">" && lastSig === "}";
      if (canStartRegex && !isJsxClosingTag && !isJsxSelfClose) {
        const re = scanRegexEnd(src, i, regexCache);
        if (re !== null) {
          flushCode(i);
          const masked = "/" + " ".repeat(re.bodyEnd - (i + 1)) + src.slice(re.bodyEnd, re.end);
          pushSpan("regex", i, re.end, masked, masked);
          setToken(false, "/");
          i = re.end;
          continue;
        }
      }
      markCode(i);
      setToken(true, "/");
      i += 1;
      continue;
    }
    if (ch === "#" && isIdentStart(next)) {
      markCode(i);
      let j = i + 2;
      while (j < len && isIdentPart(src[j])) j += 1;
      setToken(false, "id");
      i = j;
      continue;
    }
    if (isIdentStart(ch)) {
      markCode(i);
      let j = i + 1;
      while (j < len && isIdentPart(src[j])) j += 1;
      const word = src.slice(i, j);
      const nextWord = afterDot ? "" : word === "await" && lastWord === "for" ? "for" : word;
      const inForHeader = parenStack.length > 0 && parenStack[parenStack.length - 1] === "for";
      const isRegexKw = REGEX_PRECEDING_KEYWORDS.has(word) || word === "of" && inForHeader;
      setToken(!afterDot && isRegexKw, "id", false, nextWord);
      i = j;
      continue;
    }
    if (isDigit(ch) || ch === "." && isDigit(next)) {
      markCode(i);
      const isRadixLiteral = ch === "0" && (next === "x" || next === "X" || next === "b" || next === "B" || next === "o" || next === "O");
      let j = i + 1;
      while (j < len) {
        const c = src[j];
        if (isIdentPart(c) || c === ".") {
          j += 1;
          continue;
        }
        if (!isRadixLiteral && (c === "+" || c === "-") && (src[j - 1] === "e" || src[j - 1] === "E")) {
          j += 1;
          continue;
        }
        break;
      }
      setToken(false, "num");
      i = j;
      continue;
    }
    markCode(i);
    if (ch === "+" && next === "+" || ch === "-" && next === "-") {
      afterDot = false;
      sawNewline = false;
      lastWord = "";
      i += 2;
      continue;
    }
    if (ch === "!" && next === "=") {
      setToken(true, "=");
      i += 2;
      continue;
    }
    if (ch === "!") {
      setToken(canStartRegex || sawNewline, "!");
      i += 1;
      continue;
    }
    if (ch === "." && next === "." && src[i + 2] === ".") {
      setToken(true, "...");
      i += 3;
      continue;
    }
    if (ch === "?" && next === "." && !isDigit(src[i + 2] ?? "")) {
      setToken(false, ".", true);
      i += 2;
      continue;
    }
    if (ch === ".") {
      setToken(false, ".", true);
      i += 1;
      continue;
    }
    if (ch === "#") {
      setToken(false, "#", true);
      i += 1;
      continue;
    }
    if (ch === "(") {
      const parenKind = lastWord === "for" ? "for" : CONTROL_FLOW_PAREN_KEYWORDS.has(lastWord) ? "ctrl" : "";
      parenStack.push(parenKind);
      setToken(true, "(");
      i += 1;
      continue;
    }
    if (ch === ")") {
      const closedKind = parenStack.pop();
      setToken(closedKind === "for" || closedKind === "ctrl", ")");
      i += 1;
      continue;
    }
    if (ch === "]") {
      setToken(false, "]");
      i += 1;
      continue;
    }
    setToken(true, ch);
    i += 1;
  }
  flushCode(len);
  if (templateBraceStack.length > 0) unterminated = true;
  const codeMask = codeParts.join("");
  const commentFreeMask = commentFreeParts.join("");
  return {
    spans,
    comments,
    codeMask,
    codeLines: codeMask.split("\n"),
    commentFreeMask,
    commentFreeLines: commentFreeMask.split("\n"),
    unterminated
  };
}

// packages/core/lib/git.mjs
var GIT_MAX_BUFFER = 64 * 1024 * 1024;

// packages/tickets/lib/help.mjs
var SYNC_CATEGORIES = Object.freeze([
  "feature",
  "bug",
  "bugfix",
  "refactor",
  "docs",
  "chore",
  "test",
  "spec",
  "contract",
  "architecture"
]);
var TICKET_FIELDS = [
  {
    name: "id",
    type: "string",
    required: false,
    summary: "Ticket id. Omit it on create and the store mints a ULID (T-01K...); supply one only to keep an existing T<n> id.",
    schema: { type: "string", minLength: 1 }
  },
  {
    name: "title",
    type: "string",
    required: true,
    summary: "One imperative line naming the work.",
    schema: { type: "string", minLength: 1 }
  },
  {
    name: "body",
    type: "string",
    required: false,
    summary: "The self-contained ticket text: what to build, the acceptance criteria, and the concrete command that verifies each one. A fresh agent sees only this \u2014 never the conversation that produced it. coldstart audits it for gaps.",
    schema: {}
    // unpoliced by validateTicket — see the `schema` note below
  },
  {
    name: "category",
    type: "string",
    required: false,
    // The store accepts any string, so the schema must too — but ticket-sync's
    // rich validator pins an enum, and a category outside it round-trips to a
    // remote provider and then fails closed on the next sync. Name the set here
    // so the choice is made once, at authoring time.
    summary: "Routing hint, not a free-form label. model-router sends contract, spec, and architecture to a frontier model and routes the rest from empirical priors. Keep to the set ticket-sync accepts or a synced ticket cannot converge: feature, bug, bugfix, refactor, docs, chore, test, spec, contract, architecture.",
    schema: {}
    // unpoliced by validateTicket — see the `schema` note below
  },
  {
    name: "duration",
    type: "number > 0",
    required: false,
    summary: "Positive number (number > 0) giving the relative build-time estimate used to order the ticket DAG. Defaults to 1.",
    schema: { type: "number", exclusiveMinimum: 0 }
  },
  {
    name: "budget",
    type: "number > 0",
    required: false,
    // NOT constrained in the schema: the store does not police budget, and
    // model-router ignores a non-positive or non-numeric one rather than
    // rejecting it. Pinning it here would narrow v1 under an unchanged $id and
    // make the published schema reject stores that load fine.
    summary: "Optional token ceiling. model-router and flail-detector honour a positive number and ignore anything else; the store does not validate it. Omit it to take the tier default.",
    schema: {}
  },
  {
    name: "scope",
    type: "string[]",
    required: false,
    summary: "Path globs this ticket may touch, e.g. src/auth/**.",
    schema: { type: "array", items: { type: "string" } }
  },
  {
    name: "rails",
    type: "string[]",
    required: false,
    summary: "Path globs frozen for the duration of the build; rails-guard denies edits to them. Each rail must match at least one file in the repository when it is added, or the write is refused (RAIL_MATCHES_NOTHING). Narrowing rails, widening scope, or changing `completed` on an existing ticket requires `--authorize` (see `adlc ticket update --help`); `ADLC_RAILS_BYPASS` governs only the `rails-guard` hook/CLI check on direct store-path edits, not `adlc ticket` writes.",
    schema: { type: "array", items: { type: "string" } }
  },
  {
    name: "completed",
    type: "boolean",
    required: false,
    // Written by planComplete, not by an author — but it lives on a stored
    // ticket, so an update rebuilt from this table without it silently retires
    // the flag and downstream tooling schedules the work again.
    summary: "Lifecycle state, set by `adlc ticket complete` rather than authored by hand. It is part of the stored document, so an update that omits it REMOVES it \u2014 build updates from `show <id> --json`, not from scratch.",
    schema: {}
  },
  {
    name: "edges",
    type: 'array of "to" objects',
    required: false,
    summary: 'Array of edge objects (each with a non-empty string "to" id) giving ordering constraints, prerequisite to dependent: this ticket completes before `to` (an edge with "to": "TX" on THIS ticket means this ticket must complete before TX \u2014 so making this ticket depend on an existing one is an edge added to that existing ticket, never a reversed edge here). An edge may also carry "contract": a path to the interface it guarantees TX can consume, which is what lets the two be built in parallel; ticket-sync recognizes it and nothing else on an edge.',
    schema: {
      type: "array",
      items: {
        type: "object",
        required: ["to"],
        properties: {
          to: { type: "string", minLength: 1, description: "Id of the dependent ticket (this ticket completes before `to`, which must not start before this one completes)." },
          // Unconstrained for the same reason as body/category: validateTicket
          // checks only that an edge carries a string `to`.
          contract: { description: "Path to the interface this edge guarantees the dependent ticket can consume." }
        },
        additionalProperties: true
      }
    }
  }
];
var FIELD_INDENT = "  ";
function wrap(text, width, indent) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && `${line} ${word}`.length > width) {
      lines.push(indent + line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(indent + line);
  return lines;
}
function fieldTable() {
  const width = Math.max(...TICKET_FIELDS.map((field) => field.name.length));
  const body = FIELD_INDENT.repeat(3);
  const lines = [];
  for (const field of TICKET_FIELDS) {
    lines.push(`${FIELD_INDENT}${field.name.padEnd(width)}  ${field.type}${field.required ? " (required)" : ""}`);
    lines.push(...wrap(field.summary, 92 - body.length, body));
  }
  return lines;
}
var INPUT_DOCUMENT = [
  "Input document (--input <path> or - for stdin; see `adlc ticket schema`):",
  "",
  ...fieldTable(),
  "",
  "Unknown fields are preserved as-is; the store never strips them."
];

// packages/tickets/lib/manifest-ed25519-cutover.mjs
var CHECKPOINT_LINE1_LIMIT_BYTES = 48 * 1024;

// packages/tickets/lib/generated-glob-match.mjs
var SLASH = "/".charCodeAt(0);

// packages/tickets/lib/manifest-rails.mjs
var MANIFEST_BASENAMES = Object.freeze(["package.json", "plugin.json", "marketplace.json"]);

// packages/tickets/lib/rail-existence.mjs
var GIT_MAX_BUFFER2 = 256 * 1024 * 1024;

// packages/tickets/lib/rail-index.mjs
var MAX_INDEX_BYTES = 1024 * 1024;

// packages/tickets/lib/prompt.mjs
import { createInterface } from "node:readline/promises";

// packages/tickets/lib/manifest-compact-plan.mjs
var LINE1_BUDGET_BYTES = 48 * 1024;

// packages/tickets/lib/stores/git-tree.mjs
var MAX_BUFFER = 64 * 1024 * 1024;

// packages/core/lib/glob.mjs
var SLASH2 = "/".charCodeAt(0);

// packages/core/lib/tickets.mjs
var TICKET_TRUST_ROOT_RAILS = Object.freeze([
  ".adlc/tickets.json",
  ".adlc/tickets/.store.json",
  ".adlc/tickets/**",
  ".adlc/current-ticket.json",
  ".adlc/manifest.jsonl",
  ".adlc/manifest.d/**",
  ".adlc/admin.pub",
  ".adlc/config.json",
  ".gitattributes"
]);
var MANIFEST_TRUST_ROOT_RAILS = Object.freeze([
  ".adlc/manifest.jsonl",
  ".adlc/manifest.d/**"
]);

// packages/core/lib/revision.mjs
var GIT_MAX_BUFFER3 = 64 * 1024 * 1024;
var NULL_OBJECT = "0".repeat(40);

// packages/core/lib/generated-glob-match.mjs
var SLASH3 = "/".charCodeAt(0);

// packages/core/lib/risk-tier.mjs
var RISK_TIER_PATTERNS = Object.freeze({
  "auth-trust-boundary": Object.freeze([
    "**/auth/**",
    "**/authn/**",
    "**/authz/**",
    "**/oauth/**",
    "**/sso/**",
    "**/session/**",
    "**/login/**",
    "**/permissions/**",
    "**/rbac/**",
    "**/acl/**"
  ]),
  "security-control-deny-path": Object.freeze([
    "**/*guard*",
    "**/*validator*",
    "**/*validators*",
    "**/sandbox/**",
    "**/sandboxes/**",
    "**/middleware/**",
    "**/*deny-path*",
    "**/*policy*",
    "**/policies/**"
  ]),
  secrets: Object.freeze([
    "**/.env",
    "**/.env.*",
    "**/*.pem",
    "**/*.key",
    "**/*.p12",
    "**/*.pfx",
    "**/secrets/**",
    "**/secret/**",
    "**/*credentials*",
    "**/vault/**"
  ]),
  "data-loss-destructive": Object.freeze([
    "**/*delete*",
    "**/*destroy*",
    "**/*purge*",
    "**/*truncate*",
    "**/*wipe*",
    "**/*irreversible*"
  ]),
  "schema-migration": Object.freeze([
    "**/migrations/**",
    "**/migrate/**",
    "**/*.sql",
    "**/schema.*",
    "**/*.prisma"
  ]),
  "ci-cd-supply-chain": Object.freeze([
    ".github/workflows/**",
    "**/Dockerfile",
    "**/Dockerfile.*",
    "**/docker-compose*.yml",
    "**/package.json",
    "**/package-lock.json",
    "**/pnpm-lock.yaml",
    "**/yarn.lock",
    "**/requirements*.txt",
    "**/Gemfile*",
    "**/go.sum",
    "**/go.mod",
    "**/Cargo.lock",
    ".circleci/**",
    ".gitlab-ci.yml"
  ])
});

// packages/core/lib/prosecutor.mjs
var LENSES = [
  { key: "correctness", agent: "prosecutor-correctness", focus: "logic errors, broken invariants, wrong results" },
  { key: "security", agent: "prosecutor-security", focus: "auth/trust boundaries, injection, secrets, unsafe data flow" },
  { key: "contract", agent: "prosecutor-contract", focus: "API/schema/type conformance against the declared contract" },
  { key: "diff", agent: "prosecutor-diff", focus: "spec-vs-implementation divergence; unstated behavior changes" },
  { key: "tests", agent: "prosecutor-tests", focus: "hollow/mock-only tests; are the new tests load-bearing?" }
];
var VERIFIER = { key: "verifier", agent: "prosecutor-verifier", focus: "reproduce/refute a finding" };
var ALL_AGENTS = [...LENSES.map((l) => l.agent), VERIFIER.agent];

// packages/core/lib/shell-quotes.mjs
var B_WORD_START = 1 << 3;
var B_DQ_PARAM = 1 << 4;
var B_EXTGLOB = 1 << 5;

// packages/core/lib/shell-targets.mjs
var IS_WIN32 = process.platform === "win32";

// packages/core/lib/railpath.mjs
var IS_WIN322 = process.platform === "win32";
var SLASH4 = "/".charCodeAt(0);

// packages/core/lib/mutate-tuning.mjs
function identifierSegments(name) {
  return String(name).replace(/[_$\d]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])(?=[A-Z][a-z])/g, "$1 ").trim().split(/\s+/).filter(Boolean).map((s) => s.toLowerCase());
}
var DISCRETE_TAIL = /* @__PURE__ */ new Set([
  "retries",
  "retry",
  "tries",
  "attempts",
  "attempt",
  "count",
  "counts",
  "limit",
  "limits",
  "size",
  "sizes",
  "length",
  "len",
  "index",
  "idx",
  "offset",
  "code",
  "codes",
  "id",
  "ids",
  "version",
  "port",
  "level",
  "priority",
  "depth",
  "concurrency",
  "workers",
  "slots",
  "page",
  "pages",
  "num",
  "number",
  "numbers",
  "items",
  "rows",
  "lines",
  "chars",
  "columns"
]);
var MAGNITUDE_UNIT_TAIL = /* @__PURE__ */ new Set([
  "ms",
  "msec",
  "msecs",
  "milli",
  "millis",
  "millisecond",
  "milliseconds",
  "us",
  "usec",
  "usecs",
  "micro",
  "micros",
  "microsecond",
  "microseconds",
  "ns",
  "nsec",
  "nsecs",
  "nano",
  "nanos",
  "nanosecond",
  "nanoseconds",
  "byte",
  "bytes",
  "kb",
  "mb",
  "gb",
  "tb",
  "kib",
  "mib",
  "gib",
  "tib",
  "kbytes",
  "mbytes",
  "gbytes"
]);
var TUNING_PHRASES = /* @__PURE__ */ new Set([
  "timeout",
  "delay",
  "interval",
  "backoff",
  "ttl",
  "maxage",
  "keepalive",
  "maxbuffer",
  "highwatermark",
  "maxbytes"
]);
var TUNING_PHRASE_LENGTHS = [...TUNING_PHRASES].map((p) => p.length);
var MIN_TUNING_PHRASE_LEN = Math.min(...TUNING_PHRASE_LENGTHS);
var MAX_TUNING_PHRASE_LEN = Math.max(...TUNING_PHRASE_LENGTHS);
var TUNING_FIRST_CHARS = new Set([...TUNING_PHRASES].map((p) => p[0]));
function isTuningIdentifier(name) {
  const segs = identifierSegments(name);
  if (segs.length === 0) return false;
  const tail = segs[segs.length - 1];
  if (DISCRETE_TAIL.has(tail)) return false;
  if (MAGNITUDE_UNIT_TAIL.has(tail)) return true;
  for (let i = 0; i < segs.length; i += 1) {
    if (!TUNING_FIRST_CHARS.has(segs[i][0])) continue;
    let joined = "";
    for (let j = i; j < segs.length; j += 1) {
      joined += segs[j];
      if (joined.length > MAX_TUNING_PHRASE_LEN) break;
      if (joined.length >= MIN_TUNING_PHRASE_LEN && TUNING_PHRASES.has(joined)) return true;
    }
  }
  return false;
}

// packages/core/lib/structural-mutate.mjs
var EXEMPT_KEYS = /* @__PURE__ */ new Set(["encoding", "recursive", "force"]);
var NON_CALL_KEYWORDS = /* @__PURE__ */ new Set([
  "if",
  "while",
  "for",
  "switch",
  "catch",
  "with",
  "function",
  "return",
  "throw",
  "typeof",
  "void",
  "delete",
  "yield",
  "default",
  "case",
  "new"
]);
function isWs(ch) {
  return ch === " " || ch === "	" || /\s/.test(ch);
}
function isIdentCharCode(c) {
  return c >= 65 && c <= 90 || c >= 97 && c <= 122 || c >= 48 && c <= 57 || c === 95 || c === 36;
}
function isIdentStartCode(c) {
  return c >= 65 && c <= 90 || c >= 97 && c <= 122 || c === 95 || c === 36;
}
function trailingWordBefore(str, endExclusive) {
  let end = endExclusive - 1;
  while (end >= 0 && isWs(str[end])) end -= 1;
  if (end < 0) return { endIdx: -1, endChar: "", word: "" };
  const endChar = str[end];
  if (!isIdentCharCode(endChar.charCodeAt(0))) return { endIdx: end, endChar, word: "" };
  let start = end;
  while (start > 0 && isIdentCharCode(str.charCodeAt(start - 1))) start -= 1;
  if (!isIdentStartCode(str.charCodeAt(start))) return { endIdx: end, endChar, word: "" };
  return { endIdx: end, endChar, word: str.slice(start, end + 1) };
}
function extractSimplePropKey(commentFree, pStart, keyEnd) {
  let ks = pStart;
  while (ks < keyEnd && isWs(commentFree[ks])) ks += 1;
  let ke = keyEnd;
  while (ke > ks && isWs(commentFree[ke - 1])) ke -= 1;
  if (ks >= ke) return "";
  const first = commentFree[ks];
  if (first === "'" || first === '"' || first === "`") {
    if (ke - ks < 3 || commentFree[ke - 1] !== first) return "";
    ks += 1;
    ke -= 1;
    while (ks < ke && isWs(commentFree[ks])) ks += 1;
    while (ke > ks && isWs(commentFree[ke - 1])) ke -= 1;
    if (ks >= ke) return "";
  }
  if (!isIdentStartCode(commentFree.charCodeAt(ks))) return "";
  for (let i = ks + 1; i < ke; i += 1) {
    if (!isIdentCharCode(commentFree.charCodeAt(i))) return "";
  }
  return commentFree.slice(ks, ke);
}
function dropObjectArgKey(line, ctx) {
  if (typeof line !== "string") return null;
  if (line.includes("\n") || line.includes("\r")) return null;
  const scan = !ctx?.codeMask || !ctx?.commentFreeMask ? scanJsLexemes(line) : null;
  const masked = ctx?.codeMask ?? scan.codeMask;
  const commentFree = ctx?.commentFreeMask ?? scan.commentFreeMask;
  if (masked.includes("...")) return null;
  const len = masked.length;
  const matchIdx = new Int32Array(len);
  matchIdx.fill(-1);
  const stack = [];
  const candidates = [];
  for (let i = 0; i < len; i += 1) {
    const ch = masked[i];
    if (ch === "(" || ch === "[" || ch === "{") {
      const top = stack.length > 0 ? stack[stack.length - 1] : null;
      const frame = { ch, idx: i, enclosingParen: ch === "{" && top?.ch === "(" ? top.idx : -1, commas: ch === "{" ? [] : null, closeBrace: -1 };
      stack.push(frame);
      if (ch === "{" && frame.enclosingParen !== -1) candidates.push(frame);
    } else if (ch === ")" || ch === "]" || ch === "}") {
      const want = ch === ")" ? "(" : ch === "]" ? "[" : "{";
      if (stack.length === 0 || stack[stack.length - 1].ch !== want) return null;
      const frame = stack.pop();
      matchIdx[frame.idx] = i;
      matchIdx[i] = frame.idx;
      if (ch === "}") frame.closeBrace = i;
    } else if (ch === "," && stack.length > 0 && stack[stack.length - 1].ch === "{") {
      stack[stack.length - 1].commas.push(i);
    }
  }
  if (stack.length !== 0) return null;
  if (/\b(?:const|let|var)\s*\{/.test(masked)) return null;
  if (/}\s*=/.test(masked)) return null;
  if (/\b(?:import|export|function)\b/.test(masked)) return null;
  if (/=>/.test(masked)) return null;
  const callParenCache = /* @__PURE__ */ new Map();
  const isCallParen = (parenIdx) => {
    if (callParenCache.has(parenIdx)) return callParenCache.get(parenIdx);
    const before = trailingWordBefore(masked, parenIdx);
    let ok = false;
    if (before.endIdx >= 0) {
      if (before.word) {
        ok = !NON_CALL_KEYWORDS.has(before.word);
      } else if (before.endChar === "]") {
        ok = true;
      } else if (before.endChar === ")") {
        const matchingP = matchIdx[before.endIdx];
        if (matchingP > 0) {
          const prior = trailingWordBefore(masked, matchingP);
          ok = !(prior.word && NON_CALL_KEYWORDS.has(prior.word));
        } else {
          ok = true;
        }
      }
    }
    callParenCache.set(parenIdx, ok);
    return ok;
  };
  for (let c = 0; c < candidates.length; c += 1) {
    const { idx: openBrace, closeBrace, enclosingParen, commas } = candidates[c];
    if (closeBrace === -1 || commas.length === 0) continue;
    if (!isCallParen(enclosingParen)) continue;
    const props = [];
    let segStart = openBrace + 1;
    for (let ci = 0; ci <= commas.length; ci += 1) {
      const segEnd = ci < commas.length ? commas[ci] : closeBrace;
      let pStart = segStart;
      while (pStart < segEnd && isWs(line[pStart])) pStart += 1;
      let pEnd = segEnd;
      while (pEnd > pStart && isWs(line[pEnd - 1])) pEnd -= 1;
      let hasCodeChar = false;
      for (let m = pStart; m < pEnd; m += 1) {
        if (!isWs(masked[m])) {
          hasCodeChar = true;
          break;
        }
      }
      if (pStart < pEnd && hasCodeChar) {
        let colonIdx = -1;
        for (let m = pStart; m < pEnd; m += 1) {
          const ch = masked[m];
          if (ch === "(" || ch === "{" || ch === "[") {
            const jump = matchIdx[m];
            if (jump > m && jump < pEnd) m = jump;
          } else if (ch === ":") {
            colonIdx = m;
            break;
          }
        }
        const keyEnd = colonIdx !== -1 ? colonIdx : pEnd;
        const key = extractSimplePropKey(commentFree, pStart, keyEnd);
        props.push({ start: pStart, end: pEnd, key });
      }
      segStart = segEnd + 1;
    }
    if (props.length < 2) continue;
    const nonExemptIndices = [];
    for (let pIdx = 0; pIdx < props.length; pIdx += 1) {
      const k = props[pIdx].key;
      if (!k || !EXEMPT_KEYS.has(k) && !isTuningIdentifier(k)) nonExemptIndices.push(pIdx);
    }
    if (nonExemptIndices.length < 1) continue;
    const dropIdx = nonExemptIndices[nonExemptIndices.length - 1];
    return `${line.slice(0, openBrace + 1)} ${props.filter((_, idx) => idx !== dropIdx).map((p) => line.slice(p.start, p.end).trim()).join(", ")} ${line.slice(closeBrace)}`;
  }
  return null;
}
var STRUCTURAL_FALLBACK_OPERATORS = Object.freeze([
  Object.freeze({
    name: "object-arg-key-drop",
    apply: dropObjectArgKey
  })
]);

// packages/core/lib/mutate-extra.mjs
function masksFor(line, ctx) {
  if (typeof ctx?.codeMask === "string" && typeof ctx?.commentFreeMask === "string") {
    return { masked: ctx.codeMask, commentFree: ctx.commentFreeMask };
  }
  const scan = scanJsLexemes(line);
  return {
    masked: typeof ctx?.codeMask === "string" ? ctx.codeMask : scan.codeMask,
    commentFree: typeof ctx?.commentFreeMask === "string" ? ctx.commentFreeMask : scan.commentFreeMask
  };
}
var IDENT = "[A-Za-z_$][\\w$]*";
var MULTILINE_EXPORT_MEMBER_RE = new RegExp(
  `^(\\s*)(?:type\\s+)?${IDENT}(?:\\s+as\\s+${IDENT})?(?:\\s*,\\s*(?:type\\s+)?${IDENT}(?:\\s+as\\s+${IDENT})?)*\\s*,?$`
);
var PROP_STRING_RE = /(?:([A-Za-z_$][\w$]*)|(['"])( *)\2)\s*:\s*(['"])( +)\4/g;
var STRING_ELEM_RE = /^(\s*)(['"])( +)\2\s*,?$/;
var SKIP_STRING_LINE_PREFIX_RE = /^\s*(?:const|let|var|return|throw|import|export|console)\b/;
var THROW_STMT_RE = /^(\s*)throw\s+\S[^;\r\n]*;$/;
var CONDITIONAL_SPREAD_RE = /(\.\.\.\(\s*)([^?;{}\r\n]+?)(\s*\?)/;
function dropReexport(line, ctx) {
  const { masked } = masksFor(line, ctx);
  const trimmedEnd = masked.trimEnd();
  if (!trimmedEnd) return null;
  const wild = trimmedEnd.match(/^(\s*)export\s+\*(?:\s+as\s+[A-Za-z_$][\w$]*)?\s+from\s+(['"])[^'"\r\n]*\2\s*;?$/);
  if (wild) {
    return `${line.slice(0, wild[1].length)}/* reexport-drop */${line.slice(trimmedEnd.length)}`;
  }
  const named = trimmedEnd.match(/^(\s*)export\s*\{([^}]*)\}(?:\s*from\s*(['"])[^'"\r\n]*\3)?\s*;?$/);
  if (named && /[A-Za-z_$][\w$]*/.test(named[2])) {
    return `${line.slice(0, named[1].length)}/* reexport-drop */${line.slice(trimmedEnd.length)}`;
  }
  if (ctx?.inMultilineExport === true) {
    const member = trimmedEnd.match(MULTILINE_EXPORT_MEMBER_RE);
    if (member) {
      return `${line.slice(0, member[1].length)}/* reexport-drop */${line.slice(trimmedEnd.length)}`;
    }
  }
  return null;
}
function clearStringEntry(line, ctx) {
  const { masked, commentFree } = masksFor(line, ctx);
  if (!masked.includes("'") && !masked.includes('"')) return null;
  const trimmedEnd = masked.trimEnd();
  if (!trimmedEnd || SKIP_STRING_LINE_PREFIX_RE.test(trimmedEnd)) return null;
  const elem = trimmedEnd.match(STRING_ELEM_RE);
  if (elem) {
    const qStart = elem[1].length;
    const qChar = elem[2];
    const qEnd = qStart + 1 + elem[3].length;
    if (line[qStart] === qChar && line[qEnd] === qChar) {
      return line.slice(0, qStart + 1) + line.slice(qEnd);
    }
  }
  PROP_STRING_RE.lastIndex = 0;
  for (const m of masked.matchAll(PROP_STRING_RE)) {
    let prev = m.index - 1;
    while (prev >= 0 && /\s/.test(masked[prev])) prev -= 1;
    if (prev !== -1 && masked[prev] !== "{" && masked[prev] !== ",") continue;
    let propKey = m[1];
    if (!propKey) {
      const keyOpen = m.index;
      const keyClose = keyOpen + 1 + m[3].length;
      propKey = commentFree.slice(keyOpen + 1, keyClose);
    }
    if (propKey === "encoding" || propKey === "stdio") continue;
    const valClose = m.index + m[0].length - 1;
    const valOpen = valClose - 1 - m[5].length;
    const qChar = m[4];
    if (line[valOpen] === qChar && line[valClose] === qChar) {
      return line.slice(0, valOpen + 1) + line.slice(valClose);
    }
  }
  return null;
}
function dropThrowStmt(line, ctx) {
  const { masked } = masksFor(line, ctx);
  const trimmedEnd = masked.trimEnd();
  const m = trimmedEnd.match(THROW_STMT_RE);
  if (!m) return null;
  return `${line.slice(0, m[1].length)}/* throw-drop */;${line.slice(trimmedEnd.length)}`;
}
function invertConditionalSpread(line, ctx) {
  const { masked } = masksFor(line, ctx);
  const m = masked.match(CONDITIONAL_SPREAD_RE);
  if (!m) return null;
  let depth = 0;
  for (const ch of m[2]) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (depth < 0) return null;
  }
  if (depth !== 0) return null;
  const condStart = m.index + m[1].length;
  const condEnd = condStart + m[2].length;
  const cond = line.slice(condStart, condEnd);
  if (!cond.trim()) return null;
  return `${line.slice(0, condStart)}!(${cond})${line.slice(condEnd)}`;
}
var EXTRA_FALLBACK_OPERATORS = Object.freeze([
  Object.freeze({ name: "reexport-drop", apply: dropReexport }),
  Object.freeze({ name: "string-entry-clear", apply: clearStringEntry }),
  Object.freeze({ name: "throw-drop", apply: dropThrowStmt }),
  Object.freeze({ name: "conditional-spread-invert", apply: invertConditionalSpread })
]);

// packages/core/lib/mutate.mjs
function getCodeMask(line, ctx) {
  return ctx?.codeMask ?? scanJsLexemes(line).codeMask;
}
var ARRAY_LITERAL_ELEMENT = String.raw`(?:'[^']*'|"[^"]*"|\`[^\`]*\`|[\w$.]+)`;
var ARRAY_LITERAL_RE = new RegExp(
  `\\[\\s*(${ARRAY_LITERAL_ELEMENT}(?:\\s*,\\s*${ARRAY_LITERAL_ELEMENT})+)\\s*\\]`
);
var VALUE_ASSIGNMENT_RE = /^(\s*(?:export\s+)?const\s+[A-Za-z_$][\w$]*\s*=\s*)(\S[\s\S]*?);(\s*)$/;
var FALLBACK_OPERATORS = [
  {
    name: "value-substitute",
    apply(line, ctx) {
      const masked = getCodeMask(line, ctx);
      const m = masked.match(VALUE_ASSIGNMENT_RE);
      if (!m) return null;
      const rhs = m[2].trim();
      if (!rhs || rhs === "undefined" || rhs === "null") return null;
      return `${line.slice(0, m[1].length)}undefined;${line.slice(m[1].length + m[2].length + 1)}`;
    }
  },
  ...EXTRA_FALLBACK_OPERATORS
];

// packages/core/lib/syntax.mjs
import { fileURLToPath } from "node:url";

// packages/core/lib/primitives.mjs
var SECRET_REDACT_RULES = SECRET_PATTERNS.map(([pattern]) => [
  new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`),
  pattern === INLINE_ASSIGNMENT ? "$1[REDACTED]" : "[REDACTED]"
]);
var VALID_ATTESTATION_MODES = Object.freeze(["self-context", "headless-cli", "api"]);

// packages/core/lib/sandbox-runner.mjs
var SENSITIVE_HOME_DIRS = Object.freeze([
  ".ssh",
  ".aws",
  ".gnupg",
  ".config/gh",
  ".config/gcloud",
  ".config/adlc",
  ".config/opencode",
  ".config/github-copilot",
  ".config/pi",
  ".local/share/cursor-agent",
  ".azure",
  ".kube",
  ".docker",
  ".claude",
  ".codex",
  ".gemini",
  ".cursor",
  ".copilot",
  ".pi"
]);
var SENSITIVE_HOME_FILES = Object.freeze([
  ".netrc",
  ".npmrc",
  ".git-credentials",
  ".claude.json",
  ".claude.json.backup"
]);
var USER_EPHEMERAL_ROOTS = Object.freeze([
  "/home",
  "/Users",
  "/root",
  "/tmp",
  "/var/tmp",
  "/srv",
  "/opt",
  "/var",
  "/run",
  "/mnt"
]);

// packages/core/lib/syntax.mjs
var TYPESCRIPT_WORKER = fileURLToPath(new URL("./syntax-check-typescript.mjs", import.meta.url));

// packages/core/lib/cluster.mjs
var BASE_STOPWORDS = Object.freeze(/* @__PURE__ */ new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "in",
  "on",
  "at",
  "to",
  "for",
  "of",
  "with",
  "by",
  "from",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "could",
  "should",
  "may",
  "might",
  "shall",
  "can",
  "not",
  "no",
  "nor",
  "so",
  "yet",
  "both",
  "either",
  "neither",
  "each",
  "every",
  "all",
  "any",
  "few",
  "more",
  "most",
  "other",
  "some",
  "such",
  "than",
  "too",
  "very",
  "just",
  "that",
  "this",
  "it",
  "its",
  "as",
  "if",
  "then",
  "there",
  "when",
  "where",
  "which",
  "who",
  "how",
  "what",
  "use",
  "used",
  "using",
  "via",
  "also",
  "only",
  "into",
  "up",
  "out",
  "about",
  "after",
  "before"
]));

// packages/core/lib/trusted-binary.mjs
var HOOK_SECRET_ENV_VARS = Object.freeze([
  "ADLC_MANIFEST_KEY",
  "ADLC_MANIFEST_PRIVATE_KEY",
  "ADLC_ADMIN_KEY",
  "ADLC_SIGNING_KEY"
]);

// packages/core/lib/diff-mask.mjs
var MASKED_SECRET = "[redacted]";
var NAME = String.raw`(?<![A-Za-z0-9])[A-Za-z0-9_.-]{0,48}?(?:secret|token|passw(?:or)?d|pwd|credentials?|api[-_]?key|access[-_]?key|private[-_]?key|auth[-_]?key|manifest[-_]?key|signing[-_]?key|admin[-_]?key)[A-Za-z0-9_.-]{0,48}["']?\s*(?::=|=>|[:=])\s*`;
var ASSIGNMENT_RULES = [
  // `name = "value with anything"` — the quoted value, escapes included, up to
  // its closing quote or the end of the line (a multi-line string, a trailing
  // line-continuation backslash, or a hunk header git cut short).
  [new RegExp(`(${NAME})(["'\`])((?:\\\\[^]|\\\\$|(?!\\2)[^\\\\]){8,}?)(\\2|$)`, "gi"), (_m, prefix, quote, _value, close) => `${prefix}${quote}${MASKED_SECRET}${close}`],
  // `name = value` — an unquoted value up to whitespace or a quote.
  [new RegExp(`(${NAME})(?!["'\`])[^\\s"'\`]{8,}`, "gi"), (_m, prefix) => `${prefix}${MASKED_SECRET}`],
  // `scheme://user:password@host` — the password in URL userinfo.
  [/(\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s:/@]*:)[^\s@/]+(?=@)/gi, (_m, prefix) => `${prefix}${MASKED_SECRET}`],
  // `Authorization: Basic <base64 user:pass>`.
  [/(\bBasic\s+)[A-Za-z0-9+/]{8,}={0,2}/g, (_m, prefix) => `${prefix}${MASKED_SECRET}`]
];
var SHAPE_RULES = SECRET_PATTERNS.filter(([pattern]) => pattern !== INLINE_ASSIGNMENT).map(([pattern]) => [new RegExp(pattern.source, `${pattern.flags}g`), () => MASKED_SECRET]);
var MASK_RULES = [...ASSIGNMENT_RULES, ...SHAPE_RULES];

// packages/core/lib/workspace-path.mjs
var IS_WIN323 = process.platform === "win32";
var IS_LINUX = process.platform === "linux";
var SHELL_WORKDIR_KEYS = Object.freeze([
  "Cwd",
  "cwd",
  "dir_path",
  "dirPath",
  "working_directory",
  "workingDirectory",
  "working_dir",
  "workingDir",
  "workdir",
  "workDir"
]);
var WORKDIR_CONTAINERS = Object.freeze([
  "options",
  "params",
  "parameters",
  "payload",
  "input",
  "tool_input",
  "toolInput",
  "args",
  "arguments"
]);

// packages/hook-engine/lib/entry.mjs
function isDirectEntry(importMetaUrl, argv1, { realpath = realpathSync } = {}) {
  const effectiveArgv1 = arguments.length >= 2 ? argv1 : process.argv[1];
  if (!importMetaUrl || !effectiveArgv1 || typeof effectiveArgv1 !== "string") return false;
  let selfPath;
  try {
    selfPath = fileURLToPath2(importMetaUrl);
  } catch {
    return false;
  }
  if (selfPath === effectiveArgv1) return true;
  try {
    return realpath(selfPath) === realpath(resolve(effectiveArgv1));
  } catch {
    try {
      const resolvedHref = pathToFileURL(resolve(effectiveArgv1)).href;
      return importMetaUrl === resolvedHref || importMetaUrl === pathToFileURL(effectiveArgv1).href;
    } catch {
      return false;
    }
  }
}

// packages/hook-engine/lib/verdict.mjs
var FAILING_VERDICT_VALUES = Object.freeze(/* @__PURE__ */ new Set([
  "fail",
  "failed",
  "error",
  "errored",
  "blocked",
  "block",
  "reject",
  "rejected",
  "needs-attention",
  "revoked",
  "revoke",
  "no-ship",
  "deny",
  "denied",
  "incomplete",
  "aborted",
  "cancelled",
  "canceled",
  "pending",
  "unverified",
  "unknown"
]));
var PASSING_VERDICT_VALUES = Object.freeze(/* @__PURE__ */ new Set([
  "approve",
  "approved",
  "pass",
  "passed",
  "ok",
  "clean",
  "ship",
  "allow",
  "allowed",
  "verified",
  "success",
  "succeeded",
  "complete",
  "completed"
]));
var PROMPT_ONLY_VERDICT_LABEL_SRC = "(?:final\\s+)?(?:verdict|decision|status|outcome)\\s*[:=\\-\\u2013\\u2014]\\s*";
var PROMPT_ONLY_FAIL_BODY_SRC = "(?:fail(?:ed|ing)?|needs[-_\\s]+attention|no[-_\\s]+ship|not[-_\\s]+approved|do[-_\\s]+not[-_\\s]+ship|cannot[-_\\s]+ship|reject(?:ed)?|revok(?:ed|e)|block(?:ed)?|den(?:y|ied)|error(?:ed)?|incomplete|abort(?:ed)?|cancel(?:led|ed)?|pending|unverified|unknown)(?:$|[\\s:;,.!?(\\[\\-\\u2013\\u2014])";
var PROMPT_ONLY_FAIL_PREFIX_RE = new RegExp(`^(?:${PROMPT_ONLY_VERDICT_LABEL_SRC})?${PROMPT_ONLY_FAIL_BODY_SRC}`, "i");
var PROMPT_ONLY_EXPLICIT_FAIL_LINE_RE = new RegExp(`^${PROMPT_ONLY_VERDICT_LABEL_SRC}${PROMPT_ONLY_FAIL_BODY_SRC}`, "i");

// packages/hook-engine/lib/rail-policy.mjs
var CANONICAL_IN_SESSION_TRUST_ROOT_RAILS = Object.freeze([
  .../* @__PURE__ */ new Set([
    ...TRUST_ROOTS.inSessionTrustRoots.filter((r) => r !== ".adlc" && r !== ".adlc/**"),
    ...TICKET_TRUST_ROOT_RAILS,
    ...MANIFEST_TRUST_ROOT_RAILS,
    ".adlc/active-ticket"
  ])
]);

// packages/hook-engine/lib/pretool.mjs
var EXTENDED_FILE_PATH_KEYS = Object.freeze([
  "file_path",
  "filePath",
  "FilePath",
  "path",
  "Path",
  "file",
  "filename",
  "notebook_path",
  "notebookPath",
  "TargetFile",
  "target_file",
  "targetFile",
  "target",
  "target_path",
  "targetPath",
  "AbsolutePath",
  "TargetContentPath",
  "TargetDir",
  "target_dir",
  "old_path",
  "new_path",
  "oldPath",
  "newPath",
  "source",
  "destination",
  "dest",
  "dest_file",
  "destFile",
  "destPath"
]);
var EXTENDED_FILE_PATH_KEY_SET = new Set(EXTENDED_FILE_PATH_KEYS.map((k) => k.toLowerCase()));

// packages/flail-detector/lib/signals.mjs
var LOG_PREFIX = String.raw`(?:(?:\[[^\]\n]*\]|\d[\d:.,+\-TZ/]*|INFO|WARN|WARNING|DEBUG|TRACE|ERROR|NOTICE):?[ \t]+)*`;
var VERB = "(?:[Ww]riting|[Ee]diting|[Cc]reated|WRITING|EDITING|CREATED)";
var VERB_PATTERN = new RegExp(String.raw`^[ \t]*${LOG_PREFIX}${VERB}[ \t]+(\S+)`);

// packages/gate-manifest/lib/session-usage.mjs
var MAX_MANIFEST_FILE_BYTES = 4 * 1024 * 1024;

// packages/hook-engine/lib/stop.mjs
var MAX_MANIFEST_FILE_BYTES2 = 4 * 1024 * 1024;
var MAX_MANIFEST_TOTAL_BYTES = 64 * 1024 * 1024;

// packages/hook-engine/lib/protocol-adapters.mjs
var HARNESS_PROTOCOLS = Object.freeze([
  "claude-code",
  "codex",
  "copilot",
  "cursor",
  "gemini",
  "opencode",
  "pi"
]);
var DECISION_LATTICE = Object.freeze({
  pass: 0,
  allow: 0,
  ask: 1,
  force_ask: 2,
  deny: 3,
  block: 3
});
var MAX_TOOL_ARGS_BYTES = 256 * 1024;

// packages/hook-engine/lib/command-verify.mjs
var TRUST_ROOT_RAILS = TRUST_ROOTS.inSessionTrustRoots;

// packages/hook-engine/lib/session-tracker.mjs
var MAX_TRANSCRIPT_HASH_BYTES = 16 * 1024 * 1024;
var HARD_MAX_LEDGER_BYTES = 2 * 1024 * 1024;
var MAX_LEDGER_RECORD_BYTES = 16 * 1024;
var ZERO_MAC = "0".repeat(64);

// packages/hook-engine/lib/gemini-guard.mjs
import { fileURLToPath as fileURLToPath3 } from "node:url";
import { dirname as dirname2, isAbsolute as isAbsolute2, join as join2, parse, relative, resolve as resolve2 } from "node:path";
var PLUGIN_ROOT = dirname2(dirname2(fileURLToPath3(import.meta.url)));

// plugins/adlc-cursor/lib/session-state.mjs
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { dirname as dirname3, join as join3 } from "node:path";

// plugins/adlc-cursor/constants.mjs
var SESSION_TTL_MS = 30 * 60 * 1e3;

// plugins/adlc-cursor/lib/session-identity.mjs
import { createHash } from "node:crypto";
var SESSION_ENV_KEY = "ADLC_CURSOR_SESSION_ID";
var PAYLOAD_SESSION_KEYS = Object.freeze(["session_id", "sessionId", "conversation_id", "conversationId"]);
var REJECTED_AS_SESSION_KEYS = Object.freeze(["thread_id", "threadId", "generation_id", "generationId"]);
function resolveSessionIdentity(payload = {}, env = process.env) {
  const envId = trimmed(env?.[SESSION_ENV_KEY]);
  const payloadIds = collectPayloadSessionIds(payload);
  if (payloadIds.conflict) {
    return {
      ok: false,
      sessionId: null,
      source: "conflict",
      conflict: true,
      message: payloadIds.message
    };
  }
  const payloadId = payloadIds.id;
  if (envId && payloadId && envId !== payloadId) {
    return {
      ok: false,
      sessionId: null,
      source: "conflict",
      conflict: true,
      message: `${SESSION_ENV_KEY} ("${envId}") conflicts with payload session id ("${payloadId}"). Named session state will not be read or mutated.`
    };
  }
  if (envId) return { ok: true, sessionId: envId, source: "env" };
  if (payloadId) return { ok: true, sessionId: payloadId, source: "payload" };
  return { ok: true, sessionId: null, source: "anonymous" };
}
function sessionSafeId(sessionId) {
  return createHash("sha256").update(String(sessionId), "utf8").digest("hex");
}
function trimmed(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function collectPayloadSessionIds(payload) {
  if (!payload || typeof payload !== "object") return { id: null };
  const found = [];
  for (const key of PAYLOAD_SESSION_KEYS) {
    if (!Object.hasOwn(payload, key)) continue;
    const v = trimmed(payload[key]);
    if (v) found.push({ key, v });
  }
  for (const key of REJECTED_AS_SESSION_KEYS) {
    if (Object.hasOwn(payload, key) && trimmed(payload[key]) && found.length === 0) {
      return { id: null };
    }
  }
  if (found.length === 0) return { id: null };
  const first = found[0].v;
  for (const item of found) {
    if (item.v !== first) {
      return {
        id: null,
        conflict: true,
        message: `payload session aliases disagree (${found.map((f) => `${f.key}=${f.v}`).join(", ")})`
      };
    }
  }
  return { id: first };
}

// plugins/adlc-cursor/lib/session-state.mjs
function resolveStateDir(env = process.env) {
  const override = typeof env.ADLC_CURSOR_STATE_DIR === "string" && env.ADLC_CURSOR_STATE_DIR.trim() ? env.ADLC_CURSOR_STATE_DIR.trim() : null;
  return override || join3(homedir(), ".cursor", "adlc");
}
function markerPath2(stateDir, sessionId) {
  const name = sessionId ? `cursor-p5-marker-${sessionSafeId(sessionId)}.json` : "cursor-p5-marker-anonymous.json";
  const path = join3(stateDir, name);
  if (!path.startsWith(stateDir)) throw new Error("marker path escaped state dir");
  return path;
}
function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}
var LOCK_WAIT_BUF = new Int32Array(new SharedArrayBuffer(4));
function readP5Marker(sessionId, { env = process.env, now = Date.now(), ttlMs = SESSION_TTL_MS } = {}) {
  const cur = readJson(markerPath2(resolveStateDir(env), sessionId));
  if (!cur) return null;
  if (typeof cur.ts !== "number" || now - cur.ts > ttlMs) return null;
  if ((cur.sessionId ?? null) !== (sessionId ?? null)) return null;
  return cur;
}

// plugins/adlc-cursor/lib/p5-subagent-policy.mjs
var PROSECUTOR_AGENT_NAMES = /* @__PURE__ */ new Set([
  "prosecutor-correctness",
  "prosecutor-security",
  "prosecutor-contract",
  "prosecutor-diff",
  "prosecutor-tests",
  "prosecutor-verifier",
  "prosecutor"
  // optional orchestrator
]);
var P5_EXTRA_ALLOWED = /* @__PURE__ */ new Set(["generalPurpose", "explore"]);
function extractAgentName(payload) {
  const input = payload?.tool_input ?? payload?.toolInput ?? payload ?? {};
  const candidates = [
    input.subagent_type,
    input.subagentType,
    input.agent,
    input.agent_name,
    input.agentName,
    input.name,
    payload?.subagent_type,
    payload?.subagentType,
    payload?.agent_name,
    payload?.agentName
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  return null;
}
function resolveMarkerSessionId(payload, env = process.env) {
  const id = resolveSessionIdentity(payload, env);
  if (id.conflict) return { ok: false, conflict: true, message: id.message };
  return { ok: true, sessionId: id.sessionId ?? null };
}
function decideP5SubagentPolicy(payload, {
  env = process.env,
  now = Date.now(),
  toolName = null
} = {}) {
  const session = resolveMarkerSessionId(payload, env);
  if (session.conflict) {
    return { permission: "allow", reason: "session identity conflict \u2014 P5 allowlist skipped", marker: null };
  }
  const marker = readP5Marker(session.sessionId, { env, now });
  if (!marker) {
    return { permission: "allow", reason: "no fresh session-matching P5 marker", marker: null };
  }
  const name = extractAgentName(payload);
  if (!name) {
    return {
      permission: "ask",
      reason: "P5 marker present but Task/subagent agent name missing \u2014 cannot verify allowlist",
      marker
    };
  }
  if (PROSECUTOR_AGENT_NAMES.has(name) || P5_EXTRA_ALLOWED.has(name)) {
    return { permission: "allow", reason: `P5 allowlist: ${name}`, marker };
  }
  const mode = env.ADLC_CURSOR_P5_UNRELATED === "deny" ? "deny" : "ask";
  return {
    permission: mode,
    reason: `P5 marker active \u2014 unrelated subagent/agent "${name}" not on prosecutor allowlist`,
    marker
  };
}

// plugins/adlc-cursor/hooks/adlc-subagent.mjs
async function readStdin2() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}
function handleSubagentStart(payload, { env = process.env, now = Date.now() } = {}) {
  const decision = decideP5SubagentPolicy(payload, { env, now });
  if (decision.permission === "allow") {
    return {
      permission: "allow",
      agent_message: decision.reason
    };
  }
  return {
    permission: decision.permission,
    user_message: decision.reason,
    agent_message: `${decision.reason}. Nested Task during P5 is degraded/permissive until lineage is proven (ADR-0006). Authoritative Task allowlist is also enforced on preToolUse.`
  };
}
function handleSubagentStop() {
  return {
    agent_message: "ADLC subagentStop: prosecution marker cleanup remains the command's responsibility (runId compare-and-delete)."
  };
}
async function main() {
  const event = process.argv.includes("--stop") ? "subagentStop" : process.env.ADLC_CURSOR_HOOK_EVENT === "subagentStop" ? "subagentStop" : "subagentStart";
  let payload = {};
  const raw = await readStdin2();
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch {
      process.stdout.write(JSON.stringify({ permission: "allow" }));
      return;
    }
  }
  if (event === "subagentStop") {
    process.stdout.write(JSON.stringify(handleSubagentStop()));
    return;
  }
  process.stdout.write(JSON.stringify(handleSubagentStart(payload, { env: process.env })));
}
if (isDirectEntry(import.meta.url, process.argv[1])) {
  main();
}
export {
  handleSubagentStart,
  handleSubagentStop
};
