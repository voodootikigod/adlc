// hollow-test/lib/gate-targets.mjs
// Target discovery for the mutation gate: recursive nested test subdirectories
// and delimited sibling script test matching.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { globMatch, resolveRailPath } from '@adlc/core';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const UNSAFE_TEST_TARGET_RE = /[;&|$`<>()\n\r\0'"#~\\{}]/;
const SKIP_DIRS = new Set(['node_modules', '.git', '.worktrees']);
const SCRIPT_TEST_SKIP_DIRS = new Set(['node_modules', '.git', '.worktrees', 'fixtures', 'helpers']);

const EXACT_SCRIPT_TARGETS = {
  'scripts/ticket-readers/generate.mjs': 'scripts/test/ticket-reader-generation.test.mjs',
  'scripts/router/router-model.mjs': 'scripts/test/router-drift.test.mjs',
  'scripts/router/gen-routers.mjs': 'scripts/test/router-drift.test.mjs',
  'scripts/codex-install-smoke.mjs': 'scripts/test/smoke-teardown.test.mjs',
  'scripts/copilot-install-smoke.mjs': 'scripts/test/smoke-teardown.test.mjs',
  'scripts/gemini-install-smoke.mjs': 'scripts/test/smoke-teardown.test.mjs',
  'scripts/toolkit-floor-check.mjs': 'scripts/test/toolkit-floor.test.mjs',
  'scripts/run-tests.mjs': 'scripts/test/run-tests.test.mjs scripts/test/run-tests-parallel.test.mjs',
  'scripts/preflight-fast.mjs': 'scripts/test/run-tests-parallel.test.mjs',
};

function isSafeRelativeTestTarget(rawTarget, root) {
  if (typeof rawTarget !== 'string') return false;
  const trimmed = rawTarget.trim();
  if (trimmed === '' || UNSAFE_TEST_TARGET_RE.test(rawTarget)) return false;
  for (const part of trimmed.split(/\s+/)) {
    if (!part || part === '.' || part.startsWith('-') || isAbsolute(part) || /^[A-Za-z]:/.test(part) || part.startsWith('/')) {
      return false;
    }
    const segs = part.split('/');
    if (segs.includes('..') || segs.includes('')) return false;
    const resolvedRel = resolveRailPath(part, root);
    if (
      !resolvedRel ||
      resolvedRel === '.' ||
      resolvedRel.split('/')[0] === '..' ||
      isAbsolute(resolvedRel) ||
      /^[A-Za-z]:/.test(resolvedRel)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Resolve a repo-configured test target for `file` from `.adlc/config.json`
 * (`hollowTest.testMap: { "<glob>": "<relTestTarget>" }`), rejecting `..`,
 * absolute paths, leading `-` flags, symlink escapes, and shell metacharacters.
 *
 * @param {string} file  repo-relative path
 * @param {string} [root]
 * @returns {string|null}
 */
export function resolveConfiguredTestTarget(file, root = ROOT) {
  if (typeof file !== 'string' || file === '') return null;
  const configPath = join(root, '.adlc', 'config.json');
  if (!existsSync(configPath)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch {
    return null;
  }
  const testMap = parsed?.hollowTest?.testMap;
  if (!testMap || typeof testMap !== 'object' || Array.isArray(testMap)) return null;
  const normFile = file.replaceAll('\\', '/');
  for (const [pattern, rawTarget] of Object.entries(testMap)) {
    if (typeof pattern !== 'string' || pattern === '') continue;
    if (!globMatch(pattern, normFile)) continue;
    if (!isSafeRelativeTestTarget(rawTarget, root)) return null;
    return rawTarget.trim();
  }
  return null;
}

/**
 * Recursively collect `*.test.mjs` globs under `relDir`, preserving the root
 * `${relDir}/*.test.mjs` glob and appending sorted nested subdirectory globs
 * that directly contain at least one `.test.mjs` file. Skips symlinks and
 * vendor/git directories (`node_modules`, `.git`, `.worktrees`).
 */
export function collectTestGlobs(root, relDir) {
  if (!existsSync(join(root, relDir))) return [];
  const globs = [`${relDir}/*.test.mjs`];
  const nested = [];

  const walk = (curRel) => {
    let entries;
    try {
      entries = readdirSync(join(root, curRel), { withFileTypes: true });
    } catch {
      return;
    }
    let hasTestFile = false;
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(`${curRel}/${entry.name}`);
      } else if (entry.isFile() && entry.name.endsWith('.test.mjs')) {
        hasTestFile = true;
      }
    }
    if (curRel !== relDir && hasTestFile) {
      nested.push(`${curRel}/*.test.mjs`);
    }
  };

  walk(relDir);
  nested.sort((a, b) => a.localeCompare(b));
  return [...globs, ...nested];
}

/**
 * Every source under scripts/** whose basename is `base`, excluding scripts/test.
 */
function sourcesNamed(base, root) {
  const out = [];
  const walk = (relDir) => {
    let entries;
    try { entries = readdirSync(join(root, relDir), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const rel = relDir === '' ? e.name : `${relDir}/${e.name}`;
      if (e.isDirectory()) {
        if (rel === 'scripts/test' || SKIP_DIRS.has(e.name)) continue;
        walk(rel);
      } else if (/\.(?:mjs|cjs|js)$/.test(e.name) && e.name.replace(/\.(?:mjs|cjs|js)$/, '') === base) {
        out.push(rel);
      }
    }
  };
  walk('scripts');
  return out;
}

/**
 * Recursively discover `scripts/test` files matching `<base>.test.mjs`,
 * `<base>-*.test.mjs`, or `<base>.*.test.mjs` (delimited prefix so `foo`
 * never matches `foobar.test.mjs`).
 */
export function findSiblingScriptTests(base, root = ROOT) {
  const testRoot = join(root, 'scripts/test');
  if (!existsSync(testRoot)) return [];
  const matches = [];
  const exactName = `${base}.test.mjs`;
  const dashPrefix = `${base}-`;
  const dotPrefix = `${base}.`;

  const walk = (relDir) => {
    let entries;
    try {
      entries = readdirSync(join(root, relDir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SCRIPT_TEST_SKIP_DIRS.has(entry.name)) continue;
        walk(`${relDir}/${entry.name}`);
      } else if (
        entry.isFile() &&
        entry.name.endsWith('.test.mjs') &&
        (entry.name === exactName || entry.name.startsWith(dashPrefix) || entry.name.startsWith(dotPrefix))
      ) {
        matches.push(`${relDir}/${entry.name}`);
      }
    }
  };

  walk('scripts/test');
  matches.sort((a, b) => a.localeCompare(b));
  return matches;
}

/**
 * Map a changed file to the fast test TARGET that covers it.
 *
 * @param {string} file  repo-relative path
 * @param {string} [root]  repo root
 * @returns {string|null} a `node --test`-able target, or null if unknown
 */
export function testTargetFor(file, root = ROOT) {
  const configured = resolveConfiguredTestTarget(file, root);
  if (configured !== null) return configured;
  let m;
  if ((m = /^packages\/([^/]+)\//.exec(file))) {
    const globs = [
      ...collectTestGlobs(root, `packages/${m[1]}/test`),
      ...collectTestGlobs(root, `packages/${m[1]}/cli-test`),
      ...collectTestGlobs(root, `packages/${m[1]}/adapter-test`),
    ];
    return globs.length > 0 ? globs.join(' ') : null;
  }
  if ((m = /^apps\/([^/]+)\//.exec(file))) {
    const globs = collectTestGlobs(root, `apps/${m[1]}/test`);
    return globs.length > 0 ? globs.join(' ') : null;
  }
  if ((m = /^plugins\/([^/]+)\/(hooks|lib|agents|mcp)\//.exec(file))) {
    const globs = [
      ...collectTestGlobs(root, `plugins/${m[1]}/${m[2]}/test`),
      ...collectTestGlobs(root, `plugins/${m[1]}/test`),
    ];
    return globs.length > 0 ? globs.join(' ') : null;
  }
  if ((m = /^plugins\/([^/]+)\//.exec(file))) {
    const globs = [
      ...collectTestGlobs(root, `plugins/${m[1]}/test`),
      ...collectTestGlobs(root, `plugins/${m[1]}/hooks/test`),
    ];
    return globs.length > 0 ? globs.join(' ') : null;
  }
  if ((m = /^scripts\/(?:.+\/)?([^/]+)\.(?:mjs|cjs|js)$/.exec(file))) {
    const base = m[1];
    const exactParts = EXACT_SCRIPT_TARGETS[file]
      ? EXACT_SCRIPT_TARGETS[file].split(' ').filter((p) => existsSync(join(root, p)))
      : [];
    const unambiguous = file === `scripts/${base}.mjs` || sourcesNamed(base, root).length === 1;
    const siblingParts = unambiguous ? findSiblingScriptTests(base, root) : [];
    const combined = [...new Set([...exactParts, ...siblingParts])];
    if (combined.length > 0) return combined.join(' ');
    if (base === 'pi-live-deny') {
      const piGlobs = collectTestGlobs(root, 'plugins/adlc-pi/test');
      if (piGlobs.length > 0) return piGlobs.join(' ');
    }
    return null;
  }
  return null;
}
