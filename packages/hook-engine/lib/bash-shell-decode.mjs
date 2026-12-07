// bash-shell-decode.mjs — zero-import pure leaf helpers for Bash ANSI-C ($'...')
// and locale ($"...") quote decoding, O(N) brace detection, and raw shell word
// tokenization shared across gitattributes-glob, command-flags, command-verify,
// and gemini-stop-verify (guarantees zero import cycles).

const ANSI_C_SIMPLE = {
  a: '\x07', b: '\x08', e: '\x1b', E: '\x1b', f: '\x0c', n: '\n', r: '\r', t: '\t', v: '\x0b',
  '\\': '\\', "'": "'", '"': '"', '?': '?',
};

const isExtglobOp = (ch) => ch === '@' || ch === '?' || ch === '*' || ch === '+' || ch === '!';
const isBashWs = (s, i) => { const c = s[i]; return c === ' ' || c === '\t' || c === '\n' || (c === '\r' && s[i + 1] === '\n'); };
const isHashOp = (c) => c === ';' || c === '&' || c === '|' || c === '<' || c === '>' || c === '(' || c === ')' || c === '`';

function skipSimpleParam(s, braceIdx) {
  if (s[braceIdx] !== '{') return -1;
  for (let i = braceIdx + 1; i < s.length; i += 1) {
    if (s[i] === '}') return i + 1;
    if (/[\s"'\\`$({[]/.test(s[i])) return -1;
  }
  return -1;
}

function readAnsiCBody(cmd, start, stopMode = 0) {
  let i = start; let out = ''; let nulHit = false; let hadEsc = false;
  while (i < cmd.length) {
    const ch = cmd[i];
    if (stopMode && ch === '$' && cmd[i + 1] === "'") {
      if (stopMode === 2 && hadEsc && cmd[i + 2] !== '\\') return { value: nulHit ? out : `${out}$`, nextIdx: i + 2, closed: true, needAlt: false };
      return { value: null, nextIdx: i, closed: false, needAlt: hadEsc && cmd[i + 2] !== '\\' };
    }
    if (ch === "'") return { value: out, nextIdx: i + 1, closed: true, needAlt: false };
    if (ch !== '\\') { if (ch === '\0') nulHit = true; else if (!nulHit) out += ch; i += 1; continue; }
    if (i + 1 >= cmd.length) return { value: out, nextIdx: cmd.length, closed: false, needAlt: false };
    const esc = cmd[i + 1]; hadEsc = true;
    if (Object.prototype.hasOwnProperty.call(ANSI_C_SIMPLE, esc)) { if (!nulHit) out += ANSI_C_SIMPLE[esc]; i += 2; continue; }
    if (esc === 'x') {
      const m = /^[0-9a-fA-F]{1,2}/.exec(cmd.slice(i + 2, i + 4));
      if (m) { const c = parseInt(m[0], 16); if (c === 0) nulHit = true; else if (!nulHit) out += String.fromCharCode(c); i += 2 + m[0].length; }
      else { if (!nulHit) out += '\\x'; i += 2; }
      continue;
    }
    if (esc === 'u' || esc === 'U') {
      const m = (esc === 'u' ? /^[0-9a-fA-F]{1,4}/ : /^[0-9a-fA-F]{1,8}/).exec(cmd.slice(i + 2, i + (esc === 'u' ? 6 : 10)));
      if (m) { const cp = parseInt(m[0], 16); if (cp === 0) nulHit = true; else if (!nulHit && cp <= 0x10ffff) out += String.fromCodePoint(cp); i += 2 + m[0].length; }
      else { if (!nulHit) out += `\\${esc}`; i += 2; }
      continue;
    }
    if (esc >= '0' && esc <= '7') {
      const m = /^[0-7]{1,3}/.exec(cmd.slice(i + 1, i + 4));
      const c = parseInt(m[0], 8) & 0xff;
      if (c === 0) nulHit = true; else if (!nulHit) out += String.fromCharCode(c);
      i += 1 + m[0].length; continue;
    }
    if (esc === 'c') {
      if (i + 2 >= cmd.length || cmd[i + 2] === "'") {
        if (!nulHit) out += '\\c';
        return { value: out, nextIdx: i + 2 >= cmd.length ? cmd.length : i + 3, closed: i + 2 < cmd.length, needAlt: false };
      }
      const next = cmd[i + 2];
      if (next === '\\' && i + 3 < cmd.length && cmd[i + 3] === "'") { if (!nulHit) out += "\x1c'"; i += 4; continue; }
      const dblBs = next === '\\' && i + 3 < cmd.length && cmd[i + 3] === '\\';
      const c = dblBs ? 0x1c : (next === '?' ? 0x7f : (next.toUpperCase().charCodeAt(0) & 0x1f));
      if (c === 0) nulHit = true; else if (!nulHit) out += String.fromCharCode(c);
      i += dblBs ? 4 : 3; continue;
    }
    if (!nulHit) out += `\\${esc}`;
    i += 2;
  }
  return { value: out, nextIdx: cmd.length, closed: false, needAlt: false };
}

function formatDecodedAnsiC(decoded) {
  if (!decoded) return "''";
  if (!/[\s;&|<>`#$[\]{}()'"!^-]/.test(decoded) && !decoded.endsWith('\\')) return decoded;
  if (!decoded.includes("'")) return `'${decoded}'`;
  if (!/["\\$`]/.test(decoded)) return `"${decoded}"`;
  return `'${decoded.replace(/'/g, "'\\''")}'`;
}

function decodeAnsiCPass(s, ignoreOuter, stripCont = false, stopMode = 0) {
  let out = ''; let inS = false; let inD = false; let atWord = true; let prevOp = false; let needAlt = false;
  const hasNl = !ignoreOuter && s.includes('\n');
  const skipCont = (pos) => {
    let k = pos;
    while (stripCont && s[k] === '\\' && (s[k + 1] === '\n' || (s[k + 1] === '\r' && s[k + 2] === '\n'))) k += s[k + 1] === '\r' ? 3 : 2;
    return k;
  };
  const fail = () => ({ out: '', desynced: true, needAlt: false });
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (!ignoreOuter && !inS && !inD && c === '#') {
      if (atWord) {
        const nl = s.indexOf('\n', i + 1);
        if (nl < 0) { out += s.slice(i); break; }
        out += s.slice(i, nl + 1); i = nl + 1; atWord = true; prevOp = false; continue;
      }
      if (prevOp) return fail();
    }
    if (!inS && c === '\\') {
      if (stripCont && s[i + 1] === '\n') { i += 2; continue; }
      if (stripCont && s[i + 1] === '\r' && s[i + 2] === '\n') { i += 3; continue; }
      if (i + 1 < s.length) { out += c + s[i + 1]; i += 2; atWord = false; prevOp = false; continue; }
    }
    if (!ignoreOuter && inS) { if (c === "'") inS = false; out += c; i += 1; continue; }
    if (!ignoreOuter && inD) {
      if (c === '"') inD = false;
      else if (c === '`') return fail();
      else if (c === '$') {
        const k = skipCont(i + 1);
        if (s[k] === '{') { const end = skipSimpleParam(s, k); if (end < 0) return fail(); out += `$${s.slice(k, end)}`; i = end; continue; }
        if (s[k] === '(') return fail();
        out += '$'; i = k; continue;
      }
      out += c; i += 1; continue;
    }
    if (c === '$') {
      const k = skipCont(i + 1);
      if (s[k] === "'") {
        const r = readAnsiCBody(s, k + 1, stopMode);
        if (!ignoreOuter && !r.closed) return fail();
        if (r.needAlt) needAlt = true;
        out += r.value === null ? s.slice(i, r.nextIdx) : formatDecodedAnsiC(r.value);
        i = r.nextIdx; atWord = false; prevOp = false; continue;
      }
      if (s[k] === '"') { if (!ignoreOuter) inD = true; out += '"'; i = k + 1; atWord = false; prevOp = false; continue; }
      if (!ignoreOuter && s[k] === '{') {
        const end = skipSimpleParam(s, k); if (end < 0) return fail();
        out += `$${s.slice(k, end)}`; i = end; atWord = false; prevOp = false; continue;
      }
      out += '$'; i = k; atWord = false; prevOp = false; continue;
    }
    if (!ignoreOuter) {
      if ((hasNl && c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') || c === '`') return fail();
      if (c === "'") { inS = true; atWord = false; prevOp = false; }
      else if (c === '"') { inD = true; atWord = false; prevOp = false; }
      else { atWord = isBashWs(s, i); prevOp = isHashOp(c); }
    }
    out += c; i += 1;
  }
  return { out, desynced: !ignoreOuter && (inS || inD), needAlt };
}

export function decodeBashAnsiCQuotes(cmd) {
  if (typeof cmd !== 'string') return cmd;
  const hasCont = cmd.includes('\\\n') || cmd.includes('\\\r\n');
  if (!hasCont && !cmd.includes("$'") && !cmd.includes('$"')) return cmd;
  const first = decodeAnsiCPass(cmd, false, hasCont, 0);
  if (!first.desynced) return first.out;
  const raw = hasCont ? cmd.replace(/\\\r?\n/g, '') : cmd;
  const p2a = decodeAnsiCPass(raw, true, false, 1);
  if (!p2a.needAlt) return p2a.out;
  const p2b = decodeAnsiCPass(raw, true, false, 2).out;
  return p2a.out === p2b ? p2a.out : `${p2a.out}\n${p2b}`;
}

export function hasExpandableBrace(s) {
  const open = s.indexOf('{'); const close = open >= 0 ? s.lastIndexOf('}') : -1;
  return close > open + 1 && (s.slice(open + 1, close).includes(',') || s.slice(open + 1, close).includes('..'));
}

export function splitRawShellWords(cmd) {
  const out = []; let cur = ''; let lastCh = ''; let parenDepth = 0; let braceDepth = 0;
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
      if (cur) { out.push(cur); cur = ''; lastCh = ''; }
      if (ws || c === ';' || c === '&' || c === '`') { parenDepth = 0; braceDepth = 0; }
      continue;
    }
    cur += c; lastCh = c;
  }
  if (cur) out.push(cur);
  return out;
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
    let cl = nextCl[d];
    if (cl !== -1 && cl < i + 2) { cl = str.indexOf(`${d}]`, i + 2); nextCl[d] = cl; }
    if (cl < 0) return -1;
    if (nextRb !== -1 && nextRb < i + 2) nextRb = str.indexOf(']', i + 2);
    if (nextRb >= 0 && nextRb < cl && !(nextRb === i + 2 && cl === i + 3)) return -1;
    return cl + 1;
  };
}

export function findMatchingGroup(pat, start, openCh, closeCh, respectBrackets = openCh !== '{') {
  let depth = 0; let inBracket = false; let bFirst = -1;
  const scanPosix = respectBrackets ? makePosixScanner(pat) : null;
  for (let i = start; i < pat.length; i += 1) {
    const c = pat[i];
    if (respectBrackets && inBracket) {
      const pe = scanPosix(i);
      if (pe >= 0) { i = pe; continue; }
      if (c === ']' && i > bFirst) inBracket = false;
      continue;
    }
    if (respectBrackets && c === '[') { inBracket = true; bFirst = i + 1 + ((pat[i + 1] === '!' || pat[i + 1] === '^') ? 1 : 0); continue; }
    if (c === openCh) depth += 1;
    else if (c === closeCh) { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

export function splitTopLevelGroup(str, sep, respectBrackets = sep !== ',') {
  const parts = []; let start = 0; let braceD = 0; let parenD = 0; let inBracket = false; let bFirst = -1;
  const scanPosix = respectBrackets ? makePosixScanner(str) : null;
  for (let i = 0; i < str.length; i += 1) {
    const c = str[i];
    if (respectBrackets && inBracket) {
      const pe = scanPosix(i);
      if (pe >= 0) { i = pe; continue; }
      if (c === ']' && i > bFirst) inBracket = false;
      continue;
    }
    if (respectBrackets && c === '[') { inBracket = true; bFirst = i + 1 + ((str[i + 1] === '!' || str[i + 1] === '^') ? 1 : 0); continue; }
    if (c === '{') braceD += 1;
    else if (c === '}') braceD = Math.max(0, braceD - 1);
    else if (respectBrackets && c === '(') parenD += 1;
    else if (respectBrackets && c === ')') parenD = Math.max(0, parenD - 1);
    else if (c === sep && braceD === 0 && parenD === 0) { parts.push(str.slice(start, i)); start = i + 1; }
  }
  parts.push(str.slice(start));
  return parts;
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
      const top = stack.pop();
      if (top.hasSlash && stack.length > 0) stack[stack.length - 1].hasSlash = true;
      if (top.hasSlash && top.hasComma && (bestOpen < 0 || top.pos < bestOpen)) { bestOpen = top.pos; bestClose = i; }
    }
  }
  return bestOpen >= 0 ? { open: bestOpen, close: bestClose } : null;
}

export function expandSlashBraces(cand, budget = null) {
  if (!cand.includes('{') || !cand.includes(',') || (!cand.includes('/') && !cand.includes('\\'))) return { paths: [cand], overflow: false };
  const paths = []; const queue = [{ s: cand, d: 0 }];
  const maxChars = Math.min(EXPAND_CHAR_LIMIT, Math.max(4096, cand.length * 3));
  const budgetLimit = budget?.limit ?? EXPAND_CHAR_LIMIT;
  let totalChars = 0; let overflow = false;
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

function hasBraceDotPrefix(pre) {
  const bi = pre.indexOf('{');
  return bi >= 0 && (/(?:^|[/\\=])\{/.test(pre) || pre.indexOf('/', bi + 1) >= 0 || pre.indexOf('\\', bi + 1) >= 0);
}

function hasDesyncedWordMixedGlob(w) {
  const bdIdx = w.lastIndexOf('}.');
  if (!/(?:^|[/\\{,(|="'])\.|\[[:=.]/.test(w) && !(bdIdx >= 0 && hasBraceDotPrefix(w.slice(0, bdIdx)))) return false;
  const o1 = w.indexOf('{'); const c1 = w.lastIndexOf('}');
  if (o1 >= 0 && c1 > o1 && /["'\\]/.test(w.slice(o1 + 1, c1))) return true;
  const o2 = w.indexOf('['); const c2 = w.lastIndexOf(']');
  return (o2 >= 0 && c2 > o2 && /["'\\]/.test(w.slice(o2 + 1, c2))) || /\\[\[\]{}()!^|-]/.test(w);
}

function scanMixedQuotedGlobDelims(s, resync = false) {
  let inS = false; let inD = false; let atWord = true; let prevOp = false; let sawHd = false; let sawNested = false;
  let unqBr = false; let unqBrc = false; let unqExt = false; let qBr = false; let qBrc = false; let qExt = false; let word = ''; let lastCh = '';
  const markQuoted = (ch) => {
    if (ch === '[' || ch === ']' || ch === '!' || ch === '^' || ch === '-' || ch === '\\') qBr = true;
    else if (ch === '{' || ch === '}') qBrc = true;
    else if (ch === '(' || ch === ')' || ch === '|') qExt = true;
  };
  const hitWord = () => (
    ((unqBr && qBr) || (unqBrc && qBrc) || (unqExt && qExt)) &&
    (/(?:^|[/\\{,(|=])\.|\[[:=.]/.test(word) || ((() => { const idx = word.lastIndexOf('}.'); return idx >= 0 && hasBraceDotPrefix(word.slice(0, idx)); })()))
  );
  const reset = () => { unqBr = false; unqBrc = false; unqExt = false; qBr = false; qBrc = false; qExt = false; word = ''; lastCh = ''; };
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (!inS && !inD && c === '#') {
      if (atWord && !sawNested) {
        if (hitWord()) return { hit: true, desynced: false };
        reset(); atWord = true; prevOp = false;
        const nl = s.indexOf('\n', i + 1); if (nl < 0) break; i = nl; continue;
      }
      if (prevOp) sawNested = true;
    }
    if (!inS && c === '\\' && i + 1 < s.length) { const nc = s[i + 1]; markQuoted(nc); word += nc; lastCh = nc; i += 1; atWord = false; prevOp = false; continue; }
    if (inS) { if (c === "'") inS = false; else { markQuoted(c); word += c; lastCh = c; } continue; }
    if (inD) {
      if (c === '"') { inD = false; continue; }
      if (c === '`' || (c === '$' && (s[i + 1] === '(' || s[i + 1] === '{'))) {
        const end = c === '$' ? skipSimpleParam(s, i + 1) : -1;
        if (end >= 0) { if (unqBr) qBr = true; if (unqBrc) qBrc = true; if (unqExt) qExt = true; lastCh = ''; i = end - 1; continue; }
        if (unqBr) qBr = true; if (unqBrc) qBrc = true; if (unqExt) qExt = true;
        sawNested = true;
        if (!resync) { if (hitWord() || (unqBrc && hasBraceDotPrefix(word) && s.includes('}.'))) return { hit: true, desynced: false }; break; }
        if (c === '$') i += 1; continue;
      }
      markQuoted(c); word += c; lastCh = c; continue;
    }
    if (c === "'") { inS = true; atWord = false; prevOp = false; continue; }
    if (c === '"') { inD = true; atWord = false; prevOp = false; continue; }
    if (!sawNested && c === '$' && s[i + 1] === '{') {
      const end = skipSimpleParam(s, i + 1);
      if (end >= 0) { lastCh = ''; atWord = false; prevOp = false; i = end - 1; continue; }
      sawNested = true;
    }
    if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') sawHd = true;
    const ws = isBashWs(s, i);
    if (ws || c === ';' || c === '&' || c === '|' || c === '<' || c === '>' || c === '`' || (c === '(' && !isExtglobOp(lastCh)) || (c === ')' && !unqBr && !unqBrc && !unqExt)) {
      if (c === '`') sawNested = true;
      if (hitWord()) return { hit: true, desynced: false };
      reset(); atWord = ws; prevOp = isHashOp(c); continue;
    }
    if (c === '[') unqBr = true; else if (c === '{') unqBrc = true; else if (c === '(' && isExtglobOp(lastCh)) unqExt = true;
    word += c; lastCh = c; atWord = false; prevOp = c === ')';
  }
  return { hit: hitWord(), desynced: inS || inD || sawNested || (sawHd && s.includes('\n')), openGlobInQuote: (unqBr || unqBrc || unqExt) && (inS || inD), word };
}

export function hasMixedQuotedGlobDelims(cmd) {
  if (typeof cmd !== 'string' || !/[[\]{}(]/.test(cmd) || !/["'\\]/.test(cmd)) return false;
  const first = scanMixedQuotedGlobDelims(cmd, false);
  if (first.hit) return true;
  if (!first.desynced) return false;
  for (const seg of cmd.split(/\r?\n|[;&|]+/)) {
    if (!/[[\]{}(]/.test(seg) || !/["'\\]/.test(seg)) continue;
    const segRes = scanMixedQuotedGlobDelims(seg, true);
    if (segRes.hit) return true;
    const segHasBraceDot = seg.includes('}.'); const words = seg.split(/[ \t]+/);
    for (const w of words) {
      if (!/[[\]{}(]/.test(w) || !/["'\\]/.test(w)) continue;
      const r = words.length === 1 ? segRes : scanMixedQuotedGlobDelims(w, false);
      if (r.hit) return true;
      if (r.openGlobInQuote && (/(?:^|[/\\{,(|=])\.|\[[:=.]/.test(r.word) || (segHasBraceDot && hasBraceDotPrefix(r.word)))) return true;
      if ((r.desynced || /[})`]"/.test(w)) && hasDesyncedWordMixedGlob(w)) return true;
    }
  }
  return false;
}
