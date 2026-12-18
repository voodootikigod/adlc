// lib/diff.mjs — structural JSON diff engine (pure functions, no side effects)
// Returns a list of change descriptors: { path, type, before, after }

const MAX_PATHS = 50;

/**
 * Recursively diff two JSON values, collecting change descriptors.
 * @param {*} before
 * @param {*} after
 * @param {string} path - dot-notation path prefix
 * @param {Array} changes - accumulator (mutated internally only)
 * @returns {Array<{path, type, before, after}>}
 */
function collectChanges(before, after, path, changes, limit) {
  if (limit !== undefined && changes.length >= limit) return changes;

  // Identical (primitive or same reference)
  if (before === after) return changes;

  const beforeType = typeOf(before);
  const afterType = typeOf(after);

  // Type mismatch — report as a single valueChanged
  if (beforeType !== afterType) {
    changes.push({ path: path || '(root)', type: 'typeChanged', before, after });
    return changes;
  }

  if (beforeType === 'array') {
    diffArrays(before, after, path, changes, limit);
    return changes;
  }

  if (beforeType === 'object') {
    diffObjects(before, after, path, changes, limit);
    return changes;
  }

  // Primitive inequality
  if (before !== after) {
    changes.push({ path: path || '(root)', type: 'valueChanged', before, after });
  }

  return changes;
}

function diffArrays(before, after, path, changes, limit) {
  if (before.length !== after.length) {
    changes.push({
      path: path || '(root)',
      type: 'arrayLengthChanged',
      before: before.length,
      after: after.length,
    });
  }
  // Compare the full shared prefix so later element regressions are never masked
  // by an earlier divergent index (bounded by `limit` / MAX_PATHS).
  const len = Math.min(before.length, after.length);
  for (let i = 0; i < len; i++) {
    if (limit !== undefined && changes.length >= limit) break;
    const elemPath = `${path}[${i}]`;
    collectChanges(before[i], after[i], elemPath, changes, limit);
  }
}

function diffObjects(before, after, path, changes, limit) {
  const allKeys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of allKeys) {
    if (limit !== undefined && changes.length >= limit) break;
    const keyPath = path ? `${path}.${key}` : key;
    if (!(key in before)) {
      changes.push({ path: keyPath, type: 'keyAdded', after: after[key] });
    } else if (!(key in after)) {
      changes.push({ path: keyPath, type: 'keyRemoved', before: before[key] });
    } else {
      collectChanges(before[key], after[key], keyPath, changes, limit);
    }
  }
}

function typeOf(val) {
  if (val === null) return 'null';
  if (Array.isArray(val)) return 'array';
  return typeof val;
}

/**
 * Diff two JSON body values.
 * Returns { changes, capped, total } where capped is true if MAX_PATHS was hit,
 * changes is capped to MAX_PATHS, and total is the full count of changes found.
 */
export function diffJson(before, after) {
  const allChanges = [];
  collectChanges(before, after, '', allChanges, MAX_PATHS + 1);
  const total = allChanges.length;
  const capped = total > MAX_PATHS;
  const changes = capped ? allChanges.slice(0, MAX_PATHS) : allChanges;
  return { changes, capped, total };
}

export const diffBodies = diffJson;

/**
 * Produce a per-route diff comparing a before-capture entry to an after-capture entry.
 * Returns one of:
 *   - null                         → genuinely identical (both reachable, no diff)
 *   - { route, diffs }             → reachable on at least one side, differences found
 *   - { route, unreachable: true } → errored on BOTH sides (dead in both snapshots)
 *
 * An all-error pair is NOT identical: a route unreachable in both captures must be
 * surfaced, never silently passed through the gate as "no change".
 */
export function diffRoute(beforeEntry, afterEntry) {
  const diffs = [];

  if (beforeEntry.error && afterEntry.error) {
    if (beforeEntry.error !== afterEntry.error) {
      diffs.push({ field: 'error', before: beforeEntry.error, after: afterEntry.error });
      return { route: routeKey(beforeEntry), diffs };
    }
    // Same error string on both sides — still unreachable, not identical.
    return { route: routeKey(beforeEntry), unreachable: true, error: beforeEntry.error };
  }

  if (beforeEntry.error || afterEntry.error) {
    diffs.push({
      field: 'error',
      before: beforeEntry.error ?? null,
      after: afterEntry.error ?? null,
    });
    return { route: routeKey(beforeEntry), diffs };
  }

  if (beforeEntry.status !== afterEntry.status) {
    diffs.push({ field: 'status', before: beforeEntry.status, after: afterEntry.status });
  }

  if (normalizeContentType(beforeEntry.contentType) !== normalizeContentType(afterEntry.contentType)) {
    diffs.push({ field: 'contentType', before: beforeEntry.contentType, after: afterEntry.contentType });
  }

  if (beforeEntry.headers && afterEntry.headers && typeof beforeEntry.headers === 'object' && typeof afterEntry.headers === 'object') {
    const { changes: headerChanges } = diffJson(beforeEntry.headers, afterEntry.headers);
    if (headerChanges.length > 0) {
      diffs.push({ field: 'headers', changes: headerChanges });
    }
  }

  // Body diff: prefer structural for JSON, hash-based for text
  const beforeBody = beforeEntry.body;
  const afterBody = afterEntry.body;

  if (isJsonBody(beforeEntry) && isJsonBody(afterEntry)) {
    const { changes, capped, total } = diffJson(beforeBody, afterBody);
    if (changes.length > 0) {
      diffs.push({ field: 'body', type: 'json', changes, capped, total });
    }
  } else {
    // Text: compare by hash
    const beforeHash = beforeBody?.textHash ?? null;
    const afterHash = afterBody?.textHash ?? null;
    if (beforeHash !== afterHash) {
      diffs.push({
        field: 'body',
        type: 'text',
        before: { textHash: beforeHash, bytes: beforeBody?.bytes },
        after: { textHash: afterHash, bytes: afterBody?.bytes },
      });
    }
  }

  return diffs.length ? { route: routeKey(beforeEntry), diffs } : null;
}

/**
 * Whether an entry's body is compared structurally (JSON) or by text hash.
 * Exported so loadSnapshot validates the body SHAPE with the same predicate
 * diffRoute compares it with — two definitions would drift.
 */
export function isJsonBody(entry) {
  const ct = entry.contentType ?? '';
  return ct.includes('application/json') || ct.includes('+json');
}

function normalizeContentType(ct) {
  if (!ct) return '';
  // Strip parameters like charset
  return ct.split(';')[0].trim().toLowerCase();
}

export function routeKey(entry) {
  const method = typeof entry.method === 'string' ? entry.method.toUpperCase() : entry.method;
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  return id ? `${method} ${entry.path} [${id}]` : `${method} ${entry.path}`;
}

export function commandKey(entry) {
  return `CMD ${typeof entry.id === 'string' ? entry.id.trim() : entry.id}`;
}
