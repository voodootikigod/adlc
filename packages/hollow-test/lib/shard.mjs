// hollow-test/lib/shard.mjs
// Deterministic path-hashed sharding for large-diff CI mutation runs.

import { createHash } from 'node:crypto';

export const DEFAULT_MAX_FILES_PER_SHARD = 14;
export const DEFAULT_MAX_SHARDS = 48;

/**
 * Parse a `<index>/<total>` shard specifier (1-based index, `1 <= index <= total`).
 *
 * @param {string} raw
 * @returns {{ index: number, total: number }}
 */
export function parseShardSpec(raw) {
  if (typeof raw !== 'string') {
    throw new Error(`--shard must be "<index>/<total>" (got ${typeof raw})`);
  }
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(raw.trim());
  if (!match) {
    throw new Error(`--shard must be "<index>/<total>" with positive integers (got ${JSON.stringify(raw)})`);
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || index > total) {
    throw new Error(`--shard index must satisfy 1 <= index <= total (got ${JSON.stringify(raw)})`);
  }
  return { index, total };
}

/**
 * Deterministic 1-based shard index (`1..total`) for a repo-relative path.
 * Normalizes backslashes so Windows and POSIX produce identical assignments.
 *
 * @param {string} filePath
 * @param {number} total
 * @returns {number}
 */
export function shardIndexForPath(filePath, total) {
  if (!Number.isSafeInteger(total) || total < 1) {
    throw new Error(`total shards must be a positive integer (got ${total})`);
  }
  if (total === 1) return 1;
  const normalized = String(filePath).replaceAll('\\', '/');
  const hash = createHash('sha256').update(normalized, 'utf8').digest().readUInt32BE(0);
  return (hash % total) + 1;
}

/**
 * Select the deterministic subset of `files` belonging to `shard`.
 *
 * @param {string[]} files
 * @param {{ index: number, total: number } | null | undefined} shard
 * @returns {string[]}
 */
export function selectShardFiles(files, shard) {
  if (!Array.isArray(files)) return [];
  if (!shard || shard.total <= 1) return [...files];
  return files.filter((file) => shardIndexForPath(file, shard.total) === shard.index);
}

/**
 * Plan the CI shard count and non-empty 1-based shard indices for a classified diff.
 * Small/slow/empty diffs run in a single shard (`{ total: 1, shards: [1] }`).
 *
 * @param {{ kind: string, files?: string[] }} decision
 * @param {{ maxFilesPerShard?: number, maxShards?: number }} [opts]
 * @returns {{ total: number, shards: number[] }}
 */
export function planShards(
  decision,
  { maxFilesPerShard = DEFAULT_MAX_FILES_PER_SHARD, maxShards = DEFAULT_MAX_SHARDS } = {},
) {
  if (!Number.isSafeInteger(maxFilesPerShard) || maxFilesPerShard < 1) {
    throw new Error(`maxFilesPerShard must be a positive integer (got ${maxFilesPerShard})`);
  }
  if (!Number.isSafeInteger(maxShards) || maxShards < 1) {
    throw new Error(`maxShards must be a positive integer (got ${maxShards})`);
  }
  if (!decision || decision.kind !== 'fast' || !Array.isArray(decision.files) || decision.files.length <= maxFilesPerShard || maxShards === 1) {
    return { total: 1, shards: [1] };
  }

  const minTotal = Math.min(maxShards, Math.max(2, Math.ceil(decision.files.length / maxFilesPerShard)));
  let bestTotal = minTotal;
  let bestMaxBucket = Infinity;
  let bestShards = [1];

  for (let total = minTotal; total <= maxShards; total += 1) {
    const counts = new Array(total).fill(0);
    for (const file of decision.files) {
      counts[shardIndexForPath(file, total) - 1] += 1;
    }
    const maxBucket = Math.max(...counts);
    const nonEmpty = [];
    for (let i = 0; i < total; i += 1) {
      if (counts[i] > 0) nonEmpty.push(i + 1);
    }
    if (maxBucket < bestMaxBucket) {
      bestMaxBucket = maxBucket;
      bestTotal = total;
      bestShards = nonEmpty;
    }
    if (maxBucket <= maxFilesPerShard) {
      break;
    }
  }

  return { total: bestTotal, shards: bestShards };
}
