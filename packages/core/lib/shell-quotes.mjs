// Pure zero-dependency POSIX/Bash quote, ANSI-C ($'...'), backtick (`...`),
// and double-quoted nested substitution ("$(...)", "${...}", "`...`") scanners.
// Leaf module with zero imports: single-pass O(N) iterative SMI frame stack.
// Complex nested grammar (`case`, `<<` heredocs, unquoted line continuations,
// or bare `'`/`$'` inside double-quoted `${...}`) fails closed immediately.

const F_SQ = 0, F_ANSIC = 1, F_BT = 2, F_DQ = 3, F_PARAM = 4, F_CMDSUB = 5, F_PAREN = 6;
const KIND_MASK = 7;
const B_WORD_START = 1 << 3;
const B_DQ_PARAM = 1 << 4;
const B_SUBSHELL = 1 << 5;
const B_EXTGLOB = 1 << 6;
const B_AMBIG_BANG = 1 << 7;

export function isWordSeparator(ch) {
  return (
    ch === ' ' || ch === '\t' || ch === '\n' || ch === ';' || ch === '&' ||
    ch === '|' || ch === '<' || ch === '>' || ch === '(' || ch === ')'
  );
}

export function isCommentBoundary(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === ';' || ch === '&' || ch === '|';
}

const isIdentChar = (ch) =>
  (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '_';

const isLineCont = (s, i) => s[i + 1] === '\n' || (s[i + 1] === '\r' && s[i + 2] === '\n');

/** Skip zero or more POSIX `\<LF>` line-continuation pairs starting at `i`. */
export function skipLineContinuations(s, i) {
  let p = i;
  while (s[p] === '\\' && s[p + 1] === '\n') p += 2;
  return p;
}

/** Scan from opening `` ` `` to its matching unescaped closing `` ` ``. */
export function scanBacktickSpan(s, start, stripContinuations = false) {
  let out = '', chunkStart = start, hadLineContinuation = false;
  for (let i = start + 1; i < s.length; i += 1) {
    if (s[i] === '\\') {
      if (stripContinuations && s[i + 1] === '\n') {
        out += s.slice(chunkStart, i); hadLineContinuation = true; i += 1; chunkStart = i + 1;
        continue;
      }
      i += 1; continue;
    }
    if (s[i] === '`') {
      const end = i + 1;
      const text = stripContinuations ? (hadLineContinuation ? out + s.slice(chunkStart, end) : s.slice(start, end)) : '';
      return { end, closed: true, text, hadLineContinuation, opaque: true };
    }
  }
  const text = stripContinuations ? (hadLineContinuation ? out + s.slice(chunkStart, s.length) : s.slice(start, s.length)) : '';
  return { end: s.length, closed: false, text, hadLineContinuation, opaque: true };
}

/**
 * Single-pass iterative scanner for a nested substitution (`$(...)`, `${...}`,
 * or `` `...` ``) inside double quotes. Balances basic nested quotes, parens,
 * braces, and `#` comments in O(N) time and immediately fails closed
 * (`closed: false, opaque: true`) on ambiguous/complex grammar (`case`, `<<`
 * heredocs, unquoted line continuations, or bare `'`/`$'` inside double-quoted
 * `${...}`). Returns `null` if `s[start]` does not open a substitution.
 */
export function scanDoubleQuotedSubst(s, start, stripContinuations = false) {
  const c0 = s[start];
  if (c0 === '`') return scanBacktickSpan(s, start, stripContinuations);
  if (c0 !== '$') return null;

  const openPos = stripContinuations ? skipLineContinuations(s, start + 1) : start + 1;
  const opener = s[openPos];
  if (opener !== '(' && opener !== '{') return null;

  let out = '', chunkStart = start, hadLineContinuation = false;
  if (openPos > start + 1) { out += '$'; hadLineContinuation = true; chunkStart = openPos; }

  let opaque = opener === '(';
  const frames = [opener === '(' ? (F_CMDSUB | B_WORD_START) : (F_PARAM | B_DQ_PARAM)];
  let i = openPos + 1;

  const buildResult = (endPos, closed) => {
    const end = Math.min(endPos, s.length);
    const text = stripContinuations ? (hadLineContinuation ? out + s.slice(chunkStart, end) : s.slice(start, end)) : '';
    return { end, closed, text, hadLineContinuation, opaque: opaque || !closed };
  };

  while (i < s.length && frames.length > 0) {
    const topIdx = frames.length - 1;
    const f = frames[topIdx];
    const kind = f & KIND_MASK;
    const c = s[i];

    if (kind === F_SQ) { if (c === "'") frames.pop(); i += 1; continue; }
    if (kind === F_ANSIC) { if (c === '\\') { i += 2; continue; } if (c === "'") frames.pop(); i += 1; continue; }
    if (kind === F_BT) {
      if (c === '\\') { if (isLineCont(s, i)) return buildResult(s.length, false); i += 2; continue; }
      if (c === '`') frames.pop();
      i += 1; continue;
    }
    if (kind === F_DQ) {
      if (c === '\\') {
        if (stripContinuations && s[i + 1] === '\n') { out += s.slice(chunkStart, i); hadLineContinuation = true; i += 2; chunkStart = i; continue; }
        i += 2; continue;
      }
      if (c === '"') { frames.pop(); i += 1; continue; }
      if (c === '`') { opaque = true; frames.push(F_BT); i += 1; continue; }
      if (c === '$') {
        const p = stripContinuations ? skipLineContinuations(s, i + 1) : i + 1;
        if (s[p] === '(' || s[p] === '{') {
          if (p > i + 1) { out += s.slice(chunkStart, i + 1); hadLineContinuation = true; chunkStart = p; }
          opaque = true;
          frames.push(s[p] === '(' ? (F_CMDSUB | B_WORD_START) : (F_PARAM | B_DQ_PARAM));
          i = p + 1; continue;
        }
      }
      i += 1; continue;
    }
    if (kind === F_PARAM) {
      if (c === '\\') { if (isLineCont(s, i)) return buildResult(s.length, false); opaque = true; i += 2; continue; }
      if (c === '}') { frames.pop(); i += 1; continue; }
      if (c === '\n') { opaque = true; i += 1; continue; }
      if (c === "'") { if ((f & B_DQ_PARAM) !== 0) return buildResult(s.length, false); opaque = true; frames.push(F_SQ); i += 1; continue; }
      if (c === '"' || c === '`') { opaque = true; frames.push(c === '"' ? F_DQ : F_BT); i += 1; continue; }
      if (c === '$') {
        opaque = true;
        const next = s[i + 1];
        if (next === "'") { if ((f & B_DQ_PARAM) !== 0) return buildResult(s.length, false); frames.push(F_ANSIC); i += 2; continue; }
        if (next === '(' || next === '{') { frames.push(next === '(' ? (F_CMDSUB | B_WORD_START) : (F_PARAM | (f & B_DQ_PARAM))); i += 2; continue; }
      }
      i += 1; continue;
    }

    // Command substitution `$(...)` or nested subshell/grouping/arith `(...)`.
    if (c === '\\') { if (isLineCont(s, i)) return buildResult(s.length, false); frames[topIdx] = f & ~B_WORD_START; i += 2; continue; }
    if (c === '#' && (f & B_WORD_START) !== 0) { const nl = s.indexOf('\n', i + 1); i = nl === -1 ? s.length : nl; continue; }
    if (c === "'" || c === '"' || c === '`') { frames[topIdx] = f & ~B_WORD_START; frames.push(c === "'" ? F_SQ : c === '"' ? F_DQ : F_BT); i += 1; continue; }
    if (c === '$') {
      const next = s[i + 1];
      frames[topIdx] = f & ~B_WORD_START;
      if (next === '(' || next === '{' || next === "'") {
        frames.push(next === '(' ? (F_CMDSUB | B_WORD_START) : next === '{' ? F_PARAM : F_ANSIC);
        i += 2; continue;
      }
      i += 1; continue;
    }
    if (c === '<' && s[i + 1] === '<') {
      if (s[i + 2] === '<') { frames[topIdx] = f & ~B_WORD_START; i += 3; continue; }
      return buildResult(s.length, false);
    }
    if (c === '(') {
      const prev = s[i - 1];
      frames[topIdx] = f & ~B_WORD_START;
      if (prev === '!') {
        if (s[i + 1] === '#') return buildResult(s.length, false);
        frames.push(F_PAREN | B_AMBIG_BANG);
      } else if (prev === '@' || prev === '+' || prev === '*' || prev === '?' || (f & B_EXTGLOB) !== 0) {
        frames.push(F_PAREN | B_EXTGLOB);
      } else if (prev === '<' || prev === '>' || prev === '=' || prev === '$') {
        frames.push(F_PAREN | B_WORD_START);
      } else {
        frames.push(F_PAREN | B_SUBSHELL | B_WORD_START);
      }
      i += 1; continue;
    }
    if (c === ')') {
      const popped = frames.pop();
      if (((popped & B_SUBSHELL) !== 0 || (popped & B_AMBIG_BANG) !== 0) && s[i + 1] === '#') {
        return buildResult(s.length, false);
      }
      const pIdx = frames.length - 1;
      if (pIdx >= 0) {
        const pKind = frames[pIdx] & KIND_MASK;
        if (pKind === F_CMDSUB || pKind === F_PAREN) {
          if ((popped & B_SUBSHELL) !== 0 && (frames[pIdx] & B_EXTGLOB) === 0) frames[pIdx] |= B_WORD_START;
          else frames[pIdx] &= ~B_WORD_START;
        }
      }
      i += 1; continue;
    }
    if (c === 'c' && !isIdentChar(s[i - 1]) && s.startsWith('case', i) && !isIdentChar(s[i + 4])) return buildResult(s.length, false);
    frames[topIdx] = ((f & B_EXTGLOB) === 0 && isCommentBoundary(c)) ? (f | B_WORD_START) : (f & ~B_WORD_START);
    i += 1;
  }

  return buildResult(i, frames.length === 0);
}

const P_WORD_PAREN = 0, P_SUBSHELL = 1, P_EXTGLOB = 2, P_AMBIG_BANG = 3;
const BANG_PRECEDERS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', 'time', '-p', '--', '!', '{']);

/** Create an O(1)-per-char paren/comment boundary state for top-level shell scanners. */
export function createCommentState() {
  return { atWordStart: true, cmdPos: true, cmdWord: '', prevChar: '', prevBangCmdPos: false, sawCaseInParen: false, stack: [] };
}

export function resetCommentLine(st) {
  st.atWordStart = true; st.cmdPos = true; st.cmdWord = ''; st.prevChar = '\n'; st.prevBangCmdPos = false;
}

export function markCommentWordChar(st, ch = 'a') {
  st.atWordStart = false; st.cmdPos = false; st.cmdWord = ''; st.prevChar = ch; st.prevBangCmdPos = false;
}

export function markCommentWord(st, s, start, end) {
  const len = end - start;
  if (len <= 0) return;
  if (st.stack.length > 0 && len === 4 && s.startsWith('case', start)) st.sawCaseInParen = true;
  const last = s[end - 1];
  if (len === 1 && last === '!') {
    st.prevBangCmdPos = st.atWordStart && st.cmdPos;
    st.atWordStart = false; st.cmdWord = ''; st.prevChar = '!';
    return;
  }
  if (st.cmdPos && !BANG_PRECEDERS.has(len <= 8 ? s.slice(start, end) : '')) st.cmdPos = false;
  st.atWordStart = false; st.cmdWord = ''; st.prevChar = last; st.prevBangCmdPos = false;
}

export function stepCommentChar(st, c, s, i) {
  const top = st.stack.length > 0 ? st.stack[st.stack.length - 1] : -1;
  if (c === '(') {
    let kind = P_SUBSHELL, insideStart = true, insideCmd = true;
    if (st.prevChar === '$' || st.prevChar === '<' || st.prevChar === '>' || st.prevChar === '=') {
      kind = P_WORD_PAREN;
    } else if (st.prevChar === '@' || st.prevChar === '+' || st.prevChar === '*' || st.prevChar === '?' || top === P_EXTGLOB) {
      kind = P_EXTGLOB; insideStart = false; insideCmd = false;
    } else if (st.prevChar === '!') {
      kind = st.prevBangCmdPos ? P_AMBIG_BANG : P_EXTGLOB;
      insideStart = false; insideCmd = kind === P_AMBIG_BANG;
    }
    st.stack.push(kind);
    st.atWordStart = insideStart; st.cmdPos = insideCmd; st.cmdWord = ''; st.prevChar = '('; st.prevBangCmdPos = false;
    if (kind === P_AMBIG_BANG && s[skipLineContinuations(s, i + 1)] === '#') return 'fail-closed';
    return 'ok';
  }
  if (c === ')') {
    const popped = st.stack.length > 0 ? st.stack.pop() : P_SUBSHELL;
    const nextHash = s[skipLineContinuations(s, i + 1)] === '#';
    if (nextHash && (popped === P_AMBIG_BANG || (popped === P_SUBSHELL && st.sawCaseInParen))) return 'fail-closed';
    const parentTop = st.stack.length > 0 ? st.stack[st.stack.length - 1] : -1;
    const isSub = popped === P_SUBSHELL || popped === P_AMBIG_BANG;
    st.atWordStart = parentTop === P_EXTGLOB ? false : isSub;
    st.cmdPos = parentTop === P_EXTGLOB ? false : isSub;
    st.cmdWord = ''; st.prevChar = ')'; st.prevBangCmdPos = false;
    return 'ok';
  }
  if (c === ' ' || c === '\t') {
    if (st.cmdPos && st.cmdWord.length > 0) {
      if (!BANG_PRECEDERS.has(st.cmdWord)) st.cmdPos = false;
      st.cmdWord = '';
    }
    st.atWordStart = top !== P_EXTGLOB; st.prevChar = c; st.prevBangCmdPos = false;
    return 'ok';
  }
  if (c === '\n') { resetCommentLine(st); return 'ok'; }
  if (c === ';' || c === '&' || c === '|') {
    const inExtPipe = top === P_EXTGLOB && c === '|';
    st.atWordStart = !inExtPipe; st.cmdPos = !inExtPipe; st.cmdWord = ''; st.prevChar = c; st.prevBangCmdPos = false;
    return 'ok';
  }
  if (st.stack.length > 0 && st.atWordStart && c === 'c' && s.startsWith('case', i) && !isIdentChar(s[i + 4])) {
    st.sawCaseInParen = true;
  }
  st.prevBangCmdPos = c === '!' && st.atWordStart && st.cmdPos;
  if (st.cmdPos && st.cmdWord.length <= 8) st.cmdWord += c;
  st.atWordStart = false; st.prevChar = c;
  return 'ok';
}
