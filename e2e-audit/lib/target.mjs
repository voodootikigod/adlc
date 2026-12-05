// Target-parameterized path, file, JSON, and ESM resolution helpers.
// Strictly resolves every module, script, doc, and binary from TARGET (never e2e-suite's node_modules).

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SUITE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function getSuiteRoot() {
  return SUITE_ROOT;
}

export function getTargetRoot() {
  const raw = process.env.ADLC_E2E_TARGET || process.cwd();
  const abs = resolve(raw);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

export function targetPath(...parts) {
  return join(getTargetRoot(), ...parts);
}

export function targetExists(rel) {
  return existsSync(targetPath(rel));
}

export function readTargetFile(rel) {
  return readFileSync(targetPath(rel), 'utf8');
}

export function readTargetJson(rel) {
  return JSON.parse(readTargetFile(rel));
}

export function countTargetLines(rel) {
  const content = readTargetFile(rel);
  if (content.length === 0) return 0;
  // Match `wc -l` / newline-separated line count convention
  const lines = content.split('\n');
  return content.endsWith('\n') ? lines.length - 1 : lines.length;
}

export async function importTarget(rel) {
  const abs = targetPath(rel);
  return import(pathToFileURL(abs).href);
}

export async function importTargetOptional(rel) {
  const abs = targetPath(rel);
  if (!existsSync(abs)) return null;
  try {
    return await import(pathToFileURL(abs).href);
  } catch (err) {
    if (err && (err.code === 'ERR_MODULE_NOT_FOUND' || err.code === 'ENOENT')) {
      return null;
    }
    throw err;
  }
}
