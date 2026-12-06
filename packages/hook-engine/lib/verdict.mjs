// verdict.mjs — manifest entry verdict classification and order-independent
// terminal revocation filtering shared across Stop hooks and command gates.

export const FAILING_VERDICT_VALUES = Object.freeze(new Set([
  'fail', 'failed', 'error', 'errored', 'blocked', 'block',
  'reject', 'rejected', 'needs-attention', 'revoked', 'revoke',
  'no-ship', 'deny', 'denied', 'incomplete', 'aborted',
  'cancelled', 'canceled', 'pending', 'unverified', 'unknown',
]));

export const PASSING_VERDICT_VALUES = Object.freeze(new Set([
  'approve', 'approved', 'pass', 'passed', 'ok', 'clean',
  'ship', 'allow', 'allowed', 'verified', 'success', 'succeeded',
  'complete', 'completed',
]));

const STRICT_VERDICT_KEYS = ['verdict', 'decision'];
const STATUS_KEYS = ['status', 'outcome', 'state'];

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Classify a single signed manifest entry's verdict payload.
 * Returns:
 *   - `'fail'` for any explicit failing/revoked/denied/false signal
 *   - `'pass'` for an explicit passing/approved/true signal
 *   - `'unapproved'` for a non-empty unrecognized status/outcome/state
 *   - `'implicit-pass'` for legacy signed entries carrying no verdict/status fields
 *
 * @param {object} entry
 * @returns {'pass' | 'implicit-pass' | 'fail' | 'unapproved'}
 */
export function classifyManifestEntryVerdict(entry) {
  if (!isRecord(entry)) return 'fail';

  if (entry.data === false) return 'fail';
  if (typeof entry.data === 'string') {
    const norm = entry.data.trim().toLowerCase();
    if (FAILING_VERDICT_VALUES.has(norm)) return 'fail';
    if (PASSING_VERDICT_VALUES.has(norm)) return 'pass';
  }

  const objects = [entry];
  if (isRecord(entry.data)) {
    objects.push(entry.data);
    for (const nestedKey of ['result', 'review', 'outcome', 'verdict']) {
      if (isRecord(entry.data[nestedKey])) objects.push(entry.data[nestedKey]);
    }
  }
  if (isRecord(entry.result)) objects.push(entry.result);

  const isPromptOnly = isRecord(entry.data) && entry.data.promptOnly === true;
  let hasPositive = false;
  let hasUnknownStatus = false;

  for (const obj of objects) {
    if (
      obj.pass === false || obj.passed === false || obj.ok === false ||
      obj.approved === false || obj.valid === false || obj.success === false ||
      obj.revoked === true || obj.blocked === true || obj.failed === true || obj.denied === true
    ) {
      return 'fail';
    }

    for (const key of STRICT_VERDICT_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
      const val = obj[key];
      if (val === undefined || val === null || isRecord(val)) continue;
      if (typeof val !== 'string') return 'fail';
      const norm = val.trim().toLowerCase();
      if (!norm || FAILING_VERDICT_VALUES.has(norm)) return 'fail';
      if (PASSING_VERDICT_VALUES.has(norm)) {
        hasPositive = true;
      } else if (isPromptOnly && obj === entry.data && key === 'verdict') {
        // recordPromptOnlyVerdict records free-form operator prose under
        // `data.verdict` with `data.promptOnly === true` (e.g. premortem /
        // parallax `--record-verdict`). Non-empty non-failing prose is accepted.
        hasPositive = true;
      } else {
        return 'fail';
      }
    }

    for (const key of STATUS_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
      const val = obj[key];
      if (val === undefined || val === null || isRecord(val)) continue;
      if (typeof val !== 'string') return 'fail';
      const norm = val.trim().toLowerCase();
      if (!norm || FAILING_VERDICT_VALUES.has(norm)) return 'fail';
      if (PASSING_VERDICT_VALUES.has(norm)) {
        hasPositive = true;
      } else {
        hasUnknownStatus = true;
      }
    }

    if (
      obj.pass === true || obj.passed === true || obj.ok === true ||
      obj.approved === true || obj.valid === true || obj.success === true
    ) {
      hasPositive = true;
    }
  }

  if (hasUnknownStatus && !hasPositive) return 'unapproved';
  return hasPositive ? 'pass' : 'implicit-pass';
}

function entryRevision(entry) {
  const rev = entry?.data?.revision ?? entry?.revision ?? null;
  return typeof rev === 'string' ? rev.trim() : '';
}

function entryTicketHash(entry) {
  return entry?.data?.ticketHash ?? entry?.data?.cache?.ticketHash ?? null;
}

function parseTsMs(ts) {
  if (typeof ts !== 'string' && typeof ts !== 'number') return null;
  const ms = Date.parse(String(ts));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Filter verified, non-telemetry manifest entries to passing evidence while
 * enforcing order-independent terminal revocation across the manifest forest.
 *
 * - Exact-revision revocations (`rev !== ''`) terminally revoke that exact
 *   `(gate, ticket, rev)` regardless of segment order or timestamp.
 * - Unscoped revocations (`rev === ''`) terminally revoke unscoped approvals
 *   for `(gate, ticket)` and any revision-scoped approval not strictly newer.
 *
 * @param {object[]} entries
 * @param {{ gate?: string | null, ticketId?: string | null, revision?: string | null, ticketHash?: string | null }} [query]
 * @returns {{ passingEntries: object[], revoked: boolean, failedEntries: object[] }}
 */
export function filterVerifiedPassingEntries(
  entries,
  { gate = null, ticketId = null, revision = null, ticketHash = null } = {},
) {
  const list = Array.isArray(entries) ? entries : [];
  const revokedRevisions = new Set();
  const revokedGateRevisions = new Set();
  const revokedUnscoped = new Map();
  const failedEntries = [];

  for (const entry of list) {
    if (!isRecord(entry)) continue;
    if (gate && entry.gate !== gate) continue;
    if (ticketId && entry.ticket && entry.ticket !== ticketId) continue;
    if (ticketHash) {
      const eHash = entryTicketHash(entry);
      if (eHash !== null && eHash !== ticketHash) continue;
    }
    const kind = classifyManifestEntryVerdict(entry);
    if (kind !== 'fail') continue;

    const eRev = entryRevision(entry);
    const scopeKey = `${entry.gate ?? ''}\u0000${entry.ticket ?? ''}`;
    if (eRev !== '') {
      revokedRevisions.add(`${scopeKey}\u0000${eRev}`);
      if (!entry.ticket) revokedGateRevisions.add(`${entry.gate ?? ''}\u0000${eRev}`);
    } else if (!ticketId || entry.ticket === ticketId) {
      const revTs = parseTsMs(entry.ts);
      const prevTs = revokedUnscoped.get(scopeKey);
      if (revTs === null || prevTs === Infinity) {
        revokedUnscoped.set(scopeKey, Infinity);
      } else if (prevTs === undefined || revTs > prevTs) {
        revokedUnscoped.set(scopeKey, revTs);
      }
    }

    const matchesQueryTicket = !ticketId || entry.ticket === ticketId;
    const matchesQueryRev = !revision || eRev === '' || eRev === revision;
    if (matchesQueryTicket && matchesQueryRev) {
      failedEntries.push(entry);
    }
  }

  const passingEntries = [];
  let revoked = false;

  for (const entry of list) {
    if (!isRecord(entry)) continue;
    if (gate && entry.gate !== gate) continue;
    if (ticketId && entry.ticket !== ticketId) continue;
    const eRev = entryRevision(entry);
    if (revision && eRev !== revision) continue;
    if (ticketHash && entryTicketHash(entry) !== ticketHash) continue;

    const kind = classifyManifestEntryVerdict(entry);
    if (kind === 'fail') {
      revoked = true;
      continue;
    }
    if (kind !== 'pass' && kind !== 'implicit-pass') continue;

    const scopeKey = `${entry.gate ?? ''}\u0000${entry.ticket ?? ''}`;
    if (eRev !== '' && (revokedRevisions.has(`${scopeKey}\u0000${eRev}`) || revokedGateRevisions.has(`${entry.gate ?? ''}\u0000${eRev}`))) {
      revoked = true;
      continue;
    }
    if (revokedUnscoped.has(scopeKey)) {
      const maxRevTs = revokedUnscoped.get(scopeKey);
      if (eRev === '') {
        revoked = true;
        continue;
      }
      const eTs = parseTsMs(entry.ts);
      if (maxRevTs === Infinity || eTs === null || eTs <= maxRevTs) {
        revoked = true;
        continue;
      }
    }
    passingEntries.push(entry);
  }

  if (passingEntries.length === 0 && failedEntries.length > 0) {
    revoked = true;
  }

  return { passingEntries, revoked, failedEntries };
}
