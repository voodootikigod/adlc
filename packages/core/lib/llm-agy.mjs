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

export { extractJson } from './llm-json.mjs';
