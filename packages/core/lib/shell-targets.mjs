// Target path extraction and strict safe-flag allowlist checkers for copy/move,
// chmod/chown, and find helpers used by shell.mjs.

import { isSafeVersionOrHelpOnly } from './shell-prefix.mjs';
import {
  analyzeCurlArgs,
  analyzeSortArgs,
  analyzeUniqArgs,
  analyzeWgetArgs,
  analyzeXxdArgs,
} from './shell-filters.mjs';

export const COPY_MOVE_VERBS = new Set(['cp', 'mv', 'install', 'ln', 'rsync']);

const COPY_MOVE_SPECS = {
  cp: {
    longBool: new Set(['--force', '--interactive', '--no-clobber', '--verbose', '--update']),
    longValue: new Set(),
    shortBool: 'finpvu',
    shortValue: '',
  },
  mv: {
    longBool: new Set(['--force', '--interactive', '--no-clobber', '--verbose', '--update']),
    longValue: new Set(),
    shortBool: 'finvu',
    shortValue: '',
  },
  install: {
    longBool: new Set(['--verbose', '--preserve-timestamps', '--compare']),
    longValue: new Set(['--mode']),
    shortBool: 'vpC',
    shortValue: 'm',
  },
  ln: {
    longBool: new Set(['--symbolic', '--force', '--interactive', '--no-dereference', '--verbose']),
    longValue: new Set(),
    shortBool: 'sfinv',
    shortValue: '',
  },
  rsync: {
    longBool: new Set(['--quiet', '--verbose', '--dry-run', '--checksum', '--times', '--update', '--compress']),
    longValue: new Set(),
    shortBool: 'qvnctuz',
    shortValue: '',
  },
};

const CHMOD_CHOWN_SAFE_LONG = new Set(['--silent', '--quiet', '--verbose', '--changes']);
const CHMOD_CHOWN_SAFE_SHORT = 'fvc';

const COPY_MOVE_MAX_DIR_LEN = 4096;
const COPY_MOVE_MAX_SYNTH_BYTES = 262_144;

const IS_WIN32 = process.platform === 'win32';

function normalizePosixPath(p) {
  const raw = String(p ?? '');
  const s = IS_WIN32 ? raw.replace(/\\/g, '/') : raw;
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

function posixBasename(p) {
  const clean = normalizePosixPath(p);
  if (!clean) return '';
  const idx = clean.lastIndexOf('/');
  return idx === -1 ? clean : clean.slice(idx + 1);
}

export function analyzeCopyMoveArgs(verb, args, { collectTargets = true } = {}) {
  const spec = COPY_MOVE_SPECS[verb];
  if (!spec) return { opaque: true, targets: [] };
  const targetDirs = [];
  const positionals = [];
  let afterDoubleDash = false;
  let opaque = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === '(' || arg === ')') continue;
    if (!afterDoubleDash && arg === '--') { afterDoubleDash = true; continue; }
    if (!afterDoubleDash && arg.startsWith('-') && arg.length > 1) {
      if (positionals.length > 0) opaque = true;
      if (arg.startsWith('--')) {
        const eqIdx = arg.indexOf('=');
        const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
        const inlineVal = eqIdx === -1 ? null : arg.slice(eqIdx + 1);
        if (verb !== 'rsync' && opt.length >= 3 && '--target-directory'.startsWith(opt)) {
          opaque = true;
          const val = inlineVal !== null ? inlineVal : args[++i];
          if (val) targetDirs.push(val);
          continue;
        }
        if (inlineVal === null && spec.longBool.has(opt)) continue;
        if (spec.longValue.has(opt)) {
          const val = inlineVal !== null ? inlineVal : args[++i];
          if (!val) opaque = true;
          continue;
        }
        opaque = true;
        continue;
      }
      for (let j = 1; j < arg.length; j += 1) {
        const ch = arg[j];
        if (spec.shortBool.includes(ch)) continue;
        if (spec.shortValue.includes(ch)) {
          if (j === arg.length - 1) {
            if (i + 1 < args.length) i += 1;
            else opaque = true;
          }
          break;
        }
        if (verb !== 'rsync' && ch === 't') {
          opaque = true;
          const attached = arg.slice(j + 1);
          const val = attached || args[++i];
          if (val) targetDirs.push(val);
          break;
        }
        opaque = true;
        break;
      }
      continue;
    }
    positionals.push(arg);
  }

  if (verb === 'rsync') {
    if (positionals.length !== 2 || positionals.some((p) => p.endsWith('/') || p.includes(':'))) {
      opaque = true;
    }
  }

  let singleLnBase = '';
  if (targetDirs.length === 0 && verb === 'ln' && positionals.length === 1) {
    singleLnBase = posixBasename(positionals[0]);
    if (!singleLnBase || singleLnBase === '.' || singleLnBase === '..') opaque = true;
  }

  const uniqueDirs = targetDirs.length > 0 ? [...new Set(targetDirs)] : [];
  let activeCleanDir = null;
  let srcEnd = 0;
  let synthLimitExceeded = false;
  if (uniqueDirs.length === 1 && positionals.length > 0) {
    activeCleanDir = normalizePosixPath(uniqueDirs[0]);
    srcEnd = positionals.length;
  } else if (uniqueDirs.length === 0 && positionals.length >= 2) {
    activeCleanDir = normalizePosixPath(positionals[positionals.length - 1]);
    srcEnd = positionals.length - 1;
  }
  if (activeCleanDir !== null && (activeCleanDir.length > COPY_MOVE_MAX_DIR_LEN || activeCleanDir.length * srcEnd > COPY_MOVE_MAX_SYNTH_BYTES)) {
    opaque = true;
    synthLimitExceeded = true;
  }
  if (!collectTargets) return { opaque, targets: [] };

  const targets = new Set();
  for (const dir of uniqueDirs) targets.add(dir);
  for (const pos of positionals) targets.add(pos);

  if (activeCleanDir !== null && !synthLimitExceeded) {
    const prefix = (activeCleanDir === '' || activeCleanDir === '.') ? '' : `${activeCleanDir}/`;
    const seenBases = new Set();
    for (let k = 0; k < srcEnd; k += 1) {
      const base = posixBasename(positionals[k]);
      if (!base || base === '.' || base === '..' || seenBases.has(base)) continue;
      seenBases.add(base);
      targets.add(prefix ? `${prefix}${base}` : base);
    }
  } else if (singleLnBase && singleLnBase !== '.' && singleLnBase !== '..') {
    targets.add(singleLnBase);
  }

  return { opaque, targets: [...targets] };
}

export function isOpaqueCopyMoveArgs(verb, args) {
  return analyzeCopyMoveArgs(verb, args, { collectTargets: false }).opaque;
}

export function isRecursiveCopyArgs(args) {
  return isOpaqueCopyMoveArgs('cp', args);
}

export function isOpaqueRsyncArgs(args) {
  return isOpaqueCopyMoveArgs('rsync', args);
}

export function isOpaqueChmodChownArgs(args) {
  let afterDoubleDash = false;
  let sawPositional = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === '(' || arg === ')') continue;
    if (!afterDoubleDash && arg === '--') { afterDoubleDash = true; continue; }
    if (!afterDoubleDash && arg.startsWith('-') && arg.length > 1) {
      if (sawPositional) return true;
      if (arg.startsWith('--')) {
        if (!CHMOD_CHOWN_SAFE_LONG.has(arg)) return true;
        continue;
      }
      for (let j = 1; j < arg.length; j += 1) {
        if (!CHMOD_CHOWN_SAFE_SHORT.includes(arg[j])) return true;
      }
      continue;
    }
    sawPositional = true;
  }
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
  if (verb === 'npm') {
    for (const target of analyzeNpmArgs(args).targets) out.add(target);
    return;
  }
  if (COPY_MOVE_VERBS.has(verb)) {
    for (const target of analyzeCopyMoveArgs(verb, args).targets) out.add(target);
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

export const FIND_MUTATING_FLAGS = new Set([
  '-delete', '-exec', '-execdir', '-ok', '-okdir',
  '-fls', '-fprint', '-fprint0', '-fprintf',
]);
const FIND_OPAQUE_FLAGS = new Set([
  '-exec', '-execdir', '-ok', '-okdir',
  '-fls', '-fprint', '-fprint0', '-fprintf',
]);
const FIND_PATTERN_VALUE_FLAGS = new Set([
  '-name', '-iname', '-path', '-ipath', '-wholename', '-iwholename',
  '-regex', '-iregex', '-lname', '-ilname',
]);
export const FIND_CWD_FLAGS = new Set(['-execdir', '-okdir']);

export function isOpaqueFindArgs(args, rawSeg = '') {
  if (args.some((a) => FIND_OPAQUE_FLAGS.has(a))) return true;
  if (!args.includes('-delete')) return false;
  if (rawSeg) {
    if (/[<>]/.test(rawSeg)) return true;
    const findMatch = /(?:^|[ \t])find(?=$|[ \t])/.exec(rawSeg);
    const delMatch = /[ \t]-delete(?=$|[ \t])/.exec(rawSeg);
    if (!findMatch || !delMatch || delMatch.index < findMatch.index) return true;
  }
  return args.some((a) => (
    a === '-L' || a === '-H' || a === '-follow' ||
    a === '-files0-from' || a.startsWith('-files0-from=') || /[\n;|&]/.test(a)
  ));
}

export function hasObfuscatedOption(u) {
  if (!u.argObfuscated || u.argObfuscated.length === 0) return false;
  for (let i = 0; i < u.args.length; i += 1) {
    const arg = u.args[i];
    if (arg === '--') break;
    if (u.verb === 'find' && FIND_PATTERN_VALUE_FLAGS.has(arg)) {
      if (u.argObfuscated[i]) return true;
      i += 1;
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1 && u.argObfuscated[i]) return true;
  }
  return false;
}

const SINGLE_LITERAL_INTERPRETER_WRITES = [
  /^[ \t]*node[ \t]+(?:-[ep]|--eval|--print)[ \t]+"require\('(?:node:)?fs'\)\.(?:writeFileSync|appendFileSync)\('([A-Za-z0-9_./-]+)',[ \t]*'[^'"\\$`\0\r\n]*'\);?"[ \t]*$/,
  /^[ \t]*node[ \t]+(?:-[ep]|--eval|--print)[ \t]+'require\("(?:node:)?fs"\)\.(?:writeFileSync|appendFileSync)\("([A-Za-z0-9_./-]+)",[ \t]*"[^'"\\$`\0\r\n]*"\);?'[ \t]*$/,
  /^[ \t]*python3?[ \t]+-c[ \t]+"open\('([A-Za-z0-9_./-]+)',[ \t]*'[wa]'\)\.write\('[^'"\\$`\0\r\n]*'\)"[ \t]*$/,
  /^[ \t]*python3?[ \t]+-c[ \t]+'open\("([A-Za-z0-9_./-]+)",[ \t]*"[wa]"\)\.write\("[^'"\\$`\0\r\n]*"\)'[ \t]*$/,
  /^[ \t]*ruby[ \t]+-e[ \t]+"File\.write\('([A-Za-z0-9_./-]+)',[ \t]*'[^'"\\$`\0\r\n]*'\)"[ \t]*$/,
  /^[ \t]*ruby[ \t]+-e[ \t]+'File\.write\("([A-Za-z0-9_./-]+)",[ \t]*"[^'"\\$`#\0\r\n]*"\)'[ \t]*$/,
];

export function singleLiteralInterpreterWriteTarget(text) {
  for (const re of SINGLE_LITERAL_INTERPRETER_WRITES) {
    const m = re.exec(text);
    if (m) return m[1];
  }
  return null;
}

const NPM_OPAQUE_SUBCOMMANDS = new Set([
  'i', 'ci', 'update', 'up', 'upgrade', 'uninstall', 'un', 'remove', 'rm',
  'r', 'add', 'rebuild', 'rb', 'link', 'ln', 'unlink', 'it', 'install-test',
]);
const NPM_PURE_REGISTRY_SPEC_RE = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*(?:@[A-Za-z0-9._^~>=<*-]+)?$/;
const NPM_TARBALL_EXT_RE = /\.(?:tgz|tar\.gz|tar)$/i;
const NPM_INSTALL_TARGET_PATHS = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'node_modules'];

export function analyzeNpmArgs(args, isCompoundOrRedirected = false) {
  const clean = args.filter((a) => a && a !== '(' && a !== ')');
  const sub = clean[0] ?? '';
  if (NPM_OPAQUE_SUBCOMMANDS.has(sub) || (sub.startsWith('-') && !isSafeVersionOrHelpOnly('npm', clean))) {
    return { mutating: true, opaque: true, targets: NPM_INSTALL_TARGET_PATHS };
  }
  if (sub !== 'install') {
    return { mutating: false, opaque: false, targets: [] };
  }
  const rest = clean.slice(1);
  const isSinglePureRegistryPkg =
    !isCompoundOrRedirected &&
    rest.length === 1 &&
    !rest[0].startsWith('-') &&
    !rest[0].includes('..') &&
    !rest[0].includes(':') &&
    !NPM_TARBALL_EXT_RE.test(rest[0]) &&
    NPM_PURE_REGISTRY_SPEC_RE.test(rest[0]);
  return {
    mutating: true,
    opaque: !isSinglePureRegistryPkg,
    targets: NPM_INSTALL_TARGET_PATHS,
  };
}
