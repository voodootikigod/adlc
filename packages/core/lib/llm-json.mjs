// Exact O(N) balanced JSON extraction for LLM responses.
//
// Phase 1 (computeMatchEnds): Models the string-aware forward brace/bracket
// scanner as a deterministic 3-state automaton over (index, state) where
// state 0 = outside string, 1 = inside string, 2 = escaped char inside string.
// Reversing every edge produces 3 vertex-disjoint rooted trees over 3*(N+1)
// nodes. One iterative DFS from roots (N, 0..2) tracks suffix brace/bracket
// balances and records each opener's exact first zero-balance closing index
// in O(N) time (<= 3*(N+1) visits) with zero recursion.
//
// Phase 2 (validateJsonSpan): Iterative memoized RFC 8259 validator. Any nested
// '{'/'[' delegates to its memoized span in O(1); by 2-parity disjointness,
// every character is directly scanned at most once per string-parity track
// across all openers, rejecting invalid spans in strict O(N) time without
// V8 SyntaxError stack-trace allocations.

const SIMPLE_JSON_ESCAPES = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't']);
const DEFAULT_PARSE_ERROR_BUDGET = 64;

function computeMatchEnds(s) {
  const n = s.length;
  let braceOps = 0;
  let brackOps = 0;
  let hasOpener = false;
  for (let i = 0; i < n; i += 1) {
    const ch = s[i];
    if (ch === '{') { braceOps += 1; hasOpener = true; }
    else if (ch === '}') braceOps += 1;
    else if (ch === '[') { brackOps += 1; hasOpener = true; }
    else if (ch === ']') brackOps += 1;
  }
  if (!hasOpener) return null;

  const matchEnd = new Int32Array(n).fill(-1);
  const lastBrace = new Int32Array(braceOps * 2 + 1).fill(-1);
  const lastBrack = new Int32Array(brackOps * 2 + 1).fill(-1);
  const frameState = new Uint8Array(n + 1);
  const prevBrace = new Int32Array(n + 1);
  const prevBrack = new Int32Array(n + 1);
  const deltaBrace = new Int8Array(n + 1);
  const deltaBrack = new Int8Array(n + 1);

  for (let rootState = 0; rootState < 3; rootState += 1) {
    let d = 0;
    let pBrace = braceOps;
    let pBrack = brackOps;
    frameState[0] = rootState;
    deltaBrace[0] = 0;
    deltaBrack[0] = 0;
    prevBrace[0] = lastBrace[pBrace];
    prevBrack[0] = lastBrack[pBrack];
    lastBrace[pBrace] = n;
    lastBrack[pBrack] = n;

    while (d >= 0) {
      const k = n - d;
      const packed = frameState[d];
      const st = packed & 3;
      const phase = packed >> 2;
      let childState = -1;

      if (k > 0) {
        const ch = s[k - 1];
        if (phase === 0) {
          if (st === 0) {
            childState = ch === '"' ? 1 : 0;
            frameState[d] = st | 8;
          } else if (st === 1) {
            if (ch === '\\') {
              childState = 2;
              frameState[d] = st | 8;
            } else {
              childState = ch === '"' ? 0 : 1;
              // Child 2 is (k-1, 2), which can only reach an opener if s[k-2] === '\\'.
              frameState[d] = st | (s[k - 2] === '\\' ? 4 : 8);
            }
          } else {
            if (ch === '\\') childState = 1;
            frameState[d] = st | 8;
          }
        } else if (phase === 1) {
          childState = 2;
          frameState[d] = st | 8;
        }
      }

      if (childState !== -1) {
        d += 1;
        const ck = n - d;
        let db = 0;
        let dk = 0;
        if (childState === 0) {
          const cc = s[ck];
          if (cc === '{') db = 1;
          else if (cc === '}') db = -1;
          else if (cc === '[') dk = 1;
          else if (cc === ']') dk = -1;
        }
        pBrace += db;
        pBrack += dk;
        if (db === 1) {
          const w = lastBrace[pBrace];
          matchEnd[ck] = w === -1 ? -1 : w - 1;
        } else if (dk === 1) {
          const w = lastBrack[pBrack];
          matchEnd[ck] = w === -1 ? -1 : w - 1;
        }
        frameState[d] = childState;
        deltaBrace[d] = db;
        deltaBrack[d] = dk;
        prevBrace[d] = lastBrace[pBrace];
        prevBrack[d] = lastBrack[pBrack];
        lastBrace[pBrace] = ck;
        lastBrack[pBrack] = ck;
      } else {
        lastBrace[pBrace] = prevBrace[d];
        lastBrack[pBrack] = prevBrack[d];
        pBrace -= deltaBrace[d];
        pBrack -= deltaBrack[d];
        d -= 1;
      }
    }
  }
  return matchEnd;
}

function skipJsonWs(s, pos, end) {
  while (pos < end) {
    const ch = s[pos];
    if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') break;
    pos += 1;
  }
  return pos;
}

function isHexDigit(ch) {
  return (ch >= '0' && ch <= '9') || (ch >= 'A' && ch <= 'F') || (ch >= 'a' && ch <= 'f');
}

function scanDigits(s, pos, end) {
  const start = pos;
  while (pos < end && s[pos] >= '0' && s[pos] <= '9') pos += 1;
  return pos > start ? pos : -1;
}

function scanJsonString(s, pos, end) {
  pos += 1;
  while (pos < end) {
    const ch = s[pos];
    if (ch === '"') return pos + 1;
    if (s.charCodeAt(pos) < 32) return -1;
    if (ch === '\\') {
      pos += 1;
      const esc = s[pos];
      if (SIMPLE_JSON_ESCAPES.has(esc)) {
        pos += 1;
      } else if (esc === 'u') {
        if (
          pos + 4 >= end ||
          !isHexDigit(s[pos + 1]) || !isHexDigit(s[pos + 2]) ||
          !isHexDigit(s[pos + 3]) || !isHexDigit(s[pos + 4])
        ) return -1;
        pos += 5;
      } else {
        return -1;
      }
    } else {
      pos += 1;
    }
  }
  return -1;
}

function scanJsonNumber(s, pos, end) {
  if (s[pos] === '-') pos += 1;
  const ch = s[pos];
  if (ch === '0') {
    pos += 1;
    if (pos < end && s[pos] >= '0' && s[pos] <= '9') return -1;
  } else if (ch >= '1' && ch <= '9') {
    pos = scanDigits(s, pos, end);
  } else {
    return -1;
  }
  if (pos < end && s[pos] === '.') {
    pos = scanDigits(s, pos + 1, end);
    if (pos === -1) return -1;
  }
  if (pos < end && (s[pos] === 'e' || s[pos] === 'E')) {
    pos += 1;
    if (pos < end && (s[pos] === '+' || s[pos] === '-')) pos += 1;
    pos = scanDigits(s, pos, end);
    if (pos === -1) return -1;
  }
  return pos;
}

// Frame modes: 0=OBJ_FIRST, 1=OBJ_KEY, 2=OBJ_AFTER, 3=ARR_FIRST, 4=ARR_VAL, 5=ARR_AFTER.
function validateJsonSpan(s, rootStart, matchEnd, validCache, stacks) {
  const cached = validCache[rootStart];
  if (cached !== 0) return cached === 1;

  const { fStart, fEnd, fPos, fMode } = stacks;
  let top = 0;
  fStart[0] = rootStart;
  fEnd[0] = matchEnd[rootStart];
  fPos[0] = skipJsonWs(s, rootStart + 1, matchEnd[rootStart]);
  fMode[0] = s[rootStart] === '{' ? 0 : 3;

  while (top >= 0) {
    const curStart = fStart[top];
    const curEnd = fEnd[top];
    let pos = fPos[top];
    let mode = fMode[top];
    let failed = false;

    if (mode === 0 || mode === 3) {
      if (pos === curEnd) { validCache[curStart] = 1; top -= 1; continue; }
      mode += 1;
    }
    if (mode === 2 || mode === 5) {
      pos = skipJsonWs(s, pos, curEnd);
      if (pos === curEnd) { validCache[curStart] = 1; top -= 1; continue; }
      if (pos < curEnd && s[pos] === ',') {
        fPos[top] = skipJsonWs(s, pos + 1, curEnd);
        fMode[top] = mode - 1;
        continue;
      }
      failed = true;
    } else {
      const afterMode = mode + 1;
      if (mode === 1) {
        if (pos >= curEnd || s[pos] !== '"') failed = true;
        else if ((pos = scanJsonString(s, pos, curEnd)) === -1) failed = true;
        else if ((pos = skipJsonWs(s, pos, curEnd)) >= curEnd || s[pos] !== ':') failed = true;
        else pos = skipJsonWs(s, pos + 1, curEnd);
      }
      if (!failed && pos < curEnd) {
        const ch = s[pos];
        if (ch === '"') {
          pos = scanJsonString(s, pos, curEnd);
          if (pos === -1) failed = true;
          else { fPos[top] = pos; fMode[top] = afterMode; }
        } else if (ch === '{' || ch === '[') {
          const childEnd = matchEnd[pos];
          const cv = childEnd !== -1 && childEnd < curEnd ? validCache[pos] : -1;
          if (cv === -1) failed = true;
          else if (cv === 1) { fPos[top] = childEnd + 1; fMode[top] = afterMode; }
          else {
            fPos[top] = childEnd + 1;
            fMode[top] = afterMode;
            top += 1;
            fStart[top] = pos;
            fEnd[top] = childEnd;
            fPos[top] = skipJsonWs(s, pos + 1, childEnd);
            fMode[top] = ch === '{' ? 0 : 3;
          }
        } else if (ch === 't' && pos + 4 <= curEnd && s.startsWith('true', pos)) {
          fPos[top] = pos + 4; fMode[top] = afterMode;
        } else if (ch === 'f' && pos + 5 <= curEnd && s.startsWith('false', pos)) {
          fPos[top] = pos + 5; fMode[top] = afterMode;
        } else if (ch === 'n' && pos + 4 <= curEnd && s.startsWith('null', pos)) {
          fPos[top] = pos + 4; fMode[top] = afterMode;
        } else if (ch === '-' || (ch >= '0' && ch <= '9')) {
          pos = scanJsonNumber(s, pos, curEnd);
          if (pos === -1) failed = true;
          else { fPos[top] = pos; fMode[top] = afterMode; }
        } else {
          failed = true;
        }
      } else {
        failed = true;
      }
    }
    if (failed) {
      for (let f = 0; f <= top; f += 1) validCache[fStart[f]] = -1;
      return false;
    }
  }
  return true;
}

function scanBalancedJson(cleaned, { needError = false, budget = null } = {}) {
  const matchEnd = computeMatchEnds(cleaned);
  if (!matchEnd) {
    return { ok: false, sawOpener: false, sawUnbalanced: false, lastParseError: null };
  }
  const n = cleaned.length;
  const validCache = new Int8Array(n);
  const stacks = { fStart: [], fEnd: [], fPos: [], fMode: [] };
  let sawUnbalanced = false;
  let lastInvalidStart = -1;
  let lastParseError = null;

  for (let i = 0; i < n; i += 1) {
    const ch = cleaned[i];
    if (ch !== '{' && ch !== '[') continue;
    const end = matchEnd[i];
    if (end === -1) { sawUnbalanced = true; continue; }
    if (!validateJsonSpan(cleaned, i, matchEnd, validCache, stacks)) {
      lastInvalidStart = i;
      continue;
    }
    if (budget && budget.parseErrors <= 0) { lastInvalidStart = i; continue; }
    try {
      return { ok: true, value: JSON.parse(cleaned.slice(i, end + 1)) };
    } catch (err) {
      lastParseError = err;
      lastInvalidStart = i;
      if (budget) budget.parseErrors -= 1;
    }
  }
  if (needError && !sawUnbalanced && !lastParseError && lastInvalidStart !== -1) {
    try {
      JSON.parse(cleaned.slice(lastInvalidStart, matchEnd[lastInvalidStart] + 1));
    } catch (err) {
      lastParseError = err;
    }
  }
  return { ok: false, sawOpener: true, sawUnbalanced, lastParseError };
}

function extractFencedBodies(text) {
  const bodies = [];
  let pos = 0;
  while (pos < text.length) {
    const open = text.indexOf('```', pos);
    if (open === -1) break;
    let bodyStart = open + 3;
    if (text.slice(bodyStart, bodyStart + 4).toLowerCase() === 'json') bodyStart += 4;
    const close = text.indexOf('```', bodyStart);
    if (close === -1) break;
    bodies.push(text.slice(bodyStart, close));
    pos = close + 3;
  }
  return bodies;
}

/**
 * Extract the first JSON value ({...} or [...]) from model output.
 * Prefers fenced code blocks when present, balances braces while respecting
 * strings, and skips non-JSON bracketed prose before a valid JSON value.
 */
export function extractJson(text) {
  if (typeof text !== 'string') throw new Error('extractJson: input is not a string');
  const budget = { parseErrors: DEFAULT_PARSE_ERROR_BUDGET };
  for (const body of extractFencedBodies(text)) {
    const fenced = scanBalancedJson(body, { needError: false, budget });
    if (fenced.ok) return fenced.value;
  }
  const cleaned = text.replace(/```(?:json)?/gi, '');
  const res = scanBalancedJson(cleaned, { needError: true, budget });
  if (res.ok) return res.value;
  if (!res.sawOpener) throw new Error('extractJson: no JSON object or array found');
  if (res.lastParseError && !res.sawUnbalanced) throw res.lastParseError;
  throw new Error('extractJson: unbalanced JSON in model output');
}
