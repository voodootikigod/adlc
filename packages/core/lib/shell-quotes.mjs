// Pure zero-dependency POSIX/Bash quote, ANSI-C ($'...'), backtick (`...`),
// and double-quoted nested substitution ("$(...)", "${...}", "`...`") scanners.
// Leaf module with zero imports: single-pass O(N) iterative SMI frame stack.

const CMD_POS_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', 'time']);

const F_SQ = 0, F_ANSIC = 1, F_BT = 2, F_DQ = 3, F_PARAM = 4, F_CMDSUB = 5, F_PAREN = 6;
const KIND_MASK = 7;
const B_CMD_POS = 1 << 3;
const B_WORD_START = 1 << 4;
const B_CASE_PAT = 1 << 5;
const B_PAT_OPEN = 1 << 6;
const B_ARITH = 1 << 7;
const NEED_IN_SHIFT = 8;
const NEED_IN_MASK = 3 << NEED_IN_SHIFT;
const CASE_DEPTH_SHIFT = 10;
const CASE_DEPTH_UNIT = 1 << CASE_DEPTH_SHIFT;
const MAX_CASE_DEPTH = 0xFFFF;

export function isWordSeparator(ch) {
  return (
    ch === ' ' || ch === '\t' || ch === '\n' ||
    ch === ';' || ch === '&' || ch === '|' ||
    ch === '<' || ch === '>' || ch === '(' || ch === ')'
  );
}

/** Skip zero or more POSIX `\<LF>` line-continuation pairs starting at `i`. */
export function skipLineContinuations(s, i) {
  let p = i;
  while (s[p] === '\\' && s[p + 1] === '\n') p += 2;
  return p;
}

/**
 * Scan from opening `` ` `` of a POSIX backtick command substitution to its
 * matching unescaped closing `` ` ``. Single/double quotes inside backticks do
 * not quote backticks; backslashes escape the next char (stripping `\<LF>` when
 * `stripContinuations` is true).
 */
export function scanBacktickSpan(s, start, stripContinuations = false) {
  if (!stripContinuations) {
    for (let i = start + 1; i < s.length; i += 1) {
      if (s[i] === '\\') { i += 1; continue; }
      if (s[i] === '`') return { end: i + 1, closed: true, text: '', hadLineContinuation: false };
    }
    return { end: s.length, closed: false, text: '', hadLineContinuation: false };
  }
  let out = '';
  let chunkStart = start;
  let hadLineContinuation = false;
  for (let i = start + 1; i < s.length; i += 1) {
    if (s[i] === '\\') {
      if (s[i + 1] === '\n') {
        out += s.slice(chunkStart, i);
        hadLineContinuation = true;
        i += 1;
        chunkStart = i + 1;
        continue;
      }
      i += 1;
      continue;
    }
    if (s[i] === '`') {
      const end = i + 1;
      const text = hadLineContinuation ? out + s.slice(chunkStart, end) : s.slice(start, end);
      return { end, closed: true, text, hadLineContinuation };
    }
  }
  const text = hadLineContinuation ? out + s.slice(chunkStart, s.length) : s.slice(start, s.length);
  return { end: s.length, closed: false, text, hadLineContinuation };
}

function makeCmdFrame(kind, patOpen = false, arith = false) {
  return kind | B_CMD_POS | B_WORD_START | (patOpen ? B_PAT_OPEN : 0) | (arith ? B_ARITH : 0);
}

function advanceWordStart(f) {
  const needIn = (f & NEED_IN_MASK) >>> NEED_IN_SHIFT;
  const next = needIn === 1 ? (f & ~NEED_IN_MASK) | (2 << NEED_IN_SHIFT) : f;
  return next & ~(B_CMD_POS | B_WORD_START);
}

function isIdentChar(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '_';
}

function readHeredocDelim(s, start) {
  let j = start;
  let delim = '';
  let quote = null;
  while (j < s.length) {
    const ch = s[j];
    if (quote === "'") { if (ch === "'") quote = null; else delim += ch; j += 1; continue; }
    if (quote === "$'") {
      if (ch === '\\' && j + 1 < s.length) {
        const next = s[j + 1];
        delim += (next === "'" || next === '\\' || next === '"') ? next : '\\' + next;
        j += 2; continue;
      }
      if (ch === "'") quote = null; else delim += ch;
      j += 1; continue;
    }
    if (quote === '"') {
      if (ch === '\\' && j + 1 < s.length) {
        const next = s[j + 1];
        if (next === '"' || next === '\\' || next === '$' || next === '`') delim += next;
        else if (next !== '\n') delim += '\\' + next;
        j += 2; continue;
      }
      if (ch === '"') quote = null; else delim += ch;
      j += 1; continue;
    }
    if (isWordSeparator(ch) || ch === '#') break;
    if (ch === '\\' && j + 1 < s.length) { if (s[j + 1] !== '\n') delim += s[j + 1]; j += 2; continue; }
    if (ch === '$' && s[j + 1] === "'") { quote = "$'"; j += 2; continue; }
    if (ch === "'" || ch === '"') { quote = ch; j += 1; continue; }
    delim += ch;
    j += 1;
  }
  return { delim, nextIndex: j };
}

function consumeNestedHeredocs(s, pos, heredocs) {
  let i = pos;
  for (let h = 0; h < heredocs.length; h += 1) {
    const { delim, stripTabs } = heredocs[h];
    let matched = false;
    while (i < s.length) {
      const nl = s.indexOf('\n', i);
      const lineEnd = nl === -1 ? s.length : nl;
      let t = i;
      if (stripTabs) while (t < lineEnd && s[t] === '\t') t += 1;
      i = nl === -1 ? s.length : nl + 1;
      if (lineEnd - t === delim.length && s.startsWith(delim, t)) { matched = true; break; }
    }
    if (!matched) return -1;
  }
  return i;
}

/**
 * Single-pass iterative scanner for a nested substitution (`$(...)`, `${...}`,
 * or `` `...` ``) encountered inside double quotes (`"..."`). Tracks balanced
 * nested quotes (`'...'`, `$'...'`, `"..."`), backticks, subshells, heredocs,
 * `case ... esac`, comments, and escapes in strictly O(N) time with zero recursion.
 * Returns `null` if `s[start]` does not open a nested substitution.
 */
export function scanDoubleQuotedSubst(s, start, stripContinuations = false) {
  const c0 = s[start];
  if (c0 === '`') return scanBacktickSpan(s, start, stripContinuations);
  if (c0 !== '$') return null;

  const openPos = stripContinuations ? skipLineContinuations(s, start + 1) : start + 1;
  const opener = s[openPos];
  if (opener !== '(' && opener !== '{') return null;

  let out = '';
  let chunkStart = start;
  let hadLineContinuation = false;
  if (openPos > start + 1) { out += '$'; hadLineContinuation = true; chunkStart = openPos; }

  const frames = [opener === '(' ? makeCmdFrame(F_CMDSUB) : F_PARAM];
  let heredocMap = null;
  let i = openPos + 1;
  if (opener === '(' && s[i] === '(') { frames.push(makeCmdFrame(F_PAREN, false, true)); i += 1; }

  const buildResult = (endPos, closed) => {
    const end = Math.min(endPos, s.length);
    const text = stripContinuations
      ? (hadLineContinuation ? out + s.slice(chunkStart, end) : s.slice(start, end))
      : '';
    return { end, closed, text, hadLineContinuation };
  };

  while (i < s.length && frames.length > 0) {
    const topIdx = frames.length - 1;
    const f = frames[topIdx];
    const kind = f & KIND_MASK;
    const c = s[i];

    if (kind === F_SQ) { if (c === "'") frames.pop(); i += 1; continue; }
    if (kind === F_ANSIC) {
      if (c === '\\') { i += 2; continue; }
      if (c === "'") frames.pop();
      i += 1; continue;
    }
    if (kind === F_BT) {
      if (c === '\\') {
        if (stripContinuations && s[i + 1] === '\n') {
          out += s.slice(chunkStart, i); hadLineContinuation = true; i += 2; chunkStart = i; continue;
        }
        i += 2; continue;
      }
      if (c === '`') frames.pop();
      i += 1; continue;
    }
    if (kind === F_DQ || kind === F_PARAM) {
      if (c === '\\') {
        if (stripContinuations && s[i + 1] === '\n') {
          out += s.slice(chunkStart, i); hadLineContinuation = true; i += 2; chunkStart = i; continue;
        }
        i += 2; continue;
      }
      if (kind === F_DQ && c === '"') { frames.pop(); i += 1; continue; }
      if (kind === F_PARAM && c === '}') { frames.pop(); i += 1; continue; }
      if (kind === F_PARAM && c === "'") { frames.push(F_SQ); i += 1; continue; }
      if (kind === F_PARAM && c === '"') { frames.push(F_DQ); i += 1; continue; }
      if (c === '`') { frames.push(F_BT); i += 1; continue; }
      if (c === '$') {
        const p = stripContinuations ? skipLineContinuations(s, i + 1) : i + 1;
        const next = s[p];
        if (next === '(' || next === '{' || (kind === F_PARAM && next === "'")) {
          if (p > i + 1) { out += s.slice(chunkStart, i + 1); hadLineContinuation = true; chunkStart = p; }
          frames.push(next === '(' ? makeCmdFrame(F_CMDSUB) : next === '{' ? F_PARAM : F_ANSIC);
          i = p + 1;
          if (next === '(' && s[i] === '(') { frames.push(makeCmdFrame(F_PAREN, false, true)); i += 1; }
          continue;
        }
      }
      i += 1; continue;
    }

    // Command substitution `$(...)` or nested subshell/grouping/arith `(...)`.
    if (c === '\\') {
      if (stripContinuations && s[i + 1] === '\n') {
        out += s.slice(chunkStart, i); hadLineContinuation = true; i += 2; chunkStart = i; continue;
      }
      frames[topIdx] = advanceWordStart(f);
      i += 2; continue;
    }
    if (c === '#' && (f & B_WORD_START) !== 0) {
      const nl = s.indexOf('\n', i + 1);
      i = nl === -1 ? s.length : nl;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      frames[topIdx] = advanceWordStart(f);
      frames.push(c === "'" ? F_SQ : c === '"' ? F_DQ : F_BT);
      i += 1; continue;
    }
    if (c === '$') {
      const p = stripContinuations ? skipLineContinuations(s, i + 1) : i + 1;
      const next = s[p];
      if (next === '(' || next === '{' || next === "'") {
        if (p > i + 1) { out += s.slice(chunkStart, i + 1); hadLineContinuation = true; chunkStart = p; }
        frames[topIdx] = advanceWordStart(f);
        frames.push(next === '(' ? makeCmdFrame(F_CMDSUB) : next === '{' ? F_PARAM : F_ANSIC);
        i = p + 1;
        if (next === '(' && s[i] === '(') { frames.push(makeCmdFrame(F_PAREN, false, true)); i += 1; }
        continue;
      }
      frames[topIdx] = advanceWordStart(f);
      i += 1; continue;
    }
    if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<' && (f & B_ARITH) === 0) {
      let k = i + 2;
      const stripTabs = s[k] === '-';
      if (stripTabs) k += 1;
      while (s[k] === ' ' || s[k] === '\t') k += 1;
      const { delim, nextIndex } = readHeredocDelim(s, k);
      if (nextIndex > k) {
        if (!heredocMap) heredocMap = new Map();
        let list = heredocMap.get(topIdx);
        if (!list) { list = []; heredocMap.set(topIdx, list); }
        list.push({ delim, stripTabs });
        frames[topIdx] = f | B_WORD_START;
        i = nextIndex;
        continue;
      }
      frames[topIdx] = f | B_WORD_START; i += 2; continue;
    }
    if (c === '(') {
      const patOpen = (f & (B_CASE_PAT | B_WORD_START)) === (B_CASE_PAT | B_WORD_START);
      const isArith = (f & B_ARITH) !== 0 || s[i + 1] === '(';
      frames[topIdx] = advanceWordStart(f);
      frames.push(makeCmdFrame(F_PAREN, patOpen, isArith));
      i += 1; continue;
    }
    if (c === ')') {
      if (kind === F_PAREN) {
        const wasPatOpen = (f & B_PAT_OPEN) !== 0;
        if (heredocMap?.has(topIdx)) heredocMap.delete(topIdx);
        frames.pop();
        if (frames.length > 0) {
          const pIdx = frames.length - 1;
          const pf = frames[pIdx];
          const pk = pf & KIND_MASK;
          if (pk === F_CMDSUB || pk === F_PAREN) {
            frames[pIdx] = wasPatOpen ? (pf & ~B_CASE_PAT) | B_CMD_POS | B_WORD_START : pf | B_WORD_START;
          }
        }
        i += 1; continue;
      }
      if ((f >>> CASE_DEPTH_SHIFT) > 0) {
        frames[topIdx] = (f & ~B_CASE_PAT) | B_CMD_POS | B_WORD_START;
        i += 1; continue;
      }
      if (heredocMap?.has(topIdx)) heredocMap.delete(topIdx);
      frames.pop(); i += 1; continue;
    }
    if (c === '\n' && heredocMap?.get(topIdx)?.length > 0) {
      const list = heredocMap.get(topIdx);
      const after = consumeNestedHeredocs(s, i + 1, list);
      list.length = 0;
      if (after === -1) return buildResult(s.length, false);
      frames[topIdx] = f | B_CMD_POS | B_WORD_START;
      i = after; continue;
    }
    if (c === ';' || c === '&' || c === '|' || c === '\n') {
      if (c === ';' && (f >>> CASE_DEPTH_SHIFT) > 0 && (s[i + 1] === ';' || s[i + 1] === '&')) {
        frames[topIdx] = f | B_CASE_PAT | B_CMD_POS | B_WORD_START;
        i += (s[i + 1] === ';' && s[i + 2] === '&') ? 3 : 2; continue;
      }
      if (c === '|' && (f & B_CASE_PAT) !== 0) {
        frames[topIdx] = (f & ~B_CMD_POS) | B_WORD_START;
        i += 1; continue;
      }
      if (c === '\n' && (f & NEED_IN_MASK) !== 0) { frames[topIdx] = f | B_WORD_START; i += 1; continue; }
      frames[topIdx] = f | B_CMD_POS | B_WORD_START;
      i += 1; continue;
    }
    if (c === ' ' || c === '\t' || c === '<' || c === '>') { frames[topIdx] = f | B_WORD_START; i += 1; continue; }
    if ((f & B_WORD_START) !== 0) {
      if ((c === '!' || c === '{') && (i + 1 >= s.length || isWordSeparator(s[i + 1]))) {
        const needIn = (f & NEED_IN_MASK) >>> NEED_IN_SHIFT;
        frames[topIdx] = needIn === 1
          ? ((f & ~(NEED_IN_MASK | B_CMD_POS | B_WORD_START)) | (2 << NEED_IN_SHIFT))
          : (f & ~B_WORD_START);
        i += 1; continue;
      }
      if (c >= 'a' && c <= 'z') {
        let k = i + 1;
        while (k < s.length && isIdentChar(s[k])) k += 1;
        if ((k === s.length || isWordSeparator(s[k])) && k - i <= 5) {
          const kw = s.slice(i, k);
          const needIn = (f & NEED_IN_MASK) >>> NEED_IN_SHIFT;
          const caseDepth = f >>> CASE_DEPTH_SHIFT;
          let nf = f & ~B_WORD_START;
          if (needIn === 1) nf = (nf & ~(NEED_IN_MASK | B_CMD_POS)) | (2 << NEED_IN_SHIFT);
          else if (needIn === 2 && kw === 'in') nf = (nf & ~NEED_IN_MASK) | B_CASE_PAT | B_CMD_POS;
          else if (caseDepth > 0 && (nf & B_CMD_POS) !== 0 && kw === 'esac') nf = (nf - CASE_DEPTH_UNIT) & ~(B_CASE_PAT | B_CMD_POS);
          else if ((nf & (B_CMD_POS | B_CASE_PAT)) === B_CMD_POS && kw === 'case') {
            nf = ((caseDepth < MAX_CASE_DEPTH ? nf + CASE_DEPTH_UNIT : nf) & ~(NEED_IN_MASK | B_CMD_POS)) | (1 << NEED_IN_SHIFT);
          } else if (!((nf & (B_CMD_POS | B_CASE_PAT)) === B_CMD_POS && CMD_POS_KEYWORDS.has(kw))) {
            nf &= ~B_CMD_POS;
          }
          frames[topIdx] = nf;
          i = k; continue;
        }
        frames[topIdx] = advanceWordStart(f);
        i = k; continue;
      }
    }
    frames[topIdx] = advanceWordStart(f);
    i += 1;
  }

  return buildResult(i, frames.length === 0);
}
