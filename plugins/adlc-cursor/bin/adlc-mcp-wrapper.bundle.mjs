#!/usr/bin/env node

// <define:__ADLC_MCP_BUILD_METADATA__>
var define_ADLC_MCP_BUILD_METADATA_default = { pluginVersion: "1.13.0", bundledDependencies: { "@adlc/core": "1.13.0", "@adlc/tickets": "1.13.0" }, esbuildVersion: "0.28.1" };

// plugins/adlc-cursor/bin/adlc-mcp-wrapper.mjs
import { realpathSync as realpathSync3 } from "node:fs";
import { resolve as resolve7 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// plugins/adlc-cursor/lib/mcp-roots-proxy.mjs
import { spawn as spawn3 } from "node:child_process";
import { createInterface as createInterface2 } from "node:readline";

// packages/hook-engine/lib/entry.mjs
import { closeSync as closeSync9, lstatSync as lstatSync12, openSync as openSync9, readSync as readSync5, realpathSync as realpathSync2, statSync as statSync2 } from "node:fs";
import { delimiter, dirname as dirname12, isAbsolute as isAbsolute6, resolve as resolve6 } from "node:path";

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
  return new Promise((resolve8, reject) => {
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
        resolve8(stdout);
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
  return new Promise((resolve8, reject) => {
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
        resolve8({ text: out.trimEnd(), usage: null });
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

// packages/tickets/lib/canonical.mjs
import { createHash } from "node:crypto";

// packages/tickets/lib/errors.mjs
var TicketStoreError = class extends Error {
  constructor(kind, code, message, details) {
    super(message);
    this.name = "TicketStoreError";
    this.kind = kind;
    this.code = code;
    if (details !== void 0) this.details = details;
  }
};
var invalid = (code, message, details) => new TicketStoreError("invalid", code, message, details);
var conflict = (code, message, details) => new TicketStoreError("conflict", code, message, details);
var policy = (code, message, details) => new TicketStoreError("policy", code, message, details);
var operational = (code, message, details) => new TicketStoreError("operational", code, message, details);

// packages/tickets/lib/pointer.mjs
import { lstatSync, openSync, fstatSync, readSync, closeSync, constants as fsConstants } from "node:fs";
import { dirname, join as join2 } from "node:path";
var CURRENT_TICKET_FILE = ".adlc/current-ticket.json";
var MAX_POINTER_BYTES = 64 * 1024;
var ABSENT = /* @__PURE__ */ Symbol("pointer-absent");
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
var CANONICAL_ID_KEY = "id";
var DEPRECATED_ID_KEYS = Object.freeze(["ticket", "ticketId"]);
var ok = (value) => ({ ok: true, value });
var fail = (kind, code, message) => ({ ok: false, kind, code, message });
var invalid2 = (code, message) => fail("invalid", code, message);
var conflict2 = (code, message) => fail("conflict", code, message);
var isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
var trimmed = (value) => typeof value === "string" ? value.trim() : "";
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
  for (const key2 of [CANONICAL_ID_KEY, ...DEPRECATED_ID_KEYS]) {
    if (Object.hasOwn(parsed, key2)) {
      usedKey = key2;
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

// packages/tickets/lib/constants.mjs
var ACTIVE_MANIFEST = Object.freeze({ format: "adlc-ticket-directory", version: 1 });
var ARCHIVE_MANIFEST = Object.freeze({ format: "adlc-ticket-archive", version: 1 });
var ACTIVE_DIRECTORY = ".adlc/tickets";
var ARCHIVE_DIRECTORY = ".adlc/ticket-archive";
var LEGACY_FILE = ".adlc/tickets.json";
var LEGACY_ARCHIVE_FILE = ".adlc/tickets.archive.json";
var LOCK_DIRECTORY = ".adlc/tickets.lock";
var TRANSACTION_DIRECTORY = ".adlc/ticket-transactions";
var TICKET_HASH_DOMAIN = "adlc:ticket:v1\0";
var STORE_HASH_DOMAIN = "adlc:active-store:v1\0";

// packages/tickets/lib/canonical.mjs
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
  for (const key2 of Object.keys(value).sort(compareTicketIds)) {
    const item = value[key2];
    if (item === void 0 || typeof item === "function" || typeof item === "symbol") {
      throw invalid("NON_JSON_VALUE", `${path}.${key2} is not JSON`);
    }
    Object.defineProperty(output, key2, {
      value: normalize(item, `${path}.${key2}`),
      enumerable: true,
      writable: true,
      configurable: true
    });
  }
  return output;
}
var canonicalJson = (value) => JSON.stringify(normalize(value));
var prettyCanonicalJson = (value) => `${JSON.stringify(normalize(value), null, 2)}
`;
var sha256 = (value) => createHash("sha256").update(value).digest("hex");
var ticketHash = (ticket) => sha256(TICKET_HASH_DOMAIN + canonicalJson(ticket));
function storeHashFromPairs(pairs) {
  const sorted = [...pairs].sort(([left], [right]) => compareTicketIds(left, right));
  return sha256(STORE_HASH_DOMAIN + canonicalJson(sorted));
}
function storeHash(tickets) {
  return storeHashFromPairs(tickets.map((ticket) => [ticket.id, ticketHash(ticket)]));
}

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

// packages/core/lib/tickets.mjs
import { existsSync as existsSync12, lstatSync as lstatSync10 } from "node:fs";
import { dirname as dirname10, isAbsolute as isAbsolute4, join as join15 } from "node:path";

// packages/tickets/lib/filename.mjs
function ticketSlug(id) {
  const slug = id.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/g, "");
  return slug || "ticket";
}
var ticketFilename = (id) => `${ticketSlug(id)}--${sha256(Buffer.from(id, "utf8"))}.json`;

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

// packages/tickets/lib/snapshot.mjs
function deepClone(value) {
  const serialized = JSON.stringify(value, function reject(key2, item) {
    if (typeof item === "number" && !Number.isFinite(item)) {
      throw new TypeError(`deepClone cannot round-trip the non-finite number ${item}`);
    }
    if (Array.isArray(this) && (item === void 0 || typeof item === "function" || typeof item === "symbol")) {
      throw new TypeError(`deepClone cannot round-trip ${String(item)} at array index ${key2}`);
    }
    if (Array.isArray(item)) {
      const extra = Reflect.ownKeys(item).filter((key3) => Object.getOwnPropertyDescriptor(item, key3)?.enumerable).filter((key3) => typeof key3 === "symbol" || !(/^(0|[1-9][0-9]*)$/.test(key3) && Number(key3) < 4294967295));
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
var TicketSnapshot = class {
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

// packages/tickets/lib/store.mjs
import { existsSync as existsSync11, lstatSync as lstatSync9, readdirSync as readdirSync4 } from "node:fs";
import { isAbsolute as isAbsolute3, join as join14, resolve as resolve5 } from "node:path";

// packages/tickets/lib/stores/directory.mjs
import { existsSync, lstatSync as lstatSync2, readFileSync, readdirSync } from "node:fs";
import { dirname as dirname2, join as join3, resolve } from "node:path";
function assertRealDirectory(path) {
  let stat;
  try {
    stat = lstatSync2(path);
  } catch (error) {
    if (error.code === "ENOENT") throw operational("STORE_NOT_FOUND", `ticket store not found: ${path}`);
    throw operational("STORE_READ_FAILED", `cannot inspect ${path}: ${error.message}`);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw invalid("UNSAFE_STORE_PATH", `${path} must be a real directory`);
  const parent = dirname2(path);
  if (parent !== path) {
    const parentStat = lstatSync2(parent);
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) throw invalid("UNSAFE_STORE_PATH", `${parent} must be a real directory`);
  }
}
var DirectoryTicketStore = class {
  constructor(path = ACTIVE_DIRECTORY, { archive = false } = {}) {
    this.path = path;
    this.archive = archive;
  }
  exists() {
    return existsSync(this.path);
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
      manifest = JSON.parse(readFileSync(join3(this.path, ".store.json"), "utf8"));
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
      const fullPath = join3(this.path, entry.name);
      const stat = lstatSync2(fullPath);
      if (!stat.isFile() || stat.isSymbolicLink()) throw invalid("UNSAFE_SHARD", `${entry.name} must be a regular file`);
      let ticket;
      try {
        ticket = JSON.parse(readFileSync(fullPath, "utf8"));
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
    const manifestPath = join3(this.path, ".store.json");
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
      manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch (error) {
      throw invalid("INVALID_MANIFEST", `invalid store manifest: ${error.message}`);
    }
    if (canonicalJson(manifest) !== canonicalJson(expectedManifest)) {
      const hint = Number.isInteger(manifest?.version) && manifest.version > 1 ? "upgrade @adlc/tickets to read this store" : "expected format version 1";
      throw invalid("UNSUPPORTED_STORE_FORMAT", `unsupported ticket store manifest (${hint})`, manifest);
    }
    const name = ticketFilename(id);
    const fullPath = join3(this.path, name);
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
      ticket = JSON.parse(readFileSync(fullPath, "utf8"));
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

// packages/tickets/lib/stores/legacy.mjs
import { existsSync as existsSync10, lstatSync as lstatSync8, readFileSync as readFileSync10 } from "node:fs";
import { basename as basename2, dirname as dirname9 } from "node:path";

// packages/tickets/lib/transaction.mjs
import { existsSync as existsSync9, readFileSync as readFileSync9 } from "node:fs";
import { basename, dirname as dirname8, isAbsolute as isAbsolute2, join as join13, relative as relative2, resolve as resolve4 } from "node:path";
import { randomUUID as randomUUID3 } from "node:crypto";

// packages/tickets/lib/lock.mjs
import {
  closeSync as closeSync2,
  constants as fsConstants2,
  existsSync as existsSync2,
  lstatSync as lstatSync3,
  mkdirSync,
  openSync as openSync2,
  readFileSync as readFileSync2,
  renameSync,
  rmSync as rmSync2,
  writeFileSync
} from "node:fs";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { dirname as dirname3, join as join4 } from "node:path";
var sleep = (milliseconds) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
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
    const stat = readFileSync2(`/proc/${pid}/stat`, "utf8");
    const closeParen = stat.lastIndexOf(")");
    if (closeParen < 0) return null;
    const fields = stat.slice(closeParen + 2).trim().split(/\s+/);
    return fields[19] ?? null;
  } catch {
    return null;
  }
}
function isStaleTicketLock(owner, { staleMs, now, isPidAlive, procStartTime, host }) {
  if (!owner || staleMs === void 0) return false;
  const startedAtMs = Date.parse(owner.startedAt);
  if (!Number.isFinite(startedAtMs) || now() - startedAtMs <= staleMs) return false;
  if (owner.hostname === host) {
    if (!isPidAlive(owner.pid)) return true;
    if (owner.pidStartTime != null) {
      const liveStart = procStartTime(owner.pid);
      if (liveStart != null && String(liveStart) !== String(owner.pidStartTime)) return true;
    }
    return false;
  }
  return true;
}
function ownerMatchesLock(owner, lock) {
  const hasTopToken = lock.token !== void 0;
  const hasMetaToken = lock.metadata?.token !== void 0;
  if (owner.token !== void 0 || hasTopToken || hasMetaToken) {
    if (!hasTopToken && !hasMetaToken) return false;
    if (hasTopToken && owner.token !== lock.token) return false;
    if (hasMetaToken && owner.token !== lock.metadata.token) return false;
  }
  if (owner.pid !== lock.metadata?.pid || owner.startedAt !== lock.metadata?.startedAt) return false;
  if (lock.metadata?.hostname !== void 0 && owner.hostname !== lock.metadata.hostname) return false;
  return true;
}
function sameStaleOwner(movedOwner, judgedOwner) {
  return movedOwner !== null && movedOwner.token === judgedOwner.token && movedOwner.pid === judgedOwner.pid && movedOwner.pidStartTime === judgedOwner.pidStartTime && movedOwner.startedAt === judgedOwner.startedAt && movedOwner.hostname === judgedOwner.hostname;
}
function tryReclaimStaleLock(path, { staleMs, now, isPidAlive, procStartTime, host, removeLock, renameLock }) {
  let st;
  try {
    st = lstatSync3(path);
  } catch (err) {
    return err?.code === "ENOENT";
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return false;
  const judgedIno = st.ino;
  const ownerPath = join4(path, "owner.json");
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
    if (!isStaleTicketLock(judgedOwner, { staleMs, now, isPidAlive, procStartTime, host })) return false;
  }
  const staleDir = `${path}.stale-${process.pid}-${randomUUID()}`;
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
        lstatSync3(join4(staleDir, "owner.json"));
      } catch (err) {
        ownerMissing = err?.code === "ENOENT";
      }
      sameLock = movedStat.ino === judgedIno && ownerMissing;
    } else {
      const movedOwner = readLockMetadata(join4(staleDir, "owner.json"));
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
  isPidAlive = defaultPidAlive,
  procStartTime = defaultProcStartTimeOf,
  host = hostname(),
  writeOwner = writeFileSync,
  removeLock = rmSync2,
  makeLockDirectory = (dir) => mkdirSync(dir, { mode: 448 }),
  renameLock = renameSync
} = {}) {
  const path = join4(root, LOCK_DIRECTORY);
  if (!isLockMetadata({ version: 1, pid: process.pid, hostname: "", startedAt: "", command, transactionId })) {
    throw invalid("INVALID_LOCK_OPTIONS", "acquireTicketLock requires a string command and a string-or-null transactionId; a lock written from other values could not be released by its own owner.");
  }
  if (staleMs !== void 0 && (typeof staleMs !== "number" || !Number.isFinite(staleMs) || staleMs < 0)) {
    throw invalid("INVALID_LOCK_OPTIONS", "acquireTicketLock requires staleMs to be undefined or a finite number >= 0.");
  }
  mkdirSync(dirname3(path), { recursive: true });
  const tryAcquireOnce = () => {
    const pidStartTime = procStartTime(process.pid);
    const token = randomUUID();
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
    const stageDir = `${path}.stage-${process.pid}-${randomUUID()}`;
    let stageCreated = false;
    try {
      makeLockDirectory(stageDir);
      stageCreated = true;
      writeOwner(join4(stageDir, "owner.json"), serialized, { flag: "wx", mode: 384 });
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
        if (renameErr?.code === "ENOTEMPTY" || renameErr?.code === "EPERM" || renameErr?.code === "EEXIST" || renameErr?.code === "ENOTDIR" || process.platform === "win32" && renameErr?.code === "EACCES" && existsSync2(path)) {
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
          isPidAlive,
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
    const parentStat = lstatSync3(dirname3(path));
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) return null;
    const fileStat = lstatSync3(path);
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) return null;
  } catch {
    return null;
  }
  let fd;
  try {
    fd = openSync2(path, fsConstants2.O_RDONLY | (fsConstants2.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync2(fd, "utf8"));
  } catch {
    return null;
  } finally {
    closeSync2(fd);
  }
  return isLockMetadata(parsed) ? parsed : null;
}
function readTicketLock(root = ".") {
  return readLockMetadata(join4(root, LOCK_DIRECTORY, "owner.json"));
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
  const owner = readLockMetadata(join4(lock.path, "owner.json"));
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
  const releaseDir = `${lock.path}.release-${process.pid}-${randomUUID()}`;
  try {
    renameLock(lock.path, releaseDir);
  } catch (cause) {
    if (cause?.code === "ENOENT") return { released: false, reason: "no-lock" };
    return { released: false, reason: "remove-failed", code: "LOCK_STRANDED", path: lock.path, cause };
  }
  let stillOurs = false;
  try {
    const movedStat = lstatSync3(releaseDir);
    const movedOwner = readLockMetadata(join4(releaseDir, "owner.json"));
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

// packages/tickets/lib/evidence.mjs
import { closeSync as closeSync8, existsSync as existsSync7, fsyncSync as fsyncSync3, mkdirSync as mkdirSync5, openSync as openSync8, readFileSync as readFileSync7, writeFileSync as writeFileSync5 } from "node:fs";
import { createHmac as createHmac2 } from "node:crypto";
import { dirname as dirname7, join as join11 } from "node:path";

// packages/tickets/lib/durability.mjs
import {
  closeSync as closeSync3,
  constants,
  copyFileSync,
  existsSync as existsSync3,
  fsyncSync,
  lstatSync as lstatSync4,
  mkdirSync as mkdirSync2,
  openSync as openSync3,
  renameSync as renameSync2,
  rmSync as rmSync3,
  unlinkSync,
  writeFileSync as writeFileSync2
} from "node:fs";
import { dirname as dirname4, resolve as resolve2 } from "node:path";
function fsyncFile(path) {
  const descriptor = openSync3(path, "r+");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync3(descriptor);
  }
}
function fsyncDirectory(path) {
  if (process.platform === "win32") return false;
  const descriptor = openSync3(path, "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync3(descriptor);
  }
  return true;
}
function durableMkdir(path) {
  const missing = [];
  let cursor = resolve2(path);
  while (!existsSync3(cursor)) {
    missing.push(cursor);
    const parent = dirname4(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  mkdirSync2(path, { recursive: true });
  if (missing.length === 0) {
    fsyncDirectory(resolve2(path));
    return;
  }
  for (const directory of missing.reverse()) {
    fsyncDirectory(directory);
    fsyncDirectory(dirname4(directory));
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
    descriptor = openSync3(path, openFlags, 438);
  } catch (err) {
    if (err?.code === "ELOOP") throw new Error("refusing to write through symlink: " + path);
    throw err;
  }
  try {
    writeFileSync2(descriptor, content);
    fsyncSync(descriptor);
  } finally {
    closeSync3(descriptor);
  }
  fsyncDirectory(dirname4(resolve2(path)));
}
function durableCopy(source, target) {
  copyFileSync(source, target);
  fsyncFile(target);
  fsyncDirectory(dirname4(resolve2(target)));
}
function durableRename(source, target) {
  const sourceParent = dirname4(resolve2(source));
  const targetParent = dirname4(resolve2(target));
  renameSync2(source, target);
  fsyncDirectory(targetParent);
  if (sourceParent !== targetParent) fsyncDirectory(sourceParent);
}
function durableRemove(path, options) {
  const parent = dirname4(resolve2(path));
  rmSync3(path, options);
  fsyncDirectory(parent);
}

// packages/tickets/lib/manifest-lock.mjs
import {
  closeSync as closeSync4,
  fsyncSync as fsyncSync2,
  mkdirSync as mkdirSync3,
  openSync as openSync4,
  readFileSync as readFileSync3,
  unlinkSync as unlinkSync2,
  writeFileSync as writeFileSync3
} from "node:fs";
import { randomUUID as randomUUID2 } from "node:crypto";
import { hostname as hostname2 } from "node:os";
import { dirname as dirname5 } from "node:path";
var sleep2 = (milliseconds) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
function withManifestLock(path, fn, { retries = 400, delayMs = 5 } = {}) {
  const lockPath = `${path}.lock`;
  mkdirSync3(dirname5(path), { recursive: true });
  const owner = { version: 1, token: randomUUID2(), pid: process.pid, hostname: hostname2(), startedAt: (/* @__PURE__ */ new Date()).toISOString() };
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let descriptor;
    try {
      descriptor = openSync4(lockPath, "wx");
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (attempt < retries) sleep2(delayMs);
      continue;
    }
    try {
      writeFileSync3(descriptor, `${JSON.stringify(owner)}
`);
      fsyncSync2(descriptor);
    } finally {
      closeSync4(descriptor);
    }
    try {
      return fn();
    } finally {
      try {
        const current = JSON.parse(readFileSync3(lockPath, "utf8"));
        if (current.token === owner.token) unlinkSync2(lockPath);
      } catch {
      }
    }
  }
  throw conflict("MANIFEST_LOCK_TIMEOUT", `could not acquire manifest lock: ${lockPath}`);
}

// packages/tickets/lib/manifest-segments.mjs
import { existsSync as existsSync6, readFileSync as readFileSync6 } from "node:fs";
import { join as join10 } from "node:path";

// packages/tickets/lib/manifest-crypto.mjs
import {
  lstatSync as lstatSync5,
  fstatSync as fstatSync2,
  openSync as openSync5,
  readSync as readSync2,
  closeSync as closeSync5,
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
import { join as join5 } from "node:path";
var ADMIN_PUB_FILENAME = "admin.pub";
var ED25519_PRIV_PREFIX = "ed25519-priv:";
var SIG_ALG_ED25519 = "ed25519";
var MAX_ADMIN_PUB_BYTES = 4096;
var BASE64_RE = /^[A-Za-z0-9+/]+=*$/;
var ED25519_SIG_HEX_RE = /^[0-9a-f]{128}$/;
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
function isEd25519PrivateKey(key2) {
  return typeof key2 === "string" && key2.startsWith(ED25519_PRIV_PREFIX);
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
  const filePath = join5(dir, ADMIN_PUB_FILENAME);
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
    fd = openSync5(filePath, fsConstants3.O_RDONLY | fsConstants3.O_NOFOLLOW);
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
    closeSync5(fd);
  }
}
function entrySigValid(key2, entry, { publicKey = null } = {}) {
  if (typeof entry?.sig !== "string" || entry.sig.length === 0) return false;
  if (entry.sigAlg === SIG_ALG_ED25519) {
    if (entry.sigVersion !== 2) return false;
    let verifierKey = publicKey;
    if (verifierKey === null && isEd25519PrivateKey(key2)) {
      try {
        verifierKey = derivePublicKeyPem(key2);
      } catch {
        return false;
      }
    }
    if (typeof verifierKey !== "string" || verifierKey.length === 0) return false;
    return verifyEntryEd25519(verifierKey, entry);
  }
  if (entry.sigAlg !== void 0) return false;
  if (key2 === null || typeof key2 !== "string" || key2.length === 0 || isEd25519PrivateKey(key2)) {
    return false;
  }
  const expected = createHmac("sha256", key2).update(canonicalEntryBytes(entry)).digest("hex");
  const a = Buffer.from(entry.sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// packages/tickets/lib/manifest-layout.mjs
import {
  existsSync as existsSync4,
  fstatSync as fstatSync3,
  lstatSync as lstatSync6,
  readdirSync as readdirSync2,
  readFileSync as readFileSync4,
  openSync as openSync6,
  readSync as readSync3,
  closeSync as closeSync6,
  constants as fsConstants4
} from "node:fs";
import { randomBytes } from "node:crypto";
import { join as join6 } from "node:path";
var SEGMENT_DIRNAME = "manifest.d";
var SEGMENT_NAME_RE = /^[a-z0-9-]{1,40}-[0-9A-HJKMNP-TV-Z]{26}\.jsonl$/;
var RESERVED_NAMES = /* @__PURE__ */ new Set([".store.json", ".lineage"]);
var MARKER_NAME = ".store.json";
var LINEAGE_NAME = ".lineage";
var MARKER_FORMAT = "adlc-manifest-segments";
var MARKER_VERSION = 1;
var LOCK_SUFFIX = ".lock";
var MAX_LOCAL_JSON_BYTES = 4096;
var MAX_LOCK_OWNER_BYTES = 512;
var MAX_FIRST_LINE_BYTES = 65536;
var ULID_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
var OVERSIZED_FIRST_ENTRY = /* @__PURE__ */ Symbol("oversized-first-entry");
var MALFORMED_FIRST_ENTRY = /* @__PURE__ */ Symbol("malformed-first-entry");
function segmentDirPath(dir = ".adlc") {
  return join6(dir, SEGMENT_DIRNAME);
}
function segmentPath(dir = ".adlc", name) {
  return join6(segmentDirPath(dir), name);
}
function markerPath(dir = ".adlc") {
  return join6(segmentDirPath(dir), MARKER_NAME);
}
function lineagePath(dir = ".adlc") {
  return join6(segmentDirPath(dir), LINEAGE_NAME);
}
function looksLikeGenuineLedgerLock(path, size) {
  if (size === 0) return true;
  if (size >= MAX_LOCK_OWNER_BYTES) return false;
  let parsed = null;
  try {
    parsed = JSON.parse(readFileSync4(path, "utf8").trim());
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
    fd = openSync6(path, fsConstants4.O_RDONLY | fsConstants4.O_NOFOLLOW);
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
    closeSync6(fd);
  }
}
function hasActivationMarker(dir = ".adlc") {
  const parsed = readBoundedJsonNoFollow(markerPath(dir));
  return Boolean(parsed) && typeof parsed === "object" && parsed.format === MARKER_FORMAT && parsed.version === MARKER_VERSION;
}
function rootEndsInCutover(dir = ".adlc") {
  const rootPath = join6(dir, "manifest.jsonl");
  if (!existsSync4(rootPath)) return false;
  let content;
  try {
    content = readFileSync4(rootPath, "utf8");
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
    const full = join6(segDir, name);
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
  if (!existsSync4(filePath)) return [];
  const content = readFileSync4(filePath, "utf8");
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
    fd = openSync6(filePath, fsConstants4.O_RDONLY | (fsConstants4.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  let buf;
  try {
    if (!fstatSync3(fd).isFile()) return null;
    buf = readFileSync4(fd);
  } catch {
    return null;
  } finally {
    closeSync6(fd);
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
  key: key2 = null,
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
  const hasHmacKey = key2 !== null && !isEd25519PrivateKey(key2);
  const hasEd25519Verifier = publicKey !== null || isEd25519PrivateKey(key2);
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
        if (!entrySigValid(key2, entry, { publicKey })) {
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
            if (!entrySigValid(key2, entry, { publicKey })) {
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

// packages/tickets/lib/manifest-ed25519-epoch.mjs
import { join as join7 } from "node:path";

// packages/tickets/lib/manifest-compaction-match.mjs
var MANIFEST_COMPACTION_GATE = "manifest-compaction";
var MANIFEST_COMPACTION_BATCH_GATE = "manifest-compaction-batch";
var MANIFEST_COMPACTION_RETAINED_BATCH_GATE = "manifest-compaction-retained-batch";
var HEX64_RE = /^[0-9a-f]{64}$/;
var isPlainObject3 = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
var isHex64 = (v) => typeof v === "string" && HEX64_RE.test(v);
var failCompaction = (segment, seq, lineNo, reason, message) => ({
  ok: false,
  segment,
  seq,
  lineNo,
  reason,
  message
});
function isVerifiedEd25519Entry(entry, key2, publicKey) {
  return Boolean(entry) && entry.sigVersion === 2 && entry.sigAlg === SIG_ALG_ED25519 && entrySigValid(key2, entry, { publicKey });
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
function entryMatchesMode(entry, mode, key2, publicKey) {
  if (mode === "ed25519") return isVerifiedEd25519Entry(entry, key2, publicKey);
  if (mode === "hmac") return entrySigValid(key2, entry, { publicKey });
  return true;
}
function assembleCompactionBatchesStrict(entries, batchGate, expectedDigest, expectedCount, mode, key2, publicKey) {
  const batches = /* @__PURE__ */ new Map();
  for (const { entry } of entries.slice(1)) {
    if (entry.gate !== batchGate) continue;
    if (!entryMatchesMode(entry, mode, key2, publicKey)) {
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

// packages/tickets/lib/manifest-compaction-verify.mjs
function parseAndValidateCompactionSegment(segName, entries, { key: key2 = null, publicKey = null, requireEd25519 = false } = {}) {
  if (entries.length === 0) return { ok: true, isCompaction: false };
  for (let i = 1; i < entries.length; i += 1) {
    if (entries[i].entry.gate === MANIFEST_COMPACTION_GATE) {
      return failCompaction(segName, entries[i].entry.seq, entries[i].lineNo, "invalid manifest compaction", `manifest.d/${segName}: ${MANIFEST_COMPACTION_GATE} may appear only at seq 1`);
    }
  }
  const { entry: first, lineNo } = entries[0];
  if (first.gate !== MANIFEST_COMPACTION_GATE) return { ok: true, isCompaction: false };
  const hasHmacKey = key2 !== null && !isEd25519PrivateKey(key2);
  const hasEd25519Verifier = publicKey !== null || isEd25519PrivateKey(key2);
  const firstIsEd25519 = isVerifiedEd25519Entry(first, key2, publicKey);
  if (requireEd25519 && !firstIsEd25519) return { ok: true, isCompaction: false };
  const firstIsVerifiedHmac = !firstIsEd25519 && hasHmacKey && entrySigValid(key2, first, { publicKey });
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
    const assembled = assembleCompactionBatchesStrict(entries, MANIFEST_COMPACTION_BATCH_GATE, d.compactedDigest, rawBatchCount, sigMode, key2, publicKey);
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
    const assembled = assembleCompactionBatchesStrict(entries, MANIFEST_COMPACTION_RETAINED_BATCH_GATE, d.retainedDigest, rawRetainedBatchCount, sigMode, key2, publicKey);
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
    if (!entryMatchesMode(entry, sigMode, key2, publicKey)) {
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
  key: key2 = null,
  publicKey = null,
  hasHmacKey = key2 !== null && !isEd25519PrivateKey(key2),
  hasEd25519Verifier = publicKey !== null || isEd25519PrivateKey(key2),
  forestSawEd25519 = false,
  attestedSegments = null
}) {
  const proversBySegment = /* @__PURE__ */ new Map();
  const retainedBindings = [];
  const compactedBindings = [];
  for (const [segName, raw] of segmentRawByName.entries()) {
    const entries = parseRawManifestEntries(raw);
    const res = parseAndValidateCompactionSegment(segName, entries, { key: key2, publicKey, requireEd25519: false });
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

// packages/tickets/lib/manifest-ed25519-epoch.mjs
var ED25519_EPOCH_CHECKPOINT_GATE = "ed25519-epoch-checkpoint";
var ED25519_EPOCH_CHECKPOINT_BATCH_GATE = "ed25519-epoch-checkpoint-batch";
var ED25519_EPOCH_CHECKPOINT_VERSION = 1;
var HEX64_RE2 = /^[0-9a-f]{64}$/;
var isPlainObject4 = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
var isHex642 = (v) => typeof v === "string" && HEX64_RE2.test(v);
var fail2 = (segment, seq, lineNo, reason, message) => ({ ok: false, segment, seq, lineNo, reason, message });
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
function extractCompactedSegments({ segmentRawByName, key: key2, publicKey }) {
  const compacted = /* @__PURE__ */ new Map();
  for (const [segName, raw] of segmentRawByName.entries()) {
    const entries = parseRawManifestEntries(raw);
    const parsed = parseAndValidateCompactionSegment(segName, entries, { key: key2, publicKey, requireEd25519: true });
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
function assembleEpochBatches(entries, headerEntry, name, lineNo, key2, publicKey) {
  const batches = /* @__PURE__ */ new Map();
  for (const { entry: be } of entries) {
    if (be.gate !== ED25519_EPOCH_CHECKPOINT_BATCH_GATE || !isVerifiedEd25519Entry(be, key2, publicKey)) continue;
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
function extractValidEpochCheckpoints({ rootRaw, segmentRawByName, key: key2, publicKey }) {
  const checkpoints = [];
  const chains = [{ name: "root", raw: rootRaw }, ...[...segmentRawByName.entries()].map(([name, raw]) => ({ name, raw }))];
  for (const { name, raw } of chains) {
    const entries = parseRawManifestEntries(raw);
    for (const { entry, lineNo } of entries) {
      if (entry.gate === ED25519_EPOCH_CHECKPOINT_GATE) {
        if (!isVerifiedEd25519Entry(entry, key2, publicKey)) continue;
        const valid = validateEd25519EpochCheckpointData(entry.data);
        if (!valid.ok) {
          return fail2(name, entry.seq, lineNo, "invalid ed25519 epoch checkpoint", `${name === "root" ? "" : `manifest.d/${name}: `}${valid.reason}`);
        }
        let segments = entry.data.segments;
        if (entry.data.batchCount > 0) {
          const assembled = assembleEpochBatches(entries, entry, name, lineNo, key2, publicKey);
          if (!assembled.ok) return assembled;
          segments = assembled.segments;
        }
        checkpoints.push({ segment: name, seq: entry.seq, lineNo, source: "epoch-checkpoint", data: { ...entry.data, segments } });
      } else if (entry.gate === MANIFEST_COMPACTION_GATE && entry.seq === 1) {
        if (!isVerifiedEd25519Entry(entry, key2, publicKey)) continue;
        const parsed = parseAndValidateCompactionSegment(name, entries, { key: key2, publicKey, requireEd25519: true });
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
  key: key2,
  publicKey,
  forestSawEd25519,
  anchorBySegment
}) {
  const cpExtract = extractValidEpochCheckpoints({ rootRaw, segmentRawByName, key: key2, publicKey });
  if (!cpExtract.ok) return cpExtract;
  const compExtract = extractCompactedSegments({ segmentRawByName, key: key2, publicKey });
  if (!compExtract.ok) return compExtract;
  const explicitCheckpoints = cpExtract.checkpoints.filter((c) => c.source === "epoch-checkpoint");
  const compactionCheckpoints = cpExtract.checkpoints.filter((c) => c.source === "compaction");
  const attestedSegments = /* @__PURE__ */ new Set();
  const rootPath = join7(dir, "manifest.jsonl");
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

// packages/tickets/lib/manifest-forest.mjs
import { join as join8 } from "node:path";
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
function verifyManifestForest(dir = ".adlc", { requireSignatures = true, requireEntries = false, key: key2 = null, publicKey = void 0 } = {}) {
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
  const hasHmacKey = key2 !== null && !isEd25519PrivateKey(key2);
  const hasEd25519Verifier = effectivePublicKey !== null || isEd25519PrivateKey(key2);
  const rootRaw = readRawLines(join8(dir, "manifest.jsonl"));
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
      key: key2,
      publicKey: effectivePublicKey,
      requireSignatures,
      anchorOnFirst: false,
      allowPreEd25519Only: markerCheck.auth === "keyed"
    });
    if (isUnsignedKeyedRoot(markerCheck.auth, key2, requireSignatures, result)) {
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
        key: key2,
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
    key: key2,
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
      key: key2,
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
      key: key2,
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
    key: key2,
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

// packages/tickets/lib/key-contract.mjs
function validateKeyParam(key2) {
  if (key2 === null) return null;
  if (typeof key2 === "string" && key2.length > 0) return key2;
  throw new TypeError(
    `manifest key parameter must be a non-empty string (a key) or null (explicitly no key); got ${key2 === "" ? "'' (empty string)" : typeof key2}. Resolve the environment in the bin (getKey()) and thread the value down \u2014 library code never reads process.env.`
  );
}

// packages/tickets/lib/manifest-ed25519-cutover.mjs
var CHECKPOINT_LINE1_LIMIT_BYTES = 48 * 1024;

// packages/tickets/lib/manifest-lineage.mjs
import {
  existsSync as existsSync5,
  readFileSync as readFileSync5,
  writeFileSync as writeFileSync4,
  openSync as openSync7,
  readSync as readSync4,
  closeSync as closeSync7,
  unlinkSync as unlinkSync3,
  mkdirSync as mkdirSync4,
  constants as fsConstants5
} from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname as dirname6, isAbsolute, join as join9, relative, resolve as resolve3, sep } from "node:path";
function currentBranch(cwd = process.cwd()) {
  try {
    const out = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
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
  mkdirSync4(segmentDirPath(dir), { recursive: true });
  const p = lineagePath(dir);
  if (isSymlinkOrOtherNonRegular(p)) unlinkSync3(p);
  const fd = openSync7(p, fsConstants5.O_WRONLY | fsConstants5.O_CREAT | fsConstants5.O_TRUNC | fsConstants5.O_NOFOLLOW);
  try {
    writeFileSync4(fd, JSON.stringify(token));
  } finally {
    closeSync7(fd);
  }
}
function normalizeManifestDirAndCwd(dir = ".adlc", opts = {}) {
  const effectiveDir = dir ?? ".adlc";
  if (opts?.cwd === void 0 || opts?.cwd === null) {
    const resolvedDir2 = resolve3(effectiveDir);
    const defaultCwd = effectiveDir === ".adlc" ? process.cwd() : dirname6(resolvedDir2);
    return { dir: resolvedDir2, cwd: defaultCwd };
  }
  const resolvedCwd = resolve3(opts.cwd);
  const resolvedDir = isAbsolute(effectiveDir) ? resolve3(effectiveDir) : effectiveDir !== ".adlc" && resolve3(dirname6(effectiveDir)) === resolvedCwd ? resolve3(effectiveDir) : resolve3(resolvedCwd, effectiveDir);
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
    fd = openSync7(segmentPath(dir, segmentName), fsConstants5.O_RDONLY);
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
    closeSync7(fd);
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
      execFileSync("git", args, { cwd: probeCwd, env, stdio: "ignore" });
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
function isChainIntact(lines, key2, publicKey = null) {
  return verifyChain(
    lines.map((line, i) => ({ line, lineNo: i + 1 })),
    { key: key2, publicKey, requireSignatures: false, anchorOnFirst: true }
  ).valid;
}
function resolveOpenSegment(dir = ".adlc", opts = {}) {
  const key2 = opts?.key ?? null;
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
  if (markerDoc && markerDoc.auth === "keyed" && key2 === null) {
    throw new Error(
      "this forest was activated in keyed mode, but no signing key was provided for this write \u2014 an unsigned entry here would permanently strand every keyed clone of this branch; configure the manifest key"
    );
  }
  const peeked = peekOpenSegment(dir, { cwd });
  if (peeked) return peeked;
  if (key2 !== null) {
    const recovered = recoverOpenSegment(dir, { cwd });
    if (recovered) {
      let lines = [];
      const segFile = segmentPath(dir, recovered.name);
      if (existsSync5(segFile)) {
        lines = readFileSync5(segFile, "utf8").split("\n").filter((l) => l.trim() !== "");
      }
      let first = null;
      try {
        first = JSON.parse(lines[0]);
      } catch {
      }
      const firstAuthenticated = Boolean(first) && first.sigVersion === 2 && entrySigValid(key2, first, { publicKey: effectivePublicKey });
      if (!isChainIntact(lines, key2, effectivePublicKey) || !firstAuthenticated) {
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
  const rootPath = join9(dir, "manifest.jsonl");
  let rootLast = null;
  if (existsSync5(rootPath)) {
    const rootLines = readFileSync5(rootPath, "utf8").split("\n").filter((l) => l.trim() !== "");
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

// packages/tickets/lib/manifest-segments.mjs
function readRawLines2(filePath) {
  if (!existsSync6(filePath)) return [];
  return readFileSync6(filePath, "utf8").split("\n").filter((line) => line.trim() !== "");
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
function forestChainsIntact(dir, { key: key2 = null, publicKey = void 0 } = {}) {
  return verifyManifestForest(dir, { key: key2, publicKey, requireSignatures: false }).valid;
}
function readForestEntries(dir) {
  const root = parseLines(readRawLines2(join10(dir, "manifest.jsonl")));
  const segments = discoverSegments(dir).valid.flatMap((name) => parseLines(readRawLines2(segmentPath(dir, name))));
  return [...root, ...segments];
}

// packages/tickets/lib/evidence.mjs
function lastLine(content) {
  return content.split("\n").reverse().find((line) => line.trim()) ?? null;
}
function sign(key2, entry) {
  const canonical = { seq: entry.seq, gate: entry.gate, ts: entry.ts };
  if (entry.ticket !== void 0) canonical.ticket = entry.ticket;
  if (entry.data !== void 0) canonical.data = entry.data;
  canonical.files = entry.files;
  canonical.prev = entry.prev;
  return createHmac2("sha256", key2).update(JSON.stringify(canonical)).digest("hex");
}
function signV2(key2, entry) {
  const { sig: _sig, segment: _segment, ...signed } = entry;
  return createHmac2("sha256", key2).update(canonicalJson(signed)).digest("hex");
}
var AUDIT_FIELDS = ["bypass", "op", "ticketId", "storeHashBefore", "storeHashAfter", "ticketIds"];
function auditFieldsMatch(entry, data, acceptLegacyMatch) {
  if (acceptLegacyMatch && AUDIT_FIELDS.every((field) => entry.data?.[field] === void 0)) return true;
  for (const field of AUDIT_FIELDS) {
    if (canonicalJson(entry.data?.[field] ?? null) !== canonicalJson(data[field] ?? null)) return false;
  }
  return true;
}
function findMatchingEvidence(entries, { gate, data, operation, action, ticketId, ticketHash: ticketHash2, storeHash: storeHash2, archiveHash, transactionId, key: key2 = null, publicKey = null, acceptLegacyMatch = false }) {
  for (const entry of entries) {
    if (entry?.data?.transactionId === transactionId && entry?.data?.action === action) {
      if ((key2 !== null || publicKey !== null) && !entrySigValid(key2, entry, { publicKey })) continue;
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
function recordSegmentedTicketEvidence(dir, { gate, data, transactionId, operation, action, ticketId, ticketHash: ticketHash2, storeHash: storeHash2, archiveHash, key: key2, publicKey = null, acceptLegacyMatch = false }) {
  assertEd25519KeyMatchesAdminPub(key2, publicKey);
  return withManifestLock(lineagePath(dir), () => {
    if (!forestChainsIntact(dir, { key: key2, publicKey })) {
      throw conflict("INVALID_MANIFEST", "manifest forest is invalid: a segment or root chain is broken, or an entry is unsigned/forged \u2014 refusing to append or trust the idempotency scan");
    }
    const forestEntries = readForestEntries(dir);
    const existing = findMatchingEvidence(forestEntries, { gate, data, transactionId, operation, action, ticketId, ticketHash: ticketHash2, storeHash: storeHash2, archiveHash, key: key2, publicKey, acceptLegacyMatch });
    if (existing) return existing;
    if (!isEd25519PrivateKey(key2) && forestEntries.some((entry) => entry?.sigAlg === SIG_ALG_ED25519)) {
      throw policy("ED25519_REQUIRED", "manifest has entered the Ed25519 era \u2014 refusing to append non-Ed25519 entry");
    }
    const resolved = resolveOpenSegment(dir, { cwd: dirname7(dir), key: key2, publicKey });
    const targetPath = segmentPath(dir, resolved.name);
    mkdirSync5(dirname7(targetPath), { recursive: true });
    return withManifestLock(targetPath, () => {
      const content = existsSync7(targetPath) ? readFileSync7(targetPath, "utf8") : "";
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
      if (key2) {
        entry.sigVersion = 2;
        if (isEd25519PrivateKey(key2)) {
          entry.sigAlg = SIG_ALG_ED25519;
          entry.sig = signEntryEd25519(key2, entry);
        } else {
          entry.sig = signV2(key2, entry);
        }
      }
      const descriptor = openSync8(targetPath, "a");
      try {
        writeFileSync5(descriptor, `${JSON.stringify(entry)}
`);
        fsyncSync3(descriptor);
      } finally {
        closeSync8(descriptor);
      }
      fsyncDirectory(dirname7(targetPath));
      return entry;
    });
  });
}
function recordTicketEvidence(root, {
  key: key2,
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
  const signingKey = validateKeyParam(key2);
  const dir = join11(root, ".adlc");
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
  const path = join11(root, ".adlc/manifest.jsonl");
  return withManifestLock(path, () => {
    const content = existsSync7(path) ? readFileSync7(path, "utf8") : "";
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
    const descriptor = openSync8(path, "a");
    try {
      writeFileSync5(descriptor, `${JSON.stringify(entry)}
`);
      fsyncSync3(descriptor);
    } finally {
      closeSync8(descriptor);
    }
    fsyncDirectory(dirname7(path));
    return entry;
  });
}

// packages/tickets/lib/trust-root.mjs
import { existsSync as existsSync8, lstatSync as lstatSync7, readFileSync as readFileSync8, readdirSync as readdirSync3 } from "node:fs";
import { join as join12 } from "node:path";
var STORE_MARKER = ".store.json";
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
  const directory = join12(root, ARCHIVE_DIRECTORY);
  const legacy = join12(root, LEGACY_ARCHIVE_FILE);
  assertNotSymlink(directory);
  assertNotSymlink(legacy);
  if (existsSync8(directory)) {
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
          const marker = JSON.parse(readFileSync8(join12(directory, entry.name), "utf8"));
          if (!marker || typeof marker !== "object" || typeof marker.format !== "string") return true;
          sawMarker = true;
        } catch {
          return true;
        }
        continue;
      }
      if (entry.isSymbolicLink()) assertNotSymlink(join12(directory, entry.name));
      if (!entry.isFile()) return true;
      let parsed;
      try {
        parsed = JSON.parse(readFileSync8(join12(directory, entry.name), "utf8"));
      } catch {
        return true;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.id !== "string") return true;
      if (storeDeclaresRails([parsed])) return true;
    }
    if (!sawMarker) return true;
  }
  if (existsSync8(legacy)) {
    try {
      const parsed = JSON.parse(readFileSync8(legacy, "utf8"));
      if (storeDeclaresRails(parsed?.tickets)) return true;
    } catch {
      return true;
    }
  }
  return false;
}
function manifestRecordsBypass(root) {
  const rootManifest = join12(root, ".adlc", "manifest.jsonl");
  const segments = join12(root, ".adlc", "manifest.d");
  assertNotSymlink(rootManifest);
  assertNotSymlink(segments);
  const files = [rootManifest];
  if (existsSync8(segments)) {
    try {
      for (const entry of readdirSync3(segments, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) assertNotSymlink(join12(segments, entry.name));
        if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(join12(segments, entry.name));
      }
    } catch {
      return true;
    }
  }
  for (const file of files) {
    if (!existsSync8(file)) continue;
    let text;
    try {
      text = readFileSync8(file, "utf8");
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
  assertNotSymlink(join12(root, ".adlc"));
  return storeDeclaresRails(tickets) || archiveDeclaresRails(root) || manifestRecordsBypass(root);
}
function assertWriteIsSignable({ key: key2, allowUnsigned = false } = {}) {
  const resolved = validateKeyParam(key2);
  if (resolved !== null || allowUnsigned) return;
  throw policy(
    "MANIFEST_KEY_REQUIRED",
    "this ticket store is a frozen trust root (a ticket declares rails), so mutating it is an audited override \u2014 and ADLC_MANIFEST_KEY is not set, so the audit entry would be written UNSIGNED, proving nothing about who made the change. Refusing before the write: nothing has changed.\n  Set ADLC_MANIFEST_KEY and re-run. It is commonly kept in the MAIN checkout's gitignored .env.local, which is ABSENT from a git worktree \u2014 from a worktree, export it explicitly.\n  To record an UNSIGNED audit entry on purpose, pass --allow-unsigned."
  );
}
function assertSignableTrustRootWrite(tickets, { key: key2, allowUnsigned = false, root = "." } = {}) {
  if (!repoDeclaresRails(root, tickets)) return false;
  assertWriteIsSignable({ key: key2, allowUnsigned });
  return true;
}

// packages/tickets/lib/transaction.mjs
var fileHash = (path) => sha256(readFileSync9(path));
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
function bypassAuditPlan(before, { operation, evidenceRequired, key: key2, allowUnsigned, root }) {
  if (!assertSignableTrustRootWrite(before.tickets, { key: key2, allowUnsigned, root })) return null;
  return { gate: evidenceRequired ? `ticket-${operation}` : "ticket-mutation", storeHashBefore: before.hash };
}
function applyLegacyTransaction(store, tickets, { expectedSnapshotHash, operation = "update", evidenceRequired = false, ticketId = null, beforeTicketId = null, root = ".", faultInjector = null, lock: existingLock = null, key: key2 = null, allowUnsigned = false } = {}) {
  key2 = validateKeyParam(key2);
  validateTickets(tickets);
  const transactionId = randomUUID3();
  const lock = existingLock ?? acquireTicketLock(root, { transactionId, command: `ticket:${operation}` });
  const transactionRoot = join13(root, TRANSACTION_DIRECTORY, transactionId);
  try {
    const before = store.load();
    if (expectedSnapshotHash && before.hash !== expectedSnapshotHash) throw conflict("STALE_SNAPSHOT", `expected ${expectedSnapshotHash}, found ${before.hash}`);
    const bypassAudit = transactionChangesAnything(before, tickets, []) ? bypassAuditPlan(before, { operation, evidenceRequired, key: key2, allowUnsigned, root }) : null;
    const target = resolve4(store.path);
    const recordedTarget = journalPath(root, target);
    const stage = join13(transactionRoot, "stage", basename(store.path));
    const backup = join13(transactionRoot, "backup", basename(store.path));
    durableMkdir(dirname8(stage));
    durableMkdir(dirname8(backup));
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
    durableWrite(join13(transactionRoot, "journal.json"), `${JSON.stringify(journal, null, 2)}
`);
    faultInjector?.("journal-prepared", { transactionId, operations: 1 });
    const temporary = `${target}.txn-${transactionId}`;
    durableCopy(stage, temporary);
    durableRename(temporary, target);
    faultInjector?.("operation-applied:1", { transactionId, operation: journal.operations[0] });
    const after = store.load();
    if (after.hash !== afterHash) throw invalid("TRANSACTION_VERIFY_FAILED", `transaction produced ${after.hash}, expected ${afterHash}`);
    if (evidenceRequired || bypassAudit) recordTicketEvidence(root, {
      key: key2,
      transactionId,
      operation,
      ticketId,
      ticketHash: journal.afterTicketHash,
      storeHash: after.hash,
      ...bypassAudit ? { gate: bypassAudit.gate, bypass: true, storeHashBefore: bypassAudit.storeHashBefore } : {}
    });
    journal.state = "complete";
    durableWrite(join13(transactionRoot, "journal.json"), `${JSON.stringify(journal, null, 2)}
`);
    durableRemove(transactionRoot, { recursive: true, force: true });
    return after;
  } catch (error) {
    if (!existsSync9(join13(transactionRoot, "journal.json")) && existsSync9(transactionRoot)) durableRemove(transactionRoot, { recursive: true, force: true });
    throw error;
  } finally {
    if (!existingLock) releaseTicketLock(lock);
  }
}

// packages/tickets/lib/stores/legacy.mjs
function repositoryRootFor(path, explicit) {
  if (explicit !== null && explicit !== void 0) return explicit;
  const parent = dirname9(path);
  if (basename2(path) === basename2(LEGACY_FILE) && basename2(parent) === dirname9(LEGACY_FILE)) {
    return dirname9(parent);
  }
  throw invalid(
    "AMBIGUOUS_STORE_ROOT",
    `cannot infer which repository governs ${path}: it is not the canonical <root>/${LEGACY_FILE} layout, so the trust-root evidence (archive, manifest, recorded overrides) would be read from the wrong directory and a frozen store could be written keylessly. Pass an explicit { root }.`
  );
}
var LegacyTicketStore = class {
  constructor(path = LEGACY_FILE) {
    this.path = path;
  }
  exists() {
    return existsSync10(this.path);
  }
  /**
   * `root` is where the trust-root evidence is read from — the archive, the manifest,
   * and the recorded overrides that decide whether this store is frozen. It is
   * INFERRED only for the canonical `<root>/.adlc/tickets.json` layout, which keeps
   * the 1.x one-argument call working; anywhere else it must be passed, because
   * guessing wrong is not a cosmetic error (see repositoryRootFor).
   */
  write(tickets, { key: key2 = null, allowUnsigned = false, root = null } = {}) {
    return applyLegacyTransaction(this, tickets, {
      root: repositoryRootFor(this.path, root),
      operation: "update",
      key: key2,
      allowUnsigned
    });
  }
  load() {
    if (!this.exists()) throw operational("STORE_NOT_FOUND", `tickets file not found: ${this.path}`);
    const stat = lstatSync8(this.path);
    if (stat.isSymbolicLink() || !stat.isFile()) throw invalid("UNSAFE_STORE_PATH", `${this.path} must be a regular file`);
    const parentStat = lstatSync8(dirname9(this.path));
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) throw invalid("UNSAFE_STORE_PATH", `${dirname9(this.path)} must be a real directory`);
    let parsed;
    try {
      parsed = JSON.parse(readFileSync10(this.path, "utf8"));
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

// packages/tickets/lib/store.mjs
var rooted = (root, path) => isAbsolute3(path) ? path : join14(root, path);
function pendingTransactions(root = ".") {
  const path = join14(root, TRANSACTION_DIRECTORY);
  if (!existsSync11(path)) return [];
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
  const legacy = new LegacyTicketStore(join14(root, LEGACY_FILE));
  const directory = new DirectoryTicketStore(join14(root, ACTIVE_DIRECTORY));
  if (legacy.exists() && directory.exists()) throw conflict("AMBIGUOUS_STORE", "both .adlc/tickets.json and .adlc/tickets/ exist; complete or roll back migration");
  if (directory.exists()) return directory;
  if (legacy.exists()) return legacy;
  throw operational("STORE_NOT_FOUND", `no ticket store found under ${resolve5(root)}`);
}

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
function ticketStoreExists(root = ".", override = null) {
  if (override) return existsSync12(isAbsolute4(override) ? override : join15(root, override));
  return existsSync12(join15(root, ".adlc/tickets.json")) || existsSync12(join15(root, ".adlc/tickets/.store.json"));
}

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
        const key2 = extractSimplePropKey(commentFree, pStart, keyEnd);
        props.push({ start: pStart, end: pEnd, key: key2 });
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
import { lstatSync as lstatSync11, realpathSync, statSync } from "node:fs";
import { dirname as dirname11, isAbsolute as isAbsolute5, join as join16 } from "node:path";
function resolveTrustedBinary(name, pathEnv) {
  for (const { candidate, rejection } of binaryCandidates(name, pathEnv)) {
    if (rejection === null) return candidate;
  }
  return null;
}
function isOwnGroup(gid, selfUid, selfGid) {
  if (typeof gid !== "number") return false;
  if (selfGid !== null) return gid === selfGid;
  if (selfUid !== process.getuid?.()) return false;
  return Boolean(process.getgroups?.().includes(gid));
}
function ownershipRejection({ file, link, dir, ancestors = [] }, selfUid, selfGid = null) {
  if (file.uid === selfUid) {
    const fileMask = isOwnGroup(file.gid, selfUid, selfGid) ? 2 : 18;
    if ((file.mode & fileMask) !== 0) return "it is writable by group or others";
    const dirMask = dir && isOwnGroup(dir.gid, selfUid, selfGid) ? 2 : 18;
    if (dir && (dir.mode & dirMask) !== 0) return "its directory is writable by group or others";
    return null;
  }
  if (file.uid !== 0) return `it is owned by uid ${file.uid}, not by you or by root`;
  const locked = (st) => st.uid === 0 && (st.mode & 18) === 0;
  if (!locked(file)) return "it is root-owned but writable by group or others";
  const isSymlink = (link.mode & 61440) === 40960;
  if (link.uid !== 0 || !isSymlink && !locked(link)) return "it is reached through a link that root does not own";
  if (!locked(dir)) return "its directory is not root-owned or is writable by group or others";
  if (!ancestors.every(locked)) return "a directory above it is not root-owned or is writable by group or others";
  return null;
}
function ancestorDirs(file) {
  const out = [];
  for (let d = dirname11(file); ; d = dirname11(d)) {
    out.push(d);
    if (dirname11(d) === d) return out;
  }
}
function candidateAncestors(candidate, dir, name) {
  return [...ancestorDirs(realpathSync(candidate)), ...ancestorDirs(join16(realpathSync(dir), name))];
}
function binaryCandidates(name, pathEnv) {
  if (typeof pathEnv !== "string" || pathEnv.length === 0) return [];
  const sep2 = process.platform === "win32" ? ";" : ":";
  const selfUid = typeof process.getuid === "function" ? process.getuid() : null;
  const out = [];
  for (const dir of pathEnv.split(sep2)) {
    if (!dir) continue;
    const candidate = join16(dir, name);
    let file;
    try {
      file = statSync(candidate);
    } catch {
      continue;
    }
    if (!file.isFile()) continue;
    let stats = null;
    try {
      stats = candidateStats(candidate, dir, name, file, selfUid);
    } catch {
    }
    out.push({ candidate, rejection: candidateRejection(dir, stats, selfUid) });
  }
  return out;
}
function candidateStats(candidate, dir, name, file, selfUid) {
  const stats = { file, link: lstatSync11(candidate), dir: statSync(dir) };
  if (file.uid === 0 && file.uid !== selfUid) {
    stats.ancestors = candidateAncestors(candidate, dir, name).map((d) => statSync(d));
  }
  return stats;
}
function candidateRejection(dir, stats, selfUid, selfGid = null) {
  if (!isAbsolute5(dir)) return "it is reached through a relative PATH entry, which resolves inside the repository";
  if (dir.includes("node_modules")) return "it is inside node_modules, where a repository could have placed it";
  if (stats === null) return "its link or a directory above it could not be inspected";
  return selfUid === null ? null : ownershipRejection(stats, selfUid, selfGid);
}
var HOOK_SECRET_ENV_VARS = Object.freeze([
  "ADLC_MANIFEST_KEY",
  "ADLC_MANIFEST_PRIVATE_KEY",
  "ADLC_ADMIN_KEY",
  "ADLC_SIGNING_KEY"
]);
function scrubHookSecrets(env = process.env, names = HOOK_SECRET_ENV_VARS) {
  const out = {};
  if (!env || typeof env !== "object") return out;
  const blocked = new Set(Array.isArray(names) ? names : HOOK_SECRET_ENV_VARS);
  for (const [key2, value] of Object.entries(env)) {
    if (blocked.has(key2)) continue;
    out[key2] = value;
  }
  return out;
}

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
function isUntrustedPathDir(dir) {
  if (typeof dir !== "string" || dir.length === 0) return true;
  if (!isAbsolute6(dir)) return true;
  if (dir.toLowerCase().includes("node_modules")) return true;
  if (dir.split(/[\\/]/).some((seg) => seg === "." || seg === "..")) return true;
  return false;
}
function stripTrailingPathSeparators(dir) {
  if (dir.length <= 1) return dir;
  const trimmed2 = dir.replace(/(?<![\\/])[\\/]+$/, "");
  if (trimmed2.length === 0) return dir[0];
  if (/^[A-Za-z]:$/.test(trimmed2)) return `${trimmed2}${dir[trimmed2.length]}`;
  return trimmed2;
}
function sanitizeTrustedPath(pathEnv, { sep: sep2 = delimiter, execDir = dirname12(process.execPath) } = {}) {
  if (typeof pathEnv !== "string" || pathEnv.length === 0) return "";
  let realExecDir = null;
  try {
    realExecDir = realpathSync2(execDir);
  } catch {
  }
  const kept = [];
  for (const dir of pathEnv.split(sep2)) {
    if (isUntrustedPathDir(dir)) continue;
    let realDir = dir;
    try {
      realDir = realpathSync2(dir);
    } catch (err) {
      if (err?.code === "ELOOP") continue;
      try {
        if (lstatSync12(stripTrailingPathSeparators(dir)).isSymbolicLink()) continue;
      } catch {
      }
      kept.push(dir);
      continue;
    }
    if (isUntrustedPathDir(realDir)) continue;
    if (process.platform !== "win32") {
      try {
        const st = statSync2(realDir);
        if ((st.mode & 2) !== 0 && realDir !== realExecDir) continue;
      } catch {
        continue;
      }
    }
    kept.push(dir);
  }
  return kept.join(sep2);
}
function buildTrustedChildEnv(env = process.env, { keyed = false, key: key2 = void 0 } = {}) {
  const childEnv = scrubHookSecrets(env);
  for (const k of Object.keys(childEnv)) {
    if (k === "PATH" || process.platform === "win32" && k.toUpperCase() === "PATH") {
      if (typeof childEnv[k] === "string") {
        const sanitized = sanitizeTrustedPath(childEnv[k]);
        if (sanitized.length > 0) childEnv[k] = sanitized;
        else delete childEnv[k];
      }
    }
  }
  const effectiveKey = key2 !== void 0 ? key2 : keyed ? env?.ADLC_MANIFEST_KEY : null;
  if (typeof effectiveKey === "string" && effectiveKey.length > 0) {
    childEnv.ADLC_MANIFEST_KEY = effectiveKey;
  }
  return childEnv;
}
function resolveTrustedBin(name, pathEnv, impl = resolveTrustedBinary) {
  if (impl !== resolveTrustedBinary) {
    return impl(name, pathEnv);
  }
  const cleanPath = sanitizeTrustedPath(pathEnv);
  if (!cleanPath) return null;
  return impl(name, cleanPath);
}
var NODE_SHEBANG_RE = /^#!\s*(?:\/\S*\/env\s+(?:-[^\s]+\s+)*node(?:\.exe)?|\/\S*\/node(?:\.exe)?)(?:\s|$)/i;
function isNodeScriptPath(filePath) {
  if (/\.(?:mjs|cjs|js)$/i.test(filePath)) return true;
  let fd;
  try {
    fd = openSync9(filePath, "r");
    const buf = Buffer.allocUnsafe(256);
    const n = readSync5(fd, buf, 0, buf.length, 0);
    const firstLine = buf.toString("utf8", 0, n).split(/\r?\n/, 1)[0] ?? "";
    return NODE_SHEBANG_RE.test(firstLine);
  } catch {
    return false;
  } finally {
    if (fd !== void 0) {
      try {
        closeSync9(fd);
      } catch {
      }
    }
  }
}
function resolveTrustedNodeInvocation(bin, args = [], { execPath = process.execPath } = {}) {
  if (typeof bin !== "string" || bin.length === 0) return { command: bin, args };
  if (!bin.includes("/") && !bin.includes("\\")) return { command: bin, args };
  let realBin;
  try {
    realBin = realpathSync2(bin);
  } catch {
    return { command: bin, args };
  }
  if (isNodeScriptPath(realBin)) {
    return { command: execPath, args: [realBin, ...args] };
  }
  return { command: bin, args };
}

// plugins/adlc-cursor/lib/mcp-build-metadata.mjs
var SOURCE_MCP_BUILD_METADATA = Object.freeze({
  pluginVersion: "1.13.0",
  bundledDependencies: Object.freeze({
    "@adlc/core": "1.13.0",
    "@adlc/tickets": "1.13.0"
  }),
  esbuildVersion: "0.28.1"
});
var MCP_BUILD_METADATA = typeof define_ADLC_MCP_BUILD_METADATA_default === "undefined" ? SOURCE_MCP_BUILD_METADATA : Object.freeze(define_ADLC_MCP_BUILD_METADATA_default);

// plugins/adlc-cursor/lib/workspace-resolve.mjs
import { existsSync as existsSync13, mkdirSync as mkdirSync6, readFileSync as readFileSync11, renameSync as renameSync3, writeFileSync as writeFileSync6 } from "node:fs";
import { dirname as dirname13, isAbsolute as isAbsolute7, join as join17, normalize as normalize2, resolve as pathResolve } from "node:path";

// plugins/adlc-cursor/constants.mjs
var SESSION_TTL_MS = 30 * 60 * 1e3;

// plugins/adlc-cursor/lib/session-identity.mjs
var PAYLOAD_SESSION_KEYS = Object.freeze(["session_id", "sessionId", "conversation_id", "conversationId"]);
var REJECTED_AS_SESSION_KEYS = Object.freeze(["thread_id", "threadId", "generation_id", "generationId"]);

// plugins/adlc-cursor/lib/session-state.mjs
var LOCK_WAIT_BUF = new Int32Array(new SharedArrayBuffer(4));

// plugins/adlc-cursor/lib/workspace-resolve.mjs
function normalizeRootPath(raw) {
  if (typeof raw !== "string") return null;
  let p = raw.trim();
  if (!p) return null;
  const win = p.match(/^\/([a-zA-Z]):\/(.*)$/);
  if (win) p = `${win[1]}:\\${win[2].replace(/\//g, "\\")}`;
  p = normalize2(p);
  try {
    if (existsSync13(p)) return pathResolve(p);
  } catch {
  }
  return isAbsolute7(p) ? p : null;
}
function isAdlcBearing(root, env = process.env) {
  if (!root) return false;
  const override = env.ADLC_TICKET_STORE ?? env.ADLC_TICKETS ?? null;
  if (ticketStoreExists(root, override)) return true;
  return existsSync13(join17(root, ".adlc", "tickets.json")) || existsSync13(join17(root, ".adlc", "tickets")) || existsSync13(join17(root, ".adlc", "ticket-transactions"));
}
function classifyRoot(root, env = process.env) {
  let snapshot;
  try {
    const store = detectTicketStore({
      root,
      ticketStore: env.ADLC_TICKET_STORE,
      legacyTickets: env.ADLC_TICKETS,
      env
    });
    snapshot = store.load();
  } catch (err) {
    return {
      kind: "error-bearing",
      root,
      code: err?.code || "STORE_LOAD",
      message: err?.message || String(err)
    };
  }
  const against = resolveActiveTicketAgainst(snapshot, { root, env, allowLegacyPointer: true });
  if (!against.ok) {
    return { kind: "error-bearing", root, code: against.code, message: against.message };
  }
  if (!against.value) {
    return { kind: "inactive", root, ticketId: null };
  }
  return {
    kind: "active-ticket-bearing",
    root,
    ticketId: against.value.id,
    warnings: against.value.warnings ?? []
  };
}
function resolveConsumerWorkspace(payload = {}, env = process.env) {
  const roots = [];
  const wr = payload.workspace_roots ?? payload.workspaceRoots;
  if (Array.isArray(wr)) {
    for (const r of wr) {
      const n = normalizeRootPath(r);
      if (n) roots.push(n);
    }
  }
  const envRoot = normalizeRootPath(env.CURSOR_PROJECT_DIR);
  if (envRoot) roots.push(envRoot);
  const unique = [...new Set(roots)];
  const bearing = unique.filter((r) => isAdlcBearing(r, env));
  const classified = bearing.map((r) => classifyRoot(r, env));
  const errors = classified.filter((c) => c.kind === "error-bearing");
  if (errors.length) {
    return {
      outcome: "error",
      root: null,
      ticketId: null,
      errorClass: errors[0].code,
      message: errors.map((e) => `${e.root}: ${e.message}`).join("; "),
      candidates: classified
    };
  }
  const active = classified.filter((c) => c.kind === "active-ticket-bearing");
  if (active.length === 1) {
    return {
      outcome: "active",
      root: active[0].root,
      ticketId: active[0].ticketId,
      candidates: classified
    };
  }
  if (active.length > 1) {
    return {
      outcome: "ambiguous",
      root: null,
      ticketId: null,
      message: active.map((a) => `${a.root}\u2192${a.ticketId}`).join("; "),
      candidates: classified
    };
  }
  const inactive = classified.filter((c) => c.kind === "inactive");
  if (inactive.length === 1) {
    return {
      outcome: "inactive",
      root: inactive[0].root,
      ticketId: null,
      candidates: classified
    };
  }
  if (inactive.length > 1) {
    const prefer = envRoot && inactive.find((i) => i.root === envRoot);
    const chosen = prefer || inactive.find((i) => unique.includes(i.root)) || inactive[0];
    return {
      outcome: "inactive",
      root: chosen.root,
      ticketId: null,
      candidates: classified
    };
  }
  return {
    outcome: "unresolved",
    root: null,
    ticketId: null,
    message: "no host-supplied ADLC-bearing consumer root",
    candidates: classified
  };
}

// plugins/adlc-cursor/lib/mcp-file-uri.mjs
function fileUriToPath(uri) {
  if (typeof uri !== "string" || !uri.trim()) return null;
  let raw = uri.trim();
  if (!/^file:/i.test(raw)) return null;
  try {
    const u = new URL(raw);
    let pathname = decodeURIComponent(u.pathname || "");
    if (/^\/[A-Za-z]:\//.test(pathname)) pathname = pathname.slice(1);
    if (u.hostname && u.hostname !== "localhost" && u.hostname !== "") {
      pathname = `//${u.hostname}${pathname}`;
    }
    return normalizeRootPath(pathname) || (pathname ? normalizeRootPath(pathname.replace(/\//g, "\\")) : null) || pathname || null;
  } catch {
    return null;
  }
}
function rootUriToPath(uri) {
  if (typeof uri !== "string" || !uri.trim()) return null;
  const raw = uri.trim();
  if (/^file:/i.test(raw)) return fileUriToPath(raw);
  const windows = raw.match(/^([A-Za-z]):[\\/](.*)$/);
  if (windows) {
    return normalizeRootPath(raw) || `${windows[1]}:\\${windows[2].replace(/\//g, "\\")}`;
  }
  const cursorWindows = raw.match(/^\/([A-Za-z]):\/(.*)$/);
  if (cursorWindows) {
    return normalizeRootPath(raw) || `${cursorWindows[1]}:\\${cursorWindows[2].replace(/\//g, "\\")}`;
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]+:/.test(raw)) return null;
  if (!raw.startsWith("/")) return null;
  return normalizeRootPath(raw);
}
function decodeRootsListResult(result) {
  const roots = result?.roots;
  if (!Array.isArray(roots)) {
    return { ok: false, message: "roots/list result must contain a roots array" };
  }
  const out = [];
  for (const [index, root] of roots.entries()) {
    if (!root || typeof root !== "object" || Array.isArray(root)) {
      return { ok: false, message: `Root at index ${index} must be an object with a uri` };
    }
    const uri = root.uri;
    if (typeof uri !== "string" || !uri.trim()) {
      return { ok: false, message: `Root at index ${index} must have a uri` };
    }
    const path = rootUriToPath(uri);
    if (!path) {
      return { ok: false, message: `Root at index ${index} has an unsupported or relative uri` };
    }
    out.push(path);
  }
  return { ok: true, paths: [...new Set(out)] };
}

// plugins/adlc-cursor/lib/mcp-hostenv.mjs
function resolveHostEnvRoot(env = process.env) {
  const raw = env.ADLC_CURSOR_MCP_ROOT ?? env.CURSOR_PROJECT_DIR ?? null;
  if (typeof raw !== "string" || !raw.trim()) {
    return {
      ok: false,
      code: "HOST_ENV_ABSENT",
      message: "ADLC MCP host-env root absent (set ADLC_CURSOR_MCP_ROOT for tests). Production uses the lifecycle Roots proxy; process.cwd() is never used."
    };
  }
  const root = normalizeRootPath(raw.trim());
  if (!root) {
    return { ok: false, code: "HOST_ENV_INVALID", message: `host env root is not a usable absolute path: ${raw}` };
  }
  if (!isAdlcBearing(root, env)) {
    return { ok: false, code: "HOST_ENV_NOT_ADLC", message: `host env root is not ADLC-bearing: ${root}` };
  }
  const classified = classifyRoot(root, env);
  if (classified.kind === "error-bearing") {
    return { ok: false, code: classified.code || "HOST_ENV_ERROR", message: classified.message };
  }
  return { ok: true, root };
}

// plugins/adlc-cursor/lib/mcp-json-rpc-bridge.mjs
function isJsonObject(message) {
  return message !== null && typeof message === "object" && !Array.isArray(message);
}
function isJsonRpcResponse(message) {
  return message && typeof message === "object" && !Object.hasOwn(message, "method") && (Object.hasOwn(message, "result") || Object.hasOwn(message, "error"));
}
function isJsonRpcMethodMessage(message) {
  return message && typeof message === "object" && typeof message.method === "string";
}
function hasJsonRpcRequestId(message) {
  return isJsonRpcMethodMessage(message) && message.id !== void 0 && message.id !== null;
}
function key(id) {
  return `${typeof id}:${JSON.stringify(id)}`;
}
var JsonRpcIdBridge = class {
  #clientToChildSequence = 0;
  #childToClientSequence = 0;
  #clientToChild = /* @__PURE__ */ new Map();
  #childToClient = /* @__PURE__ */ new Map();
  forwardClientRequest(message, child, generation) {
    if (!hasJsonRpcRequestId(message)) {
      return message;
    }
    const id = `__adlc_proxy_to_child_${++this.#clientToChildSequence}`;
    this.#clientToChild.set(key(id), {
      child,
      generation,
      originalId: message.id
    });
    return { ...message, id };
  }
  forwardChildRequest(message, child, generation) {
    if (!hasJsonRpcRequestId(message)) {
      return message;
    }
    const id = `__adlc_proxy_to_client_${++this.#childToClientSequence}`;
    this.#childToClient.set(key(id), {
      child,
      generation,
      originalId: message.id
    });
    return { ...message, id };
  }
  takeClientResponse(id, child, generation) {
    return this.#take(this.#clientToChild, id, child, generation);
  }
  takeChildResponse(id, child, generation) {
    return this.#take(this.#childToClient, id, child, generation);
  }
  clear(child = null) {
    this.#clear(this.#clientToChild, child);
    this.#clear(this.#childToClient, child);
  }
  #take(mappings, id, child, generation) {
    const mapping = mappings.get(key(id));
    if (!mapping) {
      return null;
    }
    mappings.delete(key(id));
    if (mapping.child !== child || mapping.generation !== generation) {
      return null;
    }
    return mapping;
  }
  #clear(mappings, child) {
    for (const [id, mapping] of mappings) {
      if (!child || mapping.child === child) {
        mappings.delete(id);
      }
    }
  }
};

// plugins/adlc-cursor/lib/mcp-proxy-runtime.mjs
var ClientRequests = class {
  #fail;
  #inFlight = /* @__PURE__ */ new Map();
  #pending = [];
  constructor(fail3) {
    this.#fail = fail3;
  }
  queue(message) {
    this.#pending.push(message);
  }
  track(message) {
    if (typeof message.method === "string" && message.id !== void 0 && message.id !== null) {
      this.#inFlight.set(this.#key(message.id), message);
    }
  }
  complete(id) {
    const key2 = this.#key(id);
    if (!this.#inFlight.has(key2)) {
      return false;
    }
    this.#inFlight.delete(key2);
    return true;
  }
  flush(forward) {
    const pending = this.#pending;
    this.#pending = [];
    for (const message of pending) {
      this.track(message);
      forward(message);
    }
  }
  failPending(message, code = -32e3) {
    const pending = this.#pending;
    this.#pending = [];
    this.#failAll(pending, message, code);
  }
  failInFlight(message, code = -32e3) {
    const inFlight = [...this.#inFlight.values()];
    this.#inFlight.clear();
    this.#failAll(inFlight, message, code);
  }
  #failAll(requests, message, code) {
    for (const request of requests) {
      this.#fail(request.id, message, code);
    }
  }
  // JSON-RPC ids may be number or string; 1 and '1' are distinct requests.
  #key(id) {
    return `${typeof id}:${JSON.stringify(id)}`;
  }
};
function retireChildProcess(child, childReadline, timers, timeoutMs = 500, killTimeoutMs = 2e3) {
  if (childReadline) {
    try {
      childReadline.close();
    } catch {
    }
  }
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve8) => {
    let settled = false;
    const ownTimers = /* @__PURE__ */ new Set();
    const finish = () => {
      if (settled) return;
      settled = true;
      child.removeListener("exit", finish);
      child.removeListener("error", finish);
      for (const timer of ownTimers) {
        clearTimeout(timer);
        timers.delete(timer);
      }
      ownTimers.clear();
      resolve8();
    };
    const schedule = (callback, delayMs) => {
      const timer = setTimeout(() => {
        ownTimers.delete(timer);
        timers.delete(timer);
        callback();
      }, delayMs);
      ownTimers.add(timer);
      timers.add(timer);
    };
    child.once("exit", finish);
    child.once("error", finish);
    try {
      child.kill("SIGTERM");
    } catch {
      finish();
      return;
    }
    schedule(() => {
      try {
        const signaled = child.kill("SIGKILL");
        if (!signaled) {
          finish();
          return;
        }
      } catch {
        finish();
        return;
      }
      schedule(() => {
        process.stderr.write(
          `adlc-mcp-wrapper: child ${child.pid ?? "?"} did not exit ${killTimeoutMs}ms after SIGKILL; continuing
`
        );
        finish();
      }, killTimeoutMs);
    }, timeoutMs);
  });
}

// plugins/adlc-cursor/lib/mcp-spawn.mjs
import { accessSync, constants as constants2, statSync as statSync3 } from "node:fs";
import { dirname as dirname14, join as join18 } from "node:path";
function isRunnableFile(path) {
  try {
    const stat = statSync3(path);
    accessSync(path, constants2.R_OK);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}
function nodeModulesForPrefix(prefix, platform) {
  if (platform === "win32") {
    return [join18(prefix, "node_modules")];
  }
  return [join18(prefix, "lib", "node_modules"), join18(prefix, "node_modules")];
}
function npmGlobalRoots(env, platform, execPath) {
  const roots = [];
  const add = (root) => {
    if (root && !roots.includes(root)) {
      roots.push(root);
    }
  };
  const prefix = env.npm_config_prefix ?? env.NPM_CONFIG_PREFIX;
  if (prefix) {
    for (const root of nodeModulesForPrefix(prefix, platform)) {
      add(root);
    }
  }
  const binDir = dirname14(execPath);
  if (platform === "win32") {
    add(join18(binDir, "node_modules"));
    if (env.APPDATA) {
      add(join18(env.APPDATA, "npm", "node_modules"));
    }
  } else {
    add(join18(binDir, "..", "lib", "node_modules"));
    add(join18(binDir, "node_modules"));
  }
  if (env.NODE_PATH) {
    for (const root of env.NODE_PATH.split(platform === "win32" ? ";" : ":")) {
      add(root);
    }
  }
  if (env.VOLTA_HOME) {
    add(join18(env.VOLTA_HOME, "tools", "image", "packages", "@adlc", "cli", "node_modules"));
  }
  if (env.PNPM_HOME) {
    for (const version of ["5", "6", "7", "8", "9", "10"]) {
      add(join18(env.PNPM_HOME, "global", version, "node_modules"));
    }
  }
  return roots;
}
function entryAt(nodeModules) {
  return join18(nodeModules, "@adlc", "cli", "bin", "adlc.mjs");
}
function resolveAdlcMcpSpawn(env = process.env, platform = process.platform, {
  execPath = process.execPath,
  isFile = isRunnableFile,
  resolveTrustedBinaryImpl = resolveTrustedBinary,
  allowBareFallback = false
} = {}) {
  if (env.ADLC_CLI_BIN) {
    return {
      command: execPath,
      args: [env.ADLC_CLI_BIN, "mcp-server"],
      resolved: true,
      probed: [env.ADLC_CLI_BIN]
    };
  }
  const probed = [];
  for (const nodeModules of npmGlobalRoots(env, platform, execPath)) {
    const entry = entryAt(nodeModules);
    probed.push(entry);
    if (isFile(entry)) {
      return { command: execPath, args: [entry, "mcp-server"], resolved: true, probed };
    }
  }
  if (platform !== "win32") {
    const trusted = resolveTrustedBin("adlc", env.PATH, resolveTrustedBinaryImpl);
    if (trusted) {
      const inv = resolveTrustedNodeInvocation(trusted, ["mcp-server"], { execPath });
      return {
        command: inv.command,
        args: inv.args,
        resolved: true,
        probed: [...probed, trusted]
      };
    }
    if (allowBareFallback) {
      return {
        command: "adlc",
        args: ["mcp-server"],
        resolved: false,
        probed,
        diagnostic: `ADLC MCP CLI was not found in the Node/npm global locations (${probed.join(", ")}); falling back to adlc on PATH`
      };
    }
  }
  return {
    command: null,
    args: [],
    resolved: false,
    probed,
    diagnostic: `ADLC MCP CLI was not found in the Node/npm global locations (${probed.join(", ")}). Install @adlc/cli globally for the Node Cursor uses, or set ADLC_CLI_BIN to its adlc.mjs entrypoint`
  };
}

// plugins/adlc-cursor/lib/mcp-roots-proxy.mjs
var VERSION = MCP_BUILD_METADATA.pluginVersion;
var ROOTS_REQ_PREFIX = "__adlc_roots_list_";
var ROOTS_RESPONSE_TIMEOUT_MS = 1e4;
var PRE_INITIALIZED_TIMEOUT_MS = 1e4;
var CHILD_HANDSHAKE_TIMEOUT_MS = 1e4;
var CHILD_HANDSHAKE_TIMEOUT_CODE = -32001;
function send(stream, message) {
  stream.write(`${JSON.stringify(message)}
`);
}
function failClosed(output, id, message, code = -32e3) {
  if (id !== void 0 && id !== null) {
    send(output, { jsonrpc: "2.0", id, error: { code, message } });
  }
}
function mcpRootFromWorkspace(workspace) {
  if (!workspace)
    return {
      ok: false,
      code: "UNRESOLVED",
      message: "no workspace resolution"
    };
  if (workspace.outcome === "active" || workspace.outcome === "inactive") {
    if (!workspace.root)
      return {
        ok: false,
        code: "UNRESOLVED",
        message: "resolved outcome without root"
      };
    return {
      ok: true,
      root: workspace.root,
      outcome: workspace.outcome,
      ticketId: workspace.ticketId ?? null
    };
  }
  return {
    ok: false,
    code: workspace.outcome?.toUpperCase?.() || "UNRESOLVED",
    message: workspace.message || `MCP refuses to launch (${workspace.outcome})`
  };
}
async function runRootsProxy({
  input = process.stdin,
  output = process.stdout,
  env = process.env,
  spawnImpl = spawn3,
  allowHostEnvFallback = false,
  platform = process.platform,
  signalSource,
  rootsResponseTimeoutMs = ROOTS_RESPONSE_TIMEOUT_MS,
  preInitializedTimeoutMs = PRE_INITIALIZED_TIMEOUT_MS,
  childHandshakeTimeoutMs = CHILD_HANDSHAKE_TIMEOUT_MS,
  childRetirementTimeoutMs = 500
} = {}) {
  let child = null;
  let childRl = null;
  let childAcceptingRequests = false;
  let boundRoot = null;
  let generation = 1;
  let rootsRequestSequence = 0;
  let activeRootsRequest = null;
  const idBridge = new JsonRpcIdBridge();
  let initializeReceived = false;
  let initializedReceived = false;
  let initializationExpired = false;
  let clientHasRoots = false;
  let binding = false;
  let shuttingDown = false;
  let rebindTail = Promise.resolve();
  const retirementTimers = /* @__PURE__ */ new Set();
  const retirementPromises = /* @__PURE__ */ new Set();
  let preInitializedTimer = null;
  let childHandshakeWait = null;
  const requests = new ClientRequests(
    (id, message, code) => failClosed(output, id, message, code)
  );
  const clearChildHandshakeWait = (childProcess) => {
    if (!childHandshakeWait || childProcess && childHandshakeWait.child !== childProcess) {
      return;
    }
    clearTimeout(childHandshakeWait.timer);
    childHandshakeWait = null;
  };
  const waitForRetirements = async () => {
    await Promise.all([...retirementPromises]);
  };
  const retireSpecificChild = (retiringChild, retiringRl) => {
    clearChildHandshakeWait(retiringChild);
    idBridge.clear(retiringChild);
    const retirement = retireChildProcess(
      retiringChild,
      retiringRl,
      retirementTimers,
      childRetirementTimeoutMs
    );
    retirementPromises.add(retirement);
    void retirement.finally(() => retirementPromises.delete(retirement));
    return retirement;
  };
  const retireChild = () => {
    const retiringChild = child;
    const retiringRl = childRl;
    child = null;
    childRl = null;
    childAcceptingRequests = false;
    return retireSpecificChild(retiringChild, retiringRl);
  };
  const bindChild = (root) => {
    const myGen = generation;
    const target = resolveAdlcMcpSpawn(env, platform, { allowBareFallback: spawnImpl !== spawn3 });
    if (!target.command) {
      const message = target.diagnostic;
      requests.failPending(message);
      requests.failInFlight(message);
      return { ok: false, message };
    }
    try {
      child = spawnImpl(target.command, target.args, {
        cwd: root,
        env: { ...buildTrustedChildEnv(env), ADLC_CURSOR_MCP_BOUND_ROOT: root },
        stdio: ["pipe", "pipe", "inherit"]
      });
    } catch (err) {
      const message = `ADLC MCP child failed to spawn: ${err.message}`;
      child = null;
      childRl = null;
      boundRoot = null;
      requests.failPending(message);
      requests.failInFlight(message);
      return { ok: false, message };
    }
    boundRoot = root;
    childAcceptingRequests = false;
    binding = true;
    const childHandshakeId = `__adlc_child_init_${myGen}`;
    const childProcess = child;
    const readline = createInterface2({
      input: childProcess.stdout,
      crlfDelay: Infinity
    });
    childRl = readline;
    const state = {
      error: null,
      exited: false,
      processClosed: false,
      readlineClosed: false,
      terminal: false,
      handshakeComplete: false,
      retired: false
    };
    const clearBoundChild = () => {
      if (child !== childProcess) return;
      idBridge.clear(childProcess);
      child = null;
      childRl = null;
      childAcceptingRequests = false;
      boundRoot = null;
      binding = false;
    };
    const stopAcceptingRequests = () => {
      if (child !== childProcess) return;
      childAcceptingRequests = false;
      boundRoot = null;
      binding = false;
    };
    const failAfterOutputDrains = () => {
      if (state.retired || myGen !== generation) return;
      if (state.terminal || !state.readlineClosed || !state.exited && !state.processClosed && !state.error)
        return;
      state.terminal = true;
      clearChildHandshakeWait(childProcess);
      clearBoundChild();
      const message = state.error ? `ADLC MCP child failed${target.diagnostic ? ` (${target.diagnostic})` : ""}: ${state.error.message}` : "ADLC MCP child exited before replying";
      requests.failPending(message);
      requests.failInFlight(message);
    };
    const closeReadlineAfterOutput = () => {
      try {
        readline.close();
      } catch {
      }
    };
    readline.on("close", () => {
      state.readlineClosed = true;
      failAfterOutputDrains();
    });
    childProcess.stdout.on("end", closeReadlineAfterOutput);
    childProcess.stdout.on("close", closeReadlineAfterOutput);
    childProcess.stdin.on("error", (err) => {
      if (myGen !== generation || state.retired) return;
      state.error = err;
      if (state.exited || state.processClosed) {
        failAfterOutputDrains();
        return;
      }
      state.retired = true;
      clearChildHandshakeWait(childProcess);
      clearBoundChild();
      const message = `ADLC MCP child stdin failed: ${err.message}`;
      requests.failPending(message);
      requests.failInFlight(message);
      void retireSpecificChild(childProcess, readline);
    });
    readline.on("line", (line) => {
      if (myGen !== generation || state.retired) return;
      if (!line.trim()) return;
      try {
        const parsed = JSON.parse(line);
        const isResponse = isJsonRpcResponse(parsed);
        if (!state.handshakeComplete && parsed.id === childHandshakeId && isResponse) {
          state.handshakeComplete = true;
          clearChildHandshakeWait(childProcess);
          if (parsed.error) {
            const message = `ADLC MCP child initialization failed: ${parsed.error.message || "error"}`;
            state.retired = true;
            clearBoundChild();
            requests.failPending(
              message,
              Number.isInteger(parsed.error.code) ? parsed.error.code : -32e3
            );
            requests.failInFlight(
              message,
              Number.isInteger(parsed.error.code) ? parsed.error.code : -32e3
            );
            process.stderr.write(`adlc-mcp-wrapper: ${message}
`);
            void retireSpecificChild(childProcess, readline);
            return;
          }
          if (!state.exited && !state.processClosed && !state.error && child === childProcess) {
            send(childProcess.stdin, {
              jsonrpc: "2.0",
              method: "notifications/initialized",
              params: {}
            });
            childAcceptingRequests = true;
            binding = false;
            flushPending();
          }
          return;
        }
        if (!state.handshakeComplete) return;
        if (isResponse) {
          const mapping = idBridge.takeClientResponse(
            parsed.id,
            childProcess,
            myGen
          );
          if (!mapping || !requests.complete(mapping.originalId)) {
            return;
          }
          send(output, { ...parsed, id: mapping.originalId });
          return;
        }
        if (isJsonRpcMethodMessage(parsed)) {
          send(
            output,
            idBridge.forwardChildRequest(parsed, childProcess, myGen)
          );
          return;
        }
      } catch {
      }
      output.write(`${line}
`);
    });
    childProcess.on("exit", () => {
      clearChildHandshakeWait(childProcess);
      if (myGen !== generation) return;
      state.exited = true;
      stopAcceptingRequests();
      failAfterOutputDrains();
    });
    childProcess.on("close", () => {
      clearChildHandshakeWait(childProcess);
      if (myGen !== generation) return;
      state.processClosed = true;
      stopAcceptingRequests();
      closeReadlineAfterOutput();
      failAfterOutputDrains();
    });
    childProcess.on("error", (err) => {
      clearChildHandshakeWait(childProcess);
      if (myGen !== generation) return;
      state.error = err;
      stopAcceptingRequests();
      if (childProcess.stdout.readableEnded || childProcess.stdout.destroyed)
        closeReadlineAfterOutput();
      failAfterOutputDrains();
    });
    childHandshakeWait = {
      child: childProcess,
      timer: setTimeout(() => {
        if (childHandshakeWait?.child !== childProcess) {
          return;
        }
        childHandshakeWait = null;
        if (shuttingDown || myGen !== generation || state.handshakeComplete || state.retired || child !== childProcess) {
          return;
        }
        state.retired = true;
        clearBoundChild();
        const message = `ADLC MCP child initialization timed out after ${childHandshakeTimeoutMs}ms`;
        requests.failPending(message, CHILD_HANDSHAKE_TIMEOUT_CODE);
        requests.failInFlight(message, CHILD_HANDSHAKE_TIMEOUT_CODE);
        process.stderr.write(`adlc-mcp-wrapper: ${message}
`);
        void retireSpecificChild(childProcess, readline);
      }, childHandshakeTimeoutMs)
    };
    send(childProcess.stdin, {
      jsonrpc: "2.0",
      id: childHandshakeId,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "adlc-cursor-proxy", version: VERSION }
      }
    });
    return { ok: true };
  };
  const flushPending = () => {
    if (!child?.stdin || !childAcceptingRequests) return;
    requests.flush(
      (msg) => send(child.stdin, idBridge.forwardClientRequest(msg, child, generation))
    );
  };
  const resolveAndBindFromPaths = (paths) => {
    const rootsOnlyEnv = { ...env };
    delete rootsOnlyEnv.CURSOR_PROJECT_DIR;
    const workspace = resolveConsumerWorkspace(
      { workspace_roots: paths },
      rootsOnlyEnv
    );
    const picked = mcpRootFromWorkspace(workspace);
    if (!picked.ok) {
      return picked;
    }
    const bound = bindChild(picked.root);
    if (!bound.ok)
      return { ok: false, code: "SPAWN_FAILED", message: bound.message };
    return picked;
  };
  const tryHostEnvBind = () => {
    if (!allowHostEnvFallback) return null;
    const host = resolveHostEnvRoot(env);
    if (!host.ok) return host;
    const bound = bindChild(host.root);
    if (!bound.ok)
      return { ok: false, code: "SPAWN_FAILED", message: bound.message };
    return { ok: true, root: host.root, via: "host-env" };
  };
  const retireActiveRootsRequest = () => {
    if (!activeRootsRequest) {
      return;
    }
    if (activeRootsRequest.timer) clearTimeout(activeRootsRequest.timer);
    activeRootsRequest = null;
  };
  const clearPreInitializedWait = () => {
    if (preInitializedTimer) {
      clearTimeout(preInitializedTimer);
    }
    preInitializedTimer = null;
  };
  const startPreInitializedWait = () => {
    clearPreInitializedWait();
    preInitializedTimer = setTimeout(() => {
      preInitializedTimer = null;
      if (initializedReceived || shuttingDown) {
        return;
      }
      initializationExpired = true;
      const message = `client did not send notifications/initialized within ${preInitializedTimeoutMs}ms`;
      requests.failPending(message);
      process.stderr.write(`adlc-mcp-wrapper: ${message}
`);
    }, preInitializedTimeoutMs);
  };
  const requestRoots = () => {
    if (shuttingDown) {
      return;
    }
    const id = `${ROOTS_REQ_PREFIX}${generation}_${++rootsRequestSequence}`;
    activeRootsRequest = { id, generation, timer: null };
    send(output, { jsonrpc: "2.0", id, method: "roots/list", params: {} });
    activeRootsRequest.timer = setTimeout(() => {
      if (activeRootsRequest?.id !== id) return;
      retireActiveRootsRequest();
      binding = false;
      const message = `roots/list timed out after ${rootsResponseTimeoutMs}ms`;
      requests.failPending(message);
      process.stderr.write(`adlc-mcp-wrapper: ${message}
`);
    }, rootsResponseTimeoutMs);
  };
  return new Promise((resolvePromise) => {
    const lines = createInterface2({ input, crlfDelay: Infinity });
    const signals = signalSource === void 0 ? input === process.stdin ? process : null : signalSource;
    let shutdownPromise = null;
    const shutdown = () => {
      if (shutdownPromise) return shutdownPromise;
      shutdownPromise = (async () => {
        shuttingDown = true;
        generation += 1;
        retireActiveRootsRequest();
        idBridge.clear();
        clearPreInitializedWait();
        requests.failPending("ADLC MCP proxy is shutting down");
        requests.failInFlight("ADLC MCP proxy is shutting down");
        await rebindTail;
        await retireChild();
        await waitForRetirements();
        for (const timer of retirementTimers) clearTimeout(timer);
        retirementTimers.clear();
        signals?.removeListener("SIGTERM", onSignal);
        signals?.removeListener("SIGINT", onSignal);
        resolvePromise();
      })();
      return shutdownPromise;
    };
    const onSignal = () => {
      lines.close();
      input.destroy?.();
      void shutdown();
    };
    signals?.on("SIGTERM", onSignal);
    signals?.on("SIGINT", onSignal);
    lines.on("line", async (line) => {
      if (!line.trim()) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (!isJsonObject(msg)) return;
      const isResponse = isJsonRpcResponse(msg);
      if (activeRootsRequest && msg.id === activeRootsRequest.id && activeRootsRequest.generation === generation && isResponse) {
        retireActiveRootsRequest();
        binding = false;
        if (msg.error) {
          requests.failPending(
            `roots/list failed: ${msg.error.message || "error"}`,
            Number.isInteger(msg.error.code) ? msg.error.code : -32e3
          );
          process.stderr.write(
            `adlc-mcp-wrapper: roots/list error \u2014 ${msg.error.message}
`
          );
          return;
        }
        const decoded = decodeRootsListResult(msg.result);
        if (!decoded.ok) {
          process.stderr.write(
            `adlc-mcp-wrapper: INVALID_ROOTS: ${decoded.message}
`
          );
          requests.failPending(`INVALID_ROOTS: ${decoded.message}`);
          return;
        }
        const picked = resolveAndBindFromPaths(decoded.paths);
        if (!picked.ok) {
          process.stderr.write(
            `adlc-mcp-wrapper: ${picked.code}: ${picked.message}
`
          );
          requests.failPending(`${picked.code}: ${picked.message}`);
        }
        return;
      }
      if (isResponse) {
        const mapping = idBridge.takeChildResponse(msg.id, child, generation);
        if (mapping && child?.stdin && childAcceptingRequests && boundRoot && !binding) {
          send(child.stdin, { ...msg, id: mapping.originalId });
        }
        return;
      }
      if (msg.method === "initialize") {
        const caps = msg.params?.capabilities ?? {};
        clientHasRoots = Boolean(caps.roots);
        send(output, {
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: msg.params?.protocolVersion ?? "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "adlc-cursor", version: VERSION }
          }
        });
        initializeReceived = true;
        if (!initializedReceived) {
          startPreInitializedWait();
        }
        return;
      }
      if (msg.method === "notifications/initialized") {
        if (!initializeReceived || initializedReceived) return;
        clearPreInitializedWait();
        initializedReceived = true;
        initializationExpired = false;
        if (clientHasRoots) {
          binding = true;
          requestRoots();
          return;
        }
        const host = tryHostEnvBind();
        if (!host || !host.ok) {
          requests.failPending(
            host?.message || "client lacks roots capability; refusing to guess cwd"
          );
          process.stderr.write(
            "adlc-mcp-wrapper: client lacks roots capability; refusing to guess cwd. Install @adlc/cli and use a Roots-capable Cursor build.\n"
          );
        }
        return;
      }
      if (msg.method === "notifications/roots/list_changed") {
        if (shuttingDown) {
          return;
        }
        if (!clientHasRoots) {
          process.stderr.write(
            "adlc-mcp-wrapper: ignoring roots/list_changed from a client without Roots capability\n"
          );
          return;
        }
        const reason = "ADLC MCP roots changed; request failed during rebind";
        requests.failPending(reason);
        requests.failInFlight(reason);
        idBridge.clear();
        generation += 1;
        const rebindGeneration = generation;
        retireActiveRootsRequest();
        boundRoot = null;
        binding = true;
        rebindTail = rebindTail.then(async () => {
          await retireChild();
          await waitForRetirements();
          if (!shuttingDown && rebindGeneration === generation && initializedReceived && clientHasRoots) {
            requestRoots();
          }
        });
        return;
      }
      if (child?.stdin && childAcceptingRequests && boundRoot && !binding) {
        requests.track(msg);
        send(
          child.stdin,
          idBridge.forwardClientRequest(msg, child, generation)
        );
        return;
      }
      if (msg.method === "tools/call" || msg.method === "tools/list") {
        if (!initializeReceived) {
          failClosed(output, msg.id, "ADLC MCP proxy not initialized");
          return;
        }
        if (!initializedReceived || binding) {
          if (!initializedReceived && initializationExpired) {
            failClosed(
              output,
              msg.id,
              `client did not send notifications/initialized within ${preInitializedTimeoutMs}ms`
            );
            return;
          }
          requests.queue(msg);
          return;
        }
        if (!boundRoot) {
          const host = tryHostEnvBind();
          if (host?.ok) {
            requests.queue(msg);
            flushPending();
            return;
          }
          failClosed(
            output,
            msg.id,
            host?.message || "ADLC MCP proxy not bound to a consumer root (Roots unresolved or refused)"
          );
          return;
        }
      }
      if (msg.method?.startsWith("notifications/")) return;
      if (msg.id !== void 0) {
        failClosed(
          output,
          msg.id,
          `ADLC MCP proxy not bound to a consumer root yet (${msg.method})`
        );
      }
    });
    lines.on("close", () => {
      void shutdown();
    });
  });
}

// plugins/adlc-cursor/bin/adlc-mcp-wrapper.mjs
async function main() {
  await runRootsProxy({
    input: process.stdin,
    output: process.stdout,
    env: process.env,
    allowHostEnvFallback: false
  });
}
function canonicalPath(path) {
  try {
    return realpathSync3(path);
  } catch {
    return resolve7(path);
  }
}
if (process.argv[1] && canonicalPath(fileURLToPath2(import.meta.url)) === canonicalPath(process.argv[1])) {
  main().catch((err) => {
    process.stderr.write(`adlc-mcp-wrapper: ${err?.message ?? err}
`);
    process.exit(1);
  });
}
