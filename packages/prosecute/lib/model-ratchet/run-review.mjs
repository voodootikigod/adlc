// run-review.mjs — Execute the --review-cmd per file and parse findings.

import { spawnSync } from 'node:child_process';
import { scrubHookSecrets, tokenizeCommand } from '@adlc/core';

export { tokenizeCommand };

/**
 * Substitute {file} into a tokenized command. The untrusted value is placed
 * into argv tokens as a LITERAL — the value is never re-tokenized, so a
 * filename containing shell metacharacters (spaces, `$(...)`, backticks, `;`)
 * stays a single discrete argument and is never interpreted by a shell.
 *
 * A token like `--file={file}` yields `--file=<value>`; a bare `{file}`
 * token yields exactly `<value>`.
 *
 * @param {string[]} tokens
 * @param {string} placeholder  e.g. '{file}'
 * @param {string} value        untrusted substitution value
 * @returns {string[]}
 */
export function substituteToken(tokens, placeholder, value) {
  const safeValue = value.startsWith('-') ? `./${value}` : value;
  return tokens.map((tok) => tok.split(placeholder).join(safeValue));
}

// Strip all URI schemes (http://, https://, ws://, postgres://, file://, etc.)
// before scanning for file:line references.
const URL_TOKEN_RE = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
const LEADING_URI_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
// File-like path containing '.', '/', or '\', 1-indexed line, optional :col.
const LEADING_FILE_LOC_RE = /^((?:[A-Za-z]:[\\/])?[^\s:]*[./\\][^\s:]*):([1-9]\d*)(?::\d+)?(?=$|[:\s])/;
const INLINE_FILE_LOC_RE = /(?:^|[\s([{"'])((?:[A-Za-z]:[\\/])?[^\s:()[\]{}"']*[./\\][^\s:()[\]{}"']*):([1-9]\d*)(?::\d+)?(?=$|[:\s)\]},"'])/g;
const IPV4_RE = /^\d+(?:\.\d+)+$/;

function findInlineFileLocation(trimmed) {
  const scrubbed = trimmed.replace(URL_TOKEN_RE, '');
  INLINE_FILE_LOC_RE.lastIndex = 0;
  let match;
  while ((match = INLINE_FILE_LOC_RE.exec(scrubbed)) !== null) {
    const filePart = match[1];
    if (IPV4_RE.test(filePart)) continue;
    return `${filePart}:${match[2]}`;
  }
  return null;
}

/**
 * Determine if a stdout line from the review command is a finding.
 * @param {string} line
 */
export function isFindingLine(line) {
  if (typeof line !== 'string') return false;
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('- ')) return true;
  if (!LEADING_URI_RE.test(trimmed)) {
    const leading = trimmed.match(LEADING_FILE_LOC_RE);
    if (leading && !IPV4_RE.test(leading[1])) return true;
  }
  return findInlineFileLocation(trimmed) !== null;
}

/**
 * Parse a finding line to extract an optional location.
 * Returns { location: 'file:line' | null, parsedLine: number | null, desc: string }
 *
 * If line is "path/to/file.js:42: message" or "path/to/file.js:42:10: message",
 * extract file:line and parsedLine = 42. Inline references keep parsedLine: null.
 *
 * @param {string} line
 * @param {string} _file  - the file being reviewed (used as context)
 */
export function parseFindingLine(line, _file) {
  const trimmed = String(line ?? '').trim();
  if (!LEADING_URI_RE.test(trimmed)) {
    const locMatch = trimmed.match(LEADING_FILE_LOC_RE);
    if (locMatch && !IPV4_RE.test(locMatch[1])) {
      return {
        location: `${locMatch[1]}:${locMatch[2]}`,
        parsedLine: parseInt(locMatch[2], 10),
        desc: trimmed,
      };
    }
  }
  const inlineLoc = findInlineFileLocation(trimmed);
  if (inlineLoc) {
    return {
      location: inlineLoc,
      parsedLine: null,
      desc: trimmed,
    };
  }
  return { location: null, parsedLine: null, desc: trimmed };
}

/**
 * Upper bound on one review-command run. The command is typically an LLM
 * reviewer; a stalled provider call or an interactive prompt must end the run
 * for that file rather than hang a scheduled ratchet indefinitely.
 */
export const DEFAULT_REVIEW_TIMEOUT_MS = 600_000;

/**
 * Run the review command for a single file.
 *
 * @param {string} reviewCmd  - command template with {file} placeholder
 * @param {string} file       - repo-relative file path
 * @param {string} [cwd]
 * @param {{ timeoutMs?: number }} [opts]
 * @returns {{ stdout: string, stderr: string, exitCode: number, timedOut: boolean, signal: string|null }}
 *   exitCode is the child's status, or 1 when it produced none (killed, not spawned).
 */
export function runReviewCmd(reviewCmd, file, cwd, { timeoutMs = DEFAULT_REVIEW_TIMEOUT_MS } = {}) {
  // Tokenize the trusted template, THEN substitute the untrusted file path as
  // a discrete argv element. Run with shell:false so the filename is never
  // re-parsed by /bin/sh.
  const tokens = substituteToken(tokenizeCommand(reviewCmd), '{file}', file);
  if (tokens.length === 0) {
    return { stdout: '', stderr: 'empty review command', exitCode: 1, timedOut: false, signal: null };
  }
  const result = spawnSync(tokens[0], tokens.slice(1), {
    shell: false,
    encoding: 'utf8',
    env: scrubHookSecrets(process.env),
    maxBuffer: 16 * 1024 * 1024,
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    ...(cwd ? { cwd } : {}),
  });
  const timedOut = result.error?.code === 'ETIMEDOUT';
  const spawnError = (!timedOut && result.error !== undefined) ? result.error.message : null;
  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    exitCode: result.status ?? 1,
    timedOut,
    signal: result.signal ?? null,
    ...(spawnError !== null ? { spawnError } : {}),
  };
}

/**
 * The per-file error for a review run that did not complete normally, or null.
 * Exit 0 is clean and exit 2 means findings; anything else is operational.
 *
 * @param {{ exitCode: number, timedOut: boolean, signal: string|null }} result
 * @param {number} timeoutMs
 * @returns {string|null}
 */
export const DEFAULT_FINDINGS_EXIT_CODE = 2;

export function reviewRunError(result, timeoutMs, findingsExitCode = DEFAULT_FINDINGS_EXIT_CODE) {
  if (result.timedOut) return `review-cmd timed out after ${timeoutMs}ms`;
  if (result.spawnError !== undefined && result.spawnError !== null) return `review-cmd failed to run: ${result.spawnError}`;
  if (result.signal) return `review-cmd was killed by ${result.signal}`;
  if (result.exitCode !== 0 && result.exitCode !== findingsExitCode) {
    const errDetail = (result.stderr ?? "").trim();
    return errDetail !== "" ? `review-cmd exited with code ${result.exitCode}: ${errDetail}` : `review-cmd exited with code ${result.exitCode}`;
  }
  return null;
}

/**
 * Parse findings from the stdout of a review command run.
 *
 * @param {string} stdout
 * @param {string} file    - file being reviewed (for context in entries)
 * @returns {Array<{ts, tool, file, line, category, severity, desc}>}
 */
export function parseFindingsFromOutput(stdout, file) {
  if (typeof stdout !== 'string' || !stdout) return [];
  const findings = [];
  const ts = new Date().toISOString();
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (!isFindingLine(rawLine)) continue;
    const { parsedLine, desc } = parseFindingLine(rawLine, file);
    findings.push({
      ts,
      tool: 'model-ratchet',
      file,
      line: parsedLine,
      category: 'ratchet',
      severity: 'unknown',
      desc,
    });
  }
  return findings;
}
