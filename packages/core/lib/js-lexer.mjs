// Zero-dependency O(N) full-file JS/TS lexical scanner.
// Partitions source into lossless spans (code, line-comment, block-comment,
// string, template, regex) and builds length-preserving masks (`codeMask` and
// `commentFreeMask`) for mutation operators and comment scanners.

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'case', 'throw', 'typeof', 'void', 'delete',
  'in', 'instanceof', 'yield', 'await', 'new',
  'else', 'do', 'default',
]);
const CONTROL_FLOW_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

function blankPreservingNewlines(text) {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out += code === 10 || code === 13 ? text[i] : ' ';
  }
  return out;
}

function advancePos(src, from, to, pos) {
  for (let k = from; k < to; k += 1) {
    if (src.charCodeAt(k) === 10) { pos.line += 1; pos.col = 1; }
    else pos.col += 1;
  }
}

function isWhitespace(ch) {
  return ch !== '' && (/\s/.test(ch) || ch === '\uFEFF');
}

function isIdentStart(ch) {
  if (!ch || isWhitespace(ch)) return false;
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36 || code >= 128;
}

function isIdentPart(ch) {
  if (!ch || isWhitespace(ch)) return false;
  const code = ch.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36 || code >= 128;
}

function isDigit(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function scanRegexEnd(src, start, cache) {
  if (cache.lineEnd !== -1 && start >= cache.lineEnd) {
    cache.failedOut.clear();
    cache.failedIn.clear();
    cache.lineEnd = -1;
  }
  let j = start + 1;
  let inClass = false;
  let stopAt = -1;
  while (j < src.length) {
    if (cache.lineEnd !== -1 && (inClass ? cache.failedIn : cache.failedOut).has(j)) {
      stopAt = j;
      break;
    }
    const ch = src[j];
    if (ch === '\n' || ch === '\r') { stopAt = j; break; }
    if (ch === '\\') {
      if (j + 1 >= src.length || src[j + 1] === '\n' || src[j + 1] === '\r') {
        stopAt = Math.min(j + 1, src.length);
        break;
      }
      j += 2;
      continue;
    }
    if (inClass) { if (ch === ']') inClass = false; j += 1; continue; }
    if (ch === '[') { inClass = true; j += 1; continue; }
    if (ch === '/') {
      const bodyEnd = j;
      j += 1;
      while (j < src.length && /[A-Za-z]/.test(src[j])) j += 1;
      return { bodyEnd, end: j };
    }
    j += 1;
  }
  if (stopAt === -1) stopAt = src.length;
  if (cache.lineEnd === -1) {
    if (!cache.failedOut) { cache.failedOut = new Set(); cache.failedIn = new Set(); }
    cache.lineEnd = stopAt;
  }
  let k = start + 1;
  let kInClass = false;
  while (k < stopAt) {
    const set = kInClass ? cache.failedIn : cache.failedOut;
    if (set.has(k)) break;
    set.add(k);
    const ch = src[k];
    if (ch === '\\') { k += 2; continue; }
    if (kInClass) { if (ch === ']') kInClass = false; k += 1; continue; }
    if (ch === '[') { kInClass = true; k += 1; continue; }
    k += 1;
  }
  return null;
}

/** Scan JS/TS source into lossless lexical spans and length-preserving masks. */
export function scanJsLexemes(source) {
  const src = String(source ?? '');
  const len = src.length;
  const spans = [];
  const comments = [];
  const codeParts = [];
  const commentFreeParts = [];
  const pos = { line: 1, col: 1 };
  let unterminated = false;

  let codeStart = -1;
  let canStartRegex = true;
  let lastSig = '';
  let afterDot = false;
  let sawNewline = false;
  let lastWord = '';
  const parenStack = [];
  const templateBraceStack = [];
  const regexCache = { lineEnd: -1, failedOut: null, failedIn: null };

  const setToken = (regex, sig, dot = false, word = '') => {
    canStartRegex = regex;
    lastSig = sig;
    afterDot = dot;
    sawNewline = false;
    lastWord = word;
  };

  const pushSpan = (kind, start, end, codeText, commentFreeText) => {
    if (end <= start) return;
    const startLine = pos.line;
    const startCol = pos.col;
    advancePos(src, start, end, pos);
    const span = {
      kind, start, end, startLine, startCol,
      endLine: pos.line, endCol: pos.col,
      text: src.slice(start, end),
    };
    spans.push(span);
    if (kind === 'line-comment' || kind === 'block-comment') comments.push(span);
    codeParts.push(codeText);
    commentFreeParts.push(commentFreeText);
  };

  const flushCode = (end) => {
    if (codeStart !== -1 && end > codeStart) {
      const slice = src.slice(codeStart, end);
      pushSpan('code', codeStart, end, slice, slice);
    }
    codeStart = -1;
  };

  const markCode = (idx) => {
    if (codeStart === -1) codeStart = idx;
  };

  const scanTemplateChunk = (startIdx, openedWithBacktick) => {
    const innerStart = openedWithBacktick ? startIdx + 1 : startIdx;
    const lead = openedWithBacktick ? '`' : '';
    let j = innerStart;
    while (j < len) {
      const ch = src[j];
      if (ch === '\\') {
        if (j + 1 >= len) { unterminated = true; j = len; break; }
        j += 2;
        continue;
      }
      if (ch === '`') {
        const end = j + 1;
        const masked = lead + blankPreservingNewlines(src.slice(innerStart, j)) + '`';
        pushSpan('template', startIdx, end, masked, masked);
        setToken(false, '`');
        return end;
      }
      if (ch === '$' && src[j + 1] === '{') {
        if (j > startIdx) {
          const masked = lead + blankPreservingNewlines(src.slice(innerStart, j));
          pushSpan('template', startIdx, j, masked, masked);
        }
        pushSpan('code', j, j + 2, '${', '${');
        templateBraceStack.push(0);
        setToken(true, '{');
        return j + 2;
      }
      j += 1;
    }
    unterminated = true;
    const masked = lead + blankPreservingNewlines(src.slice(innerStart, len));
    pushSpan('template', startIdx, len, masked, masked);
    return len;
  };

  let i = 0;
  if (len >= 2 && src[0] === '#' && src[1] === '!') {
    const nl = src.indexOf('\n');
    const end = nl === -1 ? len : nl;
    const masked = blankPreservingNewlines(src.slice(0, end));
    pushSpan('line-comment', 0, end, masked, masked);
    i = end;
  }

  while (i < len) {
    const ch = src[i];
    const next = src[i + 1] ?? '';

    if (isWhitespace(ch)) {
      markCode(i);
      if (ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029') sawNewline = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      flushCode(i);
      const nl = src.indexOf('\n', i + 2);
      const end = nl === -1 ? len : nl;
      const masked = blankPreservingNewlines(src.slice(i, end));
      pushSpan('line-comment', i, end, masked, masked);
      i = end;
      continue;
    }
    if (ch === '/' && next === '*') {
      flushCode(i);
      const close = src.indexOf('*/', i + 2);
      const end = close === -1 ? len : close + 2;
      if (close === -1) unterminated = true;
      const raw = src.slice(i, end);
      if (raw.includes('\n')) sawNewline = true;
      const masked = blankPreservingNewlines(raw);
      pushSpan('block-comment', i, end, masked, masked);
      i = end;
      continue;
    }
    if (ch === "'" || ch === '"') {
      flushCode(i);
      let j = i + 1;
      let closed = false;
      while (j < len) {
        const c = src[j];
        if (c === '\\') {
          if (j + 1 >= len) { unterminated = true; j = len; break; }
          j += src[j + 1] === '\r' && src[j + 2] === '\n' ? 3 : 2;
          continue;
        }
        if (c === '\n') { unterminated = true; break; }
        if (c === ch) { closed = true; j += 1; break; }
        j += 1;
      }
      if (!closed) unterminated = true;
      const raw = src.slice(i, j);
      const codeText = ch + blankPreservingNewlines(raw.slice(1, closed ? -1 : undefined)) + (closed ? ch : '');
      pushSpan('string', i, j, codeText, raw);
      setToken(false, ch);
      i = j;
      continue;
    }
    if (ch === '`') {
      flushCode(i);
      i = scanTemplateChunk(i, true);
      continue;
    }
    if (templateBraceStack.length > 0 && (ch === '{' || ch === '}')) {
      markCode(i);
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1] += 1;
        setToken(true, '{');
        i += 1;
        continue;
      }
      const top = templateBraceStack[templateBraceStack.length - 1];
      if (top === 0) {
        templateBraceStack.pop();
        flushCode(i + 1);
        i = scanTemplateChunk(i + 1, false);
        continue;
      }
      templateBraceStack[templateBraceStack.length - 1] = top - 1;
      setToken(true, '}');
      i += 1;
      continue;
    }
    if (ch === '/') {
      const isJsxClosingTag =
        lastSig === '<' && (next === '>' || /^[A-Za-z_$][\w$.:-]*\s*>/.test(src.slice(i + 1, i + 64)));
      const isJsxSelfClose = next === '>' && lastSig === '}';
      if (canStartRegex && !isJsxClosingTag && !isJsxSelfClose) {
        const re = scanRegexEnd(src, i, regexCache);
        if (re !== null) {
          flushCode(i);
          const masked = '/' + ' '.repeat(re.bodyEnd - (i + 1)) + src.slice(re.bodyEnd, re.end);
          pushSpan('regex', i, re.end, masked, masked);
          setToken(false, '/');
          i = re.end;
          continue;
        }
      }
      markCode(i);
      setToken(true, '/');
      i += 1;
      continue;
    }
    if (ch === '#' && isIdentStart(next)) {
      markCode(i);
      let j = i + 2;
      while (j < len && isIdentPart(src[j])) j += 1;
      setToken(false, 'id');
      i = j;
      continue;
    }
    if (isIdentStart(ch)) {
      markCode(i);
      let j = i + 1;
      while (j < len && isIdentPart(src[j])) j += 1;
      const word = src.slice(i, j);
      const nextWord = afterDot ? '' : (word === 'await' && lastWord === 'for' ? 'for' : word);
      const inForHeader = parenStack.length > 0 && parenStack[parenStack.length - 1] === 'for';
      const isRegexKw = REGEX_PRECEDING_KEYWORDS.has(word) || (word === 'of' && inForHeader);
      setToken(!afterDot && isRegexKw, 'id', false, nextWord);
      i = j;
      continue;
    }
    if (isDigit(ch) || (ch === '.' && isDigit(next))) {
      markCode(i);
      const isRadixLiteral =
        ch === '0' && (next === 'x' || next === 'X' || next === 'b' || next === 'B' || next === 'o' || next === 'O');
      let j = i + 1;
      while (j < len) {
        const c = src[j];
        if (isIdentPart(c) || c === '.') { j += 1; continue; }
        if (!isRadixLiteral && (c === '+' || c === '-') && (src[j - 1] === 'e' || src[j - 1] === 'E')) {
          j += 1;
          continue;
        }
        break;
      }
      setToken(false, 'num');
      i = j;
      continue;
    }

    markCode(i);
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      afterDot = false; sawNewline = false; lastWord = '';
      i += 2;
      continue;
    }
    if (ch === '!' && next === '=') { setToken(true, '='); i += 2; continue; }
    if (ch === '!') { setToken(canStartRegex || sawNewline, '!'); i += 1; continue; }
    if (ch === '.' && next === '.' && src[i + 2] === '.') { setToken(true, '...'); i += 3; continue; }
    if (ch === '?' && next === '.' && !isDigit(src[i + 2] ?? '')) { setToken(false, '.', true); i += 2; continue; }
    if (ch === '.') { setToken(false, '.', true); i += 1; continue; }
    if (ch === '#') { setToken(false, '#', true); i += 1; continue; }
    if (ch === '(') {
      const parenKind = lastWord === 'for' ? 'for' : (CONTROL_FLOW_PAREN_KEYWORDS.has(lastWord) ? 'ctrl' : '');
      parenStack.push(parenKind);
      setToken(true, '(');
      i += 1;
      continue;
    }
    if (ch === ')') {
      const closedKind = parenStack.pop();
      setToken(closedKind === 'for' || closedKind === 'ctrl', ')');
      i += 1;
      continue;
    }
    if (ch === ']') { setToken(false, ']'); i += 1; continue; }
    setToken(true, ch);
    i += 1;
  }

  flushCode(len);
  if (templateBraceStack.length > 0) unterminated = true;
  const codeMask = codeParts.join('');
  const commentFreeMask = commentFreeParts.join('');
  return {
    spans,
    comments,
    codeMask,
    codeLines: codeMask.split('\n'),
    commentFreeMask,
    commentFreeLines: commentFreeMask.split('\n'),
    unterminated,
  };
}
