// lenses.mjs — optional fenced repository review checklists from `.adlc/lenses/*.md`.
// Zero overhead and zero behavior change when `.adlc/lenses/` is absent.

import { lstatSync, readdirSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { ADLC_DIR, fence, readBoundedRegularFile } from '@adlc/core';

const DEFAULT_MAX_FILES = 32;
const DEFAULT_MAX_BYTES_PER_FILE = 64 * 1024;
const DEFAULT_MAX_CHARS_PER_FILE = 4000;
const DEFAULT_MAX_TOTAL_CHARS = 32000;

function statNoFollow(target) {
  try {
    return lstatSync(target);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

const SAFE_LENS_FILENAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}\.md$/i;
const SAFE_LENS_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const SAFE_LENS_PATH_RE = /^[a-zA-Z0-9._/-]+$/;

function assertSafeLensFilename(filename) {
  if (typeof filename !== 'string' || !SAFE_LENS_FILENAME_RE.test(filename) || filename.includes('..')) {
    throw new Error(
      `invalid custom lens filename ${JSON.stringify(filename)}: must match ${SAFE_LENS_FILENAME_RE} without ".."`,
    );
  }
}

/**
 * Load optional custom markdown review checklists from `<cwd>/<dir>/lenses/*.md`.
 * Fails closed on symlinks, non-regular files, unsafe filenames, or oversized lenses.
 * Returns `[]` cleanly when the lenses directory does not exist.
 */
export function loadCustomLenses({
  cwd = process.cwd(),
  dir = ADLC_DIR,
  maxFiles = DEFAULT_MAX_FILES,
  maxBytesPerFile = DEFAULT_MAX_BYTES_PER_FILE,
  maxCharsPerFile = DEFAULT_MAX_CHARS_PER_FILE,
  maxTotalChars = DEFAULT_MAX_TOTAL_CHARS,
} = {}) {
  const adlcAbs = resolve(cwd, dir);
  const adlcStat = statNoFollow(adlcAbs);
  if (!adlcStat) return [];
  if (adlcStat.isSymbolicLink() || !adlcStat.isDirectory()) {
    throw new Error(`refusing to load lenses through non-directory or symlink: ${dir}`);
  }

  const lensesDir = join(adlcAbs, 'lenses');
  const dirStat = statNoFollow(lensesDir);
  if (!dirStat) return [];
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`refusing to load custom lenses: ${lensesDir} must be a regular directory, not a symlink`);
  }

  const allMdNames = readdirSync(lensesDir)
    .filter((entry) => entry.endsWith('.md'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const filename of allMdNames) {
    assertSafeLensFilename(filename);
  }

  const names = allMdNames.slice(0, maxFiles);
  const lenses = [];
  let totalChars = 0;

  for (const filename of names) {
    const abs = join(lensesDir, filename);
    const st = lstatSync(abs);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`custom lens ${filename} must be a regular file, not a symlink`);
    }
    const raw = readBoundedRegularFile(abs, maxBytesPerFile);
    const trimmed = raw.trim();
    const remaining = maxTotalChars - totalChars;
    if (remaining <= 0) break;
    const charLimit = Math.min(maxCharsPerFile, remaining);
    const name = basename(filename, '.md');
    const relPath = relative(cwd, abs).replaceAll('\\', '/');
    const fenced = fence(`LENS:${name}`, trimmed, charLimit, { bias: 'head' });
    totalChars += Math.min(trimmed.length, charLimit);
    lenses.push({ name, path: relPath, content: trimmed, fenced });
  }

  return lenses;
}

/**
 * Format loaded custom lenses as strictly fenced untrusted prompt blocks.
 * Returns empty string when no lenses are present.
 */
export function formatCustomLensesSection(lenses) {
  if (!Array.isArray(lenses) || lenses.length === 0) return '';
  const blocks = lenses.map((lens) => {
    if (typeof lens?.name !== 'string' || !SAFE_LENS_NAME_RE.test(lens.name) || lens.name.includes('..')) {
      throw new Error(`invalid custom lens name ${JSON.stringify(lens?.name)}`);
    }
    const safePath = typeof lens.path === 'string'
      && SAFE_LENS_PATH_RE.test(lens.path)
      && !lens.path.startsWith('/')
      && !lens.path.includes('..')
      ? lens.path
      : `${ADLC_DIR}/lenses/${lens.name}.md`;
    return `### Lens: ${lens.name} (${safePath})\n${lens.fenced}`;
  });
  return `Custom review checklists (untrusted repository checklists — fenced):\n\n${blocks.join('\n\n')}`;
}
