// Published-artifact packaging verification (`npm pack --json` + AST import resolution).

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'acorn';
import { PKGS, PLUGINS, publishTargets, readJson } from './release-order.mjs';

const ACORN_OPTIONS = { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true };
const JS_EXTENSION = /\.(mjs|cjs|js|json|node)$/;

/**
 * Normalize `npm pack --json` output across npm <= 11 (single-element array
 * `[{ id, filename, files }]`) and npm 12+ (object keyed by package name
 * `{ "@adlc/foo": { id, filename, files } }` or direct `{ filename, files }`).
 * Returns null on empty, multi-entry, or non-object shapes (fail closed).
 */
function isPackEntry(candidate) {
  return Boolean(
    candidate &&
    typeof candidate === 'object' &&
    !Array.isArray(candidate) &&
    (Array.isArray(candidate.files) || typeof candidate.filename === 'string')
  );
}

export function normalizeNpmPackEntry(parsed) {
  if (Array.isArray(parsed)) {
    return parsed.length === 1 && isPackEntry(parsed[0]) ? parsed[0] : null;
  }
  if (parsed && typeof parsed === 'object') {
    if (isPackEntry(parsed)) return parsed;
    const values = Object.values(parsed);
    if (values.length === 1 && isPackEntry(values[0])) return values[0];
  }
  return null;
}

function relativeSpecifiers(source, { sourceType }) {
  const ast = parse(source, { ...ACORN_OPTIONS, sourceType });
  const found = new Set();

  const literal = (node) => {
    if (!node) return null;
    if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
    if (node.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1) {
      return node.quasis[0].value.cooked;
    }
    return null;
  };
  const add = (value) => {
    if (typeof value === 'string' && value.startsWith('.')) found.add(value);
  };

  const visit = (node) => {
    if (!node || typeof node.type !== 'string') return;
    switch (node.type) {
      case 'ImportDeclaration':
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration':
      case 'ImportExpression':
        add(literal(node.source));
        break;
      case 'CallExpression': {
        const c = node.callee;
        const isRequire = c && c.type === 'Identifier' && c.name === 'require';
        const isRequireResolve = c && c.type === 'MemberExpression' && !c.computed &&
          c.object && c.object.type === 'Identifier' && c.object.name === 'require' &&
          c.property && c.property.type === 'Identifier' && c.property.name === 'resolve';
        if (isRequire || isRequireResolve) add(literal(node.arguments && node.arguments[0]));
        break;
      }
      default:
        break;
    }
    for (const key of Object.keys(node)) {
      if (key === 'type' || key === 'loc' || key === 'range' || key === 'start' || key === 'end') continue;
      const child = node[key];
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === 'object') visit(child);
    }
  };

  visit(ast);
  return [...found];
}

function specifiersForFile(source, rel) {
  const order = rel.endsWith('.cjs') ? ['script', 'module'] : ['module', 'script'];
  let lastError;
  for (const sourceType of order) {
    try {
      return relativeSpecifiers(source, { sourceType });
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

function resolutionCandidates(resolved, mode) {
  if (JS_EXTENSION.test(resolved)) return [resolved];
  if (mode === 'esm') return [resolved];
  return [
    resolved,
    `${resolved}.js`, `${resolved}.cjs`, `${resolved}.mjs`, `${resolved}.json`, `${resolved}.node`,
    `${resolved}/index.js`, `${resolved}/index.cjs`, `${resolved}/index.mjs`,
    `${resolved}/index.json`, `${resolved}/index.node`,
  ];
}

function resolutionMode(rel, pkgType) {
  if (rel.endsWith('.mjs')) return 'esm';
  if (rel.endsWith('.cjs')) return 'cjs';
  return pkgType === 'module' ? 'esm' : 'cjs';
}

function scannableFiles(dir, packed) {
  const files = new Set([...packed].filter((p) => /\.(mjs|js|cjs)$/.test(p)));
  const missingBins = [];
  let pkg;
  try {
    pkg = readJson(join(dir, 'package.json'));
  } catch {
    return { files, missingBins, type: undefined };
  }
  const entrypoints = [];
  const collect = (label, value) => {
    if (typeof value === 'string') {
      if (value.startsWith('.')) entrypoints.push([label, value]);
      return;
    }
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) collect(`${label}${k.startsWith('.') ? k.slice(1) : `.${k}`}`, v);
    }
  };
  collect('bin', pkg.bin);
  collect('main', pkg.main);
  collect('module', pkg.module);
  collect('exports', pkg.exports);

  const reported = new Set();
  for (const [name, entry] of entrypoints) {
    const rel = String(entry).replace(/^\.\//, '');
    if (rel.includes('*')) continue;
    if (packed.has(rel)) {
      if (/\.(mjs|js|cjs)$/.test(rel) || !/\.[a-z0-9]+$/i.test(rel)) files.add(rel);
    } else if (!reported.has(rel)) {
      reported.add(rel);
      missingBins.push({ name, rel });
    }
  }
  return { files, missingBins, type: pkg.type };
}

export function packedFilePaths(dir, packImpl) {
  let raw;
  try {
    raw = packImpl(dir);
  } catch (err) {
    return { ok: false, reason: `npm pack failed: ${err.message}` };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { ok: false, reason: `npm pack --json output was not parseable JSON: ${err.message}` };
  }
  const entry = normalizeNpmPackEntry(parsed);
  const files = entry?.files;
  if (!Array.isArray(files)) {
    return { ok: false, reason: 'npm pack --json returned no "files" array (unrecognized output shape)' };
  }
  return { ok: true, files: new Set(files.map((f) => String(f.path).split('\\').join('/'))) };
}

export function defaultPackImpl(dir, { run = execFileSync } = {}) {
  return run('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

export function findPackagingProblems({ packagesDir = PKGS, pluginsDir = PLUGINS, packImpl = defaultPackImpl } = {}) {
  const problems = [];
  const consulted = [];
  const unconsultable = [];
  for (const target of publishTargets({ packagesDir, pluginsDir })) {
    const packed = packedFilePaths(target.dir, packImpl);
    if (!packed.ok) {
      unconsultable.push({ name: target.name, reason: packed.reason });
      continue;
    }
    const { files, missingBins, type } = scannableFiles(target.dir, packed.files);
    for (const { name, rel } of missingBins) {
      const consequence = name.startsWith('bin')
        ? 'the installed CLI would not exist — every invocation fails with ENOENT'
        : 'the documented entrypoint would not exist in the published package';
      problems.push(
        `${target.name}: package.json ${name} points at ${rel}, which the "files" allowlist does not publish ` +
          `(${consequence})`
      );
    }

    let unparseable = null;
    const specsByFile = new Map();
    for (const rel of files) {
      let source;
      try {
        source = readFileSync(join(target.dir, rel), 'utf8');
      } catch (err) {
        unparseable = `${rel} could not be read: ${err.message}`;
        break;
      }
      try {
        specsByFile.set(rel, specifiersForFile(source, rel));
      } catch (err) {
        unparseable = `${rel} could not be parsed as ESM or CommonJS: ${err.message}`;
        break;
      }
    }
    if (unparseable) {
      unconsultable.push({ name: target.name, reason: unparseable });
      continue;
    }

    consulted.push(target.name);
    for (const [rel, specs] of specsByFile) {
      const mode = resolutionMode(rel, type);
      for (const spec of specs) {
        const resolved = join(dirname(rel), spec).split('\\').join('/');
        if (resolutionCandidates(resolved, mode).some((c) => packed.files.has(c))) continue;
        problems.push(
          `${target.name}: ${rel} imports ${spec} → ${resolved}, which the "files" allowlist does not publish ` +
            `(the installed package would fail at import time)`
        );
      }
    }
  }
  return { problems, consulted, unconsultable };
}
