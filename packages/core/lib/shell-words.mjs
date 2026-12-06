// Pure POSIX shell character, line-continuation, and word-tokenization helpers.
// Internal helper module importing pure leaf quote scanners from shell-quotes.mjs.

import {
  createCommentState,
  isWordSeparator,
  markCommentWord,
  markCommentWordChar,
  resetCommentLine,
  scanBacktickSpan,
  scanDoubleQuotedSubst,
  skipLineContinuations,
  stepCommentChar,
} from './shell-quotes.mjs';

export { isWordSeparator };

export const NON_POSIX_WHITESPACE_RE =
  /[\r\v\f\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]/;

export function trimPosix(text) {
  const s = String(text ?? '');
  let start = 0;
  let end = s.length;
  while (start < end && (s[start] === ' ' || s[start] === '\t' || s[start] === '\n')) start += 1;
  while (end > start && (s[end - 1] === ' ' || s[end - 1] === '\t' || s[end - 1] === '\n')) end -= 1;
  return start === 0 && end === s.length ? s : s.slice(start, end);
}

/**
 * Read one POSIX shell word starting at `start`, returning the unquoted word,
 * the next character index, and whether quote or backslash syntax was present.
 */
export function readShellWordAt(s, start, { allowLeadingHash = false } = {}) {
  if (!allowLeadingHash && start < s.length && s[start] === '#') return { word: '', nextIndex: start, obfuscated: false };
  let j = start;
  let chunkStart = start;
  let word = '';
  let quote = null;
  let obfuscated = false;
  while (j < s.length) {
    const ch = s[j];
    if (quote === "'") {
      if (ch === "'") { word += s.slice(chunkStart, j); quote = null; chunkStart = j + 1; }
      j += 1;
      continue;
    }
    if (quote === "$'") {
      if (ch === '\\' && j + 1 < s.length) {
        if (j > chunkStart) word += s.slice(chunkStart, j);
        const next = s[j + 1];
        word += (next === "'" || next === '\\' || next === '"') ? next : '\\' + next;
        j += 2;
        chunkStart = j;
        continue;
      }
      if (ch === "'") { if (j > chunkStart) word += s.slice(chunkStart, j); quote = null; chunkStart = j + 1; }
      j += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && j + 1 < s.length) {
        if (j > chunkStart) word += s.slice(chunkStart, j);
        const next = s[j + 1];
        if (next === '"' || next === '\\' || next === '$' || next === '`') word += next;
        else if (next !== '\n') word += '\\' + next;
        j += 2;
        chunkStart = j;
        continue;
      }
      if (ch === '$' || ch === '`') {
        const sub = scanDoubleQuotedSubst(s, j, false);
        if (sub) { j = sub.end; continue; }
      }
      if (ch === '"') { word += s.slice(chunkStart, j); quote = null; chunkStart = j + 1; }
      j += 1;
      continue;
    }
    if (isWordSeparator(ch)) break;
    if (ch === '\\' && j + 1 < s.length) {
      word += s.slice(chunkStart, j);
      obfuscated = true;
      if (s[j + 1] !== '\n') word += s[j + 1];
      j += 2;
      chunkStart = j;
      continue;
    }
    if (ch === '$' && s[j + 1] === "'") {
      word += s.slice(chunkStart, j);
      obfuscated = true;
      quote = "$'";
      j += 2;
      chunkStart = j;
      continue;
    }
    if (ch === '`') {
      obfuscated = true;
      j = scanBacktickSpan(s, j, false).end;
      continue;
    }
    if (ch === "'" || ch === '"') {
      word += s.slice(chunkStart, j);
      obfuscated = true;
      quote = ch;
      j += 1;
      chunkStart = j;
      continue;
    }
    j += 1;
  }
  if (j > chunkStart) word += s.slice(chunkStart, j);
  return { word, nextIndex: j, obfuscated };
}

/**
 * Strip backslash-newline line continuations inside an unquoted text body
 * (such as an unquoted heredoc body), preserving escaped backslashes (`\\`).
 */
export function stripUnquotedLineContinuations(text) {
  const s = String(text ?? '');
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\\') {
      if (s[i + 1] === '\n') { i += 1; continue; }
      out += s[i] + (s[i + 1] ?? '');
      i += 1;
      continue;
    }
    out += s[i];
  }
  return out;
}

/**
 * Strip POSIX `\<LF>` line continuations strictly outside single quotes
 * (`'...'`) and `#` comments, preserving literal `\<LF>` inside single quotes
 * and keeping `#` comments terminated at their physical newline.
 */
export function stripShellLineContinuations(text) {
  const s = String(text ?? '');
  if (!s.includes('\\\n')) return s;
  let out = '';
  let quote = null;
  const cs = createCommentState();
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote === "'") { if (c === "'") quote = null; out += c; continue; }
    if (quote === "$'") {
      if (c === '\\') { out += c + (s[i + 1] ?? ''); i += 1; continue; }
      if (c === "'") quote = null;
      out += c;
      continue;
    }
    if (quote === '"') {
      if (c === '\\') {
        if (s[i + 1] === '\n') { i += 1; continue; }
        out += c + (s[i + 1] ?? '');
        i += 1;
        continue;
      }
      if (c === '$' || c === '`') {
        const sub = scanDoubleQuotedSubst(s, i, true);
        if (sub) { out += sub.text; i = sub.end - 1; continue; }
      }
      if (c === '"') quote = null;
      out += c;
      continue;
    }
    if (c === '#' && cs.atWordStart) {
      const nl = s.indexOf('\n', i + 1);
      const end = nl === -1 ? s.length : nl + 1;
      out += s.slice(i, end);
      i = end - 1;
      resetCommentLine(cs);
      continue;
    }
    if (c === '\\') {
      if (s[i + 1] === '\n') { i += 1; continue; }
      markCommentWordChar(cs, s[i + 1] ?? '\\');
      out += c + (s[i + 1] ?? '');
      i += 1;
      continue;
    }
    if (c === '$') {
      const p = skipLineContinuations(s, i + 1);
      if (s[p] === "'") { markCommentWordChar(cs, "'"); quote = "$'"; out += "$'"; i = p; continue; }
    }
    if (c === '`') {
      markCommentWordChar(cs, '`');
      const bt = scanBacktickSpan(s, i, true);
      out += bt.text;
      i = bt.end - 1;
      continue;
    }
    if (c === "'" || c === '"') { markCommentWordChar(cs, c); quote = c; out += c; continue; }
    stepCommentChar(cs, c, s, i);
    out += c;
  }
  return out;
}

/**
 * Read one logical POSIX command line starting at `start`:
 * - Deletes `\<LF>` continuations outside `'...'`, `$'...'`, and `#` comments.
 * - Drops `#` comments starting at word boundaries through the physical newline.
 * - Keeps newlines inside `'...'`, `$'...'`, `"..."`, and `` `...` `` on the logical line.
 */
export function readLogicalCommandLine(s, start, commentState = null) {
  let out = '';
  let chunkStart = start;
  let quote = null;
  const cs = commentState ?? createCommentState();
  resetCommentLine(cs);
  let hadLineContinuation = false;
  let i = start;
  while (i < s.length) {
    const c = s[i];
    if (quote === "'") { if (c === "'") quote = null; i += 1; continue; }
    if (quote === "$'") {
      if (c === '\\') { i += 2; continue; }
      if (c === "'") quote = null;
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (c === '\\') {
        if (s[i + 1] === '\n') { out += s.slice(chunkStart, i); hadLineContinuation = true; i += 2; chunkStart = i; continue; }
        i += 2;
        continue;
      }
      if (c === '$' || c === '`') {
        const sub = scanDoubleQuotedSubst(s, i, true);
        if (sub) {
          if (sub.hadLineContinuation) {
            out += s.slice(chunkStart, i) + sub.text;
            hadLineContinuation = true;
            chunkStart = sub.end;
          }
          i = sub.end;
          if (!sub.closed) {
            return { line: out + s.slice(chunkStart, s.length), nextIndex: s.length, endedWithNewline: false, unterminatedQuote: true, hadLineContinuation };
          }
          continue;
        }
      }
      if (c === '"') quote = null;
      i += 1;
      continue;
    }
    if (c === '#' && cs.atWordStart) {
      const line = out + s.slice(chunkStart, i);
      const nl = s.indexOf('\n', i + 1);
      if (nl === -1) return { line, nextIndex: s.length, endedWithNewline: false, unterminatedQuote: false, hadLineContinuation };
      return { line, nextIndex: nl + 1, endedWithNewline: true, unterminatedQuote: false, hadLineContinuation };
    }
    if (c === '\\') {
      if (s[i + 1] === '\n') { out += s.slice(chunkStart, i); hadLineContinuation = true; i += 2; chunkStart = i; continue; }
      markCommentWordChar(cs, s[i + 1] ?? '\\');
      i += 2;
      continue;
    }
    if (c === '$') {
      const p = skipLineContinuations(s, i + 1);
      if (s[p] === "'") {
        if (p > i + 1) { out += s.slice(chunkStart, i + 1); hadLineContinuation = true; chunkStart = p; }
        markCommentWordChar(cs, "'");
        quote = "$'";
        i = p + 1;
        continue;
      }
    }
    if (c === '`') {
      markCommentWordChar(cs, '`');
      const bt = scanBacktickSpan(s, i, true);
      if (bt.hadLineContinuation) {
        out += s.slice(chunkStart, i) + bt.text;
        hadLineContinuation = true;
        chunkStart = bt.end;
      }
      i = bt.end;
      if (!bt.closed) {
        return { line: out + s.slice(chunkStart, s.length), nextIndex: s.length, endedWithNewline: false, unterminatedQuote: true, hadLineContinuation };
      }
      continue;
    }
    if (c === "'" || c === '"') { markCommentWordChar(cs, c); quote = c; i += 1; continue; }
    if (c === '\n') {
      return { line: out + s.slice(chunkStart, i), nextIndex: i + 1, endedWithNewline: true, unterminatedQuote: false, hadLineContinuation };
    }
    if (stepCommentChar(cs, c, s, i) === 'fail-closed') {
      return { line: out + s.slice(chunkStart, s.length), nextIndex: s.length, endedWithNewline: false, unterminatedQuote: true, hadLineContinuation };
    }
    i += 1;
  }
  return { line: out + s.slice(chunkStart, s.length), nextIndex: s.length, endedWithNewline: false, unterminatedQuote: quote !== null, hadLineContinuation };
}

function commentEnd(s, hashIdx) {
  const nl = s.indexOf('\n', hashIdx + 1);
  return nl === -1 ? s.length : nl;
}

/**
 * POSIX word-joining tokenizer: normalizes line continuations, fuses adjacent
 * quoted/unquoted parts, skips `#` comments at word boundaries, and strips escapes.
 */
export function tokenizeShellWords(text, { keepEmpty = false } = {}) {
  const s = stripShellLineContinuations(text);
  const words = [];
  const cs = createCommentState();
  for (let i = 0; i < s.length;) {
    while (i < s.length && isWordSeparator(s[i]) && s[i] !== '(' && s[i] !== ')') { stepCommentChar(cs, s[i], s, i); i += 1; }
    if (i >= s.length) break;
    if (s[i] === '#' && cs.atWordStart) { i = commentEnd(s, i) + 1; resetCommentLine(cs); continue; }
    if (s[i] === '(' || s[i] === ')') { stepCommentChar(cs, s[i], s, i); words.push(s[i]); i += 1; continue; }
    const { word, nextIndex } = readShellWordAt(s, i, { allowLeadingHash: !cs.atWordStart });
    if (nextIndex === i) { stepCommentChar(cs, s[i], s, i); i += 1; continue; }
    if (keepEmpty || word.length > 0) words.push(word);
    markCommentWord(cs, s, i, nextIndex);
    i = nextIndex;
  }
  return words;
}

function redirectOpLength(s, pos) {
  const c = s[pos];
  const n1 = s[pos + 1];
  if (c === '&' && n1 === '>') return s[pos + 2] === '>' ? 3 : 2;
  if (c === '>' && n1 !== '(') return (n1 === '>' || n1 === '|' || n1 === '&') ? 2 : 1;
  if (c === '<' && n1 !== '(') {
    if (n1 === '<' && (s[pos + 2] === '<' || s[pos + 2] === '-')) return 3;
    return (n1 === '<' || n1 === '&' || n1 === '>') ? 2 : 1;
  }
  return 0;
}

/**
 * Tokenize a command segment into `{ word, obfuscated }` entries, skipping
 * unquoted redirection operators and their targets.
 */
export function tokenizeCommandWordsDetailed(text, { keepEmpty = false } = {}) {
  const s = stripShellLineContinuations(text);
  const words = [];
  const cs = createCommentState();
  for (let i = 0; i < s.length;) {
    while (i < s.length && (s[i] === ' ' || s[i] === '\t' || s[i] === '\n' || s[i] === ';' || s[i] === '|')) { stepCommentChar(cs, s[i], s, i); i += 1; }
    if (i >= s.length) break;
    if (s[i] === '#' && cs.atWordStart) { i = commentEnd(s, i) + 1; resetCommentLine(cs); continue; }
    if (s[i] === '(' && s[i + 1] === '(') {
      stepCommentChar(cs, '(', s, i); stepCommentChar(cs, '(', s, i + 1);
      words.push({ word: '((', obfuscated: false }); i += 2; continue;
    }
    if (s[i] === '(' || s[i] === ')') { stepCommentChar(cs, s[i], s, i); words.push({ word: s[i], obfuscated: false }); i += 1; continue; }
    let r = i;
    while (r < s.length && s[r] >= '0' && s[r] <= '9') r += 1;
    const opPos = r === i && s[i] === '&' && s[i + 1] === '>' ? i : r;
    const opLen = (opPos === i && s[i] === '&') || s[r] === '>' || s[r] === '<' ? redirectOpLength(s, opPos) : 0;
    if (opLen > 0) {
      let targetPos = opPos + opLen;
      const hadSpace = s[targetPos] === ' ' || s[targetPos] === '\t';
      while (s[targetPos] === ' ' || s[targetPos] === '\t') targetPos += 1;
      const { nextIndex } = readShellWordAt(s, targetPos, { allowLeadingHash: !hadSpace });
      if (nextIndex > targetPos) markCommentWordChar(cs, s[nextIndex - 1]);
      else if (hadSpace) stepCommentChar(cs, ' ', s, targetPos - 1);
      else markCommentWordChar(cs, s[opPos + opLen - 1]);
      i = nextIndex > targetPos ? nextIndex : targetPos;
      continue;
    }
    if (s[i] === '&' || s[i] === '<' || s[i] === '>') { stepCommentChar(cs, s[i], s, i); i += 1; continue; }
    const { word, nextIndex, obfuscated } = readShellWordAt(s, i, { allowLeadingHash: !cs.atWordStart });
    if (nextIndex === i) { stepCommentChar(cs, s[i], s, i); i += 1; continue; }
    if (keepEmpty || word.length > 0) words.push({ word, obfuscated });
    markCommentWord(cs, s, i, nextIndex);
    i = nextIndex;
  }
  return words;
}

/** Tokenize a command segment into argv words, skipping unquoted redirection operators and their targets. */
export function tokenizeCommandWords(text, { keepEmpty = false } = {}) {
  return tokenizeCommandWordsDetailed(text, { keepEmpty }).map((entry) => entry.word);
}

export {
  endsWithOddBackslashes,
  EXPANSION_DOLLAR_NEXT,
  hasAnyBraceExpansion,
  hasAnyVarFdRedirect,
  hasBraceExpansion,
  hasClosingBracket,
  hasUnquotedHeredocExpansion,
  isUnsafeHeredocDelim,
} from './shell-expansions.mjs';
