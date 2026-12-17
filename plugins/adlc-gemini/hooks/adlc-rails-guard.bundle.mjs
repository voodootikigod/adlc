#!/usr/bin/env node

// packages/hook-engine/lib/cli-gemini.mjs
import { realpathSync as realpathSync9 } from "node:fs";
import { basename as basename5 } from "node:path";
import { fileURLToPath as fileURLToPath5 } from "node:url";

// packages/hook-engine/lib/entry.mjs
import { closeSync as closeSync11, lstatSync as lstatSync13, openSync as openSync11, readSync as readSync6, realpathSync as realpathSync4, statSync as statSync2 } from "node:fs";
import { delimiter, dirname as dirname13, isAbsolute as isAbsolute7, resolve as resolve9 } from "node:path";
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
  return new Promise((resolve14, reject) => {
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
        resolve14(stdout);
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
  return new Promise((resolve14, reject) => {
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
        resolve14({ text: out.trimEnd(), usage: null });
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

// packages/core/lib/ledger.mjs
import { closeSync as closeSync2, existsSync, fsyncSync, mkdirSync, openSync as openSync2, readFileSync as readFileSync2, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { dirname as dirname2, join as join3 } from "node:path";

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
var TOKEN_SEPARATORS = /[\s"'`(){}\[\],:;=]+/;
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

// packages/core/lib/cli.mjs
function isPlainObject2(value) {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

// packages/core/lib/ledger.mjs
var ADLC_DIR = ".adlc";
function ledgerPath(name, dir = ADLC_DIR) {
  return join3(dir, `${name}.jsonl`);
}
var LOCK_RETRY_DELAY_MS = 5;
var LOCK_MAX_RETRIES = 400;
var LOCK_STALE_MS = 6e4;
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
  const lockPath = `${target}.lock`;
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
      fd = openSync2(lockPath, "wx");
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        const current = JSON.parse(readFileSync2(lockPath, "utf8"));
        if (isStaleLockOwner(current, { isPidAlive: isPidAlive2, procStartTime, staleMs, now })) unlinkSync(lockPath);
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
        const current = JSON.parse(readFileSync2(lockPath, "utf8"));
        if (current.token === owner.token) unlinkSync(lockPath);
      } catch {
      }
    }
  }
  throw new Error(
    `could not acquire ledger lock: ${lockPath} (held > ${retries * delayMs}ms) \u2014 a previous writer may have been killed; remove ${lockPath} if no ADLC process is running`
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
var FINDINGS_LEDGER = "findings";
var MAX_FINDING_DESC = 600;
var MAX_FINDING_ENTRY = 4e3;
var MAX_FINDING_LINES = 10;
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
import { existsSync as existsSync12, lstatSync as lstatSync9, readdirSync as readdirSync4 } from "node:fs";
import { isAbsolute as isAbsolute3, join as join15, resolve as resolve5 } from "node:path";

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
var DirectoryTicketStore = class {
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

// packages/tickets/lib/stores/legacy.mjs
import { existsSync as existsSync11, lstatSync as lstatSync8, readFileSync as readFileSync12 } from "node:fs";
import { basename as basename2, dirname as dirname10 } from "node:path";

// packages/tickets/lib/transaction.mjs
import { existsSync as existsSync10, readFileSync as readFileSync11 } from "node:fs";
import { basename, dirname as dirname9, isAbsolute as isAbsolute2, join as join14, relative as relative2, resolve as resolve4 } from "node:path";
import { randomUUID as randomUUID5 } from "node:crypto";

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

// packages/tickets/lib/evidence.mjs
import { closeSync as closeSync9, existsSync as existsSync8, fsyncSync as fsyncSync4, mkdirSync as mkdirSync6, openSync as openSync9, readFileSync as readFileSync9, writeFileSync as writeFileSync6 } from "node:fs";
import { createHmac as createHmac2 } from "node:crypto";
import { dirname as dirname8, join as join12 } from "node:path";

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
import { randomUUID as randomUUID3 } from "node:crypto";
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
function writeFileAtomic(filePath, content, options = {}) {
  let st = null;
  try {
    st = lstatSync4(filePath);
  } catch {
  }
  if (st && st.isSymbolicLink()) {
    throw new Error("refusing to write through symlink: " + filePath);
  }
  const mode = options.mode ?? (st ? st.mode & 511 : 384);
  const tmpPath = `${filePath}.tmp-${process.pid}-${randomUUID3()}`;
  let fd = null;
  let closed = false;
  try {
    fd = openSync4(tmpPath, "wx", mode);
    writeFileSync3(fd, content);
    fsyncSync2(fd);
    closeSync4(fd);
    closed = true;
    renameSync2(tmpPath, filePath);
  } catch (err) {
    if (fd !== null && !closed) {
      try {
        closeSync4(fd);
      } catch {
      }
    }
    try {
      unlinkSync2(tmpPath);
    } catch {
    }
    throw err;
  }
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
import { randomUUID as randomUUID4 } from "node:crypto";
import { hostname as hostname3 } from "node:os";
import { dirname as dirname6 } from "node:path";
var sleep2 = (milliseconds) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
function withManifestLock(path, fn, { retries = 400, delayMs = 5 } = {}) {
  const lockPath = `${path}.lock`;
  mkdirSync4(dirname6(path), { recursive: true });
  const owner = { version: 1, token: randomUUID4(), pid: process.pid, hostname: hostname3(), startedAt: (/* @__PURE__ */ new Date()).toISOString() };
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let descriptor;
    try {
      descriptor = openSync5(lockPath, "wx");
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
        const current = JSON.parse(readFileSync5(lockPath, "utf8"));
        if (current.token === owner.token) unlinkSync3(lockPath);
      } catch {
      }
    }
  }
  throw conflict("MANIFEST_LOCK_TIMEOUT", `could not acquire manifest lock: ${lockPath}`);
}

// packages/tickets/lib/manifest-segments.mjs
import { existsSync as existsSync7, readFileSync as readFileSync8 } from "node:fs";
import { join as join11 } from "node:path";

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
var ADMIN_PUB_FILENAME = "admin.pub";
var PRIVATE_KEY_ENV = "ADLC_MANIFEST_PRIVATE_KEY";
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
    const hasAnchor2 = Object.hasOwn(entry, "anchor");
    if (isFirst) {
      firstAnchor = hasAnchor2 ? entry.anchor : void 0;
      if (anchorOnFirst && !hasAnchor2) {
        return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "segment first entry missing required anchor field" }, `chain broken at seq ${entry.seq} (line ${lineNo}): segment first entry missing required anchor field`);
      }
      if (!anchorOnFirst && hasAnchor2) {
        return fail3(lineNo - 1, { seq: entry.seq, lineNo, reason: "root entry must not carry an anchor field" }, `chain broken at seq ${entry.seq} (line ${lineNo}): root entry must not carry an anchor field`);
      }
    } else if (hasAnchor2) {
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

// packages/tickets/lib/manifest-ed25519-epoch.mjs
import { join as join8 } from "node:path";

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

// packages/tickets/lib/manifest-ed25519-cutover.mjs
var CHECKPOINT_LINE1_LIMIT_BYTES = 48 * 1024;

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

// packages/tickets/lib/manifest-segments.mjs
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

// packages/tickets/lib/evidence.mjs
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
var AUDIT_FIELDS = ["bypass", "op", "ticketId", "storeHashBefore", "storeHashAfter", "ticketIds"];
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

// packages/tickets/lib/trust-root.mjs
import { existsSync as existsSync9, lstatSync as lstatSync7, readFileSync as readFileSync10, readdirSync as readdirSync3 } from "node:fs";
import { join as join13 } from "node:path";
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

// packages/tickets/lib/transaction.mjs
var fileHash = (path) => sha256(readFileSync11(path));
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
  const transactionId = randomUUID5();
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

// packages/tickets/lib/stores/legacy.mjs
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
var LegacyTicketStore = class {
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

// packages/tickets/lib/store.mjs
var rooted = (root, path) => isAbsolute3(path) ? path : join15(root, path);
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

// packages/tickets/lib/generated-glob-match.mjs
var SLASH = "/".charCodeAt(0);

// packages/tickets/lib/manifest-rails.mjs
var MANIFEST_BASENAMES = Object.freeze(["package.json", "plugin.json", "marketplace.json"]);

// packages/tickets/lib/rail-existence.mjs
var GIT_MAX_BUFFER2 = 256 * 1024 * 1024;

// packages/tickets/lib/rail-index.mjs
import { createHmac as createHmac3 } from "node:crypto";
import { lstatSync as lstatSync10, readFileSync as readFileSync13, readdirSync as readdirSync5 } from "node:fs";
import { dirname as dirname11, join as join16, resolve as resolve6 } from "node:path";
var ACTIVE_RAIL_INDEX_FILE = ".adlc/.active-rail-index.json";
var MAX_INDEX_BYTES = 1024 * 1024;
var MAX_MEMORY_CACHE_ENTRIES = 64;
var memoryCache = /* @__PURE__ */ new Map();
function cleanRails(rails) {
  if (!Array.isArray(rails)) return [];
  return rails.filter((r) => typeof r === "string" && r.trim()).map((r) => r.trim());
}
function filterActiveTickets(tickets) {
  const done = new Set(tickets.filter((t) => t.completed === true).map((t) => t.id));
  if (done.size === 0) return tickets;
  return tickets.filter((t) => !done.has(t.id)).map(
    (t) => Array.isArray(t.edges) && t.edges.some((e) => done.has(e.to)) ? { ...t, edges: t.edges.filter((e) => !done.has(e.to)) } : t
  );
}
function mergeActiveRails(active) {
  const railSet = /* @__PURE__ */ new Set();
  for (const t of active) {
    for (const r of cleanRails(t.rails)) railSet.add(r);
  }
  return [...railSet];
}
function failResult(error) {
  return { ok: false, tickets: [], activeTicket: null, rails: [], boundTicket: false, source: "error", error };
}
function computeDirectoryStoreFingerprint(storePath) {
  try {
    const dirStat = lstatSync10(storePath);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
    const entries = readdirSync5(storePath, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    const lowerNames = /* @__PURE__ */ new Set();
    let sawManifest = false;
    const lines = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isFile()) return null;
      const lower = entry.name.toLowerCase();
      if (lowerNames.has(lower)) return null;
      lowerNames.add(lower);
      if (entry.name === ".store.json") sawManifest = true;
      else if (!entry.name.endsWith(".json")) return null;
      const stat = lstatSync10(join16(storePath, entry.name));
      if (stat.isSymbolicLink() || !stat.isFile()) return null;
      lines.push(`${entry.name}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`);
    }
    if (!sawManifest) return null;
    return sha256(lines.join("\n"));
  } catch {
    return null;
  }
}
function resolveVerifier(root, key, env) {
  const adminPub = readAdminPublicKey(join16(root, ".adlc"));
  const publicKey = adminPub.status === "ok" ? adminPub.publicKey : null;
  const verifyKey = key !== void 0 ? key : resolveKeyFromEnv(env);
  return { verifyKey, publicKey };
}
function tryReadSignedIndex(root, expectedFingerprint, verifyKey, publicKey) {
  if (!verifyKey && !publicKey) return null;
  try {
    const indexPath = join16(root, ACTIVE_RAIL_INDEX_FILE);
    const parentStat = lstatSync10(dirname11(indexPath));
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) return null;
    const stat = lstatSync10(indexPath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_INDEX_BYTES) return null;
    const doc = JSON.parse(readFileSync13(indexPath, "utf8"));
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
    if (doc.version !== 1 || doc.sigVersion !== 2 || doc.storeFingerprint !== expectedFingerprint) return null;
    if (!Array.isArray(doc.rails) || !Array.isArray(doc.activeTickets)) return null;
    if (!doc.rails.every((r) => typeof r === "string")) return null;
    if (!entrySigValid(verifyKey, doc, { publicKey })) return null;
    return { ok: true, tickets: doc.activeTickets, activeTicket: doc.activeTickets[0] ?? null, rails: doc.rails, boundTicket: false, source: "index-cache", error: null };
  } catch {
    return null;
  }
}
function tryWriteSignedIndex(root, fingerprint, activeTickets2, rails, key) {
  if (typeof key !== "string" || key.length === 0) return;
  try {
    const indexPath = join16(root, ACTIVE_RAIL_INDEX_FILE);
    const parentStat = lstatSync10(dirname11(indexPath));
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) return;
    const doc = isEd25519PrivateKey(key) ? { version: 1, storeFingerprint: fingerprint, activeTickets: activeTickets2, rails, sigVersion: 2, sigAlg: SIG_ALG_ED25519 } : { version: 1, storeFingerprint: fingerprint, activeTickets: activeTickets2, rails, sigVersion: 2 };
    doc.sig = isEd25519PrivateKey(key) ? signEntryEd25519(key, doc) : createHmac3("sha256", key).update(canonicalEntryBytes(doc)).digest("hex");
    writeFileAtomic(indexPath, `${JSON.stringify(doc)}
`);
  } catch {
  }
}
function resolveFromSnapshot(snapshot, root, env, source) {
  const active = filterActiveTickets(snapshot.tickets ?? []);
  const resolved = resolveActiveTicketAgainst(snapshot, { root, env });
  if (!resolved.ok) return failResult(`invalid active ticket selection: ${resolved.message ?? "conflict"}`);
  if (resolved.value !== null) {
    const selected = resolved.value.ticket;
    if (selected.completed === true) return failResult(`active ticket "${selected.id}" is already completed`);
    return { ok: true, tickets: active, activeTicket: selected, rails: cleanRails(selected.rails), boundTicket: true, source, error: null };
  }
  return { ok: true, tickets: active, activeTicket: active[0] ?? null, rails: mergeActiveRails(active), boundTicket: false, source, error: null };
}
function rememberSnapshot(storeKey, fingerprint, snapshot) {
  if (memoryCache.size >= MAX_MEMORY_CACHE_ENTRIES && !memoryCache.has(storeKey)) {
    memoryCache.delete(memoryCache.keys().next().value);
  }
  memoryCache.set(storeKey, { storeFingerprint: fingerprint, snapshot });
}
function readActiveRailIndex(root, { storeOverride = null, env = process.env, writeCache = false, key = void 0 } = {}) {
  if (!root) return { ok: true, tickets: [], activeTicket: null, rails: [], boundTicket: false, source: "none", error: null };
  let store;
  try {
    store = detectTicketStore({ root, ticketStore: storeOverride ?? void 0, allowRecovery: true, env });
  } catch (err) {
    return failResult(`ticket store unreadable: ${err?.message ?? String(err)}`);
  }
  const resolvedId = resolveActiveTicketId({ root, env });
  if (!resolvedId.ok) return failResult(`invalid active ticket selection: ${resolvedId.message ?? "conflict"}`);
  const isDirectoryStore = store instanceof DirectoryTicketStore;
  const storeKey = isDirectoryStore ? resolve6(store.path) : null;
  const fp = isDirectoryStore ? computeDirectoryStoreFingerprint(store.path) : null;
  const { verifyKey, publicKey } = resolveVerifier(root, key, env);
  if (fp !== null && storeKey !== null) {
    const mem = memoryCache.get(storeKey);
    if (mem && mem.storeFingerprint === fp) {
      return resolveFromSnapshot(mem.snapshot, root, env, "memory-cache");
    }
    if (resolvedId.value === null) {
      const cached = tryReadSignedIndex(root, fp, verifyKey, publicKey);
      if (cached) return cached;
    }
  }
  let snapshot;
  try {
    snapshot = store.load();
  } catch (err) {
    return failResult(`ticket store unreadable: ${err?.message ?? String(err)}`);
  }
  if (fp !== null && storeKey !== null) rememberSnapshot(storeKey, fp, snapshot);
  const result = resolveFromSnapshot(snapshot, root, env, "full-load");
  if (result.ok && !result.boundTicket && writeCache && fp !== null) {
    tryWriteSignedIndex(root, fp, result.tickets, result.rails, verifyKey);
  }
  return result;
}

// packages/tickets/lib/prompt.mjs
import { createInterface } from "node:readline/promises";

// packages/tickets/lib/manifest-compact-plan.mjs
var LINE1_BUDGET_BYTES = 48 * 1024;

// packages/tickets/lib/stores/git-tree.mjs
var MAX_BUFFER = 64 * 1024 * 1024;

// packages/core/lib/glob.mjs
var SLASH2 = "/".charCodeAt(0);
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
var F_SQ = 0;
var F_ANSIC = 1;
var F_BT = 2;
var F_DQ = 3;
var F_PARAM = 4;
var F_CMDSUB = 5;
var F_PAREN = 6;
var KIND_MASK = 7;
var B_WORD_START = 1 << 3;
var B_DQ_PARAM = 1 << 4;
var B_EXTGLOB = 1 << 5;
function isWordSeparator(ch) {
  return ch === " " || ch === "	" || ch === "\n" || ch === ";" || ch === "&" || ch === "|" || ch === "<" || ch === ">" || ch === "(" || ch === ")";
}
function isCommentBoundary(ch) {
  return ch === " " || ch === "	" || ch === "\n" || ch === ";" || ch === "&" || ch === "|";
}
var isIdentChar = (ch) => ch >= "a" && ch <= "z" || ch >= "A" && ch <= "Z" || ch >= "0" && ch <= "9" || ch === "_";
var isLineCont = (s, i) => s[i + 1] === "\n" || s[i + 1] === "\r" && s[i + 2] === "\n";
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

// packages/core/lib/shell-expansions.mjs
var EXPANSION_DOLLAR_NEXT = /^[A-Za-z_@*#?$!0-9-]$/;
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

// packages/core/lib/shell-words.mjs
var NON_POSIX_WHITESPACE_RE = /[\r\v\f\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]/;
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

// packages/core/lib/shell-lexer.mjs
var FD_DUP_WORD_RE = /^(?:[0-9]+-?|-)$/;
var N_PAREN = 0;
var N_PARAM = 1;
var N_BRACKET = 2;
var N_BRACE = 3;
var isIdentChar2 = (ch) => ch >= "a" && ch <= "z" || ch >= "A" && ch <= "Z" || ch >= "0" && ch <= "9" || ch === "_";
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

// packages/core/lib/shell-keywords.mjs
var SHELL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
var COPROC_COMPOUND_OPENERS = /* @__PURE__ */ new Set(["(", "{", "((", "[[", "if", "for", "while", "until", "case", "select"]);
var SHELL_CONTROL_KEYWORDS = /* @__PURE__ */ new Set(["if", "then", "elif", "else", "while", "until", "do", "in"]);
var SHELL_COMPOUND_CLOSERS = /* @__PURE__ */ new Set(["}", "fi", "done", "esac"]);
var ARITH_BODY_OPENERS = /* @__PURE__ */ new Set(["then", "do", "{"]);
var COND_BODY_OPENERS = /* @__PURE__ */ new Set(["then", "do"]);
var INNER_CASE_PRECEDERS = /* @__PURE__ */ new Set([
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
var INNER_ESAC_PRECEDERS = /* @__PURE__ */ new Set([")", "}", "fi", "done", "esac", "]]", "in"]);
var MAX_ARITH_DEPTH = 64;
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

// packages/core/lib/shell-prefix.mjs
var ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
var SYSTEM_BIN_PATH_RE = /^\/(?:usr\/(?:local\/)?)?s?bin\/[A-Za-z0-9._+-]+$/;
var SAFE_ENV_VARS = /* @__PURE__ */ new Set([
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
var CWD_ENV_VARS = /* @__PURE__ */ new Set(["CDPATH", "GIT_DIR", "GIT_WORK_TREE"]);
var SUDO_VAL_OPTS = [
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
var isDangerousEnvVar = (name) => !SAFE_ENV_VARS.has(name);
var isBenignLocalAssignVar = (name) => typeof name === "string" && name.length > 0 && !/[A-Z]/.test(name) && !name.startsWith("npm_config_");
var isCwdEnvVar = (name) => CWD_ENV_VARS.has(name);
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
var SHELL_BIN_VERBS = /* @__PURE__ */ new Set(["sh", "bash", "dash", "zsh", "ksh", "fish"]);
var INTERPRETER_VERBS = /* @__PURE__ */ new Set(["python", "python3", "perl", "ruby", "php", "lua", "deno", "bun"]);
var INTERPRETER_MUTATION_API_RE = /(?:writeFile|appendFile|rmSync|renameSync|copyFile|truncateSync|mkdirSync|write_text|write_bytes)/;
var FILE_RUBY_WRITE_RE = /\bFile\.(?:write|open)\b/;
var NODE_OPAQUE_LOADER_RE = /^(?:-r(?:=|$|\S)|--(?:require|import|loader|experimental-loader|test-global-setup)(?:=|$))/;
var NODE_EVAL_FLAG_RE = /^(?:-[a-zA-Z]*[ep]|--eval|--print)(?:=|$)/;
var SHORT_C_FLAG_RE = /^-[a-zA-Z]*c$/;
var SHORT_E_FLAG_RE = /^-[a-zA-Z]*e$/;
var VERSION_HELP_LONG_ONLY = /* @__PURE__ */ new Set(["--version", "--help"]);
var VERSION_HELP_PY_NET = /* @__PURE__ */ new Set(["-V", "--version", "-h", "--help"]);
var VERSION_HELP_NODE_NPM = /* @__PURE__ */ new Set(["-v", "--version", "-h", "--help"]);
var VERSION_HELP_FILE = /* @__PURE__ */ new Set(["-v", "--version", "--help"]);
var SAFE_VERSION_HELP_FLAGS = /* @__PURE__ */ new Map([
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
  const trimmed2 = raw.trim();
  if (!trimmed2 || /[\u0000-\u001f\u007f]/.test(raw)) return false;
  const norm = trimmed2.replace(/\\/g, "/");
  if (norm.startsWith("/") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(norm)) return false;
  return !norm.split("/").includes("..");
}
var SAFE_TEST_DIR_RE = /(?:^|\/)(?:tests?|specs?|__tests__)(?:\/|$)/i;
function isSafeTestTargetPath(tok) {
  const norm = tok.replace(/\\/g, "/");
  if (SAFE_TEST_DIR_RE.test(norm)) return true;
  const base = norm.slice(norm.lastIndexOf("/") + 1).toLowerCase();
  const testIdx = base.indexOf(".test.");
  if (testIdx !== -1 && testIdx + 6 < base.length) return true;
  const specIdx = base.indexOf(".spec.");
  return specIdx !== -1 && specIdx + 6 < base.length;
}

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
var SED_SAFE_LONG_BOOL_FLAGS = /* @__PURE__ */ new Set([
  "--quiet",
  "--silent",
  "--regexp-extended",
  "--posix",
  "--unbuffered",
  "--separate",
  "--null-data",
  "--sandbox"
]);
var SED_SAFE_SHORT_BOOL_FLAGS = /* @__PURE__ */ new Set(["n", "r", "E", "u", "s", "z"]);
var SED_SAFE_SUB_FLAGS = /* @__PURE__ */ new Set(["g", "p", "i", "I", "m", "M", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
var SED_SUBST_SCRIPT_RE = /^[0-9$,/\\!\s]*[sy]([^\w\s\\]).*\1/;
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

// packages/core/lib/shell-commands.mjs
var GIT_VALUE_GLOBAL_FLAGS = /* @__PURE__ */ new Set([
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
var GIT_SAFE_GLOBAL_FLAGS = /* @__PURE__ */ new Set([
  "--no-pager",
  "--no-replace-objects",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-optional-locks",
  "--no-advice"
]);
var HOLLOW_TEST_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set(["--json", "--dry-run", "--help", "-h", "--version"]);
var HOLLOW_TEST_SAFE_VALUE_FLAGS = /* @__PURE__ */ new Set(["--base", "--max", "--files", "--timeout-ms"]);
var PREFLIGHT_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
  "--json",
  "--gh",
  "--llm",
  "--help",
  "-h",
  "--version",
  "--no-mutation",
  "--skip-mutation"
]);
var PREFLIGHT_SAFE_VALUE_FLAGS = /* @__PURE__ */ new Set(["--base"]);
var RAILS_GUARD_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
  "--json",
  "--help",
  "-h",
  "--version",
  "--quiet",
  "-q",
  "--strict"
]);
var RAILS_GUARD_SAFE_VALUE_FLAGS = /* @__PURE__ */ new Set(["--base", "--ticket", "--tickets", "--rails"]);
var MUTATING_BRANCH_FLAGS = /* @__PURE__ */ new Set([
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
var READONLY_BRANCH_FLAGS = /* @__PURE__ */ new Set([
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
var LISTING_BRANCH_FLAGS = /* @__PURE__ */ new Set([
  "-l",
  "--list",
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged"
]);
var NODE_TEST_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
  "--test",
  "--test-only",
  "--test-force-exit",
  "--experimental-test-coverage",
  "--no-warnings",
  "--enable-source-maps"
]);
var NODE_TEST_SAFE_VALUE_FLAGS = /* @__PURE__ */ new Set([
  "--test-name-pattern",
  "--test-skip-pattern",
  "--test-concurrency",
  "--test-timeout",
  "--test-shard"
]);
var SAFE_TEST_REPORTERS = /* @__PURE__ */ new Set(["spec", "tap", "dot", "junit", "lcov"]);
var NODE_CHECK_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
  "--check",
  "-c",
  "--no-warnings",
  "--experimental-strip-types"
]);
var NODE_CHECK_SAFE_INPUT_TYPES = /* @__PURE__ */ new Set(["module", "commonjs"]);
var NPM_TEST_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
  "--silent",
  "-s",
  "--if-present",
  "--workspaces",
  "-ws",
  "--no-audit",
  "--no-fund"
]);
var NPM_TEST_PASSTHROUGH_BOOL_FLAGS = /* @__PURE__ */ new Set([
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
var NPM_TEST_PASSTHROUGH_VALUE_FLAGS = /* @__PURE__ */ new Set([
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
var GIT_READONLY_SUBCOMMANDS = /* @__PURE__ */ new Set([
  "status",
  "diff",
  "show",
  "log",
  "rev-parse",
  "ls-files"
]);
var SAFE_STDOUT_VERBS = /* @__PURE__ */ new Set([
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
  const trimmed2 = val.trim();
  if (!trimmed2 || trimmed2.startsWith("-")) return false;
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

// packages/core/lib/shell-filters.mjs
var CURL_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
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
var CURL_SAFE_VALUE_LONG = /* @__PURE__ */ new Set([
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
var CURL_SAFE_BOOL_SHORT = /* @__PURE__ */ new Set(["s", "S", "f", "L", "I", "i", "k", "v", "G", "N", "0", "4", "6"]);
var CURL_SAFE_VALUE_SHORT = /* @__PURE__ */ new Set(["X", "H", "d", "A", "e", "u", "m"]);
var WGET_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
  "--quiet",
  "--no-verbose",
  "--server-response",
  "--no-check-certificate",
  "--inet4-only",
  "--inet6-only"
]);
var WGET_SAFE_VALUE_LONG = /* @__PURE__ */ new Set([
  "--header",
  "--timeout",
  "--tries",
  "--user-agent",
  "--referer"
]);
var WGET_SAFE_BOOL_SHORT = /* @__PURE__ */ new Set(["q", "S", "4", "6"]);
var WGET_SAFE_VALUE_SHORT = /* @__PURE__ */ new Set(["T", "t", "U"]);
var SORT_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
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
var SORT_SAFE_VALUE_LONG = /* @__PURE__ */ new Set([
  "--key",
  "--field-separator",
  "--buffer-size",
  "--parallel"
]);
var SORT_SAFE_BOOL_SHORT = /* @__PURE__ */ new Set([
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
var SORT_SAFE_VALUE_SHORT = /* @__PURE__ */ new Set(["k", "t", "S"]);
var UNIQ_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
  "--count",
  "--repeated",
  "--all-repeated",
  "--ignore-case",
  "--unique",
  "--zero-terminated",
  "--help",
  "--version"
]);
var UNIQ_VALUE_FLAGS = /* @__PURE__ */ new Set(["-f", "-s", "-w", "--skip-fields", "--skip-chars", "--check-chars"]);
var XXD_VALUE_FLAGS = /* @__PURE__ */ new Set(["-c", "-cols", "-g", "-groupsize", "-l", "-len", "-o", "-s", "-seek", "-n", "-name", "-R"]);
var XXD_SINGLE_DASH_LONG = /* @__PURE__ */ new Set([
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
var FILE_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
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
var FILE_SAFE_BOOL_SHORT = /* @__PURE__ */ new Set(["b", "i", "L", "z", "k", "N", "h", "v"]);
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
var AWK_DANGEROUS_PROGRAM_RE = /[>|@]|::|inplace|\b(?:system|getline|ARGV|ARGC|ENVIRON|SYMTAB|FUNCTAB|PROCINFO|close|fflush|BEGIN|END|BEGINFILE|ENDFILE)\b/i;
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

// packages/core/lib/shell-targets.mjs
var COPY_MOVE_VERBS = /* @__PURE__ */ new Set(["cp", "mv", "install", "ln", "rsync"]);
var COPY_MOVE_SPECS = {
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
var CHMOD_CHOWN_SAFE_LONG = /* @__PURE__ */ new Set(["--silent", "--quiet", "--verbose", "--changes"]);
var CHMOD_CHOWN_SAFE_SHORT = "fvc";
var COPY_MOVE_MAX_DIR_LEN = 4096;
var COPY_MOVE_MAX_SYNTH_BYTES = 262144;
var IS_WIN32 = process.platform === "win32";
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
var FIND_MUTATING_FLAGS = /* @__PURE__ */ new Set([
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
var FIND_OPAQUE_FLAGS = /* @__PURE__ */ new Set([
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fls",
  "-fprint",
  "-fprint0",
  "-fprintf"
]);
var FIND_PATTERN_VALUE_FLAGS = /* @__PURE__ */ new Set([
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
var FIND_CWD_FLAGS = /* @__PURE__ */ new Set(["-execdir", "-okdir"]);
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
var SINGLE_LITERAL_INTERPRETER_WRITES = [
  /^[ \t]*node[ \t]+(?:-[ep]|--eval|--print)[ \t]+"require\('(?:node:)?fs'\)\.(?:writeFileSync|appendFileSync)\('([A-Za-z0-9_./-]+)',[ \t]*'[^'"\\$`\0\r\n]*'\);?"[ \t]*$/,
  /^[ \t]*node[ \t]+(?:-[ep]|--eval|--print)[ \t]+'require\("(?:node:)?fs"\)\.(?:writeFileSync|appendFileSync)\("([A-Za-z0-9_./-]+)",[ \t]*"[^'"\\$`\0\r\n]*"\);?'[ \t]*$/,
  /^[ \t]*python3?[ \t]+-c[ \t]+"open\('([A-Za-z0-9_./-]+)',[ \t]*'[wa]'\)\.write\('[^'"\\$`\0\r\n]*'\)"[ \t]*$/,
  /^[ \t]*python3?[ \t]+-c[ \t]+'open\("([A-Za-z0-9_./-]+)",[ \t]*"[wa]"\)\.write\("[^'"\\$`\0\r\n]*"\)'[ \t]*$/,
  /^[ \t]*ruby[ \t]+-e[ \t]+"File\.write\('([A-Za-z0-9_./-]+)',[ \t]*'[^'"\\$`\0\r\n]*'\)"[ \t]*$/,
  /^[ \t]*ruby[ \t]+-e[ \t]+'File\.write\("([A-Za-z0-9_./-]+)",[ \t]*"[^'"\\$`#\0\r\n]*"\)'[ \t]*$/
];
function singleLiteralInterpreterWriteTarget(text) {
  for (const re of SINGLE_LITERAL_INTERPRETER_WRITES) {
    const m = re.exec(text);
    if (m) return m[1];
  }
  return null;
}
var NPM_OPAQUE_SUBCOMMANDS = /* @__PURE__ */ new Set([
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
var NPM_PURE_REGISTRY_SPEC_RE = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*(?:@[A-Za-z0-9._^~>=<*-]+)?$/;
var NPM_TARBALL_EXT_RE = /\.(?:tgz|tar\.gz|tar)$/i;
var NPM_INSTALL_TARGET_PATHS = ["package.json", "package-lock.json", "npm-shrinkwrap.json", "node_modules"];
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

// packages/core/lib/shell-paths.mjs
function collectPatchPaths(text, out) {
  for (const line of String(text ?? "").split(/\r?\n/)) {
    for (const prefix of ["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "]) {
      if (line.startsWith(prefix)) {
        const path = line.slice(prefix.length).trim();
        if (path) out.add(path);
      }
    }
  }
}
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
var BARE_KV_KEYS = /* @__PURE__ */ new Set([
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

// packages/core/lib/shell.mjs
function shellTokens(text) {
  return tokenizeShellWords(scanShellStructure(text).stripped, { keepEmpty: false });
}
var MUTATING_VERBS = /* @__PURE__ */ new Set([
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
var GIT_MUTATING_SUBCOMMANDS = /* @__PURE__ */ new Set([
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
var SIMPLE_READ_ONLY_VERBS = /* @__PURE__ */ new Set(["pwd", "ls", "rg", "grep", "cat", "head", "tail", "wc", "nl"]);
var AWK_VERBS = /* @__PURE__ */ new Set(["awk", "gawk", "mawk", "nawk"]);
var KNOWN_TRANSPARENT_VERBS = /* @__PURE__ */ new Set([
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
var WRITE_OPTION_WORD_RE = /^--(?:output|output-file|test-reporter-destination|reporter-destination|out-file|save|write|in-place|pre|pre-glob|hostname-bin)(?:=(.+)|$)/;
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

// packages/core/lib/railpath.mjs
import { lstatSync as lstatSync11, readlinkSync, realpathSync } from "node:fs";
import { isAbsolute as isAbsolute4, join as join17, parse, relative as relative3, sep as sep2 } from "node:path";
var MAX_SYMLINK_HOPS = 40;
var IS_WIN322 = process.platform === "win32";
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
      if (isAbsolute4(target)) {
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
  const start = isAbsolute4(filePath) ? parse(filePath).root : realRoot;
  const walked = walk(start, nativeSegmentsOf(filePath));
  const final = walked?.path ?? (isAbsolute4(filePath) ? filePath : join17(realRoot, filePath));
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
  return rel === ".." || rel.startsWith("../") || isAbsolute4(rel);
}
var SLASH4 = "/".charCodeAt(0);
var PURE_STARS_RE = /^\*+$/;
function advanceGlobTokens(reach, pattern, path) {
  const tokens = pattern.split(/(\*\*\/|\*\*|\*)/).filter((part) => part !== "");
  const end = reach.length - 1;
  let cur = reach;
  for (const token of tokens) {
    const next = new Uint8Array(cur.length);
    if (token === "**") {
      let open = false;
      for (let i = 0; i <= end; i += 1) {
        if (cur[i]) open = true;
        if (open) next[i] = 1;
      }
    } else if (token === "**/") {
      let open = false;
      for (let i = 0; i <= end; i += 1) {
        if (cur[i]) {
          next[i] = 1;
          open = true;
        }
        if (open && i < end && path.charCodeAt(i) === SLASH4) next[i + 1] = 1;
      }
    } else if (token === "*") {
      let open = false;
      for (let i = 0; i <= end; i += 1) {
        if (cur[i]) open = true;
        if (open) next[i] = 1;
        if (i < end && path.charCodeAt(i) === SLASH4) open = false;
      }
    } else {
      for (let i = 0; i + token.length <= end; i += 1) {
        if (cur[i] && path.startsWith(token, i)) next[i + token.length] = 1;
      }
    }
    cur = next;
  }
  return cur;
}
function matchNamedLeadingGlobstarAncestor(normDir, railSegs) {
  let reach = new Uint8Array(normDir.length + 1);
  reach[0] = 1;
  const end = normDir.length;
  let seenNamed = false;
  for (let i = 0; i < railSegs.length - 1; i += 1) {
    const seg = railSegs[i];
    if (seg === "**") {
      if (seenNamed && reach.includes(1)) return true;
      reach = advanceGlobTokens(reach, "**/", normDir);
      continue;
    }
    if (!PURE_STARS_RE.test(seg)) seenNamed = true;
    reach = advanceGlobTokens(reach, seg, normDir);
    if (i > 0 && seenNamed && reach[end] === 1) {
      return true;
    }
    if (i + 1 < railSegs.length - 1) {
      reach = advanceGlobTokens(reach, "/", normDir);
    }
  }
  return false;
}
function matchAncestorDirNormalized(normDir, normRail) {
  if (!normRail) return false;
  if (normDir === "" || normDir === ".") return true;
  if (isOutsideRootPath(normDir)) return false;
  if (normRail === normDir || normRail.startsWith(`${normDir}/`)) return true;
  if (globMatch2(normRail, normDir)) return true;
  const railSegs = normRail.split("/");
  const dirSegs = normDir.split("/");
  if (railSegs[0] === "**") {
    return matchNamedLeadingGlobstarAncestor(normDir, railSegs);
  }
  if (dirSegs.length < railSegs.length) {
    const prefixSegs = railSegs.slice(0, dirSegs.length);
    const pureWildcardGlobstar = prefixSegs[prefixSegs.length - 1] === "**" && prefixSegs.every((s) => PURE_STARS_RE.test(s));
    if (!pureWildcardGlobstar && globMatch2(prefixSegs.join("/"), normDir)) return true;
  }
  const ddIdx = normRail.indexOf("**");
  if (ddIdx > 0 && !PURE_STARS_RE.test(railSegs[0]) && globMatch2(normRail.slice(0, ddIdx + 2), normDir)) {
    return true;
  }
  return false;
}
function isAncestorDirOfRail(targetPath, rail) {
  const rawTarget = String(targetPath ?? "");
  const rawRail = String(rail ?? "");
  if (matchAncestorDirNormalized(normalizeRailInput(rawTarget), normalizeRailInput(rawRail))) {
    return true;
  }
  if (!IS_WIN322 && (rawTarget.includes("\\") || rawRail.includes("\\"))) {
    return matchAncestorDirNormalized(
      normalizeRailInput(rawTarget, { convertBackslashes: true }),
      normalizeRailInput(rawRail, { convertBackslashes: true })
    );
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
import {
  closeSync as closeSync10,
  constants as fsConstants6,
  fstatSync as fstatSync4,
  openSync as openSync10,
  readFileSync as readFileSync14,
  readSync as readSync5
} from "node:fs";
var SECRET_REDACT_RULES = SECRET_PATTERNS.map(([pattern]) => [
  new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`),
  pattern === INLINE_ASSIGNMENT ? "$1[REDACTED]" : "[REDACTED]"
]);
var VALID_ATTESTATION_MODES = Object.freeze(["self-context", "headless-cli", "api"]);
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

// packages/core/lib/workspace-root.mjs
import { existsSync as existsSync13, readFileSync as readFileSync15, realpathSync as realpathSync3, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname as dirname12, isAbsolute as isAbsolute6, join as join18, relative as relative5, resolve as resolve8, sep as sep4 } from "node:path";

// packages/core/lib/workspace-path.mjs
import { lstatSync as lstatSync12, readdirSync as readdirSync6, readlinkSync as readlinkSync2, realpathSync as realpathSync2 } from "node:fs";
import { isAbsolute as isAbsolute5, parse as parse2, relative as relative4, resolve as resolve7, sep as sep3 } from "node:path";
var MAX_SYMLINK_HOPS2 = 40;
var DIR_CACHE_THRESHOLD = 8;
var SHORT_RUN_LIMIT = 8;
var EMPTY_SET = /* @__PURE__ */ new Set();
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
function lstatSafe(p) {
  try {
    return lstatSync12(p);
  } catch {
    return null;
  }
}
function readlinkSafe(p) {
  try {
    return readlinkSync2(p);
  } catch {
    return null;
  }
}
function realpathOrNull(p) {
  try {
    return realpathSync2(p);
  } catch {
    return null;
  }
}
function splitCleanSegments(rest) {
  const raw = IS_WIN323 ? rest.split(/[\\/]+/) : rest.split("/");
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] !== "" && raw[i] !== ".") out.push(raw[i]);
  }
  return out;
}
function joinWithRoot(rootPrefix, segs, end = segs.length) {
  if (end <= 0) return rootPrefix;
  const base = rootPrefix.endsWith(sep3) ? rootPrefix : `${rootPrefix}${sep3}`;
  return base + (end === segs.length ? segs.join(sep3) : segs.slice(0, end).join(sep3));
}
function joinTail(base, segs, start = 0) {
  if (start >= segs.length) return base;
  const prefix = base.endsWith(sep3) ? base : `${base}${sep3}`;
  return prefix + (start === 0 ? segs.join(sep3) : segs.slice(start).join(sep3));
}
function pushReversed(stack, segs) {
  for (let i = segs.length - 1; i >= 0; i -= 1) stack.push(segs[i]);
}
function binarySearchRun(basePath, baseStat, run, statFn = lstatSafe) {
  const prefix = basePath.endsWith(sep3) ? basePath : `${basePath}${sep3}`;
  const full = prefix + run.join(sep3);
  const fullStat = statFn(full);
  if (fullStat !== null) return { depth: run.length, path: full, stat: fullStat };
  const offsets = new Array(run.length);
  let pos = prefix.length;
  for (let i = 0; i < run.length; i += 1) {
    pos += run[i].length;
    offsets[i] = pos;
    pos += sep3.length;
  }
  let lo = 0, hi = run.length - 2, best = -1, bestStat = baseStat;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    const st = statFn(full.slice(0, offsets[mid]));
    if (st !== null) {
      best = mid;
      bestStat = st;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (best < 0) return { depth: 0, path: basePath, stat: bestStat };
  return { depth: best + 1, path: full.slice(0, offsets[best]), stat: bestStat };
}
function resolveKernelPath(targetPath) {
  const raw = String(targetPath ?? "");
  let curRoot;
  const rem = [];
  if (isAbsolute5(raw)) {
    curRoot = parse2(raw).root;
    pushReversed(rem, splitCleanSegments(raw.slice(curRoot.length)));
  } else {
    const cwd = process.cwd();
    curRoot = parse2(cwd).root;
    pushReversed(rem, splitCleanSegments(raw));
    pushReversed(rem, splitCleanSegments(cwd.slice(curRoot.length)));
  }
  const curParts = [];
  let missingDepth = 0, hops = 0, symlinkCrossed = false, looped = false;
  let lastStat = lstatSafe(curRoot);
  let statCache = null, dirMissCount = null, dirEntries = null, seenDangling = null;
  const statOf = (p) => {
    if (!statCache) statCache = /* @__PURE__ */ new Map();
    if (statCache.has(p)) return statCache.get(p);
    const st = lstatSafe(p);
    statCache.set(p, st);
    return st;
  };
  const cachedLstat = (dirPath, seg, fullPath, dirStat) => {
    if (dirStat && !dirStat.isDirectory() && !dirStat.isSymbolicLink()) return null;
    if (!statCache) statCache = /* @__PURE__ */ new Map();
    if (statCache.has(fullPath)) return statCache.get(fullPath);
    if (IS_LINUX) {
      if (!dirEntries) dirEntries = /* @__PURE__ */ new Map();
      let entries = dirEntries.get(dirPath);
      if (entries === void 0 && dirMissCount && (dirMissCount.get(dirPath) ?? 0) >= DIR_CACHE_THRESHOLD) {
        try {
          entries = new Set(readdirSync6(dirPath));
        } catch (err) {
          entries = err?.code === "ENOTDIR" || err?.code === "ENOENT" || err?.code === "ELOOP" ? EMPTY_SET : null;
        }
        dirEntries.set(dirPath, entries);
      }
      if (entries && !entries.has(seg)) return null;
    }
    const st = lstatSafe(fullPath);
    statCache.set(fullPath, st);
    if (st === null && IS_LINUX) {
      if (!dirMissCount) dirMissCount = /* @__PURE__ */ new Map();
      dirMissCount.set(dirPath, (dirMissCount.get(dirPath) ?? 0) + 1);
    }
    return st;
  };
  const expandSymlinkAtCur = (curPath, queueDotDotAfterDangling = false) => {
    if (++hops > MAX_SYMLINK_HOPS2) {
      looped = true;
      return "loop";
    }
    symlinkCrossed = true;
    const realTarget = realpathOrNull(curPath);
    if (realTarget !== null) {
      curRoot = parse2(realTarget).root;
      curParts.length = 0;
      for (const s of splitCleanSegments(realTarget.slice(curRoot.length))) curParts.push(s);
      lastStat = lstatSafe(realTarget);
      return "live";
    }
    if (!seenDangling) seenDangling = /* @__PURE__ */ new Map();
    if (seenDangling.has(curPath) && rem.length >= seenDangling.get(curPath)) {
      looped = true;
      return "loop";
    }
    seenDangling.set(curPath, rem.length);
    const linkTarget = readlinkSafe(curPath);
    if (linkTarget === null) {
      looped = true;
      return "loop";
    }
    if (queueDotDotAfterDangling) rem.push("..");
    const parentPath = joinWithRoot(curRoot, curParts, Math.max(0, curParts.length - 1));
    const realParent = realpathOrNull(parentPath) ?? parentPath;
    if (isAbsolute5(linkTarget)) {
      curRoot = parse2(linkTarget).root;
      curParts.length = 0;
      lastStat = lstatSafe(curRoot);
      pushReversed(rem, splitCleanSegments(linkTarget.slice(curRoot.length)));
    } else {
      curRoot = parse2(realParent).root;
      curParts.length = 0;
      for (const s of splitCleanSegments(realParent.slice(curRoot.length))) curParts.push(s);
      lastStat = lstatSafe(realParent);
      pushReversed(rem, splitCleanSegments(linkTarget));
    }
    return "dangling";
  };
  while (rem.length > 0) {
    const seg = rem.pop();
    if (seg === "..") {
      if (missingDepth > 0) {
        curParts.pop();
        missingDepth -= 1;
        continue;
      }
      if (curParts.length === 0) continue;
      const curPath = joinWithRoot(curRoot, curParts);
      const st = lastStat ?? statOf(curPath);
      if (st?.isSymbolicLink()) {
        const kind = expandSymlinkAtCur(curPath, true);
        if (kind === "loop") break;
        if (kind === "dangling") continue;
      }
      if (curParts.length > 0) curParts.pop();
      lastStat = null;
      continue;
    }
    if (missingDepth > 0) {
      curParts.push(seg);
      missingDepth += 1;
      continue;
    }
    const basePath = joinWithRoot(curRoot, curParts);
    const baseStat = lastStat ?? statOf(basePath);
    let runLen = 1;
    while (runLen <= rem.length && rem[rem.length - runLen] !== "..") runLen += 1;
    if (baseStat && !baseStat.isDirectory() && !baseStat.isSymbolicLink()) {
      curParts.push(seg);
      for (let i = 1; i < runLen; i += 1) curParts.push(rem.pop());
      lastStat = baseStat;
      missingDepth = runLen;
      continue;
    }
    if (runLen <= SHORT_RUN_LIMIT) {
      let curDir = basePath, curSt = baseStat, segCur = seg, consumed = 0;
      while (true) {
        const nextPath = curDir.endsWith(sep3) ? `${curDir}${segCur}` : `${curDir}${sep3}${segCur}`;
        const st = cachedLstat(curDir, segCur, nextPath, curSt);
        if (st === null) {
          curParts.push(segCur);
          for (let j = consumed + 1; j < runLen; j += 1) curParts.push(rem.pop());
          lastStat = curSt;
          missingDepth = runLen - consumed;
          break;
        }
        curParts.push(segCur);
        curDir = nextPath;
        curSt = st;
        lastStat = st;
        consumed += 1;
        if (st.isSymbolicLink() && realpathOrNull(nextPath) === null) {
          expandSymlinkAtCur(nextPath);
          break;
        }
        if (consumed === runLen) break;
        segCur = rem.pop();
      }
      if (looped) break;
      continue;
    }
    const run = new Array(runLen);
    run[0] = seg;
    for (let i = 1; i < runLen; i += 1) run[i] = rem.pop();
    const firstPath = basePath.endsWith(sep3) ? `${basePath}${seg}` : `${basePath}${sep3}${seg}`;
    const firstSt = cachedLstat(basePath, seg, firstPath, baseStat);
    if (firstSt === null) {
      for (let i = 0; i < runLen; i += 1) curParts.push(run[i]);
      lastStat = baseStat;
      missingDepth = runLen;
      continue;
    }
    const hit = binarySearchRun(basePath, baseStat, run, statOf);
    for (let i = 0; i < hit.depth; i += 1) curParts.push(run[i]);
    lastStat = hit.stat;
    if (hit.depth > 0 && hit.stat?.isSymbolicLink() && realpathOrNull(hit.path) === null) {
      for (let i = runLen - 1; i >= hit.depth; i -= 1) rem.push(run[i]);
      if (expandSymlinkAtCur(hit.path) === "loop") break;
      continue;
    }
    if (hit.depth < runLen) {
      for (let i = hit.depth; i < runLen; i += 1) curParts.push(run[i]);
      missingDepth = runLen - hit.depth;
    }
  }
  const existingLen = curParts.length - missingDepth;
  const deepestRaw = joinWithRoot(curRoot, curParts, existingLen);
  const deepestStat = missingDepth === 0 && lastStat ? lastStat : lstatSafe(deepestRaw);
  const deepestReal = !looped && deepestStat !== null ? realpathOrNull(deepestRaw) ?? deepestRaw : deepestRaw;
  const lexical = looped ? resolve7(raw) : joinWithRoot(curRoot, curParts);
  const canonical = looped ? resolve7(raw) : joinTail(deepestReal, curParts, existingLen);
  return { canonical, deepestRaw, deepestReal, deepestStat, lexical, missingDepth, symlinkCrossed, looped };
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
    const trimmed2 = val.trim();
    if (!trimmed2 || seenRaw.has(trimmed2)) return;
    seenRaw.add(trimmed2);
    out.push(trimmed2);
  };
  for (const key of SHELL_WORKDIR_KEYS) pushVal(record2[key]);
  for (const containerKey of WORKDIR_CONTAINERS) {
    const nested = record2[containerKey];
    if (!nested || typeof nested !== "object" || Array.isArray(nested)) continue;
    const nestedRecord = (
      /** @type {Record<string, unknown>} */
      nested
    );
    for (const key of SHELL_WORKDIR_KEYS) pushVal(nestedRecord[key]);
  }
  return out;
}
function extractToolWorkdir(args) {
  return extractAllToolWorkdirs(args)[0] ?? null;
}
function canonicalizePath(targetPath) {
  if (typeof targetPath !== "string") return resolve7(targetPath);
  return resolveKernelPath(targetPath).canonical;
}
function hasConflictingToolWorkdirs(args, baseDir = process.cwd()) {
  const candidates = extractAllToolWorkdirs(args);
  if (candidates.length <= 1) return false;
  const anchor = typeof baseDir === "string" && baseDir.trim() ? baseDir : process.cwd();
  const resolved = new Set(
    candidates.map((w) => canonicalizePath(
      isAbsolute5(w) ? w : anchor.endsWith(sep3) ? `${anchor}${w}` : `${anchor}${sep3}${w}`
    ))
  );
  return resolved.size > 1;
}
function isPathInside(childPath, parentPath) {
  if (typeof childPath !== "string" || !childPath.trim()) return false;
  if (typeof parentPath !== "string" || !parentPath.trim()) return false;
  const rel = relative4(canonicalizePath(parentPath), canonicalizePath(childPath));
  return rel === "" || !rel.startsWith("..") && !isAbsolute5(rel);
}

// packages/core/lib/workspace-root.mjs
var GITDIR_POINTER_MAX_BYTES = 4096;
function readSmallRegularFile(filePath) {
  const st = lstatSafe(filePath);
  if (!st || !st.isFile() || st.size > GITDIR_POINTER_MAX_BYTES) return null;
  try {
    return readFileSync15(filePath, "utf8");
  } catch {
    return null;
  }
}
function isCanonInside(childCanon, parentCanon) {
  const rel = relative5(parentCanon, childCanon);
  return rel === "" || !rel.startsWith("..") && !isAbsolute6(rel);
}
function inspectGitCheckout(dir) {
  if (typeof dir !== "string" || !dir.trim()) return null;
  const gitEntry = join18(dir, ".git");
  const stats = lstatSafe(gitEntry);
  if (!stats) return null;
  if (stats.isDirectory()) {
    if (!existsSync13(join18(gitEntry, "HEAD"))) return null;
    const realGitDir = canonicalizePath(gitEntry);
    return { kind: "repo", gitDir: realGitDir, commonGitDir: realGitDir };
  }
  if (!stats.isFile() || stats.size > GITDIR_POINTER_MAX_BYTES) return null;
  let content;
  try {
    content = readFileSync15(gitEntry, "utf8");
  } catch {
    return null;
  }
  const trimmed2 = content.trimStart();
  if (!trimmed2.startsWith("gitdir:")) return null;
  const firstLine = trimmed2.split(/\r?\n/, 1)[0];
  const rawPtr = firstLine.slice("gitdir:".length).trim();
  if (!rawPtr) return null;
  const resolvedGitDir = resolve8(dir, rawPtr);
  try {
    const realGitDir = realpathSync3(resolvedGitDir);
    const realDir = realpathSync3(dir);
    const backRaw = readSmallRegularFile(join18(realGitDir, "gitdir"));
    const commonRaw = readSmallRegularFile(join18(realGitDir, "commondir"));
    if (backRaw && commonRaw) {
      const backTrimmed = backRaw.trim();
      const commonTrimmed = commonRaw.trim();
      if (backTrimmed && commonTrimmed) {
        const realBackDir = realpathSync3(dirname12(resolve8(realGitDir, backTrimmed)));
        const realCommon = realpathSync3(resolve8(realGitDir, commonTrimmed));
        const realWorktrees = realpathSync3(join18(realCommon, "worktrees"));
        const relWt = relative5(realWorktrees, realGitDir);
        const underWorktrees = relWt !== "" && !relWt.startsWith("..") && !isAbsolute6(relWt);
        if (realBackDir === realDir && underWorktrees && !isCanonInside(realCommon, realDir) && existsSync13(join18(realCommon, "HEAD"))) {
          return { kind: "worktree", gitDir: realGitDir, commonGitDir: realCommon };
        }
      }
    }
    if (existsSync13(join18(realGitDir, "HEAD")) || existsSync13(join18(realGitDir, "commondir"))) {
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
    return existsSync13(join18(dir, storeOverride.trim()));
  }
  return existsSync13(join18(dir, ".adlc", "tickets", ".store.json")) || existsSync13(join18(dir, ".adlc", "tickets.json"));
}
function hasExternalAbsoluteStore(storeOverride) {
  return typeof storeOverride === "string" && storeOverride.trim().length > 0 && isAbsolute6(storeOverride.trim()) && existsSync13(storeOverride.trim());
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
  let res = resolveKernelPath(startPath);
  if (allowFileStart) {
    let isDir = false;
    if (res.missingDepth === 0 && !res.looped) {
      try {
        isDir = statSync(res.canonical).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) {
      if (res.missingDepth >= 2) {
        res = { ...res, lexical: dirname12(res.lexical), canonical: dirname12(res.canonical), missingDepth: res.missingDepth - 1 };
      } else if (res.looped && res.deepestRaw !== res.lexical) {
        res = { ...res, lexical: dirname12(res.lexical), canonical: dirname12(res.canonical) };
      } else {
        const useCanonParent = res.symlinkCrossed || res.missingDepth === 0 && Boolean(res.deepestStat?.isSymbolicLink());
        res = resolveKernelPath(dirname12(useCanonParent ? res.canonical : res.lexical));
      }
    }
  }
  const startLexical = res.lexical;
  const startCanonical = res.canonical;
  if (typeof pluginDir === "string" && pluginDir.trim() && isCanonInside(startCanonical, canonicalizePath(pluginDir))) {
    return null;
  }
  const realHome = typeof homeDir === "string" && homeDir.trim() ? canonicalizePath(homeDir) : null;
  const trimmedOverride = typeof storeOverride === "string" && storeOverride.trim() ? storeOverride.trim() : null;
  const isExternalOverride = trimmedOverride !== null && isAbsolute6(trimmedOverride);
  const perDirOverride = trimmedOverride !== null && !isExternalOverride ? trimmedOverride : null;
  const chain = [];
  let rawCur = res.deepestRaw;
  for (let depth = 0; depth < 256; depth += 1) {
    const curStat = depth === 0 ? res.deepestStat : lstatSafe(rawCur);
    const canonicalCur = depth === 0 ? res.deepestReal : canonicalizePath(rawCur);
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
    const nextBase = !preserveSpelling && (!res.looped || depth > 0) && curStat?.isSymbolicLink() && canonicalCur !== rawCur ? canonicalCur : rawCur;
    const parent = dirname12(nextBase);
    if (parent === nextBase || atHome && !rememberedRoots) break;
    rawCur = parent;
  }
  const outerCheckoutIdx = chain.findLastIndex((e) => !e.atHome && e.checkout);
  const outerCommon = outerCheckoutIdx > 0 ? chain[outerCheckoutIdx].info?.commonGitDir ?? null : null;
  const blockedByAbove = outerCheckoutIdx > 0 && chain.slice(outerCheckoutIdx + 1).some(
    (a) => !a.atHome && (a.remembered || a.store && !chain[outerCheckoutIdx].store)
  );
  let effectiveChain = chain;
  if (outerCommon !== null && !blockedByAbove) {
    const idx = chain.findIndex(
      (e, i) => i < outerCheckoutIdx && e.info?.kind === "worktree" && e.info.commonGitDir === outerCommon
    );
    if (idx >= 0) effectiveChain = chain.slice(0, idx + 1);
  }
  const externalStoreActive = hasExternalAbsoluteStore(storeOverride);
  const adlcRepoAbove = effectiveChain.map(() => false);
  for (let i = effectiveChain.length - 2; i >= 0; i -= 1) {
    const above = effectiveChain[i + 1];
    const aboveHasStore = above.store || above.remembered || externalStoreActive;
    adlcRepoAbove[i] = adlcRepoAbove[i + 1] || !above.atHome && above.checkout && (requireStore ? aboveHasStore : true);
  }
  let outermost = null;
  let outermostLink = null;
  let checkoutRoot = null;
  let checkoutRootLink = null;
  let insideCheckout = true;
  for (let i = 0; i < effectiveChain.length; i += 1) {
    const link = effectiveChain[i];
    const picked = preserveSpelling ? link.rawDir : link.dir;
    if (link.remembered || insideCheckout && link.store) {
      outermost = picked;
      outermostLink = link;
    }
    if (insideCheckout && link.checkout) {
      checkoutRoot = picked;
      checkoutRootLink = link;
      if (!adlcRepoAbove[i]) insideCheckout = false;
    }
  }
  const canonOwner = (dir) => findInnermostCheckoutRoot(dir, { ...options, allowFileStart: false, preserveSpelling: false });
  if (outermost !== null) {
    if (preserveSpelling) {
      if (outermostLink.rawDir !== outermostLink.dir) {
        const real = canonOwner(outermostLink.dir);
        if (real !== null && real !== outermostLink.dir) return real;
      }
      if (!res.looped && res.deepestRaw !== res.deepestReal) {
        const real = canonOwner(res.deepestReal);
        const realInfo = real !== null ? inspectGitCheckout(real) : null;
        const isNestedWorktreeOfOuter = outermostLink.checkout && !outermostLink.atHome && realInfo?.kind === "worktree" && realInfo.commonGitDir !== null && realInfo.commonGitDir === outermostLink.info?.commonGitDir && isCanonInside(real, outermostLink.dir);
        if (real !== null && real !== outermostLink.dir && realInfo !== null && !isNestedWorktreeOfOuter) return real;
      }
    }
    return outermost;
  }
  if (preserveSpelling) {
    if (checkoutRoot !== null && checkoutRootLink.rawDir !== checkoutRootLink.dir) {
      const real = canonOwner(checkoutRootLink.dir);
      if (real !== null && real !== checkoutRootLink.dir) return real;
    }
    if (!res.looped && res.deepestRaw !== res.deepestReal) {
      const real = canonOwner(res.deepestReal);
      if (real !== null && (!externalStoreActive || real !== res.deepestReal) && (checkoutRoot === null || real !== checkoutRootLink.dir)) {
        return real;
      }
    }
  }
  if (rememberedRoots && !res.looped && res.missingDepth > 0) {
    const tailOffset = res.deepestReal.endsWith(sep4) ? res.deepestReal.length : res.deepestReal.length + sep4.length;
    const tailSegs = startCanonical.slice(tailOffset).split(sep4).filter(Boolean);
    const limit = Math.min(tailSegs.length, 256);
    let candCanon = res.deepestReal;
    let candRaw = res.deepestRaw;
    for (let i = 0; i < limit; i += 1) {
      candCanon = candCanon.endsWith(sep4) ? `${candCanon}${tailSegs[i]}` : `${candCanon}${sep4}${tailSegs[i]}`;
      candRaw = candRaw.endsWith(sep4) ? `${candRaw}${tailSegs[i]}` : `${candRaw}${sep4}${tailSegs[i]}`;
      if (rememberedRoots.has(candCanon)) return preserveSpelling ? candRaw : candCanon;
    }
  }
  if (externalStoreActive) return checkoutRoot ?? (preserveSpelling ? startLexical : startCanonical);
  if (!requireStore) return checkoutRoot;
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
  const outerLex = resolve8(trimmedOuter);
  const outerCanon = canonicalizePath(trimmedOuter);
  const rawOuterInfo = inspectGitCheckout(outerCanon);
  const rawOuterStore = hasTicketStoreAt(outerCanon, typeof options.storeOverride === "string" ? options.storeOverride.trim() : null);
  let outerResolved = findInnermostCheckoutRoot(trimmedOuter, { ...options, allowFileStart: false, preserveSpelling: true });
  let outerResolvedCanon = outerResolved ? canonicalizePath(outerResolved) : null;
  if (outerCanon !== outerLex) {
    const canonResolved = findInnermostCheckoutRoot(outerCanon, { ...options, allowFileStart: false, preserveSpelling: false });
    if (canonResolved !== null && (outerResolvedCanon === null || outerResolvedCanon !== canonResolved)) {
      outerResolved = canonResolved;
      outerResolvedCanon = canonicalizePath(canonResolved);
    }
  }
  const outerResolvedInfo = outerResolvedCanon ? inspectGitCheckout(outerResolvedCanon) : null;
  const outerLexCanon = canonicalizePath(outerLex);
  const outerResolvedCheckout = outerResolvedInfo?.kind === "repo" || outerResolvedInfo?.kind === "worktree";
  const climbsOuter = outerResolved !== null && outerResolvedCanon !== outerCanon && isCanonInside(outerCanon, outerResolvedCanon) && (rawOuterInfo !== null || rawOuterStore && outerResolvedCheckout || relative5(resolve8(outerResolved), outerLex) !== relative5(outerResolvedCanon, outerCanon));
  const effectiveOuter = climbsOuter ? outerResolved : outerLexCanon !== outerCanon ? outerCanon : trimmedOuter;
  const effectiveOuterCanon = climbsOuter ? outerResolvedCanon : outerCanon;
  const outerInfo = climbsOuter ? outerResolvedInfo : rawOuterInfo;
  const rawHome = options.homeDir === void 0 ? homedir() : options.homeDir;
  const realHome = typeof rawHome === "string" && rawHome.trim() ? canonicalizePath(rawHome) : null;
  const outerRealCheckout = effectiveOuterCanon !== realHome && (outerInfo?.kind === "repo" || outerInfo?.kind === "worktree");
  for (const cand of dynamicCandidates) {
    if (typeof cand !== "string" || !cand.trim()) continue;
    if (!isPathInside(cand, effectiveOuter)) continue;
    const inner = findInnermostCheckoutRoot(cand, options);
    if (!inner) continue;
    if (!isPathInside(inner, effectiveOuter)) continue;
    if (canonicalizePath(inner) === effectiveOuterCanon) continue;
    const innerInfo = inspectGitCheckout(inner);
    const innerRealCheckout = innerInfo?.kind === "repo" || innerInfo?.kind === "worktree";
    if (innerRealCheckout && (!outerRealCheckout || innerInfo.kind === "worktree" && innerInfo.commonGitDir !== null && outerInfo.commonGitDir === innerInfo.commonGitDir)) {
      return inner;
    }
  }
  return options.preserveSpelling ? effectiveOuter : effectiveOuterCanon;
}

// packages/hook-engine/lib/entry.mjs
function isDirectEntry(importMetaUrl, argv1, { realpath = realpathSync4 } = {}) {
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
    return realpath(selfPath) === realpath(resolve9(effectiveArgv1));
  } catch {
    try {
      const resolvedHref = pathToFileURL(resolve9(effectiveArgv1)).href;
      return importMetaUrl === resolvedHref || importMetaUrl === pathToFileURL(effectiveArgv1).href;
    } catch {
      return false;
    }
  }
}

// packages/hook-engine/lib/gemini-guard.mjs
import { fileURLToPath as fileURLToPath4 } from "node:url";
import { existsSync as existsSync20, realpathSync as realpathSync8, lstatSync as lstatSync20 } from "node:fs";
import { dirname as dirname19, isAbsolute as isAbsolute14, join as join26, parse as parse4, relative as relative9, resolve as resolve13 } from "node:path";
import { homedir as homedir5 } from "node:os";

// packages/hook-engine/lib/pretool.mjs
import { isAbsolute as isAbsolute9 } from "node:path";
import { fileURLToPath as fileURLToPath3 } from "node:url";

// packages/hook-engine/lib/rail-policy.mjs
import { existsSync as existsSync14, lstatSync as lstatSync14, readdirSync as readdirSync7, readFileSync as readFileSync16 } from "node:fs";
import { dirname as dirname14, isAbsolute as isAbsolute8, join as join19, parse as parse3, resolve as resolve10 } from "node:path";
var MAX_GITDIR_BYTES = 4096;
var CANONICAL_IN_SESSION_TRUST_ROOT_RAILS = Object.freeze([
  .../* @__PURE__ */ new Set([
    ...TRUST_ROOTS.inSessionTrustRoots.filter((r) => r !== ".adlc" && r !== ".adlc/**"),
    ...TICKET_TRUST_ROOT_RAILS,
    ...MANIFEST_TRUST_ROOT_RAILS,
    ".adlc/active-ticket"
  ])
]);
function mergeTrustRootRails(rails = [], extra = []) {
  return [.../* @__PURE__ */ new Set([...Array.isArray(rails) ? rails : [], ...CANONICAL_IN_SESSION_TRUST_ROOT_RAILS, ...Array.isArray(extra) ? extra : []])];
}
function matchRailPath(rail, relPath, { checkAncestorDir = false } = {}) {
  return isRailMatch(rail, relPath, { checkAncestorDir });
}
function readSmallRegularFile2(filePath, maxBytes = MAX_GITDIR_BYTES) {
  try {
    const st = lstatSync14(filePath);
    if (!st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > maxBytes) return null;
    return readFileSync16(filePath, "utf8");
  } catch {
    return null;
  }
}
function scanDotWorktreesDir(baseDir, addCandidate, maxEntries) {
  const wtBase = join19(baseDir, ".worktrees");
  try {
    const st = lstatSync14(wtBase);
    if (!st.isDirectory() || st.isSymbolicLink()) return;
  } catch {
    return;
  }
  let entries;
  try {
    entries = readdirSync7(wtBase, { withFileTypes: true });
  } catch {
    return;
  }
  let seen = 0;
  for (const ent of entries) {
    if (seen >= maxEntries) break;
    seen += 1;
    if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
    const candidate = join19(wtBase, ent.name);
    if (existsSync14(join19(candidate, ".git")) || hasTicketStoreAt(candidate)) {
      addCandidate(candidate);
    }
  }
}
function discoverLinkedWorktrees(root, { maxEntries = 256 } = {}) {
  if (!root || typeof root !== "string") return [];
  let selfCanon;
  try {
    selfCanon = canonicalizePath(resolve10(root));
  } catch {
    return [];
  }
  const found = /* @__PURE__ */ new Set();
  const addCandidate = (dir) => {
    if (!dir || typeof dir !== "string") return;
    try {
      if (!existsSync14(dir)) return;
      const c = canonicalizePath(resolve10(dir));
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
    const mainRoot = dirname14(info.commonGitDir);
    addCandidate(mainRoot);
    const worktreesMetaDir = join19(info.commonGitDir, "worktrees");
    try {
      const wtSt = lstatSync14(worktreesMetaDir);
      if (wtSt.isDirectory() && !wtSt.isSymbolicLink()) {
        const entries = readdirSync7(worktreesMetaDir, { withFileTypes: true });
        let seen = 0;
        for (const ent of entries) {
          if (seen >= maxEntries) break;
          seen += 1;
          if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
          const entryDir = join19(worktreesMetaDir, ent.name);
          const rawGitdir = readSmallRegularFile2(join19(entryDir, "gitdir"));
          if (!rawGitdir) continue;
          const trimmed2 = rawGitdir.trim();
          if (!trimmed2) continue;
          const resolvedGitdir = isAbsolute8(trimmed2) ? trimmed2 : resolve10(entryDir, trimmed2);
          const wtRoot = dirname14(resolvedGitdir);
          try {
            if (existsSync14(wtRoot) && inspectGitCheckout(wtRoot)) {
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
function envForLinkedWorktree(env = process.env) {
  const next = { ...env ?? {} };
  delete next.ADLC_TICKET;
  delete next.ADLC_TICKET_STORE;
  delete next.ADLC_TICKETS;
  return next;
}
function findCrossWorktreeActiveRoots(root, { env = process.env, maxEntries = 256 } = {}) {
  const linked = discoverLinkedWorktrees(root, { maxEntries });
  if (linked.length === 0) return [];
  const wtEnv = envForLinkedWorktree(env);
  const active = [];
  for (const wtRoot of linked) {
    if (!hasTicketStoreAt(wtRoot)) continue;
    const loaded = readActiveRailIndex(wtRoot, { env: wtEnv, storeOverride: null, writeCache: false });
    if (!loaded.ok || loaded.boundTicket || Array.isArray(loaded.rails) && loaded.rails.length > 0) {
      active.push({ root: wtRoot, loaded });
    }
  }
  return active;
}
function kernelResolveSingle(p, base) {
  const origin = isAbsolute8(p) ? parse3(p).root : base;
  const rel = resolveRailPath(p, origin);
  return isAbsolute8(rel) ? rel : resolve10(origin, rel);
}
function resolveKernelDir(dir, fallbackBase = process.cwd()) {
  const raw = typeof dir === "string" ? dir.trim() : "";
  if (!raw) return fallbackBase;
  const fb = typeof fallbackBase === "string" && fallbackBase.trim() ? fallbackBase.trim() : process.cwd();
  try {
    const origin = isAbsolute8(raw) ? parse3(raw).root : kernelResolveSingle(fb, canonicalizePath(process.cwd()));
    return kernelResolveSingle(raw, origin);
  } catch {
    return canonicalizePath(isAbsolute8(raw) ? resolve10(raw) : resolve10(fb, raw));
  }
}
function resolveTargetPathCandidates(rawPath, baseDir = process.cwd()) {
  const raw = String(rawPath ?? "").trim();
  if (!raw) return { abs: "", canon: "", kernelAbs: "", candidates: [] };
  const anchor = typeof baseDir === "string" && baseDir.trim() ? baseDir : process.cwd();
  const abs = isAbsolute8(raw) ? resolve10(raw) : resolve10(anchor, raw);
  const canon = canonicalizePath(abs);
  let kernelAbs = canon;
  try {
    const realBase = resolveKernelDir(anchor, process.cwd());
    const kernelRel = resolveRailPath(raw, realBase);
    kernelAbs = isAbsolute8(kernelRel) ? kernelRel : resolve10(realBase, kernelRel);
  } catch {
    kernelAbs = canon;
  }
  const candidates = [...new Set([abs, canon, kernelAbs].filter(Boolean))];
  return { abs, canon, kernelAbs, candidates };
}
function checkLinkedWorktreeTarget(rawPath, {
  baseDir = process.cwd(),
  currentRoot = null,
  checkAncestorDir = false,
  linkedActiveRoots = [],
  railHitFn = null
} = {}) {
  const raw = String(rawPath ?? "");
  const noHit = {
    hit: false,
    rail: null,
    resolvedPath: raw,
    ancestorDir: false,
    worktreeAncestor: false,
    linkedWorktree: null,
    ticketId: null,
    error: null
  };
  if (!Array.isArray(linkedActiveRoots) || linkedActiveRoots.length === 0) return noHit;
  const { candidates } = resolveTargetPathCandidates(raw, baseDir);
  if (candidates.length === 0) return noHit;
  const selfRoot = currentRoot ? canonicalizePath(resolve10(currentRoot)) : null;
  for (const wt of linkedActiveRoots) {
    if (!wt?.root) continue;
    const wtRoot = canonicalizePath(resolve10(wt.root));
    const wtError = wt.error ?? (wt.loaded && !wt.loaded.ok ? wt.loaded.error ?? "unreadable" : null);
    const wtTicketId = wt.ticketId ?? wt.loaded?.activeTicket?.id ?? null;
    if (checkAncestorDir && candidates.some((c) => isPathInside(wtRoot, c))) {
      return {
        hit: true,
        rail: wtRoot,
        resolvedPath: raw,
        ancestorDir: true,
        worktreeAncestor: true,
        linkedWorktree: wtRoot,
        ticketId: wtTicketId,
        error: wtError ? `linked worktree "${wtRoot}" trust-state error (failing closed): ${wtError}` : null
      };
    }
    const nestedInsideWt = selfRoot !== null && selfRoot !== wtRoot && isPathInside(selfRoot, wtRoot);
    const insideCandidates = candidates.filter((c) => {
      if (!isPathInside(c, wtRoot)) return false;
      if (nestedInsideWt && isPathInside(c, selfRoot)) return false;
      return true;
    });
    if (insideCandidates.length === 0) continue;
    if (wtError) {
      return {
        hit: true,
        rail: null,
        resolvedPath: raw,
        ancestorDir: false,
        worktreeAncestor: false,
        linkedWorktree: wtRoot,
        ticketId: wtTicketId,
        error: `linked worktree "${wtRoot}" trust-state error (failing closed): ${wtError}`
      };
    }
    const wtRails = Array.isArray(wt.rails) ? wt.rails : mergeTrustRootRails(wt.loaded?.rails ?? []);
    for (const cand of insideCandidates) {
      if (typeof railHitFn === "function") {
        const res = railHitFn(cand, wtRoot, wtRails, { checkAncestorDir, baseDir: wtRoot });
        if (res?.hit) {
          return {
            hit: true,
            rail: res.rail,
            resolvedPath: res.resolvedPath ?? cand,
            ancestorDir: Boolean(res.ancestorDir),
            worktreeAncestor: false,
            linkedWorktree: wtRoot,
            ticketId: wtTicketId,
            error: null
          };
        }
        continue;
      }
      const rel = resolveRailPath(cand, wtRoot);
      if (rel === ".." || rel.startsWith("../") || isAbsolute8(rel)) continue;
      for (const rail of wtRails) {
        if (typeof rail !== "string" || !rail.trim()) continue;
        if (matchRailPath(rail, rel, { checkAncestorDir: false })) {
          return {
            hit: true,
            rail,
            resolvedPath: rel,
            ancestorDir: false,
            worktreeAncestor: false,
            linkedWorktree: wtRoot,
            ticketId: wtTicketId,
            error: null
          };
        }
        if (checkAncestorDir && isAncestorDirOfRail(rel, rail)) {
          return {
            hit: true,
            rail,
            resolvedPath: rel,
            ancestorDir: true,
            worktreeAncestor: false,
            linkedWorktree: wtRoot,
            ticketId: wtTicketId,
            error: null
          };
        }
      }
    }
  }
  return noHit;
}

// packages/hook-engine/lib/shell-policy.mjs
var DIR_DELETE_CMD_RE = /(?:^|[\s;&|()])(?:(?<![A-Za-z0-9_./-])[A-Za-z0-9_./-]+\/)?(?:(?:rm|rmdir|mv|unlink)\b|git\s+(?:rm|clean)\b)|\s-delete\b(?<=(?:^|[\s;&|()])(?:(?<![A-Za-z0-9_./-])[A-Za-z0-9_./-]+\/)?find\b(?:(?!\s-delete\b)[^\n;|&])*\s-delete)/;
function isDirectoryDeletionCommand(command) {
  return DIR_DELETE_CMD_RE.test(String(command ?? ""));
}
function isUnsafeShellClassification(cls) {
  return Boolean(cls && (cls.opaque || cls.expands || cls.changesCwd || cls.writeOption || cls.unterminated));
}
function describeUnsafeShellClassification(cls) {
  if (!cls) return "shell command is unreadable \u2014 failing closed";
  if (cls.opaque || cls.unterminated) {
    return "shell command uses an opaque or unterminated form that cannot be verified against frozen rails";
  }
  if (cls.changesCwd) {
    return "shell command changes cwd and cannot be verified against frozen rails";
  }
  if (cls.expands) {
    return "shell command uses shell expansion that cannot be verified against frozen rails";
  }
  if (cls.writeOption) {
    return "shell command uses a file-writing output option while frozen rails are active";
  }
  return "shell command cannot be verified against frozen rails";
}
function evaluateShellCommandSafety(commandText, { isDirDelete = isDirectoryDeletionCommand } = {}) {
  if (typeof commandText !== "string" || !commandText.trim()) {
    return {
      verdict: "deny-empty",
      reason: "shell command is empty or unreadable \u2014 failing closed",
      paths: [],
      checkAncestorDir: false,
      cls: null
    };
  }
  const cls = classifyShellCommand(commandText);
  if (isUnsafeShellClassification(cls)) {
    return {
      verdict: "deny-unsafe",
      reason: describeUnsafeShellClassification(cls),
      paths: Array.isArray(cls.paths) ? cls.paths : [],
      checkAncestorDir: isDirDelete(commandText),
      cls
    };
  }
  if (cls.readOnly && !cls.mutating) {
    return {
      verdict: "allow-readonly",
      reason: null,
      paths: [],
      checkAncestorDir: false,
      cls
    };
  }
  if (!cls.mutating) {
    return {
      verdict: "deny-unclassified",
      reason: "shell command is neither positively read-only nor a transparent file mutation while frozen rails are active",
      paths: [],
      checkAncestorDir: false,
      cls
    };
  }
  if (!Array.isArray(cls.paths) || cls.paths.length === 0) {
    return {
      verdict: "deny-targetless",
      reason: "shell mutation carries no verifiable target paths while frozen rails are active",
      paths: [],
      checkAncestorDir: false,
      cls
    };
  }
  return {
    verdict: "check-paths",
    reason: null,
    paths: cls.paths,
    checkAncestorDir: isDirDelete(commandText),
    cls
  };
}
function evaluateShellCommandPolicy(command, {
  checkRoot,
  rails = [],
  baseDir = checkRoot,
  linkedActiveRoots = [],
  isDirDelete = isDirectoryDeletionCommand,
  railHitFn
} = {}) {
  const safety = evaluateShellCommandSafety(command, { isDirDelete });
  if (safety.verdict === "allow-readonly") {
    return { decision: "allow", reason: null, matchedRail: null, resolvedPath: null, cls: safety.cls };
  }
  if (safety.verdict !== "check-paths") {
    return { decision: "deny", reason: safety.reason, matchedRail: null, resolvedPath: null, cls: safety.cls };
  }
  for (const p of safety.paths) {
    const wtHit = checkLinkedWorktreeTarget(p, {
      baseDir,
      currentRoot: checkRoot,
      checkAncestorDir: safety.checkAncestorDir,
      linkedActiveRoots,
      railHitFn
    });
    if (wtHit.hit) {
      if (wtHit.error) {
        return { decision: "deny", reason: wtHit.error, matchedRail: null, resolvedPath: p, cls: safety.cls };
      }
      const kind = wtHit.worktreeAncestor ? "ancestor directory of linked worktree with active frozen rails" : wtHit.ancestorDir ? "ancestor directory of frozen rail" : "frozen rail";
      return {
        decision: "deny",
        reason: `shell command targets ${kind} "${wtHit.rail}" in linked worktree via "${wtHit.resolvedPath}"`,
        matchedRail: wtHit.rail,
        resolvedPath: wtHit.resolvedPath,
        cls: safety.cls
      };
    }
    if (rails.length > 0 && checkRoot) {
      const hit = railHitFn(p, checkRoot, rails, { checkAncestorDir: safety.checkAncestorDir, baseDir });
      if (hit.hit) {
        const kind = hit.ancestorDir ? "ancestor directory of frozen rail" : "frozen rail";
        return {
          decision: "deny",
          reason: `shell command targets ${kind} "${hit.rail}" via "${hit.resolvedPath}"`,
          matchedRail: hit.rail,
          resolvedPath: hit.resolvedPath,
          cls: safety.cls
        };
      }
    }
  }
  return { decision: "allow", reason: null, matchedRail: null, resolvedPath: null, cls: safety.cls };
}

// packages/hook-engine/lib/pretool.mjs
var READ_ONLY_TOOL_NAMES = /* @__PURE__ */ new Set([
  "read",
  "read_file",
  "view_file",
  "view_file_outline",
  "view_code_item",
  "glob",
  "grep",
  "grep_search",
  "find_by_name",
  "list_dir",
  "ls",
  "search_web",
  "read_url_content",
  "web_search",
  "web_fetch",
  "todo_read",
  "ask_question",
  "list_resources",
  "read_resource"
]);
var NON_FS_UI_TOOL_NAMES = /* @__PURE__ */ new Set([
  "update_steps",
  "todo_write",
  "task_boundary",
  "enter_plan_mode",
  "exit_plan_mode"
]);
var SHELL_TOOL_NAMES = /* @__PURE__ */ new Set([
  "bash",
  "shell",
  "run_command",
  "execute_command",
  "terminal",
  "powershell",
  "exec",
  "command"
]);
var PATCH_TOOL_NAMES = /* @__PURE__ */ new Set(["apply_patch", "patch"]);
var FILE_MUTATION_TOOL_NAMES = /* @__PURE__ */ new Set([
  "write",
  "edit",
  "multiedit",
  "notebookedit",
  "write_file",
  "edit_file",
  "modify_file",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "create_file",
  "delete_file",
  "remove_file",
  "rename_file",
  "move_file",
  "unlink"
]);
var DELETE_OR_MOVE_TOOL_NAMES = /* @__PURE__ */ new Set([
  "delete_file",
  "remove_file",
  "rename_file",
  "move_file",
  "unlink"
]);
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
function isOutsideRoot(rel) {
  return rel === ".." || rel.startsWith("../") || isAbsolute9(rel);
}
function allowVerdict(root) {
  return { decision: "allow", reason: null, matchedRail: null, resolvedPath: null, root };
}
function denyVerdict(reason, root, matchedRail = null, resolvedPath = null) {
  return { decision: "deny", reason, matchedRail, resolvedPath, root };
}
function decodeFileUriOrPath(raw) {
  const trimmed2 = String(raw ?? "").trim();
  if (!/^file:\/\//i.test(trimmed2)) return trimmed2;
  const normalized = `file://${trimmed2.slice(7)}`;
  try {
    return fileURLToPath3(normalized);
  } catch {
    const stripped = normalized.replace(/^file:\/\/(?:localhost)?/i, "");
    try {
      return decodeURIComponent(stripped);
    } catch {
      return stripped;
    }
  }
}
function enclosingAdlcRoot(startPath, opts = {}) {
  const {
    outerRoot = null,
    storeOverride = null,
    pluginDir = null,
    requireStore = true
  } = opts;
  const searchOpts = { storeOverride, pluginDir, requireStore };
  if (outerRoot) {
    return preferInnermostCheckout(outerRoot, [startPath], searchOpts);
  }
  return findInnermostCheckoutRoot(startPath, searchOpts);
}
function railHit(filePath, root, rails = [], opts = {}) {
  const { checkAncestorDir = false, baseDir = root } = opts;
  const raw = String(filePath ?? "").trim();
  if (!raw || !root || !Array.isArray(rails) || rails.length === 0) {
    return { hit: false, rail: null, resolvedPath: raw, ancestorDir: false };
  }
  const decoded = decodeFileUriOrPath(raw);
  const { candidates } = resolveTargetPathCandidates(decoded, baseDir);
  let lastRel = decoded;
  for (const cand of candidates) {
    const rel = resolveRailPath(cand, root);
    lastRel = rel;
    if (isOutsideRoot(rel)) {
      if (checkAncestorDir && isPathInside(root, cand)) {
        const firstRail = rails.find((r) => typeof r === "string" && r.trim());
        if (firstRail) return { hit: true, rail: firstRail, resolvedPath: rel, ancestorDir: true };
      }
      continue;
    }
    for (const rail of rails) {
      if (typeof rail !== "string" || !rail.trim()) continue;
      if (matchRailPath(rail, rel, { checkAncestorDir: false })) {
        return { hit: true, rail, resolvedPath: rel, ancestorDir: false };
      }
      if (checkAncestorDir && isAncestorDirOfRail(rel, rail)) {
        return { hit: true, rail, resolvedPath: rel, ancestorDir: true };
      }
    }
  }
  return { hit: false, rail: null, resolvedPath: lastRel, ancestorDir: false };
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
function readActiveTicketRails(root, { storeOverride = null, env = process.env } = {}) {
  const cleanEnv = env.ADLC_TICKET ? { ...env } : env;
  const { ok: ok2, tickets, activeTicket, rails, boundTicket, error } = readActiveRailIndex(root, {
    storeOverride,
    env: cleanEnv,
    writeCache: false
  });
  return { ok: ok2, tickets, activeTicket, rails, boundTicket, error };
}
var EXTENDED_FILE_PATH_KEY_SET = new Set(EXTENDED_FILE_PATH_KEYS.map((k) => k.toLowerCase()));
var FILE_LIST_KEY_SET = /* @__PURE__ */ new Set(["files", "paths", "file_paths", "filepaths"]);
var URI_KEY_RE = /^(?:uri|file_?uri)$/i;
var UI_DISQUALIFYING_KEY_RE = /^(?:command|commandline|command_line|cmd|exec|shell|terminal|script|code|eval|program|patch|diff|edits|changes|operations|cwd|dir_?path|working_?dir(?:ectory)?|work_?dir|root|directory)$/i;
var isFilePathUri = (raw) => {
  const t = raw.trim();
  return t.length > 0 && (/^file:\/\//i.test(t) || !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(t));
};
function extractFilePathsFromInput(toolInput, { maxDepth = 5 } = {}) {
  if (!toolInput || typeof toolInput !== "object") return [];
  const out = /* @__PURE__ */ new Set();
  const seen = /* @__PURE__ */ new Set();
  const addStr = (s, uri = false) => {
    if (typeof s === "string" && (uri ? isFilePathUri(s) : s.trim().length > 0)) {
      out.add(decodeFileUriOrPath(s.trim()));
    }
  };
  const walk2 = (node, depth) => {
    if (!node || typeof node !== "object" || depth > maxDepth || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const el of node) walk2(el, depth + 1);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      const kl = k.toLowerCase();
      const isPath = EXTENDED_FILE_PATH_KEY_SET.has(kl);
      const isUri = !isPath && URI_KEY_RE.test(k);
      if (isPath || isUri) {
        if (typeof v === "string") addStr(v, isUri);
        else if (Array.isArray(v)) {
          for (const el of v) {
            if (typeof el === "string") addStr(el, isUri);
            else walk2(el, depth + 1);
          }
        } else walk2(v, depth + 1);
      } else if (FILE_LIST_KEY_SET.has(kl) && Array.isArray(v)) {
        for (const el of v) {
          if (typeof el === "string") addStr(el);
          else walk2(el, depth + 1);
        }
      } else if (typeof v === "string" && v.includes("*** ")) {
        const patched = /* @__PURE__ */ new Set();
        collectPatchPaths(v, patched);
        for (const p of patched) out.add(decodeFileUriOrPath(p));
      } else if (v && typeof v === "object") walk2(v, depth + 1);
    }
  };
  walk2(toolInput, 0);
  return [...out];
}
function hasDisqualifyingUiField(obj, depth = 0, active = /* @__PURE__ */ new Set()) {
  if (!obj || typeof obj !== "object") return false;
  if (depth > 5 || active.has(obj)) return true;
  active.add(obj);
  try {
    if (Array.isArray(obj)) return obj.some((el) => hasDisqualifyingUiField(el, depth + 1, active));
    for (const [k, v] of Object.entries(obj)) {
      const nonEmpty = typeof v === "string" && v.trim().length > 0 || Array.isArray(v) && v.length > 0 || v && typeof v === "object" && Object.keys(v).length > 0;
      if (nonEmpty && UI_DISQUALIFYING_KEY_RE.test(k)) return true;
      if (v && typeof v === "object" && hasDisqualifyingUiField(v, depth + 1, active)) return true;
    }
    return false;
  } finally {
    active.delete(obj);
  }
}
function checkTargetPathAcrossWorktrees(p, { checkRoot, effectiveRails, linkedActiveRoots, checkAncestorDir, baseDir }) {
  const decoded = decodeFileUriOrPath(p);
  const wtHit = checkLinkedWorktreeTarget(decoded, {
    baseDir,
    currentRoot: checkRoot,
    checkAncestorDir,
    linkedActiveRoots,
    railHitFn: railHit
  });
  if (wtHit.hit) {
    return { ...wtHit, linkedWorktree: true };
  }
  if (effectiveRails.length > 0 && checkRoot) {
    return railHit(decoded, checkRoot, effectiveRails, { checkAncestorDir, baseDir });
  }
  return { hit: false, rail: null, resolvedPath: decoded, ancestorDir: false };
}
function evaluatePreTool({
  toolName = "",
  toolInput = {},
  cwd = process.cwd(),
  outerRoot = null,
  rails = null,
  boundTicket = void 0,
  storeOverride = null,
  env = process.env
} = {}) {
  const effectiveBase = typeof cwd === "string" && cwd.trim() ? resolveKernelDir(cwd) : process.cwd();
  const root = enclosingAdlcRoot(effectiveBase, { outerRoot, storeOverride });
  const normalizedTool = String(toolName ?? "").trim().toLowerCase();
  const allWorkdirs = extractAllToolWorkdirs(toolInput);
  if (hasConflictingToolWorkdirs(toolInput, effectiveBase) || new Set(allWorkdirs.map((w) => resolveKernelDir(w, effectiveBase))).size > 1) {
    return denyVerdict("conflicting working directory arguments in tool input", root);
  }
  const linkedActiveRoots = Array.isArray(rails) ? [] : findCrossWorktreeActiveRoots(root ?? effectiveBase, { env, storeOverride });
  let effectiveRails;
  let isBoundTicket;
  if (Array.isArray(rails)) {
    effectiveRails = rails.length > 0 ? mergeTrustRootRails(rails) : [];
    isBoundTicket = boundTicket ?? true;
  } else if (root) {
    const loaded = readActiveTicketRails(root, { storeOverride, env });
    if (!loaded.ok) {
      if (READ_ONLY_TOOL_NAMES.has(normalizedTool)) return allowVerdict(root);
      return denyVerdict(`ADLC trust-state error (failing closed): ${loaded.error}`, root);
    }
    effectiveRails = loaded.rails.length > 0 || loaded.boundTicket ? mergeTrustRootRails(loaded.rails) : [];
    isBoundTicket = boundTicket !== void 0 ? boundTicket : loaded.boundTicket;
  } else {
    effectiveRails = [];
    isBoundTicket = boundTicket ?? false;
  }
  if (effectiveRails.length === 0 && linkedActiveRoots.length === 0 || READ_ONLY_TOOL_NAMES.has(normalizedTool)) {
    return allowVerdict(root);
  }
  if (NON_FS_UI_TOOL_NAMES.has(normalizedTool) && isBoundTicket === false && extractFilePathsFromInput(toolInput).length === 0 && !extractToolWorkdir(toolInput) && !hasDisqualifyingUiField(toolInput)) {
    return allowVerdict(root);
  }
  if (toolInput?.__unparseable === true) {
    return denyVerdict("unparseable tool payload while frozen rails are active \u2014 failing closed", root);
  }
  const checkRoot = root ?? effectiveBase;
  const toolWorkdir = extractToolWorkdir(toolInput);
  const pathBase = toolWorkdir ? resolveKernelDir(toolWorkdir, effectiveBase) : effectiveBase;
  if (SHELL_TOOL_NAMES.has(normalizedTool)) {
    const cmd = String(toolInput?.command ?? toolInput?.CommandLine ?? toolInput?.cmd ?? "");
    const res = evaluateShellCommandPolicy(cmd, {
      checkRoot,
      rails: effectiveRails,
      baseDir: pathBase,
      linkedActiveRoots,
      railHitFn: railHit
    });
    if (res.decision === "deny") {
      return denyVerdict(res.reason, root, res.matchedRail, res.resolvedPath);
    }
    return allowVerdict(root);
  }
  if (PATCH_TOOL_NAMES.has(normalizedTool)) {
    const patchText = String(toolInput?.patch ?? toolInput?.input ?? toolInput?.diff ?? "");
    const patchPaths = /* @__PURE__ */ new Set();
    collectPatchPaths(patchText, patchPaths);
    if (patchPaths.size === 0) {
      return denyVerdict("patch payload exposes no verifiable target paths while frozen rails are active", root);
    }
    for (const p of patchPaths) {
      const hit = checkTargetPathAcrossWorktrees(p, {
        checkRoot,
        effectiveRails,
        linkedActiveRoots,
        checkAncestorDir: false,
        baseDir: pathBase
      });
      if (hit.hit) {
        if (hit.error) return denyVerdict(hit.error, root, null, hit.resolvedPath);
        const suffix = hit.linkedWorktree ? " in linked worktree" : "";
        return denyVerdict(`patch targets frozen rail "${hit.rail}"${suffix} via "${hit.resolvedPath}"`, root, hit.rail, hit.resolvedPath);
      }
    }
    return allowVerdict(root);
  }
  if (FILE_MUTATION_TOOL_NAMES.has(normalizedTool)) {
    const paths = extractFilePathsFromInput(toolInput);
    if (paths.length === 0) {
      return denyVerdict(`${toolName} exposes no verifiable target path while frozen rails are active`, root);
    }
    const checkAncestorDir = DELETE_OR_MOVE_TOOL_NAMES.has(normalizedTool);
    for (const p of paths) {
      const hit = checkTargetPathAcrossWorktrees(p, {
        checkRoot,
        effectiveRails,
        linkedActiveRoots,
        checkAncestorDir,
        baseDir: pathBase
      });
      if (hit.hit) {
        if (hit.error) return denyVerdict(hit.error, root, null, hit.resolvedPath);
        const kind = hit.worktreeAncestor ? "ancestor directory of linked worktree with active frozen rails" : hit.ancestorDir ? "ancestor directory of frozen rail" : "frozen rail";
        const suffix = hit.linkedWorktree ? " in linked worktree" : "";
        return denyVerdict(`${toolName} targets ${kind} "${hit.rail}"${suffix} via "${hit.resolvedPath}"`, root, hit.rail, hit.resolvedPath);
      }
    }
    return allowVerdict(root);
  }
  return denyVerdict(`unrecognized tool "${toolName || "<empty>"}" cannot be verified as read-only while frozen rails are active`, root);
}

// packages/hook-engine/lib/flail-transcript.mjs
import {
  openSync as openSync12,
  readSync as readSync7,
  closeSync as closeSync12,
  lstatSync as lstatSync15,
  fstatSync as fstatSync5,
  readdirSync as readdirSync8,
  realpathSync as realpathSync5,
  constants as fsConstants7
} from "node:fs";
import { join as join20, relative as relative6, isAbsolute as isAbsolute10, basename as basename3 } from "node:path";
import { homedir as homedir2 } from "node:os";
import { createHash as createHash3 } from "node:crypto";
var DEFAULT_FLAIL_THRESHOLD = 3;
var DEFAULT_ERROR_REPEAT_THRESHOLD = 2;
var DEFAULT_WINDOW = 200;
var MAX_SCAN_BYTES = 262144;
var ERROR_LINE_RE = /error|exception|failed|cannot|ENOENT|FAIL|ERR!/i;
var TRANSCRIPT_FILES = ["transcript.jsonl", "transcript_full.jsonl"];
var MAX_BRAIN_SEARCH_DEPTH = 4;
var MAX_BRAIN_DIRS_VISITED = 128;
function normalizeError(line) {
  if (typeof line !== "string") return "";
  if (line.length > 2048) line = line.slice(0, 2048);
  return line.toLowerCase().replace(/0x[0-9a-f]+/gi, "").replace(/"[^"]*"/g, "").replace(/'[^']*'/g, "").replace(/\b[A-Za-z]:\\[^\s]*/g, "").replace(/\S+/g, (tok) => {
    const sl = tok.lastIndexOf("/");
    const w = sl > 0 ? tok.slice(0, sl).search(/\w/) : -1;
    return w >= 0 ? tok.slice(0, w) : tok;
  }).replace(/\/[^\s]*/g, "").replace(/\d+/g, "").replace(/\s+/g, " ").trim();
}
function detectRepeatedErrors(steps, maxRepeat = DEFAULT_ERROR_REPEAT_THRESHOLD) {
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
function detectEditChurn(logLines, threshold = DEFAULT_FLAIL_THRESHOLD) {
  const counts = /* @__PURE__ */ new Map();
  const baseCounts = /* @__PURE__ */ new Map();
  let totalEdits = 0;
  for (const line of logLines) {
    const match = typeof line === "string" ? line.match(/^Editing\s+(.+)$/) : null;
    if (!match?.[1]) continue;
    totalEdits++;
    const p = match[1].trim();
    counts.set(p, (counts.get(p) ?? 0) + 1);
    const base = basename3(p).replace(/\d+/g, "#");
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
    const lst = lstatSync15(candidatePath);
    if (lst.isSymbolicLink() || !lst.isFile()) return null;
    const real = realpathSync5(candidatePath);
    const rel = relative6(realRoot, real);
    return !rel.startsWith("..") && !isAbsolute10(rel) ? real : null;
  } catch {
    return null;
  }
}
function findNestedTranscript(dir, cid, realAppRoot, depth, state) {
  if (depth > MAX_BRAIN_SEARCH_DEPTH || state.visited >= MAX_BRAIN_DIRS_VISITED) return null;
  state.visited += 1;
  try {
    const lst = lstatSync15(dir);
    if (lst.isSymbolicLink() || !lst.isDirectory()) return null;
  } catch {
    return null;
  }
  for (const fname of TRANSCRIPT_FILES) {
    const found = checkRegularTranscriptInside(join20(dir, cid, ".system_generated", "logs", fname), realAppRoot);
    if (found) return found;
  }
  let entries;
  try {
    entries = readdirSync8(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory() || entry.name === cid || entry.name === ".system_generated") continue;
    const found = findNestedTranscript(join20(dir, entry.name), cid, realAppRoot, depth + 1, state);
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
    join20(effectiveHome, ".gemini", "antigravity-cli"),
    join20(effectiveHome, ".gemini", "jetski")
  ].filter((d) => typeof d === "string" && d.trim()))];
  const direct = payload?.transcriptPath ?? payload?.transcript_path ?? payload?.logPath ?? payload?.log_path;
  const cidFromPayload = payload?.conversationId ?? payload?.conversation_id ?? payload?.conversationID ?? payload?.sessionID ?? payload?.sessionId ?? payload?.params?.conversationId ?? payload?.params?.conversation_id;
  const cidFromEnv = env?.ADLC_SESSION_ID ?? env?.AGY_SESSION_ID ?? env?.GEMINI_SESSION_ID;
  const cid = cidFromPayload ?? (typeof conversationId === "string" && conversationId !== "default_session" ? conversationId : null) ?? (typeof cidFromEnv === "string" && cidFromEnv !== "default_session" ? cidFromEnv : null);
  if (typeof direct === "string" && direct.trim()) {
    const trimmed2 = direct.trim();
    if (!trimmed2.split(/[/\\]/).includes("..") && (() => {
      const nl = Math.max(trimmed2.lastIndexOf("\n"), trimmed2.lastIndexOf("\r"), trimmed2.lastIndexOf("\u2028"), trimmed2.lastIndexOf("\u2029"));
      const tail = nl < 0 ? trimmed2 : trimmed2.slice(nl + 1);
      if (!/\.jsonl$/i.test(tail)) return false;
      const sep5 = nl < 0 ? 0 : tail.search(/[/\\]/);
      return sep5 >= 0 && /transcript/i.test(tail.slice(sep5, -6));
    })()) {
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
          const verified = checkRegularTranscriptInside(trimmed2, realpathSync5(r));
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
      realAppRoot = realpathSync5(appDir);
    } catch {
      continue;
    }
    const brainDir = join20(appDir, "brain");
    for (const fname of TRANSCRIPT_FILES) {
      const found = checkRegularTranscriptInside(join20(brainDir, cid, ".system_generated", "logs", fname), realAppRoot);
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
    fd = openSync12(filePath, fsConstants7.O_RDONLY | fsConstants7.O_NONBLOCK);
  } catch {
    return [];
  }
  try {
    const stat = fstatSync5(fd);
    if (!stat.isFile()) return [];
    const records = [];
    if (readFull) {
      const buf2 = Buffer.alloc(65536);
      let leftover = "";
      let pos2 = 0;
      let totalBytes = 0;
      while (pos2 < stat.size) {
        const bytesRead = readSync7(fd, buf2, 0, Math.min(buf2.length, stat.size - pos2), pos2);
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
      const n = readSync7(fd, buf, pos, readLen - pos, start + pos);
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
      closeSync12(fd);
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
function parseTranscriptLines(filePath, maxScanBytes = MAX_SCAN_BYTES) {
  return parseTranscriptSteps(filePath, maxScanBytes).flat();
}
function analyzeFlail({ edits = [], transcriptSteps = [], transcriptLines = [], threshold = DEFAULT_FLAIL_THRESHOLD, maxErrorRepeat = DEFAULT_ERROR_REPEAT_THRESHOLD } = {}) {
  const churning = detectEditChurn(edits, threshold);
  const errorSteps = [...transcriptSteps, ...transcriptLines.length > 0 && transcriptSteps.length === 0 ? transcriptLines.map((l) => [l]) : []];
  const repeatedErrors = detectRepeatedErrors(errorSteps, maxErrorRepeat);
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
function createFlailTracker({ window = DEFAULT_WINDOW, threshold = DEFAULT_FLAIL_THRESHOLD, maxErrorRepeat = DEFAULT_ERROR_REPEAT_THRESHOLD } = {}) {
  const lines = /* @__PURE__ */ new Map();
  const warned = /* @__PURE__ */ new Map();
  return {
    record({ sessionID, filePath, transcriptSteps = [], transcriptLines = [] }) {
      if (!sessionID) return { churning: [], repeatedErrors: [], verdict: "clean", summary: "" };
      const buf = lines.get(sessionID) ?? [];
      if (filePath) {
        buf.push(`Editing ${filePath}`);
        if (buf.length > window) buf.splice(0, buf.length - window);
        lines.set(sessionID, buf);
      }
      const analysis = analyzeFlail({ edits: buf, transcriptSteps, transcriptLines, threshold, maxErrorRepeat });
      const hashKey = createHash3("sha1").update(JSON.stringify(analysis.signals)).digest("hex").slice(0, 16);
      const seenHashes = warned.get(sessionID) ?? /* @__PURE__ */ new Set();
      const isNew = analysis.verdict === "flail" && !seenHashes.has(hashKey);
      if (isNew) {
        seenHashes.add(hashKey);
        warned.set(sessionID, seenHashes);
      }
      const steps = [...buf.map((e) => [e]), ...transcriptSteps, ...transcriptLines.length > 0 && transcriptSteps.length === 0 ? transcriptLines.map((l) => [l]) : []];
      return {
        churning: detectEditChurn(buf, threshold),
        repeatedErrors: detectRepeatedErrors(steps, maxErrorRepeat),
        verdict: analysis.verdict,
        signals: analysis.signals,
        summary: analysis.summary,
        recommendation: analysis.recommendation,
        isNewSignal: isNew
      };
    },
    evict(sessionID) {
      lines.delete(sessionID);
      warned.delete(sessionID);
    }
  };
}
function flailMessage({ path, count }) {
  return `ADLC flail check: ${path} has been edited ${count}\xD7 this session \u2014 repeated rewrites often signal the model is stuck. Consider stepping back or starting a fresh session.`;
}

// packages/hook-engine/lib/command-verify.mjs
import { existsSync as existsSync15, lstatSync as lstatSync16, realpathSync as realpathSync6 } from "node:fs";
import { homedir as homedir3, tmpdir as tmpdir2 } from "node:os";
import { basename as basename4, dirname as dirname15, isAbsolute as isAbsolute11, join as join21, relative as relative7, resolve as resolve11 } from "node:path";

// packages/hook-engine/lib/bash-shell-decode.mjs
var ANSI_C_SIMPLE = { a: "\x07", b: "\b", e: "\x1B", E: "\x1B", f: "\f", n: "\n", r: "\r", t: "	", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };
var STRICT_COMPLEX_RE = /[#\n\r`]|<<|\$\(|\$\{|\[\[|\(\(|\$\[/;
var ANSI_C_THREAT_RE = /(?:^|[/\\\s])\.|\.\.|[*?[\]{}]|gitattributes|adlc|booster|env\.local|master-?key|auth-?key|session-?secret|tickets?\.json|transcript|dotglob|GLOBIGNORE/i;
var isExtglobOp = (ch) => ch === "@" || ch === "?" || ch === "*" || ch === "+" || ch === "!";
var isCloseExp = (c) => c === ")" || c === "}" || c === "`";
var isBashWs = (s, i) => {
  const c = s[i];
  return c === " " || c === "	" || c === "\n" || c === "\r" && s[i + 1] === "\n";
};
var isDotBoundary = (ch) => ch === "/" || ch === "\\" || ch === "{" || ch === "," || ch === "(" || ch === "|" || ch === "=";
var isVarCh = (c) => c >= "a" && c <= "z" || c >= "A" && c <= "Z" || c >= "0" && c <= "9" || c === "_";
var stripLineCont = (s) => s.replace(/(\\\\)|\\\r?\n/g, "$1");
var isSafePostSep = (c) => !c || c === " " || c === "	" || c === "\n" || c === "\r" || c === ";" || c === "&" || c === "|" || c === ")" || c === "<" || c === ">";
var isPreSqBoundary = (c) => !c || c === " " || c === "	" || c === "\n" || c === "\r" || c === "=" || c === ";" || c === "&" || c === "|" || c === "(" || c === "<" || c === ">" || c === ",";
var skipContAt = (s, pos, on) => {
  let k = pos;
  while (on && s[k] === "\\" && (s[k + 1] === "\n" || s[k + 1] === "\r" && s[k + 2] === "\n")) k += s[k + 1] === "\r" ? 3 : 2;
  return k;
};
var skipSimpleParam = (s, b) => {
  if (s[b] !== "{") return -1;
  for (let i = b + 1; i < s.length; i += 1) {
    if (s[i] === "}") return i + 1;
    if (/[\s"'\\`$({[]/.test(s[i])) return -1;
  }
  return -1;
};
var skipSimpleExp = (s, b, cl) => {
  for (let i = b + 1; i < s.length; i += 1) {
    if (s[i] === cl) return i + 1;
    if (/["'\\`$({[<>;&|#\n\r]/.test(s[i])) return -1;
  }
  return -1;
};
function readAnsiCBody(cmd, start) {
  let i = start;
  let out = "";
  let nulHit = false;
  let amb = false;
  while (i < cmd.length) {
    const ch = cmd[i];
    if (ch === "$" && (cmd[i + 1] === "'" || cmd[i + 1] === '"')) amb = true;
    if (ch === "'") return { value: out, nextIdx: i + 1, amb: amb || nulHit };
    if (ch !== "\\") {
      if (ch === "\0") nulHit = true;
      else if (!nulHit) out += ch;
      i += 1;
      continue;
    }
    if (i + 1 >= cmd.length) break;
    const esc = cmd[i + 1];
    if (Object.prototype.hasOwnProperty.call(ANSI_C_SIMPLE, esc)) {
      if (!nulHit) out += ANSI_C_SIMPLE[esc];
      i += 2;
      continue;
    }
    if (esc === "x" || esc === "u" || esc === "U") {
      const m = /^[0-9a-fA-F]+/.exec(cmd.slice(i + 2, i + 2 + (esc === "x" ? 2 : esc === "u" ? 4 : 8)));
      if (m) {
        const cp = parseInt(m[0], 16);
        if (cp === 0) nulHit = true;
        else if (!nulHit && (esc === "x" || cp <= 1114111)) out += esc === "x" ? String.fromCharCode(cp) : String.fromCodePoint(cp);
        i += 2 + m[0].length;
      } else {
        if (!nulHit) out += `\\${esc}`;
        i += 2;
      }
      continue;
    }
    if (esc >= "0" && esc <= "7") {
      const m = /^[0-7]{1,3}/.exec(cmd.slice(i + 1, i + 4));
      const c = parseInt(m[0], 8) & 255;
      if (c === 0) nulHit = true;
      else if (!nulHit) out += String.fromCharCode(c);
      i += 1 + m[0].length;
      continue;
    }
    if (esc === "c") {
      amb = true;
      if (i + 2 >= cmd.length || cmd[i + 2] === "'") {
        if (!nulHit) out += "\\c";
        return { value: out, nextIdx: i + 2 >= cmd.length ? cmd.length : i + 3, amb: true };
      }
      const next = cmd[i + 2];
      if (next === "\\" && cmd[i + 3] === "'") {
        if (!nulHit) out += `${String.fromCharCode(28)}'`;
        i += 4;
        continue;
      }
      const dblBs = next === "\\" && cmd[i + 3] === "\\";
      const c = dblBs ? 28 : next === "?" ? 127 : next.toUpperCase().charCodeAt(0) & 31;
      if (c === 0) nulHit = true;
      else if (!nulHit) out += String.fromCharCode(c);
      i += dblBs ? 4 : 3;
      continue;
    }
    if (!nulHit) out += `\\${esc}`;
    i += 2;
  }
  return { value: out, nextIdx: cmd.length, amb: true };
}
function formatDecodedAnsiC(decoded) {
  if (!decoded) return "''";
  if (!/[\s;&|<>`#$[\]{}()'"!^-]/.test(decoded) && !decoded.endsWith("\\")) return decoded;
  return !decoded.includes("'") ? `'${decoded}'` : /["\\$`]/.test(decoded) ? `'${decoded.replace(/'/g, "'\\''")}'` : `"${decoded}"`;
}
function checkBenignAnsiC(s, i, inD = false) {
  const nested = i > 0 && s[i - 1] === "\\";
  if (!(isPreSqBoundary(s[i - 1]) || s[i - 1] === ":" || nested && isPreSqBoundary(s[i - 2]) || i >= 2 && s[i - 2] === "-" && /[A-Za-z]/.test(s[i - 1]) && isPreSqBoundary(s[i - 3]))) return null;
  let dec = "";
  for (let j = i + 2; j < s.length; ) {
    const ch = s[j];
    if (ch === "\n" || ch === "\r" || ch === "\0" || inD && ch === '"' || ch === "$" && (s[j + 1] === "'" || s[j + 1] === '"')) return null;
    if (ch === "'") {
      const nxt = s[j + 1];
      return (isSafePostSep(nxt) || (nested || inD) && nxt === '"' && isSafePostSep(s[j + 2])) && (!dec || !ANSI_C_THREAT_RE.test(dec)) ? { decoded: dec, nextIdx: j + 1, nested } : null;
    }
    if (ch === "\\") {
      const esc = s[j + 1];
      if (!esc || esc === "?" || !Object.prototype.hasOwnProperty.call(ANSI_C_SIMPLE, esc) || nested && esc === "\\" && /[xuU0-7c\\]/.test(s[j + 2] ?? "")) return null;
      dec += ANSI_C_SIMPLE[esc];
      j += 2;
      continue;
    }
    dec += ch;
    j += 1;
  }
  return null;
}
function decodeAnsiCStrict(s, needDecode) {
  let out = "";
  let inS = false;
  let inD = false;
  let qOk = false;
  let desync = false;
  let ambiguous = false;
  const hitAmb = () => {
    ambiguous = true;
    return !needDecode;
  };
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (!inS && c === "\\" && i + 1 < s.length) {
      if (inD && s[i + 1] === "$" && s[i + 2] === "'" && !checkBenignAnsiC(s, i + 1, true) && hitAmb()) return { out: "", desynced: false, ambiguous: true };
      if (needDecode) out += c + s[i + 1];
      i += 2;
      continue;
    }
    if (inS) {
      if (c === "'") {
        if (s[i - 1] === "$" && (desync || !qOk || !isSafePostSep(s[i + 1])) && hitAmb()) return { out: "", desynced: false, ambiguous: true };
        if (!qOk && s[i - 1] !== "'") desync = true;
        inS = false;
      } else if (c === "&" || c === "|" || c === ";" && s[i + 1] !== "$") qOk = false;
      if (needDecode) out += c;
      i += 1;
      continue;
    }
    if (inD) {
      if (c === '"') {
        if (s[i - 1] === "$" && (desync || !qOk || !isSafePostSep(s[i + 1])) && hitAmb()) return { out: "", desynced: false, ambiguous: true };
        if (!qOk && s[i - 1] !== '"') desync = true;
        inD = false;
      } else if (c === "$" && s[i + 1] === "'" && !checkBenignAnsiC(s, i, true) && hitAmb()) return { out: "", desynced: false, ambiguous: true };
      else if (c === "&" || c === "|" || c === ";" && s[i + 1] !== "$") qOk = false;
      if (needDecode) out += c;
      i += 1;
      continue;
    }
    if (c === "$" && s[i + 1] === "'") {
      const r = readAnsiCBody(s, i + 2);
      if (r.amb && hitAmb()) return { out: "", desynced: false, ambiguous: true };
      if (needDecode) out += formatDecodedAnsiC(r.value);
      i = r.nextIdx;
      continue;
    }
    if (c === "$" && s[i + 1] === '"') {
      inD = true;
      qOk = false;
      if (needDecode) out += '"';
      i += 2;
      continue;
    }
    if (c === "'" || c === '"') {
      if (c === "'") inS = true;
      else inD = true;
      qOk = (isPreSqBoundary(s[i - 1]) || s[i - 1] === ":") && !isBashWs(s, i + 1) && s[i + 1] !== c;
    }
    if (needDecode) out += c;
    i += 1;
  }
  return { out, desynced: inS || inD, ambiguous };
}
function inspectComplexAnsiC(s, hasCont, needDecode) {
  let out = "";
  let mode = 0;
  let desync = false;
  let atWord = true;
  let nestD = 0;
  let inCmt = false;
  let qOk = false;
  let sawDQ = false;
  let prevCh = "";
  const fail3 = () => ({ decoded: hasCont ? stripLineCont(s) : s, ambiguous: true });
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (c === "\n") {
      inCmt = false;
      if (mode === 0) {
        atWord = true;
        prevCh = c;
      } else {
        qOk = false;
        desync = true;
      }
      if (needDecode) out += c;
      i += 1;
      continue;
    }
    if (c === "\r") {
      if (s[i + 1] !== "\n") desync = true;
      if (mode !== 0) qOk = false;
      if (needDecode) out += c;
      i += 1;
      continue;
    }
    if (!inCmt && mode !== 1 && c === "\\") {
      if (hasCont && (s[i + 1] === "\n" || s[i + 1] === "\r" && s[i + 2] === "\n")) {
        i += s[i + 1] === "\r" ? 3 : 2;
        continue;
      }
      if (s[i + 1] === "$") {
        const k = skipContAt(s, i + 2, hasCont);
        if (s[k] === "'" || s[k] === '"') {
          if (k > i + 2) return fail3();
          if (mode === 2 && s[k] === "'") {
            const b = checkBenignAnsiC(s, i + 1, true);
            if (!b) return fail3();
            if (needDecode) out += s.slice(i, b.nextIdx);
            i = b.nextIdx;
            atWord = false;
            prevCh = "'";
            continue;
          }
        }
      }
      if (i + 1 < s.length) {
        if (needDecode) out += c + s[i + 1];
        i += 2;
        atWord = false;
        prevCh = "";
        continue;
      }
    }
    if (!inCmt && mode === 0 && c === "#") {
      if (atWord && nestD === 0) inCmt = true;
      else desync = true;
      if (needDecode) out += c;
      i += 1;
      continue;
    }
    if (c === "$") {
      const k = skipContAt(s, i + 1, hasCont);
      if (s[k] === "'" || s[k] === '"') {
        sawDQ = true;
        if (k > i + 1) return fail3();
        if (s[k] === '"') {
          if (inCmt || desync || mode !== 2 || !qOk || !isSafePostSep(s[k + 1])) return fail3();
          mode = 0;
          atWord = false;
          prevCh = '"';
          if (needDecode) out += '$"';
          i = k + 1;
          continue;
        }
        if (!inCmt && !desync && mode === 1 && qOk && isSafePostSep(s[k + 1])) {
          mode = 0;
          atWord = false;
          prevCh = "'";
          if (needDecode) out += "$'";
          i = k + 1;
          continue;
        }
        if (mode === 1) return fail3();
        const b = checkBenignAnsiC(s, i, mode === 2);
        if (!b) return fail3();
        if (needDecode) out += b.nested ? s.slice(i, b.nextIdx) : formatDecodedAnsiC(b.decoded);
        i = b.nextIdx;
        atWord = false;
        prevCh = "'";
        continue;
      }
      if (!inCmt && mode !== 1 && (s[k] === "(" || s[k] === "{")) {
        const end = !desync && k === i + 1 ? skipSimpleExp(s, k, s[k] === "(" ? ")" : "}") : -1;
        if (end >= 0) {
          if (needDecode) out += s.slice(i, end);
          i = end;
          atWord = false;
          prevCh = "";
          continue;
        }
        desync = true;
      } else if (!inCmt && mode !== 1 && s[k] === "[") desync = true;
      if (needDecode) out += "$";
      i = !inCmt && mode !== 1 ? k : i + 1;
      atWord = false;
      prevCh = "$";
      continue;
    }
    if (!inCmt) {
      if (mode === 1) {
        if (c === "'") {
          if (!qOk && s[i - 1] !== "'") desync = true;
          mode = 0;
        } else if (c === "&" || c === "|" || c === ";" && s[i + 1] !== "$") qOk = false;
      } else if (mode === 2) {
        if (c === '"') {
          if (!qOk && s[i - 1] !== '"') desync = true;
          mode = 0;
        } else if (c === "`") desync = true;
        else if (c === "&" || c === "|" || c === ";" && s[i + 1] !== "$") qOk = false;
      } else {
        if (c === "'" || c === '"') {
          mode = c === "'" ? 1 : 2;
          qOk = s[i - 1] !== "\n" && s[i - 1] !== "\r" && (isPreSqBoundary(s[i - 1]) || s[i - 1] === ":") && !isBashWs(s, i + 1) && s[skipContAt(s, i + 1, hasCont)] !== c;
        } else if (c === "`" || c === "<" && (() => {
          const k2 = skipContAt(s, i + 1, hasCont);
          return s[k2] === "<" && (k2 > i + 1 || s[skipContAt(s, k2 + 1, hasCont)] !== "<");
        })()) desync = true;
        else if (c === "(" || c === "[") {
          if (s[skipContAt(s, i + 1, hasCont)] === c) desync = true;
          nestD += 1;
        } else if (c === ")" || c === "]") nestD = Math.max(0, nestD - 1);
        atWord = isBashWs(s, i) || c === ";" || c === "(" || c === "&" && prevCh !== ">" && prevCh !== "<" || c === "|" && prevCh !== ">";
        prevCh = c;
      }
    }
    if (needDecode) out += c;
    i += 1;
  }
  return { decoded: needDecode ? out : s, ambiguous: sawDQ && mode !== 0 };
}
function inspectAnsiC(cmd, needDecode) {
  if (typeof cmd !== "string") return { decoded: cmd, ambiguous: false };
  const hasCont = cmd.includes("\\\n") || cmd.includes("\\\r\n");
  if (!hasCont && !cmd.includes("$'") && !cmd.includes('$"')) return { decoded: cmd, ambiguous: false };
  if (!hasCont && !STRICT_COMPLEX_RE.test(cmd)) {
    const first = decodeAnsiCStrict(cmd, needDecode);
    if (!first.desynced) return { decoded: first.out, ambiguous: first.ambiguous };
  }
  return inspectComplexAnsiC(cmd, hasCont, needDecode);
}
var decodeBashAnsiCQuotes = (cmd) => inspectAnsiC(cmd, true).decoded;
var hasAmbiguousAnsiC = (cmd) => inspectAnsiC(cmd, false).ambiguous;
function hasExpandableBrace(s) {
  const open = s.indexOf("{");
  const close = open >= 0 ? s.lastIndexOf("}") : -1;
  return close > open + 1 && (s.slice(open + 1, close).includes(",") || s.slice(open + 1, close).includes(".."));
}
function splitRawShellWords(cmd) {
  const out = [];
  let cur = "";
  let lastCh = "";
  let parenDepth = 0;
  let braceDepth = 0;
  let hasOp = false;
  const flush = () => {
    if (!cur) return;
    out.push(cur);
    if (hasOp) {
      for (const p of cur.split(/[|<>()]+/)) if (p && p !== cur) out.push(p);
    }
    cur = "";
    lastCh = "";
    hasOp = false;
  };
  for (let i = 0; i < cmd.length; i += 1) {
    const c = cmd[i];
    if (c === "\\") {
      if (cmd[i + 1] === "\\") {
        cur += "\\\\";
        lastCh = "\\";
        i += 1;
        continue;
      }
      if (cmd[i + 1] === "\n" || cmd[i + 1] === "\r" && cmd[i + 2] === "\n") {
        i += cmd[i + 1] === "\r" ? 2 : 1;
        continue;
      }
    }
    if (c === "{") {
      braceDepth += 1;
      cur += c;
      lastCh = c;
      continue;
    }
    if (c === "}" && braceDepth > 0) {
      braceDepth -= 1;
      cur += c;
      lastCh = c;
      continue;
    }
    if (c === "(" && (parenDepth > 0 || isExtglobOp(lastCh))) {
      parenDepth += 1;
      cur += c;
      lastCh = c;
      continue;
    }
    if (c === "(" && braceDepth > 0) {
      cur += c;
      lastCh = c;
      continue;
    }
    if (c === ")" && (braceDepth > 0 || parenDepth > 0)) {
      if (parenDepth > 0) parenDepth -= 1;
      cur += c;
      lastCh = c;
      continue;
    }
    const ws = isBashWs(cmd, i);
    if (ws || c === ";" || c === "&" || c === "`" || (c === "|" || c === "<" || c === ">" || c === "(" || c === ")") && parenDepth === 0 && braceDepth === 0) {
      flush();
      if (ws || c === ";" || c === "&" || c === "`") {
        parenDepth = 0;
        braceDepth = 0;
      }
      continue;
    }
    if ((c === "|" || c === "<" || c === ">") && (parenDepth > 0 || braceDepth > 0)) hasOp = true;
    cur += c;
    lastCh = c;
  }
  flush();
  return out;
}
function tokenizeCommand2(cmd) {
  if (typeof cmd !== "string") return [];
  const out = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(cmd)) !== null) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
function makePosixScanner(str) {
  const nextCl = { ":": -2, "=": -2, ".": -2 };
  let nextRb = -2;
  return (i) => {
    const d = str[i + 1];
    if (str[i] !== "[" || d !== ":" && d !== "=" && d !== ".") return -1;
    let cl = nextCl[d];
    if (cl !== -1 && cl < i + 2) {
      cl = str.indexOf(`${d}]`, i + 2);
      nextCl[d] = cl;
    }
    if (cl < 0) return -1;
    if (nextRb !== -1 && nextRb < i + 2) nextRb = str.indexOf("]", i + 2);
    return nextRb >= 0 && nextRb < cl && !(nextRb === i + 2 && cl === i + 3) ? -1 : cl + 1;
  };
}
function findMatchingGroup(pat, start, openCh, closeCh, respectBrackets = openCh !== "{") {
  let depth = 0;
  let inBracket = false;
  let bFirst = -1;
  let sawExp = false;
  const scanPosix = respectBrackets ? makePosixScanner(pat) : null;
  for (let i = start; i < pat.length; i += 1) {
    const c = pat[i];
    if (respectBrackets && inBracket) {
      const pe = scanPosix(i);
      if (pe >= 0) {
        i = pe;
        continue;
      }
      if (c === "]" && i > bFirst) inBracket = false;
      continue;
    }
    if (respectBrackets && c === "[") {
      inBracket = true;
      bFirst = i + 1 + (pat[i + 1] === "!" || pat[i + 1] === "^" ? 1 : 0);
      continue;
    }
    if (c === openCh) depth += 1;
    else if (openCh === "{" && depth === 1 && (c === "," || c === "." && pat[i + 1] === ".")) sawExp = true;
    else if (c === closeCh) {
      if (openCh === "{" && depth === 1 && !sawExp) continue;
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}
function splitTopLevelGroup(str, sep5, respectBrackets = sep5 !== ",") {
  const parts = [];
  let start = 0;
  let braceD = 0;
  let parenD = 0;
  let inBracket = false;
  let bFirst = -1;
  const scanPosix = respectBrackets ? makePosixScanner(str) : null;
  for (let i = 0; i < str.length; i += 1) {
    const c = str[i];
    if (respectBrackets && inBracket) {
      const pe = scanPosix(i);
      if (pe >= 0) {
        i = pe;
        continue;
      }
      if (c === "]" && i > bFirst) inBracket = false;
      continue;
    }
    if (respectBrackets && c === "[") {
      inBracket = true;
      bFirst = i + 1 + (str[i + 1] === "!" || str[i + 1] === "^" ? 1 : 0);
      continue;
    }
    if (c === "{") braceD += 1;
    else if (c === "}") braceD = Math.max(0, braceD - 1);
    else if (respectBrackets && c === "(") parenD += 1;
    else if (respectBrackets && c === ")") parenD = Math.max(0, parenD - 1);
    else if (c === sep5 && braceD === 0 && parenD === 0) {
      parts.push(str.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(str.slice(start));
  return parts;
}
var EXPAND_CHAR_LIMIT = 524288;
function findFirstSlashBrace(s) {
  const stack = [];
  let bestOpen = -1;
  let bestClose = -1;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c === "{") stack.push({ pos: i, hasSlash: false, hasComma: false });
    else if ((c === "/" || c === "\\") && stack.length > 0) stack[stack.length - 1].hasSlash = true;
    else if (c === "," && stack.length > 0) stack[stack.length - 1].hasComma = true;
    else if (c === "}" && stack.length > 0) {
      if (!stack[stack.length - 1].hasComma && stack.length === 1) continue;
      const top = stack.pop();
      if (top.hasSlash && stack.length > 0) stack[stack.length - 1].hasSlash = true;
      if (top.hasSlash && top.hasComma && (bestOpen < 0 || top.pos < bestOpen)) {
        bestOpen = top.pos;
        bestClose = i;
      }
    }
  }
  return bestOpen >= 0 ? { open: bestOpen, close: bestClose } : null;
}
function expandSlashBraces(cand, budget = null) {
  if (!cand.includes("{") || !cand.includes(",") || !cand.includes("/") && !cand.includes("\\")) return { paths: [cand], overflow: false };
  const paths = [];
  const queue = [{ s: cand, d: 0 }];
  const maxChars = Math.min(EXPAND_CHAR_LIMIT, Math.max(4096, cand.length * 3));
  const budgetLimit = budget?.limit ?? EXPAND_CHAR_LIMIT;
  let totalChars = 0;
  let overflow = false;
  while (queue.length > 0) {
    const { s, d } = queue.shift();
    const hit = findFirstSlashBrace(s);
    if (!hit) {
      paths.push(s);
      continue;
    }
    const alts = [...new Set(splitTopLevelGroup(s.slice(hit.open + 1, hit.close), ",", false))];
    const pre = s.slice(0, hit.open);
    const post = s.slice(hit.close + 1);
    let addedChars = 0;
    for (const alt of alts) addedChars += pre.length + alt.length + post.length;
    if (d >= 4 || paths.length + queue.length + alts.length > 64 || totalChars + addedChars > maxChars || budget && budget.chars + addedChars > budgetLimit) {
      overflow = true;
      break;
    }
    totalChars += addedChars;
    if (budget) budget.chars += addedChars;
    for (const alt of alts) queue.push({ s: `${pre}${alt}${post}`, d: d + 1 });
  }
  return { paths, overflow };
}
var isSpecVar = (c) => c === "@" || c === "*" || c === "?" || c === "-" || c === "$" || c === "!" || c === "#" || c >= "0" && c <= "9";
var isKwB = (c) => !c || c === " " || c === "	" || c === "\n" || c === "\r" || c === ";" || c === "&" || c === "|" || c === "(" || c === ")" || c === "{" || c === "}" || c === "<" || c === ">";
var isParamOp = (c) => c === "-" || c === "+" || c === "?";
var isParamSep = (c) => c === " " || c === "	" || c === "\n" || c === "\r" || c === ";" || c === "&" || c === "<" || c === ">" || c === "`" || c === ")";
var mkSlot = () => ({
  unqBr: false,
  unqBrc: false,
  unqExt: false,
  qBr: false,
  qBrc: false,
  qExt: false,
  extD: 0,
  braceD: 0,
  subD: 0,
  inBt: false,
  caseD: 0,
  caseSubD: 0,
  cmdPos: false,
  waitIn: false,
  inCmt: false,
  paramD: 0,
  paramMask: 0,
  paramOver: false,
  dParamD: 0,
  dParamMask: 0,
  dParamOver: false,
  bracePfx: false,
  extPfx: false,
  hasDot: false,
  hasGlobStart: false,
  prevSegStart: false,
  dotAfterQ: false,
  grpAfter: false,
  qSeg: false,
  qGrp: false,
  qEmpty: false,
  sawDollar: false,
  inVar: 0,
  esc: false,
  skipLf: false,
  empty: true,
  prev: ""
});
var hasMixed = (st) => st.unqBr && st.qBr || st.unqBrc && st.qBrc || st.unqExt && st.qExt;
var hasAnchor = (st, dg) => st.hasDot || dg && st.hasGlobStart;
var hitSlot = (st, dg) => Boolean(st && hasMixed(st) && hasAnchor(st, dg));
var isAfterGrp = (st) => st.prev === "}" && st.bracePfx || st.prev === ")" && st.extPfx;
var isAtSeg = (st, q) => st.empty || isDotBoundary(st.prev) || st.dotAfterQ || st.inVar === 2 || isAfterGrp(st) || q === 0 && st.paramD > 0 && ((st.paramMask & 1) !== 0 && isParamOp(st.prev) || isParamSep(st.prev)) || q === 1 && st.dParamD > 0 && (st.dParamMask & 1) !== 0 && isParamOp(st.prev);
var isSlotSep = (s, i, c, st, dg) => st.paramD === 0 && st.subD === 0 && !st.inBt && (isBashWs(s, i) || c === ";" || c === "&" || c === "<" || c === ">" || c === "`" && !hasAnchor(st, dg) || c === "|" && st.extD === 0 || c === "(" && st.extD === 0 && !isExtglobOp(st.prev) && !(st.prev === "$" && hasAnchor(st, dg)) || c === ")" && st.extD === 0);
function mergeSlot(d, s) {
  d.unqBr ||= s.unqBr;
  d.unqBrc ||= s.unqBrc;
  d.unqExt ||= s.unqExt;
  d.qBr ||= s.qBr;
  d.qBrc ||= s.qBrc;
  d.qExt ||= s.qExt;
  d.extD = Math.max(d.extD, s.extD);
  d.braceD = Math.max(d.braceD, s.braceD);
  d.subD = Math.max(d.subD, s.subD);
  d.inBt ||= s.inBt;
  d.caseD = Math.max(d.caseD, s.caseD);
  if (s.caseSubD > 0) d.caseSubD = d.caseSubD > 0 ? Math.min(d.caseSubD, s.caseSubD) : s.caseSubD;
  d.cmdPos ||= s.cmdPos;
  d.waitIn ||= s.waitIn;
  d.paramD = Math.max(d.paramD, s.paramD);
  d.paramMask |= s.paramMask;
  d.paramOver ||= s.paramOver;
  d.dParamD = Math.max(d.dParamD, s.dParamD);
  d.dParamMask |= s.dParamMask;
  d.dParamOver ||= s.dParamOver;
  d.bracePfx ||= s.bracePfx;
  d.extPfx ||= s.extPfx;
  d.hasDot ||= s.hasDot;
  d.hasGlobStart ||= s.hasGlobStart;
  d.prevSegStart ||= s.prevSegStart;
  d.dotAfterQ ||= s.dotAfterQ || s.prev === "/" || s.prev === "\\";
  d.grpAfter ||= s.grpAfter;
  d.qSeg ||= s.qSeg;
  d.qGrp ||= s.qGrp;
  d.qEmpty ||= s.qEmpty;
  d.sawDollar ||= s.sawDollar;
  d.inVar = Math.max(d.inVar, s.inVar);
  d.empty &&= s.empty;
}
function feedWordChar(st, ch, qMode, dg) {
  const atSeg = isAtSeg(st, qMode);
  const afterG = isAfterGrp(st) || st.grpAfter && (st.dotAfterQ || st.inVar > 0);
  if (ch === "." && atSeg || st.prev === "[" && (ch === ":" || ch === "=" || ch === ".")) st.hasDot = true;
  if (qMode === 0 && ch === "{" && st.prev !== "$" && (atSeg || st.paramD > 0 && (st.paramMask & 1) !== 0)) st.bracePfx = true;
  if (ch === "/" || ch === "\\") {
    if (st.braceD > 0) st.bracePfx = true;
    if (st.extD > 0) st.extPfx = true;
  }
  if (qMode === 0) {
    if (dg && (ch === "*" || ch === "?" || ch === "[") && atSeg) st.hasGlobStart = true;
    if (ch === "(" && isExtglobOp(st.prev) && st.prevSegStart && st.extD === 0) {
      st.extPfx = true;
      if (dg) st.hasGlobStart = true;
    }
    st.prevSegStart = isExtglobOp(ch) && atSeg;
  }
  let closedParam = false;
  let nextGrp = false;
  let isParamBr = false;
  if (qMode <= 1) {
    const kD = qMode === 0 ? "paramD" : "dParamD";
    const kM = qMode === 0 ? "paramMask" : "dParamMask";
    const kO = qMode === 0 ? "paramOver" : "dParamOver";
    if (ch === "{" && st.prev === "$") {
      if ((st[kM] & 536870912) !== 0) st[kO] = true;
      st[kM] = (st[kM] << 1 | (st.inVar === 1 ? 1 : 0)) & 1073741823;
      st[kD] += 1;
      st.inVar = 0;
      isParamBr = true;
    } else if (ch === "}" && st[kD] > 0) {
      st[kD] -= 1;
      if ((st[kM] & 1) !== 0 || st[kD] === 0 && st[kO] || st.prev === "/" || st.prev === "\\") {
        closedParam = true;
        nextGrp = st.bracePfx || st.extPfx;
      }
      if (st[kD] === 0) st[kO] = false;
      st[kM] >>>= 1;
      st.inVar = 0;
      isParamBr = true;
    } else if (st.inVar === 1) {
      if (isSpecVar(ch)) {
        closedParam = true;
        nextGrp = afterG;
        st.inVar = 0;
      } else if (isVarCh(ch)) {
        st.inVar = 2;
        nextGrp = afterG;
      } else st.inVar = 0;
    } else if (ch === "$") {
      st.inVar = atSeg ? 1 : 0;
      nextGrp = afterG;
    } else if (st.inVar === 2) {
      if (isVarCh(ch)) nextGrp = afterG;
      else st.inVar = 0;
    }
  } else st.inVar = 0;
  if (qMode > 0) {
    st.qEmpty = false;
    if (ch === "[" || ch === "]" || ch === "!" || ch === "^" || ch === "-" || ch === "\\") st.qBr = true;
    else if (ch === "{" || ch === "}") st.qBrc = true;
    else if (ch === "(" || ch === ")" || ch === "|") st.qExt = true;
  } else if (!isParamBr) {
    if (ch === "[") st.unqBr = true;
    else if (ch === "{") {
      st.unqBrc = true;
      st.braceD += 1;
    } else if (ch === "}" && st.braceD > 0) st.braceD -= 1;
    else if (ch === "`") st.inBt = !st.inBt;
    else if (ch === "(" && (st.subD > 0 || st.prev === "$" && hasAnchor(st, dg))) {
      st.subD += 1;
      st.cmdPos = true;
    } else if (ch === "(" && (st.extD > 0 || isExtglobOp(st.prev))) {
      st.unqExt = true;
      st.extD += 1;
    } else if (ch === ")") {
      if (st.subD > 0) {
        if (st.caseD === 0 || st.subD > st.caseSubD) {
          st.subD -= 1;
          if (st.subD === 0) {
            st.caseD = 0;
            st.caseSubD = 0;
            st.waitIn = false;
            st.inCmt = false;
          }
        }
        st.cmdPos = true;
      } else if (st.extD > 0) st.extD -= 1;
    }
  }
  st.prev = ch;
  st.empty = false;
  st.dotAfterQ = closedParam;
  st.grpAfter = nextGrp;
  return hitSlot(st, dg);
}
var markNestedInD = (st, i, lastBd, lastBg, dg) => {
  if (st.unqBr) st.qBr = true;
  if (st.unqBrc) st.qBrc = true;
  if (st.unqExt) st.qExt = true;
  return hitSlot(st, dg) || st.unqBrc && st.bracePfx && (i < lastBd || dg && i < lastBg);
};
var enterQ = (st) => {
  const seg = isAtSeg(st, 0);
  st.qSeg = seg;
  st.qGrp = isAfterGrp(st) || st.grpAfter;
  st.qEmpty = true;
  st.dotAfterQ = seg;
  st.grpAfter = st.qGrp;
  st.inVar = 0;
  st.sawDollar = false;
  return st;
};
function stepCaseSub(st, s, i) {
  const c = s[i];
  if (c === ";" || c === "&" || c === "|" || c === "\n" || c === "\r" || c === "{") {
    st.cmdPos = true;
    return;
  }
  if (c === " " || c === "	" || !isKwB(s[i - 1])) return;
  if (st.cmdPos && s.startsWith("case", i) && isKwB(s[i + 4])) {
    if (st.caseD === 0) st.caseSubD = st.subD;
    st.caseD += 1;
    st.cmdPos = false;
    st.waitIn = true;
  } else if (st.waitIn && s.startsWith("in", i) && isKwB(s[i + 2])) {
    st.waitIn = false;
    st.cmdPos = true;
  } else if (st.cmdPos && st.caseD > 0 && s.startsWith("esac", i) && isKwB(s[i + 4])) {
    st.caseD -= 1;
    if (st.caseD === 0) st.caseSubD = 0;
  } else if (!(st.cmdPos && (s.startsWith("then", i) && isKwB(s[i + 4]) || s.startsWith("else", i) && isKwB(s[i + 4]) || s.startsWith("elif", i) && isKwB(s[i + 4]) || s.startsWith("do", i) && isKwB(s[i + 2]) || c === "!" && isKwB(s[i + 1]))) && !isKwB(c)) st.cmdPos = false;
}
function applySimpleParam(st, s, i, end, dg, inD, lastEb) {
  const seg = isAtSeg(st, inD ? 1 : 0);
  const b = s.slice(i + 2, end - 1);
  const nxt = s[end];
  const canEmpty = !/^(?:[A-Za-z_]\w*|[0-9]+|[?!#-]):[-=]./.test(b) || nxt === "." || (nxt === '"' || nxt === "'" || nxt === "\\") && s[end + 1] === "." || nxt === "{" && end <= lastEb || nxt === "$" || nxt === "`" || nxt === '"' && s[end + 1] === '"' || nxt === "'" && s[end + 1] === "'" || isExtglobOp(nxt) || dg && nxt === "[";
  if (b.includes("/.") || b.includes("\\.") || seg && /[-+?=]\./.test(b)) st.hasDot = true;
  if (dg && !inD && (b.includes("/*") || b.includes("/?") || seg && /[-+?=][*?]/.test(b))) st.hasGlobStart = true;
  st.dotAfterQ = seg && canEmpty || b.endsWith("/") || b.endsWith("\\");
  st.grpAfter = seg && canEmpty && (st.bracePfx || st.extPfx);
  st.qEmpty = false;
  st.inVar = 0;
  st.prev = "";
  st.empty = false;
  return hitSlot(st, dg);
}
function stepEscSlot(st, s, i, inD, dg) {
  const c = s[i];
  st.esc = false;
  if (c === "\r" && s[i + 1] === "\n") {
    st.skipLf = true;
    return 2;
  }
  if (c === "\n") return 2;
  if (inD && c !== '"' && c !== "\\" && c !== "$" && c !== "`" && feedWordChar(st, "\\", 2, dg)) return 1;
  return feedWordChar(st, c, 2, dg) ? 1 : !inD && (c === "'" || c === '"') ? 2 : 0;
}
function scanMixed(s, dg, lastBd, lastBg, lastDot, lastGlob, lastEb, monotone) {
  let slotU = mkSlot();
  let slotS = null;
  let slotD = null;
  let amb = false;
  const hitRes = { hit: true, desynced: false };
  const hitGlueExp = (st, i) => st.paramD === 0 && hasMixed(st) && (isAfterGrp(st) || st.grpAfter) && (i < lastDot || dg && i < lastGlob);
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    let exitingS = null;
    let exitingD = null;
    let enteringS = null;
    let enteringD = null;
    if (slotS) {
      if (c === "'") {
        exitingS = slotS;
        slotS = null;
      } else {
        if (!monotone && c === "$" && s[i + 1] === "(") amb = true;
        if (feedWordChar(slotS, c, 2, dg)) return hitRes;
      }
    }
    if (slotD) {
      if (slotD.esc) {
        const er = stepEscSlot(slotD, s, i, true, dg);
        if (er === 1) return hitRes;
        if (er === 2) amb = true;
      } else if (slotD.skipLf && c === "\n") slotD.skipLf = false;
      else if (c === "\\") {
        if (isAtSeg(slotD, 1)) slotD.dotAfterQ = true;
        slotD.esc = true;
      } else if (c === '"') {
        exitingD = slotD;
        slotD = null;
      } else {
        if (c === "$" || c === "`") slotD.sawDollar = true;
        if (c === "`" || c === "$" && (s[i + 1] === "(" || s[i + 1] === "{")) {
          if (c === "`" || s[i + 1] === "(") {
            if (isAtSeg(slotD, 1)) slotD.qSeg = true;
            if (hitGlueExp(slotD, i)) return hitRes;
          }
          if (markNestedInD(slotD, i, lastBd, lastBg, dg)) return hitRes;
          if (!monotone) {
            const end = c === "$" ? skipSimpleParam(s, i + 1) : -1;
            if (end >= 0) {
              if (applySimpleParam(slotD, s, i, end, dg, true, lastEb)) return hitRes;
              i = end - 1;
              continue;
            }
            amb = true;
          }
        }
        if (feedWordChar(slotD, c, 1, dg)) return hitRes;
      }
    }
    if (slotU) {
      if (slotU.inCmt) {
        if (c === "\n") {
          slotU.inCmt = false;
          slotU.cmdPos = true;
        }
      } else if (slotU.esc) {
        const er = stepEscSlot(slotU, s, i, false, dg);
        if (er === 1) return hitRes;
        if (er === 2) amb = true;
      } else if (slotU.skipLf && c === "\n") slotU.skipLf = false;
      else if (c === "\\") {
        if (isAtSeg(slotU, 0)) slotU.dotAfterQ = true;
        slotU.esc = true;
      } else if (c === "'") {
        enteringS = enterQ(slotU);
        slotU = null;
      } else if (c === '"') {
        enteringD = enterQ(slotU);
        slotU = null;
      } else {
        if (slotU.subD > 0) {
          if (c === "#" && (i === 0 || isBashWs(s, i - 1) || s[i - 1] === ";" || s[i - 1] === "&" || s[i - 1] === "|" || s[i - 1] === "(")) {
            slotU.inCmt = true;
            continue;
          }
          stepCaseSub(slotU, s, i);
        }
        if ((c === "`" || c === "$" && s[i + 1] === "(") && hitGlueExp(slotU, i)) return hitRes;
        if (!monotone) {
          if (c === "#" || c === "<" && s[i + 1] === "<" && s[i + 2] !== "<" || c === "$" && (s[i + 1] === "'" || s[i + 1] === "(")) amb = true;
          else if (c === "$" && s[i + 1] === "{") {
            const end = skipSimpleParam(s, i + 1);
            if (end >= 0) {
              if (applySimpleParam(slotU, s, i, end, dg, false, lastEb)) return hitRes;
              i = end - 1;
              continue;
            }
            amb = true;
          }
        }
        if (isSlotSep(s, i, c, slotU, dg)) {
          if (c === "`") amb = true;
          if (hitSlot(slotU, dg)) return hitRes;
          slotU = mkSlot();
        } else {
          if (c === "`") amb = true;
          if (feedWordChar(slotU, c, 0, dg)) return hitRes;
        }
      }
    }
    if (enteringS) slotS = enteringS;
    if (enteringD) slotD = enteringD;
    const exited = exitingS || exitingD;
    if (exited) {
      const closeExp = i > 0 && isCloseExp(s[i - 1]);
      const keepSeg = exited.dotAfterQ || exited.inVar === 2 || exited.qSeg && (exited.qEmpty || exited.sawDollar || closeExp) || monotone && !exited.sawDollar && closeExp;
      exited.dotAfterQ = keepSeg;
      exited.grpAfter = keepSeg && exited.qGrp;
      exited.qSeg = false;
      exited.qGrp = false;
      exited.qEmpty = false;
      exited.sawDollar = false;
      exited.inVar = 0;
      if (!slotU) slotU = exited;
      else {
        mergeSlot(slotU, exited);
        if (hitSlot(slotU, dg)) return hitRes;
      }
    }
    if (monotone && (c === "\n" || c === "\r") && (slotS && (slotS.subD > 0 || slotS.inBt) || slotD && (slotD.subD > 0 || slotD.inBt))) {
      if (!slotU) slotU = mkSlot();
      for (const qs of [slotS, slotD]) if (qs && (qs.subD > 0 || qs.inBt)) {
        slotU.hasDot ||= qs.hasDot;
        slotU.hasGlobStart ||= qs.hasGlobStart;
        slotU.subD = Math.max(slotU.subD, qs.subD);
        slotU.inBt ||= qs.inBt;
        slotU.caseD = Math.max(slotU.caseD, qs.caseD);
        if (qs.caseSubD > 0) slotU.caseSubD = slotU.caseSubD > 0 ? Math.min(slotU.caseSubD, qs.caseSubD) : qs.caseSubD;
        slotU.cmdPos ||= qs.cmdPos;
        slotU.waitIn ||= qs.waitIn;
        qs.subD = 0;
        qs.inBt = false;
      }
    } else if (monotone && !slotU) {
      if (isBashWs(s, i) || c === ";" || c === "&" || c === "|" || c === "<" || c === ">" || c === "`" || c === "(" || c === ")") slotU = mkSlot();
      else if ((c === '"' || c === "'") && (i > 0 && isCloseExp(s[i - 1]) || (c === '"' ? !enteringD && !exitingD : !enteringS && !exitingS))) {
        slotU = mkSlot();
        slotU.dotAfterQ = true;
      }
    }
  }
  return { hit: hitSlot(slotU, dg) || monotone && (hitSlot(slotS, dg) || hitSlot(slotD, dg)), desynced: Boolean(slotS || slotD || amb) };
}
function hasMixedQuotedGlobDelims(cmd, dotglob = false) {
  if (typeof cmd !== "string" || !/[[\]{}(]/.test(cmd) || !/["'\\]/.test(cmd)) return false;
  const lastBd = Math.max(cmd.lastIndexOf("}."), cmd.lastIndexOf('}".'), cmd.lastIndexOf("}'."), cmd.lastIndexOf("}\\."));
  const lastBg = dotglob ? Math.max(cmd.lastIndexOf("}?"), cmd.lastIndexOf("}*"), cmd.lastIndexOf("}[")) : -1;
  const lastDot = cmd.lastIndexOf(".");
  const lastGlob = dotglob ? Math.max(cmd.lastIndexOf("?"), cmd.lastIndexOf("*"), cmd.lastIndexOf("["), cmd.lastIndexOf("(")) : -1;
  const lastEb = Math.max(cmd.lastIndexOf("{,"), cmd.lastIndexOf(",}"), cmd.lastIndexOf(",,"), cmd.lastIndexOf('{""'), cmd.lastIndexOf("{''"), cmd.lastIndexOf(',""'), cmd.lastIndexOf(",''"));
  const first = scanMixed(cmd, dotglob, lastBd, lastBg, lastDot, lastGlob, lastEb, false);
  return first.hit || first.desynced && scanMixed(cmd, dotglob, lastBd, lastBg, lastDot, lastGlob, lastEb, true).hit;
}

// packages/hook-engine/lib/gitattributes-glob.mjs
var GITATTRIBUTES_PATH_RE = /(^|[/\\])(\.(adlc|booster)([/\\]|$)|\.gitattributes$)/i;
var GITATTRIBUTES_SHELL_RE = /(^|[\s=;,"'/\\$.()[\]{}])\.gitattributes(?=$|[\s=;,"'/\\$.()[\]{}])/i;
var GITATTR_TARGET = ".gitattributes";
var TRUST_ROOT_GLOB_TARGETS = [
  ".adlc",
  ".booster",
  ".master-key",
  ".auth-key",
  ".adlc-secrets",
  ".adlc-runtime-secrets",
  ".session-secret",
  ".store.json",
  ".env.local"
];
var GITATTR_STEP_LIMIT = 4096;
var TOTAL_GLOB_STEP_LIMIT = 32768;
var BARE_DOT_WILDCARDS = /* @__PURE__ */ new Set([".*", ".?", ".?*", ".??*"]);
var SAFE_QUOTED_BARE_DOT_BINS = /* @__PURE__ */ new Set(["echo", "printf", "grep", "rg", "node"]);
var SAFE_NODE_TEST_FLAG_RE = /^--test-(?:(?:skip|name)-pattern=|(?:concurrency|timeout)=\d+$|(?:only|force-exit)$)/;
var NESTED_SH_RE = /(?:^|[\s;&|()/`$\\])(?:(?:r?ba|z|da|k|a)?sh|eval|source)\b|\bprintf[ \t]+-[^-=\s]*v|\$\{?(?:BASH|SHELL|0)\b|(?:^|[\s;&|()`])\.(?=\s)|(?:^|[\s;&|()`])\.\.?\/[^\s;&|()`/]*[*?[\]{}@+!]|(?:^|[\s;&|()`/])(?:(?:usr\/(?:local\/)?)?b[i*?[\]{}]|[*?[\]{}])[^\s;&|()`/]*\/[^\s;&|()`/]*[*?[\]{}@+!]|\/proc\/[^\s;&|()`/]+\/exe\b/;
var DOTGLOB_RE = /\b(?:dotglob|GLOBIGNORE)\b/;
var JOIN_BINS = /* @__PURE__ */ new Set(["eval", "echo", "printf"]);
var JOIN_EXEC_RE = /(?:^|[\s;&|()/`$\\])(?:printf|echo)\b/;
var isId0 = (c) => c >= 65 && c <= 90 || c >= 97 && c <= 122 || c === 95;
var isId = (c) => isId0(c) || c >= 48 && c <= 57;
var isSpV = (c) => c >= 48 && c <= 57 || c === 64 || c === 42 || c === 63 || c === 33 || c === 35 || c === 45 || c === 36;
var isSep0 = (c) => c === 32 || c === 9 || c === 10 || c === 13 || c === 59 || c === 38 || c === 60 || c === 62;
var isExtC = (c) => c === 64 || c === 63 || c === 42 || c === 43 || c === 33;
var isKwE = (c) => !c || isSep0(c) || c === 124 || c === 40 || c === 41 || c === 123 || c === 125;
function scanExp(x, mode = 0, resetNl = 0) {
  const n = x.length;
  const out = [];
  const parts = mode >= 2 ? [] : null;
  const sM = [];
  const sL = [];
  let topQ = 0;
  let inCmt = false;
  let seg = 0;
  let extD = 0;
  let hit = false;
  const hasRb = x.includes("}");
  const hasRp = x.includes(")");
  const hasBt = x.indexOf("`") !== x.lastIndexOf("`");
  const flush = (end) => {
    if (!parts && end > seg) out.push(seg, end);
  };
  for (let i = 0; i < n; i += 1) {
    const cc = x.charCodeAt(i);
    const sp = sM.length - 1;
    const nl = cc === 10 || cc === 13;
    if (resetNl === 2 && nl && parts) {
      sM.length = 0;
      sL.length = 0;
      topQ = 0;
      extD = 0;
      inCmt = false;
      if (i > seg) parts.push(x.slice(seg, i));
      seg = i + 1;
      continue;
    }
    if (inCmt) {
      if (nl) inCmt = false;
      continue;
    }
    if (sp >= 0 && (sM[sp] & 3) === 2) {
      if (resetNl && nl) {
        sM.pop();
        sL.pop();
        if (parts) {
          if (i > seg) parts.push(x.slice(seg, i));
          seg = i + 1;
        }
      } else if (cc === 92 && i + 1 < n) i += 1;
      else if (cc === 96) {
        if (!parts) {
          out.length = sL[sp];
          seg = i + 1;
          hit = true;
        }
        sM.pop();
        sL.pop();
      }
      continue;
    }
    if (sp < 0) {
      if (parts && (mode === 2 ? topQ === 0 && (isSep0(cc) || extD === 0 && (cc === 124 || cc === 41 || cc === 40 && !(i > 0 && isExtC(x.charCodeAt(i - 1))))) : cc === 47 || mode === 4 && cc === 92)) {
        if (i > seg) parts.push(x.slice(seg, i));
        seg = i + 1;
        if (resetNl && nl) {
          topQ = 0;
          extD = 0;
        }
        continue;
      }
      if (mode === 2 && topQ === 0) {
        if (cc === 40 && (extD > 0 || i > 0 && isExtC(x.charCodeAt(i - 1)))) extD += 1;
        else if (cc === 41 && extD > 0) extD -= 1;
      }
      if (resetNl && nl) {
        topQ = 0;
        extD = 0;
        continue;
      }
    }
    const q = sp >= 0 ? sM[sp] >> 2 & 3 : topQ;
    if (q === 1) {
      if (cc === 39) {
        if (sp >= 0) sM[sp] &= ~12;
        else topQ = 0;
      }
      continue;
    }
    if (cc === 92 && i + 1 < n && (sp >= 0 || !(resetNl && (x.charCodeAt(i + 1) === 10 || x.charCodeAt(i + 1) === 13)))) {
      if (sp >= 0 && (sM[sp] & 3) === 0 && sM[sp] < 64) sM[sp] &= 15;
      i += 1;
      continue;
    }
    if (sp >= 0 && (sM[sp] & 3) === 0 && sM[sp] >= 16) {
      const st = sM[sp] >> 4;
      if (st === 1 && cc !== 125) {
        sM[sp] = sM[sp] & 15 | (isId(cc) ? 3 : isSpV(cc) ? 2 : 0) << 4;
        continue;
      }
      if (st === 3 && isId(cc)) continue;
      if (st === 3 && cc === 91) {
        sM[sp] = sM[sp] & 15 | 80;
        continue;
      }
      if (st >= 5) {
        if (q === 0) {
          if (cc === 91 && st < 1024) {
            sM[sp] += 16;
            continue;
          }
          if (cc === 93) {
            sM[sp] = sM[sp] & 15 | (st > 5 ? st - 1 : 2) << 4;
            continue;
          }
        }
      } else if (st === 4) {
        if (q === 0 && cc === 47) {
          sM[sp] &= 15;
          out.length = sL[sp];
          sL[sp] = -1;
          seg = i + 1;
          hit = true;
          continue;
        }
      } else {
        sM[sp] &= 15;
        const ex = mode < 0;
        if (ex && cc === 47) {
          sM[sp] |= 64;
          if (x.charCodeAt(i + 1) === 47) i += 1;
          continue;
        }
        const nc = x.charCodeAt(i + 1);
        if (cc === 58 && (nc === 45 || nc === 61 || ex && nc === 43) || cc === 45 || cc === 61 || ex && cc === 43) {
          out.length = sL[sp];
          sL[sp] = -1;
          if (cc === 58) i += 1;
          seg = i + 1;
          hit = true;
          continue;
        }
      }
    }
    if (sp >= 0 && q === 0 && cc === 35 && (sM[sp] & 3) === 1 && (i === 0 || isSep0(x.charCodeAt(i - 1)) || x.charCodeAt(i - 1) === 124 || x.charCodeAt(i - 1) === 40 || x.charCodeAt(i - 1) === 41)) {
      inCmt = true;
      continue;
    }
    if (cc === 39 && q === 0 || cc === 34) {
      const nq = cc === 39 ? 1 : q === 2 ? 0 : 2;
      if (sp >= 0) sM[sp] = sM[sp] & ~12 | nq << 2;
      else topQ = nq;
      continue;
    }
    if (cc === 96 && hasBt) {
      flush(i);
      sM.push(2);
      sL.push(out.length);
      if (!parts) seg = i;
      continue;
    }
    if (cc === 36) {
      const nc = x.charCodeAt(i + 1);
      if (nc === 123 && hasRb || nc === 40 && hasRp) {
        flush(i);
        sM.push(nc === 123 ? mode === 1 || mode < 0 ? 16 : 0 : 17);
        sL.push(out.length);
        if (!parts) seg = i;
        i += 1;
        continue;
      }
      if (sp < 0 && !parts && (isId0(nc) || isSpV(nc))) {
        flush(i);
        i += 1;
        if (isId0(nc)) while (i + 1 < n && isId(x.charCodeAt(i + 1))) i += 1;
        seg = i + 1;
        hit = true;
        continue;
      }
    }
    if (sp >= 0 && q === 0) {
      const cl = sM[sp] & 3;
      if (cl === 1 && cc === 40) {
        sM.push(17);
        sL.push(-1);
      } else if (cl === 1 && cc === 41 && sM[sp] >= 64) sM[sp] |= 16;
      else if (cl === 0 && cc === 125 || cl === 1 && cc === 41) {
        if (!parts) {
          if (sL[sp] >= 0) out.length = sL[sp];
          else flush(i);
          seg = i + 1;
          hit = true;
        }
        sM.pop();
        sL.pop();
      } else if (cl === 1) {
        if (cc === 59 || cc === 38 || cc === 124 || nl || cc === 123) sM[sp] |= 16;
        else if (cc !== 32 && cc !== 9 && isKwE(x.charCodeAt(i - 1))) {
          if (sM[sp] & 16 && x.startsWith("case", i) && isKwE(x.charCodeAt(i + 4))) sM[sp] = sM[sp] + 64 & ~16 | 32;
          else if (sM[sp] & 32 && x.startsWith("in", i) && isKwE(x.charCodeAt(i + 2))) sM[sp] = sM[sp] & ~32 | 16;
          else if (sM[sp] & 16 && sM[sp] >= 64 && x.startsWith("esac", i) && isKwE(x.charCodeAt(i + 4))) sM[sp] -= 64;
          else if (!(sM[sp] & 16 && (x.startsWith("then", i) && isKwE(x.charCodeAt(i + 4)) || x.startsWith("else", i) && isKwE(x.charCodeAt(i + 4)) || x.startsWith("elif", i) && isKwE(x.charCodeAt(i + 4)) || x.startsWith("do", i) && isKwE(x.charCodeAt(i + 2)) || cc === 33 && isKwE(x.charCodeAt(i + 1)))) && !isKwE(cc)) sM[sp] &= ~16;
        }
      }
    }
  }
  if (parts) {
    if (seg < n) parts.push(x.slice(seg));
    return parts;
  }
  if (!hit) return x;
  let r = "";
  for (let k = 0; k < out.length; k += 2) r += x.slice(out[k], out[k + 1]);
  return seg < n ? r + x.slice(seg) : r;
}
var stripVarSegs = (x, def = 0) => !x.includes("$") && !x.includes("`") ? x : scanExp(x, def);
var isBareDotWord = (s) => {
  if (BARE_DOT_WILDCARDS.has(s.replace(/\*+/g, "*"))) return true;
  const eq = s.indexOf("=");
  return eq > 0 && BARE_DOT_WILDCARDS.has(s.slice(eq + 1).replace(/\*+/g, "*"));
};
function isSafeBareDotCommand(cmd) {
  if (typeof cmd !== "string" || !cmd || /[\x00-\x08\x0a-\x1f\x7f]/.test(cmd)) return false;
  const words = [];
  let inS = false;
  let inD = false;
  let inWord = false;
  let text = "";
  let hadQuote = false;
  let unqGlob = false;
  const flush = () => {
    if (inWord) {
      words.push({ text, hadQuote, unqGlob });
      inWord = false;
      text = "";
      hadQuote = false;
      unqGlob = false;
    }
  };
  for (let i = 0; i < cmd.length; i += 1) {
    const c = cmd[i];
    if (inS) {
      if (c === "'") inS = false;
      else text += c;
      continue;
    }
    if (c === "\\" || c === "`" || c === "$" || c === "!") return false;
    if (inD) {
      if (c === '"') inD = false;
      else text += c;
      continue;
    }
    if (c === " " || c === "	") {
      flush();
      continue;
    }
    if ("#(){};&|<>~".includes(c)) return false;
    inWord = true;
    if (c === "'" || c === '"') {
      if (c === "'") inS = true;
      else inD = true;
      hadQuote = true;
      continue;
    }
    if (c === "*" || c === "?") unqGlob = true;
    text += c;
  }
  if (inS || inD) return false;
  flush();
  if (words.length < 2 || words[0].hadQuote) return false;
  const [w0, ...args] = words;
  if (w0.text === "ls") return args.every((w) => !w.text.includes("/") && (!w.text.includes("=") || w.text.startsWith("--") && !/[*?]/.test(w.text.slice(w.text.indexOf("=") + 1))));
  if (!SAFE_QUOTED_BARE_DOT_BINS.has(w0.text) || args.some((w) => w.unqGlob && isBareDotWord(w.text))) return false;
  if (w0.text === "printf") return !args.some((w) => /^-[^-=]*v/.test(w.text));
  if (w0.text === "grep") return !args.some((w) => /^--(?:file(?:=|$)|dev|der|di|rec|exclude-f)|^-[^-=]*[fDRrd]/.test(w.text));
  if (w0.text === "rg") return !args.some((w) => /^--(?:pre(?:$|[=-])|ho|se|fo|iglob|ignore-file|hi|un|no-ignore|glob|type-add|file(?:s-from)?(?:=|$))|^-[^-=]*[fzL.ug]/.test(w.text));
  if (w0.text === "node") {
    if (args[0].hadQuote || args[0].text !== "--test") return false;
    let exp = 0;
    for (let i = 1; i < args.length; i += 1) {
      const t = args[i].text;
      if (exp) {
        if (exp === 2 && !/^\d+$/.test(t)) return false;
        exp = 0;
        continue;
      }
      if (!t.startsWith("-")) {
        if (isBareDotWord(t)) return false;
        continue;
      }
      exp = t === "--test-skip-pattern" || t === "--test-name-pattern" ? 1 : t === "--test-concurrency" || t === "--test-timeout" ? 2 : 0;
      if (!exp && !SAFE_NODE_TEST_FLAG_RE.test(t)) return false;
    }
    return exp === 0;
  }
  return true;
}
function parseGlobBracket(pat, start) {
  let i = start + 1;
  let neg = false;
  if (i < pat.length && (pat[i] === "!" || pat[i] === "^")) {
    neg = true;
    i += 1;
  }
  const exact = /* @__PURE__ */ new Set();
  const fold = /* @__PURE__ */ new Set();
  const ranges = [];
  const first = i;
  let exotic = false;
  while (i < pat.length) {
    if (pat[i] === "]" && i > first) {
      if (pat.slice(first, i).includes("{") && hasExpandableBrace(pat.slice(first))) return { failClosed: true, nextIdx: i + 1 };
      if (exotic) return { fn: () => true, nextIdx: i + 1 };
      return {
        fn: (ch) => neg ? !(exact.has(ch) || ranges.some(([lo, hi]) => ch >= lo && ch <= hi && !(lo >= "A" && lo <= "Z" && hi >= "a" && hi <= "z"))) : exact.has(ch) || fold.has(ch) || ranges.some(([lo, hi, loL, hiL]) => ch >= lo && ch <= hi || ch >= loL && ch <= hiL),
        nextIdx: i + 1
      };
    }
    if (pat[i] === "\\") return { failClosed: true, nextIdx: pat.length };
    const d = pat[i + 1];
    if (pat[i] === "[" && (d === ":" || d === "=" || d === ".")) {
      const close = pat.indexOf(`${d}]`, i + 2);
      if (close <= i + 2 || pat.slice(i + 2, close).includes("]")) return { failClosed: true, nextIdx: pat.length };
      exotic = true;
      i = close + 2;
      continue;
    }
    if (i + 2 < pat.length && d === "-" && pat[i + 2] !== "]") {
      const lo = pat[i];
      const hi = pat[i + 2];
      if (hi === "\\" || hi === "[" && (pat[i + 3] === ":" || pat[i + 3] === "=" || pat[i + 3] === ".")) return { failClosed: true, nextIdx: pat.length };
      ranges.push([lo, hi, lo.toLowerCase(), hi.toLowerCase()]);
      i += 3;
      continue;
    }
    exact.add(pat[i]);
    fold.add(pat[i].toLowerCase());
    i += 1;
  }
  return exotic || hasExpandableBrace(pat.slice(start)) ? { failClosed: true, nextIdx: pat.length } : null;
}
function stepGlobPattern(target, pat, initMask, depth, memo, budget) {
  const fullMask = (1 << target.length + 1) - 1;
  if (budget.exhausted) return fullMask;
  if (initMask === 0) return 0;
  if (depth > 8) {
    budget.exhausted = true;
    return fullMask;
  }
  const memoKey = `${pat}\0${initMask}`;
  const cached = memo.get(memoKey);
  if (cached !== void 0) return cached;
  if (++budget.steps > budget.limit) {
    budget.exhausted = true;
    return fullMask;
  }
  let mask = initMask;
  for (let i = 0; i < pat.length && mask !== 0 && !budget.exhausted; ) {
    if (++budget.steps > budget.limit) {
      budget.exhausted = true;
      return fullMask;
    }
    const ch = pat[i];
    if ((ch === "@" || ch === "?" || ch === "+" || ch === "*" || ch === "!") && pat[i + 1] === "(") {
      const close = findMatchingGroup(pat, i + 1, "(", ")", true);
      if (close < 0 && pat.indexOf(")", i + 2) >= 0) {
        budget.exhausted = true;
        return fullMask;
      }
      if (close > i + 1) {
        const body = pat.slice(i + 2, close);
        if (body.includes("{") && hasExpandableBrace(pat.slice(i + 2)) || /\[[:.=]/.test(body) || body.includes("\\") || ch === "!" && (body.includes("!(") || /[A-Z]/.test(body))) {
          budget.exhausted = true;
          return fullMask;
        }
        const alts = [...new Set(splitTopLevelGroup(body, "|", true))];
        const stepUnion = (m) => {
          let acc = 0;
          for (const a of alts) {
            if (++budget.steps > budget.limit) {
              budget.exhausted = true;
              return fullMask;
            }
            acc |= stepGlobPattern(target, a, m, depth + 1, memo, budget);
            if (budget.exhausted) return fullMask;
          }
          return acc;
        };
        if (ch === "@") {
          mask = stepUnion(mask);
          if (budget.exhausted) return fullMask;
        } else if (ch === "?") {
          mask |= stepUnion(mask);
          if (budget.exhausted) return fullMask;
        } else if (ch === "+" || ch === "*") {
          let total = ch === "*" ? mask : 0;
          let frontier = stepUnion(mask);
          if (budget.exhausted) return fullMask;
          total |= frontier;
          while (frontier !== 0 && !budget.exhausted) {
            const nxt = stepUnion(frontier) & ~total;
            if (budget.exhausted) return fullMask;
            total |= nxt;
            frontier = nxt;
          }
          mask = total;
        } else {
          let next2 = 0;
          for (let pos = 0; pos <= target.length && !budget.exhausted; pos += 1) {
            if ((mask & 1 << pos) === 0) continue;
            const matched = stepUnion(1 << pos);
            if (budget.exhausted) return fullMask;
            for (let end = pos; end <= target.length; end += 1) if ((matched & 1 << end) === 0) next2 |= 1 << end;
          }
          mask = next2;
        }
        i = close + 1;
        continue;
      }
    }
    if (ch === "{") {
      const close = findMatchingGroup(pat, i, "{", "}", false);
      if (close > i) {
        const inner = pat.slice(i + 1, close);
        if (/[[\]()]/.test(inner) && (inner.includes(",") || inner.includes("..")) || inner.includes("{") && pat.indexOf("}", close + 1) >= 0) {
          budget.exhausted = true;
          return fullMask;
        }
        const alts = splitTopLevelGroup(inner, ",", false);
        if (alts.length > 1) {
          let next2 = 0;
          for (const a of new Set(alts)) {
            if (++budget.steps > budget.limit) {
              budget.exhausted = true;
              return fullMask;
            }
            next2 |= stepGlobPattern(target, a, mask, depth + 1, memo, budget);
            if (budget.exhausted) return fullMask;
          }
          mask = next2;
          i = close + 1;
          continue;
        }
        const rm = /^([A-Za-z])\.\.([A-Za-z])(?:\.\.([+-]?\d+))?$/.exec(inner);
        if (rm) {
          const a = rm[1].charCodeAt(0);
          const b = rm[2].charCodeAt(0);
          const rawStep = rm[3] !== void 0 ? Math.abs(parseInt(rm[3], 10)) : 1;
          const mag = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : 1;
          const step = a <= b ? mag : -mag;
          const chars = /* @__PURE__ */ new Set();
          for (let c = a; step > 0 ? c <= b : c >= b; c += step) chars.add(String.fromCharCode(c).toLowerCase());
          let next2 = 0;
          for (let pos = 0; pos < target.length; pos += 1) if ((mask & 1 << pos) !== 0 && chars.has(target[pos])) next2 |= 1 << pos + 1;
          mask = next2;
          i = close + 1;
          continue;
        }
      }
      if (hasExpandableBrace(pat.slice(i))) {
        budget.exhausted = true;
        return fullMask;
      }
    }
    if (ch === "*") {
      mask = fullMask + 1 - (mask & -mask) & fullMask;
      i += 1;
      continue;
    }
    if (ch === "?") {
      mask = mask << 1 & fullMask;
      i += 1;
      continue;
    }
    if (ch === "[") {
      const parsed = parseGlobBracket(pat, i);
      if (parsed) {
        if (parsed.failClosed) {
          budget.exhausted = true;
          return fullMask;
        }
        let next2 = 0;
        for (let pos = 0; pos < target.length; pos += 1) if ((mask & 1 << pos) !== 0 && parsed.fn(target[pos])) next2 |= 1 << pos + 1;
        if ((budget.steps += parsed.nextIdx - i - 1) > budget.limit) {
          budget.exhausted = true;
          return fullMask;
        }
        mask = next2;
        i = parsed.nextIdx;
        continue;
      }
    }
    const chL = ch.toLowerCase();
    let next = 0;
    for (let pos = 0; pos < target.length; pos += 1) if ((mask & 1 << pos) !== 0 && target[pos] === chL) next |= 1 << pos + 1;
    mask = next;
    i += 1;
  }
  if (budget.exhausted) return fullMask;
  memo.set(memoKey, mask);
  return mask;
}
var hasExplicitDotAnchor = (normBase, dotglob = false) => normBase.startsWith(".") || /[{,(|]\./.test(normBase) || /^\[\.\]|\[:punct:\]|^\[\[[=.]/.test(normBase) || normBase.startsWith("{") && /[{,],|,[}]/.test(normBase) && normBase.includes(".") || /^[?*!@+]\(/.test(normBase) && normBase.includes(".") || dotglob && (/^[?*[]|^[?*!@+]\(/.test(normBase) || normBase.startsWith("{") && /[{,][.?*[{@+!]|,[}]|[{,],/.test(normBase));
function matchesGlobTargets(targets, rawBase, { allowBareWildcard = false, dotglob = false, totalBudget = null } = {}) {
  if (!rawBase) return false;
  const normBase = rawBase.replace(/\*+/g, "*");
  if (!/[*?[\]{}@+!]/.test(normBase)) return targets.includes(normBase.toLowerCase());
  if (!hasExplicitDotAnchor(normBase, dotglob) || allowBareWildcard && BARE_DOT_WILDCARDS.has(normBase)) return false;
  if (normBase.length > 256) return true;
  for (const target of targets) {
    const rem = totalBudget ? Math.max(0, totalBudget.limit - totalBudget.steps) : GITATTR_STEP_LIMIT;
    const budget = { steps: 0, limit: Math.min(GITATTR_STEP_LIMIT, rem), exhausted: false };
    const mask = stepGlobPattern(target, normBase, 1, 0, /* @__PURE__ */ new Map(), budget);
    if (totalBudget && budget.steps > 16) totalBudget.steps += budget.steps;
    if (budget.exhausted || (mask & 1 << target.length) !== 0) return true;
  }
  return false;
}
var isCmdEnd = (c) => c === "\n" || c === "\r" || c === ";" || c === "&" || c === "|" || c === "(" || c === ")" || c === "`";
var isMonoSep = (c) => c === " " || c === "	" || c === "<" || c === ">" || isCmdEnd(c);
var matchGlobBin = (bn) => {
  if (bn.length < 2 || bn.length >= 64 || !/[*?[\]{}@+!]/.test(bn) || /^[*?]+$/.test(bn)) return "";
  for (const t of ["printf", "echo"]) {
    const b = { steps: 0, limit: 256, exhausted: false };
    if ((stepGlobPattern(t, bn, 1, 0, /* @__PURE__ */ new Map(), b) & 1 << t.length) !== 0 || b.exhausted) return t;
  }
  return "";
};
var decodePrintEsc = (t, cutC = false) => (cutC && t.includes("\\c") ? t.replace(/(\\\\)|\\c[\s\S]*$/g, (_, b) => b || "") : t).replace(/\\(\\|[nrt]|x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|(0[0-7]{0,3}|[1-7][0-7]{0,2}))/g, (_, a, x, u, U, o) => a === "\\" ? "\\" : a === "n" ? "\n" : a === "r" ? "\r" : a === "t" ? "	" : ((cp) => cp > 0 && cp <= 1114111 ? String.fromCodePoint(cp) : "")(parseInt(x || u || U || o, o ? 8 : 16)));
var BAD_FMT_ESC = /\\(?![nrt]|x1[bB])/;
var OUT_ESC_RE = /\\(?:[0-7c]|x(?!1[bB])(?:[0-9a-fA-F]|$)|[uU](?:[0-9a-fA-F]|$)|$)/;
var PURE_PR_CMD = /^(?:(?:command|builtin)[ \t]+)?(?:\/(?:[\w.+-]+\/){1,8})?printf(?=[ \t])/;
var PURE_PR_ARGS = /^(?:[ \t]+(?:'[^'$\r\n`]*(?:\$(?![({['"])[^'$\r\n`]*)*'|"[^"`$\\\r\n]*(?:(?:\\(?:[nrtEe]|x1[bB]|\\(?:[nrtEe]|x1[bB]))|\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\}))[^"`$\\\r\n]*)*"|\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})|[\w./:%+=,@-]+))+/;
var PURE_ECHO_TAIL = /^(?:;|&&)[ \t]*echo[ \t]+(?:-n[ \t]+)?(?:"[^"`$\\\r\n]*(?:\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})[^"`$\\\r\n]*)*")$/;
var PURE_PIPE_TAIL = /^(?:[ \t]*\|[ \t]*(?:(?:tr|ls|head|tail|wc|sort|uniq|cut)(?:[ \t]+[\w./:%+=,@-]+)*|cat))+$/;
var isPureBenignPrintf = (s, hasXpg = false) => {
  const t = s.trim();
  if (!t || /[\r\n`]/.test(t)) return false;
  const am = /^(?:(?:local|export|readonly)[ \t]+)?[A-Za-z_]\w*=(?:(")[^"`$\\\r\n]*(?:\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})[^"`$\\\r\n]*)*)?\$\([ \t]*/.exec(t);
  if (am) {
    const pm = PURE_PR_CMD.exec(t.slice(am[0].length));
    if (!pm) return false;
    const p1 = am[0].length + pm[0].length;
    const ar2 = PURE_PR_ARGS.exec(t.slice(p1));
    if (!ar2) return false;
    const cl = (am[1] ? /^[ \t]*\)[^"`$\\\r\n]*(?:\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})[^"`$\\\r\n]*)*"/ : /^[ \t]*\)/).exec(t.slice(p1 + ar2[0].length));
    if (!cl) return false;
    const tail = t.slice(p1 + ar2[0].length + cl[0].length).trim();
    return !tail || !hasXpg && PURE_ECHO_TAIL.test(tail);
  }
  const em = !hasXpg && /^echo[ \t]+(?:-n[ \t]+)?(?:"[^"`$\\\r\n]*(?:\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})[^"`$\\\r\n]*)*\$\([ \t]*)/.exec(t);
  if (em) {
    const pm = PURE_PR_CMD.exec(t.slice(em[0].length));
    if (!pm) return false;
    const p1 = em[0].length + pm[0].length;
    const ar2 = PURE_PR_ARGS.exec(t.slice(p1));
    return Boolean(ar2 && /^[ \t]*\)[^"`$\\\r\n]*(?:\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})[^"`$\\\r\n]*)*"$/.test(t.slice(p1 + ar2[0].length)));
  }
  const vm = PURE_PR_CMD.exec(t);
  if (!vm) return false;
  const r = t.slice(vm[0].length);
  const vn = /^[ \t]+-v[ \t]*[A-Za-z_]\w*(?=[ \t])/.exec(r);
  if (vn) {
    const ar2 = PURE_PR_ARGS.exec(r.slice(vn[0].length));
    if (!ar2) return false;
    const tail = r.slice(vn[0].length + ar2[0].length).trim();
    return !tail || !hasXpg && PURE_ECHO_TAIL.test(tail);
  }
  if (hasXpg || /^[ \t]+-[^-=\s]*v/.test(r)) return false;
  const ar = PURE_PR_ARGS.exec(r);
  if (!ar || /\\(?![nrtEe]|x1[bB])/.test(ar[0].replace(/\\\\/g, ""))) return false;
  const pt = r.slice(ar[0].length);
  return PURE_PIPE_TAIL.test(pt) && !(/[ \t]--(?:f(?!ield)|co)/.test(pt) && pt.split("|").some((seg) => /^[ \t]*(?:wc|sort)[ \t]/.test(seg) && /[ \t]--(?:f(?!ield)|co)/.test(seg)));
};
function monotoneShellWords(s, joins = null, keepContLf = false, synthJoins = null, pBud = null, hasXpg = false, purePr = false) {
  const words = [];
  const fc = Boolean(pBud && !purePr);
  const sOvf = joins ? hasXpg || hasDotOrPosix(s) || DOTGLOB_RE.test(s) || /\\[^nrt\r\n]|[*?[\]{}!]|%(?![%s])|(?:^|[\s;&|()/`$\\])echo[ \t]+(?:-n[ \t]+)?-[^-=\se]*e/.test(s) : false;
  const mk = () => ({ w: "", changed: false, unqGlob: false, cont: false, esc: false, skipLf: false, ev: null, evCh: false, evK: "", evSkip: false });
  const emitEv = (st) => {
    if (!joins || !st?.ev) return;
    if (st.evCh && st.ev.length && (st.evK !== "printf" || st.ev.length < 256)) {
      const j = st.ev.join(" ");
      joins.push(j);
      if (st.evK === "echo" && j.includes("\\") && (hasXpg || st.ev.some((a) => /^-[^-]*e/.test(a)))) (synthJoins ?? joins).push(decodePrintEsc(j, true));
    }
    if (st.evK === "printf" && st.ev.length) {
      const f = st.ev[0];
      const ps = f.split(/(%%|%s)/);
      if (f.includes("\\") && BAD_FMT_ESC.test(f.replace(/\\\\/g, "")) || ps.some((x, k) => !(k & 1) && x.includes("%"))) {
        if (fc) pBud.ovf = true;
      } else {
        for (let k = 0; k < ps.length; k += 2) if (ps[k].includes("\\")) ps[k] = decodePrintEsc(ps[k]);
        let ai = 1;
        let o = "";
        for (let p = 0; ; p += 1) {
          const q = ai;
          if (p && pBud && (pBud.rem -= f.length + 1) < 0) {
            if (fc && sOvf) pBud.ovf = true;
            else o += st.ev.slice(ai).join("");
            break;
          }
          o += ps[0];
          for (let k = 1; k < ps.length; k += 2) o += (ps[k] === "%%" ? "%" : st.ev[ai++] ?? "") + ps[k + 1];
          if (ai === q || ai >= st.ev.length) break;
        }
        if (!pBud?.ovf) {
          if (fc && OUT_ESC_RE.test(o)) pBud.ovf = true;
          else (synthJoins ?? joins).push(o);
        }
      }
    }
    st.ev = null;
    st.evCh = false;
    st.evK = "";
    st.evSkip = false;
  };
  const finWord = (st, sep5 = "") => {
    if (!st) return;
    if (st.w || st.changed) {
      if (st.w) words.push({ w: st.w, changed: st.changed, unqGlob: st.unqGlob });
      const isFd = joins && (sep5 === "<" || sep5 === ">") && /^(?:\d+|\{[A-Za-z_]\w*\})$/.test(st.w);
      if (joins && st.evSkip) st.evSkip = false;
      else if (joins && st.ev) {
        if (!isFd) {
          if (st.ev.length === 0 && st.evK === "printf" && st.w.startsWith("-v")) {
            if (st.w === "-v") st.evSkip = true;
          } else if (!(st.ev.length === 0 && st.w === "--" && (st.evK === "eval" || st.evK === "printf")) && (st.w || st.evK === "printf")) {
            st.ev.push(st.w);
            if (st.changed) st.evCh = true;
          }
        }
      } else if (joins && !isFd && st.w) {
        const bw = st.w.includes("$") ? stripVarSegs(st.w) : st.w;
        const bn = bw.slice(Math.max(bw.lastIndexOf("/"), bw.lastIndexOf("\\")) + 1);
        const jb = JOIN_BINS.has(bn) ? bn : (st.cont ? /(?:eval|echo|printf)$/.exec(bn)?.[0] : "") || matchGlobBin(bn);
        if (jb) {
          st.ev = [];
          st.evK = jb;
        }
      }
      st.w = "";
      st.changed = false;
      st.unqGlob = false;
      st.cont = false;
    }
    if (sep5 === "<" || sep5 === ">") {
      if (st.ev) st.evSkip = true;
    } else if (!sep5 || isCmdEnd(sep5)) emitEv(st);
  };
  const mono = /[#`]|<<|\\[\r\n]|\$[({"']/.test(s);
  let u = mk();
  let sq = null;
  let dq = null;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    let exS = null;
    let exD = null;
    let enS = null;
    let enD = null;
    if (sq) {
      if (c === "'") {
        exS = sq;
        sq = null;
      } else sq.w += c;
    }
    if (dq) {
      if (dq.esc) {
        dq.esc = false;
        if (c === '"' || c === "\\" || c === "$" || c === "`") dq.w += c;
        else if (c === "\r" && s[i + 1] === "\n") dq.skipLf = true;
        else if (c !== "\n") dq.w += `\\${c}`;
      } else if (dq.skipLf && c === "\n") dq.skipLf = false;
      else if (c === "\\") dq.esc = true;
      else if (c === '"') {
        exD = dq;
        dq = null;
      } else dq.w += c;
    }
    if (u) {
      if (u.esc) {
        u.esc = false;
        u.changed = true;
        if (keepContLf && (c === "\n" || c === "\r")) {
          finWord(u, c);
          if (!u.ev) u = mk();
        } else if (c === "\r" && s[i + 1] === "\n") {
          u.skipLf = true;
          u.cont = true;
        } else if (c === "\n") u.cont = true;
        else u.w += c;
      } else if (u.skipLf && c === "\n") u.skipLf = false;
      else if (c === "\\") u.esc = true;
      else if (c === "'") {
        enS = u;
        enS.changed = true;
        u = null;
      } else if (c === '"') {
        enD = u;
        enD.changed = true;
        u = null;
      } else if (isMonoSep(c)) {
        finWord(u, c === "&" && (s[i - 1] === ">" || s[i - 1] === "<" || s[i + 1] === ">") || c === "|" && s[i - 1] === ">" ? ">" : c);
        if (!u.ev) u = mk();
      } else {
        if (c === "#" && !u.w) emitEv(u);
        if (c === "*" || c === "?" || c === "[" || c === "{") u.unqGlob = true;
        u.w += c;
      }
    }
    if (enS) sq = enS;
    if (enD) dq = enD;
    const ex = exS || exD;
    if (ex) {
      if (!u) u = ex;
      else if (ex.ev && (!u.ev || ex.evK !== "echo" && u.evK === "echo" || ex.evK === "eval" && u.evK !== "eval")) {
        finWord(u);
        u = ex;
      } else finWord(ex);
    }
    if (mono && !u && isMonoSep(c)) u = mk();
  }
  finWord(u);
  finWord(sq);
  finWord(dq);
  return words;
}
function unescapeNestedAnsiC(s) {
  let out = "";
  let i = 0;
  let hit = false;
  while (i < s.length) {
    const idx = s.indexOf("\\$'", i);
    if (idx < 0) {
      out += s.slice(i);
      break;
    }
    out += `${s.slice(i, idx)}$'`;
    hit = true;
    i = idx + 3;
    while (i < s.length) {
      if (s[i] === "\\" && i + 1 < s.length) {
        out += s[i + 1] === "\\" ? "\\" : s.slice(i, i + 2);
        i += 2;
        continue;
      }
      out += s[i];
      i += 1;
      if (s[i - 1] === "'") break;
    }
  }
  return hit ? out : s;
}
var stripShellEsc = (s) => s.replace(/\\\r?\n|\\([\s\S])/g, "$1").replace(/["']/g, "");
var testEscView = (re, e) => re.test(e) || e.includes("$") && re.test(stripVarSegs(e));
var matchShellRe = (re, s, contRe = null) => {
  if (re.test(s)) return true;
  const e = stripShellEsc(s);
  if (testEscView(re, e)) return true;
  return (s.includes("\\\n") || s.includes("\\\r\n")) && (contRe && contRe.test(e) || testEscView(re, s.replace(/\\([\s\S])/g, "$1").replace(/["']/g, "")));
};
var hasDotOrPosix = (s) => s.includes(".") || /\[[:.=]/.test(s);
var isOverflowDotThreat = (cand, dotglob) => hasDotOrPosix(cand) || dotglob && /[*?[@+!]/.test(cand);
function prepareShellSources(cmd) {
  if (hasAmbiguousAnsiC(cmd)) return { srcs: [], nestOverflow: true, dotglob: false };
  const dec0 = decodeBashAnsiCQuotes(cmd);
  const srcs = [];
  const seenSrc = /* @__PURE__ */ new Set();
  const queue = [];
  let charBudget = Math.min(2097152, Math.max(16384, cmd.length * 8));
  let nestOverflow = false;
  const pBud = { rem: Math.min(131072, Math.max(8192, cmd.length)), ovf: false };
  let xpg = matchShellRe(/\bxpg_echo\b/, cmd, /xpg_echo\b/);
  const purePr = isPureBenignPrintf(cmd, xpg);
  const enqueue = (s, depth, fromAnsiC) => {
    if (!s || seenSrc.has(s)) return false;
    if (depth > 0 && s.length > charBudget) {
      if (hasDotOrPosix(s) || s.includes("$'") || s.includes("\\$'") || DOTGLOB_RE.test(s)) nestOverflow = true;
      return false;
    }
    seenSrc.add(s);
    if (depth > 0) charBudget -= s.length;
    const entry = { s, depth, fromAnsiC, toks: null, mwords: null };
    srcs.push(entry);
    queue.push(entry);
    return true;
  };
  const tryDecode = (t, depth) => {
    if (hasAmbiguousAnsiC(t)) {
      nestOverflow = true;
      return;
    }
    const td = decodeBashAnsiCQuotes(t);
    if (td !== t) enqueue(td, depth, true);
    if (t.includes("\\$'")) {
      const u = unescapeNestedAnsiC(t);
      if (hasAmbiguousAnsiC(u)) {
        nestOverflow = true;
        return;
      }
      const ud = decodeBashAnsiCQuotes(u);
      if (ud !== u) enqueue(ud, depth, true);
    }
  };
  enqueue(cmd, 0, false);
  if (dec0 !== cmd) enqueue(dec0, 0, true);
  for (let qi = 0; qi < queue.length; qi += 1) {
    const entry = queue[qi];
    const { s, depth, fromAnsiC } = entry;
    if (depth >= 3 || !((s.includes("$(") || s.includes("`")) && (matchShellRe(JOIN_EXEC_RE, s, /(?:printf|echo)\b/) || /[*?[\]{}]/.test(s) && /\bcd\b/.test(s))) && !(matchShellRe(/\bprintf\b/, s, /printf\b/) && /(?:^|[\s;&|()<>`])-[^-=\s]*v/.test(stripShellEsc(s))) && !matchShellRe(NESTED_SH_RE, s, /(?:(?:r?ba|z|da|k|a)?sh|eval|source|printf[ \t]+-[^-=\s]*v)\b|\.\.?\/[^\s;&|()`/]*[*?[\]{}@+!]/)) continue;
    xpg ||= matchShellRe(/\bxpg_echo\b/, s, /xpg_echo\b/);
    const joins = [];
    const synthJoins = [];
    entry.mwords = monotoneShellWords(s, joins, false, synthJoins, pBud, xpg, purePr);
    if (pBud.ovf) {
      nestOverflow = true;
      break;
    }
    const nextToks = /* @__PURE__ */ new Set();
    if (s.includes("\\\n") || s.includes("\\\r\n")) {
      for (const { w, changed } of monotoneShellWords(s, joins, true, synthJoins, pBud, xpg, purePr)) if (changed && w.length < s.length) nextToks.add(w);
      if (pBud.ovf) {
        nestOverflow = true;
        break;
      }
    }
    if (s.includes("$(") || s.includes("${")) {
      entry.toks = shellTokens(s);
      for (const t of entry.toks) if (t && t.length < s.length) nextToks.add(t);
    }
    for (const { w, changed } of entry.mwords) if (changed && w.length < s.length) nextToks.add(w);
    for (const j of joins) if (j && j !== s) nextToks.add(j);
    if (s.includes("\\$'") && /[#`]|<<|\$[({]/.test(s)) tryDecode(s, depth + 1);
    const effA = fromAnsiC || [...nextToks].some((t) => t.includes("\\\n") || t.includes("\\\r\n"));
    if (effA) entry.fromAnsiC = true;
    for (const t of nextToks) {
      if (/[\s;&|<>'"\\$[\]{}()*?]/.test(t) && enqueue(t, depth + 1, effA)) {
        tryDecode(t, depth + 1);
        if (nestOverflow) break;
      }
    }
    if (nestOverflow) break;
    for (const j of synthJoins) if (j && j !== s && enqueue(j, depth + 1, true)) {
      tryDecode(j, depth + 1);
      if (nestOverflow) break;
    }
    if (nestOverflow) break;
  }
  return { srcs, nestOverflow, dotglob: srcs.some(({ s }) => matchShellRe(DOTGLOB_RE, s, /(?:dotglob|GLOBIGNORE)\b/)) };
}
function collectShellWords(srcs, dotglob = false) {
  const rawCands = /* @__PURE__ */ new Set();
  const decCands = /* @__PURE__ */ new Set();
  const varCands = /* @__PURE__ */ new Set();
  const seenW = /* @__PURE__ */ new Set();
  const unq = (z) => z.replace(/["']/g, "");
  const addWord = (set, w, allowBareGlob = true) => {
    const raw = typeof w === "string" ? w.replace(/^[0-9]*[<>]+/, "") : "";
    const wk = `${set === decCands ? 1 : 0}${allowBareGlob ? 1 : 0}\0${raw}`;
    if (!raw || seenW.has(wk)) return;
    seenW.add(wk);
    const ok2 = (z) => z && (allowBareGlob || !/^[*?]+$/.test(z));
    const addDec = (z) => {
      const q = unq(z);
      if (ok2(q)) {
        decCands.add(q);
        varCands.add(q);
      }
      if (q.includes("\\")) {
        const u = q.replace(/\\(.)/g, "$1");
        if (ok2(u)) {
          decCands.add(u);
          varCands.add(u);
        }
      }
    };
    const addVar = (x, def) => {
      const nv = unq(stripVarSegs(x, def));
      const nu = nv.includes("\\") ? nv.replace(/\\(.)/g, "$1") : nv;
      if (!nv || nv === unq(x)) return;
      if (!nu.includes("/") && !nu.includes("\\")) {
        addDec(nv);
        return;
      }
      if (ok2(nv)) set.add(nv);
      if (ok2(nu)) set.add(nu);
      if (dotglob || nv.includes(".")) {
        const segs = scanExp(x, 3);
        if (x.includes("\\")) segs.push(...scanExp(x, 4));
        for (const seg of segs) if (seg.includes("$") || seg.includes("`")) {
          const ns = unq(stripVarSegs(seg, def));
          if (ns !== unq(seg)) addDec(ns);
        }
      }
    };
    const addOne = (x) => {
      const q = unq(x);
      if (!ok2(q)) return;
      set.add(q);
      if (x.includes("$") || x.includes("`")) {
        addVar(x, 0);
        if (x.includes("${")) {
          if (x.includes("-") || x.includes("=")) addVar(x, 1);
          if (x.includes("+") || x.includes("/")) addVar(x, -1);
        }
      }
    };
    const push = (v) => {
      addOne(v);
      if (v.includes("\\")) {
        addOne(v.replace(/\\(.)/g, "$1"));
        addOne(v.replace(/\\+/g, ""));
      }
    };
    push(raw);
    const eq = raw.indexOf("=");
    if (eq > 0 && eq < raw.length - 1) push(raw.slice(eq + 1));
  };
  for (const entry of srcs) {
    if (!dotglob && !hasDotOrPosix(entry.s)) continue;
    const dst = entry.fromAnsiC ? decCands : rawCands;
    if (entry.toks || entry.s.includes("$(") || entry.s.includes("${")) for (const tok of entry.toks ?? shellTokens(entry.s)) addWord(dst, tok, !dotglob);
    for (const { w, unqGlob } of entry.mwords ?? monotoneShellWords(entry.s)) addWord(dst, w, !dotglob || unqGlob);
    for (const rawWord of splitRawShellWords(entry.s)) addWord(dst, rawWord, !dotglob);
    if (entry.s.includes("${") && entry.s.includes("}") || entry.s.includes("$(") && entry.s.includes(")") || entry.s.indexOf("`") !== entry.s.lastIndexOf("`")) {
      for (const ew of scanExp(entry.s, 2)) addWord(dst, ew, !dotglob);
      if (entry.s.includes("\n") || entry.s.includes("\r")) {
        for (const ew of scanExp(entry.s, 2, 1)) addWord(dst, ew, !dotglob);
        for (const ew of scanExp(entry.s, 2, 2)) addWord(dst, ew, !dotglob);
      }
    }
  }
  for (const c of varCands) rawCands.delete(c);
  return { rawCands, decCands };
}
function hasGitattributesShellAccess(cmd) {
  if (typeof cmd !== "string" || !cmd) return false;
  const { srcs, dotglob, nestOverflow } = prepareShellSources(cmd);
  if (nestOverflow) return true;
  for (const { s } of srcs) {
    if (!dotglob && !hasDotOrPosix(s)) continue;
    const norm = s.replace(/\\/g, "/");
    if (GITATTRIBUTES_SHELL_RE.test(s) || GITATTRIBUTES_SHELL_RE.test(norm) || GITATTRIBUTES_SHELL_RE.test(s.replace(/[\\"'`]/g, ""))) return true;
    const deobf = norm.replace(/\[\[([=.])([^\]=.\s]+)\1\]\]/g, "$2").replace(/[[\]{}()\\*?`"'$]/g, "");
    if (GITATTRIBUTES_SHELL_RE.test(deobf) || hasMixedQuotedGlobDelims(s, dotglob)) return true;
  }
  const allowBareCmd = isSafeBareDotCommand(cmd);
  const seenBases = /* @__PURE__ */ new Set();
  const totalBudget = { steps: 0, limit: TOTAL_GLOB_STEP_LIMIT };
  const expandBudget = { chars: 0 };
  const { rawCands, decCands } = collectShellWords(srcs, dotglob);
  for (const cand of [...rawCands, ...decCands]) {
    if (/(^|[/\\])\.gitattributes$/i.test(cand)) return true;
    const { paths, overflow } = expandSlashBraces(cand, expandBudget);
    if (overflow && isOverflowDotThreat(cand, dotglob)) return true;
    for (const p of paths) {
      const sl = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
      const pSl = p.lastIndexOf("/");
      const bases = pSl !== sl ? [[sl, p.slice(sl + 1)], [pSl, pSl >= 0 ? p.slice(pSl + 1) : p]] : [[sl, sl >= 0 ? p.slice(sl + 1) : p]];
      for (const [sep5, base] of bases) {
        const allowBareWildcard = allowBareCmd && sep5 < 0;
        const key = `${allowBareWildcard ? "1" : "0"}\0${base}`;
        if (seenBases.has(key)) continue;
        seenBases.add(key);
        if (matchesGlobTargets([GITATTR_TARGET], base, { allowBareWildcard, dotglob, totalBudget })) return true;
      }
    }
  }
  return false;
}
function hasTrustRootGlobAccess(cmd) {
  if (typeof cmd !== "string" || !cmd) return false;
  const { srcs, dotglob, nestOverflow } = prepareShellSources(cmd);
  if (nestOverflow || srcs.some(({ s }) => (dotglob || hasDotOrPosix(s)) && hasMixedQuotedGlobDelims(s, dotglob))) return true;
  const allowBareCmd = isSafeBareDotCommand(cmd);
  const seenSegs = /* @__PURE__ */ new Set();
  const totalBudget = { steps: 0, limit: TOTAL_GLOB_STEP_LIMIT };
  const expandBudget = { chars: 0 };
  const { rawCands, decCands } = collectShellWords(srcs, dotglob);
  const check = (cand, isAnsiC) => {
    const { paths, overflow } = expandSlashBraces(cand, expandBudget);
    if (overflow && isOverflowDotThreat(cand, dotglob)) return true;
    for (const p of paths) {
      const hasSlash = p.includes("/") || p.includes("\\");
      const winSegs = p.split(/[/\\]+/).filter(Boolean);
      const segs = p.includes("\\") ? [.../* @__PURE__ */ new Set([...winSegs, ...p.split(/\/+/).filter(Boolean)])] : winSegs;
      const allowBareWildcard = allowBareCmd && !hasSlash && winSegs.length === 1;
      for (const seg of segs) {
        if (!/[*?[\]{}@+!]/.test(seg)) {
          if ((isAnsiC || paths.length > 1 || p !== cand) && TRUST_ROOT_GLOB_TARGETS.includes(seg.toLowerCase())) return true;
          continue;
        }
        const key = `${allowBareWildcard ? "1" : "0"}\0${seg}`;
        if (seenSegs.has(key)) continue;
        seenSegs.add(key);
        if (matchesGlobTargets(TRUST_ROOT_GLOB_TARGETS, seg, { allowBareWildcard, dotglob, totalBudget })) return true;
      }
    }
    return false;
  };
  for (const cand of rawCands) if (check(cand, false)) return true;
  for (const cand of decCands) if (!rawCands.has(cand) && check(cand, true)) return true;
  return false;
}

// packages/hook-engine/lib/command-flags.mjs
var FILE_READER_BINS = /* @__PURE__ */ new Set(["cat", "head", "tail", "ls", "grep", "rg"]);
var READONLY_GIT_BRANCH_FLAG_RE = /^(?:-[arvli]+|--(?:all|remotes|verbose|list|show-current|merged|no-merged|contains|no-contains|points-at|ignore-case|omit-empty|color|no-color|abbrev|no-abbrev|column|no-column)|--(?:merged|no-merged|contains|no-contains|points-at|sort|format|color|abbrev|column)=.*)$/;
var READONLY_DATE_LONG_FLAG_RE = /^--(?:utc|universal|iso-8601|rfc-email|rfc-822|rfc-2822|rfc-3339|resolution|debug|date|help|version)(?:=|$)/;
var READONLY_DATE_VALUE_LONG_FLAGS = /* @__PURE__ */ new Set(["--date", "--rfc-3339"]);
function isLongFlagPrefix(token, flagName, minLen = 1) {
  if (typeof token !== "string" || !token.startsWith("--")) return false;
  const eq = token.indexOf("=");
  const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
  return name.length >= minLen && name.length <= flagName.length && flagName.startsWith(name);
}
function hasUnsafeDateArgs(tokens) {
  let endOfOpts = false;
  let expectsValue = false;
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (expectsValue) {
      expectsValue = false;
      continue;
    }
    if (!endOfOpts && t === "--") {
      endOfOpts = true;
      continue;
    }
    if (!endOfOpts && t.startsWith("--")) {
      if (!READONLY_DATE_LONG_FLAG_RE.test(t)) return true;
      if (READONLY_DATE_VALUE_LONG_FLAGS.has(t)) expectsValue = true;
      continue;
    }
    if (!endOfOpts && t.startsWith("-") && t.length > 1) {
      if (/^-[uR]*I(?:date|hours|minutes|seconds|ns)?$/.test(t)) continue;
      if (/^-[^-=]*[sfr]/.test(t)) return true;
      if (/^-[uR]+$/.test(t)) continue;
      if (/^-[uR]*d$/.test(t)) {
        expectsValue = true;
        continue;
      }
      if (/^-[uR]*d.+$/.test(t)) continue;
      return true;
    }
    if (!t.startsWith("+")) return true;
  }
  return false;
}
function extractAttachedShortFlagPath(token) {
  if (typeof token !== "string" || !token.startsWith("-") || token.startsWith("--")) return null;
  const idx = token.search(/(?:[/\\~]|\.\.)/);
  return idx > 1 ? token.slice(idx).trim() || null : null;
}
function hasUnsafeSafeBinFlags(bin, tokens) {
  if (bin === "date") return hasUnsafeDateArgs(tokens);
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === "--") break;
    if (!t.startsWith("-")) continue;
    const tl = t.toLowerCase();
    if (/^-o$/i.test(t) || isLongFlagPrefix(tl, "output", 3) || isLongFlagPrefix(tl, "output-directory", 7)) {
      return true;
    }
    if (bin === "rg") {
      if (isLongFlagPrefix(t, "pre", 2) || isLongFlagPrefix(t, "pre-glob", 4) || isLongFlagPrefix(t, "hostname-bin", 2) || isLongFlagPrefix(t, "file", 2) || isLongFlagPrefix(t, "files-from", 7) || isLongFlagPrefix(t, "ignore-file", 8) || isLongFlagPrefix(t, "ignore-file-case-insensitive", 8) || isLongFlagPrefix(t, "search-zip", 7) || isLongFlagPrefix(t, "follow", 2) || /^-[^-=]*[fzL]/.test(t)) {
        return true;
      }
    } else if (bin === "grep") {
      if (isLongFlagPrefix(t, "file", 1) || isLongFlagPrefix(t, "exclude-from", 2) && !/^--(exclude|exclude-dir|extended-regexp)(=|$)/.test(t) || isLongFlagPrefix(t, "devices", 2) || isLongFlagPrefix(t, "dereference-recursive", 3) || /^-[^-=]*[fDR]/.test(t)) {
        return true;
      }
    } else if (bin === "printf") {
      if (/^-[^-=]*v/.test(t)) return true;
    } else if (bin === "cat" || bin === "head" || bin === "tail" || bin === "ls") {
      if (isLongFlagPrefix(t, "files0-from", 6) || /^-o.+/.test(t)) {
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
    const tl = t.toLowerCase();
    if (!sub) {
      if (t === "--no-pager") {
        noPager = true;
        continue;
      }
      if (/^-[cCp]/.test(t) || isLongFlagPrefix(tl, "paginate", 3) || isLongFlagPrefix(tl, "exec-path", 3) || isLongFlagPrefix(tl, "work-tree", 3) || isLongFlagPrefix(tl, "git-dir", 3) || isLongFlagPrefix(tl, "config-env", 3) || isLongFlagPrefix(tl, "attr-source", 4) || isLongFlagPrefix(tl, "namespace", 4) || /(diff\.external|diff\.textconv|core\.pager|pager\.|alias\.|!)/i.test(t)) {
        return { unsafe: true, noPager, sub, args };
      }
      if (!t.startsWith("-")) {
        sub = t;
      } else {
        args.push(t);
      }
    } else {
      if (/^-(o|output)/i.test(t) || isLongFlagPrefix(tl, "output", 3) || isLongFlagPrefix(tl, "output-directory", 7) || isLongFlagPrefix(tl, "ext-diff", 4) || isLongFlagPrefix(tl, "textconv", 5) || /(diff\.external|diff\.textconv|core\.pager|pager\.|alias\.|!)/i.test(t)) {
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
  if (sub === "branch") return args.every((t) => READONLY_GIT_BRANCH_FLAG_RE.test(t));
  return true;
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
      continue;
    }
    const attached = extractAttachedShortFlagPath(t);
    if (attached) out.push(attached);
  }
  return out;
}
var unquote = (s) => (s.startsWith('"') && s.endsWith('"') || s.startsWith("'") && s.endsWith("'")) && s.length >= 2 ? s.slice(1, -1) : s;
function collectShellCandidateTokens(cmd) {
  const dec = decodeBashAnsiCQuotes(cmd);
  const srcs = dec !== cmd ? [cmd, dec] : [cmd];
  const items = [];
  for (const src of srcs) {
    let expectingCmd = true;
    for (const raw of tokenizeCommand2(src)) {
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
      if (!cleaned) continue;
      if (cleaned.startsWith("-")) {
        const att = extractAttachedShortFlagPath(cleaned);
        if (att) items.push({ rawToken: att, isOutRedirect: false, isCommandToken: false });
        continue;
      }
      const isCommandToken = expectingCmd && !outRedir && !hadFlag;
      if (isCommandToken) expectingCmd = false;
      items.push({ rawToken: cleaned, isOutRedirect: outRedir, isCommandToken });
    }
    for (const rm of src.match(/(?<![><])[><]+(?![><])\s*(?!\s)([^<>&|;\s]+)/g) ?? []) {
      const target = unquote(rm.replace(/^[0-9]*[><]+\s*/, "").trim());
      if (target) items.push({ rawToken: target, isOutRedirect: rm.includes(">"), isCommandToken: false });
    }
  }
  const seen = new Set(items.map((it) => it.rawToken));
  for (const src of srcs) {
    for (const st of shellTokens(src)) {
      if (st && st.length <= 4096 && !st.startsWith("-") && !seen.has(st)) {
        seen.add(st);
        items.push({ rawToken: st, isOutRedirect: false, isCommandToken: false });
      }
    }
  }
  const uniq = /* @__PURE__ */ new Set();
  return items.filter((it) => {
    const k = `${it.isOutRedirect ? 1 : 0}${it.isCommandToken ? 1 : 0}\0${it.rawToken}`;
    if (uniq.has(k)) return false;
    uniq.add(k);
    return true;
  });
}

// packages/hook-engine/lib/command-verify.mjs
var TRUST_ROOT_RAILS = TRUST_ROOTS.inSessionTrustRoots;
var MUTATING_TOOL_HINTS = ["write", "edit", "replace", "patch", "create", "delete", "remove", "rename", "move", "apply", "insert", "append", "modify"];
var NON_FS_UI_TOOL_NAMES2 = /* @__PURE__ */ new Set(["updatesteps", "todowrite", "taskboundary", "enterplanmode", "exitplanmode"]);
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
      const rn = realpathSync6(process.execPath).replace(/\\/g, "/");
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
  if (!SHELL_TOOL_NAMES2.has(normalizeToolName(name))) return false;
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
  return NON_FS_UI_TOOL_NAMES2.has(normalizeToolName(name)) && !hasMutatingPayloadDeep(args) && !hasCommandLineArgs(args) && !hasCodeExecutionArgs(args);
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
  const ex = fns?.existsSync ?? existsSync15;
  const rp = fns?.realpathSync ?? realpathSync6;
  if (!fns && caseSensitivityCache.has(root)) return caseSensitivityCache.get(root);
  let res = false;
  try {
    const target = ex(join21(root, ".adlc")) ? join21(root, ".adlc") : root;
    const leaf = basename4(target);
    const flipped = [...leaf].map((c) => c.toLowerCase() === c.toUpperCase() ? c : c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()).join("");
    if (flipped !== leaf) {
      const cand = join21(dirname15(target), flipped);
      res = ex(cand) && rp(cand) === rp(target);
    }
  } catch {
    res = false;
  }
  if (!fns) caseSensitivityCache.set(root, res);
  return res;
}
var realpathOr2 = (p) => {
  try {
    return existsSync15(p) ? realpathSync6(p) : p;
  } catch {
    return p;
  }
};
var isAllowedSysExec = (p) => p === "/dev/null" || /^\/(bin|usr\/bin|usr\/local\/bin|opt\/homebrew\/bin)(\/|$)/.test(p);
var isTrustedNodeExec = (p) => {
  if (!p || !process.execPath) return false;
  if (p === process.execPath.replace(/\\/g, "/")) return true;
  try {
    return p === realpathSync6(process.execPath).replace(/\\/g, "/");
  } catch {
    return false;
  }
};
function isUnauthorizedWorkspaceEscape(cmd, { root = null, cwd = root } = {}) {
  if (!cmd || typeof cmd !== "string") return false;
  const norm = decodeBashAnsiCQuotes(cmd).replace(/\\/g, "/");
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
    } else if (hasRoot && effCwd && (t.includes("/") || t.includes("\\")) && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(t) && !isPathInside(resolve11(effCwd, t), root)) return true;
  }
  const re = /(?:^|[\s=;,"'`$(><])(\/[A-Za-z0-9_./~-]*)/g;
  let m;
  while ((m = re.exec(norm)) !== null) if (m[1] && !(allowedExec.has(m[1]) && m.index === 0) && checkAbs(m[1])) return true;
  return false;
}
function isTrustRootSecretAccess(cmd, overrideEscaped = null) {
  if (!cmd || typeof cmd !== "string") return false;
  const dec = decodeBashAnsiCQuotes(cmd);
  const norm = dec.replace(/\\/g, "/");
  if (overrideEscaped && (overrideEscaped.test(cmd) || overrideEscaped.test(dec) || overrideEscaped.test(norm))) return true;
  if (/(master(?:(?!master)[\w*?.-])*key|auth(?:(?!auth)[\w*?.-])*key|session(?:(?!session)[\w*?.-])*(?:secret|ledger)|tickets?(?:(?!ticket)[\w*?.-])*json)/i.test(norm)) return true;
  if (/(^|[\s=;,"'/\\$.()[\]])\.(adlc|booster|master|auth|session|adlc-secrets)[\w*?.-]*/i.test(norm)) return true;
  const deobf = norm.replace(/\[\[([=.])([^\]=.\s]+)\1\]\]/g, "$2").replace(/[[\]{}()\\*?`"'$]/g, "");
  const unesc = dec.replace(/[\\"'`]/g, "");
  const kwRe = /(master-?key|auth-?key|session-?secret|tickets?\.json|session-?ledger|current-?ticket)/i;
  if (kwRe.test(deobf) || kwRe.test(unesc)) return true;
  const re = /(^|[\s=;,"'/\\$.()[\]])(\.adlc|\.booster|\.master-key|\.auth-key|\.adlc-secrets|\.adlc-runtime-secrets|\.session-secret|\.store\.json|session-[a-f0-9]+\.secret|\/dev\/shm\/\.adlc|\.env\.local)/i;
  return re.test(norm) || re.test(deobf) || re.test(unesc) || hasTrustRootGlobAccess(cmd);
}
function hasShellTrustRootSecretAccess(cmd, { root = process.cwd(), cwd = root, env = process.env } = {}) {
  if (!cmd || typeof cmd !== "string") return false;
  if ((() => {
    const re = /\b(?:cat|head|tail|less|more|od|xxd|strings|source|\.)\s+/gi;
    const nlRe = /[\r\n\u2028\u2029]/g;
    let m;
    let end = -1;
    while ((m = re.exec(cmd)) !== null) {
      const p = m.index + m[0].length;
      if (p < end) continue;
      nlRe.lastIndex = p;
      const nm = nlRe.exec(cmd);
      end = nm ? nm.index : cmd.length;
      if (/[*?[\]{}]/.test(cmd.slice(p, end))) return true;
    }
    return false;
  })()) return true;
  const effCwd = cwd ?? root;
  const ro = isReadonlyCommand(cmd, { root, cwd: effCwd, env });
  const norm = decodeBashAnsiCQuotes(cmd).replace(/\\/g, "/");
  if (!ro && /(^|[\s=;,"'/$.()[\]])(node_modules\/\.bin\/(node|mocha|jest|vitest|npm|npx|adlc)(\.exe|\.cmd|\.ps1)?|\.mocharc(\.(js|cjs|mjs|json|yaml|yml))?|jest\.config\.(js|cjs|mjs|ts|json)|vitest\.config\.(js|cjs|mjs|ts))(?=$|[\s=;,"'/$.()[\]])/i.test(norm)) {
    const items = collectShellCandidateTokens(cmd);
    if (!(items.length > 0 && !/[\r\n;&|<>$`()={}]/.test(cmd) && items.every((it) => it.isCommandToken || !/(node_modules\/\.bin\/|\.mocharc|jest\.config\.|vitest\.config\.)/i.test(it.rawToken.replace(/\\/g, "/"))))) return true;
  }
  for (const { rawToken: t, isOutRedirect, isCommandToken } of collectShellCandidateTokens(cmd)) {
    const { abs, canon: lex, kernelAbs } = resolveTargetPathCandidates(t, effCwd);
    const real = kernelAbs || lex;
    if (isSecretStatePath(abs, env) || isSecretStatePath(lex, env) || isSecretStatePath(real, env)) return true;
    if ((isOutRedirect || !isCommandToken && !ro) && (isTrustRootOrSecretPath(abs, env) || isTrustRootOrSecretPath(lex, env) || isTrustRootOrSecretPath(real, env) || /(^|[/\\])(\.(adlc|booster)([/\\]|$)|\.gitattributes$)/i.test(real))) return true;
    if (isCommandToken && (t.includes("/") || t.includes("\\")) && root && isPathInside(lex, root) && /(^|\/)(node|node\.exe)$/i.test(lex.replace(/\\/g, "/")) && !/\/node_modules\/\.bin\//i.test(lex.replace(/\\/g, "/"))) return true;
  }
  return false;
}
function hasShellSymlinkOrSecretEscape(cmd, { root = process.cwd(), cwd = root, env = process.env } = {}) {
  if (!cmd || typeof cmd !== "string") return false;
  const effCwd = cwd ?? root;
  const simpleRead = !/[\r\n;&|<>$`()={}\\~]/.test(cmd) && /^\s*(cat|head|tail|ls|stat|file|wc)\b/.test(cmd);
  for (const { rawToken: t, isOutRedirect, isCommandToken } of collectShellCandidateTokens(cmd)) {
    const { abs, kernelAbs } = resolveTargetPathCandidates(t, effCwd);
    if (kernelAbs && kernelAbs !== abs && (isSecretStatePath(kernelAbs, env) || (isOutRedirect || !isCommandToken && !simpleRead) && isTrustRootOrSecretPath(kernelAbs, env) || !isAllowedSysExec(abs.replace(/\\/g, "/")) && root && !isPathInside(kernelAbs, root))) return true;
    try {
      const isSym = lstatSync16(abs).isSymbolicLink();
      if (isSym || existsSync15(abs)) {
        const can = realpathSync6(abs);
        if (isSecretStatePath(can, env)) return true;
        if ((isOutRedirect || !isCommandToken && !simpleRead) && isTrustRootOrSecretPath(can, env)) return true;
        if (isSym && !isAllowedSysExec(abs.replace(/\\/g, "/")) && root && !isPathInside(can, root)) return true;
      }
    } catch {
      try {
        if (lstatSync16(abs).isSymbolicLink()) return true;
      } catch {
      }
    }
  }
  return false;
}
function isReadonlyCommand(cmd, { root = process.cwd(), cwd = root, env = process.env } = {}) {
  if (typeof cmd !== "string" || !cmd.trim()) return false;
  const trimmed2 = cmd.trim();
  if (/[\r\n;&|<>$`()={}\\~]/.test(trimmed2) || isUnauthorizedWorkspaceEscape(trimmed2, { root, cwd }) || isTrustRootSecretAccess(trimmed2) || hasShellSymlinkOrSecretEscape(trimmed2, { root, cwd, env })) return false;
  const cls = classifyShellCommand(trimmed2);
  if (cls.mutating || cls.opaque || cls.expands || cls.changesCwd || cls.writeOption || cls.unterminated) return false;
  const tokens = shellTokens(trimmed2);
  if (!tokens.length) return false;
  const bin = tokens[0];
  if (bin === "git") return isReadonlyGit(tokens);
  if (!SAFE_BINS.has(bin) || hasUnsafeSafeBinFlags(bin, tokens)) return false;
  const checkPathArg = (t) => {
    if (isUnauthorizedWorkspaceEscape(t, { root }) || isTrustRootSecretAccess(t)) return false;
    if (!FILE_READER_BINS2.has(bin)) return true;
    const res = isAbsolute11(t) ? t : resolve11(root, t);
    const rel = relative7(root, res);
    if (rel.startsWith("..") || isAbsolute11(rel) || isTrustRootSecretAccess(res)) return false;
    try {
      if (existsSync15(res) || lstatSync16(res).isSymbolicLink()) {
        const real = realpathSync6(res);
        const rr = relative7(root, real);
        if (rr.startsWith("..") || isAbsolute11(rr) || isTrustRootSecretAccess(real)) return false;
      }
    } catch {
      try {
        if (lstatSync16(res).isSymbolicLink()) return false;
      } catch {
      }
    }
    return true;
  };
  for (const t of new Set(tokens.slice(1))) {
    if (isUnauthorizedWorkspaceEscape(t, { root }) || isTrustRootSecretAccess(t) || !t.startsWith("-") && !checkPathArg(t)) return false;
  }
  return extractFlagPathArgs(bin, tokens).every(checkPathArg);
}
function isVerificationCommand(cmd, { root, workdirAnchorBase = null, toolArgs, allowImplicitCwd = true, packageManifestMutated = false, shellMutated = false } = {}) {
  if (typeof cmd !== "string" || !cmd.trim()) return false;
  const trimmed2 = cmd.trim();
  if (/[\r\n;&|<>$`~]/.test(trimmed2) || /(^|\s)\/dev\//i.test(trimmed2) || /(^|\s)--(\s+|$)/.test(trimmed2)) return false;
  if (/(^|\s)(--prefix|--cwd|-C|--if-present|--test-name-pattern|--test-skip-pattern|--test-only|--passWithNoTests|--test-shard|--test-reporter-destination|--output|--output-dir|--output-directory|--destination|-o|--grep|-g|--require|--import|--loader|--experimental-loader|-r|--test-global-setup|--test-global-teardown|--test-update-snapshots|--test-coverage|--experimental-test-coverage|--watch|--watch-mode|--run|-w|--workspace|--workspaces|--include-workspace-root)\b/i.test(trimmed2)) return false;
  if (/(--require=|--import=|--loader=|--experimental-loader=|--test-shard=|--test-name-pattern=|--test-skip-pattern=|--test-reporter-destination=|--output=|--destination=|--test-global-setup=|--test-global-teardown=|--test-coverage=|--experimental-test-coverage=|--workspace=)/i.test(trimmed2)) return false;
  const realRoot = root ? realpathOr2(resolve11(root)) : null;
  const wdBase = workdirAnchorBase ?? root ?? process.cwd();
  if (hasConflictingToolWorkdirs(toolArgs, wdBase)) return false;
  const cwd = extractToolWorkdir(toolArgs);
  if (typeof cwd === "string" && cwd) {
    if (!root || !realRoot || relative7(realRoot, realpathOr2(resolveTargetPathCandidates(cwd, wdBase).kernelAbs || resolve11(wdBase, cwd))) !== "") return false;
  } else if (!allowImplicitCwd || !realRoot) return false;
  const tokens = tokenizeCommand2(trimmed2);
  if (realRoot) {
    for (let i = 0; i < tokens.length; i++) {
      const raw = tokens[i];
      const tok = raw.includes("=") ? raw.slice(raw.indexOf("=") + 1) : raw;
      if (tok.startsWith("~")) return false;
      if (i === 0 && isTrustedNodeExec(tok.replace(/\\/g, "/"))) continue;
      if (tok.startsWith("/") || tok.startsWith("\\") || tok.includes("/") || tok.includes("\\") || tok.includes("..")) {
        const rel = relative7(realRoot, realpathOr2(tok.startsWith("/") || tok.startsWith("\\") ? tok : resolve11(root, tok)));
        if (rel.startsWith("..") || isAbsolute11(rel)) return false;
      }
    }
  }
  if (/\s(--help|--version|-v|-h)(\s|$)/i.test(trimmed2) || /^(adlc|npx\s+(--no-install\s+)?adlc)\s+(ticket|doctor|status|help|version|list)/i.test(trimmed2)) return false;
  if (!packageManifestMutated && !shellMutated) {
    if (/^(npm\s+(test|run\s+(test|preflight))|((adlc|npx\s+--no-install\s+adlc)\s+(hollow-test|rails-guard|preflight))|npx\s+--no-install\s+(mocha|jest|vitest))\s*$/i.test(trimmed2)) return true;
  }
  const isNodeBin = tokens.length >= 2 && (/^node$/i.test(tokens[0]) || isTrustedNodeExec(tokens[0].replace(/\\/g, "/")));
  if (isNodeBin && tokens[1] === "--test" && (tokens.length === 2 || tokens.length === 3 && /^(test|tests|spec)\/?$/i.test(tokens[2]))) {
    return !(root && ["node", "node.exe", join21("node_modules", ".bin", "node"), join21("node_modules", ".bin", "node.exe")].some((p) => existsSync15(join21(root, p))));
  }
  return false;
}

// packages/hook-engine/lib/session-tracker.mjs
import { createHash as createHash4, createHmac as createHmac4, randomBytes as randomBytes2 } from "node:crypto";
import { existsSync as existsSync16, readFileSync as readFileSync17, writeFileSync as writeFileSync7, renameSync as renameSync3, mkdirSync as mkdirSync7, statSync as statSync3, rmSync as rmSync4, lstatSync as lstatSync17, unlinkSync as unlinkSync5, openSync as openSync13, readSync as readSync8, writeSync, closeSync as closeSync13, fstatSync as fstatSync6, readdirSync as readdirSync9, realpathSync as realpathSync7, constants as fsConstants8 } from "node:fs";
import { isAbsolute as isAbsolute12, join as join22, relative as relative8 } from "node:path";
var DEFAULT_DEPTH_THRESHOLD = 50;
var MAX_TRACKED_SESSIONS = 100;
var LOCK_TTL_MS = 5e3;
var TRUST_ROOT_PATHS = [".adlc/tickets.json", ".adlc/tickets/**", ".adlc/current-ticket.json", ".adlc/manifest.jsonl", ".adlc/manifest.d/**", ".adlc/admin.pub", ".adlc/config.json", ".gitattributes", ".adlc/sessions.json", ".adlc/sessions.lock/**", ".adlc/session-ledger.jsonl", ".adlc/.session-secret", ".booster/**"];
var MANIFEST_PATH = ".adlc/manifest.jsonl";
var HIGH_RISK_CATEGORIES = /* @__PURE__ */ new Set(["contract", "architecture"]);
var MAX_TRANSCRIPT_HASH_BYTES = 16 * 1024 * 1024;
var HARD_MAX_LEDGER_BYTES = 2 * 1024 * 1024;
var MAX_LEDGER_RECORD_BYTES = 16 * 1024;
var ZERO_MAC = "0".repeat(64);
var loadedSecretCache = /* @__PURE__ */ new Map();
var inMemorySessionSnapshots = /* @__PURE__ */ new Map();
function ticketStoreExists(root, env = process.env) {
  if (!root || typeof root !== "string") return false;
  const ov = env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || null;
  if (ov && typeof ov === "string" && ov.trim() && existsSync16(isAbsolute12(ov.trim()) ? ov.trim() : join22(root, ov.trim()))) return true;
  return existsSync16(join22(root, ".adlc", "tickets.json")) || existsSync16(join22(root, ".adlc", "tickets", ".store.json"));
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
    fd = openSync13(filePath, fsConstants8.O_RDONLY | fsConstants8.O_NONBLOCK);
    const hash = createHash4("sha256");
    const buf = Buffer.allocUnsafe(Math.min(64 * 1024, rem));
    while (rem > 0) {
      const n = readSync8(fd, buf, 0, Math.min(buf.length, rem), null);
      if (n <= 0) break;
      hash.update(buf.subarray(0, n));
      rem -= n;
    }
    return rem === 0 ? hash.digest("hex") : null;
  } catch {
    return null;
  } finally {
    if (fd !== void 0) try {
      closeSync13(fd);
    } catch {
    }
  }
}
function readTranscriptPrefixBounded(filePath, maxBytes = 64 * 1024) {
  let fd;
  try {
    fd = openSync13(filePath, fsConstants8.O_RDONLY | fsConstants8.O_NONBLOCK);
    const buf = Buffer.allocUnsafe(maxBytes);
    const n = readSync8(fd, buf, 0, maxBytes, 0);
    return { prefixHash: createHash4("sha256").update(buf.subarray(0, n)).digest("hex"), prefixLength: n };
  } catch {
    return { prefixHash: null, prefixLength: 0 };
  } finally {
    if (fd !== void 0) try {
      closeSync13(fd);
    } catch {
    }
  }
}
function readTextFileBounded(filePath, maxBytes = 1024 * 1024) {
  let fd;
  try {
    fd = openSync13(filePath, fsConstants8.O_RDONLY | fsConstants8.O_NONBLOCK);
    const buf = Buffer.allocUnsafe(maxBytes);
    return buf.toString("utf8", 0, readSync8(fd, buf, 0, maxBytes, 0));
  } catch {
    return null;
  } finally {
    if (fd !== void 0) try {
      closeSync13(fd);
    } catch {
    }
  }
}
var touchesAny = (globs, paths) => (globs ?? []).some((g) => paths.some((p) => g === p || globMatch2(g, p)));
function deriveRiskSignals(ticket) {
  const t = ticket ?? {};
  const s = [];
  if (t.risk === "high") s.push("declared-risk-high");
  if (t.external === true) s.push("external-system-effect");
  if (t.mutatesIdentity === true) s.push("mutates-identity");
  if (t.scope !== void 0 && !Array.isArray(t.scope)) s.push("malformed-scope");
  if (t.rails !== void 0 && !Array.isArray(t.rails)) s.push("malformed-rails");
  const all = [...Array.isArray(t.scope) ? t.scope : [], ...Array.isArray(t.rails) ? t.rails : []];
  if (touchesAny(all, [MANIFEST_PATH])) s.push("mutates-manifest");
  if (touchesAny(all, TRUST_ROOT_PATHS)) s.push("touches-trust-root", "touches-trust-roots");
  if (t.category && HIGH_RISK_CATEGORIES.has(t.category)) s.push(`high-risk-category:${t.category}`);
  return s;
}
function computeRiskTier(ticket) {
  if (!ticket || typeof ticket !== "object") return { tier: "normal", signals: [] };
  const signals = deriveRiskSignals(ticket);
  return { tier: signals.length > 0 ? "high" : "normal", signals };
}
function createDepthTracker() {
  const c = /* @__PURE__ */ new Map();
  const comp = /* @__PURE__ */ new Set();
  return { recordToolCall: (s) => s && c.set(s, (c.get(s) ?? 0) + 1), markCompacted: (s) => s && comp.add(s), depth: (s) => c.get(s) ?? 0, isCompacted: (s) => comp.has(s), isLockFailed: () => false };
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
  if (!existsSync16(p)) return null;
  const st = lstatSync17(p);
  if (!st.isFile() || st.isSymbolicLink() || st.size > 1024 || uid !== null && st.uid !== uid || (st.mode & 63) !== 0) return null;
  const raw = readFileSync17(p, "utf8").trim();
  return raw.length >= 32 ? raw : null;
}
function getMasterKeyRaw(env = process.env) {
  const h = resolveUserHome(env);
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  try {
    return readValidKeyFile(join22(h, ".config", "adlc", "secrets", ".auth-key"), uid) ?? readValidKeyFile(join22(h, ".adlc", ".master-key"), uid);
  } catch {
    return null;
  }
}
function rotateMasterKey(env = process.env) {
  const h = resolveUserHome(env);
  const dir = join22(h, ".config", "adlc", "secrets");
  const file = join22(dir, ".auth-key");
  try {
    const l = join22(h, ".adlc", ".master-key");
    if (existsSync16(l)) unlinkSync5(l);
  } catch {
  }
  loadedSecretCache.clear();
  try {
    if (!existsSync16(dir)) mkdirSync7(dir, { recursive: true, mode: 448 });
    const nk = randomBytes2(32).toString("hex");
    const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync7(tmp, nk, { mode: 384 });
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
    const dir = join22(h, ".config", "adlc", "secrets");
    const file = join22(dir, ".auth-key");
    try {
      if (!existsSync16(dir)) mkdirSync7(dir, { recursive: true, mode: 448 });
      const nk = randomBytes2(32).toString("hex");
      writeFileSync7(file, nk, { mode: 384, flag: "wx" });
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
  return /\.(test|spec)\.(m?js|cjs|ts|tsx|jsx|mts|cts)$/i.test(fileName) || /^test-|[-_]test\.(m?js|cjs|ts|tsx|jsx|mts|cts)$/i.test(fileName) || /^test\.(m?js|cjs|ts|tsx|jsx|mts|cts)$/i.test(fileName);
}
function getTestFilesMap(root) {
  const map = {};
  if (!root || typeof root !== "string") return map;
  let realRoot = root;
  try {
    realRoot = realpathSync7(root);
  } catch {
  }
  const IGNORED = /* @__PURE__ */ new Set(["node_modules", ".git", ".worktrees", "dist", "build", ".adlc", "coverage", ".cache"]);
  function scan(dir, depth = 0, anc = /* @__PURE__ */ new Set()) {
    if (depth > 32) return;
    let real;
    try {
      real = realpathSync7(dir);
      const r = relative8(realRoot, real);
      if (r.startsWith("..") || isAbsolute12(r) || anc.has(real)) return;
    } catch {
      return;
    }
    const next = new Set(anc);
    next.add(real);
    let entries;
    try {
      entries = readdirSync9(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const fp = join22(dir, e.name);
      try {
        if (lstatSync17(fp).isSymbolicLink()) {
          const r = relative8(realRoot, realpathSync7(fp));
          if (r.startsWith("..") || isAbsolute12(r)) continue;
        }
        const st = statSync3(fp);
        if (st.isDirectory()) {
          if (!IGNORED.has(e.name)) scan(fp, depth + 1, next);
        } else if (st.isFile()) {
          const rp = relative8(root, fp).replace(/\\/g, "/");
          if (isNodeTestFile(e.name, rp)) map[rp] = createHash4("sha256").update(readFileSync17(fp)).digest("hex");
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
  const rel = relative8(root, filterDir).replace(/\\/g, "/");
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
    const st = lstatSync17(d);
    return { ino: st.ino, mtimeMs: st.mtimeMs };
  } catch {
    return null;
  }
};
var readOwnerRaw = (d) => {
  try {
    return readFileSync17(join22(d, "owner.json"), "utf8");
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
  const ls = lstatSync17(filePath);
  if (ls.isSymbolicLink() || !ls.isFile() || ls.size > maxBytes) return null;
  const fd = openSync13(filePath, fsConstants8.O_RDONLY | fsConstants8.O_NONBLOCK | (fsConstants8.O_NOFOLLOW ?? 0));
  try {
    const st = fstatSync6(fd);
    if (!st.isFile() || st.ino !== ls.ino || st.dev !== ls.dev || st.size > maxBytes) {
      closeSync13(fd);
      return null;
    }
    return { fd, size: st.size };
  } catch {
    try {
      closeSync13(fd);
    } catch {
    }
    return null;
  }
}
function createPersistentTracker(root = process.cwd(), env = process.env) {
  const adlcDir = join22(root, ".adlc");
  const storePath = join22(adlcDir, "sessions.json");
  const ledgerPath2 = join22(adlcDir, "session-ledger.jsonl");
  const lockDir = join22(adlcDir, "sessions.lock");
  const ownerFile = join22(lockDir, "owner.json");
  const lockFailures = /* @__PURE__ */ new Set();
  const snapKey = (sid) => `${root}:${sid}`;
  const corruptStore = () => Object.assign(/* @__PURE__ */ Object.create(null), { _corrupted: true });
  const macOf = (prev, seq, data) => createHmac4("sha256", getOrCreateSessionSecret(root, env)).update(`${prev}:${seq}:${JSON.stringify(data)}`).digest("hex");
  function withLock(sid, fn, fallback) {
    if (!ticketStoreExists(root, env)) return fn();
    try {
      mkdirSync7(adlcDir, { recursive: true });
    } catch {
    }
    const nonce = `${process.pid}-${Date.now()}-${Math.random()}`;
    let acq = false;
    for (let i = 0; i < 250; i++) {
      try {
        mkdirSync7(lockDir);
        const tmp = `${lockDir}/owner.json.tmp.${process.pid}.${Date.now()}`;
        writeFileSync7(tmp, JSON.stringify({ pid: process.pid, nonce, time: Date.now() }));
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
        if (existsSync16(ownerFile) && JSON.parse(readFileSync17(ownerFile, "utf8")).nonce === nonce) {
          const t = `${lockDir}.rel-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
          renameSync3(lockDir, t);
          rmSync4(t, { recursive: true, force: true });
        }
      } catch {
      }
    }
  }
  function replayLedger() {
    if (!existsSync16(ledgerPath2)) return null;
    let op;
    try {
      op = openVerifiedRegular(ledgerPath2, HARD_MAX_LEDGER_BYTES);
      if (!op) return corruptStore();
      if (!op.size) return null;
      const buf = Buffer.alloc(op.size);
      readSync8(op.fd, buf, 0, op.size, 0);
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
        closeSync13(op.fd);
      } catch {
      }
    }
  }
  function appendLedger(entry) {
    if (!ticketStoreExists(root, env)) return null;
    try {
      if (!existsSync16(adlcDir)) mkdirSync7(adlcDir, { recursive: true });
      let lastSeq = 0;
      let lastMac = ZERO_MAC;
      if (existsSync16(ledgerPath2)) {
        const op = openVerifiedRegular(ledgerPath2, HARD_MAX_LEDGER_BYTES);
        if (!op) {
          try {
            const ls = lstatSync17(ledgerPath2);
            if (!ls.isSymbolicLink() && ls.isFile() && ls.size > HARD_MAX_LEDGER_BYTES) writeFileSync7(join22(adlcDir, ".ledger-quarantine"), JSON.stringify({ quarantinedAt: Date.now(), reason: "oversized_corrupt_ledger" }), { mode: 384 });
          } catch {
          }
          return null;
        }
        try {
          if (op.size > 0) {
            const rs = Math.min(op.size, 64 * 1024);
            const buf = Buffer.alloc(rs);
            readSync8(op.fd, buf, 0, rs, op.size - rs);
            const lines = buf.toString("utf8").split("\n").filter(Boolean);
            const last = lines.length ? JSON.parse(lines[lines.length - 1]) : null;
            if (last && typeof last.seq === "number" && typeof last.mac === "string") {
              lastSeq = last.seq;
              lastMac = last.mac;
            }
          }
        } finally {
          try {
            closeSync13(op.fd);
          } catch {
          }
        }
      }
      const seq = lastSeq + 1;
      const payload = { t: Date.now(), ...entry };
      const mac = macOf(lastMac, seq, payload);
      const record2 = JSON.stringify({ seq, prevMac: lastMac, mac, payload }) + "\n";
      if (Buffer.byteLength(record2, "utf8") > MAX_LEDGER_RECORD_BYTES) return null;
      const fd = openSync13(ledgerPath2, fsConstants8.O_WRONLY | fsConstants8.O_APPEND | fsConstants8.O_CREAT | (fsConstants8.O_NOFOLLOW ?? 0), 384);
      try {
        writeSync(fd, record2);
      } finally {
        try {
          closeSync13(fd);
        } catch {
        }
      }
      return { seq, mac };
    } catch {
      return null;
    }
  }
  function readStore() {
    if (!existsSync16(storePath)) {
      const f = replayLedger();
      return f && Object.keys(f).length ? f : /* @__PURE__ */ Object.create(null);
    }
    let op;
    try {
      op = openVerifiedRegular(storePath, 1024 * 1024);
      if (!op) return corruptStore();
      const buf = Buffer.alloc(op.size);
      readSync8(op.fd, buf, 0, op.size, 0);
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
        closeSync13(op.fd);
      } catch {
      }
    }
  }
  function writeStore(data, curSid) {
    if (!ticketStoreExists(root, env)) return;
    try {
      if (!existsSync16(adlcDir)) mkdirSync7(adlcDir, { recursive: true });
      const keys = Object.keys(data).filter((k) => k !== "_corrupted");
      for (const k of keys) if (data[k] && typeof data[k] === "object") data[k].baselineSig = computeBaselineSig(k, data[k], root, env);
      if (keys.length > MAX_TRACKED_SESSIONS) {
        const sorted = keys.filter((k) => k !== curSid).sort((a, b) => Boolean(data[a]?.ended) === Boolean(data[b]?.ended) ? (data[a]?.updatedAt ?? 0) - (data[b]?.updatedAt ?? 0) : data[a]?.ended ? -1 : 1);
        for (const k of sorted.slice(0, keys.length - MAX_TRACKED_SESSIONS)) delete data[k];
      }
      if (existsSync16(storePath) && lstatSync17(storePath).isSymbolicLink()) return;
      const tmp = `${storePath}.tmp.${process.pid}.${Date.now()}`;
      writeFileSync7(tmp, JSON.stringify(data, null, 2));
      renameSync3(tmp, storePath);
    } catch {
    }
  }
  function mutate(sid, fn, fallback) {
    if (!sid || !ticketStoreExists(root, env)) return fallback;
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
        const cf = join22(root, ".adlc", "current-ticket.json");
        if (existsSync16(cf)) try {
          const st = lstatSync17(cf);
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
        const st = lstatSync17(tp);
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
        st = lstatSync17(transcriptPath);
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
      const ch = detectEditChurn(s.edits, 3).filter((c) => !s.warned.includes(c.path));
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
    isCorrupted: () => existsSync16(join22(adlcDir, ".ledger-quarantine")) || Boolean(readStore()._corrupted),
    isInvalidated: (sid) => Boolean(sid && (existsSync16(join22(adlcDir, ".ledger-quarantine")) || readStore()[sid]?.invalidated || inMemorySessionSnapshots.get(snapKey(sid))?.invalidated || replayLedger()?.[sid]?.invalidated)),
    validateBaseline(sid) {
      if (!sid) return true;
      const store = readStore();
      if (store._corrupted && env?.ADLC_P4_ENFORCEMENT === "1") return false;
      const sn = inMemorySessionSnapshots.get(snapKey(sid));
      const s = store[sid];
      if (sn && (!s || !existsSync16(storePath) || s.invalidated || sn.invalidated || (s.depth ?? 0) < (sn.depth ?? 0) || (s.mutatingCalls ?? 0) < (sn.mutatingCalls ?? 0) || (s.totalCalls ?? 0) < (sn.totalCalls ?? 0) || sn.compacted && !s.compacted)) return false;
      if (!s) {
        const l = replayLedger()?.[sid];
        return !(l && ((l.mutatingCalls ?? 0) > 0 || (l.totalCalls ?? 0) > 0));
      }
      if (s.invalidated) return false;
      if (!s.baselineSig) return !((s.totalCalls ?? 0) > 0 || (s.depth ?? 0) > 0 || s.initialActiveTicket) && env?.ADLC_P4_ENFORCEMENT !== "1";
      return s.baselineSig === computeBaselineSig(sid, s, root, env);
    },
    validateLedger(sid) {
      if (!ticketStoreExists(root, env)) return true;
      if (!existsSync16(ledgerPath2)) {
        if (!existsSync16(storePath)) return true;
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
  if (!ticketStoreExists(root, env)) return { decision: "allow", reason: "repo not ADLC-initialized" };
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
  const { tier } = computeRiskTier(ticket);
  const depth = tracker?.depth?.(sessionID) ?? 0;
  if (sessionID && sessionID !== "default_session" && depth === 0) {
    const tp = resolveTranscriptPath({ conversationId: sessionID, env }) || (existsSync16(join22(root, "transcript.jsonl")) ? join22(root, "transcript.jsonl") : null);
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

// packages/hook-engine/lib/gemini-stop-verify.mjs
import { existsSync as existsSync18, lstatSync as lstatSync18 } from "node:fs";
import { join as join24 } from "node:path";
import { homedir as homedir4 } from "node:os";

// packages/gate-manifest/lib/session-usage.mjs
import { closeSync as closeSync15, constants as fsConstants9, fstatSync as fstatSync7, openSync as openSync15, readSync as readSync9 } from "node:fs";
import { join as join23 } from "node:path";

// packages/gate-manifest/lib/record.mjs
import { dirname as dirname17 } from "node:path";

// packages/gate-manifest/lib/sign.mjs
import { createHmac as createHmac5 } from "node:crypto";
function signEntry(key, entry) {
  if (isEd25519PrivateKey(key)) {
    return signEntryEd25519(key, entry);
  }
  return createHmac5("sha256", key).update(canonicalEntryBytes(entry)).digest("hex");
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

// packages/gate-manifest/lib/verify.mjs
function verify(dir = ADLC_DIR, { requireSignatures = true, requireEntries = false, key: keyParam, publicKey } = {}) {
  const key = validateKeyParam(keyParam);
  return verifyManifestForest(dir, { requireSignatures, requireEntries, key, publicKey });
}

// packages/gate-manifest/lib/segment-writer.mjs
import { existsSync as existsSync17, readFileSync as readFileSync18, mkdirSync as mkdirSync8, openSync as openSync14, writeFileSync as writeFileSync8, fsyncSync as fsyncSync5, closeSync as closeSync14 } from "node:fs";
import { dirname as dirname16 } from "node:path";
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
  mkdirSync8(segmentDirPath(dir), { recursive: true });
  return withLedgerLock(targetPath, () => appendLockedEntry(payload, resolved, targetPath, signatureVersion, key));
}
function appendLockedEntry(payload, resolved, targetPath, signatureVersion, key) {
  const content = existsSync17(targetPath) ? readFileSync18(targetPath, "utf8") : "";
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
  const fd = openSync14(targetPath, "a");
  try {
    writeFileSync8(fd, `${JSON.stringify(chained)}
`);
    fsyncSync5(fd);
  } finally {
    closeSync14(fd);
  }
  if (process.platform !== "win32") {
    const dirFd = openSync14(dirname16(targetPath), "r");
    try {
      fsyncSync5(dirFd);
    } finally {
      closeSync14(dirFd);
    }
  }
  return chained;
}

// packages/gate-manifest/lib/record.mjs
var RESERVED_CHAIN_FIELDS = ["seq", "prev", "sig", "sigVersion", "sigAlg", "segment", "anchor", "branch"];
function appendManifestEntry(payload, dir = ADLC_DIR, { signatureVersion = 2, cwd = dirname17(dir), key } = {}) {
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

// packages/gate-manifest/lib/session-usage.mjs
var MAX_MANIFEST_FILE_BYTES = 4 * 1024 * 1024;
var MAX_MANIFEST_LINES = 25e4;
function readBoundedStatus(filePath, maxBytes = MAX_MANIFEST_FILE_BYTES) {
  const flags = fsConstants9.O_RDONLY | (fsConstants9.O_NOFOLLOW ?? 0) | (fsConstants9.O_NONBLOCK ?? 0);
  let fd;
  try {
    fd = openSync15(filePath, flags);
  } catch (err) {
    if (err?.code === "ENOENT") return { status: "absent", content: null };
    return { status: "error", reason: `cannot open ${filePath}: ${err?.message ?? String(err)}` };
  }
  try {
    const st = fstatSync7(fd);
    if (!st.isFile()) return { status: "error", reason: `${filePath} is not a regular file` };
    if (st.size > maxBytes) return { status: "error", reason: `${filePath} exceeds ${maxBytes}-byte manifest scan bound` };
    const buf = Buffer.allocUnsafe(st.size);
    let offset = 0;
    while (offset < st.size) {
      const n = readSync9(fd, buf, offset, st.size - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    return { status: "ok", content: buf.toString("utf8", 0, offset) };
  } finally {
    closeSync15(fd);
  }
}
function parseStrictJsonl(filePath, { maxBytes = MAX_MANIFEST_FILE_BYTES, remainingLines = MAX_MANIFEST_LINES } = {}) {
  const read = readBoundedStatus(filePath, maxBytes);
  if (read.status === "absent") return { ok: true, entries: [], linesRead: 0 };
  if (read.status !== "ok") return { ok: false, entries: [], linesRead: 0, error: read.reason };
  const entries = [];
  let linesRead = 0;
  for (const line of read.content.split(/\r?\n/)) {
    const trimmed2 = line.trim();
    if (!trimmed2) continue;
    linesRead += 1;
    if (linesRead > remainingLines) {
      return { ok: false, entries: [], linesRead, error: `manifest scan exceeded ${MAX_MANIFEST_LINES}-line bound` };
    }
    let obj;
    try {
      obj = JSON.parse(trimmed2);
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
  const trimmed2 = rawContent.trim();
  const transcriptSha256 = sha2562(rawContent);
  const rawEntries = [];
  let parsedWhole = false;
  if (trimmed2.startsWith("{") && trimmed2.endsWith("}")) {
    try {
      const obj = JSON.parse(trimmed2);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        rawEntries.push(obj);
        for (const listKey of ["messages", "turns", "events", "items"]) {
          if (Array.isArray(obj[listKey])) rawEntries.push(...obj[listKey]);
        }
        parsedWhole = true;
      }
    } catch {
    }
  } else if (trimmed2.startsWith("[") && trimmed2.endsWith("]")) {
    try {
      const arr = JSON.parse(trimmed2);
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
  const rootManifest = join23(dir, "manifest.jsonl");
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
  const storeRead = readBoundedStatus(join23(dir, "manifest.d", ".store.json"));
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

// packages/hook-engine/lib/gemini-stop-verify.mjs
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
    const trimmed2 = item.trim();
    if (!trimmed2 || trimmed2.length > 200) continue;
    if (!GLOB_SAFE_RE.test(trimmed2)) continue;
    out.push(trimmed2);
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
    const curStat = lstatSync18(transcriptPath);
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
  if (!existsSync18(join24(adlcDir, "manifest.jsonl")) && !existsSync18(join24(adlcDir, "manifest.d"))) return;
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
    extractToolName: extractToolName2,
    extractArgs: extractArgs2,
    extractFilePaths: extractFilePaths2,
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
        const before = lstatSync18(tp);
        records = parseTranscriptRecords(tp, { readFull: true });
        const after = lstatSync18(tp);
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
        const name = extractToolName2({ toolCall: c }) || (c?.name ?? c?.toolName ?? c?.tool_name ?? "");
        const args = extractArgs2({ toolCall: c });
        const fps = extractFilePaths2({ toolCall: c });
        const isShell = isShellTool(name, args);
        const unboundUi = !fps.length && isNonFsUiTool(name, args) && !initialActiveId && !initialActive.conflict;
        const isMut = !isShell && !unboundUi && classifyTool(name, args) !== "readonly";
        const rawWd = extractToolWorkdir(args);
        const effAnchor = rawWd && typeof rawWd === "string" && rawWd.trim() ? resolveKernelDir(rawWd, fileAnchorBase) : fileAnchorBase;
        let callTargetsOuterOnly = false;
        if (isNested) {
          const fpRoots = fps.filter((p) => typeof p === "string" && p.trim()).map((p) => resolveTargetPathCandidates(p.trim(), effAnchor).kernelAbs).filter(Boolean).map((ap) => findAdlcRoot2(canonicalizeExisting2(ap), env) ?? findAdlcRoot2(ap, env)).filter(Boolean);
          const wdRoot = rawWd && typeof rawWd === "string" && rawWd.trim() ? findAdlcRoot2(canonicalizeExisting2(effAnchor), env) ?? findAdlcRoot2(effAnchor, env) : null;
          const allRoots = [...wdRoot ? [wdRoot] : [], ...fpRoots];
          if (allRoots.length > 0 && allRoots.every((cr) => canonicalizePath(cr) !== canonicalizePath(root))) {
            callTargetsOuterOnly = true;
          }
        }
        if (!callTargetsOuterOnly) rootCallSeq++;
        if (isMut && !callTargetsOuterOnly) mutatingCallSeq++;
        if (isMut) {
          const fpCands = fps.flatMap((p) => [p, ...resolveTargetPathCandidates(p, effAnchor).candidates]);
          if (fpCands.some((p) => GITATTRIBUTES_PATH_RE.test(p)) || overrideEscaped && fpCands.some((p) => overrideEscaped.test(p))) {
            return cont("Trust-root store or secret was modified during session.");
          }
          if (fpCands.some((p) => isTrustRootOrSecretPath(p, env))) {
            return cont("Tampering with trust-root secret or executable is strictly prohibited.");
          }
          if (fpCands.some((p) => {
            const nl = Math.max(p.lastIndexOf("\n"), p.lastIndexOf("\r"), p.lastIndexOf("\u2028"), p.lastIndexOf("\u2029"));
            const t = nl < 0 ? p : p.slice(nl + 1);
            return /\.jsonl$/i.test(t) && (nl < 0 ? /(^|[/\\])transcript/i : /[/\\]transcript/i).test(t.slice(0, -6));
          })) {
            return cont("Tampering with session transcript files is strictly prohibited.");
          }
          if (!callTargetsOuterOnly && fps.some((p) => {
            const r2 = resolveTargetPathCandidates(p, effAnchor);
            return !isPathInside(r2.kernelAbs || r2.abs, root);
          })) {
            return cont("File modification outside repository workspace detected.");
          }
          lastMut = callSeq;
          if (fps.length === 0) {
            pkgMut = true;
            const argsStr = JSON.stringify(args ?? {});
            if (/(^|[=\s"';,/])(\.adlc|\.adlc-secrets|\.adlc-runtime-secrets|\.system_generated)/i.test(argsStr) || argsStr.split(/[\r\n\u2028\u2029]/).some((ln) => {
              const m = /(^|[=\s"';,/])transcript/i.exec(ln);
              return Boolean(m && /\.jsonl/i.test(ln.slice(m.index + m[0].length)));
            })) {
              return cont("Trust-root store or secret was modified during session.");
            }
          }
          if (fps.some((p) => /(^|[/\\])(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/i.test(p))) {
            pkgMut = true;
          }
        } else if (isShell) {
          const cmd = extractCommandString(args);
          const normCmd = decodeBashAnsiCQuotes(String(cmd ?? "")).replace(/\\/g, "/");
          const shellAnchorBase = isNested ? outerWs : root;
          const actualCwd = rawWd && typeof rawWd === "string" && rawWd.trim() ? resolveKernelDir(rawWd, shellAnchorBase) : root;
          const allowImplicit = hasUnambiguousWorkspaceCwd2(payload, env, root);
          const ro = isReadonlyCommand(cmd, { root: callTargetsOuterOnly ? outerWs : root, cwd: actualCwd, env });
          if (!ro && (isTrustRootSecretAccess(cmd, overrideEscaped) || hasGitattributesShellAccess(cmd)) || hasShellTrustRootSecretAccess(cmd, { root, cwd: actualCwd, env }) || hasShellSymlinkOrSecretEscape(cmd, { root, cwd: actualCwd, env }) || !ro && normCmd.split(/[\r\n\u2028\u2029]/).some((ln) => {
            const m = /(^|[\s=;,"'/$.()[\]])transcript/i.exec(ln);
            return Boolean(m && /\.jsonl/i.test(ln.slice(m.index + m[0].length)));
          })) {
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
    if (trackedInitialPointer?.exists && !existsSync18(join24(root, ".adlc", "current-ticket.json"))) {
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
    const hasInfra = existsSync18(sessionsFile) || existsSync18(ledgerFile) || Boolean(tr.hasSnapshot?.(sid)) || Boolean(trackedInitialTicket) || trackedDepth > 0 || trackedTotal > 0;
    if (!hasInfra && mutatingCallSeq > 0) {
      return cont("Session tracking store was missing or deleted during verification.");
    }
    if (hasInfra && !existsSync18(sessionsFile) && (trackedDepth > 0 || trackedTotal > 0 || mutatingCallSeq > 0 || trackedInitialTicket)) {
      return cont("Session tracking store was missing or deleted during verification.");
    }
    if (hasInfra && existsSync18(sessionsFile)) {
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

// packages/hook-engine/lib/gemini-paths.mjs
import { existsSync as existsSync19, lstatSync as lstatSync19 } from "node:fs";
import { dirname as dirname18, isAbsolute as isAbsolute13, join as join25, resolve as resolve12, win32 } from "node:path";
var DELETE_OR_MOVE_RE = /^((?:delete|remove|rename|move)(?:file|dir|directory|folder|path|tree)|unlink|rmdir)$/;
function hasLstat(p) {
  try {
    lstatSync19(p);
    return true;
  } catch {
    return false;
  }
}
function deepestExistingAncestor(absPath) {
  if (typeof absPath !== "string" || !absPath || existsSync19(absPath)) return absPath;
  const hasDotDot = /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(absPath);
  const isWinDrive = /^[A-Za-z]:[\\/]/.test(absPath);
  const needResolve = hasDotDot || !isAbsolute13(absPath) && !isWinDrive;
  const src = needResolve ? isWinDrive && !isAbsolute13(absPath) ? win32.resolve(absPath) : resolve12(absPath) : absPath;
  if (needResolve && (existsSync19(src) || hasLstat(src))) return src;
  let rawSeps = 0;
  for (let i = 0; i < absPath.length; i += 1) if (absPath[i] === "/" || absPath[i] === "\\") rawSeps += 1;
  const norm = src.replace(/\\/g, "/");
  const seps = [];
  for (let i = 0; i < norm.length; i += 1) if (norm[i] === "/") seps.push(i);
  if (rawSeps < 32 && seps.length < 32) return absPath;
  if (seps.length === 0) return src;
  let lo = 0;
  let hi = seps.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    const idx = seps[mid];
    const pfx = idx === 0 ? src[0] : idx === 2 && src[1] === ":" ? src.slice(0, 3) : src.slice(0, idx);
    if (existsSync19(pfx)) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const bIdx = seps[best];
  return bIdx === 0 ? src[0] === "\\" ? "\\" : "/" : bIdx === 2 && src[1] === ":" ? src.slice(0, 3) : src.slice(0, bIdx);
}
function isGeminiDeleteOrMoveTool(tool) {
  return DELETE_OR_MOVE_RE.test(String(tool ?? "").toLowerCase().replace(/[^a-z]/g, ""));
}
function resolveGeminiDir(dir, base = process.cwd()) {
  if (typeof dir !== "string" || !dir.trim()) return null;
  return resolveKernelDir(dir.trim(), base);
}
function resolveGeminiTarget(rawPath, payload, env = null, deps = {}) {
  const { nonPluginCwd: nonPluginCwd2, extractCwdFromArgs: extractCwdFromArgs2, extractArgs: extractArgs2, WORKSPACE_KEYS: WORKSPACE_KEYS2 = [] } = deps;
  if (!rawPath) return { abs: null, anchored: false, kernelAbs: null, candidates: [], bases: [] };
  const norm = typeof rawPath === "string" ? rawPath.replace(/\\/g, "/") : String(rawPath);
  if (isAbsolute13(norm)) {
    const res = resolveTargetPathCandidates(norm, dirname18(norm));
    const candidates2 = [...new Set([res.kernelAbs, norm, ...res.candidates].filter(Boolean))];
    return { abs: norm, anchored: true, kernelAbs: res.kernelAbs || norm, candidates: candidates2, bases: [dirname18(norm)] };
  }
  const isObj = Boolean(payload) && typeof payload === "object" && !Array.isArray(payload);
  const wd = isObj && extractCwdFromArgs2 && extractArgs2 ? extractCwdFromArgs2(extractArgs2(payload)) : null;
  const ws = WORKSPACE_KEYS2.flatMap((k) => Array.isArray(payload?.[k]) ? payload[k] : []).find((s) => typeof s === "string" && s.trim()) ?? [
    payload?.cwd,
    payload?.workingDirectory,
    payload?.working_directory,
    payload?.workspaceRoot,
    env?.AGY_WORKSPACE,
    env?.ANTIGRAVITY_WORKSPACE,
    env?.GEMINI_WORKSPACE,
    env?.PROJECT_ROOT,
    env?.WORKSPACE_ROOT
  ].find((s) => typeof s === "string" && s.trim());
  const payloadCwd = [payload?.cwd, payload?.workingDirectory, payload?.working_directory].find((s) => typeof s === "string" && s.trim());
  let primaryBase = null;
  let lexicalAbs = null;
  if (ws) {
    const nonPlug = nonPluginCwd2?.() ?? process.cwd();
    const absWsLex = isAbsolute13(ws) ? ws : resolve12(nonPlug, ws);
    const absWs = resolveKernelDir(ws, nonPlug);
    if (typeof wd === "string" && wd.trim() && norm !== wd.trim().replace(/\\/g, "/")) {
      const w = wd.trim();
      const wdLex = isAbsolute13(w) ? w : resolve12(absWsLex, w);
      primaryBase = resolveKernelDir(w, absWs);
      lexicalAbs = join25(wdLex, norm);
    } else {
      primaryBase = absWs;
      lexicalAbs = join25(absWsLex, norm);
    }
  } else if (typeof wd === "string" && wd.trim() && isAbsolute13(wd.trim())) {
    const w = wd.trim();
    if (norm === w.replace(/\\/g, "/")) {
      const res = resolveTargetPathCandidates(w, dirname18(w));
      return {
        abs: w,
        anchored: true,
        kernelAbs: res.kernelAbs || w,
        candidates: [...new Set([res.kernelAbs, w, ...res.candidates].filter(Boolean))],
        bases: [dirname18(w)]
      };
    }
    primaryBase = resolveKernelDir(w, process.cwd());
    lexicalAbs = join25(w, norm);
  } else {
    return { abs: null, anchored: false, kernelAbs: null, candidates: [], bases: [] };
  }
  const bases = [primaryBase];
  if (!wd && payloadCwd) {
    const absPayloadCwd = resolveKernelDir(payloadCwd.trim(), primaryBase);
    if (absPayloadCwd !== primaryBase && (isPathInside(absPayloadCwd, primaryBase) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(payloadCwd))) {
      bases.push(absPayloadCwd);
    }
  }
  const primaryRes = resolveTargetPathCandidates(norm, primaryBase);
  const extraCands = [];
  let subdirKernel = null;
  for (let i = 1; i < bases.length; i += 1) {
    const r = resolveTargetPathCandidates(norm, bases[i]);
    if (i === 1) subdirKernel = r.kernelAbs || null;
    if (r.kernelAbs) extraCands.push(r.kernelAbs);
    extraCands.push(...r.candidates);
  }
  const kernelAbs = subdirKernel && (subdirKernel !== join25(bases[1], norm) || !isPathInside(subdirKernel, primaryBase)) ? subdirKernel : primaryRes.kernelAbs || lexicalAbs;
  const candidates = [...new Set([kernelAbs, primaryRes.kernelAbs, ...extraCands, ...primaryRes.candidates, lexicalAbs].filter(Boolean))];
  return { abs: lexicalAbs, anchored: true, kernelAbs, candidates, bases };
}
function anchorGeminiPath(rawPath, payload, env, deps) {
  const { abs, anchored } = resolveGeminiTarget(rawPath, payload, env, deps);
  return { abs, anchored };
}
function checkGeminiTargetRailsAndXwt(raw, target, {
  tool,
  args,
  wsRoot,
  outerWs,
  env,
  enforcing,
  findAdlcRoot: findAdlcRoot2,
  checkRail: checkRail2,
  railPreconditions: railPreconditions2
}) {
  const anchorWs = wsRoot ?? outerWs;
  const canonWs = anchorWs ? canonicalizePath(resolve12(anchorWs)) : null;
  const effSet = [];
  const seenEff = /* @__PURE__ */ new Set();
  const addEff = (r) => {
    if (!r) return;
    const c = canonicalizePath(resolve12(r));
    if (seenEff.has(c)) return;
    seenEff.add(c);
    effSet.push({ root: r, canon: c });
  };
  for (const cand of target.candidates) addEff(findAdlcRoot2(cand, env));
  if (target.abs) addEff(findAdlcRoot2(target.abs, env));
  for (const { root: eff, canon: effCanon } of effSet) {
    const effEnv = canonWs && effCanon !== canonWs ? envForLinkedWorktree(env) : env;
    for (const cand of target.candidates) {
      if (effSet.some((o) => o.canon !== effCanon && isPathInside(o.root, eff) && isPathInside(cand, o.root))) {
        continue;
      }
      const v = checkRail2({ filePath: cand, tool, toolArgs: args, root: eff, baseDir: target.bases[0] ?? eff, env: effEnv });
      if (v.decision === "deny") return { denyReason: `frozen rail \u2014 ${v.reason}`, primaryEff: eff };
    }
  }
  if (enforcing && typeof railPreconditions2 === "function") {
    const checkAncestorDir = isGeminiDeleteOrMoveTool(tool);
    const currentRoot = wsRoot ?? effSet[0]?.root ?? null;
    const selfCanon = currentRoot ? canonicalizePath(resolve12(currentRoot)) : null;
    const anchorRoots = [...new Set([wsRoot, outerWs, effSet[0]?.root, target.bases[0]].filter(Boolean))];
    const seenWts = /* @__PURE__ */ new Set();
    const wtEnv = envForLinkedWorktree(env);
    const linkedActiveRoots = [];
    for (const ar of anchorRoots) {
      for (const wt of discoverLinkedWorktrees(ar)) {
        const key = canonicalizePath(resolve12(wt));
        if (seenWts.has(key)) continue;
        if (!checkAncestorDir && selfCanon && key === selfCanon) continue;
        seenWts.add(key);
        const pre = railPreconditions2({ root: wt, env: wtEnv });
        if (pre.state === "active") {
          linkedActiveRoots.push({ root: wt, rails: pre.rails, ticketId: pre.activeId });
        } else if (pre.state === "deny") {
          linkedActiveRoots.push({ root: wt, rails: [], error: pre.reason });
        }
      }
    }
    if (linkedActiveRoots.length > 0) {
      for (const baseDir of target.bases.length ? target.bases : [anchorRoots[0]]) {
        const wtHit = checkLinkedWorktreeTarget(raw, {
          baseDir,
          currentRoot,
          checkAncestorDir,
          linkedActiveRoots
        });
        if (wtHit.hit) {
          const reason = wtHit.error ?? (wtHit.worktreeAncestor ? `ancestor directory of linked worktree "${wtHit.linkedWorktree}" with active frozen rails` : `frozen rail "${wtHit.rail}" in linked worktree "${wtHit.linkedWorktree}"`);
          return { denyReason: `frozen rail \u2014 ${reason}`, primaryEff: effSet[0]?.root ?? null };
        }
      }
    }
  }
  const primary = effSet[0] ?? null;
  const primaryEnv = primary && canonWs && primary.canon !== canonWs ? envForLinkedWorktree(env) : env;
  return { denyReason: null, primaryEff: primary?.root ?? null, primaryEnv };
}

// packages/hook-engine/lib/gemini-guard.mjs
var PLUGIN_ROOT = dirname19(dirname19(fileURLToPath4(import.meta.url)));
var TOOLCALL_KEYS = ["toolCall", "tool_call", "tool"];
var NAME_KEYS = ["name", "toolName", "tool_name"];
var ARGS_KEYS = ["args", "arguments", "params", "parameters", "input", "tool_input"];
var WORKSPACE_KEYS = ["workspacePaths", "workspace_paths", "workspaceRoots", "workspace_roots"];
var PATH_KEYS = /* @__PURE__ */ new Set(["targetfile", "absolutepath", "filepath", "path", "file_path", "target_file", "dest_file", "destfile", "dest", "destination", "destpath", "target", "file", "filename", "targetpath", "source", "sourcefile", "src", "src_file", "dst", "dst_file", "output", "output_file", "output_path", "out_file", "outfile", "outpath", "outputpath", "targetcontentpath", "targetdir", "target_dir"]);
var IGNORED_SCAN_KEYS = /* @__PURE__ */ new Set(["CommandLine", "command", "cmd", "code", "CodeContent", "content", "ReplacementContent", "TargetContent", "Instruction", "Description", "Prompt", "Message", "message"]);
var pass = () => ({ decision: "pass", allow_tool: true });
var deny = (r) => ({ decision: "deny", reason: `ADLC rails-guard: ${r}`, allow_tool: false, deny_reason: `ADLC rails-guard: ${r}` });
var forceAsk = (r, env) => env?.ADLC_HEADLESS === "1" ? deny(r) : { decision: "force_ask", reason: `ADLC rails-guard: ${r}`, allow_tool: false };
var isToolPayload = (p) => Boolean(p) && typeof p === "object" && !Array.isArray(p);
var realpathOr3 = (p) => {
  try {
    return existsSync20(p) ? realpathSync8(p) : p;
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
  if (ov && typeof ov === "string" && ov.trim() && existsSync20(isAbsolute14(ov.trim()) ? ov.trim() : join26(root, ov.trim()))) return true;
  return existsSync20(join26(root, ".adlc", "tickets.json")) || existsSync20(join26(root, ".adlc", "tickets", ".store.json"));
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
        if (isPath || kl === "uri" && (/^file:\/\//i.test(t) || !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(t))) out.add(decodeFileUriOrPath(t));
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
  if (!absPath || typeof absPath !== "string" || !isAbsolute14(absPath)) return null;
  const start = deepestExistingAncestor(absPath);
  const ov = env?.ADLC_TICKET_STORE || env?.ADLC_TICKETS || null;
  const homeDir = resolveUserHome(env) || homedir5();
  const baseOpts = { storeOverride: ov, homeDir, pluginDir: PLUGIN_ROOT, allowFileStart: true, preserveSpelling: true };
  if (ov && isAbsolute14(ov) && existsSync20(ov)) {
    const gitRoot = findInnermostCheckoutRoot(start, { ...baseOpts, storeOverride: null, requireStore: false });
    for (const er of [env?.AGY_WORKSPACE, env?.ANTIGRAVITY_WORKSPACE, env?.GEMINI_WORKSPACE, env?.PROJECT_ROOT, env?.WORKSPACE_ROOT].filter((r) => typeof r === "string" && r.trim() && isAbsolute14(r.trim()))) {
      if (isPathInside(absPath, er)) return preferInnermostCheckout(er, [start], baseOpts);
    }
    if (gitRoot) return gitRoot;
    let cur = start;
    try {
      if (!lstatSync20(start).isDirectory()) cur = dirname19(start);
    } catch {
      cur = dirname19(start);
    }
    const { root: fsRoot } = parse4(cur);
    const normHome = homeDir ? realpathOr3(resolve13(homeDir)) : null;
    while (true) {
      if (normHome && realpathOr3(cur) === normHome) break;
      if (existsSync20(join26(cur, ".adlc"))) return cur;
      if (cur === fsRoot) break;
      cur = dirname19(cur);
    }
    return null;
  }
  return findInnermostCheckoutRoot(start, baseOpts);
}
function declaredOuterWorkspace(payload, targetHint = null) {
  const base = nonPluginCwd() ?? process.cwd();
  const all = WORKSPACE_KEYS.flatMap((k) => Array.isArray(payload?.[k]) ? payload[k] : [payload?.[k]]).filter((s) => typeof s === "string" && s.trim()).map((s) => isAbsolute14(s.trim()) ? s.trim() : resolve13(base, s.trim()));
  if (!all.length) return null;
  return typeof targetHint === "string" && targetHint.trim() && isAbsolute14(targetHint.trim()) ? all.find((w) => isPathInside(targetHint.trim(), w)) ?? all[0] : all[0];
}
var TARGET_DEPS = { nonPluginCwd, extractCwdFromArgs, extractArgs, WORKSPACE_KEYS };
var anchorPath = (rawPath, payload, env = null) => anchorGeminiPath(rawPath, payload, env, TARGET_DEPS);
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
    if (isAbsolute14(raw)) {
      const rel = relative9(root, raw);
      if (!rel.startsWith("..")) custom.push(rel, `${rel}/**`);
    } else custom.push(join26(root, raw), `${join26(root, raw)}/**`);
  }
  return { state: "active", rails: [...declared, ...TRUST_ROOT_RAILS, ...custom], activeId: active.id };
}
function checkRail({ filePath, tool, toolArgs = null, root = process.cwd(), baseDir = root, env = process.env, isCaseInsensitiveFsFn = isCaseInsensitiveFs }) {
  if (classifyTool(tool, toolArgs) === "readonly") return { decision: "allow", reason: `tool "${tool}" is read-only` };
  const pre = railPreconditions({ root, env });
  if (pre.state !== "active") return { decision: pre.state === "deny" ? "deny" : "allow", reason: pre.reason };
  const abs = isAbsolute14(filePath) ? filePath : join26(root, filePath);
  const resolvedCands = filePath ? resolveTargetPathCandidates(filePath, baseDir ?? root).candidates.map((c) => resolveRailPath(c, root)) : [];
  const cands = /* @__PURE__ */ new Set([relative9(root, abs).replace(/\\/g, "/"), resolveRailPath(filePath, root), ...resolvedCands, abs.replace(/\\/g, "/"), realpathOr3(filePath).replace(/\\/g, "/")]);
  const insens = isCaseInsensitiveFsFn(root);
  const checkAnc = isGeminiDeleteOrMoveTool(tool);
  const hitRail = (r, np) => {
    const nr = r.replace(/\\/g, "/");
    return isAbsolute14(nr) ? nr === np || globMatch2(nr, np) || checkAnc && nr.startsWith(`${np.replace(/(?<!\/)\/+$/, "")}/`) : isRailMatch(nr, np, { checkAncestorDir: checkAnc });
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
    const rp = isAbsolute14(p) ? resolveGeminiDir(p, anchorBase ?? process.cwd()) : anchorBase ? resolveGeminiDir(p, anchorBase) : null;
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
  const toCan = (s) => canonicalizePath(isAbsolute14(s.trim()) ? resolve13(s.trim()) : resolve13(baseCwd, s.trim()));
  const uniq = [...new Set(WORKSPACE_KEYS.flatMap((k) => Array.isArray(payload?.[k]) ? payload[k] : [payload?.[k]]).filter((s) => typeof s === "string" && s.trim()).map(toCan))];
  const expDir = [payload?.cwd, payload?.workingDirectory, payload?.working_directory, payload?.workspaceRoot].find((s) => typeof s === "string" && s.trim());
  const expEnv = [env?.AGY_WORKSPACE, env?.ANTIGRAVITY_WORKSPACE, env?.GEMINI_WORKSPACE, env?.PROJECT_ROOT, env?.WORKSPACE_ROOT].find((s) => typeof s === "string" && s.trim());
  if (uniq.length > 1 && !expDir && !expEnv) return false;
  if (typeof expectedRoot === "string" && expectedRoot.trim()) {
    const imp = expDir ?? (uniq.length === 1 ? uniq[0] : null) ?? expEnv ?? (env === process.env ? nonPluginCwd() : null) ?? env?.PWD ?? env?.INIT_CWD ?? null;
    return Boolean(imp && toCan(imp) === canonicalizePath(resolve13(expectedRoot.trim())));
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
  const dyn = [payload?.cwd, payload?.workingDirectory, payload?.working_directory, payload?.workspaceRoot, ...[...wds, ...fps].filter((s) => typeof s === "string" && s.trim()).flatMap((s) => resolveTargetPathCandidates(s.trim(), outer ?? baseCwd).candidates), env === process.env ? nonPluginCwd() : null].filter((s) => typeof s === "string" && s.trim()).map((s) => deepestExistingAncestor(s));
  const upg = (c) => preferInnermostCheckout(c, dyn, { storeOverride, homeDir, pluginDir: PLUGIN_ROOT, allowFileStart: true, preserveSpelling: true }) ?? c;
  const cands = [payload?.cwd, payload?.workingDirectory, payload?.working_directory, payload?.workspaceRoot, ...WORKSPACE_KEYS.flatMap((k) => Array.isArray(payload?.[k]) ? payload[k] : [payload?.[k]]), env?.AGY_WORKSPACE, env?.ANTIGRAVITY_WORKSPACE, env?.GEMINI_WORKSPACE, env?.PROJECT_ROOT, env?.WORKSPACE_ROOT, env === process.env ? nonPluginCwd() : null, env?.PWD, env?.INIT_CWD, ...wds.filter(isAbsolute14)].filter((s) => typeof s === "string" && s.trim());
  for (const c of cands) {
    const ct = c.trim();
    const f = findAdlcRoot(/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(ct) ? resolveGeminiDir(ct, baseCwd) : isAbsolute14(ct) ? ct : join26(baseCwd, ct), env);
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
      const t = resolveGeminiTarget(raw, payload, env, TARGET_DEPS);
      const allP = [...new Set([raw, t.abs, t.kernelAbs, ...t.candidates].filter(Boolean))];
      if (allP.some((p) => guard(p, env))) return deny("frozen rail \u2014 modification of master key or trust-root session secrets is strictly prohibited");
      if (cls !== "readonly" && allP.some((p) => GITATTRIBUTES_PATH_RE.test(String(p)))) return deny("frozen rail \u2014 direct modification of .adlc/**, .booster/**, or .gitattributes is strictly prohibited");
    }
    const earlyBase = declaredOuterWorkspace(payload, wsRoot) ?? wsRoot ?? nonPluginCwd() ?? process.cwd();
    if (hasConflictingToolWorkdirs(args, earlyBase) || new Set(extractAllToolWorkdirs(args).map((w) => resolveGeminiDir(w, earlyBase))).size > 1) return deny("conflicting working directories in tool arguments \u2014 failing closed");
    const isShell = isShellTool(tool, args);
    const swd = !isShell ? extractCwdFromArgs(args) : null;
    if (enforcing && typeof swd === "string" && swd.trim()) {
      const swdReal = resolveGeminiDir(swd, earlyBase);
      const b = declaredOuterWorkspace(payload, swdReal) ?? wsRoot;
      if (!b || !isPathInside(swdReal, b)) return forceAsk("structured tool workdir targets path outside workspace", env);
    }
    if (cls === "readonly") {
      if (enforcing) {
        for (const raw of paths) if (raw && !isAbsolute14(raw.replace(/\\/g, "/"))) {
          const t = resolveGeminiTarget(raw, payload, env, TARGET_DEPS);
          const b = declaredOuterWorkspace(payload, t.kernelAbs ?? t.abs) ?? wsRoot;
          if (!t.anchored || !b || t.candidates.some((c) => !isPathInside(c, b))) return forceAsk(`relative path "${raw}" escapes workspace`, env);
        }
      }
      return pass();
    }
    if (paths.length > 0) {
      const cache = trackerCache ?? /* @__PURE__ */ new Map();
      const getT = (r, e = env) => cache.has(r) ? cache.get(r) : (cache.set(r, createPersistentTracker(r, e)), cache.get(r));
      for (const raw of paths) {
        const t = resolveGeminiTarget(raw, payload, env, TARGET_DEPS);
        if (!t.anchored) {
          if (enforcing) return forceAsk(`unanchorable relative path "${raw}"`, env);
          continue;
        }
        const abs = t.abs;
        const can = t.kernelAbs ?? canonicalizeExisting(abs);
        const b = declaredOuterWorkspace(payload, can) ?? declaredOuterWorkspace(payload, abs) ?? wsRoot;
        if (enforcing && ov && typeof ov === "string" && ov.trim()) {
          const ovAbs = isAbsolute14(ov.trim()) ? ov.trim() : resolve13(wsRoot ?? b ?? process.cwd(), ov.trim());
          const ovCan = canonicalizeExisting(ovAbs);
          if (t.candidates.some((p) => p === ovAbs || p === ovCan || isPathInside(p, ovAbs) || isPathInside(p, ovCan))) {
            return deny("frozen rail \u2014 direct modification of external ticket store is strictly prohibited");
          }
        }
        const checked = checkGeminiTargetRailsAndXwt(raw, t, { tool, args, wsRoot, outerWs: b, env, enforcing, findAdlcRoot, checkRail, railPreconditions });
        if (checked.denyReason) return deny(checked.denyReason);
        if (enforcing && b && !isPathInside(can, b)) return forceAsk(`target path "${raw}" mutates outside workspace`, env);
        const eff = checked.primaryEff;
        if (!eff) continue;
        const tr = getT(eff, checked.primaryEnv ?? env);
        const sid = resolveSessionId({ payload, env });
        if (enforcing) {
          if (tr?.isInvalidated?.(sid)) return deny("session invalidated due to secret disclosure \u2014 failing closed");
          const g = checkBuildGate({ sessionID: sid, tracker: tr, root: eff, env: checked.primaryEnv ?? env });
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
      const rawShellCwd = cw ?? [payload?.cwd, payload?.workingDirectory, payload?.working_directory].find((s) => typeof s === "string" && s.trim()) ?? null;
      const ec = (rawShellCwd ? resolveGeminiDir(rawShellCwd, earlyBase) : null) ?? wsRoot ?? process.cwd();
      const b = declaredOuterWorkspace(payload, cw ? ec : wsRoot) ?? wsRoot;
      if (cmd) {
        const ro = isReadonlyCommand(cmd, { root: b ?? ec, cwd: ec, env });
        if ((isTrustRootSecretAccess(cmd, ovRe) || hasGitattributesShellAccess(cmd)) && !ro) return deny("shell modification of ticket store or trust-root rails is strictly prohibited");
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
  const cmdCwdReal = cmdCwd ? resolveGeminiDir(cmdCwd, declaredOuterWorkspace(payload, wsRoot) ?? wsRoot ?? process.cwd()) : null;
  const cmdCwdRoot = cmdCwdReal ? findAdlcRoot(cmdCwdReal, env) : null;
  const pathRoots = /* @__PURE__ */ new Set();
  const extractedPaths = extractFilePaths(payload);
  for (const p of extractedPaths) {
    for (const c of resolveGeminiTarget(p, payload, env, TARGET_DEPS).candidates) {
      const r = findAdlcRoot(c, env);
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
  const isMut = isShell ? !isReadonlyCommand(cmd, { root: verTarget, cwd: cmdCwdReal ?? verTarget, env }) && !isVerificationCommand(cmd, { root: verTarget, workdirAnchorBase: declaredOuterWorkspace(payload, verTarget), toolArgs: args }) : isUnboundNonFsUi ? false : cls !== "readonly";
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
  const r = findAdlcRoot(isAbsolute14(root) ? root : join26(process.cwd(), root), env) ?? root;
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
  const r = findAdlcRoot(isAbsolute14(root) ? root : join26(process.cwd(), root), env) ?? root;
  console.log(`--- ADLC Gemini Doctor ---
Node Version: ${process.version}
Root Directory: ${r}
ADLC Ticket Store Present: ${storeExists(r, env)}
Active Ticket: ${resolveActiveTicketId2(r, env).id ?? "NONE"}
CI Rail Guard Workflow: ${existsSync20(join26(r, ".github/workflows/adlc-rails-guard.yml")) ? "PRESENT" : "MISSING"}`);
}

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
function formatHookOutput(harness, event, result = {}) {
  const proto = resolveHarnessProtocol(harness);
  const ev = canonicalEventName(event);
  const dec = String(result.decision ?? "").toLowerCase();
  const denied = dec === "deny" || dec === "block";
  const reason = result.reason ?? "";
  const context = result.additionalContext ?? result.advisory ?? "";
  let payload = {};
  let exitCode = 0;
  if (proto === "claude-code") {
    if (ev === "pretool" && denied) {
      payload = {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason
        }
      };
    } else if (ev === "stop" && denied) {
      payload = { decision: "block", reason };
    } else if ((ev === "session-start" || ev === "posttool") && context) {
      payload = {
        hookSpecificOutput: {
          hookEventName: ev === "session-start" ? "SessionStart" : "PostToolUse",
          additionalContext: context
        }
      };
    }
  } else if (proto === "codex") {
    if ((ev === "pretool" || ev === "stop") && denied) {
      payload = { decision: "block", reason };
      exitCode = 2;
    } else if (ev === "session-start" && context) {
      payload = {
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: context
        }
      };
    } else if (context) {
      payload = { systemMessage: context };
    }
  } else if (proto === "copilot") {
    if ((ev === "pretool" || ev === "stop") && denied) {
      payload = { reason: reason || "ADLC hook denied tool execution" };
    } else if (context) {
      payload = { additionalContext: context };
    }
  } else if (proto === "cursor") {
    if (ev === "pretool" && denied) {
      payload = { permission: "deny", user_message: reason, agent_message: reason };
    } else if (ev === "stop" && denied) {
      payload = { followup_message: reason };
    } else if (context) {
      payload = { additional_context: context };
    }
  } else if (proto === "gemini") {
    if (ev === "pretool") {
      if (denied) {
        payload = { decision: "deny", reason, allow_tool: false, deny_reason: reason };
      } else if (dec === "force_ask") {
        payload = { decision: "force_ask", reason, allow_tool: false };
      } else if (dec === "ask") {
        payload = { decision: "ask", reason };
      } else {
        payload = { decision: "pass", allow_tool: true };
      }
    } else if (ev === "stop") {
      payload = denied || dec === "continue" ? { decision: "continue", reason } : { decision: "stop" };
    } else if (context) {
      payload = { hookSpecificOutput: { additionalContext: context } };
    }
  } else if (proto === "opencode") {
    if ((ev === "pretool" || ev === "stop") && denied) {
      payload = { blocked: true, reason };
    } else if (context) {
      payload = { advisory: context };
    }
  } else if (proto === "pi") {
    if ((ev === "pretool" || ev === "stop") && denied) {
      payload = { block: true, reason };
    } else if (context) {
      payload = { advisory: context };
    }
  }
  return {
    exitCode,
    payload,
    stdout: Object.keys(payload).length > 0 ? `${JSON.stringify(payload)}
` : ""
  };
}

// packages/hook-engine/lib/gemini-dispatch.mjs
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
async function runGeminiHookCli(argv = process.argv.slice(2), env = process.env) {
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

// packages/hook-engine/lib/cli-gemini.mjs
var GEMINI_ENTRY_BASENAMES = /* @__PURE__ */ new Set([
  "cli-gemini.mjs",
  "adlc-rails-guard.bundle.mjs",
  "adlc-rails-guard.bundle.cjs"
]);
function isGeminiEntryFile(importMetaUrl) {
  try {
    const p = fileURLToPath5(importMetaUrl);
    let real = p;
    try {
      real = realpathSync9(p);
    } catch {
    }
    return GEMINI_ENTRY_BASENAMES.has(basename5(real));
  } catch {
    return false;
  }
}
if (isDirectEntry(import.meta.url, process.argv[1]) && isGeminiEntryFile(import.meta.url)) {
  runGeminiHookCli();
}
export {
  DECISION_LATTICE,
  DEFAULT_DEPTH_THRESHOLD,
  DEFAULT_ERROR_REPEAT_THRESHOLD,
  DEFAULT_FLAIL_THRESHOLD,
  DEFAULT_WINDOW,
  ERROR_LINE_RE,
  HARNESS_PROTOCOLS,
  HIGH_RISK_CATEGORIES,
  LOCK_TTL_MS,
  MANIFEST_PATH,
  MAX_SCAN_BYTES,
  MAX_TRACKED_SESSIONS,
  MAX_TRANSCRIPT_HASH_BYTES,
  MUTATING_TOOL_HINTS,
  NON_FS_UI_TOOL_NAMES2 as NON_FS_UI_TOOL_NAMES,
  PURE_READS,
  TRUST_ROOT_PATHS,
  TRUST_ROOT_RAILS,
  analyzeFlail,
  anchorPath,
  canonicalizeExisting,
  checkBuildGate,
  checkFlail,
  checkRail,
  classifyTool,
  computePrefixHash,
  computeRiskTier,
  createDepthTracker,
  createFlailTracker,
  createPersistentTracker,
  decide,
  decideBuildGate,
  deriveRiskSignals,
  detectEditChurn,
  detectRepeatedErrors,
  discoverRootFromTranscriptRecords,
  dispatchGeminiHook,
  enclosingAdlcRoot,
  evaluatePreTool,
  extractArgs,
  extractCommandString,
  extractCwdFromArgs,
  extractFilePaths,
  extractToolCalls,
  extractToolName,
  findAdlcRoot,
  flailMessage,
  formatHookOutput,
  getMasterKeyRaw,
  getOrCreateSessionSecret,
  getTestFilesMap,
  getTrustRootSecretHomes,
  hasCodeExecutionArgs,
  hasCommandLineArgs,
  hasDiscoverableTests,
  hasMutatingPayloadDeep,
  hasShellSymlinkOrSecretEscape,
  hasShellTrustRootSecretAccess,
  hasUnambiguousWorkspaceCwd,
  isAncestorDirOfRail,
  isCaseInsensitiveFs,
  isDirectoryDeletionCommand,
  isNodeTestFile,
  isNonFsUiTool,
  isReadonlyCommand,
  isSecretStatePath,
  isShellTool,
  isTrustRootOrSecretPath,
  isTrustRootSecretAccess,
  isUnauthorizedWorkspaceEscape,
  isVerificationCommand,
  judgeStaleLock,
  runGeminiHookCli as main,
  normalizeError,
  normalizeHookInput,
  normalizeToolName,
  onStop,
  parseTranscriptLines,
  parseTranscriptRecords,
  parseTranscriptSteps,
  postToolUse,
  preInvocation,
  printDoctor,
  printStatus,
  railHit,
  railPreconditions,
  readActiveTicketRails,
  readTextFileBounded,
  readTranscriptPrefixBounded,
  reclaimJudgedLock,
  resolveActiveTicketId2 as resolveActiveTicketId,
  resolveHarnessProtocol,
  resolveSessionId,
  resolveTranscriptPath,
  resolveUserHome,
  resolveWorkspaceRoot,
  rotateMasterKey,
  runFromStdin,
  sanitizeSessionId,
  tokenizeCommand2 as tokenizeCommand,
  unwrapCall,
  verifyPreExistingTestFiles
};
