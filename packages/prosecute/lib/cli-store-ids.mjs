// cli-store-ids.mjs — canonical ticket-id discovery and near-miss suggestion
// for `record-cross-model`'s unknown-ticket refusal.

import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { git, repoRoot } from '@adlc/core';
import { detectTicketStore, GitTreeTicketStore } from '@adlc/tickets';
import { readTicketArray } from './cli-evidence.mjs';

export function storeTicketIds(ledgerDir) {
  const resolved = resolve(ledgerDir);
  let canonical;
  let existingAnchor;
  try {
    canonical = realpathSync(resolved);
    existingAnchor = canonical;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    let ancestor = dirname(resolved);
    const suffix = [basename(resolved)];
    while (!existsSync(ancestor) && dirname(ancestor) !== ancestor) {
      suffix.unshift(basename(ancestor));
      ancestor = dirname(ancestor);
    }
    existingAnchor = realpathSync(ancestor);
    canonical = join(existingAnchor, ...suffix);
  }
  const discoveryStart = existingAnchor;
  let root = null;
  try {
    root = repoRoot(discoveryStart);
  } catch (err) {
    const notARepo = err?.status === 128 && /not a git repository/i.test(String(err?.stderr ?? ''));
    if (!notARepo) {
      throw new Error(`could not establish whether a canonical ticket store exists (git discovery failed: ${err.message}); fix git, or record a store-external id deliberately with --allow-unknown-ticket`);
    }
  }
  const detectionRoots = root !== null ? [root] : [...new Set([dirname(canonical), canonical])];
  let present = false;
  const ids = new Set();
  const addId = (id) => {
    if (typeof id === 'string' && id.trim() !== '') ids.add(id);
  };
  for (const detectionRoot of detectionRoots) {
    try {
      for (const t of detectTicketStore({ root: detectionRoot, env: {} }).load().mutableTickets()) addId(t.id);
      present = true;
    } catch (err) {
      if (err.code !== 'STORE_NOT_FOUND') {
        throw new Error(`canonical ticket store under ${detectionRoot} exists but cannot be read to validate --ticket: ${err.message}`);
      }
    }
  }
  const dirTablePath = join(canonical, 'tickets.json');
  if (existsSync(dirTablePath)) {
    for (const t of readTicketArray(dirTablePath)) addId(t.id);
    present = true;
  }
  if (root !== null) {
    let headResolves = true;
    try {
      git(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: root });
    } catch (err) {
      if (err?.status !== 1) {
        throw new Error(`could not resolve HEAD to validate --ticket against tracked ticket state: ${err.message}`);
      }
      headResolves = false;
    }
    if (headResolves) {
      const sFlagged = git(['ls-files', '-t', '--', '.adlc/tickets.json', '.adlc/tickets'], { cwd: root })
        .split('\n')
        .filter((line) => line.startsWith('S '))
        .map((line) => line.slice(2));
      const wholeStoreFromHead = !present ||
        sFlagged.some((path) => path === '.adlc/tickets.json' || path.endsWith('/.store.json'));
      if (wholeStoreFromHead) {
        try {
          for (const t of new GitTreeTicketStore({ cwd: root, revision: 'HEAD' }).load().mutableTickets()) addId(t.id);
          present = true;
        } catch (err) {
          if (err.code !== 'STORE_NOT_FOUND') {
            throw new Error(`ticket store tracked at HEAD cannot be read to validate --ticket: ${err.message}`);
          }
        }
      } else {
        for (const path of sFlagged) {
          let shard;
          try {
            shard = JSON.parse(git(['show', `HEAD:${path}`], { cwd: root }));
          } catch (err) {
            throw new Error(`skip-worktree shard ${path} cannot be read from HEAD to validate --ticket: ${err.message}`);
          }
          addId(shard?.id);
        }
      }
    }
  }
  return { present, ids: [...ids] };
}

export function editDistance(a, b, cap) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > cap) return cap + 1;
    prev = cur;
  }
  return prev[b.length];
}

export function nearMissIds(id, ids, { cap = 2, limit = 5 } = {}) {
  const target = String(id).toUpperCase();
  return ids
    .map((candidate) => ({ candidate, distance: editDistance(target, String(candidate).toUpperCase(), cap) }))
    .filter((entry) => entry.distance <= cap)
    .sort((x, y) => x.distance - y.distance)
    .slice(0, limit)
    .map((entry) => entry.candidate);
}
