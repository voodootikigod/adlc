// maintenance-cli.mjs — CLI verb handlers for forest lifecycle, compaction,
// and Ed25519 epoch cutover commands in `gate-manifest`.

import { opError, printJson } from '@adlc/core';
import {
  compactManifestSegments,
  buildEd25519EpochCheckpointData,
  writeEd25519EpochCheckpoint,
} from '@adlc/tickets';
import {
  enable,
  boundedSegmentationState,
  CI_COVERAGE_WARNING,
  SEGMENTATION_UNDETERMINED_WARNING,
} from './enable.mjs';
import { adopt } from './adopt.mjs';
import { migrate } from './migrate.mjs';
import { migrateBranch } from './migrate-branch.mjs';
import {
  ADMIN_PUB_FILENAME,
  assertEd25519KeyMatchesAdminPub,
  getKey,
  isEd25519PrivateKey,
  readAdminPublicKey,
} from './sign.mjs';

function parseNonNegativeInt(raw, flagName) {
  if (raw === undefined) return undefined;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) {
    opError(`${flagName} must be a non-negative integer`);
  }
  return Number.parseInt(trimmed, 10);
}

const ok = (msg) => { if (msg) console.log(msg); return 0; };
const fail = (msg) => { console.error(msg); return 2; };

export function runEnableVerb(flags) {
  if (getKey(process.env) === null && !flags['allow-keyless']) {
    const keylessReason = 'no ADLC_MANIFEST_KEY is configured. Keyless forest mode is single-checkout only, PERMANENTLY: '
      + 'keyless-minted segments can never be authenticated by a later key, so every other clone of a branch fails closed on '
      + 'its first write. Configure the signing key first, or re-run with --allow-keyless to accept single-checkout mode deliberately.';
    const state = boundedSegmentationState(flags.dir);
    const keylessWarnings = state === 'segmented' ? [CI_COVERAGE_WARNING]
      : state === 'undetermined' ? [SEGMENTATION_UNDETERMINED_WARNING]
        : [];
    if (flags.json) {
      printJson({ decision: 'refuse-keyless', reason: keylessReason, ...(keylessWarnings.length ? { warnings: keylessWarnings } : {}) });
      return 2;
    }
    for (const warning of keylessWarnings) console.log(`warning [${warning.code}]: ${warning.message}`);
    return fail(`enable refused: ${keylessReason}`);
  }
  let out;
  try {
    out = enable(flags.dir, { write: flags.write, auth: getKey(process.env) === null ? 'keyless' : 'keyed' });
  } catch (err) {
    opError(err.message);
  }
  const refused = out.decision.startsWith('refuse-');
  if (flags.json) {
    printJson(out);
    return refused ? 2 : 0;
  }
  for (const warning of out.warnings ?? []) console.log(`warning [${warning.code}]: ${warning.message}`);
  if (refused) return fail(`enable refused: ${out.reason}`);
  if (out.decision === 'already-enabled') return ok(out.reason);
  if (out.written) return ok(`forest mode enabled — wrote ${out.markerPath}`);
  return ok(`dry-run: would write ${out.markerPath} to enable forest mode — re-run with --write to apply`);
}

export function runMigrateVerb(flags) {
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
    printJson(out);
    return refused ? 2 : 0;
  }
  if (refused) return fail(`migrate refused: ${out.reason}`);
  const sealsLine = `${out.seals.length} standing approve${out.seals.length === 1 ? '' : 's'} sealed`;
  if (out.written) {
    console.log(`cutover applied: ${sealsLine}; backup at ${out.backupPath}; marker at ${out.markerPath}`);
    for (const step of out.followUps) console.log(`  next: ${step}`);
    return ok();
  }
  console.log(`dry-run plan: ${sealsLine}; cutover reason "${out.cutover.reason}"; backup would be ${out.backupPath}`);
  for (const seal of out.seals) {
    console.log(`  seal: provider ${seal.provider}, revision ${seal.revision}${seal.ticket ? `, ticket ${seal.ticket}` : ''}`);
  }
  return ok('re-run with --write to apply');
}

export function runMigrateBranchVerb(flags) {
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
    printJson(out);
    return refused ? 2 : 0;
  }
  if (refused) return fail(`migrate-branch refused: ${out.reason}`);
  const line = `${out.entries.length} entr${out.entries.length === 1 ? 'y' : 'ies'} from ${out.sourceRef} (${out.sourceSha.slice(0, 12)}) for branch ${out.branch}`;
  if (out.written) {
    console.log(`salvaged ${line} into ${out.segment}`);
    return ok('re-record or carry-forward revision-bound attestations next — the salvaged approves are findable again');
  }
  console.log(`dry-run plan: would salvage ${line}`);
  return ok('re-run with --write to apply');
}

export function runAdoptVerb(flags, positionals) {
  let out;
  try {
    out = adopt(flags.dir, {
      cwd: process.cwd(),
      key: getKey(process.env),
      segment: positionals[1] ?? null,
      write: flags.write,
    });
  } catch (err) {
    opError(err.message);
  }
  const refused = out.decision.startsWith('refuse-');
  if (flags.json) {
    printJson(out);
    return refused ? 2 : 0;
  }
  if (refused) return fail(`adopt refused: ${out.reason}`);
  if (out.decision === 'list') {
    if (out.candidates.length === 0) return ok(`no committed segments declare branch ${out.branch} — nothing to adopt`);
    console.log(`candidate lineages for branch ${out.branch}:`);
    for (const c of out.candidates) {
      console.log(`  ${c.name}  entries=${c.entries}  first=${c.firstTs ?? '?'}  last=${c.lastTs ?? '?'}  authenticated=${c.authenticated}`);
    }
    return ok('choose one and re-run: gate-manifest adopt <segment> --write');
  }
  if (out.written) return ok(`adopted ${out.segment} — this checkout now extends that lineage`);
  return ok(`dry-run: would adopt ${out.segment} for branch ${out.branch} — re-run with --write to apply`);
}

export function runCompactVerb(flags) {
  if (flags.write && flags['dry-run']) {
    opError('compact: --write and --dry-run are mutually exclusive');
  }
  const dryRun = !flags.write;
  const keepRecent = parseNonNegativeInt(flags['keep-recent'], '--keep-recent');
  const minSegments = parseNonNegativeInt(flags['min-segments'], '--min-segments');
  let segments = null;
  if (flags.segments !== undefined) {
    segments = String(flags.segments).split(',').map((s) => s.trim()).filter(Boolean);
    if (segments.length === 0) {
      opError('--segments must list at least one segment filename');
    }
  }

  let result;
  try {
    result = compactManifestSegments(flags.dir, {
      dryRun,
      key: getKey(process.env),
      cwd: process.cwd(),
      ...(keepRecent !== undefined ? { keepRecent } : {}),
      ...(minSegments !== undefined ? { minSegments } : {}),
      ...(segments !== null ? { segments } : {}),
      ...(flags.reason !== undefined ? { reason: flags.reason } : {}),
    });
  } catch (err) {
    opError(err.message);
  }

  if (flags.json) {
    printJson(result);
    return ok();
  }
  if (!result.targetSegment) {
    console.log(`compact (${result.reason}): 0 segments compacted, ${result.retainedSegmentCount} retained`);
    return ok();
  }
  if (result.applied) {
    console.log(
      `compacted ${result.compactedSegmentCount} segment(s) into ${result.targetSegment} `
      + `(${result.retainedSegmentCount} retained, ${result.bytesReclaimed} bytes reclaimed)`,
    );
    return ok();
  }
  console.log(
    `dry-run plan: would compact ${result.compactedSegmentCount} segment(s) into ${result.targetSegment} `
    + `(${result.retainedSegmentCount} retained, ${result.bytesReclaimed} bytes reclaimed)`,
  );
  return ok('re-run with --write to apply');
}

export function runEd25519CutoverVerb(flags) {
  if (flags.write && flags['dry-run']) {
    opError('ed25519-cutover: --write and --dry-run are mutually exclusive');
  }
  const dryRun = !flags.write;
  const key = getKey(process.env);
  const reason = flags.reason ?? 'ed25519 epoch cutover';

  if (dryRun) {
    let result;
    try {
      const adminPub = readAdminPublicKey(flags.dir);
      if (adminPub.status === 'error') {
        throw new Error(`${ADMIN_PUB_FILENAME}: ${adminPub.reason}`);
      }
      if (key !== null) {
        if (!isEd25519PrivateKey(key)) {
          throw new Error('ed25519-cutover requires an Ed25519 private key (ADLC_MANIFEST_PRIVATE_KEY)');
        }
        assertEd25519KeyMatchesAdminPub(flags.dir, key);
      }
      const data = buildEd25519EpochCheckpointData(flags.dir, { reason });
      result = {
        dryRun: true,
        applied: false,
        adminPubPresent: adminPub.status === 'ok',
        data,
      };
    } catch (err) {
      opError(err.message);
    }
    if (flags.json) {
      printJson(result);
      return ok();
    }
    console.log(
      `dry-run plan: would attest ${result.data.rootLines} root line(s) and `
      + `${Object.keys(result.data.segments).length} pre-Ed25519 segment(s) `
      + `(admin.pub ${result.adminPubPresent ? 'present' : 'absent'})`,
    );
    return ok('re-run with --write to apply');
  }

  if (!key || !isEd25519PrivateKey(key)) {
    opError('ed25519-cutover --write requires an Ed25519 private key in ADLC_MANIFEST_PRIVATE_KEY');
  }
  let result;
  try {
    const written = writeEd25519EpochCheckpoint(flags.dir, {
      key,
      reason,
      ...(flags.branch !== undefined ? { branch: flags.branch } : {}),
    });
    result = { dryRun: false, applied: true, ...written };
  } catch (err) {
    opError(err.message);
  }
  if (flags.json) {
    printJson(result);
    return ok();
  }
  console.log(
    `ed25519 cutover checkpoint written to ${result.segment} `
    + `(${result.data.rootLines} root line(s), ${Object.keys(result.data.segments).length} segment(s) attested)`,
  );
  return ok();
}
