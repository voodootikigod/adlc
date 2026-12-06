// gitattributes-glob.mjs — linear-time 15-bit NFA glob/brace/extglob matcher
// against `.gitattributes` for shell-command trust-root protection.

import { shellTokens } from '@adlc/core';

export const GITATTRIBUTES_PATH_RE = /(^|[/\\])(\.(adlc|booster)([/\\]|$)|\.gitattributes$)/i;
export const GITATTRIBUTES_SHELL_RE = /(^|[\s=;,"'/\\$.()[\]{}])\.gitattributes(?=$|[\s=;,"'/\\$.()[\]{}])/i;

const GITATTR_TARGET = '.gitattributes';
const GITATTR_FULL_MASK = (1 << (GITATTR_TARGET.length + 1)) - 1;
const GITATTR_ACCEPT_BIT = 1 << GITATTR_TARGET.length;
const GITATTR_STEP_LIMIT = 4096;

function matchPosixCharClass(cls, ch) {
  const c = cls.toLowerCase();
  switch (c) {
    case 'alpha': case 'lower': case 'upper': return ch >= 'a' && ch <= 'z';
    case 'alnum': case 'word': return (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || (c === 'word' && ch === '_');
    case 'digit': case 'xdigit': return (ch >= '0' && ch <= '9') || (c === 'xdigit' && ch >= 'a' && ch <= 'f');
    case 'punct': return ch === '.';
    case 'graph': case 'print': case 'ascii': return true;
    default: return false;
  }
}

function parseGlobBracket(pat, start) {
  let i = start + 1;
  let neg = false;
  if (i < pat.length && (pat[i] === '!' || pat[i] === '^')) { neg = true; i += 1; }
  const exactPreds = [];
  const foldPreds = [];
  const first = i;
  while (i < pat.length) {
    if (pat[i] === ']' && i > first) {
      return {
        fn: (ch) => neg
          ? !exactPreds.some((p) => p(ch))
          : (exactPreds.some((p) => p(ch)) || foldPreds.some((p) => p(ch))),
        nextIdx: i + 1,
      };
    }
    if (pat[i] === '[' && pat[i + 1] === ':') {
      const close = pat.indexOf(':]', i + 2);
      if (close > i + 2) {
        const cls = pat.slice(i + 2, close);
        const pred = (ch) => matchPosixCharClass(cls, ch);
        exactPreds.push(pred);
        foldPreds.push(pred);
        i = close + 2;
        continue;
      }
    }
    if (i + 2 < pat.length && pat[i + 1] === '-' && pat[i + 2] !== ']') {
      const lo = pat[i]; const hi = pat[i + 2];
      const loL = lo.toLowerCase(); const hiL = hi.toLowerCase();
      exactPreds.push((ch) => ch >= lo && ch <= hi);
      foldPreds.push((ch) => ch >= loL && ch <= hiL);
      i += 3;
      continue;
    }
    const lit = pat[i];
    const litL = lit.toLowerCase();
    exactPreds.push((ch) => ch === lit);
    foldPreds.push((ch) => ch === litL);
    i += 1;
  }
  return null;
}

function findMatchingGroup(pat, start, openCh, closeCh, respectBrackets = openCh !== '{') {
  let depth = 0;
  let inBracket = false;
  for (let i = start; i < pat.length; i += 1) {
    const c = pat[i];
    if (respectBrackets && inBracket) {
      if (c === '[' && pat[i + 1] === ':') { const cl = pat.indexOf(':]', i + 2); if (cl > 0) { i = cl + 1; continue; } }
      if (c === ']') inBracket = false;
      continue;
    }
    if (respectBrackets && c === '[') { inBracket = true; continue; }
    if (c === openCh) depth += 1;
    else if (c === closeCh) { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

function splitTopLevelGroup(str, sep, respectBrackets = sep !== ',') {
  const parts = [];
  let start = 0; let braceD = 0; let parenD = 0; let inBracket = false;
  for (let i = 0; i < str.length; i += 1) {
    const c = str[i];
    if (respectBrackets && inBracket) {
      if (c === '[' && str[i + 1] === ':') { const cl = str.indexOf(':]', i + 2); if (cl > 0) { i = cl + 1; continue; } }
      if (c === ']') inBracket = false;
      continue;
    }
    if (respectBrackets && c === '[') { inBracket = true; continue; }
    if (c === '{') braceD += 1;
    else if (c === '}') braceD = Math.max(0, braceD - 1);
    else if (c === '(') parenD += 1;
    else if (c === ')') parenD = Math.max(0, parenD - 1);
    else if (c === sep && braceD === 0 && parenD === 0) {
      parts.push(str.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(str.slice(start));
  return parts;
}

function stepGitattrPattern(pat, initMask, depth, memo, budget) {
  if (budget.exhausted) return GITATTR_FULL_MASK;
  if (initMask === 0) return 0;
  if (depth > 8) {
    budget.exhausted = true;
    return GITATTR_FULL_MASK;
  }
  const memoKey = `${pat}\0${initMask}`;
  const cached = memo.get(memoKey);
  if (cached !== undefined) return cached;
  if (++budget.steps > budget.limit) {
    budget.exhausted = true;
    return GITATTR_FULL_MASK;
  }
  let mask = initMask;
  for (let i = 0; i < pat.length && mask !== 0 && !budget.exhausted; ) {
    if (++budget.steps > budget.limit) {
      budget.exhausted = true;
      return GITATTR_FULL_MASK;
    }
    const ch = pat[i];
    if ((ch === '@' || ch === '?' || ch === '+' || ch === '*' || ch === '!') && pat[i + 1] === '(') {
      const close = findMatchingGroup(pat, i + 1, '(', ')', true);
      if (close > i + 1) {
        const alts = [...new Set(splitTopLevelGroup(pat.slice(i + 2, close), '|', true))];
        const stepUnion = (m) => {
          let acc = 0;
          for (const a of alts) {
            if (++budget.steps > budget.limit) { budget.exhausted = true; return GITATTR_FULL_MASK; }
            acc |= stepGitattrPattern(a, m, depth + 1, memo, budget);
            if (budget.exhausted) return GITATTR_FULL_MASK;
          }
          return acc;
        };
        if (ch === '@') {
          mask = stepUnion(mask);
          if (budget.exhausted) return GITATTR_FULL_MASK;
        } else if (ch === '?') {
          mask |= stepUnion(mask);
          if (budget.exhausted) return GITATTR_FULL_MASK;
        } else if (ch === '+' || ch === '*') {
          let total = ch === '*' ? mask : 0;
          let frontier = stepUnion(mask);
          if (budget.exhausted) return GITATTR_FULL_MASK;
          total |= frontier;
          while (frontier !== 0 && !budget.exhausted) {
            const nxt = stepUnion(frontier) & ~total;
            if (budget.exhausted) return GITATTR_FULL_MASK;
            total |= nxt;
            frontier = nxt;
          }
          mask = total;
        } else {
          let next = 0;
          for (let pos = 0; pos <= GITATTR_TARGET.length && !budget.exhausted; pos += 1) {
            if ((mask & (1 << pos)) === 0) continue;
            const matched = stepUnion(1 << pos);
            if (budget.exhausted) return GITATTR_FULL_MASK;
            for (let end = pos; end <= GITATTR_TARGET.length; end += 1) {
              if ((matched & (1 << end)) === 0) next |= (1 << end);
            }
          }
          mask = next;
        }
        i = close + 1;
        continue;
      }
    }
    if (ch === '{') {
      const close = findMatchingGroup(pat, i, '{', '}', false);
      if (close > i) {
        const inner = pat.slice(i + 1, close);
        const alts = splitTopLevelGroup(inner, ',', false);
        if (alts.length > 1) {
          let next = 0;
          for (const a of new Set(alts)) {
            if (++budget.steps > budget.limit) { budget.exhausted = true; return GITATTR_FULL_MASK; }
            next |= stepGitattrPattern(a, mask, depth + 1, memo, budget);
            if (budget.exhausted) return GITATTR_FULL_MASK;
          }
          mask = next;
          i = close + 1;
          continue;
        }
        const rm = /^([A-Za-z])\.\.([A-Za-z])(?:\.\.([+-]?\d+))?$/.exec(inner);
        if (rm) {
          const a = rm[1].charCodeAt(0);
          const b = rm[2].charCodeAt(0);
          const rawStep = rm[3] !== undefined ? Math.abs(parseInt(rm[3], 10)) : 1;
          const stepMag = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : 1;
          const step = a <= b ? stepMag : -stepMag;
          const chars = new Set();
          for (let c = a; step > 0 ? c <= b : c >= b; c += step) {
            chars.add(String.fromCharCode(c).toLowerCase());
          }
          let next = 0;
          for (let pos = 0; pos < GITATTR_TARGET.length; pos += 1) {
            if ((mask & (1 << pos)) !== 0 && chars.has(GITATTR_TARGET[pos])) next |= (1 << (pos + 1));
          }
          mask = next;
          i = close + 1;
          continue;
        }
      }
    }
    if (ch === '*') {
      const lsb = mask & -mask;
      mask = (GITATTR_FULL_MASK + 1 - lsb) & GITATTR_FULL_MASK;
      i += 1;
      continue;
    }
    if (ch === '?') {
      mask = (mask << 1) & GITATTR_FULL_MASK;
      i += 1;
      continue;
    }
    if (ch === '[') {
      const parsed = parseGlobBracket(pat, i);
      if (parsed) {
        let next = 0;
        for (let pos = 0; pos < GITATTR_TARGET.length; pos += 1) {
          if ((mask & (1 << pos)) !== 0 && parsed.fn(GITATTR_TARGET[pos])) next |= (1 << (pos + 1));
        }
        mask = next;
        i = parsed.nextIdx;
        continue;
      }
    }
    const chL = ch.toLowerCase();
    let next = 0;
    for (let pos = 0; pos < GITATTR_TARGET.length; pos += 1) {
      if ((mask & (1 << pos)) !== 0 && GITATTR_TARGET[pos] === chL) next |= (1 << (pos + 1));
    }
    mask = next;
    i += 1;
  }
  if (budget.exhausted) return GITATTR_FULL_MASK;
  memo.set(memoKey, mask);
  return mask;
}

function hasExplicitDotAnchor(normBase) {
  return (
    normBase.startsWith('.') ||
    /[{,(|]\./.test(normBase) ||
    /^\[\.\]|\[:punct:\]/.test(normBase) ||
    (normBase.startsWith('{') && /[{,],|,[}]/.test(normBase) && normBase.includes('.')) ||
    ((/^[?*!]\(/.test(normBase) || (/^[@+]\(/.test(normBase) && /(\(\||\|\||\|\))/.test(normBase))) && normBase.includes('.'))
  );
}

function isGitattributesGlobBasename(rawBase) {
  if (!rawBase) return false;
  const normBase = rawBase.replace(/\*+/g, '*');
  if (!/[*?[\]{}@+!]/.test(normBase)) return normBase.toLowerCase() === GITATTR_TARGET;
  if (!hasExplicitDotAnchor(normBase) || /^\.[*?]+$/.test(normBase)) return false;
  if (normBase.length > 256) return true;
  const budget = { steps: 0, limit: GITATTR_STEP_LIMIT, exhausted: false };
  const mask = stepGitattrPattern(normBase, 1, 0, new Map(), budget);
  return budget.exhausted || (mask & GITATTR_ACCEPT_BIT) !== 0;
}

function splitRawShellWords(cmd) {
  const out = [];
  let cur = '';
  let parenDepth = 0;
  for (let i = 0; i < cmd.length; i += 1) {
    const c = cmd[i];
    if (c === '(') { parenDepth += 1; cur += c; continue; }
    if (c === ')') { parenDepth = Math.max(0, parenDepth - 1); cur += c; continue; }
    if (/\s/.test(c) || c === ';' || c === '&' || ((c === '|' || c === '<' || c === '>') && parenDepth === 0)) {
      if (cur) { out.push(cur); cur = ''; }
      continue;
    }
    cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

function lastTopLevelSlash(str) {
  let braceD = 0;
  let last = -1;
  for (let i = 0; i < str.length; i += 1) {
    const c = str[i];
    if (c === '{') braceD += 1;
    else if (c === '}') braceD = Math.max(0, braceD - 1);
    else if ((c === '/' || c === '\\') && braceD === 0) last = i;
  }
  return last;
}

function extractBasenameCandidates(cand) {
  const sl0 = lastTopLevelSlash(cand);
  const tail0 = sl0 >= 0 ? cand.slice(sl0 + 1) : cand;
  if (!tail0.includes('{') || (!tail0.includes('/') && !tail0.includes('\\'))) {
    return { bases: [tail0], overflow: false };
  }
  const bases = [];
  const queue = [{ s: tail0, d: 0 }];
  let overflow = false;
  while (queue.length > 0) {
    const { s, d } = queue.shift();
    const sl = lastTopLevelSlash(s);
    const t = sl >= 0 ? s.slice(sl + 1) : s;
    if (!t.includes('{') || (!t.includes('/') && !t.includes('\\'))) {
      bases.push(t);
      continue;
    }
    let expanded = false;
    for (let open = t.indexOf('{'); open >= 0; open = t.indexOf('{', open + 1)) {
      const close = findMatchingGroup(t, open, '{', '}', false);
      if (close <= open) continue;
      const inner = t.slice(open + 1, close);
      if (!inner.includes('/') && !inner.includes('\\')) continue;
      const alts = [...new Set(splitTopLevelGroup(inner, ',', false))];
      if (alts.length <= 1) continue;
      if (d >= 4 || bases.length + queue.length + alts.length > 64) {
        overflow = true;
        break;
      }
      const pre = t.slice(0, open);
      const post = t.slice(close + 1);
      for (const alt of alts) queue.push({ s: `${pre}${alt}${post}`, d: d + 1 });
      expanded = true;
      break;
    }
    if (overflow) break;
    if (!expanded) {
      const idx = Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\'));
      bases.push(idx >= 0 ? t.slice(idx + 1) : t);
    }
  }
  return { bases, overflow };
}

/**
 * Quote-, backslash-, and glob/brace/extglob-aware `.gitattributes` detection for
 * shell commands (catches `.git""attributes`, `.git?ttributes`, `.git*tributes`,
 * `.git[a-b]ttributes`, `.git{a,b}ttributes`, `.git@(a|b)ttributes`).
 */
export function hasGitattributesShellAccess(cmd) {
  if (typeof cmd !== 'string' || !cmd) return false;
  if (GITATTRIBUTES_SHELL_RE.test(cmd)) return true;
  const norm = cmd.replace(/\\/g, '/');
  if (GITATTRIBUTES_SHELL_RE.test(norm)) return true;
  const unescaped = cmd.replace(/\\(.)/g, '$1').replace(/["'`]/g, '');
  if (GITATTRIBUTES_SHELL_RE.test(unescaped)) return true;
  const deobf = norm.replace(/[[\]{}()\\*?`"'$]/g, '');
  if (GITATTRIBUTES_SHELL_RE.test(deobf)) return true;

  const cands = new Set();
  const addWord = (w) => {
    if (typeof w !== 'string' || !w) return;
    const stripped = w.replace(/^[0-9]*[<>]+/, '').replace(/["']/g, '');
    if (!stripped) return;
    cands.add(stripped);
    if (stripped.includes('\\')) cands.add(stripped.replace(/\\(.)/g, '$1'));
    const eq = stripped.indexOf('=');
    if (eq > 0 && eq < stripped.length - 1) {
      const rhs = stripped.slice(eq + 1);
      cands.add(rhs);
      if (rhs.includes('\\')) cands.add(rhs.replace(/\\(.)/g, '$1'));
    }
  };
  for (const tok of shellTokens(cmd)) addWord(tok);
  for (const rawWord of splitRawShellWords(cmd)) addWord(rawWord);

  const seenBases = new Set();
  for (const cand of cands) {
    if (/(^|[/\\])\.gitattributes$/i.test(cand)) return true;
    const { bases, overflow } = extractBasenameCandidates(cand);
    if (overflow && (cand.includes('.') || cand.includes('[:punct:]'))) return true;
    for (const base of bases) {
      if (seenBases.has(base)) continue;
      seenBases.add(base);
      if (isGitattributesGlobBasename(base)) return true;
    }
  }
  return false;
}
