#!/usr/bin/env node
// gate-manifest — ADLC C11 hash-chained agentic provenance ledger.
// Verbs: record | verify | show | attest | repair-chain | generate-key

import { parseArgs, opError, printJson, reasonList } from '@adlc/core';
import { record, parseData, parseFileList, ticketCompletionReminder } from '../lib/record.mjs';
import { recordSessionUsage } from '../lib/session-usage.mjs';
import { validateSpecApprovalRecord } from '../lib/spec-approval.mjs';
import { validateRecordTicket } from '../lib/ticket-check.mjs';
import { verify } from '../lib/verify.mjs';
import { loadFiltered, renderEntries } from '../lib/show.mjs';
import { buildAttest } from '../lib/attest.mjs';
import { repairChain } from '../lib/repair.mjs';
import {
  runEnableVerb,
  runMigrateVerb,
  runMigrateBranchVerb,
  runAdoptVerb,
  runCompactVerb,
  runEd25519CutoverVerb,
} from '../lib/maintenance-cli.mjs';
import { ADLC_DIR } from '@adlc/core';
import { getKey, generateEd25519KeyPair } from '../lib/sign.mjs';
import { resolveCeremonyKey, writeKeyHandoffFile, writePublicKeyFile, computeKeyFingerprint } from '../lib/key-ceremony.mjs';

const USAGE =
  'usage: gate-manifest <verb> [options]\n' +
  'verbs: record <gate-name> [--ticket id] [--data \'{json}\'] [--files a,b,c] [--force]\n' +
  '       verify [--json] [--allow-legacy-unsigned] [--require-entries]\n' +
  '       show   [--ticket id] [--json]\n' +
  '       attest [--ticket id] [--allow-legacy-unsigned]\n' +
  '       repair-chain --reason "..." [--write] [--attest-unsigned] [--json]\n' +
  '       generate-key --output <path> [--allow-key-import] [--json] [--ed25519] [--public-output <path>]\n' +
  '       enable [--write] [--json] [--allow-keyless]\n' +
  '       migrate --reason "..." [--write] [--attest-unsigned] [--json]\n' +
  '       migrate-branch [--from <ref>] [--write] [--attest-unsigned] [--json]\n' +
  '       adopt  [segment-name] [--write] [--json]\n' +
  '       record-session-usage --transcript <path> [--session-id <id>] [--ticket <id>] [--gate <phaseGate>] [--dir <adlcDir>] [--json]\n' +
  '       compact [--dir <adlcDir>] [--keep-recent <n>] [--min-segments <n>] [--segments <a,b>] [--reason "..."] [--dry-run|--write] [--json]\n' +
  '       ed25519-cutover [--dir <adlcDir>] [--reason "..."] [--branch <name>] [--dry-run|--write] [--json]';

const { values: flags, positionals } = parseArgs({
  usage: USAGE,
  options: {
    ticket: { type: 'string' },
    data:   { type: 'string' },
    files:  { type: 'string' },
    force:  { type: 'boolean', default: false },
    'allow-unknown-ticket': { type: 'boolean', default: false },
    json:   { type: 'boolean', default: false },
    dir:    { type: 'string', default: ADLC_DIR },
    reason: { type: 'string' },
    write:  { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'keep-recent': { type: 'string' },
    'min-segments': { type: 'string' },
    segments: { type: 'string' },
    branch: { type: 'string' },
    'attest-unsigned': { type: 'boolean', default: false },
    'allow-legacy-unsigned': { type: 'boolean', default: false },
    'require-entries': { type: 'boolean', default: false },
    output: { type: 'string' },
    ed25519: { type: 'boolean', default: false },
    'public-output': { type: 'string' },
    'allow-key-import': { type: 'boolean', default: false },
    'allow-keyless': { type: 'boolean', default: false },
    from: { type: 'string' },
    transcript: { type: 'string' },
    'session-id': { type: 'string' },
    gate: { type: 'string' },
  },
});

function main() {
const verb = positionals[0];

if (!verb) {
  opError(USAGE);
}

// ── record ──────────────────────────────────────────────────────────────────
if (verb === 'record') {
  const gate = positionals[1];
  if (!gate) {
    opError('usage: gate-manifest record <gate-name> [--ticket id] [--data \'{json}\'] [--files a,b,c]');
  }

  // Validate --data early so we get opError (exit 1) on bad JSON
  let parsedData;
  try {
    parsedData = parseData(flags.data);
  } catch (err) {
    opError(err.message);
  }

  const ticketCheck = validateRecordTicket({
    ticket: flags.ticket,
    dir: flags.dir,
    allowUnknownTicket: flags['allow-unknown-ticket'],
  });
  if (!ticketCheck.ok) {
    if (ticketCheck.status === 2) { console.error(ticketCheck.message); return 2; }
    opError(ticketCheck.message);
  }

  if (gate === 'spec-approval' && !flags.force) {
    const { entries: existingEntries } = loadFiltered({ dir: flags.dir });
    const errors = validateSpecApprovalRecord({
      ticket: flags.ticket,
      data: parsedData,
      files: flags.files,
      entries: existingEntries,
    });
    if (errors.length > 0) {
      opError(reasonList('spec-approval record refused:', errors));
    }
  }

  let entry;
  try {
    entry = record({
      gate,
      ticket: flags.ticket,
      rawData: flags.data,
      rawFiles: flags.files,
      dir: flags.dir,
      key: getKey(),
    });
  } catch (err) {
    opError(err.message);
  }

  if (flags.json) {
    printJson(entry);
  } else {
    const signed = typeof entry.sig === 'string' ? ' (signed)' : ' (unsigned)';
    console.log(`recorded: seq=${entry.seq} gate=${entry.gate} ts=${entry.ts}${signed}`);
  }

  // T74: a p6-accept verdict is not ticket completion. Print a one-line reminder
  // of the command that IS — to stderr, so it never corrupts --json stdout, and
  // WITHOUT touching what was recorded (no auto-mutation).
  const reminder = ticketCompletionReminder(gate, flags.ticket);
  if (reminder) console.error(reminder);

  return 0;
}

// ── verify ───────────────────────────────────────────────────────────────────
if (verb === 'verify') {
  // --allow-legacy-unsigned: this ledger's own history predates HMAC signing
  // (signing was enabled partway through its life), so a strict verify with a
  // key present would fail forever at the first pre-signing entry. Passing this
  // flag tolerates a missing sig ONLY on that contiguous legacy prefix; a missing
  // sig on any entry after signing was adopted, or a present-but-invalid sig
  // anywhere, still fails the chain. See verify()'s requireSignatures doc.
  const result = verify(flags.dir, { requireSignatures: !flags['allow-legacy-unsigned'], requireEntries: flags['require-entries'], key: getKey() });

  if (flags.json) {
    printJson(result);
  } else {
    console.log(result.message);
  }

  if (result.valid) return 0;
  console.error(`gate-manifest verify: ${result.message}`);
  return 2;
}

// ── show ─────────────────────────────────────────────────────────────────────
if (verb === 'show') {
  const { entries, skipped } = loadFiltered({ ticket: flags.ticket, dir: flags.dir });

  if (flags.json) {
    printJson({ entries, skipped });
  } else {
    const lines = renderEntries(entries);
    for (const l of lines) console.log(l);
    if (skipped.length > 0) {
      console.warn(`warning: ${skipped.length} malformed line(s) skipped`);
    }
  }

  return 0;
}

// ── attest ───────────────────────────────────────────────────────────────────
if (verb === 'attest') {
  const md = buildAttest({
    ticket: flags.ticket,
    dir: flags.dir,
    key: getKey(),
    requireSignatures: !flags['allow-legacy-unsigned'],
  });
  console.log(md);
  return 0;
}

// ── repair-chain ─────────────────────────────────────────────────────────────
if (verb === 'repair-chain') {
  let result;
  try {
    result = repairChain({
      key: getKey(),
      dir: flags.dir,
      reason: flags.reason,
      write: flags.write,
      attestUnsigned: flags['attest-unsigned'],
    });
  } catch (err) {
    opError(err.message);
  }
  if (flags.json) printJson(result);
  else {
    const attestation = result.newlySignedEntries > 0
      ? `; cryptographically attested ${result.newlySignedEntries} previously unsigned entr${result.newlySignedEntries === 1 ? 'y' : 'ies'}`
      : '';
    console.log(flags.write
      ? `repaired ${result.path}; original preserved at ${result.backup}${attestation}`
      : `repair plan: ${result.originalEntries} entries → ${result.repairedEntries}${attestation}; rerun with --write`);
  }
  return 0;
}

// ── generate-key ─────────────────────────────────────────────────────────────
if (verb === 'generate-key') {
  if (!flags.output) {
    opError('usage: gate-manifest generate-key --output <path> [--allow-key-import] [--json] [--ed25519] [--public-output <path>]');
  }

  if (flags.ed25519) {
    if (flags['allow-key-import']) {
      opError('generate-key: --ed25519 cannot be combined with --allow-key-import');
    }
    const pair = generateEd25519KeyPair();
    try {
      writeKeyHandoffFile(flags.output, pair.privateKey);
      if (flags['public-output']) {
        writePublicKeyFile(flags['public-output'], pair.publicKey);
      }
    } catch (err) {
      opError(err.message);
    }

    const publicOutput = flags['public-output'] ?? null;
    if (flags.json) {
      printJson({
        algorithm: 'ed25519',
        publicKey: pair.publicKey,
        keyFingerprint: pair.keyFingerprint,
        output: flags.output,
        publicOutput,
      });
    } else {
      console.log(`Ed25519 private key written to ${flags.output} (mode 0600) — store it in your secret manager, then delete this file.`);
      if (publicOutput) {
        console.log(`Ed25519 public key written to ${publicOutput}`);
      }
      console.log(`keyFingerprint: ${pair.keyFingerprint}`);
    }
    return 0;
  }

  if (flags['public-output']) {
    opError('generate-key: --public-output is only valid with --ed25519');
  }

  // The import exception NEVER accepts the key as a CLI argument — argv is visible via
  // `ps`, xtrace, shell history, and any command-logging harness, the exact class of
  // exposure this whole ceremony exists to prevent (see scripts/block-secret-exposure
  // .mjs's own incident history). It is sourced ONLY from the already-established,
  // already-audited ADLC_MANIFEST_KEY environment resolution (getKey(), Layer 2) —
  // an operator who wants to import a legacy key exports it first, exactly as every
  // other signing/verifying command in this codebase already expects.
  const importKey = flags['allow-key-import'] ? getKey() : undefined;
  if (flags['allow-key-import'] && !importKey) {
    opError(
      'generate-key: --allow-key-import requires ADLC_MANIFEST_KEY to be set in the environment — '
      + 'the import exception never accepts a key as a CLI argument (visible via ps, xtrace, and shell history).',
    );
  }

  let resolved;
  try {
    resolved = resolveCeremonyKey({ importKey, allowKeyImport: flags['allow-key-import'] });
  } catch (err) {
    opError(err.message);
  }

  try {
    writeKeyHandoffFile(flags.output, resolved.key);
  } catch (err) {
    opError(err.message);
  }

  const fingerprint = computeKeyFingerprint(resolved.key);

  // The key itself NEVER appears below — only its handoff PATH and its FINGERPRINT
  // (a one-way sha256 commitment, not the key). See lib/key-ceremony.mjs's header for
  // why: this repo has already had a key echoed into a session transcript once.
  if (resolved.imported) {
    console.error(
      'generate-key: used the AUDITED IMPORT EXCEPTION — a caller-supplied key was written to the '
      + 'handoff path instead of a freshly generated one. Doctor reporting of this exception is wired '
      + 'in a later slice, alongside the full adoption transaction.',
    );
  }

  if (flags.json) {
    printJson({ path: flags.output, fingerprint, imported: resolved.imported });
  } else {
    console.log(`key written to ${flags.output} (mode 0600) — store it in your secret manager, then delete this file.`);
    console.log(`fingerprint: ${fingerprint}`);
    console.log('This ceremony does not yet run the custody checkpoint or adopt the key — that is wired into a later slice.');
  }

  return 0;
}

// ── enable / migrate / migrate-branch / adopt ────────────────────────────────
if (verb === 'enable') return runEnableVerb(flags);
if (verb === 'migrate') return runMigrateVerb(flags);
if (verb === 'migrate-branch') return runMigrateBranchVerb(flags);
if (verb === 'adopt') return runAdoptVerb(flags, positionals);
if (verb === 'compact') return runCompactVerb(flags);
if (verb === 'ed25519-cutover') return runEd25519CutoverVerb(flags);

// ── record-session-usage ────────────────────────────────────────────────────
if (verb === 'record-session-usage') {
  const transcriptPath = typeof flags.transcript === 'string' ? flags.transcript.trim() : '';
  if (!transcriptPath) {
    opError('record-session-usage requires a non-empty --transcript <path>');
  }

  let effectiveTicket = flags.ticket;
  if (effectiveTicket !== undefined) {
    const ticketCheck = validateRecordTicket({
      ticket: effectiveTicket,
      dir: flags.dir,
      allowUnknownTicket: false,
    });
    if (!ticketCheck.ok) {
      // Advisory telemetry: degrade stale or unknown ticket pointers rather than aborting.
      effectiveTicket = undefined;
    }
  }

  let result;
  try {
    result = recordSessionUsage({
      transcriptPath,
      sessionId: flags['session-id'] ?? null,
      ticket: effectiveTicket,
      gate: flags.gate ?? 'p4',
      dir: flags.dir,
      key: getKey(process.env),
    });
  } catch (err) {
    opError(err.message);
  }

  if (flags.json) {
    printJson(result);
  } else if (result.recorded) {
    console.log(
      `recorded session usage: in=${result.delta.inputTokens} out=${result.delta.outputTokens} cached=${result.delta.cachedTokens}`
    );
  } else {
    console.log(`session usage not recorded (${result.reason})`);
  }

  return 0;
}

// Unknown verb
const expectedVerbs = [
  'record', 'verify', 'show', 'attest', 'repair-chain', 'generate-key',
  'enable', 'migrate', 'migrate-branch', 'adopt', 'record-session-usage',
  'compact', 'ed25519-cutover',
].join(' | ');
opError(`unknown verb: ${verb}. Expected: ${expectedVerbs}`);
}

process.exitCode = main();
