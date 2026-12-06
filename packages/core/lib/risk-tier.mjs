// GENERATED-RISK-TIER SOURCE.
// risk-tier.mjs — deterministic (no-LLM) risk-tier path-pattern matcher, per
// ADR-0007 §1 / ADR-0008's coverage map. Pure, no I/O: given repo-relative
// changed paths (and, for the notice decision, already-loaded gate-manifest
// entries), decide whether a change is "risk-gated" and whether an approving,
// unrevoked adversarial-review record satisfies it.

import { globMatch } from './generated-glob-match.mjs';

export const RISK_TIER_PATTERNS = Object.freeze({
  'auth-trust-boundary': Object.freeze([
    '**/auth/**', '**/authn/**', '**/authz/**', '**/oauth/**', '**/sso/**',
    '**/session/**', '**/login/**', '**/permissions/**', '**/rbac/**', '**/acl/**',
  ]),
  'security-control-deny-path': Object.freeze([
    '**/*guard*', '**/*validator*', '**/*validators*', '**/sandbox/**', '**/sandboxes/**',
    '**/middleware/**', '**/*deny-path*', '**/*policy*', '**/policies/**',
  ]),
  secrets: Object.freeze([
    '**/.env', '**/.env.*', '**/*.pem', '**/*.key', '**/*.p12', '**/*.pfx',
    '**/secrets/**', '**/secret/**', '**/*credentials*', '**/vault/**',
  ]),
  'data-loss-destructive': Object.freeze([
    '**/*delete*', '**/*destroy*', '**/*purge*', '**/*truncate*', '**/*wipe*',
    '**/*irreversible*',
  ]),
  'schema-migration': Object.freeze([
    '**/migrations/**', '**/migrate/**', '**/*.sql', '**/schema.*', '**/*.prisma',
  ]),
  'ci-cd-supply-chain': Object.freeze([
    '.github/workflows/**', '**/Dockerfile', '**/Dockerfile.*', '**/docker-compose*.yml',
    '**/package.json', '**/package-lock.json', '**/pnpm-lock.yaml', '**/yarn.lock',
    '**/requirements*.txt', '**/Gemfile*', '**/go.sum', '**/go.mod', '**/Cargo.lock',
    '.circleci/**', '.gitlab-ci.yml',
  ]),
});

function matchNormalizedRiskTier(norm) {
  if (!norm) return null;
  for (const [tier, patterns] of Object.entries(RISK_TIER_PATTERNS)) {
    for (const pattern of patterns) {
      if (globMatch(pattern, norm)) return { tier, pattern };
    }
  }
  return null;
}

export function matchRiskTier(path) {
  const raw = String(path ?? '');
  const posixHit = matchNormalizedRiskTier(normalizeRelPath(raw, { convertBackslashes: false }));
  if (posixHit) return posixHit;
  if (raw.includes('\\')) {
    return matchNormalizedRiskTier(normalizeRelPath(raw, { convertBackslashes: true }));
  }
  return null;
}

export function classifyRiskTier(paths) {
  const matches = [];
  for (const path of paths ?? []) {
    const hit = matchRiskTier(path);
    if (hit) matches.push({ path, ...hit });
  }
  return { gated: matches.length > 0, matches };
}

const REVOKING_STATUSES = new Set([
  'fail', 'failed', 'error', 'blocked', 'reject', 'rejected',
  'needs-attention', 'revoked', 'no-ship', 'deny', 'denied',
]);

function hasOwn(obj, key) {
  return Boolean(obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key));
}

function isPlainRecord(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function normalizeRelPath(p, { convertBackslashes = false } = {}) {
  let raw = String(p ?? '').trim();
  if (convertBackslashes) raw = raw.replace(/\\/g, '/');
  if (!raw) return '';
  const absolute = raw.startsWith('/');
  const stack = [];
  for (const seg of raw.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!absolute) {
        stack.push('..');
      }
      continue;
    }
    stack.push(seg);
  }
  const joined = stack.join('/');
  return absolute ? `/${joined}` : joined;
}

function canonicalMatchKey(p) {
  const raw = String(p ?? '');
  const posixNorm = normalizeRelPath(raw, { convertBackslashes: false });
  if (!raw.includes('\\')) return posixNorm;
  if (matchNormalizedRiskTier(posixNorm) || raw.split(/[\\/]/).includes('..')) {
    return posixNorm;
  }
  return normalizeRelPath(raw, { convertBackslashes: true });
}

function extractDataFileList(filesVal) {
  if (Array.isArray(filesVal)) {
    return filesVal.filter((f) => typeof f === 'string' && f.trim() !== '');
  }
  if (isPlainRecord(filesVal)) {
    return Object.keys(filesVal);
  }
  return null;
}

function filesOverlapOrUnscoped(entry, matches) {
  const gatedPaths = new Set(matches.map((m) => canonicalMatchKey(m.path)));
  const dataObj = isPlainRecord(entry?.data) ? entry.data : null;
  if (dataObj && hasOwn(dataObj, 'files')) {
    const dataFiles = extractDataFileList(dataObj.files);
    if (!dataFiles || dataFiles.length === 0) return false;
    if (!dataFiles.some((p) => gatedPaths.has(canonicalMatchKey(p)))) return false;
  }
  const files = entry && entry.files;
  if (files === undefined || files === null) return true;
  if (!isPlainRecord(files)) return false;
  const recorded = Object.keys(files);
  if (recorded.length === 0) return true;
  return recorded.some((p) => gatedPaths.has(canonicalMatchKey(p)));
}

function entryIsScoped(entry) {
  const hasTicket = typeof entry?.ticket === 'string' && entry.ticket.trim() !== '';
  const hasFiles = isPlainRecord(entry?.files) && Object.keys(entry.files).length > 0;
  const dataObj = isPlainRecord(entry?.data) ? entry.data : null;
  const dataFiles = dataObj && hasOwn(dataObj, 'files') ? extractDataFileList(dataObj.files) : null;
  const hasDataFiles = Array.isArray(dataFiles) && dataFiles.length > 0;
  return hasTicket || hasFiles || hasDataFiles;
}

function entryMatchesScope(entry, ticketId, matches) {
  if (!entry || typeof entry !== 'object' || entry.gate !== 'adversarial-review') return false;
  if (!entryIsScoped(entry)) return false;
  const activeTicket = typeof ticketId === 'string' ? ticketId.trim() : '';
  const entryTicket = typeof entry.ticket === 'string' ? entry.ticket.trim() : '';
  if (activeTicket && entryTicket && entryTicket !== activeTicket) return false;
  return filesOverlapOrUnscoped(entry, matches);
}

function hasRevokingSignal(obj) {
  if (!isPlainRecord(obj)) return false;
  if (hasOwn(obj, 'verdict') && obj.verdict !== 'approve') return true;
  if (obj.pass === false || obj.passed === false || obj.ok === false) return true;
  if (obj.revoked === true || obj.blocked === true) return true;
  if (typeof obj.status === 'string' && REVOKING_STATUSES.has(obj.status.trim().toLowerCase())) {
    return true;
  }
  return false;
}

function hasExplicitApprovalSignal(obj) {
  if (!isPlainRecord(obj)) return false;
  if (obj.verdict === 'approve') return true;
  if (obj.pass === true || obj.passed === true || obj.ok === true) return true;
  return false;
}

function classifyEntryVerdict(entry, { requireExplicitVerdict = false } = {}) {
  const hasDataProp = hasOwn(entry, 'data') && entry.data !== undefined;
  const dataObj = isPlainRecord(entry.data) ? entry.data : null;

  if (hasRevokingSignal(dataObj) || hasRevokingSignal(entry)) return 'revoked';
  if (hasDataProp && !dataObj) {
    if (entry.data === false) return 'revoked';
    if (typeof entry.data === 'string' && REVOKING_STATUSES.has(entry.data.trim().toLowerCase())) {
      return 'revoked';
    }
    return 'unapproved';
  }
  if (hasExplicitApprovalSignal(dataObj) || hasExplicitApprovalSignal(entry)) {
    return 'explicit-approve';
  }
  if (hasDataProp) return 'unapproved';
  if (
    hasOwn(entry, 'pass') ||
    hasOwn(entry, 'passed') ||
    hasOwn(entry, 'ok') ||
    hasOwn(entry, 'status') ||
    hasOwn(entry, 'revoked') ||
    hasOwn(entry, 'blocked')
  ) {
    return 'unapproved';
  }
  return requireExplicitVerdict ? 'unapproved' : 'legacy-approve';
}

function entryRevision(entry) {
  const dataRev = isPlainRecord(entry?.data) && typeof entry.data.revision === 'string'
    ? entry.data.revision.trim()
    : '';
  if (dataRev) return dataRev;
  return typeof entry?.revision === 'string' ? entry.revision.trim() : '';
}

export function decideAdversarialReviewNotice({
  changedPaths = [],
  manifestEntries = [],
  ticketId = null,
  requireExplicitVerdict = false,
} = {}) {
  const { gated, matches } = classifyRiskTier(changedPaths);
  if (!gated) return { needed: false, matches: [] };

  let approved = false;
  let revoked = false;
  let revokedUnscoped = false;
  const revokedRevisions = new Set();
  const seenRevisions = new Set();

  for (const entry of manifestEntries ?? []) {
    if (!entryMatchesScope(entry, ticketId, matches)) continue;
    const kind = classifyEntryVerdict(entry, { requireExplicitVerdict });
    if (kind === 'revoked') {
      revoked = true;
      approved = false;
      for (const seenRev of seenRevisions) revokedRevisions.add(seenRev);
      const rev = entryRevision(entry);
      if (rev !== '') {
        revokedRevisions.add(rev);
      } else {
        revokedUnscoped = true;
      }
    } else if (kind === 'explicit-approve') {
      const nextRev = entryRevision(entry);
      if (nextRev !== '' && revokedRevisions.has(nextRev)) continue;
      if (!revoked) {
        approved = true;
        if (nextRev !== '') seenRevisions.add(nextRev);
      } else if (nextRev !== '' && !revokedRevisions.has(nextRev)) {
        revoked = false;
        revokedUnscoped = false;
        approved = true;
        seenRevisions.add(nextRev);
      }
    } else if (kind === 'legacy-approve') {
      if (!revoked && !revokedUnscoped) approved = true;
    }
  }

  return { needed: !approved, matches };
}
