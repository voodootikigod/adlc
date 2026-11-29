#!/usr/bin/env node
// gate-manifest — ADLC C11 hash-chained agentic provenance ledger.
// Verbs: record | verify | show | attest | repair-chain | generate-key

import { parseArgs, pass, gateFail, opError, printJson, reasonList } from '@adlc/core';
import { record, parseData, parseFileList, ticketCompletionReminder } from '../lib/record.mjs';
import { recordSessionUsage } from '../lib/session-usage.mjs';
import { validateSpecApprovalRecord } from '../lib/spec-approval.mjs';
import { validateRecordTicket } from '../lib/ticket-check.mjs';
import { verify } from '../lib/verify.mjs';
import { loadFiltered, renderEntries } from '../lib/show.mjs';
import { buildAttest } from '../lib/attest.mjs';
import { repairChain } from '../lib/repair.mjs';
import { enable, boundedSegmentationState, CI_COVERAGE_WARNING, SEGMENTATION_UNDETERMINED_WARNING } from '../lib/enable.mjs';
import { adopt } from '../lib/adopt.mjs';
import { migrate } from '../lib/migrate.mjs';
import { migrateBranch } from '../lib/migrate-branch.mjs';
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
  '       record-session-usage --transcript <path> [--session-id <id>] [--ticket <id>] [--gate <phaseGate>] [--dir <adlcDir>] [--json]';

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
    if (ticketCheck.status === 2) gateFail(ticketCheck.message);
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

  pass();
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

  if (result.valid) {
    pass();
  } else {
    gateFail(`gate-manifest verify: ${result.message}`);
  }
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

  pass();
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
  pass();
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
  pass();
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
    pass();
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

  pass();
}

// ── enable ──────────────────────────────────────────────────────────────────
// Greenfield forest-mode activation (spec 'Storage modes'). Dry-run by
// default; refusals are gate failures (exit 2) that leave the tree untouched.
if (verb === 'enable') {
  // Keyless activation is a ONE-WAY trap for multi-checkout workflows
  // (adversarial-review finding): keyless-minted first entries carry no v2
  // signature, so configuring a key LATER can never authenticate them, and
  // token-less checkouts of the branch fail closed forever. Activation is
  // the moment to surface that — refuse unless the operator opts into
  // single-checkout keyless mode deliberately. Key resolution is a bin
  // concern (key-hermeticity: libraries never read the environment).
  if (getKey(process.env) === null && !flags['allow-keyless']) {
    const keylessReason = 'no ADLC_MANIFEST_KEY is configured. Keyless forest mode is single-checkout only, PERMANENTLY: '
      + 'keyless-minted segments can never be authenticated by a later key, so every other clone of a branch fails closed on '
      + 'its first write. Configure the signing key first, or re-run with --allow-keyless to accept single-checkout mode deliberately.';
    // This refusal stays FIRST and must not gain a failure mode: a full plan
    // here would turn an immediate refusal into an unbounded read of a large
    // root manifest, and a planning error would downgrade this gate failure
    // (exit 2) to an operational one (exit 1). isMarkerActivated is the
    // bounded, no-follow, never-throwing probe for exactly this position —
    // keyless adopters (activated with --allow-keyless) would otherwise hit
    // this refusal on every run and never hear the disclosure at all.
    const state = boundedSegmentationState(flags.dir);
    const keylessWarnings = state === 'segmented' ? [CI_COVERAGE_WARNING]
      : state === 'undetermined' ? [SEGMENTATION_UNDETERMINED_WARNING]
        : [];
    if (flags.json) {
      printJson({ decision: 'refuse-keyless', reason: keylessReason, ...(keylessWarnings.length ? { warnings: keylessWarnings } : {}) });
      process.exit(2);
    }
    for (const warning of keylessWarnings) console.log(`warning [${warning.code}]: ${warning.message}`);
    gateFail(`enable refused: ${keylessReason}`);
  }
  let out;
  try {
    out = enable(flags.dir, { write: flags.write, auth: getKey(process.env) === null ? 'keyless' : 'keyed' });
  } catch (err) {
    opError(err.message);
  }
  const refused = out.decision.startsWith('refuse-');
  if (flags.json) {
    // Exactly ONE JSON document on stdout, in every mode (AC11).
    printJson(out);
    process.exit(refused ? 2 : 0);
  }
  // Human mode must surface what --json already carries, and this must run
  // BEFORE both exits below: gateFail() for a refusal and pass() for success
  // each terminate the process. An already-segmented repo can refuse (ignore
  // drift) while still needing the disclosure, so printing after the refusal
  // check would drop it exactly where it matters.
  for (const warning of out.warnings ?? []) console.log(`warning [${warning.code}]: ${warning.message}`);
  if (refused) gateFail(`enable refused: ${out.reason}`);
  if (out.decision === 'already-enabled') pass(out.reason);
  if (out.written) pass(`forest mode enabled — wrote ${out.markerPath}`);
  pass(`dry-run: would write ${out.markerPath} to enable forest mode — re-run with --write to apply`);
}

// ── migrate ─────────────────────────────────────────────────────────────────
// The history-preserving cutover ceremony (spec §8). Dry-run by default;
// --write applies. Key resolution is a bin concern; the library refuses
// keyless itself, so no precheck is duplicated here.
if (verb === 'migrate') {
  let out;
  try {
    out = migrate(flags.dir, {
      key: getKey(process.env),
      reason: flags.reason ?? '',
      attestUnsigned: flags['attest-unsigned'],
      write: flags.write,
    });
  } catch (err) {
    opError(err.message);
  }
  const refused = out.decision.startsWith('refuse-');
  if (flags.json) {
    printJson(out); // exactly ONE JSON document on stdout, in every mode
    process.exit(refused ? 2 : 0);
  }
  if (refused) gateFail(`migrate refused: ${out.reason}`);
  const sealsLine = `${out.seals.length} standing approve${out.seals.length === 1 ? '' : 's'} sealed`;
  if (out.written) {
    console.log(`cutover applied: ${sealsLine}; backup at ${out.backupPath}; marker at ${out.markerPath}`);
    for (const step of out.followUps) console.log(`  next: ${step}`);
    pass();
  }
  console.log(`dry-run plan: ${sealsLine}; cutover reason "${out.cutover.reason}"; backup would be ${out.backupPath}`);
  for (const seal of out.seals) {
    console.log(`  seal: provider ${seal.provider}, revision ${seal.revision}${seal.ticket ? `, ticket ${seal.ticket}` : ''}`);
  }
  pass('re-run with --write to apply');
}

// ── migrate-branch ──────────────────────────────────────────────────────────
// In-flight branch salvage after a cutover: re-chains the branch's
// signature-verified pre-rebase root-tail entries into a fresh segment via
// the production writer. Dry-run by default.
if (verb === 'migrate-branch') {
  let out;
  try {
    out = migrateBranch(flags.dir, {
      key: getKey(process.env),
      sourceRef: flags.from ?? 'ORIG_HEAD',
      cwd: process.cwd(),
      attestUnsigned: flags['attest-unsigned'],
      write: flags.write,
    });
  } catch (err) {
    opError(err.message);
  }
  const refused = out.decision.startsWith('refuse-');
  if (flags.json) {
    printJson(out); // exactly ONE JSON document on stdout, in every mode
    process.exit(refused ? 2 : 0);
  }
  if (refused) gateFail(`migrate-branch refused: ${out.reason}`);
  const line = `${out.entries.length} entr${out.entries.length === 1 ? 'y' : 'ies'} from ${out.sourceRef} (${out.sourceSha.slice(0, 12)}) for branch ${out.branch}`;
  if (out.written) {
    console.log(`salvaged ${line} into ${out.segment}`);
    pass('re-record or carry-forward revision-bound attestations next — the salvaged approves are findable again');
  }
  console.log(`dry-run plan: would salvage ${line}`);
  pass('re-run with --write to apply');
}

// ── adopt ───────────────────────────────────────────────────────────────────
// Operator remediation for an ambiguous lineage (spec §7.1(b)). With no
// segment named, LISTS this branch's candidates; with one, adopts it after
// applying the resolver's own authentication gate. Dry-run by default.
if (verb === 'adopt') {
  let out;
  try {
    out = adopt(flags.dir, { cwd: process.cwd(), key: getKey(process.env), segment: positionals[1] ?? null, write: flags.write });
  } catch (err) {
    opError(err.message);
  }
  const refused = out.decision.startsWith('refuse-');
  if (flags.json) {
    printJson(out); // exactly ONE JSON document on stdout, in every mode
    process.exit(refused ? 2 : 0);
  }
  if (refused) gateFail(`adopt refused: ${out.reason}`);
  if (out.decision === 'list') {
    if (out.candidates.length === 0) pass(`no committed segments declare branch ${out.branch} — nothing to adopt`);
    console.log(`candidate lineages for branch ${out.branch}:`);
    for (const c of out.candidates) {
      console.log(`  ${c.name}  entries=${c.entries}  first=${c.firstTs ?? '?'}  last=${c.lastTs ?? '?'}  authenticated=${c.authenticated}`);
    }
    pass('choose one and re-run: gate-manifest adopt <segment> --write');
  }
  if (out.written) pass(`adopted ${out.segment} — this checkout now extends that lineage`);
  pass(`dry-run: would adopt ${out.segment} for branch ${out.branch} — re-run with --write to apply`);
}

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

  pass();
}

// Unknown verb
const expectedVerbs = ['record', 'verify', 'show', 'attest', 'repair-chain', 'generate-key', 'enable', 'migrate', 'migrate-branch', 'adopt', 'record-session-usage'].join(' | ');
opError(`unknown verb: ${verb}. Expected: ${expectedVerbs}`);
