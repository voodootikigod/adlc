// Target path extraction and copy/find helpers for shell.mjs.
// Internal helper module: imported by shell.mjs and bundled automatically.

import {
  analyzeCurlArgs,
  analyzeSortArgs,
  analyzeUniqArgs,
  analyzeWgetArgs,
  analyzeXxdArgs,
} from './shell-filters.mjs';

const COPY_MOVE_VERBS = new Set(['cp', 'mv', 'install', 'ln', 'rsync']);
const INSTALL_VALUE_SHORT_FLAGS = new Set(['S', 'm', 'o', 'g', 'Z']);
const COPY_MOVE_VALUE_LONG_FLAGS = new Set(['--suffix', '--mode', '--owner', '--group', '--context']);
const RSYNC_OPAQUE_LONG_FLAGS = [
  '--recursive', '--archive', '--dirs', '--relative', '--delete',
  '--files-from', '--exclude-from', '--include-from', '--filter',
  '--backup-dir', '--link-dest', '--copy-dest', '--compare-dest',
  '--rsh', '--rsync-path', '--remote-option', '--config', '--temp-dir', '--log-file',
];
const RSYNC_OPAQUE_SHORT_FLAGS = new Set(['r', 'a', 'd', 'R', 'e', 'f', 'b']);

function posixBasename(p) {
  const clean = String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (!clean) return '';
  const idx = clean.lastIndexOf('/');
  return idx === -1 ? clean : clean.slice(idx + 1);
}

function joinPosix(dir, base) {
  const cleanDir = String(dir ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (cleanDir === '' || cleanDir === '.') return base;
  return `${cleanDir}/${base}`;
}

export function isRecursiveCopyArgs(args) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') break;
    if (
      arg.length >= 4 &&
      ('--recursive'.startsWith(arg) || '--archive'.startsWith(arg) || '--parents'.startsWith(arg))
    ) {
      return true;
    }
    if (arg.startsWith('-') && !arg.startsWith('--') && arg.length > 1) {
      for (let j = 1; j < arg.length; j += 1) {
        const ch = arg[j];
        if (ch === 'r' || ch === 'R' || ch === 'a') return true;
        if (ch === 't' || ch === 'S') {
          if (j === arg.length - 1) i += 1;
          break;
        }
      }
    }
  }
  return false;
}

export function isOpaqueRsyncArgs(args) {
  let afterDoubleDash = false;
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === '(' || arg === ')') continue;
    if (!afterDoubleDash && arg === '--') { afterDoubleDash = true; continue; }
    if (!afterDoubleDash && arg.startsWith('-') && arg.length > 1) {
      if (arg.startsWith('--')) {
        if (RSYNC_OPAQUE_LONG_FLAGS.some((f) => arg === f || arg.startsWith(`${f}=`) || (f === '--delete' && arg.startsWith('--delete-')))) {
          return true;
        }
        continue;
      }
      for (let j = 1; j < arg.length; j += 1) {
        if (RSYNC_OPAQUE_SHORT_FLAGS.has(arg[j])) return true;
      }
      continue;
    }
    positionals.push(arg);
  }
  if (positionals.some((p) => p.includes(':'))) return true;
  if (positionals.slice(0, -1).some((p) => p.endsWith('/'))) return true;
  return false;
}

function extractFindDeleteTargets(args, out) {
  if (!args.includes('-delete')) return;
  let i = 0;
  while (i < args.length) {
    const tok = args[i];
    if (tok === '(' || tok === ')') { i += 1; continue; }
    if (tok === '-H' || tok === '-L' || tok === '-P' || /^-O[0-3]?$/.test(tok)) { i += 1; continue; }
    if (tok === '-D') { i += 2; continue; }
    break;
  }
  let found = 0;
  while (i < args.length) {
    const tok = args[i];
    if (!tok || tok === '(' || tok === ')' || tok === '!' || tok === ',' || tok.startsWith('-')) break;
    out.add(tok);
    found += 1;
    i += 1;
  }
  if (found === 0) out.add('.');
}

function extractCopyMoveTargets(verb, args, out) {
  const targetDirs = [];
  const positionals = [];
  let afterDoubleDash = false;
  const valueShort = verb === 'install' ? INSTALL_VALUE_SHORT_FLAGS : new Set(['S']);

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === '(' || arg === ')') continue;
    if (!afterDoubleDash && arg === '--') { afterDoubleDash = true; continue; }
    if (!afterDoubleDash && arg.startsWith('-') && arg.length > 1) {
      if (arg.startsWith('--')) {
        const eqIdx = arg.indexOf('=');
        const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
        if (opt.length >= 4 && '--target-directory'.startsWith(opt)) {
          const val = eqIdx === -1 ? args[++i] : arg.slice(eqIdx + 1);
          if (val) targetDirs.push(val);
          continue;
        }
        if (eqIdx === -1 && COPY_MOVE_VALUE_LONG_FLAGS.has(opt)) {
          i += 1;
        }
        continue;
      }
      if (!arg.startsWith('--')) {
        for (let j = 1; j < arg.length; j += 1) {
          const ch = arg[j];
          if (ch === 't') {
            const attached = arg.slice(j + 1);
            const val = attached || args[++i];
            if (val) targetDirs.push(val);
            break;
          }
          if (valueShort.has(ch)) {
            if (j === arg.length - 1) i += 1;
            break;
          }
        }
      }
      continue;
    }
    positionals.push(arg);
  }

  for (const dir of targetDirs) out.add(dir);
  for (const pos of positionals) out.add(pos);

  if (targetDirs.length > 0) {
    for (const dir of targetDirs) {
      for (const src of positionals) {
        const base = posixBasename(src);
        if (base && base !== '.' && base !== '..') out.add(joinPosix(dir, base));
      }
    }
  } else if (positionals.length >= 2) {
    const dest = positionals[positionals.length - 1];
    for (const src of positionals.slice(0, -1)) {
      const base = posixBasename(src);
      if (base && base !== '.' && base !== '..') out.add(joinPosix(dest, base));
    }
  }
}

/** Extract verb-specific output targets and literal positional path arguments. */
export function extractVerbTargetPaths(u, out, mutatingVerbs) {
  const { verb, args } = u;
  if (verb === 'curl') {
    for (const target of analyzeCurlArgs(args).targets) out.add(target);
    return;
  }
  if (verb === 'wget') {
    for (const target of analyzeWgetArgs(args).targets) out.add(target);
    return;
  }
  if (verb === 'sort') {
    for (const target of analyzeSortArgs(args).targets) out.add(target);
    return;
  }
  if (verb === 'uniq') {
    for (const target of analyzeUniqArgs(args).targets) out.add(target);
    return;
  }
  if (verb === 'xxd') {
    for (const target of analyzeXxdArgs(args).targets) out.add(target);
    return;
  }
  if (verb === 'find') {
    extractFindDeleteTargets(args, out);
    return;
  }
  if (verb === 'dd') {
    for (const arg of args) {
      if (arg.startsWith('of=')) {
        const val = arg.slice(3);
        if (val) out.add(val);
      }
    }
    return;
  }
  if (COPY_MOVE_VERBS.has(verb)) {
    extractCopyMoveTargets(verb, args, out);
    return;
  }
  if (!mutatingVerbs.has(verb)) return;

  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === '(' || arg === ')') continue;
    if (!afterDoubleDash && arg === '--') { afterDoubleDash = true; continue; }
    if (!afterDoubleDash && arg.startsWith('-')) {
      for (const prefix of ['--output=', '--output-file=', '--target-directory=']) {
        if (arg.startsWith(prefix) && arg.length > prefix.length) {
          out.add(arg.slice(prefix.length));
        }
      }
      continue;
    }
    out.add(arg);
  }
}
