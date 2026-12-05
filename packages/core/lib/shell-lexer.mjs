// Pure POSIX shell lexical scanner and redirect target extractor.
// Zero dependencies, single-pass linear-time scanners.

import {
  isWordSeparator,
  readLogicalCommandLine,
  readShellWordAt,
  stripShellLineContinuations,
  stripUnquotedLineContinuations,
  tokenizeCommandWords,
  tokenizeCommandWordsDetailed,
  tokenizeShellWords,
} from './shell-words.mjs';

export {
  stripShellLineContinuations,
  tokenizeCommandWords,
  tokenizeCommandWordsDetailed,
  tokenizeShellWords,
};

const EXPANSION_DOLLAR_NEXT = /^[A-Za-z_@*#?$!0-9-]$/;
const FD_DUP_WORD_RE = /^(?:[0-9]+-?|-)$/;

function hasClosingBracket(s, openIdx) {
  let inner = 0;
  for (let j = openIdx + 1; j < s.length; j += 1) {
    const ch = s[j];
    if (ch === '\n') return false;
    if (ch === '\\') { j += 1; inner += 1; continue; }
    if (ch === ']') return inner > 0;
    inner += 1;
  }
  return false;
}

function hasBraceExpansion(s, openIdx) {
  let depth = 1;
  let sawTopLevelSplit = false;
  let quote = null;
  for (let j = openIdx + 1; j < s.length; j += 1) {
    const ch = s[j];
    if (ch === '\n') return false;
    if (quote === null && ch === '\\') { j += 1; continue; }
    if (quote === null && (ch === "'" || ch === '"')) { quote = ch; continue; }
    if (quote !== null) {
      if (quote === '"' && ch === '\\') { j += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '{') { depth += 1; continue; }
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) return sawTopLevelSplit;
      continue;
    }
    if (depth === 1 && (ch === ',' || (ch === '.' && s[j + 1] === '.'))) sawTopLevelSplit = true;
  }
  return false;
}

function hasUnquotedHeredocExpansion(body) {
  for (let k = 0; k < body.length; k += 1) {
    const ch = body[k];
    if (ch === '\\') { k += 1; continue; }
    if (ch === '`') return true;
    if (ch === '$') {
      const next = body[k + 1];
      if (next === '(' || next === '{' || next === '[' || (next !== undefined && EXPANSION_DOLLAR_NEXT.test(next))) {
        return true;
      }
    }
  }
  return false;
}

function scanCommandLine(line, segments, pendingHeredocs) {
  let current = '';
  let quote = null;
  let atWordStart = true;
  let hasFileRedirect = false;
  let hasProcessSubstitution = false;
  let hasExpansion = false;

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
    if (c === '[' && hasClosingBracket(line, i)) { hasExpansion = true; atWordStart = false; current += c; continue; }
    if (c === '{' && hasBraceExpansion(line, i)) { hasExpansion = true; atWordStart = false; current += c; continue; }
    if (c === '<' && line[i + 1] === '<' && line[i + 2] === '<') {
      atWordStart = true;
      current += '<<<';
      i += 2;
      continue;
    }
    if (c === '<' && line[i + 1] === '<') {
      let k = i + 2;
      const stripTabs = line[k] === '-';
      if (stripTabs) k += 1;
      while (line[k] === ' ' || line[k] === '\t') k += 1;
      const { word, nextIndex } = readShellWordAt(line, k);
      if (word.length > 0) {
        const quoted = /['"\\]/.test(line.slice(k, nextIndex));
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
  return { unterminated: quote !== null, hasFileRedirect, hasProcessSubstitution, hasExpansion };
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
  let hadLineContinuation = false;
  let idx = 0;

  while (idx < s.length) {
    const logical = readLogicalCommandLine(s, idx);
    idx = logical.nextIndex;
    if (logical.hadLineContinuation) hadLineContinuation = true;
    strippedLines.push(logical.line);

    const pendingHeredocs = [];
    const scanned = scanCommandLine(logical.line, segments, pendingHeredocs);
    if (scanned.hasFileRedirect) hasFileRedirect = true;
    if (scanned.hasProcessSubstitution) hasProcessSubstitution = true;
    if (scanned.hasExpansion) hasExpansion = true;

    if (logical.unterminatedQuote || scanned.unterminated) {
      return {
        segments: null,
        stripped: strippedLines.join('\n'),
        unterminated: true,
        hasFileRedirect,
        hasProcessSubstitution,
        hasExpansion,
        hadLineContinuation,
      };
    }

    if (logical.endedWithNewline && pendingHeredocs.length > 0) {
      while (pendingHeredocs.length > 0 && idx < s.length) {
        const { delim, stripTabs, quoted } = pendingHeredocs.shift();
        const bodyLines = [];
        while (idx < s.length) {
          const nlIdx = s.indexOf('\n', idx);
          const lineEnd = nlIdx === -1 ? s.length : nlIdx;
          const rawLine = s.slice(idx, lineEnd).replace(/\r$/, '');
          const checkLine = stripTabs ? rawLine.replace(/^\t+/, '') : rawLine;
          idx = nlIdx === -1 ? s.length : nlIdx + 1;
          if (checkLine === delim) break;
          if (!quoted) bodyLines.push(rawLine);
        }
        if (!quoted && bodyLines.length > 0) {
          const normalizedBody = stripUnquotedLineContinuations(bodyLines.join('\n'));
          if (hasUnquotedHeredocExpansion(normalizedBody)) hasExpansion = true;
        }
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
    hadLineContinuation,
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
