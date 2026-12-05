// Argument analyzers for file-writing downloaders and filter utilities
// (`curl`, `wget`, `sort`, `uniq`, `xxd`). Internal helper module imported by
// shell-targets.mjs / shell.mjs and bundled automatically.

import { isVersionOrHelpOnly } from './shell-commands.mjs';

const CURL_OPAQUE_LONG_FLAGS = [
  '--remote-name', '--remote-name-all', '--remote-header-name',
  '--output-dir', '--config', '--next', '--parallel', '--create-dirs',
  '--dump-header', '--trace', '--trace-ascii', '--cookie-jar', '--etag-save',
];
const CURL_OPAQUE_SHORT_FLAGS = new Set(['O', 'J', 'K', 'Z', 'D', 'c']);
const CURL_VALUE_SHORT_FLAGS = new Set([
  'H', 'd', 'u', 'A', 'e', 'b', 'F', 'T', 'X', 'x', 'm', 'r', 'w', 'E', 'C', 'Q', 't', 'z', 'Y', 'y',
]);

const WGET_OPAQUE_LONG_FLAGS = [
  '--directory-prefix', '--input-file', '--config', '--recursive', '--mirror',
  '--page-requisites', '--convert-links', '--backup-converted', '--output-file',
  '--append-output', '--save-cookies', '--warc-file', '--warc-tempdir',
  '--content-disposition', '--adjust-extension', '--force-directories',
];
const WGET_OPAQUE_SHORT_FLAGS = new Set(['P', 'i', 'r', 'm', 'p', 'k', 'K', 'o', 'a', 'E', 'x']);
const WGET_VALUE_SHORT_FLAGS = new Set(['e', 't', 'T', 'w', 'Q', 'B', 'U', 'A', 'R', 'D', 'X', 'I', 'l']);

const SORT_VALUE_SHORT_FLAGS = new Set(['k', 't', 'T', 'S']);
const UNIQ_VALUE_FLAGS = new Set(['-f', '-s', '-w', '--skip-fields', '--skip-chars', '--check-chars']);
const XXD_VALUE_FLAGS = new Set(['-c', '-cols', '-g', '-groupsize', '-l', '-len', '-o', '-s', '-seek', '-n', '-name', '-R']);
const XXD_SINGLE_DASH_LONG = new Set([
  '-autoskip', '-bits', '-capitalize', '-decimal', '-ebcdic', '-endian',
  '-help', '-include', '-plain', '-postscript', '-ps', '-upper', '-version',
]);

function matchesLongFlag(arg, list) {
  return list.some((flag) => arg === flag || arg.startsWith(`${flag}=`));
}

export function analyzeCurlArgs(args) {
  let mutating = false;
  let opaque = false;
  let outputCount = 0;
  const targets = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') break;
    if (arg === '(' || arg === ')') continue;
    if (arg === '-o' || arg === '--output') {
      mutating = true;
      outputCount += 1;
      const val = args[++i];
      if (val) targets.push(val);
      else opaque = true;
      continue;
    }
    if (arg.startsWith('--output=')) {
      mutating = true;
      outputCount += 1;
      const val = arg.slice('--output='.length);
      if (val) targets.push(val);
      else opaque = true;
      continue;
    }
    if (matchesLongFlag(arg, CURL_OPAQUE_LONG_FLAGS)) {
      mutating = true;
      opaque = true;
      continue;
    }
    if (arg.startsWith('-') && !arg.startsWith('--') && arg.length > 1) {
      for (let j = 1; j < arg.length; j += 1) {
        const ch = arg[j];
        if (CURL_OPAQUE_SHORT_FLAGS.has(ch)) {
          mutating = true;
          opaque = true;
          break;
        }
        if (ch === 'o') {
          mutating = true;
          outputCount += 1;
          const attached = arg.slice(j + 1);
          if (attached) targets.push(attached);
          else if (args[i + 1]) targets.push(args[++i]);
          else opaque = true;
          break;
        }
        if (CURL_VALUE_SHORT_FLAGS.has(ch)) {
          if (j === arg.length - 1) i += 1;
          break;
        }
      }
    }
  }

  if (outputCount > 1 || targets.some((t) => t.includes('#'))) opaque = true;
  return { mutating, opaque, targets };
}

export function analyzeWgetArgs(args) {
  if (isVersionOrHelpOnly(args)) return { mutating: false, opaque: false, targets: [] };
  let opaque = false;
  let outputCount = 0;
  const targets = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') break;
    if (arg === '(' || arg === ')') continue;
    if (arg === '-O' || arg === '--output-document') {
      outputCount += 1;
      const val = args[++i];
      if (val) targets.push(val);
      else opaque = true;
      continue;
    }
    if (arg.startsWith('--output-document=')) {
      outputCount += 1;
      const val = arg.slice('--output-document='.length);
      if (val) targets.push(val);
      else opaque = true;
      continue;
    }
    if (matchesLongFlag(arg, WGET_OPAQUE_LONG_FLAGS)) {
      opaque = true;
      continue;
    }
    if (arg.startsWith('-') && !arg.startsWith('--') && arg.length > 1) {
      for (let j = 1; j < arg.length; j += 1) {
        const ch = arg[j];
        if (WGET_OPAQUE_SHORT_FLAGS.has(ch)) {
          opaque = true;
          break;
        }
        if (ch === 'O') {
          outputCount += 1;
          const attached = arg.slice(j + 1);
          if (attached) targets.push(attached);
          else if (args[i + 1]) targets.push(args[++i]);
          else opaque = true;
          break;
        }
        if (WGET_VALUE_SHORT_FLAGS.has(ch)) {
          if (j === arg.length - 1) i += 1;
          break;
        }
      }
    }
  }

  if (!opaque && outputCount === 1 && targets[0] === '-') {
    return { mutating: false, opaque: false, targets: [] };
  }
  if (outputCount !== 1) opaque = true;
  return { mutating: true, opaque, targets };
}

export function analyzeSortArgs(args) {
  let mutating = false;
  let opaque = false;
  const targets = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') break;
    if (arg === '(' || arg === ')') continue;
    if (arg === '--compress-program' || arg.startsWith('--compress-program=')) {
      mutating = true;
      opaque = true;
      if (arg === '--compress-program') i += 1;
      continue;
    }
    if (arg === '--output') {
      mutating = true;
      opaque = true;
      const val = args[++i];
      if (val) targets.push(val);
      continue;
    }
    if (arg.startsWith('--output=')) {
      mutating = true;
      opaque = true;
      const val = arg.slice('--output='.length);
      if (val) targets.push(val);
      continue;
    }
    if (arg.startsWith('-') && !arg.startsWith('--') && arg.length > 1) {
      for (let j = 1; j < arg.length; j += 1) {
        const ch = arg[j];
        if (ch === 'o') {
          mutating = true;
          opaque = true;
          const attached = arg.slice(j + 1);
          if (attached) targets.push(attached);
          else if (args[i + 1]) targets.push(args[++i]);
          break;
        }
        if (SORT_VALUE_SHORT_FLAGS.has(ch)) {
          if (j === arg.length - 1) i += 1;
          break;
        }
      }
    }
  }
  return { mutating, opaque, targets };
}

export function analyzeUniqArgs(args) {
  const positionals = [];
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === '(' || arg === ')') continue;
    if (!afterDoubleDash && arg === '--') { afterDoubleDash = true; continue; }
    if (!afterDoubleDash && arg.startsWith('-') && arg.length > 1) {
      if (UNIQ_VALUE_FLAGS.has(arg)) { i += 1; continue; }
      continue;
    }
    positionals.push(arg);
  }
  if (positionals.length >= 2) {
    return { mutating: true, opaque: true, targets: [positionals[1]] };
  }
  return { mutating: false, opaque: false, targets: [] };
}

export function analyzeXxdArgs(args) {
  const positionals = [];
  let hasRevert = false;
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === '(' || arg === ')') continue;
    if (!afterDoubleDash && arg === '--') { afterDoubleDash = true; continue; }
    if (!afterDoubleDash && arg.startsWith('-') && arg.length > 1) {
      if (arg === '-r' || arg === '-revert' || arg === '--revert') {
        hasRevert = true;
        continue;
      }
      if (XXD_VALUE_FLAGS.has(arg)) { i += 1; continue; }
      if (!arg.startsWith('--') && !XXD_SINGLE_DASH_LONG.has(arg) && /^-[a-z]*r/.test(arg)) {
        hasRevert = true;
      }
      continue;
    }
    positionals.push(arg);
  }
  if (hasRevert || positionals.length >= 2) {
    return { mutating: true, opaque: true, targets: positionals.length >= 2 ? [positionals[1]] : [] };
  }
  return { mutating: false, opaque: false, targets: [] };
}
