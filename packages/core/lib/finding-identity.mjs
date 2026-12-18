// Canonical P5 prosecution finding identity and severity-aware deferral guard.
// Shared across @adlc/prosecute and @adlc/runner so a lower-severity resubmission
// cannot alias or close a higher-severity open finding.

import { canonicalJson, sha256 } from './ledger.mjs';

/**
 * Content-derived identity of a prosecution finding.
 * Includes `severity` by default so a severity-downgrade resubmission cannot
 * alias an open finding. Pass `{ includeSeverity: false }` only for secondary
 * diagnostics comparing across severity levels.
 *
 * @param {unknown} finding
 * @param {{ includeSeverity?: boolean }} [options]
 * @returns {string | null}
 */
export function findingIdentity(finding, { includeSeverity = true } = {}) {
  if (!finding || typeof finding !== 'object' || Array.isArray(finding)) return null;
  const fields = {
    id: finding.id ?? null,
    file: finding.file ?? null,
    line_start: finding.line_start ?? null,
    line_end: finding.line_end ?? null,
    category: finding.category ?? null,
    claim: finding.claim ?? null,
    evidence: finding.evidence ?? null,
  };
  if (includeSeverity) {
    fields.severity = finding.severity ?? null;
  }
  return sha256(canonicalJson(fields));
}

/**
 * Fail-closed guard for P5 finding deferral: a finding may be deferred ONLY
 * when both its open recorded severity and its proposed deferral severity are `'low'`.
 *
 * @param {unknown} openSeverity
 * @param {unknown} nextSeverity
 * @returns {boolean}
 */
export function canDeferFinding(openSeverity, nextSeverity) {
  return (
    typeof openSeverity === 'string' &&
    typeof nextSeverity === 'string' &&
    openSeverity.trim().toLowerCase() === 'low' &&
    nextSeverity.trim().toLowerCase() === 'low'
  );
}
