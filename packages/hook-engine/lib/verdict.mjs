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

const STRICT_VERDICT_KEYS = ['verdict', 'decision', 'gateDecision', 'reviewVerdict'];
const STATUS_KEYS = ['status', 'outcome', 'state'];
const NESTED_OBJECT_KEYS = [
  'result', 'review', 'outcome', 'verdict', 'status',
  'decision', 'state', 'gateDecision', 'reviewVerdict',
];
const PROMPT_ONLY_VERDICT_LABEL_SRC = '(?:final\\s+)?(?:verdict|decision|status|outcome)\\s*[:=\\-\\u2013\\u2014]\\s*';
const PROMPT_ONLY_FAIL_BODY_SRC = '(?:fail(?:ed|ing)?|needs[-_\\s]+attention|no[-_\\s]+ship|not[-_\\s]+approved|do[-_\\s]+not[-_\\s]+ship|cannot[-_\\s]+ship|reject(?:ed)?|revok(?:ed|e)|block(?:ed)?|den(?:y|ied)|error(?:ed)?|incomplete|abort(?:ed)?|cancel(?:led|ed)?|pending|unverified|unknown)(?:$|[\\s:;,.!?(\\[\\-\\u2013\\u2014])';
const PROMPT_ONLY_FAIL_PREFIX_RE = new RegExp(`^(?:${PROMPT_ONLY_VERDICT_LABEL_SRC})?${PROMPT_ONLY_FAIL_BODY_SRC}`, 'i');
const PROMPT_ONLY_EXPLICIT_FAIL_LINE_RE = new RegExp(`^${PROMPT_ONLY_VERDICT_LABEL_SRC}${PROMPT_ONLY_FAIL_BODY_SRC}`, 'i');
const PROMPT_ONLY_VERDICT_HEADING_RE =
  /^(?:(?:final|overall|review|prosecution|gate|premortem|parallax|cross[-\s]?model)\s+){0,3}(?:verdict|decision|status|outcome)\s*[:=\-\u2013\u2014]?$/i;
const PROMPT_ONLY_HR_RE = /^[=\-\u2013\u2014\s]+$/;
const PROMPT_ONLY_UNAMBIGUOUS_FAIL_RE =
  /^(?:needs[-_\s]+attention|no[-_\s]+ship|not[-_\s]+approved|do[-_\s]+not[-_\s]+ship|cannot[-_\s]+ship|reject(?:ed)?|revok(?:ed|e)|den(?:y|ied))(?:$|[\s:;,.!?(\u2013\u2014]|\s+-)/i;
const PROMPT_ONLY_STANDALONE_FAIL_RE =
  /^(?:fail(?:ed|ing)?|block(?:ed)?|error(?:ed)?|incomplete|abort(?:ed)?|cancel(?:led|ed)?|pending|unverified|unknown)(?:$|\s*[:;,.!?(\u2013\u2014]|\s+-\s)/i;

function normalizePromptOnlyVerdictLine(line) {
  let s = String(line ?? '').trim().toLowerCase();
  let prev;
  do {
    prev = s;
    s = s.replace(/^(?:[#>]+\s*|[-*+]\s+|\d+[.)]\s+)/, '');
  } while (s !== prev);
  return s
    .replace(/[*`~]+/g, '')
    .replace(/[[\]()]+/g, ' ')
    .replace(/(^|[\s:;,.!?(\-\u2013\u2014])_+|(?<!_)_+(?=$|[\s:;,.!?)\-\u2013\u2014])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function isFailingPromptOnlyVerdict(text) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map(normalizePromptOnlyVerdictLine)
    .filter(Boolean);
  if (lines.length === 0) return true;
  if (PROMPT_ONLY_FAIL_PREFIX_RE.test(lines[0])) return true;
  for (let i = 0; i < lines.length; i += 1) {
    if (i > 0 && PROMPT_ONLY_EXPLICIT_FAIL_LINE_RE.test(lines[i])) return true;
    if (PROMPT_ONLY_VERDICT_HEADING_RE.test(lines[i])) {
      let j = i + 1;
      while (j < lines.length && PROMPT_ONLY_HR_RE.test(lines[j])) j += 1;
      if (
        j < lines.length &&
        (PROMPT_ONLY_UNAMBIGUOUS_FAIL_RE.test(lines[j]) || PROMPT_ONLY_STANDALONE_FAIL_RE.test(lines[j]))
      ) {
        return true;
      }
    }
  }
  return false;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function collectNestedObjects(entry, maxDepth = 3) {
  const objects = [];
  const seen = new Set();
  const queue = [{ obj: entry, depth: 0 }];
  if (isRecord(entry.data)) {
    queue.push({ obj: entry.data, depth: 0 });
  }
  while (queue.length > 0) {
    const { obj, depth } = queue.shift();
    if (!isRecord(obj) || seen.has(obj)) continue;
    seen.add(obj);
    objects.push(obj);
    if (depth >= maxDepth) continue;
    for (const key of NESTED_OBJECT_KEYS) {
      if (isRecord(obj[key]) && !seen.has(obj[key])) {
        queue.push({ obj: obj[key], depth: depth + 1 });
      }
    }
  }
  return objects;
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

  const objects = collectNestedObjects(entry, 3);
  const isPromptOnly = isRecord(entry.data) && entry.data.promptOnly === true;
  let hasPositive = false;
  let hasUnknownStatus = false;
  let sawStrictObjectKey = false;
  let sawStatusObjectKey = false;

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
      if (val === undefined || val === null) return 'fail';
      if (isRecord(val)) {
        if (Object.keys(val).length === 0) return 'fail';
        sawStrictObjectKey = true;
        continue;
      }
      if (typeof val !== 'string') return 'fail';
      const norm = val.trim().toLowerCase();
      if (!norm || FAILING_VERDICT_VALUES.has(norm)) return 'fail';
      if (PASSING_VERDICT_VALUES.has(norm)) {
        hasPositive = true;
      } else if (isPromptOnly && obj === entry.data && key === 'verdict') {
        // recordPromptOnlyVerdict records free-form operator prose under
        // `data.verdict` with `data.promptOnly === true` (e.g. premortem /
        // parallax `--record-verdict`). Non-empty non-failing prose is accepted.
        if (isFailingPromptOnlyVerdict(norm)) return 'fail';
        hasPositive = true;
      } else {
        return 'fail';
      }
    }

    for (const key of STATUS_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
      const val = obj[key];
      if (val === undefined || val === null) {
        hasUnknownStatus = true;
        continue;
      }
      if (isRecord(val)) {
        if (Object.keys(val).length === 0) {
          hasUnknownStatus = true;
        } else {
          sawStatusObjectKey = true;
        }
        continue;
      }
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

  if (sawStrictObjectKey && !hasPositive) return 'fail';
  if ((hasUnknownStatus || sawStatusObjectKey) && !hasPositive) return 'unapproved';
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

function recordMaxTs(map, key, ts) {
  const revTs = parseTsMs(ts);
  const prevTs = map.get(key);
  if (revTs === null || prevTs === Infinity) {
    map.set(key, Infinity);
  } else if (prevTs === undefined || revTs > prevTs) {
    map.set(key, revTs);
  }
}

/**
 * Filter verified, non-telemetry manifest entries to passing evidence while
 * enforcing order-independent terminal revocation across the manifest forest.
 *
 * - Exact-revision revocations (`rev !== ''`) terminally revoke that exact
 *   `(gate, ticket, rev)` regardless of segment order or timestamp.
 * - Unscoped revocations (`rev === ''`) terminally revoke unscoped approvals
 *   for `(gate, ticket)` (and gate-wide when `entry.ticket` is omitted) and
 *   any revision-scoped approval not strictly newer.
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
  const revokedGateUnscoped = new Map();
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
    const gateKey = entry.gate ?? '';
    const scopeKey = `${gateKey}\u0000${entry.ticket ?? ''}`;
    if (eRev !== '') {
      revokedRevisions.add(`${scopeKey}\u0000${eRev}`);
      if (!entry.ticket) revokedGateRevisions.add(`${gateKey}\u0000${eRev}`);
    } else {
      if (!entry.ticket) recordMaxTs(revokedGateUnscoped, gateKey, entry.ts);
      if (!ticketId || entry.ticket === ticketId) recordMaxTs(revokedUnscoped, scopeKey, entry.ts);
    }

    const matchesQueryTicket = !ticketId || !entry.ticket || entry.ticket === ticketId;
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

    const gateKey = entry.gate ?? '';
    const scopeKey = `${gateKey}\u0000${entry.ticket ?? ''}`;
    if (eRev !== '' && (revokedRevisions.has(`${scopeKey}\u0000${eRev}`) || revokedGateRevisions.has(`${gateKey}\u0000${eRev}`))) {
      revoked = true;
      continue;
    }
    const scopeRevTs = revokedUnscoped.get(scopeKey);
    const gateRevTs = revokedGateUnscoped.get(gateKey);
    const maxRevTs =
      scopeRevTs !== undefined && gateRevTs !== undefined
        ? Math.max(scopeRevTs, gateRevTs)
        : (scopeRevTs ?? gateRevTs);
    if (maxRevTs !== undefined) {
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
