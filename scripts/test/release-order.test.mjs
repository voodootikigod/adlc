import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '@adlc/core/test-kit';
import {
  findPublishMetadataProblems,
  packagePublishOrder,
  publishTargets,
  readJson,
  repinInternalDependencies,
  workspacePackageNames,
  writeJson,
} from '../lib/release-order.mjs';

const REPO = { type: 'git', url: 'git+https://github.com/voodootikigod/adlc.git' };

test('packagePublishOrder places core first and cli last with sorted middle', () => {
  assert.deepEqual(
    packagePublishOrder(['z', 'cli', 'core', 'a', 'core']),
    ['core', 'a', 'z', 'cli']
  );
});

test('repinInternalDependencies preserves ^/~ ranges and ignores external packages', () => {
  const repinned = repinInternalDependencies(
    {
      name: '@adlc/sample',
      version: '1.0.0',
      dependencies: { '@adlc/core': '1.0.0', '@adlc/tickets': '^1.0.0', external: '^2.0.0' },
      peerDependencies: { '@adlc/cli': '~1.0.0' },
    },
    '2.3.4'
  );
  assert.equal(repinned.version, '2.3.4');
  assert.equal(repinned.dependencies['@adlc/core'], '2.3.4');
  assert.equal(repinned.dependencies['@adlc/tickets'], '^2.3.4');
  assert.equal(repinned.dependencies.external, '^2.0.0');
  assert.equal(repinned.peerDependencies['@adlc/cli'], '~2.3.4');
});

test('publishTargets sorts packages topologically before plugins, rejects cycles, and checks provenance metadata', (t) => {
  const dir = tmp(t, 'adlc-release-order-');
  const pkgs = join(dir, 'packages');
  const plugins = join(dir, 'plugins');
  mkdirSync(join(pkgs, 'tickets'), { recursive: true });
  mkdirSync(join(pkgs, 'core'), { recursive: true });
  mkdirSync(join(pkgs, 'priv'), { recursive: true });
  mkdirSync(join(plugins, 'pi'), { recursive: true });

  const PUBLISH_CONFIG = { access: 'public', provenance: true };
  writeJson(join(pkgs, 'tickets/package.json'), { name: '@adlc/tickets', version: '1.0.0', repository: REPO, publishConfig: PUBLISH_CONFIG });
  writeJson(join(pkgs, 'core/package.json'), { name: '@adlc/core', version: '1.0.0', dependencies: { '@adlc/tickets': '1.0.0' }, repository: REPO, publishConfig: PUBLISH_CONFIG });
  writeJson(join(pkgs, 'priv/package.json'), { name: '@adlc/priv', version: '1.0.0', private: true });
  writeJson(join(plugins, 'pi/package.json'), { name: '@adlc/pi', version: '1.0.0', dependencies: { '@adlc/core': '^1.0.0' }, publishConfig: PUBLISH_CONFIG });

  assert.deepEqual(workspacePackageNames(pkgs).sort(), ['core', 'priv', 'tickets']);
  const targets = publishTargets({ packagesDir: pkgs, pluginsDir: plugins });
  assert.deepEqual(targets.map((x) => x.name), ['@adlc/tickets', '@adlc/core', '@adlc/pi']);
  assert.equal(readJson(join(pkgs, 'core/package.json')).name, '@adlc/core');

  const metaProblems = findPublishMetadataProblems({ packagesDir: pkgs, pluginsDir: plugins });
  assert.equal(metaProblems.length, 1);
  assert.match(metaProblems[0], /@adlc\/pi/);

  writeJson(join(plugins, 'pi/package.json'), { name: '@adlc/pi', version: '1.0.0', repository: REPO, publishConfig: { access: 'restricted', provenance: false } });
  const publishConfigProblems = findPublishMetadataProblems({ packagesDir: pkgs, pluginsDir: plugins });
  assert.equal(publishConfigProblems.length, 2);
  assert.match(publishConfigProblems[0], /publishConfig\.access is "restricted"/);
  assert.match(publishConfigProblems[1], /publishConfig\.provenance is false/);
  assert.deepEqual(findPublishMetadataProblems({ packagesDir: pkgs, pluginsDir: plugins, checkPublishConfig: false }), []);

  writeJson(join(plugins, 'pi/package.json'), { name: '@adlc/pi', version: '1.0.0', repository: REPO });
  const missingPublishConfig = findPublishMetadataProblems({ packagesDir: pkgs, pluginsDir: plugins });
  assert.equal(missingPublishConfig.length, 2);
  assert.match(missingPublishConfig[0], /publishConfig\.access is null/);
  assert.match(missingPublishConfig[1], /publishConfig\.provenance is null/);

  // Dependency cycle must throw fail-closed.
  writeFileSync(
    join(pkgs, 'tickets/package.json'),
    JSON.stringify({ name: '@adlc/tickets', version: '1.0.0', dependencies: { '@adlc/core': '1.0.0' } })
  );
  assert.throws(() => publishTargets({ packagesDir: pkgs, pluginsDir: plugins }), /dependency cycle/);
});
