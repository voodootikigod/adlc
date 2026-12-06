#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs, printJson, opError, recordFinding, repoRoot } from '@adlc/core';
import { getKey } from '@adlc/gate-manifest/lib/sign.mjs';
import { runProsecution } from '../lib/run.mjs';
import { verifyRepro } from '../lib/verify-repro.mjs';
import { classifyTrustRootTier } from '../lib/tier.mjs';
import { usageWarnings } from '../lib/schema.mjs';
import { readObservedAttestations } from '../lib/attestation-store.mjs';
import { formatCustomLensesSection, loadCustomLenses } from '../lib/lenses.mjs';
import { PROSECUTE_HELP } from '../lib/cli-help.mjs';
import {
  assertSafeEvidencePath,
  assertSafeInputArtifacts,
  resolveTrustedPublicKey,
} from '../lib/cli-evidence.mjs';
import {
  loadTicketsForTier,
  ownTicketAtBase,
  printSkippedOwnRails,
  tierChangedFiles,
} from '../lib/cli-tier-git.mjs';
import {
  runRecordCrossModelCli,
  runReviewArtifactCli,
} from '../lib/cli-record-commands.mjs';
import {
  runMirrorAttestationsCli,
  runTierCheckCli,
} from '../lib/cli-tier-check.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    input: { type: 'string' },
    ticket: { type: 'string' },
    target: { type: 'string' },
    revision: { type: 'string' },
    dir: { type: 'string', default: '.adlc' },
    json: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
    base: { type: 'string' },
    artifact: { type: 'string' },
    kind: { type: 'string' },
    model: { type: 'string' },
    usage: { type: 'string' },
    check: { type: 'boolean', default: false },
    provider: { type: 'string' },
    'author-provider': { type: 'string' },
    'allow-unsigned': { type: 'boolean', default: false },
    'allow-unknown-ticket': { type: 'boolean', default: false },
    'carry-forward': { type: 'string' },
    'attestation-store': { type: 'string' },
    'trusted-dir': { type: 'string' },
    'record-finding': { type: 'boolean', default: false },
    file: { type: 'string' },
    desc: { type: 'string' },
    category: { type: 'string' },
    severity: { type: 'string' },
    line: { type: 'string' },
    verdict: { type: 'string' },
    cmd: { type: 'string' },
    'expect-fail': { type: 'boolean', default: false },
    'timeout-ms': { type: 'string' },
    'unsafe-no-sandbox': { type: 'boolean', default: false },
    'verify-repro': { type: 'boolean', default: false },
  },
});

if (values.base === undefined) values.base = 'main';

function main() {
if (values.help) {
  console.log(PROSECUTE_HELP);
  return 0;
}

if (positionals[0] === 'verify-repro') {
  if (!values.cmd) opError('verify-repro requires --cmd "<argv-command>"');
  const timeoutMs = values['timeout-ms'] !== undefined ? parseInt(values['timeout-ms'], 10) : 30000;
  if (Number.isNaN(timeoutMs) || timeoutMs <= 0) opError('--timeout-ms must be a positive integer');
  const repro = verifyRepro({
    cmd: values.cmd,
    expectFail: values['expect-fail'],
    timeoutMs,
    unsafeNoSandbox: values['unsafe-no-sandbox'],
  });
  if (values.json) {
    printJson(repro);
  } else if (repro.reproduced) {
    console.log(`verify-repro: repro succeeded (reproduced: true, status: ${repro.status})`);
  } else if (repro.operationalError) {
    console.error(`verify-repro: operational failure: ${repro.error || repro.stderr}`);
  } else {
    console.error(`verify-repro: repro refuted (reproduced: false, status: ${repro.status})`);
  }
  return repro.exitCode;
}

if (positionals[0] === 'lenses') {
  let lenses;
  try {
    lenses = loadCustomLenses({ cwd: process.cwd(), dir: values.dir });
  } catch (err) {
    opError(`lenses: ${err.message}`);
  }
  if (values.json) {
    printJson({ lenses });
  } else if (lenses.length === 0) {
    console.log(`lenses: no custom lenses found under ${values.dir}/lenses/`);
  } else {
    console.log(formatCustomLensesSection(lenses));
  }
  return 0;
}

if (positionals[0] === 'review-artifact') return runReviewArtifactCli(values);
if (positionals[0] === 'record-cross-model') return runRecordCrossModelCli(values);
if (positionals[0] === 'mirror-attestations') return runMirrorAttestationsCli(values);
if (positionals[0] === 'tier-check') return runTierCheckCli(values);

// --- record-finding mode (P5 -> P7 bridge) ---
if (values['record-finding']) {
  let line;
  if (values.line !== undefined) {
    line = Number(values.line);
    if (!Number.isInteger(line) || line <= 0) opError(`--line must be a positive integer, got "${values.line}"`);
  }
  let entry;
  try {
    entry = recordFinding(
      {
        file: values.file,
        desc: values.desc,
        category: values.category,
        severity: values.severity,
        line,
        verdict: values.verdict,
      },
      values.dir,
    );
  } catch (err) {
    opError(err.message);
  }
  if (values.json) {
    printJson(entry);
  } else {
    console.log(`recorded finding → ${values.dir}/findings.jsonl (${entry.category}, ${entry.file})`);
  }
  return 0;
}

if (!values.input) opError('usage: adlc-prosecute --input <passes.json> --ticket id');
if (!values.ticket) opError('usage: adlc-prosecute --input <passes.json> --ticket id');

let input;
assertSafeEvidencePath(values.input, process.cwd(), values.dir);
try {
  input = JSON.parse(readFileSync(values.input, 'utf8'));
} catch (err) {
  opError(`could not read input: ${err.message}`);
}
assertSafeInputArtifacts(input, values.input, process.cwd(), values.dir);

const usageDiagnostics = usageWarnings(input);
for (const warning of usageDiagnostics) console.error(`warning: ${warning}`);

let changed;
let root;
try {
  root = repoRoot();
  changed = tierChangedFiles(values.base, root);
} catch (err) {
  opError(`cannot determine trust-root tier: base ref '${values.base}' unresolvable or shares no history with HEAD — fetch the base (e.g. git fetch origin main) or pass --base <ref>. Underlying: ${err.message}`);
}
let tier;
try {
  tier = classifyTrustRootTier({
    changedFiles: changed,
    tickets: loadTicketsForTier(values.dir, root, values.base),
    ownTicket: ownTicketAtBase(root, values.base, values.ticket, values.dir),
  });
} catch (err) {
  opError(`cannot determine trust-root tier: ${err.message}`);
}
printSkippedOwnRails(tier, values.ticket, values.base);
const requireCrossModel = tier.isTrustRootTier;
if (tier.isTrustRootTier) {
  console.error(`trust-root tier: cross-model adversarial approve REQUIRED (base ${values.base}). Reasons:`);
  for (const reason of tier.reasons) console.error(`  - ${reason}`);
}

const authorProvider = values['author-provider'] ?? process.env.ADLC_AUTHOR_PROVIDER;
const key = getKey();
const publicKey = resolveTrustedPublicKey(values['trusted-dir']);

let observedEntries;
if (values['attestation-store']) {
  try {
    observedEntries = readObservedAttestations(values['attestation-store'], { key, publicKey });
  } catch (err) {
    opError(`attestation store unreadable: ${err.message}`);
  }
}

let reproTimeoutMs = 30000;
if (values['timeout-ms'] !== undefined) {
  reproTimeoutMs = parseInt(values['timeout-ms'], 10);
  if (Number.isNaN(reproTimeoutMs) || reproTimeoutMs <= 0) {
    opError('--timeout-ms must be a positive integer');
  }
}

const result = runProsecution(input, {
  ticket: values.ticket,
  key,
  publicKey,
  trustedDir: values['trusted-dir'],
  observedEntries,
  target: values.target,
  base: values.base,
  revision: values.revision,
  inputPath: values.input,
  dir: values.dir,
  requireCrossModel,
  authorProvider,
  verifyRepro: values['verify-repro'],
  unsafeNoSandbox: values['unsafe-no-sandbox'],
  reproTimeoutMs,
});

if (values.json) {
  printJson(result);
} else if (result.exitCode === 0) {
  console.log(result.message);
} else {
  if (result.message !== undefined) console.error(result.message);
  if (result.errors) console.error(result.errors.join('\n'));
}

return result.exitCode;
}

process.exitCode = main();
