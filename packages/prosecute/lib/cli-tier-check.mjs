// cli-tier-check.mjs — `mirror-attestations` and `tier-check` CLI subcommand
// handlers extracted from `bin/adlc-prosecute.mjs`.

import { readFileSync } from 'node:fs';
import { opError, printJson, repoRoot } from '@adlc/core';
import { readManifestForest } from '@adlc/gate-manifest/lib/forest.mjs';
import { getKey } from '@adlc/gate-manifest/lib/sign.mjs';
import { resolveProsecutionRevision } from './run.mjs';
import { classifyTrustRootTier } from './tier.mjs';
import {
  CROSS_MODEL_GATE,
  evaluateCrossModelRevision,
  hasCrossModelApproveForRevision,
  manifestChainBreakReason,
  manifestChainTrustworthy,
} from './cross-model.mjs';
import {
  mirrorObservedAttestations,
  readObservedAttestations,
} from './attestation-store.mjs';
import {
  assertSafeEvidencePath,
  assertSafeInputArtifacts,
  resolveTrustedPublicKey,
} from './cli-evidence.mjs';
import {
  loadTicketsForTier,
  ownTicketAtBase,
  printSkippedOwnRails,
  tierChangedFiles,
} from './cli-tier-git.mjs';

export function runMirrorAttestationsCli(values) {
  if (!values['attestation-store']) opError('mirror-attestations requires --attestation-store PATH');
  const key = getKey();
  const publicKey = resolveTrustedPublicKey(values['trusted-dir']);
  if (!key && !publicKey) opError('mirror-attestations requires ADLC_MANIFEST_KEY or a trusted admin.pub to verify which entries are trustworthy to mirror');
  if (!manifestChainTrustworthy(values.dir, key, { publicKey })) {
    opError(`mirror-attestations: the manifest chain at ${values.dir} does not verify — refusing to mirror from an untrustworthy manifest into the shared attestation store`);
  }
  const { entries } = readManifestForest(values.dir);
  const crossModelEntries = entries.filter((entry) => (entry.gate ?? entry.type) === CROSS_MODEL_GATE);
  let appended;
  try {
    appended = mirrorObservedAttestations({ prEntries: crossModelEntries, storePath: values['attestation-store'], key, publicKey });
  } catch (err) {
    opError(err.message);
  }
  if (values.json) {
    printJson({ appended });
  } else {
    console.log(`mirror-attestations: appended ${appended} new cross-model attestation(s) to ${values['attestation-store']}`);
  }
  process.exit(0);
}

export function runTierCheckCli(values) {
  let root;
  let changed;
  let tickets;
  try {
    root = repoRoot();
    changed = tierChangedFiles(values.base, root);
    tickets = loadTicketsForTier(values.dir, root, values.base);
  } catch (err) {
    opError(`tier-check: cannot determine the changed-file set — base ref '${values.base}' unresolvable or shares no history with HEAD. Fetch it (git fetch origin ${values.base}) or pass --base <ref>. Underlying: ${err.message}`);
  }
  let tier;
  try {
    const ownTicket = values.ticket ? ownTicketAtBase(root, values.base, values.ticket, values.dir) : undefined;
    tier = classifyTrustRootTier({ changedFiles: changed, tickets, ownTicket });
  } catch (err) {
    opError(`tier-check: cannot classify the change: ${err.message}`);
  }
  printSkippedOwnRails(tier, values.ticket, values.base);
  const skippedOwnRails = tier.skippedOwnRails;

  if (!tier.isTrustRootTier) {
    const key = getKey();
    const publicKey = resolveTrustedPublicKey(values['trusted-dir']);
    if (values.json) {
      printJson({
        trustRootTier: false,
        reasons: [],
        crossModelRequired: false,
        satisfied: true,
        revision: null,
        keyAvailable: Boolean(key || publicKey),
        chainTrustworthy: null,
        truncationDetected: false,
        skippedOwnRails,
      });
    } else {
      console.log('tier-check: NOT trust-root tier — no cross-model review required.');
    }
    process.exit(0);
  }

  console.error('tier-check: TRUST-ROOT tier — a distinct-provider cross-model approve is REQUIRED. Reasons:');
  for (const reason of tier.reasons) console.error(`  - ${reason}`);

  const authorProvider = values['author-provider'] || process.env.ADLC_AUTHOR_PROVIDER;
  if (!authorProvider) {
    opError('tier-check: trust-root tier but no --author-provider / ADLC_AUTHOR_PROVIDER — distinctness cannot be proven; failing closed');
  }

  const tierInputPath = values.input;
  let tierInput;
  if (tierInputPath !== undefined) {
    assertSafeEvidencePath(tierInputPath, process.cwd(), values.dir);
    try {
      tierInput = JSON.parse(readFileSync(tierInputPath, 'utf8'));
    } catch (err) {
      opError(`could not read --input: ${err.message}`);
    }
    assertSafeInputArtifacts(tierInput, tierInputPath, process.cwd(), values.dir);
  }
  const revision = resolveProsecutionRevision({
    dir: values.dir,
    base: values.base,
    revision: values.revision,
    input: tierInput,
    inputPath: tierInputPath,
  });
  if (!revision) opError('tier-check: revision could not be resolved; run inside a git worktree or pass --revision');

  const key = getKey();
  const publicKey = resolveTrustedPublicKey(values['trusted-dir']);
  if (!key && !publicKey) {
    if (values.json) {
      printJson({
        trustRootTier: true,
        reasons: tier.reasons,
        crossModelRequired: true,
        satisfied: false,
        revision,
        keyAvailable: false,
        chainTrustworthy: null,
        truncationDetected: false,
        skippedOwnRails,
      });
    } else {
      console.error(`tier-check: ADLC_MANIFEST_KEY is not available (and no trusted admin.pub was found), so cross-model attestations cannot be signature-verified — an unverifiable attestation is forgeable, so NONE is trusted. This required trust-root gate FAILS CLOSED for revision ${revision}. Provide a trusted admin.pub or ADLC_MANIFEST_KEY and re-record the attestation with it.`);
    }
    process.exit(2);
  }

  const attestationStorePath = values['attestation-store'];
  let observedEntries;
  if (attestationStorePath) {
    try {
      observedEntries = readObservedAttestations(attestationStorePath, { key, publicKey });
    } catch (err) {
      opError(`tier-check: ${err.message}`);
    }
  }

  const satisfied = hasCrossModelApproveForRevision({
    dir: values.dir,
    revision,
    authorProvider,
    key,
    publicKey,
    observedEntries,
    ticket: values.ticket,
  });
  const chainTrustworthy = satisfied || manifestChainTrustworthy(values.dir, key, { publicKey });
  let truncationDetected = false;
  if (!satisfied && chainTrustworthy && observedEntries !== undefined) {
    const { entries: prEntries } = readManifestForest(values.dir);
    truncationDetected = evaluateCrossModelRevision({
      prEntries,
      observedEntries,
      revision,
      authorProvider,
      key,
      publicKey,
      ticket: values.ticket,
    }).truncationDetected;
  }

  if (values.json) {
    printJson({
      trustRootTier: true,
      reasons: tier.reasons,
      crossModelRequired: true,
      satisfied,
      revision,
      keyAvailable: true,
      chainTrustworthy,
      truncationDetected,
      skippedOwnRails,
    });
    process.exit(satisfied ? 0 : 2);
  }
  if (satisfied) {
    console.log(`tier-check: cross-model approve found for revision ${revision} (reviewer distinct from author ${authorProvider}). PASS.`);
    process.exit(0);
  }
  if (!chainTrustworthy) {
    const reason = manifestChainBreakReason(values.dir, key, { publicKey });
    const causeLine = reason === 'unsigned entry'
      ? `The usual cause is that an entry was appended WITHOUT ADLC_MANIFEST_KEY set after this ledger had already adopted signing — a config gap somewhere the entry was recorded, not a rotation. Ensure the key is set for every future record. To repair: \`adlc gate-manifest repair-chain --reason "<why>" --write --attest-unsigned\` — NOTE this re-signs EVERY currently-unsigned entry in the WHOLE manifest under today's key, including any honest legacy prefix that predates signing, not just the lapsed one; review \`adlc gate-manifest verify --allow-legacy-unsigned\` output first to confirm that is what you want.\n`
      : reason === 'signature invalid'
      ? `The usual cause is that ADLC_MANIFEST_KEY was ROTATED or replaced — every previously signed entry was signed with the OLD key and no longer verifies under the new one. Restore the original key, or migrate the signed history onto the new key.\n`
      : `Cause: ${reason ?? 'unknown'}. This is a ledger integrity problem (corruption, truncation, or out-of-order entries), not necessarily a key issue — investigate the manifest directly before assuming rotation.\n`;
    console.error(
      `tier-check: the manifest hash chain does NOT verify. This required check FAILS for revision ${revision}.\n` +
      `This is NOT a missing attestation. Recording a new one will not clear it: record-cross-model refuses to append onto an unverifiable chain, so a distinct-provider review run now would be wasted.\n` +
      causeLine +
      `Diagnose with: adlc gate-manifest verify --allow-legacy-unsigned`
    );
    process.exit(2);
  }
  if (truncationDetected) {
    console.error(
      `tier-check: ROLLBACK/TRUNCATION DETECTED for revision ${revision} — the attestation store at ${attestationStorePath} holds a signed cross-model entry for this revision that is MISSING from this tree's manifest. This required check FAILS CLOSED.\n` +
      `This is NOT a missing attestation and recording a new one will not clear it: a signed entry (commonly a needs-attention revocation) was dropped from .adlc/manifest.jsonl after a trusted run observed it. Restore the dropped entry rather than overwriting it.`
    );
    process.exit(2);
  }
  console.error(
    `tier-check: NO SIGNATURE-VERIFIED cross-model attestation for revision ${revision} (author ${authorProvider}). This required check FAILS.\n` +
    `Record one AFTER a distinct-provider adversarial review, with ADLC_MANIFEST_KEY set so the entry is signed (an unsigned/forged entry is rejected):\n` +
    `  ADLC_MANIFEST_KEY=<key> adlc-prosecute record-cross-model --ticket <id> --provider <distinct-provider> --author-provider ${authorProvider} --verdict approve --revision ${revision}`
  );
  process.exit(2);
}
