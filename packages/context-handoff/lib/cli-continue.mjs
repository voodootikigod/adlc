/**
 * `handoff continue` CLI subcommand handler.
 */

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { parseArgs } from '@adlc/core';
import { resolveActiveTicketId } from '@adlc/tickets';
import { readDenyMarker, normalizeBindField } from './deny-marker.mjs';
import { buildFinal, CONTENT_KIND_CAPTURE } from './final.mjs';
import { HANDOFF_MAX_AGE_HOURS } from './thresholds.mjs';
import { markerUnchanged } from './deny-persist.mjs';
import { rollbackCheckpoint, writeCheckpoint } from './checkpoint.mjs';
import { conflictReport, currentBytes, restoreIfOurs } from './rollback.mjs';
import { authorizeSuccessor } from './consume.mjs';
import { capCaptureBody, hashCaptureBody, writeVerifiedCapture } from './capture.mjs';
import { buildBootstrapPrompt, composeBrief } from './brief.mjs';
import {
  finalAssistantMessageFrom,
  parseTranscript,
  transcriptTimestamp,
} from './transcript-extract.mjs';
import { evidenceTail, gitState, readTranscriptTail, ticketTitle } from './continue-inputs.mjs';
import { recordHandoffEvidence } from './evidence.mjs';
import { contentPath, resumeAuthPath } from './paths.mjs';
import {
  commonOrExit,
  exitFrom,
  finish,
  gateFail,
  lockOrExit,
  opError,
  requireKeyOrExit,
  requireSafeSession,
} from './cli-helpers.mjs';

function degrade(message) {
  gateFail(`handoff continue: ${message}`);
}

function repairHint(denySessionId) {
  return (
    `adlc handoff repair --session ${denySessionId} --ticket <id> --content-hash <hash>` +
    ' (add --write yourself once ready to mutate)'
  );
}

function resolveContinueTicket({ flag, root, env, record, denySessionId }) {
  const bound = normalizeBindField(record.ticket_id);
  if (!bound) {
    return {
      ok: false,
      error:
        `deny for session=${denySessionId} is unbound (ticket_id is null) — bind it first: ${repairHint(denySessionId)}`,
    };
  }
  const explicit = normalizeBindField(flag);
  let selected = explicit;
  if (!selected) {
    const active = resolveActiveTicketId({ root, env });
    if (!active.ok) {
      return { ok: false, error: `active ticket cannot be resolved (${active.code}): ${active.message}` };
    }
    selected = active.value ? normalizeBindField(active.value.id) : null;
  }
  if (selected && selected !== bound) {
    return {
      ok: false,
      error:
        `deny for session=${denySessionId} is bound to ticket ${bound} but the active ticket is ${selected} — ` +
        `pass --ticket ${bound} to continue that work, or re-select the ticket`,
    };
  }
  return { ok: true, ticketId: bound };
}

function narrativeOrDegrade(source, now = Date.now()) {
  if (source === undefined) return { narrative: null, note: null };
  if (typeof source !== 'string' || source.trim().length === 0) {
    degrade('--capture-from needs a transcript path');
  }
  const tail = readTranscriptTail(source);
  if (!tail.ok) degrade(`--capture-from source unreadable (${tail.error}): ${source}`);
  const parsed = parseTranscript(tail.text);
  if (parsed.entries.length === 0) {
    degrade(`--capture-from source holds no parseable transcript lines: ${source}`);
  }
  const narrative = finalAssistantMessageFrom(parsed.entries);
  if (narrative === null) return { narrative: null, note: null };

  const stamped = transcriptTimestamp(parsed.entries);
  const ageHours = (now - (stamped ?? tail.mtimeMs)) / (60 * 60 * 1000);
  if (ageHours > HANDOFF_MAX_AGE_HOURS) {
    return {
      narrative: null,
      note: `model narrative omitted: source stale (${Math.floor(ageHours)}h > ${HANDOFF_MAX_AGE_HOURS}h)`,
    };
  }
  return { narrative, note: null };
}

export function runContinue(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'deny-session': { type: 'string' },
      session: { type: 'string' },
      'capture-from': { type: 'string' },
      ticket: { type: 'string' },
      host: { type: 'string' },
      dir: { type: 'string' },
      write: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(`handoff continue --deny-session <old> [--session <new>] [--capture-from <transcript>] [--ticket <id>] [--host <h>] [--dir .adlc] [--write] [--json]

Capture the denied session, bind the final to that capture, and consume the deny
for ONE successor session — the host-orchestrated recovery from a handoff deny.
The denier is never un-denied: D2 stays sticky and the work moves to a new session.

The successor id comes from --session or is minted here; it is never taken from
agent input. --write requires ADLC_MANIFEST_KEY and runs under the denier's lock.

Exit 2 (nothing consumed): unbound deny, consumed deny, missing/corrupt
--capture-from source, a successor that already holds a resume-auth, or an
active ticket that disagrees with the deny's bind.
`);
    process.exit(0);
  }

  const denySessionId = requireSafeSession(values['deny-session'], '--deny-session');
  const successorId =
    values.session === undefined ? randomUUID() : requireSafeSession(values.session, '--session');
  if (successorId === denySessionId) {
    degrade('the successor id must differ from the denied session (its deny is sticky)');
  }
  const { root, adlcDir, write, json } = commonOrExit(values);
  const host = values.host ?? 'local';

  if (existsSync(resumeAuthPath(root, successorId))) {
    degrade(`successor session ${successorId} already holds a resume-auth — successor ids must be fresh`);
  }

  const marker = readDenyMarker(root, denySessionId);
  if (!marker.ok || !marker.record) {
    degrade(`deny marker for session=${denySessionId} unavailable (${marker.reason || 'missing'})`);
  }
  if (marker.record.status !== 'open') {
    degrade(
      `deny marker for session=${denySessionId} is ${marker.record.status} — a consumed handoff has already moved to its successor`,
    );
  }

  const ticket = resolveContinueTicket({
    flag: values.ticket,
    root,
    env: process.env,
    record: marker.record,
    denySessionId,
  });
  if (!ticket.ok) degrade(ticket.error);
  const ticketId = ticket.ticketId;

  const narrative = narrativeOrDegrade(values['capture-from']);
  const git = gitState(root);
  const body = capCaptureBody(
    composeBrief({
      ticketId,
      ticketTitle: ticketTitle(adlcDir, ticketId),
      evidenceTail: evidenceTail(adlcDir),
      gitBranch: git.branch,
      gitStatus: git.status,
      flailSignals: null,
      modelNarrative: narrative.narrative,
      narrativeNote: narrative.note,
    }),
  ).body;
  const contentHash = hashCaptureBody(body);
  const bootstrap = buildBootstrapPrompt({ denySessionId, ticketId, body });
  if (!bootstrap.ok) degrade(bootstrap.error);
  const bootstrapPrompt = bootstrap.prompt;

  if (!write) {
    finish({
      json,
      payload: {
        tool: 'handoff',
        command: 'continue',
        dryRun: true,
        successor_session_id: successorId,
        ticket_id: ticketId,
        content_path: contentPath(root, denySessionId),
        content_hash: contentHash,
        bootstrap_prompt: bootstrapPrompt,
      },
      human: `handoff continue: dry-run deny=${denySessionId} successor=${successorId} ticket=${ticketId} content_hash=${contentHash} (pass --write to persist)`,
    });
  }

  const key = requireKeyOrExit();
  lockOrExit(root, denySessionId);
  const claimed = markerUnchanged(root, denySessionId, marker.record);
  if (!claimed.ok) exitFrom(claimed);

  const capturePath = contentPath(root, denySessionId);
  const priorCaptureBytes = currentBytes(capturePath);
  const wroteCapture = writeVerifiedCapture(root, denySessionId, body);
  const wroteCaptureBytes = wroteCapture.ok ? wroteCapture.bytes : null;
  const rollbackCapture = () =>
    restoreIfOurs({
      path: capturePath,
      wroteBytes: wroteCaptureBytes,
      priorBytes: priorCaptureBytes,
      label: 'capture',
    });
  if (!wroteCapture.ok) {
    rollbackCapture();
    opError(`failed to write capture: ${wroteCapture.error}`);
  }

  const planned = buildFinal({
    sessionId: denySessionId,
    ticketId,
    contentHash,
    contentKind: CONTENT_KIND_CAPTURE,
    host,
  });
  const checkpoint = writeCheckpoint(root, denySessionId, planned, { expected: marker.record });
  if (!checkpoint.ok) {
    rollbackCapture();
    exitFrom(checkpoint);
  }

  const undoFiles = () => [
    ...rollbackCheckpoint(root, denySessionId, checkpoint),
    rollbackCapture(),
  ];
  const undoAndExit = (result) => {
    const conflicts = conflictReport([...undoFiles(), result?.authRollback].filter(Boolean));
    exitFrom({
      ...result,
      message: conflicts ? `${result.error || result.message} — ${conflicts}` : result.error || result.message,
    });
  };

  const bound = readDenyMarker(root, denySessionId);
  if (!bound.ok) {
    undoAndExit({ error: `deny marker unreadable after bind: ${bound.reason}`, exitCode: 1 });
  }

  const authorized = authorizeSuccessor({
    root,
    denySessionId,
    successorId,
    ticketId,
    contentHash,
    key,
    expected: bound.record,
    recordEvidence: () =>
      recordHandoffEvidence({
        gate: 'context-handoff-continue',
        ticket: ticketId,
        data: {
          deny_session_id: denySessionId,
          successor_session_id: successorId,
          content_hash: contentHash,
          outcome: 'authorized',
        },
        dir: adlcDir,
        key,
      }),
  });
  if (!authorized.ok) {
    undoAndExit(authorized);
  }

  finish({
    json,
    payload: {
      tool: 'handoff',
      command: 'continue',
      dryRun: false,
      successor_session_id: successorId,
      ticket_id: ticketId,
      content_path: wroteCapture.path,
      content_hash: contentHash,
      bootstrap_prompt: bootstrapPrompt,
      evidence: { gate: 'context-handoff-continue', seq: authorized.evidence?.seq },
    },
    human: `handoff continue: deny=${denySessionId} consumed for successor=${successorId} ticket=${ticketId} content=${wroteCapture.path}`,
  });
}
