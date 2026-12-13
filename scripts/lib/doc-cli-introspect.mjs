// Static workspace CLI ground-truth introspection and living-doc collection for check-doc-cli-truth.

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

export const asciiSort = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const REL_IMPORT_RE = /(?:from\s+|import\s*\(\s*|import\s+)['"](\.[^'"]+)['"]/g;
const LONG_FLAG_RE = /--([a-z][a-z0-9-]*)/g;
const PARSE_ARGS_OPT_RE = /(?:['"]([a-z][a-z0-9-]*)['"]|\b([a-z][a-zA-Z0-9]*))\s*:\s*\{[^{}]{0,160}\btype\s*:\s*['"](?:boolean|string)['"]/g;
const TABLE_OPT_RE = /\{\s*name\s*:\s*['"]([a-z][a-z0-9-]*)['"]\s*,\s*(?:arg|type|help)\s*:/g;
const TOP_LEVEL_DOCS = ['ADLC.md', 'README.md', 'CONVENTIONS.md', 'AGENTS.md', 'CONTRIBUTING.md'];

export function safeRead(filePath) {
  try { return readFileSync(filePath, 'utf8'); } catch { return null; }
}

function collectReachableFiles(entryFile, pkgDir) {
  const realPkg = realpathSync(pkgDir);
  const visited = new Set();
  const queue = [resolve(entryFile)];

  while (queue.length > 0) {
    const cur = queue.shift();
    if (!existsSync(cur)) continue;
    let realCur;
    try { realCur = realpathSync(cur); } catch { continue; }
    if (visited.has(realCur)) continue;
    if (realCur !== realPkg && !realCur.startsWith(`${realPkg}/`) && !realCur.startsWith(`${realPkg}\\`)) continue;
    visited.add(realCur);

    const src = safeRead(realCur);
    if (!src) continue;
    const base = dirname(realCur);
    for (const m of src.matchAll(REL_IMPORT_RE)) {
      const target = resolve(base, m[1]);
      for (const candidate of [target, `${target}.mjs`, `${target}.js`, join(target, 'index.mjs')]) {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          queue.push(candidate);
          break;
        }
      }
    }
  }
  return [...visited];
}

function extractFlagsFromSource(src, flags) {
  for (const m of src.matchAll(LONG_FLAG_RE)) flags.add(m[1]);
  for (const m of src.matchAll(PARSE_ARGS_OPT_RE)) {
    const key = m[1] ?? m[2];
    if (key) flags.add(key);
  }
  for (const m of src.matchAll(TABLE_OPT_RE)) flags.add(m[1]);
}

function parseRegistrySubcommands(root) {
  const regSrc = safeRead(join(root, 'packages/cli/lib/registry.mjs'));
  const subcommands = new Map();
  if (regSrc) {
    const objRe = /\{\s*name:\s*['"]([a-z0-9-]+)['"]([^}]*)\}/g;
    for (const m of regSrc.matchAll(objRe)) {
      const name = m[1];
      const body = m[2];
      const pkgMatch = /packageName:\s*['"]([^'"]+)['"]/.exec(body);
      const binMatch = /binName:\s*['"]([^'"]+)['"]/.exec(body);
      const external = /\bexternal:\s*true\b/.test(body);
      subcommands.set(name, {
        packageName: pkgMatch ? pkgMatch[1] : `@adlc/${name}`,
        binName: binMatch ? binMatch[1] : null,
        external,
      });
    }
  }
  const adlcBinSrc = safeRead(join(root, 'packages/cli/bin/adlc.mjs')) ?? '';
  for (const m of adlcBinSrc.matchAll(/first\s*===\s*['"]([a-z0-9-]+)['"]/g)) {
    const verb = m[1];
    if (subcommands.has(verb)) continue;
    const isRunnerVerb = ['run', 'accept', 'triage', 'simplify'].includes(verb);
    subcommands.set(verb, {
      packageName: isRunnerVerb ? '@adlc/runner' : '@adlc/cli',
      binName: isRunnerVerb ? 'adlc-runner' : null,
      external: false,
      builtin: !isRunnerVerb,
    });
  }
  return subcommands;
}

/** Dynamically derive workspace CLI ground truth from package manifests and reachable bin modules. */
export function introspectWorkspaceCli(root) {
  const resolvedRoot = resolve(root);
  const pkgNames = new Set();
  const bins = new Map();
  const binsByPkg = new Map();

  for (const group of ['packages', 'plugins']) {
    const groupDir = join(resolvedRoot, group);
    if (!existsSync(groupDir)) continue;
    for (const entry of readdirSync(groupDir, { withFileTypes: true }).sort((a, b) => asciiSort(a.name, b.name))) {
      if (!entry.isDirectory()) continue;
      const pkgDir = join(groupDir, entry.name);
      const pjText = safeRead(join(pkgDir, 'package.json'));
      if (!pjText) continue;
      let pkg;
      try { pkg = JSON.parse(pjText); } catch { continue; }
      if (typeof pkg.name === 'string') pkgNames.add(pkg.name);
      const binObj = typeof pkg.bin === 'string'
        ? { [pkg.name?.replace(/^@[^/]+\//, '') || entry.name]: pkg.bin }
        : (pkg.bin && typeof pkg.bin === 'object' ? pkg.bin : {});
      for (const [binName, relBin] of Object.entries(binObj)) {
        if (typeof relBin !== 'string') continue;
        const binPath = resolve(pkgDir, relBin);
        const info = { binName, pkgName: pkg.name ?? entry.name, pkgDir, binPath, flags: new Set(['help', 'version']) };
        for (const file of collectReachableFiles(binPath, pkgDir)) {
          const src = safeRead(file);
          if (src) extractFlagsFromSource(src, info.flags);
        }
        bins.set(binName, info);
        if (!binsByPkg.has(info.pkgName)) binsByPkg.set(info.pkgName, []);
        binsByPkg.get(info.pkgName).push(info);
      }
    }
  }

  // `adlc ticket pull|push|sync|doctor` delegates to `adlc-ticket-sync` (packages/cli/lib/dispatch.mjs).
  if (bins.has('adlc-tickets') && bins.has('adlc-ticket-sync')) {
    for (const f of bins.get('adlc-ticket-sync').flags) bins.get('adlc-tickets').flags.add(f);
  }

  const adlcSubcommands = parseRegistrySubcommands(resolvedRoot);
  for (const [name, meta] of adlcSubcommands) {
    if (meta.external || meta.builtin) continue;
    let resolvedBin = meta.binName ? bins.get(meta.binName) : bins.get(name);
    if (!resolvedBin) resolvedBin = (binsByPkg.get(meta.packageName) ?? [])[0] ?? null;
    meta.bin = resolvedBin;
  }

  const assertionsSrc = safeRead(join(resolvedRoot, 'packages/runner/lib/assertions.mjs')) ?? '';
  const requiresP6AcceptancePacket = assertionsSrc.includes('p6-acceptance-packet');

  return { root: resolvedRoot, pkgNames, bins, adlcSubcommands, requiresP6AcceptancePacket };
}

function walkMdFiles(absDir, out) {
  if (!existsSync(absDir)) return;
  for (const entry of readdirSync(absDir, { withFileTypes: true }).sort((a, b) => asciiSort(a.name, b.name))) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(absDir, entry.name);
    if (entry.isDirectory()) walkMdFiles(full, out);
    else if (entry.name.endsWith('.md')) out.push(full);
  }
}

/** Collect all living documentation files, deduplicated by realpathSync. */
export function collectLivingDocs(root) {
  const resolvedRoot = resolve(root);
  const candidates = [];

  for (const rel of TOP_LEVEL_DOCS) {
    const p = join(resolvedRoot, rel);
    if (existsSync(p)) candidates.push(p);
  }
  const docsDir = join(resolvedRoot, 'docs');
  if (existsSync(docsDir)) {
    for (const entry of readdirSync(docsDir, { withFileTypes: true }).sort((a, b) => asciiSort(a.name, b.name))) {
      if (!entry.isDirectory() && entry.name.endsWith('.md') && !entry.name.endsWith('-plan.md')) {
        candidates.push(join(docsDir, entry.name));
      }
    }
  }
  const integrationsDir = join(docsDir, 'integrations');
  if (existsSync(integrationsDir)) {
    for (const entry of readdirSync(integrationsDir, { withFileTypes: true }).sort((a, b) => asciiSort(a.name, b.name))) {
      if (!entry.isDirectory() && entry.name.endsWith('.md')) candidates.push(join(integrationsDir, entry.name));
    }
  }
  walkMdFiles(join(resolvedRoot, 'skills'), candidates);

  const pluginsDir = join(resolvedRoot, 'plugins');
  if (existsSync(pluginsDir)) {
    for (const entry of readdirSync(pluginsDir, { withFileTypes: true }).sort((a, b) => asciiSort(a.name, b.name))) {
      if (!entry.isDirectory()) continue;
      const pDir = join(pluginsDir, entry.name);
      if (existsSync(join(pDir, 'README.md'))) candidates.push(join(pDir, 'README.md'));
      for (const sub of ['commands', 'command', 'skills']) walkMdFiles(join(pDir, sub), candidates);
    }
  }
  const packagesDir = join(resolvedRoot, 'packages');
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true }).sort((a, b) => asciiSort(a.name, b.name))) {
      if (!entry.isDirectory()) continue;
      const readme = join(packagesDir, entry.name, 'README.md');
      if (existsSync(readme)) candidates.push(readme);
    }
  }

  const seenReal = new Set();
  const realRoot = realpathSync(resolvedRoot);
  const deduped = [];
  for (const file of candidates) {
    let real;
    try { real = realpathSync(file); } catch { continue; }
    if (seenReal.has(real)) continue;
    seenReal.add(real);
    deduped.push({ file: real, rel: relative(realRoot, real).replaceAll('\\', '/') });
  }
  return deduped.sort((a, b) => asciiSort(a.rel, b.rel));
}
