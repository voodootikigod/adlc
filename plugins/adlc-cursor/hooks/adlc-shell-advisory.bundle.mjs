#!/usr/bin/env node

// plugins/adlc-cursor/hooks/adlc-shell-advisory.mjs
import { isAbsolute as isAbsolute14, resolve as resolve12 } from "node:path";

// plugins/adlc-cursor/rails-checker.mjs
import { isAbsolute as isAbsolute10, join as join19, relative as relative6 } from "node:path";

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
      if (existsSync5(segFile)) {
        lines = readFileSync5(segFile, "utf8").split("\n").filter((l) => l.trim() !== "");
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
function forestChainsIntact(dir, { key = null, publicKey = void 0 } = {}) {
  return verifyManifestForest(dir, { key, publicKey, requireSignatures: false }).valid;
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
    const resolved = resolveOpenSegment(dir, { cwd: dirname7(dir), key, publicKey });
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
      if (key) {
        entry.sigVersion = 2;
        if (isEd25519PrivateKey(key)) {
          entry.sigAlg = SIG_ALG_ED25519;
          entry.sig = signEntryEd25519(key, entry);
        } else {
          entry.sig = signV2(key, entry);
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
function bypassAuditPlan(before, { operation, evidenceRequired, key, allowUnsigned, root }) {
  if (!assertSignableTrustRootWrite(before.tickets, { key, allowUnsigned, root })) return null;
  return { gate: evidenceRequired ? `ticket-${operation}` : "ticket-mutation", storeHashBefore: before.hash };
}
function applyLegacyTransaction(store, tickets, { expectedSnapshotHash, operation = "update", evidenceRequired = false, ticketId = null, beforeTicketId = null, root = ".", faultInjector = null, lock: existingLock = null, key = null, allowUnsigned = false } = {}) {
  key = validateKeyParam(key);
  validateTickets(tickets);
  const transactionId = randomUUID3();
  const lock = existingLock ?? acquireTicketLock(root, { transactionId, command: `ticket:${operation}` });
  const transactionRoot = join13(root, TRANSACTION_DIRECTORY, transactionId);
  try {
    const before = store.load();
    if (expectedSnapshotHash && before.hash !== expectedSnapshotHash) throw conflict("STALE_SNAPSHOT", `expected ${expectedSnapshotHash}, found ${before.hash}`);
    const bypassAudit = transactionChangesAnything(before, tickets, []) ? bypassAuditPlan(before, { operation, evidenceRequired, key, allowUnsigned, root }) : null;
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
      key,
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
import { isAbsolute as isAbsolute5, join as join16, parse, relative as relative3, sep as sep2 } from "node:path";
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
  const curPathAt = (len) => len === 0 ? rootPrefix : join16(rootPrefix, curParts.slice(0, len).join(sep2));
  const curPath = () => curParts.length === 0 ? rootPrefix : join16(rootPrefix, curParts.join(sep2));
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
  const final = walked?.path ?? (isAbsolute5(filePath) ? filePath : join16(realRoot, filePath));
  const rel = relative3(realRoot, final);
  if (IS_WIN322) return rel.split("\\").join("/");
  if (!rel.includes("\\")) return rel;
  const backedByDisk = walked !== null ? relative3(realRoot, walked.existingPath).includes("\\") : lstatOrNull(final) !== null;
  if (!backedByDisk && !rel.includes("/")) {
    const winSegs = rel.split("\\");
    if (!winSegs.some((s) => s === "" || s === "." || s === "..") && lstatOrNull(join16(realRoot, ...winSegs)) !== null) {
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

// packages/core/lib/workspace-root.mjs
import { existsSync as existsSync13, readFileSync as readFileSync11, realpathSync as realpathSync3, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname as dirname11, isAbsolute as isAbsolute7, join as join17, relative as relative5, resolve as resolve7, sep as sep4 } from "node:path";

// packages/core/lib/workspace-path.mjs
import { lstatSync as lstatSync12, readdirSync as readdirSync5, readlinkSync as readlinkSync2, realpathSync as realpathSync2 } from "node:fs";
import { isAbsolute as isAbsolute6, parse as parse2, relative as relative4, resolve as resolve6, sep as sep3 } from "node:path";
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
  if (isAbsolute6(raw)) {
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
          entries = new Set(readdirSync5(dirPath));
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
    if (isAbsolute6(linkTarget)) {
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
  const lexical = looped ? resolve6(raw) : joinWithRoot(curRoot, curParts);
  const canonical = looped ? resolve6(raw) : joinTail(deepestReal, curParts, existingLen);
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
function canonicalizePath(targetPath) {
  if (typeof targetPath !== "string") return resolve6(targetPath);
  return resolveKernelPath(targetPath).canonical;
}
function isPathInside(childPath, parentPath) {
  if (typeof childPath !== "string" || !childPath.trim()) return false;
  if (typeof parentPath !== "string" || !parentPath.trim()) return false;
  const rel = relative4(canonicalizePath(parentPath), canonicalizePath(childPath));
  return rel === "" || !rel.startsWith("..") && !isAbsolute6(rel);
}

// packages/core/lib/workspace-root.mjs
var GITDIR_POINTER_MAX_BYTES = 4096;
function readSmallRegularFile(filePath) {
  const st = lstatSafe(filePath);
  if (!st || !st.isFile() || st.size > GITDIR_POINTER_MAX_BYTES) return null;
  try {
    return readFileSync11(filePath, "utf8");
  } catch {
    return null;
  }
}
function isCanonInside(childCanon, parentCanon) {
  const rel = relative5(parentCanon, childCanon);
  return rel === "" || !rel.startsWith("..") && !isAbsolute7(rel);
}
function inspectGitCheckout(dir) {
  if (typeof dir !== "string" || !dir.trim()) return null;
  const gitEntry = join17(dir, ".git");
  const stats = lstatSafe(gitEntry);
  if (!stats) return null;
  if (stats.isDirectory()) {
    if (!existsSync13(join17(gitEntry, "HEAD"))) return null;
    const realGitDir = canonicalizePath(gitEntry);
    return { kind: "repo", gitDir: realGitDir, commonGitDir: realGitDir };
  }
  if (!stats.isFile() || stats.size > GITDIR_POINTER_MAX_BYTES) return null;
  let content;
  try {
    content = readFileSync11(gitEntry, "utf8");
  } catch {
    return null;
  }
  const trimmed2 = content.trimStart();
  if (!trimmed2.startsWith("gitdir:")) return null;
  const firstLine = trimmed2.split(/\r?\n/, 1)[0];
  const rawPtr = firstLine.slice("gitdir:".length).trim();
  if (!rawPtr) return null;
  const resolvedGitDir = resolve7(dir, rawPtr);
  try {
    const realGitDir = realpathSync3(resolvedGitDir);
    const realDir = realpathSync3(dir);
    const backRaw = readSmallRegularFile(join17(realGitDir, "gitdir"));
    const commonRaw = readSmallRegularFile(join17(realGitDir, "commondir"));
    if (backRaw && commonRaw) {
      const backTrimmed = backRaw.trim();
      const commonTrimmed = commonRaw.trim();
      if (backTrimmed && commonTrimmed) {
        const realBackDir = realpathSync3(dirname11(resolve7(realGitDir, backTrimmed)));
        const realCommon = realpathSync3(resolve7(realGitDir, commonTrimmed));
        const realWorktrees = realpathSync3(join17(realCommon, "worktrees"));
        const relWt = relative5(realWorktrees, realGitDir);
        const underWorktrees = relWt !== "" && !relWt.startsWith("..") && !isAbsolute7(relWt);
        if (realBackDir === realDir && underWorktrees && !isCanonInside(realCommon, realDir) && existsSync13(join17(realCommon, "HEAD"))) {
          return { kind: "worktree", gitDir: realGitDir, commonGitDir: realCommon };
        }
      }
    }
    if (existsSync13(join17(realGitDir, "HEAD")) || existsSync13(join17(realGitDir, "commondir"))) {
      return { kind: "gitfile", gitDir: realGitDir, commonGitDir: null };
    }
  } catch {
    return null;
  }
  return null;
}
function hasTicketStoreAt(dir, storeOverride = null) {
  if (typeof dir !== "string" || !dir.trim()) return false;
  if (typeof storeOverride === "string" && storeOverride.trim() && !isAbsolute7(storeOverride)) {
    return existsSync13(join17(dir, storeOverride.trim()));
  }
  return existsSync13(join17(dir, ".adlc", "tickets", ".store.json")) || existsSync13(join17(dir, ".adlc", "tickets.json"));
}
function hasExternalAbsoluteStore(storeOverride) {
  return typeof storeOverride === "string" && storeOverride.trim().length > 0 && isAbsolute7(storeOverride.trim()) && existsSync13(storeOverride.trim());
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
        res = { ...res, lexical: dirname11(res.lexical), canonical: dirname11(res.canonical), missingDepth: res.missingDepth - 1 };
      } else if (res.looped && res.deepestRaw !== res.lexical) {
        res = { ...res, lexical: dirname11(res.lexical), canonical: dirname11(res.canonical) };
      } else {
        const useCanonParent = res.symlinkCrossed || res.missingDepth === 0 && Boolean(res.deepestStat?.isSymbolicLink());
        res = resolveKernelPath(dirname11(useCanonParent ? res.canonical : res.lexical));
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
  const isExternalOverride = trimmedOverride !== null && isAbsolute7(trimmedOverride);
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
    const parent = dirname11(nextBase);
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
  const outerLex = resolve7(trimmedOuter);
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
  const climbsOuter = outerResolved !== null && outerResolvedCanon !== outerCanon && isCanonInside(outerCanon, outerResolvedCanon) && (rawOuterInfo !== null || rawOuterStore && outerResolvedCheckout || relative5(resolve7(outerResolved), outerLex) !== relative5(outerResolvedCanon, outerCanon));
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
import { closeSync as closeSync9, lstatSync as lstatSync13, openSync as openSync9, readSync as readSync5, realpathSync as realpathSync4, statSync as statSync2 } from "node:fs";
import { delimiter, dirname as dirname12, isAbsolute as isAbsolute8, resolve as resolve8 } from "node:path";
import { fileURLToPath as fileURLToPath2, pathToFileURL } from "node:url";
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
    return realpath(selfPath) === realpath(resolve8(effectiveArgv1));
  } catch {
    try {
      const resolvedHref = pathToFileURL(resolve8(effectiveArgv1)).href;
      return importMetaUrl === resolvedHref || importMetaUrl === pathToFileURL(effectiveArgv1).href;
    } catch {
      return false;
    }
  }
}

// packages/hook-engine/lib/rail-policy.mjs
import { existsSync as existsSync14, lstatSync as lstatSync14, readdirSync as readdirSync6, readFileSync as readFileSync12 } from "node:fs";
import { dirname as dirname13, isAbsolute as isAbsolute9, join as join18, parse as parse3, resolve as resolve9 } from "node:path";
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
    return readFileSync12(filePath, "utf8");
  } catch {
    return null;
  }
}
function scanDotWorktreesDir(baseDir, addCandidate, maxEntries) {
  const wtBase = join18(baseDir, ".worktrees");
  try {
    const st = lstatSync14(wtBase);
    if (!st.isDirectory() || st.isSymbolicLink()) return;
  } catch {
    return;
  }
  let entries;
  try {
    entries = readdirSync6(wtBase, { withFileTypes: true });
  } catch {
    return;
  }
  let seen = 0;
  for (const ent of entries) {
    if (seen >= maxEntries) break;
    seen += 1;
    if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
    const candidate = join18(wtBase, ent.name);
    if (existsSync14(join18(candidate, ".git")) || hasTicketStoreAt(candidate)) {
      addCandidate(candidate);
    }
  }
}
function discoverLinkedWorktrees(root, { maxEntries = 256 } = {}) {
  if (!root || typeof root !== "string") return [];
  let selfCanon;
  try {
    selfCanon = canonicalizePath(resolve9(root));
  } catch {
    return [];
  }
  const found = /* @__PURE__ */ new Set();
  const addCandidate = (dir) => {
    if (!dir || typeof dir !== "string") return;
    try {
      if (!existsSync14(dir)) return;
      const c = canonicalizePath(resolve9(dir));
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
    const worktreesMetaDir = join18(info.commonGitDir, "worktrees");
    try {
      const wtSt = lstatSync14(worktreesMetaDir);
      if (wtSt.isDirectory() && !wtSt.isSymbolicLink()) {
        const entries = readdirSync6(worktreesMetaDir, { withFileTypes: true });
        let seen = 0;
        for (const ent of entries) {
          if (seen >= maxEntries) break;
          seen += 1;
          if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
          const entryDir = join18(worktreesMetaDir, ent.name);
          const rawGitdir = readSmallRegularFile2(join18(entryDir, "gitdir"));
          if (!rawGitdir) continue;
          const trimmed2 = rawGitdir.trim();
          if (!trimmed2) continue;
          const resolvedGitdir = isAbsolute9(trimmed2) ? trimmed2 : resolve9(entryDir, trimmed2);
          const wtRoot = dirname13(resolvedGitdir);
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
function kernelResolveSingle(p, base) {
  const origin = isAbsolute9(p) ? parse3(p).root : base;
  const rel = resolveRailPath(p, origin);
  return isAbsolute9(rel) ? rel : resolve9(origin, rel);
}
function resolveKernelDir(dir, fallbackBase = process.cwd()) {
  const raw = typeof dir === "string" ? dir.trim() : "";
  if (!raw) return fallbackBase;
  const fb = typeof fallbackBase === "string" && fallbackBase.trim() ? fallbackBase.trim() : process.cwd();
  try {
    const origin = isAbsolute9(raw) ? parse3(raw).root : kernelResolveSingle(fb, canonicalizePath(process.cwd()));
    return kernelResolveSingle(raw, origin);
  } catch {
    return canonicalizePath(isAbsolute9(raw) ? resolve9(raw) : resolve9(fb, raw));
  }
}
function resolveTargetPathCandidates(rawPath, baseDir = process.cwd()) {
  const raw = String(rawPath ?? "").trim();
  if (!raw) return { abs: "", canon: "", kernelAbs: "", candidates: [] };
  const anchor = typeof baseDir === "string" && baseDir.trim() ? baseDir : process.cwd();
  const abs = isAbsolute9(raw) ? resolve9(raw) : resolve9(anchor, raw);
  const canon = canonicalizePath(abs);
  let kernelAbs = canon;
  try {
    const realBase = resolveKernelDir(anchor, process.cwd());
    const kernelRel = resolveRailPath(raw, realBase);
    kernelAbs = isAbsolute9(kernelRel) ? kernelRel : resolve9(realBase, kernelRel);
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
  const selfRoot = currentRoot ? canonicalizePath(resolve9(currentRoot)) : null;
  for (const wt of linkedActiveRoots) {
    if (!wt?.root) continue;
    const wtRoot = canonicalizePath(resolve9(wt.root));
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
      if (rel === ".." || rel.startsWith("../") || isAbsolute9(rel)) continue;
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

// packages/hook-engine/lib/pretool.mjs
import { fileURLToPath as fileURLToPath3 } from "node:url";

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
var EXTENDED_FILE_PATH_KEY_SET = new Set(EXTENDED_FILE_PATH_KEYS.map((k) => k.toLowerCase()));

// plugins/adlc-cursor/constants.mjs
var SESSION_TTL_MS = 30 * 60 * 1e3;

// plugins/adlc-cursor/rails-checker.mjs
var TRUST_ROOT_RAILS = [...CANONICAL_IN_SESSION_TRUST_ROOT_RAILS];
var MUTATING_TOOL_HINTS = ["write", "edit", "replace", "patch", "create", "delete", "remove", "rename", "move", "apply", "insert", "append"];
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
function normalizeToolName(name) {
  return String(name ?? "").toLowerCase().replace(/[^a-z]/g, "");
}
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
  "terminalcommand"
]);
function isShellTool(name) {
  return SHELL_TOOL_NAMES.has(normalizeToolName(name));
}
var NON_MUTATING_STRUCTURED_TOOL_NAMES = /* @__PURE__ */ new Set(["todowrite", "creatediagram"]);
var NON_FS_UI_TOOL_NAMES = /* @__PURE__ */ new Set(["updatesteps", "todowrite", "taskboundary", "enterplanmode", "exitplanmode"]);
function isSmuggleCheckedUiTool(name) {
  const n = normalizeToolName(name);
  return NON_FS_UI_TOOL_NAMES.has(n) || NON_MUTATING_STRUCTURED_TOOL_NAMES.has(n);
}
var DELETE_OR_MOVE_TOOL_RE = /^((?:delete|remove|rename|move)(?:file|dir|directory|folder|path|tree)|unlink|rmdir)$/;
var UI_CMD_OR_CODE_KEY_RE = /^(?:command|cmd|commandline|command_line|exec|shell|terminal|script|code|eval|program|patch|diff|edits|changes|operations)$/i;
var UI_WORKDIR_KEY_RE = /^(?:cwd|dir_?path|working_?dir(?:ectory)?|work_?dir|root|directory)$/i;
var CURSOR_ENVELOPE_ROOT_KEYS = /* @__PURE__ */ new Set([
  "cwd",
  "root",
  "workspace_roots",
  "workspaceRoots",
  "workspace_root",
  "workspaceRoot",
  "project_root",
  "projectRoot"
]);
var CURSOR_INPUT_BAG_KEYS = ["tool_input", "toolInput", "input", "args", "arguments", "params", "parameters"];
var CURSOR_INPUT_BAG_KEY_SET = new Set(CURSOR_INPUT_BAG_KEYS);
function hasDisqualifyingUiArg(obj, { checkWorkdirs = true, skipTopKeys = null, depth = 0, active = /* @__PURE__ */ new Set() } = {}) {
  if (!obj || typeof obj !== "object") return false;
  if (depth > 5 || active.has(obj)) return true;
  active.add(obj);
  try {
    if (Array.isArray(obj)) {
      return obj.some((el) => hasDisqualifyingUiArg(el, { checkWorkdirs, depth: depth + 1, active }));
    }
    for (const [k, v] of Object.entries(obj)) {
      if (depth === 0 && skipTopKeys?.has(k)) continue;
      const nonEmpty = typeof v === "string" && v.trim().length > 0 || Array.isArray(v) && v.length > 0 || v && typeof v === "object" && Object.keys(v).length > 0;
      if (nonEmpty && (UI_CMD_OR_CODE_KEY_RE.test(k) || checkWorkdirs && UI_WORKDIR_KEY_RE.test(k))) {
        return true;
      }
      if (v && typeof v === "object" && hasDisqualifyingUiArg(v, { checkWorkdirs, depth: depth + 1, active })) {
        return true;
      }
    }
    return false;
  } finally {
    active.delete(obj);
  }
}
function isNonFsUiTool(name, payload = null) {
  if (!isSmuggleCheckedUiTool(name)) return false;
  if (!payload || typeof payload !== "object") return true;
  for (const bagKey of CURSOR_INPUT_BAG_KEYS) {
    const bag = payload[bagKey];
    if (!bag || typeof bag !== "object") continue;
    if (extractAllToolWorkdirs(bag).length > 0) return false;
    if (hasDisqualifyingUiArg(bag, { checkWorkdirs: true })) return false;
  }
  const topStripped = { ...payload };
  delete topStripped.cwd;
  if (extractAllToolWorkdirs(topStripped).length > 0) return false;
  const skipTop = /* @__PURE__ */ new Set([...CURSOR_ENVELOPE_ROOT_KEYS, ...CURSOR_INPUT_BAG_KEY_SET]);
  if (hasDisqualifyingUiArg(payload, { checkWorkdirs: true, skipTopKeys: skipTop })) return false;
  return true;
}
function isDeleteOrMoveTool(name) {
  return DELETE_OR_MOVE_TOOL_RE.test(normalizeToolName(name));
}
function classifyTool(name) {
  const n = normalizeToolName(name);
  if (!n) return "other";
  if (NON_MUTATING_STRUCTURED_TOOL_NAMES.has(n)) return "readonly";
  if (MUTATING_TOOL_HINTS.some((h) => n.includes(h))) return "mutating";
  if (PURE_READS.has(n)) return "readonly";
  return "other";
}
function canonicalizePath2(filePath, root) {
  const abs = isAbsolute10(filePath) ? filePath : join19(root, filePath);
  return relative6(root, abs).split("\\").join("/");
}
function railPreconditions({ root = process.cwd(), env = process.env } = {}) {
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
  return { state: "active", rails: [...declaredRails, ...TRUST_ROOT_RAILS], activeId: against.value.id };
}
function checkRail({ filePath, tool, root = process.cwd(), baseDir = root, env = process.env, checkAncestorDir = void 0 }) {
  if (classifyTool(tool) === "readonly" && !isSmuggleCheckedUiTool(tool)) {
    return { decision: "allow", reason: `tool "${tool}" is read-only` };
  }
  const pre = railPreconditions({ root, env });
  if (pre.state === "inactive") return { decision: "allow", reason: pre.reason };
  if (pre.state === "deny") return { decision: "deny", reason: pre.reason };
  const ancestorCheck = checkAncestorDir !== void 0 ? Boolean(checkAncestorDir) : isDeleteOrMoveTool(tool);
  const candidates = /* @__PURE__ */ new Set([canonicalizePath2(filePath, root), resolveRailPath(filePath, root)]);
  if (filePath) {
    for (const cand of resolveTargetPathCandidates(filePath, baseDir ?? root).candidates) {
      candidates.add(resolveRailPath(cand, root));
    }
  }
  for (const path of candidates) {
    const hit = pre.rails.find((rail) => isRailMatch(rail, path, { checkAncestorDir: ancestorCheck }));
    if (hit) {
      return { decision: "deny", reason: `frozen rail "${hit}" (active ticket ${pre.activeId})` };
    }
  }
  return { decision: "allow", reason: "path is not a frozen rail" };
}

// plugins/adlc-cursor/hooks/adlc-rails-guard.mjs
import { fileURLToPath as fileURLToPath4 } from "node:url";
import { isAbsolute as isAbsolute12, resolve as resolve10, relative as relative7, dirname as dirname15, basename as basename3, join as join21 } from "node:path";
import { realpathSync as realpathSync5, existsSync as existsSync16 } from "node:fs";

// plugins/adlc-cursor/lib/workspace-resolve.mjs
import { existsSync as existsSync15, mkdirSync as mkdirSync6, readFileSync as readFileSync13, renameSync as renameSync3, writeFileSync as writeFileSync6 } from "node:fs";
import { dirname as dirname14, isAbsolute as isAbsolute11, join as join20, normalize as normalize2, resolve as pathResolve } from "node:path";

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
    if (existsSync15(p)) return pathResolve(p);
  } catch {
  }
  return isAbsolute11(p) ? p : null;
}

// plugins/adlc-cursor/hooks/adlc-rails-guard.mjs
function realOr(p) {
  try {
    return realpathSync5(p);
  } catch {
    return p;
  }
}
function realpathDeepest(absPath) {
  return canonicalizePath(absPath);
}
var TOOL_NAME_KEYS = ["tool_name", "toolName", "tool", "name"];
var INPUT_BAG_KEYS = ["tool_input", "toolInput", "input", "args", "arguments", "params", "parameters"];
var PATH_KEYS = EXTENDED_FILE_PATH_KEYS;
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
function extractToolName(payload) {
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
var PATH_KEY_SET = new Set(PATH_KEYS.map((k) => k.toLowerCase()));
var BATCH_KEY_SET = new Set([...BATCH_KEYS, "paths", "file_paths", "filePaths"].map((k) => k.toLowerCase()));
var PATCH_TEXT_KEY_SET = new Set(PATCH_TEXT_KEYS.map((k) => k.toLowerCase()));
var INPUT_BAG_KEY_SET = new Set(INPUT_BAG_KEYS);
var URI_KEY_RE = /^(?:uri|file_?uri)$/i;
function extractFilePaths(payload) {
  const out = /* @__PURE__ */ new Set();
  const seen = /* @__PURE__ */ new Set();
  const addPath = (raw) => {
    if (typeof raw !== "string" || !raw.trim()) return;
    out.add(decodeFileUriOrPath(raw));
  };
  const addUri = (raw) => {
    if (typeof raw !== "string" || !raw.trim()) return;
    const trimmed2 = raw.trim();
    if (/^file:\/\//i.test(trimmed2) || !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed2)) {
      out.add(decodeFileUriOrPath(trimmed2));
    }
  };
  const walk2 = (node, depth, skipBags = false) => {
    if (!node || typeof node !== "object" || depth > 5 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const el of node) walk2(el, depth + 1);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (skipBags && INPUT_BAG_KEY_SET.has(k)) continue;
      const kl = k.toLowerCase();
      if (PATH_KEY_SET.has(kl)) {
        if (typeof v === "string" && v.trim()) addPath(v);
        else if (Array.isArray(v)) {
          for (const el of v) {
            if (typeof el === "string" && el.trim()) addPath(el);
            else if (el && typeof el === "object") walk2(el, depth + 1);
          }
        } else if (v && typeof v === "object") walk2(v, depth + 1);
      } else if (URI_KEY_RE.test(k)) {
        if (typeof v === "string" && v.trim()) addUri(v);
        else if (Array.isArray(v)) {
          for (const el of v) {
            if (typeof el === "string" && el.trim()) addUri(el);
            else if (el && typeof el === "object") walk2(el, depth + 1);
          }
        } else if (v && typeof v === "object") walk2(v, depth + 1);
      } else if (BATCH_KEY_SET.has(kl) && Array.isArray(v)) {
        for (const el of v) {
          if (typeof el === "string" && el.trim()) addPath(el);
          else if (el && typeof el === "object") walk2(el, depth + 1);
        }
      } else if (PATCH_TEXT_KEY_SET.has(kl) && typeof v === "string" && v.includes("*** ")) {
        collectPatchPaths2(v, out);
      } else if (v && typeof v === "object") {
        walk2(v, depth + 1);
      }
    }
  };
  if (payload && typeof payload === "object") {
    walk2(payload, 0, true);
    for (const bagKey of INPUT_BAG_KEYS) {
      if (payload[bagKey] && typeof payload[bagKey] === "object") walk2(payload[bagKey], 0, false);
    }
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
  const trimmed2 = raw.trim();
  if (!isAbsolute12(trimmed2)) return null;
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed2)) {
    return normalizeRootPath(resolveKernelDir(trimmed2));
  }
  return normalizeRootPath(trimmed2);
}
function extractPayloadWorkdirs(payload, fallbackBase) {
  const out = [];
  if (!payload || typeof payload !== "object") return out;
  for (const bagKey of INPUT_BAG_KEYS) {
    const bag = payload[bagKey];
    if (!bag || typeof bag !== "object") continue;
    for (const wd of extractAllToolWorkdirs(bag)) {
      const resolved = resolveKernelDir(wd, fallbackBase ?? process.cwd());
      if (resolved && !out.includes(resolved)) out.push(resolved);
    }
  }
  return out;
}
var EXPLICIT_WORKSPACE_KEYS = ["workspace_roots", "workspaceRoots", "workspace_root", "workspaceRoot", "project_root", "projectRoot", "root"];
function hasExplicitWorkspaceDeclaration(payload) {
  return Boolean(firstString(payload, EXPLICIT_WORKSPACE_KEYS));
}
function explicitWorkspaceRoots(payload) {
  const raw = [];
  if (payload && typeof payload === "object") {
    for (const k of EXPLICIT_WORKSPACE_KEYS) {
      const v = payload[k];
      if (typeof v === "string") raw.push(v);
      else if (Array.isArray(v)) {
        for (const e of v) if (typeof e === "string") raw.push(e);
      }
    }
  }
  return raw.map(absoluteRoot).filter((r) => r != null);
}
function hasLocalDefaultTicketStore(dir) {
  return existsSync16(join21(dir, ".adlc", "tickets", ".store.json")) || existsSync16(join21(dir, ".adlc", "tickets.json"));
}
function storeOverrideForNestedProbe(rawOverride, outerDir) {
  if (!rawOverride || typeof rawOverride !== "string" || !rawOverride.trim()) return null;
  const trimmed2 = rawOverride.trim();
  if (!isAbsolute12(trimmed2)) {
    const resolvedRel = resolve10(outerDir, trimmed2);
    return contains(outerDir, resolvedRel) && existsSync16(resolvedRel) ? trimmed2 : null;
  }
  return contains(outerDir, trimmed2) ? null : trimmed2;
}
function sanitizeDiscoveryStoreOverride(rawOverride, startDir, baseCwd = startDir) {
  if (typeof rawOverride !== "string" || !rawOverride.trim()) return null;
  const trimmed2 = rawOverride.trim();
  const resolvedStart = resolve10(startDir);
  const boundary = findInnermostCheckoutRoot(resolvedStart, {
    storeOverride: null,
    requireStore: false,
    allowFileStart: true,
    preserveSpelling: true
  });
  const anchor = boundary ?? resolvedStart;
  const anchorInfo = inspectGitCheckout(realpathDeepest(resolve10(anchor)));
  const anchorParent = dirname15(resolve10(anchor));
  const enclosing = anchorParent !== resolve10(anchor) ? findInnermostCheckoutRoot(anchorParent, {
    storeOverride: null,
    requireStore: true,
    preserveSpelling: true
  }) : null;
  if (isAbsolute12(trimmed2)) {
    if (enclosing && contains(enclosing, trimmed2) && !contains(anchor, trimmed2)) {
      return null;
    }
    if ((anchorInfo?.kind === "worktree" || enclosing) && hasLocalDefaultTicketStore(anchor) && !contains(anchor, trimmed2)) {
      return null;
    }
    return trimmed2;
  }
  const lexRel = relative7("/anchor", resolve10("/anchor", trimmed2));
  const escapesLexically = lexRel === ".." || lexRel.startsWith("../") || lexRel.startsWith("..\\") || isAbsolute12(lexRel);
  if (escapesLexically) {
    if (boundary && baseCwd) {
      const resolvedBase = resolve10(baseCwd);
      if (contains(boundary, resolvedBase)) {
        const fromBase = resolve10(resolvedBase, trimmed2);
        if (contains(boundary, fromBase) && existsSync16(fromBase)) {
          return fromBase;
        }
      }
    }
    return null;
  }
  if (boundary) {
    return contains(boundary, resolve10(boundary, trimmed2)) ? trimmed2 : null;
  }
  const atStart = resolve10(resolvedStart, trimmed2);
  if (existsSync16(atStart) && !contains(resolvedStart, atStart)) return null;
  return trimmed2;
}
function envForCheckoutRoot(checkoutRoot, outerAnchor, env) {
  if (!checkoutRoot || !env) return env;
  const sameAsOuter = !outerAnchor || realpathDeepest(resolve10(checkoutRoot)) === realpathDeepest(resolve10(outerAnchor));
  const checkoutInfo = inspectGitCheckout(realpathDeepest(resolve10(checkoutRoot)));
  const parentDir = dirname15(resolve10(checkoutRoot));
  const enclosingCheckout = parentDir !== resolve10(checkoutRoot) ? findInnermostCheckoutRoot(parentDir, {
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
      const trimmed2 = val.trim();
      if (isAbsolute12(trimmed2)) continue;
      if (!contains(checkoutRoot, resolve10(checkoutRoot, trimmed2)) && localStorePresent) {
        delete next[key];
      }
    }
    return next;
  }
  if (!sameAsOuter && (!contains(outerAnchor, checkoutRoot) || existsSync16(join21(checkoutRoot, ".adlc", "current-ticket.json")))) {
    delete next.ADLC_TICKET;
  }
  for (const key of ["ADLC_TICKET_STORE", "ADLC_TICKETS"]) {
    const val = next[key];
    if (typeof val !== "string" || !val.trim()) continue;
    const trimmed2 = val.trim();
    const resolvedRel = resolve10(checkoutRoot, trimmed2);
    const keepRelative = !isAbsolute12(trimmed2) && contains(checkoutRoot, resolvedRel) && existsSync16(resolvedRel);
    const outsideOuter = (sameAsOuter || !contains(outerAnchor, trimmed2)) && (!enclosingCheckout || !contains(enclosingCheckout, trimmed2) || contains(checkoutRoot, trimmed2));
    const keepExternal = isAbsolute12(trimmed2) && outsideOuter && !localStorePresent;
    if (!keepRelative && !keepExternal) {
      delete next[key];
    }
  }
  return next;
}
function resolveOwningInternal(payload, filePath, fallback, env = process.env) {
  const roots = candidateRoots(payload);
  const explicitRoots = explicitWorkspaceRoots(payload);
  const effectiveRoots = explicitRoots.length > 0 ? explicitRoots : roots;
  const rawStoreOverride = env?.ADLC_TICKET_STORE ?? env?.ADLC_TICKETS ?? null;
  const cwdOnlyRoot = roots.length > 0 && !hasExplicitWorkspaceDeclaration(payload);
  const base = effectiveRoots[0] ?? fallback ?? hostProjectRoot(env);
  const absFile = !filePath ? void 0 : isAbsolute12(filePath) ? resolve10(filePath) : base != null ? resolve10(base, filePath) : void 0;
  const climbIfCwdOnly = (chosen) => {
    if (!cwdOnlyRoot || !chosen) return chosen;
    const safeOverride = sanitizeDiscoveryStoreOverride(rawStoreOverride, chosen, chosen);
    return findInnermostCheckoutRoot(chosen, { storeOverride: safeOverride, preserveSpelling: true }) ?? chosen;
  };
  const rawPayloadCwd = typeof payload?.cwd === "string" && payload.cwd.trim() ? payload.cwd.trim() : null;
  const payloadCwd = absoluteRoot(rawPayloadCwd) ?? (rawPayloadCwd && base != null ? normalizeRootPath(resolveKernelDir(rawPayloadCwd, base)) : null);
  const rawCands = [];
  const anchorBases = [];
  const xwtAnchorBases = [];
  let primaryKernelAbs = null;
  let primaryLexAbs = null;
  let subKernelAbs = null;
  let subKernelEscapedViaSymlink = false;
  const extraWorkdirKernels = [];
  if (filePath && (isAbsolute12(filePath) || base != null)) {
    const primaryAnchor = base ?? dirname15(filePath);
    anchorBases.push(primaryAnchor);
    const primaryRes = resolveTargetPathCandidates(filePath, primaryAnchor);
    primaryKernelAbs = primaryRes.kernelAbs || null;
    primaryLexAbs = primaryRes.abs || null;
    if (primaryKernelAbs) rawCands.push(primaryKernelAbs);
    rawCands.push(...primaryRes.candidates);
    const subCandidates = [];
    if (!isAbsolute12(filePath) && payloadCwd && base != null && payloadCwd !== base) {
      if (contains(base, payloadCwd) && preferInnermostCheckout(base, [payloadCwd], { requireStore: false, preserveSpelling: true }) === base) {
        subCandidates.push({ dir: payloadCwd, isWorkdir: false });
      } else {
        xwtAnchorBases.push(payloadCwd);
        const cwdRes = resolveTargetPathCandidates(filePath, payloadCwd);
        if (cwdRes.kernelAbs) extraWorkdirKernels.push(cwdRes.kernelAbs);
        rawCands.push(...cwdRes.candidates);
      }
    }
    if (!isAbsolute12(filePath)) {
      for (const wd of extractPayloadWorkdirs(payload, payloadCwd ?? base)) {
        if (wd === primaryAnchor) continue;
        if (base != null && contains(base, wd) && preferInnermostCheckout(base, [wd], { requireStore: false, preserveSpelling: true }) === base) {
          if (!subCandidates.some((s) => s.dir === wd)) subCandidates.push({ dir: wd, isWorkdir: true });
        } else {
          xwtAnchorBases.push(wd);
          const wdRes = resolveTargetPathCandidates(filePath, wd);
          if (wdRes.kernelAbs) extraWorkdirKernels.push(wdRes.kernelAbs);
          rawCands.push(...wdRes.candidates);
        }
      }
    }
    for (const { dir } of subCandidates) {
      anchorBases.push(dir);
      const subRes = resolveTargetPathCandidates(filePath, dir);
      if (subRes.kernelAbs) {
        rawCands.push(subRes.kernelAbs);
        if (!subKernelAbs) {
          subKernelAbs = subRes.kernelAbs;
        }
        if (effectiveRoots.length > 0 && !effectiveRoots.some((r) => contains(climbIfCwdOnly(r), subRes.kernelAbs))) {
          subKernelEscapedViaSymlink = true;
          extraWorkdirKernels.push(subRes.kernelAbs);
        }
      }
      rawCands.push(...subRes.candidates);
    }
  }
  const targetCandidates = [...new Set(rawCands.filter(Boolean))];
  if (targetCandidates.length > 0) {
    const upgradeWorktree = (chosen) => {
      const climbed = climbIfCwdOnly(chosen);
      const expanded = [...new Set(targetCandidates.flatMap((p) => [p, realpathDeepest(p)]))];
      return preferInnermostCheckout(climbed, expanded, {
        storeOverride: storeOverrideForNestedProbe(rawStoreOverride, climbed),
        allowFileStart: true,
        preserveSpelling: true
      }) ?? climbed;
    };
    const climbedRoots = effectiveRoots.map((raw) => climbIfCwdOnly(raw));
    const bestRootContaining = (targetPath) => climbedRoots.filter((raw) => contains(raw, targetPath)).map((raw) => ({ raw, real: realpathDeepest(resolve10(raw)) })).sort((a, b) => b.real.length - a.real.length)[0] ?? null;
    const escapingExtraKernel = extraWorkdirKernels.find(
      (k) => !climbedRoots.some((r) => contains(r, k))
    ) ?? null;
    let owning = null;
    if (!subKernelEscapedViaSymlink && !escapingExtraKernel) {
      if (primaryKernelAbs) {
        owning = bestRootContaining(primaryKernelAbs);
        if (!owning && subKernelAbs && primaryKernelAbs === primaryLexAbs) {
          owning = bestRootContaining(subKernelAbs);
        }
      } else {
        owning = climbedRoots.filter((raw) => targetCandidates.some((c) => contains(raw, c))).map((raw) => ({ raw, real: realpathDeepest(resolve10(raw)) })).sort((a, b) => b.real.length - a.real.length)[0] ?? null;
      }
    }
    if (owning) {
      return {
        root: upgradeWorktree(owning.raw),
        absFile,
        outerRoot: owning.raw,
        candidates: targetCandidates,
        anchorBases,
        xwtAnchorBases
      };
    }
    const climbedBase = climbIfCwdOnly(base);
    const kernelTargets = [...new Set([escapingExtraKernel, primaryKernelAbs, subKernelAbs, ...extraWorkdirKernels].filter(Boolean))];
    const effectiveKernelTargets = kernelTargets.length > 0 ? kernelTargets : targetCandidates;
    const baseContainsKernel = climbedBase != null && !escapingExtraKernel && !subKernelEscapedViaSymlink && (primaryKernelAbs ? contains(climbedBase, primaryKernelAbs) || Boolean(subKernelAbs) && primaryKernelAbs === primaryLexAbs && contains(climbedBase, subKernelAbs) : targetCandidates.some((c) => contains(climbedBase, c)));
    const kernelEscaped = climbedRoots.length > 0 && !owning || climbedBase != null && !baseContainsKernel;
    if (climbedBase != null && kernelEscaped) {
      const searchRoots = [...new Set([climbedBase, ...climbedRoots].filter(Boolean))];
      let linkedOwner = null;
      for (const sr of searchRoots) {
        linkedOwner = discoverLinkedWorktrees(sr).find(
          (wt) => effectiveKernelTargets.some((c) => contains(wt, c))
        ) ?? null;
        if (linkedOwner) break;
      }
      if (linkedOwner) {
        return {
          root: linkedOwner,
          absFile,
          outerRoot: climbedBase,
          candidates: targetCandidates,
          anchorBases,
          xwtAnchorBases
        };
      }
    }
    if (fallback == null && climbedBase != null && kernelEscaped) {
      return { root: null, absFile, outerRoot: null, candidates: targetCandidates, anchorBases, xwtAnchorBases };
    }
    if (climbedBase != null) {
      return {
        root: upgradeWorktree(climbedBase),
        absFile,
        outerRoot: climbedBase,
        candidates: targetCandidates,
        anchorBases,
        xwtAnchorBases
      };
    }
  }
  const climbedForBase = base != null ? climbIfCwdOnly(base) : null;
  const resolvedBase = climbedForBase != null ? preferInnermostCheckout(climbedForBase, [payloadCwd ?? payload?.cwd], {
    storeOverride: storeOverrideForNestedProbe(rawStoreOverride, climbedForBase),
    preserveSpelling: true
  }) ?? climbedForBase : null;
  return { root: resolvedBase, absFile, outerRoot: climbedForBase, candidates: targetCandidates, anchorBases, xwtAnchorBases };
}
function resolveOwning(payload, filePath, fallback, env = process.env) {
  const { root, absFile } = resolveOwningInternal(payload, filePath, fallback, env);
  return { root, absFile };
}
function contains(root, absFile) {
  const rel = relative7(realpathDeepest(resolve10(root)), realpathDeepest(absFile));
  return rel === "" || !rel.startsWith("..") && !isAbsolute12(rel);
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
function decide(payload, { root, env = process.env } = {}) {
  try {
    const tool = extractToolName(payload);
    const filePaths = extractFilePaths(payload);
    if (!filePaths.length) {
      const cls = classifyTool(tool);
      const isUiTool = isSmuggleCheckedUiTool(tool);
      const cleanUiTool = isUiTool && isNonFsUiTool(tool, payload);
      if (cls === "readonly" && (!isUiTool || cleanUiTool)) {
        return { permission: "allow" };
      }
      if (cls === "other" && isShellTool(tool)) {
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
      const rawPayloadCwd2 = typeof payload?.cwd === "string" && payload.cwd.trim() ? payload.cwd.trim() : null;
      const resolvedPayloadCwd = root == null && rawPayloadCwd2 ? normalizeRootPath(resolveKernelDir(rawPayloadCwd2, rawRoots[0])) : null;
      const explicitRoots = explicitWorkspaceRoots(payload);
      const climbedCwd = resolvedPayloadCwd ? findInnermostCheckoutRoot(resolvedPayloadCwd, {
        storeOverride: sanitizeDiscoveryStoreOverride(rawStoreOverride, resolvedPayloadCwd, resolvedPayloadCwd),
        preserveSpelling: true
      }) ?? resolvedPayloadCwd : null;
      const climbedPayloadCwd = climbedCwd && !(explicitRoots.some((er) => contains(er, resolvedPayloadCwd)) && !explicitRoots.some((er) => contains(er, climbedCwd))) ? climbedCwd : null;
      const effectiveRawRoots = climbedPayloadCwd && !rawRoots.includes(climbedPayloadCwd) ? [...rawRoots, climbedPayloadCwd] : rawRoots;
      const rootPairs = effectiveRawRoots.map((r) => {
        const climbed = root == null && cwdOnly ? findInnermostCheckoutRoot(r, {
          storeOverride: sanitizeDiscoveryStoreOverride(rawStoreOverride, r, r),
          preserveSpelling: true
        }) ?? r : r;
        const chosen = preferInnermostCheckout(climbed, [resolvedPayloadCwd ?? absoluteRoot(payload?.cwd) ?? payload?.cwd], {
          storeOverride: storeOverrideForNestedProbe(rawStoreOverride, climbed),
          preserveSpelling: true
        }) ?? climbed;
        return { root: chosen, outerRoot: climbed };
      });
      const states = rootPairs.map(
        ({ root: r, outerRoot }) => railPreconditions({ root: r, env: envForCheckoutRoot(r, outerRoot, env) })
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
      if (!cleanUiTool && env?.ADLC_P4_ENFORCEMENT !== "0") {
        const wtEnv = envForLinkedWorktree(env);
        const seenWts = /* @__PURE__ */ new Set();
        for (const { root: r, outerRoot } of rootPairs) {
          for (const anchor of [r, outerRoot]) {
            if (!anchor) continue;
            for (const wt of discoverLinkedWorktrees(anchor)) {
              const realWt = realpathDeepest(resolve10(wt));
              if (seenWts.has(realWt)) continue;
              seenWts.add(realWt);
              const wtPre = railPreconditions({ root: wt, env: wtEnv });
              if (wtPre.state === "deny") {
                return {
                  permission: "deny",
                  user_message: `ADLC rails-guard: blocked "${tool || "unknown"}" \u2014 ${wtPre.reason}`,
                  agent_message: `The linked worktree rail trust state failed closed: ${wtPre.reason}. Fix the ticket/rail state rather than working around the guard.`
                };
              }
              if (wtPre.state === "active") {
                return {
                  permission: "deny",
                  user_message: `ADLC rails-guard: blocked "${tool || "unknown"}" \u2014 a structured mutating tool with no verifiable target path while linked worktree enforcement is active`,
                  agent_message: `A structured mutating tool (or disqualified UI tool) reached the rail guard while a linked worktree has active frozen rails, but exposed no inspectable file path, so it cannot be verified against the frozen rails and is denied.`
                };
              }
            }
          }
        }
      }
      return { permission: "allow" };
    }
    if (classifyTool(tool) === "readonly" && !isSmuggleCheckedUiTool(tool)) {
      return { permission: "allow" };
    }
    const checkAncestorDir = isDeleteOrMoveTool(tool) || isSmuggleCheckedUiTool(tool);
    const rawPayloadCwd = typeof payload?.cwd === "string" && payload.cwd.trim() ? payload.cwd.trim() : null;
    const payloadCwd = absoluteRoot(rawPayloadCwd) ?? (rawPayloadCwd && root != null ? normalizeRootPath(resolveKernelDir(rawPayloadCwd, root)) : null);
    const explicitDeclared = explicitWorkspaceRoots(payload);
    const declaredRoots = root == null && explicitDeclared.length > 0 ? explicitDeclared : candidateRoots(payload);
    const owners = filePaths.map((filePath) => {
      if (root != null) {
        const explicitBases = [root];
        if (!isAbsolute12(filePath) && payloadCwd && payloadCwd !== root) {
          explicitBases.push(payloadCwd);
        }
        if (!isAbsolute12(filePath)) {
          for (const wd of extractPayloadWorkdirs(payload, payloadCwd ?? root)) {
            if (!explicitBases.includes(wd)) explicitBases.push(wd);
          }
        }
        const explicitCandidates = [
          ...new Set(explicitBases.flatMap((b) => resolveTargetPathCandidates(filePath, b).candidates))
        ];
        return {
          filePath,
          owned: {
            root,
            absFile: void 0,
            outerRoot: root,
            candidates: explicitCandidates,
            anchorBases: explicitBases,
            xwtAnchorBases: payloadCwd && payloadCwd !== root && !contains(root, payloadCwd) ? [payloadCwd] : []
          }
        };
      }
      return { filePath, owned: resolveOwningInternal(payload, filePath, void 0, env) };
    });
    if (owners.some(({ owned }) => owned.root == null)) return unresolvedRootVerdict(tool, env);
    for (const { filePath, owned } of owners) {
      const targetEnv = envForCheckoutRoot(owned.root, owned.outerRoot, env);
      const candsToCheck = owned.candidates?.length ? owned.candidates : [owned.absFile ?? filePath];
      for (const cand of candsToCheck) {
        const verdict = checkRail({
          filePath: cand,
          tool,
          root: owned.root,
          baseDir: owned.anchorBases?.[0] ?? owned.root,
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
      if (declaredRoots.length > 0) {
        const realOwned = realpathDeepest(resolve10(owned.root));
        const seenSibs = /* @__PURE__ */ new Set([realOwned]);
        for (const sibRoot of declaredRoots) {
          const realSib = realpathDeepest(resolve10(sibRoot));
          if (seenSibs.has(realSib)) continue;
          seenSibs.add(realSib);
          const ownedNestedInSib = contains(sibRoot, owned.root);
          for (const cand of candsToCheck) {
            if (!contains(sibRoot, cand)) continue;
            if (ownedNestedInSib && contains(owned.root, cand)) continue;
            const sibVerdict = checkRail({
              filePath: cand,
              tool,
              root: sibRoot,
              baseDir: sibRoot,
              env: envForCheckoutRoot(sibRoot, sibRoot, env),
              checkAncestorDir
            });
            if (sibVerdict.decision === "deny") {
              return {
                permission: "deny",
                user_message: `ADLC rails-guard: blocked edit to ${sibVerdict.reason}`,
                agent_message: `This path is a FROZEN ADLC rail: ${sibVerdict.reason}. Do not edit it during the active build. If the rail must change, update the ticket spec and re-freeze \u2014 do not work around the guard.`
              };
            }
          }
        }
      }
      if (env?.ADLC_P4_ENFORCEMENT !== "0") {
        const realOwnedRoot = realpathDeepest(resolve10(owned.root));
        const seenWts = /* @__PURE__ */ new Set([realOwnedRoot]);
        const candidateWts = [];
        const addWt = (wt) => {
          if (!wt) return;
          const realWt = realpathDeepest(resolve10(wt));
          if (seenWts.has(realWt)) return;
          seenWts.add(realWt);
          candidateWts.push(wt);
        };
        for (const wt of discoverLinkedWorktrees(owned.root)) addWt(wt);
        if (owned.outerRoot && owned.outerRoot !== owned.root) {
          addWt(owned.outerRoot);
          for (const wt of discoverLinkedWorktrees(owned.outerRoot)) addWt(wt);
        }
        const wtEnv = envForLinkedWorktree(env);
        const linkedActiveRoots = [];
        for (const wt of candidateWts) {
          const wtPre = railPreconditions({ root: wt, env: wtEnv });
          if (wtPre.state === "active") {
            linkedActiveRoots.push({ root: wt, rails: wtPre.rails, ticketId: wtPre.activeId });
          } else if (wtPre.state === "deny") {
            linkedActiveRoots.push({ root: wt, rails: [], error: wtPre.reason });
          }
        }
        if (linkedActiveRoots.length > 0) {
          const checkBases = [...new Set([
            ...owned.anchorBases?.length ? owned.anchorBases : [owned.root],
            ...!isAbsolute12(filePath) && payloadCwd ? [payloadCwd] : [],
            ...owned.xwtAnchorBases ?? []
          ].filter(Boolean))];
          for (const baseDir of checkBases) {
            const wtHit = checkLinkedWorktreeTarget(filePath, {
              baseDir,
              currentRoot: owned.root,
              checkAncestorDir,
              linkedActiveRoots
            });
            if (wtHit.hit) {
              const reason = wtHit.error ?? (wtHit.worktreeAncestor ? `ancestor directory of linked worktree "${wtHit.linkedWorktree}" with active frozen rails${wtHit.ticketId ? ` (active ticket ${wtHit.ticketId})` : ""}` : `frozen rail "${wtHit.rail}" in linked worktree "${wtHit.linkedWorktree}"${wtHit.ticketId ? ` (active ticket ${wtHit.ticketId})` : ""}`);
              return {
                permission: "deny",
                user_message: `ADLC rails-guard: blocked edit to ${reason}`,
                agent_message: `This path targets a frozen rail or active linked worktree: ${reason}. Do not work around the guard.`
              };
            }
          }
        }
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
async function readStdin2() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}
async function main() {
  let payload = {};
  const raw = await readStdin2();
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
  const verdict = decide(payload, { env: process.env });
  process.stdout.write(JSON.stringify(verdict));
}
if (isDirectEntry(import.meta.url, process.argv[1]) && basename3(realOr(fileURLToPath4(import.meta.url))) === "adlc-rails-guard.mjs") {
  main();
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
var TRUST_ROOT_RAILS2 = TRUST_ROOTS.inSessionTrustRoots;

// packages/hook-engine/lib/session-tracker.mjs
var MAX_TRANSCRIPT_HASH_BYTES = 16 * 1024 * 1024;
var HARD_MAX_LEDGER_BYTES = 2 * 1024 * 1024;
var MAX_LEDGER_RECORD_BYTES = 16 * 1024;
var ZERO_MAC = "0".repeat(64);

// packages/hook-engine/lib/gemini-guard.mjs
import { fileURLToPath as fileURLToPath5 } from "node:url";
import { dirname as dirname16, isAbsolute as isAbsolute13, join as join22, parse as parse4, relative as relative8, resolve as resolve11 } from "node:path";
var PLUGIN_ROOT = dirname16(dirname16(fileURLToPath5(import.meta.url)));

// plugins/adlc-cursor/hooks/adlc-shell-advisory.mjs
var COMMAND_KEYS = ["command", "cmd", "command_line", "commandLine", "script", "shell_command", "shellCommand", "text"];
function extractCommand(payload) {
  if (!payload || typeof payload !== "object") return "";
  for (const k of COMMAND_KEYS) {
    const v = payload[k];
    if (typeof v === "string" && v.trim()) return v;
  }
  for (const bag of ["tool_input", "toolInput", "input"]) {
    const b = payload[bag];
    if (b && typeof b === "object") {
      for (const k of COMMAND_KEYS) {
        const v = b[k];
        if (typeof v === "string" && v.trim()) return v;
      }
    }
  }
  return "";
}
var WRITE_INDICATOR_RE = /(?:>>?|\b(?:rm|mv|cp|tee|dd|truncate|touch|ln|install|rsync|shred|unlink)\b|\b(?:sed|perl)\b(?:(?!\b(?:sed|perl)\b)[^|;&])*\s-[a-zA-Z]*i)/;
function literalPrefix(glob) {
  const idx = glob.search(/[*?[\]{]/);
  const prefix = idx === -1 ? glob : glob.slice(0, idx);
  return prefix.length >= 3 ? prefix : null;
}
function formatAdvisory(list, detail = null) {
  const suffix = detail ? ` (${detail})` : "";
  return {
    permission: "allow",
    // NEVER deny — advisory by design
    user_message: `ADLC shell advisory: this command appears to write to or obscure access to a frozen rail / trust root (${list})${suffix}.`,
    agent_message: `ADVISORY (not a block): this shell command looks like it writes to or cannot be verified against an ADLC frozen rail or trust root (${list})${suffix}. Shell writes are not rail-gated in-session. The commit-time CI rail-freeze gate catches rail edits regardless of how they were made, but only for rails ALREADY FROZEN ON THE BASE BRANCH \u2014 a rail first declared on this branch and edited in the same PR is NOT caught until it lands on base (see ADR-0006 "Known scope limit"). If the rail must change, update the ticket spec and re-freeze instead.`
  };
}
function adviseShell(payload, { root, env = process.env } = {}) {
  try {
    const command = extractCommand(payload);
    if (!command) return { permission: "allow" };
    const owningRoot = root ?? resolveOwning(payload, void 0, void 0, env).root ?? process.cwd();
    const effectiveEnv = envForCheckoutRoot(owningRoot, owningRoot, env);
    const payloadDeclaredRoots = candidateRoots(payload);
    let rails = [];
    let primaryActive = false;
    const pre = railPreconditions({ root: owningRoot, env: effectiveEnv });
    if (pre.state === "active") {
      rails = pre.rails;
      primaryActive = true;
    } else if (ticketStoreExists(owningRoot, effectiveEnv.ADLC_TICKET_STORE ?? effectiveEnv.ADLC_TICKETS ?? null)) {
      rails = [...TRUST_ROOT_RAILS];
    }
    const anchorBases = [owningRoot];
    const addAnchor = (rawDir) => {
      if (typeof rawDir !== "string" || !rawDir.trim()) return;
      const r = resolveKernelDir(rawDir.trim(), owningRoot);
      if (r && !anchorBases.includes(r)) anchorBases.push(r);
    };
    if (typeof payload?.cwd === "string" && payload.cwd.trim()) {
      const trimmedCwd = payload.cwd.trim();
      if (isAbsolute14(trimmedCwd) || root != null || payloadDeclaredRoots.length > 0) {
        addAnchor(trimmedCwd);
      }
    }
    for (const bagKey of ["tool_input", "toolInput", "input", "args", "arguments"]) {
      if (payload?.[bagKey] && typeof payload[bagKey] === "object") {
        for (const wd of extractAllToolWorkdirs(payload[bagKey])) addAnchor(wd);
      }
    }
    for (const wd of extractAllToolWorkdirs(payload)) {
      if (wd !== payload?.cwd) addAnchor(wd);
    }
    const linkedActive = [];
    const seenLinked = /* @__PURE__ */ new Set();
    const wtEnv = envForLinkedWorktree(env);
    const addLinkedFrom = (anchorRoot) => {
      for (const wt of discoverLinkedWorktrees(anchorRoot)) {
        const key = canonicalizePath(resolve12(wt));
        if (seenLinked.has(key)) continue;
        seenLinked.add(key);
        const wtPre = railPreconditions({ root: wt, env: wtEnv });
        if (wtPre.state === "active") {
          linkedActive.push({ root: wt, rails: wtPre.rails });
        }
      }
    };
    addLinkedFrom(owningRoot);
    const owningCanon = canonicalizePath(resolve12(owningRoot));
    const declaredCanons = new Set(payloadDeclaredRoots.map((r) => canonicalizePath(resolve12(r))));
    const extraCheckouts = [];
    const extraCheckoutMap = /* @__PURE__ */ new Map();
    const addExtraCheckout = (dir, fromAnchor) => {
      const checkoutRoot = findInnermostCheckoutRoot(dir, { storeOverride: null, preserveSpelling: true });
      if (!checkoutRoot) return;
      const key = canonicalizePath(resolve12(checkoutRoot));
      if (key === owningCanon) return;
      const existing = extraCheckoutMap.get(key);
      if (existing) {
        if (fromAnchor) existing.fromAnchor = true;
        return;
      }
      let ecPre = railPreconditions({ root: checkoutRoot, env: wtEnv });
      if (ecPre.state === "inactive" && env?.ADLC_TICKET && declaredCanons.has(key)) {
        ecPre = railPreconditions({ root: checkoutRoot, env: envForCheckoutRoot(checkoutRoot, checkoutRoot, env) });
      }
      let ecRails = [];
      let ecActive = false;
      if (ecPre.state === "active") {
        ecRails = ecPre.rails;
        ecActive = true;
      } else if (ticketStoreExists(checkoutRoot, null)) {
        ecRails = [...TRUST_ROOT_RAILS];
      }
      addLinkedFrom(checkoutRoot);
      if (ecRails.length > 0) {
        const entry = { root: checkoutRoot, rails: ecRails, active: ecActive, fromAnchor };
        extraCheckoutMap.set(key, entry);
        extraCheckouts.push(entry);
      }
    };
    for (let i = 1; i < anchorBases.length; i += 1) addExtraCheckout(anchorBases[i], true);
    for (const dr of payloadDeclaredRoots) addExtraCheckout(dr, false);
    if (rails.length === 0 && linkedActive.length === 0 && extraCheckouts.length === 0) {
      return { permission: "allow" };
    }
    const safety = evaluateShellCommandSafety(command);
    if (safety.verdict === "allow-readonly") {
      return { permission: "allow" };
    }
    const hits = [];
    if (safety.verdict === "check-paths") {
      const checkCandAgainst = (cand, checkRoot, checkRails) => {
        const rel = resolveRailPath(cand, checkRoot);
        if (rel === ".." || rel.startsWith("../") || isAbsolute14(rel)) return;
        for (const rail of checkRails) {
          if (matchRailPath(rail, rel, { checkAncestorDir: safety.checkAncestorDir })) {
            hits.push(rail);
          }
        }
      };
      for (const p of safety.paths) {
        for (const baseDir of anchorBases) {
          const wtHit = checkLinkedWorktreeTarget(p, {
            baseDir,
            currentRoot: owningRoot,
            checkAncestorDir: safety.checkAncestorDir,
            linkedActiveRoots: linkedActive
          });
          if (wtHit.hit) {
            hits.push(wtHit.worktreeAncestor ? `linked worktree ${wtHit.linkedWorktree}` : wtHit.rail ?? `linked worktree ${wtHit.linkedWorktree}`);
          }
          if (rails.length > 0 || extraCheckouts.length > 0) {
            const cands = resolveTargetPathCandidates(p, baseDir).candidates;
            for (const cand of cands) {
              if (rails.length > 0) checkCandAgainst(cand, owningRoot, rails);
              for (const ec of extraCheckouts) checkCandAgainst(cand, ec.root, ec.rails);
            }
          }
        }
      }
    }
    if (WRITE_INDICATOR_RE.test(command)) {
      for (const rail of rails) {
        const prefix = literalPrefix(rail);
        if (prefix && command.includes(prefix)) hits.push(rail);
      }
      for (const wt of linkedActive) {
        for (const rail of wt.rails) {
          const prefix = literalPrefix(rail);
          if (prefix && command.includes(prefix)) hits.push(rail);
        }
      }
      for (const ec of extraCheckouts) {
        if (!ec.fromAnchor) continue;
        for (const rail of ec.rails) {
          const prefix = literalPrefix(rail);
          if (prefix && command.includes(prefix)) hits.push(rail);
        }
      }
    }
    if (hits.length > 0) {
      return formatAdvisory([...new Set(hits)].join(", "));
    }
    if (safety.verdict === "deny-unsafe" && (primaryActive || linkedActive.length > 0 || extraCheckouts.some((ec) => ec.active))) {
      const targetScope = linkedActive.length > 0 && !primaryActive ? "linked worktree frozen rails" : "active frozen rails / trust roots";
      return formatAdvisory(targetScope, safety.reason);
    }
    return { permission: "allow" };
  } catch {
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
    } catch {
    }
  }
  process.stdout.write(JSON.stringify(adviseShell(payload, { env: process.env })));
}
if (isDirectEntry(import.meta.url, process.argv[1])) {
  main2();
}
export {
  adviseShell,
  extractCommand
};
