#!/usr/bin/env node
// Lockstep release for the @adlc suite.
//
//   node scripts/release.mjs <version>            # set version on all packages (no publish)
//   node scripts/release.mjs <version> --publish  # set version, then publish core-first
//
// Governing decision: docs/adr/0011-release-gates-validate-the-artifact.md.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildCursorMcp as defaultBuildCursorMcp } from './build-cursor-mcp.mjs';
import {
  ROOT,
  PKGS,
  PLUGINS,
  readJson,
  writeJson,
  workspacePackageNames,
  packagePublishOrder,
  publishTargets,
  repinInternalDependencies,
  findPublishMetadataProblems,
} from './lib/release-order.mjs';
import {
  versionedPackageJsonPaths,
  hostPluginManifestPaths,
  hostTomlManifestPaths,
  writeTomlManifestVersion,
  hostDiscoveryNearMisses,
  hostMarketplacePaths,
  findVersionDrift,
} from './lib/release-manifests.mjs';
import {
  normalizeNpmPackEntry,
  packedFilePaths,
  defaultPackImpl,
  findPackagingProblems,
} from './lib/release-packaging.mjs';

export {
  packagePublishOrder,
  publishTargets,
  repinInternalDependencies,
  findPublishMetadataProblems,
  versionedPackageJsonPaths,
  hostPluginManifestPaths,
  hostTomlManifestPaths,
  hostDiscoveryNearMisses,
  hostMarketplacePaths,
  findVersionDrift,
  normalizeNpmPackEntry,
  packedFilePaths,
  findPackagingProblems,
};

/**
 * Prefer the npm executable installed alongside the running Node binary so
 * release subprocesses match the pinned toolchain instead of an unrelated PATH entry.
 */
export function resolveNpmBin({
  execPath = process.execPath,
  platform = process.platform,
  existsSyncImpl = existsSync,
} = {}) {
  const candidate = join(dirname(execPath), platform === 'win32' ? 'npm.cmd' : 'npm');
  return existsSyncImpl(candidate) ? candidate : 'npm';
}

export function defaultRegenerateLockfile(root, { run = execFileSync, npmBin = resolveNpmBin() } = {}) {
  run(npmBin, ['install', '--package-lock-only', '--ignore-scripts'], { cwd: root, stdio: 'inherit' });
}

export function defaultPublishImpl(dir, _name, { run = execFileSync, npmBin = resolveNpmBin() } = {}) {
  run(npmBin, ['publish', '--provenance'], { cwd: dir, stdio: 'inherit' });
}

export function defaultViewRunner(name, version, { run = spawnSync, npmBin = resolveNpmBin() } = {}) {
  return run(npmBin, ['view', `${name}@${version}`, 'version'], { encoding: 'utf8' });
}

export function defaultIsPublished(name, version, runView = defaultViewRunner) {
  const result = runView(name, version);
  return result.status === 0 && result.stdout.trim() === version;
}

export function releaseMain(
  argv = process.argv.slice(2),
  {
    root = ROOT,
    packagesDir = PKGS,
    pluginsDir = PLUGINS,
    regenerateLockfile = defaultRegenerateLockfile,
    publishImpl = defaultPublishImpl,
    packImpl = defaultPackImpl,
    isPublished = defaultIsPublished,
    cursorMcpBuilder = defaultBuildCursorMcp,
  } = {}
) {
  const version = argv[0];
  const publish = argv.includes('--publish');

  if (!version || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
    console.error('usage: release.mjs <semver> [--publish]');
    return 1;
  }

  // 0. PREFLIGHT — before a single file is written.
  const nearMisses = hostDiscoveryNearMisses({ root, pluginsDir });
  for (const jsonPath of [...hostMarketplacePaths(root), join(root, 'package.json')]) {
    try {
      readJson(jsonPath);
    } catch (err) {
      nearMisses.push(`${jsonPath}: not valid JSON (${err.message}) — the bump would abort mid-write`);
    }
  }
  if (nearMisses.length > 0) {
    console.error(
      `release preflight failed — aborting before any file is modified:\n  ${nearMisses.join('\n  ')}`
    );
    return 1;
  }

  const order = packagePublishOrder(workspacePackageNames(packagesDir));

  // 1. Set version everywhere and repin every internal @adlc/* dependency to match.
  for (const name of order) {
    const pj = join(packagesDir, name, 'package.json');
    const pkg = repinInternalDependencies(readJson(pj), version);
    writeJson(pj, pkg);
    console.log(`set ${pkg.name}@${version}`);
  }

  if (existsSync(pluginsDir)) {
    for (const name of readdirSync(pluginsDir)) {
      const pj = join(pluginsDir, name, 'package.json');
      if (!existsSync(pj)) continue;
      const pkg = repinInternalDependencies(readJson(pj), version);
      writeJson(pj, pkg);
      console.log(`set ${pkg.name}@${version} (plugin)`);
    }
    for (const manifest of hostPluginManifestPaths(pluginsDir)) {
      const plugin = readJson(manifest);
      plugin.version = version;
      writeJson(manifest, plugin);
      console.log(`set ${plugin.name}@${version} (host manifest: ${manifest.slice(root.length + 1)})`);
    }
    for (const manifest of hostTomlManifestPaths(pluginsDir)) {
      writeTomlManifestVersion(manifest, version);
      console.log(`set ${manifest.slice(root.length + 1)}@${version} (host manifest)`);
    }
  }

  for (const marketplacePath of hostMarketplacePaths(root)) {
    const marketplace = readJson(marketplacePath);
    if (marketplace.metadata && 'version' in marketplace.metadata) {
      marketplace.metadata.version = version;
    }
    for (const entry of marketplace.plugins ?? []) {
      if ('version' in entry) entry.version = version;
    }
    writeJson(marketplacePath, marketplace);
    console.log(`set ${marketplacePath.slice(root.length + 1)}@${version} (marketplace)`);
  }

  const rootPj = join(root, 'package.json');
  const rootPkg = readJson(rootPj);
  rootPkg.version = version;
  writeJson(rootPj, rootPkg);
  console.log(`set ${rootPkg.name}@${version} (root)`);

  // 2. Regenerate lockfile and Cursor MCP artifacts.
  regenerateLockfile(root);
  console.log('regenerated package-lock.json');

  const cursorWrapperSource = join(pluginsDir, 'adlc-cursor', 'bin', 'adlc-mcp-wrapper.mjs');
  if (existsSync(cursorWrapperSource)) {
    try {
      cursorMcpBuilder({ root, write: true });
      console.log('regenerated Cursor MCP metadata and bundle');
    } catch (err) {
      console.error(`Cursor MCP build failed — aborting before drift/publish checks: ${err.message}`);
      return 1;
    }
  } else if (root === ROOT) {
    console.error(`Cursor MCP build source missing — refusing production release: ${cursorWrapperSource}`);
    return 1;
  }

  // 3. Fail closed on residual version drift.
  const drift = findVersionDrift(version, { root, packagesDir, pluginsDir });
  if (drift.length > 0) {
    console.error(`version drift after bump — aborting:\n  ${drift.join('\n  ')}`);
    return 1;
  }

  // 4. Fail closed on missing publish provenance metadata (publishConfig is enforced when publishing).
  const metadataProblems = findPublishMetadataProblems({ packagesDir, pluginsDir, checkPublishConfig: publish });
  if (metadataProblems.length > 0) {
    console.error(`publish metadata invalid — aborting (npm provenance would 422 mid-publish):\n  ${metadataProblems.join('\n  ')}`);
    return 1;
  }

  // 5. Fail closed if any tarball omits an imported file or declared entrypoint.
  const packaging = findPackagingProblems({ packagesDir, pluginsDir, packImpl });
  if (packaging.problems.length > 0) {
    console.error(
      `packaging incomplete — aborting (the published package would fail on import):\n  ${packaging.problems.join('\n  ')}\n` +
        `  note: static imports, literal import()/require() are checked; a COMPUTED specifier is not decidable here.`
    );
    return 1;
  }
  if (packaging.unconsultable.length > 0) {
    const detail = packaging.unconsultable.map((u) => `${u.name}: ${u.reason}`).join('\n  ');
    if (publish) {
      console.error(
        `packaging UNVERIFIED for ${packaging.unconsultable.length} package(s) — aborting before publish:\n  ${detail}\n` +
          `  npm pack failed in a directory npm publish is about to run in. Fix npm access and re-run.`
      );
      return 1;
    }
    console.warn(
      `warning: packaging could not be verified for ${packaging.unconsultable.length} package(s):\n  ${detail}\n` +
        `  the bump continues (nothing is published), but --publish will refuse until this is resolved.`
    );
  }

  if (!publish) {
    console.log(`\nversions set to ${version} (no publish). Commit, tag v${version}, push.`);
    return 0;
  }

  for (const target of publishTargets({ packagesDir, pluginsDir })) {
    if (isPublished(target.name, version)) {
      console.log(`\nskipping ${target.name}@${version} — already published`);
      continue;
    }
    console.log(`\npublishing ${target.name}@${version} ...`);
    publishImpl(target.dir, target.name);
  }
  console.log(`\npublished @adlc suite @ ${version}`);
  return 0;
}

function isDirectEntry(metaUrl = import.meta.url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try { return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1); }
  catch { return metaUrl === pathToFileURL(argv1).href; }
}

if (isDirectEntry()) {
  process.exit(releaseMain());
}
