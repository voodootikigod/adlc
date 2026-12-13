import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import {
  findVersionDrift,
  hostDiscoveryNearMisses,
  hostMarketplacePaths,
  hostPluginManifestPaths,
  hostTomlManifestPaths,
  versionedPackageJsonPaths,
  writeTomlManifestVersion,
} from '../lib/release-manifests.mjs';

test('discovers package, flat/nested plugin JSON, TOML, and marketplace manifests and detects drift + near misses', (t) => {
  const root = tmp(t, 'adlc-release-manifests-');
  const pkgs = join(root, 'packages');
  const plugins = join(root, 'plugins');

  mkdirSync(join(pkgs, 'core'), { recursive: true });
  mkdirSync(join(plugins, 'flat-p'), { recursive: true });
  mkdirSync(join(plugins, 'nested-p/.claude-plugin'), { recursive: true });
  mkdirSync(join(plugins, 'toml-p'), { recursive: true });
  mkdirSync(join(root, '.claude-plugin'), { recursive: true });
  mkdirSync(join(root, '.github/plugin'), { recursive: true });

  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@adlc/root', version: '1.0.0' }));
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ name: '@adlc/root', version: '1.0.0' }));
  writeFileSync(join(pkgs, 'core/package.json'), JSON.stringify({ name: '@adlc/core', version: '1.0.0' }));
  writeFileSync(join(plugins, 'flat-p/plugin.json'), JSON.stringify({ name: 'flat-p', version: '1.0.0' }));
  writeFileSync(join(plugins, 'nested-p/.claude-plugin/plugin.json'), JSON.stringify({ name: 'nested-p', version: '1.0.0' }));
  writeFileSync(join(plugins, 'toml-p/herdr-plugin.toml'), 'name = "adlc"\nversion = "1.0.0"\n');
  writeFileSync(join(root, '.claude-plugin/marketplace.json'), JSON.stringify({ metadata: { version: '1.0.0' }, plugins: [{ name: 'adlc', version: '1.0.0' }] }));
  writeFileSync(join(root, '.github/plugin/marketplace.json'), JSON.stringify({ plugins: [{ name: 'adlc', version: '1.0.0' }] }));

  assert.equal(versionedPackageJsonPaths({ packagesDir: pkgs, pluginsDir: plugins }).length, 1);
  assert.equal(hostPluginManifestPaths(plugins).length, 2);
  assert.equal(hostTomlManifestPaths(plugins).length, 1);
  assert.equal(hostMarketplacePaths(root).length, 2);
  assert.deepEqual(hostDiscoveryNearMisses({ root, pluginsDir: plugins }), []);
  assert.deepEqual(findVersionDrift('1.0.0', { root, packagesDir: pkgs, pluginsDir: plugins }), []);

  writeTomlManifestVersion(join(plugins, 'toml-p/herdr-plugin.toml'), '1.1.0');
  assert.match(readFileSync(join(plugins, 'toml-p/herdr-plugin.toml'), 'utf8'), /version = "1\.1\.0"/);
  const drift = findVersionDrift('1.0.0', { root, packagesDir: pkgs, pluginsDir: plugins });
  assert.equal(drift.length, 1);
  assert.match(drift[0], /herdr-plugin\.toml/);

  // Near-miss directory and bad nested/flat manifests are caught.
  mkdirSync(join(plugins, 'bad-dir/.Bad_plugin'), { recursive: true });
  writeFileSync(join(plugins, 'bad-dir/.Bad_plugin/plugin.json'), '{}');
  mkdirSync(join(plugins, 'bad-flat'), { recursive: true });
  writeFileSync(join(plugins, 'bad-flat/plugin.json'), '{not-json');
  const misses = hostDiscoveryNearMisses({ root, pluginsDir: plugins });
  assert.equal(misses.length, 2);
});
