#!/usr/bin/env node
// flail-detector — ADLC C6 session-log flail analysis (mechanical two-strike rule).
// Thin CLI: parse args, call lib, exit with the correct code.

import { existsSync, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { relative, resolve, isAbsolute } from 'node:path';
import { parseArgs, opError, printJson, sha256, reasonList } from '@adlc/core';
import { appendManifestEntry } from '@adlc/gate-manifest';
import { getKey } from '@adlc/gate-manifest/lib/sign.mjs';
import { parseLog } from '../lib/parse-log.mjs';
import { analyze } from '../lib/analyze.mjs';
import { assessAnalyzability } from '../lib/analyzability.mjs';
import { formatResult } from '../lib/format.mjs';
import { bindFiles } from '../lib/bind-files.mjs';

// ---------------------------------------------------------------------------
// Parse arguments
// ---------------------------------------------------------------------------

const { values, positionals } = parseArgs({
  options: {
    scope:      { type: 'string',  multiple: true },
    'max-repeat': { type: 'string',  default: '2' },
    'max-bytes':  { type: 'string' },
    'spent-tokens': { type: 'string' },
    budget:       { type: 'string' },
    record:       { type: 'boolean', default: false },
    ticket:       { type: 'string' },
    files:        { type: 'string' },
    json:         { type: 'boolean', default: false },
    help:         { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(`flail-detector <log-file> [--scope <glob>...] [--max-repeat <n>] [--max-bytes <n>] [--spent-tokens <n>] [--budget <n>] [--record] [--ticket <id>] [--files <a,b,c>] [--json]

Session-log flail analysis (ADLC C6) — mechanical two-strike rule.

Arguments:
  <log-file>        Path to the session log file to analyze (required)

Options:
  --scope <glob>    Declared-scope glob pattern (repeatable). When given, file
                    paths in the log that fall outside ALL supplied globs are
                    flagged as scope violations.
  --max-repeat <n>  Trigger repeated-error signal when a normalized error
                    signature appears >= n times (default: 2).
  --max-bytes <n>   Trigger size signal when log exceeds n bytes (default: no limit).
  --spent-tokens <n> Measured token spend for this ticket (e.g. from
                    'adlc spend --ticket <id> --json'). Paired with --budget.
  --budget <n>      The ticket's declared token budget (ticket.budget, or
                    model-router's emitted per-ticket budget). Triggers the
                    budget signal when --spent-tokens exceeds it. Both flags
                    must be given together — with either omitted, the budget
                    signal stays silent rather than guessing (ADLC C6).
  --record          On a clean verdict, append a 'flail-check' manifest entry
                    to .adlc/manifest.jsonl (ADLC P4 evidence).
  --ticket <id>     Ticket to scope the recorded manifest entry to (optional;
                    recorded as null when omitted).
  --files <a,b,c>   With --record: hash these changed files into the entry so
                    'adlc run p4' can tell the flail-check still describes
                    the current tree. Without it the entry binds no tree and
                    p4 rejects it.
  --json            Machine-readable JSON output.
  --help            Show this help.

Signals detected:
  repeated-error  Error/exception lines whose normalized signature repeats >= --max-repeat
  scope-violation File paths in tool-log lines that fall outside --scope (only when given)
  edit-churn      Same file path appearing in >= 3 write/edit lines
  size            Log file byte count > --max-bytes (only when --max-bytes given)
  budget          --spent-tokens > --budget (only when both given)

Output:
  verdict: 'flail' | 'clean' | 'could-not-analyze'
  On flail: recommendation block — "Kill the session. Append these dead-ends..."
  could-not-analyze: the log had nothing to analyze (no non-empty lines).
                     This is an operational outcome, never a pass: nothing is
                     recorded even with --record, and the exit code is 1.

Exit codes:
  0  clean (gate passes)
  1  operational error (file not found, bad arguments, ledger-write failure, could-not-analyze)
  2  flail detected (gate fails)

ADLC phase: C6 / P4 supervisor
`);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Validate positionals
// ---------------------------------------------------------------------------

const logFile = positionals[0];
if (!logFile) {
  opError('usage: flail-detector <log-file> [options] (use --help for details)');
}

if (!existsSync(logFile)) {
  opError(`log file not found: ${logFile}`);
}

// ---------------------------------------------------------------------------
// Parse options
// ---------------------------------------------------------------------------

if (!/^[1-9]\d*$/.test(values['max-repeat'])) {
  opError('--max-repeat must be a positive integer');
}
const maxRepeat = Number(values['max-repeat']);

let maxBytes = null;
if (values['max-bytes'] !== undefined) {
  if (!/^\d+$/.test(values['max-bytes'])) {
    opError('--max-bytes must be a non-negative integer');
  }
  maxBytes = Number(values['max-bytes']);
}

const scopes = values.scope ?? [];

const hasSpentTokens = values['spent-tokens'] !== undefined;
const hasBudget = values.budget !== undefined;
if (hasSpentTokens !== hasBudget) {
  opError('--spent-tokens and --budget must be given together (or neither)');
}

let spentTokens = null;
let budget = null;
if (hasSpentTokens) {
  if (!/^\d+$/.test(values['spent-tokens'])) {
    opError('--spent-tokens must be a non-negative integer');
  }
  spentTokens = Number(values['spent-tokens']);
  if (!/^\d+$/.test(values.budget)) {
    opError('--budget must be a non-negative integer');
  }
  budget = Number(values.budget);
}

// An unreadable --files path is an operational error before any analysis, so a
// flail-check can never be minted over files it did not hash.
let boundFiles = null;
if (values.record) {
  const bound = bindFiles(values.files);
  if (!bound.ok) opError(bound.error);
  boundFiles = bound.files;
}

// ---------------------------------------------------------------------------
// Read and analyze
// ---------------------------------------------------------------------------

const MAX_LOG_READ_BYTES = 16 * 1024 * 1024;
let raw;
let totalBytes;
let analyzedBytes;
try {
  const fd = openSync(logFile, 'r');
  try {
    totalBytes = fstatSync(fd).size;
    const toRead = Math.min(totalBytes, MAX_LOG_READ_BYTES);
    const start = totalBytes - toRead;
    const buf = Buffer.alloc(toRead);
    let offset = 0;
    while (offset < toRead) {
      const n = readSync(fd, buf, offset, toRead - offset, start + offset);
      if (n <= 0) break;
      offset += n;
    }
    analyzedBytes = offset;
    raw = buf.subarray(0, offset).toString('utf8');
  } finally {
    closeSync(fd);
  }
} catch (err) {
  opError(`could not read log file: ${err.message}`);
}

const truncated = totalBytes > MAX_LOG_READ_BYTES;
if (truncated) {
  console.error(
    `flail-detector: warning: log file (${totalBytes} bytes) exceeded ${MAX_LOG_READ_BYTES}-byte limit; ` +
    `analyzed and hashed trailing ${analyzedBytes} bytes only`,
  );
}

const { lines } = parseLog(raw);
const bytes = totalBytes;

// ---------------------------------------------------------------------------
// Refuse to "analyze" nothing (issue #622)
// ---------------------------------------------------------------------------
// A log with nothing to look at is not clean — it is unanalyzed. Report it as
// an operational outcome BEFORE analyze()/--record so a never-written log path
// can never mint P4 evidence. Exit 1, like any other operational error.

const analyzability = assessAnalyzability({ lines });
if (!analyzability.ok) {
  if (values.json) {
    printJson({ verdict: 'could-not-analyze', reasons: analyzability.reasons, bytes, signals: [] });
  } else {
    console.error(reasonList('flail-detector: could not analyze —', analyzability.reasons));
  }
  process.exit(1);
}

const result = analyze({ lines, bytes, scopes, maxRepeat, maxBytes, spentTokens, budget, cwd: process.cwd() });
const outputResult = truncated ? { ...result, truncated: true, analyzedBytes } : result;

// ---------------------------------------------------------------------------
// Record on clean verdict (before printing, so a ledger failure never prints CLEAN)
// ---------------------------------------------------------------------------

if (values.record && outputResult.verdict !== 'flail') {
  const signingKey = getKey();
  if (!signingKey) {
    console.error('flail-detector: warning: recording UNSIGNED manifest entry (' + 'ADLC_MANIFEST_KEY' + ' is not set)');
  }
  const relLog = relative(process.cwd(), resolve(logFile)).replace(/\\/g, '/');
  const insideRepo = relLog !== '' && !relLog.startsWith('..') && !isAbsolute(relLog);
  try {
    appendManifestEntry({
      ts: new Date().toISOString(),
      type: 'flail-check',
      ticket: values.ticket ?? null,
      verdict: outputResult.verdict,
      ...(insideRepo ? { logFile: relLog } : {}),
      logHash: sha256(raw),
      ...(truncated ? { truncated: true, analyzedBytes, logHashScope: 'tail' } : {}),
      ...(boundFiles === null ? {} : { files: boundFiles }),
    }, undefined, { key: signingKey });
  } catch (err) {
    opError(`could not record to manifest ledger: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

if (values.json) {
  printJson(outputResult);
} else {
  console.log(formatResult(outputResult));
}

// ---------------------------------------------------------------------------
// Exit
// ---------------------------------------------------------------------------

process.exitCode = result.verdict === 'flail' ? 2 : 0;
