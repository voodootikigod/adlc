// js-ident-decode.mjs — O(L) JavaScript Unicode identifier escape decoder
// (`\uXXXX` and `\u{H+}`) with zero overhead on lines without `\u`.

import { isWordCharCode } from './js-context-index.mjs';

function isHexCharCode(code) {
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 70)
    || (code >= 97 && code <= 102);
}

function isDigitCode(code) {
  return code >= 48 && code <= 57;
}

function isIdentCharAt(str, idx) {
  if (idx < 0 || idx >= str.length) return false;
  const code = str.charCodeAt(idx);
  return isWordCharCode(code) || (code >= 128 && !/\s/.test(str[idx]));
}

function isDecodedIdentChar(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return isWordCharCode(code) || (code >= 128 && !/\s/.test(ch));
}

/** Parse a JS `\uXXXX` or `\u{H+}` escape at `idx`; returns `{ ch, next }` or `null`. */
export function parseUnicodeEscapeAt(str, idx) {
  if (idx < 0 || idx + 2 >= str.length) return null;
  if (str.charCodeAt(idx) !== 92 || str.charCodeAt(idx + 1) !== 117) return null;

  if (str.charCodeAt(idx + 2) === 123) {
    let j = idx + 3;
    while (j < str.length && isHexCharCode(str.charCodeAt(j))) j += 1;
    if (j === idx + 3 || j >= str.length || str.charCodeAt(j) !== 125) return null;
    let nz = idx + 3;
    while (nz < j - 1 && str.charCodeAt(nz) === 48) nz += 1;
    if (j - nz > 6) return null;
    const cp = Number.parseInt(str.slice(nz, j), 16);
    if (cp > 0x10ffff) return null;
    return { ch: String.fromCodePoint(cp), next: j + 1 };
  }

  if (idx + 6 > str.length) return null;
  for (let k = idx + 2; k < idx + 6; k += 1) {
    if (!isHexCharCode(str.charCodeAt(k))) return null;
  }
  const cp = Number.parseInt(str.slice(idx + 2, idx + 6), 16);
  return { ch: String.fromCharCode(cp), next: idx + 6 };
}

/** True iff `mask[idx]` is the closing `}` of a valid `\u{HEX}` escape sequence. */
export function isUnicodeEscapeIdentEnd(mask, idx) {
  if (idx < 4 || idx >= mask.length || mask.charCodeAt(idx) !== 125) return false;
  let q = idx - 1;
  while (q >= 0 && isHexCharCode(mask.charCodeAt(q))) q -= 1;
  if (q === idx - 1 || q < 2) return false;
  return mask.charCodeAt(q) === 123
    && mask.charCodeAt(q - 1) === 117
    && mask.charCodeAt(q - 2) === 92;
}

/**
 * Single-pass O(L) identifier scanner supporting JS Unicode escapes (`\uXXXX`,
 * `\u{H+}`). Invoke only when `codeLine.includes('\\u')`.
 */
export function scanDecodedIdents(codeLine, targetSet, maxDecodedLen = 16) {
  const hits = [];
  const len = codeLine.length;
  let i = 0;

  while (i < len) {
    const code = codeLine.charCodeAt(i);
    if (isDigitCode(code)) {
      i += 1;
      while (i < len && isIdentCharAt(codeLine, i)) i += 1;
      continue;
    }

    const tokStart = i;
    let decoded = '';
    let tooLong = false;
    let progressed = false;

    while (i < len) {
      if (codeLine.charCodeAt(i) === 92) {
        const esc = parseUnicodeEscapeAt(codeLine, i);
        if (!esc || !isDecodedIdentChar(esc.ch)) break;
        if (!progressed && isDigitCode(esc.ch.charCodeAt(0))) {
          tooLong = true;
        }
        progressed = true;
        if (!tooLong) {
          if (decoded.length + esc.ch.length > maxDecodedLen) tooLong = true;
          else decoded += esc.ch;
        }
        i = esc.next;
        continue;
      }
      if (isIdentCharAt(codeLine, i)) {
        progressed = true;
        if (!tooLong) {
          if (decoded.length + 1 > maxDecodedLen) tooLong = true;
          else decoded += codeLine[i];
        }
        i += 1;
        continue;
      }
      break;
    }

    if (progressed) {
      if (!tooLong && targetSet.has(decoded)) {
        hits.push({ name: decoded, start: tokStart, end: i });
      }
    } else {
      i += 1;
    }
  }
  return hits;
}

function decodeFullIdent(mask, start, endExclusive, maxDecodedLen) {
  let i = start;
  let decoded = '';
  while (i < endExclusive) {
    if (mask.charCodeAt(i) === 92) {
      const esc = parseUnicodeEscapeAt(mask, i);
      if (!esc || !isDecodedIdentChar(esc.ch) || esc.next > endExclusive) return null;
      if (decoded.length + esc.ch.length > maxDecodedLen) return null;
      decoded += esc.ch;
      i = esc.next;
      continue;
    }
    if (isIdentCharAt(mask, i)) {
      if (decoded.length + 1 > maxDecodedLen) return null;
      decoded += mask[i];
      i += 1;
      continue;
    }
    return null;
  }
  if (decoded.length === 0 || isDigitCode(decoded.charCodeAt(0))) return null;
  return decoded;
}

/** Decode the identifier ending at `endIdx` (plain or Unicode-escaped). */
export function prevDecodedIdentAt(mask, endIdx, maxDecodedLen = 16) {
  if (endIdx < 0 || endIdx >= mask.length) return null;
  const endCode = mask.charCodeAt(endIdx);

  if (isWordCharCode(endCode)) {
    let start = endIdx;
    const floor = Math.max(0, endIdx - (maxDecodedLen + 4));
    while (start > floor && isWordCharCode(mask.charCodeAt(start - 1))) start -= 1;
    if (start > 0 && isWordCharCode(mask.charCodeAt(start - 1))) return null;
    const prevCode = start > 0 ? mask.charCodeAt(start - 1) : 0;
    const needsSlow = prevCode === 92
      || prevCode === 125
      || (prevCode >= 128 && !/\s/.test(mask[start - 1]));
    if (!needsSlow) {
      if (isDigitCode(mask.charCodeAt(start))) return null;
      const wordLen = endIdx - start + 1;
      return wordLen <= maxDecodedLen ? { word: mask.slice(start, endIdx + 1), start } : null;
    }
  } else if (!isIdentCharAt(mask, endIdx) && !isUnicodeEscapeIdentEnd(mask, endIdx)) {
    return null;
  }

  let p = endIdx;
  let decodedCount = 0;
  while (p >= 0) {
    const chCode = mask.charCodeAt(p);
    if (chCode === 125) {
      let q = p - 1;
      while (q >= 0 && isHexCharCode(mask.charCodeAt(q))) q -= 1;
      if (q < p - 1 && q >= 2 && mask.charCodeAt(q) === 123
        && mask.charCodeAt(q - 1) === 117 && mask.charCodeAt(q - 2) === 92) {
        decodedCount += 1;
        if (decodedCount > maxDecodedLen) return null;
        p = q - 3;
        continue;
      }
      break;
    }
    if (chCode === 92 && p + 5 <= endIdx && mask.charCodeAt(p + 1) === 117
      && isHexCharCode(mask.charCodeAt(p + 2)) && isHexCharCode(mask.charCodeAt(p + 3))
      && isHexCharCode(mask.charCodeAt(p + 4)) && isHexCharCode(mask.charCodeAt(p + 5))) {
      decodedCount -= 4;
      p -= 1;
      continue;
    }
    if (isIdentCharAt(mask, p)) {
      decodedCount += 1;
      if (decodedCount > maxDecodedLen + 4) return null;
      p -= 1;
      continue;
    }
    break;
  }

  const rawStart = p + 1;
  if (rawStart > endIdx) return null;
  const word = decodeFullIdent(mask, rawStart, endIdx + 1, maxDecodedLen);
  return word ? { word, start: rawStart } : null;
}

/** Decode the identifier starting at `startIdx` (plain or Unicode-escaped). */
export function nextDecodedIdentAt(mask, startIdx, maxDecodedLen = 16) {
  if (startIdx < 0 || startIdx >= mask.length) return null;
  const startCode = mask.charCodeAt(startIdx);
  if (isDigitCode(startCode)) return null;

  if (isWordCharCode(startCode)) {
    let end = startIdx + 1;
    const ceil = Math.min(mask.length, startIdx + maxDecodedLen + 1);
    while (end < ceil && isWordCharCode(mask.charCodeAt(end))) end += 1;
    if (end - startIdx > maxDecodedLen) return null;
    const nextCode = end < mask.length ? mask.charCodeAt(end) : 0;
    const needsSlow = nextCode === 92 || (nextCode >= 128 && !/\s/.test(mask[end]));
    if (!needsSlow) {
      return { word: mask.slice(startIdx, end), end };
    }
  }

  let i = startIdx;
  let decoded = '';
  while (i < mask.length) {
    if (mask.charCodeAt(i) === 92) {
      const esc = parseUnicodeEscapeAt(mask, i);
      if (!esc || !isDecodedIdentChar(esc.ch)) break;
      if (decoded.length + esc.ch.length > maxDecodedLen) return null;
      decoded += esc.ch;
      i = esc.next;
      continue;
    }
    if (isIdentCharAt(mask, i)) {
      if (decoded.length + 1 > maxDecodedLen) return null;
      decoded += mask[i];
      i += 1;
      continue;
    }
    break;
  }

  if (i === startIdx || decoded.length === 0 || isDigitCode(decoded.charCodeAt(0))) {
    return null;
  }
  return { word: decoded, end: i };
}
