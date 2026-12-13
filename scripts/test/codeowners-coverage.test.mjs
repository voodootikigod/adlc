import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTrustRootsJson, TRUST_ROOT_CATEGORIES } from '@adlc/core';
import { parseCodeowners } from '../../packages/rails-guard/lib/ci/codeowners.mjs';
import { codeownersMatch } from '../../packages/rails-guard/lib/trust-root-authorization.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const CODEOWNERS_PATH = join(ROOT, 'CODEOWNERS');
const TRUST_ROOTS_PATH = join(ROOT, 'packages/core/trust-roots.json');

/**
 * Expand a canonical trust-roots.json entry into concrete file paths that must
 * resolve to at least one CODEOWNER under GitHub's gitignore-style matching.
 * Directory and `/**` entries emit BOTH direct and nested probes so a shallow
 * `dir/*` rule cannot masquerade as recursive ownership.
 */
export function probePathsForEntry(entry, categoryEntries = []) {
  if (entry.endsWith('/')) {
    return [`${entry}__probe__.mjs`, `${entry}nested/__probe__.mjs`];
  }
  if (entry.endsWith('/**')) {
    const base = entry.slice(0, -3);
    return [`${base}/__probe__.mjs`, `${base}/nested/__probe__.mjs`];
  }
  if (entry.endsWith('*')) {
    const base = entry.slice(0, -1);
    return [base, `${base}.bak`];
  }
  if (categoryEntries.includes(`${entry}/**`)) {
    return [`${entry}/__probe__.mjs`, `${entry}/nested/__probe__.mjs`];
  }
  return [entry];
}

/**
 * Resolve effective owners for `filePath` using GitHub's exact last-match-wins
 * semantics driven by the production `codeownersMatch` matcher.
 */
export function resolveEffectiveOwners(rows, filePath) {
  let winner = null;
  for (const row of rows) {
    if (codeownersMatch(row.pattern, filePath)) {
      winner = row;
    }
  }
  if (!winner || winner.negated) return [];
  return winner.owners;
}

/**
 * Return every canonical trust-root probe path lacking an effective owner.
 */
export function findUncoveredTrustRoots(codeownersText, trustRoots) {
  const rows = parseCodeowners(codeownersText);
  const uncovered = [];
  for (const category of TRUST_ROOT_CATEGORIES) {
    const entries = trustRoots[category] ?? [];
    for (const entry of entries) {
      for (const probePath of probePathsForEntry(entry, entries)) {
        const owners = resolveEffectiveOwners(rows, probePath);
        if (owners.length === 0) {
          uncovered.push({ category, entry, probePath });
        }
      }
    }
  }
  return uncovered;
}

test('committed CODEOWNERS covers 100% of packages/core/trust-roots.json across all 8 categories', () => {
  const codeownersText = readFileSync(CODEOWNERS_PATH, 'utf8');
  const trustRoots = parseTrustRootsJson(readFileSync(TRUST_ROOTS_PATH, 'utf8'));

  const totalEntries = TRUST_ROOT_CATEGORIES.reduce(
    (sum, cat) => sum + trustRoots[cat].length,
    0
  );
  assert.ok(totalEntries >= 133, `expected >= 133 canonical trust-root entries, got ${totalEntries}`);

  const uncovered = findUncoveredTrustRoots(codeownersText, trustRoots);
  assert.deepEqual(
    uncovered,
    [],
    `uncovered trust roots in CODEOWNERS:\n${uncovered.map((u) => `  [${u.category}] ${u.entry} (${u.probePath})`).join('\n')}`
  );

  const rows = parseCodeowners(codeownersText);
  for (const row of rows) {
    assert.equal(row.negated, false, `unexpected negated CODEOWNERS row: !${row.pattern}`);
    assert.ok(row.owners.length > 0, `CODEOWNERS row has no owners: ${row.pattern}`);
  }

  // Our doc-vs-CLI truth gate is also code-owned.
  assert.deepEqual(resolveEffectiveOwners(rows, 'scripts/check-doc-cli-truth.mjs'), ['voodootikigod']);
});

test('negative: removing a trust-root entry or adding an unowned root fails coverage', () => {
  const codeownersText = readFileSync(CODEOWNERS_PATH, 'utf8');
  const trustRoots = parseTrustRootsJson(readFileSync(TRUST_ROOTS_PATH, 'utf8'));

  const withoutGitattributes = codeownersText
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('/.gitattributes'))
    .join('\n');
  const missingGitattr = findUncoveredTrustRoots(withoutGitattributes, trustRoots);
  assert.ok(
    missingGitattr.some((u) => u.entry === '.gitattributes'),
    'removing /.gitattributes must report .gitattributes as uncovered'
  );

  const augmented = {
    ...trustRoots,
    crossModelFiles: [...trustRoots.crossModelFiles, 'scripts/unowned-new-gate.mjs'],
  };
  const missingNew = findUncoveredTrustRoots(codeownersText, augmented);
  assert.ok(
    missingNew.some((u) => u.entry === 'scripts/unowned-new-gate.mjs'),
    'adding a new canonical trust root without CODEOWNERS coverage must fail'
  );
});

test('negative: last-match-wins negation or ownerless override un-owns a trust root', () => {
  const codeownersText = readFileSync(CODEOWNERS_PATH, 'utf8');
  const trustRoots = parseTrustRootsJson(readFileSync(TRUST_ROOTS_PATH, 'utf8'));

  const negated = `${codeownersText}\n!/.gitattributes\n`;
  assert.ok(
    findUncoveredTrustRoots(negated, trustRoots).some((u) => u.entry === '.gitattributes'),
    'trailing negation must un-own .gitattributes'
  );

  const cleared = `${codeownersText}\n/.gitattributes\n`;
  assert.ok(
    findUncoveredTrustRoots(cleared, trustRoots).some((u) => u.entry === '.gitattributes'),
    'trailing ownerless line must un-own .gitattributes'
  );
});

test('negative: shallow /skills/* wildcard does not satisfy recursive skills/ ownership', () => {
  const codeownersText = readFileSync(CODEOWNERS_PATH, 'utf8');
  const trustRoots = parseTrustRootsJson(readFileSync(TRUST_ROOTS_PATH, 'utf8'));

  const shallow = codeownersText.replace('/skills/', '/skills/*');
  assert.notEqual(shallow, codeownersText, 'fixture must actually replace /skills/');
  const uncovered = findUncoveredTrustRoots(shallow, trustRoots);
  assert.ok(
    uncovered.some((u) => u.entry === 'skills/' && u.probePath === 'skills/nested/__probe__.mjs'),
    'shallow /skills/* must fail coverage on nested skills/ files'
  );
});

test('negative: non-trust-root path README.md is NOT owned (no catch-all wildcard masking gaps)', () => {
  const rows = parseCodeowners(readFileSync(CODEOWNERS_PATH, 'utf8'));
  assert.deepEqual(resolveEffectiveOwners(rows, 'README.md'), []);
});
