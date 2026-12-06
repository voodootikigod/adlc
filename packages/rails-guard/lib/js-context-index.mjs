// js-context-index.mjs — single-pass O(N) bracket, delimiter, whitespace, and
// line-terminator index over lexed JS/TS source masks.

function isWsAt(text, idx) {
  const code = text.charCodeAt(idx);
  if (code <= 0x20) {
    return code === 0x20 || (code >= 0x09 && code <= 0x0d);
  }
  return code >= 0x80 && /\s/.test(text[idx]);
}

function isLineTerminatorCode(code) {
  return code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029;
}

export function isWordCharCode(code) {
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || code === 95
    || code === 36;
}

function matchesDelimPair(openCode, closeCode) {
  return (openCode === 123 && closeCode === 125)
    || (openCode === 40 && closeCode === 41)
    || (openCode === 91 && closeCode === 93);
}

/**
 * Build an O(N) precomputed token-navigation and memoization index for one
 * lexed JS/TS `codeMask`. Pass `rawSource` (same length as `codeMask`) so line
 * terminators inside block comments also count for ASI checks.
 */
export function buildJsMaskIndex(codeMask, rawSource = null) {
  const mask = String(codeMask ?? '');
  const len = mask.length;
  const lineSrc = typeof rawSource === 'string' && rawSource.length === len ? rawSource : mask;

  const prevNonWs = new Int32Array(len);
  const nextNonWs = new Int32Array(len + 1);
  const matchBracket = new Int32Array(len);
  const enclosingDelim = new Int32Array(len);
  const lineTermCount = new Int32Array(len);
  matchBracket.fill(-1);
  enclosingDelim.fill(-1);

  const braceStack = [];
  const parenStack = [];
  const bracketStack = [];
  const delimStack = [];

  let lastNonWs = -1;
  let lineTerms = 0;

  for (let i = 0; i < len; i += 1) {
    if (!isWsAt(mask, i)) lastNonWs = i;
    prevNonWs[i] = lastNonWs;

    if (isLineTerminatorCode(lineSrc.charCodeAt(i))) lineTerms += 1;
    lineTermCount[i] = lineTerms;

    enclosingDelim[i] = delimStack.length > 0 ? delimStack[delimStack.length - 1] : -1;

    const code = mask.charCodeAt(i);
    if (code === 123) {
      braceStack.push(i);
      delimStack.push(i);
    } else if (code === 125) {
      if (braceStack.length > 0) {
        const open = braceStack.pop();
        matchBracket[open] = i;
        matchBracket[i] = open;
      }
      if (delimStack.length > 0 && matchesDelimPair(mask.charCodeAt(delimStack[delimStack.length - 1]), 125)) {
        delimStack.pop();
      }
    } else if (code === 40) {
      parenStack.push(i);
      delimStack.push(i);
    } else if (code === 41) {
      if (parenStack.length > 0) {
        const open = parenStack.pop();
        matchBracket[open] = i;
        matchBracket[i] = open;
      }
      if (delimStack.length > 0 && matchesDelimPair(mask.charCodeAt(delimStack[delimStack.length - 1]), 41)) {
        delimStack.pop();
      }
    } else if (code === 91) {
      bracketStack.push(i);
      delimStack.push(i);
    } else if (code === 93) {
      if (bracketStack.length > 0) {
        const open = bracketStack.pop();
        matchBracket[open] = i;
        matchBracket[i] = open;
      }
      if (delimStack.length > 0 && matchesDelimPair(mask.charCodeAt(delimStack[delimStack.length - 1]), 93)) {
        delimStack.pop();
      }
    }
  }

  let next = len;
  nextNonWs[len] = len;
  for (let i = len - 1; i >= 0; i -= 1) {
    if (!isWsAt(mask, i)) next = i;
    nextNonWs[i] = next;
  }

  return {
    mask,
    len,
    prevNonWs,
    nextNonWs,
    matchBracket,
    enclosingDelim,
    lineTermCount,
    objLiteralCache: new Int8Array(len),
    classBodyCache: new Int8Array(len),
    paramParenCache: new Int8Array(len),
    nodeTestParenCache: new Int8Array(len),
  };
}

export function prevNonWsIdx(ctx, from) {
  if (from < 0 || ctx.len === 0) return -1;
  return ctx.prevNonWs[from >= ctx.len ? ctx.len - 1 : from];
}

export function nextNonWsIdx(ctx, from) {
  if (from >= ctx.len) return ctx.len;
  return ctx.nextNonWs[from < 0 ? 0 : from];
}

export function hasLineTerminatorBetween(ctx, startIdx, endIdx) {
  if (startIdx < 0 || endIdx >= ctx.len || endIdx <= startIdx) return false;
  return ctx.lineTermCount[endIdx] !== ctx.lineTermCount[startIdx];
}

export function prevWordAt(mask, endIdx, maxLen = 32) {
  if (endIdx < 0 || endIdx >= mask.length || !isWordCharCode(mask.charCodeAt(endIdx))) return '';
  let start = endIdx;
  const floor = Math.max(0, endIdx - maxLen);
  while (start > floor && isWordCharCode(mask.charCodeAt(start - 1))) start -= 1;
  if (start > 0 && isWordCharCode(mask.charCodeAt(start - 1))) return '';
  return mask.slice(start, endIdx + 1);
}

export function nextWordAt(mask, startIdx, maxLen = 32) {
  if (startIdx < 0 || startIdx >= mask.length || !isWordCharCode(mask.charCodeAt(startIdx))) return '';
  let end = startIdx;
  const ceil = Math.min(mask.length - 1, startIdx + maxLen);
  while (end < ceil && isWordCharCode(mask.charCodeAt(end + 1))) end += 1;
  if (end + 1 < mask.length && isWordCharCode(mask.charCodeAt(end + 1))) return '';
  return mask.slice(startIdx, end + 1);
}

export function callParenIndex(ctx, fromIdx) {
  let idx = nextNonWsIdx(ctx, fromIdx);
  if (idx < ctx.len && ctx.mask[idx] === '?' && ctx.mask[idx + 1] === '.') {
    idx = nextNonWsIdx(ctx, idx + 2);
  }
  return idx < ctx.len && ctx.mask[idx] === '(' ? idx : -1;
}

export function enclosingBraceOpen(ctx, offset) {
  if (offset < 0 || offset >= ctx.len) return -1;
  const d = ctx.enclosingDelim[offset];
  return d >= 0 && ctx.mask[d] === '{' ? d : -1;
}

export function enclosingParenOpen(ctx, offset) {
  if (offset < 0 || offset >= ctx.len) return -1;
  const d = ctx.enclosingDelim[offset];
  return d >= 0 && ctx.mask[d] === '(' ? d : -1;
}
