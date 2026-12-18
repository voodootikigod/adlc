// js-string-decode.mjs — O(N) JS string/template literal unescaper and
// single-pass suppression-literal indexing for lexical suppression detection.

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
 * (`'...'`, `"..."`, `` `...` ``) into its runtime string value in O(N) time.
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
  if (!inner.includes('\\') && (!isTemplate || !inner.includes('\r'))) {
    return inner;
  }

  const parts = [];
  let segStart = 0;
  let i = 0;
  while (i < inner.length) {
    const ch = inner[i];
    if (ch !== '\\') {
      if (isTemplate && ch === '\r') {
        if (i > segStart) parts.push(inner.slice(segStart, i));
        parts.push('\n');
        i += inner[i + 1] === '\n' ? 2 : 1;
        segStart = i;
      } else {
        i += 1;
      }
      continue;
    }

    if (i > segStart) parts.push(inner.slice(segStart, i));
    const next = inner[i + 1];
    if (next === undefined) return null;
    if (next === '\r') {
      i += inner[i + 2] === '\n' ? 3 : 2;
      segStart = i;
      continue;
    }
    if (next === '\n' || next === '\u2028' || next === '\u2029') {
      i += 2;
      segStart = i;
      continue;
    }
    if (next === 'x') {
      const hex = inner.slice(i + 2, i + 4);
      if (hex.length !== 2 || !HEX_RE.test(hex)) return null;
      parts.push(String.fromCharCode(Number.parseInt(hex, 16)));
      i += 4;
      segStart = i;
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
        parts.push(String.fromCodePoint(cp));
        i = close + 1;
        segStart = i;
        continue;
      }
      const hex = inner.slice(i + 2, i + 6);
      if (hex.length !== 4 || !HEX_RE.test(hex)) return null;
      parts.push(String.fromCharCode(Number.parseInt(hex, 16)));
      i += 6;
      segStart = i;
      continue;
    }
    if (Object.hasOwn(SIMPLE_ESCAPES, next)) {
      parts.push(SIMPLE_ESCAPES[next]);
      i += 2;
      segStart = i;
      continue;
    }
    if (next >= '0' && next <= '7') {
      if (isTemplate) {
        if (next === '0' && !(inner[i + 2] >= '0' && inner[i + 2] <= '9')) {
          parts.push('\0');
          i += 2;
          segStart = i;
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
      parts.push(String.fromCharCode(Number.parseInt(oct, 8)));
      i += 1 + oct.length;
      segStart = i;
      continue;
    }
    parts.push(next);
    i += 2;
    segStart = i;
  }
  if (segStart < inner.length) parts.push(inner.slice(segStart));
  return parts.join('');
}

function isStaticLiteralSpan(span) {
  if (!span || typeof span.text !== 'string') return false;
  if (span.kind === 'string') return true;
  return span.kind === 'template'
    && span.text.length >= 2
    && span.text[0] === '`'
    && span.text[span.text.length - 1] === '`';
}

const keyBoundsCache = new WeakMap();

function getKeyLengthBounds(optionKeys) {
  let bounds = keyBoundsCache.get(optionKeys);
  if (!bounds) {
    let minLen = Infinity;
    let maxLen = 0;
    for (const k of optionKeys) {
      if (k.length < minLen) minLen = k.length;
      if (k.length > maxLen) maxLen = k.length;
    }
    bounds = { minLen, maxLen };
    keyBoundsCache.set(optionKeys, bounds);
  }
  return bounds;
}

/** Decode a static literal span iff it matches one of `optionKeys`. */
export function decodeSuppressionLiteral(span, optionKeys) {
  if (!isStaticLiteralSpan(span)) return null;
  if (!span.text.includes('\\')) {
    const innerLen = span.text.length - 2;
    const { minLen, maxLen } = getKeyLengthBounds(optionKeys);
    if (innerLen < minLen || innerLen > maxLen) return null;
    const inner = span.text.slice(1, -1);
    return optionKeys.has(inner) ? inner : null;
  }
  const decoded = decodeJsLiteral(span.text);
  return decoded && optionKeys.has(decoded) ? decoded : null;
}

/**
 * Decode each static literal span ONCE per file and attach only spans matching
 * `optionKeys`, preventing quadratic re-decoding on large multi-line templates.
 * Returns `{ byLine, byEnd }` sharing the same cached entry objects.
 */
export function indexSuppressionLiterals(spans, optionKeys) {
  const byLine = new Map();
  const byEnd = new Map();
  for (const span of spans) {
    const decoded = decodeSuppressionLiteral(span, optionKeys);
    if (!decoded) continue;
    const entry = { span, decoded, cachedMatch: undefined };
    if (typeof span.end === 'number' && span.end > 0) {
      byEnd.set(span.end - 1, entry);
    }
    const endLine = span.endLine ?? span.startLine;
    for (let line = span.startLine; line <= endLine; line += 1) {
      let list = byLine.get(line);
      if (!list) {
        list = [];
        byLine.set(line, list);
      }
      list.push(entry);
    }
  }
  return { byLine, byEnd };
}
