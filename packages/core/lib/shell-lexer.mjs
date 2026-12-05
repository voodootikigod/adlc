// Pure POSIX shell lexical scanner and redirect target extractor.
// Zero dependencies, single-pass linear-time scanners.

import {
  EXPANSION_DOLLAR_NEXT,
  hasAnyBraceExpansion,
  hasClosingBracket,
  hasUnquotedHeredocExpansion,
  isWordSeparator,
  NON_POSIX_WHITESPACE_RE,
  readLogicalCommandLine,
  readShellWordAt,
  stripShellLineContinuations,
  stripUnquotedLineContinuations,
  tokenizeCommandWords,
  tokenizeCommandWordsDetailed,
  tokenizeShellWords,
  trimPosix,
} from './shell-words.mjs';

export {
  NON_POSIX_WHITESPACE_RE,
  stripShellLineContinuations,
  tokenizeCommandWords,
  tokenizeCommandWordsDetailed,
  tokenizeShellWords,
  trimPosix,
};

const FD_DUP_WORD_RE = /^(?:[0-9]+-?|-)$/;

function isVarFdRedirectAt(line, i, memo) {
  let j = i + 1;
  if (j >= line.length) return false;
  const first = line.charCodeAt(j);
  const isStart = (first >= 65 && first <= 90) || (first >= 97 && first <= 122) || first === 95;
  if (!isStart) return false;
  j += 1;
  while (j < line.length) {
    const code = line.charCodeAt(j);
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95) {
      j += 1;
      continue;
    }
    break;
  }
  if (line[j] === '[') {
    if (memo.nextRawCloseBracket <= j) {
      const idx = line.indexOf(']', j + 1);
      memo.nextRawCloseBracket = idx === -1 ? line.length : idx;
    }
    if (memo.nextRawCloseBracket >= line.length) return false;
    j = memo.nextRawCloseBracket + 1;
  }
  return line[j] === '}' && (line[j + 1] === '<' || line[j + 1] === '>');
}

function scanCommandLine(line, segments, pendingHeredocs, arithStack) {
  let current = '';
  let quote = null;
  let atWordStart = true;
  let hasFileRedirect = false;
  let hasProcessSubstitution = false;
  let hasExpansion = false;
  let hasOpaqueSyntax = false;
  const memo = { noCloseBracketUntil: -1, nextRawCloseBracket: -1, checkedBraces: false };

  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      current += c;
      continue;
    }
    if (quote === '"') {
      if (c === '\\') { current += c + (line[i + 1] ?? ''); i += 1; continue; }
      if (c === '"') { quote = null; current += c; continue; }
      if (c === '$') {
        const next = line[i + 1];
        if (next === '(' || next === '{' || next === '[' || (next !== undefined && EXPANSION_DOLLAR_NEXT.test(next))) {
          hasExpansion = true;
        }
      } else if (c === '`') {
        hasExpansion = true;
      }
      current += c;
      continue;
    }
    if (c === '\\') { atWordStart = false; current += c + (line[i + 1] ?? ''); i += 1; continue; }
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
          arithStack[arithStack.length - 1] -= 1;
          atWordStart = true;
          current += c;
          continue;
        }
        if (line[i + 1] === ')') {
          arithStack.pop();
          atWordStart = true;
          current += '))';
          i += 1;
          continue;
        }
      }
    }
    if (c === '&' && line[i + 1] === '>') {
      const append = line[i + 2] === '>';
      let j = append ? i + 3 : i + 2;
      while (line[j] === ' ' || line[j] === '\t') j += 1;
      if (line[j] !== undefined && line[j] !== '&' && line[j] !== '#') hasFileRedirect = true;
      atWordStart = true;
      current += append ? '&>>' : '&>';
      i = append ? i + 2 : i + 1;
      continue;
    }
    if (c === '>') {
      if (line[i + 1] === '&') {
        let j = i + 2;
        while (line[j] === ' ' || line[j] === '\t') j += 1;
        const { word } = readShellWordAt(line, j);
        if (word.length > 0 && !FD_DUP_WORD_RE.test(word)) hasFileRedirect = true;
        atWordStart = true;
        current += '>&';
        i += 1;
        continue;
      }
      const twoChar = line[i + 1] === '>' || line[i + 1] === '|';
      let j = twoChar ? i + 2 : i + 1;
      while (line[j] === ' ' || line[j] === '\t') j += 1;
      if (line[j] !== undefined && line[j] !== '&' && line[j] !== '#') hasFileRedirect = true;
      atWordStart = true;
      current += twoChar ? line.slice(i, i + 2) : '>';
      if (twoChar) i += 1;
      continue;
    }
    if (c === '$') {
      const next = line[i + 1];
      if (next === '(' || next === '{' || next === '[' || next === "'" || next === '"' || (next !== undefined && EXPANSION_DOLLAR_NEXT.test(next))) {
        hasExpansion = true;
      }
      atWordStart = false;
      current += c;
      continue;
    }
    if (c === '~' && (i === 0 || isWordSeparator(line[i - 1]) || line[i - 1] === '=' || line[i - 1] === ':')) {
      hasExpansion = true;
      atWordStart = false;
      current += c;
      continue;
    }
    if (c === '`' || c === '*' || c === '?') { hasExpansion = true; atWordStart = false; current += c; continue; }
    if (c === '[' && !hasExpansion && hasClosingBracket(line, i, memo)) {
      hasExpansion = true;
      atWordStart = false;
      current += c;
      continue;
    }
    if (c === '{') {
      if ((!hasOpaqueSyntax || !hasExpansion) && isVarFdRedirectAt(line, i, memo)) {
        hasExpansion = true;
        hasOpaqueSyntax = true;
        atWordStart = false;
        current += c;
        continue;
      }
      if (!hasExpansion && !memo.checkedBraces) {
        memo.checkedBraces = true;
        if (hasAnyBraceExpansion(line, i)) {
          hasExpansion = true;
          atWordStart = false;
          current += c;
          continue;
        }
      }
    }
    if (c === '<' && line[i + 1] === '<' && line[i + 2] === '<') {
      atWordStart = true;
      current += '<<<';
      i += 2;
      continue;
    }
    if (c === '<' && line[i + 1] === '<') {
      if (arithStack.length > 0) {
        atWordStart = true;
        current += '<<';
        i += 1;
        continue;
      }
      let k = i + 2;
      const stripTabs = line[k] === '-';
      if (stripTabs) k += 1;
      while (line[k] === ' ' || line[k] === '\t') k += 1;
      const { word, nextIndex } = readShellWordAt(line, k);
      if (nextIndex > k) {
        const quoted = /['"\\]/.test(line.slice(k, nextIndex));
        if (word.includes('\r')) hasOpaqueSyntax = true;
        pendingHeredocs.push({ delim: word, stripTabs, quoted });
      }
      atWordStart = true;
      current += '<<';
      i += 1;
      continue;
    }
    if ((c === '&' && line[i + 1] === '&') || (c === '|' && line[i + 1] === '|')) {
      segments.push(current);
      current = '';
      atWordStart = true;
      i += 1;
      continue;
    }
    if (c === ';' || c === '&' || c === '|') {
      segments.push(current);
      current = '';
      atWordStart = true;
      continue;
    }
    atWordStart = isWordSeparator(c);
    current += c;
  }

  segments.push(current);
  return { unterminated: quote !== null, hasFileRedirect, hasProcessSubstitution, hasExpansion, hasOpaqueSyntax };
}

/**
 * Single-pass POSIX quote/escape/heredoc scanner.
 * Normalizes `\<LF>` line continuations outside single quotes and `#` comments,
 * handles here-strings (`<<<`) before heredocs (`<<`), strips heredoc bodies
 * from `stripped`, splits command segments, and detects redirects, process
 * substitutions (`<(` / `>(`), shell expansions, and unterminated quotes.
 */
export function scanShellStructure(text) {
  const s = String(text ?? '');
  const segments = [];
  const strippedLines = [];
  let hasFileRedirect = false;
  let hasProcessSubstitution = false;
  let hasExpansion = false;
  let hasOpaqueSyntax = false;
  let hadLineContinuation = false;
  const hasNonPosixWhitespace = NON_POSIX_WHITESPACE_RE.test(s);
  const arithStack = [];
  let idx = 0;

  const unterminatedResult = () => ({
    segments: null,
    stripped: strippedLines.join('\n'),
    unterminated: true,
    hasFileRedirect,
    hasProcessSubstitution,
    hasExpansion,
    hasOpaqueSyntax,
    hadLineContinuation,
    hasNonPosixWhitespace,
  });

  while (idx < s.length) {
    const logical = readLogicalCommandLine(s, idx);
    idx = logical.nextIndex;
    if (logical.hadLineContinuation) hadLineContinuation = true;
    strippedLines.push(logical.line);

    const pendingHeredocs = [];
    const scanned = scanCommandLine(logical.line, segments, pendingHeredocs, arithStack);
    if (scanned.hasFileRedirect) hasFileRedirect = true;
    if (scanned.hasProcessSubstitution) hasProcessSubstitution = true;
    if (scanned.hasExpansion) hasExpansion = true;
    if (scanned.hasOpaqueSyntax) hasOpaqueSyntax = true;

    if (logical.unterminatedQuote || scanned.unterminated) return unterminatedResult();

    if (pendingHeredocs.length > 0) {
      if (!logical.endedWithNewline) return unterminatedResult();
      while (pendingHeredocs.length > 0) {
        const { delim, stripTabs, quoted } = pendingHeredocs.shift();
        const bodyLines = [];
        let matched = false;
        while (idx < s.length) {
          const nlIdx = s.indexOf('\n', idx);
          const lineEnd = nlIdx === -1 ? s.length : nlIdx;
          const rawLine = s.slice(idx, lineEnd);
          const checkLine = stripTabs ? rawLine.replace(/^\t+/, '') : rawLine;
          idx = nlIdx === -1 ? s.length : nlIdx + 1;
          if (checkLine === delim) { matched = true; break; }
          if (!quoted) bodyLines.push(rawLine);
        }
        if (!quoted && bodyLines.length > 0) {
          const normalizedBody = stripUnquotedLineContinuations(bodyLines.join('\n'));
          if (hasUnquotedHeredocExpansion(normalizedBody)) hasExpansion = true;
        }
        if (!matched) return unterminatedResult();
      }
    }
  }

  if (segments.length === 0) segments.push('');
  return {
    segments,
    stripped: strippedLines.join('\n'),
    unterminated: false,
    hasFileRedirect,
    hasProcessSubstitution,
    hasExpansion,
    hasOpaqueSyntax,
    hadLineContinuation,
    hasNonPosixWhitespace,
  };
}

/** Extract normalized target words immediately following unquoted output redirects. */
export function extractRedirectTargets(text, { alreadyStripped = false } = {}) {
  const s = alreadyStripped ? String(text ?? '') : scanShellStructure(text).stripped;
  const targets = [];
  let quote = null;
  let atWordStart = true;

  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote === "'") { if (c === "'") quote = null; continue; }
    if (quote === '"') {
      if (c === '\\') { i += 1; continue; }
      if (c === '"') quote = null;
      continue;
    }
    if (c === '#' && atWordStart) {
      const nl = s.indexOf('\n', i + 1);
      i = nl === -1 ? s.length - 1 : nl - 1;
      continue;
    }
    if (c === '\\') { atWordStart = false; i += 1; continue; }
    if (c === "'" || c === '"') { atWordStart = false; quote = c; continue; }
    if ((c === '<' || c === '>') && s[i + 1] === '(') { atWordStart = true; i += 1; continue; }

    let j = -1;
    if (c === '&' && s[i + 1] === '>') {
      j = s[i + 2] === '>' ? i + 3 : i + 2;
    } else if (c === '>') {
      if (s[i + 1] === '&') {
        let k = i + 2;
        while (s[k] === ' ' || s[k] === '\t') k += 1;
        const { word, nextIndex } = readShellWordAt(s, k);
        if (word.length === 0 || FD_DUP_WORD_RE.test(word)) {
          atWordStart = true;
          i += 1;
          continue;
        }
        targets.push(word);
        atWordStart = false;
        i = Math.max(i + 1, nextIndex - 1);
        continue;
      }
      j = (s[i + 1] === '>' || s[i + 1] === '|') ? i + 2 : i + 1;
    }
    if (j === -1) {
      atWordStart = isWordSeparator(c);
      continue;
    }

    while (s[j] === ' ' || s[j] === '\t') j += 1;
    const { word, nextIndex } = readShellWordAt(s, j);
    if (word.length > 0) {
      targets.push(word);
      atWordStart = false;
      i = Math.max(i, nextIndex - 1);
    } else {
      atWordStart = true;
    }
  }

  return targets;
}
