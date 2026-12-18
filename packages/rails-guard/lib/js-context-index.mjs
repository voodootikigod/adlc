// js-context-index.mjs — single-pass O(N) bracket, delimiter, whitespace,
// ternary-colon, template-interpolation, and line-terminator index over lexed
// JS/TS source masks.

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

function isHexCharCode(code) {
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 70)
    || (code >= 97 && code <= 102);
}

export function isWordCharCode(code) {
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || code === 95
    || code === 36;
}

export function isIdentCharCode(mask, idx) {
  if (idx < 0 || idx >= mask.length) return false;
  const code = mask.charCodeAt(idx);
  return isWordCharCode(code) || (code >= 128 && !isWsAt(mask, idx));
}

function matchesDelimPair(openCode, closeCode) {
  return (openCode === 123 && closeCode === 125)
    || (openCode === 40 && closeCode === 41)
    || (openCode === 91 && closeCode === 93);
}

function isArrowParamColonCandidate(mask, prevNonWs, matchBracket, colonIdx) {
  const prev = colonIdx > 0 ? prevNonWs[colonIdx - 1] : -1;
  if (prev < 0 || mask.charCodeAt(prev) !== 41) return false;
  const open = matchBracket[prev];
  if (open < 0) return false;
  const beforeOpen = open > 0 ? prevNonWs[open - 1] : -1;
  if (beforeOpen < 0) return true;
  const bc = mask.charCodeAt(beforeOpen);
  if (bc === 41 || bc === 93 || bc === 39 || bc === 34 || bc === 96 || bc === 46) return false;
  if (isWordCharCode(bc)) return prevWordAt(mask, beforeOpen, 16) === 'async';
  return true;
}

/**
 * Build an O(N) precomputed token-navigation and memoization index for one
 * lexed JS/TS `codeMask`. Pass `rawSource` (same length as `codeMask`) so line
 * terminators inside block comments count for ASI checks and bracket string
 * literals can be decoded in O(1).
 *
 * @param {string} codeMask
 * @param {string|null} [rawSource]
 * @param {{ spans?: Array, isTs?: boolean }|null} [opts]
 */
export function buildJsMaskIndex(codeMask, rawSource = null, opts = null) {
  const mask = String(codeMask ?? '');
  const len = mask.length;
  const lineSrc = typeof rawSource === 'string' && rawSource.length === len ? rawSource : mask;
  const isTs = opts?.isTs ?? true;

  // 1. Reverse pass first so `nextNonWs[i + 1]` is ready during the forward pass.
  const nextNonWs = new Int32Array(len + 1);
  let next = len;
  nextNonWs[len] = len;
  for (let i = len - 1; i >= 0; i -= 1) {
    if (!isWsAt(mask, i)) next = i;
    nextNonWs[i] = next;
  }

  // 2. Forward pass: prevNonWs, lineTermCount, matchBracket, enclosingDelim, isTernaryColon.
  const prevNonWs = new Int32Array(len);
  const matchBracket = new Int32Array(len);
  const enclosingDelim = new Int32Array(len);
  const lineTermCount = new Int32Array(len);
  const isTernaryColon = new Uint8Array(len);
  matchBracket.fill(-1);
  enclosingDelim.fill(-1);

  const braceStack = [];
  const parenStack = [];
  const bracketStack = [];
  const delimStack = [];
  const ternaryStack = [0];
  const pendingArrowColon = [null];
  const reclaimStack = [null];

  let lastNonWs = -1;
  let lineTerms = 0;
  let unicodeEscapeEnds = null;

  for (let i = 0; i < len; i += 1) {
    const code = mask.charCodeAt(i);
    // Keep `\u{HEX}` unicode identifier escape braces out of delimiter stacks.
    if (code === 92 && i + 3 < len && mask.charCodeAt(i + 1) === 117 && mask.charCodeAt(i + 2) === 123) {
      let k = i + 3;
      while (k < len && isHexCharCode(mask.charCodeAt(k))) k += 1;
      if (k > i + 3 && k < len && mask.charCodeAt(k) === 125) {
        if (!unicodeEscapeEnds) unicodeEscapeEnds = new Set();
        unicodeEscapeEnds.add(k);
        const enc = delimStack.length > 0 ? delimStack[delimStack.length - 1] : -1;
        for (let m = i; m <= k; m += 1) {
          lastNonWs = m;
          prevNonWs[m] = m;
          if (isLineTerminatorCode(lineSrc.charCodeAt(m))) lineTerms += 1;
          lineTermCount[m] = lineTerms;
          enclosingDelim[m] = enc;
        }
        i = k;
        continue;
      }
    }

    if (!isWsAt(mask, i)) lastNonWs = i;
    prevNonWs[i] = lastNonWs;

    if (isLineTerminatorCode(lineSrc.charCodeAt(i))) lineTerms += 1;
    lineTermCount[i] = lineTerms;

    enclosingDelim[i] = delimStack.length > 0 ? delimStack[delimStack.length - 1] : -1;

    if (code === 123 || code === 40 || code === 91) {
      if (code === 123) braceStack.push(i);
      else if (code === 40) parenStack.push(i);
      else bracketStack.push(i);
      delimStack.push(i);
      ternaryStack.push(0);
      pendingArrowColon.push(null);
      reclaimStack.push(null);
    } else if (code === 125 || code === 41 || code === 93) {
      const stack = code === 125 ? braceStack : (code === 41 ? parenStack : bracketStack);
      if (stack.length > 0) {
        const open = stack.pop();
        matchBracket[open] = i;
        matchBracket[i] = open;
      }
      if (delimStack.length > 0 && matchesDelimPair(mask.charCodeAt(delimStack[delimStack.length - 1]), code)) {
        delimStack.pop();
        ternaryStack.pop();
        pendingArrowColon.pop();
        reclaimStack.pop();
      }
    } else if (code === 59) {
      const top = ternaryStack.length - 1;
      ternaryStack[top] = 0;
      pendingArrowColon[top] = null;
      reclaimStack[top] = null;
    } else if (isTs && code === 61 && i + 1 < len && mask.charCodeAt(i + 1) === 62) {
      const top = ternaryStack.length - 1;
      if (pendingArrowColon[top] && pendingArrowColon[top].length > 0) {
        if (!reclaimStack[top]) reclaimStack[top] = [];
        reclaimStack[top].push(pendingArrowColon[top].pop());
      }
    } else if (code === 63) {
      const isNullish = (i > 0 && mask.charCodeAt(i - 1) === 63)
        || (i + 1 < len && mask.charCodeAt(i + 1) === 63);
      const isOptChain = i + 1 < len && mask.charCodeAt(i + 1) === 46
        && !(i + 2 < len && mask.charCodeAt(i + 2) >= 48 && mask.charCodeAt(i + 2) <= 57);
      if (!isNullish && !isOptChain) {
        const nx = nextNonWs[i + 1];
        if (nx < len) {
          const nc = mask.charCodeAt(nx);
          const isOptionalMod = nc === 58 || nc === 44 || nc === 41
            || nc === 125 || nc === 93 || nc === 61 || nc === 59;
          const isJsxClose = nc === 60 && nx + 1 < len && mask.charCodeAt(nx + 1) === 47;
          if (!isOptionalMod && !isJsxClose) {
            const top = ternaryStack.length - 1;
            ternaryStack[top] += 1;
          }
        }
      }
    } else if (code === 58) {
      const top = ternaryStack.length - 1;
      const isArrowCand = isTs && isArrowParamColonCandidate(mask, prevNonWs, matchBracket, i);
      let recorded = false;
      if (ternaryStack[top] > 0) {
        ternaryStack[top] -= 1;
        isTernaryColon[i] = 1;
        recorded = true;
      } else if (isTs && reclaimStack[top] && reclaimStack[top].length > 0) {
        const stolen = reclaimStack[top].pop();
        isTernaryColon[stolen] = 0;
        isTernaryColon[i] = 1;
        recorded = true;
      }
      if (recorded && isArrowCand) {
        if (!pendingArrowColon[top]) pendingArrowColon[top] = [];
        pendingArrowColon[top].push(i);
      }
    }
  }

  // 3. Exact lexer `${` bitset from scanJsLexemes spans.
  let templateInterpOpen = null;
  if (Array.isArray(opts?.spans)) {
    templateInterpOpen = new Uint8Array(len);
    for (let i = 0; i < opts.spans.length; i += 1) {
      const sp = opts.spans[i];
      if (sp.kind === 'code' && sp.text === '${' && sp.start + 1 < len) {
        const prev = i > 0 ? opts.spans[i - 1] : null;
        if (prev && (prev.kind === 'template' || (prev.kind === 'code' && prev.text.endsWith('}')))) {
          templateInterpOpen[sp.start + 1] = 1;
        }
      }
    }
  }

  return {
    mask,
    raw: lineSrc,
    len,
    isTs,
    prevNonWs,
    nextNonWs,
    matchBracket,
    enclosingDelim,
    lineTermCount,
    isTernaryColon,
    templateInterpOpen,
    unicodeEscapeEnds,
    declBodyCache: new Int8Array(len),
    destructuringCache: new Int8Array(len),
    exprBraceCache: new Int8Array(len),
    objLiteralCache: new Int8Array(len),
    paramParenCache: new Int8Array(len),
    nodeTestParenCache: new Int8Array(len),
    tsReturnTypeCache: new Map(),
    longWordEndCache: new Map(),
    longWordStartCache: new Map(),
    groupingParenPrevCache: null,
    callChainPrevCache: null,
    enclosingBracketCache: null,
    enclosingBraceViaExprCache: null,
    propColonCache: null,
    callTargetCache: new Map(),
    splitCallMatchCache: new Map(),
    propColonMatchCache: new Map(),
    bracketSpanCache: new Map(),
    tsTypeArgCloseCache: new Map(),
    tsTypeArgOpenCache: new Map(),
    tsTemplateTypeEndCache: new Map(),
    tsTypeExprEndCache: new Map(),
    tsPostfixEndCache: new Map(),
    tsPostfixBackCache: new Map(),
    varDeclCommaCache: new Map(),
    shadowsUndefined: null,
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

export function scanWordEnd(ctx, start) {
  const cached = ctx.longWordEndCache.get(start);
  if (cached !== undefined) return cached;
  let end = start;
  while (end + 1 < ctx.len && isIdentCharCode(ctx.mask, end + 1)) end += 1;
  if (end - start >= 64) ctx.longWordEndCache.set(start, end);
  return end;
}

export function scanWordStart(ctx, end) {
  const cached = ctx.longWordStartCache.get(end);
  if (cached !== undefined) return cached;
  let start = end;
  while (start > 0 && isIdentCharCode(ctx.mask, start - 1)) start -= 1;
  if (end - start >= 64) ctx.longWordStartCache.set(end, start);
  return start;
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
