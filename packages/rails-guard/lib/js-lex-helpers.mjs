// js-lex-helpers.mjs — Layer-0 low-level character predicates, O(N) regex/string/
// number/identifier scanners, and fast-path reconcilability check.

export function isLineTermCode(code) {
  return code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029;
}

export function isWsAt(str, idx) {
  const code = str.charCodeAt(idx);
  if (code <= 0x20) return code === 0x20 || (code >= 0x09 && code <= 0x0d);
  return code === 0xfeff || (code >= 0x80 && /\s/.test(str[idx]));
}

export function isIdentStart(src, idx) {
  const code = src.charCodeAt(idx);
  if (code <= 0x20 || code === 0xfeff) return false;
  if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36) return true;
  return code >= 128 && !/\s/.test(src[idx]);
}

export function isIdentPart(src, idx) {
  const code = src.charCodeAt(idx);
  if (code <= 0x20 || code === 0xfeff) return false;
  if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122) || code === 95 || code === 36) {
    return true;
  }
  return code >= 128 && !/\s/.test(src[idx]);
}

export function isDigitCode(code) {
  return code >= 48 && code <= 57;
}

function isHexCode(code) {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
}

export function blankPreservingNewlines(text) {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out += code === 10 || code === 13 ? text[i] : ' ';
  }
  return out;
}

export function scanUnicodeEscapeEnd(src, idx, len) {
  if (idx + 2 >= len || src.charCodeAt(idx) !== 92 || src.charCodeAt(idx + 1) !== 117) return -1;
  if (src.charCodeAt(idx + 2) === 123) {
    let k = idx + 3;
    while (k < len && isHexCode(src.charCodeAt(k))) k += 1;
    return k > idx + 3 && k < len && src.charCodeAt(k) === 125 ? k + 1 : -1;
  }
  if (idx + 6 > len) return -1;
  for (let k = idx + 2; k < idx + 6; k += 1) {
    if (!isHexCode(src.charCodeAt(k))) return -1;
  }
  return idx + 6;
}

export function scanStringLiteral(src, start, len) {
  const quote = src[start];
  let j = start + 1;
  let closed = false;
  while (j < len) {
    const c = src.charCodeAt(j);
    if (c === 92) {
      if (j + 1 >= len) { j = len; break; }
      j += src.charCodeAt(j + 1) === 13 && src.charCodeAt(j + 2) === 10 ? 3 : 2;
      continue;
    }
    if (c === 10 || c === 13) break;
    if (src[j] === quote) { closed = true; j += 1; break; }
    j += 1;
  }
  const raw = src.slice(start, j);
  const codeText = quote + blankPreservingNewlines(raw.slice(1, closed ? -1 : undefined)) + (closed ? quote : '');
  return { end: j, codeText };
}

export function scanNumberEnd(src, start, len) {
  const ch = src[start];
  const next = src[start + 1] ?? '';
  const isRadix = ch === '0' && /[xXbBoO]/.test(next);
  let j = start + 1;
  while (j < len) {
    const c = src[j];
    if (isIdentPart(src, j) || c === '.') { j += 1; continue; }
    if (!isRadix && (c === '+' || c === '-') && (src[j - 1] === 'e' || src[j - 1] === 'E')) { j += 1; continue; }
    break;
  }
  return j;
}

export function scanIdentEnd(src, start, len) {
  let j = start;
  while (j < len) {
    if (src.charCodeAt(j) === 92) {
      const escEnd = scanUnicodeEscapeEnd(src, j, len);
      if (escEnd < 0) break;
      j = escEnd;
      continue;
    }
    if (isIdentPart(src, j)) { j += 1; continue; }
    break;
  }
  return j;
}

export function scanRegexEnd(src, start, cache) {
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
    const code = src.charCodeAt(j);
    if (isLineTermCode(code)) { stopAt = j; break; }
    if (code === 92) {
      if (j + 1 >= src.length || isLineTermCode(src.charCodeAt(j + 1))) {
        stopAt = Math.min(j + 1, src.length);
        break;
      }
      j += 2;
      continue;
    }
    if (inClass) { if (code === 93) inClass = false; j += 1; continue; }
    if (code === 91) { inClass = true; j += 1; continue; }
    if (code === 47) {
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
    const code = src.charCodeAt(k);
    if (code === 92) { k += 2; continue; }
    if (kInClass) { if (code === 93) kInClass = false; k += 1; continue; }
    if (code === 91) { kInClass = true; k += 1; continue; }
    k += 1;
  }
  return null;
}

export function hasReconcilableSpan(src, lexed) {
  const spans = lexed?.spans;
  const mask = lexed?.codeMask;
  if (!Array.isArray(spans) || typeof mask !== 'string') return false;
  for (let i = 0; i < spans.length; i += 1) {
    const sp = spans[i];
    if (sp.kind === 'line-comment') {
      for (let k = sp.start + 2; k + 1 < sp.end; k += 1) {
        const c = src.charCodeAt(k);
        if (c === 0x0d || c === 0x2028 || c === 0x2029) return true;
      }
    } else if (sp.kind === 'regex') {
      let p = sp.start - 1;
      while (p >= 0 && isWsAt(mask, p)) p -= 1;
      if (p >= 0 && mask.charCodeAt(p) === 125) return true;
    }
  }
  return false;
}
