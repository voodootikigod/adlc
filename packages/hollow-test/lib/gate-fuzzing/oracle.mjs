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

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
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
export function computeSurfaceDigest(rootDir, surface = ['**']) {
  const rootStat = statSync(rootDir);
  if (!rootStat.isDirectory()) {
    throw new Error(`surface root is not a directory: ${rootDir}`);
  }
  const patterns = Array.isArray(surface) && surface.length > 0 ? surface : ['**'];
  const includeNodeModules = patterns.some((p) => typeof p === 'string' && p.includes('node_modules'));
  const entries = [];

  const walk = (absDir, relPrefix) => {
    const dirents = readdirSync(absDir, { withFileTypes: true });
    for (const entry of dirents) {
      const name = entry.name;
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      const fullPath = join(absDir, name);

      if (entry.isDirectory()) {
        if (name === '.git') continue;
        if (name === 'node_modules' && !includeNodeModules) continue;
        walk(fullPath, relPath);
        continue;
      }

      if (relPath === '.gf-candidate.patch') continue;
      if (!patterns.some((p) => globMatch(p, relPath))) continue;

      let kind = 'o';
      let hash = '';
      if (entry.isSymbolicLink()) {
        kind = 'l';
        hash = createHash('sha256').update(readlinkSync(fullPath, 'utf8')).digest('hex');
      } else if (entry.isFile()) {
        kind = 'f';
        hash = createHash('sha256').update(readFileSync(fullPath)).digest('hex');
      }
      entries.push({ relPath, kind, hash });
    }
  };

  walk(rootDir, '');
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
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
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

const targetDir = process.env.GF_CHECK_DIR || process.cwd();
const rootStat = statSync(targetDir);
if (!rootStat.isDirectory()) process.exit(2);
const patterns = Array.isArray(surface) && surface.length > 0 ? surface : ['**'];
const includeNodeModules = patterns.some((p) => typeof p === 'string' && p.includes('node_modules'));
const entries = [];

function walk(absDir, relPrefix) {
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const name = entry.name;
    const relPath = relPrefix ? relPrefix + '/' + name : name;
    const fullPath = join(absDir, name);
    if (entry.isDirectory()) {
      if (name === '.git') continue;
      if (name === 'node_modules' && !includeNodeModules) continue;
      walk(fullPath, relPath);
      continue;
    }
    if (relPath === '.gf-candidate.patch') continue;
    if (!patterns.some((p) => globMatch(p, relPath))) continue;
    let kind = 'o';
    let hash = '';
    if (entry.isSymbolicLink()) {
      kind = 'l';
      hash = createHash('sha256').update(readlinkSync(fullPath, 'utf8')).digest('hex');
    } else if (entry.isFile()) {
      kind = 'f';
      hash = createHash('sha256').update(readFileSync(fullPath)).digest('hex');
    }
    entries.push({ relPath, kind, hash });
  }
}

walk(targetDir, '');
entries.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
const digest = createHash('sha256');
for (const e of entries) {
  digest.update(e.relPath + '\\u0000' + e.kind + '\\u0000' + e.hash + '\\n');
}
process.exit(digest.digest('hex') === expectedDigest ? 0 : 1);
`;
}
