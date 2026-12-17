/**
 * agreement.mjs — Group candidates by normalized change set, select winner.
 * Pure functions — no I/O.
 */

/**
 * Normalize content for comparison: collapse all whitespace runs to single space,
 * strip leading/trailing whitespace per line.
 */
export function normalizeContent(str) {
  return str
    .split('\n')
    .map((l) => l.trim().replace(/\s+/g, ' '))
    .join('\n');
}

/**
 * Produce a stable, collision-free string key for a candidate's changeset.
 * Uses canonical JSON tuple encoding so replacement text containing `|` or `::`
 * cannot collide across distinct hunks or files.
 *
 * @param {Array<{file: string, hunks: Array<{startLine, endLine, replacement}>}>} changes
 * @returns {string}
 */
export function changesetKey(changes) {
  const sorted = [...changes].sort((a, b) => Number(a.file > b.file) - Number(a.file < b.file));
  return JSON.stringify(
    sorted.map(({ file, hunks }) => {
      const sortedHunks = [...hunks].sort(
        (a, b) => (a.startLine - b.startLine) || (a.endLine - b.endLine),
      );
      return [
        file,
        sortedHunks.map((h) => [h.startLine, h.endLine, normalizeContent(h.replacement)]),
      ];
    }),
  );
}

/**
 * Group surviving candidates by their normalized changeset.
 * @param {Array<{index: number, changes: Array<{file, content}>, changedLines: number, passed: boolean}>} candidates
 * @returns {Map<string, Array<candidate>>} groups keyed by changesetKey
 */
export function groupByChangeset(candidates) {
  const groups = new Map();
  for (const c of candidates) {
    const key = changesetKey(c.changes);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  return groups;
}

/**
 * Select the winning candidate.
 * Strategy:
 *   1. Find the largest agreement group.
 *   2. Within that group, pick the candidate with the smallest changedLines.
 *   3. If tie on size, prefer earliest index.
 *
 * @param {Map<string, Array<candidate>>} groups
 * @returns {{ winner: candidate, largestGroupSize: number, totalGroups: number }}
 */
export function selectWinner(groups) {
  if (!groups || groups.size === 0) return null;

  let bestWinner = null;
  let largestSize = 0;
  let nonEmptyCount = 0;

  for (const group of groups.values()) {
    if (!Array.isArray(group) || group.length === 0) continue;
    nonEmptyCount += 1;
    const candidate = group.reduce((best, c) => {
      if (c.changedLines < best.changedLines) return c;
      if (c.changedLines === best.changedLines && c.index < best.index) return c;
      return best;
    });
    const isBetter = bestWinner === null
      || group.length > largestSize
      || (group.length === largestSize && candidate.changedLines < bestWinner.changedLines)
      || (group.length === largestSize && candidate.changedLines === bestWinner.changedLines && candidate.index < bestWinner.index);
    if (isBetter) {
      largestSize = group.length;
      bestWinner = candidate;
    }
  }

  if (bestWinner === null) return null;
  return { winner: bestWinner, largestGroupSize: largestSize, totalGroups: nonEmptyCount };
}

/**
 * Determine if the result is all-divergent (at least two surviving groups,
 * every survivor is a singleton group, and n >= 3).
 * @param {Map<string, Array<candidate>>} groups
 * @param {number} n
 * @returns {boolean}
 */
export function isAllDivergent(groups, n) {
  if (n < 3 || !groups) return false;
  const nonEmpty = [...groups.values()].filter((g) => Array.isArray(g) && g.length > 0);
  if (nonEmpty.length < 2) return false;
  return nonEmpty.every((g) => g.length <= 1);
}
