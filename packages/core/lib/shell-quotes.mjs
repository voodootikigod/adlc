// Pure zero-dependency POSIX/Bash quote, ANSI-C ($'...'), backtick (`...`),
// and double-quoted nested substitution ("$(...)", "${...}", "`...`") scanners.
// Leaf module with zero imports: single-pass O(N) iterative SMI frame stack.
// Complex nested grammar (`case`, `<<` heredocs, unquoted line continuations,
// or bare `'`/`$'` inside double-quoted `${...}`) fails closed immediately.

const F_SQ = 0, F_ANSIC = 1, F_BT = 2, F_DQ = 3, F_PARAM = 4, F_CMDSUB = 5, F_PAREN = 6;
const KIND_MASK = 7;
const B_WORD_START = 1 << 3;
const B_DQ_PARAM = 1 << 4;
const B_EXTGLOB = 1 << 5;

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
 * heredocs, unquoted line continuations, bare `'`/`$'` inside double-quoted
 * `${...}`, unquoted no-space `)#`/`(#`, or `#` inside open extglob/ambig-bang).
 * Returns `null` if `s[start]` does not open a substitution.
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
  const buildResult = (endPos, closed) => {
    const end = Math.min(endPos, s.length);
    const text = stripContinuations ? (hadLineContinuation ? out + s.slice(chunkStart, end) : s.slice(start, end)) : '';
    return { end, closed, text, hadLineContinuation, opaque: opaque || !closed };
  };

  if (opener === '(' && s[skipLineContinuations(s, openPos + 1)] === '#') return buildResult(s.length, false);
  const frames = [opener === '(' ? (F_CMDSUB | B_WORD_START) : (F_PARAM | B_DQ_PARAM)];
  let i = openPos + 1;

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
          if (s[p] === '(' && s[skipLineContinuations(s, p + 1)] === '#') return buildResult(s.length, false);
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
        if (next === '(' || next === '{') {
          if (next === '(' && s[skipLineContinuations(s, i + 2)] === '#') return buildResult(s.length, false);
          frames.push(next === '(' ? (F_CMDSUB | B_WORD_START | (f & B_EXTGLOB)) : (F_PARAM | (f & (B_DQ_PARAM | B_EXTGLOB))));
          i += 2; continue;
        }
      }
      i += 1; continue;
    }

    // Command substitution `$(...)` or nested subshell/grouping/arith/extglob `(...)`.
    if (c === '\\') { if (isLineCont(s, i)) return buildResult(s.length, false); frames[topIdx] = f & ~B_WORD_START; i += 2; continue; }
    if (c === '#') {
      if ((f & B_EXTGLOB) !== 0) return buildResult(s.length, false);
      if ((f & B_WORD_START) !== 0) { const nl = s.indexOf('\n', i + 1); i = nl === -1 ? s.length : nl; continue; }
    }
    if (c === "'" || c === '"' || c === '`') { frames[topIdx] = f & ~B_WORD_START; frames.push(c === "'" ? F_SQ : c === '"' ? F_DQ : F_BT); i += 1; continue; }
    if (c === '$') {
      const next = s[i + 1];
      frames[topIdx] = f & ~B_WORD_START;
      if (next === '(' || next === '{' || next === "'") {
        if (next === '(' && s[skipLineContinuations(s, i + 2)] === '#') return buildResult(s.length, false);
        frames.push(next === '(' ? (F_CMDSUB | B_WORD_START | (f & B_EXTGLOB)) : next === '{' ? (F_PARAM | (f & B_EXTGLOB)) : F_ANSIC);
        i += 2; continue;
      }
      i += 1; continue;
    }
    if (c === '<' && s[i + 1] === '<') {
      if (s[i + 2] === '<') { frames[topIdx] = f & ~B_WORD_START; i += 3; continue; }
      return buildResult(s.length, false);
    }
    if (c === '(') {
      if (s[skipLineContinuations(s, i + 1)] === '#') return buildResult(s.length, false);
      const prev = s[i - 1];
      const isExt = (f & B_EXTGLOB) !== 0 || prev === '@' || prev === '+' || prev === '*' || prev === '?' || prev === '!';
      frames[topIdx] = f & ~B_WORD_START;
      frames.push(F_PAREN | (isExt ? B_EXTGLOB : B_WORD_START));
      i += 1; continue;
    }
    if (c === ')') {
      frames.pop();
      const pIdx = frames.length - 1;
      const pKind = pIdx >= 0 ? (frames[pIdx] & KIND_MASK) : -1;
      if (pKind !== -1 && pKind !== F_DQ && s[skipLineContinuations(s, i + 1)] === '#') {
        return buildResult(s.length, false);
      }
      if (pKind === F_CMDSUB || pKind === F_PAREN) frames[pIdx] &= ~B_WORD_START;
      i += 1; continue;
    }
    if (c === 'c' && !isIdentChar(s[i - 1]) && s.startsWith('case', i) && !isIdentChar(s[i + 4])) return buildResult(s.length, false);
    frames[topIdx] = isCommentBoundary(c) ? (f | B_WORD_START) : (f & ~B_WORD_START);
    i += 1;
  }

  return buildResult(i, frames.length === 0);
}

/** Create an O(1)-per-char paren/extglob comment-boundary state for top-level shell scanners. */
export function createCommentState() {
  return { atWordStart: true, prevChar: '', extglobDepth: 0 };
}

export function resetCommentLine(st) {
  st.atWordStart = true;
  st.prevChar = '\n';
}

export function markCommentWordChar(st, ch = 'a') {
  st.atWordStart = false;
  st.prevChar = ch;
}

export function markCommentWord(st, s, start, end) {
  if (end <= start) return;
  st.atWordStart = false;
  st.prevChar = s[end - 1];
}

export function stepCommentChar(st, c, s, i) {
  if (c === '#') {
    if (st.extglobDepth > 0) return 'fail-closed';
    st.atWordStart = false;
    st.prevChar = '#';
    return 'ok';
  }
  if (c === '(') {
    if (st.extglobDepth > 0 || st.prevChar === '@' || st.prevChar === '+' || st.prevChar === '*' || st.prevChar === '?' || st.prevChar === '!') {
      st.extglobDepth += 1;
    }
    st.atWordStart = false;
    st.prevChar = '(';
    if (s[skipLineContinuations(s, i + 1)] === '#') return 'fail-closed';
    return 'ok';
  }
  if (c === ')') {
    if (st.extglobDepth > 0) st.extglobDepth -= 1;
    st.atWordStart = false;
    st.prevChar = ')';
    if (s[skipLineContinuations(s, i + 1)] === '#') return 'fail-closed';
    return 'ok';
  }
  if (c === '\n') {
    resetCommentLine(st);
    return 'ok';
  }
  st.atWordStart = isCommentBoundary(c);
  st.prevChar = c;
  return 'ok';
}
