// Host plugin/marketplace manifest discovery, near-miss detection, and version-drift checking.

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, PKGS, PLUGINS, readJson } from './release-order.mjs';

const HOST_PLUGIN_DIR = /^\.[a-z0-9-]+-plugin$/;
const TOML_MANIFEST_SUFFIX = '-plugin.toml';
const TOML_VERSION_LINE = /^version\s*=\s*"([^"\r\n]+)"$/m;
const FIXED_MARKETPLACE_PATHS = [join('.github', 'plugin', 'marketplace.json')];

export function versionedPackageJsonPaths({ packagesDir = PKGS, pluginsDir = PLUGINS } = {}) {
  const paths = [];
  for (const base of [packagesDir, pluginsDir]) {
    if (!existsSync(base)) continue;
    for (const name of readdirSync(base)) {
      const pj = join(base, name, 'package.json');
      if (existsSync(pj)) paths.push(pj);
    }
  }
  return paths;
}

function manifestState(manifestPath) {
  let parsed;
  try {
    parsed = readJson(manifestPath);
  } catch {
    return 'unparseable';
  }
  return typeof parsed?.version === 'string' ? 'versioned' : 'unversioned';
}

function declaresVersion(manifestPath) {
  return manifestState(manifestPath) === 'versioned';
}

export function hostPluginManifestPaths(pluginsDir = PLUGINS) {
  if (!existsSync(pluginsDir)) return [];
  const paths = [];
  for (const name of readdirSync(pluginsDir).sort()) {
    if (name === 'node_modules') continue;
    const dir = join(pluginsDir, name);
    const flat = join(dir, 'plugin.json');
    if (existsSync(flat) && declaresVersion(flat)) paths.push(flat);
    let entries;
    try {
      entries = readdirSync(dir).sort();
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry === 'node_modules' || !HOST_PLUGIN_DIR.test(entry)) continue;
      const nested = join(dir, entry, 'plugin.json');
      if (existsSync(nested) && declaresVersion(nested)) paths.push(nested);
    }
  }
  return paths;
}

function isTomlHostManifestName(entry) {
  return entry.endsWith(TOML_MANIFEST_SUFFIX) && entry.length > TOML_MANIFEST_SUFFIX.length && !entry.startsWith('.');
}

function tomlManifestVersion(manifestPath) {
  let text;
  try {
    text = readFileSync(manifestPath, 'utf8');
  } catch {
    return null;
  }
  const match = text.match(TOML_VERSION_LINE);
  return match ? match[1] : null;
}

export function writeTomlManifestVersion(manifestPath, version) {
  const text = readFileSync(manifestPath, 'utf8');
  writeFileSync(manifestPath, text.replace(TOML_VERSION_LINE, () => `version = "${version}"`));
}

export function hostTomlManifestPaths(pluginsDir = PLUGINS) {
  if (!existsSync(pluginsDir)) return [];
  const paths = [];
  for (const name of readdirSync(pluginsDir).sort()) {
    if (name === 'node_modules') continue;
    const dir = join(pluginsDir, name);
    let entries;
    try {
      entries = readdirSync(dir).sort();
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!isTomlHostManifestName(entry)) continue;
      const candidate = join(dir, entry);
      if (tomlManifestVersion(candidate) !== null) paths.push(candidate);
    }
  }
  return paths;
}

export function hostDiscoveryNearMisses({ root = ROOT, pluginsDir = PLUGINS } = {}) {
  const misses = [];
  const dotted = (entry) => entry.startsWith('.') && !HOST_PLUGIN_DIR.test(entry);
  const scan = (dir, filename, label) => {
    let entries;
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry === '.git' || entry === '.worktrees' || entry === 'node_modules') continue;
      if (!dotted(entry)) continue;
      const candidate = join(dir, entry, filename);
      if (!existsSync(candidate)) continue;
      misses.push(
        `${candidate}: directory "${entry}" holds a ${filename} but does not match ${HOST_PLUGIN_DIR} — ` +
          `it would be invisible to BOTH the bump and the drift gate (${label}). ` +
          `Rename it to .<host>-plugin, or widen HOST_PLUGIN_DIR deliberately.`
      );
    }
  };
  scan(root, 'marketplace.json', 'root marketplace');
  if (existsSync(pluginsDir)) {
    for (const name of readdirSync(pluginsDir).sort()) {
      if (name === 'node_modules') continue;
      scan(join(pluginsDir, name), 'plugin.json', 'plugin manifest');
      const dir = join(pluginsDir, name);
      const flatManifest = join(dir, 'plugin.json');
      if (existsSync(flatManifest) && manifestState(flatManifest) === 'unparseable') {
        misses.push(
          `${flatManifest}: flat host manifest is not valid JSON — ` +
            `it is invisible to BOTH the bump and the drift gate.`
        );
      }
      let entries;
      try {
        entries = readdirSync(dir).sort();
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!HOST_PLUGIN_DIR.test(entry)) continue;
        const manifest = join(dir, entry, 'plugin.json');
        if (!existsSync(manifest) || declaresVersion(manifest)) continue;
        misses.push(
          `${manifest}: host manifest has no string "version" field (or does not parse) — ` +
            `it is invisible to BOTH the bump and the drift gate.`
        );
      }
      for (const entry of entries) {
        if (!isTomlHostManifestName(entry)) continue;
        const manifest = join(dir, entry);
        if (tomlManifestVersion(manifest) !== null) continue;
        misses.push(
          `${manifest}: TOML host manifest has no string "version" field (or cannot be read) — ` +
            `it is invisible to BOTH the bump and the drift gate.`
        );
      }
    }
  }
  return misses;
}

export function hostMarketplacePaths(root = ROOT) {
  if (!existsSync(root)) return [];
  const dotted = readdirSync(root)
    .sort()
    .filter((entry) => HOST_PLUGIN_DIR.test(entry))
    .map((entry) => join(root, entry, 'marketplace.json'));
  const fixed = FIXED_MARKETPLACE_PATHS.map((rel) => join(root, rel));
  return [...dotted, ...fixed].filter((p) => existsSync(p));
}

export function findVersionDrift(version, { root = ROOT, packagesDir = PKGS, pluginsDir = PLUGINS } = {}) {
  const problems = [];
  for (const pj of versionedPackageJsonPaths({ packagesDir, pluginsDir })) {
    const v = readJson(pj).version;
    if (v !== version) problems.push(`${pj}: ${v} != ${version}`);
  }
  for (const manifest of hostPluginManifestPaths(pluginsDir)) {
    const v = readJson(manifest).version;
    if (v !== version) problems.push(`${manifest}: ${v} != ${version}`);
  }
  for (const manifest of hostTomlManifestPaths(pluginsDir)) {
    const v = tomlManifestVersion(manifest);
    if (v !== version) problems.push(`${manifest}: ${v} != ${version}`);
  }
  for (const marketplacePath of hostMarketplacePaths(root)) {
    const marketplace = readJson(marketplacePath);
    if (marketplace.metadata && 'version' in marketplace.metadata && marketplace.metadata.version !== version) {
      problems.push(`${marketplacePath} metadata.version: ${marketplace.metadata.version} != ${version}`);
    }
    for (const entry of marketplace.plugins ?? []) {
      if ('version' in entry && entry.version !== version) {
        problems.push(`${marketplacePath} plugin ${entry.name}: ${entry.version} != ${version}`);
      }
    }
  }
  const rootV = readJson(join(root, 'package.json')).version;
  if (rootV !== version) problems.push(`${join(root, 'package.json')}: ${rootV} != ${version}`);
  const lockPath = join(root, 'package-lock.json');
  if (existsSync(lockPath)) {
    const lockV = readJson(lockPath).version;
    if (lockV !== version) problems.push(`${lockPath}: ${lockV} != ${version}`);
  }
  return problems;
}
