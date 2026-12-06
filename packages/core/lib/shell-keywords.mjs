// Pure POSIX/Bash shell-keyword, compound-header, and case-arm unwrapping helpers.
export { hasAnyVarFdRedirect } from './shell-expansions.mjs';

const SHELL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const COPROC_COMPOUND_OPENERS = new Set(['(', '{', '((', '[[', 'if', 'for', 'while', 'until', 'case', 'select']);
const SHELL_CONTROL_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', 'in']);
const SHELL_COMPOUND_CLOSERS = new Set(['}', 'fi', 'done', 'esac']);
const ARITH_BODY_OPENERS = new Set(['then', 'do', '{']);
const COND_BODY_OPENERS = new Set(['then', 'do']);
const INNER_CASE_PRECEDERS = new Set([
  '(', '((', '{', ')', '!', 'if', 'then', 'elif', 'else', 'while', 'until', 'do', 'time', 'coproc',
]);
const INNER_ESAC_PRECEDERS = new Set([')', '}', 'fi', 'done', 'esac', ']]', 'in']);

const MAX_ARITH_DEPTH = 64;

export function createKeywordState(carry = null) {
  return {
    checkedTail: false, checkedCaseSubject: false, checkedCaseArm: false,
    inDoubleBracket: carry?.inDoubleBracket ?? false,
    inCaseBody: carry?.inCaseBody ?? false,
    arithDepth: carry?.arithDepth ?? 0,
    caseDepth: carry?.caseDepth ?? 0,
    caseSubjectDepth: carry?.caseSubjectDepth ?? 0,
    caseArmDepth: carry?.caseArmDepth ?? 0,
    innerCaseDepth: carry?.innerCaseDepth ?? 0,
    innerParenDepth: carry?.innerParenDepth ?? 0,
  };
}

export function snapshotKeywordState(s) {
  return {
    inDoubleBracket: s.inDoubleBracket, inCaseBody: s.inCaseBody, arithDepth: s.arithDepth,
    caseDepth: s.caseDepth, caseSubjectDepth: s.caseSubjectDepth, caseArmDepth: s.caseArmDepth,
    innerCaseDepth: s.innerCaseDepth, innerParenDepth: s.innerParenDepth,
  };
}

export function keywordStateKey(c) {
  return `${c.inDoubleBracket ? 1 : 0}:${c.inCaseBody ? 1 : 0}:${c.arithDepth}:${c.caseDepth}:${c.caseSubjectDepth}:${c.caseArmDepth}:${c.innerCaseDepth}:${c.innerParenDepth}`;
}

/** Single-pass balanced scan from unquoted `((` at `openIdx` to its matching unquoted `))`. */
function scanDoubleParen(words, openIdx, isObf) {
  let depth = 2;
  for (let k = openIdx + 1; k < words.length; k += 1) {
    if (isObf(k)) continue;
    const w = words[k];
    if (w === '((') { depth = Math.min(depth + 2, MAX_ARITH_DEPTH); continue; }
    if (w === '(') { depth = Math.min(depth + 1, MAX_ARITH_DEPTH); continue; }
    if (w === ')') {
      depth -= 1;
      if (depth === 0) {
        return { end: k > openIdx + 1 && words[k - 1] === ')' && !isObf(k - 1) ? k : -1, depth: 0 };
      }
    }
  }
  return { end: -1, depth };
}

/** Single-pass scan from unquoted `[[` at `openIdx` to the first unquoted `]]` (or -1). */
function findDoubleBracketEnd(words, openIdx, isObf) {
  for (let k = openIdx + 1; k < words.length; k += 1) {
    if (!isObf(k) && words[k] === ']]') return k;
  }
  return -1;
}

function canPrecedeInnerCase(words, k, isObf) {
  if (k === 0 || (!isObf(k - 1) && INNER_CASE_PRECEDERS.has(words[k - 1]))) return true;
  if (k >= 2 && !isObf(k - 2) && (k === 2 || (!isObf(k - 3) && INNER_CASE_PRECEDERS.has(words[k - 3])))) {
    const w2 = words[k - 2], w1 = words[k - 1];
    if (w2 === 'time' && !isObf(k - 1) && (w1 === '-p' || w1 === '--')) return true;
    if ((w2 === 'coproc' && SHELL_IDENT_RE.test(w1)) || (w2 === 'function' && !isObf(k - 1) && w1.length > 0 && w1 !== '(' && w1 !== ')' && w1 !== '((')) return true;
  }
  return (
    k >= 3 && !isObf(k - 3) && !isObf(k - 2) && !isObf(k - 1) &&
    (k === 3 || (!isObf(k - 4) && INNER_CASE_PRECEDERS.has(words[k - 4]))) &&
    words[k - 3] === 'time' && words[k - 2] === '-p' && words[k - 1] === '--'
  );
}

function stepCaseDepth(words, k, isObf, baseCaseDepth, st) {
  const w = words[k];
  if (w === '((' || w === '(') {
    const inc = w === '((' ? 2 : 1;
    if (st.innerCase > 0) st.innerParen = Math.min(st.innerParen + inc, MAX_ARITH_DEPTH);
    else st.depth = Math.min(st.depth + inc, MAX_ARITH_DEPTH);
    return 0;
  }
  if (st.depth > baseCaseDepth && w === 'case' && canPrecedeInnerCase(words, k, isObf)) {
    st.innerCase = Math.min(st.innerCase + 1, MAX_ARITH_DEPTH);
    return 0;
  }
  if (st.innerCase > 0 && st.innerParen === 0 && w === 'esac' && (k === 0 || (!isObf(k - 1) && INNER_ESAC_PRECEDERS.has(words[k - 1])))) {
    st.innerCase -= 1;
    return 0;
  }
  if (w === ')') {
    if (st.innerCase > 0) { if (st.innerParen > 0) st.innerParen -= 1; return 0; }
    if (st.depth === 0) return -1;
    st.depth -= 1;
    return st.depth === 0 ? 1 : 0;
  }
  return 0;
}

/** Single-pass depth-balanced scan through a `case` subject for depth-0 unquoted `in`. */
function scanCaseSubjectIn(words, startIdx, isObf, startDepth = 0, minInIdx = startIdx, startInnerCase = 0, startInnerParen = 0) {
  const st = { depth: startDepth, innerCase: startInnerCase, innerParen: startInnerParen };
  for (let k = startIdx; k < words.length; k += 1) {
    if (isObf(k)) continue;
    if (st.depth === 0 && st.innerCase === 0 && k >= minInIdx && words[k] === 'in') {
      return { inIdx: k, depth: 0, innerCase: 0, innerParen: 0 };
    }
    if (stepCaseDepth(words, k, isObf, 0, st) === -1) return { inIdx: -1, depth: 0, innerCase: 0, innerParen: 0 };
  }
  return { inIdx: -1, ...st };
}

/**
 * Single-pass depth-balanced scan for the unquoted `)` closing a `case` pattern
 * (or continuing a `|`-split `case` arm), tracking bounded paren depth and
 * nested `case ... esac` blocks inside `$(...)` patterns.
 */
function scanCaseArmClose(words, startIdx, isObf, startDepth = 1, startInnerCase = 0, startInnerParen = 0) {
  const st = { depth: startDepth, innerCase: startInnerCase, innerParen: startInnerParen };
  for (let k = startIdx; k < words.length; k += 1) {
    if (isObf(k)) continue;
    if (stepCaseDepth(words, k, isObf, 1, st) === 1) return { end: k, depth: 0, innerCase: 0, innerParen: 0 };
  }
  return { end: -1, ...st };
}

function enterCaseAfterIn(words, inIdx, isObf, state) {
  let patStart = inIdx + 1;
  if (patStart >= words.length) return { action: 'break', opaque: true };
  if (words[patStart] === 'esac' && !isObf(patStart)) {
    if (state.caseDepth > 0) {
      state.caseDepth -= 1;
      state.inCaseBody = state.caseDepth > 0;
    }
    return patStart + 1 < words.length
      ? { action: 'continue', nextIdx: patStart + 1, opaque: true }
      : { action: 'break', opaque: true };
  }
  if (words[patStart] === '(' && !isObf(patStart)) patStart += 1;
  const { end: closeIdx, depth, innerCase, innerParen } = scanCaseArmClose(words, patStart, isObf, 1);
  if (closeIdx !== -1) {
    state.inCaseBody = true;
    return closeIdx + 1 < words.length
      ? { action: 'continue', nextIdx: closeIdx + 1, opaque: true }
      : { action: 'break', opaque: true };
  }
  state.caseArmDepth = depth;
  state.innerCaseDepth = innerCase;
  state.innerParenDepth = innerParen;
  return { action: 'break', opaque: true };
}

/**
 * Single-pass scan for a split-segment compound tail starting at `startIdx`:
 * - When `arithDepth > 0`: tracks nested `(`/`)` across segments until depth reaches 0,
 *   advances past any consecutive unquoted `)` run, and checks for `'then' | 'do' | '{'`.
 * - When `inDoubleBracket` is true: depth-0 unquoted `']]'` followed by unquoted `'then' | 'do'`.
 */
function findSplitCompoundTail(words, startIdx, isObf, inDoubleBracket, arithDepth) {
  let aDepth = arithDepth;
  let bDepth = 0;
  for (let k = startIdx; k < words.length; k += 1) {
    if (isObf(k)) continue;
    const w = words[k];
    if (aDepth > 0) {
      if (w === '((') { aDepth = Math.min(aDepth + 2, MAX_ARITH_DEPTH); continue; }
      if (w === '(') { aDepth = Math.min(aDepth + 1, MAX_ARITH_DEPTH); continue; }
      if (w === ')') {
        aDepth -= 1;
        if (aDepth === 0) {
          let end = k + 1;
          while (end < words.length && words[end] === ')' && !isObf(end)) end += 1;
          if (
            end >= startIdx + 2 &&
            words[end - 1] === ')' && !isObf(end - 1) &&
            words[end - 2] === ')' && !isObf(end - 2) &&
            end < words.length && !isObf(end) &&
            ARITH_BODY_OPENERS.has(words[end])
          ) {
            return { kind: 'arith', nextIdx: end, arithDepth: 0 };
          }
          return { kind: 'arith-close', arithDepth: 0 };
        }
      }
      continue;
    }
    if (inDoubleBracket) {
      if (w === '((') { bDepth += 2; continue; }
      if (w === '(') { bDepth += 1; continue; }
      if (w === ')') { if (bDepth > 0) bDepth -= 1; continue; }
      if (bDepth === 0 && w === ']]') {
        if (k + 1 < words.length && !isObf(k + 1) && COND_BODY_OPENERS.has(words[k + 1])) {
          return { kind: 'bracket', nextIdx: k + 1 };
        }
        return { kind: 'bracket-close' };
      }
    }
  }
  return aDepth > 0 ? { kind: 'arith-cont', arithDepth: aDepth } : null;
}

/**
 * Attempt one shell-keyword / compound-header / case-arm unwrap step at `idx`
 * when `allowShellPrefix` is active. Mutates `state` monotonically to guarantee
 * strict linear total work per segment.
 */
export function tryUnwrapShellKeyword(words, idx, isObf, state) {
  const tok = words[idx];
  const unquoted = !isObf(idx);

  if (unquoted && tok === 'esac' && state.caseArmDepth === 0 && state.caseSubjectDepth === 0) {
    if (state.caseDepth > 0) {
      state.caseDepth -= 1;
      state.inCaseBody = state.caseDepth > 0;
    }
  }

  // Single-shot split-segment compound tail scan (strictly <= 1N across entire segment).
  // Runs before grouping/keyword dispatch so parenthesized or keyword-prefixed split
  // clauses inside `((...))` or `[[...]]` preserve paren depth and unwrap cleanly.
  if (!state.checkedTail && (state.inDoubleBracket || state.arithDepth > 0)) {
    const hit = findSplitCompoundTail(words, idx, isObf, state.inDoubleBracket, state.arithDepth);
    if (hit?.kind === 'arith') {
      state.arithDepth = 0;
      return { action: 'continue', nextIdx: hit.nextIdx, opaque: true };
    }
    if (hit?.kind === 'bracket') {
      state.inDoubleBracket = false;
      return { action: 'continue', nextIdx: hit.nextIdx, opaque: true };
    }
    if (hit?.kind === 'arith-close') state.arithDepth = 0;
    else if (hit?.kind === 'arith-cont') state.arithDepth = hit.arithDepth;
    else if (hit?.kind === 'bracket-close') state.inDoubleBracket = false;
    state.checkedTail = true;
  }

  // Single-shot continuation for `|`-split `case` subjects carrying bounded paren depth.
  if (!state.checkedCaseSubject && state.caseSubjectDepth > 0) {
    const { inIdx, depth, innerCase, innerParen } = scanCaseSubjectIn(
      words, idx, isObf, state.caseSubjectDepth, idx, state.innerCaseDepth, state.innerParenDepth,
    );
    if (inIdx !== -1) {
      state.caseSubjectDepth = 0;
      state.innerCaseDepth = 0;
      state.innerParenDepth = 0;
      return enterCaseAfterIn(words, inIdx, isObf, state);
    }
    state.caseSubjectDepth = depth;
    state.innerCaseDepth = depth > 0 ? innerCase : 0;
    state.innerParenDepth = depth > 0 ? innerParen : 0;
    state.checkedCaseSubject = true;
    return { action: 'break', opaque: true };
  }

  // Single-shot continuation for `|`-split `case` arms carrying bounded paren depth.
  if (!state.checkedCaseArm && state.caseArmDepth > 0) {
    const { end, depth, innerCase, innerParen } = scanCaseArmClose(
      words, idx, isObf, state.caseArmDepth, state.innerCaseDepth, state.innerParenDepth,
    );
    if (end !== -1) {
      state.caseArmDepth = 0;
      state.innerCaseDepth = 0;
      state.innerParenDepth = 0;
      state.inCaseBody = true;
      return end + 1 < words.length
        ? { action: 'continue', nextIdx: end + 1, opaque: true }
        : { action: 'break', opaque: true };
    }
    state.caseArmDepth = depth;
    state.innerCaseDepth = innerCase;
    state.innerParenDepth = innerParen;
    state.checkedCaseArm = true;
  }

  // Quoted, unquoted, or reserved-word continuation `case` arm: `<pattern>) <cmd>`.
  // Runs before keyword dispatch so `if)`, `for)`, `case)`, `in)`, `{)`, `!)`, `'x')`, `")" )` all unwrap,
  // while preserving `( ls )`, `( ( ls ) )`, `( 'ls' )`, `))`, and `ls ')' bar`.
  if (state.caseArmDepth === 0 && state.caseSubjectDepth === 0 && !state.inCaseBody && ((tok !== '(' && tok !== ')') || !unquoted) && words[idx + 1] === ')' && !isObf(idx + 1)) {
    if (idx + 2 < words.length && words[idx + 2] !== ')') {
      if (state.caseDepth > 0) state.inCaseBody = true;
      return { action: 'continue', nextIdx: idx + 2, opaque: true };
    }
    if (idx + 2 === words.length && state.caseDepth > 0) {
      state.inCaseBody = true;
      return { action: 'break', opaque: true };
    }
  }

  // Continuation `case` arm containing `$(...)`, `$((...))`, or Bash extglob (`@(`, `!(`, `+(`, `*(`, `?(`).
  if (!state.checkedCaseArm && state.caseArmDepth === 0 && state.caseSubjectDepth === 0 && !state.inCaseBody && /[$@!+*?]$/.test(tok) && (words[idx + 1] === '(' || words[idx + 1] === '((') && !isObf(idx + 1)) {
    const { end: closeIdx, depth, innerCase, innerParen } = scanCaseArmClose(words, idx, isObf, 1);
    if (closeIdx !== -1) {
      if (closeIdx + 1 < words.length && words[closeIdx + 1] !== ')') {
        if (state.caseDepth > 0) state.inCaseBody = true;
        return { action: 'continue', nextIdx: closeIdx + 1, opaque: true };
      }
      if (closeIdx + 1 === words.length && state.caseDepth > 0) {
        state.inCaseBody = true;
        return { action: 'break', opaque: true };
      }
    }
    if (closeIdx === -1 && state.caseDepth > 0 && depth >= 2) {
      state.caseArmDepth = depth;
      state.innerCaseDepth = innerCase;
      state.innerParenDepth = innerParen;
    }
    state.checkedCaseArm = true;
  }

  if (unquoted) {
    if (tok === '(' || tok === '{' || tok === '!') {
      return { action: 'continue', nextIdx: idx + 1, opaque: false };
    }
    if (SHELL_CONTROL_KEYWORDS.has(tok)) {
      return { action: 'continue', nextIdx: idx + 1, opaque: true };
    }
    if (SHELL_COMPOUND_CLOSERS.has(tok) && idx + 1 < words.length) {
      return { action: 'continue', nextIdx: idx + 1, opaque: true };
    }
    if (tok === '((') {
      const { end, depth } = scanDoubleParen(words, idx, isObf);
      if (end === -1) {
        if (state.arithDepth === 0) state.arithDepth = depth;
        return { action: 'break', opaque: true };
      }
      if (end + 1 < words.length && !isObf(end + 1) && ARITH_BODY_OPENERS.has(words[end + 1])) {
        return { action: 'continue', nextIdx: end + 1, opaque: true };
      }
      return { action: 'break', opaque: true };
    }
    if (tok === '[[') {
      const end = findDoubleBracketEnd(words, idx, isObf);
      if (end === -1) { state.inDoubleBracket = true; return { action: 'break', opaque: true }; }
      if (end + 1 < words.length && !isObf(end + 1) && COND_BODY_OPENERS.has(words[end + 1])) {
        return { action: 'continue', nextIdx: end + 1, opaque: true };
      }
      return { action: 'break', opaque: true };
    }
    if (tok === 'coproc') {
      let next = idx + 1;
      if (next + 1 < words.length && SHELL_IDENT_RE.test(words[next]) && !isObf(next + 1) && COPROC_COMPOUND_OPENERS.has(words[next + 1])) {
        next += 1;
      }
      return { action: 'continue', nextIdx: next, opaque: true };
    }
    if (tok === 'function') {
      let next = idx + (idx + 1 < words.length ? 2 : 1);
      if (words[next] === '(' && words[next + 1] === ')' && !isObf(next) && !isObf(next + 1)) next += 2;
      return { action: 'continue', nextIdx: next, opaque: true };
    }
    if (tok === 'for' || tok === 'select') {
      if (tok === 'for' && words[idx + 1] === '((' && !isObf(idx + 1)) {
        const { end, depth } = scanDoubleParen(words, idx + 1, isObf);
        if (end === -1) {
          if (state.arithDepth === 0) state.arithDepth = depth;
          return { action: 'break', opaque: true };
        }
        if (end + 1 < words.length && !isObf(end + 1) && (words[end + 1] === 'do' || words[end + 1] === '{')) {
          return { action: 'continue', nextIdx: end + 1, opaque: true };
        }
        return { action: 'break', opaque: true };
      }
      if (idx + 2 < words.length && SHELL_IDENT_RE.test(words[idx + 1]) && !isObf(idx + 1) && words[idx + 2] === 'do' && !isObf(idx + 2)) {
        return { action: 'continue', nextIdx: idx + 3, opaque: true };
      }
      return { action: 'break', opaque: true };
    }
    if (tok === 'case' && state.caseArmDepth === 0 && state.caseSubjectDepth === 0) {
      state.caseDepth = Math.min(state.caseDepth + 1, MAX_ARITH_DEPTH);
      state.inCaseBody = false;
      const { inIdx, depth, innerCase, innerParen } = scanCaseSubjectIn(words, idx + 1, isObf, 0, idx + 2);
      if (inIdx === -1) {
        if (depth > 0) {
          state.caseSubjectDepth = depth;
          state.innerCaseDepth = innerCase;
          state.innerParenDepth = innerParen;
        }
        return { action: 'break', opaque: true };
      }
      return enterCaseAfterIn(words, inIdx, isObf, state);
    }
    if (!tok.includes('$') && words[idx + 1] === '(' && words[idx + 2] === ')' && !isObf(idx + 1) && !isObf(idx + 2)) {
      return { action: 'continue', nextIdx: idx + 3, opaque: true };
    }
  }

  return null;
}
