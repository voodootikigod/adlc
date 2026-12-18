#!/usr/bin/env node
// run-tests.mjs — run EVERY suite, then report every failure.
//
// The test script was a 16-segment `&&` chain with a nested `|| exit 1` inside its
// packages/* loop. Both abort on the first failure, which is worse than slow: it
// makes a broken change look UNCHANGED. One pre-existing failure early in the
// chain silently skipped every later suite, so `npm test` reported the same
// "1375 pass / 2 fail" before and after a change that actually broke two cursor
// suites — the totals were stable because the run never reached them. The failures
// only surfaced once the earlier one was fixed, three runs later.
//
// A test harness that hides failures behind other failures cannot answer the one
// question it exists to answer. So: run all segments, always; print a summary that
// names every failing one; exit non-zero if any failed.
//
// Ordering is preserved and output still streams through, so a normal green run
// looks the same as before.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, delimiter, dirname, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Put the repo's node_modules/.bin on PATH for every segment. Some tests spawn
// the workspace `adlc` bin (e.g. recordBuildGateBypass, the rails-guard-ci
// rail-freeze tests). Under `npm test` npm prepends .bin to PATH so they resolve;
// but this runner is also invoked DIRECTLY as `node scripts/run-tests.mjs` (the
// mutation-gate's slow-path baseline does exactly this), where .bin is NOT on
// PATH and those spawns fail with ENOENT on a runner without a global adlc — a
// silent false red. Prepending it here makes the runner self-sufficient either way.
const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// Ambient trust-root variables the OPERATOR's shell may carry that must not decide
// test outcomes (spec: .adlc/specs/manifest-key-hermeticity.md, Layer 1):
//   ADLC_MANIFEST_KEY — flips key-present/key-absent branches deep in library code
//     (measured: gate-manifest + tickets segments 0/2 with it exported, 2/2 without);
//   RAILS_BASE / BASE_REF — retarget rails-guard base resolution at branches the
//     tests' scratch repos don't contain (75/80 bootstrap tests failed);
//   ADLC_RAILS_BYPASS / ADLC_BUILD_GATE_BYPASS — documented operator overrides that
//     flip gate outcomes: a bypass exported for legitimate maintenance would make a
//     test expecting exit 2 see a recorded override and exit 0 (codex review finding);
//   ADLC_GATE_MOCK_RESPONSE — a test seam that, exported ambiently, makes LLM-backed
//     gates return canned verdicts instead of exercising the real path.
// Tests that NEED one of these set their own value inline and are unaffected.
export const PRESERVE_EMPTY = new Set(['ADLC_MANIFEST_KEY', 'ADLC_MANIFEST_PRIVATE_KEY']);
export const AMBIENT_SESSION_ENV_VARS = [
  'GEMINI_CONVERSATION_ID',
  'JETSKI_CONVERSATION_ID',
  'ANTIGRAVITY_CONVERSATION_ID',
  'CONVERSATION_ID',
  'ADLC_SESSION_ID',
  'AGY_SESSION_ID',
  'GEMINI_SESSION_ID',
  'ADLC_CURSOR_SESSION_ID',
];
export const SCRUBBED_ENV_VARS = [
  'ADLC_MANIFEST_KEY',
  'ADLC_MANIFEST_PRIVATE_KEY',
  'ADLC_ADMIN_KEY',
  'ADLC_SIGNING_KEY',
  'RAILS_BASE',
  'BASE_REF',
  'ADLC_RAILS_BYPASS',
  'ADLC_BUILD_GATE_BYPASS',
  'ADLC_GATE_MOCK_RESPONSE',
  ...AMBIENT_SESSION_ENV_VARS,
];

/**
 * True when a present environment variable `name` with `value` must be deleted
 * from the spawned segment environment. Only an explicitly-empty ADLC_MANIFEST_KEY
 * is preserved (it blocks .env.local fallback by presence); every other variable in
 * SCRUBBED_ENV_VARS — including ambient session IDs — is deleted even when empty.
 */
export function shouldScrubEnvValue(name, value) {
  return !(value === '' && PRESERVE_EMPTY.has(name));
}

/**
 * Build the env every segment is spawned with: the caller's env with the repo's
 * node_modules/.bin prepended to PATH, and each SCRUBBED_ENV_VARS member DELETED when
 * its value is non-empty. An explicitly-empty value ('') is PRESERVED: presence beats
 * truthiness for these variables — an empty ADLC_MANIFEST_KEY is a deliberate
 * fail-closed that blocks the .env.local file loader (load-env-local.mjs rule 2), and
 * deleting it would re-enable file fallback inside spawned bins. Unset stays absent.
 *
 * @param {NodeJS.ProcessEnv} [baseEnv]
 * @returns {{env: NodeJS.ProcessEnv, scrubbed: string[]}} scrubbed lists what was deleted
 */
export function buildSegmentEnv(baseEnv = process.env, { platform = process.platform } = {}) {
  const env = {
    ...baseEnv,
    PATH: `${join(REPO_ROOT, 'node_modules', '.bin')}${delimiter}${baseEnv.PATH ?? ''}`,
  };
  const scrubbed = [];
  // Windows environment names are case-insensitive: a child process resolves
  // `adlc_manifest_key` as ADLC_MANIFEST_KEY, so an uppercase-only check would let a
  // mixed-case export defeat the scrub there. On POSIX, casing is significant and a
  // lowercase variant is a DIFFERENT variable nothing reads — scrubbing it would be
  // overreach — so the fold applies on win32 only. Reported names are canonical.
  const caseInsensitive = platform === 'win32';
  for (const name of SCRUBBED_ENV_VARS) {
    const matches = caseInsensitive
      ? Object.keys(env).filter((k) => k.toUpperCase() === name)
      : (Object.hasOwn(env, name) ? [name] : []);
    let removed = false;
    for (const match of matches) {
      if (!shouldScrubEnvValue(name, env[match])) continue;
      delete env[match];
      removed = true;
    }
    if (removed) scrubbed.push(name);
  }
  return { env, scrubbed };
}

const TSC_FLAGS = '--noEmit --allowJs --target es2022 --module nodenext --moduleResolution nodenext --skipLibCheck true';

/**
 * Suite directories a package may carry, in the order their globs are run.
 * `cli-test` and `adapter-test` live outside `test/` so they do not match the
 * frozen `packages/context-handoff/test/**` rail glob (T154 / slice 5).
 */
export const PACKAGE_TEST_DIRS = ['test', 'cli-test', 'adapter-test'];

/**
 * True when a workspace package has a runnable test suite directory.
 * Inject `existsSync` in tests so the directory/file filter polarity is observable.
 */
export function packageHasTests(name, { existsSync: exists = existsSync, packagesDir = 'packages' } = {}) {
  return PACKAGE_TEST_DIRS.some((dir) => exists(join(packagesDir, name, dir)));
}

export const MAX_DEFAULT_CONCURRENCY = 6;

/** Resolve bounded test-segment worker concurrency from env (`ADLC_TEST_CONCURRENCY`). */
export function resolveTestConcurrency(env = process.env, parallelism = availableParallelism()) {
  const raw = env?.ADLC_TEST_CONCURRENCY;
  if (raw !== undefined && raw !== '') {
    const parsed = Number.parseInt(String(raw), 10);
    if (Number.isInteger(parsed) && parsed >= 1) return parsed;
  }
  return Math.max(1, Math.min(parallelism, MAX_DEFAULT_CONCURRENCY));
}

const SKIP_TEST_SUBDIRS = new Set(['node_modules', '.git']);
const asciiSort = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Recursively find nested subdirectories (`depth >= 1`) under `baseDir` with
 * direct `*.test.mjs` files. Guards against constant-array mocks (`seenRefs`),
 * symlink cycles (`seenReal`), and runaway depth (`maxDepth`).
 */
export function discoverNestedTestSubdirs(baseDir, { readdirSync: readDir = readdirSync, maxDepth = 16, seenRefs = new Set() } = {}) {
  const found = new Set();
  const seenReal = new Set();
  const isRealFs = readDir === readdirSync;

  const walk = (absDir, relPosix, depth) => {
    if (depth > maxDepth) return;
    let realKey = null;
    if (isRealFs) {
      try { realKey = realpathSync(absDir); } catch { return; }
      if (seenReal.has(realKey)) return;
      seenReal.add(realKey);
    }
    let entries;
    try { entries = readDir(absDir, { withFileTypes: true }); }
    catch { if (realKey) seenReal.delete(realKey); return; }
    if (!Array.isArray(entries) || seenRefs.has(entries)) { if (realKey) seenReal.delete(realKey); return; }
    seenRefs.add(entries);
    try {
      let hasDirectTest = false;
      const childDirs = [];
      for (const entry of entries) {
        if (typeof entry === 'string') { if (entry.endsWith('.test.mjs')) hasDirectTest = true; continue; }
        const name = entry?.name;
        if (typeof name !== 'string' || SKIP_TEST_SUBDIRS.has(name)) continue;
        if (entry?.isDirectory?.()) childDirs.push(name);
        else if (name.endsWith('.test.mjs')) hasDirectTest = true;
      }
      if (depth >= 1 && hasDirectTest) found.add(relPosix);
      for (const sub of childDirs.sort(asciiSort)) walk(join(absDir, sub), relPosix ? `${relPosix}/${sub}` : sub, depth + 1);
    } finally {
      seenRefs.delete(entries);
      if (realKey) seenReal.delete(realKey);
    }
  };

  walk(baseDir, '', 0);
  return [...found].sort(asciiSort);
}

/** Each package's tests run as their OWN segment: one failing package must not hide the others. */
export function packageSegments({ existsSync: exists = existsSync, readdirSync: readDir = readdirSync, packagesDir = 'packages' } = {}) {
  const pkgEntries = readDir(packagesDir, { withFileTypes: true });
  const posixPkgDir = packagesDir.split('\\').join('/');
  return pkgEntries
    .filter((entry) => entry.isDirectory() && packageHasTests(entry.name, { existsSync: exists, packagesDir }))
    .slice()
    .sort((a, b) => asciiSort(a.name, b.name))
    .flatMap((entry) => {
      const topGlobs = [];
      const nestedSegments = [];
      for (const dir of PACKAGE_TEST_DIRS) {
        const suiteDir = join(packagesDir, entry.name, dir);
        if (!exists(suiteDir)) continue;
        const nestedSubs = discoverNestedTestSubdirs(suiteDir, { readdirSync: readDir, seenRefs: new Set([pkgEntries]) });
        for (const sub of nestedSubs) {
          const segName = dir === 'test' ? `packages/${entry.name}/${sub}` : `packages/${entry.name}/${dir}/${sub}`;
          nestedSegments.push([segName, `node --test ${posix.join(posixPkgDir, entry.name, dir, sub)}/*.test.mjs`]);
        }
        let nestedOnly = false;
        if (nestedSubs.length > 0) {
          try {
            const direct = readDir(suiteDir, { withFileTypes: true });
            if (Array.isArray(direct) && direct !== pkgEntries) {
              nestedOnly = !direct.some((item) => {
                const name = typeof item === 'string' ? item : item?.name;
                return !(typeof item === 'object' && item?.isDirectory?.()) && typeof name === 'string' && name.endsWith('.test.mjs');
              });
            }
          } catch { /* keep top-level glob for minimal mocks */ }
        }
        if (nestedOnly) continue;
        if (entry.name === 'autopilot' && dir === 'test') {
          try {
            const files = readDir(suiteDir)
              .filter((f) => typeof f === 'string' && f.endsWith('.test.mjs') && f !== 'spec-coverage.test.mjs')
              .sort(asciiSort)
              .map((f) => `${posix.join(posixPkgDir, 'autopilot', 'test', f)}`);
            if (files.length > 0) { topGlobs.push(files.join(' ')); continue; }
          } catch { /* fallback to glob in synthetic test fixtures */ }
        }
        topGlobs.push(`${posix.join(posixPkgDir, entry.name, dir)}/*.test.mjs`);
      }
      return [...(topGlobs.length ? [[`packages/${entry.name}`, `node --test ${topGlobs.join(' ')}`]] : []), ...nestedSegments];
    });
}

/** Expand single-level `node --test <relDir>/*.test.mjs` segments with recursively discovered nested test subdirs. */
export function expandNestedSegments(segments, { root = REPO_ROOT, readdirSync: readDir = readdirSync } = {}) {
  const out = [];
  for (const seg of segments) {
    out.push(seg);
    const m = /^node --test (\S+)\/\*\.test\.mjs$/.exec(seg[1]);
    if (!m) continue;
    for (const sub of discoverNestedTestSubdirs(join(root, m[1]), { readdirSync: readDir })) {
      out.push([`${seg[0]}/${sub}`, `node --test ${m[1]}/${sub}/*.test.mjs`]);
    }
  }
  return out;
}

export const SEGMENTS = [
  ['generated-reader drift', 'node scripts/ticket-readers/generate.mjs --check'],
  ['hook-bundle drift', 'node scripts/build-hooks.mjs --check'],
  ...packageSegments(),
  // The autopilot's AC coverage gate executes every registered criterion and applies each
  // mutation fixture (~3 min): enforced here in CI, opt-in per package so the per-mutant runs
  // of the mutation gate do not repeat it.
  ['autopilot AC gate', 'AUTOPILOT_GATE_FULL=1 node --test packages/autopilot/test/spec-coverage.test.mjs'],
  ...expandNestedSegments([
    ['claude-code hooks', 'node --test plugins/adlc-claude-code/hooks/test/*.test.mjs'],
    ['claude-code lib', 'node --test plugins/adlc-claude-code/lib/test/*.test.mjs'],
    ['codex hooks', 'node --test plugins/adlc-codex/hooks/test/*.test.mjs'],
    ['codex lib', 'node --test plugins/adlc-codex/lib/test/*.test.mjs'],
    ['codex agents', 'node --test plugins/adlc-codex/agents/test/*.test.mjs'],
    ['codex mcp', 'node --test plugins/adlc-codex/mcp/test/*.test.mjs'],
    ['codex install smoke', 'node scripts/codex-install-smoke.mjs .'],
    ['copilot contract', 'node --test plugins/adlc-copilot/test/*.test.mjs'],
    ['copilot hooks', 'node --test plugins/adlc-copilot/hooks/test/*.test.mjs'],
    ['copilot lib', 'node --test plugins/adlc-copilot/lib/test/*.test.mjs'],
    ['copilot mcp', 'node --test plugins/adlc-copilot/mcp/test/*.test.mjs'],
    ['copilot install smoke', 'node scripts/copilot-install-smoke.mjs .'],
    ['scripts', 'node --test scripts/test/*.test.mjs'],
    ['pi typecheck', `npx tsc ${TSC_FLAGS} plugins/adlc-pi/index.ts`],
    ['pi', 'node --test plugins/adlc-pi/test/*.test.mjs'],
    ['opencode', 'node --test plugins/adlc-opencode/test/*.test.mjs'],
    ['cursor', 'node --test plugins/adlc-cursor/test/*.test.mjs'],
    ['cursor install smoke', 'node scripts/cursor-install-smoke.mjs .'],
    ['gemini', 'node --test plugins/adlc-gemini/test/*.test.mjs'],
    ['gemini install smoke', 'node scripts/gemini-install-smoke.mjs .'],
    ['herdr', 'node --test plugins/adlc-herdr/test/*.test.mjs'],
    ['docs app', 'node --test apps/docs/test/*.test.mjs'],
  ]),
  ['e2e-audit', 'node test/e2e-audit/run.mjs --target . --tier all --concurrency 2'],
];

function runSegmentAsync(command, env) {
  const segTmp = mkdtempSync(join(tmpdir(), 'adlc-test-seg-'));
  const childEnv = { ...env, TMPDIR: segTmp, TMP: segTmp, TEMP: segTmp };
  return new Promise((resolve) => {
    const chunks = [];
    const child = spawn(command, { shell: true, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv });
    child.stdout?.on('data', (chunk) => chunks.push(chunk));
    child.stderr?.on('data', (chunk) => chunks.push(chunk));
    const finish = (status, signal) => {
      try { rmSync(segTmp, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
      resolve({ status, signal, output: Buffer.concat(chunks).toString('utf8') });
    };
    child.on('error', (err) => {
      chunks.push(Buffer.from(`${err.message}\n`, 'utf8'));
      finish(1, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

/**
 * Execute `segments` through a bounded async worker pool, buffering each
 * segment's output and flushing it deterministically in original segment order.
 */
export async function runSegmentsPool(
  segments,
  {
    concurrency = resolveTestConcurrency(),
    env = process.env,
    runOne = runSegmentAsync,
    onResult = null,
  } = {},
) {
  const limit = Math.max(1, Math.min(concurrency, segments.length || 1));
  const results = new Array(segments.length);
  let nextStart = 0;
  let nextFlush = 0;

  const flushReady = () => {
    while (nextFlush < results.length && results[nextFlush] !== undefined) {
      if (onResult) onResult(results[nextFlush]);
      nextFlush++;
    }
  };

  async function worker() {
    while (true) {
      const idx = nextStart++;
      if (idx >= segments.length) return;
      const [name, command] = segments[idx];
      const res = await runOne(command, env, name);
      results[idx] = { name, status: res.status, signal: res.signal ?? null, output: res.output ?? '' };
      flushReady();
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

async function main() {
  const { env: segmentEnv, scrubbed } = buildSegmentEnv(process.env);
  if (scrubbed.length) {
    console.log(`note: ${scrubbed.join(', ')} set in your shell — scrubbed for test segments`);
  }

  const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const segments = only.length ? SEGMENTS.filter(([name]) => only.some((o) => name.includes(o))) : SEGMENTS;
  if (only.length && segments.length === 0) {
    console.error(`no test segment matches ${JSON.stringify(only)}. Known: ${SEGMENTS.map(([n]) => n).join(', ')}`);
    process.exit(1);
  }

  const concurrency = resolveTestConcurrency(process.env);
  const results = await runSegmentsPool(segments, {
    concurrency,
    env: segmentEnv,
    onResult: (r) => {
      process.stdout.write(`\n─── ${r.name}\n`);
      if (r.output) process.stdout.write(r.output);
    },
  });

  // A signal (status null) is a failure too — never let a killed segment read as a pass.
  const failed = results.filter((r) => r.status !== 0);
  console.log(`\n═══ ${segments.length - failed.length}/${segments.length} segments passed`);
  if (failed.length) {
    for (const f of failed) console.log(`  FAILED  ${f.name}${f.signal ? ` (${f.signal})` : ` (exit ${f.status})`}`);
    // Use exitCode instead of process.exit(1) so buffered stdout drains completely on CI pipes.
    process.exitCode = 1;
    return;
  }
  console.log('  all green');
}

function isDirectEntry(metaUrl = import.meta.url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try { return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1); }
  catch { return metaUrl === pathToFileURL(argv1).href; }
}
if (isDirectEntry()) main();
