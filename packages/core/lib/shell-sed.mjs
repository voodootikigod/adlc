// Character-level linear-time sed script analyzer (plus prefix-unwrapper re-export).

export { unwrapCommandPrefix } from './shell-prefix.mjs';

function skipBracketClass(script, openIdx) {
  let i = openIdx + 1;
  if (i >= script.length) return -1;
  if (script[i] === '^') i += 1;
  if (i < script.length && script[i] === ']') i += 1;
  while (i < script.length) {
    const ch = script[i];
    if (ch === ']') return i + 1;
    if (ch === '[' && i + 1 < script.length && (script[i + 1] === ':' || script[i + 1] === '=' || script[i + 1] === '.')) {
      const closeIdx = script.indexOf(`${script[i + 1]}]`, i + 2);
      if (closeIdx === -1) return -1;
      i = closeIdx + 2;
      continue;
    }
    i += 1;
  }
  return -1;
}

function skipDelimited(script, pos, delim, regexMode = false) {
  let i = pos;
  while (i < script.length) {
    if (script[i] === '\\') { i += 2; continue; }
    if (script[i] === delim) return i + 1;
    if (regexMode && script[i] === '[') {
      const next = skipBracketClass(script, i);
      if (next === -1) return -1;
      i = next;
      continue;
    }
    i += 1;
  }
  return -1;
}

function skipSedAddress(script, pos) {
  let i = pos;
  while (i < script.length && (script[i] === ' ' || script[i] === '\t')) i += 1;
  if (i >= script.length) return i;
  const ch = script[i];
  if (ch >= '0' && ch <= '9') {
    while (i < script.length && script[i] >= '0' && script[i] <= '9') i += 1;
    if (script[i] === '~') {
      i += 1;
      while (i < script.length && script[i] >= '0' && script[i] <= '9') i += 1;
    }
    return i;
  }
  if (ch === '$') return i + 1;
  if (ch === '+' || ch === '~') {
    i += 1;
    while (i < script.length && script[i] >= '0' && script[i] <= '9') i += 1;
    return i;
  }
  if (ch === '/' || (ch === '\\' && i + 1 < script.length)) {
    const start = ch === '/' ? i + 1 : i + 2;
    const delim = ch === '/' ? '/' : script[i + 1];
    const end = skipDelimited(script, start, delim, true);
    if (end === -1) return -1;
    let k = end;
    while (k < script.length && (script[k] === 'I' || script[k] === 'M')) k += 1;
    return k;
  }
  return pos;
}

const SED_SAFE_LONG_BOOL_FLAGS = new Set([
  '--quiet', '--silent', '--regexp-extended', '--posix',
  '--unbuffered', '--separate', '--null-data', '--sandbox',
]);
const SED_SAFE_SHORT_BOOL_FLAGS = new Set(['n', 'r', 'E', 'u', 's', 'z']);
const SED_SAFE_SUB_FLAGS = new Set(['g', 'p', 'i', 'I', 'm', 'M', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
const SED_SUBST_SCRIPT_RE = /^[0-9$,/\\!\s]*[sy]([^\w\s\\]).*\1/;

function scanSedScript(script) {
  let mutating = false;
  let opaque = false;
  let hasExec = false;
  const writeTargets = [];
  let pos = 0;

  while (pos < script.length) {
    while (pos < script.length && /[\s;{}\n\r]/.test(script[pos])) pos += 1;
    if (pos >= script.length) break;
    if (script[pos] === '#') {
      const nl = script.indexOf('\n', pos);
      pos = nl === -1 ? script.length : nl + 1;
      continue;
    }
    pos = skipSedAddress(script, pos);
    if (pos === -1) { mutating = true; opaque = true; break; }
    while (pos < script.length && (script[pos] === ' ' || script[pos] === '\t')) pos += 1;
    if (pos < script.length && script[pos] === ',') {
      pos = skipSedAddress(script, pos + 1);
      if (pos === -1) { mutating = true; opaque = true; break; }
    }
    while (pos < script.length && (script[pos] === ' ' || script[pos] === '\t' || script[pos] === '!')) pos += 1;
    if (pos >= script.length) break;

    const cmd = script[pos++];
    if (cmd === '{' || cmd === '}' || cmd === ';') continue;
    if (cmd === 'w' || cmd === 'W') {
      mutating = true;
      const nl = script.indexOf('\n', pos);
      const rawTarget = (nl === -1 ? script.slice(pos) : script.slice(pos, nl)).trim();
      if (rawTarget) writeTargets.push(rawTarget);
      pos = nl === -1 ? script.length : nl + 1;
      continue;
    }
    if (cmd === 'e') {
      mutating = true; opaque = true; hasExec = true;
      const nl = script.indexOf('\n', pos);
      pos = nl === -1 ? script.length : nl + 1;
      continue;
    }
    if (cmd === 's') {
      if (pos >= script.length) { mutating = true; opaque = true; break; }
      const delim = script[pos];
      const afterPat = skipDelimited(script, pos + 1, delim, true);
      if (afterPat === -1) { mutating = true; opaque = true; break; }
      const afterRep = skipDelimited(script, afterPat, delim, false);
      if (afterRep === -1) { mutating = true; opaque = true; break; }
      pos = afterRep;
      while (pos < script.length && script[pos] !== ';' && script[pos] !== '}' && script[pos] !== '\n' && script[pos] !== '\r') {
        const flag = script[pos++];
        if (flag === ' ' || flag === '\t') continue;
        if (flag === 'e') { mutating = true; opaque = true; hasExec = true; }
        else if (flag === 'w' || flag === 'W') {
          mutating = true;
          const nl = script.indexOf('\n', pos);
          const rawTarget = (nl === -1 ? script.slice(pos) : script.slice(pos, nl)).trim();
          if (rawTarget) writeTargets.push(rawTarget);
          pos = nl === -1 ? script.length : nl + 1;
          break;
        } else if (!SED_SAFE_SUB_FLAGS.has(flag)) {
          mutating = true; opaque = true;
        }
      }
      continue;
    }
    if (cmd === 'y') {
      if (pos >= script.length) { mutating = true; opaque = true; break; }
      const delim = script[pos];
      const afterSrc = skipDelimited(script, pos + 1, delim, false);
      if (afterSrc === -1) { mutating = true; opaque = true; break; }
      const afterDst = skipDelimited(script, afterSrc, delim, false);
      if (afterDst === -1) { mutating = true; opaque = true; break; }
      pos = afterDst;
      continue;
    }
    if ('aicrR'.includes(cmd)) {
      const nl = script.indexOf('\n', pos);
      pos = nl === -1 ? script.length : nl + 1;
      continue;
    }
    if (':btTqQlv'.includes(cmd)) {
      while (pos < script.length && (script[pos] === ' ' || script[pos] === '\t' || script[pos] === '\v' || script[pos] === '\f' || script[pos] === '\r')) {
        pos += 1;
      }
      while (pos < script.length && !/[\s;{}\n\r#]/.test(script[pos])) {
        pos += 1;
      }
      continue;
    }
    if ('pPdDnNhHgGx=zF'.includes(cmd)) continue;
    mutating = true; opaque = true;
    break;
  }

  return { mutating, opaque, hasExec, writeTargets };
}

/**
 * Character-level linear-time analyzer for a single `sed` command segment's args.
 * Enforces an explicit safe-flag allowlist and detects in-place backup suffixes,
 * BSD `-i <ext>` script shifts, script files, write commands (`w`/`W`, `s/.../w`),
 * exec (`e`, `s/.../e`), and bracket-aware regex addresses/patterns.
 */
export function analyzeSedSegment(args) {
  let quiet = false;
  let inPlace = false;
  let bareInPlace = false;
  let mutating = false;
  let opaque = false;
  let hasExplicitScript = false;
  const scripts = [];
  const positionals = [];
  const writeTargets = [];

  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === '--') {
      for (let k = i + 1; k < args.length; k += 1) positionals.push(args[k]);
      break;
    }
    if (tok.startsWith('-') && tok.length > 1 && positionals.length > 0) {
      mutating = true;
      opaque = true;
    }
    if (tok === '--in-place') {
      inPlace = true; bareInPlace = true; mutating = true;
      if (args[i + 1] === '') opaque = true;
      continue;
    }
    if (tok.startsWith('--in-place=')) {
      inPlace = true; mutating = true; opaque = true;
      continue;
    }
    if (tok === '--file' || tok.startsWith('--file=')) {
      mutating = true; opaque = true; hasExplicitScript = true;
      if (tok === '--file') i += 1;
      continue;
    }
    if (tok === '--expression') {
      hasExplicitScript = true;
      if (i + 1 < args.length) scripts.push(args[++i]);
      else { mutating = true; opaque = true; }
      continue;
    }
    if (tok.startsWith('--expression=')) {
      hasExplicitScript = true;
      scripts.push(tok.slice('--expression='.length));
      continue;
    }
    if (tok === '--line-length') {
      if (i + 1 < args.length) i += 1;
      else { mutating = true; opaque = true; }
      continue;
    }
    if (tok.startsWith('--line-length=')) continue;
    if (SED_SAFE_LONG_BOOL_FLAGS.has(tok)) {
      if (tok === '--quiet' || tok === '--silent') quiet = true;
      continue;
    }
    if (tok.startsWith('--')) {
      mutating = true; opaque = true;
      continue;
    }
    if (tok.startsWith('-') && tok.length > 1) {
      for (let j = 1; j < tok.length; j += 1) {
        const fl = tok[j];
        if (fl === 'i') {
          inPlace = true; mutating = true;
          if (j < tok.length - 1) {
            opaque = true;
          } else {
            bareInPlace = true;
            if (args[i + 1] === '') opaque = true;
          }
          break;
        }
        if (fl === 'f') {
          mutating = true; opaque = true; hasExplicitScript = true;
          if (j === tok.length - 1) i += 1;
          break;
        }
        if (fl === 'e') {
          hasExplicitScript = true;
          const inline = tok.slice(j + 1);
          if (inline.length > 0) scripts.push(inline);
          else if (i + 1 < args.length) scripts.push(args[++i]);
          else { mutating = true; opaque = true; }
          break;
        }
        if (fl === 'l') {
          if (j === tok.length - 1) {
            if (i + 1 < args.length) i += 1;
            else { mutating = true; opaque = true; }
          }
          break;
        }
        if (SED_SAFE_SHORT_BOOL_FLAGS.has(fl)) {
          if (fl === 'n') quiet = true;
          continue;
        }
        mutating = true; opaque = true;
        break;
      }
      continue;
    }
    positionals.push(tok);
  }

  if (bareInPlace && !hasExplicitScript) {
    if (positionals.length === 0) {
      opaque = true;
    } else if (positionals[0] === '') {
      opaque = true;
      positionals.shift();
      if (positionals.length > 0) scripts.push(positionals.shift());
    } else if (positionals.length >= 3) {
      const first = positionals.shift();
      scripts.push(first);
      if (/^\./.test(first) || first.includes('*') || !SED_SUBST_SCRIPT_RE.test(first)) {
        opaque = true;
      }
      const bsdCandidate = scanSedScript(positionals[0]);
      if (bsdCandidate.hasExec || bsdCandidate.writeTargets.length > 0) {
        opaque = true;
        for (const t of bsdCandidate.writeTargets) writeTargets.push(t);
      }
    } else {
      scripts.push(positionals.shift());
    }
  } else if (!hasExplicitScript && positionals.length > 0) {
    scripts.push(positionals.shift());
  } else if (bareInPlace) {
    if (
      positionals.length === 0 ||
      positionals.length >= 2 ||
      positionals[0] === '' ||
      (positionals[0].startsWith('.') && !positionals[0].startsWith('./')) ||
      positionals[0].includes('*')
    ) {
      opaque = true;
    }
  }

  for (const script of scripts) {
    const res = scanSedScript(script);
    if (res.mutating) mutating = true;
    if (res.opaque) opaque = true;
    for (const t of res.writeTargets) writeTargets.push(t);
  }

  return { quiet, inPlace, mutating, opaque, writeTargets, files: [...positionals] };
}
