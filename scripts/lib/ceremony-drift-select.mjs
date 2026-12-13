// Tracking-issue selection, actor normalization, and pure action decisions for ceremony-drift.

import { MARKER, renderIssueTitle, renderIssueBody } from './ceremony-drift-render.mjs';

/**
 * Reduce every rendering of one GitHub App actor (`github-actions[bot]`,
 * `app/github-actions`, `github-actions`) to a single canonical identity (#265).
 */
export function normalizeActorLogin(login) {
  return String(login ?? '')
    .trim()
    .toLowerCase()
    .replace(/^app\//, '')
    .replace(/\[bot\]$/, '');
}

/** True when a login is written in one of GitHub's bot-actor forms. */
const isBotFormLogin = (login) => /^app\//.test(String(login ?? '')) || /\[bot\]$/.test(String(login ?? ''));

/**
 * Authorship check for the unlabeled sweep. Exact match accepts configured
 * machine users directly; normalized alias match additionally requires bot
 * evidence so a human login cannot alias onto a managed bot actor.
 */
function isManagedAuthor(author, authors) {
  const login = author?.login;
  if (!login) return false;

  const lower = String(login).trim().toLowerCase();
  if (authors.some((a) => String(a).trim().toLowerCase() === lower)) return true;

  const normalized = normalizeActorLogin(login);
  if (!authors.some((a) => normalizeActorLogin(a) === normalized)) return false;
  return author?.is_bot === true || isBotFormLogin(login);
}

/**
 * Pick this job's tracking issue out of open issues by marker and/or managed
 * authorship, failing closed on ambiguity so we never overwrite or close the
 * wrong issue.
 */
export function selectTrackingIssue(issues, { authors = null, requireMarker = true } = {}) {
  let candidates = requireMarker
    ? (issues ?? []).filter((i) => typeof i?.body === 'string' && i.body.includes(MARKER))
    : [...(issues ?? [])].filter(Boolean);

  if (authors) candidates = candidates.filter((i) => isManagedAuthor(i?.author, authors));

  if (candidates.length > 1) {
    throw new Error(
      `ambiguous tracking issue: ${candidates.length} open issues carry the marker ` +
        `(#${candidates.map((i) => i.number).join(', #')}). Refusing to guess — ` +
        `close or unmark the extras, or re-label the correct one.`
    );
  }

  return candidates[0] ?? null;
}

/**
 * Decide what to do with the tracking issue (pure, no I/O).
 */
export function decideAction({ drift, existingIssue, activeTicketId = null, activeTicketUnknown = false }) {
  const entries = drift ?? [];

  if (entries.length === 0) {
    return existingIssue
      ? { action: 'close', number: existingIssue.number }
      : { action: 'noop' };
  }

  const title = renderIssueTitle(entries);
  const body = renderIssueBody(entries, { activeTicketId, activeTicketUnknown });

  if (!existingIssue) return { action: 'open', title, body };

  const unchanged = existingIssue.title === title && existingIssue.body === body;
  return unchanged
    ? { action: 'noop' }
    : { action: 'update', number: existingIssue.number, title, body };
}
