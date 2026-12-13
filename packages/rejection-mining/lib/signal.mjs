// signal.mjs — negative-signal extraction from PR review bodies.
// Pure functions — no I/O.

/**
 * Regex for negative-signal patterns in review comments.
 * Matches common objection language in PR reviews.
 */
export const NEGATIVE_SIGNAL_RE = /\b(don't|do not|should not|must not|never|avoid|instead|wrong|breaks|missing|remove this|why (is|are|do|does))\b/i;

/**
 * Test whether a text body contains a negative signal.
 * @param {string} body
 * @returns {boolean}
 */
export function hasNegativeSignal(body) {
  if (!body || typeof body !== 'string') return false;
  return NEGATIVE_SIGNAL_RE.test(body);
}

function resolveAuthor(item) {
  if (!item || typeof item !== 'object') return 'unknown';
  for (const candidate of [item.author?.login, item.user?.login, item.author, item.user]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return 'unknown';
}

function asNodeList(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object' && Array.isArray(value.nodes)) return value.nodes;
  return [];
}

function resolveLine(comment, thread = null) {
  for (const candidate of [
    comment?.line,
    comment?.originalLine,
    comment?.original_line,
    thread?.line,
    thread?.originalLine,
  ]) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Extract all review, top-level comment, and inline review-thread/comment bodies
 * from a PR detail object.
 * Each item: { body, author, prNumber, source, path?, line?, diffHunk?, isResolved?, isOutdated? }
 * source: 'review' | 'comment' | 'review-comment'
 *
 * @param {object} prDetail - { reviews?, comments?, reviewThreads?, reviewComments? }
 * @param {number} prNumber
 * @returns {Array<{body: string, author: string, prNumber: number, source: string}>}
 */
export function extractBodies(prDetail, prNumber) {
  const items = [];

  for (const r of asNodeList(prDetail?.reviews)) {
    const body = typeof r?.body === 'string' ? r.body.trim() : '';
    if (body.length > 0) {
      items.push({
        body,
        author: resolveAuthor(r),
        prNumber,
        source: 'review',
      });
    }
  }

  for (const c of asNodeList(prDetail?.comments)) {
    const body = typeof c?.body === 'string' ? c.body.trim() : '';
    if (body.length > 0) {
      items.push({
        body,
        author: resolveAuthor(c),
        prNumber,
        source: 'comment',
      });
    }
  }

  const seenInlineIds = new Set();
  const seenInlineKeys = new Set();

  const pushInline = (comment, thread = null) => {
    const body = typeof comment?.body === 'string' ? comment.body.trim() : '';
    if (body.length === 0) return;

    const author = resolveAuthor(comment);
    const path = typeof comment?.path === 'string' && comment.path
      ? comment.path
      : typeof thread?.path === 'string' && thread.path
        ? thread.path
        : undefined;
    const line = resolveLine(comment, thread);
    const diffHunk = typeof comment?.diffHunk === 'string'
      ? comment.diffHunk
      : typeof comment?.diff_hunk === 'string'
        ? comment.diff_hunk
        : undefined;
    const isResolved = typeof thread?.isResolved === 'boolean'
      ? thread.isResolved
      : typeof comment?.isResolved === 'boolean'
        ? comment.isResolved
        : undefined;
    const isOutdated = typeof thread?.isOutdated === 'boolean'
      ? thread.isOutdated
      : typeof comment?.isOutdated === 'boolean'
        ? comment.isOutdated
        : undefined;

    const ids = [];
    for (const rawId of [comment?.id, comment?.node_id]) {
      if (rawId !== undefined && rawId !== null) {
        const str = String(rawId).trim();
        if (str !== '') ids.push(str);
      }
    }
    const contentKey = `${author}\0${path ?? ''}\0${line ?? ''}\0${body}`;
    if (ids.some((k) => seenInlineIds.has(k)) || seenInlineKeys.has(contentKey)) return;
    for (const k of ids) seenInlineIds.add(k);
    seenInlineKeys.add(contentKey);

    items.push({
      body,
      author,
      prNumber,
      source: 'review-comment',
      ...(path !== undefined ? { path } : {}),
      ...(line !== undefined ? { line } : {}),
      ...(diffHunk !== undefined ? { diffHunk } : {}),
      ...(isResolved !== undefined ? { isResolved } : {}),
      ...(isOutdated !== undefined ? { isOutdated } : {}),
    });
  };

  for (const thread of asNodeList(prDetail?.reviewThreads)) {
    for (const c of asNodeList(thread?.comments)) {
      pushInline(c, thread);
    }
  }

  for (const c of asNodeList(prDetail?.reviewComments)) {
    pushInline(c, null);
  }

  return items;
}

/**
 * Filter bodies to only those containing negative signals.
 * @param {Array<{body: string, author: string, prNumber: number, source: string}>} bodies
 * @returns {Array}
 */
export function filterNegativeSignals(bodies) {
  return bodies.filter((item) => hasNegativeSignal(item.body));
}
