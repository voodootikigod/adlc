// gitattributes-glob.mjs — linear-time 15-bit NFA glob/brace/extglob matcher
// against `.gitattributes` for shell-command trust-root protection.

import { shellTokens } from '@adlc/core';

export const GITATTRIBUTES_PATH_RE = /(^|[/\\])(\.(adlc|booster)([/\\]|$)|\.gitattributes$)/i;
export const GITATTRIBUTES_SHELL_RE = /(^|[\s=;,"'/\\$.()[\]])\.gitattributes(?=$|[\s=;,"'/\\$.()[\]])/i;

const GITATTR_TARGET = '.gitattributes';
const GITATTR_FULL_MASK = (1 << (GITATTR_TARGET.length + 1)) - 1;
const GITATTR_ACCEPT_BIT = 1 << GITATTR_TARGET.length;

function matchPosixCharClass(cls, ch) {
  switch (cls) {
    case 'alpha': case 'lower': case 'upper': return ch >= 'a' && ch <= 'z';
    case 'alnum': case 'word': return (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || (cls === 'word' && ch === '_');
    case 'digit': case 'xdigit': return (ch >= '0' && ch <= '9') || (cls === 'xdigit' && ch >= 'a' && ch <= 'f');
    case 'punct': return ch === '.';
    case 'graph': case 'print': case 'ascii': return true;
    default: return false;
  }
}

function parseGlobBracket(pat, start) {
  let i = start + 1;
  let neg = false;
  if (i < pat.length && (pat[i] === '!' || pat[i] === '^')) { neg = true; i += 1; }
  const preds = [];
  const first = i;
  while (i < pat.length) {
    if (pat[i] === ']' && i > first) {
      return { fn: (ch) => { const hit = preds.some((p) => p(ch)); return neg ? !hit : hit; }, nextIdx: i + 1 };
    }
    if (pat[i] === '[' && pat[i + 1] === ':') {
      const close = pat.indexOf(':]', i + 2);
      if (close > i + 2) {
        const cls = pat.slice(i + 2, close);
        preds.push((ch) => matchPosixCharClass(cls, ch));
        i = close + 2;
        continue;
      }
    }
    if (i + 2 < pat.length && pat[i + 1] === '-' && pat[i + 2] !== ']') {
      const lo = pat[i]; const hi = pat[i + 2];
      preds.push((ch) => ch >= lo && ch <= hi);
      i += 3;
      continue;
    }
    const lit = pat[i];
    preds.push((ch) => ch === lit);
    i += 1;
  }
  return null;
}

function findMatchingGroup(pat, start, openCh, closeCh) {
  let depth = 0;
  let inBracket = false;
  for (let i = start; i < pat.length; i += 1) {
    const c = pat[i];
    if (inBracket) {
      if (c === '[' && pat[i + 1] === ':') { const cl = pat.indexOf(':]', i + 2); if (cl > 0) { i = cl + 1; continue; } }
      if (c === ']') inBracket = false;
      continue;
    }
    if (c === '[') { inBracket = true; continue; }
    if (c === openCh) depth += 1;
    else if (c === closeCh) { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

function splitTopLevelGroup(str, sep) {
  const parts = [];
  let start = 0; let braceD = 0; let parenD = 0; let inBracket = false;
  for (let i = 0; i < str.length; i += 1) {
    const c = str[i];
    if (inBracket) {
      if (c === '[' && str[i + 1] === ':') { const cl = str.indexOf(':]', i + 2); if (cl > 0) { i = cl + 1; continue; } }
      if (c === ']') inBracket = false;
      continue;
    }
    if (c === '[') { inBracket = true; continue; }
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

function stepGitattrPattern(pat, initMask, depth = 0) {
  if (depth > 8 || initMask === 0) return 0;
  let mask = initMask;
  for (let i = 0; i < pat.length && mask !== 0; ) {
    const ch = pat[i];
    if ((ch === '@' || ch === '?' || ch === '+' || ch === '*' || ch === '!') && pat[i + 1] === '(') {
      const close = findMatchingGroup(pat, i + 1, '(', ')');
      if (close > i + 1) {
        const alts = splitTopLevelGroup(pat.slice(i + 2, close), '|');
        const stepUnion = (m) => { let acc = 0; for (const a of alts) acc |= stepGitattrPattern(a, m, depth + 1); return acc; };
        if (ch === '@') mask = stepUnion(mask);
        else if (ch === '?') mask |= stepUnion(mask);
        else if (ch === '+' || ch === '*') {
          let total = ch === '*' ? mask : 0;
          let frontier = stepUnion(mask);
          total |= frontier;
          while (frontier !== 0) {
            const nxt = stepUnion(frontier) & ~total;
            total |= nxt;
            frontier = nxt;
          }
          mask = total;
        } else {
          let next = 0;
          for (let pos = 0; pos <= GITATTR_TARGET.length; pos += 1) {
            if ((mask & (1 << pos)) === 0) continue;
            const matched = stepUnion(1 << pos);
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
      const close = findMatchingGroup(pat, i, '{', '}');
      if (close > i) {
        const inner = pat.slice(i + 1, close);
        const alts = splitTopLevelGroup(inner, ',');
        let expanded = alts.length > 1 ? alts : null;
        if (!expanded) {
          const rm = /^([a-z])\.\.([a-z])$/.exec(inner);
          if (rm) {
            const a = rm[1].charCodeAt(0); const b = rm[2].charCodeAt(0);
            const step = a <= b ? 1 : -1;
            expanded = [];
            for (let c = a; step > 0 ? c <= b : c >= b; c += step) expanded.push(String.fromCharCode(c));
          }
        }
        if (expanded) {
          let next = 0;
          for (const a of expanded) next |= stepGitattrPattern(a, mask, depth + 1);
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
    let next = 0;
    for (let pos = 0; pos < GITATTR_TARGET.length; pos += 1) {
      if ((mask & (1 << pos)) !== 0 && GITATTR_TARGET[pos] === ch) next |= (1 << (pos + 1));
    }
    mask = next;
    i += 1;
  }
  return mask;
}

function isGitattributesGlobBasename(rawBase) {
  const base = rawBase.toLowerCase();
  if (!base || base.length > 256) return false;
  if (!/[*?[\]{}@+!]/.test(base)) return base === GITATTR_TARGET;
  const startsWithDot = base.startsWith('.') || (base.startsWith('{') && /[{,]\./.test(base));
  if (!startsWithDot || /^\.[*?]+$/.test(base)) return false;
  return (stepGitattrPattern(base, 1) & GITATTR_ACCEPT_BIT) !== 0;
}

function splitRawShellWords(cmd) {
  const out = [];
  let cur = '';
  let parenDepth = 0;
  for (let i = 0; i < cmd.length; i += 1) {
    const c = cmd[i];
    if (c === '(') { parenDepth += 1; cur += c; continue; }
    if (c === ')') { parenDepth = Math.max(0, parenDepth - 1); cur += c; continue; }
    if (/\s/.test(c) || c === ';' || c === '&' || (c === '|' && parenDepth === 0)) {
      if (cur) { out.push(cur); cur = ''; }
      continue;
    }
    cur += c;
  }
  if (cur) out.push(cur);
  return out;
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

  for (const cand of cands) {
    if (/(^|[/\\])\.gitattributes$/i.test(cand)) return true;
    const slash = Math.max(cand.lastIndexOf('/'), cand.lastIndexOf('\\'));
    const base = slash >= 0 ? cand.slice(slash + 1) : cand;
    if (isGitattributesGlobBasename(base)) return true;
  }
  return false;
}
