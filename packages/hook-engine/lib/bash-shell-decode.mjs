// bash-shell-decode.mjs — zero-import pure leaf helpers for strict/fail-closed Bash
// ANSI-C ($'...') and locale ($"...") quote decoding, prefix-independent O(N)
// mixed-quoted glob delimiter detection, brace expansion, and raw shell word tokenization.

const ANSI_C_SIMPLE = { a: '\x07', b: '\x08', e: '\x1b', E: '\x1b', f: '\x0c', n: '\n', r: '\r', t: '\t', v: '\x0b', '\\': '\\', "'": "'", '"': '"', '?': '?' };
const STRICT_COMPLEX_RE = /[#\n\r`]|<<|\$\(|\$\{|\[\[|\(\(|\$\[/;
const ANSI_C_THREAT_RE = /(?:^|[/\\\s])\.|\.\.|[*?[\]{}]|gitattributes|adlc|booster|env\.local|master-?key|auth-?key|session-?secret|tickets?\.json|transcript|dotglob|GLOBIGNORE/i;

const isExtglobOp = (ch) => ch === '@' || ch === '?' || ch === '*' || ch === '+' || ch === '!'; const isCloseExp = (c) => c === ')' || c === '}' || c === '`';
const isBashWs = (s, i) => { const c = s[i]; return c === ' ' || c === '\t' || c === '\n' || (c === '\r' && s[i + 1] === '\n'); };
const isDotBoundary = (ch) => ch === '/' || ch === '\\' || ch === '{' || ch === ',' || ch === '(' || ch === '|' || ch === '=';
const isVarCh = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_'; const stripLineCont = (s) => s.replace(/(\\\\)|\\\r?\n/g, '$1');
const isSafePostSep = (c) => !c || c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === ';' || c === '&' || c === '|' || c === ')' || c === '<' || c === '>';
const isPreSqBoundary = (c) => !c || c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '=' || c === ';' || c === '&' || c === '|' || c === '(' || c === '<' || c === '>' || c === ',';
const skipContAt = (s, pos, on) => { let k = pos; while (on && s[k] === '\\' && (s[k + 1] === '\n' || (s[k + 1] === '\r' && s[k + 2] === '\n'))) k += s[k + 1] === '\r' ? 3 : 2; return k; };
const skipSimpleParam = (s, b) => { if (s[b] !== '{') return -1; for (let i = b + 1; i < s.length; i += 1) { if (s[i] === '}') return i + 1; if (/[\s"'\\`$({[]/.test(s[i])) return -1; } return -1; };
const skipSimpleExp = (s, b, cl) => { for (let i = b + 1; i < s.length; i += 1) { if (s[i] === cl) return i + 1; if (/["'\\`$({[<>;&|#\n\r]/.test(s[i])) return -1; } return -1; };

function readAnsiCBody(cmd, start) {
  let i = start; let out = ''; let nulHit = false; let amb = false;
  while (i < cmd.length) {
    const ch = cmd[i];
    if (ch === '$' && (cmd[i + 1] === "'" || cmd[i + 1] === '"')) amb = true;
    if (ch === "'") return { value: out, nextIdx: i + 1, amb: amb || nulHit };
    if (ch !== '\\') { if (ch === '\0') nulHit = true; else if (!nulHit) out += ch; i += 1; continue; }
    if (i + 1 >= cmd.length) break;
    const esc = cmd[i + 1];
    if (Object.prototype.hasOwnProperty.call(ANSI_C_SIMPLE, esc)) { if (!nulHit) out += ANSI_C_SIMPLE[esc]; i += 2; continue; }
    if (esc === 'x' || esc === 'u' || esc === 'U') {
      const m = /^[0-9a-fA-F]+/.exec(cmd.slice(i + 2, i + 2 + (esc === 'x' ? 2 : (esc === 'u' ? 4 : 8))));
      if (m) { const cp = parseInt(m[0], 16); if (cp === 0) nulHit = true; else if (!nulHit && (esc === 'x' || cp <= 0x10ffff)) out += esc === 'x' ? String.fromCharCode(cp) : String.fromCodePoint(cp); i += 2 + m[0].length; }
      else { if (!nulHit) out += `\\${esc}`; i += 2; }
      continue;
    }
    if (esc >= '0' && esc <= '7') { const m = /^[0-7]{1,3}/.exec(cmd.slice(i + 1, i + 4)); const c = parseInt(m[0], 8) & 0xff; if (c === 0) nulHit = true; else if (!nulHit) out += String.fromCharCode(c); i += 1 + m[0].length; continue; }
    if (esc === 'c') {
      amb = true; if (i + 2 >= cmd.length || cmd[i + 2] === "'") { if (!nulHit) out += '\\c'; return { value: out, nextIdx: i + 2 >= cmd.length ? cmd.length : i + 3, amb: true }; }
      const next = cmd[i + 2]; if (next === '\\' && cmd[i + 3] === "'") { if (!nulHit) out += `${String.fromCharCode(0x1c)}'`; i += 4; continue; }
      const dblBs = next === '\\' && cmd[i + 3] === '\\'; const c = dblBs ? 0x1c : (next === '?' ? 0x7f : (next.toUpperCase().charCodeAt(0) & 0x1f));
      if (c === 0) nulHit = true; else if (!nulHit) out += String.fromCharCode(c); i += dblBs ? 4 : 3; continue;
    }
    if (!nulHit) out += `\\${esc}`; i += 2;
  }
  return { value: out, nextIdx: cmd.length, amb: true };
}

function formatDecodedAnsiC(decoded) {
  if (!decoded) return "''";
  if (!/[\s;&|<>`#$[\]{}()'"!^-]/.test(decoded) && !decoded.endsWith('\\')) return decoded;
  return !decoded.includes("'") ? `'${decoded}'` : (/["\\$`]/.test(decoded) ? `'${decoded.replace(/'/g, "'\\''")}'` : `"${decoded}"`);
}

function checkBenignAnsiC(s, i, inD = false) {
  const nested = i > 0 && s[i - 1] === '\\';
  if (!(isPreSqBoundary(s[i - 1]) || s[i - 1] === ':' || (nested && isPreSqBoundary(s[i - 2])) || (i >= 2 && s[i - 2] === '-' && /[A-Za-z]/.test(s[i - 1]) && isPreSqBoundary(s[i - 3])))) return null;
  let dec = '';
  for (let j = i + 2; j < s.length; ) {
    const ch = s[j];
    if (ch === '\n' || ch === '\r' || ch === '\0' || (inD && ch === '"') || (ch === '$' && (s[j + 1] === "'" || s[j + 1] === '"'))) return null;
    if (ch === "'") { const nxt = s[j + 1]; return (isSafePostSep(nxt) || ((nested || inD) && nxt === '"' && isSafePostSep(s[j + 2]))) && (!dec || !ANSI_C_THREAT_RE.test(dec)) ? { decoded: dec, nextIdx: j + 1, nested } : null; }
    if (ch === '\\') { const esc = s[j + 1]; if (!esc || esc === '?' || !Object.prototype.hasOwnProperty.call(ANSI_C_SIMPLE, esc) || (nested && esc === '\\' && /[xuU0-7c\\]/.test(s[j + 2] ?? ''))) return null; dec += ANSI_C_SIMPLE[esc]; j += 2; continue; }
    dec += ch; j += 1;
  }
  return null;
}

function decodeAnsiCStrict(s, needDecode) {
  let out = ''; let inS = false; let inD = false; let qOk = false; let desync = false; let ambiguous = false; const hitAmb = () => { ambiguous = true; return !needDecode; };
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (!inS && c === '\\' && i + 1 < s.length) { if (inD && s[i + 1] === '$' && s[i + 2] === "'" && !checkBenignAnsiC(s, i + 1, true) && hitAmb()) return { out: '', desynced: false, ambiguous: true }; if (needDecode) out += c + s[i + 1]; i += 2; continue; }
    if (inS) { if (c === "'") { if (s[i - 1] === '$' && (desync || !qOk || !isSafePostSep(s[i + 1])) && hitAmb()) return { out: '', desynced: false, ambiguous: true }; if (!qOk && s[i - 1] !== "'") desync = true; inS = false; } else if (c === '&' || c === '|' || (c === ';' && s[i + 1] !== '$')) qOk = false; if (needDecode) out += c; i += 1; continue; }
    if (inD) { if (c === '"') { if (s[i - 1] === '$' && (desync || !qOk || !isSafePostSep(s[i + 1])) && hitAmb()) return { out: '', desynced: false, ambiguous: true }; if (!qOk && s[i - 1] !== '"') desync = true; inD = false; } else if (c === '$' && s[i + 1] === "'" && !checkBenignAnsiC(s, i, true) && hitAmb()) return { out: '', desynced: false, ambiguous: true }; else if (c === '&' || c === '|' || (c === ';' && s[i + 1] !== '$')) qOk = false; if (needDecode) out += c; i += 1; continue; }
    if (c === '$' && s[i + 1] === "'") { const r = readAnsiCBody(s, i + 2); if (r.amb && hitAmb()) return { out: '', desynced: false, ambiguous: true }; if (needDecode) out += formatDecodedAnsiC(r.value); i = r.nextIdx; continue; }
    if (c === '$' && s[i + 1] === '"') { inD = true; qOk = false; if (needDecode) out += '"'; i += 2; continue; }
    if (c === "'" || c === '"') { if (c === "'") inS = true; else inD = true; qOk = (isPreSqBoundary(s[i - 1]) || s[i - 1] === ':') && !isBashWs(s, i + 1) && s[i + 1] !== c; } if (needDecode) out += c; i += 1;
  }
  return { out, desynced: inS || inD, ambiguous };
}

function inspectComplexAnsiC(s, hasCont, needDecode) {
  let out = ''; let mode = 0; let desync = false; let atWord = true; let nestD = 0; let inCmt = false; let qOk = false; let sawDQ = false; let prevCh = '';
  const fail = () => ({ decoded: hasCont ? stripLineCont(s) : s, ambiguous: true });
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (c === '\n') { inCmt = false; if (mode === 0) { atWord = true; prevCh = c; } else { qOk = false; desync = true; } if (needDecode) out += c; i += 1; continue; }
    if (c === '\r') { if (s[i + 1] !== '\n') desync = true; if (mode !== 0) qOk = false; if (needDecode) out += c; i += 1; continue; }
    if (!inCmt && mode !== 1 && c === '\\') {
      if (hasCont && (s[i + 1] === '\n' || (s[i + 1] === '\r' && s[i + 2] === '\n'))) { i += s[i + 1] === '\r' ? 3 : 2; continue; }
      if (s[i + 1] === '$') { const k = skipContAt(s, i + 2, hasCont); if (s[k] === "'" || s[k] === '"') { if (k > i + 2) return fail(); if (mode === 2 && s[k] === "'") { const b = checkBenignAnsiC(s, i + 1, true); if (!b) return fail(); if (needDecode) out += s.slice(i, b.nextIdx); i = b.nextIdx; atWord = false; prevCh = "'"; continue; } } }
      if (i + 1 < s.length) { if (needDecode) out += c + s[i + 1]; i += 2; atWord = false; prevCh = ''; continue; }
    }
    if (!inCmt && mode === 0 && c === '#') { if (atWord && nestD === 0) inCmt = true; else desync = true; if (needDecode) out += c; i += 1; continue; }
    if (c === '$') {
      const k = skipContAt(s, i + 1, hasCont);
      if (s[k] === "'" || s[k] === '"') {
        sawDQ = true; if (k > i + 1) return fail();
        if (s[k] === '"') { if (inCmt || desync || mode !== 2 || !qOk || !isSafePostSep(s[k + 1])) return fail(); mode = 0; atWord = false; prevCh = '"'; if (needDecode) out += '$"'; i = k + 1; continue; }
        if (!inCmt && !desync && mode === 1 && qOk && isSafePostSep(s[k + 1])) { mode = 0; atWord = false; prevCh = "'"; if (needDecode) out += "$'"; i = k + 1; continue; }
        if (mode === 1) return fail();
        const b = checkBenignAnsiC(s, i, mode === 2); if (!b) return fail();
        if (needDecode) out += b.nested ? s.slice(i, b.nextIdx) : formatDecodedAnsiC(b.decoded);
        i = b.nextIdx; atWord = false; prevCh = "'"; continue;
      }
      if (!inCmt && mode !== 1 && (s[k] === '(' || s[k] === '{')) { const end = !desync && k === i + 1 ? skipSimpleExp(s, k, s[k] === '(' ? ')' : '}') : -1; if (end >= 0) { if (needDecode) out += s.slice(i, end); i = end; atWord = false; prevCh = ''; continue; } desync = true; }
      else if (!inCmt && mode !== 1 && s[k] === '[') desync = true;
      if (needDecode) out += '$'; i = !inCmt && mode !== 1 ? k : i + 1; atWord = false; prevCh = '$'; continue;
    }
    if (!inCmt) {
      if (mode === 1) { if (c === "'") { if (!qOk && s[i - 1] !== "'") desync = true; mode = 0; } else if (c === '&' || c === '|' || (c === ';' && s[i + 1] !== '$')) qOk = false; }
      else if (mode === 2) { if (c === '"') { if (!qOk && s[i - 1] !== '"') desync = true; mode = 0; } else if (c === '`') desync = true; else if (c === '&' || c === '|' || (c === ';' && s[i + 1] !== '$')) qOk = false; }
      else {
        if (c === "'" || c === '"') { mode = c === "'" ? 1 : 2; qOk = s[i - 1] !== '\n' && s[i - 1] !== '\r' && (isPreSqBoundary(s[i - 1]) || s[i - 1] === ':') && !isBashWs(s, i + 1) && s[skipContAt(s, i + 1, hasCont)] !== c; }
        else if (c === '`' || (c === '<' && (() => { const k2 = skipContAt(s, i + 1, hasCont); return s[k2] === '<' && (k2 > i + 1 || s[skipContAt(s, k2 + 1, hasCont)] !== '<'); })())) desync = true;
        else if (c === '(' || c === '[') { if (s[skipContAt(s, i + 1, hasCont)] === c) desync = true; nestD += 1; } else if (c === ')' || c === ']') nestD = Math.max(0, nestD - 1);
        atWord = isBashWs(s, i) || c === ';' || c === '(' || (c === '&' && prevCh !== '>' && prevCh !== '<') || (c === '|' && prevCh !== '>'); prevCh = c;
      }
    }
    if (needDecode) out += c; i += 1;
  }
  return { decoded: needDecode ? out : s, ambiguous: sawDQ && mode !== 0 };
}

function inspectAnsiC(cmd, needDecode) {
  if (typeof cmd !== 'string') return { decoded: cmd, ambiguous: false };
  const hasCont = cmd.includes('\\\n') || cmd.includes('\\\r\n');
  if (!hasCont && !cmd.includes("$'") && !cmd.includes('$"')) return { decoded: cmd, ambiguous: false };
  if (!hasCont && !STRICT_COMPLEX_RE.test(cmd)) { const first = decodeAnsiCStrict(cmd, needDecode); if (!first.desynced) return { decoded: first.out, ambiguous: first.ambiguous }; }
  return inspectComplexAnsiC(cmd, hasCont, needDecode);
}

export const decodeBashAnsiCQuotes = (cmd) => inspectAnsiC(cmd, true).decoded;
export const hasAmbiguousAnsiC = (cmd) => inspectAnsiC(cmd, false).ambiguous;

export function hasExpandableBrace(s) {
  const open = s.indexOf('{'); const close = open >= 0 ? s.lastIndexOf('}') : -1;
  return close > open + 1 && (s.slice(open + 1, close).includes(',') || s.slice(open + 1, close).includes('..'));
}

export function splitRawShellWords(cmd) {
  const out = []; let cur = ''; let lastCh = ''; let parenDepth = 0; let braceDepth = 0; let hasOp = false;
  const flush = () => {
    if (!cur) return; out.push(cur);
    if (hasOp) { for (const p of cur.split(/[|<>()]+/)) if (p && p !== cur) out.push(p); }
    cur = ''; lastCh = ''; hasOp = false;
  };
  for (let i = 0; i < cmd.length; i += 1) {
    const c = cmd[i];
    if (c === '\\') { if (cmd[i + 1] === '\\') { cur += '\\\\'; lastCh = '\\'; i += 1; continue; } if (cmd[i + 1] === '\n' || (cmd[i + 1] === '\r' && cmd[i + 2] === '\n')) { i += cmd[i + 1] === '\r' ? 2 : 1; continue; } }
    if (c === '{') { braceDepth += 1; cur += c; lastCh = c; continue; }
    if (c === '}' && braceDepth > 0) { braceDepth -= 1; cur += c; lastCh = c; continue; }
    if (c === '(' && (parenDepth > 0 || isExtglobOp(lastCh))) { parenDepth += 1; cur += c; lastCh = c; continue; }
    if (c === '(' && braceDepth > 0) { cur += c; lastCh = c; continue; }
    if (c === ')' && (braceDepth > 0 || parenDepth > 0)) { if (parenDepth > 0) parenDepth -= 1; cur += c; lastCh = c; continue; }
    const ws = isBashWs(cmd, i);
    if (ws || c === ';' || c === '&' || c === '`' || ((c === '|' || c === '<' || c === '>' || c === '(' || c === ')') && parenDepth === 0 && braceDepth === 0)) {
      flush(); if (ws || c === ';' || c === '&' || c === '`') { parenDepth = 0; braceDepth = 0; } continue;
    }
    if ((c === '|' || c === '<' || c === '>') && (parenDepth > 0 || braceDepth > 0)) hasOp = true;
    cur += c; lastCh = c;
  }
  flush(); return out;
}

export function tokenizeCommand(cmd) {
  if (typeof cmd !== 'string') return [];
  const out = []; const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|(\S+)/g; let m;
  while ((m = re.exec(cmd)) !== null) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function makePosixScanner(str) {
  const nextCl = { ':': -2, '=': -2, '.': -2 }; let nextRb = -2;
  return (i) => {
    const d = str[i + 1];
    if (str[i] !== '[' || (d !== ':' && d !== '=' && d !== '.')) return -1;
    let cl = nextCl[d]; if (cl !== -1 && cl < i + 2) { cl = str.indexOf(`${d}]`, i + 2); nextCl[d] = cl; }
    if (cl < 0) return -1;
    if (nextRb !== -1 && nextRb < i + 2) nextRb = str.indexOf(']', i + 2);
    return (nextRb >= 0 && nextRb < cl && !(nextRb === i + 2 && cl === i + 3)) ? -1 : cl + 1;
  };
}

export function findMatchingGroup(pat, start, openCh, closeCh, respectBrackets = openCh !== '{') {
  let depth = 0; let inBracket = false; let bFirst = -1; let sawExp = false;
  const scanPosix = respectBrackets ? makePosixScanner(pat) : null;
  for (let i = start; i < pat.length; i += 1) {
    const c = pat[i];
    if (respectBrackets && inBracket) { const pe = scanPosix(i); if (pe >= 0) { i = pe; continue; } if (c === ']' && i > bFirst) inBracket = false; continue; }
    if (respectBrackets && c === '[') { inBracket = true; bFirst = i + 1 + ((pat[i + 1] === '!' || pat[i + 1] === '^') ? 1 : 0); continue; }
    if (c === openCh) depth += 1; else if (openCh === '{' && depth === 1 && (c === ',' || (c === '.' && pat[i + 1] === '.'))) sawExp = true; else if (c === closeCh) { if (openCh === '{' && depth === 1 && !sawExp) continue; depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

export function splitTopLevelGroup(str, sep, respectBrackets = sep !== ',') {
  const parts = []; let start = 0; let braceD = 0; let parenD = 0; let inBracket = false; let bFirst = -1;
  const scanPosix = respectBrackets ? makePosixScanner(str) : null;
  for (let i = 0; i < str.length; i += 1) {
    const c = str[i];
    if (respectBrackets && inBracket) { const pe = scanPosix(i); if (pe >= 0) { i = pe; continue; } if (c === ']' && i > bFirst) inBracket = false; continue; }
    if (respectBrackets && c === '[') { inBracket = true; bFirst = i + 1 + ((str[i + 1] === '!' || str[i + 1] === '^') ? 1 : 0); continue; }
    if (c === '{') braceD += 1; else if (c === '}') braceD = Math.max(0, braceD - 1);
    else if (respectBrackets && c === '(') parenD += 1; else if (respectBrackets && c === ')') parenD = Math.max(0, parenD - 1);
    else if (c === sep && braceD === 0 && parenD === 0) { parts.push(str.slice(start, i)); start = i + 1; }
  }
  parts.push(str.slice(start)); return parts;
}

const EXPAND_CHAR_LIMIT = 524288;

function findFirstSlashBrace(s) {
  const stack = []; let bestOpen = -1; let bestClose = -1;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c === '{') stack.push({ pos: i, hasSlash: false, hasComma: false });
    else if ((c === '/' || c === '\\') && stack.length > 0) stack[stack.length - 1].hasSlash = true;
    else if (c === ',' && stack.length > 0) stack[stack.length - 1].hasComma = true;
    else if (c === '}' && stack.length > 0) {
      if (!stack[stack.length - 1].hasComma && stack.length === 1) continue; const top = stack.pop(); if (top.hasSlash && stack.length > 0) stack[stack.length - 1].hasSlash = true;
      if (top.hasSlash && top.hasComma && (bestOpen < 0 || top.pos < bestOpen)) { bestOpen = top.pos; bestClose = i; }
    }
  }
  return bestOpen >= 0 ? { open: bestOpen, close: bestClose } : null;
}

export function expandSlashBraces(cand, budget = null) {
  if (!cand.includes('{') || !cand.includes(',') || (!cand.includes('/') && !cand.includes('\\'))) return { paths: [cand], overflow: false };
  const paths = []; const queue = [{ s: cand, d: 0 }];
  const maxChars = Math.min(EXPAND_CHAR_LIMIT, Math.max(4096, cand.length * 3));
  const budgetLimit = budget?.limit ?? EXPAND_CHAR_LIMIT; let totalChars = 0; let overflow = false;
  while (queue.length > 0) {
    const { s, d } = queue.shift(); const hit = findFirstSlashBrace(s);
    if (!hit) { paths.push(s); continue; }
    const alts = [...new Set(splitTopLevelGroup(s.slice(hit.open + 1, hit.close), ',', false))];
    const pre = s.slice(0, hit.open); const post = s.slice(hit.close + 1);
    let addedChars = 0; for (const alt of alts) addedChars += pre.length + alt.length + post.length;
    if (d >= 4 || paths.length + queue.length + alts.length > 64 || totalChars + addedChars > maxChars || (budget && budget.chars + addedChars > budgetLimit)) { overflow = true; break; }
    totalChars += addedChars; if (budget) budget.chars += addedChars;
    for (const alt of alts) queue.push({ s: `${pre}${alt}${post}`, d: d + 1 });
  }
  return { paths, overflow };
}

const isSpecVar = (c) => c === '@' || c === '*' || c === '?' || c === '-' || c === '$' || c === '!' || c === '#' || (c >= '0' && c <= '9'); const isKwB = (c) => !c || c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === ';' || c === '&' || c === '|' || c === '(' || c === ')' || c === '{' || c === '}' || c === '<' || c === '>';
const isParamOp = (c) => c === '-' || c === '+' || c === '?'; const isParamSep = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === ';' || c === '&' || c === '<' || c === '>' || c === '`' || c === ')';
const mkSlot = () => ({
  unqBr: false, unqBrc: false, unqExt: false, qBr: false, qBrc: false, qExt: false, extD: 0, braceD: 0, subD: 0, inBt: false, caseD: 0, caseSubD: 0, cmdPos: false, waitIn: false, inCmt: false,
  paramD: 0, paramMask: 0, paramOver: false, dParamD: 0, dParamMask: 0, dParamOver: false, bracePfx: false, extPfx: false,
  hasDot: false, hasGlobStart: false, prevSegStart: false, dotAfterQ: false, grpAfter: false, qSeg: false, qGrp: false, qEmpty: false, sawDollar: false, inVar: 0, esc: false, skipLf: false, empty: true, prev: '',
});
const hasMixed = (st) => (st.unqBr && st.qBr) || (st.unqBrc && st.qBrc) || (st.unqExt && st.qExt); const hasAnchor = (st, dg) => st.hasDot || (dg && st.hasGlobStart);
const hitSlot = (st, dg) => Boolean(st && hasMixed(st) && hasAnchor(st, dg)); const isAfterGrp = (st) => (st.prev === '}' && st.bracePfx) || (st.prev === ')' && st.extPfx);
const isAtSeg = (st, q) => st.empty || isDotBoundary(st.prev) || st.dotAfterQ || st.inVar === 2 || isAfterGrp(st) ||
  (q === 0 && st.paramD > 0 && (((st.paramMask & 1) !== 0 && isParamOp(st.prev)) || isParamSep(st.prev))) ||
  (q === 1 && st.dParamD > 0 && (st.dParamMask & 1) !== 0 && isParamOp(st.prev));
const isSlotSep = (s, i, c, st, dg) => st.paramD === 0 && st.subD === 0 && !st.inBt && (isBashWs(s, i) || c === ';' || c === '&' || c === '<' || c === '>' || (c === '`' && !hasAnchor(st, dg)) ||
  (c === '|' && st.extD === 0) || (c === '(' && st.extD === 0 && !isExtglobOp(st.prev) && !(st.prev === '$' && hasAnchor(st, dg))) || (c === ')' && st.extD === 0));

function mergeSlot(d, s) {
  d.unqBr ||= s.unqBr; d.unqBrc ||= s.unqBrc; d.unqExt ||= s.unqExt; d.qBr ||= s.qBr; d.qBrc ||= s.qBrc; d.qExt ||= s.qExt;
  d.extD = Math.max(d.extD, s.extD); d.braceD = Math.max(d.braceD, s.braceD); d.subD = Math.max(d.subD, s.subD); d.inBt ||= s.inBt; d.caseD = Math.max(d.caseD, s.caseD); if (s.caseSubD > 0) d.caseSubD = d.caseSubD > 0 ? Math.min(d.caseSubD, s.caseSubD) : s.caseSubD; d.cmdPos ||= s.cmdPos; d.waitIn ||= s.waitIn; d.paramD = Math.max(d.paramD, s.paramD); d.paramMask |= s.paramMask; d.paramOver ||= s.paramOver;
  d.dParamD = Math.max(d.dParamD, s.dParamD); d.dParamMask |= s.dParamMask; d.dParamOver ||= s.dParamOver; d.bracePfx ||= s.bracePfx; d.extPfx ||= s.extPfx;
  d.hasDot ||= s.hasDot; d.hasGlobStart ||= s.hasGlobStart; d.prevSegStart ||= s.prevSegStart; d.dotAfterQ ||= s.dotAfterQ || s.prev === '/' || s.prev === '\\';
  d.grpAfter ||= s.grpAfter; d.qSeg ||= s.qSeg; d.qGrp ||= s.qGrp; d.qEmpty ||= s.qEmpty; d.sawDollar ||= s.sawDollar; d.inVar = Math.max(d.inVar, s.inVar); d.empty &&= s.empty;
}

function feedWordChar(st, ch, qMode, dg) {
  const atSeg = isAtSeg(st, qMode); const afterG = isAfterGrp(st) || (st.grpAfter && (st.dotAfterQ || st.inVar > 0));
  if ((ch === '.' && atSeg) || (st.prev === '[' && (ch === ':' || ch === '=' || ch === '.'))) st.hasDot = true;
  if (qMode === 0 && ch === '{' && st.prev !== '$' && (atSeg || (st.paramD > 0 && (st.paramMask & 1) !== 0))) st.bracePfx = true;
  if (ch === '/' || ch === '\\') { if (st.braceD > 0) st.bracePfx = true; if (st.extD > 0) st.extPfx = true; }
  if (qMode === 0) {
    if (dg && (ch === '*' || ch === '?' || ch === '[') && atSeg) st.hasGlobStart = true;
    if (ch === '(' && isExtglobOp(st.prev) && st.prevSegStart && st.extD === 0) { st.extPfx = true; if (dg) st.hasGlobStart = true; }
    st.prevSegStart = isExtglobOp(ch) && atSeg;
  }
  let closedParam = false; let nextGrp = false; let isParamBr = false;
  if (qMode <= 1) {
    const kD = qMode === 0 ? 'paramD' : 'dParamD'; const kM = qMode === 0 ? 'paramMask' : 'dParamMask'; const kO = qMode === 0 ? 'paramOver' : 'dParamOver';
    if (ch === '{' && st.prev === '$') {
      if ((st[kM] & 0x20000000) !== 0) st[kO] = true; st[kM] = ((st[kM] << 1) | (st.inVar === 1 ? 1 : 0)) & 0x3fffffff; st[kD] += 1; st.inVar = 0; isParamBr = true;
    } else if (ch === '}' && st[kD] > 0) {
      st[kD] -= 1; if ((st[kM] & 1) !== 0 || (st[kD] === 0 && st[kO]) || st.prev === '/' || st.prev === '\\') { closedParam = true; nextGrp = st.bracePfx || st.extPfx; }
      if (st[kD] === 0) st[kO] = false; st[kM] >>>= 1; st.inVar = 0; isParamBr = true;
    } else if (st.inVar === 1) {
      if (isSpecVar(ch)) { closedParam = true; nextGrp = afterG; st.inVar = 0; } else if (isVarCh(ch)) { st.inVar = 2; nextGrp = afterG; } else st.inVar = 0;
    } else if (ch === '$') { st.inVar = atSeg ? 1 : 0; nextGrp = afterG; } else if (st.inVar === 2) { if (isVarCh(ch)) nextGrp = afterG; else st.inVar = 0; }
  } else st.inVar = 0;
  if (qMode > 0) {
    st.qEmpty = false; if (ch === '[' || ch === ']' || ch === '!' || ch === '^' || ch === '-' || ch === '\\') st.qBr = true;
    else if (ch === '{' || ch === '}') st.qBrc = true; else if (ch === '(' || ch === ')' || ch === '|') st.qExt = true;
  } else if (!isParamBr) {
    if (ch === '[') st.unqBr = true; else if (ch === '{') { st.unqBrc = true; st.braceD += 1; } else if (ch === '}' && st.braceD > 0) st.braceD -= 1;
    else if (ch === '`') st.inBt = !st.inBt;
    else if (ch === '(' && (st.subD > 0 || (st.prev === '$' && hasAnchor(st, dg)))) { st.subD += 1; st.cmdPos = true; }
    else if (ch === '(' && (st.extD > 0 || isExtglobOp(st.prev))) { st.unqExt = true; st.extD += 1; }
    else if (ch === ')') { if (st.subD > 0) { if (st.caseD === 0 || st.subD > st.caseSubD) { st.subD -= 1; if (st.subD === 0) { st.caseD = 0; st.caseSubD = 0; st.waitIn = false; st.inCmt = false; } } st.cmdPos = true; } else if (st.extD > 0) st.extD -= 1; }
  }
  st.prev = ch; st.empty = false; st.dotAfterQ = closedParam; st.grpAfter = nextGrp; return hitSlot(st, dg);
}

const markNestedInD = (st, i, lastBd, lastBg, dg) => { if (st.unqBr) st.qBr = true; if (st.unqBrc) st.qBrc = true; if (st.unqExt) st.qExt = true; return hitSlot(st, dg) || (st.unqBrc && st.bracePfx && (i < lastBd || (dg && i < lastBg))); };
const enterQ = (st) => { const seg = isAtSeg(st, 0); st.qSeg = seg; st.qGrp = isAfterGrp(st) || st.grpAfter; st.qEmpty = true; st.dotAfterQ = seg; st.grpAfter = st.qGrp; st.inVar = 0; st.sawDollar = false; return st; };
function stepCaseSub(st, s, i) {
  const c = s[i]; if (c === ';' || c === '&' || c === '|' || c === '\n' || c === '\r' || c === '{') { st.cmdPos = true; return; } if (c === ' ' || c === '\t' || !isKwB(s[i - 1])) return;
  if (st.cmdPos && s.startsWith('case', i) && isKwB(s[i + 4])) { if (st.caseD === 0) st.caseSubD = st.subD; st.caseD += 1; st.cmdPos = false; st.waitIn = true; } else if (st.waitIn && s.startsWith('in', i) && isKwB(s[i + 2])) { st.waitIn = false; st.cmdPos = true; } else if (st.cmdPos && st.caseD > 0 && s.startsWith('esac', i) && isKwB(s[i + 4])) { st.caseD -= 1; if (st.caseD === 0) st.caseSubD = 0; } else if (!(st.cmdPos && ((s.startsWith('then', i) && isKwB(s[i + 4])) || (s.startsWith('else', i) && isKwB(s[i + 4])) || (s.startsWith('elif', i) && isKwB(s[i + 4])) || (s.startsWith('do', i) && isKwB(s[i + 2])) || (c === '!' && isKwB(s[i + 1])))) && !isKwB(c)) st.cmdPos = false;
}
function applySimpleParam(st, s, i, end, dg, inD, lastEb) {
  const seg = isAtSeg(st, inD ? 1 : 0); const b = s.slice(i + 2, end - 1); const nxt = s[end]; const canEmpty = !/^(?:[A-Za-z_]\w*|[0-9]+|[?!#-]):[-=]./.test(b) || nxt === '.' || ((nxt === '"' || nxt === "'" || nxt === '\\') && s[end + 1] === '.') || (nxt === '{' && end <= lastEb) || nxt === '$' || nxt === '`' || (nxt === '"' && s[end + 1] === '"') || (nxt === "'" && s[end + 1] === "'") || isExtglobOp(nxt) || (dg && nxt === '[');
  if (b.includes('/.') || b.includes('\\.') || (seg && /[-+?=]\./.test(b))) st.hasDot = true;
  if (dg && !inD && (b.includes('/*') || b.includes('/?') || (seg && /[-+?=][*?]/.test(b)))) st.hasGlobStart = true;
  st.dotAfterQ = (seg && canEmpty) || b.endsWith('/') || b.endsWith('\\'); st.grpAfter = seg && canEmpty && (st.bracePfx || st.extPfx); st.qEmpty = false; st.inVar = 0; st.prev = ''; st.empty = false; return hitSlot(st, dg);
}

function stepEscSlot(st, s, i, inD, dg) {
  const c = s[i]; st.esc = false; if (c === '\r' && s[i + 1] === '\n') { st.skipLf = true; return 2; } if (c === '\n') return 2;
  if (inD && c !== '"' && c !== '\\' && c !== '$' && c !== '`' && feedWordChar(st, '\\', 2, dg)) return 1;
  return feedWordChar(st, c, 2, dg) ? 1 : (!inD && (c === "'" || c === '"') ? 2 : 0);
}

function scanMixed(s, dg, lastBd, lastBg, lastDot, lastGlob, lastEb, monotone) {
  let slotU = mkSlot(); let slotS = null; let slotD = null; let amb = false; const hitRes = { hit: true, desynced: false };
  const hitGlueExp = (st, i) => st.paramD === 0 && hasMixed(st) && (isAfterGrp(st) || st.grpAfter) && (i < lastDot || (dg && i < lastGlob));
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i]; let exitingS = null; let exitingD = null; let enteringS = null; let enteringD = null;
    if (slotS) { if (c === "'") { exitingS = slotS; slotS = null; } else { if (!monotone && c === '$' && s[i + 1] === '(') amb = true; if (feedWordChar(slotS, c, 2, dg)) return hitRes; } }
    if (slotD) {
      if (slotD.esc) { const er = stepEscSlot(slotD, s, i, true, dg); if (er === 1) return hitRes; if (er === 2) amb = true; }
      else if (slotD.skipLf && c === '\n') slotD.skipLf = false;
      else if (c === '\\') { if (isAtSeg(slotD, 1)) slotD.dotAfterQ = true; slotD.esc = true; }
      else if (c === '"') { exitingD = slotD; slotD = null; }
      else {
        if (c === '$' || c === '`') slotD.sawDollar = true;
        if (c === '`' || (c === '$' && (s[i + 1] === '(' || s[i + 1] === '{'))) {
          if (c === '`' || s[i + 1] === '(') { if (isAtSeg(slotD, 1)) slotD.qSeg = true; if (hitGlueExp(slotD, i)) return hitRes; }
          if (markNestedInD(slotD, i, lastBd, lastBg, dg)) return hitRes;
          if (!monotone) { const end = c === '$' ? skipSimpleParam(s, i + 1) : -1; if (end >= 0) { if (applySimpleParam(slotD, s, i, end, dg, true, lastEb)) return hitRes; i = end - 1; continue; } amb = true; }
        }
        if (feedWordChar(slotD, c, 1, dg)) return hitRes;
      }
    }
    if (slotU) {
      if (slotU.inCmt) { if (c === '\n') { slotU.inCmt = false; slotU.cmdPos = true; } }
      else if (slotU.esc) { const er = stepEscSlot(slotU, s, i, false, dg); if (er === 1) return hitRes; if (er === 2) amb = true; }
      else if (slotU.skipLf && c === '\n') slotU.skipLf = false;
      else if (c === '\\') { if (isAtSeg(slotU, 0)) slotU.dotAfterQ = true; slotU.esc = true; }
      else if (c === "'") { enteringS = enterQ(slotU); slotU = null; } else if (c === '"') { enteringD = enterQ(slotU); slotU = null; }
      else {
        if (slotU.subD > 0) { if (c === '#' && (i === 0 || isBashWs(s, i - 1) || s[i - 1] === ';' || s[i - 1] === '&' || s[i - 1] === '|' || s[i - 1] === '(')) { slotU.inCmt = true; continue; } stepCaseSub(slotU, s, i); }
        if ((c === '`' || (c === '$' && s[i + 1] === '(')) && hitGlueExp(slotU, i)) return hitRes;
        if (!monotone) {
          if (c === '#' || (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') || (c === '$' && (s[i + 1] === "'" || s[i + 1] === '('))) amb = true;
          else if (c === '$' && s[i + 1] === '{') { const end = skipSimpleParam(s, i + 1); if (end >= 0) { if (applySimpleParam(slotU, s, i, end, dg, false, lastEb)) return hitRes; i = end - 1; continue; } amb = true; }
        }
        if (isSlotSep(s, i, c, slotU, dg)) { if (c === '`') amb = true; if (hitSlot(slotU, dg)) return hitRes; slotU = mkSlot(); }
        else { if (c === '`') amb = true; if (feedWordChar(slotU, c, 0, dg)) return hitRes; }
      }
    }
    if (enteringS) slotS = enteringS; if (enteringD) slotD = enteringD;
    const exited = exitingS || exitingD;
    if (exited) {
      const closeExp = i > 0 && isCloseExp(s[i - 1]);
      const keepSeg = exited.dotAfterQ || exited.inVar === 2 || (exited.qSeg && (exited.qEmpty || exited.sawDollar || closeExp)) || (monotone && !exited.sawDollar && closeExp);
      exited.dotAfterQ = keepSeg; exited.grpAfter = keepSeg && exited.qGrp; exited.qSeg = false; exited.qGrp = false; exited.qEmpty = false; exited.sawDollar = false; exited.inVar = 0;
      if (!slotU) slotU = exited; else { mergeSlot(slotU, exited); if (hitSlot(slotU, dg)) return hitRes; }
    }
    if (monotone && (c === '\n' || c === '\r') && ((slotS && (slotS.subD > 0 || slotS.inBt)) || (slotD && (slotD.subD > 0 || slotD.inBt)))) {
      if (!slotU) slotU = mkSlot(); for (const qs of [slotS, slotD]) if (qs && (qs.subD > 0 || qs.inBt)) { slotU.hasDot ||= qs.hasDot; slotU.hasGlobStart ||= qs.hasGlobStart; slotU.subD = Math.max(slotU.subD, qs.subD); slotU.inBt ||= qs.inBt; slotU.caseD = Math.max(slotU.caseD, qs.caseD); if (qs.caseSubD > 0) slotU.caseSubD = slotU.caseSubD > 0 ? Math.min(slotU.caseSubD, qs.caseSubD) : qs.caseSubD; slotU.cmdPos ||= qs.cmdPos; slotU.waitIn ||= qs.waitIn; qs.subD = 0; qs.inBt = false; }
    } else if (monotone && !slotU) {
      if (isBashWs(s, i) || c === ';' || c === '&' || c === '|' || c === '<' || c === '>' || c === '`' || c === '(' || c === ')') slotU = mkSlot();
      else if ((c === '"' || c === "'") && ((i > 0 && isCloseExp(s[i - 1])) || (c === '"' ? !enteringD && !exitingD : !enteringS && !exitingS))) { slotU = mkSlot(); slotU.dotAfterQ = true; }
    }
  }
  return { hit: hitSlot(slotU, dg) || (monotone && (hitSlot(slotS, dg) || hitSlot(slotD, dg))), desynced: Boolean(slotS || slotD || amb) };
}

export function hasMixedQuotedGlobDelims(cmd, dotglob = false) {
  if (typeof cmd !== 'string' || !/[[\]{}(]/.test(cmd) || !/["'\\]/.test(cmd)) return false;
  const lastBd = Math.max(cmd.lastIndexOf('}.'), cmd.lastIndexOf('}".'), cmd.lastIndexOf("}'."), cmd.lastIndexOf('}\\.'));
  const lastBg = dotglob ? Math.max(cmd.lastIndexOf('}?'), cmd.lastIndexOf('}*'), cmd.lastIndexOf('}[')) : -1;
  const lastDot = cmd.lastIndexOf('.'); const lastGlob = dotglob ? Math.max(cmd.lastIndexOf('?'), cmd.lastIndexOf('*'), cmd.lastIndexOf('['), cmd.lastIndexOf('(')) : -1; const lastEb = Math.max(cmd.lastIndexOf('{,'), cmd.lastIndexOf(',}'), cmd.lastIndexOf(',,'), cmd.lastIndexOf('{""'), cmd.lastIndexOf("{''"), cmd.lastIndexOf(',""'), cmd.lastIndexOf(",''"));
  const first = scanMixed(cmd, dotglob, lastBd, lastBg, lastDot, lastGlob, lastEb, false);
  return first.hit || (first.desynced && scanMixed(cmd, dotglob, lastBd, lastBg, lastDot, lastGlob, lastEb, true).hit);
}
