import { execFile, execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWED_GATES, invalid, assertString, buildToolArgs } from './mcp-validation.mjs';

export const TOOLS = [
  {
    name: 'adlc_gate',
    description: 'Run one allowlisted ADLC check in the current repository. Writer and nested-command arguments are rejected.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['gate'],
      properties: {
        gate: { type: 'string', enum: [...ALLOWED_GATES].sort() },
        args: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 500 } },
      },
    },
  },
  {
    name: 'adlc_prosecute',
    description: 'Record revision- and ticket-bound P5 review evidence from an existing prosecution input file.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['input', 'ticket'],
      properties: {
        input: { type: 'string', minLength: 1 },
        ticket: { type: 'string', minLength: 1, maxLength: 128 },
        revision: { type: 'string', minLength: 1, maxLength: 256 },
        dir: { type: 'string', minLength: 1, default: '.adlc' },
      },
    },
  },
];

export const SCRUBBED_SECRET_ENV_VARS = Object.freeze([
  'ADLC_MANIFEST_KEY',
  'ADLC_MANIFEST_PRIVATE_KEY',
  'ADLC_ADMIN_KEY',
  'ADLC_SIGNING_KEY',
]);

// Untrusted agent-callable surface: never hold or forward the trust-root signing/admin keys.
for (const name of SCRUBBED_SECRET_ENV_VARS) {
  delete process.env[name];
}

export function scrubbedChildEnv(env = process.env) {
  const copy = { ...env };
  for (const name of SCRUBBED_SECRET_ENV_VARS) {
    if (copy[name] !== undefined) delete copy[name];
  }
  return copy;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI_ROOT = resolve(HERE, '..');
const CLI_BIN = resolve(CLI_ROOT, 'bin/adlc.mjs');
const VERSION = JSON.parse(readFileSync(resolve(CLI_ROOT, 'package.json'), 'utf8')).version;
const EXECUTION_TIMEOUT_MS = Math.min(300_000, Math.max(1, Number(process.env.ADLC_MCP_TIMEOUT_MS) || 120_000));

export function resolveCliBin(envBin = process.env.ADLC_CLI_BIN) {
  if (envBin === undefined || envBin === '') return CLI_BIN;
  const raw = assertString(envBin, 'ADLC_CLI_BIN');
  if (!isAbsolute(raw)) throw invalid('ADLC_CLI_BIN must be an absolute path');
  const bin = resolve(raw);
  let stat;
  try {
    stat = statSync(bin);
  } catch {
    throw invalid('ADLC_CLI_BIN must point to an existing regular file');
  }
  if (!stat.isFile()) throw invalid('ADLC_CLI_BIN must point to an existing regular file');
  return bin;
}

function command() {
  const bin = resolveCliBin();
  return { file: process.execPath, prefix: [bin] };
}

function execute(args) {
  const target = command();
  try {
    const stdout = execFileSync(target.file, [...target.prefix, ...args], {
      cwd: process.cwd(),
      encoding: 'utf8',
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: EXECUTION_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
      env: scrubbedChildEnv(),
    });
    return { ok: true, exitCode: 0, stdout: stdout.trim(), stderr: '' };
  } catch (error) {
    return {
      ok: false,
      exitCode: Number.isInteger(error.status) ? error.status : 1,
      stdout: error.stdout?.toString().trim() ?? '',
      stderr: error.stderr?.toString().trim() ?? error.message,
    };
  }
}

export const DEFAULT_MAX_MCP_CONCURRENCY = 4;
export const DEFAULT_MAX_MCP_INFLIGHT = 32;

export function executeAsync(args, { activeChildren } = {}) {
  const target = command();
  return new Promise((resolvePromise) => {
    const child = execFile(target.file, [...target.prefix, ...args], {
      cwd: process.cwd(),
      encoding: 'utf8',
      shell: false,
      timeout: EXECUTION_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
      env: scrubbedChildEnv(),
    }, (error, stdout, stderr) => {
      activeChildren?.delete(child);
      if (!error) {
        resolvePromise({ ok: true, exitCode: 0, stdout: String(stdout).trim(), stderr: '' });
        return;
      }
      resolvePromise({
        ok: false,
        exitCode: Number.isInteger(error.code) ? error.code : 1,
        stdout: String(stdout ?? '').trim(),
        stderr: String(stderr ?? '').trim() || error.message,
      });
    });
    activeChildren?.add(child);
  });
}

function toolResult(result) {
  return {
    content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    isError: !result.ok,
  };
}

export function callTool(name, input = {}) {
  return toolResult(execute(buildToolArgs(name, input)));
}

export async function callToolAsync(name, input = {}, opts = {}) {
  return toolResult(await executeAsync(buildToolArgs(name, input), opts));
}

function handleStaticRequest(request) {
  if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    throw invalid('invalid JSON-RPC request');
  }
  if (request.method === 'initialize') {
    return {
      protocolVersion: request.params?.protocolVersion ?? '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'adlc-codex', version: VERSION },
    };
  }
  if (request.method === 'tools/list') return { tools: TOOLS };
  if (request.method.startsWith('notifications/')) return undefined;
  if (request.method === 'tools/call') return null;
  const error = new Error(`method not found: ${request.method}`);
  error.code = -32601;
  throw error;
}

export function handleRequest(request) {
  const result = handleStaticRequest(request);
  if (result === null) return callTool(request.params?.name, request.params?.arguments ?? {});
  return result;
}

export async function handleRequestAsync(request, opts = {}) {
  const result = handleStaticRequest(request);
  if (result === null) {
    return await callToolAsync(request.params?.name, request.params?.arguments ?? {}, opts);
  }
  return result;
}

function parseErrorResponse(error) {
  return {
    jsonrpc: '2.0',
    id: null,
    error: { code: -32700, message: `Parse error: ${error.message}` },
  };
}

export function runStdioServer({
  input = process.stdin,
  output = process.stdout,
  maxConcurrency = DEFAULT_MAX_MCP_CONCURRENCY,
  maxInflight = DEFAULT_MAX_MCP_INFLIGHT,
  signal,
} = {}) {
  return new Promise((resolvePromise) => {
    const send = (message) => output.write(`${JSON.stringify(message)}\n`);
    const lines = createInterface({ input, crlfDelay: Infinity });
    const inflight = new Set();
    const activeChildren = new Set();
    const activeSlots = new Set();
    const waitQueue = [];
    let aborted = Boolean(signal?.aborted);
    let abortHandled = false;

    const drainWaitQueue = () => {
      while (waitQueue.length > 0) {
        const waiter = waitQueue.shift();
        waiter.resume(false);
      }
    };

    const acquireSlot = async (req) => {
      if (aborted || signal?.aborted) return false;
      if (activeSlots.size < maxConcurrency) {
        activeSlots.add(req);
        return true;
      }
      return await new Promise((resume) => { waitQueue.push({ req, resume }); });
    };

    const releaseSlot = (req) => {
      activeSlots.delete(req);
      if (aborted || signal?.aborted) {
        drainWaitQueue();
        return;
      }
      const next = waitQueue.shift();
      if (next) {
        activeSlots.add(next.req);
        next.resume(true);
      }
    };

    const onAbort = () => {
      aborted = true;
      if (abortHandled) return;
      abortHandled = true;
      drainWaitQueue();
      lines.close();
      for (const child of activeChildren) {
        try { child.kill('SIGTERM'); } catch {}
      }
    };

    const onInputError = () => { onAbort(); };

    if (signal) signal.addEventListener('abort', onAbort);
    input.on('error', onInputError);
    lines.on('error', onInputError);
    const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];
    for (const sig of SHUTDOWN_SIGNALS) process.on(sig, onAbort);

    // Requests execute with bounded concurrency and queue capacity; responses preserve request order.
    let tail = Promise.resolve();
    lines.on('line', (line) => {
      if (aborted || signal?.aborted) return;
      if (!line.trim()) return;
      if (inflight.size >= maxInflight) {
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch (error) {
          send(parseErrorResponse(error));
          return;
        }
        if (parsed?.id !== undefined && parsed?.id !== null) {
          send({
            jsonrpc: '2.0',
            id: parsed.id,
            error: { code: -32000, message: 'Server busy: request queue limit exceeded' },
          });
        }
        return;
      }
      let task;
      const pending = (async () => {
        let request;
        try {
          request = JSON.parse(line);
        } catch (error) {
          return parseErrorResponse(error);
        }
        try {
          const slotToken = Symbol('mcp-slot');
          const acquired = await acquireSlot(slotToken);
          if (!acquired) return undefined;
          try {
            if (aborted || signal?.aborted) return undefined;
            const result = await handleRequestAsync(request, { activeChildren });
            if (aborted || signal?.aborted) return undefined;
            if (request.id !== undefined && result !== undefined) {
              return { jsonrpc: '2.0', id: request.id, result };
            }
          } finally {
            releaseSlot(slotToken);
          }
        } catch (error) {
          if (request?.id !== undefined) {
            return {
              jsonrpc: '2.0',
              id: request.id,
              error: { code: error.code ?? -32603, message: error.message },
            };
          }
        }
        return undefined;
      })();
      task = tail.then(() => pending).then((message) => {
        if (message !== undefined && !aborted && !signal?.aborted) send(message);
      });
      tail = task;
      inflight.add(task);
      task.finally(() => inflight.delete(task));
    });

    lines.on('close', async () => {
      try {
        await Promise.allSettled([...inflight]);
      } finally {
        signal?.removeEventListener('abort', onAbort);
        input.off('error', onInputError);
        lines.off('error', onInputError);
        for (const sig of SHUTDOWN_SIGNALS) process.off(sig, onAbort);
        resolvePromise();
      }
    });

    if (aborted) onAbort();
  });
}
