// Structural mutation operators: drops non-tuning call-site option keys.

import { scanJsLexemes } from './js-lexer.mjs';
import { isTuningIdentifier } from './mutate-tuning.mjs';

const EXEMPT_KEYS = new Set(['encoding', 'recursive', 'force']);

const NON_CALL_KEYWORDS = new Set([
  'if', 'while', 'for', 'switch', 'catch', 'with', 'function',
  'return', 'throw', 'typeof', 'void', 'delete', 'yield', 'default', 'case', 'new',
]);

function isWs(ch) {
  return ch === ' ' || ch === '\t' || /\s/.test(ch);
}

function isIdentCharCode(c) {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 36;
}

function isIdentStartCode(c) {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function trailingWordBefore(str, endExclusive) {
  let end = endExclusive - 1;
  while (end >= 0 && isWs(str[end])) end -= 1;
  if (end < 0) return { endIdx: -1, endChar: '', word: '' };
  const endChar = str[end];
  if (!isIdentCharCode(endChar.charCodeAt(0))) return { endIdx: end, endChar, word: '' };
  let start = end;
  while (start > 0 && isIdentCharCode(str.charCodeAt(start - 1))) start -= 1;
  if (!isIdentStartCode(str.charCodeAt(start))) return { endIdx: end, endChar, word: '' };
  return { endIdx: end, endChar, word: str.slice(start, end + 1) };
}

function extractSimplePropKey(commentFree, pStart, keyEnd) {
  let ks = pStart;
  while (ks < keyEnd && isWs(commentFree[ks])) ks += 1;
  let ke = keyEnd;
  while (ke > ks && isWs(commentFree[ke - 1])) ke -= 1;
  if (ks >= ke) return '';
  const first = commentFree[ks];
  if (first === "'" || first === '"' || first === '`') {
    if (ke - ks < 3 || commentFree[ke - 1] !== first) return '';
    ks += 1;
    ke -= 1;
    while (ks < ke && isWs(commentFree[ks])) ks += 1;
    while (ke > ks && isWs(commentFree[ke - 1])) ke -= 1;
    if (ks >= ke) return '';
  }
  if (!isIdentStartCode(commentFree.charCodeAt(ks))) return '';
  for (let i = ks + 1; i < ke; i += 1) {
    if (!isIdentCharCode(commentFree.charCodeAt(i))) return '';
  }
  return commentFree.slice(ks, ke);
}

export function dropObjectArgKey(line, ctx) {
  if (typeof line !== 'string') return null;
  if (line.includes('\n') || line.includes('\r')) return null;

  const scan = (!ctx?.codeMask || !ctx?.commentFreeMask) ? scanJsLexemes(line) : null;
  const masked = ctx?.codeMask ?? scan.codeMask;
  const commentFree = ctx?.commentFreeMask ?? scan.commentFreeMask;
  if (masked.includes('...')) return null;

  const len = masked.length;
  const matchIdx = new Int32Array(len);
  matchIdx.fill(-1);
  const stack = [];
  const candidates = [];

  for (let i = 0; i < len; i += 1) {
    const ch = masked[i];
    if (ch === '(' || ch === '[' || ch === '{') {
      const top = stack.length > 0 ? stack[stack.length - 1] : null;
      const frame = { ch, idx: i, enclosingParen: ch === '{' && top?.ch === '(' ? top.idx : -1, commas: ch === '{' ? [] : null, closeBrace: -1 };
      stack.push(frame);
      if (ch === '{' && frame.enclosingParen !== -1) candidates.push(frame);
    } else if (ch === ')' || ch === ']' || ch === '}') {
      const want = ch === ')' ? '(' : (ch === ']' ? '[' : '{');
      if (stack.length === 0 || stack[stack.length - 1].ch !== want) return null;
      const frame = stack.pop();
      matchIdx[frame.idx] = i;
      matchIdx[i] = frame.idx;
      if (ch === '}') frame.closeBrace = i;
    } else if (ch === ',' && stack.length > 0 && stack[stack.length - 1].ch === '{') {
      stack[stack.length - 1].commas.push(i);
    }
  }
  if (stack.length !== 0) return null;

  if (/\b(?:const|let|var)\s*\{/.test(masked)) return null;
  if (/}\s*=/.test(masked)) return null;
  if (/\b(?:import|export|function)\b/.test(masked)) return null;
  if (/=>/.test(masked)) return null;

  const callParenCache = new Map();
  const isCallParen = (parenIdx) => {
    if (callParenCache.has(parenIdx)) return callParenCache.get(parenIdx);
    const before = trailingWordBefore(masked, parenIdx);
    let ok = false;
    if (before.endIdx >= 0) {
      if (before.word) {
        ok = !NON_CALL_KEYWORDS.has(before.word);
      } else if (before.endChar === ']') {
        ok = true;
      } else if (before.endChar === ')') {
        const matchingP = matchIdx[before.endIdx];
        if (matchingP > 0) {
          const prior = trailingWordBefore(masked, matchingP);
          ok = !(prior.word && NON_CALL_KEYWORDS.has(prior.word));
        } else {
          ok = true;
        }
      }
    }
    callParenCache.set(parenIdx, ok);
    return ok;
  };

  for (let c = 0; c < candidates.length; c += 1) {
    const { idx: openBrace, closeBrace, enclosingParen, commas } = candidates[c];
    if (closeBrace === -1 || commas.length === 0) continue;
    if (!isCallParen(enclosingParen)) continue;

    const props = [];
    let segStart = openBrace + 1;
    for (let ci = 0; ci <= commas.length; ci += 1) {
      const segEnd = ci < commas.length ? commas[ci] : closeBrace;
      let pStart = segStart;
      while (pStart < segEnd && isWs(line[pStart])) pStart += 1;
      let pEnd = segEnd;
      while (pEnd > pStart && isWs(line[pEnd - 1])) pEnd -= 1;
      let hasCodeChar = false;
      for (let m = pStart; m < pEnd; m += 1) {
        if (!isWs(masked[m])) { hasCodeChar = true; break; }
      }
      if (pStart < pEnd && hasCodeChar) {
        let colonIdx = -1;
        for (let m = pStart; m < pEnd; m += 1) {
          const ch = masked[m];
          if (ch === '(' || ch === '{' || ch === '[') {
            const jump = matchIdx[m];
            if (jump > m && jump < pEnd) m = jump;
          } else if (ch === ':') {
            colonIdx = m;
            break;
          }
        }
        const keyEnd = colonIdx !== -1 ? colonIdx : pEnd;
        const key = extractSimplePropKey(commentFree, pStart, keyEnd);
        props.push({ start: pStart, end: pEnd, key });
      }
      segStart = segEnd + 1;
    }

    if (props.length < 2) continue;

    const nonExemptIndices = [];
    for (let pIdx = 0; pIdx < props.length; pIdx += 1) {
      const k = props[pIdx].key;
      if (!k || (!EXEMPT_KEYS.has(k) && !isTuningIdentifier(k))) nonExemptIndices.push(pIdx);
    }

    if (nonExemptIndices.length < 1) continue;

    const dropIdx = nonExemptIndices[nonExemptIndices.length - 1];
    return `${line.slice(0, openBrace + 1)} ${props.filter((_, idx) => idx !== dropIdx).map((p) => line.slice(p.start, p.end).trim()).join(', ')} ${line.slice(closeBrace)}`;
  }

  return null;
}

export const STRUCTURAL_FALLBACK_OPERATORS = Object.freeze([
  Object.freeze({
    name: 'object-arg-key-drop',
    apply: dropObjectArgKey,
  }),
]);
