#!/usr/bin/env node
// release-audit-collect — Phase A of /release-audit: gather everything the audit
// needs BEFORE any model runs, and emit it as one JSON document.
//
// Mechanical checks are imported from release.mjs rather than reimplemented so
// audit probes and the release bumper cannot drift apart. A probe that cannot
// run is recorded as `unconsultable`, never as clean.
//
// Usage:
//   node scripts/release-audit-collect.mjs [version] [--since <tag>]
//                                          [--packages a,b,c] [--skip-issues]

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ESCALATE_LABELS,
  SWEEP_BATCH_SIZE,
  ISSUE_EXCERPT,
  unitForPath,
  globPrefix,
  linkedIssueNumbers,
  isEscalated,
  routeIssue,
  sweepBatches,
  stripBody,
  routeIssues,
  assemble,
  workflowArgs,
} from './lib/release-audit-collect-routing.mjs';

export {
  ESCALATE_LABELS,
  SWEEP_BATCH_SIZE,
  ISSUE_EXCERPT,
  unitForPath,
  globPrefix,
  linkedIssueNumbers,
  isEscalated,
  routeIssue,
  sweepBatches,
  stripBody,
  routeIssues,
  assemble,
  workflowArgs,
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Source extensions a unit agent is asked to read. */
export const SOURCE_EXT = new Set(['.mjs', '.cjs', '.js', '.ts', '.json', '.md']);

/** Directories never worth walking into when inventorying a unit. */
export const SKIP_DIRS = new Set(['node_modules', '.git', 'coverage', 'dist', '.worktrees']);

const HOST_PLUGIN_DIR = /^\.[a-z0-9-]+-plugin$/;
const TOML_VERSION_LINE = /^version\s*=\s*"([^"\r\n]+)"$/m;

// ─── argument parsing ────────────────────────────────────────────────────────

export function parseArgs(argv) {
  const out = { version: null, since: null, packages: null, skipIssues: false, workflowArgs: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--since') { out.since = argv[i + 1] ?? null; i += 1; continue; }
    if (a === '--packages') {
      const raw = argv[i + 1] ?? '';
      i += 1;
      const names = raw.split(',').map((s) => s.trim()).filter(Boolean);
      out.packages = names.length ? names : null;
      continue;
    }
    if (a === '--skip-issues') { out.skipIssues = true; continue; }
    if (a === '--workflow-args') { out.workflowArgs = true; continue; }
    if (a.startsWith('-')) continue;
    if (out.version === null) out.version = a;
  }
  return out;
}

export function nextMinor(current) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(current ?? ''));
  if (!m) return String(current ?? '');
  return `${m[1]}.${Number(m[2]) + 1}.0`;
}

// ─── unit discovery ──────────────────────────────────────────────────────────

export function inventory(dir, { root = ROOT, readDir = readdirSync, stat = statSync } = {}) {
  const found = [];
  const walk = (abs) => {
    let entries;
    try { entries = readDir(abs, { withFileTypes: true }); } catch { return; }
    for (const entry of entries.slice().sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const child = join(abs, entry.name);
      if (entry.isDirectory()) { walk(child); continue; }
      const dot = entry.name.lastIndexOf('.');
      if (dot === -1 || !SOURCE_EXT.has(entry.name.slice(dot))) continue;
      let size = 0;
      try { size = stat(child).size; } catch { size = 0; }
      found.push({ path: relative(root, child).split(sep).join('/'), bytes: size });
    }
  };
  walk(join(root, dir));
  return found;
}

function discoverPluginManifest(pluginAbs, dir, { exists, readDir, readFile, readJson }) {
  let inner;
  try { inner = readDir(pluginAbs); } catch { inner = []; }
  const names = inner.map((e) => (typeof e === 'string' ? e : e.name)).sort();

  // 1. Nested .<host>-plugin/plugin.json
  for (const child of names) {
    const candidate = join(pluginAbs, child, 'plugin.json');
    if (HOST_PLUGIN_DIR.test(child) && exists(candidate)) {
      return { manifest: `${dir}/${child}/plugin.json`, version: readJson(candidate)?.version ?? null };
    }
  }

  // 2. Flat plugin.json with string version
  const flatPath = join(pluginAbs, 'plugin.json');
  if (exists(flatPath)) {
    const flatPkg = readJson(flatPath);
    if (typeof flatPkg?.version === 'string') {
      return { manifest: `${dir}/plugin.json`, version: flatPkg.version };
    }
  }

  // 3. TOML *-plugin.toml with version = "..."
  for (const child of names) {
    if (child.startsWith('.') || !child.endsWith('-plugin.toml') || child.length <= '-plugin.toml'.length) continue;
    const tomlPath = join(pluginAbs, child);
    if (!exists(tomlPath)) continue;
    try {
      const m = TOML_VERSION_LINE.exec(String(readFile(tomlPath, 'utf8')));
      if (m) return { manifest: `${dir}/${child}`, version: m[1] };
    } catch { /* ignore unreadable */ }
  }

  return null;
}

/**
 * Every shipped artifact that gets its own audit agent: workspace packages,
 * published host plugins, and manifest-only plugins (nested `.<host>-plugin/plugin.json`,
 * flat `plugin.json`, or `*-plugin.toml`).
 */
export function discoverUnits({
  root = ROOT,
  exists = existsSync,
  readDir = readdirSync,
  readFile = readFileSync,
  stat = statSync,
} = {}) {
  const units = [];
  const readJson = (p) => { try { return JSON.parse(readFile(p, 'utf8')); } catch { return null; } };

  for (const kind of ['packages', 'plugins']) {
    const base = join(root, kind);
    let entries;
    try { entries = readDir(base, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries.slice().sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
      const dir = `${kind}/${entry.name}`;
      const pluginAbs = join(base, entry.name);
      const pkgPath = join(pluginAbs, 'package.json');
      const pkg = exists(pkgPath) ? readJson(pkgPath) : null;

      let manifest = null;
      let manifestVersion = null;
      if (!pkg && kind === 'plugins') {
        const found = discoverPluginManifest(pluginAbs, dir, { exists, readDir, readFile, readJson });
        if (!found) continue;
        manifest = found.manifest;
        manifestVersion = found.version;
      }
      if (!pkg && !manifest) continue;

      const files = inventory(dir, { root, readDir, stat });
      units.push({
        id: `${kind === 'packages' ? 'pkg' : 'plugin'}:${entry.name}`,
        kind: kind === 'packages' ? 'package' : 'plugin',
        dir,
        slug: entry.name,
        name: pkg?.name ?? `(${manifest})`,
        version: pkg?.version ?? manifestVersion,
        private: pkg ? pkg.private === true : true,
        published: pkg ? pkg.private !== true : Boolean(manifest),
        manifest,
        bin: pkg?.bin ?? null,
        filesField: pkg?.files ?? null,
        dependencies: pkg?.dependencies ?? {},
        engines: pkg?.engines ?? null,
        hasTests: ['test', 'cli-test', 'adapter-test'].some((d) => exists(join(pluginAbs, d))),
        fileCount: files.length,
        bytes: files.reduce((n, f) => n + f.bytes, 0),
        files: files.map((f) => f.path),
      });
    }
  }
  return units;
}

// ─── repository probes ───────────────────────────────────────────────────────

/** Output ceiling for an ordinary probe, Node's own default: a git probe this large is a fault. */
export const PROBE_MAX_BUFFER = 1024 * 1024;

export function tryRun(cmd, args, { run = execFileSync, cwd = ROOT, maxBuffer = PROBE_MAX_BUFFER } = {}) {
  try {
    return { ok: true, out: String(run(cmd, args, { cwd, encoding: 'utf8', maxBuffer })).trim() };
  } catch (err) {
    const stderr = String(err?.stderr ?? '').trim();
    const message = String(err?.message ?? err).trim();
    const cutOff = err?.code === 'ENOBUFS' ? message
      : err?.signal ? `killed by ${err.signal}` : '';
    return { ok: false, out: [cutOff, stderr].filter(Boolean).join(': ') || message };
  }
}

/** The newest `vX.Y.Z` tag, which is the default audit baseline. */
export function newestVersionTag({ run = execFileSync, root = ROOT, cwd } = {}) {
  const r = tryRun('git', ['tag', '--sort=-v:refname', '--list', 'v*'], { run, cwd: cwd ?? root });
  if (!r.ok) return null;
  return r.out.split('\n').map((s) => s.trim()).find((s) => /^v\d+\.\d+\.\d+$/.test(s)) ?? null;
}

/** What changed in a unit since the baseline tag. */
export function churnFor(dir, since, { run = execFileSync, root = ROOT, cwd } = {}) {
  if (!since) return { since: null, commits: 0, subjects: [], filesChanged: 0, unconsultable: 'no baseline tag' };
  const effectiveCwd = cwd ?? root;
  const log = tryRun('git', ['log', '--no-merges', '--format=%h %s', `${since}..HEAD`, '--', dir], { run, cwd: effectiveCwd });
  if (!log.ok) return { since, commits: 0, subjects: [], filesChanged: 0, unconsultable: log.out };
  const subjects = log.out ? log.out.split('\n') : [];
  const stat = tryRun('git', ['diff', '--name-only', `${since}..HEAD`, '--', dir], { run, cwd: effectiveCwd });
  const files = stat.ok && stat.out ? stat.out.split('\n') : [];
  return { since, commits: subjects.length, subjects: subjects.slice(0, 25), filesChanged: files.length, files: files.slice(0, 50) };
}

/** How many open issues a single fetch will ask for. */
export const ISSUE_FETCH_LIMIT = 500;

export const ISSUE_FETCH_MAX_BUFFER = ISSUE_FETCH_LIMIT * 65536 * 6 + 8 * 1024 * 1024;

export function fetchIssues({ run = execFileSync, skip = false, root = ROOT, cwd } = {}) {
  if (skip) return { issues: [], unconsultable: 'skipped via --skip-issues', truncated: null };
  const r = tryRun(
    'gh',
    ['issue', 'list', '--state', 'open', '--limit', String(ISSUE_FETCH_LIMIT), '--json', 'number,title,body,labels,url,milestone'],
    { run, cwd: cwd ?? root, maxBuffer: ISSUE_FETCH_MAX_BUFFER }
  );
  if (!r.ok) return { issues: [], unconsultable: `gh issue list failed: ${r.out.slice(0, 400)}`, truncated: null };
  try {
    const parsed = JSON.parse(r.out);
    return {
      issues: parsed.map((i) => ({
        number: i.number,
        title: i.title,
        body: String(i.body ?? '').slice(0, 4000),
        labels: (i.labels ?? []).map((l) => l.name),
        url: i.url,
        milestone: i.milestone?.title ?? null,
      })),
      unconsultable: null,
      truncated: parsed.length >= ISSUE_FETCH_LIMIT ? ISSUE_FETCH_LIMIT : null,
    };
  } catch (err) {
    return { issues: [], unconsultable: `gh issue list returned unparseable JSON: ${err.message}`, truncated: null };
  }
}

/** Every ADLC ticket, indexed by the GitHub issue its body backlinks to. */
export function ticketsByIssueNumber({ root = ROOT, readDir = readdirSync, readFile = readFileSync } = {}) {
  const index = new Map();
  let files;
  try { files = readDir(join(root, '.adlc', 'tickets')); } catch { return index; }
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    let ticket;
    try { ticket = JSON.parse(readFile(join(root, '.adlc', 'tickets', f), 'utf8')); } catch { continue; }
    for (const n of linkedIssueNumbers(ticket.body)) {
      if (!index.has(n)) index.set(n, []);
      index.get(n).push({ id: ticket.id, title: ticket.title, scope: ticket.scope ?? [], completed: ticket.completed === true });
    }
  }
  return index;
}

export async function probes(currentVersion, { root = ROOT, cwd, run = execFileSync, loadRelease = () => import('./release.mjs') } = {}) {
  const out = { unconsultable: [] };
  const effectiveCwd = cwd ?? root;

  const branch = tryRun('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { run, cwd: effectiveCwd });
  const status = tryRun('git', ['status', '--porcelain'], { run, cwd: effectiveCwd });
  const head = tryRun('git', ['rev-parse', 'HEAD'], { run, cwd: effectiveCwd });
  const originMain = tryRun('git', ['rev-parse', 'origin/main'], { run, cwd: effectiveCwd });
  out.git = {
    branch: branch.ok ? branch.out : null,
    clean: status.ok ? status.out === '' : null,
    dirtyPaths: status.ok && status.out ? status.out.split('\n').slice(0, 40) : [],
    head: head.ok ? head.out : null,
    originMain: originMain.ok ? originMain.out : null,
    syncedWithOriginMain: head.ok && originMain.ok ? head.out === originMain.out : null,
  };

  try {
    const rel = await loadRelease();
    const packagesDir = join(root, 'packages');
    const pluginsDir = join(root, 'plugins');
    out.versionDrift = rel.findVersionDrift(currentVersion, { root, packagesDir, pluginsDir });
    out.publishMetadata = rel.findPublishMetadataProblems({ packagesDir, pluginsDir });
    out.hostDiscoveryNearMisses = rel.hostDiscoveryNearMisses({ root, pluginsDir });
    out.publishTargetCount = rel.publishTargets({ packagesDir, pluginsDir }).length;
  } catch (err) {
    out.unconsultable.push(`release.mjs mechanical checks: ${err.message}`);
  }
  return out;
}

function definedEntries(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

export async function collectMain(argv = process.argv.slice(2), deps = {}) {
  const { root = ROOT, readFile = readFileSync, log = console.log } = deps;
  const args = parseArgs(argv);

  const rootPkg = JSON.parse(readFile(join(root, 'package.json'), 'utf8'));
  const currentVersion = rootPkg.version;
  const version = args.version ?? nextMinor(currentVersion);
  const runDeps = { root, ...deps };
  const since = args.since ?? newestVersionTag(runDeps);

  const fsDeps = definedEntries({ root, exists: deps.exists, readDir: deps.readDir, readFile: deps.readFile, stat: deps.stat });
  const allUnits = discoverUnits(fsDeps);
  const units = args.packages
    ? allUnits.filter((u) => {
      const wanted = new Set(args.packages.map((n) => n.replace(/^@adlc\//, '')));
      return wanted.has(u.slug) || wanted.has(u.name) || wanted.has(u.id);
    })
    : allUnits;

  const churn = new Map(units.map((u) => [u.id, churnFor(u.dir, since, runDeps)]));
  const { issues, unconsultable: issuesUnconsultable, truncated: issuesTruncated } = fetchIssues({ ...runDeps, skip: args.skipIssues });
  const routed = routeIssues(issues, allUnits, ticketsByIssueNumber(definedEntries({ root, readDir: deps.readDir, readFile: deps.readFile })));
  const probeResults = await probes(currentVersion, runDeps);

  const doc = assemble({ version, since, units, issues, routed, probeResults, churn, issuesUnconsultable, issuesTruncated });
  doc.currentVersion = currentVersion;
  doc.filtered = Boolean(args.packages);
  log(JSON.stringify(args.workflowArgs ? workflowArgs(doc) : doc, null, 2));
  return 0;
}

function isDirectEntry(metaUrl = import.meta.url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try { return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1); }
  catch { return metaUrl === pathToFileURL(argv1).href; }
}
if (isDirectEntry()) process.exit(await collectMain());
