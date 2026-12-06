// js-string-decode.mjs — JS string/template literal unescaper and masked-source
// token navigation helpers for lexical suppression detection.

const SIMPLE_ESCAPES = Object.freeze({
  n: '\n',
  r: '\r',
  t: '\t',
  b: '\b',
  f: '\f',
  v: '\v',
});

const HEX_RE = /^[0-9a-fA-F]+$/;

/**
 * Decode a single-quoted, double-quoted, or interpolation-free template literal
 * (`'...'`, `"..."`, `` `...` ``) into its runtime string value.
 * Returns `null` if the literal is malformed or not a complete quoted literal.
 */
export function decodeJsLiteral(rawText) {
  if (typeof rawText !== 'string' || rawText.length < 2) return null;
  const quote = rawText[0];
  if ((quote !== '\'' && quote !== '"' && quote !== '`') || rawText[rawText.length - 1] !== quote) {
    return null;
  }
  const isTemplate = quote === '`';
  const inner = rawText.slice(1, -1);
  let out = '';
  let i = 0;
  while (i < inner.length) {
    const ch = inner[i];
    if (ch !== '\\') {
      if (isTemplate && ch === '\r') {
        out += '\n';
        i += inner[i + 1] === '\n' ? 2 : 1;
      } else {
        out += ch;
        i += 1;
      }
      continue;
    }
    const next = inner[i + 1];
    if (next === undefined) return null;
    if (next === '\r') {
      i += inner[i + 2] === '\n' ? 3 : 2;
      continue;
    }
    if (next === '\n' || next === '\u2028' || next === '\u2029') {
      i += 2;
      continue;
    }
    if (next === 'x') {
      const hex = inner.slice(i + 2, i + 4);
      if (hex.length !== 2 || !HEX_RE.test(hex)) return null;
      out += String.fromCharCode(Number.parseInt(hex, 16));
      i += 4;
      continue;
    }
    if (next === 'u') {
      if (inner[i + 2] === '{') {
        const close = inner.indexOf('}', i + 3);
        if (close === -1) return null;
        const hex = inner.slice(i + 3, close);
        if (hex.length === 0 || !HEX_RE.test(hex)) return null;
        const cp = Number.parseInt(hex, 16);
        if (cp > 0x10ffff) return null;
        out += String.fromCodePoint(cp);
        i = close + 1;
        continue;
      }
      const hex = inner.slice(i + 2, i + 6);
      if (hex.length !== 4 || !HEX_RE.test(hex)) return null;
      out += String.fromCharCode(Number.parseInt(hex, 16));
      i += 6;
      continue;
    }
    if (Object.hasOwn(SIMPLE_ESCAPES, next)) {
      out += SIMPLE_ESCAPES[next];
      i += 2;
      continue;
    }
    if (next >= '0' && next <= '7') {
      if (isTemplate) {
        if (next === '0' && !(inner[i + 2] >= '0' && inner[i + 2] <= '9')) {
          out += '\0';
          i += 2;
          continue;
        }
        return null;
      }
      let oct = next;
      if (inner[i + 2] >= '0' && inner[i + 2] <= '7') {
        oct += inner[i + 2];
        if (next <= '3' && inner[i + 3] >= '0' && inner[i + 3] <= '7') {
          oct += inner[i + 3];
        }
      }
      out += String.fromCharCode(Number.parseInt(oct, 8));
      i += 1 + oct.length;
      continue;
    }
    out += next;
    i += 2;
  }
  return out;
}

export function prevNonWsIndex(text, from) {
  let i = from;
  while (i >= 0 && /\s/.test(text[i])) i -= 1;
  return i;
}

export function nextNonWsIndex(text, from) {
  let i = from;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  return i;
}

export function prevWordAt(text, endIdx) {
  if (endIdx < 0 || endIdx >= text.length || !/[\w$]/.test(text[endIdx])) return '';
  let start = endIdx;
  while (start > 0 && /[\w$]/.test(text[start - 1])) start -= 1;
  return text.slice(start, endIdx + 1);
}

export function nextWordAt(text, startIdx) {
  if (startIdx < 0 || startIdx >= text.length || !/[\w$]/.test(text[startIdx])) return '';
  let end = startIdx;
  while (end + 1 < text.length && /[\w$]/.test(text[end + 1])) end += 1;
  return text.slice(startIdx, end + 1);
}

export function findMatchingClose(text, openIdx, openCh, closeCh) {
  if (openIdx < 0 || text[openIdx] !== openCh) return -1;
  let depth = 0;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function callParenIndex(text, fromIdx) {
  let idx = nextNonWsIndex(text, fromIdx);
  if (idx < text.length && text[idx] === '?' && text[idx + 1] === '.') {
    idx = nextNonWsIndex(text, idx + 2);
  }
  return idx < text.length && text[idx] === '(' ? idx : -1;
}

const NODE_TEST_CALL_NAMES = new Set(['test', 'it', 'describe', 'suite']);
const NON_OBJECT_BRACE_WORDS = new Set([
  'const', 'let', 'var', 'import', 'export', 'type', 'interface', 'enum',
  'if', 'else', 'try', 'catch', 'finally', 'do', 'while', 'for', 'switch', 'class',
]);
const NON_OBJECT_AFTER_WORDS = new Set(['from', 'of', 'in']);

export function findEnclosingObjectOpen(contextMask, offset) {
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let i = offset - 1; i >= 0; i -= 1) {
    const ch = contextMask[i];
    if (ch === '}') braceDepth += 1;
    else if (ch === '{') {
      if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) return i;
      braceDepth -= 1;
    } else if (ch === ')') parenDepth += 1;
    else if (ch === '(') {
      if (parenDepth === 0) return -1;
      parenDepth -= 1;
    } else if (ch === ']') bracketDepth += 1;
    else if (ch === '[') {
      if (bracketDepth === 0) return -1;
      bracketDepth -= 1;
    }
  }
  return -1;
}

export function findEnclosingParenOpen(contextMask, fromIdx) {
  let bDepth = 0;
  let pDepth = 0;
  let sDepth = 0;
  for (let i = fromIdx; i >= 0; i -= 1) {
    const ch = contextMask[i];
    if (ch === '}') bDepth += 1;
    else if (ch === '{') {
      if (bDepth === 0) return -1;
      bDepth -= 1;
    } else if (ch === ']') sDepth += 1;
    else if (ch === '[') {
      if (sDepth === 0) return -1;
      sDepth -= 1;
    } else if (ch === ')') pDepth += 1;
    else if (ch === '(') {
      if (pDepth === 0 && bDepth === 0 && sDepth === 0) return i;
      pDepth -= 1;
    }
  }
  return -1;
}

export function isInsideNodeTestCall(contextMask, keyOffset) {
  const openBraceIdx = findEnclosingObjectOpen(contextMask, keyOffset);
  if (openBraceIdx < 0) return false;
  const openParenIdx = findEnclosingParenOpen(contextMask, openBraceIdx - 1);
  if (openParenIdx < 0) return false;
  const endIdent = prevNonWsIndex(contextMask, openParenIdx - 1);
  if (endIdent < 0) return false;
  return NODE_TEST_CALL_NAMES.has(prevWordAt(contextMask, endIdent));
}

function isParamDestructuring(contextMask, openBraceIdx) {
  const openParenIdx = findEnclosingParenOpen(contextMask, openBraceIdx - 1);
  if (openParenIdx < 0) return false;
  const closeParenIdx = findMatchingClose(contextMask, openParenIdx, '(', ')');
  if (closeParenIdx < 0) return false;
  const afterParenIdx = nextNonWsIndex(contextMask, closeParenIdx + 1);
  if (afterParenIdx < contextMask.length) {
    if (contextMask.slice(afterParenIdx, afterParenIdx + 2) === '=>') return true;
    if (contextMask[afterParenIdx] === '{') return true;
  }
  const beforeParenIdx = prevNonWsIndex(contextMask, openParenIdx - 1);
  const beforeParenWord = prevWordAt(contextMask, beforeParenIdx);
  if (beforeParenWord === 'function') return true;
  if (beforeParenWord) {
    const kwIdx = prevNonWsIndex(contextMask, beforeParenIdx - beforeParenWord.length);
    const starOrKw = kwIdx >= 0 && contextMask[kwIdx] === '*'
      ? prevNonWsIndex(contextMask, kwIdx - 1)
      : kwIdx;
    if (prevWordAt(contextMask, starOrKw) === 'function') return true;
  }
  return false;
}

function isBraceNonObject(contextMask, openBraceIdx) {
  const beforeBraceIdx = prevNonWsIndex(contextMask, openBraceIdx - 1);
  if (beforeBraceIdx >= 0) {
    const beforeChar = contextMask[beforeBraceIdx];
    if (beforeChar === ')') return true;
    if (beforeChar === '>' && contextMask[beforeBraceIdx - 1] === '=') return true;
    if (NON_OBJECT_BRACE_WORDS.has(prevWordAt(contextMask, beforeBraceIdx))) return true;
  }
  const closeBraceIdx = findMatchingClose(contextMask, openBraceIdx, '{', '}');
  if (closeBraceIdx >= 0) {
    const afterBraceIdx = nextNonWsIndex(contextMask, closeBraceIdx + 1);
    if (afterBraceIdx < contextMask.length) {
      const afterChar = contextMask[afterBraceIdx];
      if (afterChar === '=' || afterChar === ':') return true;
      if (NON_OBJECT_AFTER_WORDS.has(nextWordAt(contextMask, afterBraceIdx))) return true;
    }
  }
  return isParamDestructuring(contextMask, openBraceIdx);
}

/** True when `keyOffset` sits inside an object literal (not destructuring/import/export/block). */
export function isObjectLiteralContext(contextMask, keyOffset) {
  let braceIdx = findEnclosingObjectOpen(contextMask, keyOffset);
  if (braceIdx < 0) return false;
  while (braceIdx >= 0) {
    if (isBraceNonObject(contextMask, braceIdx)) return false;
    const beforeIdx = prevNonWsIndex(contextMask, braceIdx - 1);
    if (beforeIdx < 0 || contextMask[beforeIdx] !== ':') break;
    braceIdx = findEnclosingObjectOpen(contextMask, beforeIdx);
  }
  return true;
}
