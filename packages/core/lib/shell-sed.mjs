// Command-wrapper unwrapping and character-level linear-time sed script analyzer.

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

function baseVerb(word) {
  if (!word) return '';
  const idx = word.lastIndexOf('/');
  return idx === -1 ? word : word.slice(idx + 1);
}

/**
 * Strip leading grouping tokens, env assignments, and command wrappers
 * (`env`, `command`, `builtin`, `nohup`, `nice`, `time`, `sudo`).
 */
export function unwrapCommandPrefix(words) {
  const envAssignments = [];
  let changesCwd = false;
  let opaque = false;
  let idx = 0;

  while (idx < words.length && (words[idx] === '(' || words[idx] === '{' || words[idx] === '!')) {
    idx += 1;
  }

  while (idx < words.length) {
    const tok = words[idx];
    if (ENV_ASSIGNMENT_RE.test(tok)) {
      envAssignments.push(tok.slice(0, tok.indexOf('=')));
      idx += 1;
      continue;
    }
    const v = baseVerb(tok);
    if (v === 'env') {
      idx += 1;
      while (idx < words.length) {
        const arg = words[idx];
        if (arg === '--') { idx += 1; break; }
        if (ENV_ASSIGNMENT_RE.test(arg)) {
          envAssignments.push(arg.slice(0, arg.indexOf('=')));
          idx += 1;
          continue;
        }
        if (!arg.startsWith('-') || arg === '-') break;
        if (arg === '-C' || arg === '--chdir') { changesCwd = true; idx += 2; continue; }
        if (arg.startsWith('-C') || arg.startsWith('--chdir=')) { changesCwd = true; idx += 1; continue; }
        if (arg === '-S' || arg === '--split-string') { opaque = true; idx += 2; continue; }
        if (arg.startsWith('-S') || arg.startsWith('--split-string=')) { opaque = true; idx += 1; continue; }
        if (arg === '-u' || arg === '--unset') { idx += 2; continue; }
        if (/^-[a-zA-Z]+$/.test(arg)) {
          if (arg.includes('C')) { changesCwd = true; idx += arg.endsWith('C') ? 2 : 1; continue; }
          if (arg.includes('S')) { opaque = true; idx += arg.endsWith('S') ? 2 : 1; continue; }
          if (arg.endsWith('u')) { idx += 2; continue; }
        }
        idx += 1;
      }
      continue;
    }
    if (v === 'command' || v === 'builtin' || v === 'time' || v === 'nohup') {
      idx += 1;
      while (idx < words.length && (words[idx] === '-p' || words[idx] === '--')) {
        const stop = words[idx] === '--';
        idx += 1;
        if (stop) break;
      }
      continue;
    }
    if (v === 'nice') {
      idx += 1;
      while (idx < words.length && words[idx].startsWith('-')) {
        idx += words[idx] === '-n' ? 2 : 1;
      }
      continue;
    }
    if (v === 'sudo') {
      idx += 1;
      while (idx < words.length && words[idx].startsWith('-')) {
        const arg = words[idx];
        if (arg === '--') { idx += 1; break; }
        if (arg === '-D' || arg === '--chdir') { changesCwd = true; idx += 2; continue; }
        if (arg.startsWith('--chdir=')) { changesCwd = true; idx += 1; continue; }
        if (arg === '-u' || arg === '-g' || arg === '-h' || arg === '-p' || arg === '-C' || arg === '-T') {
          idx += 2;
          continue;
        }
        idx += 1;
      }
      continue;
    }
    break;
  }

  const rawVerb = words[idx] ?? '';
  return { rawVerb, verb: baseVerb(rawVerb), args: words.slice(idx + 1), envAssignments, changesCwd, opaque };
}

function skipDelimited(script, pos, delim) {
  let i = pos;
  while (i < script.length) {
    if (script[i] === '\\') { i += 2; continue; }
    if (script[i] === delim) return i + 1;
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
  if (ch === '/') {
    const end = skipDelimited(script, i + 1, '/');
    return end === -1 ? script.length : end;
  }
  if (ch === '\\' && i + 1 < script.length) {
    const end = skipDelimited(script, i + 2, script[i + 1]);
    return end === -1 ? script.length : end;
  }
  return pos;
}

/**
 * Character-level linear-time analyzer for a single `sed` command segment's args.
 * Detects in-place flags (`-i`, `-ibak`, `-ni`, `--in-place`), script files
 * (`-f`, `--file`), write commands (`w`/`W`, `s/.../w`), and exec (`e`, `s/.../e`).
 */
export function analyzeSedSegment(args) {
  let quiet = false;
  let mutating = false;
  let opaque = false;
  let hasExplicitScript = false;
  const scripts = [];
  const positionals = [];
  const writeTargets = [];

  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === '--') { positionals.push(...args.slice(i + 1)); break; }
    if (tok === '--in-place' || tok.startsWith('--in-place=')) { mutating = true; continue; }
    if (tok === '--file' || tok.startsWith('--file=')) {
      mutating = true; opaque = true; hasExplicitScript = true;
      if (tok === '--file') i += 1;
      continue;
    }
    if (tok === '--expression') {
      hasExplicitScript = true;
      if (i + 1 < args.length) scripts.push(args[++i]);
      continue;
    }
    if (tok.startsWith('--expression=')) {
      hasExplicitScript = true;
      scripts.push(tok.slice('--expression='.length));
      continue;
    }
    if (tok === '--quiet' || tok === '--silent') { quiet = true; continue; }
    if (tok.startsWith('-') && tok.length > 1 && !tok.startsWith('--')) {
      for (let j = 1; j < tok.length; j += 1) {
        const fl = tok[j];
        if (fl === 'i') { mutating = true; break; }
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
          break;
        }
        if (fl === 'n') quiet = true;
      }
      continue;
    }
    positionals.push(tok);
  }

  if (!hasExplicitScript && positionals.length > 0) scripts.push(positionals.shift());

  for (const script of scripts) {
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
      while (pos < script.length && (script[pos] === ' ' || script[pos] === '\t')) pos += 1;
      if (pos < script.length && script[pos] === ',') pos = skipSedAddress(script, pos + 1);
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
        mutating = true; opaque = true;
        const nl = script.indexOf('\n', pos);
        pos = nl === -1 ? script.length : nl + 1;
        continue;
      }
      if (cmd === 's') {
        if (pos >= script.length) { mutating = true; opaque = true; break; }
        const delim = script[pos];
        const afterPat = skipDelimited(script, pos + 1, delim);
        if (afterPat === -1) { mutating = true; opaque = true; break; }
        const afterRep = skipDelimited(script, afterPat, delim);
        if (afterRep === -1) { mutating = true; opaque = true; break; }
        pos = afterRep;
        while (pos < script.length && !/[\s;}\n\r]/.test(script[pos])) {
          const flag = script[pos++];
          if (flag === 'e') { mutating = true; opaque = true; }
          else if (flag === 'w' || flag === 'W') {
            mutating = true;
            const nl = script.indexOf('\n', pos);
            const rawTarget = (nl === -1 ? script.slice(pos) : script.slice(pos, nl)).trim();
            if (rawTarget) writeTargets.push(rawTarget);
            pos = nl === -1 ? script.length : nl + 1;
            break;
          }
        }
        continue;
      }
      if (cmd === 'y') {
        if (pos >= script.length) break;
        const delim = script[pos];
        const afterSrc = skipDelimited(script, pos + 1, delim);
        if (afterSrc === -1) break;
        const afterDst = skipDelimited(script, afterSrc, delim);
        pos = afterDst === -1 ? script.length : afterDst;
        continue;
      }
      if ('aicrRbtT:'.includes(cmd)) {
        const nl = script.indexOf('\n', pos);
        pos = nl === -1 ? script.length : nl + 1;
      }
    }
  }

  return { quiet, mutating, opaque, writeTargets };
}
