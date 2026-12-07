// bash-shell-decode.mjs — zero-import pure leaf helpers for monotone Bash ANSI-C
// ($'...') and locale ($"...") quote decoding, prefix-independent O(N) mixed-quoted
// glob delimiter detection, brace expansion, and raw shell word tokenization.

const ANSI_C_SIMPLE = {
  a: '\x07', b: '\x08', e: '\x1b', E: '\x1b', f: '\x0c', n: '\n', r: '\r', t: '\t', v: '\x0b',
  '\\': '\\', "'": "'", '"': '"', '?': '?',
};

const isExtglobOp = (ch) => ch === '@' || ch === '?' || ch === '*' || ch === '+' || ch === '!';
const isBashWs = (s, i) => { const c = s[i]; return c === ' ' || c === '\t' || c === '\n' || (c === '\r' && s[i + 1] === '\n'); };
const isDotBoundary = (ch) => ch === '/' || ch === '\\' || ch === '{' || ch === ',' || ch === '(' || ch === '|' || ch === '=';
const isVarCh = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_';
const isCloseExp = (c) => c === ')' || c === '}' || c === '`';

function skipContAt(s, pos, stripCont) {
  let k = pos;
  while (stripCont && s[k] === '\\' && (s[k + 1] === '\n' || (s[k + 1] === '\r' && s[k + 2] === '\n'))) k += s[k + 1] === '\r' ? 3 : 2;
  return k;
}

function skipSimpleParam(s, braceIdx) {
  if (s[braceIdx] !== '{') return -1;
  for (let i = braceIdx + 1; i < s.length; i += 1) { if (s[i] === '}') return i + 1; if (/[\s"'\\`$({[]/.test(s[i])) return -1; }
  return -1;
}

function readAnsiCBody(cmd, start, stopMode = 0, stripCont = false) {
  let i = start; let out = ''; let nulHit = false;
  while (i < cmd.length) {
    const ch = cmd[i];
    if (stopMode && ch === '$') {
      const k = skipContAt(cmd, i + 1, stripCont);
      if (cmd[k] === "'") {
        if (stopMode === 2) return { value: nulHit ? out : `${out}${cmd.slice(i, k)}`, nextIdx: k + 1, closed: true, amb: true };
        return { value: null, nextIdx: i, closed: false, amb: true };
      }
    }
    if (ch === "'") return { value: out, nextIdx: i + 1, closed: true, amb: false };
    if (ch !== '\\') { if (ch === '\0') nulHit = true; else if (!nulHit) out += ch; i += 1; continue; }
    if (i + 1 >= cmd.length) return { value: out, nextIdx: cmd.length, closed: false, amb: false };
    const esc = cmd[i + 1];
    if (Object.prototype.hasOwnProperty.call(ANSI_C_SIMPLE, esc)) { if (!nulHit) out += ANSI_C_SIMPLE[esc]; i += 2; continue; }
    if (esc === 'x' || esc === 'u' || esc === 'U') {
      const maxLen = esc === 'x' ? 2 : (esc === 'u' ? 4 : 8);
      const m = /^[0-9a-fA-F]+/.exec(cmd.slice(i + 2, i + 2 + maxLen));
      if (m) {
        const cp = parseInt(m[0], 16);
        if (cp === 0) nulHit = true;
        else if (!nulHit && (esc === 'x' || cp <= 0x10ffff)) out += esc === 'x' ? String.fromCharCode(cp) : String.fromCodePoint(cp);
        i += 2 + m[0].length;
      } else { if (!nulHit) out += `\\${esc}`; i += 2; }
      continue;
    }
    if (esc >= '0' && esc <= '7') {
      const m = /^[0-7]{1,3}/.exec(cmd.slice(i + 1, i + 4)); const c = parseInt(m[0], 8) & 0xff;
      if (c === 0) nulHit = true; else if (!nulHit) out += String.fromCharCode(c);
      i += 1 + m[0].length; continue;
    }
    if (esc === 'c') {
      if (i + 2 >= cmd.length || cmd[i + 2] === "'") {
        if (!nulHit) out += '\\c';
        return { value: out, nextIdx: i + 2 >= cmd.length ? cmd.length : i + 3, closed: i + 2 < cmd.length, amb: false };
      }
      const next = cmd[i + 2];
      if (next === '\\' && i + 3 < cmd.length && cmd[i + 3] === "'") { if (!nulHit) out += "\x1c'"; i += 4; continue; }
      const dblBs = next === '\\' && i + 3 < cmd.length && cmd[i + 3] === '\\';
      const c = dblBs ? 0x1c : (next === '?' ? 0x7f : (next.toUpperCase().charCodeAt(0) & 0x1f));
      if (c === 0) nulHit = true; else if (!nulHit) out += String.fromCharCode(c);
      i += dblBs ? 4 : 3; continue;
    }
    if (!nulHit) out += `\\${esc}`; i += 2;
  }
  return { value: out, nextIdx: cmd.length, closed: false, amb: false };
}

function formatDecodedAnsiC(decoded) {
  if (!decoded) return "''";
  if (!/[\s;&|<>`#$[\]{}()'"!^-]/.test(decoded) && !decoded.endsWith('\\')) return decoded;
  if (!decoded.includes("'")) return `'${decoded}'`;
  return /["\\$`]/.test(decoded) ? `'${decoded.replace(/'/g, "'\\''")}'` : `"${decoded}"`;
}

function decodeAnsiCStrict(s) {
  let out = ''; let inS = false; let inD = false;
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (!inS && c === '\\' && i + 1 < s.length) { out += c + s[i + 1]; i += 2; continue; }
    if (inS) { if (c === "'") inS = false; out += c; i += 1; continue; }
    if (inD) { if (c === '"') inD = false; out += c; i += 1; continue; }
    if (c === '$' && s[i + 1] === "'") {
      const r = readAnsiCBody(s, i + 2, 0, false); if (!r.closed) return { out: '', desynced: true };
      out += formatDecodedAnsiC(r.value); i = r.nextIdx; continue;
    }
    if (c === '$' && s[i + 1] === '"') { inD = true; out += '"'; i += 2; continue; }
    if (c === "'") inS = true; else if (c === '"') inD = true;
    out += c; i += 1;
  }
  return { out, desynced: inS || inD };
}

function decodeAnsiCMonotone(s, stripCont, mode) {
  let out = ''; let sawAmb = false; let skipNext = mode === 2; let needReset = false;
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (stripCont && c === '\\') {
      if (s[i + 1] === '\n') { i += 2; continue; }
      if (s[i + 1] === '\r' && s[i + 2] === '\n') { i += 3; continue; }
    }
    if (c === '$') {
      const k = skipContAt(s, i + 1, stripCont);
      if (s[k] === "'") {
        const r = readAnsiCBody(s, k + 1, mode === 0 || skipNext ? 1 : 2, stripCont);
        if (r.amb) sawAmb = true;
        if (r.value === null) { if (mode === 2 && skipNext) skipNext = false; out += s.slice(i, r.nextIdx); }
        else { out += formatDecodedAnsiC(r.value); if (mode === 2 && !r.amb) needReset = true; }
        i = r.nextIdx; continue;
      }
      if (s[k] === '"') { out += '"'; i = k + 1; continue; }
      out += '$'; i = k; continue;
    }
    if (needReset && (isBashWs(s, i) || c === ';' || c === '&' || c === '|')) { skipNext = true; needReset = false; }
    out += c; i += 1;
  }
  return { out, sawAmb };
}

export function decodeBashAnsiCQuotes(cmd) {
  if (typeof cmd !== 'string') return cmd;
  const hasCont = cmd.includes('\\\n') || cmd.includes('\\\r\n');
  if (!hasCont && !cmd.includes("$'") && !cmd.includes('$"')) return cmd;
  if (!hasCont && !/[#\n\r`]|<<|\$\(|\$\{|\[\[|\(\(|\$\[/.test(cmd)) {
    const first = decodeAnsiCStrict(cmd); if (!first.desynced) return first.out;
  }
  const p0 = decodeAnsiCMonotone(cmd, hasCont, 0);
  if (!p0.sawAmb) return p0.out;
  const p1 = decodeAnsiCMonotone(cmd, hasCont, 1).out;
  const p2 = decodeAnsiCMonotone(cmd, hasCont, 2).out;
  let res = p0.out;
  if (p1 !== p0.out) res += `\n${p1}`;
  if (p2 !== p0.out && p2 !== p1) res += `\n${p2}`;
  return res;
}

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
    if (c === '\\' && (cmd[i + 1] === '\n' || (cmd[i + 1] === '\r' && cmd[i + 2] === '\n'))) { i += cmd[i + 1] === '\r' ? 2 : 1; continue; }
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
  let depth = 0; let inBracket = false; let bFirst = -1;
  const scanPosix = respectBrackets ? makePosixScanner(pat) : null;
  for (let i = start; i < pat.length; i += 1) {
    const c = pat[i];
    if (respectBrackets && inBracket) { const pe = scanPosix(i); if (pe >= 0) { i = pe; continue; } if (c === ']' && i > bFirst) inBracket = false; continue; }
    if (respectBrackets && c === '[') { inBracket = true; bFirst = i + 1 + ((pat[i + 1] === '!' || pat[i + 1] === '^') ? 1 : 0); continue; }
    if (c === openCh) depth += 1; else if (c === closeCh) { depth -= 1; if (depth === 0) return i; }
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
      const top = stack.pop(); if (top.hasSlash && stack.length > 0) stack[stack.length - 1].hasSlash = true;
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

const mkSlot = () => ({
  unqBr: false, unqBrc: false, unqExt: false, qBr: false, qBrc: false, qExt: false,
  extD: 0, braceD: 0, paramD: 0, bracePfx: false, hasDot: false, braceDotHit: false,
  extDotHit: false, hasGlobStart: false, prevSegStart: false, dotAfterQ: false,
  sawDollar: false, inVar: false, esc: false, skipLf: false, empty: true, prev: '',
});
const hasUnqGlob = (st) => st.unqBr || st.unqBrc || st.unqExt;
const hitSlot = (st, dg) => Boolean(st && ((st.unqBr && st.qBr) || (st.unqBrc && st.qBrc) || (st.unqExt && st.qExt)) && (st.hasDot || st.braceDotHit || st.extDotHit || (dg && st.hasGlobStart)));
const isSlotSep = (s, i, c, st) => isBashWs(s, i) || c === ';' || c === '&' || c === '<' || c === '>' || c === '`' ||
  (c === '|' && st.extD === 0) || (c === '(' && st.extD === 0 && !isExtglobOp(st.prev)) || (c === ')' && st.extD === 0 && !hasUnqGlob(st));

function mergeSlot(d, s) {
  d.unqBr ||= s.unqBr; d.unqBrc ||= s.unqBrc; d.unqExt ||= s.unqExt; d.qBr ||= s.qBr; d.qBrc ||= s.qBrc; d.qExt ||= s.qExt;
  d.extD = Math.max(d.extD, s.extD); d.braceD = Math.max(d.braceD, s.braceD); d.bracePfx ||= s.bracePfx;
  d.hasDot ||= s.hasDot; d.braceDotHit ||= s.braceDotHit; d.extDotHit ||= s.extDotHit; d.hasGlobStart ||= s.hasGlobStart; d.dotAfterQ ||= s.dotAfterQ;
}

function feedWordChar(st, ch, isQuoted, dg) {
  const atSeg = st.empty || isDotBoundary(st.prev) || st.dotAfterQ || (!isQuoted && st.inVar);
  if (ch === '.' && atSeg) st.hasDot = true;
  if (st.prev === '[' && (ch === ':' || ch === '=' || ch === '.')) st.hasDot = true;
  if (ch === '{' && !(st.prev === '$' && !isQuoted) && (st.empty || st.prev === '/' || st.prev === '\\' || st.prev === '=')) st.bracePfx = true;
  if ((ch === '/' || ch === '\\') && st.braceD > 0) st.bracePfx = true;
  if (ch === '.' && st.prev === '}' && st.bracePfx) st.braceDotHit = true;
  if (ch === '.' && st.prev === ')' && st.unqExt) st.extDotHit = true;
  if (dg) {
    const afterGrp = (st.prev === '}' && st.bracePfx) || (st.prev === ')' && st.unqExt);
    if ((ch === '*' || ch === '?' || ch === '[') && (atSeg || afterGrp)) st.hasGlobStart = true;
    if (ch === '(' && isExtglobOp(st.prev) && st.prevSegStart) st.hasGlobStart = true;
    st.prevSegStart = isExtglobOp(ch) && (atSeg || afterGrp);
  }
  let closedParam = false;
  if (isQuoted) {
    st.inVar = false;
    if (ch === '[' || ch === ']' || ch === '!' || ch === '^' || ch === '-' || ch === '\\') st.qBr = true;
    else if (ch === '{' || ch === '}') st.qBrc = true;
    else if (ch === '(' || ch === ')' || ch === '|') st.qExt = true;
  } else {
    if (ch === '$' && !hasUnqGlob(st)) st.inVar = true; else if (!isVarCh(ch)) st.inVar = false;
    if (ch === '{' && st.prev === '$') st.paramD += 1;
    else if (ch === '}' && st.paramD > 0) { st.paramD -= 1; if (st.paramD === 0 && !hasUnqGlob(st)) closedParam = true; }
    else if (ch === '[') st.unqBr = true;
    else if (ch === '{') { st.unqBrc = true; st.braceD += 1; }
    else if (ch === '}' && st.braceD > 0) st.braceD -= 1;
    else if (ch === '(' && (st.extD > 0 || isExtglobOp(st.prev))) { st.unqExt = true; st.extD += 1; }
    else if (ch === ')' && st.extD > 0) st.extD -= 1;
  }
  st.prev = ch; st.empty = false; st.dotAfterQ = closedParam;
  return hitSlot(st, dg);
}

const markNestedInD = (st, i, lastBd, lastBg, dg) => {
  if (st.unqBr) st.qBr = true; if (st.unqBrc) st.qBrc = true; if (st.unqExt) st.qExt = true;
  return hitSlot(st, dg) || (st.unqBrc && st.bracePfx && (i < lastBd || (dg && i < lastBg)));
};

function stepEscSlot(st, s, i, inD, dg) {
  const c = s[i]; st.esc = false;
  if (c === '\r' && s[i + 1] === '\n') { st.skipLf = true; return 2; }
  if (c === '\n') return 2;
  if (inD && c !== '"' && c !== '\\' && c !== '$' && c !== '`' && feedWordChar(st, '\\', true, dg)) return 1;
  return feedWordChar(st, c, true, dg) ? 1 : 0;
}

function scanMixed(s, dg, lastBd, lastBg, monotone) {
  let slotU = mkSlot(); let slotS = null; let slotD = null; let amb = false;
  const hitRes = { hit: true, desynced: false };
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i]; let exitingS = null; let exitingD = null; let enteringS = null; let enteringD = null;
    if (slotS) { if (c === "'") { exitingS = slotS; slotS = null; } else if (feedWordChar(slotS, c, true, dg)) return hitRes; }
    if (slotD) {
      if (slotD.esc) { const er = stepEscSlot(slotD, s, i, true, dg); if (er === 1) return hitRes; if (er === 2) amb = true; }
      else if (slotD.skipLf && c === '\n') slotD.skipLf = false;
      else if (c === '\\') slotD.esc = true;
      else if (c === '"') { exitingD = slotD; slotD = null; }
      else {
        if (c === '$') slotD.sawDollar = true;
        if (c === '`' || (c === '$' && (s[i + 1] === '(' || s[i + 1] === '{'))) {
          if (markNestedInD(slotD, i, lastBd, lastBg, dg)) return hitRes;
          if (!monotone) {
            const end = c === '$' ? skipSimpleParam(s, i + 1) : -1;
            if (end >= 0) { slotD.prev = ''; slotD.empty = false; i = end - 1; continue; }
            amb = true;
          }
        }
        if (feedWordChar(slotD, c, true, dg)) return hitRes;
      }
    }
    if (slotU) {
      if (slotU.esc) { const er = stepEscSlot(slotU, s, i, false, dg); if (er === 1) return hitRes; if (er === 2) amb = true; }
      else if (slotU.skipLf && c === '\n') slotU.skipLf = false;
      else if (c === '\\') slotU.esc = true;
      else if (c === "'") { enteringS = slotU; slotU = null; }
      else if (c === '"') { enteringD = slotU; enteringD.sawDollar = false; slotU = null; }
      else {
        if (!monotone) {
          if (c === '#' || (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') || (c === '$' && (s[i + 1] === "'" || s[i + 1] === '('))) amb = true;
          else if (c === '$' && s[i + 1] === '{') {
            const end = skipSimpleParam(s, i + 1);
            if (end >= 0) { if (!hasUnqGlob(slotU)) slotU.dotAfterQ = true; slotU.prev = ''; slotU.empty = false; i = end - 1; continue; }
            amb = true;
          }
        }
        if (isSlotSep(s, i, c, slotU)) { if (c === '`') amb = true; if (hitSlot(slotU, dg)) return hitRes; slotU = mkSlot(); }
        else if (feedWordChar(slotU, c, false, dg)) return hitRes;
      }
    }
    if (enteringS) slotS = enteringS;
    if (enteringD) slotD = enteringD;
    const exited = exitingS || exitingD;
    if (exited) {
      if ((exited.sawDollar || exited.empty || (i > 0 && isCloseExp(s[i - 1]))) && !hasUnqGlob(exited)) exited.dotAfterQ = true;
      exited.sawDollar = false;
      if (!slotU) slotU = exited; else { mergeSlot(slotU, exited); if (hitSlot(slotU, dg)) return hitRes; }
    }
    if (monotone && !slotU) {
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
  const first = scanMixed(cmd, dotglob, lastBd, lastBg, false);
  return first.hit || (first.desynced && scanMixed(cmd, dotglob, lastBd, lastBg, true).hit);
}
