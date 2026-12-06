// Pure POSIX/Bash shell-keyword, compound-header, case-arm, and varfd syntax helpers.
// Leaf module with zero imports: imported by shell-prefix.mjs and bundled automatically.

const SHELL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const COPROC_COMPOUND_OPENERS = new Set(['(', '{', '((', '[[', 'if', 'for', 'while', 'until', 'case', 'select']);
const SHELL_CONTROL_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', 'in']);
const SHELL_COMPOUND_CLOSERS = new Set(['}', 'fi', 'done', 'esac']);
const ARITH_BODY_OPENERS = new Set(['then', 'do', '{']);
const COND_BODY_OPENERS = new Set(['then', 'do']);

/** Single-pass balanced scan from unquoted `((` at `openIdx` to its matching unquoted `))` (returns 2nd `)` index or -1). */
function findBalancedDoubleParenEnd(words, openIdx, isObf) {
  let depth = 2;
  for (let k = openIdx + 1; k < words.length; k += 1) {
    if (isObf(k)) continue;
    const w = words[k];
    if (w === '((') { depth += 2; continue; }
    if (w === '(') { depth += 1; continue; }
    if (w === ')') {
      depth -= 1;
      if (depth === 0) return k > openIdx + 1 && words[k - 1] === ')' && !isObf(k - 1) ? k : -1;
    }
  }
  return -1;
}

/** Single-pass scan from unquoted `[[` at `openIdx` to the first unquoted `]]` (or -1). */
function findDoubleBracketEnd(words, openIdx, isObf) {
  for (let k = openIdx + 1; k < words.length; k += 1) {
    if (!isObf(k) && words[k] === ']]') return k;
  }
  return -1;
}

/** Single-pass depth-balanced scan from `case` at `caseIdx` to depth-0 unquoted `in` (`k >= caseIdx + 2`, or -1). */
function findCaseInKeyword(words, caseIdx, isObf) {
  let depth = 0;
  for (let k = caseIdx + 1; k < words.length; k += 1) {
    if (isObf(k)) continue;
    const w = words[k];
    if (depth === 0 && k >= caseIdx + 2 && w === 'in') return k;
    if (w === '((') { depth += 2; continue; }
    if (w === '(') { depth += 1; continue; }
    if (w === ')') {
      if (depth === 0) return -1;
      depth -= 1;
    }
  }
  return -1;
}

/** Single-pass depth-balanced scan to the first depth-0 unquoted `)` closing a `case` pattern (or -1). */
function findCaseArmClose(words, startIdx, isObf) {
  let depth = 0;
  for (let k = startIdx; k < words.length; k += 1) {
    if (isObf(k)) continue;
    const w = words[k];
    if (w === '((') { depth += 2; continue; }
    if (w === '(') { depth += 1; continue; }
    if (w === ')') {
      if (depth === 0) return k;
      depth -= 1;
    }
  }
  return -1;
}

/**
 * Single-pass scan for a split-segment compound tail starting at `startIdx`:
 * - When `inArithHeader` is true: unmatched depth-0 unquoted `')', ')'` followed by unquoted
 *   `'then' | 'do' | '{'` (arithmetic `for ((...)) do|{` or `if (( a && b )) then`).
 * - When `inDoubleBracket` is true: depth-0 unquoted `']]'` followed by unquoted `'then' | 'do'`
 *   (conditional `if [[ a && b ]] then`).
 */
function findSplitCompoundTail(words, startIdx, isObf, inDoubleBracket, inArithHeader) {
  let depth = 0;
  for (let k = startIdx; k < words.length; k += 1) {
    if (isObf(k)) continue;
    const w = words[k];
    if (w === '((') { depth += 2; continue; }
    if (w === '(') { depth += 1; continue; }
    if (w === ')') {
      if (depth > 0) { depth -= 1; continue; }
      if (inArithHeader && words[k + 1] === ')' && !isObf(k + 1)) {
        if (k + 2 < words.length && !isObf(k + 2) && ARITH_BODY_OPENERS.has(words[k + 2])) {
          return { kind: 'arith', nextIdx: k + 2 };
        }
        return { kind: 'arith-close' };
      }
      continue;
    }
    if (inDoubleBracket && depth === 0 && w === ']]') {
      if (k + 1 < words.length && !isObf(k + 1) && COND_BODY_OPENERS.has(words[k + 1])) {
        return { kind: 'bracket', nextIdx: k + 1 };
      }
      return { kind: 'bracket-close' };
    }
  }
  return null;
}

/**
 * Attempt one shell-keyword / compound-header / case-arm unwrap step at `idx`
 * when `allowShellPrefix` is active. Mutates `state.checkedTail` / `state.inDoubleBracket`
 * / `state.inArithHeader` monotonically to guarantee strict linear total work per segment.
 */
export function tryUnwrapShellKeyword(words, idx, isObf, state) {
  const tok = words[idx];
  const unquoted = !isObf(idx);

  // Single-shot split-segment compound tail scan (strictly <= 1N across entire segment).
  // Runs before grouping/keyword dispatch so parenthesized or keyword-prefixed split
  // clauses inside `((...))` or `[[...]]` preserve paren depth and unwrap cleanly.
  if (!state.checkedTail && (state.inDoubleBracket || state.inArithHeader)) {
    const hit = findSplitCompoundTail(words, idx, isObf, state.inDoubleBracket, state.inArithHeader);
    if (hit?.kind === 'arith') {
      state.inArithHeader = false;
      return { action: 'continue', nextIdx: hit.nextIdx, opaque: true };
    }
    if (hit?.kind === 'bracket') {
      state.inDoubleBracket = false;
      return { action: 'continue', nextIdx: hit.nextIdx, opaque: true };
    }
    if (hit?.kind === 'arith-close') state.inArithHeader = false;
    else if (hit?.kind === 'bracket-close') state.inDoubleBracket = false;
    state.checkedTail = true;
  }

  // Quoted, unquoted, or reserved-word continuation `case` arm: `<pattern>) <cmd>`.
  // Runs before keyword dispatch so `if)`, `for)`, `case)`, `in)`, `{)`, `!)`, `'x')`, `")" )` all unwrap,
  // while preserving `( ls )`, `( ( ls ) )`, `( 'ls' )`, `))`, and `ls ')' bar`.
  if (((tok !== '(' && tok !== ')') || !unquoted) && words[idx + 1] === ')' && !isObf(idx + 1) && idx + 2 < words.length && words[idx + 2] !== ')') {
    return { action: 'continue', nextIdx: idx + 2, opaque: true };
  }

  // Continuation `case` arm containing `$(...)`, `$((...))`, or Bash extglob (`@(`, `!(`, `+(`, `*(`, `?(`).
  if (!state.checkedCaseArm && /[$@!+*?]$/.test(tok) && (words[idx + 1] === '(' || words[idx + 1] === '((') && !isObf(idx + 1)) {
    const closeIdx = findCaseArmClose(words, idx, isObf);
    if (closeIdx !== -1 && closeIdx + 1 < words.length && words[closeIdx + 1] !== ')') {
      return { action: 'continue', nextIdx: closeIdx + 1, opaque: true };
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
      const end = findBalancedDoubleParenEnd(words, idx, isObf);
      if (end === -1) { state.inArithHeader = true; return { action: 'break', opaque: true }; }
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
        const end = findBalancedDoubleParenEnd(words, idx + 1, isObf);
        if (end === -1) { state.inArithHeader = true; return { action: 'break', opaque: true }; }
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
    if (tok === 'case') {
      const inIdx = findCaseInKeyword(words, idx, isObf);
      if (inIdx === -1) return { action: 'break', opaque: true };
      let patStart = inIdx + 1;
      if (words[patStart] === '(' && !isObf(patStart)) patStart += 1;
      const closeIdx = findCaseArmClose(words, patStart, isObf);
      if (closeIdx !== -1) return { action: 'continue', nextIdx: closeIdx + 1, opaque: true };
      return { action: 'break', opaque: true };
    }
    if (!tok.includes('$') && words[idx + 1] === '(' && words[idx + 2] === ')' && !isObf(idx + 1) && !isObf(idx + 2)) {
      return { action: 'continue', nextIdx: idx + 3, opaque: true };
    }
  }

  return null;
}

/** Single-pass O(N) detector for Bash `{var}<` / `{var[...]}<` varfd redirects with nested/quoted brackets. */
export function hasAnyVarFdRedirect(line, startIdx = 0) {
  const stack = [];
  let quote = null;
  for (let j = startIdx; j < line.length; j += 1) {
    const ch = line[j];
    if (quote !== null) {
      if ((quote === '"' || quote === "$'") && ch === '\\') { j += 1; continue; }
      if (ch === (quote === "$'" ? "'" : quote)) quote = null;
      continue;
    }
    if (ch === '\\') { j += 1; continue; }
    if (ch === '$' && line[j + 1] === "'") { quote = "$'"; j += 1; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '{') {
      let k = j + 1;
      const c0 = line.charCodeAt(k);
      if ((c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122) || c0 === 95) {
        k += 1;
        while (k < line.length) {
          const code = line.charCodeAt(k);
          if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95) k += 1;
          else break;
        }
        if (line[k] === '}' && (line[k + 1] === '<' || line[k + 1] === '>')) return true;
        if (line[k] === '[') { stack.push(true); j = k; continue; }
        j = k - 1;
      }
      continue;
    }
    if (ch === '[') { stack.push(false); continue; }
    if (ch === ']' && stack.length > 0 && stack.pop()) {
      if (line[j + 1] === '}' && (line[j + 2] === '<' || line[j + 2] === '>')) return true;
    }
  }
  return false;
}
