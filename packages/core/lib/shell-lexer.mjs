// Pure POSIX shell lexical scanner and redirect target extractor.
// Zero dependencies, single-pass linear-time scanners.

import {
  createCommentState, markCommentWordChar, resetCommentLine, scanBacktickSpan, scanDoubleQuotedSubst, stepCommentChar,
} from './shell-quotes.mjs';
import { consumeHeredocBody, findMatchedArithOpens } from './shell-expansions.mjs';
import {
  EXPANSION_DOLLAR_NEXT, hasAnyBraceExpansion, hasAnyVarFdRedirect, hasClosingBracket,
  isUnsafeHeredocDelim, isWordSeparator, NON_POSIX_WHITESPACE_RE, readLogicalCommandLine,
  readShellWordAt, stripShellLineContinuations, tokenizeCommandWords, tokenizeCommandWordsDetailed,
  tokenizeShellWords, trimPosix,
} from './shell-words.mjs';

export {
  NON_POSIX_WHITESPACE_RE, stripShellLineContinuations, trimPosix,
  tokenizeCommandWords, tokenizeCommandWordsDetailed, tokenizeShellWords,
};

const FD_DUP_WORD_RE = /^(?:[0-9]+-?|-)$/;
const N_PAREN = 0, N_PARAM = 1, N_BRACKET = 2, N_BRACE = 3;
const isIdentChar = (ch) =>
  (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '_';

function scanCommandLine(line, segments, pendingHeredocs, state, caseBreakBeforeSeg) {
  const { nestStack } = state;
  const arithOpens = line.includes('((') ? findMatchedArithOpens(line) : null;
  let arithDepth = -1, arithBare = false;
  let current = '', quote = null, atWordStart = true;
  let hasFileRedirect = false, hasInputRedirect = false, hasPipe = false, hasProcessSubstitution = false;
  let hasExpansion = false, hasOpaqueSyntax = false, sawBareArithShift = false;
  const memo = { noCloseBracketUntil: -1, checkedVarFd: false, checkedBraces: false };

  const finish = (unterminated) => ({
    unterminated, hasFileRedirect, hasInputRedirect, hasPipe, hasProcessSubstitution,
    hasExpansion, hasOpaqueSyntax, sawBareArithShift,
  });
  const failClosedFrom = (pos) => {
    hasExpansion = true; hasOpaqueSyntax = true; current += line.slice(pos); segments.push(current); return finish(true);
  };

  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote === "'") { if (c === "'") quote = null; current += c; continue; }
    if (quote === '"') {
      if (c === '\\') { current += c + (line[i + 1] ?? ''); i += 1; continue; }
      if (c === '"') { quote = null; current += c; continue; }
      if (c === '$' || c === '`') {
        const sub = scanDoubleQuotedSubst(line, i, false);
        if (sub) {
          hasExpansion = true;
          if (sub.opaque) hasOpaqueSyntax = true;
          current += line.slice(i, sub.end);
          if (!sub.closed) { segments.push(current); return finish(true); }
          i = sub.end - 1;
          continue;
        }
        const next = line[i + 1];
        if (next === '[') { hasExpansion = true; hasOpaqueSyntax = true; }
        else if (next !== undefined && EXPANSION_DOLLAR_NEXT.test(next)) hasExpansion = true;
      }
      current += c;
      continue;
    }
    if (c === '\\') { atWordStart = false; current += c + (line[i + 1] ?? ''); i += 1; continue; }
    if (c === '$' && line[i + 1] === "'") {
      hasExpansion = true;
      atWordStart = false;
      let k = i + 2;
      let closed = false;
      while (k < line.length) {
        if (line[k] === '\\') { k += 2; continue; }
        if (line[k] === "'") { k += 1; closed = true; break; }
        k += 1;
      }
      current += line.slice(i, Math.min(k, line.length));
      if (!closed) { segments.push(current); return finish(true); }
      i = k - 1;
      continue;
    }
    if (c === '`') {
      hasExpansion = true;
      hasOpaqueSyntax = true;
      atWordStart = false;
      const bt = scanBacktickSpan(line, i, false);
      current += line.slice(i, bt.end);
      if (!bt.closed) { segments.push(current); return finish(true); }
      i = bt.end - 1;
      continue;
    }
    if (c === "'" || c === '"') { atWordStart = false; quote = c; current += c; continue; }
    if ((c === '<' || c === '>') && line[i + 1] === '(') {
      hasProcessSubstitution = true;
      hasExpansion = true;
      if (arithDepth === -1) nestStack.push(N_PAREN);
      atWordStart = true;
      current += c + '(';
      i += 1;
      continue;
    }
    if (c === '(') {
      if (line[i + 1] === '(') {
        hasExpansion = true; hasOpaqueSyntax = true;
        if (arithDepth === -1 && arithOpens?.has(i)) {
          arithDepth = 0; arithBare = true;
          atWordStart = true; current += '(('; i += 1; continue;
        }
      }
      if (arithDepth >= 0) arithDepth += 1;
      else nestStack.push(N_PAREN);
      atWordStart = true; current += c; continue;
    }
    if (c === ')') {
      if (arithDepth >= 0) {
        if (arithDepth > 0) { arithDepth -= 1; atWordStart = true; current += c; continue; }
        arithDepth = -1; arithBare = false;
        atWordStart = true;
        if (line[i + 1] === ')') { current += '))'; i += 1; continue; }
        current += c; continue;
      }
      if (nestStack.length > 0 && nestStack[nestStack.length - 1] === N_PAREN) nestStack.pop();
      atWordStart = true; current += c; continue;
    }
    if (c === '&' && line[i + 1] === '>') {
      const append = line[i + 2] === '>';
      const opEnd = append ? i + 3 : i + 2;
      let j = opEnd;
      while (line[j] === ' ' || line[j] === '\t') j += 1;
      if (line[j] !== undefined && line[j] !== '&' && (line[j] !== '#' || j === opEnd)) hasFileRedirect = true;
      atWordStart = true; current += append ? '&>>' : '&>'; i = opEnd - 1; continue;
    }
    if (c === '>') {
      if (line[i + 1] === '&') {
        const opEnd = i + 2;
        let j = opEnd;
        while (line[j] === ' ' || line[j] === '\t') j += 1;
        const { word, obfuscated } = readShellWordAt(line, j, { allowLeadingHash: j === opEnd });
        if (word.length > 0 && (obfuscated || !FD_DUP_WORD_RE.test(word))) hasFileRedirect = true;
        atWordStart = true; current += '>&'; i += 1; continue;
      }
      const twoChar = line[i + 1] === '>' || line[i + 1] === '|';
      const opEnd = twoChar ? i + 2 : i + 1;
      let j = opEnd;
      while (line[j] === ' ' || line[j] === '\t') j += 1;
      if (line[j] !== undefined && line[j] !== '&' && (line[j] !== '#' || j === opEnd)) hasFileRedirect = true;
      atWordStart = true; current += twoChar ? line.slice(i, opEnd) : '>';
      if (twoChar) i += 1;
      continue;
    }
    if (c === '$') {
      const next = line[i + 1];
      if (arithDepth === -1 && next === '(' && line[i + 2] === '(' && arithOpens?.has(i + 1)) {
        hasExpansion = true; hasOpaqueSyntax = true;
        arithDepth = 0; arithBare = false;
        atWordStart = true; current += '$(('; i += 2; continue;
      }
      if (next === '(' || next === '{' || next === '[' || next === "'" || next === '"' || (next !== undefined && EXPANSION_DOLLAR_NEXT.test(next))) {
        hasExpansion = true;
        if (next === '(' || next === '[') hasOpaqueSyntax = true;
        if (arithDepth === -1) {
          if (next === '(') { nestStack.push(N_PAREN); atWordStart = true; current += '$('; i += 1; continue; }
          if (next === '{') { nestStack.push(N_PARAM); atWordStart = false; current += '${'; i += 1; continue; }
          if (next === '[') { nestStack.push(N_BRACKET); atWordStart = false; current += '$['; i += 1; continue; }
        }
      }
      atWordStart = false; current += c; continue;
    }
    if (c === '~' && (i === 0 || isWordSeparator(line[i - 1]) || line[i - 1] === '=' || line[i - 1] === ':')) {
      hasExpansion = true; atWordStart = false; current += c; continue;
    }
    if (c === '*' || c === '?' || (arithDepth === -1 && (c === '@' || c === '+' || c === '!') && line[i + 1] === '(')) {
      hasExpansion = true; atWordStart = false; current += c; continue;
    }
    if (c === '[') {
      if (arithDepth === -1) nestStack.push(N_BRACKET);
      if (!hasExpansion && hasClosingBracket(line, i, memo)) hasExpansion = true;
      atWordStart = false; current += c; continue;
    }
    if (c === ']' && arithDepth === -1 && nestStack.length > 0 && nestStack[nestStack.length - 1] === N_BRACKET) nestStack.pop();
    if (c === '}' && arithDepth === -1 && nestStack.length > 0 && (nestStack[nestStack.length - 1] === N_PARAM || nestStack[nestStack.length - 1] === N_BRACE)) nestStack.pop();
    if (c === '{') {
      if (arithDepth === -1 && nestStack.length > 0) nestStack.push(N_BRACE);
      if ((!hasOpaqueSyntax || !hasExpansion) && !memo.checkedVarFd) {
        memo.checkedVarFd = true;
        if (hasAnyVarFdRedirect(line, i)) {
          hasExpansion = true; hasOpaqueSyntax = true; atWordStart = false; current += c; continue;
        }
      }
      if (!hasExpansion && !memo.checkedBraces) {
        memo.checkedBraces = true;
        if (hasAnyBraceExpansion(line, i)) { hasExpansion = true; atWordStart = false; current += c; continue; }
      }
    }
    if (arithDepth === -1 && nestStack.length > 0 && atWordStart && c === 'c' && line.startsWith('case', i) && !isIdentChar(line[i + 4])) {
      state.sawCaseInNest = true;
    }
    if (c === '<' && line[i + 1] === '<' && line[i + 2] === '<') {
      hasInputRedirect = true; atWordStart = true; current += '<<<'; i += 2; continue;
    }
    if (c === '<' && line[i + 1] === '<') {
      if (arithDepth >= 0) {
        if (nestStack.length > 0 || state.sawCaseInNest) return failClosedFrom(i);
        if (arithBare) sawBareArithShift = true;
        atWordStart = true; current += '<<'; i += 1; continue;
      }
      if (nestStack.length > 0 || state.sawCaseInNest) return failClosedFrom(i);
      hasInputRedirect = true;
      let k = i + 2;
      const stripTabs = line[k] === '-';
      if (stripTabs) k += 1;
      while (line[k] === ' ' || line[k] === '\t') k += 1;
      const { word, nextIndex } = readShellWordAt(line, k);
      const rawDelim = line.slice(k, nextIndex);
      if (isUnsafeHeredocDelim(rawDelim, line, nextIndex)) return failClosedFrom(i);
      const quoted = /['"\\]/.test(rawDelim);
      if (word.includes('\r')) hasOpaqueSyntax = true;
      pendingHeredocs.push({ delim: word, stripTabs, quoted });
      atWordStart = true; current += '<<'; i += 1; continue;
    }
    if (c === '<' && arithDepth === -1) hasInputRedirect = true;
    if ((c === '&' && line[i + 1] === '&') || (c === '|' && line[i + 1] === '|')) {
      segments.push(current); current = ''; atWordStart = true; i += 1; continue;
    }
    if (arithDepth === -1 && c === ';' && (line[i + 1] === ';' || line[i + 1] === '&')) {
      segments.push(current); current = ''; atWordStart = true;
      const len = line[i + 1] === ';' && line[i + 2] === '&' ? 3 : 2;
      caseBreakBeforeSeg.add(segments.length);
      for (let k = 1; k < len; k += 1) segments.push('');
      i += len - 1;
      continue;
    }
    if (c === ';' || c === '&' || c === '|' || c === '\n') {
      if (c === '|') hasPipe = true;
      segments.push(current); current = ''; atWordStart = true; continue;
    }
    atWordStart = isWordSeparator(c);
    current += c;
  }

  segments.push(current);
  return finish(quote !== null);
}

/**
 * Single-pass POSIX quote/escape/heredoc scanner.
 * Normalizes `\<LF>` line continuations outside `'...'`, `$'...'`, and `#` comments,
 * handles here-strings (`<<<`) before heredocs (`<<`), strips heredoc bodies
 * from `stripped`, splits command segments, and detects redirects, process
 * substitutions (`<(` / `>(`), shell expansions, and unterminated quotes.
 */
export function scanShellStructure(text) {
  const s = String(text ?? '');
  const segments = [];
  const caseBreakBeforeSeg = new Set();
  const strippedLines = [];
  let hasFileRedirect = false, hasInputRedirect = false, hasPipe = false, hasProcessSubstitution = false;
  let hasExpansion = false, hasOpaqueSyntax = s.includes('\0'), hadLineContinuation = false;
  const hasNonPosixWhitespace = NON_POSIX_WHITESPACE_RE.test(s);
  const scanState = { nestStack: [], sawCaseInNest: false };
  const commentState = createCommentState();
  let idx = 0;

  const makeResult = (unterminated) => {
    if (unterminated && idx < s.length) strippedLines.push(s.slice(idx));
    return {
      segments: unterminated ? null : segments,
      caseBreakBeforeSeg: unterminated ? null : caseBreakBeforeSeg,
      stripped: strippedLines.join('\n'),
      unterminated, hasFileRedirect, hasInputRedirect, hasPipe, hasProcessSubstitution,
      hasExpansion, hasOpaqueSyntax, hadLineContinuation, hasNonPosixWhitespace,
    };
  };

  while (idx < s.length) {
    const logical = readLogicalCommandLine(s, idx, commentState);
    idx = logical.nextIndex;
    if (logical.hadLineContinuation) hadLineContinuation = true;
    strippedLines.push(logical.line);

    const pendingHeredocs = [];
    const scanned = scanCommandLine(logical.line, segments, pendingHeredocs, scanState, caseBreakBeforeSeg);
    if (scanned.hasFileRedirect) hasFileRedirect = true;
    if (scanned.hasInputRedirect) hasInputRedirect = true;
    if (scanned.hasPipe) hasPipe = true;
    if (scanned.hasProcessSubstitution) hasProcessSubstitution = true;
    if (scanned.hasExpansion) hasExpansion = true;
    if (scanned.hasOpaqueSyntax) hasOpaqueSyntax = true;

    if (logical.failedClosed || (scanned.sawBareArithShift && logical.endedWithNewline && idx < s.length)) {
      hasExpansion = true; hasOpaqueSyntax = true; return makeResult(true);
    }
    if (logical.unterminatedQuote || scanned.unterminated) return makeResult(true);

    if (pendingHeredocs.length > 0) {
      if (!logical.endedWithNewline) return makeResult(true);
      for (let h = 0; h < pendingHeredocs.length; h += 1) {
        const body = consumeHeredocBody(s, idx, pendingHeredocs[h]);
        idx = body.idx;
        if (body.hasOpaqueSyntax) hasOpaqueSyntax = true;
        if (body.hasExpansion) hasExpansion = true;
        if (body.failedClosed || !body.matched) return makeResult(true);
      }
    }
  }

  if (segments.length === 0) segments.push('');
  return makeResult(false);
}

/** Extract normalized target words immediately following unquoted output redirects. */
export function extractRedirectTargets(text, { alreadyStripped = false } = {}) {
  const s = alreadyStripped ? String(text ?? '') : scanShellStructure(text).stripped;
  const targets = [];
  let quote = null;
  const cs = createCommentState();

  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote === "'") { if (c === "'") quote = null; continue; }
    if (quote === "$'") { if (c === '\\') { i += 1; continue; } if (c === "'") quote = null; continue; }
    if (quote === '"') {
      if (c === '\\') { i += 1; continue; }
      if (c === '$' || c === '`') {
        const sub = scanDoubleQuotedSubst(s, i, false);
        if (sub) { i = sub.end - 1; continue; }
      }
      if (c === '"') quote = null;
      continue;
    }
    if (c === '#' && cs.atWordStart && cs.extglobDepth === 0) {
      const nl = s.indexOf('\n', i + 1);
      i = nl === -1 ? s.length - 1 : nl;
      resetCommentLine(cs);
      continue;
    }
    if (c === '\\') { markCommentWordChar(cs); i += 1; continue; }
    if (c === '$' && s[i + 1] === "'") { markCommentWordChar(cs, "'"); quote = "$'"; i += 1; continue; }
    if (c === '`') { markCommentWordChar(cs, '`'); i = scanBacktickSpan(s, i, false).end - 1; continue; }
    if (c === "'" || c === '"') { markCommentWordChar(cs, c); quote = c; continue; }
    if ((c === '<' || c === '>') && s[i + 1] === '(') {
      stepCommentChar(cs, c, s, i); stepCommentChar(cs, '(', s, i + 1); i += 1; continue;
    }

    let j = -1;
    if (c === '&' && s[i + 1] === '>') {
      j = s[i + 2] === '>' ? i + 3 : i + 2;
    } else if (c === '>') {
      if (s[i + 1] === '&') {
        const opEnd = i + 2;
        let k = opEnd;
        while (s[k] === ' ' || s[k] === '\t') k += 1;
        const { word, nextIndex, obfuscated } = readShellWordAt(s, k, { allowLeadingHash: k === opEnd });
        if (word.length === 0 || (!obfuscated && FD_DUP_WORD_RE.test(word))) {
          if (word.length > 0) markCommentWordChar(cs, s[nextIndex - 1]);
          else if (k > opEnd) stepCommentChar(cs, ' ', s, k - 1);
          else markCommentWordChar(cs, '&');
          i += 1; continue;
        }
        targets.push(word); markCommentWordChar(cs, s[nextIndex - 1]); i = Math.max(i + 1, nextIndex - 1); continue;
      }
      j = (s[i + 1] === '>' || s[i + 1] === '|') ? i + 2 : i + 1;
    }
    if (j === -1) { stepCommentChar(cs, c, s, i); continue; }

    const opEnd = j;
    while (s[j] === ' ' || s[j] === '\t') j += 1;
    const { word, nextIndex } = readShellWordAt(s, j, { allowLeadingHash: j === opEnd });
    if (word.length > 0) { targets.push(word); markCommentWordChar(cs, s[nextIndex - 1]); i = Math.max(i, nextIndex - 1); }
    else if (j > opEnd) stepCommentChar(cs, ' ', s, j - 1);
    else markCommentWordChar(cs, s[opEnd - 1]);
  }

  return targets;
}
