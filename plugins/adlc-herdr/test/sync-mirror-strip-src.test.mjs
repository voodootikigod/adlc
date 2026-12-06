import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { syncMirror } from '../../../scripts/sync-herdr-mirror.mjs';
import { spawnHook } from './helpers/run-hook.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..', '..');

function makeTmp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function collectMjsFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) collectMjsFiles(full, out);
    else if (ent.isFile() && ent.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

test('syncMirror against real monorepo strips lib/src and .github while shipping standalone lib/adlc-state.mjs and bin/show-ticket.mjs', async (t) => {
  const target = makeTmp(t, 'adlc-herdr-mirror-real-');
  mkdirSync(join(target, '.git'));

  syncMirror({ repoRoot: REPO_ROOT, targetDir: target });

  assert.equal(existsSync(join(target, 'lib', 'src')), false, 'lib/src/ must be stripped from public mirror');
  assert.equal(existsSync(join(target, '.github')), false, '.github/ must be stripped from public mirror');
  assert.equal(existsSync(join(target, 'lib', 'adlc-state.mjs')), true, 'compiled lib/adlc-state.mjs must ship');
  assert.equal(existsSync(join(target, 'bin', 'show-ticket.mjs')), true, 'bin/show-ticket.mjs must ship');

  // Zero monorepo-relative `packages/` imports anywhere in mirrored bin/ or lib/
  const mjsFiles = [
    ...collectMjsFiles(join(target, 'bin')),
    ...collectMjsFiles(join(target, 'lib')),
  ];
  assert.ok(mjsFiles.length > 0);
  for (const file of mjsFiles) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(
      text,
      /\.\.\/\.\.\/.*packages\//,
      `mirrored file must not contain monorepo-relative packages/ import: ${file}`,
    );
  }

  // Standalone dynamic import of mirrored lib/adlc-state.mjs works outside monorepo
  const mod = await import(`${pathToFileURL(join(target, 'lib', 'adlc-state.mjs')).href}?t=${Date.now()}`);
  assert.equal(typeof mod.resolveTrustedBinary, 'function');
  assert.equal(typeof mod.scrubHookSecrets, 'function');
  assert.equal(typeof mod.readActiveTicket, 'function');

  // Standalone execution of mirrored bin/show-ticket.mjs succeeds without ERR_MODULE_NOT_FOUND
  const usageRes = spawnHook([join(target, 'bin', 'show-ticket.mjs')], {
    cwd: target,
    timeout: 10_000,
  });
  assert.equal(usageRes.status, 1, 'missing args should print usage and exit 1, not crash on import');
  assert.match(usageRes.stderr, /usage: show-ticket\.mjs/);
  assert.doesNotMatch(usageRes.stderr, /ERR_MODULE_NOT_FOUND/);
});

test('syncMirror strips lib/src and .github in synthetic plugin fixture while retaining runtime artifacts', (t) => {
  const fakeRepo = makeTmp(t, 'adlc-herdr-mirror-src-');
  const target = makeTmp(t, 'adlc-herdr-mirror-dst-');
  const pluginDir = join(fakeRepo, 'plugins', 'adlc-herdr');
  mkdirSync(join(pluginDir, 'lib', 'src'), { recursive: true });
  mkdirSync(join(pluginDir, '.github', 'workflows'), { recursive: true });
  mkdirSync(join(target, '.git'));

  writeFileSync(join(fakeRepo, 'LICENSE'), 'MIT\n');
  writeFileSync(join(pluginDir, 'README.md'), '# adlc-herdr\n');
  writeFileSync(join(pluginDir, 'herdr-plugin.toml'), 'name = "adlc"\n');
  writeFileSync(join(pluginDir, 'lib', 'adlc-state.mjs'), 'export const ok = true;\n');
  writeFileSync(join(pluginDir, 'lib', 'src', 'broken.mjs'), "import { x } from '../../../../packages/core/index.mjs';\n");
  writeFileSync(join(pluginDir, '.github', 'workflows', 'ci.yml'), 'name: nope\n');

  syncMirror({ repoRoot: fakeRepo, targetDir: target });

  assert.equal(existsSync(join(target, 'lib', 'src')), false);
  assert.equal(existsSync(join(target, '.github')), false);
  assert.equal(existsSync(join(target, 'lib', 'adlc-state.mjs')), true);
  assert.equal(existsSync(join(target, 'herdr-plugin.toml')), true);
});
