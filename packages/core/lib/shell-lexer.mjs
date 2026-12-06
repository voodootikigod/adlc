// Pure POSIX shell lexical scanner and redirect target extractor.
// Zero dependencies, single-pass linear-time scanners.

import {
  createCommentState, markCommentWordChar, resetCommentLine, scanBacktickSpan, scanDoubleQuotedSubst, stepCommentChar,
} from './shell-quotes.mjs';
import {
  endsWithOddBackslashes, EXPANSION_DOLLAR_NEXT, hasAnyBraceExpansion, hasAnyVarFdRedirect,
  hasClosingBracket, hasUnquotedHeredocExpansion, isUnsafeHeredocDelim, isWordSeparator,
  NON_POSIX_WHITESPACE_RE, readLogicalCommandLine, readShellWordAt, stripShellLineContinuations,
  stripUnquotedLineContinuations, tokenizeCommandWords, tokenizeCommandWordsDetailed,
  tokenizeShellWords, trimPosix,
} from './shell-words.mjs';

export {
  NON_POSIX_WHITESPACE_RE, stripShellLineContinuations, trimPosix,
  tokenizeCommandWords, tokenizeCommandWordsDetailed, tokenizeShellWords,
};

const FD_DUP_WORD_RE = /^(?:[0-9]+-?|-)$/;

function scanCommandLine(line, segments, pendingHeredocs, state, caseBreakBeforeSeg) {
  const { arithStack } = state;
  let current = '', quote = null, atWordStart = true;
  let hasFileRedirect = false, hasInputRedirect = false, hasPipe = false, hasProcessSubstitution = false;
  let hasExpansion = false, hasOpaqueSyntax = false;
  const memo = { noCloseBracketUntil: -1, checkedVarFd: false, checkedBraces: false };

  const finish = (unterminated) => ({
    unterminated, hasFileRedirect, hasInputRedirect, hasPipe, hasProcessSubstitution, hasExpansion, hasOpaqueSyntax,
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
      atWordStart = true;
      current += c + '(';
      i += 1;
      continue;
    }
    if (c === '(' && line[i + 1] === '(') {
      hasExpansion = true;
      hasOpaqueSyntax = true;
      arithStack.push(0);
      atWordStart = true;
      current += '((';
      i += 1;
      continue;
    }
    if (arithStack.length > 0) {
      if (c === '(') {
        arithStack[arithStack.length - 1] += 1;
        atWordStart = true;
        current += c;
        continue;
      }
      if (c === ')') {
        if (arithStack[arithStack.length - 1] > 0) {
          arithStack[arithStack.length - 1] -= 1; atWordStart = true; current += c; continue;
        }
        arithStack.pop();
        atWordStart = true;
        if (line[i + 1] === ')') { current += '))'; i += 1; continue; }
        current += c; continue;
      }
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
      if (next === '(' || next === '{' || next === '[' || next === "'" || next === '"' || (next !== undefined && EXPANSION_DOLLAR_NEXT.test(next))) {
        hasExpansion = true;
        if (next === '(' || next === '[') hasOpaqueSyntax = true;
        if (next === '{') { state.paramDepth += 1; atWordStart = false; current += '${'; i += 1; continue; }
      }
      atWordStart = false; current += c; continue;
    }
    if (c === '~' && (i === 0 || isWordSeparator(line[i - 1]) || line[i - 1] === '=' || line[i - 1] === ':')) {
      hasExpansion = true; atWordStart = false; current += c; continue;
    }
    if (c === '*' || c === '?' || (arithStack.length === 0 && (c === '@' || c === '+' || c === '!') && line[i + 1] === '(')) {
      hasExpansion = true; atWordStart = false; current += c; continue;
    }
    if (c === '[') {
      state.bracketDepth += 1;
      if (!hasExpansion && hasClosingBracket(line, i, memo)) hasExpansion = true;
      atWordStart = false; current += c; continue;
    }
    if (c === ']' && state.bracketDepth > 0) state.bracketDepth -= 1;
    if (c === '}' && state.paramDepth > 0) state.paramDepth -= 1;
    if (c === '{') {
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
    if (c === '<' && line[i + 1] === '<' && line[i + 2] === '<') {
      hasInputRedirect = true; atWordStart = true; current += '<<<'; i += 2; continue;
    }
    if (c === '<' && line[i + 1] === '<') {
      if (arithStack.length > 0) { atWordStart = true; current += '<<'; i += 1; continue; }
      if (state.paramDepth > 0 || state.bracketDepth > 0) return failClosedFrom(i);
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
    if (c === '<' && arithStack.length === 0) hasInputRedirect = true;
    if ((c === '&' && line[i + 1] === '&') || (c === '|' && line[i + 1] === '|')) {
      segments.push(current); current = ''; atWordStart = true; i += 1; continue;
    }
    if (arithStack.length === 0 && c === ';' && (line[i + 1] === ';' || line[i + 1] === '&')) {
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
  const scanState = { arithStack: [], paramDepth: 0, bracketDepth: 0 };
  const commentState = createCommentState();
  let idx = 0;

  const makeResult = (unterminated) => ({
    segments: unterminated ? null : segments,
    caseBreakBeforeSeg: unterminated ? null : caseBreakBeforeSeg,
    stripped: strippedLines.join('\n'),
    unterminated, hasFileRedirect, hasInputRedirect, hasPipe, hasProcessSubstitution,
    hasExpansion, hasOpaqueSyntax, hadLineContinuation, hasNonPosixWhitespace,
  });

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

    if (logical.unterminatedQuote || scanned.unterminated) return makeResult(true);

    if (pendingHeredocs.length > 0) {
      if (!logical.endedWithNewline) return makeResult(true);
      for (let h = 0; h < pendingHeredocs.length; h += 1) {
        const { delim, stripTabs, quoted } = pendingHeredocs[h];
        const bodyLines = [];
        const contParts = [];
        let matched = false;
        while (idx < s.length) {
          const nlIdx = s.indexOf('\n', idx);
          const rawLine = s.slice(idx, nlIdx === -1 ? s.length : nlIdx);
          idx = nlIdx === -1 ? s.length : nlIdx + 1;
          const part = stripTabs && contParts.length === 0 ? rawLine.replace(/^\t+/, '') : rawLine;
          if (!quoted && nlIdx !== -1 && endsWithOddBackslashes(rawLine)) {
            hasOpaqueSyntax = true;
            if (part.length > 1) contParts.push(part.slice(0, -1));
            bodyLines.push(rawLine);
            continue;
          }
          const checkLine = contParts.length > 0 ? `${contParts.join('')}${part}` : part;
          contParts.length = 0;
          if (checkLine === delim) { matched = true; break; }
          if (!quoted) bodyLines.push(rawLine);
        }
        if (!quoted && bodyLines.length > 0) {
          if (hasUnquotedHeredocExpansion(stripUnquotedLineContinuations(bodyLines.join('\n')))) hasExpansion = true;
        }
        if (!matched) return makeResult(true);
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
    if (c === '#' && cs.atWordStart) {
      const nl = s.indexOf('\n', i + 1);
      i = nl === -1 ? s.length - 1 : nl;
      resetCommentLine(cs);
      continue;
    }
    if (c === '\\') { markCommentWordChar(cs, s[i + 1] ?? '\\'); i += 1; continue; }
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
