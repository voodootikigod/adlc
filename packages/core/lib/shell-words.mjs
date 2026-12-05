// Pure POSIX shell character, line-continuation, and word-tokenization helpers.
// Leaf module with zero dependencies.

export function isWordSeparator(ch) {
  return (
    ch === ' ' || ch === '\t' || ch === '\n' ||
    ch === ';' || ch === '&' || ch === '|' ||
    ch === '<' || ch === '>' || ch === '(' || ch === ')'
  );
}

/**
 * Read one POSIX shell word starting at `start`, returning the unquoted word,
 * the next character index, and whether quote or backslash syntax was present.
 */
export function readShellWordAt(s, start) {
  if (start < s.length && s[start] === '#') return { word: '', nextIndex: start, obfuscated: false };
  let j = start;
  let word = '';
  let quote = null;
  let obfuscated = false;
  while (j < s.length) {
    const ch = s[j];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else word += ch;
      j += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && j + 1 < s.length) {
        const next = s[j + 1];
        if (next === '"' || next === '\\' || next === '$' || next === '`') word += next;
        else if (next !== '\n') word += '\\' + next;
        j += 2;
        continue;
      }
      if (ch === '"') quote = null;
      else word += ch;
      j += 1;
      continue;
    }
    if (isWordSeparator(ch)) break;
    if (ch === '\\' && j + 1 < s.length) {
      obfuscated = true;
      if (s[j + 1] !== '\n') word += s[j + 1];
      j += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      obfuscated = true;
      quote = ch;
      j += 1;
      continue;
    }
    word += ch;
    j += 1;
  }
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
  let out = '';
  let quote = null;
  let atWordStart = true;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote === "'") {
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
      if (c === '"') quote = null;
      out += c;
      continue;
    }
    if (c === '#' && atWordStart) {
      const nl = s.indexOf('\n', i + 1);
      const end = nl === -1 ? s.length : nl + 1;
      out += s.slice(i, end);
      i = end - 1;
      atWordStart = true;
      continue;
    }
    if (c === '\\') {
      if (s[i + 1] === '\n') { i += 1; continue; }
      atWordStart = false;
      out += c + (s[i + 1] ?? '');
      i += 1;
      continue;
    }
    if (c === "'" || c === '"') {
      atWordStart = false;
      quote = c;
      out += c;
      continue;
    }
    atWordStart = isWordSeparator(c);
    out += c;
  }
  return out;
}

/**
 * Read one logical POSIX command line starting at `start`:
 * - Deletes `\<LF>` continuations outside single quotes and `#` comments.
 * - Drops `#` comments starting at word boundaries through the physical newline.
 * - Keeps newlines inside `'...'` and `"..."` as part of the logical line.
 */
export function readLogicalCommandLine(s, start) {
  let out = '';
  let quote = null;
  let atWordStart = true;
  let hadLineContinuation = false;
  let i = start;
  while (i < s.length) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      out += c;
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (c === '\\') {
        if (s[i + 1] === '\n') { hadLineContinuation = true; i += 2; continue; }
        out += c + (s[i + 1] ?? '');
        i += 2;
        continue;
      }
      if (c === '"') quote = null;
      out += c;
      i += 1;
      continue;
    }
    if (c === '#' && atWordStart) {
      const nl = s.indexOf('\n', i + 1);
      if (nl === -1) {
        return { line: out, nextIndex: s.length, endedWithNewline: false, unterminatedQuote: false, hadLineContinuation };
      }
      return { line: out, nextIndex: nl + 1, endedWithNewline: true, unterminatedQuote: false, hadLineContinuation };
    }
    if (c === '\\') {
      if (s[i + 1] === '\n') { hadLineContinuation = true; i += 2; continue; }
      atWordStart = false;
      out += c + (s[i + 1] ?? '');
      i += 2;
      continue;
    }
    if (c === "'" || c === '"') {
      atWordStart = false;
      quote = c;
      out += c;
      i += 1;
      continue;
    }
    if (c === '\n') {
      return { line: out, nextIndex: i + 1, endedWithNewline: true, unterminatedQuote: false, hadLineContinuation };
    }
    atWordStart = isWordSeparator(c);
    out += c;
    i += 1;
  }
  return { line: out, nextIndex: s.length, endedWithNewline: false, unterminatedQuote: quote !== null, hadLineContinuation };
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
  for (let i = 0; i < s.length;) {
    while (i < s.length && isWordSeparator(s[i]) && s[i] !== '(' && s[i] !== ')') i += 1;
    if (i >= s.length) break;
    if (s[i] === '#') { i = commentEnd(s, i) + 1; continue; }
    if (s[i] === '(' || s[i] === ')') { words.push(s[i]); i += 1; continue; }
    const { word, nextIndex } = readShellWordAt(s, i);
    if (nextIndex === i) { i += 1; continue; }
    if (keepEmpty || word.length > 0) words.push(word);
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
  for (let i = 0; i < s.length;) {
    while (i < s.length && (s[i] === ' ' || s[i] === '\t' || s[i] === '\n' || s[i] === ';' || s[i] === '|')) i += 1;
    if (i >= s.length) break;
    if (s[i] === '#') { i = commentEnd(s, i) + 1; continue; }
    if (s[i] === '(' && s[i + 1] === '(') { words.push({ word: '((', obfuscated: false }); i += 2; continue; }
    if (s[i] === '(' || s[i] === ')') { words.push({ word: s[i], obfuscated: false }); i += 1; continue; }
    let r = i;
    while (r < s.length && s[r] >= '0' && s[r] <= '9') r += 1;
    const opPos = r === i && s[i] === '&' && s[i + 1] === '>' ? i : r;
    const opLen = (opPos === i && s[i] === '&') || s[r] === '>' || s[r] === '<' ? redirectOpLength(s, opPos) : 0;
    if (opLen > 0) {
      let targetPos = opPos + opLen;
      while (s[targetPos] === ' ' || s[targetPos] === '\t') targetPos += 1;
      const { nextIndex } = readShellWordAt(s, targetPos);
      i = nextIndex > targetPos ? nextIndex : targetPos;
      continue;
    }
    if (s[i] === '&' || s[i] === '<' || s[i] === '>') { i += 1; continue; }
    const { word, nextIndex, obfuscated } = readShellWordAt(s, i);
    if (nextIndex === i) { i += 1; continue; }
    if (keepEmpty || word.length > 0) words.push({ word, obfuscated });
    i = nextIndex;
  }
  return words;
}

/** Tokenize a command segment into argv words, skipping unquoted redirection operators and their targets. */
export function tokenizeCommandWords(text, { keepEmpty = false } = {}) {
  return tokenizeCommandWordsDetailed(text, { keepEmpty }).map((entry) => entry.word);
}

export const EXPANSION_DOLLAR_NEXT = /^[A-Za-z_@*#?$!0-9-]$/;

export function hasClosingBracket(s, openIdx) {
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

export function hasBraceExpansion(s, openIdx) {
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

export function hasUnquotedHeredocExpansion(body) {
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
