// Ticket schema + DAG math (topological order, critical path, float).
// The ticket file is the shared contract between model-router,
// merge-forecast, coldstart, rails-guard, and flail-detector.
//
// .adlc/tickets.json:
// {
//   "tickets": [
//     {
//       "id": "T1",                      // required, unique
//       "title": "…",                    // required
//       "body": "full self-contained ticket text",
//       "scope": ["src/auth/**"],        // declared file globs this ticket may touch
//       "rails": ["test/auth/**"],       // frozen paths during build
//       "edges": [{ "to": "T2", "contract": "src/types/auth.d.ts" }],  // T1 → T2 dependency
//       "duration": 1,                   // relative build-time estimate (default 1)
//       "category": "feature",           // routing category (free-form)
//       "budget": 200000                 // optional token budget
//     }
//   ]
// }

import { existsSync, lstatSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import {
  DirectoryTicketStore,
  LegacyTicketStore,
  validateTicket as validateDomainTicket,
} from '@adlc/tickets';

export const TICKETS_PATH = '.adlc/tickets.json';
export const TICKET_TRUST_ROOT_RAILS = Object.freeze([
  '.adlc/tickets.json',
  '.adlc/tickets/.store.json',
  '.adlc/tickets/**',
  '.adlc/current-ticket.json',
  '.adlc/manifest.jsonl',
  '.adlc/manifest.d/**',
  '.adlc/admin.pub',
  '.adlc/config.json',
  '.gitattributes',
]);
export const MANIFEST_TRUST_ROOT_RAILS = Object.freeze([
  '.adlc/manifest.jsonl',
  '.adlc/manifest.d/**',
]);

/** True when either supported ticket backend (or an explicit override) exists. */
export function ticketStoreExists(root = '.', override = null) {
  if (override) return existsSync(isAbsolute(override) ? override : join(root, override));
  return existsSync(join(root, '.adlc/tickets.json')) || existsSync(join(root, '.adlc/tickets/.store.json'));
}

/** Validate one ticket. Returns an array of error strings (empty = valid). */
export function validateTicket(t) {
  return validateDomainTicket(t);
}

/** Load + validate a tickets file. Returns { tickets, errors }. */
export function loadTickets(path = TICKETS_PATH) {
  try {
    const directoryPath = join(dirname(path), 'tickets');
    const store = existsSync(path)
      ? lstatSync(path).isDirectory() ? new DirectoryTicketStore(path) : new LegacyTicketStore(path)
      : existsSync(directoryPath)
        ? new DirectoryTicketStore(directoryPath)
        : null;
    if (!store) return { tickets: [], snapshot: null, errors: [`tickets file not found: ${path}`] };
    const snapshot = store.load();
    return { tickets: snapshot.mutableTickets(), snapshot, errors: [] };
  } catch (err) {
    return { tickets: [], snapshot: null, errors: Array.isArray(err.details) ? [...err.details] : [err.message] };
  }
}

/**
 * Topological order. Edges mean "this ticket must complete before edge.to".
 * Returns { order: [ids…], cycle: [ids…] | null }.
 */
export function topoSort(tickets) {
  const ids = tickets.map((t) => t.id);
  const indegree = Object.fromEntries(ids.map((id) => [id, 0]));
  const out = Object.fromEntries(ids.map((id) => [id, []]));
  for (const t of tickets) {
    for (const e of t.edges ?? []) {
      out[t.id].push(e.to);
      indegree[e.to] += 1;
    }
  }
  const queue = ids.filter((id) => indegree[id] === 0);
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const next of out[id]) {
      if (--indegree[next] === 0) queue.push(next);
    }
  }
  if (order.length !== ids.length) {
    return { order, cycle: ids.filter((id) => !order.includes(id)) };
  }
  return { order, cycle: null };
}

/**
 * Critical-path-method float per ticket (classic CPM forward/backward pass).
 * duration defaults to 1. Returns { floats: {id: number}, criticalPath: [ids…],
 * makespan: number } or { error } when the DAG has a cycle.
 */
export function computeFloat(tickets) {
  const { order, cycle } = topoSort(tickets);
  if (cycle) return { error: `cycle in ticket DAG: ${cycle.join(', ')}` };
  const byId = Object.fromEntries(tickets.map((t) => [t.id, t]));
  const dur = (id) => byId[id].duration ?? 1;
  const preds = Object.fromEntries(tickets.map((t) => [t.id, []]));
  for (const t of tickets) for (const e of t.edges ?? []) preds[e.to].push(t.id);

  const earliestFinish = {};
  for (const id of order) {
    const start = Math.max(0, ...preds[id].map((p) => earliestFinish[p]));
    earliestFinish[id] = start + dur(id);
  }
  const makespan = Math.max(0, ...Object.values(earliestFinish));

  const succs = Object.fromEntries(tickets.map((t) => [t.id, (t.edges ?? []).map((e) => e.to)]));
  const latestFinish = {};
  for (const id of [...order].reverse()) {
    latestFinish[id] = succs[id].length
      ? Math.min(...succs[id].map((s) => latestFinish[s] - dur(s)))
      : makespan;
  }

  const floats = {};
  for (const id of order) floats[id] = latestFinish[id] - earliestFinish[id];
  const criticalPath = order.filter((id) => floats[id] === 0);
  return { floats, criticalPath, makespan };
}

// Re-exported for API stability: `globMatch` now lives in its own module so the
// harnesses that cannot resolve @adlc/core can be handed a verbatim copy of it,
// but every existing importer still reaches it here.
import { globMatch } from './glob.mjs';

export { globMatch };

/** Does a file path fall inside a ticket's declared scope? */
export function inScope(ticket, path) {
  return (ticket.scope ?? []).some((g) => globMatch(g, path));
}

const GLOB_TOKEN_SPLIT = /(\*\*\/|\*\*|\*)/;
// Hard byte budget for the Uint8Array product-state table in globsOverlap.
// compileGlobNfa produces at most pattern.length + 1 states, so bounding
// (ga.length + 1) * (gb.length + 1) guarantees bounded time and memory.
const MAX_GLOB_PRODUCT_BYTES = 65536;

function compileGlobNfa(pattern) {
  const tokens = pattern.split(GLOB_TOKEN_SPLIT).filter((p) => p !== '');
  const states = [{ eps: [], edges: [] }];
  const addState = () => {
    const id = states.length;
    states.push({ eps: [], edges: [] });
    return id;
  };

  let cur = 0;
  for (const token of tokens) {
    if (token === '**') {
      const next = addState();
      states[cur].edges.push({ kind: 'any', to: cur });
      states[cur].eps.push(next);
      cur = next;
    } else if (token === '**/') {
      const loop = addState();
      const next = addState();
      states[cur].eps.push(next, loop);
      states[loop].edges.push({ kind: 'any', to: loop });
      states[loop].edges.push({ kind: 'char', ch: '/', to: next });
      cur = next;
    } else if (token === '*') {
      const next = addState();
      states[cur].edges.push({ kind: 'nonSlash', to: cur });
      states[cur].eps.push(next);
      cur = next;
    } else {
      for (let i = 0; i < token.length; i++) {
        const next = addState();
        states[cur].edges.push({ kind: 'char', ch: token[i], to: next });
        cur = next;
      }
    }
  }
  return { states, accept: cur };
}

function edgesCompatible(eA, eB) {
  if (eA.kind === 'char' && eB.kind === 'char') return eA.ch === eB.ch;
  if (eA.kind === 'char') return eB.kind === 'any' || eA.ch !== '/';
  if (eB.kind === 'char') return eA.kind === 'any' || eB.ch !== '/';
  return true;
}

/** Exact glob-language intersection: true iff some path matches both ga and gb. */
function globsOverlap(ga, gb) {
  if (ga === gb) return true;
  if ((ga.length + 1) * (gb.length + 1) > MAX_GLOB_PRODUCT_BYTES) return true;
  const nfaA = compileGlobNfa(ga);
  const nfaB = compileGlobNfa(gb);
  const nB = nfaB.states.length;
  const visited = new Uint8Array(nfaA.states.length * nB);
  const queue = [0];
  visited[0] = 1;

  const enqueue = (a, b) => {
    const key = a * nB + b;
    if (!visited[key]) {
      visited[key] = 1;
      queue.push(key);
    }
  };

  for (let head = 0; head < queue.length; head++) {
    const key = queue[head];
    const a = Math.floor(key / nB);
    const b = key - a * nB;
    if (a === nfaA.accept && b === nfaB.accept) return true;

    const stA = nfaA.states[a];
    const stB = nfaB.states[b];
    for (const nextA of stA.eps) enqueue(nextA, b);
    for (const nextB of stB.eps) enqueue(a, nextB);
    for (const eA of stA.edges) {
      for (const eB of stB.edges) {
        if (edgesCompatible(eA, eB)) enqueue(eA.to, eB.to);
      }
    }
  }
  return false;
}

/** Do two tickets' declared scopes overlap (shared glob territory)? */
export function scopesOverlap(a, b) {
  const as = a.scope ?? [];
  const bs = b.scope ?? [];
  for (const ga of as) {
    for (const gb of bs) {
      if (globsOverlap(ga, gb)) return true;
    }
  }
  return false;
}

/**
 * Filter completed (tombstoned) tickets out of a backlog enumeration.
 * A ticket carrying `completed: true` is finished work: it must not
 * be scheduled, routed, or audited as open backlog. Completed tickets are also
 * dropped as prerequisites — an edge pointing to a completed (satisfied) ticket
 * is removed from the survivors so the remaining DAG stays valid and self-consistent.
 *
 * @param {Array<object>} tickets
 * @returns {Array<object>}
 */
export function activeTickets(tickets) {
  const done = new Set(tickets.filter((t) => t.completed === true).map((t) => t.id));
  if (done.size === 0) return tickets;
  return tickets
    .filter((t) => !done.has(t.id))
    .map((t) =>
      Array.isArray(t.edges) && t.edges.some((e) => done.has(e.to))
        ? { ...t, edges: t.edges.filter((e) => !done.has(e.to)) }
        : t,
    );
}
