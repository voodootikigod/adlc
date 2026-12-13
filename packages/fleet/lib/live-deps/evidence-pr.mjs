// Evidence recording (usage + gate verdicts via valid --data JSON) and signal-safe PR opening.

import { usageEvidence } from '../adapters/usage.mjs';
import { transportEvidence } from '../adapters/transport-credential.mjs';
import { seatForAttempt } from '../quartermaster.mjs';

export function createEvidenceAndPrOps({ repo, io, adlcBin, seats, integrationGit }) {
  const recordDispatchUsage = ({ ticket, result, strike = 1 }) => {
    const data = usageEvidence(result);
    if (!data) return;
    const entry = seats?.get(ticket?.id);
    const warn = (why) => console.error(
      `warning: ${ticket.id} dispatch usage was NOT recorded (${why}). This call's spend is ` +
      'MISSING from the ledger, not zero — phase totals will under-report until it is re-recorded.'
    );

    let attempt = null;
    try {
      attempt = entry ? seatForAttempt(entry, strike) : null;
    } catch (e) {
      console.error(
        `warning: ${ticket.id} dispatch usage recorded WITHOUT channel provenance (${e.message}). ` +
        'The counters are real; the channel/transport that spent them is unknown for this entry.'
      );
    }
    const seat = attempt?.seat;
    if (data.usage && seat) {
      data.usage = {
        ...data.usage,
        ...(seat.provider ? { provider: seat.provider } : {}),
        ...(seat.model ? { model: seat.model } : {}),
        ...(entry?.assignment?.tier ? { tier: entry.assignment.tier } : {}),
      };
    }
    if (attempt?.channel) data.channel = attempt.channel;
    if (attempt?.escalatedFrom) data.escalatedFrom = attempt.escalatedFrom;
    Object.assign(data, transportEvidence(seat?.transport));
    if (entry?.registryDigest) data.registryDigest = entry.registryDigest;

    let res;
    try {
      res = io.adlc(
        ['gate-manifest', 'record', 'p4', '--ticket', ticket.id, '--data', JSON.stringify(data)],
        { bin: adlcBin, cwd: repo },
      );
    } catch (e) {
      warn(e.message);
      return;
    }
    if (res?.error) warn(res.error.message);
    else if (res?.signal != null) warn(`recorder killed by ${res.signal}`);
    else if (typeof res?.status !== 'number') warn('recorder produced no exit status');
    else if (res.status !== 0) warn(`recorder exited ${res.status}: ${(res.stderr ?? '').trim()}`.trim());
  };

  const recordGate = ({ ticket, phase, ok, data }) => {
    const payload =
      data && typeof data === 'object' && !Array.isArray(data)
        ? { ...data, pass: Boolean(ok), verdict: ok ? 'pass' : 'fail' }
        : { pass: Boolean(ok), verdict: ok ? 'pass' : 'fail' };
    const argv = ['gate-manifest', 'record', phase, '--ticket', ticket.id, '--data', JSON.stringify(payload)];
    const warnGate = (why) => console.error(`warning: ${ticket.id} ${phase} gate evidence was NOT recorded (${why}).`);
    let res;
    try {
      res = io.adlc(argv, { bin: adlcBin, cwd: repo });
    } catch (e) {
      warnGate(e.message);
      return { ok: false, reason: e.message };
    }
    if (res?.error) {
      warnGate(res.error.message);
      return { ok: false, reason: res.error.message };
    }
    if (res?.signal != null) {
      const why = `recorder killed by ${res.signal}`;
      warnGate(why);
      return { ok: false, reason: why };
    }
    if (typeof res?.status !== 'number') {
      const why = 'recorder produced no exit status';
      warnGate(why);
      return { ok: false, reason: why };
    }
    if (res.status !== 0) {
      const why = `recorder exited ${res.status}: ${(res.stderr ?? '').trim()}`.trim();
      warnGate(why);
      return { ok: false, reason: why };
    }
    return { ok: true };
  };

  const openPR = async ({ integrationBranch, base }) => {
    if (!io.hasGh()) return { opened: false, reason: 'gh CLI not available' };
    try {
      integrationGit('push', '-u', 'origin', integrationBranch);
      const res = await io.spawnWorker(
        'gh',
        ['pr', 'create', '--base', base, '--head', integrationBranch, '--fill'],
        { cwd: repo },
      );
      if (res?.error) throw res.error;
      if (res?.timedOut) {
        return { opened: false, reason: 'gh pr create timed out' };
      }
      if (res?.signal != null) {
        return { opened: false, reason: `gh pr create killed by signal ${res.signal}` };
      }
      if (res?.status !== 0) {
        const detail = typeof res?.status === 'number'
          ? `gh pr create exited ${res.status}: ${(res.stderr ?? '').trim()}`.trim()
          : 'gh pr create produced no exit status';
        return { opened: false, reason: detail };
      }
      return { opened: true };
    } catch (e) {
      return { opened: false, reason: e.message };
    }
  };

  return { recordDispatchUsage, recordGate, openPR };
}
