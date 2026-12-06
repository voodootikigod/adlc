#!/usr/bin/env node
var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// <define:__ADLC_MCP_BUILD_METADATA__>
var init_define_ADLC_MCP_BUILD_METADATA = __esm({
  "<define:__ADLC_MCP_BUILD_METADATA__>"() {
  }
});

// packages/core/lib/model-defaults.mjs
var DEFAULT_ANTHROPIC_MODELS, DEFAULT_OPENAI_MODELS, DEFAULT_GEMINI_MODELS, DEFAULT_AGY_MODELS, DEFAULT_PROVIDER_MODELS;
var init_model_defaults = __esm({
  "packages/core/lib/model-defaults.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    DEFAULT_ANTHROPIC_MODELS = Object.freeze({
      cheap: "claude-haiku-4-5",
      mid: "claude-sonnet-4-6",
      frontier: "claude-opus-4-8"
    });
    DEFAULT_OPENAI_MODELS = Object.freeze({
      cheap: "gpt-5-mini",
      mid: "gpt-5.1",
      frontier: "gpt-5.1"
    });
    DEFAULT_GEMINI_MODELS = Object.freeze({
      cheap: "gemini-2.5-flash",
      mid: "gemini-2.5-pro",
      frontier: "gemini-2.5-pro"
    });
    DEFAULT_AGY_MODELS = Object.freeze({
      cheap: "Gemini 3.5 Flash (Medium)",
      mid: "Claude Sonnet 4.6 (Thinking)",
      frontier: "Claude Opus 4.6 (Thinking)"
    });
    DEFAULT_PROVIDER_MODELS = Object.freeze({
      anthropic: DEFAULT_ANTHROPIC_MODELS,
      "claude-cli": DEFAULT_ANTHROPIC_MODELS,
      openai: DEFAULT_OPENAI_MODELS,
      "codex-cli": DEFAULT_OPENAI_MODELS,
      gemini: DEFAULT_GEMINI_MODELS,
      agy: DEFAULT_AGY_MODELS
    });
  }
});

// packages/core/lib/cli-providers.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
function normalizeCliAnthropicUsage(u) {
  if (!u || typeof u !== "object" || Array.isArray(u)) return null;
  return {
    inputTokens: Number(u.input_tokens ?? u.inputTokens ?? 0),
    outputTokens: Number(u.output_tokens ?? u.outputTokens ?? 0),
    cachedTokens: Number((u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cachedTokens ?? 0))
  };
}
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
  return new Promise((resolve13, reject) => {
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
        resolve13(stdout);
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
var CLAUDE_CLI_MODELS, CODEX_CLI_MODELS, MAX_TIMER_MS;
var init_cli_providers = __esm({
  "packages/core/lib/cli-providers.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_model_defaults();
    CLAUDE_CLI_MODELS = DEFAULT_ANTHROPIC_MODELS;
    CODEX_CLI_MODELS = DEFAULT_OPENAI_MODELS;
    MAX_TIMER_MS = 2147483647;
  }
});

// packages/core/lib/llm-json.mjs
var init_llm_json = __esm({
  "packages/core/lib/llm-json.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
  }
});

// packages/core/lib/llm-agy.mjs
import { spawn as spawn2 } from "node:child_process";
import { StringDecoder as StringDecoder2 } from "node:string_decoder";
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
  return new Promise((resolve13, reject) => {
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
        resolve13({ text: out.trimEnd(), usage: null });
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
var DEFAULT_HTTP_TIMEOUT_MS, MAX_TIMEOUT_MS;
var init_llm_agy = __esm({
  "packages/core/lib/llm-agy.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_cli_providers();
    init_llm_json();
    DEFAULT_HTTP_TIMEOUT_MS = 3e5;
    MAX_TIMEOUT_MS = 2147483647;
  }
});

// packages/core/lib/model-family.mjs
var AMBIGUOUS_ROUTERS, MAX_AMBIGUOUS_ROUTER_LEN;
var init_model_family = __esm({
  "packages/core/lib/model-family.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    AMBIGUOUS_ROUTERS = /* @__PURE__ */ new Set(["agy", "antigravity", "jetski"]);
    MAX_AMBIGUOUS_ROUTER_LEN = 0;
    for (const r of AMBIGUOUS_ROUTERS) {
      if (r.length + 4 > MAX_AMBIGUOUS_ROUTER_LEN) MAX_AMBIGUOUS_ROUTER_LEN = r.length + 4;
    }
  }
});

// packages/core/lib/llm.mjs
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
var MAX_HTTP_TIMEOUT_MS, PROVIDERS, CLI_PROVIDERS, ALL_PROVIDERS, PROVIDER_NAMES, CLI_PROVIDER_NAMES;
var init_llm = __esm({
  "packages/core/lib/llm.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_cli_providers();
    init_llm_agy();
    init_model_defaults();
    init_model_family();
    init_model_defaults();
    MAX_HTTP_TIMEOUT_MS = 2147483647;
    PROVIDERS = [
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
    CLI_PROVIDERS = [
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
    ALL_PROVIDERS = [...PROVIDERS, ...CLI_PROVIDERS];
    PROVIDER_NAMES = PROVIDERS.map((p) => p.name);
    CLI_PROVIDER_NAMES = Object.freeze(ALL_PROVIDERS.filter((p) => p.isCli).map((p) => p.name));
  }
});

// packages/core/lib/trust-roots.mjs
var TRUST_ROOT_CATEGORIES, TRUST_ROOTS, TRUST_ROOT_CATEGORY_SET;
var init_trust_roots = __esm({
  "packages/core/lib/trust-roots.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    TRUST_ROOT_CATEGORIES = Object.freeze([
      "immutableDefaults",
      "repoTrustRoots",
      "inSessionTrustRoots",
      "crossModelFiles",
      "crossModelPrefixes",
      "ciControlPrefixes",
      "policyPrefixes",
      "producerPrefixes"
    ]);
    TRUST_ROOTS = Object.freeze({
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
    TRUST_ROOT_CATEGORY_SET = new Set(TRUST_ROOT_CATEGORIES);
  }
});

// packages/tickets/lib/errors.mjs
var TicketStoreError, invalid, conflict, policy, operational;
var init_errors = __esm({
  "packages/tickets/lib/errors.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    TicketStoreError = class extends Error {
      constructor(kind, code, message, details) {
        super(message);
        this.name = "TicketStoreError";
        this.kind = kind;
        this.code = code;
        if (details !== void 0) this.details = details;
      }
    };
    invalid = (code, message, details) => new TicketStoreError("invalid", code, message, details);
    conflict = (code, message, details) => new TicketStoreError("conflict", code, message, details);
    policy = (code, message, details) => new TicketStoreError("policy", code, message, details);
    operational = (code, message, details) => new TicketStoreError("operational", code, message, details);
  }
});

// packages/tickets/lib/pointer.mjs
import { lstatSync, openSync, fstatSync, readSync, closeSync, constants as fsConstants } from "node:fs";
import { dirname, join as join2 } from "node:path";
function readPointerFileBounded(path) {
  let parentLst;
  try {
    parentLst = lstatSync(dirname(path));
  } catch (err) {
    return err && err.code === "ENOENT" ? ABSENT : null;
  }
  if (!parentLst.isDirectory()) return null;
  let lst;
  try {
    lst = lstatSync(path);
  } catch (err) {
    return err && err.code === "ENOENT" ? ABSENT : null;
  }
  if (!lst.isFile() || lst.size > MAX_POINTER_BYTES) return null;
  let fd;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_POINTER_BYTES) return null;
    if (lst.dev !== 0 && lst.ino !== 0 && (stat.dev !== lst.dev || stat.ino !== lst.ino)) return null;
    const length = stat.size;
    const buf = Buffer.allocUnsafe(length);
    let read = 0;
    while (read < length) {
      const n = readSync(fd, buf, read, length - read, read);
      if (n === 0) break;
      read += n;
    }
    return buf.toString("utf8", 0, read);
  } catch {
    return null;
  } finally {
    try {
      closeSync(fd);
    } catch {
    }
  }
}
function conflictMessage(envId, fileId) {
  return `ADLC_TICKET ("${envId}") conflicts with ${CURRENT_TICKET_FILE} ("${fileId}"): they name different tickets. The active ticket is per-worktree state \u2014 ADLC supports exactly one active ticket per worktree, and parallel work on a second ticket needs its own worktree (git worktree add <path> -b <branch>), not a second pointer in this one. Failing closed: which ticket governs this build cannot be determined.`;
}
function readActiveTicketPointer(root = ".") {
  const path = join2(root, CURRENT_TICKET_FILE);
  const raw = readPointerFileBounded(path);
  if (raw === ABSENT) return ok({ present: false });
  if (raw === null) {
    return fail("operational", "INVALID_CURRENT_TICKET", `cannot read ${CURRENT_TICKET_FILE} as a bounded regular file`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return invalid2("INVALID_CURRENT_TICKET", `cannot parse ${CURRENT_TICKET_FILE}: ${error.message}`);
  }
  if (typeof parsed === "string") {
    const id2 = parsed.trim();
    if (!id2) return invalid2("INVALID_CURRENT_TICKET", `${CURRENT_TICKET_FILE} is an empty string pointer`);
    return ok({ present: true, id: id2, ticketHash: null, legacyString: true });
  }
  if (!isPlainObject(parsed)) {
    return invalid2(
      "INVALID_CURRENT_TICKET",
      `${CURRENT_TICKET_FILE} must be an object like {"id":"T1","ticketHash":"<64 hex>"} (got ${Array.isArray(parsed) ? "an array" : JSON.stringify(parsed)}). To deactivate, delete the file.`
    );
  }
  let usedKey = null;
  for (const key of [CANONICAL_ID_KEY, ...DEPRECATED_ID_KEYS]) {
    if (Object.hasOwn(parsed, key)) {
      usedKey = key;
      break;
    }
  }
  if (usedKey === null) {
    const found = Object.keys(parsed);
    return invalid2(
      "INVALID_CURRENT_TICKET",
      `${CURRENT_TICKET_FILE} declares no ticket id: expected "${CANONICAL_ID_KEY}" (or deprecated ${DEPRECATED_ID_KEYS.map((k) => `"${k}"`).join("/")}), found ${found.length ? found.map((k) => `"${k}"`).join(", ") : "no keys"}. Failing closed rather than treating an unrecognized pointer as "no active ticket". To deactivate, delete the file.`
    );
  }
  const id = trimmed(parsed[usedKey]);
  if (!id) {
    return invalid2(
      "INVALID_CURRENT_TICKET",
      `${CURRENT_TICKET_FILE} has a "${usedKey}" that is not a non-empty string`
    );
  }
  const value = { present: true, id, ticketHash: trimmed(parsed.ticketHash) || null, legacyString: false };
  if (usedKey !== CANONICAL_ID_KEY) value.deprecatedAlias = usedKey;
  return ok(value);
}
function resolveActiveTicketId({ root = ".", env = process.env } = {}) {
  const pointer = readActiveTicketPointer(root);
  if (!pointer.ok) return pointer;
  const envId = trimmed(env.ADLC_TICKET) || null;
  const file = pointer.value;
  const fileId = file.present ? file.id : null;
  if (envId && fileId && envId !== fileId) return conflict2("ACTIVE_TICKET_CONFLICT", conflictMessage(envId, fileId));
  const id = envId ?? fileId;
  if (!id) return ok(null);
  return ok({
    id,
    pointerPresent: file.present,
    ticketHash: file.present ? file.ticketHash : null,
    legacyString: file.present ? Boolean(file.legacyString) : false,
    ...file.deprecatedAlias ? { deprecatedAlias: file.deprecatedAlias } : {}
  });
}
function resolveActiveTicketAgainst(snapshot, { root = ".", env = process.env, allowLegacyPointer = false } = {}) {
  const resolved = resolveActiveTicketId({ root, env });
  if (!resolved.ok) return resolved;
  if (resolved.value === null) return ok(null);
  const { id, pointerPresent, ticketHash: ticketHash2, legacyString, deprecatedAlias } = resolved.value;
  const ticket = snapshot.get(id);
  if (!ticket) {
    return invalid2("ACTIVE_TICKET_MISSING", `active ticket "${id}" is not in the ticket store`);
  }
  const expected = snapshot.ticketHashes[id];
  const warnings = [];
  if (deprecatedAlias) {
    warnings.push(
      `${CURRENT_TICKET_FILE} uses the deprecated "${deprecatedAlias}" key; rewrite it as {"id":"${id}","ticketHash":"${expected}"} ("${deprecatedAlias}" is removed in 2.0).`
    );
  }
  if (pointerPresent) {
    if (!ticketHash2) {
      const detail = legacyString ? "a legacy bare-string pointer pins no ticketHash" : `${CURRENT_TICKET_FILE} pins no ticketHash`;
      if (!allowLegacyPointer) {
        return invalid2(
          "ACTIVE_TICKET_HASH_MISSING",
          `${detail}; it must pin ticketHash so a ticket changing after selection is detectable. Expected {"id":"${id}","ticketHash":"${expected}"}.`
        );
      }
      warnings.push(`${detail}; a ticket changing after selection cannot be detected. Expected ticketHash "${expected}". Strict in 2.0.`);
    } else if (ticketHash2 !== expected) {
      return conflict2(
        "ACTIVE_TICKET_STALE",
        `active ticket "${id}" changed after selection (pointer pins ${ticketHash2}, store has ${expected}). Re-select the ticket to confirm you intend to build against the new contract.`
      );
    }
  }
  return ok({
    id,
    ticket,
    ticketHash: expected,
    storeHash: snapshot.hash,
    warnings,
    ...deprecatedAlias ? { deprecatedAlias } : {}
  });
}
var CURRENT_TICKET_FILE, MAX_POINTER_BYTES, ABSENT, CANONICAL_ID_KEY, DEPRECATED_ID_KEYS, ok, fail, invalid2, conflict2, isPlainObject, trimmed;
var init_pointer = __esm({
  "packages/tickets/lib/pointer.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    CURRENT_TICKET_FILE = ".adlc/current-ticket.json";
    MAX_POINTER_BYTES = 64 * 1024;
    ABSENT = /* @__PURE__ */ Symbol("pointer-absent");
    CANONICAL_ID_KEY = "id";
    DEPRECATED_ID_KEYS = Object.freeze(["ticket", "ticketId"]);
    ok = (value) => ({ ok: true, value });
    fail = (kind, code, message) => ({ ok: false, kind, code, message });
    invalid2 = (code, message) => fail("invalid", code, message);
    conflict2 = (code, message) => fail("conflict", code, message);
    isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
    trimmed = (value) => typeof value === "string" ? value.trim() : "";
  }
});

// packages/tickets/lib/constants.mjs
var ACTIVE_MANIFEST, ARCHIVE_MANIFEST, ACTIVE_DIRECTORY, ARCHIVE_DIRECTORY, LEGACY_FILE, LEGACY_ARCHIVE_FILE, LOCK_DIRECTORY, TRANSACTION_DIRECTORY, TICKET_HASH_DOMAIN, STORE_HASH_DOMAIN;
var init_constants = __esm({
  "packages/tickets/lib/constants.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_pointer();
    ACTIVE_MANIFEST = Object.freeze({ format: "adlc-ticket-directory", version: 1 });
    ARCHIVE_MANIFEST = Object.freeze({ format: "adlc-ticket-archive", version: 1 });
    ACTIVE_DIRECTORY = ".adlc/tickets";
    ARCHIVE_DIRECTORY = ".adlc/ticket-archive";
    LEGACY_FILE = ".adlc/tickets.json";
    LEGACY_ARCHIVE_FILE = ".adlc/tickets.archive.json";
    LOCK_DIRECTORY = ".adlc/tickets.lock";
    TRANSACTION_DIRECTORY = ".adlc/ticket-transactions";
    TICKET_HASH_DOMAIN = "adlc:ticket:v1\0";
    STORE_HASH_DOMAIN = "adlc:active-store:v1\0";
  }
});

// packages/tickets/lib/canonical.mjs
import { createHash } from "node:crypto";
function compareTicketIds(left, right) {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  return Buffer.compare(a, b);
}
function normalize(value, path = "$") {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw invalid("NON_JSON_VALUE", `${path} contains a non-finite number`);
    return value;
  }
  if (Array.isArray(value)) return value.map((item, index) => normalize(item, `${path}[${index}]`));
  if (typeof value !== "object") throw invalid("NON_JSON_VALUE", `${path} contains ${typeof value}`);
  const output = {};
  for (const key of Object.keys(value).sort(compareTicketIds)) {
    const item = value[key];
    if (item === void 0 || typeof item === "function" || typeof item === "symbol") {
      throw invalid("NON_JSON_VALUE", `${path}.${key} is not JSON`);
    }
    Object.defineProperty(output, key, {
      value: normalize(item, `${path}.${key}`),
      enumerable: true,
      writable: true,
      configurable: true
    });
  }
  return output;
}
function storeHashFromPairs(pairs) {
  const sorted = [...pairs].sort(([left], [right]) => compareTicketIds(left, right));
  return sha256(STORE_HASH_DOMAIN + canonicalJson(sorted));
}
function storeHash(tickets) {
  return storeHashFromPairs(tickets.map((ticket) => [ticket.id, ticketHash(ticket)]));
}
var canonicalJson, prettyCanonicalJson, sha256, ticketHash;
var init_canonical = __esm({
  "packages/tickets/lib/canonical.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_errors();
    init_constants();
    canonicalJson = (value) => JSON.stringify(normalize(value));
    prettyCanonicalJson = (value) => `${JSON.stringify(normalize(value), null, 2)}
`;
    sha256 = (value) => createHash("sha256").update(value).digest("hex");
    ticketHash = (ticket) => sha256(TICKET_HASH_DOMAIN + canonicalJson(ticket));
  }
});

// packages/core/lib/secret-shapes.mjs
function tokenEntropy(s) {
  const freq = /* @__PURE__ */ new Map();
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}
function isRandomSecretToken(token) {
  if (token.length < 32) return false;
  if (/^[0-9a-f]{1,40}$/i.test(token)) return false;
  if (/^[0-9a-f]{41,}$/i.test(token)) return true;
  if (!/[a-z]/.test(token) || !/[A-Z0-9]/.test(token)) return false;
  return tokenEntropy(token) >= 4;
}
function looksLikeRandomSecret(text) {
  return String(text).split(TOKEN_SEPARATORS).some(isRandomSecretToken);
}
var INLINE_ASSIGNMENT, SECRET_PATTERNS, TOKEN_SEPARATORS;
var init_secret_shapes = __esm({
  "packages/core/lib/secret-shapes.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    INLINE_ASSIGNMENT = /\b((?:[A-Za-z0-9_]{0,48}_)?(?:api[-_]?key|secret|passwd|password|token|access[-_]?key|manifest[-_]?key|private[-_]?key|signing[-_]?key|admin[-_]?key)\b(?:\\?["'])?\s*[:=]\s*(?:\\?["'])?)[^\s"'\\]{8,}/i;
    SECRET_PATTERNS = [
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
      [/\beyJ[A-Za-z0-9_-]{10,256}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/, "a JWT"]
    ];
    TOKEN_SEPARATORS = /[\s"'`(){}\[\],:;=]+/;
  }
});

// packages/core/lib/proc.mjs
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
function pidAlive(pid) {
  if (typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}
function procStartTimeOf(pid, { platform = process.platform, readFile = readFileSync, execFile = execFileSync } = {}) {
  if (typeof pid !== "number") return null;
  try {
    if (platform === "linux") {
      const stat = readFile("/proc/" + pid + "/stat", "utf8");
      const after = stat.slice(stat.lastIndexOf(")") + 2);
      const fields = after.split(" ");
      return fields[19] || null;
    }
    const out = execFile("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" });
    return out.trim() || null;
  } catch {
    return null;
  }
}
var init_proc = __esm({
  "packages/core/lib/proc.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
  }
});

// packages/core/lib/cli.mjs
function isPlainObject2(value) {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}
var init_cli = __esm({
  "packages/core/lib/cli.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
  }
});

// packages/core/lib/ledger.mjs
import { closeSync as closeSync2, existsSync, fsyncSync, mkdirSync, openSync as openSync2, readFileSync as readFileSync2, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { dirname as dirname2, join as join3 } from "node:path";
function ledgerPath(name, dir = ADLC_DIR) {
  return join3(dir, `${name}.jsonl`);
}
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function isStaleLockOwner(current, { isPidAlive: isPidAlive2, procStartTime = procStartTimeOf, staleMs, now }) {
  if (!isPlainObject2(current)) return false;
  if (current.hostname === hostname() && typeof current.pid === "number") {
    if (!isPidAlive2(current.pid)) return true;
    if (current.pidStartTime != null) {
      const liveStart = procStartTime(current.pid);
      if (liveStart != null && String(liveStart) !== String(current.pidStartTime)) {
        return true;
      }
    }
    return false;
  }
  return typeof current.startedAt === "string" && now() - Date.parse(current.startedAt) > staleMs;
}
function withLedgerLock(target, fn, { retries = LOCK_MAX_RETRIES, delayMs = LOCK_RETRY_DELAY_MS, staleMs = LOCK_STALE_MS, isPidAlive: isPidAlive2 = pidAlive, procStartTime = procStartTimeOf, now = Date.now } = {}) {
  const lockPath2 = `${target}.lock`;
  mkdirSync(dirname2(target), { recursive: true });
  const owner = {
    version: 1,
    token: randomUUID(),
    pid: process.pid,
    pidStartTime: procStartTime(process.pid),
    hostname: hostname(),
    startedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  for (let i = 0; i <= retries; i++) {
    let fd;
    try {
      fd = openSync2(lockPath2, "wx");
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        const current = JSON.parse(readFileSync2(lockPath2, "utf8"));
        if (isStaleLockOwner(current, { isPidAlive: isPidAlive2, procStartTime, staleMs, now })) unlinkSync(lockPath2);
      } catch {
      }
      if (i < retries) sleepSync(delayMs);
      continue;
    }
    try {
      writeFileSync(fd, `${JSON.stringify(owner)}
`);
      fsyncSync(fd);
    } finally {
      closeSync2(fd);
    }
    try {
      return fn();
    } finally {
      try {
        const current = JSON.parse(readFileSync2(lockPath2, "utf8"));
        if (current.token === owner.token) unlinkSync(lockPath2);
      } catch {
      }
    }
  }
  throw new Error(
    `could not acquire ledger lock: ${lockPath2} (held > ${retries * delayMs}ms) \u2014 a previous writer may have been killed; remove ${lockPath2} if no ADLC process is running`
  );
}
function parseLedger(content) {
  const entries = [];
  const skipped = [];
  const rawLines = [];
  for (const [i, line] of content.split("\n").entries()) {
    if (!line.trim()) continue;
    rawLines.push(line);
    try {
      entries.push(JSON.parse(line));
    } catch (err) {
      skipped.push({ line: i + 1, error: String(err.message ?? err) });
    }
  }
  return { entries, skipped, rawLines, lastRawLine: rawLines.at(-1) ?? null };
}
function countEntryNewlines(value) {
  if (typeof value === "string") return (value.match(/[\r\n]/g) || []).length;
  if (Array.isArray(value)) return value.reduce((n, v) => n + countEntryNewlines(v), 0);
  if (value && typeof value === "object") return Object.values(value).reduce((n, v) => n + countEntryNewlines(v), 0);
  return 0;
}
function assertPublishableFinding(entry) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error("findings ledger: entry must be a finding object (a non-null, non-array object) \u2014 a bare null/scalar/array crashes the distillation pipeline (ADR 0014)");
  }
  if (typeof entry.desc !== "string" || entry.desc.trim().length === 0) {
    throw new Error("findings ledger: entry must carry a non-empty string `desc` (the clustering key) \u2014 an entry without it starves lesson-foundry (ADR 0014)");
  }
  const serialized = JSON.stringify(entry);
  for (const [pattern, what] of SECRET_PATTERNS) {
    if (pattern.test(serialized)) {
      throw new Error(`findings ledger: refusing to record \u2014 the entry appears to contain ${what}. This ledger is committed to git; describe the failure class instead of quoting the value (ADR 0014)`);
    }
  }
  if (looksLikeRandomSecret(serialized)) {
    throw new Error("findings ledger: refusing to record \u2014 the entry contains a long, high-entropy token that looks like a key or secret. This ledger is committed to git; describe the failure class instead of quoting the value (ADR 0014)");
  }
  const desc = typeof entry?.desc === "string" ? entry.desc : "";
  if (/[\r\n]/.test(desc)) {
    throw new Error("findings ledger: desc must be a single line of curated prose \u2014 raw multi-line tool output is not recordable (ADR 0014)");
  }
  if (desc.length > MAX_FINDING_DESC) {
    throw new Error(`findings ledger: desc is ${desc.length} chars; curated descriptions are capped at ${MAX_FINDING_DESC} to keep dumps out of the committed ledger (ADR 0014)`);
  }
  if (serialized.length > MAX_FINDING_ENTRY) {
    throw new Error(`findings ledger: entry is ${serialized.length} bytes serialized; curated findings are capped at ${MAX_FINDING_ENTRY} to keep raw dumps out of the committed, append-only ledger (ADR 0014)`);
  }
  const newlines = countEntryNewlines(entry);
  if (newlines > MAX_FINDING_LINES) {
    throw new Error(`findings ledger: entry spans ${newlines} lines across its fields; a curated finding is near-single-line, so this looks like a raw multi-line dump (transcript, diff hunk, stack trace, log paste) \u2014 describe the failure class instead (ADR 0014)`);
  }
}
function appendEntries(name, entriesOrFactory, dir = ADLC_DIR) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const p = ledgerPath(name, dir);
  return withLedgerLock(p, () => {
    const additions = typeof entriesOrFactory === "function" ? entriesOrFactory(parseLedger(existsSync(p) ? readFileSync2(p, "utf8") : "")) : entriesOrFactory;
    if (!Array.isArray(additions)) throw new TypeError("ledger append batch must be an array");
    if (additions.length === 0) return [];
    if (name === FINDINGS_LEDGER) for (const entry of additions) assertPublishableFinding(entry);
    const descriptor = openSync2(p, "a");
    try {
      writeFileSync(descriptor, additions.map((entry) => `${JSON.stringify(entry)}
`).join(""));
      fsyncSync(descriptor);
    } finally {
      closeSync2(descriptor);
    }
    if (process.platform !== "win32") {
      const directory = openSync2(dirname2(p), "r");
      try {
        fsyncSync(directory);
      } finally {
        closeSync2(directory);
      }
    }
    return additions;
  });
}
function sha2562(content) {
  return sha256(content);
}
function hashFiles(paths, readFile = (p) => readFileSync2(p)) {
  const out = {};
  for (const p of paths) {
    try {
      out[p] = sha2562(readFile(p));
    } catch {
      out[p] = null;
    }
  }
  return out;
}
var ADLC_DIR, LOCK_RETRY_DELAY_MS, LOCK_MAX_RETRIES, LOCK_STALE_MS, FINDINGS_LEDGER, MAX_FINDING_DESC, MAX_FINDING_ENTRY, MAX_FINDING_LINES;
var init_ledger = __esm({
  "packages/core/lib/ledger.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_canonical();
    init_secret_shapes();
    init_proc();
    init_cli();
    ADLC_DIR = ".adlc";
    LOCK_RETRY_DELAY_MS = 5;
    LOCK_MAX_RETRIES = 400;
    LOCK_STALE_MS = 6e4;
    FINDINGS_LEDGER = "findings";
    MAX_FINDING_DESC = 600;
    MAX_FINDING_ENTRY = 4e3;
    MAX_FINDING_LINES = 10;
  }
});

// packages/core/lib/finding-identity.mjs
var init_finding_identity = __esm({
  "packages/core/lib/finding-identity.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_ledger();
  }
});

// packages/core/lib/js-lexer.mjs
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
var REGEX_PRECEDING_KEYWORDS, CONTROL_FLOW_PAREN_KEYWORDS;
var init_js_lexer = __esm({
  "packages/core/lib/js-lexer.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    REGEX_PRECEDING_KEYWORDS = /* @__PURE__ */ new Set([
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
    CONTROL_FLOW_PAREN_KEYWORDS = /* @__PURE__ */ new Set(["if", "while", "for", "with"]);
  }
});

// packages/core/lib/git.mjs
var GIT_MAX_BUFFER;
var init_git = __esm({
  "packages/core/lib/git.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    GIT_MAX_BUFFER = 64 * 1024 * 1024;
  }
});

// packages/tickets/lib/ids.mjs
var init_ids = __esm({
  "packages/tickets/lib/ids.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
  }
});

// packages/tickets/lib/filename.mjs
function ticketSlug(id) {
  const slug = id.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/g, "");
  return slug || "ticket";
}
var ticketFilename;
var init_filename = __esm({
  "packages/tickets/lib/filename.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_canonical();
    ticketFilename = (id) => `${ticketSlug(id)}--${sha256(Buffer.from(id, "utf8"))}.json`;
  }
});

// packages/tickets/lib/schema.mjs
function validateTicket(ticket, { archive = false } = {}) {
  const errors = [];
  if (!ticket || typeof ticket !== "object" || Array.isArray(ticket)) return ["ticket is not an object"];
  if (typeof ticket.id !== "string" || ticket.id.length === 0) errors.push("missing string id");
  if (typeof ticket.title !== "string" || ticket.title.length === 0) errors.push(`${ticket.id ?? "?"}: missing string title`);
  for (const field of ["scope", "rails"]) {
    if (ticket[field] !== void 0 && (!Array.isArray(ticket[field]) || ticket[field].some((item) => typeof item !== "string"))) {
      errors.push(`${ticket.id ?? "?"}: ${field} must be an array of strings`);
    }
  }
  if (ticket.edges !== void 0) {
    if (!Array.isArray(ticket.edges)) errors.push(`${ticket.id ?? "?"}: edges must be an array`);
    else for (const edge of ticket.edges) {
      if (!edge || typeof edge !== "object" || Array.isArray(edge) || typeof edge.to !== "string" || edge.to.length === 0) {
        errors.push(`${ticket.id ?? "?"}: edge missing string "to"`);
      }
    }
  }
  if (ticket.duration !== void 0 && (typeof ticket.duration !== "number" || !Number.isFinite(ticket.duration) || ticket.duration <= 0)) {
    errors.push(`${ticket.id ?? "?"}: duration must be a positive number`);
  }
  if (!archive && Object.hasOwn(ticket, "_adlcArchive")) errors.push(`${ticket.id ?? "?"}: _adlcArchive is reserved for archived tickets`);
  if (archive && ticket._adlcArchive !== void 0) {
    const metadata = ticket._adlcArchive;
    if (!metadata || typeof metadata !== "object" || metadata.version !== 1 || typeof metadata.ticketHash !== "string") {
      errors.push(`${ticket.id ?? "?"}: invalid _adlcArchive metadata`);
    }
  }
  return errors;
}
function validateTickets(tickets, { archive = false, validateGraph = !archive } = {}) {
  if (!Array.isArray(tickets)) throw invalid("INVALID_ENVELOPE", "tickets must be an array");
  const errors = [];
  const byId = /* @__PURE__ */ new Map();
  for (const ticket of tickets) {
    errors.push(...validateTicket(ticket, { archive }));
    if (typeof ticket?.id === "string") {
      if (byId.has(ticket.id)) errors.push(`duplicate ticket id: ${ticket.id}`);
      byId.set(ticket.id, ticket);
    }
  }
  if (validateGraph) {
    for (const ticket of tickets) {
      for (const edge of Array.isArray(ticket?.edges) ? ticket.edges : []) {
        if (typeof edge?.to === "string" && !byId.has(edge.to)) errors.push(`${ticket.id}: edge to unknown ticket ${edge.to}`);
      }
    }
    const color = /* @__PURE__ */ new Map();
    const visit = (id, stack) => {
      if (color.get(id) === 1) {
        errors.push(`cycle in ticket DAG: ${[...stack, id].join(" -> ")}`);
        return;
      }
      if (color.get(id) === 2) return;
      color.set(id, 1);
      const ticket = byId.get(id);
      for (const edge of Array.isArray(ticket?.edges) ? ticket.edges : []) if (byId.has(edge.to)) visit(edge.to, [...stack, id]);
      color.set(id, 2);
    };
    for (const id of [...byId.keys()].sort(compareTicketIds)) visit(id, []);
  }
  if (errors.length) {
    const count = errors.length;
    errors.push("see `adlc ticket schema` and `adlc ticket doctor`");
    throw invalid("INVALID_TICKET_STORE", `ticket store validation failed (${count} error(s)): ${errors.join("; ")}`, errors);
  }
  return tickets;
}
var init_schema = __esm({
  "packages/tickets/lib/schema.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_errors();
    init_canonical();
  }
});

// packages/tickets/lib/help.mjs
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
var SYNC_CATEGORIES, TICKET_FIELDS, FIELD_INDENT, INPUT_DOCUMENT;
var init_help = __esm({
  "packages/tickets/lib/help.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    SYNC_CATEGORIES = Object.freeze([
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
    TICKET_FIELDS = [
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
    FIELD_INDENT = "  ";
    INPUT_DOCUMENT = [
      "Input document (--input <path> or - for stdin; see `adlc ticket schema`):",
      "",
      ...fieldTable(),
      "",
      "Unknown fields are preserved as-is; the store never strips them."
    ];
  }
});

// packages/tickets/lib/edit.mjs
var init_edit = __esm({
  "packages/tickets/lib/edit.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_errors();
  }
});

// packages/tickets/lib/snapshot.mjs
function deepClone(value) {
  const serialized = JSON.stringify(value, function reject(key, item) {
    if (typeof item === "number" && !Number.isFinite(item)) {
      throw new TypeError(`deepClone cannot round-trip the non-finite number ${item}`);
    }
    if (Array.isArray(this) && (item === void 0 || typeof item === "function" || typeof item === "symbol")) {
      throw new TypeError(`deepClone cannot round-trip ${String(item)} at array index ${key}`);
    }
    if (Array.isArray(item)) {
      const extra = Reflect.ownKeys(item).filter((key2) => Object.getOwnPropertyDescriptor(item, key2)?.enumerable).filter((key2) => typeof key2 === "symbol" || !(/^(0|[1-9][0-9]*)$/.test(key2) && Number(key2) < 4294967295));
      if (extra.length) {
        throw new TypeError(`deepClone cannot round-trip non-index array key(s): ${extra.map(String).join(", ")}`);
      }
    }
    return item;
  });
  return JSON.parse(serialized);
}
function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}
var TicketSnapshot;
var init_snapshot = __esm({
  "packages/tickets/lib/snapshot.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_canonical();
    TicketSnapshot = class {
      #byId;
      constructor({ backend, formatVersion, tickets }) {
        this.backend = backend;
        this.formatVersion = formatVersion;
        this.tickets = deepFreeze(deepClone(tickets).sort((left, right) => compareTicketIds(left.id, right.id)));
        this.hash = storeHash(this.tickets);
        this.ticketHashes = deepFreeze(Object.fromEntries(this.tickets.map((ticket) => [ticket.id, ticketHash(ticket)])));
        this.#byId = new Map(this.tickets.map((ticket) => [ticket.id, ticket]));
        Object.freeze(this);
      }
      get(id) {
        return this.#byId.get(id);
      }
      mutableTickets() {
        return deepClone(this.tickets);
      }
    };
  }
});

// packages/tickets/lib/stores/directory.mjs
import { existsSync as existsSync2, lstatSync as lstatSync2, readFileSync as readFileSync3, readdirSync } from "node:fs";
import { dirname as dirname3, join as join4, resolve } from "node:path";
function assertRealDirectory(path) {
  let stat;
  try {
    stat = lstatSync2(path);
  } catch (error) {
    if (error.code === "ENOENT") throw operational("STORE_NOT_FOUND", `ticket store not found: ${path}`);
    throw operational("STORE_READ_FAILED", `cannot inspect ${path}: ${error.message}`);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw invalid("UNSAFE_STORE_PATH", `${path} must be a real directory`);
  const parent = dirname3(path);
  if (parent !== path) {
    const parentStat = lstatSync2(parent);
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) throw invalid("UNSAFE_STORE_PATH", `${parent} must be a real directory`);
  }
}
var DirectoryTicketStore;
var init_directory = __esm({
  "packages/tickets/lib/stores/directory.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_constants();
    init_errors();
    init_canonical();
    init_filename();
    init_schema();
    init_snapshot();
    DirectoryTicketStore = class {
      constructor(path = ACTIVE_DIRECTORY, { archive = false } = {}) {
        this.path = path;
        this.archive = archive;
      }
      exists() {
        return existsSync2(this.path);
      }
      load() {
        assertRealDirectory(this.path);
        const expectedManifest = this.archive ? ARCHIVE_MANIFEST : ACTIVE_MANIFEST;
        const entries = readdirSync(this.path, { withFileTypes: true });
        const names = new Set(entries.map((entry) => entry.name.toLowerCase()));
        if (names.size !== entries.length) throw invalid("CASE_COLLISION", `${this.path} contains case-insensitive name collisions`);
        const manifestEntry = entries.find((entry) => entry.name === ".store.json");
        if (!manifestEntry || !manifestEntry.isFile() || manifestEntry.isSymbolicLink()) throw invalid("INVALID_MANIFEST", `${this.path}/.store.json must be a regular file`);
        let manifest;
        try {
          manifest = JSON.parse(readFileSync3(join4(this.path, ".store.json"), "utf8"));
        } catch (error) {
          throw invalid("INVALID_MANIFEST", `invalid store manifest: ${error.message}`);
        }
        if (canonicalJson(manifest) !== canonicalJson(expectedManifest)) {
          const hint = Number.isInteger(manifest?.version) && manifest.version > 1 ? "upgrade @adlc/tickets to read this store" : "expected format version 1";
          throw invalid("UNSUPPORTED_STORE_FORMAT", `unsupported ticket store manifest (${hint})`, manifest);
        }
        const tickets = [];
        for (const entry of entries) {
          if (entry.name === ".store.json") continue;
          if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.endsWith(".json")) {
            throw invalid("UNRECOGNIZED_STORE_ENTRY", `unrecognized or unsafe ticket store entry: ${entry.name}`);
          }
          const fullPath = join4(this.path, entry.name);
          const stat = lstatSync2(fullPath);
          if (!stat.isFile() || stat.isSymbolicLink()) throw invalid("UNSAFE_SHARD", `${entry.name} must be a regular file`);
          let ticket;
          try {
            ticket = JSON.parse(readFileSync3(fullPath, "utf8"));
          } catch (error) {
            throw invalid("INVALID_JSON", `invalid JSON in ${entry.name}: ${error.message}`);
          }
          if (!ticket || typeof ticket !== "object" || Array.isArray(ticket) || typeof ticket.id !== "string") {
            throw invalid("INVALID_SHARD", `${entry.name} must contain one ticket object`);
          }
          const expected = ticketFilename(ticket.id);
          if (entry.name !== expected) throw invalid("FILENAME_MISMATCH", `${entry.name} does not match ticket id ${ticket.id}; expected ${expected}`);
          tickets.push(ticket);
        }
        validateTickets(tickets, { archive: this.archive, validateGraph: !this.archive });
        return new TicketSnapshot({ backend: "directory", formatVersion: 1, tickets });
      }
      loadOne(id) {
        if (typeof id !== "string" || id.length === 0) return null;
        assertRealDirectory(this.path);
        const expectedManifest = this.archive ? ARCHIVE_MANIFEST : ACTIVE_MANIFEST;
        const manifestPath = join4(this.path, ".store.json");
        let manifestStat;
        try {
          manifestStat = lstatSync2(manifestPath);
        } catch {
          throw invalid("INVALID_MANIFEST", `${this.path}/.store.json must be a regular file`);
        }
        if (!manifestStat.isFile() || manifestStat.isSymbolicLink()) {
          throw invalid("INVALID_MANIFEST", `${this.path}/.store.json must be a regular file`);
        }
        let manifest;
        try {
          manifest = JSON.parse(readFileSync3(manifestPath, "utf8"));
        } catch (error) {
          throw invalid("INVALID_MANIFEST", `invalid store manifest: ${error.message}`);
        }
        if (canonicalJson(manifest) !== canonicalJson(expectedManifest)) {
          const hint = Number.isInteger(manifest?.version) && manifest.version > 1 ? "upgrade @adlc/tickets to read this store" : "expected format version 1";
          throw invalid("UNSUPPORTED_STORE_FORMAT", `unsupported ticket store manifest (${hint})`, manifest);
        }
        const name = ticketFilename(id);
        const fullPath = join4(this.path, name);
        let stat;
        try {
          stat = lstatSync2(fullPath);
        } catch (error) {
          if (error.code === "ENOENT") return null;
          throw operational("STORE_READ_FAILED", `cannot inspect ${fullPath}: ${error.message}`);
        }
        if (!stat.isFile() || stat.isSymbolicLink()) throw invalid("UNSAFE_SHARD", `${name} must be a regular file`);
        let ticket;
        try {
          ticket = JSON.parse(readFileSync3(fullPath, "utf8"));
        } catch (error) {
          throw invalid("INVALID_JSON", `invalid JSON in ${name}: ${error.message}`);
        }
        if (!ticket || typeof ticket !== "object" || Array.isArray(ticket) || ticket.id !== id) {
          throw invalid("FILENAME_MISMATCH", `${name} does not match ticket id ${id}`);
        }
        validateTickets([ticket], { archive: this.archive, validateGraph: false });
        return new TicketSnapshot({ backend: "directory", formatVersion: 1, tickets: [ticket] }).get(id);
      }
      resolvedPath() {
        return resolve(this.path);
      }
    };
  }
});

// packages/tickets/lib/lock.mjs
import {
  closeSync as closeSync3,
  constants as fsConstants2,
  existsSync as existsSync3,
  lstatSync as lstatSync3,
  mkdirSync as mkdirSync2,
  openSync as openSync3,
  readFileSync as readFileSync4,
  renameSync,
  rmSync as rmSync2,
  writeFileSync as writeFileSync2
} from "node:fs";
import { randomUUID as randomUUID2 } from "node:crypto";
import { hostname as hostname2 } from "node:os";
import { dirname as dirname4, join as join5 } from "node:path";
function defaultPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}
function defaultProcStartTimeOf(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || process.platform !== "linux") return null;
  try {
    const stat = readFileSync4(`/proc/${pid}/stat`, "utf8");
    const closeParen = stat.lastIndexOf(")");
    if (closeParen < 0) return null;
    const fields = stat.slice(closeParen + 2).trim().split(/\s+/);
    return fields[19] ?? null;
  } catch {
    return null;
  }
}
function isStaleTicketLock(owner, { staleMs, now, isPidAlive: isPidAlive2, procStartTime, host }) {
  if (!owner || staleMs === void 0) return false;
  const startedAtMs = Date.parse(owner.startedAt);
  if (!Number.isFinite(startedAtMs) || now() - startedAtMs <= staleMs) return false;
  if (owner.hostname === host) {
    if (!isPidAlive2(owner.pid)) return true;
    if (owner.pidStartTime != null) {
      const liveStart = procStartTime(owner.pid);
      if (liveStart != null && String(liveStart) !== String(owner.pidStartTime)) return true;
    }
    return false;
  }
  return true;
}
function ownerMatchesLock(owner, lock) {
  const expectedToken = lock.token ?? lock.metadata?.token;
  if (owner.token !== void 0 || expectedToken !== void 0) {
    if (owner.token !== expectedToken) return false;
  }
  if (owner.pid !== lock.metadata?.pid || owner.startedAt !== lock.metadata?.startedAt) return false;
  if (lock.metadata?.hostname !== void 0 && owner.hostname !== lock.metadata.hostname) return false;
  return true;
}
function sameStaleOwner(movedOwner, judgedOwner) {
  return movedOwner !== null && movedOwner.token === judgedOwner.token && movedOwner.pid === judgedOwner.pid && movedOwner.pidStartTime === judgedOwner.pidStartTime && movedOwner.startedAt === judgedOwner.startedAt && movedOwner.hostname === judgedOwner.hostname;
}
function tryReclaimStaleLock(path, { staleMs, now, isPidAlive: isPidAlive2, procStartTime, host, removeLock, renameLock }) {
  let st;
  try {
    st = lstatSync3(path);
  } catch (err) {
    return err?.code === "ENOENT";
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return false;
  const judgedIno = st.ino;
  const ownerPath = join5(path, "owner.json");
  let judgedOwner = null;
  let ownerStat = null;
  try {
    ownerStat = lstatSync3(ownerPath);
  } catch (err) {
    if (err?.code !== "ENOENT") return false;
  }
  if (ownerStat === null) {
    if (now() - st.mtimeMs <= staleMs) return false;
  } else {
    judgedOwner = readLockMetadata(ownerPath);
    if (!judgedOwner) return false;
    try {
      if (lstatSync3(path).ino !== judgedIno) return false;
    } catch {
      return false;
    }
    if (!isStaleTicketLock(judgedOwner, { staleMs, now, isPidAlive: isPidAlive2, procStartTime, host })) return false;
  }
  const staleDir = `${path}.stale-${process.pid}-${randomUUID2()}`;
  try {
    renameLock(path, staleDir);
  } catch {
    return false;
  }
  let sameLock = false;
  try {
    const movedStat = lstatSync3(staleDir);
    if (judgedOwner === null) {
      let ownerMissing = false;
      try {
        lstatSync3(join5(staleDir, "owner.json"));
      } catch (err) {
        ownerMissing = err?.code === "ENOENT";
      }
      sameLock = movedStat.ino === judgedIno && ownerMissing;
    } else {
      const movedOwner = readLockMetadata(join5(staleDir, "owner.json"));
      sameLock = movedStat.ino === judgedIno && sameStaleOwner(movedOwner, judgedOwner);
    }
  } catch {
    sameLock = false;
  }
  if (!sameLock) {
    try {
      renameSync(staleDir, path);
    } catch {
    }
    return false;
  }
  try {
    removeLock(staleDir, { recursive: true, force: true });
  } catch {
  }
  return true;
}
function acquireTicketLock(root = ".", {
  retries = 50,
  delayMs = 20,
  command = process.argv.join(" "),
  transactionId = null,
  staleMs,
  now = Date.now,
  isPidAlive: isPidAlive2 = defaultPidAlive,
  procStartTime = defaultProcStartTimeOf,
  host = hostname2(),
  writeOwner = writeFileSync2,
  removeLock = rmSync2,
  makeLockDirectory = (dir) => mkdirSync2(dir, { mode: 448 }),
  renameLock = renameSync
} = {}) {
  const path = join5(root, LOCK_DIRECTORY);
  if (!isLockMetadata({ version: 1, pid: process.pid, hostname: "", startedAt: "", command, transactionId })) {
    throw invalid("INVALID_LOCK_OPTIONS", "acquireTicketLock requires a string command and a string-or-null transactionId; a lock written from other values could not be released by its own owner.");
  }
  if (staleMs !== void 0 && (typeof staleMs !== "number" || !Number.isFinite(staleMs) || staleMs < 0)) {
    throw invalid("INVALID_LOCK_OPTIONS", "acquireTicketLock requires staleMs to be undefined or a finite number >= 0.");
  }
  mkdirSync2(dirname4(path), { recursive: true });
  const tryAcquireOnce = () => {
    const pidStartTime = procStartTime(process.pid);
    const token = randomUUID2();
    const metadata = {
      version: 1,
      pid: process.pid,
      ...pidStartTime != null ? { pidStartTime } : {},
      hostname: host,
      startedAt: new Date(now()).toISOString(),
      command,
      transactionId,
      token
    };
    const serialized = `${JSON.stringify(metadata, null, 2)}
`;
    const stageDir = `${path}.stage-${process.pid}-${randomUUID2()}`;
    let stageCreated = false;
    try {
      makeLockDirectory(stageDir);
      stageCreated = true;
      writeOwner(join5(stageDir, "owner.json"), serialized, { flag: "wx", mode: 384 });
      let stageIno;
      try {
        stageIno = lstatSync3(stageDir).ino;
      } catch {
        stageIno = void 0;
      }
      let existing = null;
      try {
        existing = lstatSync3(path);
      } catch (statErr) {
        if (statErr?.code !== "ENOENT") throw statErr;
      }
      if (existing !== null) {
        const existsErr = new Error(`EEXIST: lock directory already exists at ${path}`);
        existsErr.code = "EEXIST";
        throw existsErr;
      }
      try {
        renameLock(stageDir, path);
      } catch (renameErr) {
        if (renameErr?.code === "ENOTEMPTY" || renameErr?.code === "EPERM" || renameErr?.code === "EEXIST" || renameErr?.code === "ENOTDIR" || process.platform === "win32" && renameErr?.code === "EACCES" && existsSync3(path)) {
          const existsErr = new Error(renameErr.message);
          existsErr.code = "EEXIST";
          throw existsErr;
        }
        throw renameErr;
      }
      stageCreated = false;
      const ino = stageIno !== void 0 ? stageIno : lstatSync3(path).ino;
      return { path, metadata, token, ino };
    } catch (error) {
      if (stageCreated) {
        try {
          removeLock(stageDir, { recursive: true, force: true });
        } catch (cleanupError) {
          if (error?.code !== "EEXIST") {
            throw operational(
              "LOCK_STRANDED",
              `could not acquire the ticket lock (${error.message}), and could not remove the partial lock at ${stageDir} (${cleanupError.message}). Remove that directory to unblock later ticket writers.`
            );
          }
        }
      }
      throw error;
    }
  };
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return tryAcquireOnce();
    } catch (error) {
      if (error?.code === "LOCK_STRANDED") throw error;
      if (error?.code !== "EEXIST") {
        throw operational("LOCK_FAILED", `cannot acquire ticket lock: ${error.message}`);
      }
      if (staleMs !== void 0) {
        const reclaimed = tryReclaimStaleLock(path, {
          staleMs,
          now,
          isPidAlive: isPidAlive2,
          procStartTime,
          host,
          removeLock,
          renameLock
        });
        if (reclaimed) {
          try {
            return tryAcquireOnce();
          } catch (retryErr) {
            if (retryErr?.code === "LOCK_STRANDED") throw retryErr;
            if (retryErr?.code !== "EEXIST") {
              throw operational("LOCK_FAILED", `cannot acquire ticket lock: ${retryErr.message}`);
            }
          }
        }
      }
      if (attempt < retries) sleep(delayMs);
    }
  }
  throw conflict("LOCK_TIMEOUT", `could not acquire ${LOCK_DIRECTORY}; another ticket writer is running`, readTicketLock(root));
}
function isLockMetadata(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (value.version !== 1) return false;
  if (!Number.isInteger(value.pid)) return false;
  if (typeof value.hostname !== "string" || typeof value.startedAt !== "string") return false;
  if (typeof value.command !== "string") return false;
  if (value.transactionId !== null && typeof value.transactionId !== "string") return false;
  if (value.token !== void 0 && (typeof value.token !== "string" || value.token.length === 0)) return false;
  if (value.pidStartTime !== void 0 && value.pidStartTime !== null && typeof value.pidStartTime !== "string") return false;
  return true;
}
function readLockMetadata(path) {
  try {
    const parentStat = lstatSync3(dirname4(path));
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) return null;
    const fileStat = lstatSync3(path);
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) return null;
  } catch {
    return null;
  }
  let fd;
  try {
    fd = openSync3(path, fsConstants2.O_RDONLY | (fsConstants2.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync4(fd, "utf8"));
  } catch {
    return null;
  } finally {
    closeSync3(fd);
  }
  return isLockMetadata(parsed) ? parsed : null;
}
function readTicketLock(root = ".") {
  return readLockMetadata(join5(root, LOCK_DIRECTORY, "owner.json"));
}
function releaseTicketLock(lock, { removeLock = rmSync2, renameLock = renameSync } = {}) {
  if (!lock?.path) return { released: false, reason: "no-lock" };
  let st;
  try {
    st = lstatSync3(lock.path);
  } catch (cause) {
    if (cause?.code === "ENOENT") return { released: false, reason: "no-lock" };
    return { released: false, reason: "unverifiable", code: "LOCK_STRANDED", path: lock.path, cause };
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    return { released: false, reason: "not-ours", path: lock.path };
  }
  if (lock.ino !== void 0 && st.ino !== lock.ino) {
    return { released: false, reason: "not-ours", path: lock.path };
  }
  const owner = readLockMetadata(join5(lock.path, "owner.json"));
  if (!owner) return { released: false, reason: "unverifiable", code: "LOCK_STRANDED", path: lock.path };
  if (!ownerMatchesLock(owner, lock)) {
    return { released: false, reason: "not-ours", path: lock.path };
  }
  if (removeLock !== rmSync2) {
    try {
      removeLock(lock.path, { recursive: true, force: true });
      return { released: true };
    } catch (cause) {
      return { released: false, reason: "remove-failed", code: "LOCK_STRANDED", path: lock.path, cause };
    }
  }
  const releaseDir = `${lock.path}.release-${process.pid}-${randomUUID2()}`;
  try {
    renameLock(lock.path, releaseDir);
  } catch (cause) {
    if (cause?.code === "ENOENT") return { released: false, reason: "no-lock" };
    return { released: false, reason: "remove-failed", code: "LOCK_STRANDED", path: lock.path, cause };
  }
  let stillOurs = false;
  try {
    const movedStat = lstatSync3(releaseDir);
    const movedOwner = readLockMetadata(join5(releaseDir, "owner.json"));
    stillOurs = !movedStat.isSymbolicLink() && movedStat.isDirectory() && (lock.ino === void 0 || movedStat.ino === lock.ino) && movedOwner !== null && ownerMatchesLock(movedOwner, lock);
  } catch {
    stillOurs = false;
  }
  if (!stillOurs) {
    try {
      renameSync(releaseDir, lock.path);
    } catch {
    }
    return { released: false, reason: "not-ours", path: lock.path };
  }
  try {
    rmSync2(releaseDir, { recursive: true, force: true });
    return { released: true };
  } catch (cause) {
    return { released: false, reason: "remove-failed", code: "LOCK_STRANDED", path: releaseDir, cause };
  }
}
var sleep;
var init_lock = __esm({
  "packages/tickets/lib/lock.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_constants();
    init_errors();
    sleep = (milliseconds) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
  }
});

// packages/tickets/lib/durability.mjs
import {
  closeSync as closeSync4,
  constants,
  copyFileSync,
  existsSync as existsSync4,
  fsyncSync as fsyncSync2,
  lstatSync as lstatSync4,
  mkdirSync as mkdirSync3,
  openSync as openSync4,
  renameSync as renameSync2,
  rmSync as rmSync3,
  unlinkSync as unlinkSync2,
  writeFileSync as writeFileSync3
} from "node:fs";
import { dirname as dirname5, resolve as resolve2 } from "node:path";
function fsyncFile(path) {
  const descriptor = openSync4(path, "r+");
  try {
    fsyncSync2(descriptor);
  } finally {
    closeSync4(descriptor);
  }
}
function fsyncDirectory(path) {
  if (process.platform === "win32") return false;
  const descriptor = openSync4(path, "r");
  try {
    fsyncSync2(descriptor);
  } finally {
    closeSync4(descriptor);
  }
  return true;
}
function durableMkdir(path) {
  const missing = [];
  let cursor = resolve2(path);
  while (!existsSync4(cursor)) {
    missing.push(cursor);
    const parent = dirname5(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  mkdirSync3(path, { recursive: true });
  if (missing.length === 0) {
    fsyncDirectory(resolve2(path));
    return;
  }
  for (const directory of missing.reverse()) {
    fsyncDirectory(directory);
    fsyncDirectory(dirname5(directory));
  }
}
function durableWrite(path, content) {
  let st = null;
  try {
    st = lstatSync4(path);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  if (st && st.isSymbolicLink()) {
    throw new Error("refusing to write through symlink: " + path);
  }
  const openFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0);
  let descriptor;
  try {
    descriptor = openSync4(path, openFlags, 438);
  } catch (err) {
    if (err?.code === "ELOOP") throw new Error("refusing to write through symlink: " + path);
    throw err;
  }
  try {
    writeFileSync3(descriptor, content);
    fsyncSync2(descriptor);
  } finally {
    closeSync4(descriptor);
  }
  fsyncDirectory(dirname5(resolve2(path)));
}
function durableCopy(source, target) {
  copyFileSync(source, target);
  fsyncFile(target);
  fsyncDirectory(dirname5(resolve2(target)));
}
function durableRename(source, target) {
  const sourceParent = dirname5(resolve2(source));
  const targetParent = dirname5(resolve2(target));
  renameSync2(source, target);
  fsyncDirectory(targetParent);
  if (sourceParent !== targetParent) fsyncDirectory(sourceParent);
}
function durableRemove(path, options) {
  const parent = dirname5(resolve2(path));
  rmSync3(path, options);
  fsyncDirectory(parent);
}
var init_durability = __esm({
  "packages/tickets/lib/durability.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
  }
});

// packages/tickets/lib/manifest-lock.mjs
import {
  closeSync as closeSync5,
  fsyncSync as fsyncSync3,
  mkdirSync as mkdirSync4,
  openSync as openSync5,
  readFileSync as readFileSync5,
  unlinkSync as unlinkSync3,
  writeFileSync as writeFileSync4
} from "node:fs";
import { randomUUID as randomUUID3 } from "node:crypto";
import { hostname as hostname3 } from "node:os";
import { dirname as dirname6 } from "node:path";
function withManifestLock(path, fn, { retries = 400, delayMs = 5 } = {}) {
  const lockPath2 = `${path}.lock`;
  mkdirSync4(dirname6(path), { recursive: true });
  const owner = { version: 1, token: randomUUID3(), pid: process.pid, hostname: hostname3(), startedAt: (/* @__PURE__ */ new Date()).toISOString() };
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let descriptor;
    try {
      descriptor = openSync5(lockPath2, "wx");
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (attempt < retries) sleep2(delayMs);
      continue;
    }
    try {
      writeFileSync4(descriptor, `${JSON.stringify(owner)}
`);
      fsyncSync3(descriptor);
    } finally {
      closeSync5(descriptor);
    }
    try {
      return fn();
    } finally {
      try {
        const current = JSON.parse(readFileSync5(lockPath2, "utf8"));
        if (current.token === owner.token) unlinkSync3(lockPath2);
      } catch {
      }
    }
  }
  throw conflict("MANIFEST_LOCK_TIMEOUT", `could not acquire manifest lock: ${lockPath2}`);
}
var sleep2;
var init_manifest_lock = __esm({
  "packages/tickets/lib/manifest-lock.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_errors();
    sleep2 = (milliseconds) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
  }
});

// packages/tickets/lib/manifest-crypto.mjs
import {
  lstatSync as lstatSync5,
  fstatSync as fstatSync2,
  openSync as openSync6,
  readSync as readSync2,
  closeSync as closeSync6,
  constants as fsConstants3
} from "node:fs";
import {
  createHash as createHash2,
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify
} from "node:crypto";
import { join as join6 } from "node:path";
function canonicalEntryBytes(entry) {
  if (entry.sigVersion === 2) {
    const { sig: _sig, segment: _segment, ...signed } = entry;
    return canonicalJson(signed);
  }
  const canonical = {
    seq: entry.seq,
    gate: entry.gate,
    ts: entry.ts
  };
  if (entry.ticket !== void 0) canonical.ticket = entry.ticket;
  if (entry.data !== void 0) canonical.data = entry.data;
  canonical.files = entry.files;
  canonical.prev = entry.prev;
  return JSON.stringify(canonical);
}
function isEd25519PrivateKey(key) {
  return typeof key === "string" && key.startsWith(ED25519_PRIV_PREFIX);
}
function parsePrivateKey(privateKey) {
  if (!isEd25519PrivateKey(privateKey)) {
    throw new TypeError(`Ed25519 private key must start with "${ED25519_PRIV_PREFIX}"`);
  }
  const b64 = privateKey.slice(ED25519_PRIV_PREFIX.length);
  if (b64.length === 0 || !BASE64_RE.test(b64)) {
    throw new Error("invalid Ed25519 private key encoding");
  }
  const der = Buffer.from(b64, "base64");
  const keyObj = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  if (keyObj.type !== "private" || keyObj.asymmetricKeyType !== "ed25519") {
    throw new Error("private key is not an Ed25519 key");
  }
  return keyObj;
}
function parsePublicKey(publicKey) {
  if (typeof publicKey !== "string" || !publicKey.includes("-----BEGIN PUBLIC KEY-----")) {
    throw new Error("public key must be a canonical SPKI PEM string");
  }
  const keyObj = createPublicKey({ key: publicKey, format: "pem", type: "spki" });
  if (keyObj.type !== "public" || keyObj.asymmetricKeyType !== "ed25519") {
    throw new Error("public key is not an Ed25519 SPKI key");
  }
  return keyObj;
}
function derivePublicKeyPem(privateKey) {
  const privObj = parsePrivateKey(privateKey);
  const pubObj = createPublicKey(privObj);
  return pubObj.export({ type: "spki", format: "pem" });
}
function signEntryEd25519(privateKey, entry) {
  const privObj = parsePrivateKey(privateKey);
  const payload = Buffer.from(canonicalEntryBytes(entry), "utf8");
  return cryptoSign(null, payload, privObj).toString("hex");
}
function verifyEntryEd25519(publicKeyOrPrivateKey, entry) {
  if (typeof entry?.sig !== "string" || !ED25519_SIG_HEX_RE.test(entry.sig)) return false;
  if (typeof publicKeyOrPrivateKey !== "string" || publicKeyOrPrivateKey.length === 0) return false;
  try {
    const pubObj = isEd25519PrivateKey(publicKeyOrPrivateKey) ? createPublicKey(parsePrivateKey(publicKeyOrPrivateKey)) : parsePublicKey(publicKeyOrPrivateKey);
    const payload = Buffer.from(canonicalEntryBytes(entry), "utf8");
    const sigBuf = Buffer.from(entry.sig, "hex");
    return cryptoVerify(null, payload, pubObj, sigBuf);
  } catch {
    return false;
  }
}
function readAdminPublicKey(dir = ".adlc") {
  const filePath = join6(dir, ADMIN_PUB_FILENAME);
  let st;
  try {
    st = lstatSync5(filePath);
  } catch (err) {
    if (err?.code === "ENOENT") return { status: "absent", publicKey: null };
    return { status: "error", reason: `cannot stat ${ADMIN_PUB_FILENAME}: ${err.message}` };
  }
  if (st.isSymbolicLink()) {
    return { status: "error", reason: `${ADMIN_PUB_FILENAME} is a symlink` };
  }
  if (!st.isFile()) {
    return { status: "error", reason: `${ADMIN_PUB_FILENAME} is not a regular file` };
  }
  if (st.size > MAX_ADMIN_PUB_BYTES) {
    return { status: "error", reason: `${ADMIN_PUB_FILENAME} exceeds ${MAX_ADMIN_PUB_BYTES} bytes` };
  }
  let fd;
  try {
    fd = openSync6(filePath, fsConstants3.O_RDONLY | fsConstants3.O_NOFOLLOW);
  } catch (err) {
    if (err?.code === "ENOENT") return { status: "absent", publicKey: null };
    if (err?.code === "ELOOP") return { status: "error", reason: `${ADMIN_PUB_FILENAME} is a symlink` };
    return { status: "error", reason: `cannot open ${ADMIN_PUB_FILENAME}: ${err.message}` };
  }
  try {
    const fst = fstatSync2(fd);
    if (!fst.isFile()) {
      return { status: "error", reason: `${ADMIN_PUB_FILENAME} is not a regular file` };
    }
    if (fst.size > MAX_ADMIN_PUB_BYTES) {
      return { status: "error", reason: `${ADMIN_PUB_FILENAME} exceeds ${MAX_ADMIN_PUB_BYTES} bytes` };
    }
    const buf = Buffer.alloc(MAX_ADMIN_PUB_BYTES + 1);
    let total = 0;
    while (total <= MAX_ADMIN_PUB_BYTES) {
      const n = readSync2(fd, buf, total, buf.length - total, total);
      if (n === 0) break;
      total += n;
    }
    if (total > MAX_ADMIN_PUB_BYTES) {
      return { status: "error", reason: `${ADMIN_PUB_FILENAME} exceeds ${MAX_ADMIN_PUB_BYTES} bytes` };
    }
    const raw = buf.subarray(0, total).toString("utf8");
    let pubObj;
    try {
      pubObj = parsePublicKey(raw);
    } catch {
      return { status: "error", reason: `${ADMIN_PUB_FILENAME} is not a valid Ed25519 SPKI public key` };
    }
    return { status: "ok", publicKey: pubObj.export({ type: "spki", format: "pem" }) };
  } catch (err) {
    return { status: "error", reason: `cannot read ${ADMIN_PUB_FILENAME}: ${err.message}` };
  } finally {
    closeSync6(fd);
  }
}
function entrySigValid(key, entry, { publicKey = null } = {}) {
  if (typeof entry?.sig !== "string" || entry.sig.length === 0) return false;
  if (entry.sigAlg === SIG_ALG_ED25519) {
    if (entry.sigVersion !== 2) return false;
    let verifierKey = publicKey;
    if (verifierKey === null && isEd25519PrivateKey(key)) {
      try {
        verifierKey = derivePublicKeyPem(key);
      } catch {
        return false;
      }
    }
    if (typeof verifierKey !== "string" || verifierKey.length === 0) return false;
    return verifyEntryEd25519(verifierKey, entry);
  }
  if (entry.sigAlg !== void 0) return false;
  if (key === null || typeof key !== "string" || key.length === 0 || isEd25519PrivateKey(key)) {
    return false;
  }
  const expected = createHmac("sha256", key).update(canonicalEntryBytes(entry)).digest("hex");
  const a = Buffer.from(entry.sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
var ADMIN_PUB_FILENAME, PRIVATE_KEY_ENV, ED25519_PRIV_PREFIX, SIG_ALG_ED25519, MAX_ADMIN_PUB_BYTES, BASE64_RE, ED25519_SIG_HEX_RE;
var init_manifest_crypto = __esm({
  "packages/tickets/lib/manifest-crypto.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_canonical();
    ADMIN_PUB_FILENAME = "admin.pub";
    PRIVATE_KEY_ENV = "ADLC_MANIFEST_PRIVATE_KEY";
    ED25519_PRIV_PREFIX = "ed25519-priv:";
    SIG_ALG_ED25519 = "ed25519";
    MAX_ADMIN_PUB_BYTES = 4096;
    BASE64_RE = /^[A-Za-z0-9+/]+=*$/;
    ED25519_SIG_HEX_RE = /^[0-9a-f]{128}$/;
  }
});

// packages/tickets/lib/manifest-layout.mjs
import {
  existsSync as existsSync5,
  fstatSync as fstatSync3,
  lstatSync as lstatSync6,
  readdirSync as readdirSync2,
  readFileSync as readFileSync6,
  openSync as openSync7,
  readSync as readSync3,
  closeSync as closeSync7,
  constants as fsConstants4
} from "node:fs";
import { randomBytes } from "node:crypto";
import { join as join7 } from "node:path";
function segmentDirPath(dir = ".adlc") {
  return join7(dir, SEGMENT_DIRNAME);
}
function segmentPath(dir = ".adlc", name) {
  return join7(segmentDirPath(dir), name);
}
function markerPath(dir = ".adlc") {
  return join7(segmentDirPath(dir), MARKER_NAME);
}
function lineagePath(dir = ".adlc") {
  return join7(segmentDirPath(dir), LINEAGE_NAME);
}
function looksLikeGenuineLedgerLock(path, size) {
  if (size === 0) return true;
  if (size >= MAX_LOCK_OWNER_BYTES) return false;
  let parsed = null;
  try {
    parsed = JSON.parse(readFileSync6(path, "utf8").trim());
  } catch {
  }
  return Boolean(parsed) && typeof parsed === "object" && !Array.isArray(parsed) && typeof parsed.token === "string" && typeof parsed.pid === "number" && typeof parsed.hostname === "string" && typeof parsed.startedAt === "string";
}
function isSymlinkOrOtherNonRegular(path) {
  let st;
  try {
    st = lstatSync6(path);
  } catch {
    return false;
  }
  return !st.isFile();
}
function readBoundedJsonNoFollow(path) {
  let st;
  try {
    st = lstatSync6(path);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  let fd;
  try {
    fd = openSync7(path, fsConstants4.O_RDONLY | fsConstants4.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(MAX_LOCAL_JSON_BYTES);
    const bytesRead = readSync3(fd, buf, 0, MAX_LOCAL_JSON_BYTES, 0);
    if (bytesRead >= MAX_LOCAL_JSON_BYTES) return null;
    return JSON.parse(buf.subarray(0, bytesRead).toString("utf8"));
  } catch {
    return null;
  } finally {
    closeSync7(fd);
  }
}
function hasActivationMarker(dir = ".adlc") {
  const parsed = readBoundedJsonNoFollow(markerPath(dir));
  return Boolean(parsed) && typeof parsed === "object" && parsed.format === MARKER_FORMAT && parsed.version === MARKER_VERSION;
}
function rootEndsInCutover(dir = ".adlc") {
  const rootPath = join7(dir, "manifest.jsonl");
  if (!existsSync5(rootPath)) return false;
  let content;
  try {
    content = readFileSync6(rootPath, "utf8");
  } catch {
    return false;
  }
  const lines = content.split("\n").filter((line) => line.trim() !== "");
  if (lines.length === 0) return false;
  try {
    const last = JSON.parse(lines.at(-1));
    return Boolean(last) && typeof last === "object" && last.gate === "manifest-cutover";
  } catch {
    return false;
  }
}
function isSegmentedRepo(dir = ".adlc") {
  return hasActivationMarker(dir) || rootEndsInCutover(dir);
}
function discoverSegments(dir = ".adlc") {
  const segDir = segmentDirPath(dir);
  let dirStat;
  try {
    dirStat = lstatSync6(segDir);
  } catch {
    return { valid: [], invalid: [] };
  }
  if (dirStat.isSymbolicLink()) {
    return { valid: [], invalid: [{ name: ".", reason: "manifest.d/ is a symlink" }] };
  }
  if (!dirStat.isDirectory()) {
    return { valid: [], invalid: [{ name: ".", reason: "manifest.d/ is not a directory" }] };
  }
  const valid = [];
  const invalid3 = [];
  const seenLower = /* @__PURE__ */ new Map();
  let names;
  try {
    names = readdirSync2(segDir).sort();
  } catch (err) {
    return { valid: [], invalid: [{ name: ".", reason: `cannot read manifest.d/: ${err.message}` }] };
  }
  for (const name of names) {
    if (RESERVED_NAMES.has(name)) continue;
    const full = join7(segDir, name);
    let st;
    try {
      st = lstatSync6(full);
    } catch (err) {
      invalid3.push({ name, reason: `cannot stat: ${err.message}` });
      continue;
    }
    if (st.isSymbolicLink()) {
      invalid3.push({ name, reason: "symlink" });
      continue;
    }
    if (st.isDirectory()) {
      invalid3.push({ name, reason: "nested directory" });
      continue;
    }
    if (!st.isFile()) {
      invalid3.push({ name, reason: "not a regular file" });
      continue;
    }
    if (name.endsWith(LOCK_SUFFIX)) {
      if (looksLikeGenuineLedgerLock(full, st.size)) continue;
      invalid3.push({ name, reason: "lock-suffixed object is not a genuine advisory lock" });
      continue;
    }
    if (!SEGMENT_NAME_RE.test(name)) {
      invalid3.push({ name, reason: "bad filename grammar" });
      continue;
    }
    const lower = name.toLowerCase();
    if (seenLower.has(lower)) {
      invalid3.push({ name, reason: `case-colliding with ${seenLower.get(lower)}` });
      continue;
    }
    seenLower.set(lower, name);
    valid.push(name);
  }
  return { valid, invalid: invalid3 };
}
function encodeUlidPart(value, width) {
  let remaining = BigInt(value);
  let output = "";
  for (let i = 0; i < width; i += 1) {
    output = ULID_ALPHABET[Number(remaining & 31n)] + output;
    remaining >>= 5n;
  }
  return output;
}
function generateSegmentUlid(now = Date.now(), entropy = randomBytes(10)) {
  if (!Number.isSafeInteger(now) || now < 0 || now > 281474976710655) throw new RangeError("ULID timestamp out of range");
  if (!Buffer.isBuffer(entropy) || entropy.length !== 10) throw new TypeError("ULID entropy must be 10 bytes");
  const random = BigInt(`0x${entropy.toString("hex")}`);
  return `${encodeUlidPart(BigInt(now), 10)}${encodeUlidPart(random, 16)}`;
}
function ulidOf(segmentName) {
  return segmentName.slice(segmentName.length - ".jsonl".length - 26, segmentName.length - ".jsonl".length);
}
function deriveSlug(branchName) {
  const lowered = String(branchName ?? "").toLowerCase();
  const substituted = lowered.replace(/[^a-z0-9-]+/g, "-");
  const collapsed = substituted.replace(/-+/g, "-").replace(/^-+|-+$/g, "");
  const truncated = collapsed.slice(0, 40).replace(/-+$/g, "");
  return truncated || "segment";
}
function readRawLines(filePath) {
  if (!existsSync5(filePath)) return [];
  const content = readFileSync6(filePath, "utf8");
  return content.split("\n").map((line, i) => ({ line, lineNo: i + 1 })).filter(({ line }) => line.trim() !== "");
}
function validateForestMarker(dir = ".adlc") {
  const path = markerPath(dir);
  let st;
  try {
    st = lstatSync6(path);
  } catch (err) {
    if (err?.code === "ENOENT") return { ok: true, present: false, auth: null };
    return { ok: false, reason: `cannot stat .store.json: ${err.message}` };
  }
  if (st.isSymbolicLink()) return { ok: false, reason: "symlink" };
  if (!st.isFile()) return { ok: false, reason: "not a regular file" };
  const parsed = readBoundedJsonNoFollow(path);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "invalid or oversized .store.json marker" };
  }
  if (parsed.format !== MARKER_FORMAT || parsed.version !== MARKER_VERSION) {
    return { ok: false, reason: "invalid .store.json format or version" };
  }
  if (parsed.auth !== void 0 && parsed.auth !== "keyed" && parsed.auth !== "keyless") {
    return { ok: false, reason: "invalid .store.json auth mode" };
  }
  return { ok: true, present: true, auth: parsed.auth ?? null };
}
function hasManifestCutoverTail(rootRaw) {
  if (!Array.isArray(rootRaw) || rootRaw.length === 0) return false;
  try {
    const last = JSON.parse(rootRaw.at(-1).line);
    return Boolean(last) && typeof last === "object" && last.gate === "manifest-cutover";
  } catch {
    return false;
  }
}
function rawPrefixBytesForLineCount(filePath, lineCount) {
  if (!Number.isInteger(lineCount) || lineCount < 0) return null;
  if (lineCount === 0) return Buffer.alloc(0);
  let st;
  try {
    st = lstatSync6(filePath);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile()) return null;
  let fd;
  try {
    fd = openSync7(filePath, fsConstants4.O_RDONLY | (fsConstants4.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  let buf;
  try {
    if (!fstatSync3(fd).isFile()) return null;
    buf = readFileSync6(fd);
  } catch {
    return null;
  } finally {
    closeSync7(fd);
  }
  let totalNonEmpty = 0;
  let nextNonEmptyStart = -1;
  let start = 0;
  while (start < buf.length) {
    const nl = buf.indexOf(10, start);
    const lineEnd = nl === -1 ? buf.length : nl;
    const nextStart = nl === -1 ? buf.length : nl + 1;
    if (buf.subarray(start, lineEnd).toString("utf8").trim() !== "") {
      totalNonEmpty += 1;
      if (totalNonEmpty === lineCount + 1) nextNonEmptyStart = start;
    }
    start = nextStart;
  }
  if (lineCount > totalNonEmpty) return null;
  if (lineCount === totalNonEmpty) return buf;
  return nextNonEmptyStart >= 0 ? buf.subarray(0, nextNonEmptyStart) : null;
}
var SEGMENT_DIRNAME, SEGMENT_NAME_RE, RESERVED_NAMES, MARKER_NAME, LINEAGE_NAME, MARKER_FORMAT, MARKER_VERSION, LOCK_SUFFIX, MAX_LOCAL_JSON_BYTES, MAX_LOCK_OWNER_BYTES, MAX_FIRST_LINE_BYTES, ULID_ALPHABET, OVERSIZED_FIRST_ENTRY, MALFORMED_FIRST_ENTRY;
var init_manifest_layout = __esm({
  "packages/tickets/lib/manifest-layout.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    SEGMENT_DIRNAME = "manifest.d";
    SEGMENT_NAME_RE = /^[a-z0-9-]{1,40}-[0-9A-HJKMNP-TV-Z]{26}\.jsonl$/;
    RESERVED_NAMES = /* @__PURE__ */ new Set([".store.json", ".lineage"]);
    MARKER_NAME = ".store.json";
    LINEAGE_NAME = ".lineage";
    MARKER_FORMAT = "adlc-manifest-segments";
    MARKER_VERSION = 1;
    LOCK_SUFFIX = ".lock";
    MAX_LOCAL_JSON_BYTES = 4096;
    MAX_LOCK_OWNER_BYTES = 512;
    MAX_FIRST_LINE_BYTES = 65536;
    ULID_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    OVERSIZED_FIRST_ENTRY = /* @__PURE__ */ Symbol("oversized-first-entry");
    MALFORMED_FIRST_ENTRY = /* @__PURE__ */ Symbol("malformed-first-entry");
  }
});

// packages/tickets/lib/manifest-chain.mjs
function resolveAnchor(anchor, chainsBySeq, rootExists) {
  if (anchor === null) {
    if (rootExists) return { ok: false, reason: "anchor: null is not permitted once a root exists" };
    return { ok: true };
  }
  if (!anchor || typeof anchor !== "object" || Array.isArray(anchor)) {
    return { ok: false, reason: "anchor must be an object or null" };
  }
  const { segment, seq, lineHash } = anchor;
  if (typeof segment !== "string" || segment === "") {
    return { ok: false, reason: "anchor.segment must be a non-empty string" };
  }
  if (!Number.isInteger(seq) || seq < 1) {
    return { ok: false, reason: "anchor.seq must be a positive integer" };
  }
  if (typeof lineHash !== "string" || lineHash === "") {
    return { ok: false, reason: "anchor.lineHash must be a non-empty string" };
  }
  const target = chainsBySeq.get(segment);
  if (!target) return { ok: false, reason: `dangling anchor: no such segment '${segment}' in the forest` };
  const rawLine = target.get(seq);
  if (rawLine === void 0) return { ok: false, reason: `dangling anchor: segment '${segment}' has no entry with seq ${seq}` };
  if (sha256(rawLine) !== lineHash) return { ok: false, reason: `anchor lineHash mismatch for '${segment}' seq ${seq}` };
  return { ok: true };
}
function detectAnchorCycle(anchorBySegment) {
  const state = /* @__PURE__ */ new Map();
  for (const start of anchorBySegment.keys()) {
    if (state.get(start) === "done") continue;
    const path = [];
    let current = start;
    while (current !== void 0) {
      if (state.get(current) === "visiting") return { ok: false, segment: current };
      if (state.get(current) === "done") break;
      if (!anchorBySegment.has(current)) break;
      state.set(current, "visiting");
      path.push(current);
      const anchor = anchorBySegment.get(current);
      current = anchor === null ? void 0 : anchor.segment;
    }
    for (const seg of path) state.set(seg, "done");
  }
  return { ok: true };
}
function orderSegmentNames(segmentNames, anchorBySegment) {
  const depthCache = /* @__PURE__ */ new Map();
  function depthOf(name, seen = /* @__PURE__ */ new Set()) {
    if (depthCache.has(name)) return depthCache.get(name);
    if (seen.has(name)) return 0;
    seen.add(name);
    const anchor = anchorBySegment.get(name);
    const target = anchor?.segment;
    const depth = target && target !== "root" && anchorBySegment.has(target) ? depthOf(target, seen) + 1 : 0;
    depthCache.set(name, depth);
    return depth;
  }
  return [...segmentNames].sort((a, b) => {
    const depthDiff = depthOf(a) - depthOf(b);
    if (depthDiff !== 0) return depthDiff;
    const aa = anchorBySegment.get(a);
    const bb = anchorBySegment.get(b);
    const aSeg = aa?.segment ?? "";
    const bSeg = bb?.segment ?? "";
    if (aSeg !== bSeg) return aSeg < bSeg ? -1 : 1;
    const aSeq = aa?.seq ?? 0;
    const bSeq = bb?.seq ?? 0;
    if (aSeq !== bSeq) return aSeq - bSeq;
    const aUlid = ulidOf(a);
    const bUlid = ulidOf(b);
    if (aUlid !== bUlid) return aUlid < bUlid ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}
function checkForestSignedEra({
  declaredAuth = null,
  rootEmpty = false,
  rootCutover = false,
  segmentNames,
  anchorBySegment,
  rootSawSigned,
  rootFirstUnsigned = null,
  segmentResults
}) {
  if (declaredAuth === "keyed" && !rootSawSigned && rootFirstUnsigned) {
    return { ok: false, segment: "root", firstUnsigned: rootFirstUnsigned };
  }
  const ordered = orderSegmentNames(segmentNames, anchorBySegment);
  const anySegmentSigned = ordered.some((name) => Boolean(segmentResults.get(name)?.sawSignedEntry));
  const keyedForest = declaredAuth === "keyed" || declaredAuth === null && Boolean(rootCutover) && Boolean(rootSawSigned) || declaredAuth !== "keyless" && Boolean(rootEmpty) && anySegmentSigned;
  const signedSegments = /* @__PURE__ */ new Set();
  for (const name of ordered) {
    const res = segmentResults.get(name);
    const anchor = anchorBySegment.get(name);
    const parentSeg = anchor && anchor.segment !== "root" ? anchor.segment : null;
    const parentInSignedEra = keyedForest || parentSeg !== null && signedSegments.has(parentSeg);
    if (parentInSignedEra && res?.firstUnsigned) {
      return { ok: false, segment: name, firstUnsigned: res.firstUnsigned };
    }
    if (parentInSignedEra || res?.sawSignedEntry) {
      signedSegments.add(name);
    }
  }
  return { ok: true };
}
function checkForestEd25519Era({
  segmentNames,
  anchorBySegment,
  rootSawEd25519,
  rootNonEd25519Count = 0,
  segmentResults,
  forestSawEd25519 = false,
  attestedSegments = null
}) {
  const ordered = orderSegmentNames(segmentNames, anchorBySegment);
  const ed25519InheritedSegments = /* @__PURE__ */ new Set();
  for (const name of ordered) {
    const res = segmentResults.get(name);
    const anchor = anchorBySegment.get(name);
    const parentSeg = anchor && anchor.segment !== "root" ? anchor.segment : null;
    const parentRes = parentSeg !== null ? segmentResults.get(parentSeg) : null;
    const parentInEd25519Era = anchor?.segment === "root" && Boolean(rootSawEd25519) && anchor.seq > rootNonEd25519Count || parentSeg !== null && (ed25519InheritedSegments.has(parentSeg) || Boolean(parentRes?.sawEd25519Entry) && anchor.seq > (parentRes?.nonEd25519Count ?? 0));
    if (parentInEd25519Era && res?.firstNonEd25519) {
      return { ok: false, segment: name, firstNonEd25519: res.firstNonEd25519 };
    }
    if (forestSawEd25519 && res?.firstNonEd25519 && !(attestedSegments && attestedSegments.has(name))) {
      return { ok: false, segment: name, firstNonEd25519: res.firstNonEd25519, unattested: true };
    }
    if (parentInEd25519Era) {
      ed25519InheritedSegments.add(name);
    }
  }
  return { ok: true };
}
function isUnsignedKeyedRoot(declaredAuth, _key, _requireSignatures, rootResult) {
  return declaredAuth === "keyed" && Boolean(rootResult?.valid) && rootResult.count > 0 && !rootResult.sawSignedEntry && !rootResult.sawSigField && rootResult.firstUnsigned !== null;
}
function verifyChain(nonEmpty, {
  key = null,
  publicKey = null,
  requireSignatures = false,
  anchorOnFirst = false,
  allowPreEd25519Only = false
} = {}) {
  if (nonEmpty.length === 0) {
    if (anchorOnFirst) {
      return {
        valid: false,
        message: "empty segment file has no first entry to carry the required anchor",
        count: 0,
        signed: false,
        break: { seq: null, lineNo: null, reason: "empty segment file" },
        lastRawLine: null,
        firstAnchor: void 0,
        sawSignedEntry: false,
        firstUnsigned: null,
        sawEd25519Entry: false,
        firstNonEd25519: null,
        sawSigField: false,
        nonEd25519Count: 0
      };
    }
    return {
      valid: true,
      message: "empty manifest",
      count: 0,
      signed: false,
      break: null,
      lastRawLine: null,
      firstAnchor: void 0,
      sawSignedEntry: false,
      firstUnsigned: null,
      sawEd25519Entry: false,
      firstNonEd25519: null,
      sawSigField: false,
      nonEd25519Count: 0
    };
  }
  const hasHmacKey = key !== null && !isEd25519PrivateKey(key);
  const hasEd25519Verifier = publicKey !== null || isEd25519PrivateKey(key);
  const hasAnyVerifier = hasHmacKey || hasEd25519Verifier;
  let prevRawLine = null;
  let prevSeq = null;
  let firstAnchor;
  let seenSignedEntry = false;
  let seenSigField = false;
  let seenEd25519Entry = false;
  let firstUnsigned = null;
  let firstNonEd25519 = null;
  let nonEd25519Count = 0;
  for (const { line, lineNo } of nonEmpty) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      return fail3(lineNo - 1, { seq: null, lineNo, reason: "malformed JSON" }, `chain broken at line ${lineNo}: malformed JSON`);
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return fail3(lineNo - 1, { seq: null, lineNo, reason: "entry must be an object" }, `chain broken at line ${lineNo}: entry must be an object`);
    }
    if (!Number.isInteger(entry.seq) || entry.seq < 1) {
      return fail3(lineNo - 1, { seq: entry.seq ?? null, lineNo, reason: "invalid seq" }, `chain broken at line ${lineNo}: seq must be a positive integer`);
    }
    const isFirst = prevRawLine === null;
    if (isFirst) {
      if (entry.prev !== null) {
        return fail3(0, { seq: entry.seq, lineNo, reason: "first entry prev must be null" }, `chain broken at seq ${entry.seq} (line ${lineNo}): first entry prev must be null`);
      }
    } else {
      const expected = sha256(prevRawLine);
      if (entry.prev !== expected) {
        return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "prev hash mismatch" }, `chain broken at seq ${entry.seq} (line ${lineNo}): prev hash mismatch`);
      }
    }
    if (isFirst) {
      if (entry.seq !== 1) {
        return fail3(0, { seq: entry.seq, lineNo, reason: "first entry seq must be 1" }, `chain broken at seq ${entry.seq} (line ${lineNo}): first entry seq must be 1`);
      }
    } else if (entry.seq !== prevSeq + 1) {
      return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "seq not contiguous" }, `chain broken at seq ${entry.seq} (line ${lineNo}): seq must be contiguous (+1 from previous)`);
    }
    const hasAnchor = Object.hasOwn(entry, "anchor");
    if (isFirst) {
      firstAnchor = hasAnchor ? entry.anchor : void 0;
      if (anchorOnFirst && !hasAnchor) {
        return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "segment first entry missing required anchor field" }, `chain broken at seq ${entry.seq} (line ${lineNo}): segment first entry missing required anchor field`);
      }
      if (!anchorOnFirst && hasAnchor) {
        return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "root entry must not carry an anchor field" }, `chain broken at seq ${entry.seq} (line ${lineNo}): root entry must not carry an anchor field`);
      }
    } else if (hasAnchor) {
      return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "only a segment's first entry may carry an anchor field" }, `chain broken at seq ${entry.seq} (line ${lineNo}): only a segment's first entry may carry an anchor field`);
    }
    const hasSig = entry.sig !== void 0 && entry.sig !== null;
    const hasNonEmptyStringSig = typeof entry.sig === "string" && entry.sig.length > 0;
    if (hasAnyVerifier) {
      if (entry.sigAlg === SIG_ALG_ED25519) {
        if (!hasSig) {
          return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "unsigned entry" }, `chain broken at seq ${entry.seq} (line ${lineNo}): unsigned entry`);
        }
        if (!entrySigValid(key, entry, { publicKey })) {
          return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "signature invalid" }, `chain broken at seq ${entry.seq} (line ${lineNo}): signature invalid`);
        }
        seenSignedEntry = true;
        seenSigField = true;
        seenEd25519Entry = true;
      } else if (entry.sigAlg !== void 0) {
        return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "signature invalid" }, `chain broken at seq ${entry.seq} (line ${lineNo}): unsupported signature algorithm`);
      } else {
        if (seenEd25519Entry) {
          return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "downgrade after ed25519 entry" }, `chain broken at seq ${entry.seq} (line ${lineNo}): non-ed25519 entry after ed25519 era`);
        }
        if (firstNonEd25519 === null) firstNonEd25519 = { seq: entry.seq, lineNo };
        nonEd25519Count += 1;
        if (!hasSig) {
          if (firstUnsigned === null) firstUnsigned = { seq: entry.seq, lineNo };
          if (hasHmacKey) {
            const toleratedLegacyPrefix = !requireSignatures && !seenSignedEntry;
            if (!toleratedLegacyPrefix) {
              return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "unsigned entry" }, `chain broken at seq ${entry.seq} (line ${lineNo}): unsigned entry`);
            }
          } else if (seenSigField) {
            return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "unsigned entry" }, `chain broken at seq ${entry.seq} (line ${lineNo}): unsigned entry`);
          }
        } else {
          if (!hasNonEmptyStringSig) {
            return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "signature invalid" }, `chain broken at seq ${entry.seq} (line ${lineNo}): signature invalid`);
          }
          seenSigField = true;
          if (hasHmacKey) {
            if (!entrySigValid(key, entry, { publicKey })) {
              return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "signature invalid" }, `chain broken at seq ${entry.seq} (line ${lineNo}): signature invalid`);
            }
            seenSignedEntry = true;
          }
        }
      }
    } else {
      if (entry.sigAlg !== SIG_ALG_ED25519) {
        if (firstNonEd25519 === null) firstNonEd25519 = { seq: entry.seq, lineNo };
        nonEd25519Count += 1;
      }
      if (!hasNonEmptyStringSig) {
        if (firstUnsigned === null) firstUnsigned = { seq: entry.seq, lineNo };
      } else {
        seenSigField = true;
      }
    }
    prevRawLine = line;
    prevSeq = entry.seq;
  }
  if (requireSignatures && !hasHmacKey && hasEd25519Verifier && !allowPreEd25519Only && !seenEd25519Entry) {
    const target = firstNonEd25519 ?? { seq: null, lineNo: null };
    return fail3(
      nonEmpty.length,
      { seq: target.seq, lineNo: target.lineNo, reason: "no valid ed25519 signatures" },
      "chain broken: no valid ed25519 signatures found"
    );
  }
  const signed = requireSignatures && (hasHmacKey || hasEd25519Verifier && seenEd25519Entry);
  return {
    valid: true,
    message: signed ? `manifest ok, signed (${nonEmpty.length} entries)` : `manifest ok (${nonEmpty.length} entries)`,
    count: nonEmpty.length,
    signed,
    break: null,
    lastRawLine: prevRawLine,
    firstAnchor,
    sawSignedEntry: seenSignedEntry,
    firstUnsigned,
    sawEd25519Entry: seenEd25519Entry,
    firstNonEd25519,
    sawSigField: seenSigField,
    nonEd25519Count
  };
  function fail3(count, breakInfo, message) {
    return {
      valid: false,
      message,
      count,
      signed: false,
      break: breakInfo,
      lastRawLine: null,
      firstAnchor: void 0,
      sawSignedEntry: false,
      firstUnsigned: null,
      sawEd25519Entry: false,
      firstNonEd25519: null,
      sawSigField: false,
      nonEd25519Count: 0
    };
  }
}
var init_manifest_chain = __esm({
  "packages/tickets/lib/manifest-chain.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_canonical();
    init_manifest_crypto();
    init_manifest_layout();
  }
});

// packages/tickets/lib/manifest-compaction-match.mjs
function isVerifiedEd25519Entry(entry, key, publicKey) {
  return Boolean(entry) && entry.sigVersion === 2 && entry.sigAlg === SIG_ALG_ED25519 && entrySigValid(key, entry, { publicKey });
}
function parseRawManifestEntries(raw) {
  const out = [];
  for (const { line, lineNo } of raw) {
    try {
      const entry = JSON.parse(line);
      if (isPlainObject3(entry)) out.push({ entry, lineNo });
    } catch {
    }
  }
  return out;
}
function canonicalPreservedRevocationRecord(rev) {
  return {
    gate: "cross-model-review",
    ticket: typeof rev.ticket === "string" && rev.ticket.length > 0 ? rev.ticket : null,
    verdict: "needs-attention",
    provider: String(rev.provider ?? ""),
    authorProvider: typeof rev.authorProvider === "string" && rev.authorProvider.length > 0 ? rev.authorProvider : null,
    revision: String(rev.revision ?? ""),
    sourceSegment: String(rev.sourceSegment ?? "")
  };
}
function compactedMatchesPinned(comp, pinned) {
  if (!comp || !pinned) return false;
  return comp.sha256 === pinned.sha256 && comp.lines === pinned.lines || comp.preEd25519Sha256 === pinned.sha256 && comp.preEd25519Lines === pinned.lines;
}
function compactedMatchesRetained(prover, rec, {
  holderIsEd25519 = false,
  holderIsHmac = false,
  holderHasSig = false,
  hasHmacKey = false,
  requireEd25519OrAttested = false,
  attestedSegments = null
} = {}) {
  if (!prover || !rec) return false;
  if (holderIsEd25519) {
    if (!prover.isEd25519) return false;
  } else {
    if (holderIsHmac || holderHasSig) {
      const proverSigned = hasHmacKey || holderIsHmac ? prover.isEd25519 || prover.isHmac : prover.isEd25519 || prover.isHmac || prover.hasSigField;
      if (!proverSigned) return false;
    }
    if (requireEd25519OrAttested) {
      if (!prover.isEd25519 && !(attestedSegments && attestedSegments.has(prover.holder))) return false;
    }
  }
  if (!Number.isInteger(prover.lines) || prover.lines < rec.entries) return false;
  if (prover.lines === rec.entries && prover.sha256 !== rec.sha256) return false;
  if (holderIsEd25519 && Number.isInteger(rec.preEd25519Lines) && rec.preEd25519Lines >= 1) {
    const matchesPre = prover.preEd25519Lines === rec.preEd25519Lines && prover.preEd25519Sha256 === rec.preEd25519Sha256 || prover.lines === rec.preEd25519Lines && prover.sha256 === rec.preEd25519Sha256;
    if (!matchesPre) return false;
  }
  return true;
}
function entryMatchesMode(entry, mode, key, publicKey) {
  if (mode === "ed25519") return isVerifiedEd25519Entry(entry, key, publicKey);
  if (mode === "hmac") return entrySigValid(key, entry, { publicKey });
  return true;
}
function assembleCompactionBatchesStrict(entries, batchGate, expectedDigest, expectedCount, mode, key, publicKey) {
  const batches = /* @__PURE__ */ new Map();
  for (const { entry } of entries.slice(1)) {
    if (entry.gate !== batchGate) continue;
    if (!entryMatchesMode(entry, mode, key, publicKey)) {
      return { ok: false, reason: `unverified ${batchGate} entry` };
    }
    if (entry.data?.compactionDigest !== expectedDigest) {
      return { ok: false, reason: `${batchGate} compactionDigest mismatch` };
    }
    if (entry.data?.batchCount !== void 0 && entry.data.batchCount !== expectedCount) {
      return { ok: false, reason: `${batchGate} batchCount mismatch` };
    }
    const idx = entry.data?.batchIndex;
    if (!Number.isInteger(idx) || idx < 0 || idx >= expectedCount || batches.has(idx) || !Array.isArray(entry.data?.segments)) {
      return { ok: false, reason: `invalid or duplicate ${batchGate} entry` };
    }
    batches.set(idx, entry.data.segments);
  }
  if (batches.size !== expectedCount) {
    return { ok: false, reason: `missing ${batchGate} entries (found ${batches.size}, expected ${expectedCount})` };
  }
  const records = [];
  for (let i = 0; i < expectedCount; i += 1) records.push(...batches.get(i));
  return { ok: true, records };
}
function validateSegmentRecordList(records, kind, segName, seq, lineNo) {
  const seen = /* @__PURE__ */ new Set();
  for (const rec of records) {
    if (!isPlainObject3(rec) || typeof rec.segment !== "string" || !SEGMENT_NAME_RE.test(rec.segment) || !isHex64(rec.sha256) || !Number.isInteger(rec.entries) || rec.entries < 1) {
      return failCompaction(segName, seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: malformed ${kind} segment record`);
    }
    if (seen.has(rec.segment)) {
      return failCompaction(segName, seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: duplicate ${kind} segment record for '${rec.segment}'`);
    }
    seen.add(rec.segment);
    if (rec.preEd25519Lines !== void 0 || rec.preEd25519Sha256 !== void 0) {
      if (!Number.isInteger(rec.preEd25519Lines) || rec.preEd25519Lines < 1 || rec.preEd25519Lines > rec.entries || !isHex64(rec.preEd25519Sha256)) {
        return failCompaction(segName, seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: malformed preEd25519 fields for '${rec.segment}'`);
      }
    }
  }
  return { ok: true };
}
var MANIFEST_COMPACTION_GATE, MANIFEST_COMPACTION_BATCH_GATE, MANIFEST_COMPACTION_RETAINED_BATCH_GATE, HEX64_RE, isPlainObject3, isHex64, failCompaction;
var init_manifest_compaction_match = __esm({
  "packages/tickets/lib/manifest-compaction-match.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_canonical();
    init_manifest_crypto();
    init_manifest_layout();
    MANIFEST_COMPACTION_GATE = "manifest-compaction";
    MANIFEST_COMPACTION_BATCH_GATE = "manifest-compaction-batch";
    MANIFEST_COMPACTION_RETAINED_BATCH_GATE = "manifest-compaction-retained-batch";
    HEX64_RE = /^[0-9a-f]{64}$/;
    isPlainObject3 = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
    isHex64 = (v) => typeof v === "string" && HEX64_RE.test(v);
    failCompaction = (segment, seq, lineNo, reason, message) => ({
      ok: false,
      segment,
      seq,
      lineNo,
      reason,
      message
    });
  }
});

// packages/tickets/lib/manifest-compaction-verify.mjs
function parseAndValidateCompactionSegment(segName, entries, { key = null, publicKey = null, requireEd25519 = false } = {}) {
  if (entries.length === 0) return { ok: true, isCompaction: false };
  for (let i = 1; i < entries.length; i += 1) {
    if (entries[i].entry.gate === MANIFEST_COMPACTION_GATE) {
      return failCompaction(segName, entries[i].entry.seq, entries[i].lineNo, "invalid manifest compaction", `manifest.d/${segName}: ${MANIFEST_COMPACTION_GATE} may appear only at seq 1`);
    }
  }
  const { entry: first, lineNo } = entries[0];
  if (first.gate !== MANIFEST_COMPACTION_GATE) return { ok: true, isCompaction: false };
  const hasHmacKey = key !== null && !isEd25519PrivateKey(key);
  const hasEd25519Verifier = publicKey !== null || isEd25519PrivateKey(key);
  const firstIsEd25519 = isVerifiedEd25519Entry(first, key, publicKey);
  if (requireEd25519 && !firstIsEd25519) return { ok: true, isCompaction: false };
  const firstIsVerifiedHmac = !firstIsEd25519 && hasHmacKey && entrySigValid(key, first, { publicKey });
  const firstHasBogusSig = hasEd25519Verifier && first.sigAlg === SIG_ALG_ED25519 && !firstIsEd25519 || hasHmacKey && first.sigAlg === void 0 && typeof first.sig === "string" && first.sig.length > 0 && !firstIsVerifiedHmac || first.sigAlg !== void 0 && first.sigAlg !== SIG_ALG_ED25519;
  const firstHasSigField = !firstHasBogusSig && typeof first.sig === "string" && first.sig.length > 0;
  const sigMode = firstIsEd25519 ? "ed25519" : firstIsVerifiedHmac ? "hmac" : hasEd25519Verifier && first.sigAlg === SIG_ALG_ED25519 ? "ed25519" : "none";
  const d = first.data;
  if (!isPlainObject3(d)) {
    return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: compaction header data must be an object`);
  }
  if (d.rootLines !== void 0) {
    if (!Number.isInteger(d.rootLines) || d.rootLines < 0) {
      return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: invalid compaction rootLines`);
    }
    if (d.rootLines === 0 ? d.rootSha256 !== null : !isHex64(d.rootSha256)) {
      return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: invalid compaction rootSha256`);
    }
  }
  const rawBatchCount = d.batchCount === void 0 ? 0 : d.batchCount;
  if (!Number.isInteger(rawBatchCount) || rawBatchCount < 0) {
    return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: invalid batchCount`);
  }
  if (!isHex64(d.compactedDigest)) {
    return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: invalid manifest-compaction digest`);
  }
  let compactedRecords;
  if (rawBatchCount > 0) {
    if (d.compactedSegments !== void 0) {
      return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: must not mix inline compactedSegments with batchCount > 0`);
    }
    const assembled = assembleCompactionBatchesStrict(entries, MANIFEST_COMPACTION_BATCH_GATE, d.compactedDigest, rawBatchCount, sigMode, key, publicKey);
    if (!assembled.ok) return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: ${assembled.reason}`);
    compactedRecords = assembled.records;
  } else {
    if (!Array.isArray(d.compactedSegments)) {
      return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: missing compactedSegments array`);
    }
    if (entries.slice(1).some(({ entry }) => entry.gate === MANIFEST_COMPACTION_BATCH_GATE)) {
      return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: unexpected ${MANIFEST_COMPACTION_BATCH_GATE} when batchCount is 0`);
    }
    compactedRecords = d.compactedSegments;
  }
  if (sha256(canonicalJson(compactedRecords)) !== d.compactedDigest) {
    return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: compactedSegments digest mismatch`);
  }
  if (d.compactedSegmentCount !== void 0 && d.compactedSegmentCount !== compactedRecords.length) {
    return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: compactedSegmentCount mismatch`);
  }
  const compRecValid = validateSegmentRecordList(compactedRecords, "compacted", segName, first.seq, lineNo);
  if (!compRecValid.ok) return compRecValid;
  const rawRetainedBatchCount = d.retainedBatchCount === void 0 ? 0 : d.retainedBatchCount;
  if (!Number.isInteger(rawRetainedBatchCount) || rawRetainedBatchCount < 0) {
    return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: invalid retainedBatchCount`);
  }
  let retainedRecords;
  if (rawRetainedBatchCount > 0) {
    if (d.retainedSegmentDigests !== void 0) {
      return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: must not mix inline retainedSegmentDigests with retainedBatchCount > 0`);
    }
    if (!isHex64(d.retainedDigest)) {
      return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: batched retainedSegmentDigests requires valid retainedDigest`);
    }
    const assembled = assembleCompactionBatchesStrict(entries, MANIFEST_COMPACTION_RETAINED_BATCH_GATE, d.retainedDigest, rawRetainedBatchCount, sigMode, key, publicKey);
    if (!assembled.ok) return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: ${assembled.reason}`);
    retainedRecords = assembled.records;
  } else {
    if (entries.slice(1).some(({ entry }) => entry.gate === MANIFEST_COMPACTION_RETAINED_BATCH_GATE)) {
      return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: unexpected ${MANIFEST_COMPACTION_RETAINED_BATCH_GATE} when retainedBatchCount is 0`);
    }
    const expectsInlineRetained = d.retainedDigest !== void 0 || typeof d.retainedSegmentCount === "number" && d.retainedSegmentCount > 0;
    if (expectsInlineRetained) {
      if (!Array.isArray(d.retainedSegmentDigests)) {
        return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: missing retainedSegmentDigests array`);
      }
      retainedRecords = d.retainedSegmentDigests;
    } else if (d.retainedSegmentDigests !== void 0) {
      if (!Array.isArray(d.retainedSegmentDigests)) {
        return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: retainedSegmentDigests must be an array`);
      }
      retainedRecords = d.retainedSegmentDigests;
    } else {
      retainedRecords = [];
    }
  }
  if (rawRetainedBatchCount > 0 || d.retainedDigest !== void 0) {
    if (!isHex64(d.retainedDigest) || sha256(canonicalJson(retainedRecords)) !== d.retainedDigest) {
      return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: retainedSegmentDigests digest mismatch`);
    }
  }
  if (d.retainedSegmentCount !== void 0 && d.retainedSegmentCount !== retainedRecords.length) {
    return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: retainedSegmentCount mismatch`);
  }
  const retRecValid = validateSegmentRecordList(retainedRecords, "retained", segName, first.seq, lineNo);
  if (!retRecValid.ok) return retRecValid;
  const compactedNames = new Set(compactedRecords.map((r) => r.segment));
  for (const rec of retainedRecords) {
    if (compactedNames.has(rec.segment)) {
      return failCompaction(
        segName,
        first.seq,
        lineNo,
        "invalid manifest compaction",
        `manifest.d/${segName}: segment '${rec.segment}' appears in both compactedSegments and retainedSegmentDigests`
      );
    }
  }
  const expectedRevCount = d.preservedRevocations === void 0 ? 0 : d.preservedRevocations;
  if (!Number.isInteger(expectedRevCount) || expectedRevCount < 0) {
    return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: invalid preservedRevocations count`);
  }
  const preservedRevocations = [];
  for (const { entry, lineNo: entryLineNo } of entries.slice(1)) {
    const isPreserved = entry.data?.preservedByCompaction === true;
    if (!isPreserved) continue;
    if (entry.gate !== "cross-model-review" || entry.data?.verdict !== "needs-attention") {
      return failCompaction(segName, entry.seq, entryLineNo, "invalid manifest compaction", `manifest.d/${segName}: malformed preserved revocation entry`);
    }
    if (typeof entry.data.provider !== "string" || typeof entry.data.revision !== "string" || typeof entry.data.sourceSegment !== "string" || !SEGMENT_NAME_RE.test(entry.data.sourceSegment)) {
      return failCompaction(segName, entry.seq, entryLineNo, "invalid manifest compaction", `manifest.d/${segName}: preserved revocation missing required fields`);
    }
    if (!entryMatchesMode(entry, sigMode, key, publicKey)) {
      return failCompaction(segName, entry.seq, entryLineNo, "invalid manifest compaction", `manifest.d/${segName}: unverified preserved revocation entry`);
    }
    preservedRevocations.push(canonicalPreservedRevocationRecord({
      ticket: entry.ticket ?? null,
      provider: entry.data.provider,
      authorProvider: entry.data.authorProvider ?? null,
      revision: entry.data.revision,
      sourceSegment: entry.data.sourceSegment
    }));
  }
  if (preservedRevocations.length !== expectedRevCount) {
    return failCompaction(
      segName,
      first.seq,
      lineNo,
      "invalid manifest compaction",
      `manifest.d/${segName}: preserved cross-model revocations count mismatch (found ${preservedRevocations.length}, expected ${expectedRevCount})`
    );
  }
  if (d.preservedRevocationsDigest !== void 0 || expectedRevCount > 0) {
    if (!isHex64(d.preservedRevocationsDigest) || sha256(canonicalJson(preservedRevocations)) !== d.preservedRevocationsDigest) {
      return failCompaction(segName, first.seq, lineNo, "invalid manifest compaction", `manifest.d/${segName}: preservedRevocationsDigest mismatch`);
    }
  }
  return {
    ok: true,
    isCompaction: true,
    isVerifiedEd25519: firstIsEd25519,
    isVerifiedHmac: firstIsVerifiedHmac,
    hasSigField: firstHasSigField,
    first,
    lineNo,
    data: d,
    compactedRecords,
    retainedRecords,
    preservedRevocations
  };
}
function matchesOnDiskPrefix(dir, segmentResults, rec) {
  const segRes = segmentResults.get(rec.segment);
  if (!segRes || segRes.count < rec.entries) return false;
  const prefix = rawPrefixBytesForLineCount(segmentPath(dir, rec.segment), rec.entries);
  return prefix !== null && sha256(prefix) === rec.sha256;
}
function matchesOnDiskExact(dir, segmentResults, rec) {
  const segRes = segmentResults.get(rec.segment);
  if (!segRes || segRes.count !== rec.entries) return false;
  const prefix = rawPrefixBytesForLineCount(segmentPath(dir, rec.segment), rec.entries);
  return prefix !== null && sha256(prefix) === rec.sha256;
}
function verifyCompactionSegments({
  dir = null,
  segmentRawByName,
  segmentResults = null,
  key = null,
  publicKey = null,
  hasHmacKey = key !== null && !isEd25519PrivateKey(key),
  hasEd25519Verifier = publicKey !== null || isEd25519PrivateKey(key),
  forestSawEd25519 = false,
  attestedSegments = null
}) {
  const proversBySegment = /* @__PURE__ */ new Map();
  const retainedBindings = [];
  const compactedBindings = [];
  for (const [segName, raw] of segmentRawByName.entries()) {
    const entries = parseRawManifestEntries(raw);
    const res = parseAndValidateCompactionSegment(segName, entries, { key, publicKey, requireEd25519: false });
    if (!res.ok) return res;
    if (!res.isCompaction) continue;
    for (const rec of res.compactedRecords) {
      const prover = {
        holder: segName,
        lines: rec.entries,
        sha256: rec.sha256,
        preEd25519Lines: Number.isInteger(rec.preEd25519Lines) && rec.preEd25519Lines >= 1 ? rec.preEd25519Lines : null,
        preEd25519Sha256: isHex64(rec.preEd25519Sha256) ? rec.preEd25519Sha256 : null,
        isEd25519: res.isVerifiedEd25519,
        isHmac: res.isVerifiedHmac,
        hasSigField: res.hasSigField
      };
      const list = proversBySegment.get(rec.segment);
      if (list) {
        const prev = list[0];
        if (prev.sha256 !== prover.sha256 || prev.lines !== prover.lines || prev.preEd25519Sha256 !== prover.preEd25519Sha256 || prev.preEd25519Lines !== prover.preEd25519Lines) {
          return failCompaction(
            segName,
            res.first.seq,
            res.lineNo,
            "conflicting compacted record",
            `manifest.d/${segName}: conflicting compacted record for '${rec.segment}'`
          );
        }
        list.push(prover);
      } else {
        proversBySegment.set(rec.segment, [prover]);
      }
      compactedBindings.push({ holder: segName, rec });
    }
    for (const rec of res.retainedRecords) {
      retainedBindings.push({
        holder: segName,
        holderIsEd25519: res.isVerifiedEd25519,
        holderIsHmac: res.isVerifiedHmac,
        holderHasSig: res.isVerifiedHmac || res.hasSigField,
        rec
      });
    }
  }
  if (dir === null || !segmentResults) return { ok: true };
  const requireEd25519OrAttested = hasEd25519Verifier && forestSawEd25519;
  for (const { holder, holderIsEd25519, holderIsHmac, holderHasSig, rec } of retainedBindings) {
    if (segmentResults.has(rec.segment)) {
      if (!matchesOnDiskPrefix(dir, segmentResults, rec)) {
        return failCompaction(rec.segment, null, null, "compaction retained segment mismatch", `manifest.d/${rec.segment}: digest or line count does not match retained record in ${holder}`);
      }
    } else {
      const provers = proversBySegment.get(rec.segment) ?? [];
      if (!provers.some((p) => compactedMatchesRetained(p, rec, {
        holderIsEd25519,
        holderIsHmac,
        holderHasSig,
        hasHmacKey,
        requireEd25519OrAttested,
        attestedSegments
      }))) {
        return failCompaction(rec.segment, null, null, "compaction missing retained segment", `manifest.d/${rec.segment}: retained segment referenced by ${holder} is missing without a matching compaction record`);
      }
    }
  }
  for (const { holder, rec } of compactedBindings) {
    if (segmentResults.has(rec.segment) && !matchesOnDiskExact(dir, segmentResults, rec)) {
      return failCompaction(rec.segment, null, null, "compaction segment mismatch", `manifest.d/${rec.segment}: digest or line count does not match compaction record in ${holder}`);
    }
  }
  return { ok: true };
}
var init_manifest_compaction_verify = __esm({
  "packages/tickets/lib/manifest-compaction-verify.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_canonical();
    init_manifest_crypto();
    init_manifest_layout();
    init_manifest_compaction_match();
  }
});

// packages/tickets/lib/manifest-ed25519-epoch.mjs
import { join as join8 } from "node:path";
function isValidSegmentDigestEntry(info) {
  return isPlainObject4(info) && isHex642(info.sha256) && Number.isInteger(info.lines) && info.lines >= 1;
}
function validateEd25519EpochCheckpointData(data) {
  if (!isPlainObject4(data)) return { ok: false, reason: "checkpoint data must be an object" };
  if (data.version !== ED25519_EPOCH_CHECKPOINT_VERSION) {
    return { ok: false, reason: `checkpoint version must be ${ED25519_EPOCH_CHECKPOINT_VERSION}` };
  }
  if (!Number.isInteger(data.rootLines) || data.rootLines < 0) {
    return { ok: false, reason: "checkpoint rootLines must be a non-negative integer" };
  }
  if (data.rootLines === 0) {
    if (data.rootSha256 !== null) return { ok: false, reason: "checkpoint rootSha256 must be null when rootLines is 0" };
  } else if (!isHex642(data.rootSha256)) {
    return { ok: false, reason: "checkpoint rootSha256 must be a 64-char hex sha256 when rootLines > 0" };
  }
  if (!isPlainObject4(data.segments)) return { ok: false, reason: "checkpoint segments must be a plain object" };
  for (const [name, info] of Object.entries(data.segments)) {
    if (!SEGMENT_NAME_RE.test(name)) return { ok: false, reason: `invalid segment name '${name}' in checkpoint` };
    if (!isValidSegmentDigestEntry(info)) return { ok: false, reason: `invalid digest entry for segment '${name}'` };
  }
  if (data.batchCount !== void 0) {
    if (!Number.isInteger(data.batchCount) || data.batchCount < 0) {
      return { ok: false, reason: "checkpoint batchCount must be a non-negative integer" };
    }
    if (data.batchCount > 0) {
      if (!isHex642(data.segmentsDigest)) return { ok: false, reason: "batched checkpoint requires 64-char hex segmentsDigest" };
      if (Object.keys(data.segments).length > 0) {
        return { ok: false, reason: "batched checkpoint must not mix inline segments with batchCount > 0" };
      }
    }
  }
  return { ok: true };
}
function extractCompactedSegments({ segmentRawByName, key, publicKey }) {
  const compacted = /* @__PURE__ */ new Map();
  for (const [segName, raw] of segmentRawByName.entries()) {
    const entries = parseRawManifestEntries(raw);
    const parsed = parseAndValidateCompactionSegment(segName, entries, { key, publicKey, requireEd25519: true });
    if (!parsed.ok) return parsed;
    if (!parsed.isCompaction) continue;
    for (const rec of parsed.compactedRecords) {
      const next = {
        sha256: rec.sha256,
        lines: rec.entries,
        preEd25519Sha256: isHex642(rec.preEd25519Sha256) ? rec.preEd25519Sha256 : null,
        preEd25519Lines: Number.isInteger(rec.preEd25519Lines) && rec.preEd25519Lines >= 1 ? rec.preEd25519Lines : null
      };
      const prev = compacted.get(rec.segment);
      if (prev && (prev.sha256 !== next.sha256 || prev.lines !== next.lines || prev.preEd25519Sha256 !== next.preEd25519Sha256 || prev.preEd25519Lines !== next.preEd25519Lines)) {
        return fail2(segName, parsed.first.seq, parsed.lineNo, "conflicting compacted record", `manifest.d/${segName}: conflicting compacted record for '${rec.segment}'`);
      }
      compacted.set(rec.segment, next);
    }
  }
  return { ok: true, compacted };
}
function assembleEpochBatches(entries, headerEntry, name, lineNo, key, publicKey) {
  const batches = /* @__PURE__ */ new Map();
  for (const { entry: be } of entries) {
    if (be.gate !== ED25519_EPOCH_CHECKPOINT_BATCH_GATE || !isVerifiedEd25519Entry(be, key, publicKey)) continue;
    if (be.data?.segmentsDigest !== headerEntry.data.segmentsDigest) continue;
    const idx = be.data?.batchIndex;
    if (!Number.isInteger(idx) || idx < 0 || idx >= headerEntry.data.batchCount || batches.has(idx) || !isPlainObject4(be.data?.segments)) {
      return fail2(name, be.seq, lineNo, "invalid ed25519 epoch checkpoint", `invalid epoch checkpoint batch in ${name}`);
    }
    batches.set(idx, be.data.segments);
  }
  if (batches.size !== headerEntry.data.batchCount) {
    return fail2(name, headerEntry.seq, lineNo, "invalid ed25519 epoch checkpoint", `incomplete epoch checkpoint batches in ${name}`);
  }
  const merged = {};
  for (let i = 0; i < headerEntry.data.batchCount; i += 1) {
    for (const [seg, info] of Object.entries(batches.get(i))) {
      if (!SEGMENT_NAME_RE.test(seg) || !isValidSegmentDigestEntry(info) || Object.hasOwn(merged, seg)) {
        return fail2(name, headerEntry.seq, lineNo, "invalid ed25519 epoch checkpoint", `invalid segment '${seg}' in epoch checkpoint batch`);
      }
      merged[seg] = info;
    }
  }
  if (sha256(canonicalJson(merged)) !== headerEntry.data.segmentsDigest) {
    return fail2(name, headerEntry.seq, lineNo, "invalid ed25519 epoch checkpoint", `epoch checkpoint segmentsDigest mismatch in ${name}`);
  }
  return { ok: true, segments: merged };
}
function extractValidEpochCheckpoints({ rootRaw, segmentRawByName, key, publicKey }) {
  const checkpoints = [];
  const chains = [{ name: "root", raw: rootRaw }, ...[...segmentRawByName.entries()].map(([name, raw]) => ({ name, raw }))];
  for (const { name, raw } of chains) {
    const entries = parseRawManifestEntries(raw);
    for (const { entry, lineNo } of entries) {
      if (entry.gate === ED25519_EPOCH_CHECKPOINT_GATE) {
        if (!isVerifiedEd25519Entry(entry, key, publicKey)) continue;
        const valid = validateEd25519EpochCheckpointData(entry.data);
        if (!valid.ok) {
          return fail2(name, entry.seq, lineNo, "invalid ed25519 epoch checkpoint", `${name === "root" ? "" : `manifest.d/${name}: `}${valid.reason}`);
        }
        let segments = entry.data.segments;
        if (entry.data.batchCount > 0) {
          const assembled = assembleEpochBatches(entries, entry, name, lineNo, key, publicKey);
          if (!assembled.ok) return assembled;
          segments = assembled.segments;
        }
        checkpoints.push({ segment: name, seq: entry.seq, lineNo, source: "epoch-checkpoint", data: { ...entry.data, segments } });
      } else if (entry.gate === MANIFEST_COMPACTION_GATE && entry.seq === 1) {
        if (!isVerifiedEd25519Entry(entry, key, publicKey)) continue;
        const parsed = parseAndValidateCompactionSegment(name, entries, { key, publicKey, requireEd25519: true });
        if (!parsed.ok) return parsed;
        const d = parsed.data;
        if (!Number.isInteger(d.rootLines) || d.rootLines < 0 || (d.rootLines === 0 ? d.rootSha256 !== null : !isHex642(d.rootSha256))) {
          return fail2(name, entry.seq, lineNo, "invalid manifest compaction", `manifest.d/${name}: compaction header missing valid rootLines/rootSha256`);
        }
        const segments = {};
        for (const rec of parsed.retainedRecords) {
          const lines = Number.isInteger(rec.preEd25519Lines) ? rec.preEd25519Lines : 0;
          const digest = rec.preEd25519Sha256 ?? (lines === rec.entries ? rec.sha256 : null);
          if (lines >= 1 && isHex642(digest)) segments[rec.segment] = { sha256: digest, lines };
        }
        checkpoints.push({ segment: name, seq: entry.seq, lineNo, source: "compaction", data: { version: 1, rootLines: d.rootLines, rootSha256: d.rootSha256, segments } });
      }
    }
  }
  return { ok: true, checkpoints };
}
function verifyEd25519EpochBindings({
  dir,
  rootRaw,
  rootResult,
  segmentRawByName,
  segmentResults,
  key,
  publicKey,
  forestSawEd25519,
  anchorBySegment
}) {
  const cpExtract = extractValidEpochCheckpoints({ rootRaw, segmentRawByName, key, publicKey });
  if (!cpExtract.ok) return cpExtract;
  const compExtract = extractCompactedSegments({ segmentRawByName, key, publicKey });
  if (!compExtract.ok) return compExtract;
  const explicitCheckpoints = cpExtract.checkpoints.filter((c) => c.source === "epoch-checkpoint");
  const compactionCheckpoints = cpExtract.checkpoints.filter((c) => c.source === "compaction");
  const attestedSegments = /* @__PURE__ */ new Set();
  const rootPath = join8(dir, "manifest.jsonl");
  if (explicitCheckpoints.length > 1) {
    const first = explicitCheckpoints[0];
    const firstMap = new Map(Object.entries(first.data.segments));
    for (let i = 1; i < explicitCheckpoints.length; i += 1) {
      const cp = explicitCheckpoints[i];
      if (cp.data.rootLines !== first.data.rootLines || cp.data.rootSha256 !== first.data.rootSha256) {
        return fail2(cp.segment, cp.seq, cp.lineNo, "conflicting ed25519 epoch checkpoints", `conflicting ed25519 epoch checkpoints for root in ${cp.segment}`);
      }
      const cpEntries = Object.entries(cp.data.segments);
      if (cpEntries.length !== firstMap.size) {
        return fail2(cp.segment, cp.seq, cp.lineNo, "conflicting ed25519 epoch checkpoints", `conflicting ed25519 epoch checkpoints: segment set mismatch in ${cp.segment}`);
      }
      for (const [seg, info] of cpEntries) {
        const prev = firstMap.get(seg);
        if (!prev || prev.sha256 !== info.sha256 || prev.lines !== info.lines) {
          return fail2(cp.segment, cp.seq, cp.lineNo, "conflicting ed25519 epoch checkpoints", `conflicting ed25519 epoch checkpoints for segment ${seg}`);
        }
      }
    }
  }
  for (const cp of [...explicitCheckpoints, ...compactionCheckpoints]) {
    const expectedRootLines = cp.data.rootLines;
    const actualRootCount = cp.source === "epoch-checkpoint" ? rootResult.nonEd25519Count : rootResult.count;
    if (expectedRootLines === 0) {
      if (actualRootCount !== 0) {
        return fail2("root", null, null, "ed25519 epoch checkpoint root mismatch", "root manifest does not match attested Ed25519 epoch checkpoint (expected 0 lines)");
      }
    } else {
      const rootPrefix = actualRootCount === expectedRootLines ? rawPrefixBytesForLineCount(rootPath, expectedRootLines) : null;
      if (rootPrefix === null || sha256(rootPrefix) !== cp.data.rootSha256) {
        return fail2("root", null, null, "ed25519 epoch checkpoint root mismatch", "root manifest digest or line count does not match attested Ed25519 epoch checkpoint");
      }
    }
    for (const [segName, pinned] of Object.entries(cp.data.segments)) {
      const segRes = segmentResults.get(segName);
      if (segRes) {
        const prefix = segRes.nonEd25519Count === pinned.lines ? rawPrefixBytesForLineCount(segmentPath(dir, segName), pinned.lines) : null;
        if (prefix === null || sha256(prefix) !== pinned.sha256) {
          return fail2(segName, null, null, "ed25519 epoch checkpoint segment mismatch", `manifest.d/${segName}: digest or line count does not match attested Ed25519 epoch checkpoint`);
        }
        attestedSegments.add(segName);
      } else if (!compactedMatchesPinned(compExtract.compacted.get(segName), pinned)) {
        return fail2(segName, null, null, "ed25519 epoch checkpoint missing attested segment", `manifest.d/${segName}: attested pre-Ed25519 segment is missing without a matching Ed25519 compaction record`);
      }
    }
  }
  for (const [segName, comp] of compExtract.compacted.entries()) {
    const segRes = segmentResults.get(segName);
    if (!segRes || segRes.nonEd25519Count === 0) continue;
    const expectedLines = comp.preEd25519Lines ?? comp.lines;
    const expectedSha256 = comp.preEd25519Sha256 ?? comp.sha256;
    const segFile = segmentPath(dir, segName);
    const prefix = segRes.count === comp.lines && segRes.nonEd25519Count === expectedLines ? rawPrefixBytesForLineCount(segFile, expectedLines) : null;
    const fullBytes = prefix !== null && comp.preEd25519Lines !== null ? rawPrefixBytesForLineCount(segFile, comp.lines) : prefix;
    if (prefix === null || sha256(prefix) !== expectedSha256 || fullBytes === null || sha256(fullBytes) !== comp.sha256) {
      return fail2(
        segName,
        null,
        null,
        "ed25519 epoch checkpoint segment mismatch",
        `manifest.d/${segName}: digest or line count does not match attested Ed25519 compaction record`
      );
    }
    attestedSegments.add(segName);
  }
  if (forestSawEd25519 && explicitCheckpoints.length === 0 && compactionCheckpoints.length === 0 && segmentResults.size > 0) {
    if (rootResult.count > 0 && !rootResult.sawEd25519Entry) {
      let rootTipPinned = false;
      for (const [name, res] of segmentResults.entries()) {
        const anchor = anchorBySegment.get(name);
        if (res.sawEd25519Entry && res.firstNonEd25519 === null && anchor?.segment === "root" && anchor?.seq === rootResult.count) {
          rootTipPinned = true;
          break;
        }
      }
      if (!rootTipPinned) {
        const lastLineNo = rootRaw.at(-1)?.lineNo ?? rootResult.count;
        return fail2("root", rootResult.count, lastLineNo, "downgrade after ed25519 entry", `chain broken at seq ${rootResult.count} (line ${lastLineNo}): root manifest has unattested non-ed25519 entries beyond the ed25519 anchor`);
      }
    }
  }
  const lastExplicit = explicitCheckpoints.at(-1) ?? null;
  const ed25519Cutover = lastExplicit ? {
    segment: lastExplicit.segment,
    seq: lastExplicit.seq,
    rootSha256: lastExplicit.data.rootSha256,
    rootLines: lastExplicit.data.rootLines,
    attestedSegments: attestedSegments.size
  } : null;
  return { ok: true, attestedSegments, ed25519Cutover };
}
var ED25519_EPOCH_CHECKPOINT_GATE, ED25519_EPOCH_CHECKPOINT_BATCH_GATE, ED25519_EPOCH_CHECKPOINT_VERSION, HEX64_RE2, isPlainObject4, isHex642, fail2;
var init_manifest_ed25519_epoch = __esm({
  "packages/tickets/lib/manifest-ed25519-epoch.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_canonical();
    init_manifest_layout();
    init_manifest_compaction_verify();
    ED25519_EPOCH_CHECKPOINT_GATE = "ed25519-epoch-checkpoint";
    ED25519_EPOCH_CHECKPOINT_BATCH_GATE = "ed25519-epoch-checkpoint-batch";
    ED25519_EPOCH_CHECKPOINT_VERSION = 1;
    HEX64_RE2 = /^[0-9a-f]{64}$/;
    isPlainObject4 = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
    isHex642 = (v) => typeof v === "string" && HEX64_RE2.test(v);
    fail2 = (segment, seq, lineNo, reason, message) => ({ ok: false, segment, seq, lineNo, reason, message });
  }
});

// packages/tickets/lib/manifest-forest.mjs
import { join as join9 } from "node:path";
function seqMap(nonEmpty) {
  const m = /* @__PURE__ */ new Map();
  for (const { line } of nonEmpty) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry && Number.isInteger(entry.seq)) m.set(entry.seq, line);
  }
  return m;
}
function forestFail(message, count, segments, breakInfo) {
  return { valid: false, message, count, segments, signed: false, break: breakInfo };
}
function verifyManifestForest(dir = ".adlc", { requireSignatures = true, requireEntries = false, key = null, publicKey = void 0 } = {}) {
  let effectivePublicKey = publicKey;
  if (effectivePublicKey === void 0) {
    const adminPub = readAdminPublicKey(dir);
    if (adminPub.status === "error") {
      return forestFail(`${ADMIN_PUB_FILENAME}: ${adminPub.reason}`, 0, 0, {
        seq: null,
        lineNo: null,
        reason: adminPub.reason,
        segment: ADMIN_PUB_FILENAME
      });
    }
    effectivePublicKey = adminPub.publicKey;
  }
  const hasHmacKey = key !== null && !isEd25519PrivateKey(key);
  const hasEd25519Verifier = effectivePublicKey !== null || isEd25519PrivateKey(key);
  const rootRaw = readRawLines(join9(dir, "manifest.jsonl"));
  const { valid: segmentNames, invalid: invalidSegments } = discoverSegments(dir);
  if (invalidSegments.length > 0) {
    const first = invalidSegments[0];
    return forestFail(`manifest.d/${first.name}: ${first.reason}`, 0, segmentNames.length, {
      seq: null,
      lineNo: null,
      reason: first.reason,
      segment: first.name
    });
  }
  const markerCheck = validateForestMarker(dir);
  if (!markerCheck.ok) {
    return forestFail(`manifest.d/.store.json: ${markerCheck.reason}`, 0, segmentNames.length, {
      seq: null,
      lineNo: null,
      reason: markerCheck.reason,
      segment: ".store.json"
    });
  }
  if (segmentNames.length === 0) {
    if (requireEntries && rootRaw.length === 0) {
      const reason = "empty manifest (--require-entries requires at least one entry)";
      return forestFail(reason, 0, 0, { seq: null, lineNo: null, reason, segment: "root" });
    }
    const result = verifyChain(rootRaw, {
      key,
      publicKey: effectivePublicKey,
      requireSignatures,
      anchorOnFirst: false,
      allowPreEd25519Only: markerCheck.auth === "keyed"
    });
    if (isUnsignedKeyedRoot(markerCheck.auth, key, requireSignatures, result)) {
      const u = result.firstUnsigned;
      return forestFail(`chain broken at seq ${u.seq} (line ${u.lineNo}): unsigned entry`, result.count, 0, {
        seq: u.seq,
        lineNo: u.lineNo,
        reason: "unsigned entry",
        segment: "root"
      });
    }
    if (result.valid && requireSignatures && !hasHmacKey && hasEd25519Verifier && result.count > 0 && !result.sawEd25519Entry) {
      const target = result.firstNonEd25519 ?? { seq: null, lineNo: null };
      return forestFail("chain broken: no valid ed25519 signatures found", result.count, 0, {
        seq: target.seq,
        lineNo: target.lineNo,
        reason: "no valid ed25519 signatures",
        segment: "root"
      });
    }
    let ed25519Cutover2 = null;
    if (result.valid && hasEd25519Verifier && result.sawEd25519Entry) {
      const binding = verifyEd25519EpochBindings({
        dir,
        rootRaw,
        rootResult: result,
        segmentRawByName: /* @__PURE__ */ new Map(),
        segmentResults: /* @__PURE__ */ new Map(),
        key,
        publicKey: effectivePublicKey,
        forestSawEd25519: result.sawEd25519Entry,
        anchorBySegment: /* @__PURE__ */ new Map()
      });
      if (!binding.ok) {
        return forestFail(binding.message, result.count, 0, {
          seq: binding.seq,
          lineNo: binding.lineNo,
          reason: binding.reason,
          segment: binding.segment
        });
      }
      ed25519Cutover2 = binding.ed25519Cutover;
    }
    return {
      valid: result.valid,
      message: result.message,
      count: result.count,
      segments: 0,
      signed: result.signed,
      break: result.break ? { ...result.break, segment: "root" } : null,
      ...ed25519Cutover2 ? { ed25519Cutover: ed25519Cutover2 } : {}
    };
  }
  const rootResult = verifyChain(rootRaw, {
    key,
    publicKey: effectivePublicKey,
    requireSignatures,
    anchorOnFirst: false,
    allowPreEd25519Only: true
  });
  if (!rootResult.valid) {
    return forestFail(rootResult.message, rootResult.count, segmentNames.length, { ...rootResult.break, segment: "root" });
  }
  const chainsBySeq = /* @__PURE__ */ new Map([["root", seqMap(rootRaw)]]);
  const anchorBySegment = /* @__PURE__ */ new Map();
  const segmentResults = /* @__PURE__ */ new Map();
  const segmentRawByName = /* @__PURE__ */ new Map();
  let totalCount = rootResult.count;
  let allSigned = rootResult.count === 0 ? true : rootResult.signed;
  let forestSawEd25519 = rootResult.sawEd25519Entry;
  for (const name of segmentNames) {
    const raw = readRawLines(segmentPath(dir, name));
    const result = verifyChain(raw, {
      key,
      publicKey: effectivePublicKey,
      requireSignatures,
      anchorOnFirst: true,
      allowPreEd25519Only: true
    });
    if (!result.valid) {
      return forestFail(`manifest.d/${name}: ${result.message}`, totalCount + result.count, segmentNames.length, { ...result.break, segment: name });
    }
    chainsBySeq.set(name, seqMap(raw));
    anchorBySegment.set(name, result.firstAnchor === void 0 ? null : result.firstAnchor);
    segmentResults.set(name, result);
    segmentRawByName.set(name, raw);
    totalCount += result.count;
    allSigned = allSigned && (result.count === 0 ? true : result.signed);
    if (result.sawEd25519Entry) forestSawEd25519 = true;
  }
  for (const name of segmentNames) {
    const resolved = resolveAnchor(anchorBySegment.get(name), chainsBySeq, rootResult.count > 0);
    if (!resolved.ok) {
      return forestFail(`manifest.d/${name}: ${resolved.reason}`, totalCount, segmentNames.length, {
        seq: null,
        lineNo: null,
        reason: resolved.reason,
        segment: name
      });
    }
  }
  const cycleCheck = detectAnchorCycle(anchorBySegment);
  if (!cycleCheck.ok) {
    return forestFail(`manifest.d/${cycleCheck.segment}: anchor cycle detected`, totalCount, segmentNames.length, {
      seq: null,
      lineNo: null,
      reason: "anchor cycle",
      segment: cycleCheck.segment
    });
  }
  if (markerCheck.auth === "keyed" || hasHmacKey && !requireSignatures || hasEd25519Verifier) {
    const effectiveSegmentResults = hasHmacKey ? segmentResults : new Map([...segmentResults.entries()].map(([name, res]) => [name, { ...res, sawSignedEntry: res.sawSignedEntry || res.sawSigField }]));
    const eraCheck = checkForestSignedEra({
      declaredAuth: markerCheck.auth,
      rootEmpty: rootRaw.length === 0,
      rootCutover: hasManifestCutoverTail(rootRaw),
      segmentNames,
      anchorBySegment,
      rootSawSigned: hasHmacKey ? rootResult.sawSignedEntry : rootResult.sawSignedEntry || rootResult.sawSigField,
      rootFirstUnsigned: rootResult.firstUnsigned,
      segmentResults: effectiveSegmentResults
    });
    if (!eraCheck.ok) {
      const u = eraCheck.firstUnsigned;
      const prefix = eraCheck.segment === "root" ? "" : `manifest.d/${eraCheck.segment}: `;
      return forestFail(`${prefix}chain broken at seq ${u.seq} (line ${u.lineNo}): unsigned entry`, totalCount, segmentNames.length, {
        seq: u.seq,
        lineNo: u.lineNo,
        reason: "unsigned entry",
        segment: eraCheck.segment
      });
    }
  }
  let ed25519Cutover = null;
  let attestedSegments = null;
  if (hasEd25519Verifier) {
    const binding = verifyEd25519EpochBindings({
      dir,
      rootRaw,
      rootResult,
      segmentRawByName,
      segmentResults,
      key,
      publicKey: effectivePublicKey,
      forestSawEd25519,
      anchorBySegment
    });
    if (!binding.ok) {
      return forestFail(binding.message, totalCount, segmentNames.length, {
        seq: binding.seq,
        lineNo: binding.lineNo,
        reason: binding.reason,
        segment: binding.segment
      });
    }
    ed25519Cutover = binding.ed25519Cutover;
    attestedSegments = binding.attestedSegments;
    const edEra = checkForestEd25519Era({
      segmentNames,
      anchorBySegment,
      rootSawEd25519: rootResult.sawEd25519Entry,
      rootNonEd25519Count: rootResult.nonEd25519Count,
      segmentResults,
      forestSawEd25519,
      attestedSegments: binding.attestedSegments
    });
    if (!edEra.ok) {
      const u = edEra.firstNonEd25519;
      const detail = edEra.unattested ? "unattested non-ed25519 segment after ed25519 era" : "non-ed25519 entry after ed25519 era";
      return forestFail(`manifest.d/${edEra.segment}: chain broken at seq ${u.seq} (line ${u.lineNo}): ${detail}`, totalCount, segmentNames.length, {
        seq: u.seq,
        lineNo: u.lineNo,
        reason: "downgrade after ed25519 entry",
        segment: edEra.segment
      });
    }
    if (requireSignatures && !hasHmacKey && totalCount > 0 && !forestSawEd25519) {
      return forestFail("manifest forest has no valid ed25519 signatures", totalCount, segmentNames.length, {
        seq: null,
        lineNo: null,
        reason: "no valid ed25519 signatures",
        segment: "root"
      });
    }
  }
  const compactionCheck = verifyCompactionSegments({
    dir,
    segmentRawByName,
    segmentResults,
    key,
    publicKey: effectivePublicKey,
    hasHmacKey,
    hasEd25519Verifier,
    forestSawEd25519,
    attestedSegments
  });
  if (!compactionCheck.ok) {
    return forestFail(compactionCheck.message, totalCount, segmentNames.length, {
      seq: compactionCheck.seq,
      lineNo: compactionCheck.lineNo,
      reason: compactionCheck.reason,
      segment: compactionCheck.segment
    });
  }
  const signed = hasHmacKey ? allSigned : hasEd25519Verifier && requireSignatures && forestSawEd25519;
  return {
    valid: true,
    message: signed ? `manifest ok, signed (${totalCount} entries, ${segmentNames.length} segments)` : `manifest ok (${totalCount} entries, ${segmentNames.length} segments)`,
    count: totalCount,
    segments: segmentNames.length,
    signed,
    break: null,
    ...ed25519Cutover ? { ed25519Cutover } : {}
  };
}
var init_manifest_forest = __esm({
  "packages/tickets/lib/manifest-forest.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_manifest_crypto();
    init_manifest_layout();
    init_manifest_chain();
    init_manifest_compaction_verify();
    init_manifest_ed25519_epoch();
  }
});

// packages/tickets/lib/key-contract.mjs
function validateKeyParam(key) {
  if (key === null) return null;
  if (typeof key === "string" && key.length > 0) return key;
  throw new TypeError(
    `manifest key parameter must be a non-empty string (a key) or null (explicitly no key); got ${key === "" ? "'' (empty string)" : typeof key}. Resolve the environment in the bin (getKey()) and thread the value down \u2014 library code never reads process.env.`
  );
}
function resolveKeyFromEnv(env = process.env) {
  if (Object.hasOwn(env, PRIVATE_KEY_ENV)) {
    const priv = env[PRIVATE_KEY_ENV];
    return typeof priv === "string" && priv.length > 0 ? priv : null;
  }
  const k = env.ADLC_MANIFEST_KEY;
  return typeof k === "string" && k.length > 0 ? k : null;
}
var init_key_contract = __esm({
  "packages/tickets/lib/key-contract.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_manifest_crypto();
  }
});

// packages/tickets/lib/manifest-ed25519-cutover.mjs
var CHECKPOINT_LINE1_LIMIT_BYTES;
var init_manifest_ed25519_cutover = __esm({
  "packages/tickets/lib/manifest-ed25519-cutover.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_canonical();
    init_durability();
    init_errors();
    init_key_contract();
    init_manifest_lock();
    init_manifest_crypto();
    init_manifest_layout();
    init_manifest_chain();
    init_manifest_ed25519_epoch();
    init_manifest_forest();
    CHECKPOINT_LINE1_LIMIT_BYTES = 48 * 1024;
  }
});

// packages/tickets/lib/manifest-lineage.mjs
import {
  existsSync as existsSync6,
  readFileSync as readFileSync7,
  writeFileSync as writeFileSync5,
  openSync as openSync8,
  readSync as readSync4,
  closeSync as closeSync8,
  unlinkSync as unlinkSync4,
  mkdirSync as mkdirSync5,
  constants as fsConstants5
} from "node:fs";
import { execFileSync as execFileSync2 } from "node:child_process";
import { dirname as dirname7, isAbsolute, join as join10, relative, resolve as resolve3, sep } from "node:path";
function currentBranch(cwd = process.cwd()) {
  try {
    const out = execFileSync2("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    return out === "" || out === "HEAD" ? null : out;
  } catch {
    return null;
  }
}
function readLineageToken(dir = ".adlc") {
  const token = readBoundedJsonNoFollow(lineagePath(dir));
  if (!token || typeof token !== "object") return null;
  if (typeof token.segment !== "string" || typeof token.ulid !== "string" || typeof token.branch !== "string") return null;
  return token;
}
function writeLineageToken(dir = ".adlc", token) {
  mkdirSync5(segmentDirPath(dir), { recursive: true });
  const p = lineagePath(dir);
  if (isSymlinkOrOtherNonRegular(p)) unlinkSync4(p);
  const fd = openSync8(p, fsConstants5.O_WRONLY | fsConstants5.O_CREAT | fsConstants5.O_TRUNC | fsConstants5.O_NOFOLLOW);
  try {
    writeFileSync5(fd, JSON.stringify(token));
  } finally {
    closeSync8(fd);
  }
}
function normalizeManifestDirAndCwd(dir = ".adlc", opts = {}) {
  const effectiveDir = dir ?? ".adlc";
  if (opts?.cwd === void 0 || opts?.cwd === null) {
    const resolvedDir2 = resolve3(effectiveDir);
    const defaultCwd = effectiveDir === ".adlc" ? process.cwd() : dirname7(resolvedDir2);
    return { dir: resolvedDir2, cwd: defaultCwd };
  }
  const resolvedCwd = resolve3(opts.cwd);
  const resolvedDir = isAbsolute(effectiveDir) ? resolve3(effectiveDir) : effectiveDir !== ".adlc" && resolve3(dirname7(effectiveDir)) === resolvedCwd ? resolve3(effectiveDir) : resolve3(resolvedCwd, effectiveDir);
  return { dir: resolvedDir, cwd: resolvedCwd };
}
function peekOpenSegment(dir = ".adlc", opts = {}) {
  ({ dir, cwd: opts } = normalizeManifestDirAndCwd(dir, opts));
  const cwd = opts;
  const branch = currentBranch(cwd);
  const token = readLineageToken(dir);
  if (branch !== null && token && token.branch === branch) {
    const { valid } = discoverSegments(dir);
    if (valid.includes(token.segment) && ulidOf(token.segment) === token.ulid) {
      return { name: token.segment, isNew: false };
    }
  }
  return null;
}
function firstEntryOf(dir = ".adlc", segmentName) {
  let fd;
  try {
    fd = openSync8(segmentPath(dir, segmentName), fsConstants5.O_RDONLY);
  } catch {
    return MALFORMED_FIRST_ENTRY;
  }
  try {
    const buf = Buffer.alloc(MAX_FIRST_LINE_BYTES);
    const bytesRead = readSync4(fd, buf, 0, MAX_FIRST_LINE_BYTES, 0);
    const chunk = buf.subarray(0, bytesRead).toString("utf8");
    const newlineIndex = chunk.indexOf("\n");
    if (newlineIndex === -1 && bytesRead >= MAX_FIRST_LINE_BYTES) return OVERSIZED_FIRST_ENTRY;
    const firstLine = newlineIndex === -1 ? chunk : chunk.slice(0, newlineIndex);
    if (firstLine.trim() === "") return MALFORMED_FIRST_ENTRY;
    return JSON.parse(firstLine);
  } catch {
    return MALFORMED_FIRST_ENTRY;
  } finally {
    closeSync8(fd);
  }
}
function recoverOpenSegment(dir = ".adlc", opts = {}) {
  let cwd;
  ({ dir, cwd } = normalizeManifestDirAndCwd(dir, opts));
  const peeked = peekOpenSegment(dir, { cwd });
  if (peeked) return peeked;
  const branch = currentBranch(cwd);
  if (branch === null) return null;
  const discovered = discoverSegments(dir);
  if (discovered.invalid.length > 0) {
    throw new Error(
      `manifest.d/ contains ${discovered.invalid.length} non-conforming filesystem object(s) (${discovered.invalid.map((i) => i.name).sort().join(", ")}) \u2014 one could be a disguised or tampered segment belonging to this branch, so recovery refuses rather than guess`
    );
  }
  const candidates = [];
  for (const name of discovered.valid) {
    const first = firstEntryOf(dir, name);
    if (first === OVERSIZED_FIRST_ENTRY) {
      throw new Error(
        `segment ${name}'s first entry exceeds the ${MAX_FIRST_LINE_BYTES}-byte bounded-read cap \u2014 its branch cannot be determined, so it cannot be safely excluded as a candidate either; refusing to guess`
      );
    }
    if (first === MALFORMED_FIRST_ENTRY) {
      throw new Error(
        `segment ${name}'s first entry could not be read or parsed \u2014 its branch cannot be determined, so it cannot be safely excluded as a candidate either; refusing to guess`
      );
    }
    if (first?.branch === branch) candidates.push(name);
  }
  if (candidates.length === 0) return null;
  if (candidates.length > 1) {
    throw new Error(
      `ambiguous: ${candidates.length} committed segments declare branch "${branch}" as their own (${candidates.sort().join(", ")}) and no local .lineage token disambiguates them \u2014 refusing to guess; run \`adlc gate-manifest adopt\` to see the candidates and choose which lineage this checkout continues`
    );
  }
  return { name: candidates[0], isNew: false };
}
function assertSegmentPathCommittable(dir = ".adlc", name, opts = {}) {
  let probeCwd;
  ({ dir, cwd: probeCwd } = normalizeManifestDirAndCwd(dir, opts));
  const env = { ...process.env };
  delete env.ADLC_MANIFEST_KEY;
  delete env.ADLC_MANIFEST_PRIVATE_KEY;
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  const run = (args) => {
    try {
      execFileSync2("git", args, { cwd: probeCwd, env, stdio: "ignore" });
      return 0;
    } catch (err) {
      if (err.code === "ENOENT") return "no-git";
      return err.status ?? "error";
    }
  };
  if (run(["rev-parse", "--is-inside-work-tree"]) !== 0) return;
  const rel = relative(probeCwd, segmentPath(dir, name)).split(sep).join("/");
  const status = run(["check-ignore", "-q", "--", rel]);
  if (status === 0) {
    throw new Error(
      `refusing to mint segment ${name}: .gitignore would ignore its file, so evidence recorded there would exist only in this checkout \u2014 never in CI or any other clone; fix the ignore rules (gate-manifest enable names the required negation lines) and retry`
    );
  }
  if (status !== 1) {
    throw new Error(`git check-ignore failed while probing segment ${name} \u2014 cannot verify the segment is committable, refusing to record evidence blindly`);
  }
}
function isChainIntact(lines, key, publicKey = null) {
  return verifyChain(
    lines.map((line, i) => ({ line, lineNo: i + 1 })),
    { key, publicKey, requireSignatures: false, anchorOnFirst: true }
  ).valid;
}
function resolveOpenSegment(dir = ".adlc", opts = {}) {
  const key = opts?.key ?? null;
  let cwd;
  ({ dir, cwd } = normalizeManifestDirAndCwd(dir, opts));
  let effectivePublicKey = opts?.publicKey;
  if (effectivePublicKey === void 0) {
    const adminPub = readAdminPublicKey(dir);
    if (adminPub.status === "error") {
      throw new Error(`${ADMIN_PUB_FILENAME}: ${adminPub.reason}`);
    }
    effectivePublicKey = adminPub.publicKey;
  }
  const markerDoc = readBoundedJsonNoFollow(markerPath(dir));
  if (markerDoc && markerDoc.auth === "keyed" && key === null) {
    throw new Error(
      "this forest was activated in keyed mode, but no signing key was provided for this write \u2014 an unsigned entry here would permanently strand every keyed clone of this branch; configure the manifest key"
    );
  }
  const peeked = peekOpenSegment(dir, { cwd });
  if (peeked) return peeked;
  if (key !== null) {
    const recovered = recoverOpenSegment(dir, { cwd });
    if (recovered) {
      let lines = [];
      const segFile = segmentPath(dir, recovered.name);
      if (existsSync6(segFile)) {
        lines = readFileSync7(segFile, "utf8").split("\n").filter((l) => l.trim() !== "");
      }
      let first = null;
      try {
        first = JSON.parse(lines[0]);
      } catch {
      }
      const firstAuthenticated = Boolean(first) && first.sigVersion === 2 && entrySigValid(key, first, { publicKey: effectivePublicKey });
      if (!isChainIntact(lines, key, effectivePublicKey) || !firstAuthenticated) {
        throw new Error(
          `segment ${recovered.name} declares this branch but cannot be authenticated with the configured key (broken chain, or its branch-bearing first entry lacks a verified v2 signature) \u2014 refusing to extend it, and refusing to mint a duplicate past it (that would silently fork this branch's lineage)`
        );
      }
      return recovered;
    }
  } else {
    let candidateExists = false;
    try {
      candidateExists = recoverOpenSegment(dir, { cwd }) !== null;
    } catch {
      candidateExists = true;
    }
    if (candidateExists) {
      throw new Error(
        "a committed segment already declares this branch, and with no signing key this writer can neither authenticate and extend it nor safely mint alongside it (a fresh token would shadow the committed evidence from every later read) \u2014 configure the manifest key, or restore the local .lineage token"
      );
    }
  }
  const branch = currentBranch(cwd);
  const rootPath = join10(dir, "manifest.jsonl");
  let rootLast = null;
  if (existsSync6(rootPath)) {
    const rootLines = readFileSync7(rootPath, "utf8").split("\n").filter((l) => l.trim() !== "");
    rootLast = rootLines.at(-1) ?? null;
  }
  let anchor = null;
  if (rootLast !== null) {
    let lastEntry = null;
    try {
      lastEntry = JSON.parse(rootLast);
    } catch {
    }
    if (lastEntry) anchor = { segment: "root", seq: lastEntry.seq, lineHash: sha256(rootLast) };
  }
  const ulid = generateSegmentUlid();
  const slug = deriveSlug(branch ?? "");
  const name = `${slug}-${ulid}.jsonl`;
  assertSegmentPathCommittable(dir, name, { cwd });
  if (branch !== null) writeLineageToken(dir, { segment: name, ulid, branch });
  return { name, isNew: true, anchor, ...branch !== null ? { branch } : {} };
}
var init_manifest_lineage = __esm({
  "packages/tickets/lib/manifest-lineage.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_canonical();
    init_manifest_crypto();
    init_manifest_layout();
    init_manifest_chain();
  }
});

// packages/tickets/lib/manifest-primitives.mjs
var init_manifest_primitives = __esm({
  "packages/tickets/lib/manifest-primitives.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_manifest_crypto();
    init_manifest_layout();
    init_manifest_chain();
    init_manifest_ed25519_epoch();
    init_manifest_forest();
    init_manifest_ed25519_cutover();
    init_manifest_lineage();
  }
});

// packages/tickets/lib/manifest-segments.mjs
import { existsSync as existsSync7, readFileSync as readFileSync8 } from "node:fs";
import { join as join11 } from "node:path";
function readRawLines2(filePath) {
  if (!existsSync7(filePath)) return [];
  return readFileSync8(filePath, "utf8").split("\n").filter((line) => line.trim() !== "");
}
function parseLines(lines) {
  return lines.map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(Boolean);
}
function forestChainsIntact(dir, { key = null, publicKey = void 0 } = {}) {
  return verifyManifestForest(dir, { key, publicKey, requireSignatures: false }).valid;
}
function readForestEntries(dir) {
  const root = parseLines(readRawLines2(join11(dir, "manifest.jsonl")));
  const segments = discoverSegments(dir).valid.flatMap((name) => parseLines(readRawLines2(segmentPath(dir, name))));
  return [...root, ...segments];
}
var init_manifest_segments = __esm({
  "packages/tickets/lib/manifest-segments.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_manifest_primitives();
  }
});

// packages/tickets/lib/evidence.mjs
import { closeSync as closeSync9, existsSync as existsSync8, fsyncSync as fsyncSync4, mkdirSync as mkdirSync6, openSync as openSync9, readFileSync as readFileSync9, writeFileSync as writeFileSync6 } from "node:fs";
import { createHmac as createHmac2 } from "node:crypto";
import { dirname as dirname8, join as join12 } from "node:path";
function lastLine(content) {
  return content.split("\n").reverse().find((line) => line.trim()) ?? null;
}
function sign(key, entry) {
  const canonical = { seq: entry.seq, gate: entry.gate, ts: entry.ts };
  if (entry.ticket !== void 0) canonical.ticket = entry.ticket;
  if (entry.data !== void 0) canonical.data = entry.data;
  canonical.files = entry.files;
  canonical.prev = entry.prev;
  return createHmac2("sha256", key).update(JSON.stringify(canonical)).digest("hex");
}
function signV2(key, entry) {
  const { sig: _sig, segment: _segment, ...signed } = entry;
  return createHmac2("sha256", key).update(canonicalJson(signed)).digest("hex");
}
function auditFieldsMatch(entry, data, acceptLegacyMatch) {
  if (acceptLegacyMatch && AUDIT_FIELDS.every((field) => entry.data?.[field] === void 0)) return true;
  for (const field of AUDIT_FIELDS) {
    if (canonicalJson(entry.data?.[field] ?? null) !== canonicalJson(data[field] ?? null)) return false;
  }
  return true;
}
function findMatchingEvidence(entries, { gate, data, operation, action, ticketId, ticketHash: ticketHash2, storeHash: storeHash2, archiveHash, transactionId, key = null, publicKey = null, acceptLegacyMatch = false }) {
  for (const entry of entries) {
    if (entry?.data?.transactionId === transactionId && entry?.data?.action === action) {
      if ((key !== null || publicKey !== null) && !entrySigValid(key, entry, { publicKey })) continue;
      const matches = entry.gate === gate && (entry.ticket ?? null) === ticketId && entry.data.operation === operation && (entry.data.ticketHash ?? null) === ticketHash2 && entry.data.storeHash === storeHash2 && (entry.data.archiveHash ?? null) === archiveHash && entry.data.bindingScope === (ticketId ? "ticket" : "store") && auditFieldsMatch(entry, data, acceptLegacyMatch);
      if (!matches) throw conflict("EVIDENCE_IDEMPOTENCY_CONFLICT", `transaction ${transactionId}/${action} already has different evidence`);
      return entry;
    }
  }
  return null;
}
function resolveEffectivePublicKey(dir, publicKeyOption) {
  if (publicKeyOption !== void 0) {
    return typeof publicKeyOption === "string" && publicKeyOption.length > 0 ? publicKeyOption : null;
  }
  const adminPub = readAdminPublicKey(dir);
  if (adminPub.status === "error") {
    throw conflict("INVALID_MANIFEST", `${ADMIN_PUB_FILENAME}: ${adminPub.reason}`);
  }
  return adminPub.publicKey;
}
function assertEd25519KeyMatchesAdminPub(signingKey, effectivePublicKey) {
  if (!isEd25519PrivateKey(signingKey)) return;
  const derivedPub = derivePublicKeyPem(signingKey);
  if (effectivePublicKey !== null && effectivePublicKey !== derivedPub) {
    throw conflict("KEY_MISMATCH", `Ed25519 private key does not match ${ADMIN_PUB_FILENAME}`);
  }
}
function recordSegmentedTicketEvidence(dir, { gate, data, transactionId, operation, action, ticketId, ticketHash: ticketHash2, storeHash: storeHash2, archiveHash, key, publicKey = null, acceptLegacyMatch = false }) {
  assertEd25519KeyMatchesAdminPub(key, publicKey);
  return withManifestLock(lineagePath(dir), () => {
    if (!forestChainsIntact(dir, { key, publicKey })) {
      throw conflict("INVALID_MANIFEST", "manifest forest is invalid: a segment or root chain is broken, or an entry is unsigned/forged \u2014 refusing to append or trust the idempotency scan");
    }
    const forestEntries = readForestEntries(dir);
    const existing = findMatchingEvidence(forestEntries, { gate, data, transactionId, operation, action, ticketId, ticketHash: ticketHash2, storeHash: storeHash2, archiveHash, key, publicKey, acceptLegacyMatch });
    if (existing) return existing;
    if (!isEd25519PrivateKey(key) && forestEntries.some((entry) => entry?.sigAlg === SIG_ALG_ED25519)) {
      throw policy("ED25519_REQUIRED", "manifest has entered the Ed25519 era \u2014 refusing to append non-Ed25519 entry");
    }
    const resolved = resolveOpenSegment(dir, { cwd: dirname8(dir), key, publicKey });
    const targetPath = segmentPath(dir, resolved.name);
    mkdirSync6(dirname8(targetPath), { recursive: true });
    return withManifestLock(targetPath, () => {
      const content = existsSync8(targetPath) ? readFileSync9(targetPath, "utf8") : "";
      const rawLines = content.split("\n").filter((line) => line.trim() !== "");
      if (resolved.isNew && rawLines.length > 0) {
        throw conflict("INVALID_MANIFEST", `segment ${resolved.name} was expected to be new but already has content`);
      }
      if (!resolved.isNew && rawLines.length === 0) {
        throw conflict("INVALID_MANIFEST", `segment ${resolved.name} was expected to already be open with content but is empty or missing`);
      }
      let previous = null;
      for (const line of rawLines) {
        try {
          previous = JSON.parse(line);
        } catch {
          throw conflict("INVALID_MANIFEST", `segment ${resolved.name} contains malformed JSON`);
        }
      }
      const prevRawLine = rawLines.at(-1) ?? null;
      const entry = {
        seq: typeof previous?.seq === "number" ? previous.seq + 1 : 1,
        // `branch` (T-MANIFEST-FOREST, fourth round): the EXACT git branch
        // that minted this segment, alongside `anchor` — the non-lossy
        // identity recoverOpenSegment matches on. Mirrors
        // @adlc/gate-manifest/lib/segment-writer.mjs's identical addition.
        ...resolved.isNew ? { anchor: resolved.anchor, ...resolved.branch !== void 0 ? { branch: resolved.branch } : {} } : {},
        gate,
        ts: (/* @__PURE__ */ new Date()).toISOString(),
        ...ticketId ? { ticket: ticketId } : {},
        data,
        files: {},
        prev: prevRawLine === null ? null : sha256(prevRawLine)
      };
      if (key) {
        entry.sigVersion = 2;
        if (isEd25519PrivateKey(key)) {
          entry.sigAlg = SIG_ALG_ED25519;
          entry.sig = signEntryEd25519(key, entry);
        } else {
          entry.sig = signV2(key, entry);
        }
      }
      const descriptor = openSync9(targetPath, "a");
      try {
        writeFileSync6(descriptor, `${JSON.stringify(entry)}
`);
        fsyncSync4(descriptor);
      } finally {
        closeSync9(descriptor);
      }
      fsyncDirectory(dirname8(targetPath));
      return entry;
    });
  });
}
function recordTicketEvidence(root, {
  key,
  transactionId,
  operation,
  action = "apply",
  ticketId = null,
  ticketHash: ticketHash2 = null,
  storeHash: storeHash2,
  archiveHash = null,
  revision = process.env.ADLC_REVISION ?? null,
  gate = `ticket-${operation}`,
  bypass = false,
  storeHashBefore = null,
  ticketIds = null,
  acceptLegacyMatch = false,
  publicKey = void 0
} = {}) {
  const signingKey = validateKeyParam(key);
  const dir = join12(root, ".adlc");
  const effectivePublicKey = resolveEffectivePublicKey(dir, publicKey);
  assertEd25519KeyMatchesAdminPub(signingKey, effectivePublicKey);
  const data = {
    operation,
    action,
    transactionId,
    revision,
    ticketHash: ticketHash2,
    storeHash: storeHash2,
    ...archiveHash ? { archiveHash } : {},
    bindingScope: ticketId ? "ticket" : "store",
    ...bypass ? {
      op: operation,
      ticketId,
      // A write that moves SEVERAL tickets at once (a prune sweep) names them all:
      // store hashes prove that something changed, not what this entry authorized.
      ...ticketIds ? { ticketIds } : {},
      storeHashBefore,
      storeHashAfter: storeHash2,
      bypass: true
    } : {}
  };
  if (isSegmentedRepo(dir)) {
    return recordSegmentedTicketEvidence(dir, { gate, data, transactionId, operation, action, ticketId, ticketHash: ticketHash2, storeHash: storeHash2, archiveHash, key: signingKey, publicKey: effectivePublicKey, acceptLegacyMatch });
  }
  const path = join12(root, ".adlc/manifest.jsonl");
  return withManifestLock(path, () => {
    const content = existsSync8(path) ? readFileSync9(path, "utf8") : "";
    const lines = content.split("\n").filter((line) => line.trim());
    if (isSegmentedRepo(dir)) {
      throw conflict("MANIFEST_FROZEN", "manifest chain is frozen; this repo uses .adlc/manifest.d/ \u2014 upgrade adlc if you are seeing this locally");
    }
    let rootHasEd25519 = false;
    for (const line of lines) {
      try {
        const entry2 = JSON.parse(line);
        if (entry2?.sigAlg === SIG_ALG_ED25519) rootHasEd25519 = true;
        if (entry2.data?.transactionId === transactionId && entry2.data?.action === action) {
          if ((signingKey !== null || effectivePublicKey !== null) && !entrySigValid(signingKey, entry2, { publicKey: effectivePublicKey })) continue;
          const matches = entry2.gate === gate && (entry2.ticket ?? null) === ticketId && entry2.data.operation === operation && (entry2.data.ticketHash ?? null) === ticketHash2 && entry2.data.storeHash === storeHash2 && (entry2.data.archiveHash ?? null) === archiveHash && entry2.data.bindingScope === (ticketId ? "ticket" : "store") && auditFieldsMatch(entry2, data, acceptLegacyMatch);
          if (!matches) throw conflict("EVIDENCE_IDEMPOTENCY_CONFLICT", `transaction ${transactionId}/${action} already has different evidence`);
          return entry2;
        }
      } catch (error) {
        if (error?.code === "EVIDENCE_IDEMPOTENCY_CONFLICT") throw error;
        throw conflict("INVALID_MANIFEST", "cannot append ticket evidence to a malformed manifest");
      }
    }
    if (rootHasEd25519 && !isEd25519PrivateKey(signingKey)) {
      throw policy("ED25519_REQUIRED", "manifest has entered the Ed25519 era \u2014 refusing to append non-Ed25519 entry");
    }
    if (lines.length === 0) {
      let hasExistingSegments;
      try {
        hasExistingSegments = readForestEntries(dir).length > 0;
      } catch {
        hasExistingSegments = false;
      }
      if (hasExistingSegments) {
        throw conflict("MANIFEST_FROZEN", "refusing to create the root manifest: manifest.d/ already holds segment(s) anchored to nothing (anchor: null), legal only in a rootless forest \u2014 this usually means the activation marker (.adlc/manifest.d/.store.json) was lost or corrupted");
      }
    }
    const previous = lastLine(content);
    const prior = previous ? JSON.parse(previous) : null;
    const entry = {
      seq: typeof prior?.seq === "number" ? prior.seq + 1 : 1,
      gate,
      ts: (/* @__PURE__ */ new Date()).toISOString(),
      ...ticketId ? { ticket: ticketId } : {},
      data,
      files: {},
      prev: previous ? sha256(previous) : null
    };
    if (signingKey) {
      if (isEd25519PrivateKey(signingKey)) {
        entry.sigVersion = 2;
        entry.sigAlg = SIG_ALG_ED25519;
        entry.sig = signEntryEd25519(signingKey, entry);
      } else {
        entry.sig = sign(signingKey, entry);
      }
    }
    const descriptor = openSync9(path, "a");
    try {
      writeFileSync6(descriptor, `${JSON.stringify(entry)}
`);
      fsyncSync4(descriptor);
    } finally {
      closeSync9(descriptor);
    }
    fsyncDirectory(dirname8(path));
    return entry;
  });
}
var AUDIT_FIELDS;
var init_evidence = __esm({
  "packages/tickets/lib/evidence.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_errors();
    init_canonical();
    init_durability();
    init_manifest_lock();
    init_manifest_segments();
    init_manifest_primitives();
    init_key_contract();
    AUDIT_FIELDS = ["bypass", "op", "ticketId", "storeHashBefore", "storeHashAfter", "ticketIds"];
  }
});

// packages/tickets/lib/trust-root.mjs
import { existsSync as existsSync9, lstatSync as lstatSync7, readFileSync as readFileSync10, readdirSync as readdirSync3 } from "node:fs";
import { join as join13 } from "node:path";
function assertNotSymlink(path) {
  let stat;
  try {
    stat = lstatSync7(path);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw operational("TRUST_ROOT_PATH_UNREADABLE", `cannot determine whether ${path} holds trust-root evidence: ${error.message}`);
  }
  if (stat.isSymbolicLink()) {
    throw invalid("UNSAFE_STORE_PATH", `${path} must be a real path, not a symlink \u2014 trust-root evidence read through a link is not this repo's own`);
  }
}
function storeDeclaresRails(tickets) {
  if (!Array.isArray(tickets)) return true;
  return tickets.some((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return true;
    const rails = item.rails;
    if (rails === void 0) return false;
    if (!Array.isArray(rails)) return true;
    return rails.length > 0;
  });
}
function archiveDeclaresRails(root) {
  const directory = join13(root, ARCHIVE_DIRECTORY);
  const legacy = join13(root, LEGACY_ARCHIVE_FILE);
  assertNotSymlink(directory);
  assertNotSymlink(legacy);
  if (existsSync9(directory)) {
    let entries;
    try {
      entries = readdirSync3(directory, { withFileTypes: true });
    } catch {
      return true;
    }
    let sawMarker = false;
    for (const entry of entries) {
      if (entry.name === STORE_MARKER) {
        try {
          const marker = JSON.parse(readFileSync10(join13(directory, entry.name), "utf8"));
          if (!marker || typeof marker !== "object" || typeof marker.format !== "string") return true;
          sawMarker = true;
        } catch {
          return true;
        }
        continue;
      }
      if (entry.isSymbolicLink()) assertNotSymlink(join13(directory, entry.name));
      if (!entry.isFile()) return true;
      let parsed;
      try {
        parsed = JSON.parse(readFileSync10(join13(directory, entry.name), "utf8"));
      } catch {
        return true;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.id !== "string") return true;
      if (storeDeclaresRails([parsed])) return true;
    }
    if (!sawMarker) return true;
  }
  if (existsSync9(legacy)) {
    try {
      const parsed = JSON.parse(readFileSync10(legacy, "utf8"));
      if (storeDeclaresRails(parsed?.tickets)) return true;
    } catch {
      return true;
    }
  }
  return false;
}
function manifestRecordsBypass(root) {
  const rootManifest = join13(root, ".adlc", "manifest.jsonl");
  const segments = join13(root, ".adlc", "manifest.d");
  assertNotSymlink(rootManifest);
  assertNotSymlink(segments);
  const files = [rootManifest];
  if (existsSync9(segments)) {
    try {
      for (const entry of readdirSync3(segments, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) assertNotSymlink(join13(segments, entry.name));
        if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(join13(segments, entry.name));
      }
    } catch {
      return true;
    }
  }
  for (const file of files) {
    if (!existsSync9(file)) continue;
    let text;
    try {
      text = readFileSync10(file, "utf8");
    } catch {
      return true;
    }
    if (!text.includes('"bypass"') && !text.includes("rails-bypass")) continue;
    for (const line of text.split("\n")) {
      if (!line.includes('"bypass"') && !line.includes("rails-bypass")) continue;
      try {
        const entry = JSON.parse(line);
        if (entry?.data?.bypass === true || entry?.gate === "rails-bypass") return true;
      } catch {
        return true;
      }
    }
  }
  return false;
}
function repoDeclaresRails(root, tickets) {
  assertNotSymlink(join13(root, ".adlc"));
  return storeDeclaresRails(tickets) || archiveDeclaresRails(root) || manifestRecordsBypass(root);
}
function assertWriteIsSignable({ key, allowUnsigned = false } = {}) {
  const resolved = validateKeyParam(key);
  if (resolved !== null || allowUnsigned) return;
  throw policy(
    "MANIFEST_KEY_REQUIRED",
    "this ticket store is a frozen trust root (a ticket declares rails), so mutating it is an audited override \u2014 and ADLC_MANIFEST_KEY is not set, so the audit entry would be written UNSIGNED, proving nothing about who made the change. Refusing before the write: nothing has changed.\n  Set ADLC_MANIFEST_KEY and re-run. It is commonly kept in the MAIN checkout's gitignored .env.local, which is ABSENT from a git worktree \u2014 from a worktree, export it explicitly.\n  To record an UNSIGNED audit entry on purpose, pass --allow-unsigned."
  );
}
function assertSignableTrustRootWrite(tickets, { key, allowUnsigned = false, root = "." } = {}) {
  if (!repoDeclaresRails(root, tickets)) return false;
  assertWriteIsSignable({ key, allowUnsigned });
  return true;
}
var STORE_MARKER;
var init_trust_root = __esm({
  "packages/tickets/lib/trust-root.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_constants();
    init_errors();
    init_key_contract();
    STORE_MARKER = ".store.json";
  }
});

// packages/tickets/lib/transaction.mjs
import { existsSync as existsSync10, readFileSync as readFileSync11 } from "node:fs";
import { basename, dirname as dirname9, isAbsolute as isAbsolute2, join as join14, relative as relative2, resolve as resolve4 } from "node:path";
import { randomUUID as randomUUID4 } from "node:crypto";
function journalPath(root, path) {
  const absolute = resolve4(path);
  const rel = relative2(resolve4(root), absolute);
  return rel && rel !== ".." && !rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && !isAbsolute2(rel) ? rel : absolute;
}
function evidenceBinding(before, tickets, ticketId, beforeTicketId = null) {
  const priorId = beforeTicketId ?? ticketId;
  const desired = ticketId ? tickets.find((ticket) => ticket.id === ticketId) : null;
  const logicalTicketHash = desired ? ticketHash(desired) : null;
  return {
    beforeTicketId: priorId,
    beforeTicketHash: priorId ? before.ticketHashes[priorId] ?? (priorId === ticketId ? logicalTicketHash : null) : null,
    afterTicketHash: ticketId ? logicalTicketHash ?? before.ticketHashes[priorId] ?? null : null
  };
}
function transactionChangesAnything(before, tickets, auxiliaryOperations) {
  return storeHash(tickets) !== before.hash || auxiliaryOperations.length > 0;
}
function bypassAuditPlan(before, { operation, evidenceRequired, key, allowUnsigned, root }) {
  if (!assertSignableTrustRootWrite(before.tickets, { key, allowUnsigned, root })) return null;
  return { gate: evidenceRequired ? `ticket-${operation}` : "ticket-mutation", storeHashBefore: before.hash };
}
function applyLegacyTransaction(store, tickets, { expectedSnapshotHash, operation = "update", evidenceRequired = false, ticketId = null, beforeTicketId = null, root = ".", faultInjector = null, lock: existingLock = null, key = null, allowUnsigned = false } = {}) {
  key = validateKeyParam(key);
  validateTickets(tickets);
  const transactionId = randomUUID4();
  const lock = existingLock ?? acquireTicketLock(root, { transactionId, command: `ticket:${operation}` });
  const transactionRoot = join14(root, TRANSACTION_DIRECTORY, transactionId);
  try {
    const before = store.load();
    if (expectedSnapshotHash && before.hash !== expectedSnapshotHash) throw conflict("STALE_SNAPSHOT", `expected ${expectedSnapshotHash}, found ${before.hash}`);
    const bypassAudit = transactionChangesAnything(before, tickets, []) ? bypassAuditPlan(before, { operation, evidenceRequired, key, allowUnsigned, root }) : null;
    const target = resolve4(store.path);
    const recordedTarget = journalPath(root, target);
    const stage = join14(transactionRoot, "stage", basename(store.path));
    const backup = join14(transactionRoot, "backup", basename(store.path));
    durableMkdir(dirname9(stage));
    durableMkdir(dirname9(backup));
    durableWrite(stage, prettyCanonicalJson({ tickets }));
    durableCopy(target, backup);
    const afterHash = storeHash(tickets);
    const binding = evidenceBinding(before, tickets, ticketId, beforeTicketId);
    const journal = {
      version: 1,
      id: transactionId,
      operation,
      state: "prepared",
      beforeHash: before.hash,
      afterHash,
      evidenceRequired,
      bypassAudit: bypassAudit !== null,
      ticketId,
      ...binding,
      storePath: recordedTarget,
      operations: [{
        role: "legacy-store",
        action: "write",
        filename: recordedTarget,
        target: recordedTarget,
        stage: relative2(root, stage),
        backup: relative2(root, backup),
        beforeHash: fileHash(backup),
        afterHash: fileHash(stage)
      }]
    };
    durableWrite(join14(transactionRoot, "journal.json"), `${JSON.stringify(journal, null, 2)}
`);
    faultInjector?.("journal-prepared", { transactionId, operations: 1 });
    const temporary = `${target}.txn-${transactionId}`;
    durableCopy(stage, temporary);
    durableRename(temporary, target);
    faultInjector?.("operation-applied:1", { transactionId, operation: journal.operations[0] });
    const after = store.load();
    if (after.hash !== afterHash) throw invalid("TRANSACTION_VERIFY_FAILED", `transaction produced ${after.hash}, expected ${afterHash}`);
    if (evidenceRequired || bypassAudit) recordTicketEvidence(root, {
      key,
      transactionId,
      operation,
      ticketId,
      ticketHash: journal.afterTicketHash,
      storeHash: after.hash,
      ...bypassAudit ? { gate: bypassAudit.gate, bypass: true, storeHashBefore: bypassAudit.storeHashBefore } : {}
    });
    journal.state = "complete";
    durableWrite(join14(transactionRoot, "journal.json"), `${JSON.stringify(journal, null, 2)}
`);
    durableRemove(transactionRoot, { recursive: true, force: true });
    return after;
  } catch (error) {
    if (!existsSync10(join14(transactionRoot, "journal.json")) && existsSync10(transactionRoot)) durableRemove(transactionRoot, { recursive: true, force: true });
    throw error;
  } finally {
    if (!existingLock) releaseTicketLock(lock);
  }
}
var fileHash;
var init_transaction = __esm({
  "packages/tickets/lib/transaction.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_constants();
    init_canonical();
    init_errors();
    init_filename();
    init_lock();
    init_schema();
    init_evidence();
    init_durability();
    init_key_contract();
    init_trust_root();
    fileHash = (path) => sha256(readFileSync11(path));
  }
});

// packages/tickets/lib/stores/legacy.mjs
import { existsSync as existsSync11, lstatSync as lstatSync8, readFileSync as readFileSync12 } from "node:fs";
import { basename as basename2, dirname as dirname10 } from "node:path";
function repositoryRootFor(path, explicit) {
  if (explicit !== null && explicit !== void 0) return explicit;
  const parent = dirname10(path);
  if (basename2(path) === basename2(LEGACY_FILE) && basename2(parent) === dirname10(LEGACY_FILE)) {
    return dirname10(parent);
  }
  throw invalid(
    "AMBIGUOUS_STORE_ROOT",
    `cannot infer which repository governs ${path}: it is not the canonical <root>/${LEGACY_FILE} layout, so the trust-root evidence (archive, manifest, recorded overrides) would be read from the wrong directory and a frozen store could be written keylessly. Pass an explicit { root }.`
  );
}
var LegacyTicketStore;
var init_legacy = __esm({
  "packages/tickets/lib/stores/legacy.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_transaction();
    init_constants();
    init_errors();
    init_schema();
    init_snapshot();
    LegacyTicketStore = class {
      constructor(path = LEGACY_FILE) {
        this.path = path;
      }
      exists() {
        return existsSync11(this.path);
      }
      /**
       * `root` is where the trust-root evidence is read from — the archive, the manifest,
       * and the recorded overrides that decide whether this store is frozen. It is
       * INFERRED only for the canonical `<root>/.adlc/tickets.json` layout, which keeps
       * the 1.x one-argument call working; anywhere else it must be passed, because
       * guessing wrong is not a cosmetic error (see repositoryRootFor).
       */
      write(tickets, { key = null, allowUnsigned = false, root = null } = {}) {
        return applyLegacyTransaction(this, tickets, {
          root: repositoryRootFor(this.path, root),
          operation: "update",
          key,
          allowUnsigned
        });
      }
      load() {
        if (!this.exists()) throw operational("STORE_NOT_FOUND", `tickets file not found: ${this.path}`);
        const stat = lstatSync8(this.path);
        if (stat.isSymbolicLink() || !stat.isFile()) throw invalid("UNSAFE_STORE_PATH", `${this.path} must be a regular file`);
        const parentStat = lstatSync8(dirname10(this.path));
        if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) throw invalid("UNSAFE_STORE_PATH", `${dirname10(this.path)} must be a real directory`);
        let parsed;
        try {
          parsed = JSON.parse(readFileSync12(this.path, "utf8"));
        } catch (error) {
          throw invalid("INVALID_JSON", `invalid JSON in ${this.path}: ${error.message}`);
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !Array.isArray(parsed.tickets)) {
          throw invalid("INVALID_ENVELOPE", `${this.path} must contain { "tickets": [...] }`);
        }
        validateTickets(parsed.tickets);
        return new TicketSnapshot({ backend: "legacy", formatVersion: 0, tickets: parsed.tickets });
      }
    };
  }
});

// packages/tickets/lib/store.mjs
import { existsSync as existsSync12, lstatSync as lstatSync9, readdirSync as readdirSync4 } from "node:fs";
import { isAbsolute as isAbsolute3, join as join15, resolve as resolve5 } from "node:path";
function pendingTransactions(root = ".") {
  const path = join15(root, TRANSACTION_DIRECTORY);
  if (!existsSync12(path)) return [];
  const stat = lstatSync9(path);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw conflict("RECOVERY_REQUIRED", `${path} is not a safe transaction directory`);
  return readdirSync4(path).filter((entry) => !entry.startsWith(".")).sort();
}
function resolveStoreOverride({ root = ".", ticketStore, legacyTickets, env = process.env } = {}) {
  const modern = ticketStore ?? env.ADLC_TICKET_STORE;
  const legacy = legacyTickets ?? env.ADLC_TICKETS;
  if (modern && legacy && resolve5(rooted(root, modern)) !== resolve5(rooted(root, legacy))) {
    throw conflict("CONFLICTING_STORE_OVERRIDE", "ADLC_TICKET_STORE/--ticket-store conflicts with ADLC_TICKETS/--tickets");
  }
  return modern ?? legacy ?? null;
}
function detectTicketStore(options = {}) {
  const { root = ".", allowRecovery = false } = options;
  if (!allowRecovery) {
    const pending = pendingTransactions(root);
    if (pending.length) throw conflict("RECOVERY_REQUIRED", `unfinished ticket transaction(s): ${pending.join(", ")}`);
  }
  const override = resolveStoreOverride(options);
  if (override) {
    const path = rooted(root, override);
    if (path.endsWith(".json")) return new LegacyTicketStore(path);
    return new DirectoryTicketStore(path);
  }
  const legacy = new LegacyTicketStore(join15(root, LEGACY_FILE));
  const directory = new DirectoryTicketStore(join15(root, ACTIVE_DIRECTORY));
  if (legacy.exists() && directory.exists()) throw conflict("AMBIGUOUS_STORE", "both .adlc/tickets.json and .adlc/tickets/ exist; complete or roll back migration");
  if (directory.exists()) return directory;
  if (legacy.exists()) return legacy;
  throw operational("STORE_NOT_FOUND", `no ticket store found under ${resolve5(root)}`);
}
var rooted;
var init_store = __esm({
  "packages/tickets/lib/store.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_constants();
    init_errors();
    init_directory();
    init_legacy();
    rooted = (root, path) => isAbsolute3(path) ? path : join15(root, path);
  }
});

// packages/tickets/lib/generated-glob-match.mjs
var SLASH;
var init_generated_glob_match = __esm({
  "packages/tickets/lib/generated-glob-match.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    SLASH = "/".charCodeAt(0);
  }
});

// packages/tickets/lib/manifest-rails.mjs
var MANIFEST_BASENAMES;
var init_manifest_rails = __esm({
  "packages/tickets/lib/manifest-rails.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_generated_glob_match();
    MANIFEST_BASENAMES = Object.freeze(["package.json", "plugin.json", "marketplace.json"]);
  }
});

// packages/tickets/lib/rail-existence.mjs
var GIT_MAX_BUFFER2;
var init_rail_existence = __esm({
  "packages/tickets/lib/rail-existence.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_generated_glob_match();
    GIT_MAX_BUFFER2 = 256 * 1024 * 1024;
  }
});

// packages/tickets/lib/service.mjs
var init_service = __esm({
  "packages/tickets/lib/service.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_canonical();
    init_constants();
    init_errors();
    init_filename();
    init_ids();
    init_snapshot();
    init_directory();
    init_legacy();
    init_transaction();
    init_schema();
    init_manifest_rails();
    init_rail_existence();
  }
});

// packages/tickets/lib/archive.mjs
var init_archive = __esm({
  "packages/tickets/lib/archive.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_constants();
    init_canonical();
    init_errors();
    init_filename();
    init_lock();
    init_directory();
    init_transaction();
    init_durability();
    init_key_contract();
    init_trust_root();
  }
});

// packages/tickets/lib/migrate.mjs
var init_migrate = __esm({
  "packages/tickets/lib/migrate.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_constants();
    init_canonical();
    init_errors();
    init_filename();
    init_lock();
    init_directory();
    init_legacy();
    init_evidence();
    init_schema();
    init_durability();
    init_key_contract();
    init_trust_root();
  }
});

// packages/tickets/lib/doctor.mjs
var init_doctor = __esm({
  "packages/tickets/lib/doctor.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_constants();
    init_lock();
    init_pointer();
    init_store();
    init_directory();
    init_manifest_segments();
    init_key_contract();
  }
});

// packages/tickets/lib/provenance.mjs
var init_provenance = __esm({
  "packages/tickets/lib/provenance.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_pointer();
    init_errors();
  }
});

// packages/tickets/lib/pointer-write.mjs
var init_pointer_write = __esm({
  "packages/tickets/lib/pointer-write.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_pointer();
  }
});

// packages/tickets/lib/rail-index.mjs
var MAX_INDEX_BYTES;
var init_rail_index = __esm({
  "packages/tickets/lib/rail-index.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_canonical();
    init_durability();
    init_key_contract();
    init_manifest_primitives();
    init_pointer();
    init_store();
    init_directory();
    MAX_INDEX_BYTES = 1024 * 1024;
  }
});

// packages/tickets/lib/prompt.mjs
import { createInterface } from "node:readline/promises";
var init_prompt = __esm({
  "packages/tickets/lib/prompt.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_store();
    init_legacy();
    init_migrate();
  }
});

// packages/tickets/lib/manifest-compact-deps.mjs
var init_manifest_compact_deps = __esm({
  "packages/tickets/lib/manifest-compact-deps.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_errors();
    init_manifest_compaction_verify();
    init_manifest_primitives();
  }
});

// packages/tickets/lib/manifest-compact-plan.mjs
var LINE1_BUDGET_BYTES;
var init_manifest_compact_plan = __esm({
  "packages/tickets/lib/manifest-compact-plan.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_canonical();
    init_errors();
    init_manifest_compaction_verify();
    init_manifest_primitives();
    LINE1_BUDGET_BYTES = 48 * 1024;
  }
});

// packages/tickets/lib/manifest-compact.mjs
var init_manifest_compact = __esm({
  "packages/tickets/lib/manifest-compact.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_canonical();
    init_durability();
    init_errors();
    init_key_contract();
    init_manifest_lock();
    init_manifest_primitives();
    init_manifest_compact_deps();
    init_manifest_compact_plan();
  }
});

// packages/tickets/lib/stores/git-tree.mjs
var MAX_BUFFER;
var init_git_tree = __esm({
  "packages/tickets/lib/stores/git-tree.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_constants();
    init_canonical();
    init_errors();
    init_filename();
    init_schema();
    init_snapshot();
    MAX_BUFFER = 64 * 1024 * 1024;
  }
});

// packages/tickets/index.mjs
var init_tickets = __esm({
  "packages/tickets/index.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_constants();
    init_errors();
    init_canonical();
    init_ids();
    init_filename();
    init_schema();
    init_help();
    init_edit();
    init_snapshot();
    init_store();
    init_lock();
    init_durability();
    init_transaction();
    init_service();
    init_manifest_rails();
    init_trust_root();
    init_archive();
    init_migrate();
    init_doctor();
    init_provenance();
    init_pointer();
    init_pointer_write();
    init_rail_index();
    init_prompt();
    init_evidence();
    init_manifest_segments();
    init_manifest_compact();
    init_legacy();
    init_directory();
    init_git_tree();
    init_key_contract();
  }
});

// packages/core/lib/glob.mjs
function globMatch2(pattern, path) {
  const tokens = pattern.split(/(\*\*\/|\*\*|\*)/).filter((part) => part !== "");
  let reach = new Uint8Array(path.length + 1);
  const end = reach.length - 1;
  reach[0] = 1;
  for (const token of tokens) {
    const next = new Uint8Array(reach.length);
    if (token === "**") {
      let open = false;
      for (let i = 0; i <= end; i++) {
        if (reach[i]) open = true;
        if (open) next[i] = 1;
      }
    } else if (token === "**/") {
      let open = false;
      for (let i = 0; i <= end; i++) {
        if (reach[i]) {
          next[i] = 1;
          open = true;
        }
        if (open && i < end && path.charCodeAt(i) === SLASH2) next[i + 1] = 1;
      }
    } else if (token === "*") {
      let open = false;
      for (let i = 0; i <= end; i++) {
        if (reach[i]) open = true;
        if (open) next[i] = 1;
        if (i < end && path.charCodeAt(i) === SLASH2) open = false;
      }
    } else {
      for (let i = 0; i + token.length <= end; i++) {
        if (reach[i] && path.startsWith(token, i)) next[i + token.length] = 1;
      }
    }
    reach = next;
  }
  return reach[end] === 1;
}
var SLASH2;
var init_glob = __esm({
  "packages/core/lib/glob.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    SLASH2 = "/".charCodeAt(0);
  }
});

// packages/core/lib/tickets.mjs
import { existsSync as existsSync13, lstatSync as lstatSync10 } from "node:fs";
import { dirname as dirname11, isAbsolute as isAbsolute4, join as join16 } from "node:path";
function ticketStoreExists(root = ".", override = null) {
  if (override) return existsSync13(isAbsolute4(override) ? override : join16(root, override));
  return existsSync13(join16(root, ".adlc/tickets.json")) || existsSync13(join16(root, ".adlc/tickets/.store.json"));
}
function loadTickets(path = TICKETS_PATH) {
  try {
    const directoryPath = join16(dirname11(path), "tickets");
    const store = existsSync13(path) ? lstatSync10(path).isDirectory() ? new DirectoryTicketStore(path) : new LegacyTicketStore(path) : existsSync13(directoryPath) ? new DirectoryTicketStore(directoryPath) : null;
    if (!store) return { tickets: [], snapshot: null, errors: [`tickets file not found: ${path}`] };
    const snapshot = store.load();
    return { tickets: snapshot.mutableTickets(), snapshot, errors: [] };
  } catch (err) {
    return { tickets: [], snapshot: null, errors: Array.isArray(err.details) ? [...err.details] : [err.message] };
  }
}
var TICKETS_PATH, TICKET_TRUST_ROOT_RAILS, MANIFEST_TRUST_ROOT_RAILS;
var init_tickets2 = __esm({
  "packages/core/lib/tickets.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_tickets();
    init_glob();
    TICKETS_PATH = ".adlc/tickets.json";
    TICKET_TRUST_ROOT_RAILS = Object.freeze([
      ".adlc/tickets.json",
      ".adlc/tickets/.store.json",
      ".adlc/tickets/**",
      ".adlc/current-ticket.json",
      ".adlc/manifest.d/**",
      ".adlc/admin.pub",
      ".adlc/config.json",
      ".gitattributes"
    ]);
    MANIFEST_TRUST_ROOT_RAILS = Object.freeze([
      ".adlc/manifest.jsonl",
      ".adlc/manifest.d/**"
    ]);
  }
});

// packages/core/lib/revision.mjs
var GIT_MAX_BUFFER3, NULL_OBJECT;
var init_revision = __esm({
  "packages/core/lib/revision.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_git();
    GIT_MAX_BUFFER3 = 64 * 1024 * 1024;
    NULL_OBJECT = "0".repeat(40);
  }
});

// packages/core/lib/generated-glob-match.mjs
var SLASH3;
var init_generated_glob_match2 = __esm({
  "packages/core/lib/generated-glob-match.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    SLASH3 = "/".charCodeAt(0);
  }
});

// packages/core/lib/risk-tier.mjs
var RISK_TIER_PATTERNS;
var init_risk_tier = __esm({
  "packages/core/lib/risk-tier.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_generated_glob_match2();
    RISK_TIER_PATTERNS = Object.freeze({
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
  }
});

// packages/core/lib/scaffold-hygiene.mjs
var init_scaffold_hygiene = __esm({
  "packages/core/lib/scaffold-hygiene.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_tickets();
  }
});

// packages/core/lib/prosecutor.mjs
var LENSES, VERIFIER, ALL_AGENTS;
var init_prosecutor = __esm({
  "packages/core/lib/prosecutor.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_ledger();
    LENSES = [
      { key: "correctness", agent: "prosecutor-correctness", focus: "logic errors, broken invariants, wrong results" },
      { key: "security", agent: "prosecutor-security", focus: "auth/trust boundaries, injection, secrets, unsafe data flow" },
      { key: "contract", agent: "prosecutor-contract", focus: "API/schema/type conformance against the declared contract" },
      { key: "diff", agent: "prosecutor-diff", focus: "spec-vs-implementation divergence; unstated behavior changes" },
      { key: "tests", agent: "prosecutor-tests", focus: "hollow/mock-only tests; are the new tests load-bearing?" }
    ];
    VERIFIER = { key: "verifier", agent: "prosecutor-verifier", focus: "reproduce/refute a finding" };
    ALL_AGENTS = [...LENSES.map((l) => l.agent), VERIFIER.agent];
  }
});

// packages/core/lib/markdown.mjs
var init_markdown = __esm({
  "packages/core/lib/markdown.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
  }
});

// packages/core/lib/shell-quotes.mjs
function isWordSeparator(ch) {
  return ch === " " || ch === "	" || ch === "\n" || ch === ";" || ch === "&" || ch === "|" || ch === "<" || ch === ">" || ch === "(" || ch === ")";
}
function isCommentBoundary(ch) {
  return ch === " " || ch === "	" || ch === "\n" || ch === ";" || ch === "&" || ch === "|";
}
function skipLineContinuations(s, i) {
  let p = i;
  while (s[p] === "\\" && s[p + 1] === "\n") p += 2;
  return p;
}
function scanBacktickSpan(s, start, stripContinuations = false) {
  let out = "", chunkStart = start, hadLineContinuation = false;
  for (let i = start + 1; i < s.length; i += 1) {
    if (s[i] === "\\") {
      if (stripContinuations && s[i + 1] === "\n") {
        out += s.slice(chunkStart, i);
        hadLineContinuation = true;
        i += 1;
        chunkStart = i + 1;
        continue;
      }
      i += 1;
      continue;
    }
    if (s[i] === "`") {
      const end = i + 1;
      const text2 = stripContinuations ? hadLineContinuation ? out + s.slice(chunkStart, end) : s.slice(start, end) : "";
      return { end, closed: true, text: text2, hadLineContinuation, opaque: true };
    }
  }
  const text = stripContinuations ? hadLineContinuation ? out + s.slice(chunkStart, s.length) : s.slice(start, s.length) : "";
  return { end: s.length, closed: false, text, hadLineContinuation, opaque: true };
}
function scanDoubleQuotedSubst(s, start, stripContinuations = false) {
  const c0 = s[start];
  if (c0 === "`") return scanBacktickSpan(s, start, stripContinuations);
  if (c0 !== "$") return null;
  const openPos = stripContinuations ? skipLineContinuations(s, start + 1) : start + 1;
  const opener = s[openPos];
  if (opener !== "(" && opener !== "{") return null;
  let out = "", chunkStart = start, hadLineContinuation = false;
  if (openPos > start + 1) {
    out += "$";
    hadLineContinuation = true;
    chunkStart = openPos;
  }
  let opaque = opener === "(";
  const buildResult = (endPos, closed) => {
    const end = Math.min(endPos, s.length);
    const text = stripContinuations ? hadLineContinuation ? out + s.slice(chunkStart, end) : s.slice(start, end) : "";
    return { end, closed, text, hadLineContinuation, opaque: opaque || !closed };
  };
  if (opener === "(" && s[skipLineContinuations(s, openPos + 1)] === "#") return buildResult(s.length, false);
  const frames = [opener === "(" ? F_CMDSUB | B_WORD_START : F_PARAM | B_DQ_PARAM];
  let i = openPos + 1;
  while (i < s.length && frames.length > 0) {
    const topIdx = frames.length - 1;
    const f = frames[topIdx];
    const kind = f & KIND_MASK;
    const c = s[i];
    if (kind === F_SQ) {
      if (c === "'") frames.pop();
      i += 1;
      continue;
    }
    if (kind === F_ANSIC) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "'") frames.pop();
      i += 1;
      continue;
    }
    if (kind === F_BT) {
      if (c === "\\") {
        if (isLineCont(s, i)) return buildResult(s.length, false);
        i += 2;
        continue;
      }
      if (c === "`") frames.pop();
      i += 1;
      continue;
    }
    if (kind === F_DQ) {
      if (c === "\\") {
        if (stripContinuations && s[i + 1] === "\n") {
          out += s.slice(chunkStart, i);
          hadLineContinuation = true;
          i += 2;
          chunkStart = i;
          continue;
        }
        i += 2;
        continue;
      }
      if (c === '"') {
        frames.pop();
        i += 1;
        continue;
      }
      if (c === "`") {
        opaque = true;
        frames.push(F_BT);
        i += 1;
        continue;
      }
      if (c === "$") {
        const p = stripContinuations ? skipLineContinuations(s, i + 1) : i + 1;
        if (s[p] === "(" || s[p] === "{") {
          if (p > i + 1) {
            out += s.slice(chunkStart, i + 1);
            hadLineContinuation = true;
            chunkStart = p;
          }
          opaque = true;
          if (s[p] === "(" && s[skipLineContinuations(s, p + 1)] === "#") return buildResult(s.length, false);
          frames.push(s[p] === "(" ? F_CMDSUB | B_WORD_START : F_PARAM | B_DQ_PARAM);
          i = p + 1;
          continue;
        }
      }
      i += 1;
      continue;
    }
    if (kind === F_PARAM) {
      if (c === "\\") {
        if (isLineCont(s, i)) return buildResult(s.length, false);
        opaque = true;
        i += 2;
        continue;
      }
      if (c === "}") {
        frames.pop();
        i += 1;
        continue;
      }
      if (c === "\n") {
        opaque = true;
        i += 1;
        continue;
      }
      if (c === "'") {
        if ((f & B_DQ_PARAM) !== 0) return buildResult(s.length, false);
        opaque = true;
        frames.push(F_SQ);
        i += 1;
        continue;
      }
      if (c === '"' || c === "`") {
        opaque = true;
        frames.push(c === '"' ? F_DQ : F_BT);
        i += 1;
        continue;
      }
      if (c === "$") {
        opaque = true;
        const next = s[i + 1];
        if (next === "'") {
          if ((f & B_DQ_PARAM) !== 0) return buildResult(s.length, false);
          frames.push(F_ANSIC);
          i += 2;
          continue;
        }
        if (next === "(" || next === "{") {
          if (next === "(" && s[skipLineContinuations(s, i + 2)] === "#") return buildResult(s.length, false);
          frames.push(next === "(" ? F_CMDSUB | B_WORD_START | f & B_EXTGLOB : F_PARAM | f & (B_DQ_PARAM | B_EXTGLOB));
          i += 2;
          continue;
        }
      }
      i += 1;
      continue;
    }
    if (c === "\\") {
      if (isLineCont(s, i)) return buildResult(s.length, false);
      frames[topIdx] = f & ~B_WORD_START;
      i += 2;
      continue;
    }
    if (c === "#") {
      if ((f & B_EXTGLOB) !== 0) return buildResult(s.length, false);
      if ((f & B_WORD_START) !== 0) {
        const nl = s.indexOf("\n", i + 1);
        i = nl === -1 ? s.length : nl;
        continue;
      }
    }
    if (c === "'" || c === '"' || c === "`") {
      frames[topIdx] = f & ~B_WORD_START;
      frames.push(c === "'" ? F_SQ : c === '"' ? F_DQ : F_BT);
      i += 1;
      continue;
    }
    if (c === "$") {
      const next = s[i + 1];
      frames[topIdx] = f & ~B_WORD_START;
      if (next === "(" || next === "{" || next === "'") {
        if (next === "(" && s[skipLineContinuations(s, i + 2)] === "#") return buildResult(s.length, false);
        frames.push(next === "(" ? F_CMDSUB | B_WORD_START | f & B_EXTGLOB : next === "{" ? F_PARAM | f & B_EXTGLOB : F_ANSIC);
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (c === "<" && s[i + 1] === "<") {
      if (s[i + 2] === "<") {
        frames[topIdx] = f & ~B_WORD_START;
        i += 3;
        continue;
      }
      return buildResult(s.length, false);
    }
    if (c === "(") {
      if (s[skipLineContinuations(s, i + 1)] === "#") return buildResult(s.length, false);
      const prev = s[i - 1];
      const isExt = (f & B_EXTGLOB) !== 0 || prev === "@" || prev === "+" || prev === "*" || prev === "?" || prev === "!";
      frames[topIdx] = f & ~B_WORD_START;
      frames.push(F_PAREN | (isExt ? B_EXTGLOB : B_WORD_START));
      i += 1;
      continue;
    }
    if (c === ")") {
      frames.pop();
      const pIdx = frames.length - 1;
      const pKind = pIdx >= 0 ? frames[pIdx] & KIND_MASK : -1;
      if (pKind !== -1 && pKind !== F_DQ && s[skipLineContinuations(s, i + 1)] === "#") {
        return buildResult(s.length, false);
      }
      if (pKind === F_CMDSUB || pKind === F_PAREN) frames[pIdx] &= ~B_WORD_START;
      i += 1;
      continue;
    }
    if (c === "c" && !isIdentChar(s[i - 1]) && s.startsWith("case", i) && !isIdentChar(s[i + 4])) return buildResult(s.length, false);
    frames[topIdx] = isCommentBoundary(c) ? f | B_WORD_START : f & ~B_WORD_START;
    i += 1;
  }
  return buildResult(i, frames.length === 0);
}
function createCommentState() {
  return { atWordStart: true, prevChar: "", extglobDepth: 0 };
}
function resetCommentLine(st) {
  st.atWordStart = true;
  st.prevChar = "\n";
}
function markCommentWordChar(st, ch = "a") {
  st.atWordStart = false;
  st.prevChar = ch;
}
function markCommentWord(st, s, start, end) {
  if (end <= start) return;
  st.atWordStart = false;
  st.prevChar = s[end - 1];
}
function stepCommentChar(st, c, s, i) {
  if (c === "#") {
    if (st.extglobDepth > 0) return "fail-closed";
    st.atWordStart = false;
    st.prevChar = "#";
    return "ok";
  }
  if (c === "(") {
    if (st.extglobDepth > 0 || st.prevChar === "@" || st.prevChar === "+" || st.prevChar === "*" || st.prevChar === "?" || st.prevChar === "!") {
      st.extglobDepth += 1;
    }
    st.atWordStart = false;
    st.prevChar = "(";
    if (s[skipLineContinuations(s, i + 1)] === "#") return "fail-closed";
    return "ok";
  }
  if (c === ")") {
    if (st.extglobDepth > 0) st.extglobDepth -= 1;
    st.atWordStart = false;
    st.prevChar = ")";
    if (s[skipLineContinuations(s, i + 1)] === "#") return "fail-closed";
    return "ok";
  }
  if (c === "\n") {
    resetCommentLine(st);
    return "ok";
  }
  st.atWordStart = isCommentBoundary(c);
  st.prevChar = c;
  return "ok";
}
var F_SQ, F_ANSIC, F_BT, F_DQ, F_PARAM, F_CMDSUB, F_PAREN, KIND_MASK, B_WORD_START, B_DQ_PARAM, B_EXTGLOB, isIdentChar, isLineCont;
var init_shell_quotes = __esm({
  "packages/core/lib/shell-quotes.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    F_SQ = 0;
    F_ANSIC = 1;
    F_BT = 2;
    F_DQ = 3;
    F_PARAM = 4;
    F_CMDSUB = 5;
    F_PAREN = 6;
    KIND_MASK = 7;
    B_WORD_START = 1 << 3;
    B_DQ_PARAM = 1 << 4;
    B_EXTGLOB = 1 << 5;
    isIdentChar = (ch) => ch >= "a" && ch <= "z" || ch >= "A" && ch <= "Z" || ch >= "0" && ch <= "9" || ch === "_";
    isLineCont = (s, i) => s[i + 1] === "\n" || s[i + 1] === "\r" && s[i + 2] === "\n";
  }
});

// packages/core/lib/shell-expansions.mjs
function hasClosingBracket(s, openIdx, memo = null) {
  if (memo && openIdx < memo.noCloseBracketUntil) return false;
  let inner = 0;
  let quote = null;
  for (let j = openIdx + 1; j < s.length; j += 1) {
    const ch = s[j];
    if (quote !== null) {
      if ((quote === '"' || quote === "$'") && ch === "\\") {
        j += 1;
        inner += 1;
        continue;
      }
      if (quote === '"' && (ch === "$" || ch === "`")) {
        const sub = scanDoubleQuotedSubst(s, j, false);
        if (sub) {
          j = sub.end - 1;
          inner += 1;
          continue;
        }
      }
      if (ch === (quote === "$'" ? "'" : quote)) {
        quote = null;
        continue;
      }
      inner += 1;
      continue;
    }
    if (ch === "\n") {
      if (memo && j > memo.noCloseBracketUntil) memo.noCloseBracketUntil = j;
      return false;
    }
    if (ch === "\\") {
      j += 1;
      inner += 1;
      continue;
    }
    if (ch === "$" && s[j + 1] === "'") {
      quote = "$'";
      j += 1;
      inner += 1;
      continue;
    }
    if (ch === "`") {
      j = scanBacktickSpan(s, j, false).end - 1;
      inner += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "]" && inner > 0) return true;
    inner += 1;
  }
  if (memo && s.length > memo.noCloseBracketUntil) memo.noCloseBracketUntil = s.length;
  return false;
}
function hasAnyBraceExpansion(s, startIdx = 0) {
  const stack = [];
  let quote = null;
  for (let j = startIdx; j < s.length; j += 1) {
    const ch = s[j];
    if (quote !== null) {
      if ((quote === '"' || quote === "$'") && ch === "\\") {
        j += 1;
        continue;
      }
      if (quote === '"' && (ch === "$" || ch === "`")) {
        const sub = scanDoubleQuotedSubst(s, j, false);
        if (sub) {
          j = sub.end - 1;
          continue;
        }
      }
      if (ch === (quote === "$'" ? "'" : quote)) quote = null;
      continue;
    }
    if (ch === "\n") {
      stack.length = 0;
      continue;
    }
    if (ch === "\\") {
      j += 1;
      continue;
    }
    if (ch === "$" && s[j + 1] === "'") {
      quote = "$'";
      j += 1;
      continue;
    }
    if (ch === "`") {
      j = scanBacktickSpan(s, j, false).end - 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "{") {
      stack.push(false);
      continue;
    }
    if (ch === "}") {
      if (stack.length > 0 && stack.pop()) return true;
      continue;
    }
    if (stack.length > 0 && (ch === "," || ch === "." && s[j + 1] === ".")) stack[stack.length - 1] = true;
  }
  return false;
}
function hasUnquotedHeredocExpansion(body) {
  for (let k = 0; k < body.length; k += 1) {
    const ch = body[k];
    if (ch === "\\") {
      k += 1;
      continue;
    }
    if (ch === "`") return true;
    if (ch === "$") {
      const next = body[k + 1];
      if (next === "(" || next === "{" || next === "[" || next !== void 0 && EXPANSION_DOLLAR_NEXT.test(next)) {
        return true;
      }
    }
  }
  return false;
}
function endsWithOddBackslashes(line) {
  let count = 0;
  for (let p = line.length - 1; p >= 0 && line[p] === "\\"; p -= 1) count += 1;
  return (count & 1) === 1;
}
function stripUnquotedLineContinuations(text) {
  const s = String(text ?? "");
  let out = "";
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === "\\") {
      if (s[i + 1] === "\n") {
        i += 1;
        continue;
      }
      out += s[i] + (s[i + 1] ?? "");
      i += 1;
      continue;
    }
    out += s[i];
  }
  return out;
}
function consumeHeredocBody(s, startIdx, { delim, stripTabs, quoted }) {
  const bodyLines = [];
  const contParts = [];
  let idx = startIdx, inCont = false, matched = false, hasOpaqueSyntax = false, hasExpansion = false;
  while (idx < s.length) {
    const nlIdx = s.indexOf("\n", idx);
    const rawLine = s.slice(idx, nlIdx === -1 ? s.length : nlIdx);
    idx = nlIdx === -1 ? s.length : nlIdx + 1;
    const part = stripTabs && contParts.length === 0 ? rawLine.replace(/^\t+/, "") : rawLine;
    if (!quoted && nlIdx !== -1 && endsWithOddBackslashes(rawLine)) {
      hasOpaqueSyntax = true;
      inCont = true;
      if (part.length > 1) contParts.push(part.slice(0, -1));
      bodyLines.push(rawLine);
      continue;
    }
    const hadCont = inCont;
    const checkLine = hadCont ? `${contParts.join("")}${part}` : part;
    contParts.length = 0;
    inCont = false;
    if (checkLine === delim) {
      if (hadCont) return { idx, matched: false, failedClosed: true, hasOpaqueSyntax: true, hasExpansion: true };
      matched = true;
      break;
    }
    if (hadCont && (stripTabs ? rawLine.replace(/^\t+/, "") : rawLine) === delim) {
      return { idx, matched: false, failedClosed: true, hasOpaqueSyntax: true, hasExpansion: true };
    }
    if (!quoted) bodyLines.push(rawLine);
  }
  if (!quoted && bodyLines.length > 0) {
    if (hasUnquotedHeredocExpansion(stripUnquotedLineContinuations(bodyLines.join("\n")))) hasExpansion = true;
  }
  return { idx, matched, failedClosed: false, hasOpaqueSyntax, hasExpansion };
}
function hasAnyVarFdRedirect(line, startIdx = 0) {
  const stack = [];
  let quote = null;
  for (let j = startIdx; j < line.length; j += 1) {
    const ch = line[j];
    if (quote !== null) {
      if ((quote === '"' || quote === "$'") && ch === "\\") {
        j += 1;
        continue;
      }
      if (quote === '"' && (ch === "$" || ch === "`")) {
        const sub = scanDoubleQuotedSubst(line, j, false);
        if (sub) {
          j = sub.end - 1;
          continue;
        }
      }
      if (ch === (quote === "$'" ? "'" : quote)) quote = null;
      continue;
    }
    if (ch === "\\") {
      j += 1;
      continue;
    }
    if (ch === "$" && line[j + 1] === "'") {
      quote = "$'";
      j += 1;
      continue;
    }
    if (ch === "`") {
      j = scanBacktickSpan(line, j, false).end - 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "{") {
      let k = j + 1;
      const c0 = line.charCodeAt(k);
      if (c0 >= 65 && c0 <= 90 || c0 >= 97 && c0 <= 122 || c0 === 95) {
        k += 1;
        while (k < line.length) {
          const code = line.charCodeAt(k);
          if (code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || code === 95) k += 1;
          else break;
        }
        if (line[k] === "}" && (line[k + 1] === "<" || line[k + 1] === ">")) return true;
        if (line[k] === "[") {
          stack.push(true);
          j = k;
          continue;
        }
        j = k - 1;
      }
      continue;
    }
    if (ch === "[") {
      stack.push(false);
      continue;
    }
    if (ch === "]" && stack.length > 0 && stack.pop()) {
      if (line[j + 1] === "}" && (line[j + 2] === "<" || line[j + 2] === ">")) return true;
    }
  }
  return false;
}
function isUnsafeHeredocDelim(rawDelim, line, nextIndex) {
  if (rawDelim.length === 0) return true;
  const nextCh = line[nextIndex];
  if (nextCh === "(" || (nextCh === "<" || nextCh === ">") && line[nextIndex + 1] === "(") return true;
  return rawDelim.includes("$'") || rawDelim.includes('$"') || rawDelim.includes("$(") || rawDelim.includes("${") || rawDelim.includes("$[") || rawDelim.includes("`");
}
function isPrecededByFor(line, pos) {
  let p = pos - 1;
  while (p >= 0 && (line[p] === " " || line[p] === "	")) p -= 1;
  if (p < 2 || line[p] !== "r" || line[p - 1] !== "o" || line[p - 2] !== "f") return false;
  const b = p - 3 >= 0 ? line[p - 3] : "";
  return b === "" || b === " " || b === "	" || b === "\n" || b === ";" || b === "&" || b === "|" || b === "(" || b === "{";
}
function findMatchedArithOpens(line) {
  const opens = /* @__PURE__ */ new Set();
  const stack = [];
  let quote = null;
  const F_DIRTY = 1, F_SEMI = 2;
  const mark = (bit) => {
    if (stack.length > 0) stack[stack.length - 1].flags |= bit;
  };
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      continue;
    }
    if (quote === "$'") {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === "$" || c === "`") {
        const sub = scanDoubleQuotedSubst(line, i, false);
        if (sub) {
          i = sub.end - 1;
          continue;
        }
      }
      if (c === '"') quote = null;
      continue;
    }
    if (c === "\\") {
      i += 1;
      continue;
    }
    if (c === "$" && line[i + 1] === "'") {
      mark(F_DIRTY);
      quote = "$'";
      i += 1;
      continue;
    }
    if (c === "`") {
      mark(F_DIRTY);
      i = scanBacktickSpan(line, i, false).end - 1;
      continue;
    }
    if (c === "'" || c === '"') {
      mark(F_DIRTY);
      quote = c;
      continue;
    }
    if ((c === "<" || c === ">") && line[i + 1] === "(") {
      mark(F_DIRTY);
      stack.push({ pos: i + 1, flags: F_DIRTY, innerClose: -1 });
      i += 1;
      continue;
    }
    if (c === "$" && (line[i + 1] === "(" || line[i + 1] === "{" || line[i + 1] === "[")) {
      if (line[i + 1] === "(" && line[i + 2] === "(") continue;
      mark(F_DIRTY);
      if (line[i + 1] === "(") {
        stack.push({ pos: i + 1, flags: F_DIRTY, innerClose: -1 });
        i += 1;
      }
      continue;
    }
    if (c === "|") {
      mark(F_DIRTY);
      continue;
    }
    if (c === ";") {
      mark(F_SEMI);
      continue;
    }
    if (c === "(") {
      stack.push({ pos: i, flags: 0, innerClose: -1 });
      continue;
    }
    if (c === ")" && stack.length > 0) {
      const top = stack.pop();
      if (stack.length > 0) {
        const parent = stack[stack.length - 1];
        parent.flags |= top.flags;
        if (top.pos === parent.pos + 1) parent.innerClose = i;
      }
      if (top.innerClose === i - 1 && (top.flags & F_DIRTY) === 0) {
        if ((top.flags & F_SEMI) === 0 || isPrecededByFor(line, top.pos)) opens.add(top.pos);
      }
    }
  }
  return opens;
}
var EXPANSION_DOLLAR_NEXT;
var init_shell_expansions = __esm({
  "packages/core/lib/shell-expansions.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_shell_quotes();
    EXPANSION_DOLLAR_NEXT = /^[A-Za-z_@*#?$!0-9-]$/;
  }
});

// packages/core/lib/shell-words.mjs
function trimPosix(text) {
  const s = String(text ?? "");
  let start = 0;
  let end = s.length;
  while (start < end && (s[start] === " " || s[start] === "	" || s[start] === "\n")) start += 1;
  while (end > start && (s[end - 1] === " " || s[end - 1] === "	" || s[end - 1] === "\n")) end -= 1;
  return start === 0 && end === s.length ? s : s.slice(start, end);
}
function readShellWordAt(s, start, { allowLeadingHash = false } = {}) {
  if (!allowLeadingHash && start < s.length && s[start] === "#") return { word: "", nextIndex: start, obfuscated: false };
  let j = start;
  let chunkStart = start;
  let word = "";
  let quote = null;
  let obfuscated = false;
  while (j < s.length) {
    const ch = s[j];
    if (quote === "'") {
      if (ch === "'") {
        word += s.slice(chunkStart, j);
        quote = null;
        chunkStart = j + 1;
      }
      j += 1;
      continue;
    }
    if (quote === "$'") {
      if (ch === "\\" && j + 1 < s.length) {
        if (j > chunkStart) word += s.slice(chunkStart, j);
        const next = s[j + 1];
        word += next === "'" || next === "\\" || next === '"' ? next : "\\" + next;
        j += 2;
        chunkStart = j;
        continue;
      }
      if (ch === "'") {
        if (j > chunkStart) word += s.slice(chunkStart, j);
        quote = null;
        chunkStart = j + 1;
      }
      j += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\" && j + 1 < s.length) {
        if (j > chunkStart) word += s.slice(chunkStart, j);
        const next = s[j + 1];
        if (next === '"' || next === "\\" || next === "$" || next === "`") word += next;
        else if (next !== "\n") word += "\\" + next;
        j += 2;
        chunkStart = j;
        continue;
      }
      if (ch === "$" || ch === "`") {
        const sub = scanDoubleQuotedSubst(s, j, false);
        if (sub) {
          j = sub.end;
          continue;
        }
      }
      if (ch === '"') {
        word += s.slice(chunkStart, j);
        quote = null;
        chunkStart = j + 1;
      }
      j += 1;
      continue;
    }
    if (isWordSeparator(ch)) break;
    if (ch === "\\" && j + 1 < s.length) {
      word += s.slice(chunkStart, j);
      obfuscated = true;
      if (s[j + 1] !== "\n") word += s[j + 1];
      j += 2;
      chunkStart = j;
      continue;
    }
    if (ch === "$" && s[j + 1] === "'") {
      word += s.slice(chunkStart, j);
      obfuscated = true;
      quote = "$'";
      j += 2;
      chunkStart = j;
      continue;
    }
    if (ch === "`") {
      obfuscated = true;
      j = scanBacktickSpan(s, j, false).end;
      continue;
    }
    if (ch === "'" || ch === '"') {
      word += s.slice(chunkStart, j);
      obfuscated = true;
      quote = ch;
      j += 1;
      chunkStart = j;
      continue;
    }
    j += 1;
  }
  if (j > chunkStart) word += s.slice(chunkStart, j);
  return { word, nextIndex: j, obfuscated };
}
function stripShellLineContinuations(text) {
  const s = String(text ?? "");
  if (!s.includes("\\\n")) return s;
  let out = "";
  let quote = null;
  const cs = createCommentState();
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      out += c;
      continue;
    }
    if (quote === "$'") {
      if (c === "\\") {
        out += c + (s[i + 1] ?? "");
        i += 1;
        continue;
      }
      if (c === "'") quote = null;
      out += c;
      continue;
    }
    if (quote === '"') {
      if (c === "\\") {
        if (s[i + 1] === "\n") {
          i += 1;
          continue;
        }
        out += c + (s[i + 1] ?? "");
        i += 1;
        continue;
      }
      if (c === "$" || c === "`") {
        const sub = scanDoubleQuotedSubst(s, i, true);
        if (sub) {
          out += sub.text;
          i = sub.end - 1;
          continue;
        }
      }
      if (c === '"') quote = null;
      out += c;
      continue;
    }
    if (c === "#" && cs.atWordStart && cs.extglobDepth === 0) {
      const nl = s.indexOf("\n", i + 1);
      const end = nl === -1 ? s.length : nl + 1;
      out += s.slice(i, end);
      i = end - 1;
      resetCommentLine(cs);
      continue;
    }
    if (c === "\\") {
      if (s[i + 1] === "\n") {
        i += 1;
        continue;
      }
      markCommentWordChar(cs);
      out += c + (s[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (c === "$") {
      const p = skipLineContinuations(s, i + 1);
      if (s[p] === "'") {
        markCommentWordChar(cs, "'");
        quote = "$'";
        out += "$'";
        i = p;
        continue;
      }
    }
    if (c === "`") {
      markCommentWordChar(cs, "`");
      const bt = scanBacktickSpan(s, i, true);
      out += bt.text;
      i = bt.end - 1;
      continue;
    }
    if (c === "'" || c === '"') {
      markCommentWordChar(cs, c);
      quote = c;
      out += c;
      continue;
    }
    stepCommentChar(cs, c, s, i);
    out += c;
  }
  return out;
}
function readLogicalCommandLine(s, start, commentState = null) {
  let out = "";
  let chunkStart = start;
  let quote = null;
  const cs = commentState ?? createCommentState();
  resetCommentLine(cs);
  let hadLineContinuation = false;
  let i = start;
  while (i < s.length) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      i += 1;
      continue;
    }
    if (quote === "$'") {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "'") quote = null;
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (c === "\\") {
        if (s[i + 1] === "\n") {
          out += s.slice(chunkStart, i);
          hadLineContinuation = true;
          i += 2;
          chunkStart = i;
          continue;
        }
        i += 2;
        continue;
      }
      if (c === "$" || c === "`") {
        const sub = scanDoubleQuotedSubst(s, i, true);
        if (sub) {
          if (sub.hadLineContinuation) {
            out += s.slice(chunkStart, i) + sub.text;
            hadLineContinuation = true;
            chunkStart = sub.end;
          }
          i = sub.end;
          if (!sub.closed) {
            return { line: out + s.slice(chunkStart, s.length), nextIndex: s.length, endedWithNewline: false, unterminatedQuote: true, failedClosed: true, hadLineContinuation };
          }
          continue;
        }
      }
      if (c === '"') quote = null;
      i += 1;
      continue;
    }
    if (c === "#") {
      if (cs.extglobDepth > 0) {
        return { line: out + s.slice(chunkStart, s.length), nextIndex: s.length, endedWithNewline: false, unterminatedQuote: true, failedClosed: true, hadLineContinuation };
      }
      if (cs.atWordStart) {
        const line = out + s.slice(chunkStart, i);
        const nl = s.indexOf("\n", i + 1);
        if (nl === -1) return { line, nextIndex: s.length, endedWithNewline: false, unterminatedQuote: false, hadLineContinuation };
        return { line, nextIndex: nl + 1, endedWithNewline: true, unterminatedQuote: false, hadLineContinuation };
      }
    }
    if (c === "\\") {
      if (s[i + 1] === "\n") {
        out += s.slice(chunkStart, i);
        hadLineContinuation = true;
        i += 2;
        chunkStart = i;
        continue;
      }
      markCommentWordChar(cs);
      i += 2;
      continue;
    }
    if (c === "$") {
      const p = skipLineContinuations(s, i + 1);
      if (s[p] === "'") {
        if (p > i + 1) {
          out += s.slice(chunkStart, i + 1);
          hadLineContinuation = true;
          chunkStart = p;
        }
        markCommentWordChar(cs, "'");
        quote = "$'";
        i = p + 1;
        continue;
      }
    }
    if (c === "`") {
      markCommentWordChar(cs, "`");
      const bt = scanBacktickSpan(s, i, true);
      if (bt.hadLineContinuation) {
        out += s.slice(chunkStart, i) + bt.text;
        hadLineContinuation = true;
        chunkStart = bt.end;
      }
      i = bt.end;
      if (!bt.closed) {
        return { line: out + s.slice(chunkStart, s.length), nextIndex: s.length, endedWithNewline: false, unterminatedQuote: true, hadLineContinuation };
      }
      continue;
    }
    if (c === "'" || c === '"') {
      markCommentWordChar(cs, c);
      quote = c;
      i += 1;
      continue;
    }
    if (c === "\n") {
      return { line: out + s.slice(chunkStart, i), nextIndex: i + 1, endedWithNewline: true, unterminatedQuote: false, hadLineContinuation };
    }
    if (stepCommentChar(cs, c, s, i) === "fail-closed") {
      return { line: out + s.slice(chunkStart, s.length), nextIndex: s.length, endedWithNewline: false, unterminatedQuote: true, failedClosed: true, hadLineContinuation };
    }
    i += 1;
  }
  return { line: out + s.slice(chunkStart, s.length), nextIndex: s.length, endedWithNewline: false, unterminatedQuote: quote !== null, hadLineContinuation };
}
function commentEnd(s, hashIdx) {
  const nl = s.indexOf("\n", hashIdx + 1);
  return nl === -1 ? s.length : nl;
}
function tokenizeShellWords(text, { keepEmpty = false } = {}) {
  const s = stripShellLineContinuations(text);
  const words = [];
  const cs = createCommentState();
  for (let i = 0; i < s.length; ) {
    while (i < s.length && isWordSeparator(s[i]) && s[i] !== "(" && s[i] !== ")") {
      stepCommentChar(cs, s[i], s, i);
      i += 1;
    }
    if (i >= s.length) break;
    if (s[i] === "#" && cs.atWordStart && cs.extglobDepth === 0) {
      i = commentEnd(s, i) + 1;
      resetCommentLine(cs);
      continue;
    }
    if (s[i] === "(" || s[i] === ")") {
      stepCommentChar(cs, s[i], s, i);
      words.push(s[i]);
      i += 1;
      continue;
    }
    const { word, nextIndex } = readShellWordAt(s, i, { allowLeadingHash: !cs.atWordStart || cs.extglobDepth > 0 });
    if (nextIndex === i) {
      stepCommentChar(cs, s[i], s, i);
      i += 1;
      continue;
    }
    if (keepEmpty || word.length > 0) words.push(word);
    markCommentWord(cs, s, i, nextIndex);
    i = nextIndex;
  }
  return words;
}
function redirectOpLength(s, pos) {
  const c = s[pos];
  const n1 = s[pos + 1];
  if (c === "&" && n1 === ">") return s[pos + 2] === ">" ? 3 : 2;
  if (c === ">" && n1 !== "(") return n1 === ">" || n1 === "|" || n1 === "&" ? 2 : 1;
  if (c === "<" && n1 !== "(") {
    if (n1 === "<" && (s[pos + 2] === "<" || s[pos + 2] === "-")) return 3;
    return n1 === "<" || n1 === "&" || n1 === ">" ? 2 : 1;
  }
  return 0;
}
function tokenizeCommandWordsDetailed(text, { keepEmpty = false } = {}) {
  const s = stripShellLineContinuations(text);
  const words = [];
  const cs = createCommentState();
  for (let i = 0; i < s.length; ) {
    while (i < s.length && (s[i] === " " || s[i] === "	" || s[i] === "\n" || s[i] === ";" || s[i] === "|")) {
      stepCommentChar(cs, s[i], s, i);
      i += 1;
    }
    if (i >= s.length) break;
    if (s[i] === "#" && cs.atWordStart && cs.extglobDepth === 0) {
      i = commentEnd(s, i) + 1;
      resetCommentLine(cs);
      continue;
    }
    if (s[i] === "(" && s[i + 1] === "(") {
      stepCommentChar(cs, "(", s, i);
      stepCommentChar(cs, "(", s, i + 1);
      words.push({ word: "((", obfuscated: false });
      i += 2;
      continue;
    }
    if (s[i] === "(" || s[i] === ")") {
      stepCommentChar(cs, s[i], s, i);
      words.push({ word: s[i], obfuscated: false });
      i += 1;
      continue;
    }
    let r = i;
    while (r < s.length && s[r] >= "0" && s[r] <= "9") r += 1;
    const opPos = r === i && s[i] === "&" && s[i + 1] === ">" ? i : r;
    const opLen = opPos === i && s[i] === "&" || s[r] === ">" || s[r] === "<" ? redirectOpLength(s, opPos) : 0;
    if (opLen > 0) {
      let targetPos = opPos + opLen;
      const hadSpace = s[targetPos] === " " || s[targetPos] === "	";
      while (s[targetPos] === " " || s[targetPos] === "	") targetPos += 1;
      const { nextIndex: nextIndex2 } = readShellWordAt(s, targetPos, { allowLeadingHash: !hadSpace });
      if (nextIndex2 > targetPos) markCommentWordChar(cs, s[nextIndex2 - 1]);
      else if (hadSpace) stepCommentChar(cs, " ", s, targetPos - 1);
      else markCommentWordChar(cs, s[opPos + opLen - 1]);
      i = nextIndex2 > targetPos ? nextIndex2 : targetPos;
      continue;
    }
    if (s[i] === "&" || s[i] === "<" || s[i] === ">") {
      stepCommentChar(cs, s[i], s, i);
      i += 1;
      continue;
    }
    const { word, nextIndex, obfuscated } = readShellWordAt(s, i, { allowLeadingHash: !cs.atWordStart || cs.extglobDepth > 0 });
    if (nextIndex === i) {
      stepCommentChar(cs, s[i], s, i);
      i += 1;
      continue;
    }
    if (keepEmpty || word.length > 0) words.push({ word, obfuscated });
    markCommentWord(cs, s, i, nextIndex);
    i = nextIndex;
  }
  return words;
}
function tokenizeCommandWords(text, { keepEmpty = false } = {}) {
  return tokenizeCommandWordsDetailed(text, { keepEmpty }).map((entry) => entry.word);
}
var NON_POSIX_WHITESPACE_RE;
var init_shell_words = __esm({
  "packages/core/lib/shell-words.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_shell_quotes();
    init_shell_expansions();
    NON_POSIX_WHITESPACE_RE = /[\r\v\f\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]/;
  }
});

// packages/core/lib/shell-lexer.mjs
function scanCommandLine(line, segments, pendingHeredocs, state, caseBreakBeforeSeg) {
  const { nestStack } = state;
  const arithOpens = line.includes("((") ? findMatchedArithOpens(line) : null;
  let arithDepth = -1, arithBare = false;
  let current = "", quote = null, atWordStart = true;
  let hasFileRedirect = false, hasInputRedirect = false, hasPipe = false, hasProcessSubstitution = false;
  let hasExpansion = false, hasOpaqueSyntax = false, sawBareArithShift = false;
  const memo = { noCloseBracketUntil: -1, checkedVarFd: false, checkedBraces: false };
  const finish = (unterminated) => ({
    unterminated,
    hasFileRedirect,
    hasInputRedirect,
    hasPipe,
    hasProcessSubstitution,
    hasExpansion,
    hasOpaqueSyntax,
    sawBareArithShift
  });
  const failClosedFrom = (pos) => {
    hasExpansion = true;
    hasOpaqueSyntax = true;
    current += line.slice(pos);
    segments.push(current);
    return finish(true);
  };
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      current += c;
      continue;
    }
    if (quote === '"') {
      if (c === "\\") {
        current += c + (line[i + 1] ?? "");
        i += 1;
        continue;
      }
      if (c === '"') {
        quote = null;
        current += c;
        continue;
      }
      if (c === "$" || c === "`") {
        const sub = scanDoubleQuotedSubst(line, i, false);
        if (sub) {
          hasExpansion = true;
          if (sub.opaque) hasOpaqueSyntax = true;
          current += line.slice(i, sub.end);
          if (!sub.closed) {
            segments.push(current);
            return finish(true);
          }
          i = sub.end - 1;
          continue;
        }
        const next = line[i + 1];
        if (next === "[") {
          hasExpansion = true;
          hasOpaqueSyntax = true;
        } else if (next !== void 0 && EXPANSION_DOLLAR_NEXT.test(next)) hasExpansion = true;
      }
      current += c;
      continue;
    }
    if (c === "\\") {
      atWordStart = false;
      current += c + (line[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (c === "$" && line[i + 1] === "'") {
      hasExpansion = true;
      atWordStart = false;
      let k = i + 2;
      let closed = false;
      while (k < line.length) {
        if (line[k] === "\\") {
          k += 2;
          continue;
        }
        if (line[k] === "'") {
          k += 1;
          closed = true;
          break;
        }
        k += 1;
      }
      current += line.slice(i, Math.min(k, line.length));
      if (!closed) {
        segments.push(current);
        return finish(true);
      }
      i = k - 1;
      continue;
    }
    if (c === "`") {
      hasExpansion = true;
      hasOpaqueSyntax = true;
      atWordStart = false;
      const bt = scanBacktickSpan(line, i, false);
      current += line.slice(i, bt.end);
      if (!bt.closed) {
        segments.push(current);
        return finish(true);
      }
      i = bt.end - 1;
      continue;
    }
    if (c === "'" || c === '"') {
      atWordStart = false;
      quote = c;
      current += c;
      continue;
    }
    if ((c === "<" || c === ">") && line[i + 1] === "(") {
      hasProcessSubstitution = true;
      hasExpansion = true;
      if (arithDepth === -1) nestStack.push(N_PAREN);
      atWordStart = true;
      current += c + "(";
      i += 1;
      continue;
    }
    if (c === "(") {
      if (line[i + 1] === "(") {
        hasExpansion = true;
        hasOpaqueSyntax = true;
        if (arithDepth === -1 && arithOpens?.has(i)) {
          arithDepth = 0;
          arithBare = true;
          atWordStart = true;
          current += "((";
          i += 1;
          continue;
        }
      }
      if (arithDepth >= 0) arithDepth += 1;
      else nestStack.push(N_PAREN);
      atWordStart = true;
      current += c;
      continue;
    }
    if (c === ")") {
      if (arithDepth >= 0) {
        if (arithDepth > 0) {
          arithDepth -= 1;
          atWordStart = true;
          current += c;
          continue;
        }
        arithDepth = -1;
        arithBare = false;
        atWordStart = true;
        if (line[i + 1] === ")") {
          current += "))";
          i += 1;
          continue;
        }
        current += c;
        continue;
      }
      if (nestStack.length > 0 && nestStack[nestStack.length - 1] === N_PAREN) nestStack.pop();
      atWordStart = true;
      current += c;
      continue;
    }
    if (c === "&" && line[i + 1] === ">") {
      const append = line[i + 2] === ">";
      const opEnd = append ? i + 3 : i + 2;
      let j = opEnd;
      while (line[j] === " " || line[j] === "	") j += 1;
      if (line[j] !== void 0 && line[j] !== "&" && (line[j] !== "#" || j === opEnd)) hasFileRedirect = true;
      atWordStart = true;
      current += append ? "&>>" : "&>";
      i = opEnd - 1;
      continue;
    }
    if (c === ">") {
      if (line[i + 1] === "&") {
        const opEnd2 = i + 2;
        let j2 = opEnd2;
        while (line[j2] === " " || line[j2] === "	") j2 += 1;
        const { word, obfuscated } = readShellWordAt(line, j2, { allowLeadingHash: j2 === opEnd2 });
        if (word.length > 0 && (obfuscated || !FD_DUP_WORD_RE.test(word))) hasFileRedirect = true;
        atWordStart = true;
        current += ">&";
        i += 1;
        continue;
      }
      const twoChar = line[i + 1] === ">" || line[i + 1] === "|";
      const opEnd = twoChar ? i + 2 : i + 1;
      let j = opEnd;
      while (line[j] === " " || line[j] === "	") j += 1;
      if (line[j] !== void 0 && line[j] !== "&" && (line[j] !== "#" || j === opEnd)) hasFileRedirect = true;
      atWordStart = true;
      current += twoChar ? line.slice(i, opEnd) : ">";
      if (twoChar) i += 1;
      continue;
    }
    if (c === "$") {
      const next = line[i + 1];
      if (arithDepth === -1 && next === "(" && line[i + 2] === "(" && arithOpens?.has(i + 1)) {
        hasExpansion = true;
        hasOpaqueSyntax = true;
        arithDepth = 0;
        arithBare = false;
        atWordStart = true;
        current += "$((";
        i += 2;
        continue;
      }
      if (next === "(" || next === "{" || next === "[" || next === "'" || next === '"' || next !== void 0 && EXPANSION_DOLLAR_NEXT.test(next)) {
        hasExpansion = true;
        if (next === "(" || next === "[") hasOpaqueSyntax = true;
        if (arithDepth === -1) {
          if (next === "(") {
            nestStack.push(N_PAREN);
            atWordStart = true;
            current += "$(";
            i += 1;
            continue;
          }
          if (next === "{") {
            nestStack.push(N_PARAM);
            atWordStart = false;
            current += "${";
            i += 1;
            continue;
          }
          if (next === "[") {
            nestStack.push(N_BRACKET);
            atWordStart = false;
            current += "$[";
            i += 1;
            continue;
          }
        }
      }
      atWordStart = false;
      current += c;
      continue;
    }
    if (c === "~" && (i === 0 || isWordSeparator(line[i - 1]) || line[i - 1] === "=" || line[i - 1] === ":")) {
      hasExpansion = true;
      atWordStart = false;
      current += c;
      continue;
    }
    if (c === "*" || c === "?" || arithDepth === -1 && (c === "@" || c === "+" || c === "!") && line[i + 1] === "(") {
      hasExpansion = true;
      atWordStart = false;
      current += c;
      continue;
    }
    if (c === "[") {
      if (arithDepth === -1) nestStack.push(N_BRACKET);
      if (!hasExpansion && hasClosingBracket(line, i, memo)) hasExpansion = true;
      atWordStart = false;
      current += c;
      continue;
    }
    if (c === "]" && arithDepth === -1 && nestStack.length > 0 && nestStack[nestStack.length - 1] === N_BRACKET) nestStack.pop();
    if (c === "}" && arithDepth === -1 && nestStack.length > 0 && (nestStack[nestStack.length - 1] === N_PARAM || nestStack[nestStack.length - 1] === N_BRACE)) nestStack.pop();
    if (c === "{") {
      if (arithDepth === -1 && nestStack.length > 0) nestStack.push(N_BRACE);
      if ((!hasOpaqueSyntax || !hasExpansion) && !memo.checkedVarFd) {
        memo.checkedVarFd = true;
        if (hasAnyVarFdRedirect(line, i)) {
          hasExpansion = true;
          hasOpaqueSyntax = true;
          atWordStart = false;
          current += c;
          continue;
        }
      }
      if (!hasExpansion && !memo.checkedBraces) {
        memo.checkedBraces = true;
        if (hasAnyBraceExpansion(line, i)) {
          hasExpansion = true;
          atWordStart = false;
          current += c;
          continue;
        }
      }
    }
    if (arithDepth === -1 && nestStack.length > 0 && atWordStart && c === "c" && line.startsWith("case", i) && !isIdentChar2(line[i + 4])) {
      state.sawCaseInNest = true;
    }
    if (c === "<" && line[i + 1] === "<" && line[i + 2] === "<") {
      hasInputRedirect = true;
      atWordStart = true;
      current += "<<<";
      i += 2;
      continue;
    }
    if (c === "<" && line[i + 1] === "<") {
      if (arithDepth >= 0) {
        if (nestStack.length > 0 || state.sawCaseInNest) return failClosedFrom(i);
        if (arithBare) sawBareArithShift = true;
        atWordStart = true;
        current += "<<";
        i += 1;
        continue;
      }
      if (nestStack.length > 0 || state.sawCaseInNest) return failClosedFrom(i);
      hasInputRedirect = true;
      let k = i + 2;
      const stripTabs = line[k] === "-";
      if (stripTabs) k += 1;
      while (line[k] === " " || line[k] === "	") k += 1;
      const { word, nextIndex } = readShellWordAt(line, k);
      const rawDelim = line.slice(k, nextIndex);
      if (isUnsafeHeredocDelim(rawDelim, line, nextIndex)) return failClosedFrom(i);
      const quoted = /['"\\]/.test(rawDelim);
      if (word.includes("\r")) hasOpaqueSyntax = true;
      pendingHeredocs.push({ delim: word, stripTabs, quoted });
      atWordStart = true;
      current += "<<";
      i += 1;
      continue;
    }
    if (c === "<" && arithDepth === -1) hasInputRedirect = true;
    if (c === "&" && line[i + 1] === "&" || c === "|" && line[i + 1] === "|") {
      segments.push(current);
      current = "";
      atWordStart = true;
      i += 1;
      continue;
    }
    if (arithDepth === -1 && c === ";" && (line[i + 1] === ";" || line[i + 1] === "&")) {
      segments.push(current);
      current = "";
      atWordStart = true;
      const len = line[i + 1] === ";" && line[i + 2] === "&" ? 3 : 2;
      caseBreakBeforeSeg.add(segments.length);
      for (let k = 1; k < len; k += 1) segments.push("");
      i += len - 1;
      continue;
    }
    if (c === ";" || c === "&" || c === "|" || c === "\n") {
      if (c === "|") hasPipe = true;
      segments.push(current);
      current = "";
      atWordStart = true;
      continue;
    }
    atWordStart = isWordSeparator(c);
    current += c;
  }
  segments.push(current);
  return finish(quote !== null);
}
function scanShellStructure(text) {
  const s = String(text ?? "");
  const segments = [];
  const caseBreakBeforeSeg = /* @__PURE__ */ new Set();
  const strippedLines = [];
  let hasFileRedirect = false, hasInputRedirect = false, hasPipe = false, hasProcessSubstitution = false;
  let hasExpansion = false, hasOpaqueSyntax = s.includes("\0"), hadLineContinuation = false;
  const hasNonPosixWhitespace = NON_POSIX_WHITESPACE_RE.test(s);
  const scanState = { nestStack: [], sawCaseInNest: false };
  const commentState = createCommentState();
  let idx = 0;
  const makeResult = (unterminated) => {
    if (unterminated && idx < s.length) strippedLines.push(s.slice(idx));
    return {
      segments: unterminated ? null : segments,
      caseBreakBeforeSeg: unterminated ? null : caseBreakBeforeSeg,
      stripped: strippedLines.join("\n"),
      unterminated,
      hasFileRedirect,
      hasInputRedirect,
      hasPipe,
      hasProcessSubstitution,
      hasExpansion,
      hasOpaqueSyntax,
      hadLineContinuation,
      hasNonPosixWhitespace
    };
  };
  while (idx < s.length) {
    const logical = readLogicalCommandLine(s, idx, commentState);
    idx = logical.nextIndex;
    if (logical.hadLineContinuation) hadLineContinuation = true;
    strippedLines.push(logical.line);
    const pendingHeredocs = [];
    const scanned = scanCommandLine(logical.line, segments, pendingHeredocs, scanState, caseBreakBeforeSeg);
    if (scanned.hasFileRedirect) hasFileRedirect = true;
    if (scanned.hasInputRedirect) hasInputRedirect = true;
    if (scanned.hasPipe) hasPipe = true;
    if (scanned.hasProcessSubstitution) hasProcessSubstitution = true;
    if (scanned.hasExpansion) hasExpansion = true;
    if (scanned.hasOpaqueSyntax) hasOpaqueSyntax = true;
    if (logical.failedClosed || scanned.sawBareArithShift && logical.endedWithNewline && idx < s.length) {
      hasExpansion = true;
      hasOpaqueSyntax = true;
      return makeResult(true);
    }
    if (logical.unterminatedQuote || scanned.unterminated) return makeResult(true);
    if (pendingHeredocs.length > 0) {
      if (!logical.endedWithNewline) return makeResult(true);
      for (let h = 0; h < pendingHeredocs.length; h += 1) {
        const body = consumeHeredocBody(s, idx, pendingHeredocs[h]);
        idx = body.idx;
        if (body.hasOpaqueSyntax) hasOpaqueSyntax = true;
        if (body.hasExpansion) hasExpansion = true;
        if (body.failedClosed || !body.matched) return makeResult(true);
      }
    }
  }
  if (segments.length === 0) segments.push("");
  return makeResult(false);
}
function extractRedirectTargets(text, { alreadyStripped = false } = {}) {
  const s = alreadyStripped ? String(text ?? "") : scanShellStructure(text).stripped;
  const targets = [];
  let quote = null;
  const cs = createCommentState();
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      continue;
    }
    if (quote === "$'") {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === "$" || c === "`") {
        const sub = scanDoubleQuotedSubst(s, i, false);
        if (sub) {
          i = sub.end - 1;
          continue;
        }
      }
      if (c === '"') quote = null;
      continue;
    }
    if (c === "#" && cs.atWordStart && cs.extglobDepth === 0) {
      const nl = s.indexOf("\n", i + 1);
      i = nl === -1 ? s.length - 1 : nl;
      resetCommentLine(cs);
      continue;
    }
    if (c === "\\") {
      markCommentWordChar(cs);
      i += 1;
      continue;
    }
    if (c === "$" && s[i + 1] === "'") {
      markCommentWordChar(cs, "'");
      quote = "$'";
      i += 1;
      continue;
    }
    if (c === "`") {
      markCommentWordChar(cs, "`");
      i = scanBacktickSpan(s, i, false).end - 1;
      continue;
    }
    if (c === "'" || c === '"') {
      markCommentWordChar(cs, c);
      quote = c;
      continue;
    }
    if ((c === "<" || c === ">") && s[i + 1] === "(") {
      stepCommentChar(cs, c, s, i);
      stepCommentChar(cs, "(", s, i + 1);
      i += 1;
      continue;
    }
    let j = -1;
    if (c === "&" && s[i + 1] === ">") {
      j = s[i + 2] === ">" ? i + 3 : i + 2;
    } else if (c === ">") {
      if (s[i + 1] === "&") {
        const opEnd2 = i + 2;
        let k = opEnd2;
        while (s[k] === " " || s[k] === "	") k += 1;
        const { word: word2, nextIndex: nextIndex2, obfuscated } = readShellWordAt(s, k, { allowLeadingHash: k === opEnd2 });
        if (word2.length === 0 || !obfuscated && FD_DUP_WORD_RE.test(word2)) {
          if (word2.length > 0) markCommentWordChar(cs, s[nextIndex2 - 1]);
          else if (k > opEnd2) stepCommentChar(cs, " ", s, k - 1);
          else markCommentWordChar(cs, "&");
          i += 1;
          continue;
        }
        targets.push(word2);
        markCommentWordChar(cs, s[nextIndex2 - 1]);
        i = Math.max(i + 1, nextIndex2 - 1);
        continue;
      }
      j = s[i + 1] === ">" || s[i + 1] === "|" ? i + 2 : i + 1;
    }
    if (j === -1) {
      stepCommentChar(cs, c, s, i);
      continue;
    }
    const opEnd = j;
    while (s[j] === " " || s[j] === "	") j += 1;
    const { word, nextIndex } = readShellWordAt(s, j, { allowLeadingHash: j === opEnd });
    if (word.length > 0) {
      targets.push(word);
      markCommentWordChar(cs, s[nextIndex - 1]);
      i = Math.max(i, nextIndex - 1);
    } else if (j > opEnd) stepCommentChar(cs, " ", s, j - 1);
    else markCommentWordChar(cs, s[opEnd - 1]);
  }
  return targets;
}
var FD_DUP_WORD_RE, N_PAREN, N_PARAM, N_BRACKET, N_BRACE, isIdentChar2;
var init_shell_lexer = __esm({
  "packages/core/lib/shell-lexer.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_shell_quotes();
    init_shell_expansions();
    init_shell_words();
    FD_DUP_WORD_RE = /^(?:[0-9]+-?|-)$/;
    N_PAREN = 0;
    N_PARAM = 1;
    N_BRACKET = 2;
    N_BRACE = 3;
    isIdentChar2 = (ch) => ch >= "a" && ch <= "z" || ch >= "A" && ch <= "Z" || ch >= "0" && ch <= "9" || ch === "_";
  }
});

// packages/core/lib/shell-keywords.mjs
function createKeywordState(carry = null) {
  return {
    checkedTail: false,
    checkedCaseSubject: false,
    checkedCaseArm: false,
    inDoubleBracket: carry?.inDoubleBracket ?? false,
    inCaseBody: carry?.inCaseBody ?? false,
    arithDepth: carry?.arithDepth ?? 0,
    caseDepth: carry?.caseDepth ?? 0,
    caseSubjectDepth: carry?.caseSubjectDepth ?? 0,
    caseArmDepth: carry?.caseArmDepth ?? 0,
    innerCaseDepth: carry?.innerCaseDepth ?? 0,
    innerParenDepth: carry?.innerParenDepth ?? 0
  };
}
function snapshotKeywordState(s) {
  return {
    inDoubleBracket: s.inDoubleBracket,
    inCaseBody: s.inCaseBody,
    arithDepth: s.arithDepth,
    caseDepth: s.caseDepth,
    caseSubjectDepth: s.caseSubjectDepth,
    caseArmDepth: s.caseArmDepth,
    innerCaseDepth: s.innerCaseDepth,
    innerParenDepth: s.innerParenDepth
  };
}
function keywordStateKey(c) {
  return `${c.inDoubleBracket ? 1 : 0}:${c.inCaseBody ? 1 : 0}:${c.arithDepth}:${c.caseDepth}:${c.caseSubjectDepth}:${c.caseArmDepth}:${c.innerCaseDepth}:${c.innerParenDepth}`;
}
function scanDoubleParen(words, openIdx, isObf) {
  let depth = 2;
  for (let k = openIdx + 1; k < words.length; k += 1) {
    if (isObf(k)) continue;
    const w = words[k];
    if (w === "((") {
      depth = Math.min(depth + 2, MAX_ARITH_DEPTH);
      continue;
    }
    if (w === "(") {
      depth = Math.min(depth + 1, MAX_ARITH_DEPTH);
      continue;
    }
    if (w === ")") {
      depth -= 1;
      if (depth === 0) {
        return { end: k > openIdx + 1 && words[k - 1] === ")" && !isObf(k - 1) ? k : -1, depth: 0 };
      }
    }
  }
  return { end: -1, depth };
}
function findDoubleBracketEnd(words, openIdx, isObf) {
  for (let k = openIdx + 1; k < words.length; k += 1) {
    if (!isObf(k) && words[k] === "]]") return k;
  }
  return -1;
}
function canPrecedeInnerCase(words, k, isObf) {
  if (k === 0 || !isObf(k - 1) && INNER_CASE_PRECEDERS.has(words[k - 1])) return true;
  if (k >= 2 && !isObf(k - 2) && (k === 2 || !isObf(k - 3) && INNER_CASE_PRECEDERS.has(words[k - 3]))) {
    const w2 = words[k - 2], w1 = words[k - 1];
    if (w2 === "time" && !isObf(k - 1) && (w1 === "-p" || w1 === "--")) return true;
    if (w2 === "coproc" && SHELL_IDENT_RE.test(w1) || w2 === "function" && !isObf(k - 1) && w1.length > 0 && w1 !== "(" && w1 !== ")" && w1 !== "((") return true;
  }
  return k >= 3 && !isObf(k - 3) && !isObf(k - 2) && !isObf(k - 1) && (k === 3 || !isObf(k - 4) && INNER_CASE_PRECEDERS.has(words[k - 4])) && words[k - 3] === "time" && words[k - 2] === "-p" && words[k - 1] === "--";
}
function stepCaseDepth(words, k, isObf, baseCaseDepth, st) {
  const w = words[k];
  if (w === "((" || w === "(") {
    const inc = w === "((" ? 2 : 1;
    if (st.innerCase > 0) st.innerParen = Math.min(st.innerParen + inc, MAX_ARITH_DEPTH);
    else st.depth = Math.min(st.depth + inc, MAX_ARITH_DEPTH);
    return 0;
  }
  if (st.depth > baseCaseDepth && w === "case" && canPrecedeInnerCase(words, k, isObf)) {
    st.innerCase = Math.min(st.innerCase + 1, MAX_ARITH_DEPTH);
    return 0;
  }
  if (st.innerCase > 0 && st.innerParen === 0 && w === "esac" && (k === 0 || !isObf(k - 1) && INNER_ESAC_PRECEDERS.has(words[k - 1]))) {
    st.innerCase -= 1;
    return 0;
  }
  if (w === ")") {
    if (st.innerCase > 0) {
      if (st.innerParen > 0) st.innerParen -= 1;
      return 0;
    }
    if (st.depth === 0) return -1;
    st.depth -= 1;
    return st.depth === 0 ? 1 : 0;
  }
  return 0;
}
function scanCaseSubjectIn(words, startIdx, isObf, startDepth = 0, minInIdx = startIdx, startInnerCase = 0, startInnerParen = 0) {
  const st = { depth: startDepth, innerCase: startInnerCase, innerParen: startInnerParen };
  for (let k = startIdx; k < words.length; k += 1) {
    if (isObf(k)) continue;
    if (st.depth === 0 && st.innerCase === 0 && k >= minInIdx && words[k] === "in") {
      return { inIdx: k, depth: 0, innerCase: 0, innerParen: 0 };
    }
    if (stepCaseDepth(words, k, isObf, 0, st) === -1) return { inIdx: -1, depth: 0, innerCase: 0, innerParen: 0 };
  }
  return { inIdx: -1, ...st };
}
function scanCaseArmClose(words, startIdx, isObf, startDepth = 1, startInnerCase = 0, startInnerParen = 0) {
  const st = { depth: startDepth, innerCase: startInnerCase, innerParen: startInnerParen };
  for (let k = startIdx; k < words.length; k += 1) {
    if (isObf(k)) continue;
    if (stepCaseDepth(words, k, isObf, 1, st) === 1) return { end: k, depth: 0, innerCase: 0, innerParen: 0 };
  }
  return { end: -1, ...st };
}
function enterCaseAfterIn(words, inIdx, isObf, state) {
  let patStart = inIdx + 1;
  if (patStart >= words.length) return { action: "break", opaque: true };
  if (words[patStart] === "esac" && !isObf(patStart)) {
    if (state.caseDepth > 0) {
      state.caseDepth -= 1;
      state.inCaseBody = state.caseDepth > 0;
    }
    return patStart + 1 < words.length ? { action: "continue", nextIdx: patStart + 1, opaque: true } : { action: "break", opaque: true };
  }
  if (words[patStart] === "(" && !isObf(patStart)) patStart += 1;
  const { end: closeIdx, depth, innerCase, innerParen } = scanCaseArmClose(words, patStart, isObf, 1);
  if (closeIdx !== -1) {
    state.inCaseBody = true;
    return closeIdx + 1 < words.length ? { action: "continue", nextIdx: closeIdx + 1, opaque: true } : { action: "break", opaque: true };
  }
  state.caseArmDepth = depth;
  state.innerCaseDepth = innerCase;
  state.innerParenDepth = innerParen;
  return { action: "break", opaque: true };
}
function findSplitCompoundTail(words, startIdx, isObf, inDoubleBracket, arithDepth) {
  let aDepth = arithDepth;
  let bDepth = 0;
  for (let k = startIdx; k < words.length; k += 1) {
    if (isObf(k)) continue;
    const w = words[k];
    if (aDepth > 0) {
      if (w === "((") {
        aDepth = Math.min(aDepth + 2, MAX_ARITH_DEPTH);
        continue;
      }
      if (w === "(") {
        aDepth = Math.min(aDepth + 1, MAX_ARITH_DEPTH);
        continue;
      }
      if (w === ")") {
        aDepth -= 1;
        if (aDepth === 0) {
          let end = k + 1;
          while (end < words.length && words[end] === ")" && !isObf(end)) end += 1;
          if (end >= startIdx + 2 && words[end - 1] === ")" && !isObf(end - 1) && words[end - 2] === ")" && !isObf(end - 2) && end < words.length && !isObf(end) && ARITH_BODY_OPENERS.has(words[end])) {
            return { kind: "arith", nextIdx: end, arithDepth: 0 };
          }
          return { kind: "arith-close", arithDepth: 0 };
        }
      }
      continue;
    }
    if (inDoubleBracket) {
      if (w === "((") {
        bDepth += 2;
        continue;
      }
      if (w === "(") {
        bDepth += 1;
        continue;
      }
      if (w === ")") {
        if (bDepth > 0) bDepth -= 1;
        continue;
      }
      if (bDepth === 0 && w === "]]") {
        if (k + 1 < words.length && !isObf(k + 1) && COND_BODY_OPENERS.has(words[k + 1])) {
          return { kind: "bracket", nextIdx: k + 1 };
        }
        return { kind: "bracket-close" };
      }
    }
  }
  return aDepth > 0 ? { kind: "arith-cont", arithDepth: aDepth } : null;
}
function tryUnwrapShellKeyword(words, idx, isObf, state) {
  const tok = words[idx];
  const unquoted = !isObf(idx);
  if (unquoted && tok === "esac" && state.caseArmDepth === 0 && state.caseSubjectDepth === 0) {
    if (state.caseDepth > 0) {
      state.caseDepth -= 1;
      state.inCaseBody = state.caseDepth > 0;
    }
  }
  if (!state.checkedTail && (state.inDoubleBracket || state.arithDepth > 0)) {
    const hit = findSplitCompoundTail(words, idx, isObf, state.inDoubleBracket, state.arithDepth);
    if (hit?.kind === "arith") {
      state.arithDepth = 0;
      return { action: "continue", nextIdx: hit.nextIdx, opaque: true };
    }
    if (hit?.kind === "bracket") {
      state.inDoubleBracket = false;
      return { action: "continue", nextIdx: hit.nextIdx, opaque: true };
    }
    if (hit?.kind === "arith-close") state.arithDepth = 0;
    else if (hit?.kind === "arith-cont") state.arithDepth = hit.arithDepth;
    else if (hit?.kind === "bracket-close") state.inDoubleBracket = false;
    state.checkedTail = true;
  }
  if (!state.checkedCaseSubject && state.caseSubjectDepth > 0) {
    const { inIdx, depth, innerCase, innerParen } = scanCaseSubjectIn(
      words,
      idx,
      isObf,
      state.caseSubjectDepth,
      idx,
      state.innerCaseDepth,
      state.innerParenDepth
    );
    if (inIdx !== -1) {
      state.caseSubjectDepth = 0;
      state.innerCaseDepth = 0;
      state.innerParenDepth = 0;
      return enterCaseAfterIn(words, inIdx, isObf, state);
    }
    state.caseSubjectDepth = depth;
    state.innerCaseDepth = depth > 0 ? innerCase : 0;
    state.innerParenDepth = depth > 0 ? innerParen : 0;
    state.checkedCaseSubject = true;
    return { action: "break", opaque: true };
  }
  if (!state.checkedCaseArm && state.caseArmDepth > 0) {
    const { end, depth, innerCase, innerParen } = scanCaseArmClose(
      words,
      idx,
      isObf,
      state.caseArmDepth,
      state.innerCaseDepth,
      state.innerParenDepth
    );
    if (end !== -1) {
      state.caseArmDepth = 0;
      state.innerCaseDepth = 0;
      state.innerParenDepth = 0;
      state.inCaseBody = true;
      return end + 1 < words.length ? { action: "continue", nextIdx: end + 1, opaque: true } : { action: "break", opaque: true };
    }
    state.caseArmDepth = depth;
    state.innerCaseDepth = innerCase;
    state.innerParenDepth = innerParen;
    state.checkedCaseArm = true;
  }
  if (state.caseArmDepth === 0 && state.caseSubjectDepth === 0 && !state.inCaseBody && (tok !== "(" && tok !== ")" || !unquoted) && words[idx + 1] === ")" && !isObf(idx + 1)) {
    if (idx + 2 < words.length && words[idx + 2] !== ")") {
      if (state.caseDepth > 0) state.inCaseBody = true;
      return { action: "continue", nextIdx: idx + 2, opaque: true };
    }
    if (idx + 2 === words.length && state.caseDepth > 0) {
      state.inCaseBody = true;
      return { action: "break", opaque: true };
    }
  }
  if (!state.checkedCaseArm && state.caseArmDepth === 0 && state.caseSubjectDepth === 0 && !state.inCaseBody && /[$@!+*?]$/.test(tok) && (words[idx + 1] === "(" || words[idx + 1] === "((") && !isObf(idx + 1)) {
    const { end: closeIdx, depth, innerCase, innerParen } = scanCaseArmClose(words, idx, isObf, 1);
    if (closeIdx !== -1) {
      if (closeIdx + 1 < words.length && words[closeIdx + 1] !== ")") {
        if (state.caseDepth > 0) state.inCaseBody = true;
        return { action: "continue", nextIdx: closeIdx + 1, opaque: true };
      }
      if (closeIdx + 1 === words.length && state.caseDepth > 0) {
        state.inCaseBody = true;
        return { action: "break", opaque: true };
      }
    }
    if (closeIdx === -1 && state.caseDepth > 0 && depth >= 2) {
      state.caseArmDepth = depth;
      state.innerCaseDepth = innerCase;
      state.innerParenDepth = innerParen;
    }
    state.checkedCaseArm = true;
  }
  if (unquoted) {
    if (tok === "(" || tok === "{" || tok === "!") {
      return { action: "continue", nextIdx: idx + 1, opaque: false };
    }
    if (SHELL_CONTROL_KEYWORDS.has(tok)) {
      return { action: "continue", nextIdx: idx + 1, opaque: true };
    }
    if (SHELL_COMPOUND_CLOSERS.has(tok) && idx + 1 < words.length) {
      return { action: "continue", nextIdx: idx + 1, opaque: true };
    }
    if (tok === "((") {
      const { end, depth } = scanDoubleParen(words, idx, isObf);
      if (end === -1) {
        if (state.arithDepth === 0) state.arithDepth = depth;
        return { action: "break", opaque: true };
      }
      if (end + 1 < words.length && !isObf(end + 1) && ARITH_BODY_OPENERS.has(words[end + 1])) {
        return { action: "continue", nextIdx: end + 1, opaque: true };
      }
      return { action: "break", opaque: true };
    }
    if (tok === "[[") {
      const end = findDoubleBracketEnd(words, idx, isObf);
      if (end === -1) {
        state.inDoubleBracket = true;
        return { action: "break", opaque: true };
      }
      if (end + 1 < words.length && !isObf(end + 1) && COND_BODY_OPENERS.has(words[end + 1])) {
        return { action: "continue", nextIdx: end + 1, opaque: true };
      }
      return { action: "break", opaque: true };
    }
    if (tok === "coproc") {
      let next = idx + 1;
      if (next + 1 < words.length && SHELL_IDENT_RE.test(words[next]) && !isObf(next + 1) && COPROC_COMPOUND_OPENERS.has(words[next + 1])) {
        next += 1;
      }
      return { action: "continue", nextIdx: next, opaque: true };
    }
    if (tok === "function") {
      let next = idx + (idx + 1 < words.length ? 2 : 1);
      if (words[next] === "(" && words[next + 1] === ")" && !isObf(next) && !isObf(next + 1)) next += 2;
      return { action: "continue", nextIdx: next, opaque: true };
    }
    if (tok === "for" || tok === "select") {
      if (tok === "for" && words[idx + 1] === "((" && !isObf(idx + 1)) {
        const { end, depth } = scanDoubleParen(words, idx + 1, isObf);
        if (end === -1) {
          if (state.arithDepth === 0) state.arithDepth = depth;
          return { action: "break", opaque: true };
        }
        if (end + 1 < words.length && !isObf(end + 1) && (words[end + 1] === "do" || words[end + 1] === "{")) {
          return { action: "continue", nextIdx: end + 1, opaque: true };
        }
        return { action: "break", opaque: true };
      }
      if (idx + 2 < words.length && SHELL_IDENT_RE.test(words[idx + 1]) && !isObf(idx + 1) && words[idx + 2] === "do" && !isObf(idx + 2)) {
        return { action: "continue", nextIdx: idx + 3, opaque: true };
      }
      return { action: "break", opaque: true };
    }
    if (tok === "case" && state.caseArmDepth === 0 && state.caseSubjectDepth === 0) {
      state.caseDepth = Math.min(state.caseDepth + 1, MAX_ARITH_DEPTH);
      state.inCaseBody = false;
      const { inIdx, depth, innerCase, innerParen } = scanCaseSubjectIn(words, idx + 1, isObf, 0, idx + 2);
      if (inIdx === -1) {
        if (depth > 0) {
          state.caseSubjectDepth = depth;
          state.innerCaseDepth = innerCase;
          state.innerParenDepth = innerParen;
        }
        return { action: "break", opaque: true };
      }
      return enterCaseAfterIn(words, inIdx, isObf, state);
    }
    if (!tok.includes("$") && words[idx + 1] === "(" && words[idx + 2] === ")" && !isObf(idx + 1) && !isObf(idx + 2)) {
      return { action: "continue", nextIdx: idx + 3, opaque: true };
    }
  }
  return null;
}
var SHELL_IDENT_RE, COPROC_COMPOUND_OPENERS, SHELL_CONTROL_KEYWORDS, SHELL_COMPOUND_CLOSERS, ARITH_BODY_OPENERS, COND_BODY_OPENERS, INNER_CASE_PRECEDERS, INNER_ESAC_PRECEDERS, MAX_ARITH_DEPTH;
var init_shell_keywords = __esm({
  "packages/core/lib/shell-keywords.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_shell_expansions();
    SHELL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
    COPROC_COMPOUND_OPENERS = /* @__PURE__ */ new Set(["(", "{", "((", "[[", "if", "for", "while", "until", "case", "select"]);
    SHELL_CONTROL_KEYWORDS = /* @__PURE__ */ new Set(["if", "then", "elif", "else", "while", "until", "do", "in"]);
    SHELL_COMPOUND_CLOSERS = /* @__PURE__ */ new Set(["}", "fi", "done", "esac"]);
    ARITH_BODY_OPENERS = /* @__PURE__ */ new Set(["then", "do", "{"]);
    COND_BODY_OPENERS = /* @__PURE__ */ new Set(["then", "do"]);
    INNER_CASE_PRECEDERS = /* @__PURE__ */ new Set([
      "(",
      "((",
      "{",
      ")",
      "!",
      "if",
      "then",
      "elif",
      "else",
      "while",
      "until",
      "do",
      "time",
      "coproc"
    ]);
    INNER_ESAC_PRECEDERS = /* @__PURE__ */ new Set([")", "}", "fi", "done", "esac", "]]", "in"]);
    MAX_ARITH_DEPTH = 64;
  }
});

// packages/core/lib/shell-prefix.mjs
function isTrustedVerbPath(rawVerb) {
  if (!rawVerb || !rawVerb.includes("/")) return true;
  if (rawVerb.endsWith("/.") || rawVerb.endsWith("/..")) return false;
  return SYSTEM_BIN_PATH_RE.test(rawVerb);
}
function baseVerb(word) {
  if (!word) return "";
  const idx = word.lastIndexOf("/");
  return idx === -1 ? word : word.slice(idx + 1);
}
function unwrapCommandPrefix(words, wordMeta = null, state = null) {
  const envAssignments = [];
  const wrapperWriteTargets = [];
  const wrapperCwdTargets = [];
  let changesCwd = false, opaque = false, usedEnvWrapper = false, mutating = false, allowShellPrefix = true, idx = 0;
  const kwState = state ?? createKeywordState();
  const isObf = (i) => Boolean(wordMeta?.[i]?.obfuscated);
  const recordEnvAssign = (token) => {
    const eq = token.indexOf("=");
    const name = token.slice(0, eq);
    envAssignments.push(name);
    const val = token.slice(eq + 1);
    if (!val) return;
    if (name === "GIT_DIR" || name === "GIT_WORK_TREE") wrapperCwdTargets.push(val);
    else if (name === "CDPATH") {
      for (const p of val.split(":")) if (p) wrapperCwdTargets.push(p);
    }
  };
  while (idx < words.length) {
    const tok = words[idx];
    const unquoted = !isObf(idx);
    if (allowShellPrefix) {
      const kw = tryUnwrapShellKeyword(words, idx, isObf, kwState);
      if (kw) {
        if (kw.opaque) opaque = true;
        if (kw.action === "continue") {
          idx = kw.nextIdx;
          continue;
        }
        break;
      }
    }
    if (ENV_ASSIGNMENT_RE.test(tok)) {
      allowShellPrefix = false;
      recordEnvAssign(tok);
      idx += 1;
      continue;
    }
    const v = baseVerb(tok);
    if (v === "env") {
      allowShellPrefix = false;
      usedEnvWrapper = true;
      if (!isTrustedVerbPath(tok) || !unquoted) opaque = true;
      idx += 1;
      let afterOpts = false;
      while (idx < words.length) {
        const arg = words[idx];
        if (!afterOpts && (arg === "--" || arg === "-")) {
          if (isObf(idx)) opaque = true;
          afterOpts = true;
          idx += 1;
          if (arg === "--" && words[idx] === "-") {
            if (isObf(idx)) opaque = true;
            idx += 1;
          }
          continue;
        }
        if (afterOpts) {
          if (arg.includes("=")) {
            recordEnvAssign(arg);
            idx += 1;
            continue;
          }
          break;
        }
        if (!arg.startsWith("-")) {
          if (arg.includes("=")) {
            afterOpts = true;
            recordEnvAssign(arg);
            idx += 1;
            continue;
          }
          break;
        }
        if (isObf(idx)) opaque = true;
        if (arg.startsWith("--")) {
          const eq = arg.indexOf("="), opt = eq === -1 ? arg : arg.slice(0, eq), hasEq = eq !== -1;
          if (opt.length >= 3 && "--chdir".startsWith(opt)) {
            changesCwd = true;
            const dir = hasEq ? arg.slice(eq + 1) : words[idx + 1];
            if (dir) wrapperCwdTargets.push(dir);
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 3 && "--split-string".startsWith(opt)) {
            opaque = true;
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 3 && "--unset".startsWith(opt)) {
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 3 && !hasEq && ("--ignore-environment".startsWith(opt) || "--null".startsWith(opt))) {
            idx += 1;
            continue;
          }
          opaque = true;
          idx += 1;
          continue;
        }
        let consumedNext = false;
        for (let j = 1; j < arg.length; j += 1) {
          const ch = arg[j];
          if (ch === "i" || ch === "0") continue;
          if (ch === "v") {
            opaque = true;
            continue;
          }
          if (ch === "C") {
            changesCwd = true;
            consumedNext = j === arg.length - 1;
            const dir = consumedNext ? words[idx + 1] : arg.slice(j + 1);
            if (dir) wrapperCwdTargets.push(dir);
            break;
          }
          if (ch === "S") {
            opaque = true;
            consumedNext = j === arg.length - 1;
            break;
          }
          if (ch === "u") {
            consumedNext = j === arg.length - 1;
            break;
          }
          opaque = true;
          break;
        }
        idx += consumedNext ? 2 : 1;
      }
      continue;
    }
    if (v === "command" || v === "builtin" || v === "time" || v === "nohup") {
      const isTimeKeyword = tok === "time" && unquoted && allowShellPrefix;
      if (!isTimeKeyword) allowShellPrefix = false;
      if (!isTrustedVerbPath(tok) || !unquoted || v === "time" && !isTimeKeyword) opaque = true;
      idx += 1;
      if (isTimeKeyword) {
        if (words[idx] === "-p" && !isObf(idx)) idx += 1;
        if (words[idx] === "--" && !isObf(idx)) idx += 1;
      } else if (v === "time") {
        while (idx < words.length && words[idx].startsWith("-")) {
          const arg = words[idx];
          if (arg === "--") {
            idx += 1;
            break;
          }
          if (arg.startsWith("--")) {
            const eq = arg.indexOf("="), opt = eq === -1 ? arg : arg.slice(0, eq);
            const isOut = opt.length >= 3 && "--output".startsWith(opt);
            const isFmt = opt.length >= 3 && "--format".startsWith(opt);
            if (isOut) {
              mutating = true;
              const target = eq !== -1 ? arg.slice(eq + 1) : words[idx + 1];
              if (target) wrapperWriteTargets.push(target);
            }
            idx += (isOut || isFmt) && eq === -1 ? 2 : 1;
            continue;
          }
          let consumedNext = false;
          for (let j = 1; j < arg.length; j += 1) {
            if (arg[j] === "o") {
              mutating = true;
              const target = j === arg.length - 1 ? words[idx + 1] : arg.slice(j + 1);
              if (target) wrapperWriteTargets.push(target);
              consumedNext = j === arg.length - 1;
              break;
            }
            if (arg[j] === "f") {
              consumedNext = j === arg.length - 1;
              break;
            }
            if (!"pvqa".includes(arg[j])) break;
          }
          idx += consumedNext ? 2 : 1;
        }
      } else {
        while (idx < words.length && (words[idx] === "--" || v === "command" && /^-p+$/.test(words[idx]))) {
          if (isObf(idx)) opaque = true;
          const stop = words[idx] === "--";
          idx += 1;
          if (stop) break;
        }
      }
      continue;
    }
    if (tok === "exec") {
      allowShellPrefix = false;
      opaque = true;
      idx += 1;
      while (idx < words.length && words[idx].startsWith("-")) {
        const arg = words[idx];
        if (arg === "--") {
          idx += 1;
          break;
        }
        if (arg === "-") break;
        let consumedNext = false;
        for (let j = 1; j < arg.length; j += 1) {
          if (arg[j] === "c" || arg[j] === "l") continue;
          if (arg[j] === "a") {
            consumedNext = j === arg.length - 1;
            break;
          }
          break;
        }
        idx += consumedNext ? 2 : 1;
      }
      continue;
    }
    if (v === "nice") {
      allowShellPrefix = false;
      if (!isTrustedVerbPath(tok) || !unquoted) opaque = true;
      idx += 1;
      while (idx < words.length && words[idx].startsWith("-")) {
        const arg = words[idx];
        if (arg === "--") {
          if (isObf(idx)) opaque = true;
          idx += 1;
          break;
        }
        if (isObf(idx)) opaque = true;
        if (arg === "-n") {
          idx += 2;
          continue;
        }
        if (/^-n?[+-]?\d+$/.test(arg)) {
          idx += 1;
          continue;
        }
        if (arg.startsWith("--")) {
          const eq = arg.indexOf("="), opt = eq === -1 ? arg : arg.slice(0, eq);
          if (opt.length >= 3 && "--adjustment".startsWith(opt)) {
            idx += eq === -1 ? 2 : 1;
            continue;
          }
        }
        opaque = true;
        idx += 1;
      }
      continue;
    }
    if (v === "sudo" || v === "sudoedit") {
      allowShellPrefix = false;
      let sudoEdit = v === "sudoedit";
      if (sudoEdit || !isTrustedVerbPath(tok) || !unquoted) opaque = true;
      idx += 1;
      while (idx < words.length) {
        const arg = words[idx];
        if (arg === "--") {
          if (isObf(idx)) opaque = true;
          idx += 1;
          break;
        }
        if (!arg.startsWith("-")) {
          if (!sudoEdit && arg.indexOf("=") > 0) {
            recordEnvAssign(arg);
            idx += 1;
            continue;
          }
          break;
        }
        if (isObf(idx)) opaque = true;
        if (arg.startsWith("--")) {
          const eq = arg.indexOf("="), opt = eq === -1 ? arg : arg.slice(0, eq), hasEq = eq !== -1;
          if (opt.length >= 4 && "--chdir".startsWith(opt) || opt.length >= 5 && "--chroot".startsWith(opt)) {
            changesCwd = true;
            const dir = hasEq ? arg.slice(eq + 1) : words[idx + 1];
            if (dir) wrapperCwdTargets.push(dir);
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 4 && "--login".startsWith(opt)) {
            changesCwd = true;
            opaque = true;
            idx += 1;
            continue;
          }
          if (opt.length >= 4 && "--shell".startsWith(opt)) {
            opaque = true;
            idx += 1;
            continue;
          }
          if (!hasEq && opt.length >= 3 && "--edit".startsWith(opt)) {
            sudoEdit = true;
            opaque = true;
            idx += 1;
            continue;
          }
          const valMatch = SUDO_VAL_OPTS.find(([f, n]) => opt.length >= n && f.startsWith(opt));
          if (valMatch) {
            if (valMatch[2]) opaque = true;
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (!hasEq && (opt === "--non-interactive" || opt === "--preserve-env" || opt === "--stdin" || opt === "--background")) {
            idx += 1;
            continue;
          }
          opaque = true;
          idx += 1;
          continue;
        }
        let consumedNext = false;
        for (let j = 1; j < arg.length; j += 1) {
          const ch = arg[j];
          if (ch === "D" || ch === "R") {
            changesCwd = true;
            consumedNext = j === arg.length - 1;
            const dir = consumedNext ? words[idx + 1] : arg.slice(j + 1);
            if (dir) wrapperCwdTargets.push(dir);
            break;
          }
          if (ch === "i") {
            changesCwd = true;
            opaque = true;
            continue;
          }
          if (ch === "s") {
            opaque = true;
            continue;
          }
          if (ch === "e") {
            sudoEdit = true;
            opaque = true;
            continue;
          }
          if ("ughpCTrtU".includes(ch)) {
            if ("rtU".includes(ch)) opaque = true;
            consumedNext = j === arg.length - 1;
            break;
          }
          if ("nNESbBHPkKA".includes(ch)) continue;
          opaque = true;
          break;
        }
        idx += consumedNext ? 2 : 1;
      }
      if (sudoEdit) {
        mutating = true;
        opaque = true;
        for (let k = idx; k < words.length; k += 1) {
          if (words[k] && (words[k] !== "(" && words[k] !== ")" || isObf(k))) wrapperWriteTargets.push(words[k]);
        }
        break;
      }
      continue;
    }
    break;
  }
  const rawVerb = words[idx] ?? "";
  return {
    rawVerb,
    verb: baseVerb(rawVerb),
    args: words.slice(idx + 1),
    envAssignments,
    changesCwd,
    opaque,
    usedEnvWrapper,
    mutating,
    wrapperWriteTargets,
    wrapperCwdTargets,
    kwCarry: snapshotKeywordState(kwState),
    verbObfuscated: isObf(idx),
    argObfuscated: wordMeta ? wordMeta.slice(idx + 1).map((m) => Boolean(m.obfuscated)) : []
  };
}
function isSafeVersionOrHelpOnly(verb, args, {
  hasInputRedirect = false,
  hasPipe = false,
  hasEnvAssignments = false,
  hasObfuscatedArgs = false
} = {}) {
  if (hasInputRedirect || hasPipe || hasEnvAssignments || hasObfuscatedArgs) return false;
  const allowed = SAFE_VERSION_HELP_FLAGS.get(verb);
  if (!allowed) return false;
  const clean = args.filter((a) => a !== "(" && a !== ")");
  return clean.length === 1 && allowed.has(clean[0]);
}
function hasPythonOpenWriteCall(s) {
  if (!s.includes("open") || !s.includes(",")) return false;
  const modeRe = /,[ \t\n]*['"][^'"\nwax+]*[wax+][^'"\n]*['"]/g;
  let m, lastChecked = 0, sawOpenSinceClose = false;
  while ((m = modeRe.exec(s)) !== null) {
    const slice = s.slice(lastChecked, m.index);
    const lastClose = slice.lastIndexOf(")");
    const searchFrom = lastClose === -1 ? slice : slice.slice(lastClose + 1);
    if (lastClose !== -1) sawOpenSinceClose = false;
    if (/\bopen[ \t]*\(/.test(searchFrom)) sawOpenSinceClose = true;
    if (sawOpenSinceClose) return true;
    lastChecked = m.index;
  }
  return false;
}
function hasInterpreterArgMutation(u) {
  if (u.verb === "python" || u.verb === "python3") {
    return u.args.some((arg) => hasPythonOpenWriteCall(arg) || INTERPRETER_MUTATION_API_RE.test(arg));
  }
  if (u.verb === "ruby") return u.args.some((arg) => FILE_RUBY_WRITE_RE.test(arg) || INTERPRETER_MUTATION_API_RE.test(arg));
  if (u.verb === "node") return u.args.some((arg) => INTERPRETER_MUTATION_API_RE.test(arg));
  return false;
}
function segmentHasOpaqueInterpreterFlag(words, hasSingleLiteralWrite) {
  let sawShell = false, sawNode = false, sawPython = false, sawRuby = false;
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (sawShell && SHORT_C_FLAG_RE.test(w)) return true;
    if (sawNode && NODE_OPAQUE_LOADER_RE.test(w)) return true;
    if (!hasSingleLiteralWrite) {
      if (sawNode && NODE_EVAL_FLAG_RE.test(w)) return true;
      if (sawPython && SHORT_C_FLAG_RE.test(w)) return true;
      if (sawRuby && SHORT_E_FLAG_RE.test(w)) return true;
    }
    const base = baseVerb(w);
    if (SHELL_BIN_VERBS.has(base)) sawShell = true;
    else if (base === "node") sawNode = true;
    else if (base === "python" || base === "python3") sawPython = true;
    else if (base === "ruby") sawRuby = true;
  }
  return false;
}
function isSafeRepoRelativePath(raw) {
  if (typeof raw !== "string") return false;
  const trimmed3 = raw.trim();
  if (!trimmed3 || /[\u0000-\u001f\u007f]/.test(raw)) return false;
  const norm = trimmed3.replace(/\\/g, "/");
  if (norm.startsWith("/") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(norm)) return false;
  return !norm.split("/").includes("..");
}
function isSafeTestTargetPath(tok) {
  const norm = tok.replace(/\\/g, "/");
  if (SAFE_TEST_DIR_RE.test(norm)) return true;
  const base = norm.slice(norm.lastIndexOf("/") + 1).toLowerCase();
  const testIdx = base.indexOf(".test.");
  if (testIdx !== -1 && testIdx + 6 < base.length) return true;
  const specIdx = base.indexOf(".spec.");
  return specIdx !== -1 && specIdx + 6 < base.length;
}
var ENV_ASSIGNMENT_RE, SYSTEM_BIN_PATH_RE, SAFE_ENV_VARS, CWD_ENV_VARS, SUDO_VAL_OPTS, isDangerousEnvVar, isBenignLocalAssignVar, isCwdEnvVar, SHELL_BIN_VERBS, INTERPRETER_VERBS, INTERPRETER_MUTATION_API_RE, FILE_RUBY_WRITE_RE, NODE_OPAQUE_LOADER_RE, NODE_EVAL_FLAG_RE, SHORT_C_FLAG_RE, SHORT_E_FLAG_RE, VERSION_HELP_LONG_ONLY, VERSION_HELP_PY_NET, VERSION_HELP_NODE_NPM, VERSION_HELP_FILE, SAFE_VERSION_HELP_FLAGS, SAFE_TEST_DIR_RE;
var init_shell_prefix = __esm({
  "packages/core/lib/shell-prefix.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_shell_keywords();
    ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
    SYSTEM_BIN_PATH_RE = /^\/(?:usr\/(?:local\/)?)?s?bin\/[A-Za-z0-9._+-]+$/;
    SAFE_ENV_VARS = /* @__PURE__ */ new Set([
      "NODE_ENV",
      "CI",
      "TERM",
      "COLORTERM",
      "NO_COLOR",
      "FORCE_COLOR",
      "CLICOLOR",
      "CLICOLOR_FORCE",
      "LANG",
      "LC_ALL",
      "LC_CTYPE",
      "LC_COLLATE",
      "LC_MESSAGES",
      "LC_NUMERIC",
      "LC_TIME",
      "TZ",
      "COLUMNS",
      "LINES",
      "DEBUG",
      "VERBOSE",
      "ADLC_TICKET",
      "ADLC_LIVE_AGY"
    ]);
    CWD_ENV_VARS = /* @__PURE__ */ new Set(["CDPATH", "GIT_DIR", "GIT_WORK_TREE"]);
    SUDO_VAL_OPTS = [
      ["--user", 3],
      ["--group", 3],
      ["--host", 4],
      ["--prompt", 5],
      ["--close-from", 4],
      ["--command-timeout", 4],
      ["--role", 4, true],
      ["--type", 3, true],
      ["--other-user", 3, true]
    ];
    isDangerousEnvVar = (name) => !SAFE_ENV_VARS.has(name);
    isBenignLocalAssignVar = (name) => typeof name === "string" && name.length > 0 && !/[A-Z]/.test(name) && !name.startsWith("npm_config_");
    isCwdEnvVar = (name) => CWD_ENV_VARS.has(name);
    SHELL_BIN_VERBS = /* @__PURE__ */ new Set(["sh", "bash", "dash", "zsh", "ksh", "fish"]);
    INTERPRETER_VERBS = /* @__PURE__ */ new Set(["python", "python3", "perl", "ruby", "php", "lua", "deno", "bun"]);
    INTERPRETER_MUTATION_API_RE = /(?:writeFile|appendFile|rmSync|renameSync|copyFile|truncateSync|mkdirSync|write_text|write_bytes)/;
    FILE_RUBY_WRITE_RE = /\bFile\.(?:write|open)\b/;
    NODE_OPAQUE_LOADER_RE = /^(?:-r(?:=|$|\S)|--(?:require|import|loader|experimental-loader|test-global-setup)(?:=|$))/;
    NODE_EVAL_FLAG_RE = /^(?:-[a-zA-Z]*[ep]|--eval|--print)(?:=|$)/;
    SHORT_C_FLAG_RE = /^-[a-zA-Z]*c$/;
    SHORT_E_FLAG_RE = /^-[a-zA-Z]*e$/;
    VERSION_HELP_LONG_ONLY = /* @__PURE__ */ new Set(["--version", "--help"]);
    VERSION_HELP_PY_NET = /* @__PURE__ */ new Set(["-V", "--version", "-h", "--help"]);
    VERSION_HELP_NODE_NPM = /* @__PURE__ */ new Set(["-v", "--version", "-h", "--help"]);
    VERSION_HELP_FILE = /* @__PURE__ */ new Set(["-v", "--version", "--help"]);
    SAFE_VERSION_HELP_FLAGS = /* @__PURE__ */ new Map([
      ["sh", VERSION_HELP_LONG_ONLY],
      ["bash", VERSION_HELP_LONG_ONLY],
      ["dash", VERSION_HELP_LONG_ONLY],
      ["zsh", VERSION_HELP_LONG_ONLY],
      ["ksh", VERSION_HELP_LONG_ONLY],
      ["fish", VERSION_HELP_LONG_ONLY],
      ["python", VERSION_HELP_PY_NET],
      ["python3", VERSION_HELP_PY_NET],
      ["node", VERSION_HELP_NODE_NPM],
      ["npm", VERSION_HELP_NODE_NPM],
      ["ruby", VERSION_HELP_LONG_ONLY],
      ["perl", VERSION_HELP_LONG_ONLY],
      ["php", VERSION_HELP_LONG_ONLY],
      ["lua", VERSION_HELP_LONG_ONLY],
      ["deno", VERSION_HELP_LONG_ONLY],
      ["bun", VERSION_HELP_LONG_ONLY],
      ["curl", VERSION_HELP_PY_NET],
      ["wget", VERSION_HELP_PY_NET],
      ["sort", VERSION_HELP_LONG_ONLY],
      ["file", VERSION_HELP_FILE]
    ]);
    SAFE_TEST_DIR_RE = /(?:^|\/)(?:tests?|specs?|__tests__)(?:\/|$)/i;
  }
});

// packages/core/lib/shell-sed.mjs
function skipBracketClass(script, openIdx) {
  let i = openIdx + 1;
  if (i >= script.length) return -1;
  if (script[i] === "^") i += 1;
  if (i < script.length && script[i] === "]") i += 1;
  while (i < script.length) {
    const ch = script[i];
    if (ch === "]") return i + 1;
    if (ch === "[" && i + 1 < script.length && (script[i + 1] === ":" || script[i + 1] === "=" || script[i + 1] === ".")) {
      const closeIdx = script.indexOf(`${script[i + 1]}]`, i + 2);
      if (closeIdx === -1) return -1;
      i = closeIdx + 2;
      continue;
    }
    i += 1;
  }
  return -1;
}
function skipDelimited(script, pos, delim, regexMode = false) {
  let i = pos;
  while (i < script.length) {
    if (script[i] === "\\") {
      i += 2;
      continue;
    }
    if (script[i] === delim) return i + 1;
    if (regexMode && script[i] === "[") {
      const next = skipBracketClass(script, i);
      if (next === -1) return -1;
      i = next;
      continue;
    }
    i += 1;
  }
  return -1;
}
function skipSedAddress(script, pos) {
  let i = pos;
  while (i < script.length && (script[i] === " " || script[i] === "	")) i += 1;
  if (i >= script.length) return i;
  const ch = script[i];
  if (ch >= "0" && ch <= "9") {
    while (i < script.length && script[i] >= "0" && script[i] <= "9") i += 1;
    if (script[i] === "~") {
      i += 1;
      while (i < script.length && script[i] >= "0" && script[i] <= "9") i += 1;
    }
    return i;
  }
  if (ch === "$") return i + 1;
  if (ch === "+" || ch === "~") {
    i += 1;
    while (i < script.length && script[i] >= "0" && script[i] <= "9") i += 1;
    return i;
  }
  if (ch === "/" || ch === "\\" && i + 1 < script.length) {
    const start = ch === "/" ? i + 1 : i + 2;
    const delim = ch === "/" ? "/" : script[i + 1];
    const end = skipDelimited(script, start, delim, true);
    if (end === -1) return -1;
    let k = end;
    while (k < script.length && (script[k] === "I" || script[k] === "M")) k += 1;
    return k;
  }
  return pos;
}
function scanSedScript(script) {
  let mutating = false;
  let opaque = false;
  let hasExec = false;
  const writeTargets = [];
  let pos = 0;
  while (pos < script.length) {
    while (pos < script.length && /[\s;{}\n\r]/.test(script[pos])) pos += 1;
    if (pos >= script.length) break;
    if (script[pos] === "#") {
      const nl = script.indexOf("\n", pos);
      pos = nl === -1 ? script.length : nl + 1;
      continue;
    }
    pos = skipSedAddress(script, pos);
    if (pos === -1) {
      mutating = true;
      opaque = true;
      break;
    }
    while (pos < script.length && (script[pos] === " " || script[pos] === "	")) pos += 1;
    if (pos < script.length && script[pos] === ",") {
      pos = skipSedAddress(script, pos + 1);
      if (pos === -1) {
        mutating = true;
        opaque = true;
        break;
      }
    }
    while (pos < script.length && (script[pos] === " " || script[pos] === "	" || script[pos] === "!")) pos += 1;
    if (pos >= script.length) break;
    const cmd = script[pos++];
    if (cmd === "{" || cmd === "}" || cmd === ";") continue;
    if (cmd === "w" || cmd === "W") {
      mutating = true;
      const nl = script.indexOf("\n", pos);
      const rawTarget = (nl === -1 ? script.slice(pos) : script.slice(pos, nl)).trim();
      if (rawTarget) writeTargets.push(rawTarget);
      pos = nl === -1 ? script.length : nl + 1;
      continue;
    }
    if (cmd === "e") {
      mutating = true;
      opaque = true;
      hasExec = true;
      const nl = script.indexOf("\n", pos);
      pos = nl === -1 ? script.length : nl + 1;
      continue;
    }
    if (cmd === "s") {
      if (pos >= script.length) {
        mutating = true;
        opaque = true;
        break;
      }
      const delim = script[pos];
      const afterPat = skipDelimited(script, pos + 1, delim, true);
      if (afterPat === -1) {
        mutating = true;
        opaque = true;
        break;
      }
      const afterRep = skipDelimited(script, afterPat, delim, false);
      if (afterRep === -1) {
        mutating = true;
        opaque = true;
        break;
      }
      pos = afterRep;
      while (pos < script.length && script[pos] !== ";" && script[pos] !== "}" && script[pos] !== "\n" && script[pos] !== "\r") {
        const flag = script[pos++];
        if (flag === " " || flag === "	") continue;
        if (flag === "e") {
          mutating = true;
          opaque = true;
          hasExec = true;
        } else if (flag === "w" || flag === "W") {
          mutating = true;
          const nl = script.indexOf("\n", pos);
          const rawTarget = (nl === -1 ? script.slice(pos) : script.slice(pos, nl)).trim();
          if (rawTarget) writeTargets.push(rawTarget);
          pos = nl === -1 ? script.length : nl + 1;
          break;
        } else if (!SED_SAFE_SUB_FLAGS.has(flag)) {
          mutating = true;
          opaque = true;
        }
      }
      continue;
    }
    if (cmd === "y") {
      if (pos >= script.length) {
        mutating = true;
        opaque = true;
        break;
      }
      const delim = script[pos];
      const afterSrc = skipDelimited(script, pos + 1, delim, false);
      if (afterSrc === -1) {
        mutating = true;
        opaque = true;
        break;
      }
      const afterDst = skipDelimited(script, afterSrc, delim, false);
      if (afterDst === -1) {
        mutating = true;
        opaque = true;
        break;
      }
      pos = afterDst;
      continue;
    }
    if ("aicrR".includes(cmd)) {
      const nl = script.indexOf("\n", pos);
      pos = nl === -1 ? script.length : nl + 1;
      continue;
    }
    if (":btTqQlv".includes(cmd)) {
      while (pos < script.length && (script[pos] === " " || script[pos] === "	" || script[pos] === "\v" || script[pos] === "\f" || script[pos] === "\r")) {
        pos += 1;
      }
      while (pos < script.length && !/[\s;{}\n\r#]/.test(script[pos])) {
        pos += 1;
      }
      continue;
    }
    if ("pPdDnNhHgGx=zF".includes(cmd)) continue;
    mutating = true;
    opaque = true;
    break;
  }
  return { mutating, opaque, hasExec, writeTargets };
}
function analyzeSedSegment(args) {
  let quiet = false;
  let inPlace = false;
  let bareInPlace = false;
  let mutating = false;
  let opaque = false;
  let hasExplicitScript = false;
  const scripts = [];
  const positionals = [];
  const writeTargets = [];
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === "--") {
      for (let k = i + 1; k < args.length; k += 1) positionals.push(args[k]);
      break;
    }
    if (tok.startsWith("-") && tok.length > 1 && positionals.length > 0) {
      mutating = true;
      opaque = true;
    }
    if (tok === "--in-place") {
      inPlace = true;
      bareInPlace = true;
      mutating = true;
      if (args[i + 1] === "") opaque = true;
      continue;
    }
    if (tok.startsWith("--in-place=")) {
      inPlace = true;
      mutating = true;
      opaque = true;
      continue;
    }
    if (tok === "--file" || tok.startsWith("--file=")) {
      mutating = true;
      opaque = true;
      hasExplicitScript = true;
      if (tok === "--file") i += 1;
      continue;
    }
    if (tok === "--expression") {
      hasExplicitScript = true;
      if (i + 1 < args.length) scripts.push(args[++i]);
      else {
        mutating = true;
        opaque = true;
      }
      continue;
    }
    if (tok.startsWith("--expression=")) {
      hasExplicitScript = true;
      scripts.push(tok.slice("--expression=".length));
      continue;
    }
    if (tok === "--line-length") {
      if (i + 1 < args.length) i += 1;
      else {
        mutating = true;
        opaque = true;
      }
      continue;
    }
    if (tok.startsWith("--line-length=")) continue;
    if (SED_SAFE_LONG_BOOL_FLAGS.has(tok)) {
      if (tok === "--quiet" || tok === "--silent") quiet = true;
      continue;
    }
    if (tok.startsWith("--")) {
      mutating = true;
      opaque = true;
      continue;
    }
    if (tok.startsWith("-") && tok.length > 1) {
      for (let j = 1; j < tok.length; j += 1) {
        const fl = tok[j];
        if (fl === "i") {
          inPlace = true;
          mutating = true;
          if (j < tok.length - 1) {
            opaque = true;
          } else {
            bareInPlace = true;
            if (args[i + 1] === "") opaque = true;
          }
          break;
        }
        if (fl === "f") {
          mutating = true;
          opaque = true;
          hasExplicitScript = true;
          if (j === tok.length - 1) i += 1;
          break;
        }
        if (fl === "e") {
          hasExplicitScript = true;
          const inline = tok.slice(j + 1);
          if (inline.length > 0) scripts.push(inline);
          else if (i + 1 < args.length) scripts.push(args[++i]);
          else {
            mutating = true;
            opaque = true;
          }
          break;
        }
        if (fl === "l") {
          if (j === tok.length - 1) {
            if (i + 1 < args.length) i += 1;
            else {
              mutating = true;
              opaque = true;
            }
          }
          break;
        }
        if (SED_SAFE_SHORT_BOOL_FLAGS.has(fl)) {
          if (fl === "n") quiet = true;
          continue;
        }
        mutating = true;
        opaque = true;
        break;
      }
      continue;
    }
    positionals.push(tok);
  }
  if (bareInPlace && !hasExplicitScript) {
    if (positionals.length === 0) {
      opaque = true;
    } else if (positionals[0] === "") {
      opaque = true;
      positionals.shift();
      if (positionals.length > 0) scripts.push(positionals.shift());
    } else if (positionals.length >= 3) {
      const first = positionals.shift();
      scripts.push(first);
      if (/^\./.test(first) || first.includes("*") || !SED_SUBST_SCRIPT_RE.test(first)) {
        opaque = true;
      }
      const bsdCandidate = scanSedScript(positionals[0]);
      if (bsdCandidate.hasExec || bsdCandidate.writeTargets.length > 0) {
        opaque = true;
        for (const t of bsdCandidate.writeTargets) writeTargets.push(t);
      }
    } else {
      scripts.push(positionals.shift());
    }
  } else if (!hasExplicitScript && positionals.length > 0) {
    scripts.push(positionals.shift());
  } else if (bareInPlace) {
    if (positionals.length === 0 || positionals.length >= 2 || positionals[0] === "" || positionals[0].startsWith(".") && !positionals[0].startsWith("./") || positionals[0].includes("*")) {
      opaque = true;
    }
  }
  for (const script of scripts) {
    const res = scanSedScript(script);
    if (res.mutating) mutating = true;
    if (res.opaque) opaque = true;
    for (const t of res.writeTargets) writeTargets.push(t);
  }
  return { quiet, inPlace, mutating, opaque, writeTargets, files: [...positionals] };
}
var SED_SAFE_LONG_BOOL_FLAGS, SED_SAFE_SHORT_BOOL_FLAGS, SED_SAFE_SUB_FLAGS, SED_SUBST_SCRIPT_RE;
var init_shell_sed = __esm({
  "packages/core/lib/shell-sed.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_shell_prefix();
    SED_SAFE_LONG_BOOL_FLAGS = /* @__PURE__ */ new Set([
      "--quiet",
      "--silent",
      "--regexp-extended",
      "--posix",
      "--unbuffered",
      "--separate",
      "--null-data",
      "--sandbox"
    ]);
    SED_SAFE_SHORT_BOOL_FLAGS = /* @__PURE__ */ new Set(["n", "r", "E", "u", "s", "z"]);
    SED_SAFE_SUB_FLAGS = /* @__PURE__ */ new Set(["g", "p", "i", "I", "m", "M", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
    SED_SUBST_SCRIPT_RE = /^[0-9$,/\\!\s]*[sy]([^\w\s\\]).*\1/;
  }
});

// packages/core/lib/shell-commands.mjs
function isOpaqueTestArgs(args) {
  return args.some((a) => a === "-v" || a === "-R");
}
function gitSubcommand(args) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === "--") return "";
    if (GIT_VALUE_GLOBAL_FLAGS.has(tok)) {
      i += 1;
      continue;
    }
    if (tok.startsWith("-")) continue;
    return tok;
  }
  return "";
}
function gitHasCwdFlag(args) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === "--") return false;
    if (tok === "-C" || tok.startsWith("-C") || tok === "--work-tree" || tok.startsWith("--work-tree=")) {
      return true;
    }
    if (GIT_VALUE_GLOBAL_FLAGS.has(tok)) {
      i += 1;
      continue;
    }
    if (!tok.startsWith("-")) return false;
  }
  return false;
}
function gitHasDangerousGlobalFlag(args) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === "--") return false;
    if (!tok.startsWith("-")) return false;
    if (GIT_SAFE_GLOBAL_FLAGS.has(tok)) continue;
    return true;
  }
  return false;
}
function isReadOnlyGitBranch(segment) {
  if (!/^git[ \t]+branch(?=$|[ \t])/.test(segment)) return false;
  const tokens = tokenizeCommandWords(segment, { keepEmpty: true });
  if (tokens[0] !== "git" || tokens[1] !== "branch") return false;
  const args = tokens.slice(2);
  let hasListing = false;
  let hasPositional = false;
  let afterDoubleDash = false;
  for (const t of args) {
    if (!afterDoubleDash && t === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && t.startsWith("-")) {
      if (MUTATING_BRANCH_FLAGS.has(t) || t.startsWith("--set-upstream-to=")) return false;
      if (/^-[a-zA-Z]*[dDmMcCfu]/.test(t)) return false;
      const base = t.split("=")[0];
      if (LISTING_BRANCH_FLAGS.has(base)) {
        hasListing = true;
        continue;
      }
      if (READONLY_BRANCH_FLAGS.has(base)) continue;
      if (/^-[arvl]+$/.test(t)) {
        if (t.includes("l")) hasListing = true;
        continue;
      }
      return false;
    }
    hasPositional = true;
  }
  return hasPositional ? hasListing : true;
}
function isReadOnlyGitSegment(segment, unwrap) {
  if (unwrap.verb !== "git") return false;
  if (gitHasDangerousGlobalFlag(unwrap.args) || gitHasCwdFlag(unwrap.args)) return false;
  if (unwrap.args.some((w) => w === "--ext-diff" || w === "--textconv" || w === "--output" || w.startsWith("--output="))) {
    return false;
  }
  const sub = gitSubcommand(unwrap.args);
  if (sub === "branch") return isReadOnlyGitBranch(segment);
  return GIT_READONLY_SUBCOMMANDS.has(sub);
}
function isReadOnlyNodeTest(segment) {
  if (!/^node[ \t]+--test(?=$|[ \t])/.test(segment)) return false;
  const detailed = tokenizeCommandWordsDetailed(segment, { keepEmpty: true });
  const tokens = detailed.map((d) => d.word);
  if (tokens[0] !== "node" || tokens[1] !== "--test" || detailed[0]?.obfuscated || detailed[1]?.obfuscated) return false;
  let sawPositional = false;
  let afterDoubleDash = false;
  for (let i = 2; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!sawPositional && !afterDoubleDash && tok === "--") {
      if (detailed[i]?.obfuscated) return false;
      afterDoubleDash = true;
      continue;
    }
    if (!sawPositional && !afterDoubleDash && tok.startsWith("-")) {
      const eqIdx = tok.indexOf("=");
      const flag = eqIdx === -1 ? tok : tok.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : tok.slice(eqIdx + 1);
      if (inlineVal === null && detailed[i]?.obfuscated) return false;
      if (NODE_TEST_SAFE_BOOL_FLAGS.has(flag)) {
        if (inlineVal !== null) return false;
        continue;
      }
      if (flag === "--test-reporter") {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (!val || !SAFE_TEST_REPORTERS.has(val)) return false;
        continue;
      }
      if (flag === "--test-reporter-destination") {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (!val) return false;
        continue;
      }
      if (NODE_TEST_SAFE_VALUE_FLAGS.has(flag)) {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (val === void 0 || val === "") return false;
        continue;
      }
      return false;
    }
    if (!afterDoubleDash && tok.startsWith("-")) return false;
    if (!isSafeRepoRelativePath(tok) || !isSafeTestTargetPath(tok)) return false;
    sawPositional = true;
  }
  return true;
}
function isReadOnlyNodeCheck(segment) {
  if (!/^node[ \t]+/.test(segment)) return false;
  const detailed = tokenizeCommandWordsDetailed(segment, { keepEmpty: true });
  const tokens = detailed.map((d) => d.word);
  if (tokens[0] !== "node" || detailed[0]?.obfuscated) return false;
  let sawCheck = false;
  let sawPositional = false;
  let afterDoubleDash = false;
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!sawPositional && !afterDoubleDash && tok === "--") {
      if (detailed[i]?.obfuscated || !sawCheck) return false;
      afterDoubleDash = true;
      continue;
    }
    if (!sawPositional && !afterDoubleDash && tok.startsWith("-")) {
      if (NODE_CHECK_SAFE_BOOL_FLAGS.has(tok)) {
        if (detailed[i]?.obfuscated) return false;
        if (tok === "--check" || tok === "-c") sawCheck = true;
        continue;
      }
      if (tok === "--input-type") {
        if (detailed[i]?.obfuscated) return false;
        if (!NODE_CHECK_SAFE_INPUT_TYPES.has(tokens[++i])) return false;
        continue;
      }
      if (tok.startsWith("--input-type=")) {
        if (!NODE_CHECK_SAFE_INPUT_TYPES.has(tok.slice("--input-type=".length))) return false;
        continue;
      }
      return false;
    }
    if (!sawCheck) return false;
    if (!afterDoubleDash && tok.startsWith("-")) return false;
    if (!isSafeRepoRelativePath(tok)) return false;
    sawPositional = true;
  }
  return sawCheck;
}
function isReadOnlyNpmTest(segment) {
  if (!/^npm[ \t]+(?:test|run[ \t]+test)(?=$|[ \t])/.test(segment)) return false;
  const tokens = tokenizeCommandWords(segment, { keepEmpty: true });
  if (tokens[0] !== "npm") return false;
  let startIdx = -1;
  if (tokens[1] === "test") startIdx = 2;
  else if (tokens[1] === "run" && tokens[2] === "test") startIdx = 3;
  if (startIdx === -1) return false;
  let afterDoubleDash = false;
  for (let i = startIdx; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!afterDoubleDash && tok === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash) {
      if (NPM_TEST_SAFE_BOOL_FLAGS.has(tok)) continue;
      if (tok === "--workspace" || tok === "-w") {
        const val = tokens[++i];
        if (!val || val.startsWith("-") || !isSafeRepoRelativePath(val)) return false;
        continue;
      }
      if (tok.startsWith("--workspace=")) {
        const val = tok.slice("--workspace=".length);
        if (!val || val.startsWith("-") || !isSafeRepoRelativePath(val)) return false;
        continue;
      }
      return false;
    }
    if (tok === "--watch=false") continue;
    if (tok.startsWith("-")) {
      const eqIdx = tok.indexOf("=");
      const flag = eqIdx === -1 ? tok : tok.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : tok.slice(eqIdx + 1);
      if (NPM_TEST_PASSTHROUGH_BOOL_FLAGS.has(flag)) {
        if (inlineVal !== null) return false;
        continue;
      }
      if (flag === "--test-reporter") {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (!val || !SAFE_TEST_REPORTERS.has(val)) return false;
        continue;
      }
      if (NPM_TEST_PASSTHROUGH_VALUE_FLAGS.has(flag)) {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (val === void 0 || val === "") return false;
        continue;
      }
      return false;
    }
    if (!isSafeRepoRelativePath(tok) || !isSafeTestTargetPath(tok)) return false;
  }
  return true;
}
function isSafeNestedTestCmd(rawCmd) {
  const cmd = trimPosix(rawCmd);
  if (!cmd) return false;
  const scan = scanShellStructure(cmd);
  if (scan.unterminated || scan.segments === null || scan.hasProcessSubstitution || scan.hasExpansion || scan.hasFileRedirect || scan.hasOpaqueSyntax || scan.hasNonPosixWhitespace) {
    return false;
  }
  const segs = scan.segments.map((s) => trimPosix(s)).filter((s) => s !== "");
  if (segs.length === 0) return false;
  for (const seg of segs) {
    const detailed = tokenizeCommandWordsDetailed(seg, { keepEmpty: true });
    const words = detailed.map((d) => d.word);
    const u = unwrapCommandPrefix(words, detailed);
    if (u.opaque || u.verbObfuscated || u.changesCwd || u.mutating || !isTrustedVerbPath(u.rawVerb) || u.envAssignments.length > 0) return false;
    if (words.some((w) => w === "--test-reporter-destination" || w.startsWith("--test-reporter-destination="))) return false;
    if (!isReadOnlyNodeTest(seg) && !isReadOnlyNpmTest(seg)) return false;
  }
  return true;
}
function isSafeAdlcFlagValue(val, pathMode = null) {
  if (!val || /[\0\r\n]/.test(val)) return false;
  const trimmed3 = val.trim();
  if (!trimmed3 || trimmed3.startsWith("-")) return false;
  if (pathMode === "single") return isSafeRepoRelativePath(val);
  if (pathMode === "csv") return val.split(",").every((part) => isSafeRepoRelativePath(part));
  return true;
}
function validateAdlcSubcommand(segment, sub, { boolFlags, valueFlags, allowTestCmd = false, allowPositional = false }) {
  const detailed = tokenizeCommandWordsDetailed(segment, { keepEmpty: true });
  const tokens = detailed.map((d) => d.word);
  if (tokens[0] !== "adlc" || tokens[1] !== sub || detailed[0]?.obfuscated || detailed[1]?.obfuscated) return false;
  let afterDoubleDash = false;
  for (let i = 2; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!afterDoubleDash && tok === "--") {
      if (!allowPositional) return false;
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && tok.startsWith("-")) {
      const eqIdx = tok.indexOf("=");
      const flag = eqIdx === -1 ? tok : tok.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : tok.slice(eqIdx + 1);
      if (inlineVal === null && detailed[i]?.obfuscated) return false;
      if (boolFlags.has(flag)) {
        if (inlineVal !== null) return false;
        continue;
      }
      if (valueFlags.has(flag)) {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        const pathMode = flag === "--tickets" ? "single" : flag === "--files" ? "csv" : null;
        if (!isSafeAdlcFlagValue(val, pathMode)) return false;
        continue;
      }
      if (allowTestCmd && flag === "--test-cmd") {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (!isSafeNestedTestCmd(val)) return false;
        continue;
      }
      return false;
    }
    if (!allowPositional) return false;
    if (!isSafeRepoRelativePath(tok)) return false;
  }
  return true;
}
function isReadOnlyAdlcHollowTest(segment) {
  if (!/^adlc[ \t]+hollow-test(?=$|[ \t])/.test(segment)) return false;
  return validateAdlcSubcommand(segment, "hollow-test", {
    boolFlags: HOLLOW_TEST_SAFE_BOOL_FLAGS,
    valueFlags: HOLLOW_TEST_SAFE_VALUE_FLAGS,
    allowTestCmd: true,
    allowPositional: true
  });
}
function isReadOnlyAdlcPreflight(segment) {
  if (!/^adlc[ \t]+preflight(?=$|[ \t])/.test(segment)) return false;
  return validateAdlcSubcommand(segment, "preflight", {
    boolFlags: PREFLIGHT_SAFE_BOOL_FLAGS,
    valueFlags: PREFLIGHT_SAFE_VALUE_FLAGS,
    allowTestCmd: true,
    allowPositional: false
  });
}
function isReadOnlyAdlcRailsGuard(segment) {
  if (!/^adlc[ \t]+rails-guard(?=$|[ \t])/.test(segment)) return false;
  return validateAdlcSubcommand(segment, "rails-guard", {
    boolFlags: RAILS_GUARD_SAFE_BOOL_FLAGS,
    valueFlags: RAILS_GUARD_SAFE_VALUE_FLAGS,
    allowTestCmd: false,
    allowPositional: false
  });
}
function printfHasVarAssign(args) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") return false;
    if (!arg || arg === "(" || arg === ")") continue;
    if (!arg.startsWith("-") || arg === "-") return false;
    if (arg === "-v" || !arg.startsWith("--") && arg.includes("v")) return true;
  }
  return false;
}
var GIT_VALUE_GLOBAL_FLAGS, GIT_SAFE_GLOBAL_FLAGS, HOLLOW_TEST_SAFE_BOOL_FLAGS, HOLLOW_TEST_SAFE_VALUE_FLAGS, PREFLIGHT_SAFE_BOOL_FLAGS, PREFLIGHT_SAFE_VALUE_FLAGS, RAILS_GUARD_SAFE_BOOL_FLAGS, RAILS_GUARD_SAFE_VALUE_FLAGS, MUTATING_BRANCH_FLAGS, READONLY_BRANCH_FLAGS, LISTING_BRANCH_FLAGS, NODE_TEST_SAFE_BOOL_FLAGS, NODE_TEST_SAFE_VALUE_FLAGS, SAFE_TEST_REPORTERS, NODE_CHECK_SAFE_BOOL_FLAGS, NODE_CHECK_SAFE_INPUT_TYPES, NPM_TEST_SAFE_BOOL_FLAGS, NPM_TEST_PASSTHROUGH_BOOL_FLAGS, NPM_TEST_PASSTHROUGH_VALUE_FLAGS, GIT_READONLY_SUBCOMMANDS, SAFE_STDOUT_VERBS;
var init_shell_commands = __esm({
  "packages/core/lib/shell-commands.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_shell_lexer();
    init_shell_prefix();
    GIT_VALUE_GLOBAL_FLAGS = /* @__PURE__ */ new Set([
      "-C",
      "-c",
      "--git-dir",
      "--work-tree",
      "--namespace",
      "--super-prefix",
      "--config-env",
      "--exec-path",
      "--attr-source"
    ]);
    GIT_SAFE_GLOBAL_FLAGS = /* @__PURE__ */ new Set([
      "--no-pager",
      "--no-replace-objects",
      "--literal-pathspecs",
      "--glob-pathspecs",
      "--noglob-pathspecs",
      "--icase-pathspecs",
      "--no-optional-locks",
      "--no-advice"
    ]);
    HOLLOW_TEST_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set(["--json", "--dry-run", "--help", "-h", "--version"]);
    HOLLOW_TEST_SAFE_VALUE_FLAGS = /* @__PURE__ */ new Set(["--base", "--max", "--files", "--timeout-ms"]);
    PREFLIGHT_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
      "--json",
      "--gh",
      "--llm",
      "--help",
      "-h",
      "--version",
      "--no-mutation",
      "--skip-mutation"
    ]);
    PREFLIGHT_SAFE_VALUE_FLAGS = /* @__PURE__ */ new Set(["--base"]);
    RAILS_GUARD_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
      "--json",
      "--help",
      "-h",
      "--version",
      "--quiet",
      "-q",
      "--strict"
    ]);
    RAILS_GUARD_SAFE_VALUE_FLAGS = /* @__PURE__ */ new Set(["--base", "--ticket", "--tickets", "--rails"]);
    MUTATING_BRANCH_FLAGS = /* @__PURE__ */ new Set([
      "-d",
      "-D",
      "--delete",
      "-m",
      "-M",
      "--move",
      "-c",
      "-C",
      "--copy",
      "-f",
      "--force",
      "-u",
      "--set-upstream-to",
      "--unset-upstream",
      "--edit-description"
    ]);
    READONLY_BRANCH_FLAGS = /* @__PURE__ */ new Set([
      "-a",
      "--all",
      "-r",
      "--remotes",
      "-v",
      "-vv",
      "--verbose",
      "--show-current",
      "--color",
      "--no-color"
    ]);
    LISTING_BRANCH_FLAGS = /* @__PURE__ */ new Set([
      "-l",
      "--list",
      "--contains",
      "--no-contains",
      "--merged",
      "--no-merged"
    ]);
    NODE_TEST_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
      "--test",
      "--test-only",
      "--test-force-exit",
      "--experimental-test-coverage",
      "--no-warnings",
      "--enable-source-maps"
    ]);
    NODE_TEST_SAFE_VALUE_FLAGS = /* @__PURE__ */ new Set([
      "--test-name-pattern",
      "--test-skip-pattern",
      "--test-concurrency",
      "--test-timeout",
      "--test-shard"
    ]);
    SAFE_TEST_REPORTERS = /* @__PURE__ */ new Set(["spec", "tap", "dot", "junit", "lcov"]);
    NODE_CHECK_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
      "--check",
      "-c",
      "--no-warnings",
      "--experimental-strip-types"
    ]);
    NODE_CHECK_SAFE_INPUT_TYPES = /* @__PURE__ */ new Set(["module", "commonjs"]);
    NPM_TEST_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
      "--silent",
      "-s",
      "--if-present",
      "--workspaces",
      "-ws",
      "--no-audit",
      "--no-fund"
    ]);
    NPM_TEST_PASSTHROUGH_BOOL_FLAGS = /* @__PURE__ */ new Set([
      "--test",
      "--test-only",
      "--test-force-exit",
      "--experimental-test-coverage",
      "--no-warnings",
      "--enable-source-maps",
      "--bail",
      "--silent",
      "--verbose",
      "--color",
      "--no-color",
      "--no-watch"
    ]);
    NPM_TEST_PASSTHROUGH_VALUE_FLAGS = /* @__PURE__ */ new Set([
      "--test-name-pattern",
      "--test-skip-pattern",
      "--test-concurrency",
      "--test-timeout",
      "--test-shard",
      "--grep",
      "-g",
      "-t",
      "--testNamePattern"
    ]);
    GIT_READONLY_SUBCOMMANDS = /* @__PURE__ */ new Set([
      "status",
      "diff",
      "show",
      "log",
      "rev-parse",
      "ls-files"
    ]);
    SAFE_STDOUT_VERBS = /* @__PURE__ */ new Set([
      "echo",
      "printf",
      "cat",
      "head",
      "tail",
      "wc",
      "nl",
      "ls",
      "pwd",
      "rg",
      "grep",
      "egrep",
      "fgrep",
      "base64",
      "tr",
      "cut",
      "jq",
      "rev",
      "true",
      "false",
      "date",
      "uname",
      "whoami",
      "id",
      "basename",
      "dirname",
      "realpath",
      "readlink",
      "stat",
      "diff",
      "cmp",
      "comm",
      "paste",
      "fold",
      "fmt",
      "od",
      "hexdump",
      "sha256sum",
      "md5sum",
      "shasum",
      "cksum",
      "seq",
      "yes",
      "sleep",
      "which"
    ]);
  }
});

// packages/core/lib/shell-filters.mjs
function analyzeCurlArgs(args) {
  if (isSafeVersionOrHelpOnly("curl", args)) return { mutating: false, opaque: false, targets: [] };
  let mutating = false;
  let opaque = false;
  let outputCount = 0;
  const targets = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") break;
    if (!arg || arg === "(" || arg === ")" || arg === "-") continue;
    if (!arg.startsWith("-")) continue;
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : arg.slice(eqIdx + 1);
      if (opt === "--output") {
        mutating = true;
        outputCount += 1;
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val) targets.push(val);
        else opaque = true;
        continue;
      }
      if (inlineVal === null && CURL_SAFE_BOOL_LONG.has(opt)) continue;
      if (CURL_SAFE_VALUE_LONG.has(opt)) {
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val === void 0) {
          mutating = true;
          opaque = true;
        }
        continue;
      }
      mutating = true;
      opaque = true;
      continue;
    }
    for (let j = 1; j < arg.length; j += 1) {
      const ch = arg[j];
      if (CURL_SAFE_BOOL_SHORT.has(ch)) continue;
      if (ch === "o") {
        mutating = true;
        outputCount += 1;
        const attached = arg.slice(j + 1);
        if (attached) targets.push(attached);
        else if (args[i + 1]) targets.push(args[++i]);
        else opaque = true;
        break;
      }
      if (CURL_SAFE_VALUE_SHORT.has(ch)) {
        if (j === arg.length - 1) {
          if (i + 1 < args.length) i += 1;
          else {
            mutating = true;
            opaque = true;
          }
        }
        break;
      }
      mutating = true;
      opaque = true;
      break;
    }
  }
  if (outputCount > 1 || targets.some((t) => t.includes("#"))) opaque = true;
  return { mutating, opaque, targets };
}
function analyzeWgetArgs(args) {
  if (isSafeVersionOrHelpOnly("wget", args)) return { mutating: false, opaque: false, targets: [] };
  let opaque = false;
  let outputCount = 0;
  const targets = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") break;
    if (!arg || arg === "(" || arg === ")" || arg === "-") continue;
    if (!arg.startsWith("-")) continue;
    if (arg === "-nv") continue;
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : arg.slice(eqIdx + 1);
      if (opt === "--output-document") {
        outputCount += 1;
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val) targets.push(val);
        else opaque = true;
        continue;
      }
      if (inlineVal === null && WGET_SAFE_BOOL_LONG.has(opt)) continue;
      if (WGET_SAFE_VALUE_LONG.has(opt)) {
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val === void 0) opaque = true;
        continue;
      }
      opaque = true;
      continue;
    }
    for (let j = 1; j < arg.length; j += 1) {
      const ch = arg[j];
      if (WGET_SAFE_BOOL_SHORT.has(ch)) continue;
      if (ch === "O") {
        outputCount += 1;
        const attached = arg.slice(j + 1);
        if (attached) targets.push(attached);
        else if (args[i + 1]) targets.push(args[++i]);
        else opaque = true;
        break;
      }
      if (WGET_SAFE_VALUE_SHORT.has(ch)) {
        if (j === arg.length - 1) {
          if (i + 1 < args.length) i += 1;
          else opaque = true;
        }
        break;
      }
      opaque = true;
      break;
    }
  }
  if (!opaque && outputCount === 1 && targets[0] === "-") {
    return { mutating: false, opaque: false, targets: [] };
  }
  if (outputCount !== 1) opaque = true;
  return { mutating: true, opaque, targets };
}
function analyzeSortArgs(args) {
  if (isSafeVersionOrHelpOnly("sort", args)) return { mutating: false, opaque: false, targets: [] };
  let mutating = false;
  let opaque = false;
  const targets = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") break;
    if (!arg || arg === "(" || arg === ")" || arg === "-") continue;
    if (!arg.startsWith("-")) continue;
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : arg.slice(eqIdx + 1);
      if (opt.length >= 3 && "--output".startsWith(opt)) {
        mutating = true;
        opaque = true;
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val) targets.push(val);
        continue;
      }
      if (inlineVal === null && SORT_SAFE_BOOL_LONG.has(opt)) continue;
      if (SORT_SAFE_VALUE_LONG.has(opt)) {
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val === void 0) {
          mutating = true;
          opaque = true;
        }
        continue;
      }
      mutating = true;
      opaque = true;
      continue;
    }
    for (let j = 1; j < arg.length; j += 1) {
      const ch = arg[j];
      if (SORT_SAFE_BOOL_SHORT.has(ch)) continue;
      if (ch === "o") {
        mutating = true;
        opaque = true;
        const attached = arg.slice(j + 1);
        if (attached) targets.push(attached);
        else if (args[i + 1]) targets.push(args[++i]);
        break;
      }
      if (SORT_SAFE_VALUE_SHORT.has(ch)) {
        if (j === arg.length - 1) {
          if (i + 1 < args.length) i += 1;
          else {
            mutating = true;
            opaque = true;
          }
        }
        break;
      }
      mutating = true;
      opaque = true;
      break;
    }
  }
  return { mutating, opaque, targets };
}
function analyzeUniqArgs(args) {
  const positionals = [];
  let afterDoubleDash = false;
  let opaque = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === "(" || arg === ")") continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-") && arg.length > 1) {
      if (UNIQ_VALUE_FLAGS.has(arg)) {
        i += 1;
        continue;
      }
      if (arg.startsWith("--")) {
        const eqIdx = arg.indexOf("=");
        const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
        if (UNIQ_VALUE_FLAGS.has(opt) && eqIdx !== -1) continue;
        if (eqIdx === -1 && UNIQ_SAFE_BOOL_LONG.has(opt)) continue;
        opaque = true;
      }
      continue;
    }
    positionals.push(arg);
  }
  if (opaque || positionals.length >= 2) {
    return { mutating: true, opaque: true, targets: positionals.length >= 2 ? [positionals[1]] : [] };
  }
  return { mutating: false, opaque: false, targets: [] };
}
function analyzeXxdArgs(args) {
  const positionals = [];
  let hasRevert = false;
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === "(" || arg === ")") continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-") && arg.length > 1) {
      if (arg === "-r" || arg === "-revert" || arg === "--revert") {
        hasRevert = true;
        continue;
      }
      if (XXD_VALUE_FLAGS.has(arg)) {
        i += 1;
        continue;
      }
      if (!arg.startsWith("--") && !XXD_SINGLE_DASH_LONG.has(arg) && /^-[a-z]*r/.test(arg)) {
        hasRevert = true;
      }
      continue;
    }
    positionals.push(arg);
  }
  if (hasRevert || positionals.length >= 2) {
    return { mutating: true, opaque: true, targets: positionals.length >= 2 ? [positionals[1]] : [] };
  }
  return { mutating: false, opaque: false, targets: [] };
}
function analyzeFileArgs(args) {
  if (isSafeVersionOrHelpOnly("file", args)) return { mutating: false, opaque: false };
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === "(" || arg === ")" || arg === "-") continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (afterDoubleDash || !arg.startsWith("-")) continue;
    if (arg.startsWith("--")) {
      if (!FILE_SAFE_BOOL_LONG.has(arg)) return { mutating: true, opaque: true };
      continue;
    }
    for (let j = 1; j < arg.length; j += 1) {
      if (!FILE_SAFE_BOOL_SHORT.has(arg[j])) return { mutating: true, opaque: true };
    }
  }
  return { mutating: false, opaque: false };
}
function analyzeAwkSegment(args) {
  let inPlace = false;
  let mutating = false;
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === "(" || tok === ")") continue;
    if (tok === "--") {
      for (let k = i + 1; k < args.length; k += 1) positionals.push(args[k]);
      break;
    }
    if (tok === "-i" || tok === "--include") {
      const val = args[++i];
      if (val === "inplace") inPlace = true;
      mutating = true;
      continue;
    }
    if (tok === "-iinplace" || tok === "--include=inplace") {
      inPlace = true;
      mutating = true;
      continue;
    }
    if (tok.startsWith("-i") || tok.startsWith("--include=") || tok === "--in-place" || tok.startsWith("--in-place=")) {
      mutating = true;
      continue;
    }
    if (tok === "-F" || tok === "--field-separator") {
      i += 1;
      continue;
    }
    if (tok.startsWith("-F") || tok.startsWith("--field-separator=")) continue;
    if (tok.startsWith("-")) {
      if (tok === "-f" || tok === "--file" || tok === "-E" || tok === "--exec" || tok === "-l" || tok === "--load") {
        mutating = true;
        i += 1;
      } else if (tok.startsWith("-f") || tok.startsWith("--file=") || tok.startsWith("-E") || tok.startsWith("--exec=") || tok.startsWith("-l") || tok.startsWith("--load=")) {
        mutating = true;
      } else if (tok === "-v" || tok === "--assign" || tok === "-e" || tok === "--source") {
        i += 1;
      }
      continue;
    }
    positionals.push(tok);
  }
  const program = positionals[0] ?? "";
  const files = positionals.slice(1);
  if (AWK_DANGEROUS_PROGRAM_RE.test(program) || args.some((a) => /inplace_suffix|inplace::/i.test(a))) {
    mutating = true;
  }
  return { mutating, opaque: true, inPlace, files };
}
var CURL_SAFE_BOOL_LONG, CURL_SAFE_VALUE_LONG, CURL_SAFE_BOOL_SHORT, CURL_SAFE_VALUE_SHORT, WGET_SAFE_BOOL_LONG, WGET_SAFE_VALUE_LONG, WGET_SAFE_BOOL_SHORT, WGET_SAFE_VALUE_SHORT, SORT_SAFE_BOOL_LONG, SORT_SAFE_VALUE_LONG, SORT_SAFE_BOOL_SHORT, SORT_SAFE_VALUE_SHORT, UNIQ_SAFE_BOOL_LONG, UNIQ_VALUE_FLAGS, XXD_VALUE_FLAGS, XXD_SINGLE_DASH_LONG, FILE_SAFE_BOOL_LONG, FILE_SAFE_BOOL_SHORT, AWK_DANGEROUS_PROGRAM_RE;
var init_shell_filters = __esm({
  "packages/core/lib/shell-filters.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_shell_prefix();
    CURL_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
      "--silent",
      "--show-error",
      "--fail",
      "--location",
      "--head",
      "--include",
      "--insecure",
      "--verbose",
      "--get",
      "--no-buffer",
      "--compressed",
      "--ipv4",
      "--ipv6"
    ]);
    CURL_SAFE_VALUE_LONG = /* @__PURE__ */ new Set([
      "--request",
      "--header",
      "--data",
      "--data-raw",
      "--data-urlencode",
      "--data-binary",
      "--user-agent",
      "--referer",
      "--user",
      "--max-time",
      "--connect-timeout"
    ]);
    CURL_SAFE_BOOL_SHORT = /* @__PURE__ */ new Set(["s", "S", "f", "L", "I", "i", "k", "v", "G", "N", "0", "4", "6"]);
    CURL_SAFE_VALUE_SHORT = /* @__PURE__ */ new Set(["X", "H", "d", "A", "e", "u", "m"]);
    WGET_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
      "--quiet",
      "--no-verbose",
      "--server-response",
      "--no-check-certificate",
      "--inet4-only",
      "--inet6-only"
    ]);
    WGET_SAFE_VALUE_LONG = /* @__PURE__ */ new Set([
      "--header",
      "--timeout",
      "--tries",
      "--user-agent",
      "--referer"
    ]);
    WGET_SAFE_BOOL_SHORT = /* @__PURE__ */ new Set(["q", "S", "4", "6"]);
    WGET_SAFE_VALUE_SHORT = /* @__PURE__ */ new Set(["T", "t", "U"]);
    SORT_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
      "--ignore-leading-blanks",
      "--dictionary-order",
      "--ignore-case",
      "--general-numeric-sort",
      "--human-numeric-sort",
      "--month-sort",
      "--numeric-sort",
      "--random-sort",
      "--reverse",
      "--version-sort",
      "--check",
      "--merge",
      "--unique",
      "--zero-terminated",
      "--stable"
    ]);
    SORT_SAFE_VALUE_LONG = /* @__PURE__ */ new Set([
      "--key",
      "--field-separator",
      "--buffer-size",
      "--parallel"
    ]);
    SORT_SAFE_BOOL_SHORT = /* @__PURE__ */ new Set([
      "b",
      "d",
      "f",
      "g",
      "i",
      "M",
      "h",
      "n",
      "R",
      "r",
      "V",
      "c",
      "C",
      "m",
      "u",
      "z",
      "s"
    ]);
    SORT_SAFE_VALUE_SHORT = /* @__PURE__ */ new Set(["k", "t", "S"]);
    UNIQ_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
      "--count",
      "--repeated",
      "--all-repeated",
      "--ignore-case",
      "--unique",
      "--zero-terminated",
      "--help",
      "--version"
    ]);
    UNIQ_VALUE_FLAGS = /* @__PURE__ */ new Set(["-f", "-s", "-w", "--skip-fields", "--skip-chars", "--check-chars"]);
    XXD_VALUE_FLAGS = /* @__PURE__ */ new Set(["-c", "-cols", "-g", "-groupsize", "-l", "-len", "-o", "-s", "-seek", "-n", "-name", "-R"]);
    XXD_SINGLE_DASH_LONG = /* @__PURE__ */ new Set([
      "-autoskip",
      "-bits",
      "-capitalize",
      "-decimal",
      "-ebcdic",
      "-endian",
      "-help",
      "-include",
      "-plain",
      "-postscript",
      "-ps",
      "-upper",
      "-version"
    ]);
    FILE_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
      "--brief",
      "--mime",
      "--mime-type",
      "--mime-encoding",
      "--dereference",
      "--uncompress",
      "--keep-going",
      "--no-pad",
      "--help",
      "--version"
    ]);
    FILE_SAFE_BOOL_SHORT = /* @__PURE__ */ new Set(["b", "i", "L", "z", "k", "N", "h", "v"]);
    AWK_DANGEROUS_PROGRAM_RE = /[>|@]|::|inplace|\b(?:system|getline|ARGV|ARGC|ENVIRON|SYMTAB|FUNCTAB|PROCINFO|close|fflush|BEGIN|END|BEGINFILE|ENDFILE)\b/i;
  }
});

// packages/core/lib/shell-targets.mjs
function normalizePosixPath(p) {
  const raw = String(p ?? "");
  const s = IS_WIN32 ? raw.replace(/\\/g, "/") : raw;
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}
function posixBasename(p) {
  const clean = normalizePosixPath(p);
  if (!clean) return "";
  const idx = clean.lastIndexOf("/");
  return idx === -1 ? clean : clean.slice(idx + 1);
}
function analyzeCopyMoveArgs(verb, args, { collectTargets = true } = {}) {
  const spec = COPY_MOVE_SPECS[verb];
  if (!spec) return { opaque: true, targets: [] };
  const targetDirs = [];
  const positionals = [];
  let afterDoubleDash = false;
  let opaque = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === "(" || arg === ")") continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-") && arg.length > 1) {
      if (positionals.length > 0) opaque = true;
      if (arg.startsWith("--")) {
        const eqIdx = arg.indexOf("=");
        const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
        const inlineVal = eqIdx === -1 ? null : arg.slice(eqIdx + 1);
        if (verb !== "rsync" && opt.length >= 3 && "--target-directory".startsWith(opt)) {
          opaque = true;
          const val = inlineVal !== null ? inlineVal : args[++i];
          if (val) targetDirs.push(val);
          continue;
        }
        if (inlineVal === null && spec.longBool.has(opt)) continue;
        if (spec.longValue.has(opt)) {
          const val = inlineVal !== null ? inlineVal : args[++i];
          if (!val) opaque = true;
          continue;
        }
        opaque = true;
        continue;
      }
      for (let j = 1; j < arg.length; j += 1) {
        const ch = arg[j];
        if (spec.shortBool.includes(ch)) continue;
        if (spec.shortValue.includes(ch)) {
          if (j === arg.length - 1) {
            if (i + 1 < args.length) i += 1;
            else opaque = true;
          }
          break;
        }
        if (verb !== "rsync" && ch === "t") {
          opaque = true;
          const attached = arg.slice(j + 1);
          const val = attached || args[++i];
          if (val) targetDirs.push(val);
          break;
        }
        opaque = true;
        break;
      }
      continue;
    }
    positionals.push(arg);
  }
  if (verb === "rsync") {
    if (positionals.length !== 2 || positionals.some((p) => p.endsWith("/") || p.includes(":"))) {
      opaque = true;
    }
  }
  let singleLnBase = "";
  if (targetDirs.length === 0 && verb === "ln" && positionals.length === 1) {
    singleLnBase = posixBasename(positionals[0]);
    if (!singleLnBase || singleLnBase === "." || singleLnBase === "..") opaque = true;
  }
  const uniqueDirs = targetDirs.length > 0 ? [...new Set(targetDirs)] : [];
  let activeCleanDir = null;
  let srcEnd = 0;
  let synthLimitExceeded = false;
  if (uniqueDirs.length === 1 && positionals.length > 0) {
    activeCleanDir = normalizePosixPath(uniqueDirs[0]);
    srcEnd = positionals.length;
  } else if (uniqueDirs.length === 0 && positionals.length >= 2) {
    activeCleanDir = normalizePosixPath(positionals[positionals.length - 1]);
    srcEnd = positionals.length - 1;
  }
  if (activeCleanDir !== null && (activeCleanDir.length > COPY_MOVE_MAX_DIR_LEN || activeCleanDir.length * srcEnd > COPY_MOVE_MAX_SYNTH_BYTES)) {
    opaque = true;
    synthLimitExceeded = true;
  }
  if (!collectTargets) return { opaque, targets: [] };
  const targets = /* @__PURE__ */ new Set();
  for (const dir of uniqueDirs) targets.add(dir);
  for (const pos of positionals) targets.add(pos);
  if (activeCleanDir !== null && !synthLimitExceeded) {
    const prefix = activeCleanDir === "" || activeCleanDir === "." ? "" : `${activeCleanDir}/`;
    const seenBases = /* @__PURE__ */ new Set();
    for (let k = 0; k < srcEnd; k += 1) {
      const base = posixBasename(positionals[k]);
      if (!base || base === "." || base === ".." || seenBases.has(base)) continue;
      seenBases.add(base);
      targets.add(prefix ? `${prefix}${base}` : base);
    }
  } else if (singleLnBase && singleLnBase !== "." && singleLnBase !== "..") {
    targets.add(singleLnBase);
  }
  return { opaque, targets: [...targets] };
}
function isOpaqueCopyMoveArgs(verb, args) {
  return analyzeCopyMoveArgs(verb, args, { collectTargets: false }).opaque;
}
function isOpaqueChmodChownArgs(args) {
  let afterDoubleDash = false;
  let sawPositional = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === "(" || arg === ")") continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-") && arg.length > 1) {
      if (sawPositional) return true;
      if (arg.startsWith("--")) {
        if (!CHMOD_CHOWN_SAFE_LONG.has(arg)) return true;
        continue;
      }
      for (let j = 1; j < arg.length; j += 1) {
        if (!CHMOD_CHOWN_SAFE_SHORT.includes(arg[j])) return true;
      }
      continue;
    }
    sawPositional = true;
  }
  return false;
}
function extractFindDeleteTargets(args, out) {
  if (!args.includes("-delete")) return;
  let i = 0;
  while (i < args.length) {
    const tok = args[i];
    if (tok === "(" || tok === ")") {
      i += 1;
      continue;
    }
    if (tok === "-H" || tok === "-L" || tok === "-P" || /^-O[0-3]?$/.test(tok)) {
      i += 1;
      continue;
    }
    if (tok === "-D") {
      i += 2;
      continue;
    }
    break;
  }
  let found = 0;
  while (i < args.length) {
    const tok = args[i];
    if (!tok || tok === "(" || tok === ")" || tok === "!" || tok === "," || tok.startsWith("-")) break;
    out.add(tok);
    found += 1;
    i += 1;
  }
  if (found === 0) out.add(".");
}
function extractVerbTargetPaths(u, out, mutatingVerbs) {
  const { verb, args } = u;
  if (verb === "curl") {
    for (const target of analyzeCurlArgs(args).targets) out.add(target);
    return;
  }
  if (verb === "wget") {
    for (const target of analyzeWgetArgs(args).targets) out.add(target);
    return;
  }
  if (verb === "sort") {
    for (const target of analyzeSortArgs(args).targets) out.add(target);
    return;
  }
  if (verb === "uniq") {
    for (const target of analyzeUniqArgs(args).targets) out.add(target);
    return;
  }
  if (verb === "xxd") {
    for (const target of analyzeXxdArgs(args).targets) out.add(target);
    return;
  }
  if (verb === "find") {
    extractFindDeleteTargets(args, out);
    return;
  }
  if (verb === "dd") {
    for (const arg of args) {
      if (arg.startsWith("of=")) {
        const val = arg.slice(3);
        if (val) out.add(val);
      }
    }
    return;
  }
  if (verb === "npm") {
    for (const target of analyzeNpmArgs(args).targets) out.add(target);
    return;
  }
  if (COPY_MOVE_VERBS.has(verb)) {
    for (const target of analyzeCopyMoveArgs(verb, args).targets) out.add(target);
    return;
  }
  if (!mutatingVerbs.has(verb)) return;
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === "(" || arg === ")") continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) {
      for (const prefix of ["--output=", "--output-file=", "--target-directory="]) {
        if (arg.startsWith(prefix) && arg.length > prefix.length) {
          out.add(arg.slice(prefix.length));
        }
      }
      continue;
    }
    out.add(arg);
  }
}
function isOpaqueFindArgs(args, rawSeg = "") {
  if (args.some((a) => FIND_OPAQUE_FLAGS.has(a))) return true;
  if (!args.includes("-delete")) return false;
  if (rawSeg) {
    if (/[<>]/.test(rawSeg)) return true;
    const findMatch = /(?:^|[ \t])find(?=$|[ \t])/.exec(rawSeg);
    const delMatch = /[ \t]-delete(?=$|[ \t])/.exec(rawSeg);
    if (!findMatch || !delMatch || delMatch.index < findMatch.index) return true;
  }
  return args.some((a) => a === "-L" || a === "-H" || a === "-follow" || a === "-files0-from" || a.startsWith("-files0-from=") || /[\n;|&]/.test(a));
}
function hasObfuscatedOption(u) {
  if (!u.argObfuscated || u.argObfuscated.length === 0) return false;
  for (let i = 0; i < u.args.length; i += 1) {
    const arg = u.args[i];
    if (arg === "--") break;
    if (u.verb === "find" && FIND_PATTERN_VALUE_FLAGS.has(arg)) {
      if (u.argObfuscated[i]) return true;
      i += 1;
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1 && u.argObfuscated[i]) return true;
  }
  return false;
}
function singleLiteralInterpreterWriteTarget(text) {
  for (const re of SINGLE_LITERAL_INTERPRETER_WRITES) {
    const m = re.exec(text);
    if (m) return m[1];
  }
  return null;
}
function analyzeNpmArgs(args, isCompoundOrRedirected = false) {
  const clean = args.filter((a) => a && a !== "(" && a !== ")");
  const sub = clean[0] ?? "";
  if (NPM_OPAQUE_SUBCOMMANDS.has(sub) || sub.startsWith("-") && !isSafeVersionOrHelpOnly("npm", clean)) {
    return { mutating: true, opaque: true, targets: NPM_INSTALL_TARGET_PATHS };
  }
  if (sub !== "install") {
    return { mutating: false, opaque: false, targets: [] };
  }
  const rest = clean.slice(1);
  const isSinglePureRegistryPkg = !isCompoundOrRedirected && rest.length === 1 && !rest[0].startsWith("-") && !rest[0].includes("..") && !rest[0].includes(":") && !NPM_TARBALL_EXT_RE.test(rest[0]) && NPM_PURE_REGISTRY_SPEC_RE.test(rest[0]);
  return {
    mutating: true,
    opaque: !isSinglePureRegistryPkg,
    targets: NPM_INSTALL_TARGET_PATHS
  };
}
var COPY_MOVE_VERBS, COPY_MOVE_SPECS, CHMOD_CHOWN_SAFE_LONG, CHMOD_CHOWN_SAFE_SHORT, COPY_MOVE_MAX_DIR_LEN, COPY_MOVE_MAX_SYNTH_BYTES, IS_WIN32, FIND_MUTATING_FLAGS, FIND_OPAQUE_FLAGS, FIND_PATTERN_VALUE_FLAGS, FIND_CWD_FLAGS, SINGLE_LITERAL_INTERPRETER_WRITES, NPM_OPAQUE_SUBCOMMANDS, NPM_PURE_REGISTRY_SPEC_RE, NPM_TARBALL_EXT_RE, NPM_INSTALL_TARGET_PATHS;
var init_shell_targets = __esm({
  "packages/core/lib/shell-targets.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_shell_prefix();
    init_shell_filters();
    COPY_MOVE_VERBS = /* @__PURE__ */ new Set(["cp", "mv", "install", "ln", "rsync"]);
    COPY_MOVE_SPECS = {
      cp: {
        longBool: /* @__PURE__ */ new Set(["--force", "--interactive", "--no-clobber", "--verbose", "--update"]),
        longValue: /* @__PURE__ */ new Set(),
        shortBool: "finpvu",
        shortValue: ""
      },
      mv: {
        longBool: /* @__PURE__ */ new Set(["--force", "--interactive", "--no-clobber", "--verbose", "--update"]),
        longValue: /* @__PURE__ */ new Set(),
        shortBool: "finvu",
        shortValue: ""
      },
      install: {
        longBool: /* @__PURE__ */ new Set(["--verbose", "--preserve-timestamps", "--compare"]),
        longValue: /* @__PURE__ */ new Set(["--mode"]),
        shortBool: "vpC",
        shortValue: "m"
      },
      ln: {
        longBool: /* @__PURE__ */ new Set(["--symbolic", "--force", "--interactive", "--no-dereference", "--verbose"]),
        longValue: /* @__PURE__ */ new Set(),
        shortBool: "sfinv",
        shortValue: ""
      },
      rsync: {
        longBool: /* @__PURE__ */ new Set(["--quiet", "--verbose", "--dry-run", "--checksum", "--times", "--update", "--compress"]),
        longValue: /* @__PURE__ */ new Set(),
        shortBool: "qvnctuz",
        shortValue: ""
      }
    };
    CHMOD_CHOWN_SAFE_LONG = /* @__PURE__ */ new Set(["--silent", "--quiet", "--verbose", "--changes"]);
    CHMOD_CHOWN_SAFE_SHORT = "fvc";
    COPY_MOVE_MAX_DIR_LEN = 4096;
    COPY_MOVE_MAX_SYNTH_BYTES = 262144;
    IS_WIN32 = process.platform === "win32";
    FIND_MUTATING_FLAGS = /* @__PURE__ */ new Set([
      "-delete",
      "-exec",
      "-execdir",
      "-ok",
      "-okdir",
      "-fls",
      "-fprint",
      "-fprint0",
      "-fprintf"
    ]);
    FIND_OPAQUE_FLAGS = /* @__PURE__ */ new Set([
      "-exec",
      "-execdir",
      "-ok",
      "-okdir",
      "-fls",
      "-fprint",
      "-fprint0",
      "-fprintf"
    ]);
    FIND_PATTERN_VALUE_FLAGS = /* @__PURE__ */ new Set([
      "-name",
      "-iname",
      "-path",
      "-ipath",
      "-wholename",
      "-iwholename",
      "-regex",
      "-iregex",
      "-lname",
      "-ilname"
    ]);
    FIND_CWD_FLAGS = /* @__PURE__ */ new Set(["-execdir", "-okdir"]);
    SINGLE_LITERAL_INTERPRETER_WRITES = [
      /^[ \t]*node[ \t]+(?:-[ep]|--eval|--print)[ \t]+"require\('(?:node:)?fs'\)\.(?:writeFileSync|appendFileSync)\('([A-Za-z0-9_./-]+)',[ \t]*'[^'"\\$`\0\r\n]*'\);?"[ \t]*$/,
      /^[ \t]*node[ \t]+(?:-[ep]|--eval|--print)[ \t]+'require\("(?:node:)?fs"\)\.(?:writeFileSync|appendFileSync)\("([A-Za-z0-9_./-]+)",[ \t]*"[^'"\\$`\0\r\n]*"\);?'[ \t]*$/,
      /^[ \t]*python3?[ \t]+-c[ \t]+"open\('([A-Za-z0-9_./-]+)',[ \t]*'[wa]'\)\.write\('[^'"\\$`\0\r\n]*'\)"[ \t]*$/,
      /^[ \t]*python3?[ \t]+-c[ \t]+'open\("([A-Za-z0-9_./-]+)",[ \t]*"[wa]"\)\.write\("[^'"\\$`\0\r\n]*"\)'[ \t]*$/,
      /^[ \t]*ruby[ \t]+-e[ \t]+"File\.write\('([A-Za-z0-9_./-]+)',[ \t]*'[^'"\\$`\0\r\n]*'\)"[ \t]*$/,
      /^[ \t]*ruby[ \t]+-e[ \t]+'File\.write\("([A-Za-z0-9_./-]+)",[ \t]*"[^'"\\$`#\0\r\n]*"\)'[ \t]*$/
    ];
    NPM_OPAQUE_SUBCOMMANDS = /* @__PURE__ */ new Set([
      "i",
      "ci",
      "update",
      "up",
      "upgrade",
      "uninstall",
      "un",
      "remove",
      "rm",
      "r",
      "add",
      "rebuild",
      "rb",
      "link",
      "ln",
      "unlink",
      "it",
      "install-test"
    ]);
    NPM_PURE_REGISTRY_SPEC_RE = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*(?:@[A-Za-z0-9._^~>=<*-]+)?$/;
    NPM_TARBALL_EXT_RE = /\.(?:tgz|tar\.gz|tar)$/i;
    NPM_INSTALL_TARGET_PATHS = ["package.json", "package-lock.json", "npm-shrinkwrap.json", "node_modules"];
  }
});

// packages/core/lib/shell-paths.mjs
function looksPathLike(value) {
  return !value.startsWith("-") && !value.includes("=") && /^[A-Za-z0-9_./@+-]+$/.test(value) && (/[/\\]/.test(value) || /\.[A-Za-z0-9]+$/.test(value));
}
function looksBarePathLike(value) {
  return !value.startsWith("-") && !value.includes("=") && /^[A-Za-z0-9_./@+-]+$/.test(value);
}
function keyValuePath(value) {
  const match = value.match(/^(?:--?[A-Za-z0-9_-]+|[A-Za-z_][A-Za-z0-9_-]*)=(.+)$/);
  if (!match) return null;
  const path = match[1].replace(/^["']|["']$/g, "");
  return looksPathLike(path) ? path : null;
}
function isBareKvKey(key) {
  return BARE_KV_KEYS.has(key) || key.length >= 3 && "--chdir".startsWith(key) || key.length >= 5 && "--chroot".startsWith(key);
}
function createBoundedPathSink(out, maxBytes) {
  let emittedBytes = 0;
  return {
    add(value) {
      if (!value || out.has(value) || emittedBytes + value.length > maxBytes) return false;
      out.add(value);
      emittedBytes += value.length;
      return true;
    },
    has(value) {
      return out.has(value);
    },
    get remaining() {
      return Math.max(0, maxBytes - emittedBytes);
    }
  };
}
function collectTokenAndQuotedPaths(stripped, out, { maxBytes } = {}) {
  const budget = maxBytes ?? stripped.length * 2 + 256;
  let emittedBytes = 0;
  const addBounded = (val) => {
    if (!val || out.has(val) || emittedBytes + val.length > budget) return;
    out.add(val);
    emittedBytes += val.length;
  };
  const quotedPathPattern = /["'`]([^"'`\n/\\]*[/\\][^"'`\n]*)["'`]/g;
  let quoted;
  while ((quoted = quotedPathPattern.exec(stripped)) !== null) {
    if (looksPathLike(quoted[1])) addBounded(quoted[1]);
  }
  const seenTokens = /* @__PURE__ */ new Set();
  for (const token of tokenizeShellWords(stripped, { keepEmpty: false })) {
    if (seenTokens.has(token)) continue;
    seenTokens.add(token);
    const path = keyValuePath(token);
    if (path) {
      addBounded(path);
      continue;
    }
    const eq = token.indexOf("=");
    if (eq > 0 && eq + 1 < token.length) {
      const key = token.slice(0, eq);
      if (isBareKvKey(key)) {
        const rhs = token.slice(eq + 1).replace(/^["']|["']$/g, "");
        if (key === "CDPATH") {
          for (const entry of rhs.split(":")) {
            if (looksPathLike(entry) || looksBarePathLike(entry)) addBounded(entry);
          }
        } else if (looksPathLike(rhs) || looksBarePathLike(rhs)) {
          addBounded(rhs);
        }
      }
      continue;
    }
    if (looksPathLike(token) || looksBarePathLike(token)) addBounded(token);
  }
}
var BARE_KV_KEYS;
var init_shell_paths = __esm({
  "packages/core/lib/shell-paths.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_shell_words();
    BARE_KV_KEYS = /* @__PURE__ */ new Set([
      "--chdir",
      "--work-tree",
      "--git-dir",
      "--directory",
      "--chroot",
      "GIT_WORK_TREE",
      "GIT_DIR",
      "CDPATH",
      "-C",
      "-D",
      "-R",
      "--output",
      "--output-file",
      "--test-reporter-destination",
      "--reporter-destination",
      "--out-file"
    ]);
  }
});

// packages/core/lib/shell.mjs
function shellTokens(text) {
  return tokenizeShellWords(scanShellStructure(text).stripped, { keepEmpty: false });
}
function unwrapDetailed(seg, carry = null) {
  const detailed = tokenizeCommandWordsDetailed(seg, { keepEmpty: true });
  const words = detailed.map((d) => d.word);
  return { words, detailed, unwrap: unwrapCommandPrefix(words, detailed, createKeywordState(carry)) };
}
function segmentEntries(scan) {
  const segs = scan.segments ?? [scan.stripped];
  const out = [];
  const seen = segs.length > 8 ? /* @__PURE__ */ new Map() : null;
  let carry = createKeywordState();
  for (let segIdx = 0; segIdx < segs.length; segIdx += 1) {
    if (scan.caseBreakBeforeSeg?.has(segIdx)) carry = { ...carry, inCaseBody: false };
    const seg = trimPosix(segs[segIdx]);
    if (!seg) continue;
    const key = `${keywordStateKey(carry)}:${seg}`;
    if (seen?.has(key)) {
      const prev = seen.get(key);
      if (prev) {
        carry = prev.unwrap.kwCarry;
        if (out.length === 1) out.push(prev);
      }
      continue;
    }
    const parsed = unwrapDetailed(seg, carry);
    carry = parsed.unwrap.kwCarry;
    const entry = parsed.words.length > 0 ? { seg, ...parsed } : null;
    if (seen) seen.set(key, entry);
    if (entry) out.push(entry);
  }
  return out;
}
function hasFlagOrPrefix(args, flag) {
  return args.some((a) => a === flag || a.startsWith(`${flag}=`));
}
function segmentHasMutation(u) {
  if (u.mutating || MUTATING_VERBS.has(u.verb)) return true;
  if (u.verb === "printf" && printfHasVarAssign(u.args)) return true;
  if (u.verb === "sed" && analyzeSedSegment(u.args).mutating) return true;
  if (u.verb === "perl" && (u.args.some((a) => /^-[a-zA-Z]*i/.test(a)) || hasFlagOrPrefix(u.args, "--in-place"))) return true;
  if (AWK_VERBS.has(u.verb) && analyzeAwkSegment(u.args).mutating) return true;
  if (u.verb === "curl" && analyzeCurlArgs(u.args).mutating) return true;
  if (u.verb === "wget" && analyzeWgetArgs(u.args).mutating) return true;
  if (u.verb === "sort" && analyzeSortArgs(u.args).mutating) return true;
  if (u.verb === "uniq" && analyzeUniqArgs(u.args).mutating) return true;
  if (u.verb === "xxd" && analyzeXxdArgs(u.args).mutating) return true;
  if (u.verb === "file" && analyzeFileArgs(u.args).mutating) return true;
  if (u.verb === "find" && u.args.some((a) => FIND_MUTATING_FLAGS.has(a))) return true;
  if (u.verb === "git" && GIT_MUTATING_SUBCOMMANDS.has(gitSubcommand(u.args))) return true;
  if (u.verb === "npm" && analyzeNpmArgs(u.args).mutating) return true;
  return false;
}
function isReadOnlySegment(segment, parsed = null) {
  if (NON_POSIX_WHITESPACE_RE.test(segment) || segment.includes("\0")) return false;
  if (/(?:^|[;&|() \t])(?:GIT_EXTERNAL_DIFF|NODE_OPTIONS|BASH_ENV|ENV)=/.test(segment)) return false;
  const { words, detailed, unwrap: u } = parsed ?? unwrapDetailed(segment);
  if (words.length === 0 || u.opaque || u.verbObfuscated || !isTrustedVerbPath(u.rawVerb)) return false;
  if (u.envAssignments.some((name) => isDangerousEnvVar(name) || isCwdEnvVar(name))) return false;
  if (words[0] === "git" && (gitHasDangerousGlobalFlag(u.args) || words.some((w) => w === "--ext-diff" || w === "--textconv"))) return false;
  if (words[0] === "adlc" && hasFlagOrPrefix(words, "--record")) return false;
  if (u.verb === "rg" && (hasFlagOrPrefix(u.args, "--pre") || hasFlagOrPrefix(u.args, "--pre-glob") || hasFlagOrPrefix(u.args, "--hostname-bin"))) return false;
  if (isReadOnlyGitBranch(segment) || isReadOnlyNodeTest(segment) || isReadOnlyNodeCheck(segment) || isReadOnlyNpmTest(segment) || isReadOnlyAdlcHollowTest(segment) || isReadOnlyAdlcPreflight(segment) || isReadOnlyAdlcRailsGuard(segment)) {
    return true;
  }
  if (detailed[0]?.obfuscated) return false;
  if (SIMPLE_READ_ONLY_VERBS.has(words[0])) return true;
  if (words[0] === "git" && !detailed[1]?.obfuscated && GIT_READONLY_SUBCOMMANDS.has(words[1])) return true;
  if (words[0] === "sed" && words[1] === "-n" && !detailed[1]?.obfuscated) return true;
  if (words[0] === "adlc" && !detailed[1]?.obfuscated) {
    if (words[1] === "flail-detector") return true;
    if (words[1] === "run" && !detailed[2]?.obfuscated && (words[2] === "p3" || words[2] === "p4")) return true;
  }
  return false;
}
function hasMutationFromScan(scan, entries) {
  if (scan.hasFileRedirect) return true;
  for (const { unwrap: u } of entries) {
    if (segmentHasMutation(u) || hasInterpreterArgMutation(u)) return true;
  }
  return false;
}
function hasOpaqueMutationFromScan(scan, entries) {
  const cmd = scan.stripped;
  if (scan.hasProcessSubstitution || scan.unterminated || scan.hasOpaqueSyntax || scan.hasNonPosixWhitespace) return true;
  const hasSingleLiteralWrite = singleLiteralInterpreterWriteTarget(cmd) !== null;
  if (/(?:^|[;&|()\n][ \t]*)(?:eval|exec|source|\.)[ \t]+\S+/.test(cmd)) return true;
  const isCompoundOrRedirected = scan.hasFileRedirect || entries.length > 1;
  for (const entry of entries) {
    const { seg, words, unwrap: u } = entry;
    if (u.opaque || u.verbObfuscated) return true;
    const allowLocalExpanding = u.verb === "" && !u.usedEnvWrapper && scan.hasExpansion;
    if (u.envAssignments.some((name) => isDangerousEnvVar(name) && !(allowLocalExpanding && isBenignLocalAssignVar(name)))) return true;
    if (segmentHasOpaqueInterpreterFlag(words, hasSingleLiteralWrite)) return true;
    const isMut = segmentHasMutation(u) || hasInterpreterArgMutation(u);
    if (isMut && (scan.hadLineContinuation || hasObfuscatedOption(u))) return true;
    if (u.rawVerb && !isTrustedVerbPath(u.rawVerb) && (isCompoundOrRedirected || isMut)) return true;
    if (u.verb === "git" && (gitHasDangerousGlobalFlag(u.args) || GIT_MUTATING_SUBCOMMANDS.has(gitSubcommand(u.args)))) return true;
    if (u.verb === "patch" || u.verb === "tar" || u.verb === "unzip" || u.verb === "xargs" || u.verb === "mktemp" || u.verb === "[[") return true;
    if ((u.verb === "test" || u.verb === "[") && isOpaqueTestArgs(u.args)) return true;
    if (u.verb === "printf" && printfHasVarAssign(u.args)) return true;
    if (u.verb === "ln" && isCompoundOrRedirected) return true;
    if (COPY_MOVE_VERBS.has(u.verb) && isOpaqueCopyMoveArgs(u.verb, u.args)) return true;
    if ((u.verb === "chmod" || u.verb === "chown") && isOpaqueChmodChownArgs(u.args)) return true;
    if (u.verb === "sed" && analyzeSedSegment(u.args).opaque) return true;
    if (u.verb === "curl" && analyzeCurlArgs(u.args).opaque) return true;
    if (u.verb === "wget" && analyzeWgetArgs(u.args).opaque) return true;
    if (u.verb === "sort" && analyzeSortArgs(u.args).opaque) return true;
    if (u.verb === "uniq" && analyzeUniqArgs(u.args).opaque) return true;
    if (u.verb === "xxd" && analyzeXxdArgs(u.args).opaque) return true;
    if (u.verb === "file" && analyzeFileArgs(u.args).opaque) return true;
    if (u.verb === "find" && isOpaqueFindArgs(u.args, seg)) return true;
    if (AWK_VERBS.has(u.verb) && analyzeAwkSegment(u.args).opaque) return true;
    if (u.verb === "rg" && (hasFlagOrPrefix(u.args, "--pre") || hasFlagOrPrefix(u.args, "--pre-glob") || hasFlagOrPrefix(u.args, "--hostname-bin"))) return true;
    if (u.verb === "adlc" && u.args[0] === "hollow-test" && !isReadOnlyAdlcHollowTest(seg)) return true;
    if (u.verb === "adlc" && u.args[0] === "preflight" && !isReadOnlyAdlcPreflight(seg)) return true;
    if (u.verb === "adlc" && u.args[0] === "rails-guard" && !isReadOnlyAdlcRailsGuard(seg)) return true;
    if (u.verb === "npm") {
      if (analyzeNpmArgs(u.args, isCompoundOrRedirected).opaque) return true;
      if (isMut && !isCompoundOrRedirected) continue;
    }
    const vOpts = { hasInputRedirect: scan.hasInputRedirect, hasPipe: scan.hasPipe, hasEnvAssignments: u.envAssignments.length > 0, hasObfuscatedArgs: u.argObfuscated.some(Boolean) };
    if (SHELL_BIN_VERBS.has(u.verb) && !isSafeVersionOrHelpOnly(u.verb, u.args, vOpts)) return true;
    if ((u.verb === "eval" || u.verb === "exec" || u.verb === "source" || u.verb === ".") && u.args.length > 0) return true;
    if (u.verb === "node") {
      if (isReadOnlyNodeTest(seg) && !(isCompoundOrRedirected && hasFlagOrPrefix(u.args, "--test-reporter-destination"))) continue;
      if (isReadOnlyNodeCheck(seg) || isSafeVersionOrHelpOnly(u.verb, u.args, vOpts)) continue;
      if (hasSingleLiteralWrite && entries.length === 1) continue;
      return true;
    }
    if (INTERPRETER_VERBS.has(u.verb)) {
      if (isSafeVersionOrHelpOnly(u.verb, u.args, vOpts)) continue;
      if (hasSingleLiteralWrite && entries.length === 1 && (u.verb === "python" || u.verb === "python3" || u.verb === "ruby")) continue;
      return true;
    }
    if (isCompoundOrRedirected || isMut) {
      const knownTransparent = (u.verb === "git" ? isReadOnlyGitSegment(seg, u) : isReadOnlySegment(seg, entry)) || SAFE_STDOUT_VERBS.has(u.verb) || MUTATING_VERBS.has(u.verb) || KNOWN_TRANSPARENT_VERBS.has(u.verb) || AWK_VERBS.has(u.verb);
      if (!knownTransparent) return true;
    }
  }
  return false;
}
function hasWriteOptionFromScan(scan) {
  const s = scan.stripped;
  if (!s.includes("-")) return false;
  if (/(?:^|[\s"'])--(?:output|output-file|test-reporter-destination|reporter-destination|out-file|save|write|in-place|pre|pre-glob|hostname-bin)['"]?(?:=|\s+)\S+/.test(s)) {
    return true;
  }
  const words = tokenizeShellWords(s, { keepEmpty: false });
  for (let i = 0; i < words.length; i += 1) {
    const m = WRITE_OPTION_WORD_RE.exec(words[i]);
    if (!m) continue;
    if (m[1] !== void 0 && m[1].length > 0 || m[1] === void 0 && words[i + 1]?.length > 0) return true;
  }
  return false;
}
function changesCwdFromScan(scan, entries) {
  const s = scan.stripped;
  if (/(^|[ \t\n;&|()])(?:cd|pushd|popd)\b/.test(s)) return true;
  for (const { unwrap: u } of entries) {
    if (u.changesCwd || u.verb === "cd" || u.verb === "pushd" || u.verb === "popd") return true;
    if (u.envAssignments.some(isCwdEnvVar)) return true;
    if (u.verb === "find" && u.args.some((a) => FIND_CWD_FLAGS.has(a))) return true;
    if (u.verb === "git" && gitHasCwdFlag(u.args)) return true;
  }
  return false;
}
function isPositivelyReadOnlyFromScan(normalized, scan, entries, prechecked = null) {
  if (normalized === "") return true;
  if (scan.unterminated || scan.segments === null || scan.hasProcessSubstitution || scan.hasExpansion || scan.hasFileRedirect || scan.hasOpaqueSyntax || scan.hasNonPosixWhitespace) {
    return false;
  }
  const mutating = prechecked ? prechecked.mutating : hasMutationFromScan(scan, entries);
  const opaque = prechecked ? prechecked.opaque : hasOpaqueMutationFromScan(scan, entries);
  const changesCwd = prechecked ? prechecked.changesCwd : changesCwdFromScan(scan, entries);
  if (mutating || opaque || changesCwd) return false;
  return entries.every((entry) => isReadOnlySegment(entry.seg, entry));
}
function extractGitCwdTargets(args, out) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (!tok || tok === "--") break;
    if (tok === "-C" || tok === "--work-tree" || tok === "--git-dir") {
      if (args[i + 1]) out.add(args[i + 1]);
      i += 1;
      continue;
    }
    if (tok === "-c" || tok === "--namespace" || tok === "--super-prefix" || tok === "--config-env") {
      i += 1;
      continue;
    }
    if (tok.startsWith("-C") && tok.length > 2) {
      out.add(tok.slice(2));
      continue;
    }
    if (tok.startsWith("--work-tree=") && tok.length > 12) {
      out.add(tok.slice(12));
      continue;
    }
    if (tok.startsWith("--git-dir=") && tok.length > 10) {
      out.add(tok.slice(10));
      continue;
    }
    if (!tok.startsWith("-")) break;
  }
}
function collectShellPathsFromScan(scan, entries, out, rawLen) {
  const s = scan.stripped;
  const sink = createBoundedPathSink(out, rawLen * 2 + 256);
  const interpTarget = singleLiteralInterpreterWriteTarget(s);
  if (interpTarget) sink.add(interpTarget);
  for (const target of extractRedirectTargets(s, { alreadyStripped: true })) sink.add(target);
  for (const { unwrap: u } of entries) {
    if (u.wrapperWriteTargets?.length) {
      for (const target of u.wrapperWriteTargets) sink.add(target);
    }
    if (u.wrapperCwdTargets?.length) {
      for (const target of u.wrapperCwdTargets) sink.add(target);
    }
    if (u.verb === "git") extractGitCwdTargets(u.args, sink);
    if (u.verb === "cd" || u.verb === "pushd") {
      let afterDd = false;
      for (const arg of u.args) {
        if (!arg || arg === "(" || arg === ")") continue;
        if (!afterDd && arg === "--") {
          afterDd = true;
          continue;
        }
        if (!afterDd && /^-[LPe@]+$/.test(arg)) continue;
        if (!afterDd && arg.startsWith("-")) {
          if (arg === "-") break;
          continue;
        }
        sink.add(arg);
        break;
      }
    }
    if (u.verb === "sed") {
      const sedInfo = analyzeSedSegment(u.args);
      for (const target of sedInfo.writeTargets) {
        if (target) sink.add(target);
      }
      if (sedInfo.inPlace) {
        for (const file of sedInfo.files) {
          if (file) sink.add(file);
        }
      }
    }
    if (AWK_VERBS.has(u.verb)) {
      const awkInfo = analyzeAwkSegment(u.args);
      if (awkInfo.inPlace) {
        for (const file of awkInfo.files) {
          if (file) sink.add(file);
        }
      }
    }
    extractVerbTargetPaths(u, sink, MUTATING_VERBS);
  }
  collectTokenAndQuotedPaths(s, sink, { maxBytes: sink.remaining });
}
function classifyShellCommand(text) {
  const command = String(text ?? "");
  const normalized = trimPosix(command);
  const scan = scanShellStructure(command);
  const entries = segmentEntries(scan);
  const mutating = hasMutationFromScan(scan, entries);
  const opaque = hasOpaqueMutationFromScan(scan, entries);
  const changesCwd = changesCwdFromScan(scan, entries);
  const expands = scan.hasExpansion;
  const writeOption = hasWriteOptionFromScan(scan);
  const readOnly = !mutating && !opaque && !expands && !changesCwd && !writeOption && !scan.hasProcessSubstitution && !scan.unterminated && !scan.hasOpaqueSyntax && !scan.hasNonPosixWhitespace && isPositivelyReadOnlyFromScan(normalized, scan, entries, { mutating, opaque, changesCwd });
  const paths = /* @__PURE__ */ new Set();
  if (!readOnly) collectShellPathsFromScan(scan, entries, paths, command.length);
  return { readOnly, mutating, opaque, changesCwd, expands, writeOption, paths: [...paths] };
}
var MUTATING_VERBS, GIT_MUTATING_SUBCOMMANDS, SIMPLE_READ_ONLY_VERBS, AWK_VERBS, KNOWN_TRANSPARENT_VERBS, WRITE_OPTION_WORD_RE;
var init_shell = __esm({
  "packages/core/lib/shell.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_shell_lexer();
    init_shell_prefix();
    init_shell_sed();
    init_shell_commands();
    init_shell_filters();
    init_shell_targets();
    init_shell_paths();
    MUTATING_VERBS = /* @__PURE__ */ new Set([
      "tee",
      "touch",
      "rm",
      "mv",
      "cp",
      "install",
      "dd",
      "truncate",
      "rsync",
      "chmod",
      "chown",
      "ln",
      "mkdir",
      "mktemp",
      "shred",
      "patch",
      "tar",
      "unzip",
      "rmdir",
      "unlink",
      "sudoedit"
    ]);
    GIT_MUTATING_SUBCOMMANDS = /* @__PURE__ */ new Set([
      "apply",
      "am",
      "checkout",
      "checkout-index",
      "restore",
      "reset",
      "clean",
      "merge",
      "rebase",
      "cherry-pick",
      "stash",
      "commit",
      "rm",
      "mv",
      "switch",
      "pull",
      "archive",
      "bundle",
      "config",
      "worktree",
      "submodule"
    ]);
    SIMPLE_READ_ONLY_VERBS = /* @__PURE__ */ new Set(["pwd", "ls", "rg", "grep", "cat", "head", "tail", "wc", "nl"]);
    AWK_VERBS = /* @__PURE__ */ new Set(["awk", "gawk", "mawk", "nawk"]);
    KNOWN_TRANSPARENT_VERBS = /* @__PURE__ */ new Set([
      "sed",
      "curl",
      "wget",
      "sort",
      "uniq",
      "xxd",
      "file",
      "find",
      "cd",
      "pushd",
      "popd",
      ""
    ]);
    WRITE_OPTION_WORD_RE = /^--(?:output|output-file|test-reporter-destination|reporter-destination|out-file|save|write|in-place|pre|pre-glob|hostname-bin)(?:=(.+)|$)/;
  }
});

// packages/core/lib/railpath.mjs
import { lstatSync as lstatSync11, readlinkSync, realpathSync } from "node:fs";
import { isAbsolute as isAbsolute5, join as join17, parse, relative as relative3, sep as sep2 } from "node:path";
function realpathOr(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}
function segmentsOf(p) {
  return p.replace(/^[A-Za-z]:[\\/]?/, "").split(/[\\/]+/).filter(Boolean);
}
function nativeSegmentsOf(p) {
  return IS_WIN322 ? segmentsOf(p) : p.split("/").filter(Boolean);
}
function lstatOrNull(p) {
  try {
    return lstatSync11(p);
  } catch {
    return null;
  }
}
function readlinkOrNull(p) {
  try {
    return readlinkSync(p);
  } catch {
    return null;
  }
}
function walk(start, segments) {
  const stack = [];
  for (let i = segments.length - 1; i >= 0; i -= 1) stack.push(segments[i]);
  let rootPrefix = parse(start).root;
  const curParts = nativeSegmentsOf(start);
  let missingDepth = 0;
  let hops = 0;
  const curPathAt = (len) => len === 0 ? rootPrefix : join17(rootPrefix, curParts.slice(0, len).join(sep2));
  const curPath = () => curParts.length === 0 ? rootPrefix : join17(rootPrefix, curParts.join(sep2));
  while (stack.length > 0) {
    const seg = stack.pop();
    if (seg === ".") continue;
    if (seg === "..") {
      if (curParts.length > 0) curParts.pop();
      if (missingDepth > 0) missingDepth -= 1;
      continue;
    }
    curParts.push(seg);
    if (missingDepth > 0) {
      missingDepth += 1;
      continue;
    }
    const next = curPath();
    const st = lstatOrNull(next);
    if (st === null) {
      missingDepth = 1;
      continue;
    }
    if (st.isSymbolicLink()) {
      const target = ++hops > MAX_SYMLINK_HOPS ? null : readlinkOrNull(next);
      if (target === null) return null;
      curParts.pop();
      if (isAbsolute5(target)) {
        rootPrefix = parse(target).root;
        curParts.length = 0;
      }
      const targetSegs = nativeSegmentsOf(target);
      for (let i = targetSegs.length - 1; i >= 0; i -= 1) stack.push(targetSegs[i]);
    }
  }
  const existingPath = missingDepth === 0 ? curPath() : curPathAt(curParts.length - missingDepth);
  return { path: curPath(), existingPath };
}
function resolveRailPath(filePath, root) {
  const realRoot = realpathOr(root);
  const start = isAbsolute5(filePath) ? parse(filePath).root : realRoot;
  const walked = walk(start, nativeSegmentsOf(filePath));
  const final = walked?.path ?? (isAbsolute5(filePath) ? filePath : join17(realRoot, filePath));
  const rel = relative3(realRoot, final);
  if (IS_WIN322) return rel.split("\\").join("/");
  if (!rel.includes("\\")) return rel;
  const backedByDisk = walked !== null ? relative3(realRoot, walked.existingPath).includes("\\") : lstatOrNull(final) !== null;
  if (!backedByDisk && !rel.includes("/")) {
    const winSegs = rel.split("\\");
    if (!winSegs.some((s) => s === "" || s === "." || s === "..") && lstatOrNull(join17(realRoot, ...winSegs)) !== null) {
      return winSegs.join("/");
    }
  }
  return rel;
}
function normalizeRailInput(p, { convertBackslashes = IS_WIN322 } = {}) {
  let raw = String(p ?? "").trim();
  if (convertBackslashes) raw = raw.replace(/\\/g, "/");
  if (!raw) return "";
  const absolute = raw.startsWith("/");
  const stack = [];
  for (const seg of raw.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else if (!absolute) {
        stack.push("..");
      }
      continue;
    }
    stack.push(seg);
  }
  const joined = stack.join("/");
  return absolute ? `/${joined}` : joined;
}
function isOutsideRootPath(rel) {
  return rel === ".." || rel.startsWith("../") || isAbsolute5(rel);
}
function matchAncestorDirNormalized(normDir, normRail) {
  if (!normRail) return false;
  if (normDir === "" || normDir === ".") return true;
  if (isOutsideRootPath(normDir)) return false;
  if (normRail === normDir || normRail.startsWith(`${normDir}/`)) return true;
  if (globMatch2(normRail, normDir)) return true;
  const railSegs = normRail.split("/");
  const dirSegs = normDir.split("/");
  if (dirSegs.length < railSegs.length) {
    const prefix = railSegs.slice(0, dirSegs.length).join("/");
    if (globMatch2(prefix, normDir)) return true;
  }
  const ddIdx = normRail.indexOf("**");
  if (ddIdx !== -1 && globMatch2(normRail.slice(0, ddIdx + 2), normDir)) {
    return true;
  }
  return false;
}
function matchRailNormalized(normRail, normTarget, checkAncestorDir) {
  if (!normRail) return false;
  if (isOutsideRootPath(normTarget)) return false;
  if (normTarget !== "" && normTarget !== "." && (normTarget === normRail || globMatch2(normRail, normTarget))) {
    return true;
  }
  if (checkAncestorDir) {
    return matchAncestorDirNormalized(normTarget, normRail);
  }
  return false;
}
function isRailMatch(rail, targetPath, { checkAncestorDir = false } = {}) {
  const rawRail = String(rail ?? "");
  const rawTarget = String(targetPath ?? "");
  if (matchRailNormalized(normalizeRailInput(rawRail), normalizeRailInput(rawTarget), checkAncestorDir)) {
    return true;
  }
  if (!IS_WIN322 && (rawRail.includes("\\") || rawTarget.includes("\\"))) {
    return matchRailNormalized(
      normalizeRailInput(rawRail, { convertBackslashes: true }),
      normalizeRailInput(rawTarget, { convertBackslashes: true }),
      checkAncestorDir
    );
  }
  return false;
}
var MAX_SYMLINK_HOPS, IS_WIN322;
var init_railpath = __esm({
  "packages/core/lib/railpath.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_glob();
    MAX_SYMLINK_HOPS = 40;
    IS_WIN322 = process.platform === "win32";
  }
});

// packages/core/lib/mutate-tuning.mjs
function identifierSegments(name) {
  return String(name).replace(/[_$\d]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])(?=[A-Z][a-z])/g, "$1 ").trim().split(/\s+/).filter(Boolean).map((s) => s.toLowerCase());
}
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
var DISCRETE_TAIL, MAGNITUDE_UNIT_TAIL, TUNING_PHRASES, MIN_TUNING_PHRASE_LEN, MAX_TUNING_PHRASE_LEN, TUNING_FIRST_CHARS;
var init_mutate_tuning = __esm({
  "packages/core/lib/mutate-tuning.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_js_lexer();
    DISCRETE_TAIL = /* @__PURE__ */ new Set([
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
    MAGNITUDE_UNIT_TAIL = /* @__PURE__ */ new Set([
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
    TUNING_PHRASES = /* @__PURE__ */ new Set([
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
    MIN_TUNING_PHRASE_LEN = Infinity;
    MAX_TUNING_PHRASE_LEN = 0;
    TUNING_FIRST_CHARS = /* @__PURE__ */ new Set();
    for (const phrase of TUNING_PHRASES) {
      if (phrase.length < MIN_TUNING_PHRASE_LEN) MIN_TUNING_PHRASE_LEN = phrase.length;
      if (phrase.length > MAX_TUNING_PHRASE_LEN) MAX_TUNING_PHRASE_LEN = phrase.length;
      TUNING_FIRST_CHARS.add(phrase[0]);
    }
  }
});

// packages/core/lib/structural-mutate.mjs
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
    let ok2 = false;
    if (before.endIdx >= 0) {
      if (before.word) {
        ok2 = !NON_CALL_KEYWORDS.has(before.word);
      } else if (before.endChar === "]") {
        ok2 = true;
      } else if (before.endChar === ")") {
        const matchingP = matchIdx[before.endIdx];
        if (matchingP > 0) {
          const prior = trailingWordBefore(masked, matchingP);
          ok2 = !(prior.word && NON_CALL_KEYWORDS.has(prior.word));
        } else {
          ok2 = true;
        }
      }
    }
    callParenCache.set(parenIdx, ok2);
    return ok2;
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
var EXEMPT_KEYS, NON_CALL_KEYWORDS, STRUCTURAL_FALLBACK_OPERATORS;
var init_structural_mutate = __esm({
  "packages/core/lib/structural-mutate.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_js_lexer();
    init_mutate_tuning();
    EXEMPT_KEYS = /* @__PURE__ */ new Set(["encoding", "recursive", "force"]);
    NON_CALL_KEYWORDS = /* @__PURE__ */ new Set([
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
    STRUCTURAL_FALLBACK_OPERATORS = Object.freeze([
      Object.freeze({
        name: "object-arg-key-drop",
        apply: dropObjectArgKey
      })
    ]);
  }
});

// packages/core/lib/mutate.mjs
var ARRAY_LITERAL_ELEMENT, ARRAY_LITERAL_RE;
var init_mutate = __esm({
  "packages/core/lib/mutate.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_js_lexer();
    init_mutate_tuning();
    init_structural_mutate();
    ARRAY_LITERAL_ELEMENT = String.raw`(?:'[^']*'|"[^"]*"|\`[^\`]*\`|[\w$.]+)`;
    ARRAY_LITERAL_RE = new RegExp(
      `\\[\\s*(${ARRAY_LITERAL_ELEMENT}(?:\\s*,\\s*${ARRAY_LITERAL_ELEMENT})+)\\s*\\]`
    );
  }
});

// packages/core/lib/text.mjs
var init_text = __esm({
  "packages/core/lib/text.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
  }
});

// packages/core/lib/dir-lock.mjs
var init_dir_lock = __esm({
  "packages/core/lib/dir-lock.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_durability();
    init_proc();
  }
});

// packages/core/lib/primitives.mjs
import {
  closeSync as closeSync10,
  constants as fsConstants6,
  fstatSync as fstatSync4,
  openSync as openSync10,
  readFileSync as readFileSync13,
  readSync as readSync5
} from "node:fs";
function readBoundedRegularFile(path, maxBytes = 8 * 1024 * 1024, { openSync: open = openSync10, fstatSync: fstat = fstatSync4, readSync: read = readSync5, closeSync: close = closeSync10 } = {}) {
  const fd = open(path, fsConstants6.O_RDONLY | fsConstants6.O_NOFOLLOW | fsConstants6.O_NONBLOCK);
  try {
    const st = fstat(fd);
    if (!st.isFile()) throw new Error("not a regular file");
    if (st.size > maxBytes) throw new Error(`${st.size} bytes exceeds ${maxBytes}`);
    const buf = Buffer.alloc(maxBytes + 1);
    let total = 0;
    for (; ; ) {
      const n = read(fd, buf, total, buf.length - total, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) throw new Error(`more than ${maxBytes} bytes (the file grew while it was read)`);
      if (total === buf.length) break;
    }
    return buf.subarray(0, total).toString("utf8");
  } finally {
    try {
      close(fd);
    } catch {
    }
  }
}
var SECRET_REDACT_RULES, VALID_ATTESTATION_MODES;
var init_primitives = __esm({
  "packages/core/lib/primitives.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_cli();
    init_secret_shapes();
    init_durability();
    init_dir_lock();
    SECRET_REDACT_RULES = SECRET_PATTERNS.map(([pattern]) => [
      new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`),
      pattern === INLINE_ASSIGNMENT ? "$1[REDACTED]" : "[REDACTED]"
    ]);
    VALID_ATTESTATION_MODES = Object.freeze(["self-context", "headless-cli", "api"]);
  }
});

// packages/core/lib/sandbox-runner.mjs
var SENSITIVE_HOME_DIRS, SENSITIVE_HOME_FILES, USER_EPHEMERAL_ROOTS;
var init_sandbox_runner = __esm({
  "packages/core/lib/sandbox-runner.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_primitives();
    SENSITIVE_HOME_DIRS = Object.freeze([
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
    SENSITIVE_HOME_FILES = Object.freeze([
      ".netrc",
      ".npmrc",
      ".git-credentials",
      ".claude.json",
      ".claude.json.backup"
    ]);
    USER_EPHEMERAL_ROOTS = Object.freeze([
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
  }
});

// packages/core/lib/syntax.mjs
import { fileURLToPath } from "node:url";
var TYPESCRIPT_WORKER;
var init_syntax = __esm({
  "packages/core/lib/syntax.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_sandbox_runner();
    TYPESCRIPT_WORKER = fileURLToPath(new URL("./syntax-check-typescript.mjs", import.meta.url));
  }
});

// packages/core/lib/inflight.mjs
var init_inflight = __esm({
  "packages/core/lib/inflight.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
  }
});

// packages/core/lib/cluster.mjs
var BASE_STOPWORDS;
var init_cluster = __esm({
  "packages/core/lib/cluster.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    BASE_STOPWORDS = Object.freeze(/* @__PURE__ */ new Set([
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
  }
});

// packages/core/lib/trusted-binary.mjs
var HOOK_SECRET_ENV_VARS;
var init_trusted_binary = __esm({
  "packages/core/lib/trusted-binary.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    HOOK_SECRET_ENV_VARS = Object.freeze([
      "ADLC_MANIFEST_KEY",
      "ADLC_MANIFEST_PRIVATE_KEY",
      "ADLC_ADMIN_KEY",
      "ADLC_SIGNING_KEY"
    ]);
  }
});

// packages/core/lib/diff-mask.mjs
var MASKED_SECRET, NAME, ASSIGNMENT_RULES, SHAPE_RULES, MASK_RULES;
var init_diff_mask = __esm({
  "packages/core/lib/diff-mask.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_secret_shapes();
    MASKED_SECRET = "[redacted]";
    NAME = String.raw`(?<![A-Za-z0-9])[A-Za-z0-9_.-]{0,48}?(?:secret|token|passw(?:or)?d|pwd|credentials?|api[-_]?key|access[-_]?key|private[-_]?key|auth[-_]?key|manifest[-_]?key|signing[-_]?key|admin[-_]?key)[A-Za-z0-9_.-]{0,48}["']?\s*(?::=|=>|[:=])\s*`;
    ASSIGNMENT_RULES = [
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
    SHAPE_RULES = SECRET_PATTERNS.filter(([pattern]) => pattern !== INLINE_ASSIGNMENT).map(([pattern]) => [new RegExp(pattern.source, `${pattern.flags}g`), () => MASKED_SECRET]);
    MASK_RULES = [...ASSIGNMENT_RULES, ...SHAPE_RULES];
  }
});

// packages/core/lib/workspace-root.mjs
import { existsSync as existsSync14, lstatSync as lstatSync12, readFileSync as readFileSync14, readlinkSync as readlinkSync2, realpathSync as realpathSync2, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename as basename3, dirname as dirname12, isAbsolute as isAbsolute6, join as join18, relative as relative4, resolve as resolve6 } from "node:path";
function readSmallRegularFile(filePath) {
  try {
    const st = lstatSync12(filePath);
    if (!st.isFile() || st.size > GITDIR_POINTER_MAX_BYTES) return null;
    return readFileSync14(filePath, "utf8");
  } catch {
    return null;
  }
}
function extractAllToolWorkdirs(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return [];
  const record2 = (
    /** @type {Record<string, unknown>} */
    args
  );
  const out = [];
  const seenRaw = /* @__PURE__ */ new Set();
  const pushVal = (val) => {
    if (typeof val !== "string") return;
    const trimmed3 = val.trim();
    if (!trimmed3 || seenRaw.has(trimmed3)) return;
    seenRaw.add(trimmed3);
    out.push(trimmed3);
  };
  for (const key of SHELL_WORKDIR_KEYS) {
    pushVal(record2[key]);
  }
  for (const containerKey of WORKDIR_CONTAINERS) {
    const nested = record2[containerKey];
    if (!nested || typeof nested !== "object" || Array.isArray(nested)) continue;
    const nestedRecord = (
      /** @type {Record<string, unknown>} */
      nested
    );
    for (const key of SHELL_WORKDIR_KEYS) {
      pushVal(nestedRecord[key]);
    }
  }
  return out;
}
function extractToolWorkdir(args) {
  return extractAllToolWorkdirs(args)[0] ?? null;
}
function hasConflictingToolWorkdirs(args, baseDir = process.cwd()) {
  const candidates = extractAllToolWorkdirs(args);
  if (candidates.length <= 1) return false;
  const anchor = typeof baseDir === "string" && baseDir.trim() ? baseDir : process.cwd();
  const resolved = new Set(
    candidates.map((w) => canonicalizePath(isAbsolute6(w) ? w : resolve6(anchor, w)))
  );
  return resolved.size > 1;
}
function canonicalizePath(targetPath) {
  const abs = resolve6(targetPath);
  let cur = abs;
  const pending = [];
  const seen = /* @__PURE__ */ new Set();
  for (let guard = 0; guard < 64; guard += 1) {
    try {
      const realBase = realpathSync2(cur);
      return pending.length === 0 ? realBase : join18(realBase, ...pending);
    } catch {
      if (seen.has(cur)) return abs;
      seen.add(cur);
      try {
        if (lstatSync12(cur).isSymbolicLink()) {
          cur = resolve6(dirname12(cur), readlinkSync2(cur));
          continue;
        }
      } catch {
      }
      const parent = dirname12(cur);
      if (parent === cur) return pending.length === 0 ? cur : join18(cur, ...pending);
      pending.unshift(basename3(cur));
      cur = parent;
    }
  }
  return abs;
}
function isPathInside(childPath, parentPath) {
  if (typeof childPath !== "string" || !childPath.trim()) return false;
  if (typeof parentPath !== "string" || !parentPath.trim()) return false;
  const rel = relative4(canonicalizePath(parentPath), canonicalizePath(childPath));
  return rel === "" || !rel.startsWith("..") && !isAbsolute6(rel);
}
function inspectGitCheckout(dir) {
  if (typeof dir !== "string" || !dir.trim()) return null;
  const gitEntry = join18(dir, ".git");
  let stats;
  try {
    stats = lstatSync12(gitEntry);
  } catch {
    return null;
  }
  if (stats.isDirectory()) {
    if (!existsSync14(join18(gitEntry, "HEAD"))) return null;
    const realGitDir = canonicalizePath(gitEntry);
    return { kind: "repo", gitDir: realGitDir, commonGitDir: realGitDir };
  }
  if (!stats.isFile() || stats.size > GITDIR_POINTER_MAX_BYTES) return null;
  let content;
  try {
    content = readFileSync14(gitEntry, "utf8");
  } catch {
    return null;
  }
  const trimmed3 = content.trimStart();
  if (!trimmed3.startsWith("gitdir:")) return null;
  const firstLine = trimmed3.split(/\r?\n/, 1)[0];
  const rawPtr = firstLine.slice("gitdir:".length).trim();
  if (!rawPtr) return null;
  const resolvedGitDir = resolve6(dir, rawPtr);
  try {
    const realGitDir = realpathSync2(resolvedGitDir);
    const realDir = realpathSync2(dir);
    const backRaw = readSmallRegularFile(join18(realGitDir, "gitdir"));
    const commonRaw = readSmallRegularFile(join18(realGitDir, "commondir"));
    if (backRaw && commonRaw) {
      const backTrimmed = backRaw.trim();
      const commonTrimmed = commonRaw.trim();
      if (backTrimmed && commonTrimmed) {
        const realBackDir = realpathSync2(dirname12(resolve6(realGitDir, backTrimmed)));
        const realCommon = realpathSync2(resolve6(realGitDir, commonTrimmed));
        const realWorktrees = realpathSync2(join18(realCommon, "worktrees"));
        const relWt = relative4(realWorktrees, realGitDir);
        const underWorktrees = relWt !== "" && !relWt.startsWith("..") && !isAbsolute6(relWt);
        if (realBackDir === realDir && underWorktrees && existsSync14(join18(realCommon, "HEAD"))) {
          return { kind: "worktree", gitDir: realGitDir, commonGitDir: realCommon };
        }
      }
      if (existsSync14(join18(realGitDir, "HEAD")) || existsSync14(join18(realGitDir, "commondir"))) {
        return { kind: "gitfile", gitDir: realGitDir, commonGitDir: null };
      }
    }
    if (existsSync14(join18(realGitDir, "HEAD")) || existsSync14(join18(realGitDir, "commondir"))) {
      return { kind: "gitfile", gitDir: realGitDir, commonGitDir: null };
    }
  } catch {
    return null;
  }
  return null;
}
function hasTicketStoreAt(dir, storeOverride = null) {
  if (typeof dir !== "string" || !dir.trim()) return false;
  if (typeof storeOverride === "string" && storeOverride.trim() && !isAbsolute6(storeOverride)) {
    return existsSync14(join18(dir, storeOverride.trim()));
  }
  return existsSync14(join18(dir, ".adlc", "tickets", ".store.json")) || existsSync14(join18(dir, ".adlc", "tickets.json"));
}
function hasExternalAbsoluteStore(storeOverride) {
  return typeof storeOverride === "string" && storeOverride.trim().length > 0 && isAbsolute6(storeOverride.trim()) && existsSync14(storeOverride.trim());
}
function findInnermostCheckoutRoot(startPath, options = {}) {
  if (typeof startPath !== "string" || !startPath.trim()) return null;
  const {
    storeOverride = null,
    homeDir = homedir(),
    pluginDir = null,
    rememberedRoots = null,
    allowFileStart = false,
    requireStore = true,
    preserveSpelling = false
  } = options;
  let startLexical = resolve6(startPath);
  if (allowFileStart) {
    let isDir = false;
    try {
      isDir = statSync(startLexical).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) {
      let isSym = false;
      try {
        isSym = lstatSync12(startLexical).isSymbolicLink();
      } catch {
        isSym = false;
      }
      startLexical = isSym ? dirname12(canonicalizePath(startLexical)) : dirname12(startLexical);
    }
  }
  if (pluginDir && isPathInside(startLexical, pluginDir)) return null;
  const startCanonical = canonicalizePath(startLexical);
  const realHome = typeof homeDir === "string" && homeDir.trim() ? canonicalizePath(homeDir) : null;
  const trimmedOverride = typeof storeOverride === "string" && storeOverride.trim() ? storeOverride.trim() : null;
  const isExternalOverride = trimmedOverride !== null && isAbsolute6(trimmedOverride);
  const perDirOverride = trimmedOverride !== null && !isExternalOverride ? trimmedOverride : null;
  const chain = [];
  let rawCur = startLexical;
  for (let depth = 0; depth < 256; depth += 1) {
    const canonicalCur = canonicalizePath(rawCur);
    const atHome = realHome !== null && canonicalCur === realHome;
    const rawInfo = inspectGitCheckout(canonicalCur);
    const examine = !atHome || canonicalCur === startCanonical || rawInfo !== null;
    const info = examine ? rawInfo : null;
    chain.push({
      rawDir: rawCur,
      dir: canonicalCur,
      atHome,
      remembered: rememberedRoots ? rememberedRoots.has(canonicalCur) : false,
      store: examine && !isExternalOverride ? hasTicketStoreAt(canonicalCur, perDirOverride) : false,
      info,
      checkout: info?.kind === "repo" || info?.kind === "worktree"
    });
    const parent = dirname12(rawCur);
    if (parent === rawCur || atHome && !rememberedRoots) break;
    rawCur = parent;
  }
  const nestedWorktreeIdx = chain.findIndex(
    (entry, idx) => entry.info?.kind === "worktree" && entry.info.commonGitDir !== null && chain.slice(idx + 1).some((anc) => anc.info?.commonGitDir === entry.info?.commonGitDir)
  );
  const effectiveChain = nestedWorktreeIdx >= 0 ? chain.slice(0, nestedWorktreeIdx + 1) : chain;
  const externalStoreActive = hasExternalAbsoluteStore(storeOverride);
  const adlcRepoAbove = effectiveChain.map(() => false);
  for (let i = effectiveChain.length - 2; i >= 0; i -= 1) {
    const above = effectiveChain[i + 1];
    const aboveHasStore = above.store || above.remembered || externalStoreActive;
    adlcRepoAbove[i] = adlcRepoAbove[i + 1] || !above.atHome && above.checkout && (requireStore ? aboveHasStore : true);
  }
  let outermost = null;
  let checkoutRoot = null;
  let insideCheckout = true;
  for (let i = 0; i < effectiveChain.length; i += 1) {
    const link = effectiveChain[i];
    const picked = preserveSpelling ? link.rawDir : link.dir;
    if (link.remembered || insideCheckout && link.store) {
      outermost = picked;
    }
    if (insideCheckout && link.checkout) {
      checkoutRoot = picked;
      if (!adlcRepoAbove[i]) insideCheckout = false;
    }
  }
  if (outermost !== null) return outermost;
  if (hasExternalAbsoluteStore(storeOverride)) {
    return checkoutRoot ?? (preserveSpelling ? startLexical : startCanonical);
  }
  if (!requireStore) {
    return checkoutRoot;
  }
  return null;
}
function preferInnermostCheckout(outerRoot, dynamicCandidates = [], options = {}) {
  const hasOuter = typeof outerRoot === "string" && outerRoot.trim().length > 0;
  if (!hasOuter) {
    for (const cand of dynamicCandidates) {
      if (typeof cand !== "string" || !cand.trim()) continue;
      const resolved = findInnermostCheckoutRoot(cand, options);
      if (resolved) return resolved;
    }
    return null;
  }
  const trimmedOuter = outerRoot.trim();
  const outerInfo = inspectGitCheckout(canonicalizePath(trimmedOuter));
  for (const cand of dynamicCandidates) {
    if (typeof cand !== "string" || !cand.trim()) continue;
    if (!isPathInside(cand, trimmedOuter)) continue;
    const inner = findInnermostCheckoutRoot(cand, options);
    if (!inner) continue;
    if (!isPathInside(inner, trimmedOuter)) continue;
    if (canonicalizePath(inner) === canonicalizePath(trimmedOuter)) continue;
    const innerInfo = inspectGitCheckout(inner);
    if (innerInfo?.kind === "worktree" && innerInfo.commonGitDir !== null && (outerInfo === null || outerInfo.commonGitDir === innerInfo.commonGitDir)) {
      return inner;
    }
  }
  return options.preserveSpelling ? trimmedOuter : canonicalizePath(trimmedOuter);
}
var GITDIR_POINTER_MAX_BYTES, SHELL_WORKDIR_KEYS, WORKDIR_CONTAINERS;
var init_workspace_root = __esm({
  "packages/core/lib/workspace-root.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    GITDIR_POINTER_MAX_BYTES = 4096;
    SHELL_WORKDIR_KEYS = Object.freeze([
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
    WORKDIR_CONTAINERS = Object.freeze([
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
  }
});

// packages/core/index.mjs
var init_core = __esm({
  "packages/core/index.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_llm();
    init_model_family();
    init_trust_roots();
    init_finding_identity();
    init_js_lexer();
    init_git();
    init_cli();
    init_ledger();
    init_tickets2();
    init_revision();
    init_risk_tier();
    init_scaffold_hygiene();
    init_prosecutor();
    init_markdown();
    init_shell();
    init_railpath();
    init_mutate();
    init_text();
    init_syntax();
    init_primitives();
    init_inflight();
    init_cluster();
    init_proc();
    init_trusted_binary();
    init_diff_mask();
    init_workspace_root();
    init_tickets2();
    init_cli();
    init_cli_providers();
    init_structural_mutate();
    init_primitives();
    init_inflight();
    init_sandbox_runner();
    init_cluster();
    init_proc();
    init_trusted_binary();
  }
});

// packages/build-gate/lib/risk.mjs
var risk_exports = {};
__export(risk_exports, {
  HIGH_RISK_CATEGORIES: () => HIGH_RISK_CATEGORIES,
  MANIFEST_PATH: () => MANIFEST_PATH,
  MANIFEST_PATHS: () => MANIFEST_PATHS,
  TRUST_ROOT_PATHS: () => TRUST_ROOT_PATHS,
  computeRiskTier: () => computeRiskTier,
  deriveRiskSignals: () => deriveRiskSignals
});
function touchesAny(globs, paths) {
  return (globs ?? []).some((g) => paths.some((p) => g === p || globMatch2(g, p) || globMatch2(p, g)));
}
function deriveRiskSignals(ticket) {
  const t = ticket ?? {};
  const signals = [];
  if (t.risk === "high") signals.push("declared-risk-high");
  if (t.external === true) signals.push("external-system-effect");
  if (t.mutatesIdentity === true) signals.push("mutates-identity");
  if (t.scope !== void 0 && !Array.isArray(t.scope)) signals.push("malformed-scope");
  if (t.rails !== void 0 && !Array.isArray(t.rails)) signals.push("malformed-rails");
  const combinedGlobs = [
    ...Array.isArray(t.scope) ? t.scope : [],
    ...Array.isArray(t.rails) ? t.rails : []
  ];
  if (touchesAny(combinedGlobs, MANIFEST_PATHS)) signals.push("mutates-manifest");
  if (touchesAny(combinedGlobs, TRUST_ROOT_PATHS)) signals.push("touches-trust-root");
  if (HIGH_RISK_CATEGORIES.has(t.category)) signals.push(`high-risk-category:${t.category}`);
  return signals;
}
function computeRiskTier(ticket) {
  const signals = deriveRiskSignals(ticket);
  return { tier: signals.length > 0 ? "high" : "normal", signals };
}
var TRUST_ROOT_PATHS, MANIFEST_PATH, MANIFEST_PATHS, HIGH_RISK_CATEGORIES;
var init_risk = __esm({
  "packages/build-gate/lib/risk.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_tickets2();
    TRUST_ROOT_PATHS = [".adlc/tickets.json", ".adlc/tickets/**", ".adlc/current-ticket.json"];
    MANIFEST_PATH = ".adlc/manifest.jsonl";
    MANIFEST_PATHS = [MANIFEST_PATH, ".adlc/manifest.d/**"];
    HIGH_RISK_CATEGORIES = /* @__PURE__ */ new Set(["contract", "architecture"]);
  }
});

// packages/gate-manifest/lib/forest.mjs
function parseLenient(rawLines, segmentLabel) {
  const entries = [];
  const skipped = [];
  for (const { line, lineNo } of rawLines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch (err) {
      skipped.push({ segment: segmentLabel, line: lineNo, error: String(err.message ?? err) });
      continue;
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      skipped.push({ segment: segmentLabel, line: lineNo, error: "entry must be an object" });
      continue;
    }
    entries.push({ ...entry, segment: segmentLabel });
  }
  return { entries, skipped };
}
function readManifestForest(dir = ADLC_DIR) {
  const rootRaw = readRawLines(ledgerPath("manifest", dir));
  const root = parseLenient(rootRaw, "root");
  const { valid: segmentNames, invalid: invalidSegments } = discoverSegments(dir);
  const skipped = [...root.skipped, ...invalidSegments.map((i) => ({ segment: i.name, line: null, error: i.reason }))];
  const bySegment = /* @__PURE__ */ new Map();
  for (const name of segmentNames) {
    const raw = readRawLines(segmentPath(dir, name));
    const parsed = parseLenient(raw, name);
    skipped.push(...parsed.skipped);
    const anchor = parsed.entries.length > 0 && Object.hasOwn(parsed.entries[0], "anchor") ? parsed.entries[0].anchor : null;
    bySegment.set(name, { entries: parsed.entries, anchor });
  }
  const anchorMap = /* @__PURE__ */ new Map();
  for (const [name, info] of bySegment.entries()) anchorMap.set(name, info.anchor);
  const orderedNames = orderSegmentNames(segmentNames, anchorMap);
  const entries = [...root.entries];
  for (const name of orderedNames) entries.push(...bySegment.get(name).entries);
  return { entries, skipped };
}
var init_forest = __esm({
  "packages/gate-manifest/lib/forest.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_core();
    init_manifest_primitives();
  }
});

// packages/gate-manifest/lib/sign.mjs
import { createHmac as createHmac3 } from "node:crypto";
function signEntry(key, entry) {
  if (isEd25519PrivateKey(key)) {
    return signEntryEd25519(key, entry);
  }
  return createHmac3("sha256", key).update(canonicalEntryBytes(entry)).digest("hex");
}
function assertEd25519KeyMatchesAdminPub2(dir, key) {
  if (!isEd25519PrivateKey(key)) return;
  const derivedPub = derivePublicKeyPem(key);
  const adminPub = readAdminPublicKey(dir);
  if (adminPub.status === "error") {
    throw new Error(`${ADMIN_PUB_FILENAME}: ${adminPub.reason}`);
  }
  if (adminPub.status === "ok" && adminPub.publicKey !== derivedPub) {
    throw new Error(`Ed25519 private key does not match ${ADMIN_PUB_FILENAME}`);
  }
}
var init_sign = __esm({
  "packages/gate-manifest/lib/sign.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_manifest_primitives();
    init_key_contract();
  }
});

// packages/gate-manifest/lib/verify.mjs
function verify(dir = ADLC_DIR, { requireSignatures = true, requireEntries = false, key: keyParam, publicKey } = {}) {
  const key = validateKeyParam(keyParam);
  return verifyManifestForest(dir, { requireSignatures, requireEntries, key, publicKey });
}
var init_verify = __esm({
  "packages/gate-manifest/lib/verify.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_core();
    init_manifest_primitives();
    init_key_contract();
  }
});

// packages/gate-manifest/lib/lineage.mjs
var init_lineage = __esm({
  "packages/gate-manifest/lib/lineage.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_manifest_primitives();
  }
});

// packages/gate-manifest/lib/segment-writer.mjs
import { existsSync as existsSync16, readFileSync as readFileSync16, mkdirSync as mkdirSync7, openSync as openSync12, writeFileSync as writeFileSync7, fsyncSync as fsyncSync5, closeSync as closeSync12 } from "node:fs";
import { dirname as dirname14 } from "node:path";
function appendToSegment(payload, dir, { signatureVersion, cwd, key }) {
  ({ dir, cwd } = normalizeManifestDirAndCwd(dir, { cwd }));
  if (!isSegmentedRepo(dir)) {
    throw new Error(`refusing to append segment entry to non-segmented manifest directory: ${dir}`);
  }
  return withLedgerLock(lineagePath(dir), () => appendWithinLedgerLock(payload, dir, { signatureVersion, cwd, key }));
}
function appendWithinLedgerLock(payload, dir, { signatureVersion, cwd, key }) {
  assertEd25519KeyMatchesAdminPub2(dir, key);
  const integrity = verify(dir, { requireSignatures: false, key });
  if (!integrity.valid) {
    throw new Error(`manifest forest is invalid: ${integrity.message}`);
  }
  const resolved = resolveOpenSegment(dir, { cwd, key });
  const targetPath = segmentPath(dir, resolved.name);
  mkdirSync7(segmentDirPath(dir), { recursive: true });
  return withLedgerLock(targetPath, () => appendLockedEntry(payload, resolved, targetPath, signatureVersion, key));
}
function appendLockedEntry(payload, resolved, targetPath, signatureVersion, key) {
  const content = existsSync16(targetPath) ? readFileSync16(targetPath, "utf8") : "";
  const rawLines = content.split("\n").filter((line) => line.trim() !== "");
  if (resolved.isNew && rawLines.length > 0) {
    throw new Error(`segment ${resolved.name} was expected to be new but already has content \u2014 refusing to append`);
  }
  if (!resolved.isNew && rawLines.length === 0) {
    throw new Error(`segment ${resolved.name} was expected to already be open with content but is empty or missing \u2014 refusing to append without an anchor`);
  }
  const entries = rawLines.map((line, i) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new Error(`segment ${resolved.name} contains malformed JSON at line ${i + 1}`);
    }
  });
  const previous = entries.at(-1) ?? null;
  if (previous && (!Number.isInteger(previous.seq) || previous.seq < 1)) {
    throw new Error(`segment ${resolved.name} tail is not hash-chain compatible: missing positive seq`);
  }
  const prevRawLine = rawLines.at(-1) ?? null;
  const normalized = {
    ...payload,
    gate: payload.gate ?? payload.type ?? "evidence",
    ts: payload.ts ?? (/* @__PURE__ */ new Date()).toISOString(),
    files: payload.files ?? {}
  };
  const chained = {
    seq: previous ? previous.seq + 1 : 1,
    ...normalized,
    // `anchor`/`branch` spread AFTER `...normalized`, not before (adversarial-
    // review finding, T-MANIFEST-FOREST fourth round): `RESERVED_CHAIN_FIELDS`
    // in record.mjs already rejects a payload that supplies either field
    // outright, but constructing these writer-owned structural fields LAST is
    // defense-in-depth — a payload can never overwrite them regardless of
    // what upstream validation does or doesn't catch. `branch` is the EXACT
    // git branch that minted this segment, recorded once on the first entry
    // alongside `anchor` — a non-lossy identity recoverOpenSegment matches on,
    // unlike the derived filename slug (see lineage.mjs's recoverOpenSegment
    // doc). Omitted (not `anchor`-style `null`) when resolveOpenSegment minted
    // this segment from a detached HEAD, which has no branch identity.
    ...resolved.isNew ? { anchor: resolved.anchor, ...resolved.branch !== void 0 ? { branch: resolved.branch } : {} } : {},
    prev: prevRawLine === null ? null : sha2562(prevRawLine)
  };
  const effectiveSignatureVersion = resolved.isNew ? 2 : signatureVersion;
  if (key) {
    if (isEd25519PrivateKey(key)) {
      chained.sigVersion = 2;
      chained.sigAlg = SIG_ALG_ED25519;
    } else if (effectiveSignatureVersion === 2) {
      chained.sigVersion = 2;
    }
    chained.sig = signEntry(key, chained);
  }
  const fd = openSync12(targetPath, "a");
  try {
    writeFileSync7(fd, `${JSON.stringify(chained)}
`);
    fsyncSync5(fd);
  } finally {
    closeSync12(fd);
  }
  if (process.platform !== "win32") {
    const dirFd = openSync12(dirname14(targetPath), "r");
    try {
      fsyncSync5(dirFd);
    } finally {
      closeSync12(dirFd);
    }
  }
  return chained;
}
var init_segment_writer = __esm({
  "packages/gate-manifest/lib/segment-writer.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_core();
    init_sign();
    init_verify();
    init_forest();
    init_lineage();
  }
});

// packages/gate-manifest/lib/record.mjs
import { dirname as dirname15 } from "node:path";
function appendManifestEntry(payload, dir = ADLC_DIR, { signatureVersion = 2, cwd = dirname15(dir), key } = {}) {
  const signingKey = validateKeyParam(key);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new TypeError("manifest payload must be an object");
  }
  for (const field of RESERVED_CHAIN_FIELDS) {
    if (Object.hasOwn(payload, field)) {
      throw new Error(`manifest payload must not provide reserved chain field: ${field}`);
    }
  }
  if (isSegmentedRepo(dir)) {
    return appendToSegment(payload, dir, { signatureVersion, cwd, key: signingKey });
  }
  const [entry] = appendEntries("manifest", (state) => {
    if (isSegmentedRepo(dir)) {
      throw new Error("manifest chain is frozen; this repo uses .adlc/manifest.d/ \u2014 upgrade adlc if you are seeing this locally");
    }
    if (state.skipped.length > 0) {
      throw new Error(`manifest contains malformed JSON at line ${state.skipped[0].line}`);
    }
    if (state.rawLines.length > 0) {
      const integrity = verify(dir, { requireSignatures: false, key: signingKey });
      if (!integrity.valid) {
        throw new Error(`manifest chain is invalid: ${integrity.message}`);
      }
    } else {
      const { valid: existingSegments } = discoverSegments(dir);
      if (existingSegments.length > 0) {
        throw new Error(
          `refusing to create the root manifest: manifest.d/ already holds ${existingSegments.length} segment(s) anchored to nothing (anchor: null), legal only in a rootless forest \u2014 creating a root now would make every one of them invalid (spec \xA74.4). This usually means the activation marker (.adlc/manifest.d/.store.json) was lost or corrupted; restore it rather than appending to root.`
        );
      }
    }
    const previous = state.entries.at(-1);
    if (previous && (!Number.isInteger(previous.seq) || previous.seq < 1)) {
      throw new Error("manifest tail is not hash-chain compatible: missing positive seq");
    }
    const normalized = {
      ...payload,
      gate: payload.gate ?? payload.type ?? "evidence",
      ts: payload.ts ?? (/* @__PURE__ */ new Date()).toISOString(),
      files: payload.files ?? {}
    };
    const chained = {
      seq: previous ? previous.seq + 1 : 1,
      ...normalized,
      prev: state.lastRawLine === null ? null : sha2562(state.lastRawLine)
    };
    if (signingKey) {
      assertEd25519KeyMatchesAdminPub2(dir, signingKey);
      if (isEd25519PrivateKey(signingKey)) {
        chained.sigVersion = 2;
        chained.sigAlg = SIG_ALG_ED25519;
      } else if (signatureVersion === 2) {
        chained.sigVersion = 2;
      }
      chained.sig = signEntry(signingKey, chained);
    }
    return [chained];
  }, dir);
  return entry;
}
function parseData(raw) {
  if (!raw) return void 0;
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`--data is not valid JSON: ${err.message}`);
  }
}
function parseFileList(raw) {
  if (!raw) return [];
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}
function record({ gate, ticket, rawData, rawFiles, dir = ADLC_DIR, key }) {
  const signingKey = validateKeyParam(key);
  const data = parseData(rawData);
  const filePaths = parseFileList(rawFiles);
  const payload = { gate, ts: (/* @__PURE__ */ new Date()).toISOString() };
  if (ticket !== void 0) payload.ticket = ticket;
  if (data !== void 0) payload.data = data;
  payload.files = filePaths.length > 0 ? hashFiles(filePaths) : {};
  return appendManifestEntry(payload, dir, { signatureVersion: 1, key: signingKey });
}
var RESERVED_CHAIN_FIELDS;
var init_record = __esm({
  "packages/gate-manifest/lib/record.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_core();
    init_sign();
    init_verify();
    init_lineage();
    init_segment_writer();
    init_forest();
    init_key_contract();
    RESERVED_CHAIN_FIELDS = ["seq", "prev", "sig", "sigVersion", "sigAlg", "segment", "anchor", "branch"];
  }
});

// packages/build-gate/lib/decide.mjs
var decide_exports = {};
__export(decide_exports, {
  decideBuildGate: () => decideBuildGate2
});
function decideBuildGate2({ riskTier, degraded, bypass, recordBypass } = {}) {
  if (riskTier !== "high") {
    return { decision: "allow", reason: `ticket risk tier is '${riskTier ?? "normal"}' \u2014 gate only guards high-risk tickets` };
  }
  if (!degraded) {
    return { decision: "allow", reason: "high-risk ticket, but the context-fitness signal is not degraded (below threshold)" };
  }
  if (bypass) {
    const recorded = typeof recordBypass === "function" && recordBypass() === true;
    if (recorded) {
      return { decision: "allow", reason: "high-risk build in a degraded session, but an audited override was recorded", overridden: true };
    }
    return {
      decision: "deny",
      reason: "override requested but could not be durably recorded to the gate-manifest \u2014 an unaudited bypass is refused"
    };
  }
  return {
    decision: "deny",
    reason: "high-risk ticket build denied: the context-fitness signal is past threshold in this session. Resume in a fresh session (or an isolated subagent) rather than continuing here."
  };
}
var init_decide = __esm({
  "packages/build-gate/lib/decide.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
  }
});

// packages/context-handoff/lib/thresholds.mjs
var WARN_PCT, HANDOFF_PCT, HARD_PCT, WARN_DEPTH, HANDOFF_DEPTH, HARD_DEPTH, WARN_BYTES, HANDOFF_BYTES, HARD_BYTES, MAX_ACTIVE_CONTEXT_BYTES, BYPASS_GRANT_TTL_MS;
var init_thresholds = __esm({
  "packages/context-handoff/lib/thresholds.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    WARN_PCT = 50;
    HANDOFF_PCT = 60;
    HARD_PCT = 80;
    WARN_DEPTH = 20;
    HANDOFF_DEPTH = 30;
    HARD_DEPTH = 40;
    WARN_BYTES = 4 * 1024 * 1024;
    HANDOFF_BYTES = 6 * 1024 * 1024;
    HARD_BYTES = 8 * 1024 * 1024;
    MAX_ACTIVE_CONTEXT_BYTES = 8 * 1024 * 1024;
    BYPASS_GRANT_TTL_MS = 10 * 60 * 1e3;
  }
});

// packages/context-handoff/lib/bands.mjs
function classifyBandSignal(value) {
  if (value === void 0 || value === null) return "absent";
  if (typeof value !== "number" || !Number.isFinite(value)) return "invalid";
  return "number";
}
function evaluateBands(observed = {}) {
  if (observed === null || typeof observed !== "object" || Array.isArray(observed)) {
    return { warn: true, handoff: true, hard: true };
  }
  const past = (value, warnAt, handoffAt, hardAt, inDomain) => {
    const kind = classifyBandSignal(value);
    if (kind === "absent") {
      return { warn: false, handoff: false, hard: false };
    }
    if (kind === "invalid" || !inDomain(value)) {
      return { warn: true, handoff: true, hard: true };
    }
    return {
      warn: value >= warnAt,
      handoff: value >= handoffAt,
      hard: value >= hardAt
    };
  };
  const pct = past(observed.pct, WARN_PCT, HANDOFF_PCT, HARD_PCT, (v) => v >= 0 && v <= 100);
  const depth = past(observed.depth, WARN_DEPTH, HANDOFF_DEPTH, HARD_DEPTH, (v) => v >= 0);
  const bytes = past(observed.bytes, WARN_BYTES, HANDOFF_BYTES, HARD_BYTES, (v) => v >= 0);
  return {
    warn: pct.warn || depth.warn || bytes.warn,
    handoff: pct.handoff || depth.handoff || bytes.handoff,
    hard: pct.hard || depth.hard || bytes.hard
  };
}
function isHardDegraded(observed = {}) {
  return evaluateBands(observed).hard === true;
}
var init_bands = __esm({
  "packages/context-handoff/lib/bands.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_thresholds();
  }
});

// packages/context-handoff/lib/deny-marker.mjs
var init_deny_marker = __esm({
  "packages/context-handoff/lib/deny-marker.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
  }
});

// packages/context-handoff/lib/mutation-gate.mjs
var init_mutation_gate = __esm({
  "packages/context-handoff/lib/mutation-gate.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_deny_marker();
  }
});

// packages/context-handoff/lib/deny-lifecycle.mjs
var init_deny_lifecycle = __esm({
  "packages/context-handoff/lib/deny-lifecycle.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_mutation_gate();
    init_deny_marker();
  }
});

// packages/context-handoff/lib/paths.mjs
var init_paths = __esm({
  "packages/context-handoff/lib/paths.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_deny_marker();
  }
});

// packages/context-handoff/lib/atomic-json.mjs
var init_atomic_json = __esm({
  "packages/context-handoff/lib/atomic-json.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
  }
});

// packages/context-handoff/lib/final.mjs
var init_final = __esm({
  "packages/context-handoff/lib/final.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_core();
    init_deny_marker();
    init_paths();
    init_atomic_json();
  }
});

// packages/context-handoff/lib/lock.mjs
var init_lock2 = __esm({
  "packages/context-handoff/lib/lock.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_paths();
    init_atomic_json();
  }
});

// packages/context-handoff/lib/resume-auth.mjs
var init_resume_auth = __esm({
  "packages/context-handoff/lib/resume-auth.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_core();
    init_paths();
    init_atomic_json();
  }
});

// packages/context-handoff/lib/bypass-grant.mjs
var init_bypass_grant = __esm({
  "packages/context-handoff/lib/bypass-grant.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_core();
    init_paths();
    init_atomic_json();
    init_thresholds();
  }
});

// packages/context-handoff/lib/deny-persist.mjs
var init_deny_persist = __esm({
  "packages/context-handoff/lib/deny-persist.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_deny_marker();
    init_atomic_json();
  }
});

// packages/context-handoff/lib/text-cap.mjs
var init_text_cap = __esm({
  "packages/context-handoff/lib/text-cap.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
  }
});

// packages/context-handoff/lib/capture.mjs
var MAX_CAPTURE_BYTES;
var init_capture = __esm({
  "packages/context-handoff/lib/capture.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_paths();
    init_atomic_json();
    init_text_cap();
    MAX_CAPTURE_BYTES = 64 * 1024;
  }
});

// packages/context-handoff/lib/adapter.mjs
var init_adapter = __esm({
  "packages/context-handoff/lib/adapter.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_deny_marker();
    init_bands();
    init_mutation_gate();
    init_resume_auth();
    init_bypass_grant();
    init_thresholds();
    init_capture();
    init_final();
    init_core();
  }
});

// packages/context-handoff/lib/secret-scrub.mjs
var HOOK_SECRET_ENV_VARS2;
var init_secret_scrub = __esm({
  "packages/context-handoff/lib/secret-scrub.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    HOOK_SECRET_ENV_VARS2 = Object.freeze([
      "ADLC_MANIFEST_KEY",
      "ADLC_ADMIN_KEY"
    ]);
  }
});

// packages/context-handoff/lib/recovery-exception.mjs
import { fileURLToPath as fileURLToPath6 } from "node:url";
import { dirname as dirname21, join as join30 } from "node:path";
var RECOVERY_CLI_PATH;
var init_recovery_exception = __esm({
  "packages/context-handoff/lib/recovery-exception.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    RECOVERY_CLI_PATH = join30(dirname21(dirname21(fileURLToPath6(import.meta.url))), "bin", "handoff.mjs");
  }
});

// packages/context-handoff/lib/redact.mjs
var init_redact = __esm({
  "packages/context-handoff/lib/redact.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
  }
});

// packages/context-handoff/lib/brief.mjs
var init_brief = __esm({
  "packages/context-handoff/lib/brief.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_redact();
  }
});

// packages/context-handoff/lib/transcript-extract.mjs
var MAX_NARRATIVE_BYTES;
var init_transcript_extract = __esm({
  "packages/context-handoff/lib/transcript-extract.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_text_cap();
    MAX_NARRATIVE_BYTES = 32 * 1024;
  }
});

// packages/context-handoff/lib/rollback.mjs
var init_rollback = __esm({
  "packages/context-handoff/lib/rollback.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_core();
  }
});

// packages/context-handoff/lib/checkpoint.mjs
var init_checkpoint = __esm({
  "packages/context-handoff/lib/checkpoint.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_deny_marker();
    init_deny_persist();
    init_final();
    init_paths();
    init_atomic_json();
    init_rollback();
  }
});

// packages/context-handoff/lib/consume.mjs
var init_consume = __esm({
  "packages/context-handoff/lib/consume.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_deny_lifecycle();
    init_deny_persist();
    init_resume_auth();
    init_paths();
    init_rollback();
  }
});

// packages/context-handoff/lib/supervise.mjs
var CHILD_SESSION_ENV_MARKERS, CHILD_SECRET_ENV_VARS, SUPERVISE_EXIT_CODES;
var init_supervise = __esm({
  "packages/context-handoff/lib/supervise.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_deny_marker();
    init_brief();
    init_thresholds();
    CHILD_SESSION_ENV_MARKERS = Object.freeze([
      "CLAUDECODE",
      "CLAUDE_CODE_CHILD_SESSION",
      "CLAUDE_CODE_SESSION_ID",
      "CLAUDE_CODE_ENTRYPOINT"
    ]);
    CHILD_SECRET_ENV_VARS = Object.freeze(["ADLC_MANIFEST_KEY", "ADLC_ADMIN_KEY"]);
    SUPERVISE_EXIT_CODES = Object.freeze({
      ok: 0,
      operational: 1,
      degraded: 2,
      harnessFailed: 3,
      harnessUnstartable: 4
    });
  }
});

// packages/context-handoff/lib/index.mjs
var init_lib = __esm({
  "packages/context-handoff/lib/index.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_thresholds();
    init_bands();
    init_mutation_gate();
    init_deny_lifecycle();
    init_deny_marker();
    init_paths();
    init_final();
    init_lock2();
    init_resume_auth();
    init_bypass_grant();
    init_deny_persist();
    init_adapter();
    init_secret_scrub();
    init_recovery_exception();
    init_text_cap();
    init_capture();
    init_brief();
    init_transcript_extract();
    init_checkpoint();
    init_consume();
    init_redact();
    init_rollback();
    init_supervise();
  }
});

// packages/build-gate/lib/depth-signal.mjs
var depth_signal_exports = {};
__export(depth_signal_exports, {
  DEFAULT_BYTES_THRESHOLD: () => DEFAULT_BYTES_THRESHOLD,
  DEFAULT_DEPTH_THRESHOLD: () => DEFAULT_DEPTH_THRESHOLD2,
  PROSE_TOOL_LINE: () => PROSE_TOOL_LINE,
  classifyTranscriptSignal: () => classifyTranscriptSignal,
  computeDepthSignal: () => computeDepthSignal,
  countToolCalls: () => countToolCalls,
  isDegraded: () => isDegraded
});
function countToolCalls(text) {
  if (!text) return 0;
  const toolCallRecords = text.match(/"type"\s*:\s*"(?:tool_use|function_call|custom_tool_call|web_search_call|tool_search_call|image_generation_call)"/g) ?? [];
  const proseToolLines = text.match(PROSE_TOOL_LINE) ?? [];
  return toolCallRecords.length + proseToolLines.length;
}
function computeDepthSignal({ text, bytes } = {}) {
  const toolCallCount = countToolCalls(text ?? "");
  const resolvedBytes = typeof bytes === "number" ? bytes : Buffer.byteLength(text ?? "", "utf8");
  return { bytes: resolvedBytes, toolCallCount, depth: toolCallCount };
}
function classifyTranscriptSignal(sig) {
  const depth = sig?.depth;
  return typeof depth === "number" && depth > 0 ? "measured" : "degenerate";
}
function isDegraded({
  depth,
  sessionBytes,
  bytes,
  pct,
  depthThreshold = DEFAULT_DEPTH_THRESHOLD2,
  bytesThreshold = DEFAULT_BYTES_THRESHOLD
} = {}) {
  const resolvedBytes = typeof sessionBytes === "number" ? sessionBytes : bytes;
  const usingDefaults = depthThreshold === DEFAULT_DEPTH_THRESHOLD2 && bytesThreshold === DEFAULT_BYTES_THRESHOLD;
  if (usingDefaults) {
    return isHardDegraded({ depth, bytes: resolvedBytes, pct });
  }
  const depthDegraded = typeof depth === "number" && depth >= depthThreshold;
  const bytesDegraded = typeof resolvedBytes === "number" && resolvedBytes >= bytesThreshold;
  return depthDegraded || bytesDegraded;
}
var DEFAULT_DEPTH_THRESHOLD2, DEFAULT_BYTES_THRESHOLD, PROSE_TOOL_LINE;
var init_depth_signal = __esm({
  "packages/build-gate/lib/depth-signal.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_lib();
    DEFAULT_DEPTH_THRESHOLD2 = HARD_DEPTH;
    DEFAULT_BYTES_THRESHOLD = HARD_BYTES;
    PROSE_TOOL_LINE = /^[ \t]*(?:\[?(?:\d{4}-\d{2}-\d{2}[T ])?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\]?[ \t]+)?(?:Writing|Editing|Created)[ \t]+\S+/gim;
  }
});

// packages/build-gate/lib/active-ticket.mjs
var active_ticket_exports = {};
__export(active_ticket_exports, {
  resolveActiveTicketId: () => resolveActiveTicketId3
});
function resolveActiveTicketId3({ dir = ".", env = process.env } = {}) {
  const result = resolveActiveTicketId({ root: dir, env });
  if (!result.ok) return { id: null, conflict: true, code: result.code, message: result.message };
  if (result.value === null) return { id: null, conflict: false };
  return { id: result.value.id, conflict: false };
}
var init_active_ticket = __esm({
  "packages/build-gate/lib/active-ticket.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_tickets();
  }
});

// packages/build-gate/lib/override.mjs
var override_exports = {};
__export(override_exports, {
  recordOverride: () => recordOverride
});
function recordOverride({ ticketId, signals, depth, sessionBytes, reason, dir = ADLC_DIR, key }) {
  try {
    if (typeof key !== "string" || key === "") {
      const { entries } = readManifestForest(dir);
      if (entries.some((e) => typeof e?.sig === "string" && e.sig !== "")) {
        return false;
      }
    }
    record({
      gate: "build-gate-bypass",
      ticket: ticketId ?? void 0,
      rawData: JSON.stringify({
        signals: signals ?? [],
        depth: depth ?? null,
        sessionBytes: sessionBytes ?? null,
        reason: reason ?? null
      }),
      dir,
      key
    });
    return true;
  } catch {
    return false;
  }
}
var init_override = __esm({
  "packages/build-gate/lib/override.mjs"() {
    init_define_ADLC_MCP_BUILD_METADATA();
    init_record();
    init_forest();
    init_core();
  }
});

// plugins/adlc-cursor/hooks/adlc-pretool.mjs
init_define_ADLC_MCP_BUILD_METADATA();

// packages/hook-engine/index.mjs
init_define_ADLC_MCP_BUILD_METADATA();

// packages/hook-engine/lib/entry.mjs
init_define_ADLC_MCP_BUILD_METADATA();
init_core();
import { closeSync as closeSync11, openSync as openSync11, readSync as readSync6, realpathSync as realpathSync3 } from "node:fs";
import { resolve as resolve7 } from "node:path";
import { fileURLToPath as fileURLToPath2, pathToFileURL } from "node:url";
function isDirectEntry(importMetaUrl, argv1, { realpath = realpathSync3 } = {}) {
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
    return realpath(selfPath) === realpath(resolve7(effectiveArgv1));
  } catch {
    try {
      const resolvedHref = pathToFileURL(resolve7(effectiveArgv1)).href;
      return importMetaUrl === resolvedHref || importMetaUrl === pathToFileURL(effectiveArgv1).href;
    } catch {
      return false;
    }
  }
}

// packages/hook-engine/lib/verdict.mjs
init_define_ADLC_MCP_BUILD_METADATA();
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

// packages/hook-engine/lib/rail-policy.mjs
init_define_ADLC_MCP_BUILD_METADATA();
init_core();
init_tickets();
import { existsSync as existsSync15, lstatSync as lstatSync13, readdirSync as readdirSync5, readFileSync as readFileSync15 } from "node:fs";
import { dirname as dirname13, isAbsolute as isAbsolute7, join as join19, resolve as resolve8 } from "node:path";
var MAX_GITDIR_BYTES = 4096;
var CANONICAL_IN_SESSION_TRUST_ROOT_RAILS = Object.freeze([
  .../* @__PURE__ */ new Set([
    ...TRUST_ROOTS.inSessionTrustRoots.filter((r) => r !== ".adlc" && r !== ".adlc/**"),
    ...TICKET_TRUST_ROOT_RAILS,
    ...MANIFEST_TRUST_ROOT_RAILS,
    ".adlc/active-ticket"
  ])
]);
function readSmallRegularFile2(filePath, maxBytes = MAX_GITDIR_BYTES) {
  try {
    const st = lstatSync13(filePath);
    if (!st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > maxBytes) return null;
    return readFileSync15(filePath, "utf8");
  } catch {
    return null;
  }
}
function scanDotWorktreesDir(baseDir, addCandidate, maxEntries) {
  const wtBase = join19(baseDir, ".worktrees");
  try {
    const st = lstatSync13(wtBase);
    if (!st.isDirectory() || st.isSymbolicLink()) return;
  } catch {
    return;
  }
  let entries;
  try {
    entries = readdirSync5(wtBase, { withFileTypes: true });
  } catch {
    return;
  }
  let seen = 0;
  for (const ent of entries) {
    if (seen >= maxEntries) break;
    seen += 1;
    if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
    const candidate = join19(wtBase, ent.name);
    if (existsSync15(join19(candidate, ".git")) || hasTicketStoreAt(candidate)) {
      addCandidate(candidate);
    }
  }
}
function discoverLinkedWorktrees(root, { maxEntries = 256 } = {}) {
  if (!root || typeof root !== "string") return [];
  let selfCanon;
  try {
    selfCanon = canonicalizePath(resolve8(root));
  } catch {
    return [];
  }
  const found = /* @__PURE__ */ new Set();
  const addCandidate = (dir) => {
    if (!dir || typeof dir !== "string") return;
    try {
      if (!existsSync15(dir)) return;
      const c = canonicalizePath(resolve8(dir));
      if (c && c !== selfCanon) found.add(c);
    } catch {
    }
  };
  let info = null;
  try {
    info = inspectGitCheckout(selfCanon);
  } catch {
    info = null;
  }
  if (info?.commonGitDir) {
    const mainRoot = dirname13(info.commonGitDir);
    addCandidate(mainRoot);
    const worktreesMetaDir = join19(info.commonGitDir, "worktrees");
    try {
      const wtSt = lstatSync13(worktreesMetaDir);
      if (wtSt.isDirectory() && !wtSt.isSymbolicLink()) {
        const entries = readdirSync5(worktreesMetaDir, { withFileTypes: true });
        let seen = 0;
        for (const ent of entries) {
          if (seen >= maxEntries) break;
          seen += 1;
          if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
          const entryDir = join19(worktreesMetaDir, ent.name);
          const rawGitdir = readSmallRegularFile2(join19(entryDir, "gitdir"));
          if (!rawGitdir) continue;
          const trimmed3 = rawGitdir.trim();
          if (!trimmed3) continue;
          const resolvedGitdir = isAbsolute7(trimmed3) ? trimmed3 : resolve8(entryDir, trimmed3);
          const wtRoot = dirname13(resolvedGitdir);
          try {
            if (existsSync15(wtRoot) && inspectGitCheckout(wtRoot)) {
              addCandidate(wtRoot);
            }
          } catch {
          }
        }
      }
    } catch {
    }
    scanDotWorktreesDir(mainRoot, addCandidate, maxEntries);
  }
  scanDotWorktreesDir(selfCanon, addCandidate, maxEntries);
  return [...found];
}

// packages/hook-engine/lib/shell-policy.mjs
init_define_ADLC_MCP_BUILD_METADATA();
init_core();

// packages/hook-engine/lib/command-flags.mjs
init_define_ADLC_MCP_BUILD_METADATA();
var GITATTRIBUTES_PATH_RE = /(^|[/\\])(\.(adlc|booster)([/\\]|$)|\.gitattributes$)/i;
var GITATTRIBUTES_SHELL_RE = /(^|[\s=;,"'/\\$.()[\]])\.gitattributes(?=$|[\s=;,"'/\\$.()[\]])/i;
var FILE_READER_BINS = /* @__PURE__ */ new Set(["cat", "head", "tail", "ls", "grep", "rg"]);
function hasUnsafeSafeBinFlags(bin, tokens) {
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === "--") break;
    if (!t.startsWith("-")) continue;
    if (/^(-o|--output|--output-directory)$/i.test(t) || /^--(output|output-directory)=/i.test(t)) {
      return true;
    }
    if (bin === "rg") {
      if (/^--(pre|pre-glob|hostname-bin|file|files-from|ignore-file|ignore-file-case-insensitive)(=|$)/.test(t) || /^-[a-zA-Z]*f/.test(t)) {
        return true;
      }
    } else if (bin === "grep") {
      if (/^--(file|exclude-from)(=|$)/.test(t) || /^-[a-zA-Z]*f/.test(t)) {
        return true;
      }
    } else if (bin === "printf") {
      if (/^-[a-zA-Z]*v/.test(t)) return true;
    } else if (bin === "date") {
      if (/^--(set|file|reference)(=|$)/.test(t) || /^-[a-zA-Z]*[sfr]/.test(t)) {
        return true;
      }
    } else if (bin === "cat" || bin === "head" || bin === "tail" || bin === "ls") {
      if (/^--files0-from(=|$)/.test(t) || /^-o.+/.test(t)) {
        return true;
      }
    }
  }
  return false;
}
function hasUnsafeGitFlags(tokens) {
  let noPager = false;
  let sub = null;
  const args = [];
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (!sub) {
      if (t === "--no-pager") {
        noPager = true;
        continue;
      }
      if (/^-[cCp]/.test(t) || /^--(paginate|exec-path|work-tree|git-dir|config-env)(=|$)/i.test(t) || /(diff\.external|diff\.textconv|core\.pager|pager\.|alias\.|!)/i.test(t)) {
        return { unsafe: true, noPager, sub, args };
      }
      if (!t.startsWith("-")) {
        sub = t;
      } else {
        args.push(t);
      }
    } else {
      if (/^-(o|output)/i.test(t) || /^--(output|output-directory|ext-diff|textconv)(=|$)/i.test(t) || /(diff\.external|diff\.textconv|core\.pager|pager\.|alias\.|!)/i.test(t)) {
        return { unsafe: true, noPager, sub, args };
      }
      args.push(t);
    }
  }
  return { unsafe: false, noPager, sub, args };
}
function isReadonlyGit(tokens) {
  if (tokens.length < 2) return false;
  const { unsafe, noPager, sub, args } = hasUnsafeGitFlags(tokens);
  if (unsafe || !sub || !["status", "diff", "log", "rev-parse", "show", "branch"].includes(sub)) return false;
  if ((sub === "diff" || sub === "log" || sub === "show") && (!args.includes("--no-ext-diff") || !noPager)) return false;
  return !(sub === "branch" && args.some((t) => !t.startsWith("-") || /^(-[dDmMcfuU]|--delete|--move|--copy|--force|--set-upstream-to|--unset-upstream|-u)$/i.test(t)));
}
function extractFlagPathArgs(bin, tokens) {
  if (!FILE_READER_BINS.has(bin)) return [];
  const out = [];
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === "--") break;
    if (!t.startsWith("-")) continue;
    const eq = t.indexOf("=");
    if (eq > 0 && eq < t.length - 1) {
      const rhs = t.slice(eq + 1).trim();
      if (rhs) out.push(rhs);
    }
  }
  return out;
}

// packages/hook-engine/lib/pretool.mjs
init_define_ADLC_MCP_BUILD_METADATA();
init_core();
init_tickets();
import { fileURLToPath as fileURLToPath3 } from "node:url";
var EXTENDED_FILE_PATH_KEYS = Object.freeze([
  "file_path",
  "filePath",
  "FilePath",
  "path",
  "Path",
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
function decodeFileUriOrPath(raw) {
  const trimmed3 = String(raw ?? "").trim();
  if (!trimmed3.startsWith("file://")) return trimmed3;
  try {
    return fileURLToPath3(trimmed3);
  } catch {
    const stripped = trimmed3.replace(/^file:\/\/(?:localhost)?/i, "");
    try {
      return decodeURIComponent(stripped);
    } catch {
      return stripped;
    }
  }
}
function resolveActiveTicketId2(root, env = process.env) {
  const resolved = resolveActiveTicketId({ root: root ?? ".", env });
  if (!resolved.ok) {
    return { id: null, conflict: true, code: resolved.code, message: resolved.message };
  }
  return {
    id: resolved.value?.id ?? null,
    conflict: false,
    code: null,
    message: null,
    ticketHash: resolved.value?.ticketHash ?? null
  };
}

// packages/hook-engine/lib/posttool.mjs
init_define_ADLC_MCP_BUILD_METADATA();

// packages/flail-detector/lib/analyze.mjs
init_define_ADLC_MCP_BUILD_METADATA();

// packages/flail-detector/lib/signals.mjs
init_define_ADLC_MCP_BUILD_METADATA();
init_core();
var LOG_PREFIX = String.raw`(?:(?:\[[^\]\n]*\]|\d[\d:.,+\-TZ/]*|INFO|WARN|WARNING|DEBUG|TRACE|ERROR|NOTICE):?[ \t]+)*`;
var VERB = "(?:[Ww]riting|[Ee]diting|[Cc]reated|WRITING|EDITING|CREATED)";
var VERB_PATTERN = new RegExp(String.raw`^[ \t]*${LOG_PREFIX}${VERB}[ \t]+(\S+)`);

// packages/hook-engine/lib/stop.mjs
init_define_ADLC_MCP_BUILD_METADATA();
init_risk();

// packages/gate-manifest/lib/session-usage.mjs
init_define_ADLC_MCP_BUILD_METADATA();
init_core();
init_key_contract();
init_manifest_primitives();
init_forest();
init_record();
import { closeSync as closeSync13, constants as fsConstants7, fstatSync as fstatSync5, openSync as openSync13, readSync as readSync7 } from "node:fs";
import { join as join20 } from "node:path";
var MAX_MANIFEST_FILE_BYTES = 4 * 1024 * 1024;
var MAX_MANIFEST_LINES = 25e4;
function readBoundedStatus(filePath, maxBytes = MAX_MANIFEST_FILE_BYTES) {
  const flags = fsConstants7.O_RDONLY | (fsConstants7.O_NOFOLLOW ?? 0) | (fsConstants7.O_NONBLOCK ?? 0);
  let fd;
  try {
    fd = openSync13(filePath, flags);
  } catch (err) {
    if (err?.code === "ENOENT") return { status: "absent", content: null };
    return { status: "error", reason: `cannot open ${filePath}: ${err?.message ?? String(err)}` };
  }
  try {
    const st = fstatSync5(fd);
    if (!st.isFile()) return { status: "error", reason: `${filePath} is not a regular file` };
    if (st.size > maxBytes) return { status: "error", reason: `${filePath} exceeds ${maxBytes}-byte manifest scan bound` };
    const buf = Buffer.allocUnsafe(st.size);
    let offset = 0;
    while (offset < st.size) {
      const n = readSync7(fd, buf, offset, st.size - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    return { status: "ok", content: buf.toString("utf8", 0, offset) };
  } finally {
    closeSync13(fd);
  }
}
function parseStrictJsonl(filePath, { maxBytes = MAX_MANIFEST_FILE_BYTES, remainingLines = MAX_MANIFEST_LINES } = {}) {
  const read = readBoundedStatus(filePath, maxBytes);
  if (read.status === "absent") return { ok: true, entries: [], linesRead: 0 };
  if (read.status !== "ok") return { ok: false, entries: [], linesRead: 0, error: read.reason };
  const entries = [];
  let linesRead = 0;
  for (const line of read.content.split(/\r?\n/)) {
    const trimmed3 = line.trim();
    if (!trimmed3) continue;
    linesRead += 1;
    if (linesRead > remainingLines) {
      return { ok: false, entries: [], linesRead, error: `manifest scan exceeded ${MAX_MANIFEST_LINES}-line bound` };
    }
    let obj;
    try {
      obj = JSON.parse(trimmed3);
    } catch {
      return { ok: false, entries: [], linesRead, error: `malformed JSONL line in ${filePath}` };
    }
    if (!obj || typeof obj !== "object") {
      return { ok: false, entries: [], linesRead, error: `non-object JSONL entry in ${filePath}` };
    }
    entries.push(obj);
  }
  return { ok: true, entries, linesRead };
}
function harvestTranscriptUsage(transcriptPath, { maxBytes = 10 * 1024 * 1024 } = {}) {
  if (typeof transcriptPath !== "string" || !transcriptPath.trim()) return null;
  let rawContent;
  try {
    rawContent = readBoundedRegularFile(transcriptPath.trim(), maxBytes);
  } catch {
    return null;
  }
  if (typeof rawContent !== "string" || !rawContent.trim()) return null;
  const trimmed3 = rawContent.trim();
  const transcriptSha256 = sha2562(rawContent);
  const rawEntries = [];
  let parsedWhole = false;
  if (trimmed3.startsWith("{") && trimmed3.endsWith("}")) {
    try {
      const obj = JSON.parse(trimmed3);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        rawEntries.push(obj);
        for (const listKey of ["messages", "turns", "events", "items"]) {
          if (Array.isArray(obj[listKey])) rawEntries.push(...obj[listKey]);
        }
        parsedWhole = true;
      }
    } catch {
    }
  } else if (trimmed3.startsWith("[") && trimmed3.endsWith("]")) {
    try {
      const arr = JSON.parse(trimmed3);
      if (Array.isArray(arr)) {
        rawEntries.push(...arr);
        parsedWhole = true;
      } else {
        return null;
      }
    } catch {
      return null;
    }
  }
  if (!parsedWhole) {
    for (const line of rawContent.split(/\r?\n/)) {
      const l = line.trim();
      if (!l) continue;
      try {
        rawEntries.push(JSON.parse(l));
      } catch {
      }
    }
  }
  const idToSnapshot = /* @__PURE__ */ new Map();
  const standaloneSnapshots = [];
  for (const entry of rawEntries) {
    if (!entry || typeof entry !== "object") continue;
    const msgId = entry.message?.id ?? entry.id ?? (entry.type === "message" ? entry.message_id : null);
    const usageObj = entry.usage ?? entry.message?.usage ?? entry.response?.usage ?? entry.metadata?.usage ?? null;
    if (!usageObj || typeof usageObj !== "object") continue;
    const snapshot = {
      model: entry.model ?? entry.message?.model ?? entry.response?.model ?? usageObj.model ?? null,
      provider: entry.provider ?? entry.message?.provider ?? entry.response?.provider ?? usageObj.provider ?? null,
      usage: usageObj
    };
    if (msgId && typeof msgId === "string") {
      idToSnapshot.set(msgId, snapshot);
    } else {
      standaloneSnapshots.push(snapshot);
    }
  }
  const allSnapshots = [...idToSnapshot.values(), ...standaloneSnapshots];
  if (allSnapshots.length === 0) return null;
  let calls = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCachedTokens = 0;
  let detectedProvider = "unknown";
  let detectedModel = "unknown";
  for (const snap of allSnapshots) {
    const u = snap.usage;
    const inTok = Number(u.input_tokens ?? u.promptTokenCount ?? u.prompt_tokens ?? u.inputTokens ?? 0) || 0;
    const geminiCandidates = Number(u.candidatesTokenCount ?? 0) || 0;
    const geminiThoughts = Number(u.thoughtsTokenCount ?? 0) || 0;
    const outTok = geminiCandidates > 0 || geminiThoughts > 0 ? geminiCandidates + geminiThoughts : Number(u.output_tokens ?? u.completion_tokens ?? u.outputTokens ?? 0) || 0;
    const cachedTok = (Number(u.cache_read_input_tokens ?? 0) || 0) + (Number(u.cache_creation_input_tokens ?? 0) || 0) + (Number(u.cached_input_tokens ?? 0) || 0) + (Number(u.cachedContentTokenCount ?? 0) || 0) + (Number(u.cachedTokens ?? 0) || 0);
    if (inTok > 0 || outTok > 0 || cachedTok > 0) {
      calls += 1;
      totalInputTokens += inTok;
      totalOutputTokens += outTok;
      totalCachedTokens += cachedTok;
      if (snap.provider && typeof snap.provider === "string" && snap.provider !== "unknown") {
        detectedProvider = snap.provider;
      } else if (detectedProvider === "unknown") {
        if (u.promptTokenCount !== void 0 || u.candidatesTokenCount !== void 0) {
          detectedProvider = "gemini";
        } else if (u.cache_read_input_tokens !== void 0 || u.cache_creation_input_tokens !== void 0) {
          detectedProvider = "claude";
        } else if (u.prompt_tokens !== void 0 || u.completion_tokens !== void 0) {
          detectedProvider = "openai";
        }
      }
      if (snap.model && typeof snap.model === "string" && snap.model !== "unknown") {
        detectedModel = snap.model;
      }
    }
  }
  if (calls === 0) return null;
  return {
    transcriptSha256,
    calls,
    provider: detectedProvider,
    usage: {
      provider: detectedProvider,
      model: detectedModel,
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      cachedTokens: totalCachedTokens
    }
  };
}
function recordSessionUsage({
  transcriptPath,
  sessionId = null,
  ticket = void 0,
  gate = "p4",
  dir = ADLC_DIR,
  key,
  maxBytes
} = {}) {
  const signingKey = validateKeyParam(key);
  const harvestedUsage = harvestTranscriptUsage(transcriptPath, maxBytes !== void 0 ? { maxBytes } : void 0);
  if (!harvestedUsage || harvestedUsage.calls <= 0) {
    return { recorded: false, reason: "no-usage", harvestedUsage, delta: null };
  }
  const rootManifest = join20(dir, "manifest.jsonl");
  const { valid: segments, invalid: invalid3 } = discoverSegments(dir);
  if (invalid3.length > 0) {
    return { recorded: false, reason: "scan-failed", harvestedUsage, delta: null };
  }
  const filesToScan = [rootManifest, ...segments.map((seg) => segmentPath(dir, seg))];
  const currentSessionKey = sessionId ? `session:${sessionId}` : `transcript:${sha2562(transcriptPath)}`;
  let alreadyRecorded = false;
  let hasSignedEntry = false;
  let remainingLines = MAX_MANIFEST_LINES;
  let priorInputTokens = 0;
  let priorOutputTokens = 0;
  let priorCachedTokens = 0;
  for (const filePath of filesToScan) {
    const parsed = parseStrictJsonl(filePath, { maxBytes: MAX_MANIFEST_FILE_BYTES, remainingLines });
    if (!parsed.ok) {
      return { recorded: false, reason: "scan-failed", harvestedUsage, delta: null };
    }
    remainingLines -= parsed.linesRead;
    for (const entry of parsed.entries) {
      if (typeof entry.sig === "string" && entry.sig.length > 0) {
        hasSignedEntry = true;
      }
      if (entry.data?.transcriptSha256 === harvestedUsage.transcriptSha256) {
        alreadyRecorded = true;
      }
      const sameSession = entry.data?.sessionKey === currentSessionKey || sessionId && entry.data?.sessionId === sessionId;
      if (sameSession && entry.data?.usage && typeof entry.data.usage === "object") {
        priorInputTokens += Number(entry.data.usage.inputTokens ?? 0) || 0;
        priorOutputTokens += Number(entry.data.usage.outputTokens ?? 0) || 0;
        priorCachedTokens += Number(entry.data.usage.cachedTokens ?? 0) || 0;
      }
    }
  }
  const deltaInput = Math.max(0, (harvestedUsage.usage.inputTokens ?? 0) - priorInputTokens);
  const deltaOutput = Math.max(0, (harvestedUsage.usage.outputTokens ?? 0) - priorOutputTokens);
  const deltaCached = Math.max(0, (harvestedUsage.usage.cachedTokens ?? 0) - priorCachedTokens);
  const delta = { inputTokens: deltaInput, outputTokens: deltaOutput, cachedTokens: deltaCached };
  if (alreadyRecorded || deltaInput === 0 && deltaOutput === 0 && deltaCached === 0) {
    return { recorded: false, reason: "duplicate-or-zero-delta", harvestedUsage, delta };
  }
  let isKeyedForest = false;
  const storeRead = readBoundedStatus(join20(dir, "manifest.d", ".store.json"));
  if (storeRead.status === "error") {
    return { recorded: false, reason: "scan-failed", harvestedUsage, delta };
  }
  if (storeRead.status === "ok") {
    try {
      const marker = JSON.parse(storeRead.content);
      if (marker?.auth === "keyed") isKeyedForest = true;
    } catch {
      return { recorded: false, reason: "scan-failed", harvestedUsage, delta };
    }
  }
  const adminPub = readAdminPublicKey(dir);
  if (adminPub.status === "error") {
    return { recorded: false, reason: "scan-failed", harvestedUsage, delta };
  }
  const hasAdminPub = Boolean(adminPub.publicKey);
  const hasSigningKey = typeof signingKey === "string" && signingKey.length > 0;
  if (!hasSigningKey && (hasSignedEntry || isKeyedForest || hasAdminPub)) {
    return { recorded: false, reason: "key-required", harvestedUsage, delta };
  }
  record({
    gate: gate ?? "p4",
    ticket,
    dir,
    key: hasSigningKey ? signingKey : null,
    rawData: JSON.stringify({
      sessionTelemetry: true,
      sessionKey: currentSessionKey,
      sessionId: sessionId ?? null,
      transcriptSha256: harvestedUsage.transcriptSha256,
      usage: {
        ...harvestedUsage.usage,
        inputTokens: deltaInput,
        outputTokens: deltaOutput,
        cachedTokens: deltaCached
      },
      usageStatus: "reported"
    })
  });
  return { recorded: true, reason: "recorded", harvestedUsage, delta };
}

// packages/hook-engine/lib/stop.mjs
init_sign();
init_verify();
init_key_contract();
init_manifest_primitives();

// packages/hook-engine/lib/spend-harvest.mjs
init_define_ADLC_MCP_BUILD_METADATA();

// packages/hook-engine/lib/stop.mjs
var MAX_MANIFEST_FILE_BYTES2 = 4 * 1024 * 1024;
var MAX_MANIFEST_TOTAL_BYTES = 64 * 1024 * 1024;

// packages/hook-engine/lib/session-start.mjs
init_define_ADLC_MCP_BUILD_METADATA();
init_risk();

// packages/hook-engine/lib/protocol-adapters.mjs
init_define_ADLC_MCP_BUILD_METADATA();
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
var HARNESS_ALIASES = /* @__PURE__ */ new Map([
  ["claude", "claude-code"],
  ["claude-code", "claude-code"],
  ["codex", "codex"],
  ["copilot", "copilot"],
  ["cursor", "cursor"],
  ["gemini", "gemini"],
  ["antigravity", "gemini"],
  ["agy", "gemini"],
  ["jetski", "gemini"],
  ["opencode", "opencode"],
  ["pi", "pi"]
]);
function resolveHarnessProtocol(harness) {
  const key = String(harness ?? "").trim().toLowerCase();
  const resolved = HARNESS_ALIASES.get(key);
  if (!resolved) {
    throw new Error(`Unsupported harness protocol: ${String(harness)}`);
  }
  return resolved;
}
function canonicalEventName(rawEvent) {
  const e = String(rawEvent ?? "").trim().toLowerCase();
  if (e === "pretooluse" || e === "beforetool" || e === "tool.execute.before" || e === "tool_call") {
    return "pretool";
  }
  if (e === "posttooluse" || e === "aftertool" || e === "tool.execute.after" || e === "tool_result") {
    return "posttool";
  }
  if (e === "stop" || e === "afteragent" || e === "session.idle" || e === "agent_end") {
    return "stop";
  }
  if (e === "sessionstart" || e === "session.created" || e === "session_start" || e === "preinvocation") {
    return "session-start";
  }
  return e || "pretool";
}
function isPlainObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}
function parseToolArgsString(raw) {
  if (Buffer.byteLength(raw, "utf8") > MAX_TOOL_ARGS_BYTES) {
    return { __unparseable: true };
  }
  try {
    const parsed = JSON.parse(raw);
    return isPlainObj(parsed) ? parsed : { __unparseable: true };
  } catch {
    return { __unparseable: true };
  }
}
function firstNonEmptyString(values) {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}
function extractWorkspacePaths(p) {
  const raw = [p.workspacePaths, p.workspace_paths, p.workspaceRoots, p.workspace_roots];
  const out = [];
  for (const entry of raw) {
    if (Array.isArray(entry)) {
      for (const item of entry) {
        if (typeof item === "string" && item.trim() && !out.includes(item.trim())) {
          out.push(item.trim());
        }
      }
    } else if (typeof entry === "string" && entry.trim() && !out.includes(entry.trim())) {
      out.push(entry.trim());
    }
  }
  return out;
}
function normalizeHookInput(harness, rawPayload = {}) {
  const proto = resolveHarnessProtocol(harness);
  const p = isPlainObj(rawPayload) ? rawPayload : {};
  const tc = isPlainObj(p.toolCall) ? p.toolCall : isPlainObj(p.tool_call) ? p.tool_call : null;
  const event = canonicalEventName(
    p.hook_event_name ?? p.hookEventName ?? p.event ?? p.type ?? "pretool"
  );
  const toolName = String(
    p.tool_name ?? p.toolName ?? (typeof p.tool === "string" ? p.tool : null) ?? p.name ?? tc?.name ?? tc?.toolName ?? tc?.tool_name ?? ""
  );
  const objCandidates = [
    p.tool_input,
    p.toolInput,
    p.toolArgs,
    p.args,
    p.input,
    tc?.args,
    tc?.arguments,
    tc?.params,
    tc?.parameters,
    tc?.input,
    tc?.tool_input,
    tc?.toolInput
  ];
  let toolInput = objCandidates.find(isPlainObj) ?? null;
  if (!toolInput) {
    const strArgs = typeof p.toolArgs === "string" ? p.toolArgs : typeof tc?.arguments === "string" ? tc.arguments : null;
    if (strArgs !== null) toolInput = parseToolArgsString(strArgs);
  }
  if (!toolInput) toolInput = {};
  const toolResult = p.tool_response ?? p.toolResult ?? p.result ?? p.output ?? null;
  const cwd = firstNonEmptyString([p.cwd, p.directory, p.workingDirectory, p.working_directory]);
  const workspacePaths = extractWorkspacePaths(p);
  const outerRoot = firstNonEmptyString([workspacePaths[0], p.project_dir, p.projectRoot]);
  const conversationId = firstNonEmptyString([
    p.conversationId,
    p.conversation_id,
    p.conversationID,
    p.params?.conversationId,
    p.params?.conversation_id
  ]);
  const sessionId = firstNonEmptyString([p.session_id, p.sessionId, p.sessionID, conversationId]);
  const transcriptPath = firstNonEmptyString([p.transcript_path, p.transcriptPath]);
  return {
    harness: proto,
    event,
    toolName,
    toolInput,
    toolResult,
    cwd,
    outerRoot,
    workspacePaths,
    conversationId,
    sessionId,
    transcriptPath
  };
}

// packages/hook-engine/lib/flail-transcript.mjs
init_define_ADLC_MCP_BUILD_METADATA();
import {
  openSync as openSync14,
  readSync as readSync8,
  closeSync as closeSync14,
  lstatSync as lstatSync14,
  fstatSync as fstatSync6,
  readdirSync as readdirSync6,
  realpathSync as realpathSync4,
  constants as fsConstants8
} from "node:fs";
import { join as join21, relative as relative5, isAbsolute as isAbsolute8, basename as basename4 } from "node:path";
import { homedir as homedir2 } from "node:os";
var DEFAULT_FLAIL_THRESHOLD = 3;
var DEFAULT_ERROR_REPEAT_THRESHOLD = 2;
var MAX_SCAN_BYTES = 262144;
var ERROR_LINE_RE = /error|exception|failed|cannot|ENOENT|FAIL|ERR!/i;
var TRANSCRIPT_FILES = ["transcript.jsonl", "transcript_full.jsonl"];
var MAX_BRAIN_SEARCH_DEPTH = 4;
var MAX_BRAIN_DIRS_VISITED = 128;
function normalizeError(line) {
  if (typeof line !== "string") return "";
  if (line.length > 2048) line = line.slice(0, 2048);
  return line.toLowerCase().replace(/0x[0-9a-f]+/gi, "").replace(/"[^"]*"/g, "").replace(/'[^']*'/g, "").replace(/\b[A-Za-z]:\\[^\s]*/g, "").replace(/\b\S+\/[^\s]*/g, "").replace(/\/[^\s]*/g, "").replace(/\d+/g, "").replace(/\s+/g, " ").trim();
}
function detectRepeatedErrors2(steps, maxRepeat = DEFAULT_ERROR_REPEAT_THRESHOLD) {
  const counts = /* @__PURE__ */ new Map();
  for (const item of steps) {
    const stepLines = typeof item === "string" ? [item] : Array.isArray(item) ? item : [];
    const stepSigs = /* @__PURE__ */ new Set();
    for (const line of stepLines) {
      if (typeof line !== "string" || !ERROR_LINE_RE.test(line)) continue;
      const sig = normalizeError(line);
      if (!sig || sig.length < 5 || /^(created|completed) at:?$/.test(sig)) continue;
      stepSigs.add(sig);
    }
    for (const sig of stepSigs) counts.set(sig, (counts.get(sig) ?? 0) + 1);
  }
  const results = [];
  for (const [signature, count] of counts.entries()) {
    if (count >= maxRepeat) results.push({ signature, count });
  }
  return results;
}
function detectEditChurn2(logLines, threshold = DEFAULT_FLAIL_THRESHOLD) {
  const counts = /* @__PURE__ */ new Map();
  const baseCounts = /* @__PURE__ */ new Map();
  let totalEdits = 0;
  for (const line of logLines) {
    const match = typeof line === "string" ? line.match(/^Editing\s+(.+)$/) : null;
    if (!match?.[1]) continue;
    totalEdits++;
    const p = match[1].trim();
    counts.set(p, (counts.get(p) ?? 0) + 1);
    const base = basename4(p).replace(/\d+/g, "#");
    baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
  }
  const result = [];
  for (const [path, count] of counts.entries()) {
    if (count >= threshold) result.push({ path, count });
  }
  for (const [base, count] of baseCounts.entries()) {
    if (base.includes("#") && count >= threshold && !result.some((r) => r.path === base)) {
      result.push({ path: `pattern:${base}`, count });
    }
  }
  if (totalEdits >= threshold * 4 && result.length === 0) {
    result.push({ path: "total_edits_velocity", count: totalEdits });
  }
  return result;
}
function checkRegularTranscriptInside(candidatePath, realRoot) {
  try {
    const lst = lstatSync14(candidatePath);
    if (lst.isSymbolicLink() || !lst.isFile()) return null;
    const real = realpathSync4(candidatePath);
    const rel = relative5(realRoot, real);
    return !rel.startsWith("..") && !isAbsolute8(rel) ? real : null;
  } catch {
    return null;
  }
}
function findNestedTranscript(dir, cid, realAppRoot, depth, state) {
  if (depth > MAX_BRAIN_SEARCH_DEPTH || state.visited >= MAX_BRAIN_DIRS_VISITED) return null;
  state.visited += 1;
  try {
    const lst = lstatSync14(dir);
    if (lst.isSymbolicLink() || !lst.isDirectory()) return null;
  } catch {
    return null;
  }
  for (const fname of TRANSCRIPT_FILES) {
    const found = checkRegularTranscriptInside(join21(dir, cid, ".system_generated", "logs", fname), realAppRoot);
    if (found) return found;
  }
  let entries;
  try {
    entries = readdirSync6(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory() || entry.name === cid || entry.name === ".system_generated") continue;
    const found = findNestedTranscript(join21(dir, entry.name), cid, realAppRoot, depth + 1, state);
    if (found) return found;
  }
  return null;
}
function resolveTranscriptPath({ payload, conversationId, env = process.env } = {}) {
  const effectiveHome = env?.HOME || env?.USERPROFILE || homedir2();
  const appDataDirs = [...new Set([
    env?.ANTIGRAVITY_APP_DATA_DIR,
    env?.JETSKI_APP_DATA_DIR,
    env?.GEMINI_CLI_DATA_DIR,
    join21(effectiveHome, ".gemini", "antigravity-cli"),
    join21(effectiveHome, ".gemini", "jetski")
  ].filter((d) => typeof d === "string" && d.trim()))];
  const direct = payload?.transcriptPath ?? payload?.transcript_path ?? payload?.logPath ?? payload?.log_path;
  const cidFromPayload = payload?.conversationId ?? payload?.conversation_id ?? payload?.conversationID ?? payload?.sessionID ?? payload?.sessionId ?? payload?.params?.conversationId ?? payload?.params?.conversation_id;
  const cidFromEnv = env?.ADLC_SESSION_ID ?? env?.AGY_SESSION_ID ?? env?.GEMINI_SESSION_ID;
  const cid = cidFromPayload ?? (typeof conversationId === "string" && conversationId !== "default_session" ? conversationId : null) ?? (typeof cidFromEnv === "string" && cidFromEnv !== "default_session" ? cidFromEnv : null);
  if (typeof direct === "string" && direct.trim()) {
    const trimmed3 = direct.trim();
    if (!trimmed3.split(/[/\\]/).includes("..") && /(^|[/\\]).*transcript.*\.jsonl$/i.test(trimmed3)) {
      const allowedRoots = [
        ...appDataDirs,
        env?.AGY_WORKSPACE,
        env?.ANTIGRAVITY_WORKSPACE,
        env?.GEMINI_WORKSPACE,
        env?.PROJECT_ROOT,
        env?.WORKSPACE_ROOT
      ].filter((r) => typeof r === "string" && r.trim());
      for (const r of allowedRoots) {
        try {
          const verified = checkRegularTranscriptInside(trimmed3, realpathSync4(r));
          if (verified) return verified;
        } catch {
        }
      }
    }
  }
  if (!cid || typeof cid !== "string" || cid.includes("..") || cid.includes("/") || cid.includes("\\")) return null;
  for (const appDir of appDataDirs) {
    let realAppRoot;
    try {
      realAppRoot = realpathSync4(appDir);
    } catch {
      continue;
    }
    const brainDir = join21(appDir, "brain");
    for (const fname of TRANSCRIPT_FILES) {
      const found = checkRegularTranscriptInside(join21(brainDir, cid, ".system_generated", "logs", fname), realAppRoot);
      if (found) return found;
    }
    const nested = findNestedTranscript(brainDir, cid, realAppRoot, 0, { visited: 0 });
    if (nested) return nested;
  }
  return null;
}
function parseJsonLine(rawLine) {
  try {
    return JSON.parse(rawLine);
  } catch {
    return { content: rawLine, __unparseable: true };
  }
}
function parseTranscriptRecords(filePath, options = {}) {
  const isObj = typeof options === "object" && options !== null;
  const maxScanBytes = typeof options === "number" ? options : options?.maxScanBytes ?? MAX_SCAN_BYTES;
  const readFull = isObj && options.readFull === true;
  const maxRecords = isObj ? options.maxRecords ?? 5e4 : 5e4;
  const maxLineLength = isObj ? options.maxLineLength ?? 1048576 : 1048576;
  const maxTotalBytes = isObj ? options.maxTotalBytes ?? 16 * 1024 * 1024 : 16 * 1024 * 1024;
  if (!filePath) return [];
  let fd;
  try {
    fd = openSync14(filePath, fsConstants8.O_RDONLY | fsConstants8.O_NONBLOCK);
  } catch {
    return [];
  }
  try {
    const stat = fstatSync6(fd);
    if (!stat.isFile()) return [];
    const records = [];
    if (readFull) {
      const buf2 = Buffer.alloc(65536);
      let leftover = "";
      let pos2 = 0;
      let totalBytes = 0;
      while (pos2 < stat.size) {
        const bytesRead = readSync8(fd, buf2, 0, Math.min(buf2.length, stat.size - pos2), pos2);
        if (bytesRead <= 0) break;
        pos2 += bytesRead;
        totalBytes += bytesRead;
        if (totalBytes > maxTotalBytes) {
          records.push({ content: "oversized_transcript", __oversized: true });
          return records;
        }
        const lines = (leftover + buf2.toString("utf8", 0, bytesRead)).split("\n");
        leftover = lines.pop() ?? "";
        if (leftover.length > maxLineLength) {
          records.push({ content: "unterminated_oversized_line", __oversized: true });
          return records;
        }
        for (const rawLine of lines) {
          if (!rawLine.trim()) continue;
          if (records.length >= maxRecords) {
            records.push({ content: "oversized_transcript", __oversized: true });
            return records;
          }
          records.push(rawLine.length > maxLineLength ? { content: "oversized_line", __unparseable: true } : parseJsonLine(rawLine));
        }
      }
      if (leftover.trim()) records.push(records.length >= maxRecords ? { content: "oversized_transcript", __oversized: true } : parseJsonLine(leftover));
      return records;
    }
    const readLen = Math.min(stat.size, maxScanBytes);
    const buf = Buffer.alloc(readLen);
    let pos = 0;
    const start = stat.size > maxScanBytes ? stat.size - maxScanBytes : 0;
    while (pos < readLen) {
      const n = readSync8(fd, buf, pos, readLen - pos, start + pos);
      if (n <= 0) break;
      pos += n;
    }
    let content = buf.toString("utf8", 0, pos);
    if (start > 0) {
      const nl = content.indexOf("\n");
      if (nl !== -1) content = content.slice(nl + 1);
    }
    for (const rawLine of content.split("\n")) {
      if (rawLine.trim()) records.push(parseJsonLine(rawLine));
    }
    return records;
  } catch {
    return [];
  } finally {
    try {
      closeSync14(fd);
    } catch {
    }
  }
}
function isNonErrorStepRecord(obj) {
  const stepType = typeof obj.type === "string" ? obj.type.toUpperCase() : "";
  const status = typeof obj.status === "string" ? obj.status.toUpperCase() : "";
  if (status === "ERROR") return false;
  if (stepType === "USER_INPUT" || stepType === "PLANNER_RESPONSE") return true;
  if (status === "DONE") {
    const body = typeof obj.content === "string" ? obj.content : "";
    if (/Showing lines \d+-\d+ of \d+/.test(body) || /Command exited with code 0\./.test(body)) return true;
  }
  return false;
}
function parseTranscriptSteps(filePath, maxScanBytes = MAX_SCAN_BYTES) {
  const steps = [];
  for (const obj of parseTranscriptRecords(filePath, maxScanBytes)) {
    if (!obj || typeof obj !== "object") {
      if (typeof obj === "string" && obj.trim()) steps.push([obj]);
      continue;
    }
    if (isNonErrorStepRecord(obj)) continue;
    const stepLines = [];
    for (const k of ["content", "text", "message", "error"]) {
      if (typeof obj[k] === "string") stepLines.push(...obj[k].split("\n"));
    }
    if (stepLines.length > 0) steps.push(stepLines);
  }
  return steps;
}
function analyzeFlail({ edits = [], transcriptSteps = [], transcriptLines = [], threshold = DEFAULT_FLAIL_THRESHOLD, maxErrorRepeat = DEFAULT_ERROR_REPEAT_THRESHOLD } = {}) {
  const churning = detectEditChurn2(edits, threshold);
  const errorSteps = [...transcriptSteps, ...transcriptLines.length > 0 && transcriptSteps.length === 0 ? transcriptLines.map((l) => [l]) : []];
  const repeatedErrors = detectRepeatedErrors2(errorSteps, maxErrorRepeat);
  const signals = [];
  if (churning.length > 0) signals.push({ type: "edit-churn", entries: churning });
  if (repeatedErrors.length > 0) signals.push({ type: "repeated-error", entries: repeatedErrors });
  const isFlailing = signals.length > 0;
  const parts = [];
  if (churning.length > 0) parts.push(`file edit churn (${churning.map((c) => `${c.path} ${c.count}\xD7`).join(", ")})`);
  if (repeatedErrors.length > 0) parts.push(`repeated error signatures (${repeatedErrors.map((e) => `"${e.signature}" ${e.count}\xD7`).join(", ")})`);
  const summary = parts.join("; ");
  return {
    verdict: isFlailing ? "flail" : "clean",
    signals,
    summary,
    recommendation: isFlailing ? `ADLC anti-flail: session is flailing (${summary}). Consider stepping back, isolating root causes, or starting a fresh session rather than continuing to retry.` : "Session clean"
  };
}
function flailMessage({ path, count }) {
  return `ADLC flail check: ${path} has been edited ${count}\xD7 this session \u2014 repeated rewrites often signal the model is stuck. Consider stepping back or starting a fresh session.`;
}

// packages/hook-engine/lib/command-verify.mjs
init_define_ADLC_MCP_BUILD_METADATA();
init_core();
import { existsSync as existsSync17, lstatSync as lstatSync15, realpathSync as realpathSync5 } from "node:fs";
import { homedir as homedir3, tmpdir as tmpdir2 } from "node:os";
import { basename as basename5, dirname as dirname16, isAbsolute as isAbsolute9, join as join22, relative as relative6, resolve as resolve9 } from "node:path";
var TRUST_ROOT_RAILS = TRUST_ROOTS.inSessionTrustRoots;
var MUTATING_TOOL_HINTS = ["write", "edit", "replace", "patch", "create", "delete", "remove", "rename", "move", "apply", "insert", "append", "modify"];
var NON_FS_UI_TOOL_NAMES = /* @__PURE__ */ new Set(["updatesteps", "todowrite", "taskboundary", "enterplanmode", "exitplanmode"]);
var PURE_READS = /* @__PURE__ */ new Set([
  "read",
  "readfile",
  "readlints",
  "grep",
  "grepsearch",
  "glob",
  "globsearch",
  "codebasesearch",
  "semanticsearch",
  "filesearch",
  "list",
  "listdir",
  "ls",
  "cat",
  "view",
  "viewfile",
  "webfetch",
  "websearch",
  "fetch",
  "fetchrules",
  "search",
  "findbyname",
  "searchweb",
  "managetask",
  "schedule",
  "listpermissions",
  "sendmessage",
  "askquestion",
  "invokesubagent",
  "askpermission",
  "managesubagents",
  "definesubagent",
  "readurlcontent",
  "listresources",
  "readresource"
]);
var READONLY_MCP_INNER_TOOLS = /* @__PURE__ */ new Set(["codegraphexplore", "agbstatus", "agbdoctor", "agbpreflight"]);
var SHELL_TOOL_NAMES = /* @__PURE__ */ new Set([
  "bash",
  "sh",
  "zsh",
  "fish",
  "shell",
  "terminal",
  "cmd",
  "powershell",
  "pwsh",
  "console",
  "exec",
  "run",
  "runcommand",
  "runcmd",
  "runterminalcmd",
  "runterminalcommand",
  "runinterminal",
  "runinterminalcommand",
  "runshell",
  "runshellcommand",
  "shellexec",
  "shellcommand",
  "executecommand",
  "execcommand",
  "executecommandline",
  "execcommandline",
  "executeshell",
  "executeterminalcommand",
  "terminalcmd",
  "terminalcommand",
  "customshell"
]);
var MUTATING_PAYLOAD_KEY_RE = /^(TargetFile|target_file|dest_file|destFile|dest|destination|destPath|CodeContent|codeContent|content|Replacement|replacement|ReplacementContent|replacementContent|ReplacementChunks|replacementChunks|patch|patchText|diff|edits|changes|operations)$/i;
var CMD_KEY_RE = /(command|cmd|exec|shell|terminal|script|code|eval|run)/i;
var CODE_KEY_RE = /^(code|script|eval|expression|program|snippet|inline|payload)$/i;
var EXTRACT_CMD_KEY_RE = /^(command|cmd|commandline|command_line|exec|shell|terminal|script|eval|run|query|action|operation|program|payload)$/i;
var SKIP_CMD_KEY_RE = /content|body|diff|patch|replacement|summary|description|message/i;
var SAFE_BINS = /* @__PURE__ */ new Set(["ls", "pwd", "cat", "head", "tail", "grep", "rg", "which", "uname", "whoami", "date", "echo", "printf"]);
var FILE_READER_BINS2 = /* @__PURE__ */ new Set(["cat", "head", "tail", "ls", "grep", "rg"]);
var normalizeToolName = (name) => String(name ?? "").toLowerCase().replace(/[^a-z]/g, "");
function resolveUserHome(env = process.env) {
  const fromEnv = process.platform === "win32" ? env?.USERPROFILE : env?.HOME;
  if (typeof fromEnv === "string" && fromEnv.length > 0) return fromEnv;
  try {
    return homedir3() || tmpdir2();
  } catch {
    return tmpdir2();
  }
}
function getTrustRootSecretHomes(env = process.env) {
  const customHome = (resolveUserHome(env) || "").replace(/\\/g, "/");
  let realHome = "";
  try {
    realHome = (homedir3() || tmpdir2() || "").replace(/\\/g, "/");
  } catch {
    try {
      realHome = (tmpdir2() || "").replace(/\\/g, "/");
    } catch {
      realHome = "";
    }
  }
  return [...new Set([realHome, customHome].filter(Boolean))];
}
function isSecretStatePath(p, env = process.env) {
  if (!p || typeof p !== "string") return false;
  const norm = p.replace(/\\/g, "/");
  for (const h of getTrustRootSecretHomes(env)) {
    if (norm === `${h}/.adlc` || norm.startsWith(`${h}/.adlc/`) || norm === `${h}/.config/adlc` || norm.startsWith(`${h}/.config/adlc/`)) return true;
  }
  if (/(^|\/|\b)(\.master-key|\.auth-key|\.adlc-secrets|\.adlc-runtime-secrets|\.session-secret|\.store\.json|session-[a-f0-9]+\.secret|\.adlc\/sessions|\.adlc\/session-ledger|\.env\.local)/i.test(norm)) return true;
  return /^~\/\.adlc/.test(norm) || norm.startsWith("~/.config/adlc");
}
function isTrustRootOrSecretPath(p, env = process.env) {
  if (!p || typeof p !== "string") return false;
  const norm = p.replace(/\\/g, "/");
  if (process.execPath) {
    const nb = process.execPath.replace(/\\/g, "/");
    if (norm === nb || norm.startsWith(nb + "/")) return true;
    try {
      const rn = realpathSync5(process.execPath).replace(/\\/g, "/");
      if (norm === rn || norm.startsWith(rn + "/")) return true;
    } catch {
    }
  }
  if (/(^|\/)(node|node\.exe)$/i.test(norm) || /(^|\/)node_modules\/\.bin\/(node|mocha|jest|vitest|npm|npx|adlc)(\.exe|\.cmd|\.ps1)?$/i.test(norm) || /(^|\/)(\.mocharc(\.(js|cjs|mjs|json|yaml|yml))?|jest\.config\.(js|cjs|mjs|ts|json)|vitest\.config\.(js|cjs|mjs|ts))$/i.test(norm)) return true;
  return isSecretStatePath(p, env);
}
function hasKeyMatching(args, re, depth = 0) {
  if (!args || typeof args !== "object" || depth > 5) return false;
  for (const [k, v] of Object.entries(args)) {
    if (re.test(k) && (typeof v === "string" && v.trim().length > 0 || Array.isArray(v) && v.length > 0)) return true;
    if (v && typeof v === "object" && hasKeyMatching(v, re, depth + 1)) return true;
  }
  return false;
}
var hasCommandLineArgs = (args, depth = 0) => hasKeyMatching(args, CMD_KEY_RE, depth);
var hasCodeExecutionArgs = (args, depth = 0) => hasKeyMatching(args, CODE_KEY_RE, depth);
function extractCommandString(args, depth = 0) {
  if (!args || typeof args !== "object" || depth > 5) return "";
  for (const [k, v] of Object.entries(args)) {
    if (SKIP_CMD_KEY_RE.test(k) || !EXTRACT_CMD_KEY_RE.test(k)) continue;
    if (typeof v === "string" && v.trim()) return v.trim();
    if (Array.isArray(v) && v.length > 0) return v.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" ").trim();
  }
  for (const [k, v] of Object.entries(args)) {
    if (!SKIP_CMD_KEY_RE.test(k) && v && typeof v === "object") {
      const n = extractCommandString(v, depth + 1);
      if (n) return n;
    }
  }
  return "";
}
function isShellTool(name, args = null) {
  if (!SHELL_TOOL_NAMES.has(normalizeToolName(name))) return false;
  if (args && typeof args === "object") {
    const hasTarget = Boolean(args.TargetFile || args.targetFile || args.FilePath || args.filePath || args.path || args.dest_file || args.destination || args.file);
    if (hasTarget && !hasCommandLineArgs(args)) return false;
  }
  return true;
}
function hasMutatingPayloadDeep(args, depth = 0) {
  if (depth > 5) return true;
  if (!args || typeof args !== "object") return false;
  if (Array.isArray(args)) return args.some((i) => i && typeof i === "object" && hasMutatingPayloadDeep(i, depth + 1));
  for (const [k, v] of Object.entries(args)) {
    if (MUTATING_PAYLOAD_KEY_RE.test(k) && (typeof v === "string" && v.length > 0 || Array.isArray(v) && v.length > 0 || v && typeof v === "object")) return true;
    if (v && typeof v === "object" && hasMutatingPayloadDeep(v, depth + 1)) return true;
  }
  return false;
}
function isNonFsUiTool(name, args = null) {
  return NON_FS_UI_TOOL_NAMES.has(normalizeToolName(name)) && !hasMutatingPayloadDeep(args) && !hasCommandLineArgs(args) && !hasCodeExecutionArgs(args);
}
function classifyTool(name, args = null) {
  const n = normalizeToolName(name);
  if (!n) return "other";
  if (n === "callmcptool") {
    if (!args || typeof args !== "object" || Array.isArray(args)) return "other";
    const inner = normalizeToolName(args.ToolName ?? args.toolName ?? args.tool_name ?? args.name ?? "");
    const qual = `${normalizeToolName(args.ServerName ?? args.serverName ?? args.server_name ?? args.server ?? "")}${inner}`;
    const ia = args.Arguments ?? args.arguments ?? args.parameters ?? args.tool_input ?? args.toolInput ?? args.input ?? args.params ?? null;
    if (!inner) return "other";
    if (MUTATING_TOOL_HINTS.some((h) => inner.includes(h))) return "mutating";
    const allowed = READONLY_MCP_INNER_TOOLS.has(inner) || READONLY_MCP_INNER_TOOLS.has(qual) || PURE_READS.has(inner);
    return allowed && !hasMutatingPayloadDeep(args) && !hasMutatingPayloadDeep(ia) && !hasCommandLineArgs(args) && !hasCodeExecutionArgs(args) && !hasCommandLineArgs(ia) && !hasCodeExecutionArgs(ia) ? "readonly" : "other";
  }
  if (MUTATING_TOOL_HINTS.some((h) => n.includes(h))) return "mutating";
  if (PURE_READS.has(n)) return args && typeof args === "object" && (hasMutatingPayloadDeep(args) || hasCommandLineArgs(args) || hasCodeExecutionArgs(args)) ? "other" : "readonly";
  return "other";
}
var caseSensitivityCache = /* @__PURE__ */ new Map();
function isCaseInsensitiveFs(root, fns) {
  const ex = fns?.existsSync ?? existsSync17;
  const rp = fns?.realpathSync ?? realpathSync5;
  if (!fns && caseSensitivityCache.has(root)) return caseSensitivityCache.get(root);
  let res = false;
  try {
    const target = ex(join22(root, ".adlc")) ? join22(root, ".adlc") : root;
    const leaf = basename5(target);
    const flipped = [...leaf].map((c) => c.toLowerCase() === c.toUpperCase() ? c : c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()).join("");
    if (flipped !== leaf) {
      const cand = join22(dirname16(target), flipped);
      res = ex(cand) && rp(cand) === rp(target);
    }
  } catch {
    res = false;
  }
  if (!fns) caseSensitivityCache.set(root, res);
  return res;
}
function tokenizeCommand2(cmd) {
  if (typeof cmd !== "string") return [];
  const out = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  let m;
  while ((m = re.exec(cmd)) !== null) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
var realpathOr2 = (p) => {
  try {
    return existsSync17(p) ? realpathSync5(p) : p;
  } catch {
    return p;
  }
};
var isAllowedSysExec = (p) => p === "/dev/null" || /^\/(bin|usr\/bin|usr\/local\/bin|opt\/homebrew\/bin)(\/|$)/.test(p);
var isTrustedNodeExec = (p) => {
  if (!p || !process.execPath) return false;
  if (p === process.execPath.replace(/\\/g, "/")) return true;
  try {
    return p === realpathSync5(process.execPath).replace(/\\/g, "/");
  } catch {
    return false;
  }
};
var unquote = (s) => (s.startsWith('"') && s.endsWith('"') || s.startsWith("'") && s.endsWith("'")) && s.length >= 2 ? s.slice(1, -1) : s;
function collectShellCandidateTokens(cmd) {
  const items = [];
  let expectingCmd = true;
  for (const raw of tokenizeCommand2(cmd)) {
    if (!raw || raw.length > 4096) continue;
    if (/^(;|&&|\|\||\|)$/.test(raw)) {
      expectingCmd = true;
      continue;
    }
    const outRedir = /^[0-9]*>+/.test(raw);
    if (!outRedir && expectingCmd && /^[A-Za-z_][A-Za-z0-9_]*=/.test(raw)) {
      const rhs = raw.slice(raw.indexOf("=") + 1).trim();
      if (rhs) items.push({ rawToken: rhs, isOutRedirect: false, isCommandToken: false });
      continue;
    }
    const hadFlag = /^--?[a-zA-Z0-9_-]+=/.test(raw);
    const cleaned = unquote(raw.replace(/^[0-9]*[><]+/, "").replace(/^--?[a-zA-Z0-9_-]+=/, "").trim());
    if (!cleaned || cleaned.startsWith("-")) continue;
    const isCommandToken = expectingCmd && !outRedir && !hadFlag;
    if (isCommandToken) expectingCmd = false;
    items.push({ rawToken: cleaned, isOutRedirect: outRedir, isCommandToken });
  }
  for (const rm of cmd.match(/[0-9]*[><]+\s*([^<>&|;\s]+)/g) ?? []) {
    const target = unquote(rm.replace(/^[0-9]*[><]+\s*/, "").trim());
    if (target) items.push({ rawToken: target, isOutRedirect: rm.includes(">"), isCommandToken: false });
  }
  const seen = new Set(items.map((it) => it.rawToken));
  for (const st of shellTokens(cmd)) {
    if (st && st.length <= 4096 && !st.startsWith("-") && !seen.has(st)) {
      seen.add(st);
      items.push({ rawToken: st, isOutRedirect: false, isCommandToken: false });
    }
  }
  return items;
}
function isUnauthorizedWorkspaceEscape(cmd, { root = null, cwd = root } = {}) {
  if (!cmd || typeof cmd !== "string") return false;
  const norm = cmd.replace(/\\/g, "/");
  if (/(^|[\s=;,"'(])~(?=$|[\s/;"')])|(\$HOME\b|\$\{HOME\})/.test(norm)) return true;
  if (/\bfind\b/i.test(norm) && /(-exec|-execdir|-ok|-delete)\b/i.test(norm)) return true;
  if (/(^|[\s=;,"'/\\$.()[\]])\.\.(?=$|[\s=;,"'/\\$.()[\]])/.test(norm)) return true;
  const hasRoot = typeof root === "string" && root.trim().length > 0;
  const effCwd = typeof cwd === "string" && cwd.trim().length > 0 ? cwd : root;
  if (hasRoot && effCwd && !isPathInside(effCwd, root)) return true;
  const checkAbs = (c, isCmd = false) => !(isAllowedSysExec(c) || isCmd && isTrustedNodeExec(c)) && (hasRoot ? !isPathInside(c, root) : /^\/(home|Users|root|etc|proc|sys|dev|tmp|var|private|opt)(\/|$)/i.test(c));
  const allowedExec = /* @__PURE__ */ new Set();
  for (const { rawToken: t, isCommandToken } of collectShellCandidateTokens(cmd)) {
    if (t.startsWith("/") || /^[a-zA-Z]:[/\\]/.test(t)) {
      const nt = t.replace(/\\/g, "/");
      if (isCommandToken && isTrustedNodeExec(nt)) allowedExec.add(nt);
      if (checkAbs(nt, isCommandToken)) return true;
    } else if (hasRoot && effCwd && (t.includes("/") || t.includes("\\")) && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(t) && !isPathInside(resolve9(effCwd, t), root)) return true;
  }
  const re = /(?:^|[\s=;,"'`$(><])(\/[A-Za-z0-9_./~-]*)/g;
  let m;
  while ((m = re.exec(norm)) !== null) if (m[1] && !(allowedExec.has(m[1]) && m.index === 0) && checkAbs(m[1])) return true;
  return false;
}
function isTrustRootSecretAccess(cmd, overrideEscaped = null) {
  if (!cmd || typeof cmd !== "string") return false;
  const norm = cmd.replace(/\\/g, "/");
  if (overrideEscaped && (overrideEscaped.test(cmd) || overrideEscaped.test(norm))) return true;
  if (/(master[\w*?.-]*key|auth[\w*?.-]*key|session[\w*?.-]*secret|tickets?[\w*?.-]*json|session[\w*?.-]*ledger)/i.test(norm)) return true;
  if (/(^|[\s=;,"'/\\$.()[\]])\.(adlc|booster|master|auth|session|adlc-secrets)[\w*?.-]*/i.test(norm)) return true;
  const deobf = norm.replace(/[[\]{}()\\*?`"'$]/g, "");
  if (/(master-?key|auth-?key|session-?secret|tickets?\.json|session-?ledger|current-?ticket)/i.test(deobf)) return true;
  const re = /(^|[\s=;,"'/\\$.()[\]])(\.adlc|\.booster|\.master-key|\.auth-key|\.adlc-secrets|\.adlc-runtime-secrets|\.session-secret|\.store\.json|session-[a-f0-9]+\.secret|\/dev\/shm\/\.adlc|\.env\.local)/i;
  return re.test(norm) || re.test(deobf);
}
function hasShellTrustRootSecretAccess(cmd, { root = process.cwd(), cwd = root, env = process.env } = {}) {
  if (!cmd || typeof cmd !== "string") return false;
  if (/\b(cat|head|tail|less|more|od|xxd|strings|source|\.)\s+.*[*?[\]{}]/i.test(cmd)) return true;
  const effCwd = cwd ?? root;
  const ro = isReadonlyCommand(cmd, { root, cwd: effCwd, env });
  const norm = cmd.replace(/\\/g, "/");
  if (!ro && /(^|[\s=;,"'/$.()[\]])(node_modules\/\.bin\/(node|mocha|jest|vitest|npm|npx|adlc)(\.exe|\.cmd|\.ps1)?|\.mocharc(\.(js|cjs|mjs|json|yaml|yml))?|jest\.config\.(js|cjs|mjs|ts|json)|vitest\.config\.(js|cjs|mjs|ts))(?=$|[\s=;,"'/$.()[\]])/i.test(norm)) {
    const items = collectShellCandidateTokens(cmd);
    if (!(items.length > 0 && !/[\r\n;&|<>$`()={}]/.test(cmd) && items.every((it) => it.isCommandToken || !/(node_modules\/\.bin\/|\.mocharc|jest\.config\.|vitest\.config\.)/i.test(it.rawToken.replace(/\\/g, "/"))))) return true;
  }
  for (const { rawToken: t, isOutRedirect, isCommandToken } of collectShellCandidateTokens(cmd)) {
    const abs = isAbsolute9(t) ? t : resolve9(effCwd, t);
    const lex = canonicalizePath(abs);
    let real = lex;
    try {
      if (existsSync17(abs) || lstatSync15(abs).isSymbolicLink()) real = realpathSync5(abs);
    } catch {
    }
    if (isSecretStatePath(abs, env) || isSecretStatePath(lex, env) || isSecretStatePath(real, env)) return true;
    if ((isOutRedirect || !isCommandToken && !ro) && (isTrustRootOrSecretPath(abs, env) || isTrustRootOrSecretPath(lex, env) || isTrustRootOrSecretPath(real, env))) return true;
    if (isCommandToken && (t.includes("/") || t.includes("\\")) && root && isPathInside(lex, root) && /(^|\/)(node|node\.exe)$/i.test(lex.replace(/\\/g, "/")) && !/\/node_modules\/\.bin\//i.test(lex.replace(/\\/g, "/"))) return true;
  }
  return false;
}
function hasShellSymlinkOrSecretEscape(cmd, { root = process.cwd(), cwd = root, env = process.env } = {}) {
  if (!cmd || typeof cmd !== "string") return false;
  const effCwd = cwd ?? root;
  const simpleRead = !/[\r\n;&|<>$`()={}\\~]/.test(cmd) && /^\s*(cat|head|tail|ls|stat|file|wc)\b/.test(cmd);
  for (const { rawToken: t, isOutRedirect, isCommandToken } of collectShellCandidateTokens(cmd)) {
    const abs = isAbsolute9(t) ? t : resolve9(effCwd, t);
    try {
      const isSym = lstatSync15(abs).isSymbolicLink();
      if (isSym || existsSync17(abs)) {
        const can = realpathSync5(abs);
        if (isSecretStatePath(can, env)) return true;
        if ((isOutRedirect || !isCommandToken && !simpleRead) && isTrustRootOrSecretPath(can, env)) return true;
        if (isSym && !isAllowedSysExec(abs.replace(/\\/g, "/")) && root && !isPathInside(can, root)) return true;
      }
    } catch {
      try {
        if (lstatSync15(abs).isSymbolicLink()) return true;
      } catch {
      }
    }
  }
  return false;
}
function isReadonlyCommand(cmd, { root = process.cwd(), cwd = root, env = process.env } = {}) {
  if (typeof cmd !== "string" || !cmd.trim()) return false;
  const trimmed3 = cmd.trim();
  if (/[\r\n;&|<>$`()={}\\~]/.test(trimmed3) || isUnauthorizedWorkspaceEscape(trimmed3, { root, cwd }) || isTrustRootSecretAccess(trimmed3) || hasShellSymlinkOrSecretEscape(trimmed3, { root, cwd, env })) return false;
  const cls = classifyShellCommand(trimmed3);
  if (cls.mutating || cls.opaque || cls.expands || cls.changesCwd || cls.writeOption || cls.unterminated) return false;
  const tokens = shellTokens(trimmed3);
  if (!tokens.length) return false;
  const bin = tokens[0];
  if (bin === "git") return isReadonlyGit(tokens);
  if (!SAFE_BINS.has(bin) || hasUnsafeSafeBinFlags(bin, tokens)) return false;
  const checkPathArg = (t) => {
    if (isUnauthorizedWorkspaceEscape(t, { root }) || isTrustRootSecretAccess(t)) return false;
    if (!FILE_READER_BINS2.has(bin)) return true;
    const res = isAbsolute9(t) ? t : resolve9(root, t);
    const rel = relative6(root, res);
    if (rel.startsWith("..") || isAbsolute9(rel) || isTrustRootSecretAccess(res)) return false;
    try {
      if (existsSync17(res) || lstatSync15(res).isSymbolicLink()) {
        const real = realpathSync5(res);
        const rr = relative6(root, real);
        if (rr.startsWith("..") || isAbsolute9(rr) || isTrustRootSecretAccess(real)) return false;
      }
    } catch {
      try {
        if (lstatSync15(res).isSymbolicLink()) return false;
      } catch {
      }
    }
    return true;
  };
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (isUnauthorizedWorkspaceEscape(t, { root }) || isTrustRootSecretAccess(t) || !t.startsWith("-") && !checkPathArg(t)) return false;
  }
  return extractFlagPathArgs(bin, tokens).every(checkPathArg);
}
function isVerificationCommand(cmd, { root, workdirAnchorBase = null, toolArgs, allowImplicitCwd = true, packageManifestMutated = false, shellMutated = false } = {}) {
  if (typeof cmd !== "string" || !cmd.trim()) return false;
  const trimmed3 = cmd.trim();
  if (/[\r\n;&|<>$`~]/.test(trimmed3) || /(^|\s)\/dev\//i.test(trimmed3) || /(^|\s)--(\s+|$)/.test(trimmed3)) return false;
  if (/(^|\s)(--prefix|--cwd|-C|--if-present|--test-name-pattern|--test-skip-pattern|--test-only|--passWithNoTests|--test-shard|--test-reporter-destination|--output|--output-dir|--output-directory|--destination|-o|--grep|-g|--require|--import|--loader|--experimental-loader|-r|--test-global-setup|--test-global-teardown|--test-update-snapshots|--test-coverage|--experimental-test-coverage|--watch|--watch-mode|--run|-w|--workspace|--workspaces|--include-workspace-root)\b/i.test(trimmed3)) return false;
  if (/(--require=|--import=|--loader=|--experimental-loader=|--test-shard=|--test-name-pattern=|--test-skip-pattern=|--test-reporter-destination=|--output=|--destination=|--test-global-setup=|--test-global-teardown=|--test-coverage=|--experimental-test-coverage=|--workspace=)/i.test(trimmed3)) return false;
  const realRoot = root ? realpathOr2(resolve9(root)) : null;
  const wdBase = workdirAnchorBase ?? root ?? process.cwd();
  if (hasConflictingToolWorkdirs(toolArgs, wdBase)) return false;
  const cwd = extractToolWorkdir(toolArgs);
  if (typeof cwd === "string" && cwd) {
    if (!root || !realRoot || relative6(realRoot, realpathOr2(isAbsolute9(cwd) ? cwd : resolve9(wdBase, cwd))) !== "") return false;
  } else if (!allowImplicitCwd || !realRoot) return false;
  const tokens = tokenizeCommand2(trimmed3);
  if (realRoot) {
    for (let i = 0; i < tokens.length; i++) {
      const raw = tokens[i];
      const tok = raw.includes("=") ? raw.slice(raw.indexOf("=") + 1) : raw;
      if (tok.startsWith("~")) return false;
      if (i === 0 && isTrustedNodeExec(tok.replace(/\\/g, "/"))) continue;
      if (tok.startsWith("/") || tok.startsWith("\\") || tok.includes("/") || tok.includes("\\") || tok.includes("..")) {
        const rel = relative6(realRoot, realpathOr2(tok.startsWith("/") || tok.startsWith("\\") ? tok : resolve9(root, tok)));
        if (rel.startsWith("..") || isAbsolute9(rel)) return false;
      }
    }
  }
  if (/\s+(--help|--version|-v|-h)(\s+|$)/i.test(trimmed3) || /^(adlc|npx\s+(--no-install\s+)?adlc)\s+(ticket|doctor|status|help|version|list)/i.test(trimmed3)) return false;
  if (!packageManifestMutated && !shellMutated) {
    if (/^(npm\s+(test|run\s+(test|preflight))|((adlc|npx\s+--no-install\s+adlc)\s+(hollow-test|rails-guard|preflight))|npx\s+--no-install\s+(mocha|jest|vitest))\s*$/i.test(trimmed3)) return true;
  }
  const isNodeBin = tokens.length >= 2 && (/^node$/i.test(tokens[0]) || isTrustedNodeExec(tokens[0].replace(/\\/g, "/")));
  if (isNodeBin && tokens[1] === "--test" && (tokens.length === 2 || tokens.length === 3 && /^(test|tests|spec)\/?$/i.test(tokens[2]))) {
    return !(root && ["node", "node.exe", join22("node_modules", ".bin", "node"), join22("node_modules", ".bin", "node.exe")].some((p) => existsSync17(join22(root, p))));
  }
  return false;
}

// packages/hook-engine/lib/session-tracker.mjs
init_define_ADLC_MCP_BUILD_METADATA();
init_core();
init_tickets();
import { createHash as createHash3, createHmac as createHmac4, randomBytes as randomBytes2 } from "node:crypto";
import { existsSync as existsSync18, readFileSync as readFileSync17, writeFileSync as writeFileSync8, renameSync as renameSync3, mkdirSync as mkdirSync8, statSync as statSync2, rmSync as rmSync4, lstatSync as lstatSync16, unlinkSync as unlinkSync5, openSync as openSync15, readSync as readSync9, writeSync, closeSync as closeSync15, fstatSync as fstatSync7, readdirSync as readdirSync7, realpathSync as realpathSync6, constants as fsConstants9 } from "node:fs";
import { isAbsolute as isAbsolute10, join as join23, relative as relative7 } from "node:path";
var DEFAULT_DEPTH_THRESHOLD = 50;
var MAX_TRACKED_SESSIONS = 100;
var LOCK_TTL_MS = 5e3;
var TRUST_ROOT_PATHS2 = [".adlc/tickets.json", ".adlc/tickets/**", ".adlc/current-ticket.json", ".adlc/manifest.jsonl", ".adlc/manifest.d/**", ".adlc/admin.pub", ".adlc/config.json", ".gitattributes", ".adlc/sessions.json", ".adlc/sessions.lock/**", ".adlc/session-ledger.jsonl", ".adlc/.session-secret", ".booster/**"];
var MANIFEST_PATH2 = ".adlc/manifest.jsonl";
var HIGH_RISK_CATEGORIES2 = /* @__PURE__ */ new Set(["contract", "architecture"]);
var MAX_TRANSCRIPT_HASH_BYTES = 16 * 1024 * 1024;
var HARD_MAX_LEDGER_BYTES = 2 * 1024 * 1024;
var MAX_LEDGER_RECORD_BYTES = 16 * 1024;
var ZERO_MAC = "0".repeat(64);
var loadedSecretCache = /* @__PURE__ */ new Map();
var inMemorySessionSnapshots = /* @__PURE__ */ new Map();
function ticketStoreExists2(root, env = process.env) {
  if (!root || typeof root !== "string") return false;
  const ov = env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || null;
  if (ov && typeof ov === "string" && ov.trim() && existsSync18(isAbsolute10(ov.trim()) ? ov.trim() : join23(root, ov.trim()))) return true;
  return existsSync18(join23(root, ".adlc", "tickets.json")) || existsSync18(join23(root, ".adlc", "tickets", ".store.json"));
}
var loadStoreSnapshot = (root, env = process.env) => detectTicketStore({ root, ticketStore: env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || void 0, allowRecovery: true, env }).load();
function sleepSyncWithJitter(baseMs = 5) {
  const ms = baseMs + Math.floor(Math.random() * 5);
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
    }
  }
}
var isPidAlive = (pid) => {
  if (!pid || typeof pid !== "number") return false;
  try {
    return process.kill(pid, 0);
  } catch (err) {
    return err.code !== "ESRCH";
  }
};
function computePrefixHash(filePath, targetBytes, maxBytes = MAX_TRANSCRIPT_HASH_BYTES) {
  if (typeof targetBytes !== "number" || targetBytes <= 0) return null;
  let rem = Math.min(targetBytes, maxBytes);
  let fd;
  try {
    fd = openSync15(filePath, fsConstants9.O_RDONLY | fsConstants9.O_NONBLOCK);
    const hash = createHash3("sha256");
    const buf = Buffer.allocUnsafe(Math.min(64 * 1024, rem));
    while (rem > 0) {
      const n = readSync9(fd, buf, 0, Math.min(buf.length, rem), null);
      if (n <= 0) break;
      hash.update(buf.subarray(0, n));
      rem -= n;
    }
    return rem === 0 ? hash.digest("hex") : null;
  } catch {
    return null;
  } finally {
    if (fd !== void 0) try {
      closeSync15(fd);
    } catch {
    }
  }
}
var touchesAny2 = (globs, paths) => (globs ?? []).some((g) => paths.some((p) => g === p || globMatch2(g, p)));
function deriveRiskSignals2(ticket) {
  const t = ticket ?? {};
  const s = [];
  if (t.risk === "high") s.push("declared-risk-high");
  if (t.external === true) s.push("external-system-effect");
  if (t.mutatesIdentity === true) s.push("mutates-identity");
  if (t.scope !== void 0 && !Array.isArray(t.scope)) s.push("malformed-scope");
  if (t.rails !== void 0 && !Array.isArray(t.rails)) s.push("malformed-rails");
  const all = [...Array.isArray(t.scope) ? t.scope : [], ...Array.isArray(t.rails) ? t.rails : []];
  if (touchesAny2(all, [MANIFEST_PATH2])) s.push("mutates-manifest");
  if (touchesAny2(all, TRUST_ROOT_PATHS2)) s.push("touches-trust-root", "touches-trust-roots");
  if (t.category && HIGH_RISK_CATEGORIES2.has(t.category)) s.push(`high-risk-category:${t.category}`);
  return s;
}
function computeRiskTier2(ticket) {
  if (!ticket || typeof ticket !== "object") return { tier: "normal", signals: [] };
  const signals = deriveRiskSignals2(ticket);
  return { tier: signals.length > 0 ? "high" : "normal", signals };
}
function sanitizeSessionId(id) {
  if (typeof id !== "string") return "default_session";
  const t = id.trim();
  return !t || t.length > 120 || !/^[a-zA-Z0-9_\-.]+$/.test(t) || ["__proto__", "constructor", "prototype", "toString", "valueOf"].includes(t) ? "default_session" : t;
}
function resolveSessionId({ payload, env = process.env } = {}) {
  const c = payload?.conversationId ?? payload?.conversation_id ?? payload?.conversationID ?? payload?.sessionID ?? payload?.sessionId ?? payload?.params?.conversationId ?? payload?.params?.conversation_id ?? env?.GEMINI_CONVERSATION_ID ?? env?.JETSKI_CONVERSATION_ID ?? env?.ANTIGRAVITY_CONVERSATION_ID ?? env?.CONVERSATION_ID ?? env?.ADLC_SESSION_ID;
  return typeof c === "string" && c.trim() ? sanitizeSessionId(c) : "default_session";
}
function readValidKeyFile(p, uid) {
  if (!existsSync18(p)) return null;
  const st = lstatSync16(p);
  if (!st.isFile() || st.isSymbolicLink() || st.size > 1024 || uid !== null && st.uid !== uid || (st.mode & 63) !== 0) return null;
  const raw = readFileSync17(p, "utf8").trim();
  return raw.length >= 32 ? raw : null;
}
function getMasterKeyRaw(env = process.env) {
  const h = resolveUserHome(env);
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  try {
    return readValidKeyFile(join23(h, ".config", "adlc", "secrets", ".auth-key"), uid) ?? readValidKeyFile(join23(h, ".adlc", ".master-key"), uid);
  } catch {
    return null;
  }
}
function rotateMasterKey(env = process.env) {
  const h = resolveUserHome(env);
  const dir = join23(h, ".config", "adlc", "secrets");
  const file = join23(dir, ".auth-key");
  try {
    const l = join23(h, ".adlc", ".master-key");
    if (existsSync18(l)) unlinkSync5(l);
  } catch {
  }
  loadedSecretCache.clear();
  try {
    if (!existsSync18(dir)) mkdirSync8(dir, { recursive: true, mode: 448 });
    const nk = randomBytes2(32).toString("hex");
    const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync8(tmp, nk, { mode: 384 });
    renameSync3(tmp, file);
    return nk;
  } catch {
    return null;
  }
}
function getOrCreateSessionSecret(root, env = process.env) {
  const h = resolveUserHome(env);
  const key = `${h}:${root}`;
  if (loadedSecretCache.has(key)) return loadedSecretCache.get(key);
  let mk = getMasterKeyRaw(env);
  if (!mk) {
    const dir = join23(h, ".config", "adlc", "secrets");
    const file = join23(dir, ".auth-key");
    try {
      if (!existsSync18(dir)) mkdirSync8(dir, { recursive: true, mode: 448 });
      const nk = randomBytes2(32).toString("hex");
      writeFileSync8(file, nk, { mode: 384, flag: "wx" });
      mk = nk;
    } catch (err) {
      if (err.code === "EEXIST") mk = getMasterKeyRaw(env);
    }
  }
  if (!mk) return null;
  const derived = createHmac4("sha256", mk).update(`adlc-session-secret:${root}`).digest("hex");
  loadedSecretCache.set(key, derived);
  return derived;
}
function isNodeTestFile(fileName, relPath) {
  if (!fileName || typeof fileName !== "string" || !/\.(m?js|cjs|ts|tsx|jsx|mts|cts)$/i.test(fileName)) return false;
  if (relPath.replace(/\\/g, "/").split("/").some((p) => /^(tests?|specs?|__tests?__|__specs?__)$/i.test(p))) return true;
  return /\.(test|spec)\.(m?js|cjs|ts|tsx|jsx|mts|cts)$/i.test(fileName) || /^test-.*|.*[-_]test\.(m?js|cjs|ts|tsx|jsx|mts|cts)$/i.test(fileName) || /^test\.(m?js|cjs|ts|tsx|jsx|mts|cts)$/i.test(fileName);
}
function getTestFilesMap(root) {
  const map = {};
  if (!root || typeof root !== "string") return map;
  let realRoot = root;
  try {
    realRoot = realpathSync6(root);
  } catch {
  }
  const IGNORED = /* @__PURE__ */ new Set(["node_modules", ".git", ".worktrees", "dist", "build", ".adlc", "coverage", ".cache"]);
  function scan(dir, depth = 0, anc = /* @__PURE__ */ new Set()) {
    if (depth > 32) return;
    let real;
    try {
      real = realpathSync6(dir);
      const r = relative7(realRoot, real);
      if (r.startsWith("..") || isAbsolute10(r) || anc.has(real)) return;
    } catch {
      return;
    }
    const next = new Set(anc);
    next.add(real);
    let entries;
    try {
      entries = readdirSync7(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const fp = join23(dir, e.name);
      try {
        if (lstatSync16(fp).isSymbolicLink()) {
          const r = relative7(realRoot, realpathSync6(fp));
          if (r.startsWith("..") || isAbsolute10(r)) continue;
        }
        const st = statSync2(fp);
        if (st.isDirectory()) {
          if (!IGNORED.has(e.name)) scan(fp, depth + 1, next);
        } else if (st.isFile()) {
          const rp = relative7(root, fp).replace(/\\/g, "/");
          if (isNodeTestFile(e.name, rp)) map[rp] = createHash3("sha256").update(readFileSync17(fp)).digest("hex");
        }
      } catch {
      }
    }
  }
  scan(root);
  return map;
}
function hasDiscoverableTests(root, filterDir = null) {
  const keys = Object.keys(getTestFilesMap(root));
  if (!filterDir) return keys.length > 0;
  const rel = relative7(root, filterDir).replace(/\\/g, "/");
  return keys.some((k) => k === rel || k.startsWith(rel + "/"));
}
function verifyPreExistingTestFiles(root, initialTestFiles, ticket = null) {
  if (!initialTestFiles || typeof initialTestFiles !== "object" || !Object.keys(initialTestFiles).length) return { ok: true, reason: null, file: null };
  const current = getTestFilesMap(root);
  const scope = Array.isArray(ticket?.scope) ? ticket.scope.filter((s) => typeof s === "string" && s.trim()) : [];
  const rails = [...Array.isArray(ticket?.rails) ? ticket.rails.filter((r) => typeof r === "string" && r.trim()) : [], ...TRUST_ROOT_RAILS];
  const matches = (list, p) => list.some((g) => g === p || globMatch2(g, p));
  for (const [relPath, origHash] of Object.entries(initialTestFiles)) {
    const inRail = matches(rails, relPath);
    const inScope = scope.length > 0 && matches(scope, relPath);
    if (!current[relPath]) return { ok: false, file: relPath, reason: `ADLC Rails-Guard: Pre-existing test file "${relPath}" was deleted or renamed.` };
    if (current[relPath] !== origHash && !(inScope && !inRail)) {
      return { ok: false, file: relPath, reason: `ADLC Rails-Guard: Pre-existing test file "${relPath}" was modified during session${inRail ? " (protected by frozen rails)" : " (outside active ticket scope)"}, weakening the verification suite.` };
    }
  }
  return { ok: true, reason: null, file: null };
}
var lockStat = (d) => {
  try {
    const st = lstatSync16(d);
    return { ino: st.ino, mtimeMs: st.mtimeMs };
  } catch {
    return null;
  }
};
var readOwnerRaw = (d) => {
  try {
    return readFileSync17(join23(d, "owner.json"), "utf8");
  } catch {
    return null;
  }
};
function judgeStaleLock(lockDir, now = Date.now()) {
  const stat = lockStat(lockDir);
  if (stat === null) return null;
  const ownerRaw = readOwnerRaw(lockDir);
  let owner = null;
  try {
    owner = ownerRaw === null ? null : JSON.parse(ownerRaw);
  } catch {
    owner = null;
  }
  return (owner && typeof owner === "object" ? now - (owner.time ?? 0) > LOCK_TTL_MS && !isPidAlive(owner.pid) : now - stat.mtimeMs > LOCK_TTL_MS) ? { ownerRaw, stat } : null;
}
function reclaimJudgedLock(lockDir, judged) {
  const claimed = `${lockDir}.stale-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    renameSync3(lockDir, claimed);
  } catch {
    return false;
  }
  const ownerRaw = readOwnerRaw(claimed);
  const now = ownerRaw === null ? lockStat(claimed) : null;
  if (!(ownerRaw === judged.ownerRaw && (ownerRaw !== null || Boolean(now && judged.stat && now.ino === judged.stat.ino && now.mtimeMs === judged.stat.mtimeMs)))) {
    try {
      renameSync3(claimed, lockDir);
    } catch {
    }
    return false;
  }
  try {
    rmSync4(claimed, { recursive: true, force: true });
  } catch {
  }
  return true;
}
function computeBaselineSig(sessionID, s, root, env) {
  const k = getOrCreateSessionSecret(root, env);
  if (!k) return null;
  return createHmac4("sha256", k).update(JSON.stringify({ sessionID, t: s?.initialActiveTicket ?? null, h: s?.initialStoreHash ?? null, p: s?.initialPointer ?? null, tr: s?.initialTranscript ?? null, tf: s?.initialTestFiles ?? null, depth: s?.depth ?? 0, totalCalls: s?.totalCalls ?? 0, mutatingCalls: s?.mutatingCalls ?? 0, compacted: Boolean(s?.compacted), ended: Boolean(s?.ended), inv: Boolean(s?.invalidated), edits: Array.isArray(s?.edits) ? s.edits : [], warned: Array.isArray(s?.warned) ? s.warned : [], flailStatus: s?.flailStatus ? { verdict: s.flailStatus.verdict ?? "", summary: s.flailStatus.summary ?? "" } : null, lastTranscriptSize: s?.lastTranscriptSize ?? null, lastTranscriptHash: s?.lastTranscriptHash ?? null, lastExitCode: typeof s?.lastExitCode === "number" ? s.lastExitCode : null, ledgerSeq: s?.ledgerSeq ?? 0, ledgerMac: s?.ledgerMac ?? null })).digest("hex");
}
function openVerifiedRegular(filePath, maxBytes) {
  const ls = lstatSync16(filePath);
  if (ls.isSymbolicLink() || !ls.isFile() || ls.size > maxBytes) return null;
  const fd = openSync15(filePath, fsConstants9.O_RDONLY | fsConstants9.O_NONBLOCK | (fsConstants9.O_NOFOLLOW ?? 0));
  try {
    const st = fstatSync7(fd);
    if (!st.isFile() || st.ino !== ls.ino || st.dev !== ls.dev || st.size > maxBytes) {
      closeSync15(fd);
      return null;
    }
    return { fd, size: st.size };
  } catch {
    try {
      closeSync15(fd);
    } catch {
    }
    return null;
  }
}
function createPersistentTracker(root = process.cwd(), env = process.env) {
  const adlcDir = join23(root, ".adlc");
  const storePath = join23(adlcDir, "sessions.json");
  const ledgerPath2 = join23(adlcDir, "session-ledger.jsonl");
  const lockDir = join23(adlcDir, "sessions.lock");
  const ownerFile = join23(lockDir, "owner.json");
  const lockFailures = /* @__PURE__ */ new Set();
  const snapKey = (sid) => `${root}:${sid}`;
  const corruptStore = () => Object.assign(/* @__PURE__ */ Object.create(null), { _corrupted: true });
  const macOf = (prev, seq, data) => createHmac4("sha256", getOrCreateSessionSecret(root, env)).update(`${prev}:${seq}:${JSON.stringify(data)}`).digest("hex");
  function withLock(sid, fn, fallback) {
    if (!ticketStoreExists2(root, env)) return fn();
    try {
      mkdirSync8(adlcDir, { recursive: true });
    } catch {
    }
    const nonce = `${process.pid}-${Date.now()}-${Math.random()}`;
    let acq = false;
    for (let i = 0; i < 250; i++) {
      try {
        mkdirSync8(lockDir);
        const tmp = `${lockDir}/owner.json.tmp.${process.pid}.${Date.now()}`;
        writeFileSync8(tmp, JSON.stringify({ pid: process.pid, nonce, time: Date.now() }));
        renameSync3(tmp, ownerFile);
        acq = true;
        break;
      } catch (err) {
        if (err.code === "EEXIST") {
          const j = judgeStaleLock(lockDir);
          if (j) reclaimJudgedLock(lockDir, j);
        }
      }
      sleepSyncWithJitter(25);
    }
    if (!acq) {
      if (sid) lockFailures.add(sid);
      return fallback;
    }
    try {
      return fn();
    } finally {
      try {
        if (existsSync18(ownerFile) && JSON.parse(readFileSync17(ownerFile, "utf8")).nonce === nonce) {
          const t = `${lockDir}.rel-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
          renameSync3(lockDir, t);
          rmSync4(t, { recursive: true, force: true });
        }
      } catch {
      }
    }
  }
  function replayLedger() {
    if (!existsSync18(ledgerPath2)) return null;
    let op;
    try {
      op = openVerifiedRegular(ledgerPath2, HARD_MAX_LEDGER_BYTES);
      if (!op) return corruptStore();
      if (!op.size) return null;
      const buf = Buffer.alloc(op.size);
      readSync9(op.fd, buf, 0, op.size, 0);
      const store = /* @__PURE__ */ Object.create(null);
      let seq = 1;
      let prev = ZERO_MAC;
      for (const line of buf.toString("utf8").split("\n").filter(Boolean)) {
        const p = JSON.parse(line);
        if (!p || typeof p !== "object" || Array.isArray(p) || p.seq !== seq || p.prevMac !== prev || p.mac !== macOf(p.prevMac, p.seq, p.payload) || !p.payload || typeof p.payload !== "object") return corruptStore();
        prev = p.mac;
        seq = p.seq + 1;
        const ev = p.payload;
        const sk = sanitizeSessionId(ev.sessionID);
        const s = store[sk] ?? { depth: 0, totalCalls: 0, mutatingCalls: 0, compacted: false, edits: [], warned: [] };
        if (ev.type === "snapshot") Object.assign(s, ev);
        else if (ev.type === "recordActiveTicket" || ev.type === "activeTicket") {
          if (!s.initialActiveTicket && (ev.activeTicketId || ev.ticketId)) {
            s.initialActiveTicket = ev.activeTicketId || ev.ticketId;
            s.initialStoreHash = ev.storeHash ?? null;
            if (ev.initialPointer) s.initialPointer = ev.initialPointer;
            if (ev.initialTestFiles) s.initialTestFiles = ev.initialTestFiles;
          }
        } else if (ev.type === "recordToolCall" || ev.type === "toolCall") {
          s.depth++;
          s.totalCalls++;
          if (ev.isMutating) s.mutatingCalls++;
        } else if (ev.type === "revertToolCall") {
          if (s.depth > 0) s.depth--;
          if (s.totalCalls > 0) s.totalCalls--;
          if (ev.isMutating && s.mutatingCalls > 0) s.mutatingCalls--;
        } else if (ev.type === "recordEdit" || ev.type === "edit") {
          if (ev.filePath) s.edits = [...s.edits, `Editing ${String(ev.filePath).slice(0, 512)}`].slice(-200);
        } else if (ev.type === "compact") s.compacted = true;
        else if (ev.type === "ended") s.ended = true;
        else if (ev.type === "invalidated") s.invalidated = true;
        else if (ev.type === "recordTranscript" || ev.type === "recordToolResult" || ev.type === "toolResult") {
          if (!s.initialTranscript && ev.initialTranscript) s.initialTranscript = ev.initialTranscript;
          if (ev.lastTranscriptHash) s.lastTranscriptHash = ev.lastTranscriptHash;
          if (ev.lastTranscriptSize) s.lastTranscriptSize = ev.lastTranscriptSize;
          if (typeof ev.exitCode === "number") s.lastExitCode = ev.exitCode;
        }
        s.updatedAt = ev.t ?? Date.now();
        s.ledgerSeq = p.seq;
        s.ledgerMac = p.mac;
        s.baselineSig = computeBaselineSig(sk, s, root, env);
        store[sk] = s;
      }
      return store;
    } catch {
      return corruptStore();
    } finally {
      if (op) try {
        closeSync15(op.fd);
      } catch {
      }
    }
  }
  function appendLedger(entry) {
    if (!ticketStoreExists2(root, env)) return null;
    try {
      if (!existsSync18(adlcDir)) mkdirSync8(adlcDir, { recursive: true });
      let lastSeq = 0;
      let lastMac = ZERO_MAC;
      if (existsSync18(ledgerPath2)) {
        const op = openVerifiedRegular(ledgerPath2, HARD_MAX_LEDGER_BYTES);
        if (!op) {
          try {
            const ls = lstatSync16(ledgerPath2);
            if (!ls.isSymbolicLink() && ls.isFile() && ls.size > HARD_MAX_LEDGER_BYTES) writeFileSync8(join23(adlcDir, ".ledger-quarantine"), JSON.stringify({ quarantinedAt: Date.now(), reason: "oversized_corrupt_ledger" }), { mode: 384 });
          } catch {
          }
          return null;
        }
        try {
          if (op.size > 0) {
            const rs = Math.min(op.size, 64 * 1024);
            const buf = Buffer.alloc(rs);
            readSync9(op.fd, buf, 0, rs, op.size - rs);
            const lines = buf.toString("utf8").split("\n").filter(Boolean);
            const last = lines.length ? JSON.parse(lines[lines.length - 1]) : null;
            if (last && typeof last.seq === "number" && typeof last.mac === "string") {
              lastSeq = last.seq;
              lastMac = last.mac;
            }
          }
        } finally {
          try {
            closeSync15(op.fd);
          } catch {
          }
        }
      }
      const seq = lastSeq + 1;
      const payload = { t: Date.now(), ...entry };
      const mac = macOf(lastMac, seq, payload);
      const record2 = JSON.stringify({ seq, prevMac: lastMac, mac, payload }) + "\n";
      if (Buffer.byteLength(record2, "utf8") > MAX_LEDGER_RECORD_BYTES) return null;
      const fd = openSync15(ledgerPath2, fsConstants9.O_WRONLY | fsConstants9.O_APPEND | fsConstants9.O_CREAT | (fsConstants9.O_NOFOLLOW ?? 0), 384);
      try {
        writeSync(fd, record2);
      } finally {
        try {
          closeSync15(fd);
        } catch {
        }
      }
      return { seq, mac };
    } catch {
      return null;
    }
  }
  function readStore() {
    if (!existsSync18(storePath)) {
      const f = replayLedger();
      return f && Object.keys(f).length ? f : /* @__PURE__ */ Object.create(null);
    }
    let op;
    try {
      op = openVerifiedRegular(storePath, 1024 * 1024);
      if (!op) return corruptStore();
      const buf = Buffer.alloc(op.size);
      readSync9(op.fd, buf, 0, op.size, 0);
      const parsed = JSON.parse(buf.toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed._corrupted) return corruptStore();
      const store = /* @__PURE__ */ Object.create(null);
      for (const [k, v] of Object.entries(parsed)) {
        const sk = sanitizeSessionId(k);
        if (k === "default_session" || sk && sk !== "default_session") store[k === "default_session" ? "default_session" : sk] = v;
      }
      if (store.default_session?.updatedAt && Date.now() - store.default_session.updatedAt > 36e5) delete store.default_session;
      return store;
    } catch {
      return corruptStore();
    } finally {
      if (op) try {
        closeSync15(op.fd);
      } catch {
      }
    }
  }
  function writeStore(data, curSid) {
    if (!ticketStoreExists2(root, env)) return;
    try {
      if (!existsSync18(adlcDir)) mkdirSync8(adlcDir, { recursive: true });
      const keys = Object.keys(data).filter((k) => k !== "_corrupted");
      for (const k of keys) if (data[k] && typeof data[k] === "object") data[k].baselineSig = computeBaselineSig(k, data[k], root, env);
      if (keys.length > MAX_TRACKED_SESSIONS) {
        const sorted = keys.filter((k) => k !== curSid).sort((a, b) => Boolean(data[a]?.ended) === Boolean(data[b]?.ended) ? (data[a]?.updatedAt ?? 0) - (data[b]?.updatedAt ?? 0) : data[a]?.ended ? -1 : 1);
        for (const k of sorted.slice(0, keys.length - MAX_TRACKED_SESSIONS)) delete data[k];
      }
      if (existsSync18(storePath) && lstatSync16(storePath).isSymbolicLink()) return;
      const tmp = `${storePath}.tmp.${process.pid}.${Date.now()}`;
      writeFileSync8(tmp, JSON.stringify(data, null, 2));
      renameSync3(tmp, storePath);
    } catch {
    }
  }
  function mutate(sid, fn, fallback) {
    if (!sid || !ticketStoreExists2(root, env)) return fallback;
    return withLock(sid, () => {
      const store = readStore();
      if (store._corrupted && env?.ADLC_P4_ENFORCEMENT === "1") return fallback;
      const s = store[sid] ?? { depth: 0, totalCalls: 0, mutatingCalls: 0, compacted: false, edits: [], warned: [] };
      const res = fn(s, store);
      if (res?.skip) return res.value;
      const lH = res?.ledger ? appendLedger({ sessionID: sid, ...res.ledger }) : null;
      if (lH) {
        s.ledgerSeq = lH.seq;
        s.ledgerMac = lH.mac;
      }
      s.updatedAt = Date.now();
      s.baselineSig = computeBaselineSig(sid, s, root, env);
      store[sid] = s;
      inMemorySessionSnapshots.set(snapKey(sid), { ...s });
      writeStore(store, sid);
      return res?.value;
    }, fallback);
  }
  const get = (sid, field, def = null) => sid ? readStore()[sid]?.[field] ?? inMemorySessionSnapshots.get(snapKey(sid))?.[field] ?? def : def;
  return {
    rawStore: readStore,
    recordToolCall: (sid, { isMutating = true } = {}) => mutate(sid, (s) => {
      const sn = inMemorySessionSnapshots.get(snapKey(sid));
      if (sn) {
        s.depth = Math.max(s.depth ?? 0, sn.depth ?? 0);
        s.totalCalls = Math.max(s.totalCalls ?? 0, sn.totalCalls ?? 0);
        s.mutatingCalls = Math.max(s.mutatingCalls ?? 0, sn.mutatingCalls ?? 0);
      }
      s.depth++;
      s.totalCalls++;
      if (isMutating) s.mutatingCalls++;
      return { ledger: { type: "recordToolCall", isMutating, depth: s.depth, totalCalls: s.totalCalls, mutatingCalls: s.mutatingCalls } };
    }),
    revertToolCall: (sid, { isMutating = true } = {}) => mutate(sid, (s, st) => !st[sid] ? { skip: true } : (s.depth > 0 && s.depth--, s.totalCalls > 0 && s.totalCalls--, isMutating && s.mutatingCalls > 0 && s.mutatingCalls--, { ledger: { type: "revertToolCall", isMutating, depth: s.depth, totalCalls: s.totalCalls, mutatingCalls: s.mutatingCalls } })),
    recordActiveTicket: (sid, activeTicketId, storeHash2) => mutate(sid, (s) => {
      let ptr = null;
      if (!s.initialActiveTicket && activeTicketId) {
        s.initialActiveTicket = activeTicketId;
        s.initialStoreHash = storeHash2 ?? null;
        s.initialTestFiles = getTestFilesMap(root);
        const cf = join23(root, ".adlc", "current-ticket.json");
        if (existsSync18(cf)) try {
          const st = lstatSync16(cf);
          ptr = { exists: true, ino: st.ino, dev: st.dev, size: st.size };
          s.initialPointer = ptr;
        } catch {
        }
      }
      return { ledger: { type: "recordActiveTicket", activeTicketId, storeHash: storeHash2, initialPointer: ptr, initialTestFiles: s.initialTestFiles } };
    }),
    recordTranscript(sid, tp) {
      if (!tp) return;
      try {
        const st = lstatSync16(tp);
        mutate(sid, (s) => {
          const h = computePrefixHash(tp, st.size);
          if (!s.initialTranscript) s.initialTranscript = { path: tp.slice(0, 512), ino: st.ino, dev: st.dev, hash: h, size: st.size };
          if (h) s.lastTranscriptHash = h;
          s.lastTranscriptSize = st.size;
          return { ledger: { type: "recordTranscript", initialTranscript: s.initialTranscript, lastTranscriptHash: s.lastTranscriptHash, lastTranscriptSize: s.lastTranscriptSize } };
        });
      } catch {
      }
    },
    recordToolResult(sid, { exitCode, transcriptPath } = {}) {
      let st = null;
      if (transcriptPath) try {
        st = lstatSync16(transcriptPath);
      } catch {
      }
      mutate(sid, (s) => {
        if (st && st.size > 0) {
          const h = computePrefixHash(transcriptPath, st.size);
          if (h) s.lastTranscriptHash = h;
          s.lastTranscriptSize = st.size;
        }
        if (typeof exitCode === "number") s.lastExitCode = exitCode;
        return { ledger: { type: "recordToolResult", exitCode: typeof exitCode === "number" ? exitCode : null, lastTranscriptHash: s.lastTranscriptHash ?? null, lastTranscriptSize: s.lastTranscriptSize ?? null } };
      });
    },
    markCompacted: (sid) => mutate(sid, (s) => {
      s.compacted = true;
      return { ledger: { type: "compact" } };
    }),
    markSessionEnded: (sid) => mutate(sid, (s, st) => !st[sid] ? { skip: true } : (s.ended = true, { ledger: { type: "ended" } })),
    invalidateSession: (sid) => mutate(sid, (s) => {
      s.invalidated = true;
      return { ledger: { type: "invalidated", reason: "secret_disclosure" } };
    }),
    recordEdit: (sid, fp, { transcriptSteps = [], transcriptLines = [] } = {}) => mutate(sid, (s) => {
      s.edits = s.edits ?? [];
      s.warned = s.warned ?? [];
      const bp = typeof fp === "string" ? fp.slice(0, 512) : null;
      if (bp) s.edits = [...s.edits, `Editing ${bp}`].slice(-200);
      const a = analyzeFlail({ edits: s.edits, transcriptSteps, transcriptLines });
      const hk = `${a.verdict}:${a.summary}`;
      const isNew = a.verdict === "flail" && !s.warned.includes(hk);
      if (isNew) s.warned.push(hk);
      s.flailStatus = { verdict: a.verdict, summary: a.summary, updatedAt: Date.now() };
      const ch = detectEditChurn2(s.edits, 3).filter((c) => !s.warned.includes(c.path));
      for (const c of ch) s.warned.push(c.path);
      return { ledger: { type: "recordEdit", filePath: bp }, value: { churning: ch, verdict: a.verdict, signals: a.signals, summary: a.summary, recommendation: a.recommendation, isNewSignal: isNew } };
    }, { churning: [], repeatedErrors: [], verdict: "clean", summary: "" }),
    totalCalls: (sid) => get(sid, "totalCalls", 0),
    mutatingCalls: (sid) => sid ? readStore()[sid]?.mutatingCalls ?? readStore()[sid]?.depth ?? inMemorySessionSnapshots.get(snapKey(sid))?.mutatingCalls ?? 0 : 0,
    depth: (sid) => sid ? readStore()[sid]?.depth ?? 0 : 0,
    edits: (sid) => sid ? readStore()[sid]?.edits ?? [] : [],
    isCompacted: (sid) => Boolean(sid && readStore()[sid]?.compacted),
    isLockFailed: (sid) => Boolean(sid && lockFailures.has(sid)),
    initialTicket: (sid) => get(sid, "initialActiveTicket", null),
    initialStoreHash: (sid) => get(sid, "initialStoreHash", null),
    initialPointer: (sid) => sid ? readStore()[sid]?.initialPointer ?? null : null,
    initialTestFiles: (sid) => get(sid, "initialTestFiles", null),
    initialTranscript: (sid) => sid ? readStore()[sid]?.initialTranscript ?? null : null,
    lastTranscript: (sid) => {
      const s = sid ? readStore()[sid] : null;
      return s ? { initial: s.initialTranscript ?? null, lastHash: s.lastTranscriptHash ?? null, lastSize: s.lastTranscriptSize ?? null } : null;
    },
    hasSnapshot: (sid) => Boolean(sid && inMemorySessionSnapshots.has(snapKey(sid))),
    isCorrupted: () => existsSync18(join23(adlcDir, ".ledger-quarantine")) || Boolean(readStore()._corrupted),
    isInvalidated: (sid) => Boolean(sid && (existsSync18(join23(adlcDir, ".ledger-quarantine")) || readStore()[sid]?.invalidated || inMemorySessionSnapshots.get(snapKey(sid))?.invalidated || replayLedger()?.[sid]?.invalidated)),
    validateBaseline(sid) {
      if (!sid) return true;
      const store = readStore();
      if (store._corrupted && env?.ADLC_P4_ENFORCEMENT === "1") return false;
      const sn = inMemorySessionSnapshots.get(snapKey(sid));
      const s = store[sid];
      if (sn && (!s || !existsSync18(storePath) || s.invalidated || sn.invalidated || (s.depth ?? 0) < (sn.depth ?? 0) || (s.mutatingCalls ?? 0) < (sn.mutatingCalls ?? 0) || (s.totalCalls ?? 0) < (sn.totalCalls ?? 0) || sn.compacted && !s.compacted)) return false;
      if (!s) {
        const l = replayLedger()?.[sid];
        return !(l && ((l.mutatingCalls ?? 0) > 0 || (l.totalCalls ?? 0) > 0));
      }
      if (s.invalidated) return false;
      if (!s.baselineSig) return !((s.totalCalls ?? 0) > 0 || (s.depth ?? 0) > 0 || s.initialActiveTicket) && env?.ADLC_P4_ENFORCEMENT !== "1";
      return s.baselineSig === computeBaselineSig(sid, s, root, env);
    },
    validateLedger(sid) {
      if (!ticketStoreExists2(root, env)) return true;
      if (!existsSync18(ledgerPath2)) {
        if (!existsSync18(storePath)) return true;
        const st = readStore();
        const e = sid ? st[sid] : null;
        return !st._corrupted && !(e && (e.ledgerSeq > 0 || e.depth > 0 || e.totalCalls > 0));
      }
      const rep = replayLedger();
      if (!rep || rep._corrupted) return false;
      if (sid) {
        const st = readStore();
        if (st._corrupted) return false;
        const e = st[sid];
        const r = rep[sid];
        if (e && r && ((r.ledgerSeq ?? 0) !== (e.ledgerSeq ?? 0) || (r.depth ?? 0) !== (e.depth ?? 0) || (r.totalCalls ?? 0) !== (e.totalCalls ?? 0) || (r.mutatingCalls ?? 0) !== (e.mutatingCalls ?? 0) || (r.initialActiveTicket ?? null) !== (e.initialActiveTicket ?? null) || (r.initialStoreHash ?? null) !== (e.initialStoreHash ?? null) || r.invalidated || e.invalidated)) return false;
      }
      return true;
    }
  };
}
function checkFlail({ sessionID, tracker, env = process.env }) {
  if (!sessionID || sessionID === "default_session") return { verdict: "clean", signals: [], summary: "", recommendation: "Session clean" };
  const tp = resolveTranscriptPath({ conversationId: sessionID, env });
  return analyzeFlail({ edits: tracker?.edits?.(sessionID) ?? [], transcriptSteps: tp ? parseTranscriptSteps(tp) : [] });
}
function decideBuildGate({ riskTier, degraded, bypass, sessionID } = {}) {
  if (riskTier !== "high") return { decision: "allow", reason: `ticket risk tier is '${riskTier ?? "normal"}' \u2014 gate only guards high-risk tickets` };
  if (!degraded) return { decision: "allow", reason: "high-risk ticket, but context-fitness is not degraded" };
  if (bypass) return { decision: "allow", reason: "high-risk build in a degraded session, but ADLC_BUILD_GATE_BYPASS=1 was set", overridden: true };
  return { decision: "deny", reason: sessionID === "default_session" ? "high-risk ticket build denied: context depth threshold exceeded (default_session)." : "high-risk ticket build denied: context depth threshold exceeded in this session. Resume in a fresh session." };
}
function checkBuildGate({ sessionID, tracker, root = process.cwd(), env = process.env }) {
  if (env.ADLC_P4_ENFORCEMENT !== "1") return { decision: "allow", reason: "enforcement inactive" };
  if (tracker?.isCorrupted?.()) return { decision: "deny", reason: "Session tracking store is corrupted or unreadable under enforcement (fail closed)." };
  if (!ticketStoreExists2(root, env)) return { decision: "allow", reason: "repo not ADLC-initialized" };
  const active = resolveActiveTicketId2(root, env);
  if (active.conflict) return { decision: "deny", reason: active.message ?? "ticket pointer conflict between ADLC_TICKET env and .adlc/current-ticket.json" };
  if (!active.id) return { decision: "allow", reason: "no unambiguous active ticket" };
  let ticket = null;
  try {
    ticket = loadStoreSnapshot(root, env).get(active.id);
  } catch (err) {
    return { decision: "deny", reason: `corrupt or unparseable ticket store: ${err?.message ?? err}` };
  }
  if (!ticket) return { decision: "deny", reason: `active ticket ${active.id} not found in tickets.json` };
  if (tracker?.validateBaseline && !tracker.validateBaseline(sessionID)) return { decision: "deny", reason: "Session baseline signature mismatch (tampering detected)." };
  if (tracker?.validateLedger && !tracker.validateLedger(sessionID)) return { decision: "deny", reason: "Session ledger integrity verification failed (tampering or truncation detected)." };
  const { tier } = computeRiskTier2(ticket);
  const depth = tracker?.depth?.(sessionID) ?? 0;
  if (sessionID && sessionID !== "default_session" && depth === 0) {
    const tp = resolveTranscriptPath({ conversationId: sessionID, env }) || (existsSync18(join23(root, "transcript.jsonl")) ? join23(root, "transcript.jsonl") : null);
    if (tp && parseTranscriptRecords(tp).some((r) => (r?.tool_calls ?? (r?.toolCall ? [r.toolCall] : [])).some((c) => {
      const n = c?.name ?? "";
      const a = c?.args ?? {};
      return isShellTool(n, a) ? Boolean(extractCommandString(a) && !/^(node\s+--test|npm\s+test|npm\s+t\b|pnpm\s+test|yarn\s+test|echo|printf|pwd|ls|dir)\b/i.test(extractCommandString(a))) : classifyTool(n, a) !== "readonly";
    }))) return { decision: "deny", reason: "ticket build denied: session tracking store was removed mid-session while transcript contains prior mutations" };
  }
  const parsedT = Number.parseInt(env.ADLC_BUILD_GATE_DEPTH_THRESHOLD ?? "", 10);
  const thresh = Number.isNaN(parsedT) ? DEFAULT_DEPTH_THRESHOLD : parsedT;
  const degraded = depth >= thresh || Boolean(tracker?.isCompacted?.(sessionID)) || Boolean(tracker?.isLockFailed?.(sessionID));
  const v = decideBuildGate({ riskTier: tier, degraded, bypass: env.ADLC_BUILD_GATE_BYPASS === "1", sessionID });
  if (v.decision === "deny") return { ...v, reason: `${v.reason} [signal: ${tracker?.isLockFailed?.(sessionID) ? "session lock timed out" : tracker?.isCompacted?.(sessionID) ? "session was compacted" : `tool-call depth ${depth} >= ${thresh}`}]` };
  return v;
}

// packages/hook-engine/lib/gemini-guard.mjs
init_define_ADLC_MCP_BUILD_METADATA();
init_core();
init_tickets();
import { fileURLToPath as fileURLToPath4 } from "node:url";
import { existsSync as existsSync20, realpathSync as realpathSync7, lstatSync as lstatSync18 } from "node:fs";
import { dirname as dirname17, isAbsolute as isAbsolute12, join as join25, parse as parse2, relative as relative9, resolve as resolve11 } from "node:path";
import { homedir as homedir5 } from "node:os";

// packages/hook-engine/lib/gemini-stop-verify.mjs
init_define_ADLC_MCP_BUILD_METADATA();
init_core();
init_tickets();
import { existsSync as existsSync19, lstatSync as lstatSync17 } from "node:fs";
import { isAbsolute as isAbsolute11, join as join24, relative as relative8, resolve as resolve10 } from "node:path";
import { homedir as homedir4 } from "node:os";
init_key_contract();
var GLOB_SAFE_RE = /^[a-zA-Z0-9._/*?[\]{}@+!-]+$/;
function sanitizeField(value, maxLen = 128) {
  if (typeof value !== "string") return "";
  return value.replace(/[\r\n\t]/g, " ").trim().slice(0, maxLen);
}
function sanitizeGlobList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const trimmed3 = item.trim();
    if (!trimmed3 || trimmed3.length > 200) continue;
    if (!GLOB_SAFE_RE.test(trimmed3)) continue;
    out.push(trimmed3);
  }
  return out;
}
var loadStoreReadOnly = (root, env) => detectTicketStore({
  root,
  ticketStore: env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || void 0,
  allowRecovery: true,
  env
}).load();
function buildOverrideRegex(env) {
  const ov = env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || null;
  if (!ov || typeof ov !== "string" || !ov.trim()) return null;
  const escaped = ov.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[\\s=;,"'/$.()[\\]])(` + escaped + "|ADLC_TICKET_STORE|ADLC_TICKETS)", "i");
}
function checkTranscriptIntegrity(transcriptPath, tracker, sessionID, cont) {
  const trackerInfo = tracker.lastTranscript ? tracker.lastTranscript(sessionID) : { initial: tracker.initialTranscript?.(sessionID) };
  const initialTranscript = trackerInfo?.initial;
  if (!transcriptPath || !initialTranscript && !trackerInfo?.lastHash) return null;
  if (initialTranscript?.path && transcriptPath !== initialTranscript.path) {
    return cont("Session transcript path changed during session.");
  }
  try {
    const curStat = lstatSync17(transcriptPath);
    if (initialTranscript && (curStat.ino !== initialTranscript.ino || curStat.dev !== initialTranscript.dev)) {
      return cont("Session transcript file identity (inode/device) changed during session.");
    }
    if (initialTranscript?.size && curStat.size < initialTranscript.size) {
      return cont("Session transcript file size shrank unexpectedly during session.");
    }
    if (initialTranscript?.hash && initialTranscript.size > 0) {
      if (computePrefixHash(transcriptPath, initialTranscript.size) !== initialTranscript.hash) {
        return cont("Session transcript prefix content was modified during session.");
      }
    }
    if (trackerInfo?.lastHash && trackerInfo?.lastSize && trackerInfo.lastSize > 0) {
      if (computePrefixHash(transcriptPath, trackerInfo.lastSize) !== trackerInfo.lastHash) {
        return cont("Session transcript content was modified during session.");
      }
    }
  } catch {
    return cont("Session transcript became unreadable or missing during Stop verification.");
  }
  return null;
}
function harvestStopUsage(root, tp, sid, ticketId, env) {
  if (!root || typeof tp !== "string" || !tp.trim()) return;
  const adlcDir = join24(root, ".adlc");
  if (!existsSync19(join24(adlcDir, "manifest.jsonl")) && !existsSync19(join24(adlcDir, "manifest.d"))) return;
  try {
    recordSessionUsage({ transcriptPath: tp, sessionId: sid, ticket: ticketId ?? void 0, dir: adlcDir, key: resolveKeyFromEnv(env) ?? null });
  } catch {
  }
}
function evaluateGeminiStop(payload, { env = process.env, helpers } = {}) {
  const cont = (reason) => ({ decision: "continue", reason: `ADLC Rails-Guard: ${reason}` });
  const {
    PLUGIN_ROOT: PLUGIN_ROOT2,
    resolveWorkspaceRoot: resolveWorkspaceRoot2,
    declaredOuterWorkspace: declaredOuterWorkspace2,
    discoverRootFromTranscriptRecords: discoverRootFromTranscriptRecords2,
    hasUnambiguousWorkspaceCwd: hasUnambiguousWorkspaceCwd2,
    extractToolCalls: extractToolCalls2,
    extractToolName: extractToolName3,
    extractArgs: extractArgs2,
    extractFilePaths: extractFilePaths3,
    findAdlcRoot: findAdlcRoot2,
    canonicalizeExisting: canonicalizeExisting2
  } = helpers;
  try {
    if (env?.ADLC_P4_ENFORCEMENT !== "1") {
      const sid0 = resolveSessionId({ payload, env });
      harvestStopUsage(resolveWorkspaceRoot2(payload, env), resolveTranscriptPath({ payload, conversationId: sid0, env }), sid0, null, env);
      return { decision: "stop" };
    }
    const sid = resolveSessionId({ payload, env });
    let root = resolveWorkspaceRoot2(payload, env);
    const tp = resolveTranscriptPath({ payload, conversationId: sid, env });
    let records = [];
    if (tp) {
      try {
        const before = lstatSync17(tp);
        records = parseTranscriptRecords(tp, { readFull: true });
        const after = lstatSync17(tp);
        if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
          records = parseTranscriptRecords(tp, { readFull: true });
        }
      } catch {
        records = [];
      }
    }
    const outerWs = declaredOuterWorkspace2(payload, root);
    const discoveredRoot = records.length > 0 ? discoverRootFromTranscriptRecords2(records, env, { anchorBase: outerWs }) : null;
    if (!root) {
      root = discoveredRoot;
    } else if (discoveredRoot) {
      const declaredMulti = ["workspacePaths", "workspace_paths", "workspaceRoots", "workspace_roots"].flatMap((k) => Array.isArray(payload?.[k]) ? payload[k] : []).filter((s) => typeof s === "string" && s.trim());
      if (declaredMulti.length > 1 && declaredMulti.some((w) => canonicalizePath(w) === canonicalizePath(discoveredRoot))) {
        root = discoveredRoot;
      } else {
        root = preferInnermostCheckout(root, [discoveredRoot], {
          storeOverride: env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || null,
          homeDir: resolveUserHome(env) || homedir4(),
          pluginDir: PLUGIN_ROOT2,
          preserveSpelling: true
        }) ?? root;
      }
    }
    if (!root) return cont("Repository workspace root cannot be resolved under enforcement during Stop verification.");
    const initialActive = resolveActiveTicketId2(root, env);
    const tr = createPersistentTracker(root, env);
    if (tr.isInvalidated?.(sid)) return cont("Session invalidated due to secret disclosure.");
    const transcriptErr = checkTranscriptIntegrity(tp, tr, sid, cont);
    if (transcriptErr) return transcriptErr;
    if (tr.isCorrupted?.()) return cont("Session tracking store was corrupted or unreadable under enforcement.");
    if (tr.validateBaseline && !tr.validateBaseline(sid)) return cont("Session baseline signature mismatch or missing tracking entry.");
    if (tr.validateLedger && !tr.validateLedger(sid)) return cont("Session ledger integrity verification failed.");
    const trackedInitialTicket = tr.initialTicket(sid);
    const initialActiveId = trackedInitialTicket ?? initialActive.id;
    if (!tp || records.length === 0) {
      if (initialActiveId || initialActive.conflict) {
        return cont("Session transcript is missing or unreadable under enforcement.");
      }
      return { decision: "stop" };
    }
    const overrideEscaped = buildOverrideRegex(env);
    let callSeq = 0;
    let rootCallSeq = 0;
    let mutatingCallSeq = 0;
    let lastMut = -1;
    let lastTest = -1;
    let pkgMut = false;
    let shellMut = false;
    const isNested = Boolean(outerWs) && canonicalizePath(outerWs) !== canonicalizePath(root) && isPathInside(root, outerWs);
    const fileAnchorBase = isNested ? outerWs : root;
    for (const r of records) {
      if (!r || typeof r !== "object" || Array.isArray(r) || r.__oversized || r.__unparseable) {
        return cont("Corrupted or oversized transcript records detected during Stop verification.");
      }
      const mk = getMasterKeyRaw(env);
      const sec = getOrCreateSessionSecret(root, env);
      const rStr = JSON.stringify(r);
      if (mk && rStr.includes(mk)) {
        rotateMasterKey(env);
        tr.invalidateSession?.(sid);
        return cont("Master key disclosure detected in transcript. Global key revoked and rotated, session permanently invalidated.");
      }
      if (sec && rStr.includes(sec)) {
        tr.invalidateSession?.(sid);
        return cont("Secret disclosure detected in transcript. Session is permanently invalidated.");
      }
      const calls = extractToolCalls2(r);
      if (calls.length === 0 && Object.keys(r).some((k) => /(tool|function|action|invocation)/i.test(k))) {
        return cont("Transcript record contains unrecognized tool envelope \u2014 schema corruption detected.");
      }
      for (const c of calls) {
        callSeq++;
        const name = extractToolName3({ toolCall: c }) || (c?.name ?? c?.toolName ?? c?.tool_name ?? "");
        const args = extractArgs2({ toolCall: c });
        const fps = extractFilePaths3({ toolCall: c });
        const isShell = isShellTool(name, args);
        const unboundUi = !fps.length && isNonFsUiTool(name, args) && !initialActiveId && !initialActive.conflict;
        const isMut = !isShell && !unboundUi && classifyTool(name, args) !== "readonly";
        const rawWd = extractToolWorkdir(args);
        const effAnchor = rawWd && typeof rawWd === "string" && rawWd.trim() ? isAbsolute11(rawWd.trim()) ? rawWd.trim() : resolve10(fileAnchorBase, rawWd.trim()) : fileAnchorBase;
        let callTargetsOuterOnly = false;
        if (isNested) {
          const fpRoots = fps.filter((p) => typeof p === "string" && p.trim()).map((p) => isAbsolute11(p.trim()) ? p.trim() : resolve10(effAnchor, p.trim())).map((ap) => findAdlcRoot2(canonicalizeExisting2(ap), env) ?? findAdlcRoot2(ap, env)).filter(Boolean);
          const wdRoot = rawWd && typeof rawWd === "string" && rawWd.trim() ? findAdlcRoot2(canonicalizeExisting2(effAnchor), env) ?? findAdlcRoot2(effAnchor, env) : null;
          const allRoots = [...wdRoot ? [wdRoot] : [], ...fpRoots];
          if (allRoots.length > 0 && allRoots.every((cr) => canonicalizePath(cr) !== canonicalizePath(root))) {
            callTargetsOuterOnly = true;
          }
        }
        if (!callTargetsOuterOnly) rootCallSeq++;
        if (isMut && !callTargetsOuterOnly) mutatingCallSeq++;
        if (isMut) {
          if (fps.some((p) => GITATTRIBUTES_PATH_RE.test(p)) || overrideEscaped && fps.some((p) => overrideEscaped.test(p))) {
            return cont("Trust-root store or secret was modified during session.");
          }
          if (fps.some((p) => isTrustRootOrSecretPath(p, env))) {
            return cont("Tampering with trust-root secret or executable is strictly prohibited.");
          }
          if (fps.some((p) => /(^|[/\\]|\.system_generated[/\\]logs[/\\])transcript.*\.jsonl$/i.test(p))) {
            return cont("Tampering with session transcript files is strictly prohibited.");
          }
          if (!callTargetsOuterOnly && fps.some((p) => {
            const abs = isAbsolute11(p) ? p : resolve10(effAnchor, p);
            const rel = relative8(root, abs);
            return rel.startsWith("..") || isAbsolute11(rel);
          })) {
            return cont("File modification outside repository workspace detected.");
          }
          lastMut = callSeq;
          if (fps.length === 0) {
            pkgMut = true;
            const argsStr = JSON.stringify(args ?? {});
            if (/(^|[=\s"';,/])(\.adlc|\.adlc-secrets|\.adlc-runtime-secrets|\.system_generated|transcript.*\.jsonl)/i.test(argsStr)) {
              return cont("Trust-root store or secret was modified during session.");
            }
          }
          if (fps.some((p) => /(^|[/\\])(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/i.test(p))) {
            pkgMut = true;
          }
        } else if (isShell) {
          const cmd = extractCommandString(args);
          const normCmd = String(cmd ?? "").replace(/\\/g, "/");
          const shellAnchorBase = isNested ? outerWs : root;
          const actualCwd = rawWd && typeof rawWd === "string" && rawWd.trim() ? isAbsolute11(rawWd.trim()) ? rawWd.trim() : resolve10(shellAnchorBase, rawWd.trim()) : root;
          const allowImplicit = hasUnambiguousWorkspaceCwd2(payload, env, root);
          const ro = isReadonlyCommand(cmd, { root: callTargetsOuterOnly ? outerWs : root, cwd: actualCwd, env });
          if (!ro && (isTrustRootSecretAccess(cmd, overrideEscaped) || GITATTRIBUTES_SHELL_RE.test(cmd)) || hasShellTrustRootSecretAccess(cmd, { root, cwd: actualCwd, env }) || hasShellSymlinkOrSecretEscape(cmd, { root, cwd: actualCwd, env }) || !ro && /(^|[\s=;,"'/$.()[\]])transcript.*\.jsonl/i.test(normCmd)) {
            return cont("Shell modification of trust-root store or transcript is strictly prohibited.");
          }
          if (isVerificationCommand(cmd, { root, workdirAnchorBase: shellAnchorBase, toolArgs: args, allowImplicitCwd: allowImplicit, packageManifestMutated: pkgMut, shellMutated: shellMut })) {
            const ec = r?.exit_code ?? r?.exitCode ?? c?.exitCode;
            const st = String(r?.status ?? c?.status ?? "").toLowerCase();
            const isSuccess = ec === 0 || ec === void 0 && (st === "done" || st === "success" || r?.success === true);
            const isFailure = typeof ec === "number" && ec !== 0 || st === "error" || st === "failed" || r?.success === false;
            const outStr = typeof r?.content === "string" ? r.content : typeof r?.output === "string" ? r.output : JSON.stringify(r);
            const isZeroTests = /\b(tests|pass)\s+0\b/i.test(outStr) || /\b0\s+(tests|passing)\b/i.test(outStr);
            if (isSuccess && !isFailure && hasDiscoverableTests(root) && !isZeroTests) {
              lastTest = callSeq;
            }
          } else if (!ro && !isVerificationCommand(cmd, { root, workdirAnchorBase: shellAnchorBase, toolArgs: args, allowImplicitCwd: allowImplicit })) {
            if (!callTargetsOuterOnly) mutatingCallSeq++;
            lastMut = callSeq;
            shellMut = true;
            if (/(^|[\s=;,"'/$.()[\]])(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|vitest\.config|jest\.config|\.mocharc|node_modules\/\.bin|npm\s+(pkg|install|i|add|remove|rm|uninstall))\b/i.test(normCmd)) {
              pkgMut = true;
            }
          }
        }
      }
    }
    const active = resolveActiveTicketId2(root, env);
    if (initialActiveId && active.id !== initialActiveId) {
      return cont(`Active ticket ID changed from ${initialActiveId} to ${active.id ?? "none"} during session.`);
    }
    if (!active.id) {
      if (active.conflict) return cont("Active ticket state conflict detected during Stop verification.");
      if (lastMut !== -1) return cont("Active ticket is missing while unverified edits exist in session.");
      harvestStopUsage(root, tp, sid, null, env);
      return { decision: "stop" };
    }
    const trackedInitialPointer = tr.initialPointer?.(sid) ?? null;
    if (trackedInitialPointer?.exists && !existsSync19(join24(root, ".adlc", "current-ticket.json"))) {
      return cont("Active ticket pointer (.adlc/current-ticket.json) was removed during session.");
    }
    let ticket = null;
    try {
      const snap = loadStoreReadOnly(root, env);
      ticket = snap.get(active.id);
      if (!ticket) return cont(`Active ticket ${active.id} not found in validated ticket store.`);
      if (active.ticketHash) {
        const expectedHash = snap.ticketHashes?.[active.id] ?? snap.ticketHashes?.get?.(active.id);
        if (expectedHash && expectedHash !== active.ticketHash) {
          return cont(`Active ticket hash mismatch for ${active.id} during Stop verification.`);
        }
      }
    } catch {
      return cont("Corrupt or unreadable ticket store during Stop verification.");
    }
    if (lastMut !== -1 && (lastTest === -1 || lastMut > lastTest)) {
      return cont("Active ticket has unverified file edits. Verification/test commands must be run after the last edit before completing.");
    }
    const trackedDepth = tr.mutatingCalls ? tr.mutatingCalls(sid) : tr.depth(sid);
    if (trackedDepth > 0 && mutatingCallSeq !== trackedDepth) {
      return cont("Untracked or missing tool execution records detected in transcript during Stop verification.");
    }
    const trackedTotal = tr.totalCalls ? tr.totalCalls(sid) : 0;
    if (trackedTotal > 0 && rootCallSeq !== trackedTotal) {
      return cont("Untracked or missing tool execution records detected in transcript during Stop verification.");
    }
    if (trackedDepth === 0 && mutatingCallSeq > 0 && trackedInitialTicket) {
      return cont("Untracked tool execution records detected in transcript during Stop verification.");
    }
    const sessionsFile = join24(root, ".adlc", "sessions.json");
    const ledgerFile = join24(root, ".adlc", "session-ledger.jsonl");
    const hasInfra = existsSync19(sessionsFile) || existsSync19(ledgerFile) || Boolean(tr.hasSnapshot?.(sid)) || Boolean(trackedInitialTicket) || trackedDepth > 0 || trackedTotal > 0;
    if (!hasInfra && mutatingCallSeq > 0) {
      return cont("Session tracking store was missing or deleted during verification.");
    }
    if (hasInfra && !existsSync19(sessionsFile) && (trackedDepth > 0 || trackedTotal > 0 || mutatingCallSeq > 0 || trackedInitialTicket)) {
      return cont("Session tracking store was missing or deleted during verification.");
    }
    if (hasInfra && existsSync19(sessionsFile)) {
      const sStore = tr.rawStore?.();
      if (!sStore || sStore._corrupted) {
        return cont("Session baseline signature mismatch or missing tracking entry.");
      }
      if (mutatingCallSeq > 0 && !sStore[sid]) {
        return cont("Session tracking entry was deleted, evicted, reset, or missing during Stop verification.");
      }
    }
    const testCheck = verifyPreExistingTestFiles(root, tr.initialTestFiles?.(sid), ticket);
    if (!testCheck.ok) return { decision: "continue", reason: testCheck.reason };
    tr.markSessionEnded?.(sid);
    harvestStopUsage(root, tp, sid, active.id, env);
    return { decision: "stop" };
  } catch {
    return env?.ADLC_P4_ENFORCEMENT === "1" ? cont("Internal error evaluating Stop hook under enforcement.") : { decision: "stop" };
  }
}

// packages/hook-engine/lib/gemini-guard.mjs
var PLUGIN_ROOT = dirname17(dirname17(fileURLToPath4(import.meta.url)));
var TOOLCALL_KEYS = ["toolCall", "tool_call", "tool"];
var NAME_KEYS = ["name", "toolName", "tool_name"];
var ARGS_KEYS = ["args", "arguments", "params", "parameters", "input", "tool_input"];
var WORKSPACE_KEYS = ["workspacePaths", "workspace_paths", "workspaceRoots", "workspace_roots"];
var PATH_KEYS = /* @__PURE__ */ new Set(["targetfile", "absolutepath", "filepath", "path", "file_path", "target_file", "dest_file", "destfile", "dest", "destination", "destpath", "target", "file", "filename", "targetpath", "source", "sourcefile", "src", "src_file", "dst", "dst_file", "output", "output_file", "output_path", "out_file", "outfile", "outpath", "outputpath", "targetcontentpath", "targetdir"]);
var IGNORED_SCAN_KEYS = /* @__PURE__ */ new Set(["CommandLine", "command", "cmd", "code", "CodeContent", "content", "ReplacementContent", "TargetContent", "Instruction", "Description", "Prompt", "Message", "message"]);
var pass = () => ({ decision: "pass", allow_tool: true });
var deny = (r) => ({ decision: "deny", reason: `ADLC rails-guard: ${r}`, allow_tool: false, deny_reason: `ADLC rails-guard: ${r}` });
var forceAsk = (r, env) => env?.ADLC_HEADLESS === "1" ? deny(r) : { decision: "force_ask", reason: `ADLC rails-guard: ${r}`, allow_tool: false };
var isToolPayload = (p) => Boolean(p) && typeof p === "object" && !Array.isArray(p);
var realpathOr3 = (p) => {
  try {
    return existsSync20(p) ? realpathSync7(p) : p;
  } catch {
    return p;
  }
};
var nonPluginCwd = () => {
  try {
    const c = process.cwd();
    return isPathInside(c, PLUGIN_ROOT) ? null : c;
  } catch {
    return null;
  }
};
var loadStoreReadOnly2 = (root, env) => detectTicketStore({ root, ticketStore: env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || void 0, allowRecovery: true, env }).load();
function storeExists(root, env) {
  const ov = env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || null;
  if (ov && typeof ov === "string" && ov.trim() && existsSync20(isAbsolute12(ov.trim()) ? ov.trim() : join25(root, ov.trim()))) return true;
  return existsSync20(join25(root, ".adlc", "tickets.json")) || existsSync20(join25(root, ".adlc", "tickets", ".store.json"));
}
var canonicalizeExisting = (p) => !p || typeof p !== "string" ? p : canonicalizePath(p);
var extractCwdFromArgs = (args) => extractToolWorkdir(args);
var toolCallOf = (p) => !p || typeof p !== "object" ? void 0 : TOOLCALL_KEYS.map((k) => p[k]).find((v) => v && typeof v === "object") ?? p;
function extractToolName(payload) {
  const obj = toolCallOf(payload);
  return obj && typeof obj === "object" ? NAME_KEYS.map((k) => obj[k]).find((v) => typeof v === "string" && v.trim()) ?? "" : "";
}
function extractArgs(payload) {
  const tc = toolCallOf(payload);
  return tc && typeof tc === "object" ? ARGS_KEYS.map((k) => tc[k]).find((v) => v && typeof v === "object") ?? {} : {};
}
function extractFilePaths(payload) {
  const out = /* @__PURE__ */ new Set();
  const scan = (obj, pk = "", d = 0) => {
    if (!obj || typeof obj !== "object" || d > 5) return;
    for (const [k, v] of Object.entries(obj)) {
      if (IGNORED_SCAN_KEYS.has(k)) continue;
      const kl = k.toLowerCase();
      const isPath = PATH_KEYS.has(kl) || pk && PATH_KEYS.has(pk.toLowerCase());
      if (typeof v === "string" && v.trim()) {
        const t = v.trim();
        if (isPath || kl === "uri" && (t.startsWith("file://") || !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(t))) out.add(decodeFileUriOrPath(t));
      } else if (Array.isArray(v)) {
        for (const e of v) {
          if (typeof e === "string" && isPath && e.trim()) out.add(decodeFileUriOrPath(e.trim()));
          else if (e && typeof e === "object") scan(e, k, d + 1);
        }
      } else if (v && typeof v === "object") scan(v, k, d + 1);
    }
  };
  scan(extractArgs(payload));
  return [...out];
}
function hasPathLikeArgs(args, d = 0) {
  if (!args || typeof args !== "object" || d > 5) return false;
  for (const [k, v] of Object.entries(args)) {
    if (IGNORED_SCAN_KEYS.has(k)) continue;
    if (typeof v === "string" && (v.includes("/") || v.includes("\\") || v.includes(".") || /(file|path|dest|target|dir|src|dst)/i.test(k))) return true;
    if (v && typeof v === "object" && (/(file|path|dest|target|dir|src|dst)/i.test(k) || hasPathLikeArgs(v, d + 1))) return true;
  }
  return false;
}
function findAdlcRoot(absPath, env = process.env) {
  if (!absPath || typeof absPath !== "string" || !isAbsolute12(absPath)) return null;
  const ov = env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || null;
  const homeDir = resolveUserHome(env) || homedir5();
  const baseOpts = { storeOverride: ov, homeDir, pluginDir: PLUGIN_ROOT, allowFileStart: true, preserveSpelling: true };
  if (ov && isAbsolute12(ov) && existsSync20(ov)) {
    const gitRoot = findInnermostCheckoutRoot(absPath, { ...baseOpts, storeOverride: null, requireStore: false });
    for (const er of [env?.AGY_WORKSPACE, env?.ANTIGRAVITY_WORKSPACE, env?.GEMINI_WORKSPACE, env?.PROJECT_ROOT, env?.WORKSPACE_ROOT].filter((r) => typeof r === "string" && r.trim() && isAbsolute12(r.trim()))) {
      if (isPathInside(absPath, er)) return preferInnermostCheckout(er, [absPath], baseOpts);
    }
    if (gitRoot) return gitRoot;
    let cur = absPath;
    try {
      if (!lstatSync18(absPath).isDirectory()) cur = dirname17(absPath);
    } catch {
      cur = dirname17(absPath);
    }
    const { root: fsRoot } = parse2(cur);
    const normHome = homeDir ? realpathOr3(resolve11(homeDir)) : null;
    while (true) {
      if (normHome && realpathOr3(cur) === normHome) break;
      if (existsSync20(join25(cur, ".adlc"))) return cur;
      if (cur === fsRoot) break;
      cur = dirname17(cur);
    }
    return null;
  }
  return findInnermostCheckoutRoot(absPath, baseOpts);
}
function declaredOuterWorkspace(payload, targetHint = null) {
  const base = nonPluginCwd() ?? process.cwd();
  const all = WORKSPACE_KEYS.flatMap((k) => Array.isArray(payload?.[k]) ? payload[k] : [payload?.[k]]).filter((s) => typeof s === "string" && s.trim()).map((s) => isAbsolute12(s.trim()) ? s.trim() : resolve11(base, s.trim()));
  if (!all.length) return null;
  return typeof targetHint === "string" && targetHint.trim() && isAbsolute12(targetHint.trim()) ? all.find((w) => isPathInside(targetHint.trim(), w)) ?? all[0] : all[0];
}
function anchorPath(rawPath, payload, env = null) {
  if (!rawPath) return { abs: null, anchored: false };
  const norm = typeof rawPath === "string" ? rawPath.replace(/\\/g, "/") : rawPath;
  if (isAbsolute12(norm)) return { abs: norm, anchored: true };
  const wd = isToolPayload(payload) ? extractCwdFromArgs(extractArgs(payload)) : null;
  const ws = WORKSPACE_KEYS.flatMap((k) => Array.isArray(payload?.[k]) ? payload[k] : []).find((s) => typeof s === "string" && s.trim()) ?? [payload?.cwd, payload?.workingDirectory, payload?.working_directory, payload?.workspaceRoot, env?.AGY_WORKSPACE, env?.ANTIGRAVITY_WORKSPACE, env?.GEMINI_WORKSPACE, env?.PROJECT_ROOT, env?.WORKSPACE_ROOT].find((s) => typeof s === "string" && s.trim());
  if (ws) {
    const absWs = isAbsolute12(ws) ? ws : resolve11(nonPluginCwd() ?? process.cwd(), ws);
    if (typeof wd === "string" && wd.trim() && norm !== wd.trim().replace(/\\/g, "/")) return { abs: join25(isAbsolute12(wd.trim()) ? wd.trim() : resolve11(absWs, wd.trim()), norm), anchored: true };
    return { abs: join25(absWs, norm), anchored: true };
  }
  if (typeof wd === "string" && wd.trim() && isAbsolute12(wd.trim())) return { abs: norm === wd.trim().replace(/\\/g, "/") ? wd.trim() : join25(wd.trim(), norm), anchored: true };
  return { abs: null, anchored: false };
}
function railPreconditions({ root = process.cwd(), env = process.env } = {}) {
  if (env.ADLC_P4_ENFORCEMENT !== "1") return { state: "inactive", reason: "enforcement inactive" };
  if (!storeExists(root, env)) return { state: "inactive", reason: "repo not ADLC-initialized" };
  const active = resolveActiveTicketId2(root, env);
  if (active.conflict) return { state: "deny", reason: active.message ?? "conflicting active-ticket signal" };
  if (!active.id) return { state: "inactive", reason: "no active ticket resolved" };
  let snap;
  try {
    snap = loadStoreReadOnly2(root, env);
  } catch (err) {
    return { state: "deny", reason: `ticket store failed to load (${err.message}) \u2014 failing closed` };
  }
  const ticket = snap?.get(active.id);
  if (!ticket) return { state: "deny", reason: `active ticket ${active.id} not found in ticket store \u2014 failing closed` };
  if (active.ticketHash) {
    const sh = snap.ticketHashes?.[active.id] ?? snap.ticketHashes?.get?.(active.id);
    if (sh && sh !== active.ticketHash) return { state: "deny", reason: `active ticket ${active.id} hash mismatch \u2014 failing closed` };
  }
  const declared = ticket.rails ?? [];
  if (declared.some((r) => typeof r !== "string" || !r.length)) return { state: "deny", reason: `active ticket ${active.id} has a malformed rail entry \u2014 failing closed` };
  const custom = [];
  const ov = env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || null;
  if (ov && typeof ov === "string" && ov.trim()) {
    const raw = ov.trim();
    custom.push(raw, `${raw}/**`, `${raw}/*`);
    if (isAbsolute12(raw)) {
      const rel = relative9(root, raw);
      if (!rel.startsWith("..")) custom.push(rel, `${rel}/**`);
    } else custom.push(join25(root, raw), `${join25(root, raw)}/**`);
  }
  return { state: "active", rails: [...declared, ...TRUST_ROOT_RAILS, ...custom], activeId: active.id };
}
function checkRail({ filePath, tool, toolArgs = null, root = process.cwd(), env = process.env, isCaseInsensitiveFsFn = isCaseInsensitiveFs }) {
  if (classifyTool(tool, toolArgs) === "readonly") return { decision: "allow", reason: `tool "${tool}" is read-only` };
  const pre = railPreconditions({ root, env });
  if (pre.state !== "active") return { decision: pre.state === "deny" ? "deny" : "allow", reason: pre.reason };
  const abs = isAbsolute12(filePath) ? filePath : join25(root, filePath);
  const cands = /* @__PURE__ */ new Set([relative9(root, abs).replace(/\\/g, "/"), resolveRailPath(filePath, root), abs.replace(/\\/g, "/"), realpathOr3(filePath).replace(/\\/g, "/")]);
  const insens = isCaseInsensitiveFsFn(root);
  const hitRail = (r, np) => {
    const nr = r.replace(/\\/g, "/");
    return isAbsolute12(nr) ? nr === np || globMatch2(nr, np) : isRailMatch(nr, np, { checkAncestorDir: false });
  };
  for (const p of cands) {
    const np = String(p ?? "").replace(/\\/g, "/");
    let hit = pre.rails.find((r) => hitRail(r, np));
    if (!hit && insens) {
      const lp = np.toLowerCase();
      hit = pre.rails.find((r) => hitRail(r.toLowerCase(), lp));
    }
    if (hit) return { decision: "deny", reason: `frozen rail "${hit}" (active ticket ${pre.activeId})` };
  }
  return { decision: "allow", reason: "path is not a frozen rail" };
}
function unwrapCall(c) {
  let cur = c;
  const keys = ["toolCall", "tool_call", "call", "tool", "payload", "functionCall", "function_call", "invocation", "action", "toolUse", "tool_use"];
  while (cur && typeof cur === "object") {
    if (typeof cur.name === "string" || typeof cur.toolName === "string" || typeof cur.tool_name === "string" || typeof cur.functionName === "string") return cur;
    const nk = keys.find((k) => cur[k] && typeof cur[k] === "object" && !Array.isArray(cur[k]));
    if (!nk) break;
    cur = cur[nk];
  }
  return null;
}
function extractToolCalls(r) {
  if (!r || typeof r !== "object") return [];
  const arrK = ["toolCalls", "tool_calls", "calls", "actions", "functionCalls", "function_calls", "invocations", "toolUses", "tool_uses", "parts", "steps"].find((k) => Array.isArray(r[k]));
  if (arrK) return r[arrK].map(unwrapCall).filter(Boolean);
  const objK = ["toolCall", "tool_call", "call", "tool", "payload", "action", "functionCall", "function_call", "invocation", "toolUse", "tool_use"].find((k) => r[k] && typeof r[k] === "object" && !Array.isArray(r[k]));
  if (objK) return [r[objK]].map(unwrapCall).filter(Boolean);
  const u = unwrapCall(r);
  return u ? [u] : [];
}
function discoverRootFromTranscriptRecords(records, env = process.env, { anchorBase = null } = {}) {
  if (!Array.isArray(records) || !records.length) return null;
  const found = [];
  for (const r of records) for (const c of extractToolCalls(r)) for (const p of [...extractAllToolWorkdirs(extractArgs({ toolCall: c })), ...extractFilePaths({ toolCall: c })]) {
    if (typeof p !== "string" || !p.trim()) continue;
    const rp = isAbsolute12(p) ? p : anchorBase ? resolve11(anchorBase, p) : null;
    if (!rp) continue;
    const cand = findAdlcRoot(canonicalizeExisting(rp), env) ?? findAdlcRoot(rp, env);
    if (cand) found.push(cand);
  }
  if (!found.length) return null;
  const opts = { storeOverride: env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || null, homeDir: resolveUserHome(env) || homedir5(), pluginDir: PLUGIN_ROOT, preserveSpelling: true };
  return found.reduce((best, next) => preferInnermostCheckout(best, [next], opts) ?? best);
}
function hasUnambiguousWorkspaceCwd(payload, env = process.env, expectedRoot = null) {
  const baseCwd = nonPluginCwd() ?? process.cwd();
  const toCan = (s) => canonicalizePath(isAbsolute12(s.trim()) ? resolve11(s.trim()) : resolve11(baseCwd, s.trim()));
  const uniq = [...new Set(WORKSPACE_KEYS.flatMap((k) => Array.isArray(payload?.[k]) ? payload[k] : [payload?.[k]]).filter((s) => typeof s === "string" && s.trim()).map(toCan))];
  const expDir = [payload?.cwd, payload?.workingDirectory, payload?.working_directory, payload?.workspaceRoot].find((s) => typeof s === "string" && s.trim());
  const expEnv = [env?.AGY_WORKSPACE, env?.ANTIGRAVITY_WORKSPACE, env?.GEMINI_WORKSPACE, env?.PROJECT_ROOT, env?.WORKSPACE_ROOT].find((s) => typeof s === "string" && s.trim());
  if (uniq.length > 1 && !expDir && !expEnv) return false;
  if (typeof expectedRoot === "string" && expectedRoot.trim()) {
    const imp = expDir ?? (uniq.length === 1 ? uniq[0] : null) ?? expEnv ?? (env === process.env ? nonPluginCwd() : null) ?? env?.PWD ?? env?.INIT_CWD ?? null;
    return Boolean(imp && toCan(imp) === canonicalizePath(resolve11(expectedRoot.trim())));
  }
  return true;
}
function resolveWorkspaceRoot(payload, env = process.env) {
  const storeOverride = env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || null;
  const homeDir = resolveUserHome(env) || homedir5();
  const baseCwd = nonPluginCwd() ?? process.cwd();
  const outer = declaredOuterWorkspace(payload);
  const wds = extractAllToolWorkdirs(extractArgs(payload));
  const fps = isToolPayload(payload) ? extractFilePaths(payload) : [];
  const dyn = [payload?.cwd, payload?.workingDirectory, payload?.working_directory, payload?.workspaceRoot, ...[...wds, ...fps].filter((s) => typeof s === "string" && s.trim()).map((s) => isAbsolute12(s.trim()) ? s.trim() : resolve11(outer ?? baseCwd, s.trim())), env === process.env ? nonPluginCwd() : null].filter((s) => typeof s === "string" && s.trim());
  const upg = (c) => preferInnermostCheckout(c, dyn, { storeOverride, homeDir, pluginDir: PLUGIN_ROOT, allowFileStart: true, preserveSpelling: true }) ?? c;
  const cands = [payload?.cwd, payload?.workingDirectory, payload?.working_directory, payload?.workspaceRoot, ...WORKSPACE_KEYS.flatMap((k) => Array.isArray(payload?.[k]) ? payload[k] : [payload?.[k]]), env?.AGY_WORKSPACE, env?.ANTIGRAVITY_WORKSPACE, env?.GEMINI_WORKSPACE, env?.PROJECT_ROOT, env?.WORKSPACE_ROOT, env === process.env ? nonPluginCwd() : null, env?.PWD, env?.INIT_CWD, ...wds.filter(isAbsolute12)].filter((s) => typeof s === "string" && s.trim());
  for (const c of cands) {
    const f = findAdlcRoot(isAbsolute12(c.trim()) ? c.trim() : join25(baseCwd, c.trim()), env);
    if (f) return upg(f);
  }
  return null;
}
function decide(payload, { env = process.env, trackerCache } = {}) {
  let enforcing = false;
  try {
    enforcing = env?.ADLC_P4_ENFORCEMENT === "1";
    if (!isToolPayload(payload)) return enforcing ? deny("unparseable tool payload while enforcing \u2014 failing closed") : pass();
    const tool = extractToolName(payload);
    if (!tool) return enforcing ? deny("tool payload exposes no tool name while enforcing \u2014 failing closed") : pass();
    const wsRoot = resolveWorkspaceRoot(payload, env);
    const args = extractArgs(payload);
    const cls = classifyTool(tool, args);
    const ov = env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || null;
    const ovRe = ov && typeof ov === "string" && ov.trim() ? new RegExp(`(^|[\\s=;,"'/$.()[\\]])(` + ov.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "|ADLC_TICKET_STORE|ADLC_TICKETS)", "i") : null;
    const paths = extractFilePaths(payload);
    const guard = cls === "readonly" ? isSecretStatePath : isTrustRootOrSecretPath;
    for (const raw of paths) {
      const { abs } = anchorPath(raw, payload, env);
      const can = canonicalizeExisting(abs);
      if (guard(abs, env) || guard(can, env) || guard(raw, env)) return deny("frozen rail \u2014 modification of master key or trust-root session secrets is strictly prohibited");
      if (cls !== "readonly" && GITATTRIBUTES_PATH_RE.test(String(can || abs || raw))) return deny("frozen rail \u2014 direct modification of .adlc/**, .booster/**, or .gitattributes is strictly prohibited");
    }
    const earlyWs = declaredOuterWorkspace(payload, wsRoot);
    if (hasConflictingToolWorkdirs(args, earlyWs ?? wsRoot ?? nonPluginCwd() ?? process.cwd())) return deny("conflicting working directories in tool arguments \u2014 failing closed");
    const isShell = isShellTool(tool, args);
    const swd = !isShell ? extractCwdFromArgs(args) : null;
    if (enforcing && typeof swd === "string" && swd.trim()) {
      const b = declaredOuterWorkspace(payload, isAbsolute12(swd.trim()) ? swd.trim() : wsRoot) ?? wsRoot;
      if (!b || !isPathInside(isAbsolute12(swd.trim()) ? swd.trim() : resolve11(b, swd.trim()), b)) return forceAsk("structured tool workdir targets path outside workspace", env);
    }
    if (cls === "readonly") {
      if (enforcing) {
        for (const raw of paths) if (raw && !isAbsolute12(raw.replace(/\\/g, "/"))) {
          const { abs, anchored } = anchorPath(raw, payload, env);
          const b = declaredOuterWorkspace(payload, abs) ?? wsRoot;
          if (!anchored || !b || !isPathInside(abs, b)) return forceAsk(`relative path "${raw}" escapes workspace`, env);
        }
      }
      return pass();
    }
    if (paths.length > 0) {
      const cache = trackerCache ?? /* @__PURE__ */ new Map();
      const getT = (r) => cache.has(r) ? cache.get(r) : (cache.set(r, createPersistentTracker(r, env)), cache.get(r));
      for (const raw of paths) {
        const { abs, anchored } = anchorPath(raw, payload, env);
        if (!anchored) {
          if (enforcing) return forceAsk(`unanchorable relative path "${raw}"`, env);
          continue;
        }
        const can = canonicalizeExisting(abs);
        const b = declaredOuterWorkspace(payload, abs) ?? wsRoot;
        if (enforcing && ov && typeof ov === "string" && ov.trim()) {
          const ovAbs = isAbsolute12(ov.trim()) ? ov.trim() : resolve11(wsRoot ?? b ?? process.cwd(), ov.trim());
          const ovCan = canonicalizeExisting(ovAbs);
          if (abs === ovAbs || can === ovCan || isPathInside(abs, ovAbs) || isPathInside(can, ovCan)) {
            return deny("frozen rail \u2014 direct modification of external ticket store is strictly prohibited");
          }
        }
        if (enforcing && b && !isPathInside(can, b)) return forceAsk(`target path "${raw}" mutates outside workspace`, env);
        const eff = findAdlcRoot(can, env) ?? findAdlcRoot(abs, env);
        if (!eff) continue;
        for (const fp of [can, abs]) {
          const v = checkRail({ filePath: fp, tool, toolArgs: args, root: eff, env });
          if (v.decision === "deny") return deny(`frozen rail \u2014 ${v.reason}`);
        }
        const tr = getT(eff);
        const sid = resolveSessionId({ payload, env });
        if (enforcing) {
          if (tr?.isInvalidated?.(sid)) return deny("session invalidated due to secret disclosure \u2014 failing closed");
          const g = checkBuildGate({ sessionID: sid, tracker: tr, root: eff, env });
          if (g.decision === "deny") return deny(`build-gate \u2014 ${g.reason}`);
        }
        if (cls === "mutating" && tr?.recordEdit) {
          const tp = resolveTranscriptPath({ payload, conversationId: sid, env });
          const fl = tr.recordEdit(sid, abs, { transcriptSteps: tp ? parseTranscriptSteps(tp) : [] });
          if (fl?.verdict === "flail" && (enforcing || env?.ADLC_FLAIL_ENFORCEMENT === "1") && env?.ADLC_FLAIL_BYPASS !== "1") return deny(`flail-detector \u2014 session is flailing: ${fl.summary}. ${flailMessage({ path: abs, count: 3 })}`);
        }
      }
    }
    if (isShell) {
      const cmd = extractCommandString(args);
      const cw = extractCwdFromArgs(args);
      const b = declaredOuterWorkspace(payload, cw && isAbsolute12(cw) ? cw : wsRoot) ?? wsRoot;
      const ec = (cw ? isAbsolute12(cw) ? cw : b ? resolve11(b, cw) : null : null) ?? wsRoot ?? process.cwd();
      if (cmd) {
        const ro = isReadonlyCommand(cmd, { root: b ?? ec, cwd: ec, env });
        if ((isTrustRootSecretAccess(cmd, ovRe) || GITATTRIBUTES_SHELL_RE.test(cmd)) && !ro) return deny("shell modification of ticket store or trust-root rails is strictly prohibited");
        if (hasShellTrustRootSecretAccess(cmd, { root: b ?? ec, cwd: ec, env }) || hasShellSymlinkOrSecretEscape(cmd, { root: b ?? ec, cwd: ec, env })) return deny("shell access to master key, trust-root secrets, or escaping symlink is strictly prohibited");
        if (enforcing && isUnauthorizedWorkspaceEscape(cmd, { root: b, cwd: ec })) return forceAsk("shell command accesses filesystem paths outside workspace", env);
        if (enforcing) {
          const verRoot = (cw ? findAdlcRoot(ec, env) ?? ec : null) ?? wsRoot ?? b ?? ec;
          const ver = isVerificationCommand(cmd, { root: verRoot, workdirAnchorBase: b, toolArgs: args, allowImplicitCwd: hasUnambiguousWorkspaceCwd(payload, env, verRoot) });
          if (!ro && !ver) return forceAsk(`ambiguous mutating shell command requires confirmation: ${cmd.slice(0, 120)}`, env);
        }
        return pass();
      }
      if (hasCommandLineArgs(args)) return enforcing ? forceAsk("recognized shell tool has unparseable command arguments", env) : pass();
    }
    if (!paths.length) {
      if (isNonFsUiTool(tool, args)) {
        const active = wsRoot ? resolveActiveTicketId2(wsRoot, env) : { id: null, conflict: false };
        if (!active.id && !active.conflict) return pass();
      }
      if (cls === "other") return enforcing && (hasPathLikeArgs(args) || hasCommandLineArgs(args) || hasCodeExecutionArgs(args)) ? deny(`unclassified tool "${tool}" has uninspectable arguments \u2014 failing closed`) : pass();
      return enforcing ? deny(`mutating tool "${tool}" exposed no inspectable target path \u2014 failing closed`) : pass();
    }
    return pass();
  } catch (err) {
    return enforcing ? deny(`internal error while enforcing \u2014 ${err?.message ?? err}`) : pass();
  }
}
function runFromStdin(raw, envArg = process.env) {
  const env = envArg && typeof envArg === "object" && envArg.env ? envArg.env : envArg ?? process.env;
  const enf = env?.ADLC_P4_ENFORCEMENT === "1";
  if (!raw || !raw.trim()) return enf ? deny("unparseable tool payload while enforcing \u2014 failing closed") : pass();
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return enf ? deny("unparseable tool payload while enforcing \u2014 failing closed") : pass();
  }
  if (!isToolPayload(payload)) return enf ? deny("unparseable tool payload while enforcing \u2014 failing closed") : pass();
  const toolName = extractToolName(payload);
  const trackerCache = /* @__PURE__ */ new Map();
  if (!toolName) return decide(payload, { env, trackerCache });
  const wsRoot = resolveWorkspaceRoot(payload, env);
  const args = extractArgs(payload);
  const cls = classifyTool(toolName, args);
  const sid = resolveSessionId({ payload, env });
  const cmdCwd = extractCwdFromArgs(args);
  const cmdCwdRoot = cmdCwd && isAbsolute12(cmdCwd) ? findAdlcRoot(cmdCwd, env) : null;
  const pathRoots = /* @__PURE__ */ new Set();
  const extractedPaths = extractFilePaths(payload);
  for (const p of extractedPaths) {
    const { abs } = anchorPath(p, payload, env);
    if (abs) {
      const r = findAdlcRoot(abs, env);
      if (r) pathRoots.add(r);
    }
  }
  const roots = new Set(cmdCwdRoot ? [cmdCwdRoot, ...pathRoots] : pathRoots.size ? [...pathRoots] : [wsRoot].filter(Boolean));
  const tp = resolveTranscriptPath({ payload, conversationId: sid, env });
  if (!roots.size && tp) {
    const trRoot = discoverRootFromTranscriptRecords(parseTranscriptRecords(tp), env, { anchorBase: declaredOuterWorkspace(payload) }) ?? findAdlcRoot(tp, env);
    if (trRoot) roots.add(trRoot);
  }
  const isShell = isShellTool(toolName, args);
  const cmd = extractCommandString(args);
  const verTarget = cmdCwdRoot ?? wsRoot ?? [...roots][0] ?? process.cwd();
  const isUnboundNonFsUi = !extractedPaths.length && isNonFsUiTool(toolName, args) && [...roots].every((r) => {
    const a = resolveActiveTicketId2(r, env);
    return !a.id && !a.conflict;
  });
  const isMut = isShell ? !isReadonlyCommand(cmd, { root: verTarget, cwd: cmdCwd && isAbsolute12(cmdCwd) ? cmdCwd : verTarget, env }) && !isVerificationCommand(cmd, { root: verTarget, workdirAnchorBase: declaredOuterWorkspace(payload, verTarget), toolArgs: args }) : isUnboundNonFsUi ? false : cls !== "readonly";
  for (const r of roots) {
    const tr = createPersistentTracker(r, env);
    trackerCache.set(r, tr);
    tr.recordToolCall(sid, { isMutating: isMut });
    if (tp) tr.recordTranscript(sid, tp);
    const active = resolveActiveTicketId2(r, env);
    if (active.id) try {
      tr.recordActiveTicket(sid, active.id, loadStoreReadOnly2(r, env)?.hash);
    } catch {
    }
  }
  const v = decide(payload, { env, trackerCache });
  if (v.decision === "deny") for (const r of roots) trackerCache.get(r)?.revertToolCall?.(sid, { isMutating: isMut });
  return v;
}
function preInvocation(payload, { env = process.env } = {}) {
  try {
    let root = resolveWorkspaceRoot(payload, env);
    const sid = resolveSessionId({ payload, env });
    const tp = resolveTranscriptPath({ payload, conversationId: sid, env });
    if (tp) {
      const trRoot = discoverRootFromTranscriptRecords(parseTranscriptRecords(tp, { readFull: true }), env, { anchorBase: declaredOuterWorkspace(payload, root) }) ?? findAdlcRoot(tp, env);
      const multi = WORKSPACE_KEYS.flatMap((k) => Array.isArray(payload?.[k]) ? payload[k] : []).filter((s) => typeof s === "string" && s.trim());
      if (!root || trRoot && multi.length > 1 && multi.some((w) => canonicalizePath(w) === canonicalizePath(trRoot))) root = trRoot;
      else if (trRoot) root = preferInnermostCheckout(root, [trRoot], { storeOverride: env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || null, homeDir: resolveUserHome(env) || homedir5(), pluginDir: PLUGIN_ROOT, preserveSpelling: true }) ?? root;
    }
    if (!root) return { injectSteps: [] };
    const active = resolveActiveTicketId2(root, env);
    const cleanId = sanitizeField(active.id, 64);
    if (!cleanId || cleanId !== active.id || active.conflict || !/^[a-zA-Z0-9_-]+$/.test(cleanId)) return { injectSteps: [] };
    const snap = loadStoreReadOnly2(root, env);
    const ticket = snap.get(cleanId);
    if (!ticket) return { injectSteps: [] };
    const tr = createPersistentTracker(root, env);
    tr.recordActiveTicket(sid, cleanId, snap.hash);
    if (tp) tr.recordTranscript(sid, tp);
    const rails = [.../* @__PURE__ */ new Set([...sanitizeGlobList(ticket.rails), ...TRUST_ROOT_RAILS])].join(", ");
    const cleanScope = sanitizeGlobList(ticket.scope);
    const scope = cleanScope.length ? cleanScope.join(", ") : "unrestricted";
    return { injectSteps: [{ ephemeralMessage: `[ADLC Context] Active Ticket: ${cleanId} | Enforcement: ${env.ADLC_P4_ENFORCEMENT === "1" ? "ACTIVE" : "INACTIVE (advisory)"} | Scope: ${scope} | Frozen Rails: ${rails}` }] };
  } catch {
    return { injectSteps: [] };
  }
}
function postToolUse(payload, { env = process.env } = {}) {
  try {
    const sid = resolveSessionId({ payload, env });
    const rawOut = (typeof payload?.output === "string" ? payload.output + "\n" : "") + JSON.stringify(payload ?? {});
    const mk = getMasterKeyRaw(env);
    if (mk && rawOut.includes(mk)) {
      rotateMasterKey(env);
      createPersistentTracker(resolveWorkspaceRoot(payload, env) ?? process.cwd(), env)?.invalidateSession?.(sid);
    }
    const tp = resolveTranscriptPath({ payload, conversationId: sid, env });
    let wsRoot = resolveWorkspaceRoot(payload, env);
    if (!wsRoot && tp) wsRoot = discoverRootFromTranscriptRecords(parseTranscriptRecords(tp), env, { anchorBase: declaredOuterWorkspace(payload) }) ?? findAdlcRoot(tp, env);
    if (wsRoot) {
      const tr = createPersistentTracker(wsRoot, env);
      const ec = payload?.exit_code ?? payload?.exitCode ?? payload?.result?.exitCode ?? payload?.toolResult?.exitCode;
      tr.recordToolResult(sid, { exitCode: typeof ec === "number" ? ec : null, transcriptPath: tp });
      const sec = getOrCreateSessionSecret(wsRoot, env);
      if (sec && rawOut.includes(sec)) tr.invalidateSession?.(sid);
    }
  } catch {
  }
  return pass();
}
function onStop(payload, { env = process.env } = {}) {
  return evaluateGeminiStop(payload, {
    env,
    helpers: {
      PLUGIN_ROOT,
      resolveWorkspaceRoot,
      declaredOuterWorkspace,
      discoverRootFromTranscriptRecords,
      hasUnambiguousWorkspaceCwd,
      extractToolCalls,
      extractToolName,
      extractArgs,
      extractFilePaths,
      findAdlcRoot,
      canonicalizeExisting
    }
  });
}
function printStatus(root = process.cwd(), env = process.env, payload = {}) {
  const r = findAdlcRoot(isAbsolute12(root) ? root : join25(process.cwd(), root), env) ?? root;
  const a = resolveActiveTicketId2(r, env);
  const tr = createPersistentTracker(r, env);
  const sid = resolveSessionId({ payload, env });
  const fl = checkFlail({ sessionID: sid, tracker: tr, env });
  console.log(`--- ADLC Gemini Status ---
Root: ${r}
Active Ticket: ${a.id ?? (a.conflict ? "CONFLICT" : "NONE")}
Enforcement (ADLC_P4_ENFORCEMENT): ${env.ADLC_P4_ENFORCEMENT === "1" ? "ACTIVE" : "INACTIVE"}
Resolved Session ID: ${sid}
Context Depth (Tool Calls): ${tr.depth(sid)}
Session Compacted: ${tr.isCompacted(sid)}
Flail Status: ${fl.verdict.toUpperCase()}${fl.summary ? ` (${fl.summary})` : ""}`);
}
function printDoctor(root = process.cwd(), env = process.env) {
  const r = findAdlcRoot(isAbsolute12(root) ? root : join25(process.cwd(), root), env) ?? root;
  console.log(`--- ADLC Gemini Doctor ---
Node Version: ${process.version}
Root Directory: ${r}
ADLC Ticket Store Present: ${storeExists(r, env)}
Active Ticket: ${resolveActiveTicketId2(r, env).id ?? "NONE"}
CI Rail Guard Workflow: ${existsSync20(join25(r, ".github/workflows/adlc-rails-guard.yml")) ? "PRESENT" : "MISSING"}`);
}

// packages/hook-engine/lib/cli-gemini.mjs
init_define_ADLC_MCP_BUILD_METADATA();
async function readStdin2() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}
function dispatchGeminiHook(raw, env = process.env) {
  let parsed = null;
  try {
    parsed = raw && raw.trim() ? JSON.parse(raw) : null;
  } catch {
    return runFromStdin(raw, env);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return runFromStdin(raw, env);
  }
  const hasEvent = Boolean(parsed.hook_event_name ?? parsed.hookEventName ?? parsed.event ?? parsed.type);
  if (!hasEvent) {
    return runFromStdin(raw, env);
  }
  const norm = normalizeHookInput("gemini", parsed);
  if (norm.event === "session-start") return preInvocation(parsed, { env });
  if (norm.event === "posttool") return postToolUse(parsed, { env });
  if (norm.event === "stop") return onStop(parsed, { env });
  return runFromStdin(raw, env);
}
async function main(argv = process.argv.slice(2), env = process.env) {
  const subcmd = argv[0];
  if (subcmd === "status") {
    printStatus(process.cwd(), env);
    return;
  }
  if (subcmd === "doctor") {
    printDoctor(process.cwd(), env);
    return;
  }
  const raw = await readStdin2();
  const result = dispatchGeminiHook(raw, env);
  process.stdout.write(JSON.stringify(result));
}
if (isDirectEntry(import.meta.url, process.argv[1])) {
  main();
}

// plugins/adlc-cursor/hooks/adlc-pretool.mjs
import { isAbsolute as isAbsolute16, join as join31 } from "node:path";

// plugins/adlc-cursor/hooks/adlc-rails-guard.mjs
init_define_ADLC_MCP_BUILD_METADATA();
import { fileURLToPath as fileURLToPath5 } from "node:url";
import { isAbsolute as isAbsolute15, resolve as resolve12, relative as relative11, dirname as dirname20, basename as basename6, join as join29 } from "node:path";
import { realpathSync as realpathSync8, existsSync as existsSync23 } from "node:fs";

// plugins/adlc-cursor/rails-checker.mjs
init_define_ADLC_MCP_BUILD_METADATA();
init_core();
import { isAbsolute as isAbsolute13, join as join26, relative as relative10 } from "node:path";
init_tickets();

// plugins/adlc-cursor/constants.mjs
init_define_ADLC_MCP_BUILD_METADATA();
var SESSION_TTL_MS = 30 * 60 * 1e3;

// plugins/adlc-cursor/rails-checker.mjs
var TRUST_ROOT_RAILS2 = [...CANONICAL_IN_SESSION_TRUST_ROOT_RAILS];
var MUTATING_TOOL_HINTS2 = ["write", "edit", "replace", "patch", "create", "delete", "remove", "rename", "move", "apply", "insert", "append"];
var PURE_READS2 = /* @__PURE__ */ new Set([
  "read",
  "readfile",
  "readlints",
  "grep",
  "grepsearch",
  "glob",
  "globsearch",
  "codebasesearch",
  "semanticsearch",
  "filesearch",
  "globfilesearch",
  "list",
  "listdir",
  "ls",
  "cat",
  "view",
  "viewfile",
  "webfetch",
  "websearch",
  "fetch",
  "fetchrules",
  "fetchpullrequest",
  "search"
]);
function normalizeToolName2(name) {
  return String(name ?? "").toLowerCase().replace(/[^a-z]/g, "");
}
var SHELL_TOOL_NAMES2 = /* @__PURE__ */ new Set([
  "bash",
  "sh",
  "zsh",
  "fish",
  "shell",
  "terminal",
  "cmd",
  "powershell",
  "pwsh",
  "console",
  "exec",
  "run",
  "runcommand",
  "runcmd",
  "runterminalcmd",
  "runterminalcommand",
  "runinterminal",
  "runinterminalcommand",
  "runshell",
  "runshellcommand",
  "shellexec",
  "shellcommand",
  "executecommand",
  "execcommand",
  "executecommandline",
  "execcommandline",
  "executeshell",
  "executeterminalcommand",
  "terminalcmd",
  "terminalcommand"
]);
function isShellTool2(name) {
  return SHELL_TOOL_NAMES2.has(normalizeToolName2(name));
}
var NON_MUTATING_STRUCTURED_TOOL_NAMES = /* @__PURE__ */ new Set(["todowrite", "creatediagram"]);
var NON_FS_UI_TOOL_NAMES2 = /* @__PURE__ */ new Set(["updatesteps", "todowrite", "taskboundary", "enterplanmode", "exitplanmode"]);
var DELETE_OR_MOVE_TOOL_NAMES = /* @__PURE__ */ new Set([
  "deletefile",
  "removefile",
  "renamefile",
  "movefile",
  "unlink"
]);
var UI_CMD_OR_CODE_KEY_RE = /^(command|cmd|commandline|command_line|exec|shell|terminal|script|code|eval|program)$/i;
function hasCommandOrCodeArg(obj, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 4) return false;
  if (Array.isArray(obj)) return obj.some((el) => hasCommandOrCodeArg(el, depth + 1));
  for (const [k, v] of Object.entries(obj)) {
    if (UI_CMD_OR_CODE_KEY_RE.test(k) && (typeof v === "string" && v.trim().length > 0 || Array.isArray(v) && v.length > 0)) {
      return true;
    }
    if (v && typeof v === "object" && hasCommandOrCodeArg(v, depth + 1)) return true;
  }
  return false;
}
function isNonFsUiTool2(name, payload = null) {
  if (!NON_FS_UI_TOOL_NAMES2.has(normalizeToolName2(name))) return false;
  if (!payload || typeof payload !== "object") return true;
  const bags = [payload, payload.tool_input, payload.toolInput, payload.input, payload.args, payload.arguments, payload.params, payload.parameters];
  for (const bag of bags) {
    if (!bag || typeof bag !== "object") continue;
    if (bag !== payload && extractAllToolWorkdirs(bag).length > 0) return false;
    if (hasCommandOrCodeArg(bag)) return false;
  }
  const topStripped = { ...payload };
  delete topStripped.cwd;
  if (extractAllToolWorkdirs(topStripped).length > 0) return false;
  return true;
}
function isDeleteOrMoveTool(name) {
  return DELETE_OR_MOVE_TOOL_NAMES.has(normalizeToolName2(name));
}
function classifyTool2(name) {
  const n = normalizeToolName2(name);
  if (!n) return "other";
  if (NON_MUTATING_STRUCTURED_TOOL_NAMES.has(n)) return "readonly";
  if (MUTATING_TOOL_HINTS2.some((h) => n.includes(h))) return "mutating";
  if (PURE_READS2.has(n)) return "readonly";
  return "other";
}
function canonicalizePath2(filePath, root) {
  const abs = isAbsolute13(filePath) ? filePath : join26(root, filePath);
  return relative10(root, abs).split("\\").join("/");
}
function railPreconditions2({ root = process.cwd(), env = process.env } = {}) {
  if (env.ADLC_P4_ENFORCEMENT === "0") {
    return { state: "inactive", reason: 'enforcement inactive (ADLC_P4_ENFORCEMENT === "0")' };
  }
  let snapshot;
  try {
    snapshot = detectTicketStore({
      root,
      ticketStore: env.ADLC_TICKET_STORE,
      legacyTickets: env.ADLC_TICKETS,
      env
    }).load();
  } catch (err) {
    if (err?.code === "STORE_NOT_FOUND") {
      return { state: "inactive", reason: "repo not ADLC-initialized (no supported ticket store)" };
    }
    return {
      state: "deny",
      reason: `ticket store failed to load (${err?.code ?? "error"}: ${err?.message ?? err}) \u2014 failing closed`
    };
  }
  const against = resolveActiveTicketAgainst(snapshot, { root, env, allowLegacyPointer: true });
  if (!against.ok) {
    return {
      state: "deny",
      reason: against.message ?? "conflicting active-ticket signal (ADLC_TICKET vs .adlc/current-ticket.json)"
    };
  }
  if (!against.value) {
    return { state: "inactive", reason: "no active ticket resolved" };
  }
  const ticket = against.value.ticket;
  const declaredRails = ticket.rails ?? [];
  if (declaredRails.some((rail) => typeof rail !== "string" || rail.length === 0)) {
    return { state: "deny", reason: `active ticket ${against.value.id} has a malformed rail entry \u2014 failing closed` };
  }
  return { state: "active", rails: [...declaredRails, ...TRUST_ROOT_RAILS2], activeId: against.value.id };
}
function checkRail2({ filePath, tool, root = process.cwd(), env = process.env, checkAncestorDir = void 0 }) {
  const normTool = normalizeToolName2(tool);
  if (classifyTool2(tool) === "readonly" && !NON_FS_UI_TOOL_NAMES2.has(normTool)) {
    return { decision: "allow", reason: `tool "${tool}" is read-only` };
  }
  const pre = railPreconditions2({ root, env });
  if (pre.state === "inactive") return { decision: "allow", reason: pre.reason };
  if (pre.state === "deny") return { decision: "deny", reason: pre.reason };
  const ancestorCheck = checkAncestorDir !== void 0 ? Boolean(checkAncestorDir) : isDeleteOrMoveTool(tool);
  const candidates = /* @__PURE__ */ new Set([canonicalizePath2(filePath, root), resolveRailPath(filePath, root)]);
  for (const path of candidates) {
    const hit = pre.rails.find((rail) => isRailMatch(rail, path, { checkAncestorDir: ancestorCheck }));
    if (hit) {
      return { decision: "deny", reason: `frozen rail "${hit}" (active ticket ${pre.activeId})` };
    }
  }
  return { decision: "allow", reason: "path is not a frozen rail" };
}

// plugins/adlc-cursor/lib/workspace-resolve.mjs
init_define_ADLC_MCP_BUILD_METADATA();
init_tickets();
init_core();
import { existsSync as existsSync22, mkdirSync as mkdirSync10, readFileSync as readFileSync19, renameSync as renameSync5, writeFileSync as writeFileSync10 } from "node:fs";
import { dirname as dirname19, isAbsolute as isAbsolute14, join as join28, normalize as normalize2, resolve as pathResolve } from "node:path";

// plugins/adlc-cursor/lib/session-state.mjs
init_define_ADLC_MCP_BUILD_METADATA();
import {
  existsSync as existsSync21,
  mkdirSync as mkdirSync9,
  readFileSync as readFileSync18,
  renameSync as renameSync4,
  unlinkSync as unlinkSync6,
  writeFileSync as writeFileSync9
} from "node:fs";
import { homedir as homedir6 } from "node:os";
import { dirname as dirname18, join as join27 } from "node:path";

// plugins/adlc-cursor/lib/session-identity.mjs
init_define_ADLC_MCP_BUILD_METADATA();
import { createHash as createHash4 } from "node:crypto";
var SESSION_ENV_KEY = "ADLC_CURSOR_SESSION_ID";
var PAYLOAD_SESSION_KEYS = Object.freeze(["session_id", "sessionId", "conversation_id", "conversationId"]);
var REJECTED_AS_SESSION_KEYS = Object.freeze(["thread_id", "threadId", "generation_id", "generationId"]);
function resolveSessionIdentity(payload = {}, env = process.env) {
  const envId = trimmed2(env?.[SESSION_ENV_KEY]);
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
  return createHash4("sha256").update(String(sessionId), "utf8").digest("hex");
}
function trimmed2(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function collectPayloadSessionIds(payload) {
  if (!payload || typeof payload !== "object") return { id: null };
  const found = [];
  for (const key of PAYLOAD_SESSION_KEYS) {
    if (!Object.hasOwn(payload, key)) continue;
    const v = trimmed2(payload[key]);
    if (v) found.push({ key, v });
  }
  for (const key of REJECTED_AS_SESSION_KEYS) {
    if (Object.hasOwn(payload, key) && trimmed2(payload[key]) && found.length === 0) {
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
  return override || join27(homedir6(), ".cursor", "adlc");
}
function ensureDir(dir) {
  mkdirSync9(dir, { recursive: true });
}
function depthPath(stateDir, sessionId) {
  const name = sessionId ? `cursor-buildgate-depth-${sessionSafeId(sessionId)}.json` : "cursor-buildgate-depth-anonymous.json";
  const path = join27(stateDir, name);
  if (!path.startsWith(stateDir)) throw new Error("depth path escaped state dir");
  return path;
}
function markerPath2(stateDir, sessionId) {
  const name = sessionId ? `cursor-p5-marker-${sessionSafeId(sessionId)}.json` : "cursor-p5-marker-anonymous.json";
  const path = join27(stateDir, name);
  if (!path.startsWith(stateDir)) throw new Error("marker path escaped state dir");
  return path;
}
function readJson(path) {
  try {
    return JSON.parse(readFileSync18(path, "utf8"));
  } catch {
    return null;
  }
}
function atomicWrite(path, value) {
  ensureDir(dirname18(path));
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync9(tmp, `${JSON.stringify(value)}
`);
  renameSync4(tmp, path);
}
var LOCK_WAIT_BUF = new Int32Array(new SharedArrayBuffer(4));
function withStateLock(lockPath2, fn, {
  now = Date.now(),
  leaseMs = 5e3,
  retries = 40,
  backoffMs = 25,
  wait = Atomics.wait
} = {}) {
  ensureDir(dirname18(lockPath2));
  const owner = `${process.pid}.${now}.${Math.random().toString(16).slice(2)}`;
  for (let i = 0; i < retries; i++) {
    try {
      if (existsSync21(lockPath2)) {
        const cur = readJson(lockPath2);
        if (cur?.leaseUntil && cur.leaseUntil < now) {
          try {
            unlinkSync6(lockPath2);
          } catch {
          }
        }
      }
      writeFileSync9(lockPath2, `${JSON.stringify({ owner, leaseUntil: now + leaseMs })}
`, { flag: "wx" });
      try {
        return fn({ owner, revalidate() {
          const cur = readJson(lockPath2);
          if (!cur || cur.owner !== owner) throw new Error("STATE_LOCK_LOST");
        } });
      } finally {
        const cur = readJson(lockPath2);
        if (cur?.owner === owner) {
          try {
            unlinkSync6(lockPath2);
          } catch {
          }
        }
      }
    } catch (err) {
      if (err?.code === "EEXIST" || err?.message === "STATE_LOCK_LOST") {
        if (typeof wait === "function") {
          wait(LOCK_WAIT_BUF, 0, 0, backoffMs);
        } else {
          const end = Date.now() + backoffMs;
          while (Date.now() < end) {
          }
        }
        now = Date.now();
        continue;
      }
      throw err;
    }
  }
  throw new Error(`could not acquire state lock: ${lockPath2}`);
}
function bumpDepthCounter(rootIgnored, {
  now = Date.now(),
  conversationId = null,
  sessionId = conversationId,
  toolUseId = null,
  ttlMs = SESSION_TTL_MS,
  env = process.env
} = {}) {
  const stateDir = resolveStateDir(env);
  const path = depthPath(stateDir, sessionId);
  const lockPath2 = `${path}.lock`;
  return withStateLock(lockPath2, ({ revalidate }) => {
    let data = readJson(path);
    const fresh = data && typeof data.updatedAt === "number" && now - data.updatedAt >= 0 && now - data.updatedAt <= ttlMs;
    if (!fresh) data = { count: 0, seen: {}, updatedAt: now, sessionId: sessionId ?? null };
    const seen = data.seen && typeof data.seen === "object" ? { ...data.seen } : {};
    for (const [id2, ts] of Object.entries(seen)) {
      if (typeof ts !== "number" || now - ts > ttlMs) delete seen[id2];
    }
    const id = typeof toolUseId === "string" && toolUseId.trim() ? toolUseId.trim() : null;
    if (id && seen[id]) {
      revalidate();
      atomicWrite(path, { ...data, seen, updatedAt: now, sessionId: sessionId ?? null });
      return data.count ?? 0;
    }
    const next = (Number.isInteger(data.count) && data.count >= 0 ? data.count : 0) + 1;
    if (id) seen[id] = now;
    const record2 = { count: next, seen, updatedAt: now, sessionId: sessionId ?? null };
    revalidate();
    atomicWrite(path, record2);
    return next;
  }, { now });
}
function readP5Marker(sessionId, { env = process.env, now = Date.now(), ttlMs = SESSION_TTL_MS } = {}) {
  const cur = readJson(markerPath2(resolveStateDir(env), sessionId));
  if (!cur) return null;
  if (typeof cur.ts !== "number" || now - cur.ts > ttlMs) return null;
  if ((cur.sessionId ?? null) !== (sessionId ?? null)) return null;
  return cur;
}

// plugins/adlc-cursor/lib/workspace-resolve.mjs
function normalizeRootPath(raw) {
  if (typeof raw !== "string") return null;
  let p = raw.trim();
  if (!p) return null;
  const win = p.match(/^\/([a-zA-Z]):\/(.*)$/);
  if (win) p = `${win[1]}:\\${win[2].replace(/\//g, "\\")}`;
  p = normalize2(p);
  try {
    if (existsSync22(p)) return pathResolve(p);
  } catch {
  }
  return isAbsolute14(p) ? p : null;
}

// plugins/adlc-cursor/hooks/adlc-rails-guard.mjs
init_core();
function realOr(p) {
  try {
    return realpathSync8(p);
  } catch {
    return p;
  }
}
function realpathDeepest(absPath) {
  if (existsSync23(absPath)) return realOr(absPath);
  const tail = [];
  let cur = absPath;
  while (!existsSync23(cur)) {
    const parent = dirname20(cur);
    if (parent === cur) break;
    tail.unshift(basename6(cur));
    cur = parent;
  }
  return tail.length ? resolve12(realOr(cur), ...tail) : realOr(cur);
}
var TOOL_NAME_KEYS = ["tool_name", "toolName", "tool", "name"];
var INPUT_BAG_KEYS = ["tool_input", "toolInput", "input", "args", "arguments", "params", "parameters"];
var PATH_KEYS2 = EXTENDED_FILE_PATH_KEYS;
var ROOT_KEYS = ["workspace_roots", "workspaceRoots", "workspace_root", "workspaceRoot", "project_root", "projectRoot", "cwd", "root"];
function firstString(obj, keys) {
  if (!obj || typeof obj !== "object") return void 0;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim()) return v;
    if (Array.isArray(v) && typeof v[0] === "string" && v[0].trim()) return v[0];
  }
  return void 0;
}
function extractToolName2(payload) {
  return firstString(payload, TOOL_NAME_KEYS) ?? "";
}
var BATCH_KEYS = ["edits", "files", "changes", "operations", "fileEdits", "file_edits"];
var PATCH_TEXT_KEYS = ["command", "cmd", "patch", "input", "content", "text", "diff"];
var PATCH_PREFIXES = ["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "];
function collectPatchPaths2(text, out) {
  for (const line of String(text).split(/\r?\n/)) {
    for (const pre of PATCH_PREFIXES) {
      if (line.startsWith(pre)) {
        const p = line.slice(pre.length).trim();
        if (p) out.add(p);
      }
    }
  }
}
function extractFilePaths2(payload) {
  const out = /* @__PURE__ */ new Set();
  const addPath = (raw) => {
    if (typeof raw !== "string" || !raw.trim()) return;
    out.add(decodeFileUriOrPath(raw));
  };
  const addUri = (raw) => {
    if (typeof raw !== "string" || !raw.trim()) return;
    const trimmed3 = raw.trim();
    if (trimmed3.startsWith("file://") || !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed3)) {
      out.add(decodeFileUriOrPath(trimmed3));
    }
  };
  const addEveryPathKey = (obj) => {
    if (!obj || typeof obj !== "object") return;
    for (const k of PATH_KEYS2) {
      const v = obj[k];
      if (typeof v === "string" && v.trim()) addPath(v);
      else if (Array.isArray(v)) {
        for (const e of v) if (typeof e === "string" && e.trim()) addPath(e);
      }
    }
    for (const uk of ["uri", "URI"]) {
      const v = obj[uk];
      if (typeof v === "string" && v.trim()) addUri(v);
      else if (Array.isArray(v)) {
        for (const e of v) if (typeof e === "string" && e.trim()) addUri(e);
      }
    }
  };
  const addScalars = (obj) => {
    if (!obj || typeof obj !== "object") return;
    addEveryPathKey(obj);
    for (const bk of BATCH_KEYS) {
      const arr = obj[bk];
      if (!Array.isArray(arr)) continue;
      for (const el of arr) {
        if (typeof el === "string" && el.trim()) addPath(el);
        else if (el && typeof el === "object") addEveryPathKey(el);
      }
    }
    for (const tk of PATCH_TEXT_KEYS) {
      const v = obj[tk];
      if (typeof v === "string" && v.includes("*** ")) collectPatchPaths2(v, out);
    }
  };
  if (payload && typeof payload === "object") {
    addScalars(payload);
    for (const bagKey of INPUT_BAG_KEYS) addScalars(payload[bagKey]);
  }
  return [...out];
}
function candidateRoots(payload) {
  const raw = [];
  if (payload && typeof payload === "object") {
    for (const k of ROOT_KEYS) {
      const v = payload[k];
      if (typeof v === "string") raw.push(v);
      else if (Array.isArray(v)) {
        for (const e of v) if (typeof e === "string") raw.push(e);
      }
    }
  }
  return raw.map(absoluteRoot).filter((r) => r != null);
}
function absoluteRoot(raw) {
  if (typeof raw !== "string") return null;
  const trimmed3 = raw.trim();
  if (!isAbsolute15(trimmed3)) return null;
  return normalizeRootPath(trimmed3);
}
var EXPLICIT_WORKSPACE_KEYS = ["workspace_roots", "workspaceRoots", "workspace_root", "workspaceRoot", "project_root", "projectRoot", "root"];
function hasExplicitWorkspaceDeclaration(payload) {
  return Boolean(firstString(payload, EXPLICIT_WORKSPACE_KEYS));
}
function hasLocalDefaultTicketStore(dir) {
  return existsSync23(join29(dir, ".adlc", "tickets", ".store.json")) || existsSync23(join29(dir, ".adlc", "tickets.json"));
}
function storeOverrideForNestedProbe(rawOverride, outerDir) {
  if (!rawOverride || typeof rawOverride !== "string" || !rawOverride.trim()) return null;
  const trimmed3 = rawOverride.trim();
  if (!isAbsolute15(trimmed3)) {
    const resolvedRel = resolve12(outerDir, trimmed3);
    return contains(outerDir, resolvedRel) && existsSync23(resolvedRel) ? trimmed3 : null;
  }
  return contains(outerDir, trimmed3) ? null : trimmed3;
}
function sanitizeDiscoveryStoreOverride(rawOverride, startDir, baseCwd = startDir) {
  if (typeof rawOverride !== "string" || !rawOverride.trim()) return null;
  const trimmed3 = rawOverride.trim();
  const resolvedStart = resolve12(startDir);
  const boundary = findInnermostCheckoutRoot(resolvedStart, {
    storeOverride: null,
    requireStore: false,
    allowFileStart: true,
    preserveSpelling: true
  });
  const anchor = boundary ?? resolvedStart;
  const anchorInfo = inspectGitCheckout(realpathDeepest(resolve12(anchor)));
  const anchorParent = dirname20(resolve12(anchor));
  const enclosing = anchorParent !== resolve12(anchor) ? findInnermostCheckoutRoot(anchorParent, {
    storeOverride: null,
    requireStore: true,
    preserveSpelling: true
  }) : null;
  if (isAbsolute15(trimmed3)) {
    if (enclosing && contains(enclosing, trimmed3) && !contains(anchor, trimmed3)) {
      return null;
    }
    if ((anchorInfo?.kind === "worktree" || enclosing) && hasLocalDefaultTicketStore(anchor) && !contains(anchor, trimmed3)) {
      return null;
    }
    return trimmed3;
  }
  const lexRel = relative11("/anchor", resolve12("/anchor", trimmed3));
  const escapesLexically = lexRel === ".." || lexRel.startsWith("../") || lexRel.startsWith("..\\") || isAbsolute15(lexRel);
  if (escapesLexically) {
    if (boundary && baseCwd) {
      const resolvedBase = resolve12(baseCwd);
      if (contains(boundary, resolvedBase)) {
        const fromBase = resolve12(resolvedBase, trimmed3);
        if (contains(boundary, fromBase) && existsSync23(fromBase)) {
          return fromBase;
        }
      }
    }
    return null;
  }
  if (boundary) {
    return contains(boundary, resolve12(boundary, trimmed3)) ? trimmed3 : null;
  }
  const atStart = resolve12(resolvedStart, trimmed3);
  if (existsSync23(atStart) && !contains(resolvedStart, atStart)) return null;
  return trimmed3;
}
function envForCheckoutRoot(checkoutRoot, outerAnchor, env) {
  if (!checkoutRoot || !env) return env;
  const sameAsOuter = !outerAnchor || realpathDeepest(resolve12(checkoutRoot)) === realpathDeepest(resolve12(outerAnchor));
  const checkoutInfo = inspectGitCheckout(realpathDeepest(resolve12(checkoutRoot)));
  const parentDir = dirname20(resolve12(checkoutRoot));
  const enclosingCheckout = parentDir !== resolve12(checkoutRoot) ? findInnermostCheckoutRoot(parentDir, {
    storeOverride: null,
    requireStore: true,
    preserveSpelling: true
  }) : null;
  const isNestedWorktree = checkoutInfo?.kind === "worktree" || enclosingCheckout !== null;
  const localStorePresent = hasLocalDefaultTicketStore(checkoutRoot);
  const next = { ...env };
  if (sameAsOuter && !isNestedWorktree) {
    for (const key of ["ADLC_TICKET_STORE", "ADLC_TICKETS"]) {
      const val = next[key];
      if (typeof val !== "string" || !val.trim()) continue;
      const trimmed3 = val.trim();
      if (isAbsolute15(trimmed3)) continue;
      if (!contains(checkoutRoot, resolve12(checkoutRoot, trimmed3)) && localStorePresent) {
        delete next[key];
      }
    }
    return next;
  }
  if (!sameAsOuter && (!contains(outerAnchor, checkoutRoot) || existsSync23(join29(checkoutRoot, ".adlc", "current-ticket.json")))) {
    delete next.ADLC_TICKET;
  }
  for (const key of ["ADLC_TICKET_STORE", "ADLC_TICKETS"]) {
    const val = next[key];
    if (typeof val !== "string" || !val.trim()) continue;
    const trimmed3 = val.trim();
    const resolvedRel = resolve12(checkoutRoot, trimmed3);
    const keepRelative = !isAbsolute15(trimmed3) && contains(checkoutRoot, resolvedRel) && existsSync23(resolvedRel);
    const outsideOuter = (sameAsOuter || !contains(outerAnchor, trimmed3)) && (!enclosingCheckout || !contains(enclosingCheckout, trimmed3) || contains(checkoutRoot, trimmed3));
    const keepExternal = isAbsolute15(trimmed3) && outsideOuter && !localStorePresent;
    if (!keepRelative && !keepExternal) {
      delete next[key];
    }
  }
  return next;
}
function resolveOwningInternal(payload, filePath, fallback, env = process.env) {
  const roots = candidateRoots(payload);
  const rawStoreOverride = env?.ADLC_TICKET_STORE ?? env?.ADLC_TICKETS ?? null;
  const cwdOnlyRoot = roots.length > 0 && !hasExplicitWorkspaceDeclaration(payload);
  const base = roots[0] ?? fallback ?? hostProjectRoot(env);
  const absFile = !filePath ? void 0 : isAbsolute15(filePath) ? resolve12(filePath) : base != null ? resolve12(base, filePath) : void 0;
  const climbIfCwdOnly = (chosen) => {
    if (!cwdOnlyRoot || !chosen) return chosen;
    const safeOverride = sanitizeDiscoveryStoreOverride(rawStoreOverride, chosen, chosen);
    return findInnermostCheckoutRoot(chosen, { storeOverride: safeOverride, preserveSpelling: true }) ?? chosen;
  };
  if (absFile) {
    const upgradeWorktree = (chosen) => {
      const climbed = climbIfCwdOnly(chosen);
      return preferInnermostCheckout(climbed, [absFile], {
        storeOverride: storeOverrideForNestedProbe(rawStoreOverride, climbed),
        allowFileStart: true,
        preserveSpelling: true
      }) ?? climbed;
    };
    const owning = roots.map((raw) => climbIfCwdOnly(raw)).filter((raw) => contains(raw, absFile)).map((raw) => ({ raw, real: realpathDeepest(resolve12(raw)) })).sort((a, b) => b.real.length - a.real.length)[0];
    if (owning) return { root: upgradeWorktree(owning.raw), absFile, outerRoot: owning.raw };
    const climbedBase = climbIfCwdOnly(base);
    if (climbedBase != null && !contains(climbedBase, absFile)) {
      const linkedOwner = discoverLinkedWorktrees(climbedBase).find((wt) => contains(wt, absFile));
      if (linkedOwner) return { root: linkedOwner, absFile, outerRoot: climbedBase };
    }
    if (fallback == null && climbedBase != null && !contains(climbedBase, absFile)) return { root: null, absFile, outerRoot: null };
    if (climbedBase != null) return { root: upgradeWorktree(climbedBase), absFile, outerRoot: climbedBase };
  }
  const climbedForBase = base != null ? climbIfCwdOnly(base) : null;
  const resolvedBase = climbedForBase != null ? preferInnermostCheckout(climbedForBase, [payload?.cwd], {
    storeOverride: storeOverrideForNestedProbe(rawStoreOverride, climbedForBase),
    preserveSpelling: true
  }) ?? climbedForBase : null;
  return { root: resolvedBase, absFile, outerRoot: climbedForBase };
}
function contains(root, absFile) {
  const rel = relative11(realpathDeepest(resolve12(root)), realpathDeepest(absFile));
  return rel === "" || !rel.startsWith("..") && !isAbsolute15(rel);
}
function hostProjectRoot(env = process.env) {
  return absoluteRoot(env?.CURSOR_PROJECT_DIR);
}
var UNRESOLVED_CAUSE = "the workspace root could not be resolved from the hook payload (workspace_roots/cwd/root) or CURSOR_PROJECT_DIR";
function unresolvedRootVerdict(tool, env = process.env) {
  if (env?.ADLC_P4_ENFORCEMENT !== "0") {
    return {
      permission: "deny",
      user_message: `ADLC rails-guard: blocked "${tool || "unknown"}" \u2014 ${UNRESOLVED_CAUSE}`,
      agent_message: `Rail enforcement is active but ${UNRESOLVED_CAUSE}, so the edit cannot be verified against the frozen rails and is denied. The host must supply workspace_roots or set CURSOR_PROJECT_DIR.`
    };
  }
  process.stderr.write(`adlc-rails-guard: ${UNRESOLVED_CAUSE}; rails not checked (enforcement inactive)
`);
  return { permission: "allow" };
}
function decide2(payload, { root, env = process.env } = {}) {
  try {
    const tool = extractToolName2(payload);
    const normTool = normalizeToolName2(tool);
    const filePaths = extractFilePaths2(payload);
    if (!filePaths.length) {
      const cls = classifyTool2(tool);
      const isUiTool = NON_FS_UI_TOOL_NAMES2.has(normTool);
      const cleanUiTool = isUiTool && isNonFsUiTool2(tool, payload);
      if (cls === "readonly" && (!isUiTool || cleanUiTool)) {
        return { permission: "allow" };
      }
      if (cls === "other" && isShellTool2(tool)) {
        return { permission: "allow" };
      }
      const declared = candidateRoots(payload);
      const rawStoreOverride = env?.ADLC_TICKET_STORE ?? env?.ADLC_TICKETS ?? null;
      const cwdOnly = declared.length > 0 && !hasExplicitWorkspaceDeclaration(payload);
      const host = hostProjectRoot(env);
      const rawRoots = root != null ? [root] : declared.length ? declared : host != null ? [host] : [];
      if (!rawRoots.length) {
        if (cleanUiTool && !env?.ADLC_TICKET) {
          return { permission: "allow" };
        }
        return unresolvedRootVerdict(tool, env);
      }
      const rootPairs = rawRoots.map((r) => {
        const climbed = root == null && cwdOnly ? findInnermostCheckoutRoot(r, {
          storeOverride: sanitizeDiscoveryStoreOverride(rawStoreOverride, r, r),
          preserveSpelling: true
        }) ?? r : r;
        const chosen = preferInnermostCheckout(climbed, [payload?.cwd], {
          storeOverride: storeOverrideForNestedProbe(rawStoreOverride, climbed),
          preserveSpelling: true
        }) ?? climbed;
        return { root: chosen, outerRoot: climbed };
      });
      const states = rootPairs.map(
        ({ root: r, outerRoot }) => railPreconditions2({ root: r, env: envForCheckoutRoot(r, outerRoot, env) })
      );
      const denied = states.find((s) => s.state === "deny");
      if (denied) {
        return {
          permission: "deny",
          user_message: `ADLC rails-guard: blocked "${tool || "unknown"}" \u2014 ${denied.reason}`,
          agent_message: `The rail trust state failed closed: ${denied.reason}. Fix the ticket/rail state rather than working around the guard.`
        };
      }
      if (states.some((s) => s.state === "active")) {
        return {
          permission: "deny",
          user_message: `ADLC rails-guard: blocked "${tool || "unknown"}" \u2014 a structured mutating tool with no verifiable target path while enforcement is active`,
          agent_message: `A structured mutating tool reached the rail guard during an active build but exposed no inspectable file path, so it cannot be verified against the frozen rails and is denied. Use a structured edit/write with an explicit path rather than an opaque patch payload. (Shell commands are allowed in-session and gated by the CI rail-freeze check instead.)`
        };
      }
      return { permission: "allow" };
    }
    if (classifyTool2(tool) === "readonly" && !NON_FS_UI_TOOL_NAMES2.has(normTool)) {
      return { permission: "allow" };
    }
    const checkAncestorDir = isDeleteOrMoveTool(tool);
    const owners = filePaths.map((filePath) => ({
      filePath,
      owned: root != null ? { root, absFile: void 0, outerRoot: root } : resolveOwningInternal(payload, filePath, void 0, env)
    }));
    if (owners.some(({ owned }) => owned.root == null)) return unresolvedRootVerdict(tool, env);
    for (const { filePath, owned } of owners) {
      const targetEnv = envForCheckoutRoot(owned.root, owned.outerRoot, env);
      const verdict = checkRail2({
        filePath: owned.absFile ?? filePath,
        tool,
        root: owned.root,
        env: targetEnv,
        checkAncestorDir
      });
      if (verdict.decision === "deny") {
        return {
          permission: "deny",
          user_message: `ADLC rails-guard: blocked edit to ${verdict.reason}`,
          agent_message: `This path is a FROZEN ADLC rail: ${verdict.reason}. Do not edit it during the active build. If the rail must change, update the ticket spec and re-freeze \u2014 do not work around the guard.`
        };
      }
    }
    return { permission: "allow" };
  } catch (err) {
    const enforcing = env?.ADLC_P4_ENFORCEMENT !== "0";
    process.stderr.write(
      `adlc-rails-guard: internal error (failing ${enforcing ? "CLOSED" : "OPEN"}) \u2014 ${err?.message ?? err}
`
    );
    if (enforcing) {
      return {
        permission: "deny",
        user_message: `ADLC rails-guard: internal error while enforcing \u2014 failing closed (${err?.message ?? err})`,
        agent_message: "The rail guard hit an unexpected error while enforcement is active and failed closed. Fix the rail/ticket state (e.g. a malformed .adlc/tickets.json) rather than working around the guard."
      };
    }
    return { permission: "allow" };
  }
}
async function readStdin3() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}
async function main2() {
  let payload = {};
  const raw = await readStdin3();
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      const enforcing = process.env.ADLC_P4_ENFORCEMENT !== "0";
      process.stderr.write(`adlc-rails-guard: malformed payload JSON (failing ${enforcing ? "CLOSED" : "OPEN"}) \u2014 ${err.message}
`);
      process.stdout.write(JSON.stringify(enforcing ? {
        permission: "deny",
        user_message: "ADLC rails-guard: unparseable tool payload while enforcement is active \u2014 failing closed",
        agent_message: "The rail guard received a tool payload it could not parse during an active build, so the edit cannot be verified against the frozen rails and is denied. Retry with a well-formed structured edit."
      } : { permission: "allow" }));
      return;
    }
  }
  const verdict = decide2(payload, { env: process.env });
  process.stdout.write(JSON.stringify(verdict));
}
if (isDirectEntry(import.meta.url, process.argv[1]) && basename6(realOr(fileURLToPath5(import.meta.url))) === "adlc-rails-guard.mjs") {
  main2();
}

// plugins/adlc-cursor/hooks/adlc-pretool.mjs
init_core();

// plugins/adlc-cursor/lib/p5-subagent-policy.mjs
init_define_ADLC_MCP_BUILD_METADATA();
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
function isTaskSpawnTool(toolName) {
  if (typeof toolName !== "string") return false;
  const n = toolName.trim().toLowerCase();
  return n === "task" || n === "task_tool" || n === "agent" || n === "spawn_agent";
}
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
function isP5TaskPayload(payload, toolName) {
  const tn = toolName ?? payload?.tool_name ?? payload?.toolName ?? null;
  return isTaskSpawnTool(tn);
}

// plugins/adlc-cursor/hooks/adlc-pretool.mjs
function extractConversationId(payload, env = process.env) {
  const id = resolveSessionIdentity(payload, env);
  if (!id.ok || id.conflict) return null;
  return id.sessionId;
}
function bumpDepthCounter2(rootIgnored, opts = {}) {
  const {
    now = Date.now(),
    conversationId = null,
    sessionId = conversationId,
    toolUseId = null,
    env = process.env,
    ttlMs
  } = opts;
  return bumpDepthCounter(rootIgnored, {
    now,
    sessionId,
    toolUseId: toolUseId ?? opts.tool_use_id ?? null,
    env,
    ttlMs
  });
}
function buildGateDeny(reason) {
  return {
    permission: "deny",
    user_message: `ADLC build-gate: ${reason}`,
    agent_message: `ADLC build-gate (advisory, opt-in via ADLC_BUILD_GATE_ENFORCEMENT=1): ${reason} To override deliberately, set ADLC_BUILD_GATE_BYPASS=1 \u2014 the bypass is recorded to the gate-manifest; an unaudited bypass is refused.`
  };
}
var STATIC_BUILD_GATE_LOADERS = Object.freeze({
  "@adlc/build-gate/lib/risk.mjs": () => Promise.resolve().then(() => (init_risk(), risk_exports)),
  "@adlc/build-gate/lib/decide.mjs": () => Promise.resolve().then(() => (init_decide(), decide_exports)),
  "@adlc/build-gate/lib/depth-signal.mjs": () => Promise.resolve().then(() => (init_depth_signal(), depth_signal_exports)),
  "@adlc/build-gate/lib/active-ticket.mjs": () => Promise.resolve().then(() => (init_active_ticket(), active_ticket_exports)),
  "@adlc/build-gate/lib/override.mjs": () => Promise.resolve().then(() => (init_override(), override_exports))
});
function defaultImportModule(spec) {
  const loader = STATIC_BUILD_GATE_LOADERS[spec];
  if (!loader) return Promise.reject(new Error(`unsupported build-gate module: ${spec}`));
  return loader();
}
async function consultBuildGate(payload, {
  root,
  env = process.env,
  now = Date.now(),
  importModule = defaultImportModule
} = {}) {
  let risk, decideMod, depthSignal, activeTicket, override;
  try {
    risk = await importModule("@adlc/build-gate/lib/risk.mjs");
    decideMod = await importModule("@adlc/build-gate/lib/decide.mjs");
    depthSignal = await importModule("@adlc/build-gate/lib/depth-signal.mjs");
    activeTicket = await importModule("@adlc/build-gate/lib/active-ticket.mjs");
    override = await importModule("@adlc/build-gate/lib/override.mjs");
  } catch (err) {
    process.stderr.write(
      `adlc-pretool: @adlc/build-gate failed to load \u2014 buildgate skipped, rails verdict unaffected (${err?.message ?? err})
`
    );
    return null;
  }
  const cls = classifyTool2(extractToolName2(payload));
  const mutating = cls === "mutating" || cls === "other" && !isShellTool2(extractToolName2(payload));
  try {
    env = envForCheckoutRoot(root, root, env);
    const storeOverride = env.ADLC_TICKET_STORE ?? env.ADLC_TICKETS ?? null;
    const ticketsPath = storeOverride ? isAbsolute16(storeOverride) ? storeOverride : join31(root, storeOverride) : join31(root, ".adlc", "tickets.json");
    if (!ticketStoreExists(root, storeOverride)) return null;
    const active = activeTicket.resolveActiveTicketId({ dir: root, env });
    if (active.conflict) {
      if (!mutating) return null;
      return buildGateDeny(`${active.message ?? "conflicting active-ticket signal (ADLC_TICKET vs .adlc/current-ticket.json)"} \u2014 failing closed.`);
    }
    if (!active.id) return null;
    const identity = resolveSessionIdentity(payload, env);
    let depth;
    let counterError;
    if (identity.conflict) {
      counterError = new Error(identity.message ?? "session identity conflict");
    } else {
      try {
        const toolUseId = typeof payload?.tool_use_id === "string" ? payload.tool_use_id : typeof payload?.toolUseId === "string" ? payload.toolUseId : null;
        depth = bumpDepthCounter2(root, {
          now,
          sessionId: identity.sessionId,
          toolUseId,
          env
        });
      } catch (err) {
        counterError = err;
      }
    }
    const envDepth = Number.parseInt(env.ADLC_BUILD_GATE_DEPTH ?? "", 10);
    if (Number.isFinite(envDepth)) depth = envDepth;
    if (!mutating) return null;
    const loaded = loadTickets(ticketsPath);
    if (loaded.errors.length) return buildGateDeny(`cannot read ticket store (${loaded.errors[0]}) \u2014 active ticket ${active.id}'s risk cannot be verified, failing closed.`);
    const ticket = loaded.tickets.find((t) => t && typeof t === "object" && t.id === active.id);
    if (!ticket) {
      return buildGateDeny(`active ticket ${active.id} not found in .adlc/tickets.json \u2014 failing closed.`);
    }
    const { tier, signals } = risk.computeRiskTier(ticket);
    if (tier !== "high") return null;
    if (depth === void 0) {
      return buildGateDeny(
        `active ticket ${active.id} is high-risk but the session depth counter could not be read/persisted (${counterError?.message ?? counterError}) \u2014 the context-fitness signal cannot be verified, failing closed.`
      );
    }
    const degraded = depthSignal.isDegraded({ depth });
    const verdict = decideMod.decideBuildGate({
      riskTier: tier,
      degraded,
      bypass: env.ADLC_BUILD_GATE_BYPASS === "1",
      recordBypass: () => override.recordOverride({
        // The hook is the process entry point: env resolution happens HERE (the
        // dispatcher's import surface is pinned to @adlc/build-gate/lib/ by test).
        key: typeof env.ADLC_MANIFEST_KEY === "string" && env.ADLC_MANIFEST_KEY.length > 0 ? env.ADLC_MANIFEST_KEY : null,
        ticketId: active.id,
        signals,
        depth,
        sessionBytes: null,
        reason: "cursor preToolUse dispatcher bypass (ADLC_BUILD_GATE_BYPASS=1)",
        dir: join31(root, ".adlc")
      })
    });
    if (verdict.decision === "deny") return buildGateDeny(`${verdict.reason} (depth=${depth}).`);
    return null;
  } catch (err) {
    if (mutating) {
      return buildGateDeny(`internal error while enforcing (${err?.message ?? err}) \u2014 failing closed.`);
    }
    return null;
  }
}
function unresolvedBuildGate(payload, toolName, rails) {
  const cls = classifyTool2(toolName);
  const mutating = cls === "mutating" || cls === "other" && !isShellTool2(toolName);
  if (!mutating || isP5TaskPayload(payload, toolName)) return rails;
  return buildGateDeny(
    "the workspace root could not be resolved from the hook payload or CURSOR_PROJECT_DIR \u2014 failing closed."
  );
}
async function dispatch(payload, { root, env = process.env, now, importModule } = {}) {
  const rails = decide2(payload, root != null ? { root, env } : { env });
  if (rails.permission !== "allow") return rails;
  const toolName = extractToolName2(payload);
  if (isP5TaskPayload(payload, toolName)) {
    const p5 = decideP5SubagentPolicy(payload, { env, now: now ?? Date.now(), toolName });
    if (p5.permission !== "allow") {
      return {
        permission: p5.permission,
        user_message: p5.reason,
        agent_message: `${p5.reason} (authoritative preToolUse Task allowlist during P5). Nested Task lineage is degraded/permissive until proven \u2014 see ADR-0006.`
      };
    }
  }
  if (env.ADLC_BUILD_GATE_ENFORCEMENT !== "1") return rails;
  const owningEntries = root != null ? [{ root, outerRoot: root }] : owningEntriesForTargets(payload, env);
  if (owningEntries.some((entry) => entry.root == null)) {
    return unresolvedBuildGate(payload, toolName, rails);
  }
  for (const entry of owningEntries) {
    const targetEnv = envForCheckoutRoot(entry.root, entry.outerRoot, env);
    const gate = await consultBuildGate(payload, { root: entry.root, env: targetEnv, now, importModule });
    if (gate) return gate;
  }
  return rails;
}
function owningEntriesForTargets(payload, env) {
  const paths = extractFilePaths2(payload);
  const targets = paths.length ? paths : [void 0];
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const p of targets) {
    const { root, outerRoot } = resolveOwningInternal(payload, p, void 0, env);
    const key = root ?? "__null__";
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ root, outerRoot });
  }
  return out;
}
async function readStdin4() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}
async function main3() {
  let payload = {};
  const raw = await readStdin4();
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      const enforcing = process.env.ADLC_P4_ENFORCEMENT !== "0";
      process.stderr.write(`adlc-pretool: malformed payload JSON (failing ${enforcing ? "CLOSED" : "OPEN"}) \u2014 ${err.message}
`);
      process.stdout.write(JSON.stringify(enforcing ? {
        permission: "deny",
        user_message: "ADLC rails-guard: unparseable tool payload while enforcement is active \u2014 failing closed",
        agent_message: "The rail guard received a tool payload it could not parse during an active build, so the edit cannot be verified against the frozen rails and is denied. Retry with a well-formed structured edit."
      } : { permission: "allow" }));
      return;
    }
  }
  const verdict = await dispatch(payload, { env: process.env });
  process.stdout.write(JSON.stringify(verdict));
}
if (isDirectEntry(import.meta.url, process.argv[1])) {
  main3();
}
export {
  bumpDepthCounter2 as bumpDepthCounter,
  consultBuildGate,
  dispatch,
  extractConversationId
};
