// command-gate.mjs — T32: advisory checks on slash-command execution, wired to
// the v2 `prompt` session hook (a prompt starting with `/adlc-<name>`).
// ADVISORY ONLY — commands are human-invoked; these WARN, never block. Two pure,
// injectable helpers so index.mjs just surfaces the returned message on stderr.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { filterVerifiedPassingEntries } from '@adlc/hook-engine';
import { resolveActiveTicketId } from '../rails-checker.mjs';

/**
 * Normalize the host's `command` field to a bare adlc command name.
 * The host may pass "/adlc-decompose", "adlc-decompose", or "adlc-decompose foo".
 * Returns '' for anything that is not an adlc command.
 */
export function normalizeCommandName(command) {
  const first = String(command ?? '').trim().replace(/^\//, '').split(/\s+/)[0] ?? '';
  return /^adlc-[a-z-]+$/.test(first) ? first : '';
}

// Lifecycle-order prerequisites: a command's phase expects an EARLIER phase to
// have left evidence (a manifest entry) for the active ticket. Advisory — a
// missing prerequisite warns, it does not block. Keyed by command name.
//
// The evidence names are the AUTHORITATIVE phase-completion gates from the
// runner's model (`@adlc/runner` requirementsForPhase — pinned by a drift test):
//   P1 = spec-lint | premortem | spec-approval     P2 = coldstart | merge-forecast
// So /adlc-decompose (P2) expects P1 evidence, /adlc-prosecute (P5) expects P2
// evidence. `spec-approval` is the recorded Gate 1 human approval (see
// /adlc-approve-spec); the runner's p1 assertion requires and validates it.
// Manifest entries carry the gate under `type` with `gate` as a fallback, so
// the check reads `type ?? gate`.
export const PHASE_PREREQ = {
  'adlc-decompose': { gates: ['spec-lint', 'premortem', 'spec-approval'], hint: 'no P1 spec gate (spec-lint/premortem/spec-approval) recorded for this ticket — complete P1 (/adlc-spec, /adlc-approve-spec) first' },
  'adlc-prosecute': { gates: ['coldstart', 'merge-forecast'], hint: 'this ticket has no P2 evidence (coldstart) — run /adlc-decompose first' },
};

/** Phase-evidence key for a manifest entry: `type` is canonical, `gate` legacy. */
function entryEvidence(entry) {
  return entry?.type ?? entry?.gate;
}

/** Read (gate, ticket) pairs from .adlc/manifest.jsonl and .adlc/manifest.d/*.jsonl; [] when absent/unreadable. */
function parseJsonlFile(path) {
  try {
    return readFileSync(path, 'utf8').split('\n')
      .map((l) => l.trim()).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
  } catch { return []; }
}

function manifestEntries(root) {
  const out = [];
  const legacyPath = join(root, '.adlc', 'manifest.jsonl');
  if (existsSync(legacyPath)) out.push(...parseJsonlFile(legacyPath));
  const segDir = join(root, '.adlc', 'manifest.d');
  if (existsSync(segDir)) {
    try {
      for (const name of readdirSync(segDir).filter((f) => f.endsWith('.jsonl')).sort()) {
        out.push(...parseJsonlFile(join(segDir, name)));
      }
    } catch { /* ignore unreadable segment dir */ }
  }
  return out;
}

/**
 * Advisory lifecycle-order check. Returns { warn: string|null }.
 * Only warns when: the command has a declared prerequisite, enforcement is on
 * with an unambiguous active ticket, AND the manifest is missing ANY ONE of
 * the prerequisite gates on that ticket (all must be present — P1's
 * requirement is spec-lint AND premortem AND spec-approval; a single early
 * spec-lint row must not silence the warning for the other two). Fail-OPEN
 * everywhere else — advisory.
 */
export function checkCommandOrder(command, root, env = process.env) {
  const name = normalizeCommandName(command);
  const prereq = PHASE_PREREQ[name];
  if (!prereq) return { warn: null };
  const active = resolveActiveTicketId(root, env);
  if (active.conflict || !active.id) return { warn: null };
  const entries = manifestEntries(root)
    .filter((e) => e && typeof e === 'object')
    .map((e) => ({ ...e, gate: entryEvidence(e) }));
  const satisfied = prereq.gates.every((gate) => {
    const { passingEntries } = filterVerifiedPassingEntries(entries, { gate, ticketId: active.id });
    return passingEntries.length > 0;
  });
  if (satisfied) return { warn: null };
  return { warn: `ADLC lifecycle: /${name} — ${prereq.hint}. (advisory; not blocked)` };
}

/**
 * Tamper notice. Returns { warn: string|null }. The invoked command's DEPLOYED
 * markdown (.opencode/commands/<name>.md) is byte-compared against the plugin's
 * packaged source (command/<name>.md). A mismatch means the command prompt was
 * locally edited — warn (the prompt drives an agent, so silent drift matters).
 * Fail-open: if either copy is missing/unreadable, no warning (nothing to prove).
 */
export function checkCommandTamper(command, pkgRoot, root) {
  const name = normalizeCommandName(command);
  if (!name) return { warn: null };
  const deployed = join(root, '.opencode', 'commands', `${name}.md`);
  const source = join(pkgRoot, 'command', `${name}.md`);
  if (!existsSync(deployed) || !existsSync(source)) return { warn: null };
  try {
    if (readFileSync(deployed, 'utf8') !== readFileSync(source, 'utf8')) {
      return { warn: `ADLC: /${name} command prompt has been locally modified (differs from the packaged source). Re-run /adlc-init to restore, or keep the edit deliberately.` };
    }
  } catch { return { warn: null }; }
  return { warn: null };
}

/** Package source dir names that exist, for a defensive membership check. */
export function packagedCommandNames(pkgRoot) {
  const dir = join(pkgRoot, 'command');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
}
