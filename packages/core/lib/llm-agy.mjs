// Antigravity CLI subprocess transport and balanced JSON extraction for llm.mjs.

import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { sanitizeProviderEnv } from './cli-providers.mjs';

export const DEFAULT_HTTP_TIMEOUT_MS = 300_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

// agy's timeout marker is its entire output on failure. Require it to be the
// only meaningful content (last non-empty line, output short) so quoting the
// phrase in a legitimate answer does not false-trip.
export function isAgyTimeout(out) {
  const lines = out.split('\n').map((l) => l.trim()).filter(Boolean);
  const last = lines.at(-1) ?? '';
  return /^Error: timed out waiting for response\.?$/.test(last) && out.length < 200;
}

export function parseAgyTimeoutMs(spec = '300s') {
  const m = String(spec).trim().match(/^(\d+(?:\.\d+)?)\s*(ms|s|m)?$/i);
  if (!m) return DEFAULT_HTTP_TIMEOUT_MS;
  const val = Number(m[1]);
  if (!Number.isFinite(val)) return MAX_TIMEOUT_MS;
  const unit = (m[2] ?? 's').toLowerCase();
  const mult = unit === 'ms' ? 1 : unit === 'm' ? 60_000 : 1_000;
  const ms = Math.round(val * mult);
  if (!Number.isFinite(ms)) return MAX_TIMEOUT_MS;
  return Math.min(Math.max(1, ms), MAX_TIMEOUT_MS);
}

export function agySend({ apiKey, model, system, prompt, timeoutMs }, env = process.env) {
  // apiKey carries the binary path ('1'/'true' mean default 'agy').
  const bin = apiKey === '1' || apiKey === 'true' ? 'agy' : apiKey;
  const timeoutSpec = env.ADLC_AGY_TIMEOUT ?? '300s';
  const args = ['--print', '--print-timeout', timeoutSpec, '--model', model];
  if (env.ADLC_AGY_SANDBOX === '1') args.push('--sandbox');
  const input = system ? `${system}\n\n---\n\n${prompt}` : prompt;
  const rawHostTimeoutMs = (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0)
    ? timeoutMs
    : parseAgyTimeoutMs(timeoutSpec) + 5_000;
  const hostTimeoutMs = Math.min(Math.max(1, Math.round(rawHostTimeoutMs)), MAX_TIMEOUT_MS);
  const effectiveNodeEnv = (env && Object.prototype.hasOwnProperty.call(env, 'NODE_ENV'))
    ? env.NODE_ENV
    : process.env.NODE_ENV;
  const isTest = effectiveNodeEnv === 'test';
  const spawnFn = isTest && typeof env?.__adlcCliSpawn === 'function'
    ? env.__adlcCliSpawn
    : spawn;

  return new Promise((resolve, reject) => {
    let p;
    try {
      p = spawnFn(bin, args, { stdio: 'pipe', env: sanitizeProviderEnv(env) });
    } catch (e) {
      return reject(new Error(`agy spawn failed: ${e.message}`));
    }
    let out = '';
    let err = '';
    let settled = false;
    // Keep the timeout timer referenced (never call timer.unref()) so bare
    // Node 18/20/22 event loops stay alive until settlement; clearTimeout runs
    // on both error and close so clean exits leave no dangling timer.
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { p.kill('SIGKILL'); } catch {}
      reject(new Error('agy: timed out waiting for response'));
    }, hostTimeoutMs);
    const outDecoder = new StringDecoder('utf8');
    const errDecoder = new StringDecoder('utf8');
    try {
      p.stdout.on('data', (d) => (out += outDecoder.write(d)));
      p.stderr.on('data', (d) => (err += errDecoder.write(d)));
      p.on('error', (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`agy spawn failed: ${e.message}`));
      });
      let stdinError = null;
      p.stdin.on('error', (e) => { stdinError = e; });
      p.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        out += outDecoder.end();
        err += errDecoder.end();
        if (code !== 0) return reject(new Error(`agy exit ${code}: ${(err || out).slice(-400)}`));
        if (stdinError) return reject(new Error(`agy did not read the full prompt: ${stdinError.message}`));
        if (isAgyTimeout(out)) {
          return reject(new Error('agy: timed out waiting for response'));
        }
        resolve({ text: out.trimEnd(), usage: null });
      });
      p.stdin.end(input);
    } catch (e) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        try { p.kill('SIGKILL'); } catch {}
        reject(e);
      }
    }
  });
}

function collectBalancedJsonSpans(cleaned, startAt = 0) {
  const spans = [];
  const stack = [];
  let braceCount = 0;
  let bracketCount = 0;
  let sawOpener = false;
  let sawUnbalanced = false;
  let inString = false;
  let escaped = false;
  let firstQuotePos = -1;
  let openStringPos = -1;

  for (let i = startAt; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"' && stack.length > 0) {
      if (firstQuotePos === -1) firstQuotePos = i;
      inString = true;
      openStringPos = i;
      continue;
    }
    if (ch === '{') {
      sawOpener = true;
      stack.push({ open: '{', idx: i });
      braceCount += 1;
      continue;
    }
    if (ch === '[') {
      sawOpener = true;
      stack.push({ open: '[', idx: i });
      bracketCount += 1;
      continue;
    }
    if (ch === '}' || ch === ']') {
      const want = ch === '}' ? '{' : '[';
      const available = want === '{' ? braceCount : bracketCount;
      if (available === 0) continue;
      while (stack.length > 0) {
        const frame = stack.pop();
        if (frame.open === '{') braceCount -= 1;
        else bracketCount -= 1;
        if (frame.open === want) {
          spans.push({ start: frame.idx, end: i, topLevel: stack.length === 0 });
          break;
        }
        sawUnbalanced = true;
      }
    }
  }

  if (stack.length > 0) sawUnbalanced = true;
  return { spans, sawOpener, sawUnbalanced, firstQuotePos, unclosedStringPos: inString ? openStringPos : -1 };
}

function scanBalancedJson(cleaned) {
  const pass1 = collectBalancedJsonSpans(cleaned, 0);
  const spans = pass1.spans;
  let sawOpener = pass1.sawOpener;
  let sawUnbalanced = pass1.sawUnbalanced;

  // An unclosed quote inside an early unmatched opener flips string parity to EOF;
  // one trailing O(N) pass starting past the first quote recovers later valid JSON.
  if (pass1.unclosedStringPos !== -1) {
    const retryStart = pass1.firstQuotePos !== -1 ? pass1.firstQuotePos + 1 : pass1.unclosedStringPos + 1;
    const pass2 = collectBalancedJsonSpans(cleaned, retryStart);
    if (pass2.sawOpener) sawOpener = true;
    if (pass2.sawUnbalanced) sawUnbalanced = true;
    for (let i = 0; i < pass2.spans.length; i += 1) spans.push(pass2.spans[i]);
  }

  if (spans.length === 0) {
    return { ok: false, sawOpener, sawUnbalanced, lastParseError: null };
  }

  spans.sort((a, b) => a.start - b.start);
  let lastParseError = null;
  for (let i = 0; i < spans.length; i += 1) {
    const sp = spans[i];
    if (!sp.topLevel) continue;
    try {
      return { ok: true, value: JSON.parse(cleaned.slice(sp.start, sp.end + 1)) };
    } catch (err) {
      lastParseError = err;
    }
  }

  let nestedBudget = cleaned.length * 2 + 65_536;
  for (let i = 0; i < spans.length; i += 1) {
    const sp = spans[i];
    if (sp.topLevel) continue;
    const spanLen = sp.end - sp.start + 1;
    if (spanLen > nestedBudget) continue;
    nestedBudget -= spanLen;
    try {
      return { ok: true, value: JSON.parse(cleaned.slice(sp.start, sp.end + 1)) };
    } catch (err) {
      lastParseError = err;
    }
  }

  return { ok: false, sawOpener, sawUnbalanced, lastParseError };
}

function extractFencedBodies(text) {
  const bodies = [];
  let pos = 0;
  while (pos < text.length) {
    const open = text.indexOf('```', pos);
    if (open === -1) break;
    let bodyStart = open + 3;
    if (text.slice(bodyStart, bodyStart + 4).toLowerCase() === 'json') bodyStart += 4;
    const close = text.indexOf('```', bodyStart);
    if (close === -1) break;
    bodies.push(text.slice(bodyStart, close));
    pos = close + 3;
  }
  return bodies;
}

/**
 * Extract the first JSON value ({...} or [...]) from model output.
 * Prefers fenced code blocks when present, balances braces while respecting
 * strings, and skips non-JSON bracketed prose before a valid JSON value.
 */
export function extractJson(text) {
  if (typeof text !== 'string') throw new Error('extractJson: input is not a string');
  for (const body of extractFencedBodies(text)) {
    const fenced = scanBalancedJson(body);
    if (fenced.ok) return fenced.value;
  }
  const cleaned = text.replace(/```(?:json)?/gi, '');
  const res = scanBalancedJson(cleaned);
  if (res.ok) return res.value;
  if (!res.sawOpener) throw new Error('extractJson: no JSON object or array found');
  if (res.lastParseError && !res.sawUnbalanced) throw res.lastParseError;
  throw new Error('extractJson: unbalanced JSON in model output');
}
