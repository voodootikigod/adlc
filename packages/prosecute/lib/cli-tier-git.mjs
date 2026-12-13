// cli-tier-git.mjs — git merge-base diffing, rename tracking, and base-anchored
// ticket loading for trust-root tier classification in `adlc-prosecute`.

import { realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { changedFiles, git, splitNulPaths } from '@adlc/core';
import { GitTreeTicketStore } from '@adlc/tickets';
import {
  isInsideRepo,
  parseTicketTable,
  readCanonicalTickets,
  readTicketArray,
} from './cli-evidence.mjs';

export function readBaseTickets(root, revision) {
  if (!revision) return [];
  try {
    return new GitTreeTicketStore({ cwd: root, revision }).load().mutableTickets();
  } catch (err) {
    if (err.code === 'STORE_NOT_FOUND') return [];
    throw new Error(`ticket store at base ${revision} cannot be read for tiering: ${err.message}`);
  }
}

export function resolveAtBase(root, commit, rel) {
  let parts = rel.split('/');
  for (let hops = 0; hops < 40; hops += 1) {
    let resolvedLink = false;
    for (let i = 1; i <= parts.length && !resolvedLink; i += 1) {
      const prefix = parts.slice(0, i).join('/');
      const entry = git(['ls-tree', commit, '--', prefix], { cwd: root }).trim();
      if (!entry.startsWith('120000 ')) continue;
      const target = git(['show', `${commit}:${prefix}`], { cwd: root }).trim();
      if (target.startsWith('/') || /^[A-Za-z]:/.test(target)) return null;
      const joined = [...parts.slice(0, i - 1), ...target.split('/'), ...parts.slice(i)];
      const next = [];
      for (const seg of joined) {
        if (seg === '' || seg === '.') continue;
        if (seg === '..') {
          if (next.length === 0) return null;
          next.pop();
        } else {
          next.push(seg);
        }
      }
      parts = next;
      resolvedLink = true;
    }
    if (!resolvedLink) return parts.join('/');
  }
  return null;
}

export function baseTablePath(root, tablePath) {
  let from = root;
  let to = tablePath;
  try {
    to = realpathSync.native(tablePath);
    from = realpathSync.native(root);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const rel = relative(from, to);
  if (rel.startsWith('..') || isAbsolute(rel)) return null;
  return rel.split(/[\\/]/).join('/');
}

export function renamePairs(base, root) {
  const collect = (args) => {
    const tokens = splitNulPaths(git(args, { cwd: root, encoding: 'buffer' }));
    const pairs = [];
    for (let index = 0; index < tokens.length;) {
      const status = tokens[index++];
      if (/^[RC]\d*$/.test(status)) {
        if (index + 1 < tokens.length) pairs.push({ from: tokens[index], to: tokens[index + 1] });
        index += 2;
      } else {
        index += 1;
      }
    }
    return pairs;
  };
  return [
    ...collect(['diff', '--name-status', '-z', '-M', base, '--']),
    ...collect(['diff', '--cached', '--name-status', '-z', '-M', base, '--']),
  ];
}

export function renamedSources(base, root) {
  return renamePairs(base, root).map((pair) => pair.from);
}

export function readBaseDirTickets(root, base, dir) {
  if (!base) return [];
  const commit = git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { cwd: root }).trim();
  const literal = join(resolve(dir), 'tickets.json');
  const candidates = new Set();
  const viaHead = baseTablePath(root, literal);
  if (viaHead !== null) candidates.add(viaHead);
  const lexical = relative(root, literal);
  if (!lexical.startsWith('..') && !isAbsolute(lexical)) candidates.add(lexical.split(/[\\/]/).join('/'));
  if (candidates.size > 0) {
    for (const { from, to } of renamePairs(commit, root)) {
      if (candidates.has(to)) candidates.add(from);
    }
  }
  const tickets = [];
  const read = new Set();
  for (const candidate of candidates) {
    const rel = resolveAtBase(root, commit, candidate);
    if (rel === null || read.has(rel)) continue;
    read.add(rel);
    const entry = git(['ls-tree', commit, '--', rel], { cwd: root }).trim();
    if (entry === '') continue;
    if (!/^100\d{3} blob /.test(entry)) {
      throw new Error(`${rel} at base ${base} is not a regular file — tiering cannot proceed`);
    }
    tickets.push(...parseTicketTable(git(['show', `${commit}:${rel}`], { cwd: root }), `${rel} at base ${base}`));
  }
  return tickets;
}

export function ownTicketAtBase(root, base, ticketId, dir) {
  const baseRails = new Set();
  for (const ticket of [...readBaseTickets(root, base), ...readBaseDirTickets(root, base, dir)]) {
    if (ticket?.id !== ticketId || !Array.isArray(ticket.rails)) continue;
    for (const rail of ticket.rails) if (typeof rail === 'string') baseRails.add(rail);
  }
  return { id: ticketId, baseRails: [...baseRails] };
}

export function printSkippedOwnRails(tier, ticketId, base) {
  for (const rail of tier.skippedOwnRails) {
    console.error(`tier: skipped own new rail of ticket ${ticketId}: ${rail} (not on base ${base})`);
  }
}

export function tierChangedFiles(base, root) {
  const mergeBases = git(['merge-base', '--all', base, 'HEAD'], { cwd: root })
    .trim().split('\n').filter(Boolean);
  if (mergeBases.length !== 1 || !/^[0-9a-f]{40,64}$/.test(mergeBases[0])) {
    throw new Error(`no single unambiguous merge-base between '${base}' and HEAD (git merge-base --all printed ${mergeBases.length} entries)`);
  }
  const mergeBase = mergeBases[0];
  const tracked = changedFiles(mergeBase, root);
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z'], { cwd: root })
    .split('\0').filter(Boolean);
  return [...new Set([...tracked, ...untracked, ...renamedSources(mergeBase, root)])];
}

export function mergeTicketsById(sources) {
  const byId = new Map();
  const unkeyed = [];
  for (const list of sources) {
    for (const ticket of Array.isArray(list) ? list : []) {
      if (!ticket || typeof ticket !== 'object') continue;
      const rails = Array.isArray(ticket.rails) ? ticket.rails : [];
      if (typeof ticket.id !== 'string' || ticket.id.trim() === '') {
        unkeyed.push({ ...ticket, rails: [...rails] });
        continue;
      }
      const existing = byId.get(ticket.id);
      if (!existing) {
        byId.set(ticket.id, { ...ticket, rails: [...rails] });
        continue;
      }
      const merged = new Set(existing.rails);
      for (const r of rails) merged.add(r);
      existing.rails = [...merged];
    }
  }
  return [...unkeyed, ...byId.values()];
}

export function canonicalInRepoTable(root, dir) {
  let realTable;
  let realRoot;
  try {
    realTable = realpathSync.native(join(resolve(dir), 'tickets.json'));
    realRoot = realpathSync.native(root);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return null;
  }
  return isInsideRepo(realRoot, realTable) ? realTable : null;
}

export function loadTicketsForTier(dir, root, base) {
  const sources = [readBaseTickets(root, base), readCanonicalTickets(root)];
  const table = canonicalInRepoTable(root, dir);
  if (table !== null && resolve(dir) !== resolve(root, '.adlc')) {
    sources.push(readTicketArray(table));
  }
  return mergeTicketsById(sources);
}
