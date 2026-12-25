#!/usr/bin/env node
// coldstart — P2 ticket executability gate.
// Usage: coldstart <ticket-id> [--tickets path] [--all] [--tier cheap|mid|frontier] [--offline] [--prompt-only] [--json]

import {
  ADLC_DIR,
  parseArgs,
  opError,
  printJson,
  promptOnly,
  loadTickets,
  detectProvider,
  activeTickets,
} from '@adlc/core';

import { buildPrompt, SYSTEM_PROMPT } from '../lib/prompt.mjs';
import { checkAll, resolveExpectedModel, checkAllOffline, oversizeGap, cacheLookupState, isMockSeamActive } from '../lib/gate.mjs';
import { buildRecordPlan, resolveCachePublicKey } from '../lib/cache.mjs';
import { renderReport, buildJsonOutput, allPass } from '../lib/report.mjs';
import { USAGE, OPTIONS, parseMaxAgeDays, resolveTicketArg } from '../lib/cli-options.mjs';
import { getKey } from '@adlc/gate-manifest/lib/sign.mjs';

// lib/verdict.mjs (and the @adlc/gate-manifest package it pulls in) is
// imported lazily, only when --record-verdict is actually used — see below —
// so plain --prompt-only runs never pay for or depend on it. The real
// (non-prompt-only) path below also imports gate-manifest lazily, for the
// same reason: only pay for it on the path that has something to record.

const { values, positionals } = parseArgs({ usage: USAGE, options: OPTIONS });

const VALID_TIERS = ['cheap', 'mid', 'frontier'];
if (!VALID_TIERS.includes(values.tier)) {
  opError(`--tier must be cheap|mid|frontier, got: ${values.tier}`);
}

if (values['record-verdict'] !== undefined && !values['prompt-only']) {
  opError('--record-verdict requires --prompt-only');
}

const maxAgeResult = parseMaxAgeDays(values['max-age']);
if (!maxAgeResult.ok) {
  opError(maxAgeResult.error);
}
const maxAgeMs = maxAgeResult.maxAgeMs;

const promptOnlyMode = values['prompt-only'];
const offlineMode = values['offline'];
const jsonMode = values['json'];
const ticketsPath = values['tickets'];
const runAll = values['all'];
const tier = values['tier'];
const force = values['force'];

// ── Load tickets ─────────────────────────────────────────────────────────────

const { tickets, errors } = loadTickets(ticketsPath);

if (errors.length) {
  opError(`ticket file errors:\n  ${errors.join('\n  ')}`);
}

// ── Resolve which ticket(s) to process ───────────────────────────────────────

let targets;

if (runAll) {
  if (tickets.length === 0) {
    opError('no tickets found in ticket file');
  }
  // --all audits open backlog only: skip completed (tombstoned) tickets. A
  // completed ticket can still be coldstarted explicitly by id (below).
  targets = activeTickets(tickets);
  if (targets.length === 0) {
    opError('no active tickets found (all tickets are completed)');
  }
} else {
  const resolvedTicket = resolveTicketArg(positionals[0], values.ticket);
  if (!resolvedTicket.ok) {
    opError(resolvedTicket.error);
  }
  const ticketId = resolvedTicket.ticketId;
  if (!ticketId) {
    opError(USAGE);
  }
  const ticket = tickets.find((t) => t.id === ticketId);
  if (!ticket) {
    opError(`unknown ticket id: ${ticketId}`);
  }
  targets = [ticket];
}

const FAILING_VERDICT_VALUES = new Set(['fail', 'failed', 'blocked', 'clarify', 'needs-attention', 'ambiguous', 'reject', 'rejected']);

function isFailingRecordedVerdict(verdict) {
  const raw = typeof verdict === 'string' ? verdict.trim() : '';
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.length > 0;
    if (parsed && typeof parsed === 'object') {
      const v = typeof parsed.verdict === 'string' ? parsed.verdict.trim().toLowerCase() : '';
      const s = typeof parsed.status === 'string' ? parsed.status.trim().toLowerCase() : '';
      if (FAILING_VERDICT_VALUES.has(v) || FAILING_VERDICT_VALUES.has(s)) return true;
      if (parsed.pass === false || parsed.passed === false || parsed.gate === false || parsed.blocked === true) return true;
      if (Array.isArray(parsed.gaps) && parsed.gaps.length > 0) return true;
      return false;
    }
  } catch {
    if (raw.startsWith('{') || raw.startsWith('[')) return true;
  }
  return /^\s*(?:verdict\s*:\s*)?(?:fail|failed|blocked|clarify|needs-attention|ambiguous|reject|rejected)\b/i.test(raw);
}

// ── --prompt-only: print prompts and exit 0 ──────────────────────────────────

if (promptOnlyMode) {
  // The printed prompt carries at most TICKET_TEXT_MAX_CHARS of the ticket,
  // and --record-verdict stores the answer against the FULL ticket's hash. For
  // an over-cap ticket that answer would certify acceptance criteria nobody
  // read, so no prompt is emitted and nothing is recorded: fail closed, name
  // the offender, and let the operator split it.
  const oversized = targets.map((t) => [t.id, oversizeGap(t)]).filter(([, gap]) => gap);
  if (oversized.length > 0) {
    for (const [id, gap] of oversized) console.error(`coldstart: ${id}: ${gap.what} — ${gap.why_blocking}`);
    console.error('coldstart: no prompt emitted and no verdict recorded for an over-cap ticket');
    process.exit(2);
  }

  const prompts = targets.map(
    (t) => `=== system ===\n${SYSTEM_PROMPT}\n\n=== user (${t.id}) ===\n${buildPrompt(t)}`
  );

  if (values['record-verdict'] !== undefined) {
    // Print the prompt(s) — same evidence surface as plain --prompt-only —
    // then capture the operator's answer into the gate-manifest ledger so
    // the audit trail shows the gate was answered *and* what it concluded.
    for (const [i, p] of prompts.entries()) {
      if (prompts.length > 1) console.log(`--- prompt ${i + 1} of ${prompts.length} ---`);
      console.log(p);
    }

    const { readVerdictSource, recordVerdict } = await import('../lib/verdict.mjs');
    const verdict = await readVerdictSource(values['record-verdict']);
    const ticket = runAll ? undefined : targets[0].id;
    const entry = recordVerdict({
      ticket,
      verdict,
      key: getKey(),
      extra: { ticketIds: targets.map((t) => t.id), tier },
    });
    console.log(`gate-manifest: recorded seq=${entry.seq} gate=${entry.gate}${ticket ? ` ticket=${ticket}` : ''}`);
    process.exit(isFailingRecordedVerdict(verdict) ? 2 : 0);
  }

  promptOnly(prompts);
  // promptOnly() calls process.exit(0) internally
}

// ── --offline: deterministic offline schema & input contract check ───────────

if (offlineMode) {
  const results = checkAllOffline(targets, tickets);
  if (jsonMode) {
    printJson(buildJsonOutput(results));
  } else {
    console.log(renderReport(results));
  }
  process.exit(allPass(results) ? 0 : 2);
}

// ── Verify provider is available for real runs ───────────────────────────────

// An over-cap ticket's verdict needs no model (checkAll decides it without
// one), so when every target is over cap the missing-key error would only
// hide the real instruction: split the ticket. Any in-cap target still needs
// a provider.
const everyTargetOversize = targets.every((t) => oversizeGap(t));
const provider = everyTargetOversize ? null : detectProvider();
if (!provider && !everyTargetOversize) {
  opError(
    'no LLM provider configured — set ANTHROPIC_API_KEY, OPENAI_API_KEY, or GEMINI_API_KEY\n' +
    '(or use --offline / --prompt-only to run without calling an LLM)'
  );
}

// ── Execute gate ─────────────────────────────────────────────────────────────
// Content-addressed caching (issue #278): a ticket whose hash matches a
// prior gate-manifest entry for the SAME resolved model, recorded within
// --max-age days, is served from that entry — no LLM call. --force bypasses.
// A cached verdict is honoured only from an entry whose signature verifies
// under ADLC_MANIFEST_KEY (issue #595): the ledger is committed repo content,
// so an unsigned or forged line must not be able to green the gate. With no
// key the cache is not consulted and every target is re-audited — said once
// on stderr so a slower run is not mistaken for a reviewer problem.

const key = getKey();
const expectedModel = resolveExpectedModel(tier);
const mockSeamActive = isMockSeamActive();
let publicKey = null;
if (!force && !mockSeamActive && expectedModel) {
  try {
    publicKey = resolveCachePublicKey(ADLC_DIR);
  } catch (err) {
    opError(err.message);
  }
}
if (cacheLookupState({ force, model: expectedModel, key, publicKey, mockSeamActive }) === 'no-key') {
  console.error('coldstart: ADLC_MANIFEST_KEY is not set — cached verdicts are not trusted; re-auditing');
}

let results;
try {
  results = await checkAll(targets, tier, { force, maxAgeMs, dir: undefined, key, publicKey });
} catch (err) {
  // Covers provider/network failures AND an unreadable verdict (issue #594 —
  // `coldstart: unreadable executability verdict — …`): both mean the audit
  // did not produce a verdict, so neither may read as a pass.
  opError(`could not obtain an executability verdict: ${err.message}`);
}

// The count is an operator notice on stderr only. stdout — the human report and
// the `--json` document — keeps the field set lib/report.mjs defines (id, pass,
// gaps, cached, offline); `cacheSkipped` is a property of checkAll's results for
// library callers, not part of the CLI's structured output contract.
const skippedLines = results.reduce((sum, r) => sum + r.cacheSkipped, 0);
if (skippedLines > 0) {
  console.error(`coldstart: ${skippedLines} unreadable manifest line(s) were skipped while reading the verdict cache`);
}

// ── Record usage + cache evidence (issues #272, #278) ───────────────────────
// One gate-manifest entry PER TICKET actually audited — a cache HIT reuses
// prior evidence rather than manufacturing a duplicate entry for the same
// verification, and a cache hit is what makes a later run's lookup possible
// in the first place, so recording must be per-ticket, not aggregated across
// the whole --all run the way the pre-#278 design did. buildRecordPlan
// returns [] when there's nothing to record (every result cached/mocked);
// looping over that is already a no-op, so there is no separate "is there
// anything to record?" branch here to leave untested.

const { record } = await import('@adlc/gate-manifest/lib/record.mjs');
const recordPlan = buildRecordPlan(results, targets, { model: expectedModel, tier });
for (const entry of recordPlan) record({ ...entry, key });

// ── Output ───────────────────────────────────────────────────────────────────

if (jsonMode) {
  printJson(buildJsonOutput(results));
} else {
  console.log(renderReport(results));
}

// ── Exit ─────────────────────────────────────────────────────────────────────

if (allPass(results)) {
  process.exit(0);
} else {
  process.exit(2);
}
