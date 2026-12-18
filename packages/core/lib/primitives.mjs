// Core shared primitives: atomic filesystem operations, directory locking,
// credential redaction, and prompt-only verdict handling.

import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
} from 'node:fs';
import { opError, readStdin } from './cli.mjs';
import { INLINE_ASSIGNMENT, SECRET_PATTERNS } from './secret-shapes.mjs';
import { writeFileAtomic as ticketsWriteFileAtomic } from '@adlc/tickets/lib/durability.mjs';
export { acquireDirLock, heartbeat, withDirLock } from './dir-lock.mjs';

const SECRET_REDACT_RULES = SECRET_PATTERNS.map(([pattern]) => [
  new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`),
  pattern === INLINE_ASSIGNMENT ? '$1[REDACTED]' : '[REDACTED]',
]);

/**
 * Write a file atomically via a unique sibling temporary file and rename.
 *
 * @param {string} filePath
 * @param {string|Buffer|Uint8Array} content
 * @param {{ mode?: number }} [options]
 */
export function writeFileAtomic(filePath, content, options = {}) {
  return ticketsWriteFileAtomic(filePath, content, options);
}

/**
 * Redact common credential patterns from a string, or recursively within objects/arrays.
 *
 * @template T
 * @param {T} input
 * @returns {T}
 */
export function redactSecrets(input) {
  if (typeof input === 'string') {
    let out = input;
    for (const [pattern, replacement] of SECRET_REDACT_RULES) {
      out = out.replace(pattern, replacement);
    }
    return out;
  }
  if (Array.isArray(input)) {
    return input.map((item) => redactSecrets(item));
  }
  if (input instanceof Error) {
    const cloned = new Error(redactSecrets(input.message));
    if (typeof input.stack === 'string') {
      cloned.stack = redactSecrets(input.stack);
    }
    return cloned;
  }
  if (
    input !== null &&
    typeof input === 'object' &&
    !Buffer.isBuffer(input) &&
    !(input instanceof Date) &&
    !(input instanceof RegExp)
  ) {
    const out = {};
    for (const [k, v] of Object.entries(input)) {
      out[k] = redactSecrets(v);
    }
    return out;
  }
  return input;
}

/**
 * Read trimmed verdict text from stdin ('-') or a file.
 *
 * @param {string} source
 * @returns {Promise<string>}
 */
export async function readVerdictSource(source) {
  if (source === '-') {
    const text = (await readStdin()).trim();
    if (!text) opError('--record-verdict - : stdin was empty');
    return text;
  }

  let text;
  try {
    text = readFileSync(source, 'utf8');
  } catch (err) {
    opError(`cannot read verdict file '${source}': ${err.message}`);
  }
  text = text.trim();
  if (!text) opError(`--record-verdict ${source}: file was empty`);
  return text;
}

/**
 * Record a prompt-only verdict via the caller-supplied gate-manifest writer.
 *
 * `recordFn` is required: writing raw unsequenced JSON via `appendEntry('manifest')`
 * bypasses `.adlc/manifest.d/` segment routing and breaks hash-chain verification.
 */
export const VALID_ATTESTATION_MODES = Object.freeze(['self-context', 'headless-cli', 'api']);

export function recordPromptOnlyVerdict({ gate, ticket, verdict, extra = {}, dir, recordFn } = {}) {
  if (typeof recordFn !== 'function') {
    throw new TypeError('recordPromptOnlyVerdict requires a recordFn from @adlc/gate-manifest');
  }
  const data = {
    ...extra,
    promptOnly: true,
    executionWitnessed: false,
    attestationMode: 'self-context',
    usageStatus: 'unreported',
    verdict,
  };
  return recordFn({ gate, ticket, rawData: JSON.stringify(data), dir });
}

/**
 * Escape backslashes and double quotes in a path for safe inclusion inside a
 * macOS Seatbelt (`sandbox-exec -p`) SBPL double-quoted string literal, and
 * refuse NUL or line-terminator characters that could truncate C strings or
 * break profile parsing.
 */
export function escapeSeatbeltPath(pathValue) {
  const str = String(pathValue);
  if (/[\0\r\n]/.test(str)) {
    throw new Error('Seatbelt path cannot contain NUL or line-terminator characters');
  }
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Read a REGULAR file without blocking or following symlinks: open with
 * O_RDONLY | O_NOFOLLOW | O_NONBLOCK, fstat the open fd to verify regular file
 * and size cap, and read at most maxBytes.
 */
export function readBoundedRegularFile(
  path,
  maxBytes = 8 * 1024 * 1024,
  { openSync: open = openSync, fstatSync: fstat = fstatSync, readSync: read = readSync, closeSync: close = closeSync } = {},
) {
  const fd = open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  try {
    const st = fstat(fd);
    if (!st.isFile()) throw new Error('not a regular file');
    if (st.size > maxBytes) throw new Error(`${st.size} bytes exceeds ${maxBytes}`);
    const buf = Buffer.alloc(maxBytes + 1);
    let total = 0;
    for (;;) {
      const n = read(fd, buf, total, buf.length - total, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) throw new Error(`more than ${maxBytes} bytes (the file grew while it was read)`);
      if (total === buf.length) break;
    }
    return buf.subarray(0, total).toString('utf8');
  } finally {
    try { close(fd); } catch {}
  }
}
