// p1-p3-integrity.mjs — P0/P1/P2/P3/fresh-context integrity validators
// extracted from phase-integrity.mjs (coldstart, parallax, rail-audit, hollow-test).

import { resolve } from 'node:path';
import { loadTickets } from '@adlc/core';
import {
  entryType,
  matchesTicket,
  ticketDefinitionBinding,
} from './p5-evidence.mjs';

export const LEGACY_COLDSTART_CAP = 8000;
export const CURRENT_COLDSTART_CAP = 64000;

export function entryEffectiveRevision(entry) {
  if (entry?.revision !== undefined) return entry.revision;
  return typeof entry?.data?.revision === 'string' && entry.data.revision.length > 0
    ? entry.data.revision
    : undefined;
}

export function entryEffectiveDry(entry) {
  return entry?.dry !== undefined ? entry.dry : entry?.data?.dry;
}

export function matchesEffectiveRevision(entry, revision) {
  return revision === undefined || entryEffectiveRevision(entry) === revision;
}

export function serializeTicketForColdstart(ticket) {
  const payload = {
    id: ticket.id,
    title: ticket.title,
    ...(ticket.body ? { body: ticket.body } : {}),
    ...(ticket.scope?.length ? { scope: ticket.scope } : {}),
    ...(ticket.rails?.length ? { rails: ticket.rails } : {}),
    ...(ticket.edges?.length ? { edges: ticket.edges } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

function loadCurrentTicket(cwd, ticket, dir) {
  const { tickets } = loadTickets(resolve(cwd, dir, 'tickets.json'));
  return tickets.find((t) => t?.id === ticket) ?? null;
}

function coldstartEvidenceShape(data) {
  if (data?.cache && typeof data.cache === 'object' && !Array.isArray(data.cache)) {
    return {
      kind: 'live',
      gaps: data.cache.gaps,
      ticketHash: data.cache.ticketHash,
      cap: data.cache.cap,
      textChars: data.cache.textChars,
    };
  }
  if (typeof data?.verdict === 'string') {
    let parsed;
    try {
      parsed = JSON.parse(data.verdict);
    } catch {
      return { parseError: true };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { parseError: true };
    return { kind: 'prompt-only', gaps: parsed.gaps, ticketHash: parsed.ticketHash };
  }
  return null;
}

export function coldstartIntegrityErrors(entries, ticket, cwd, dir, phase) {
  const label = phase.toUpperCase();
  const entry = entries
    .filter((candidate) => entryType(candidate) === 'coldstart' && candidate.ticket === ticket)
    .at(-1);
  if (!entry) return [];
  const shape = coldstartEvidenceShape(entry.data);
  if (shape === null) {
    return [`${label} evidence is incomplete: coldstart record has neither a live cache result (data.cache) nor a prompt-only verdict (data.verdict)`];
  }
  if (shape.parseError) {
    return [`${label} evidence is incomplete: coldstart verdict is not valid JSON (expected {"gaps":[...],"ticketHash":"…"})`];
  }
  const errors = [];
  if (!Array.isArray(shape.gaps)) {
    errors.push(`${label} evidence is incomplete: coldstart record missing a gaps array`);
  } else if (shape.gaps.length > 0) {
    errors.push(`${label} evidence is contradictory: coldstart recorded ${shape.gaps.length} unresolved gap(s)`);
  }
  const binding = ticketDefinitionBinding(cwd, ticket, dir);
  if (!binding) {
    errors.push(`${label} evidence is stale: ticket definition is absent`);
  } else if (shape.ticketHash !== binding.ticketHash) {
    errors.push(`${label} evidence is stale: ticket definition changed after coldstart ran`);
  }
  const currentTicket = loadCurrentTicket(cwd, ticket, dir);
  const actualChars = currentTicket ? serializeTicketForColdstart(currentTicket).length : null;
  if (shape.kind === 'live') {
    if (shape.cap !== undefined && (!Number.isInteger(shape.cap) || shape.cap <= 0)) {
      errors.push(`${label} evidence is incomplete: coldstart cache record has an invalid cap`);
      return errors;
    }
    if (shape.textChars !== undefined && (!Number.isInteger(shape.textChars) || shape.textChars < 0)) {
      errors.push(`${label} evidence is incomplete: coldstart cache record has an invalid textChars`);
      return errors;
    }
    const effectiveCap = shape.cap ?? LEGACY_COLDSTART_CAP;
    const totalChars = shape.textChars ?? actualChars;
    if (totalChars !== null && totalChars > effectiveCap) {
      errors.push(`${label} evidence is incomplete: coldstart audited the first ${effectiveCap} of ${totalChars} chars`);
    } else if (actualChars !== null && actualChars > effectiveCap) {
      errors.push(`${label} evidence is incomplete: coldstart audited the first ${effectiveCap} of ${actualChars} chars`);
    }
  } else if (actualChars !== null && actualChars > CURRENT_COLDSTART_CAP) {
    errors.push(`${label} evidence is incomplete: coldstart audited the first ${CURRENT_COLDSTART_CAP} of ${actualChars} chars`);
  }
  return errors;
}

const FAILING_PARALLAX_VERDICT_RE =
  /^(?:verdict\s*:\s*)?(?:fail|failed|error|clarify|reject|rejected|blocked|needs-attention|ambiguous|divergent)\b/i;

function checkParallaxPayload(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  for (const field of ['gate', 'pass', 'passed', 'ok', 'equivalent']) {
    if (obj[field] === false) return `parallax ${field} is false`;
  }
  if (obj.blocked === true) return 'parallax verdict is blocked';
  for (const field of ['gate', 'status', 'verdict']) {
    const val = obj[field];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed);
          const nested = checkParallaxPayload(parsed);
          if (nested) return nested;
        } catch {
          return `parallax ${field} is malformed JSON`;
        }
      } else if (FAILING_PARALLAX_VERDICT_RE.test(trimmed) === true) {
        return `parallax ${field} is "${trimmed}"`;
      }
    } else if (val && typeof val === 'object' && !Array.isArray(val)) {
      const nested = checkParallaxPayload(val);
      if (nested) return nested;
    }
  }
  if (
    typeof obj.score === 'number' &&
    typeof obj.threshold === 'number' &&
    Number.isFinite(obj.score) &&
    Number.isFinite(obj.threshold) &&
    obj.score > obj.threshold
  ) {
    return `parallax divergence score ${obj.score} exceeds threshold ${obj.threshold}`;
  }
  return null;
}

export function parallaxIntegrityErrors(entries, ticket, phase) {
  const latest = entries
    .filter((candidate) => entryType(candidate) === 'parallax' && matchesTicket(candidate, ticket))
    .at(-1);
  if (!latest) return [];
  const label = phase.toUpperCase();
  const reason = checkParallaxPayload(latest.data) ?? checkParallaxPayload(latest);
  return reason ? [`${label} evidence is rejected: ${reason}`] : [];
}

export function railAuditIntegrityErrors(entries, ticket, revision) {
  const latest = entries
    .filter((entry) => entryType(entry) === 'rail-audit' && matchesTicket(entry, ticket))
    .filter((entry) => entryEffectiveRevision(entry) === undefined || matchesEffectiveRevision(entry, revision))
    .at(-1);
  if (!latest) return [];
  const data = latest.data && typeof latest.data === 'object' && !Array.isArray(latest.data) ? latest.data : latest;
  const flagValues = [data.ok, data.passed, data.pass, latest.ok, latest.passed, latest.pass];
  if (flagValues.some((v) => v === false)) {
    return ['P3 evidence is rejected: rail-audit reported ok=false'];
  }
  if (flagValues.some((v) => v !== undefined && typeof v !== 'boolean')) {
    return ['P3 evidence is rejected: rail-audit reported a non-boolean pass flag'];
  }
  if (!flagValues.some((v) => v === true)) {
    return ['P3 evidence is rejected: rail-audit is missing an explicit passing boolean flag'];
  }
  if (Array.isArray(data.violations) && data.violations.length > 0) {
    return [`P3 evidence is rejected: rail-audit recorded ${data.violations.length} violation(s)`];
  }
  return [];
}

export function hollowTestIntegrityErrors(entries, ticket, revision, allowUnrevisioned = true) {
  const latestHollow = entries
    .filter((entry) => entryType(entry) === 'hollow-test' && matchesTicket(entry, ticket))
    .filter((entry) => (allowUnrevisioned && entryEffectiveRevision(entry) === undefined) || matchesEffectiveRevision(entry, revision))
    .at(-1);
  if (!latestHollow) return [];
  const rawSurvived = latestHollow?.survived ?? latestHollow?.data?.survived ?? latestHollow?.data?.summary?.survived;
  if (typeof rawSurvived !== 'number' || !Number.isFinite(rawSurvived) || rawSurvived < 0) {
    return ['hollow-test entry is missing a valid numeric survived count'];
  }
  return rawSurvived > 0 ? [`hollow-test recorded ${rawSurvived} surviving mutant(s)`] : [];
}

function isWitnessedFreshEntry(entry, gateType) {
  const data = entry?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (data.promptOnly === true) return false;
  if (data.executionWitnessed === false) return false;
  if (data.executionWitnessed === true) return true;
  if (typeof data.usage?.provider === 'string' && data.usage.provider.length > 0) return true;
  if (
    gateType === 'coldstart' &&
    data.cache &&
    typeof data.cache === 'object' &&
    !Array.isArray(data.cache) &&
    typeof data.cache.ticketHash === 'string' &&
    data.cache.ticketHash.length > 0 &&
    typeof data.cache.model === 'string' &&
    data.cache.model.length > 0 &&
    Array.isArray(data.cache.gaps)
  ) {
    return true;
  }
  return false;
}

export function freshContextIntegrityErrors(entries, ticket, phase, track) {
  const label = phase.toUpperCase();
  const gatesToCheck = [];
  if (phase === 'p0' || phase === 'p2') {
    gatesToCheck.push('coldstart');
  } else if (phase === 'p1') {
    gatesToCheck.push('premortem');
    if (track === 'architectural') gatesToCheck.push('parallax');
  }
  const errors = [];
  for (const gateType of gatesToCheck) {
    const latest = entries
      .filter((candidate) => entryType(candidate) === gateType && matchesTicket(candidate, ticket))
      .at(-1);
    if (!latest) continue;
    if (!isWitnessedFreshEntry(latest, gateType)) {
      errors.push(
        `${label} evidence is rejected: ${gateType} requires witnessed fresh-context provenance (prompt-only, malformed-cache, and field-less records are not accepted)`,
      );
    }
  }
  return errors;
}
