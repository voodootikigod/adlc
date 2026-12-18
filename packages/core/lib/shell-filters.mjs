// Strict safe-flag allowlist analyzers for file-writing downloaders, package
// managers, and filter utilities (`curl`, `wget`, `sort`, `uniq`, `xxd`, `file`,
// `npm`). Internal helper module imported by shell-targets.mjs / shell.mjs.

import { isSafeVersionOrHelpOnly } from './shell-prefix.mjs';

const CURL_SAFE_BOOL_LONG = new Set([
  '--silent', '--show-error', '--fail', '--location', '--head', '--include',
  '--insecure', '--verbose', '--get', '--no-buffer', '--compressed',
  '--ipv4', '--ipv6',
]);
const CURL_SAFE_VALUE_LONG = new Set([
  '--request', '--header', '--data', '--data-raw', '--data-urlencode',
  '--data-binary', '--user-agent', '--referer', '--user',
  '--max-time', '--connect-timeout',
]);
const CURL_SAFE_BOOL_SHORT = new Set(['s', 'S', 'f', 'L', 'I', 'i', 'k', 'v', 'G', 'N', '0', '4', '6']);
const CURL_SAFE_VALUE_SHORT = new Set(['X', 'H', 'd', 'A', 'e', 'u', 'm']);

const WGET_SAFE_BOOL_LONG = new Set([
  '--quiet', '--no-verbose', '--server-response', '--no-check-certificate',
  '--inet4-only', '--inet6-only',
]);
const WGET_SAFE_VALUE_LONG = new Set([
  '--header', '--timeout', '--tries', '--user-agent', '--referer',
]);
const WGET_SAFE_BOOL_SHORT = new Set(['q', 'S', '4', '6']);
const WGET_SAFE_VALUE_SHORT = new Set(['T', 't', 'U']);

const SORT_SAFE_BOOL_LONG = new Set([
  '--ignore-leading-blanks', '--dictionary-order', '--ignore-case',
  '--general-numeric-sort', '--human-numeric-sort', '--month-sort',
  '--numeric-sort', '--random-sort', '--reverse', '--version-sort',
  '--check', '--merge', '--unique', '--zero-terminated', '--stable',
]);
const SORT_SAFE_VALUE_LONG = new Set([
  '--key', '--field-separator', '--buffer-size', '--parallel',
]);
const SORT_SAFE_BOOL_SHORT = new Set([
  'b', 'd', 'f', 'g', 'i', 'M', 'h', 'n', 'R', 'r', 'V', 'c', 'C', 'm', 'u', 'z', 's',
]);
const SORT_SAFE_VALUE_SHORT = new Set(['k', 't', 'S']);

const UNIQ_SAFE_BOOL_LONG = new Set([
  '--count', '--repeated', '--all-repeated', '--ignore-case', '--unique',
  '--zero-terminated', '--help', '--version',
]);
const UNIQ_VALUE_FLAGS = new Set(['-f', '-s', '-w', '--skip-fields', '--skip-chars', '--check-chars']);
const XXD_VALUE_FLAGS = new Set(['-c', '-cols', '-g', '-groupsize', '-l', '-len', '-o', '-s', '-seek', '-n', '-name', '-R']);
const XXD_SINGLE_DASH_LONG = new Set([
  '-autoskip', '-bits', '-capitalize', '-decimal', '-ebcdic', '-endian',
  '-help', '-include', '-plain', '-postscript', '-ps', '-upper', '-version',
]);

export function analyzeCurlArgs(args) {
  if (isSafeVersionOrHelpOnly('curl', args)) return { mutating: false, opaque: false, targets: [] };
  let mutating = false;
  let opaque = false;
  let outputCount = 0;
  const targets = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') break;
    if (!arg || arg === '(' || arg === ')' || arg === '-') continue;
    if (!arg.startsWith('-')) continue;

    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : arg.slice(eqIdx + 1);
      if (opt === '--output') {
        mutating = true;
        outputCount += 1;
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val) targets.push(val);
        else opaque = true;
        continue;
      }
      if (inlineVal === null && CURL_SAFE_BOOL_LONG.has(opt)) continue;
      if (CURL_SAFE_VALUE_LONG.has(opt)) {
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val === undefined) { mutating = true; opaque = true; }
        continue;
      }
      mutating = true;
      opaque = true;
      continue;
    }

    for (let j = 1; j < arg.length; j += 1) {
      const ch = arg[j];
      if (CURL_SAFE_BOOL_SHORT.has(ch)) continue;
      if (ch === 'o') {
        mutating = true;
        outputCount += 1;
        const attached = arg.slice(j + 1);
        if (attached) targets.push(attached);
        else if (args[i + 1]) targets.push(args[++i]);
        else opaque = true;
        break;
      }
      if (CURL_SAFE_VALUE_SHORT.has(ch)) {
        if (j === arg.length - 1) {
          if (i + 1 < args.length) i += 1;
          else { mutating = true; opaque = true; }
        }
        break;
      }
      mutating = true;
      opaque = true;
      break;
    }
  }

  if (outputCount > 1 || targets.some((t) => t.includes('#'))) opaque = true;
  return { mutating, opaque, targets };
}

export function analyzeWgetArgs(args) {
  if (isSafeVersionOrHelpOnly('wget', args)) return { mutating: false, opaque: false, targets: [] };
  let opaque = false;
  let outputCount = 0;
  const targets = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') break;
    if (!arg || arg === '(' || arg === ')' || arg === '-') continue;
    if (!arg.startsWith('-')) continue;
    if (arg === '-nv') continue;

    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : arg.slice(eqIdx + 1);
      if (opt === '--output-document') {
        outputCount += 1;
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val) targets.push(val);
        else opaque = true;
        continue;
      }
      if (inlineVal === null && WGET_SAFE_BOOL_LONG.has(opt)) continue;
      if (WGET_SAFE_VALUE_LONG.has(opt)) {
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val === undefined) opaque = true;
        continue;
      }
      opaque = true;
      continue;
    }

    for (let j = 1; j < arg.length; j += 1) {
      const ch = arg[j];
      if (WGET_SAFE_BOOL_SHORT.has(ch)) continue;
      if (ch === 'O') {
        outputCount += 1;
        const attached = arg.slice(j + 1);
        if (attached) targets.push(attached);
        else if (args[i + 1]) targets.push(args[++i]);
        else opaque = true;
        break;
      }
      if (WGET_SAFE_VALUE_SHORT.has(ch)) {
        if (j === arg.length - 1) {
          if (i + 1 < args.length) i += 1;
          else opaque = true;
        }
        break;
      }
      opaque = true;
      break;
    }
  }

  if (!opaque && outputCount === 1 && targets[0] === '-') {
    return { mutating: false, opaque: false, targets: [] };
  }
  if (outputCount !== 1) opaque = true;
  return { mutating: true, opaque, targets };
}

export function analyzeSortArgs(args) {
  if (isSafeVersionOrHelpOnly('sort', args)) return { mutating: false, opaque: false, targets: [] };
  let mutating = false;
  let opaque = false;
  const targets = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') break;
    if (!arg || arg === '(' || arg === ')' || arg === '-') continue;
    if (!arg.startsWith('-')) continue;

    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : arg.slice(eqIdx + 1);
      if (opt.length >= 3 && '--output'.startsWith(opt)) {
        mutating = true;
        opaque = true;
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val) targets.push(val);
        continue;
      }
      if (inlineVal === null && SORT_SAFE_BOOL_LONG.has(opt)) continue;
      if (SORT_SAFE_VALUE_LONG.has(opt)) {
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val === undefined) { mutating = true; opaque = true; }
        continue;
      }
      mutating = true;
      opaque = true;
      continue;
    }

    for (let j = 1; j < arg.length; j += 1) {
      const ch = arg[j];
      if (SORT_SAFE_BOOL_SHORT.has(ch)) continue;
      if (ch === 'o') {
        mutating = true;
        opaque = true;
        const attached = arg.slice(j + 1);
        if (attached) targets.push(attached);
        else if (args[i + 1]) targets.push(args[++i]);
        break;
      }
      if (SORT_SAFE_VALUE_SHORT.has(ch)) {
        if (j === arg.length - 1) {
          if (i + 1 < args.length) i += 1;
          else { mutating = true; opaque = true; }
        }
        break;
      }
      mutating = true;
      opaque = true;
      break;
    }
  }
  return { mutating, opaque, targets };
}

export function analyzeUniqArgs(args) {
  const positionals = [];
  let afterDoubleDash = false;
  let opaque = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === '(' || arg === ')') continue;
    if (!afterDoubleDash && arg === '--') { afterDoubleDash = true; continue; }
    if (!afterDoubleDash && arg.startsWith('-') && arg.length > 1) {
      if (UNIQ_VALUE_FLAGS.has(arg)) { i += 1; continue; }
      if (arg.startsWith('--')) {
        const eqIdx = arg.indexOf('=');
        const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
        if (UNIQ_VALUE_FLAGS.has(opt) && eqIdx !== -1) continue;
        if (eqIdx === -1 && UNIQ_SAFE_BOOL_LONG.has(opt)) continue;
        opaque = true;
      }
      continue;
    }
    positionals.push(arg);
  }
  if (opaque || positionals.length >= 2) {
    return { mutating: true, opaque: true, targets: positionals.length >= 2 ? [positionals[1]] : [] };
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

const FILE_SAFE_BOOL_LONG = new Set([
  '--brief', '--mime', '--mime-type', '--mime-encoding',
  '--dereference', '--uncompress', '--keep-going', '--no-pad',
  '--help', '--version',
]);
const FILE_SAFE_BOOL_SHORT = new Set(['b', 'i', 'L', 'z', 'k', 'N', 'h', 'v']);

export function analyzeFileArgs(args) {
  if (isSafeVersionOrHelpOnly('file', args)) return { mutating: false, opaque: false };
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === '(' || arg === ')' || arg === '-') continue;
    if (!afterDoubleDash && arg === '--') { afterDoubleDash = true; continue; }
    if (afterDoubleDash || !arg.startsWith('-')) continue;
    if (arg.startsWith('--')) {
      if (!FILE_SAFE_BOOL_LONG.has(arg)) return { mutating: true, opaque: true };
      continue;
    }
    for (let j = 1; j < arg.length; j += 1) {
      if (!FILE_SAFE_BOOL_SHORT.has(arg[j])) return { mutating: true, opaque: true };
    }
  }
  return { mutating: false, opaque: false };
}

const AWK_DANGEROUS_PROGRAM_RE =
  /[>|@]|::|inplace|\b(?:system|getline|ARGV|ARGC|ENVIRON|SYMTAB|FUNCTAB|PROCINFO|close|fflush|BEGIN|END|BEGINFILE|ENDFILE)\b/i;

/**
 * Analyze an awk/gawk/mawk/nawk segment.
 * Always marks awk invocations opaque (GNU gawk's default AWKPATH includes `.`,
 * so even `-i inplace` without `AWKPATH` set can load a repo-local `inplace.awk`)
 * while still flagging in-place mutations and extracting target files for diagnostics.
 */
export function analyzeAwkSegment(args) {
  let inPlace = false;
  let mutating = false;
  const positionals = [];

  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === '(' || tok === ')') continue;
    if (tok === '--') {
      for (let k = i + 1; k < args.length; k += 1) positionals.push(args[k]);
      break;
    }
    if (tok === '-i' || tok === '--include') {
      const val = args[++i];
      if (val === 'inplace') inPlace = true;
      mutating = true;
      continue;
    }
    if (tok === '-iinplace' || tok === '--include=inplace') {
      inPlace = true;
      mutating = true;
      continue;
    }
    if (tok.startsWith('-i') || tok.startsWith('--include=') || tok === '--in-place' || tok.startsWith('--in-place=')) {
      mutating = true;
      continue;
    }
    if (tok === '-F' || tok === '--field-separator') { i += 1; continue; }
    if (tok.startsWith('-F') || tok.startsWith('--field-separator=')) continue;
    if (tok.startsWith('-')) {
      if (tok === '-f' || tok === '--file' || tok === '-E' || tok === '--exec' || tok === '-l' || tok === '--load') {
        mutating = true;
        i += 1;
      } else if (tok.startsWith('-f') || tok.startsWith('--file=') || tok.startsWith('-E') || tok.startsWith('--exec=') || tok.startsWith('-l') || tok.startsWith('--load=')) {
        mutating = true;
      } else if (tok === '-v' || tok === '--assign' || tok === '-e' || tok === '--source') {
        i += 1;
      }
      continue;
    }
    positionals.push(tok);
  }

  const program = positionals[0] ?? '';
  const files = positionals.slice(1);
  if (AWK_DANGEROUS_PROGRAM_RE.test(program) || args.some((a) => /inplace_suffix|inplace::/i.test(a))) {
    mutating = true;
  }
  return { mutating, opaque: true, inPlace, files };
}
