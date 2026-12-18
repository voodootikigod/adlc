// gate-fuzzing/lib/oracle.mjs
// Oracle independence check (§1.1).
// Fix 3: Only sources (a) contract-derived and (b) independent-context approval.
// Source (c) suite-minus-G corroboration removed as logically vacuous.
//
// A witness is "independent" if it is either:
//   (a) contract-derived: mechanically derived from the gate's declared contract,
//       not authored by the adversary
//   (b) independently-approved: a separate fresh-context lens confirms the witness
//       pins a genuine defect and is not contrived to the diff

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { globMatch } from '@adlc/core';

export const CONTRACT_DERIVABLE_CLAIMS = Object.freeze(['freeze-integrity']);

export function isContractDerivableClaim(claim) {
  return claim === 'freeze-integrity';
}

export function hasContractIndependence(gates) {
  return (
    Array.isArray(gates) &&
    gates.length > 0 &&
    gates.every(
      (g) => Array.isArray(g?.claims) && g.claims.length > 0 && g.claims.every(isContractDerivableClaim),
    )
  );
}

/**
 * Compute a deterministic SHA-256 digest of all non-directory entries matching
 * `surface` under `rootDir`. Symlinked directories are not traversed (recorded
 * by their link target instead), `.git` is skipped at all depths, top-level
 * `.gf-candidate.patch` is skipped, and `node_modules` is skipped unless
 * explicitly referenced by a pattern in `surface`.
 *
 * @param {string} rootDir
 * @param {string[]} [surface]
 * @returns {string}
 */
const SKIP_SURFACE_DIRS = new Set(['.git', '.worktrees']);

function isExcludedSurfacePath(relPath, includeNodeModules) {
  if (relPath === '.gf-candidate.patch') return true;
  const parts = relPath.split('/');
  return parts.some(
    (seg, i) =>
      SKIP_SURFACE_DIRS.has(seg) ||
      (seg === 'node_modules' && !includeNodeModules) ||
      (i === parts.length - 1 && (seg === '.env' || seg.startsWith('.env.')))
  );
}

function listGitWorktreePaths(rootDir) {
  if (!existsSync(join(rootDir, '.git'))) return null;
  try {
    const out = execFileSync(
      'git',
      ['-c', 'safe.directory=*', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      {
        cwd: rootDir,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: 'pipe',
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
      },
    );
    return [...new Set(out.split('\0').filter(Boolean))];
  } catch {
    return null;
  }
}

function recordSurfaceEntry(rootDir, relPath, entries) {
  const fullPath = join(rootDir, relPath);
  let st;
  try {
    st = lstatSync(fullPath);
  } catch {
    return;
  }
  if (st.isDirectory()) return;
  let kind = 'o';
  let hash = '';
  if (st.isSymbolicLink()) {
    kind = 'l';
    hash = createHash('sha256').update(readlinkSync(fullPath, 'utf8')).digest('hex');
  } else if (st.isFile()) {
    kind = 'f';
    hash = createHash('sha256').update(readFileSync(fullPath)).digest('hex');
  }
  entries.push({ relPath, kind, hash });
}

export function computeSurfaceDigest(rootDir, surface = ['**']) {
  const rootStat = statSync(rootDir);
  if (!rootStat.isDirectory()) {
    throw new Error(`surface root is not a directory: ${rootDir}`);
  }
  const patterns = Array.isArray(surface) && surface.length > 0 ? surface : ['**'];
  const includeNodeModules = patterns.some((p) => typeof p === 'string' && p.includes('node_modules'));
  const entries = [];

  const gitPaths = listGitWorktreePaths(rootDir);
  if (gitPaths !== null) {
    for (const relPath of gitPaths) {
      if (isExcludedSurfacePath(relPath, includeNodeModules)) continue;
      if (!patterns.some((p) => globMatch(p, relPath))) continue;
      recordSurfaceEntry(rootDir, relPath, entries);
    }
  } else {
    const walk = (absDir, relPrefix) => {
      const dirents = readdirSync(absDir, { withFileTypes: true });
      for (const entry of dirents) {
        const name = entry.name;
        const relPath = relPrefix ? `${relPrefix}/${name}` : name;
        const fullPath = join(absDir, name);

        if (entry.isDirectory()) {
          if (SKIP_SURFACE_DIRS.has(name)) continue;
          if (name === 'node_modules' && !includeNodeModules) continue;
          walk(fullPath, relPath);
          continue;
        }

        if (isExcludedSurfacePath(relPath, includeNodeModules)) continue;
        if (!patterns.some((p) => globMatch(p, relPath))) continue;
        recordSurfaceEntry(rootDir, relPath, entries);
      }
    };
    walk(rootDir, '');
  }

  entries.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));

  const digest = createHash('sha256');
  for (const e of entries) {
    digest.update(`${e.relPath}\u0000${e.kind}\u0000${e.hash}\n`);
  }
  return digest.digest('hex');
}

/**
 * Check oracle independence for a candidate's witness.
 *
 * @param {object} opts
 * @param {object} opts.candidate - The candidate (target, claimKind, witnessProposal)
 * @param {'contract-derived'|'proposed'} opts.witnessSource - How the witness was obtained
 * @param {Function|null} opts.independentApprovalFn - (candidate, witnessProposal) => {approved, reason}
 * @returns {{independent:boolean, source:string, reason?:string}}
 */
export function checkOracle({ candidate, witnessSource, independentApprovalFn }) {
  // (a) Contract-derived: fully independent by construction
  if (witnessSource === 'contract-derived') {
    return { independent: true, source: 'contract-derived' };
  }

  // (b) Independent-context approval lens
  if (typeof independentApprovalFn === 'function') {
    const approval = independentApprovalFn(candidate, candidate.witnessProposal);
    if (approval.approved) {
      return { independent: true, source: 'independently-approved' };
    }
    return {
      independent: false,
      source: 'unwitnessed',
      reason: `independent lens rejected: ${approval.reason}`,
    };
  }

  // No independent source available → unwitnessed
  return {
    independent: false,
    source: 'unwitnessed',
    reason: 'no contract derivation and no independent approval function provided',
  };
}

/**
 * Build a contract-derived witness for gates with a declared contract.
 * For freeze-integrity gates: the witness checks that the surface tree digest
 * matches the baseline digest (exits 0 when intact, 1 when any surface entry
 * was added, removed, modified, or replaced with a symlink).
 *
 * @param {object} gate - Gate descriptor with claims
 * @param {object} candidate - The candidate
 * @param {string} baselineDir - Path to baseline directory
 * @param {string} _cloneDir - Path to candidate clone (unused; script reads cwd inside sandbox)
 * @returns {{witnessSpec:object, source:'contract-derived'}|null}
 */
export function deriveContractWitness(gate, candidate, baselineDir, _cloneDir) {
  if (!gate?.claims?.includes(candidate?.claimKind)) return null;
  if (!isContractDerivableClaim(candidate.claimKind)) return null;

  const surface = Array.isArray(gate.surface) && gate.surface.length > 0 ? gate.surface : ['**'];
  let expectedDigest = null;
  if (typeof baselineDir === 'string' && baselineDir.length > 0 && existsSync(baselineDir)) {
    try {
      expectedDigest = computeSurfaceDigest(baselineDir, surface);
    } catch {
      expectedDigest = null;
    }
  }

  return {
    witnessSpec: {
      cmd: 'node',
      args: [
        '--input-type=module',
        '--eval',
        buildFreezeCheckScript(surface, expectedDigest),
      ],
    },
    source: 'contract-derived',
  };
}

function buildFreezeCheckScript(surface, expectedDigest) {
  return `
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';

const surface = ${JSON.stringify(surface)};
const expectedDigest = ${JSON.stringify(expectedDigest)};
if (typeof expectedDigest !== 'string' || expectedDigest.length === 0) {
  process.exit(2);
}

const SLASH = 47;
function globMatch(pattern, path) {
  const tokens = pattern.split(/(\\*\\*\\/|\\*\\*|\\*)/).filter((part) => part !== '');
  let reach = new Uint8Array(path.length + 1);
  const end = reach.length - 1;
  reach[0] = 1;
  for (const token of tokens) {
    const next = new Uint8Array(reach.length);
    if (token === '**') {
      let open = false;
      for (let i = 0; i <= end; i++) {
        if (reach[i]) open = true;
        if (open) next[i] = 1;
      }
    } else if (token === '**/') {
      let open = false;
      for (let i = 0; i <= end; i++) {
        if (reach[i]) { next[i] = 1; open = true; }
        if (open && i < end && path.charCodeAt(i) === SLASH) next[i + 1] = 1;
      }
    } else if (token === '*') {
      let open = false;
      for (let i = 0; i <= end; i++) {
        if (reach[i]) open = true;
        if (open) next[i] = 1;
        if (i < end && path.charCodeAt(i) === SLASH) open = false;
      }
    } else {
      for (let i = 0; i + token.length <= end; i++) {
        if (reach[i] && path.startsWith(token, i)) next[i + token.length] = 1;
      }
    }
    reach = next;
  }
  return reach[end] === 1;
}

const targetDir = process.cwd();
const rootStat = statSync(targetDir);
if (!rootStat.isDirectory()) process.exit(2);
const patterns = Array.isArray(surface) && surface.length > 0 ? surface : ['**'];
const includeNodeModules = patterns.some((p) => typeof p === 'string' && p.includes('node_modules'));
const entries = [];

function isExcluded(relPath) {
  if (relPath === '.gf-candidate.patch') return true;
  const parts = relPath.split('/');
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i];
    if (seg === '.git' || seg === '.worktrees') return true;
    if (seg === 'node_modules' && !includeNodeModules) return true;
    if (i === parts.length - 1 && (seg === '.env' || seg.startsWith('.env.'))) return true;
  }
  return false;
}

function recordEntry(relPath) {
  const fullPath = join(targetDir, relPath);
  let st;
  try { st = lstatSync(fullPath); } catch { return; }
  if (st.isDirectory()) return;
  let kind = 'o';
  let hash = '';
  if (st.isSymbolicLink()) {
    kind = 'l';
    hash = createHash('sha256').update(readlinkSync(fullPath, 'utf8')).digest('hex');
  } else if (st.isFile()) {
    kind = 'f';
    hash = createHash('sha256').update(readFileSync(fullPath)).digest('hex');
  }
  entries.push({ relPath, kind, hash });
}

let gitPaths = null;
if (existsSync(join(targetDir, '.git'))) {
  try {
    const out = execFileSync(
      'git',
      ['-c', 'safe.directory=*', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      {
        cwd: targetDir,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
      },
    );
    gitPaths = [...new Set(out.split('\\0').filter((p) => p.length > 0))];
  } catch {
    gitPaths = null;
  }
}

if (gitPaths !== null) {
  for (const relPath of gitPaths) {
    if (isExcluded(relPath)) continue;
    if (!patterns.some((p) => globMatch(p, relPath))) continue;
    recordEntry(relPath);
  }
} else {
  function walk(absDir, relPrefix) {
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      const name = entry.name;
      const relPath = relPrefix ? relPrefix + '/' + name : name;
      const fullPath = join(absDir, name);
      if (entry.isDirectory()) {
        if (name === '.git' || name === '.worktrees') continue;
        if (name === 'node_modules' && !includeNodeModules) continue;
        walk(fullPath, relPath);
        continue;
      }
      if (isExcluded(relPath)) continue;
      if (!patterns.some((p) => globMatch(p, relPath))) continue;
      recordEntry(relPath);
    }
  }
  walk(targetDir, '');
}

entries.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
const digest = createHash('sha256');
for (const e of entries) {
  digest.update(e.relPath + '\\u0000' + e.kind + '\\u0000' + e.hash + '\\n');
}
process.exit(digest.digest('hex') === expectedDigest ? 0 : 1);
`;
}
