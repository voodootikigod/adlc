/**
 * `handoff bypass` and `handoff repair` CLI subcommand handlers.
 */

import { parseArgs } from '@adlc/core';
import { readDenyMarker, normalizeBindField } from './deny-marker.mjs';
import { normalizeBypassGrant, authorized } from './mutation-gate.mjs';
import { writeFinal, readFinal, buildFinal } from './final.mjs';
import { writeBypassGrant, removeBypassGrant } from './bypass-grant.mjs';
import { writeDenyRecord, repairDenyBinds, markerUnchanged } from './deny-persist.mjs';
import { restoreFinal } from './checkpoint.mjs';
import { handoffsDir, isEstablishedLedger } from './paths.mjs';
import {
  commonOrExit,
  exitFrom,
  finish,
  lockOrExit,
  opError,
  recordOrExit,
  requireKeyOrExit,
  requireSafeSession,
} from './cli-helpers.mjs';

export function runBypass(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      session: { type: 'string' },
      'unbound-reason': { type: 'string' },
      ticket: { type: 'string' },
      dir: { type: 'string' },
      write: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(`handoff bypass --session <id> [--unbound-reason <text>] [--ticket <id>] [--dir .adlc] [--write] [--json]

One-shot bypass grant for adapters. Bound (no --unbound-reason) lifts D2 for
bound denies only. Unbound (--unbound-reason=…) also authorizes null-ticket /
null-hash and may clear D0/D3. --write requires ADLC_MANIFEST_KEY.

--write persists a signed, session-bound grant the adapter reads back on its
NEXT mutation-gate evaluation for this session and consumes (deletes) the
moment it authorizes one — genuinely one-shot, not just an audit trail.
`);
    process.exit(0);
  }
  const sessionId = requireSafeSession(values.session, '--session');
  const unboundReason = values['unbound-reason'];
  if (typeof unboundReason === 'string' && unboundReason.trim().length === 0) {
    opError('--unbound-reason must be a non-empty reason (omit the flag for a bound grant)');
  }
  const unbound =
    typeof unboundReason === 'string' && unboundReason.trim().length > 0
      ? unboundReason.trim()
      : null;

  const grant = unbound ? { sessionId, unboundReason: unbound } : { sessionId };
  const normalized = normalizeBypassGrant(grant, sessionId);
  if (!normalized.active) opError('bypass grant inactive (internal)');

  const sampleUnbound = {
    session_id: `${sessionId}-foreign-sample`,
    ticket_id: null,
    content_hash: null,
    status: 'open',
  };
  const allowsUnbound = authorized({
    record: sampleUnbound,
    bypassForSession: grant,
    currentSessionId: sessionId,
  });

  const { root, adlcDir, write, json } = commonOrExit(values);

  if (!write) {
    finish({
      json,
      payload: {
        tool: 'handoff',
        command: 'bypass',
        dryRun: true,
        grant,
        bound: !unbound,
        allowsUnboundRecord: allowsUnbound,
        normalized,
        ledger: adlcDir,
      },
      human: `handoff bypass: dry-run session=${sessionId} bound=${!unbound} allowsUnbound=${allowsUnbound} ledger=${adlcDir} (pass --write to record)`,
    });
  }

  const key = requireKeyOrExit();
  if (!isEstablishedLedger(root, { sentinelCounts: unbound !== null })) {
    opError(
      `no handoffs directory or .deny-store at ${handoffsDir(root)} — the grant would not reach the enforcing hook; run from the repo root or pass --dir <repo>/.adlc`,
    );
  }

  const grantWrite = writeBypassGrant(root, sessionId, { unboundReason: unbound }, { key });
  if (!grantWrite.ok) {
    opError(`bypass grant could not be persisted: ${grantWrite.error} — the recovery command did NOT unblock the next mutation`);
  }

  const recorded = recordOrExit(
    {
      gate: 'context-handoff-bypass',
      ticket: values.ticket ?? undefined,
      data: {
        session_id: sessionId,
        unbound_reason: unbound,
        bound: !unbound,
        grant,
      },
      adlcDir,
      key,
    },
    () => removeBypassGrant(root, sessionId),
  );

  finish({
    json,
    payload: {
      tool: 'handoff',
      command: 'bypass',
      dryRun: false,
      grant,
      bound: !unbound,
      allowsUnboundRecord: allowsUnbound,
      evidence: { gate: 'context-handoff-bypass', seq: recorded?.seq },
    },
    human: `handoff bypass: recorded ${unbound ? 'unbound' : 'bound'} grant for session=${sessionId} (consumed by the next authorized mutation)`,
  });
}

export function runRepair(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      session: { type: 'string' },
      ticket: { type: 'string' },
      'content-hash': { type: 'string' },
      host: { type: 'string' },
      dir: { type: 'string' },
      write: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(`handoff repair --session <id> --ticket <id> --content-hash <h> [--dir .adlc] [--write] [--json]

Privileged host repair: refresh final and bind an open deny's ticket_id+content_hash.
Requires an existing open deny marker — repair never creates one. Agent Shell
under deny must not invoke this. --write requires ADLC_MANIFEST_KEY.
`);
    process.exit(0);
  }
  const sessionId = requireSafeSession(values.session, '--session');
  const ticketId = normalizeBindField(values.ticket);
  const contentHash = normalizeBindField(values['content-hash']);
  if (!ticketId) opError('--ticket is required');
  if (!contentHash) opError('--content-hash is required');
  const host = values.host ?? 'local';
  const { root, adlcDir, write, json } = commonOrExit(values);

  const plannedFinal = buildFinal({ sessionId, ticketId, contentHash, host });

  const marker = readDenyMarker(root, sessionId);
  if (!marker.ok || !marker.record) {
    opError(
      `no deny marker for session=${sessionId} (${marker.reason || 'missing'}) — repair binds an existing open deny, it does not create one`,
    );
  }
  if (marker.record.status !== 'open') {
    opError(`deny marker for session=${sessionId} is ${marker.record.status} — repair only binds an open deny`);
  }

  if (!write) {
    finish({
      json,
      payload: {
        tool: 'handoff',
        command: 'repair',
        dryRun: true,
        final: plannedFinal,
        deny: marker.record,
        denyBinds: { ticket_id: ticketId, content_hash: contentHash },
      },
      human: `handoff repair: dry-run session=${sessionId} ticket=${ticketId} (pass --write to persist)`,
    });
  }

  const key = requireKeyOrExit();
  lockOrExit(root, sessionId);

  const claimed = markerUnchanged(root, sessionId, marker.record);
  if (!claimed.ok) exitFrom(claimed);

  const priorFinal = readFinal(root, sessionId);
  const written = writeFinal(root, { sessionId, ticketId, contentHash, host });
  if (!written.ok) opError(`failed to write final: ${written.error}`);

  const repaired = repairDenyBinds(root, sessionId, { ticketId, contentHash, host });
  if (!repaired.ok) {
    restoreFinal(root, sessionId, priorFinal);
    opError(`failed to repair deny binds: ${repaired.error}`);
  }

  const recorded = recordOrExit(
    {
      gate: 'context-handoff-repair',
      ticket: ticketId,
      data: {
        session_id: sessionId,
        content_hash: contentHash,
      },
      adlcDir,
      key,
    },
    () => {
      restoreFinal(root, sessionId, priorFinal);
      writeDenyRecord(root, marker.record);
    },
  );

  finish({
    json,
    payload: {
      tool: 'handoff',
      command: 'repair',
      dryRun: false,
      final: written.final,
      deny: repaired.record,
      evidence: { gate: 'context-handoff-repair', seq: recorded?.seq },
    },
    human: `handoff repair: bound session=${sessionId} ticket=${ticketId}`,
  });
}
