// bash-shell-decode.mjs — zero-import pure leaf helpers for Bash ANSI-C ($'...')
// and locale ($"...") quote decoding, O(N) brace detection, and raw shell word
// tokenization shared across gitattributes-glob, command-flags, command-verify,
// and gemini-stop-verify (guarantees zero import cycles).

const ANSI_C_SIMPLE = {
  a: '\x07',
  b: '\x08',
  e: '\x1b',
  E: '\x1b',
  f: '\x0c',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\x0b',
  '\\': '\\',
  "'": "'",
  '"': '"',
  '?': '?',
};

function readAnsiCBody(cmd, start) {
  let i = start;
  let out = '';
  let nulHit = false;
  while (i < cmd.length) {
    const ch = cmd[i];
    if (ch === "'") return { value: out, nextIdx: i + 1 };
    if (ch !== '\\') {
      if (ch === '\0') nulHit = true;
      else if (!nulHit) out += ch;
      i += 1;
      continue;
    }
    if (i + 1 >= cmd.length) return { value: out, nextIdx: cmd.length };
    const esc = cmd[i + 1];
    if (Object.prototype.hasOwnProperty.call(ANSI_C_SIMPLE, esc)) {
      if (!nulHit) out += ANSI_C_SIMPLE[esc];
      i += 2;
      continue;
    }
    if (esc === 'x') {
      const m = /^[0-9a-fA-F]{1,2}/.exec(cmd.slice(i + 2, i + 4));
      if (m) {
        const code = parseInt(m[0], 16);
        if (code === 0) nulHit = true;
        else if (!nulHit) out += String.fromCharCode(code);
        i += 2 + m[0].length;
      } else {
        if (!nulHit) out += '\\x';
        i += 2;
      }
      continue;
    }
    if (esc === 'u' || esc === 'U') {
      const m = (esc === 'u' ? /^[0-9a-fA-F]{1,4}/ : /^[0-9a-fA-F]{1,8}/).exec(
        cmd.slice(i + 2, i + (esc === 'u' ? 6 : 10)),
      );
      if (m) {
        const cp = parseInt(m[0], 16);
        if (cp === 0) nulHit = true;
        else if (!nulHit && cp <= 0x10ffff) out += String.fromCodePoint(cp);
        i += 2 + m[0].length;
      } else {
        if (!nulHit) out += `\\${esc}`;
        i += 2;
      }
      continue;
    }
    if (esc >= '0' && esc <= '7') {
      const m = /^[0-7]{1,3}/.exec(cmd.slice(i + 1, i + 4));
      const code = parseInt(m[0], 8) & 0xff;
      if (code === 0) nulHit = true;
      else if (!nulHit) out += String.fromCharCode(code);
      i += 1 + m[0].length;
      continue;
    }
    if (esc === 'c') {
      if (i + 2 >= cmd.length) {
        if (!nulHit) out += '\\c';
        return { value: out, nextIdx: cmd.length };
      }
      const next = cmd[i + 2];
      let code;
      if (next === '\\' && i + 3 < cmd.length && (cmd[i + 3] === '\\' || cmd[i + 3] === "'")) {
        code = cmd[i + 3] === '\\' ? 0x1c : (0x27 ^ 0x40);
        i += 4;
      } else {
        code = next === '?' ? 0x7f : (next.toUpperCase().charCodeAt(0) & 0x1f);
        i += 3;
      }
      if (code === 0) nulHit = true;
      else if (!nulHit) out += String.fromCharCode(code);
      continue;
    }
    if (!nulHit) out += `\\${esc}`;
    i += 2;
  }
  return { value: out, nextIdx: cmd.length };
}

function formatDecodedAnsiC(decoded) {
  if (!/\s/.test(decoded)) return decoded;
  if (!decoded.includes("'")) return `'${decoded}'`;
  if (!/["\\$`]/.test(decoded)) return `"${decoded}"`;
  return decoded;
}

export function decodeBashAnsiCQuotes(cmd) {
  if (typeof cmd !== 'string' || (!cmd.includes("$'") && !cmd.includes('$"')) ) return cmd;
  let out = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < cmd.length; ) {
    const c = cmd[i];
    if (!inSingle && c === '\\' && i + 1 < cmd.length) {
      out += c + cmd[i + 1];
      i += 2;
      continue;
    }
    if (inSingle) {
      if (c === "'") inSingle = false;
      out += c;
      i += 1;
      continue;
    }
    if (inDouble) {
      if (c === '"') inDouble = false;
      out += c;
      i += 1;
      continue;
    }
    if (c === '$' && cmd[i + 1] === "'") {
      const { value, nextIdx } = readAnsiCBody(cmd, i + 2);
      out += formatDecodedAnsiC(value);
      i = nextIdx;
      continue;
    }
    if (c === '$' && cmd[i + 1] === '"') {
      inDouble = true;
      out += '"';
      i += 2;
      continue;
    }
    if (c === "'") inSingle = true;
    else if (c === '"') inDouble = true;
    out += c;
    i += 1;
  }
  return out;
}

export function hasExpandableBrace(s) {
  const open = s.indexOf('{');
  if (open < 0) return false;
  const close = s.lastIndexOf('}');
  if (close <= open + 1) return false;
  const mid = s.slice(open + 1, close);
  return mid.includes(',') || mid.includes('..');
}

export function splitRawShellWords(cmd) {
  const out = [];
  let cur = '';
  let parenDepth = 0;
  for (let i = 0; i < cmd.length; i += 1) {
    const c = cmd[i];
    if (c === '(') { parenDepth += 1; cur += c; continue; }
    if (c === ')') { parenDepth = Math.max(0, parenDepth - 1); cur += c; continue; }
    if (/\s/.test(c) || c === ';' || c === '&' || ((c === '|' || c === '<' || c === '>') && parenDepth === 0)) {
      if (cur) { out.push(cur); cur = ''; }
      continue;
    }
    cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

export function tokenizeCommand(cmd) {
  if (typeof cmd !== 'string') return [];
  const out = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  let m;
  while ((m = re.exec(cmd)) !== null) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

export function findMatchingGroup(pat, start, openCh, closeCh, respectBrackets = openCh !== '{') {
  let depth = 0;
  let inBracket = false;
  for (let i = start; i < pat.length; i += 1) {
    const c = pat[i];
    if (respectBrackets && inBracket) {
      const d = pat[i + 1];
      if (c === '[' && (d === ':' || d === '=' || d === '.')) {
        const cl = pat.indexOf(`${d}]`, i + 2);
        if (cl > i + 1) { i = cl + 1; continue; }
      }
      if (c === ']') inBracket = false;
      continue;
    }
    if (respectBrackets && c === '[') { inBracket = true; continue; }
    if (c === openCh) depth += 1;
    else if (c === closeCh) { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

export function splitTopLevelGroup(str, sep, respectBrackets = sep !== ',') {
  const parts = [];
  let start = 0; let braceD = 0; let parenD = 0; let inBracket = false;
  for (let i = 0; i < str.length; i += 1) {
    const c = str[i];
    if (respectBrackets && inBracket) {
      const d = str[i + 1];
      if (c === '[' && (d === ':' || d === '=' || d === '.')) {
        const cl = str.indexOf(`${d}]`, i + 2);
        if (cl > i + 1) { i = cl + 1; continue; }
      }
      if (c === ']') inBracket = false;
      continue;
    }
    if (respectBrackets && c === '[') { inBracket = true; continue; }
    if (c === '{') braceD += 1;
    else if (c === '}') braceD = Math.max(0, braceD - 1);
    else if (c === '(') parenD += 1;
    else if (c === ')') parenD = Math.max(0, parenD - 1);
    else if (c === sep && braceD === 0 && parenD === 0) {
      parts.push(str.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(str.slice(start));
  return parts;
}

export function lastTopLevelSlash(str) {
  let braceD = 0;
  let last = -1;
  for (let i = 0; i < str.length; i += 1) {
    const c = str[i];
    if (c === '{') braceD += 1;
    else if (c === '}') braceD = Math.max(0, braceD - 1);
    else if ((c === '/' || c === '\\') && braceD === 0) last = i;
  }
  return last;
}

export function expandSlashBraces(cand) {
  if (!cand.includes('{') || (!cand.includes('/') && !cand.includes('\\'))) {
    return { paths: [cand], overflow: false };
  }
  const paths = [];
  const queue = [{ s: cand, d: 0 }];
  let overflow = false;
  while (queue.length > 0) {
    const { s, d } = queue.shift();
    let expanded = false;
    for (let open = s.indexOf('{'); open >= 0; open = s.indexOf('{', open + 1)) {
      const close = findMatchingGroup(s, open, '{', '}', false);
      if (close <= open) continue;
      const inner = s.slice(open + 1, close);
      if (!inner.includes('/') && !inner.includes('\\')) continue;
      const alts = [...new Set(splitTopLevelGroup(inner, ',', false))];
      if (alts.length <= 1) continue;
      if (d >= 4 || paths.length + queue.length + alts.length > 64) {
        overflow = true;
        break;
      }
      const pre = s.slice(0, open);
      const post = s.slice(close + 1);
      for (const alt of alts) queue.push({ s: `${pre}${alt}${post}`, d: d + 1 });
      expanded = true;
      break;
    }
    if (overflow) break;
    if (!expanded) paths.push(s);
  }
  return { paths, overflow };
}
