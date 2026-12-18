// Canonical ADLC trust-root manifest.
// Pure ESM data with zero runtime filesystem reads and zero JSON import attributes,
// ensuring identical behavior across Node 18/20/22/24 and standalone esbuild bundles.
// Kept in exact lockstep with packages/core/trust-roots.json by trust-roots.test.mjs.

export const TRUST_ROOT_CATEGORIES = Object.freeze([
  'immutableDefaults',
  'repoTrustRoots',
  'inSessionTrustRoots',
  'crossModelFiles',
  'crossModelPrefixes',
  'ciControlPrefixes',
  'policyPrefixes',
  'producerPrefixes',
]);

export const TRUST_ROOTS = Object.freeze({
  immutableDefaults: Object.freeze([
    '.adlc/config.json',
    '.adlc/admin.pub',
    '.adlc/tickets/.store.json',
    '.gitattributes',
    '.github/workflows/adlc-rails-guard.yml',
    'CODEOWNERS',
    '.github/CODEOWNERS',
    'docs/CODEOWNERS',
    'docs/ci/rails-guard.yml',
    'scripts/rails-guard-ci.mjs',
    'packages/core/trust-roots.json',
    'packages/core/lib/trust-roots.mjs',
    'packages/rails-guard/lib/ci/**',
    'packages/rails-guard/lib/**',
    'packages/rails-guard/bin/rails-guard-ci.mjs',
    'packages/rails-guard/lib/trust-root-authorization.mjs',
    'packages/rails-guard/bin/rails-guard.mjs',
  ]),
  repoTrustRoots: Object.freeze([
    '.github/workflows/ci.yml',
    '.github/workflows/cross-model-gate.yml',
    'scripts/check-reviewer-directed-comments.mjs',
    'scripts/test/check-reviewer-directed-comments.test.mjs',
    'scripts/toolkit-floor.json',
    'scripts/toolkit-floor-check.mjs',
    'scripts/test/toolkit-floor.test.mjs',
    'scripts/preflight.mjs',
    'scripts/test/preflight.test.mjs',
    'package.json',
    '.npmrc',
    'scripts/test/tmp-fixture-boundary.test.mjs',
  ]),
  inSessionTrustRoots: Object.freeze([
    '.adlc',
    '.adlc/**',
    '.adlc/tickets',
    '.adlc/tickets.json',
    '.adlc/tickets/.store.json',
    '.adlc/tickets/**',
    '.adlc/current-ticket.json',
    '.adlc/manifest.jsonl',
    '.adlc/manifest.d',
    '.adlc/manifest.d/**',
    '.adlc/admin.pub',
    '.adlc/config.json',
    '.adlc/sessions.json',
    '.adlc/sessions.lock',
    '.adlc/sessions.lock/**',
    '.adlc/session-ledger.jsonl',
    '.adlc/session-ledger.jsonl*',
    '.adlc/.session-secret',
    '.adlc/.session-secret*',
    '.gitattributes',
    '.booster',
    '.booster/**',
    '.env.local',
    '.env.local*',
  ]),
  crossModelFiles: Object.freeze([
    'scripts/rails-guard-ci.mjs',
    'docs/ci/rails-guard.yml',
    'scripts/test/rails-guard-workflow-hashes.json',
    'package.json',
    '.npmrc',
    'package-lock.json',
    '.gitignore',
    '.gitattributes',
    '.adlc/admin.pub',
    '.adlc/config.json',
    'scripts/check-reviewer-directed-comments.mjs',
    'scripts/test/check-reviewer-directed-comments.test.mjs',
    'scripts/toolkit-floor.json',
    'scripts/toolkit-floor-check.mjs',
    'scripts/test/toolkit-floor.test.mjs',
    'scripts/preflight.mjs',
    'scripts/test/preflight.test.mjs',
    'CODEOWNERS',
    '.github/CODEOWNERS',
    'docs/CODEOWNERS',
    'scripts/test/tmp-fixture-boundary.test.mjs',
    'plugins/adlc-cursor/rails-checker.mjs',
    'plugins/adlc-cursor/constants.mjs',
    'plugins/adlc-cursor/hooks.json',
    'plugins/adlc-opencode/rails-checker.mjs',
    'plugins/adlc-opencode/index.mjs',
    'plugins/adlc-opencode/gate-bins.mjs',
    'plugins/adlc-pi/index.ts',
    'plugins/adlc-gemini/constants.mjs',
    'plugins/adlc-gemini/hooks.json',
    'scripts/mutation-gate.mjs',
    'scripts/run-tests.mjs',
    'scripts/preflight-fast.mjs',
    'scripts/build-hooks.mjs',
    'scripts/build-cursor-mcp.mjs',
    'scripts/scan-findings-ledger.mjs',
    'scripts/guard-findings-ledger-append-only.mjs',
    'scripts/run-lesson-checks.mjs',
    'packages/lesson-foundry/bin/ledger-guard.mjs',
    'packages/lesson-foundry/lib/ledger-guard.mjs',
    'scripts/gate-liveness.mjs',
    'docs/ci/required-gates.json',
  ]),
  crossModelPrefixes: Object.freeze([
    'packages/rails-guard/',
    'packages/prosecute/',
    'packages/gate-manifest/',
    'packages/build-gate/',
    'packages/core/',
    'packages/tickets/',
    'packages/hollow-test/',
    'packages/hook-engine/',
    'plugins/adlc-pi/lib/',
    'plugins/adlc-opencode/lib/',
    'plugins/adlc-claude-code/hooks/',
    'plugins/adlc-claude-code/lib/',
    'plugins/adlc-claude-code/mcp/',
    'plugins/adlc-codex/hooks/',
    'plugins/adlc-codex/lib/',
    'plugins/adlc-codex/mcp/',
    'plugins/adlc-copilot/hooks/',
    'plugins/adlc-copilot/lib/',
    'plugins/adlc-copilot/mcp/',
    'plugins/adlc-cursor/hooks/',
    'plugins/adlc-cursor/lib/',
    'plugins/adlc-cursor/bin/',
    'plugins/adlc-gemini/hooks/',
    'plugins/adlc-gemini/bin/',
    'plugins/adlc-herdr/lib/',
    'plugins/adlc-herdr/bin/',
  ]),
  ciControlPrefixes: Object.freeze([
    '.github/workflows/',
    '.github/actions/',
  ]),
  policyPrefixes: Object.freeze([
    '.adlc/lessons/',
    '.adlc/lenses/',
    'docs/review-lenses/',
    'skills/',
  ]),
  producerPrefixes: Object.freeze([
    'packages/ticket-prune/',
    'packages/ticket-sync/',
    'packages/fleet/lib/ticket-prune/',
    'packages/fleet/lib/ticket-sync/',
    'packages/fleet/bin/ticket-prune.mjs',
    'packages/fleet/bin/ticket-sync.mjs',
  ]),
});

const VALID_ENTRY_RE = /^[\x21-\x7e]{1,512}$/;

function validateTrustRootEntry(entry, category) {
  if (typeof entry !== 'string' || !VALID_ENTRY_RE.test(entry)) {
    throw new Error(`invalid trust-root entry in ${category}: ${JSON.stringify(entry)}`);
  }
  if (entry.startsWith('/') || entry.includes('\\')) {
    throw new Error(`trust-root entry must be a relative POSIX path in ${category}: ${entry}`);
  }
  const trimmed = entry.endsWith('/') ? entry.slice(0, -1) : entry;
  const segs = trimmed.split('/');
  if (segs.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new Error(`trust-root entry contains invalid path segment in ${category}: ${entry}`);
  }
}

/**
 * Parse and validate a `trust-roots.json` payload (string or plain object),
 * returning a deeply frozen trust-root map with all required categories.
 */
const TRUST_ROOT_CATEGORY_SET = new Set(TRUST_ROOT_CATEGORIES);

export function parseTrustRootsJson(rawJson) {
  let parsed;
  if (typeof rawJson === 'string') {
    parsed = JSON.parse(rawJson);
  } else if (rawJson && typeof rawJson === 'object' && !Array.isArray(rawJson)) {
    parsed = rawJson;
  } else {
    throw new Error('trust-roots payload must be a JSON string or plain object');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('trust-roots JSON root must be a plain object');
  }
  const proto = Object.getPrototypeOf(parsed);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error('trust-roots JSON root must be a plain object');
  }
  if (Object.prototype.hasOwnProperty.call(parsed, '__proto__')) {
    throw new Error('trust-roots JSON root must not contain __proto__');
  }
  for (const key of Object.keys(parsed)) {
    if (!TRUST_ROOT_CATEGORY_SET.has(key)) {
      throw new Error(`unknown trust-roots category: ${key}`);
    }
  }

  const out = {};
  for (const category of TRUST_ROOT_CATEGORIES) {
    if (!Object.prototype.hasOwnProperty.call(parsed, category)) {
      throw new Error(`trust-roots category ${category} must be a non-empty array`);
    }
    const list = parsed[category];
    if (!Array.isArray(list) || list.length === 0) {
      throw new Error(`trust-roots category ${category} must be a non-empty array`);
    }
    const seen = new Set();
    const clean = [];
    for (const entry of list) {
      validateTrustRootEntry(entry, category);
      if (seen.has(entry)) {
        throw new Error(`duplicate trust-root entry in ${category}: ${entry}`);
      }
      seen.add(entry);
      clean.push(entry);
    }
    out[category] = Object.freeze(clean);
  }
  return Object.freeze(out);
}
