#!/usr/bin/env node
// ceremony-drift.mjs — surface shipped-but-uncompleted rail-freezing tickets.
//
// Defaults to DRY-RUN so running `node scripts/ceremony-drift.mjs` locally never
// mutates live GitHub issues by accident. Pass `--write` (or `--apply`) to
// create/update/close the tracking issue; `DRY_RUN=1` or `--dry-run` always win.

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runTicketPrune } from '../packages/fleet/lib/ticket-prune/run.mjs';
import { resolveActiveTicketId } from '../packages/tickets/lib/pointer.mjs';
import {
  MARKER,
  LABEL,
  MAX_BODY,
  isRenderableRef,
  isRenderableHash,
  resolveDriftBaseRef,
  reviewCommand,
  renderIssueBody,
  renderIssueTitle,
} from './lib/ceremony-drift-render.mjs';
import {
  normalizeActorLogin,
  selectTrackingIssue,
  decideAction,
} from './lib/ceremony-drift-select.mjs';

export {
  MARKER,
  LABEL,
  MAX_BODY,
  isRenderableRef,
  isRenderableHash,
  resolveDriftBaseRef,
  reviewCommand,
  renderIssueBody,
  renderIssueTitle,
  normalizeActorLogin,
  selectTrackingIssue,
  decideAction,
};

// Sanity bound for the unlabeled sweep and buffer cap for 1000 issue bodies.
const SWEEP_LIMIT = 1000;
const GH_MAX_BUFFER = 128 * 1024 * 1024;
const ISSUE_FIELDS = 'number,title,body,author';

export const MANAGED_AUTHORS = (process.env.ADLC_DRIFT_AUTHORS ?? 'github-actions[bot]')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

/**
 * Determine whether this invocation may mutate GitHub issues.
 * Fail-safe precedence: DRY_RUN=1 > --dry-run > (--write | --apply) > default dry-run.
 */
export function parseMode(argv = process.argv.slice(2), env = process.env) {
  if (env.DRY_RUN === '1') {
    return { write: false, dryRunReason: 'DRY_RUN=1' };
  }
  if (argv.includes('--dry-run')) {
    return { write: false, dryRunReason: '--dry-run' };
  }
  if (argv.includes('--write') || argv.includes('--apply')) {
    return { write: true, dryRunReason: null };
  }
  return { write: false, dryRunReason: 'default dry-run (pass --write or --apply to mutate GitHub issues)' };
}

const gh = (args, input) =>
  execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: GH_MAX_BUFFER });

function ensureLabel() {
  gh(['label', 'create', LABEL, '--force', '--color', 'B60205',
    '--description', 'Shipped tickets whose rails have not expired (managed by ceremony-drift.yml)']);
}

function findExistingIssue() {
  const labeled = selectTrackingIssue(
    JSON.parse(gh(['issue', 'list', '--state', 'open', '--label', LABEL, '--limit', '100',
      '--json', ISSUE_FIELDS])),
    { authors: MANAGED_AUTHORS, requireMarker: false }
  );
  if (labeled) return labeled;

  const swept = JSON.parse(gh(['issue', 'list', '--state', 'open', '--limit', String(SWEEP_LIMIT),
    '--json', ISSUE_FIELDS]));
  const unlabeled = selectTrackingIssue(swept, { authors: MANAGED_AUTHORS });

  if (!unlabeled) {
    if (swept.length >= SWEEP_LIMIT) {
      throw new Error(
        `scanned the ${SWEEP_LIMIT} most recent open issues without finding a tracker, and the ` +
          `scan hit that limit — an older unlabeled tracker may exist beyond it, so whether one ` +
          `exists is unknown. Refusing to open or close anything. Re-apply the '${LABEL}' label ` +
          `to the tracker to restore the fast path, or raise SWEEP_LIMIT.`
      );
    }
    return null;
  }

  gh(['issue', 'edit', String(unlabeled.number), '--add-label', LABEL]);
  console.log(`ceremony-drift: re-attached '${LABEL}' to issue #${unlabeled.number}`);
  return unlabeled;
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const driftBaseRef = resolveDriftBaseRef(env);
  const result = runTicketPrune({ cwd: process.cwd(), baseRef: driftBaseRef, inferScope: true });
  if (!result.ok) {
    console.error(`ceremony-drift: could not compute drift — ${result.error}`);
    process.exitCode = 1;
    return;
  }

  const drift = result.needsCeremony ?? [];
  console.log(`ceremony-drift: ${drift.length} ticket(s) awaiting the completion ceremony`);
  for (const t of drift) console.log(`  - ${t.id} (${t.blocker})`);

  const resolvedActive = resolveActiveTicketId({ root: process.cwd() });
  const activeTicketUnknown = !resolvedActive.ok;
  const activeTicketId = resolvedActive.ok ? (resolvedActive.value?.id ?? null) : null;

  if (activeTicketUnknown) {
    console.log(
      `ceremony-drift: active-ticket pointer unresolvable (${resolvedActive.code ?? 'error'}); ` +
        `suppressing bulk-completion advice`
    );
  } else if (activeTicketId) {
    console.log(`ceremony-drift: active ticket is ${activeTicketId} (excluded from bulk advice)`);
  }

  const mode = parseMode(argv, env);
  if (!mode.write) {
    console.log(
      mode.dryRunReason === 'DRY_RUN=1'
        ? 'ceremony-drift: DRY_RUN=1, no issue changes'
        : `ceremony-drift: ${mode.dryRunReason}, no issue changes`
    );
    return;
  }

  ensureLabel();
  const decision = decideAction({ drift, existingIssue: findExistingIssue(), activeTicketId, activeTicketUnknown });
  switch (decision.action) {
    case 'open': {
      const url = gh(['issue', 'create', '--title', decision.title, '--label', LABEL, '--body-file', '-'], decision.body).trim();
      console.log(`ceremony-drift: opened ${url}`);
      break;
    }
    case 'update':
      gh(['issue', 'edit', String(decision.number), '--title', decision.title, '--body-file', '-'], decision.body);
      console.log(`ceremony-drift: updated issue #${decision.number}`);
      break;
    case 'close':
      gh(['issue', 'close', String(decision.number), '--comment',
        'Ceremony drift cleared — no shipped ticket is still freezing rails. Closing automatically.']);
      console.log(`ceremony-drift: closed issue #${decision.number} (drift cleared)`);
      break;
    default:
      console.log('ceremony-drift: no issue change needed');
  }
}

export function isDirectEntry(metaUrl = import.meta.url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try { return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1); }
  catch { return metaUrl === pathToFileURL(argv1).href; }
}

if (isDirectEntry()) {
  main().catch((e) => {
    console.error(`ceremony-drift: ${e.message}`);
    process.exitCode = 1;
  });
}
