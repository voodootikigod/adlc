// Workspace discovery, topological publish ordering, internal dep repinning, and publish metadata validation.

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PKGS = join(ROOT, 'packages');
export const PLUGINS = join(ROOT, 'plugins');

const PROVENANCE_REPO = 'github.com/voodootikigod/adlc';

export function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function writeJson(path, value) {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}

export function workspacePackageNames(packagesDir = PKGS) {
  return readdirSync(packagesDir).filter((name) => existsSync(join(packagesDir, name, 'package.json')));
}

export function packagePublishOrder(names) {
  const unique = Array.from(new Set(names)).sort();
  return [
    ...unique.filter((name) => name === 'core'),
    ...unique.filter((name) => name !== 'core' && name !== 'cli'),
    ...unique.filter((name) => name === 'cli'),
  ];
}

function topologicalOrder(targets, deps) {
  const remaining = new Map(targets.map((t) => [t.name, t]));
  const ordered = [];
  while (remaining.size > 0) {
    const ready = [...remaining.keys()]
      .filter((name) => [...(deps.get(name) ?? [])].every((d) => !remaining.has(d)))
      .sort();
    if (ready.length === 0) {
      const stuck = [...remaining.keys()].sort().join(', ');
      throw new Error(`publish order: dependency cycle among ${stuck} — refusing to guess an order`);
    }
    for (const name of ready) {
      ordered.push(remaining.get(name));
      remaining.delete(name);
    }
  }
  return ordered;
}

function internalRuntimeDeps(pkg) {
  const deps = new Set();
  for (const kind of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const name of Object.keys(pkg[kind] ?? {})) {
      if (name.startsWith('@adlc/')) deps.add(name);
    }
  }
  return deps;
}

/**
 * Every non-private publish target in topological runtime dependency order
 * (packages/* first, then non-private plugins/*).
 */
export function publishTargets({ packagesDir = PKGS, pluginsDir = PLUGINS } = {}) {
  const load = (dir) => {
    const pkg = readJson(join(dir, 'package.json'));
    return { dir, name: pkg.name, private: pkg.private === true, deps: internalRuntimeDeps(pkg) };
  };
  const packages = workspacePackageNames(packagesDir)
    .map((name) => load(join(packagesDir, name)))
    .filter((t) => !t.private);
  const plugins = [];
  if (existsSync(pluginsDir)) {
    for (const name of readdirSync(pluginsDir).sort()) {
      if (!existsSync(join(pluginsDir, name, 'package.json'))) continue;
      const t = load(join(pluginsDir, name));
      if (!t.private) plugins.push(t);
    }
  }
  const order = [];
  for (const group of [packages, plugins]) {
    const names = new Set(group.map((t) => t.name));
    const deps = new Map(group.map((t) => [t.name, [...t.deps].filter((d) => names.has(d))]));
    order.push(...topologicalOrder(group, deps));
  }
  return order.map(({ dir, name, private: priv }) => ({ dir, name, private: priv }));
}

export function repinInternalDependencies(pkg, version) {
  const next = structuredClone(pkg);
  for (const dependencyKind of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    if (!next[dependencyKind]) continue;
    for (const name of Object.keys(next[dependencyKind])) {
      if (!name.startsWith('@adlc/')) continue;
      const prev = next[dependencyKind][name];
      const prefix = typeof prev === 'string' && /^[\^~]/.test(prev) ? prev[0] : '';
      next[dependencyKind][name] = prefix + version;
    }
  }
  next.version = version;
  return next;
}

/**
 * Every non-private publish target must carry a repository.url referencing the
 * source repo, publishConfig.access === 'public', and
 * publishConfig.provenance === true, or npm provenance/access validation fails
 * mid-publish.
 */
export function findPublishMetadataProblems({ packagesDir = PKGS, pluginsDir = PLUGINS, checkPublishConfig = true } = {}) {
  const problems = [];
  for (const target of publishTargets({ packagesDir, pluginsDir })) {
    const pkg = readJson(join(target.dir, 'package.json'));
    const repo = pkg.repository;
    const url = repo && typeof repo === 'object' ? repo.url : (typeof repo === 'string' ? repo : undefined);
    if (!url || !String(url).includes(PROVENANCE_REPO)) {
      problems.push(`${target.name}: repository.url is ${JSON.stringify(url ?? null)} — provenance requires it to reference ${PROVENANCE_REPO}`);
    }
    if (checkPublishConfig) {
      if (pkg.publishConfig?.access !== 'public') {
        problems.push(`${target.name}: publishConfig.access is ${JSON.stringify(pkg.publishConfig?.access ?? null)} — public npm publishing requires "public"`);
      }
      if (pkg.publishConfig?.provenance !== true) {
        problems.push(`${target.name}: publishConfig.provenance is ${JSON.stringify(pkg.publishConfig?.provenance ?? null)} — provenance publishing requires true`);
      }
    }
  }
  return problems;
}
