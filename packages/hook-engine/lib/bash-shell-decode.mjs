// bash-shell-decode.mjs — zero-import pure leaf helpers for Bash ANSI-C ($'...')
// and locale ($"...") quote decoding, O(N) brace detection, and raw shell word
// tokenization shared across gitattributes-glob, command-flags, command-verify,
// and gemini-stop-verify (guarantees zero import cycles).

const ANSI_C_SIMPLE = {
  a: '\x07', b: '\x08', e: '\x1b', E: '\x1b', f: '\x0c', n: '\n', r: '\r', t: '\t', v: '\x0b',
  '\\': '\\', "'": "'", '"': '"', '?': '?',
};

const isExtglobOp = (ch) => ch === '@' || ch === '?' || ch === '*' || ch === '+' || ch === '!';

function readAnsiCBody(cmd, start) {
  let i = start; let out = ''; let nulHit = false;
  while (i < cmd.length) {
    const ch = cmd[i];
    if (ch === "'") return { value: out, nextIdx: i + 1 };
    if (ch !== '\\') { if (ch === '\0') nulHit = true; else if (!nulHit) out += ch; i += 1; continue; }
    if (i + 1 >= cmd.length) return { value: out, nextIdx: cmd.length };
    const esc = cmd[i + 1];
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
        return { value: out, nextIdx: i + 2 >= cmd.length ? cmd.length : i + 3 };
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
  return { value: out, nextIdx: cmd.length };
}

function formatDecodedAnsiC(decoded) {
  if (!decoded) return "''";
  if (!/[\s;&|<>`#$[\]{}()'"!^-]/.test(decoded) && !decoded.endsWith('\\')) return decoded;
  if (!decoded.includes("'")) return `'${decoded}'`;
  if (!/["\\$`]/.test(decoded)) return `"${decoded}"`;
  return `'${decoded.replace(/'/g, "'\\''")}'`;
}

function stripLineContinuations(cmd) {
  let out = ''; let inS = false; let inD = false; let atWord = true; let sawHd = false; let sawNested = false;
  for (let i = 0; i < cmd.length; ) {
    const c = cmd[i];
    if (!inS && !inD && c === '#' && atWord) {
      const nl = cmd.indexOf('\n', i + 1);
      if (nl < 0) { out += cmd.slice(i); break; }
      out += cmd.slice(i, nl + 1); i = nl + 1; atWord = true; continue;
    }
    if (!inS && c === '\\') {
      if (cmd[i + 1] === '\n') { i += 2; continue; }
      if (cmd[i + 1] === '\r' && cmd[i + 2] === '\n') { i += 3; continue; }
      if (i + 1 < cmd.length) { out += c + cmd[i + 1]; i += 2; atWord = false; continue; }
    }
    if (!inS && !inD && c === '$') {
      let k = i + 1;
      while (cmd[k] === '\\' && (cmd[k + 1] === '\n' || (cmd[k + 1] === '\r' && cmd[k + 2] === '\n'))) k += cmd[k + 1] === '\r' ? 3 : 2;
      if (cmd[k] === "'") {
        let j = k + 1;
        while (j < cmd.length) { if (cmd[j] === '\\' && j + 1 < cmd.length) j += 2; else if (cmd[j] === "'") { j += 1; break; } else j += 1; }
        out += `$'${cmd.slice(k + 1, j)}`; i = j; atWord = false; continue;
      }
    }
    if (inS) { if (c === "'") inS = false; }
    else if (inD) { if (c === '"') inD = false; else if (c === '`' || (c === '$' && (cmd[i + 1] === '(' || cmd[i + 1] === '{'))) sawNested = true; }
    else {
      if (c === '<' && cmd[i + 1] === '<' && cmd[i + 2] !== '<') sawHd = true;
      if (c === "'") { inS = true; atWord = false; } else if (c === '"') { inD = true; atWord = false; } else atWord = /[\s;&|<>()`]/.test(c);
    }
    out += c; i += 1;
  }
  return { out, desynced: inS || inD || sawNested || (sawHd && cmd.includes('\n')) };
}

function decodeAnsiCPass(s, ignoreOuter) {
  let out = ''; let inS = false; let inD = false; let atWord = true; let sawHd = false; let sawNested = false;
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (!ignoreOuter && !inS && !inD && c === '#' && atWord) {
      const nl = s.indexOf('\n', i + 1);
      if (nl < 0) { out += s.slice(i); break; }
      out += s.slice(i, nl + 1); i = nl + 1; atWord = true; continue;
    }
    if (!inS && c === '\\' && i + 1 < s.length) { out += c + s[i + 1]; i += 2; atWord = false; continue; }
    if (!ignoreOuter && inS) { if (c === "'") inS = false; out += c; i += 1; continue; }
    if (!ignoreOuter && inD) {
      if (c === '"') inD = false; else if (c === '`' || (c === '$' && (s[i + 1] === '(' || s[i + 1] === '{'))) sawNested = true;
      out += c; i += 1; continue;
    }
    if (c === '$' && s[i + 1] === "'") { const { value, nextIdx } = readAnsiCBody(s, i + 2); out += formatDecodedAnsiC(value); i = nextIdx; atWord = false; continue; }
    if (c === '$' && s[i + 1] === '"') { if (!ignoreOuter) inD = true; out += '"'; i += 2; atWord = false; continue; }
    if (!ignoreOuter) {
      if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') sawHd = true;
      if (c === "'") { inS = true; atWord = false; } else if (c === '"') { inD = true; atWord = false; } else atWord = /[\s;&|<>()`]/.test(c);
    }
    out += c; i += 1;
  }
  return { out, desynced: !ignoreOuter && (inS || inD || sawNested || (sawHd && s.includes('\n'))) };
}

export function decodeBashAnsiCQuotes(cmd) {
  if (typeof cmd !== 'string') return cmd;
  const hasCont = cmd.includes('\\\n') || cmd.includes('\\\r\n');
  if (!hasCont && !cmd.includes("$'") && !cmd.includes('$"')) return cmd;
  const stripped = hasCont ? stripLineContinuations(cmd) : { out: cmd, desynced: false };
  const base = stripped.out;
  if (!stripped.desynced && !base.includes("$'") && !base.includes('$"')) return base;
  const first = !stripped.desynced ? decodeAnsiCPass(base, false) : { out: base, desynced: true };
  if (!first.desynced) return first.out;
  return decodeAnsiCPass(hasCont ? cmd.replace(/\\\r?\n/g, '') : base, true).out;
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
  let cur = ''; let lastCh = ''; let parenDepth = 0; let braceDepth = 0;
  for (let i = 0; i < cmd.length; i += 1) {
    const c = cmd[i];
    if (c === '\\' && (cmd[i + 1] === '\n' || (cmd[i + 1] === '\r' && cmd[i + 2] === '\n'))) { i += cmd[i + 1] === '\r' ? 2 : 1; continue; }
    if (c === '{') { braceDepth += 1; cur += c; lastCh = c; continue; }
    if (c === '}' && braceDepth > 0) { braceDepth -= 1; cur += c; lastCh = c; continue; }
    if (c === '(' && (parenDepth > 0 || isExtglobOp(lastCh))) { parenDepth += 1; cur += c; lastCh = c; continue; }
    if (c === '(' && braceDepth > 0) { cur += c; lastCh = c; continue; }
    if (c === ')' && (braceDepth > 0 || parenDepth > 0)) { if (parenDepth > 0) parenDepth -= 1; cur += c; lastCh = c; continue; }
    if (/\s/.test(c) || c === ';' || c === '&' || c === '`' || ((c === '|' || c === '<' || c === '>' || c === '(' || c === ')') && parenDepth === 0 && braceDepth === 0)) {
      if (cur) { out.push(cur); cur = ''; lastCh = ''; }
      if (/\s/.test(c) || c === ';' || c === '&' || c === '`') { parenDepth = 0; braceDepth = 0; }
      continue;
    }
    cur += c; lastCh = c;
  }
  if (cur) out.push(cur);
  return out;
}

export function tokenizeCommand(cmd) {
  if (typeof cmd !== 'string') return [];
  const out = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(cmd)) !== null) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function makePosixScanner(str) {
  const nextCl = { ':': -2, '=': -2, '.': -2 };
  let nextRb = -2;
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
  const parts = [];
  let start = 0; let braceD = 0; let parenD = 0; let inBracket = false; let bFirst = -1;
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
    else if (c === sep && braceD === 0 && parenD === 0) {
      parts.push(str.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(str.slice(start));
  return parts;
}

const EXPAND_CHAR_LIMIT = 524288;

function findFirstSlashBrace(s) {
  const stack = [];
  let bestOpen = -1; let bestClose = -1;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c === '{') stack.push({ pos: i, hasSlash: false, hasComma: false });
    else if ((c === '/' || c === '\\') && stack.length > 0) stack[stack.length - 1].hasSlash = true;
    else if (c === ',' && stack.length > 0) stack[stack.length - 1].hasComma = true;
    else if (c === '}' && stack.length > 0) {
      const top = stack.pop();
      if (top.hasSlash && stack.length > 0) stack[stack.length - 1].hasSlash = true;
      if (top.hasSlash && top.hasComma && (bestOpen < 0 || top.pos < bestOpen)) {
        bestOpen = top.pos; bestClose = i;
      }
    }
  }
  return bestOpen >= 0 ? { open: bestOpen, close: bestClose } : null;
}

export function expandSlashBraces(cand, budget = null) {
  if (!cand.includes('{') || !cand.includes(',') || (!cand.includes('/') && !cand.includes('\\'))) {
    return { paths: [cand], overflow: false };
  }
  const paths = [];
  const queue = [{ s: cand, d: 0 }];
  const maxChars = Math.min(EXPAND_CHAR_LIMIT, Math.max(4096, cand.length * 3));
  const budgetLimit = budget?.limit ?? EXPAND_CHAR_LIMIT;
  let totalChars = 0;
  let overflow = false;
  while (queue.length > 0) {
    const { s, d } = queue.shift();
    const hit = findFirstSlashBrace(s);
    if (!hit) { paths.push(s); continue; }
    const inner = s.slice(hit.open + 1, hit.close);
    const alts = [...new Set(splitTopLevelGroup(inner, ',', false))];
    const pre = s.slice(0, hit.open);
    const post = s.slice(hit.close + 1);
    let addedChars = 0;
    for (const alt of alts) addedChars += pre.length + alt.length + post.length;
    if (
      d >= 4 ||
      paths.length + queue.length + alts.length > 64 ||
      totalChars + addedChars > maxChars ||
      (budget && budget.chars + addedChars > budgetLimit)
    ) {
      overflow = true;
      break;
    }
    totalChars += addedChars;
    if (budget) budget.chars += addedChars;
    for (const alt of alts) queue.push({ s: `${pre}${alt}${post}`, d: d + 1 });
  }
  return { paths, overflow };
}

function skipDQuoteExp(s, start) {
  const stack = [{ close: s[start + 1] === '(' ? ')' : '}', param: s[start + 1] === '{', prevD: false }];
  let inS = false; let inD = false;
  for (let i = start + 2; i < s.length; i += 1) {
    const c = s[i];
    if (!inS && c === '\\' && i + 1 < s.length) { i += 1; continue; }
    if (inS) { if (c === "'") inS = false; continue; }
    if (inD) {
      if (c === '"') inD = false;
      else if (c === '$' && (s[i + 1] === '(' || s[i + 1] === '{')) { stack.push({ close: s[i + 1] === '(' ? ')' : '}', param: s[i + 1] === '{', prevD: true }); inD = false; i += 1; }
      continue;
    }
    const top = stack[stack.length - 1];
    if (!top.param && c === '#') return -1;
    if (!top.param && c === '$' && s[i + 1] === "'") { i += 2; while (i < s.length && s[i] !== "'") i += (s[i] === '\\' && i + 1 < s.length) ? 2 : 1; continue; }
    if (!top.param && c === "'") { inS = true; continue; }
    if (c === '"') { inD = true; continue; }
    if (c === '$' && (s[i + 1] === '(' || s[i + 1] === '{')) { stack.push({ close: s[i + 1] === '(' ? ')' : '}', param: s[i + 1] === '{', prevD: false }); i += 1; continue; }
    if (c === '(' && top.close === ')') { stack.push({ close: ')', param: false, prevD: false }); continue; }
    if (c === '{' && top.close === '}') { stack.push({ close: '}', param: top.param, prevD: false }); continue; }
    if (c === top.close) { stack.pop(); inD = top.prevD; if (stack.length === 0) return i + 1; }
  }
  return -1;
}

function scanMixedQuotedGlobDelims(s) {
  let inS = false; let inD = false; let atWord = true; let sawHd = false; let sawNested = false;
  let unqBr = false; let unqBrc = false; let qStruct = false; let qBrOp = false; let word = ''; let lastCh = '';
  const markQuoted = (ch) => { if (/[[\]{}()]/.test(ch)) qStruct = true; else if (ch === '!' || ch === '^' || ch === '-' || ch === '|') qBrOp = true; };
  const hitWord = () => (
    (((unqBr || unqBrc) && qStruct) || (unqBr && qBrOp)) &&
    (/(?:^|[/\\{,(|=])\.|\[[:=.]/.test(word) || (word.includes('}.') && /(?:^|[/\\=])\{/.test(word.slice(0, word.lastIndexOf('}.')))))
  );
  const reset = () => { unqBr = false; unqBrc = false; qStruct = false; qBrOp = false; word = ''; lastCh = ''; };
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (!inS && !inD && c === '#' && atWord) {
      if (hitWord()) return { hit: true, desynced: false };
      reset(); atWord = true;
      const nl = s.indexOf('\n', i + 1);
      if (nl < 0) break;
      i = nl; continue;
    }
    if (!inS && c === '\\' && i + 1 < s.length) { const nc = s[i + 1]; markQuoted(nc); word += nc; lastCh = nc; i += 1; atWord = false; continue; }
    if (inS) { if (c === "'") inS = false; else { markQuoted(c); word += c; lastCh = c; } continue; }
    if (inD) {
      if (c === '"') { inD = false; continue; }
      if (c === '`') { sawNested = true; break; }
      if (c === '$' && (s[i + 1] === '(' || s[i + 1] === '{')) {
        const end = skipDQuoteExp(s, i);
        if (end < 0) { sawNested = true; break; }
        if (unqBr || unqBrc) qStruct = true;
        lastCh = '';
        i = end - 1; continue;
      }
      markQuoted(c); word += c; lastCh = c; continue;
    }
    if (c === "'") { inS = true; atWord = false; continue; }
    if (c === '"') { inD = true; atWord = false; continue; }
    if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') sawHd = true;
    if (/[\s;&|<>`]/.test(c) || (c === '(' && !isExtglobOp(lastCh)) || (c === ')' && !unqBr && !unqBrc)) {
      if (hitWord()) return { hit: true, desynced: false };
      reset(); atWord = true; continue;
    }
    if (c === '[' || (c === '(' && isExtglobOp(lastCh))) unqBr = true; else if (c === '{') unqBrc = true;
    word += c; lastCh = c; atWord = false;
  }
  return { hit: hitWord(), desynced: inS || inD || sawNested || (sawHd && s.includes('\n')) };
}

export function hasMixedQuotedGlobDelims(cmd) {
  if (typeof cmd !== 'string' || !/[[\]{}(]/.test(cmd) || !/["'\\]/.test(cmd)) return false;
  const first = scanMixedQuotedGlobDelims(cmd);
  if (first.hit) return true;
  if (!first.desynced) return false;
  for (const seg of cmd.split(/\r?\n|[;&|]+/)) {
    if (/[[\]{}(]/.test(seg) && /["'\\]/.test(seg) && scanMixedQuotedGlobDelims(seg).hit) return true;
  }
  return false;
}
