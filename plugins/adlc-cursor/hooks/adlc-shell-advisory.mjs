#!/usr/bin/env node
// adlc-shell-advisory.mjs — the Cursor `beforeShellExecution` hook (T18).
//
// beforeShellExecution is a PINNED Cursor event (ADR 0006). This hook NEVER
// denies — shell is Turing-complete and Bash-driven writes are intentionally
// not rail-gated in-session (ADR 0006 threat model; the CI rail-freeze gate is
// the control). It pattern-matches the command string for OBVIOUS writes
// targeting the active ticket's frozen rails or the ADLC trust roots
// (.adlc/tickets.json, .adlc/current-ticket.json) and, on a hit, emits an
// advisory agent_message reminding that the CI gate catches rail edits
// regardless of how they are made.
//
// HONESTY: this check is TRIVIALLY BYPASSABLE (variables, quoting, base64,
// scripts, interpreters — any indirection defeats a string match). It exists
// only to keep an honest agent honest; it is not a control and must never be
// described as one.

import { isAbsolute, resolve } from 'node:path';
import { railPreconditions, TRUST_ROOT_RAILS } from '../rails-checker.mjs';
import { candidateRoots, envForCheckoutRoot, resolveOwning } from './adlc-rails-guard.mjs';
import { canonicalizePath, extractAllToolWorkdirs, findInnermostCheckoutRoot, resolveRailPath, ticketStoreExists } from '@adlc/core';
import {
  checkLinkedWorktreeTarget,
  discoverLinkedWorktrees,
  envForLinkedWorktree,
  evaluateShellCommandSafety,
  isDirectEntry,
  matchRailPath,
  resolveKernelDir,
  resolveTargetPathCandidates,
} from '@adlc/hook-engine';

// Field names the command string may arrive under. Cursor's docs name
// `command` for beforeShellExecution; the rest are defensive fallbacks (same
// discipline as the frozen guard's TOOL_NAME_KEYS — ADR 0006).
const COMMAND_KEYS = ['command', 'cmd', 'command_line', 'commandLine', 'script', 'shell_command', 'shellCommand', 'text'];

/** Best-effort command string from a beforeShellExecution payload. */
export function extractCommand(payload) {
  if (!payload || typeof payload !== 'object') return '';
  for (const k of COMMAND_KEYS) {
    const v = payload[k];
    if (typeof v === 'string' && v.trim()) return v;
  }
  // Some payloads nest the bag (tool_input-style) — one defensive level down.
  for (const bag of ['tool_input', 'toolInput', 'input']) {
    const b = payload[bag];
    if (b && typeof b === 'object') {
      for (const k of COMMAND_KEYS) {
        const v = b[k];
        if (typeof v === 'string' && v.trim()) return v;
      }
    }
  }
  return '';
}

// Obvious write indicators in a shell command: output redirection, in-place
// editors, and file-moving/removing utilities. Deliberately coarse — this is
// an advisory string match, not a parser.
const WRITE_INDICATOR_RE = /(?:>>?|\b(?:rm|mv|cp|tee|dd|truncate|touch|ln|install|rsync|shred|unlink)\b|\b(?:sed|perl)\b(?:(?!\b(?:sed|perl)\b)[^|;&])*\s-[a-zA-Z]*i)/;

/**
 * The literal (wildcard-free) prefix of a rail glob, used for the substring
 * match — e.g. "packages/build-gate/**" → "packages/build-gate/". A glob with
 * no usable literal prefix is skipped (a bare "**" cannot be string-matched).
 */
function literalPrefix(glob) {
  const idx = glob.search(/[*?[\]{]/);
  const prefix = idx === -1 ? glob : glob.slice(0, idx);
  return prefix.length >= 3 ? prefix : null; // too-short prefixes over-match
}

function formatAdvisory(list, detail = null) {
  const suffix = detail ? ` (${detail})` : '';
  return {
    permission: 'allow', // NEVER deny — advisory by design
    user_message: `ADLC shell advisory: this command appears to write to or obscure access to a frozen rail / trust root (${list})${suffix}.`,
    agent_message:
      `ADVISORY (not a block): this shell command looks like it writes to or cannot be verified against an ADLC frozen rail or ` +
      `trust root (${list})${suffix}. Shell writes are not rail-gated in-session. The commit-time CI ` +
      `rail-freeze gate catches rail edits regardless of how they were made, but only for rails ` +
      `ALREADY FROZEN ON THE BASE BRANCH — a rail first declared on this branch and edited in the ` +
      `same PR is NOT caught until it lands on base (see ADR-0006 "Known scope limit"). If the rail ` +
      `must change, update the ticket spec and re-freeze instead.`,
  };
}

/**
 * Advisory decision over a beforeShellExecution payload. ALWAYS allows.
 * Returns the Cursor verdict object: { permission: 'allow' } plus an
 * agent_message/user_message when the command targets a rail / trust root
 * or uses an unverifiable unsafe shell form while rails are active.
 */
export function adviseShell(payload, { root, env = process.env } = {}) {
  try {
    const command = extractCommand(payload);
    if (!command) return { permission: 'allow' };

    const owningRoot = root ?? resolveOwning(payload, undefined, undefined, env).root ?? process.cwd();
    const effectiveEnv = envForCheckoutRoot(owningRoot, owningRoot, env);
    const payloadDeclaredRoots = candidateRoots(payload);

    // Rail set: the active ticket's rails when enforcement is active; the
    // trust roots alone otherwise (they are worth flagging in any ADLC repo).
    let rails = [];
    let primaryActive = false;
    const pre = railPreconditions({ root: owningRoot, env: effectiveEnv });
    if (pre.state === 'active') {
      rails = pre.rails;
      primaryActive = true;
    } else if (ticketStoreExists(owningRoot, effectiveEnv.ADLC_TICKET_STORE ?? effectiveEnv.ADLC_TICKETS ?? null)) {
      rails = [...TRUST_ROOT_RAILS];
    }

    // Build anchor bases early so distinct checkouts resolved by payload.cwd /
    // tool_input.workdir are inspected even when owningRoot is inactive/non-ADLC.
    const anchorBases = [owningRoot];
    const addAnchor = (rawDir) => {
      if (typeof rawDir !== 'string' || !rawDir.trim()) return;
      const r = resolveKernelDir(rawDir.trim(), owningRoot);
      if (r && !anchorBases.includes(r)) anchorBases.push(r);
    };
    if (typeof payload?.cwd === 'string' && payload.cwd.trim()) {
      const trimmedCwd = payload.cwd.trim();
      if (isAbsolute(trimmedCwd) || root != null || payloadDeclaredRoots.length > 0) {
        addAnchor(trimmedCwd);
      }
    }
    for (const bagKey of ['tool_input', 'toolInput', 'input', 'args', 'arguments']) {
      if (payload?.[bagKey] && typeof payload[bagKey] === 'object') {
        for (const wd of extractAllToolWorkdirs(payload[bagKey])) addAnchor(wd);
      }
    }
    for (const wd of extractAllToolWorkdirs(payload)) {
      if (wd !== payload?.cwd) addAnchor(wd);
    }

    // Cross-worktree & cross-checkout discovery: detect active rails in linked
    // git worktrees AND in distinct checkouts resolved by payload.cwd/workdir.
    const linkedActive = [];
    const seenLinked = new Set();
    const wtEnv = envForLinkedWorktree(env);
    const addLinkedFrom = (anchorRoot) => {
      for (const wt of discoverLinkedWorktrees(anchorRoot)) {
        const key = canonicalizePath(resolve(wt));
        if (seenLinked.has(key)) continue;
        seenLinked.add(key);
        const wtPre = railPreconditions({ root: wt, env: wtEnv });
        if (wtPre.state === 'active') {
          linkedActive.push({ root: wt, rails: wtPre.rails });
        }
      }
    };
    addLinkedFrom(owningRoot);

    const owningCanon = canonicalizePath(resolve(owningRoot));
    const declaredCanons = new Set(payloadDeclaredRoots.map((r) => canonicalizePath(resolve(r))));
    const extraCheckouts = [];
    const extraCheckoutMap = new Map();
    const addExtraCheckout = (dir, fromAnchor) => {
      const checkoutRoot = findInnermostCheckoutRoot(dir, { storeOverride: null, preserveSpelling: true });
      if (!checkoutRoot) return;
      const key = canonicalizePath(resolve(checkoutRoot));
      if (key === owningCanon) return;
      const existing = extraCheckoutMap.get(key);
      if (existing) {
        if (fromAnchor) existing.fromAnchor = true;
        return;
      }
      let ecPre = railPreconditions({ root: checkoutRoot, env: wtEnv });
      if (ecPre.state === 'inactive' && env?.ADLC_TICKET && declaredCanons.has(key)) {
        ecPre = railPreconditions({ root: checkoutRoot, env: envForCheckoutRoot(checkoutRoot, checkoutRoot, env) });
      }
      let ecRails = [];
      let ecActive = false;
      if (ecPre.state === 'active') {
        ecRails = ecPre.rails;
        ecActive = true;
      } else if (ticketStoreExists(checkoutRoot, null)) {
        ecRails = [...TRUST_ROOT_RAILS];
      }
      addLinkedFrom(checkoutRoot);
      if (ecRails.length > 0) {
        const entry = { root: checkoutRoot, rails: ecRails, active: ecActive, fromAnchor };
        extraCheckoutMap.set(key, entry);
        extraCheckouts.push(entry);
      }
    };
    for (let i = 1; i < anchorBases.length; i += 1) addExtraCheckout(anchorBases[i], true);
    for (const dr of payloadDeclaredRoots) addExtraCheckout(dr, false);

    if (rails.length === 0 && linkedActive.length === 0 && extraCheckouts.length === 0) {
      return { permission: 'allow' }; // not an ADLC repo → nothing to advise on
    }

    const safety = evaluateShellCommandSafety(command);
    if (safety.verdict === 'allow-readonly') {
      return { permission: 'allow' };
    }

    const hits = [];
    if (safety.verdict === 'check-paths') {
      const checkCandAgainst = (cand, checkRoot, checkRails) => {
        const rel = resolveRailPath(cand, checkRoot);
        if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return;
        for (const rail of checkRails) {
          if (matchRailPath(rail, rel, { checkAncestorDir: safety.checkAncestorDir })) {
            hits.push(rail);
          }
        }
      };
      for (const p of safety.paths) {
        for (const baseDir of anchorBases) {
          const wtHit = checkLinkedWorktreeTarget(p, {
            baseDir,
            currentRoot: owningRoot,
            checkAncestorDir: safety.checkAncestorDir,
            linkedActiveRoots: linkedActive,
          });
          if (wtHit.hit) {
            hits.push(wtHit.worktreeAncestor ? `linked worktree ${wtHit.linkedWorktree}` : (wtHit.rail ?? `linked worktree ${wtHit.linkedWorktree}`));
          }
          if (rails.length > 0 || extraCheckouts.length > 0) {
            const cands = resolveTargetPathCandidates(p, baseDir).candidates;
            for (const cand of cands) {
              if (rails.length > 0) checkCandAgainst(cand, owningRoot, rails);
              for (const ec of extraCheckouts) checkCandAgainst(cand, ec.root, ec.rails);
            }
          }
        }
      }
    }

    if (WRITE_INDICATOR_RE.test(command)) {
      for (const rail of rails) {
        const prefix = literalPrefix(rail);
        if (prefix && command.includes(prefix)) hits.push(rail);
      }
      for (const wt of linkedActive) {
        for (const rail of wt.rails) {
          const prefix = literalPrefix(rail);
          if (prefix && command.includes(prefix)) hits.push(rail);
        }
      }
      for (const ec of extraCheckouts) {
        if (!ec.fromAnchor) continue;
        for (const rail of ec.rails) {
          const prefix = literalPrefix(rail);
          if (prefix && command.includes(prefix)) hits.push(rail);
        }
      }
    }

    if (hits.length > 0) {
      return formatAdvisory([...new Set(hits)].join(', '));
    }

    if (safety.verdict === 'deny-unsafe' && (primaryActive || linkedActive.length > 0 || extraCheckouts.some((ec) => ec.active))) {
      const targetScope = linkedActive.length > 0 && !primaryActive
        ? 'linked worktree frozen rails'
        : 'active frozen rails / trust roots';
      return formatAdvisory(targetScope, safety.reason);
    }

    return { permission: 'allow' };
  } catch {
    return { permission: 'allow' }; // advisory: never fail closed, never throw
  }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  let payload = {};
  const raw = await readStdin();
  if (raw.trim()) {
    try { payload = JSON.parse(raw); } catch { /* advisory: ignore */ }
  }
  process.stdout.write(JSON.stringify(adviseShell(payload, { env: process.env })));
}

if (isDirectEntry(import.meta.url, process.argv[1])) {
  main();
}
