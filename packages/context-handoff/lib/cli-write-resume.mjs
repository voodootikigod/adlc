/**
 * `handoff write` and `handoff resume` CLI subcommand handlers.
 */

import { parseArgs } from '@adlc/core';
import { readDenyMarker, normalizeBindField } from './deny-marker.mjs';
import { consumeDenyRecord } from './deny-lifecycle.mjs';
import { readFinal, buildFinal } from './final.mjs';
import { writeResumeAuth, removeResumeAuth } from './resume-auth.mjs';
import { writeDenyRecord, markerUnchanged } from './deny-persist.mjs';
import { rollbackCheckpoint, writeCheckpoint } from './checkpoint.mjs';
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

export function runWrite(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      session: { type: 'string' },
      ticket: { type: 'string' },
      host: { type: 'string' },
      'content-hash': { type: 'string' },
      dir: { type: 'string' },
      write: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(`handoff write --session <id> [--ticket <id>] [--host <h>] [--content-hash <h>] [--dir .adlc] [--write] [--json]

Create/refresh a final handoff checkpoint and ensure a deny marker for the session.
Dry-run by default. --write requires ADLC_MANIFEST_KEY and records context-handoff-write.

A refresh rebinds an open marker onto the new final so resume stays possible.
Dropping --ticket from a ticket-bound deny, or refreshing a consumed one, exits 1.
--write runs under the session lock and exits 2 while a live session holds it.
`);
    process.exit(0);
  }
  const sessionId = requireSafeSession(values.session, '--session');
  const { root, adlcDir, write, json } = commonOrExit(values);
  const ticketId = values.ticket ?? null;
  const host = values.host ?? 'local';
  const contentHash = values['content-hash'] ?? null;

  const planned = buildFinal({ sessionId, ticketId, contentHash, host });

  if (!write) {
    finish({
      json,
      payload: {
        tool: 'handoff',
        command: 'write',
        dryRun: true,
        final: planned,
        deny: {
          session_id: sessionId,
          ticket_id: planned.ticket_id,
          content_hash: planned.content_hash,
          status: 'open',
        },
      },
      human: `handoff write: dry-run session=${sessionId} content_hash=${planned.content_hash} (pass --write to persist)`,
    });
  }

  const key = requireKeyOrExit();
  lockOrExit(root, sessionId);

  const existing = readDenyMarker(root, sessionId);
  if (existing.ok && existing.record.status === 'consumed') {
    opError(
      `deny marker for session=${sessionId} is consumed — a consumed handoff cannot be refreshed (start a new session)`,
    );
  }
  if (existing.ok && existing.record.ticket_id != null && planned.ticket_id == null) {
    opError(
      `deny marker for session=${sessionId} is bound to ticket ${existing.record.ticket_id} — pass --ticket to refresh (refusing to unbind an open deny)`,
    );
  }

  const checkpoint = writeCheckpoint(root, sessionId, planned);
  if (!checkpoint.ok) opError(checkpoint.error);

  const recorded = recordOrExit(
    {
      gate: 'context-handoff-write',
      ticket: planned.ticket_id ?? undefined,
      data: {
        session_id: sessionId,
        content_hash: planned.content_hash,
        deny_reason: checkpoint.denyReason,
        rebound: checkpoint.rebound,
      },
      adlcDir,
      key,
    },
    () => rollbackCheckpoint(root, sessionId, checkpoint),
  );

  finish({
    json,
    payload: {
      tool: 'handoff',
      command: 'write',
      dryRun: false,
      final: checkpoint.final,
      deny: { ok: true, reason: checkpoint.denyReason, rebound: checkpoint.rebound },
      evidence: { gate: 'context-handoff-write', seq: recorded?.seq },
    },
    human: `handoff write: wrote final+deny for session=${sessionId} content_hash=${checkpoint.final.content_hash}`,
  });
}

export function runResume(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      session: { type: 'string' },
      'deny-session': { type: 'string' },
      dir: { type: 'string' },
      write: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(`handoff resume --session <consumer> --deny-session <denier> [--dir .adlc] [--write] [--json]

Other-session consume of an open deny. Requires a final with non-null content_hash.
Same-session consume exits 2. --write requires ADLC_MANIFEST_KEY.

--write runs under the denier's session lock: a second resume racing the first
exits 2 rather than minting a second verified resume-auth for one deny.
`);
    process.exit(0);
  }
  const consumerId = requireSafeSession(values.session, '--session');
  const denySessionId = requireSafeSession(values['deny-session'], '--deny-session');
  const { root, adlcDir, write, json } = commonOrExit(values);

  const marker = readDenyMarker(root, denySessionId);
  if (!marker.ok || !marker.record) {
    opError(`deny marker unavailable: ${marker.reason || 'missing'}`);
  }

  const finalGot = readFinal(root, denySessionId);
  if (!finalGot.ok) opError(`final checkpoint unavailable: ${finalGot.error}`);
  const contentHash = normalizeBindField(finalGot.final.content_hash);
  const ticketId = normalizeBindField(finalGot.final.ticket_id) ?? normalizeBindField(marker.record.ticket_id);
  if (!contentHash) opError('final content_hash is null — cannot resume (use repair / unbound bypass)');
  if (!ticketId) opError('ticket_id is null — cannot resume (use host repair)');

  const plannedAuth = {
    ticket_id: ticketId,
    content_hash: contentHash,
    deny_session_id: denySessionId,
    consumer_session_id: consumerId,
    verified: true,
  };

  const preflight = consumeDenyRecord(marker.record, consumerId, { resumeAuth: plannedAuth });
  if (!preflight.ok) exitFrom(preflight);

  if (!write) {
    finish({
      json,
      payload: {
        tool: 'handoff',
        command: 'resume',
        dryRun: true,
        consumer: consumerId,
        deny_session: denySessionId,
        record: preflight.record,
        plannedResumeAuth: plannedAuth,
      },
      human: `handoff resume: dry-run consumer=${consumerId} deny=${denySessionId} → consumed (pass --write to persist)`,
    });
  }

  const key = requireKeyOrExit();
  lockOrExit(root, denySessionId);
  const claimed = markerUnchanged(root, denySessionId, marker.record);
  if (!claimed.ok) exitFrom(claimed);

  const authWrote = writeResumeAuth(
    root,
    consumerId,
    { ticketId, contentHash, denySessionId },
    { key },
  );
  if (!authWrote.ok) opError(`failed to write resume-auth: ${authWrote.error}`);
  const rollbackAuth = () => removeResumeAuth(root, consumerId);

  const verifiedAuth = authWrote.resumeAuth;
  if (!verifiedAuth?.verified) {
    rollbackAuth();
    opError('resume-auth failed HMAC verification after write');
  }

  const consumed = consumeDenyRecord(marker.record, consumerId, { resumeAuth: verifiedAuth });
  if (!consumed.ok) {
    rollbackAuth();
    exitFrom(consumed);
  }

  const recorded = recordOrExit(
    {
      gate: 'context-handoff-resume',
      ticket: ticketId,
      data: {
        consumer_session_id: consumerId,
        deny_session_id: denySessionId,
        content_hash: contentHash,
        outcome: 'authorized',
      },
      adlcDir,
      key,
    },
    rollbackAuth,
  );

  const stillOurs = markerUnchanged(root, denySessionId, marker.record);
  if (!stillOurs.ok) {
    rollbackAuth();
    exitFrom(stillOurs);
  }

  const persisted = writeDenyRecord(root, consumed.record);
  if (!persisted.ok) {
    rollbackAuth();
    opError(`failed to persist consumed deny: ${persisted.error}`);
  }

  finish({
    json,
    payload: {
      tool: 'handoff',
      command: 'resume',
      dryRun: false,
      record: persisted.record,
      resumeAuth: verifiedAuth,
      consumePersisted: true,
      evidence: { gate: 'context-handoff-resume', seq: recorded?.seq, outcome: 'authorized' },
    },
    human: `handoff resume: consumed deny=${denySessionId} for consumer=${consumerId}`,
  });
}
