// Pure POSIX shell lexical scanner, word normalizer, and redirect target extractor.
// Zero dependencies, single-pass linear-time scanners.

const EXPANSION_DOLLAR_NEXT = /^[A-Za-z_@*#?$!0-9-]$/;

const FD_DUP_WORD_RE = /^(?:[0-9]+-?|-)$/;

function isWordSeparator(ch) {
  return /\s/.test(ch) || ch === ';' || ch === '&' || ch === '|' || ch === '<' || ch === '>' || ch === '(' || ch === ')';
}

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

/** Read one POSIX shell word starting at index `start`, returning `{ word, nextIndex }`. */
function readShellWordAt(s, start) {
  if (start < s.length && s[start] === '#') return { word: '', nextIndex: start };
  let j = start;
  let word = '';
  let quote = null;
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
      if (s[j + 1] !== '\n') word += s[j + 1];
      j += 2;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; j += 1; continue; }
    word += ch;
    j += 1;
  }
  return { word, nextIndex: j };
}

function hasUnquotedHeredocExpansion(line) {
  for (let k = 0; k < line.length; k += 1) {
    const ch = line[k];
    if (ch === '\\') { k += 1; continue; }
    if (ch === '`') return true;
    if (ch === '$') {
      const next = line[k + 1];
      if (next === '(' || next === '{' || next === '[' || (next !== undefined && EXPANSION_DOLLAR_NEXT.test(next))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Single-pass POSIX quote/escape scanner.
 * Splits unquoted command segments, skips POSIX `#` comments at word starts,
 * and detects unquoted file redirects, process substitutions (`<(` / `>(`),
 * shell expansions, heredocs, and unterminated quotes.
 */
export function scanShellStructure(text) {
  const s = String(text ?? '');
  const segments = [];
  const pendingHeredocs = [];
  let current = '';
  let quote = null;
  let atWordStart = true;
  let hasFileRedirect = false;
  let hasProcessSubstitution = false;
  let hasExpansion = false;

  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      current += c;
      continue;
    }
    if (quote === '"') {
      if (c === '\\') { current += c + (s[i + 1] ?? ''); i += 1; continue; }
      if (c === '"') { quote = null; current += c; continue; }
      if (c === '$') {
        const next = s[i + 1];
        if (next === '(' || next === '{' || next === '[' || (next !== undefined && EXPANSION_DOLLAR_NEXT.test(next))) {
          hasExpansion = true;
        }
      } else if (c === '`') {
        hasExpansion = true;
      }
      current += c;
      continue;
    }
    if (c === '#' && atWordStart) {
      const nl = s.indexOf('\n', i + 1);
      i = nl === -1 ? s.length - 1 : nl - 1;
      continue;
    }
    if (c === '\\') { atWordStart = false; current += c + (s[i + 1] ?? ''); i += 1; continue; }
    if (c === "'" || c === '"') { atWordStart = false; quote = c; current += c; continue; }
    if ((c === '<' || c === '>') && s[i + 1] === '(') {
      hasProcessSubstitution = true;
      hasExpansion = true;
      atWordStart = true;
      current += c + '(';
      i += 1;
      continue;
    }
    if (c === '&' && s[i + 1] === '>') {
      const append = s[i + 2] === '>';
      let j = append ? i + 3 : i + 2;
      while (s[j] === ' ' || s[j] === '\t') j += 1;
      if (s[j] !== undefined && s[j] !== '&' && s[j] !== '#') hasFileRedirect = true;
      atWordStart = true;
      current += append ? '&>>' : '&>';
      i = append ? i + 2 : i + 1;
      continue;
    }
    if (c === '>') {
      if (s[i + 1] === '&') {
        let j = i + 2;
        while (s[j] === ' ' || s[j] === '\t') j += 1;
        const { word } = readShellWordAt(s, j);
        if (word.length > 0 && !FD_DUP_WORD_RE.test(word)) hasFileRedirect = true;
        atWordStart = true;
        current += '>&';
        i += 1;
        continue;
      }
      const twoChar = s[i + 1] === '>' || s[i + 1] === '|';
      let j = twoChar ? i + 2 : i + 1;
      while (s[j] === ' ' || s[j] === '\t') j += 1;
      if (s[j] !== undefined && s[j] !== '&' && s[j] !== '#') hasFileRedirect = true;
      atWordStart = true;
      current += twoChar ? s.slice(i, i + 2) : '>';
      if (twoChar) i += 1;
      continue;
    }
    if (c === '$') {
      const next = s[i + 1];
      if (next === '(' || next === '{' || next === '[' || next === "'" || next === '"' || (next !== undefined && EXPANSION_DOLLAR_NEXT.test(next))) {
        hasExpansion = true;
      }
      atWordStart = false;
      current += c;
      continue;
    }
    if (c === '~' && (i === 0 || isWordSeparator(s[i - 1]) || s[i - 1] === '=' || s[i - 1] === ':')) {
      hasExpansion = true;
      atWordStart = false;
      current += c;
      continue;
    }
    if (c === '`' || c === '*' || c === '?') { hasExpansion = true; atWordStart = false; current += c; continue; }
    if (c === '[' && hasClosingBracket(s, i)) { hasExpansion = true; atWordStart = false; current += c; continue; }
    if (c === '{' && hasBraceExpansion(s, i)) { hasExpansion = true; atWordStart = false; current += c; continue; }
    if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') {
      let k = i + 2;
      const stripTabs = s[k] === '-';
      if (stripTabs) k += 1;
      while (s[k] === ' ' || s[k] === '\t') k += 1;
      const { word, nextIndex } = readShellWordAt(s, k);
      if (word.length > 0) {
        const quoted = /['"\\]/.test(s.slice(k, nextIndex));
        pendingHeredocs.push({ delim: word, stripTabs, quoted });
      }
      atWordStart = true;
      current += '<<';
      i += 1;
      continue;
    }
    if ((c === '&' && s[i + 1] === '&') || (c === '|' && s[i + 1] === '|')) {
      segments.push(current);
      current = '';
      atWordStart = true;
      i += 1;
      continue;
    }
    if (c === ';' || c === '&' || c === '|' || c === '\n') {
      segments.push(current);
      current = '';
      atWordStart = true;
      if (c === '\n' && pendingHeredocs.length > 0) {
        while (pendingHeredocs.length > 0 && i + 1 < s.length) {
          const { delim, stripTabs, quoted } = pendingHeredocs.shift();
          while (i + 1 < s.length) {
            const lineStart = i + 1;
            const nlIdx = s.indexOf('\n', lineStart);
            const lineEnd = nlIdx === -1 ? s.length : nlIdx;
            const rawLine = s.slice(lineStart, lineEnd).replace(/\r$/, '');
            const checkLine = stripTabs ? rawLine.replace(/^\t+/, '') : rawLine;
            i = nlIdx === -1 ? s.length - 1 : nlIdx;
            if (checkLine === delim) break;
            if (!quoted && hasUnquotedHeredocExpansion(rawLine)) hasExpansion = true;
          }
        }
      }
      continue;
    }
    atWordStart = isWordSeparator(c);
    current += c;
  }

  if (quote !== null) {
    return { segments: null, unterminated: true, hasFileRedirect, hasProcessSubstitution, hasExpansion };
  }
  segments.push(current);
  return { segments, unterminated: false, hasFileRedirect, hasProcessSubstitution, hasExpansion };
}

/**
 * POSIX word-joining tokenizer: fuses adjacent quoted/unquoted parts, skips
 * POSIX `#` comments at word boundaries, and strips escapes (`--out""put=x` ->
 * `--output=x`, `r\m` -> `rm`, `fro\zen.mjs` -> `frozen.mjs`).
 */
function commentEnd(s, hashIdx) {
  const nl = s.indexOf('\n', hashIdx + 1);
  return nl === -1 ? s.length : nl;
}

export function tokenizeShellWords(text, { keepEmpty = false } = {}) {
  const s = String(text ?? '');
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

/** Tokenize a command segment into argv words, skipping unquoted redirection operators and their targets. */
export function tokenizeCommandWords(text, { keepEmpty = false } = {}) {
  const s = String(text ?? '');
  const words = [];
  for (let i = 0; i < s.length;) {
    while (i < s.length && (/\s/.test(s[i]) || s[i] === ';' || s[i] === '|')) i += 1;
    if (i >= s.length) break;
    if (s[i] === '#') { i = commentEnd(s, i) + 1; continue; }
    if (s[i] === '(' || s[i] === ')') { words.push(s[i]); i += 1; continue; }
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
    const { word, nextIndex } = readShellWordAt(s, i);
    if (nextIndex === i) { i += 1; continue; }
    if (keepEmpty || word.length > 0) words.push(word);
    i = nextIndex;
  }
  return words;
}

/** Extract normalized target words immediately following unquoted output redirects. */
export function extractRedirectTargets(text) {
  const s = String(text ?? '');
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
