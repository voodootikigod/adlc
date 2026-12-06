// packaging.test.mjs — release-readiness (T37 AC1/AC2/AC4).
//
// AC1/AC2 prove @adlc/cursor publishes only its runtime surface (never
// test/) and carries the fields the lockstep release requires. AC4 proves the
// packed tarball is self-sufficient and its bin entry runs standalone — pack a
// REAL tarball, extract it OUTSIDE the repo tree, resolve its one external
// dependency (@adlc/core) via a workspace symlink (what a real `npm install`
// produces, without hitting the network in CI), and run the scaffold against a
// fresh temp target repo. If anything outside the `files` allowlist were needed
// at runtime, this fails with a module-not-found error that `npm pack
// --dry-run` alone cannot catch.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { spawnHook } from './helpers/run-hook.mjs';
import { cpSync, existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { version as loadedEsbuildVersion } from 'esbuild';
import { MCP_BUILD_METADATA } from '../lib/mcp-build-metadata.mjs';
import { buildCursorMcp } from '../../../scripts/build-cursor-mcp.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = resolve(here, '..');
const repoRoot = resolve(here, '..', '..', '..');
const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const rootPkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));

// --- AC1: package.json field contract -------------------------------------

test('AC1: package.json is publishable (not private, licensed, sourced)', () => {
  assert.notEqual(pkg.private, true, 'package must not be private');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.repository?.directory, 'plugins/adlc-cursor');
  assert.match(pkg.repository?.url ?? '', /github\.com\/voodootikigod\/adlc/);
  assert.ok(pkg.homepage, 'homepage required');
  assert.ok(pkg.bugs, 'bugs required');
  assert.ok(pkg.author, 'author required');
  assert.ok(Array.isArray(pkg.keywords) && pkg.keywords.includes('cursor'), 'keywords must include "cursor"');
});

test('AC1: package.json bin maps both adlc-cursor and adlc-cursor-scaffold', () => {
  assert.equal(pkg.bin?.['adlc-cursor'], 'lib/scaffold-cli.mjs');
  assert.equal(pkg.bin?.['adlc-cursor-scaffold'], 'lib/scaffold-cli.mjs');
});


test('AC1: Cursor plugin manifest locksteps package version (T47)', () => {
  const manifestPath = join(pkgDir, '.cursor-plugin', 'plugin.json');
  assert.ok(existsSync(manifestPath), '.cursor-plugin/plugin.json must exist');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.name, 'adlc-cursor');
  assert.equal(manifest.displayName, 'ADLC for Cursor');
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.commands, './command/');
  assert.equal(manifest.hooks, './hooks/hooks.json');
  assert.equal(manifest.skills, './skills/');
  assert.equal(manifest.rules, './rules/');
  assert.equal(manifest.mcpServers, './mcp.json');
  assert.equal(manifest.logo, 'assets/logo.png');
  assert.ok(existsSync(join(pkgDir, 'assets', 'logo.png')), 'assets/logo.png must exist');
  assert.ok(existsSync(join(pkgDir, 'assets', 'logo.svg')), 'assets/logo.svg must exist');
  assert.match(manifest.description, /Cursor/i);
  assert.doesNotMatch(manifest.description, /Claude Code/i);
});

test('AC7/T65: mcp.json launches the Roots proxy wrapper, not raw adlc mcp-server', () => {
  const mcpPath = join(pkgDir, 'mcp.json');
  assert.ok(existsSync(mcpPath), 'mcp.json must exist');
  const mcp = JSON.parse(readFileSync(mcpPath, 'utf8'));
  const adlc = mcp.mcpServers?.adlc;
  assert.ok(adlc, 'mcpServers.adlc required');
  assert.equal(adlc.command, 'node');
  const bundleArg = adlc.args?.find((arg) => /adlc-mcp-wrapper\.bundle\.mjs$/.test(String(arg)));
  assert.ok(bundleArg?.includes('${CURSOR_PLUGIN_ROOT}'), 'bundle path must be plugin-root anchored');
  assert.ok(adlc.cwd?.includes('${CURSOR_PLUGIN_ROOT}'), 'cwd must be plugin-root anchored');
  assert.doesNotMatch(JSON.stringify(adlc), /"command"\s*:\s*"adlc"|"mcp-server"/, 'must not wire raw mcp-server');
  assert.ok(existsSync(join(pkgDir, 'bin', 'adlc-mcp-wrapper.mjs')));
  assert.ok(existsSync(join(pkgDir, 'bin', 'adlc-mcp-wrapper.bundle.mjs')));
  assert.equal(pkg.cursor?.mcpServers, './mcp.json');
});

test('AC7/T65: bundle metadata locksteps plugin, bundled packages, and esbuild', () => {
  const expectedDependencies = {};
  for (const name of ['core', 'tickets']) {
    const packageJson = JSON.parse(readFileSync(join(repoRoot, 'packages', name, 'package.json'), 'utf8'));
    const packageName = `@adlc/${name}`;
    assert.equal(packageJson.version, pkg.version, `${packageName} must lockstep the Cursor plugin`);
    assert.equal(pkg.dependencies[packageName], `^${packageJson.version}`);
    expectedDependencies[packageName] = packageJson.version;
  }
  assert.deepEqual(MCP_BUILD_METADATA.bundledDependencies, expectedDependencies);
  assert.equal(MCP_BUILD_METADATA.pluginVersion, pkg.version);
  assert.equal(rootPkg.devDependencies.esbuild, loadedEsbuildVersion, 'esbuild must be pinned exactly');
  assert.equal(MCP_BUILD_METADATA.esbuildVersion, loadedEsbuildVersion);
});

test('AC1: @adlc/* runtime deps stay in dependencies (installed under --omit=dev)', () => {
  for (const name of ['@adlc/core', '@adlc/build-gate', '@adlc/flail-detector']) {
    assert.ok(pkg.dependencies?.[name], `${name} must be a runtime dependency`);
  }
});

// P5 finding 1 (release-blocking): scripts/release.mjs:136 runs
// `npm publish --provenance` with NO --access flag — it relies on every
// package declaring publishConfig.access=public (release.mjs's own header
// comment states this invariant). A scoped @adlc/* package with no
// publishConfig defaults to RESTRICTED access, and --provenance on a
// restricted-defaulting scoped package fails at actual publish time — exactly
// the failure this package's private:true removal would otherwise walk into,
// landing AFTER packages/* already published (a partial-release repeat of the
// T30 incident). Mirror @adlc/pi / @adlc/opencode exactly.
test('AC1: publishConfig grants public access + provenance (release.mjs relies on this, not --access)', () => {
  assert.deepEqual(pkg.publishConfig, { access: 'public', provenance: true });
});

test('AC1 (real subprocess): npm publish --dry-run reports PUBLIC access, never "default access"', () => {
  // Dry-run against a throwaway, never-published version. npm aborts a dry-run for
  // an ALREADY-published version before printing the access line ("cannot publish
  // over the previously published versions: X"), which would flip this assertion red
  // the moment the current version ships. Bumping to an unpublishable-high version
  // keeps the public-access check deterministic regardless of what is live on the
  // registry.
  //
  // The bump happens in a COPY outside the repo, never in the working tree. This
  // test previously rewrote the real plugins/adlc-cursor/package.json and
  // restored it in a finally. `node --test` runs this file in PARALLEL with its
  // siblings, and any sibling importing a module from this package makes Node
  // read this package.json to resolve the module scope. A read landing inside
  // either non-atomic writeFileSync window sees a truncated file and throws
  // ERR_INVALID_PACKAGE_CONFIG ("Unexpected end of JSON input") — surfacing as a
  // failure in an unrelated test file, on a random CI matrix leg, with nothing
  // wrong in the committed tree. Staging the mutation in a temp directory removes
  // the shared mutable state rather than narrowing the window.
  const stage = mkdtempSync(join(tmpdir(), 'adlc-cursor-publish-'));
  let out;
  try {
    // node_modules is excluded: it is irrelevant to publish resolution, may hold
    // workspace symlinks that do not survive a copy, and is large.
    cpSync(pkgDir, stage, {
      recursive: true,
      filter: (src) => !src.split(sep).includes('node_modules'),
    });
    writeFileSync(join(stage, 'package.json'), `${JSON.stringify({ ...pkg, version: '999.999.999' }, null, 2)}\n`);
    const res = spawnSync('npm', ['publish', '--dry-run'], { cwd: stage, encoding: 'utf8', timeout: 60_000 });
    out = `${res.stdout ?? ''}${res.stderr ?? ''}`;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  assert.match(out, /with tag latest and public access/, `expected real npm to report public access:\n${out}`);
  assert.ok(!/default access/.test(out), `npm reported "default access" (restricted) — publishConfig is missing or wrong:\n${out}`);
});

// --- AC2: files allowlist + real npm pack ----------------------------------

test('AC2: official dry-run builder matches committed metadata and bundle', () => {
  const metadataPath = join(pkgDir, 'lib', 'mcp-build-metadata.mjs');
  const bundlePath = join(pkgDir, 'bin', 'adlc-mcp-wrapper.bundle.mjs');
  const before = [statSync(metadataPath).mtimeMs, statSync(bundlePath).mtimeMs];
  const generated = buildCursorMcp({ root: repoRoot, write: false });
  assert.deepEqual([statSync(metadataPath).mtimeMs, statSync(bundlePath).mtimeMs], before,
    'dry-run builder must not write generated files');
  assert.deepEqual(readFileSync(metadataPath), generated.metadata,
    'stale MCP build metadata; run npm run build:cursor-mcp');
  assert.deepEqual(
    readFileSync(bundlePath),
    generated.bundle,
    `stale MCP bundle (expected esbuild ${rootPkg.devDependencies.esbuild}, actual ${loadedEsbuildVersion}); `
      + 'run npm install, then npm run build:cursor-mcp',
  );
  for (const [relPath, expectedContents] of Object.entries(generated.hookBundles)) {
    assert.deepEqual(
      readFileSync(join(repoRoot, relPath)),
      expectedContents,
      `stale Cursor hook bundle ${relPath}; run npm run build:cursor-mcp`,
    );
  }
});

test('AC2: files allowlist ships the runtime surface and never test/', () => {
  const files = pkg.files ?? [];
  for (const entry of ['agents/', 'bin/', 'command/', 'constants.mjs', 'hooks/', 'hooks.json', 'lib/', 'mcp.json', 'rails-checker.mjs', 'rules/', 'skills/', '.cursor-plugin/', 'assets/', 'README.md', 'LICENSE']) {
    assert.ok(files.includes(entry), `files must include ${entry}`);
  }
  assert.ok(!files.some((f) => f.replace(/^\.\//, '').startsWith('test')), 'files must not include test/');
});

test('AC2: npm pack --dry-run ships the runtime surface and NO test files', () => {
  const res = spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd: pkgDir, encoding: 'utf8', timeout: 120_000 });
  assert.equal(res.status, 0, `npm pack failed:\n${res.stderr}`);
  const manifest = JSON.parse(res.stdout);
  const entry = Array.isArray(manifest) ? manifest[0] : Object.values(manifest)[0];
  const paths = entry.files.map((f) => f.path.replace(/^\.\//, ''));

  for (const dir of ['agents/', 'bin/', 'command/', 'hooks/', 'lib/', 'rules/', 'skills/', '.cursor-plugin/', 'assets/']) {
    assert.ok(paths.some((p) => p.startsWith(dir)), `pack must include ${dir}`);
  }
  for (const file of ['constants.mjs', 'hooks.json', 'mcp.json', 'rails-checker.mjs', 'README.md', 'LICENSE']) {
    assert.ok(paths.includes(file), `pack must include ${file}`);
  }
  assert.ok(paths.includes('bin/adlc-mcp-wrapper.mjs'), 'pack must include MCP wrapper source');
  assert.ok(paths.includes('bin/adlc-mcp-wrapper.bundle.mjs'), 'pack must include self-contained MCP wrapper');
  assert.ok(!paths.some((p) => p.startsWith('test/')), `pack must NOT include test/: ${paths.filter((p) => p.startsWith('test/')).join(', ')}`);
});

// --- AC4: the packed tarball is self-sufficient; the bin runs standalone ---

test('AC4: packed tarball extracted outside the repo runs adlc-cursor-scaffold standalone', () => {
  const work = mkdtempSync(join(tmpdir(), 'adlc-cursor-pack-'));
  const targetRepo = mkdtempSync(join(tmpdir(), 'adlc-cursor-target-'));
  try {
    // 1. Pack a REAL tarball (not --dry-run) into an isolated temp dir.
    const tarballName = execFileSync('npm', ['pack', '--pack-destination', work], { cwd: pkgDir, encoding: 'utf8' }).trim().split('\n').pop();
    const tarballPath = join(work, tarballName);
    assert.ok(existsSync(tarballPath), 'npm pack produced a tarball');

    // 2. Extract it OUTSIDE plugins/adlc-cursor — proves the bin's relative
    //    imports (constants.mjs, ../rails-checker.mjs consumers, etc.) resolve
    //    from wherever the package lands, not from a hardcoded repo path.
    const extractedRoot = join(work, 'extracted');
    mkdirSync(extractedRoot, { recursive: true });
    execFileSync('tar', ['-xzf', tarballPath, '-C', extractedRoot]);
    const pkgRoot = join(extractedRoot, 'package'); // npm tarballs always nest under package/

    // 3. Resolve the one external dependency (@adlc/core) via a workspace
    //    symlink — exactly what `npm install` produces for a workspace
    //    package, without a real registry round-trip in CI.
    const nodeModules = join(pkgRoot, 'node_modules', '@adlc');
    mkdirSync(nodeModules, { recursive: true });
    const coreTarget = [
      join(repoRoot, 'packages', 'core'),
      join(repoRoot, 'node_modules', '@adlc', 'core'),
      join(repoRoot, '..', '..', 'packages', 'core'),
    ].find(existsSync);
    assert.ok(coreTarget, 'core target directory exists');
    symlinkSync(coreTarget, join(nodeModules, 'core'), 'junction');

    // 4. Run the packed bin standalone against a fresh temp target repo.
    const binPath = join(pkgRoot, pkg.bin[Object.keys(pkg.bin)[0]]);
    assert.ok(existsSync(binPath), 'bin entry point exists in the extracted tarball');
    const res = spawnHook([binPath, targetRepo], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(res.status, 0, `standalone scaffold run failed:\n${res.stdout}\n${res.stderr}`);

    // 5. Assert the real scaffold output landed in the target repo.
    assert.ok(existsSync(join(targetRepo, '.adlc', 'config.json')), '.adlc/config.json created');
    assert.ok(existsSync(join(targetRepo, '.cursor', 'hooks.json')), '.cursor/hooks.json created');
    assert.ok(existsSync(join(targetRepo, '.cursor', 'rules', 'adlc.mdc')), '.cursor/rules/adlc.mdc created');
    assert.ok(existsSync(join(targetRepo, '.cursor', 'commands', 'adlc-init.md')), 'command palette deployed');
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(targetRepo, { recursive: true, force: true });
  }
});

test('suite-wide invariant: every workspace package.json declares engines.node and ships LICENSE on disk (#788, #817, #824)', () => {
  for (const group of ['packages', 'plugins']) {
    const groupDir = join(repoRoot, group);
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = join(groupDir, entry.name, 'package.json');
      if (!existsSync(pkgPath)) continue;
      const manifest = JSON.parse(readFileSync(pkgPath, 'utf8'));
      assert.ok(
        typeof manifest.engines?.node === 'string' && manifest.engines.node.length > 0,
        `${group}/${entry.name}/package.json must declare engines.node`
      );
      if (manifest.license || (manifest.files ?? []).includes('LICENSE')) {
        assert.ok(
          existsSync(join(groupDir, entry.name, 'LICENSE')),
          `${group}/${entry.name}/LICENSE must exist on disk`
        );
      }
    }
  }
});

test('cursor commands link interrogation-protocol.md to GitHub URL and codex adlc-spec documents spec-approval (#820, #850)', () => {
  for (const rel of ['command/adlc-ticket.md', 'command/adlc-spec.md']) {
    const text = readFileSync(join(pkgDir, rel), 'utf8');
    assert.match(text, /\[\`docs\/interrogation-protocol\.md\`\]\(https:\/\/github\.com\/voodootikigod\/adlc\/blob\/main\/docs\/interrogation-protocol\.md\)/);
    assert.doesNotMatch(text, /\(\`docs\/interrogation-protocol\.md\`/);
  }
  const ticketCmd = readFileSync(join(pkgDir, 'command/adlc-ticket.md'), 'utf8');
  assert.match(ticketCmd, /when present, applicable\s+\`\.adlc\/lessons\/interrogation-template\.md\`/);
  const codexSpec = readFileSync(join(repoRoot, 'plugins/adlc-codex/skills/adlc-spec/SKILL.md'), 'utf8');
  assert.match(codexSpec, /adlc gate-manifest record spec-approval --ticket <id> --files/);
  assert.match(codexSpec, /"verdict":"approved"/);
  assert.match(codexSpec, /"unresolved":0/);
});
