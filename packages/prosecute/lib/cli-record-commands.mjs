// cli-record-commands.mjs — `review-artifact` and `record-cross-model` CLI
// subcommand handlers extracted from `bin/adlc-prosecute.mjs`.

import { readFileSync } from 'node:fs';
import { opError, printJson, untrackedNonIgnoredPaths } from '@adlc/core';
import { getKey } from '@adlc/gate-manifest/lib/sign.mjs';
import { resolveProsecutionRevision, revisionIgnorePaths } from './run.mjs';
import { recordCrossModelReview, carryForwardCrossModelReview } from './cross-model.mjs';
import {
  ARTIFACT_REVIEW_KINDS,
  computeArtifactRevision,
  recordArtifactReview,
  hasArtifactApproval,
} from './artifact-review.mjs';
import { readObservedAttestations } from './attestation-store.mjs';
import { loadManifestKeyFromEnvLocal } from './load-env-local.mjs';
import {
  assertSafeEvidencePath,
  assertSafeInputArtifacts,
  resolveTrustedPublicKey,
} from './cli-evidence.mjs';
import { nearMissIds, storeTicketIds } from './cli-store-ids.mjs';

export function runReviewArtifactCli(values) {
  const kind = values.kind ?? 'spec';
  if (!ARTIFACT_REVIEW_KINDS.includes(kind)) {
    opError(`review-artifact: --kind must be one of ${ARTIFACT_REVIEW_KINDS.join(', ')}, got "${kind}"`);
  }
  if (!values.artifact) opError('review-artifact requires --artifact <file>');
  if (!values.ticket) opError('review-artifact requires --ticket <id>');

  if (values.check) {
    let rev;
    try {
      rev = computeArtifactRevision(values.artifact, { base: values.base, kind });
    } catch (err) {
      opError(`review-artifact --check: ${err.message}`);
    }
    const key = getKey();
    const publicKey = resolveTrustedPublicKey(values['trusted-dir']);
    let observedEntries;
    if (values['attestation-store']) {
      try {
        observedEntries = readObservedAttestations(values['attestation-store'], { key, publicKey });
      } catch (err) {
        opError(`review-artifact --check: attestation store unreadable (${err.message})`);
      }
    }
    const approved = hasArtifactApproval({
      artifactPath: values.artifact,
      kind,
      ticket: values.ticket,
      base: values.base,
      dir: values.dir,
      key,
      publicKey,
      trustedDir: values['trusted-dir'],
      observedEntries,
      resolvedRevision: rev,
    });
    if (values.json) {
      printJson({
        approved,
        kind,
        gate: rev.gate,
        ticket: values.ticket,
        path: rev.path,
        revision: rev.revision,
        contentHash: rev.contentHash,
        baseSha: rev.baseSha,
        keyAvailable: Boolean(key || publicKey),
      });
    } else if (approved) {
      console.log(`review-artifact: approved ${kind} (${rev.gate}) for ${values.ticket} @ ${rev.revision}`);
    } else {
      console.error(`review-artifact: NO signature-verified approval for ${kind} (${rev.gate}) ticket ${values.ticket} @ ${rev.revision}`);
    }
    process.exit(approved ? 0 : 2);
  }

  loadManifestKeyFromEnvLocal();
  if (!values.provider) opError('review-artifact requires --provider <p>');
  const key = getKey();
  if (!key && !values['allow-unsigned']) {
    opError(
      'review-artifact: ADLC_MANIFEST_KEY (or ADLC_MANIFEST_PRIVATE_KEY) is not set, so the entry would be written UNSIGNED and rejected by --check. ' +
      'Set a signing key and re-run, or pass --allow-unsigned to write an unsigned entry deliberately.'
    );
  }
  let entry;
  try {
    entry = recordArtifactReview({
      artifactPath: values.artifact,
      kind,
      ticket: values.ticket,
      verdict: values.verdict ?? 'approve',
      provider: values.provider,
      model: values.model ?? null,
      base: values.base,
      dir: values.dir,
      key,
    });
  } catch (err) {
    opError(`review-artifact: ${err.message}`);
  }
  const signed = typeof entry.sig === 'string' && entry.sig !== '';
  if (values.json) {
    printJson({ ...entry, signed });
  } else if (signed) {
    console.log(`recorded ${entry.gate} ${entry.data.verdict} for ${values.ticket} @ ${entry.data.revision} (${entry.data.provider})`);
  }
  if (!signed) {
    console.error(`review-artifact: recorded UNSIGNED ${entry.gate} ${entry.data.verdict} for ${values.ticket} @ ${entry.data.revision}`);
  }
  process.exit(0);
}

export function runRecordCrossModelCli(values) {
  loadManifestKeyFromEnvLocal();
  if (!values.ticket) opError('record-cross-model requires --ticket');

  if (!values['allow-unknown-ticket']) {
    let store;
    try {
      store = storeTicketIds(values.dir);
    } catch (err) {
      opError(`record-cross-model: ${err.message}`);
    }
    if (!store.present) {
      console.error('record-cross-model: no canonical ticket store in this repository — --ticket accepted as given');
    } else if (!store.ids.includes(values.ticket)) {
      const near = nearMissIds(values.ticket, store.ids);
      console.error(
        `record-cross-model: ticket ${values.ticket} does not exist in the canonical ticket store (${store.ids.length} ticket(s)). ` +
        'Nothing was written: the manifest is append-only, and an attestation bound to a mistyped id is permanent while satisfying the gate for no ticket.' +
        (near.length > 0 ? `\n  Near-miss store id(s):\n${near.map((id) => `    ${id}`).join('\n')}` : '') +
        '\n  For a deliberately store-external id (e.g. issue-number reference), pass --allow-unknown-ticket.'
      );
      process.exit(2);
    }
  }

  if (!getKey() && !values['allow-unsigned']) {
    opError(
      'record-cross-model: ADLC_MANIFEST_KEY is not set, so the attestation would be written UNSIGNED — and an unsigned entry would NOT satisfy the trust-root gate, which trusts an attestation only via its signature. Refusing to write it: the manifest is append-only, so the inert entry would be permanent.\n' +
      '  Set the key and re-run. Note it is commonly kept in the MAIN checkout\'s gitignored .env.local, which is ABSENT from a git worktree — from a worktree, source it explicitly. In bash or zsh:\n' +
      '    set -a; . /path/to/main-checkout/.env.local; set +a\n' +
      '  (that form is POSIX shell syntax and fails in fish, which has no `set -a` toggle — there, export the variable directly.)\n' +
      '  To write an unsigned entry on purpose (forge-resistance tests), pass --allow-unsigned.'
    );
  }

  let input;
  if (values.input) {
    assertSafeEvidencePath(values.input, process.cwd(), values.dir);
    try {
      input = JSON.parse(readFileSync(values.input, 'utf8'));
    } catch (err) {
      opError(`could not read --input: ${err.message}`);
    }
    assertSafeInputArtifacts(input, values.input, process.cwd(), values.dir);
  }
  const revision = resolveProsecutionRevision({
    dir: values.dir,
    base: values.base,
    revision: values.revision,
    input,
    inputPath: values.input,
  });
  if (!revision) opError('revision could not be resolved; pass --revision or run inside a git worktree');

  if (values.revision === undefined || String(values.revision).trim() === '') {
    let untrackedPaths;
    try {
      untrackedPaths = untrackedNonIgnoredPaths({ ignorePaths: revisionIgnorePaths(process.cwd(), values.dir, input, values.input) });
    } catch (err) {
      opError(`cannot verify the working tree is free of untracked files: ${err.message}`);
    }
    if (untrackedPaths.length > 0) {
      opError(`refusing to record: untracked, non-ignored file(s) present in the working tree — ${untrackedPaths.join(', ')}`);
    }
  }

  if (values['carry-forward']) {
    const key = getKey();
    const publicKey = resolveTrustedPublicKey(values['trusted-dir']);
    let carried;
    try {
      carried = carryForwardCrossModelReview({
        ticket: values.ticket,
        fromRevision: values['carry-forward'],
        revision,
        dir: values.dir,
        key,
        publicKey,
        observedEntries: values['attestation-store']
          ? readObservedAttestations(values['attestation-store'], { key, publicKey })
          : undefined,
      });
    } catch (err) {
      opError(err.message);
    }
    if (values.json) {
      printJson(carried);
    } else {
      console.log(`carried forward cross-model ${carried.data.verdict} for ${values.ticket} @ ${revision} (depth ${carried.data.carryDepth}, from ${carried.data.carriedFrom})`);
    }
    process.exit(0);
  }

  let usage;
  if (values.usage !== undefined) {
    try {
      usage = JSON.parse(values.usage);
    } catch (err) {
      opError(`record-cross-model: invalid --usage JSON: ${err.message}`);
    }
  }

  let entry;
  try {
    entry = recordCrossModelReview({
      ticket: values.ticket,
      revision,
      provider: values.provider,
      authorProvider: values['author-provider'],
      verdict: values.verdict,
      model: values.model,
      usage,
      dir: values.dir,
      key: getKey(),
    });
  } catch (err) {
    opError(err.message);
  }
  const signed = typeof entry.sig === 'string' && entry.sig !== '';
  if (values.json) {
    printJson({ ...entry, signed });
  } else if (signed) {
    console.log(`recorded cross-model ${entry.data.verdict} for ${values.ticket} @ ${revision} (${entry.data.provider} vs author ${entry.data.authorProvider})`);
  }
  if (!signed) {
    console.error(
      `record-cross-model: recorded an UNSIGNED cross-model ${entry.data.verdict} for ${values.ticket} @ ${revision}. ` +
      'It will NOT satisfy the trust-root gate — the gate trusts an attestation only via its signature. ' +
      'Set ADLC_MANIFEST_KEY and re-record if this was not deliberate; the unsigned entry stays in the append-only manifest either way.'
    );
  }
  process.exit(0);
}
