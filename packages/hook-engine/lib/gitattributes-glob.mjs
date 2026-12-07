// gitattributes-glob.mjs — linear-time bitmask NFA glob/brace/extglob matcher
// against `.gitattributes` and dot-anchored trust-root segments for shell guards.

import { shellTokens } from '@adlc/core';
import {
  decodeBashAnsiCQuotes,
  expandSlashBraces,
  findMatchingGroup,
  hasExpandableBrace,
  lastTopLevelSlash,
  splitRawShellWords,
  splitTopLevelGroup,
} from './bash-shell-decode.mjs';

export const GITATTRIBUTES_PATH_RE = /(^|[/\\])(\.(adlc|booster)([/\\]|$)|\.gitattributes$)/i;
export const GITATTRIBUTES_SHELL_RE = /(^|[\s=;,"'/\\$.()[\]{}])\.gitattributes(?=$|[\s=;,"'/\\$.()[\]{}])/i;

const GITATTR_TARGET = '.gitattributes';
const TRUST_ROOT_GLOB_TARGETS = [
  '.adlc', '.booster', '.master-key', '.auth-key',
  '.adlc-secrets', '.adlc-runtime-secrets', '.session-secret',
  '.store.json', '.env.local',
];
const GITATTR_STEP_LIMIT = 4096;
const BARE_DOT_WILDCARDS = new Set(['.*', '.?', '.?*', '.??*']);
const isSimpleBareDotListOrEcho = (cmd) =>
  /^\s*(?:ls|echo|printf)\s/.test(cmd) && !/[\r\n;&|<>$`(){}\\~]/.test(cmd);

function hasUnquotedBareDotWord(cmd) {
  let inS = false; let inD = false; let text = ''; let unqGlob = false;
  const check = () => {
    if (!text || !unqGlob) return false;
    const stripped = text.replace(/^[0-9]*[<>]+/, '');
    const norm = stripped.replace(/\*+/g, '*');
    if (BARE_DOT_WILDCARDS.has(norm)) return true;
    const eq = stripped.indexOf('=');
    return eq > 0 && BARE_DOT_WILDCARDS.has(stripped.slice(eq + 1).replace(/\*+/g, '*'));
  };
  for (let i = 0; i < cmd.length; i += 1) {
    const c = cmd[i];
    if (!inS && !inD && c === '$' && cmd[i + 1] === "'") { inS = true; i += 1; continue; }
    if (!inS && c === '\\' && i + 1 < cmd.length) { text += cmd[i + 1]; i += 1; continue; }
    if (inS) { if (c === "'") inS = false; else text += c; continue; }
    if (inD) { if (c === '"') inD = false; else text += c; continue; }
    if (c === "'") { inS = true; continue; }
    if (c === '"') { inD = true; continue; }
    if (/\s|[;&|<>]/.test(c)) { if (check()) return true; text = ''; unqGlob = false; continue; }
    if (c === '*' || c === '?') unqGlob = true;
    text += c;
  }
  return check();
}

function parseGlobBracket(pat, start) {
  let i = start + 1;
  let neg = false;
  if (i < pat.length && (pat[i] === '!' || pat[i] === '^')) { neg = true; i += 1; }
  const exactPreds = [];
  const foldPreds = [];
  const first = i;
  let exotic = false;
  while (i < pat.length) {
    if (pat[i] === ']' && i > first) {
      const inner = pat.slice(first, i);
      if (inner.includes('{') && hasExpandableBrace(pat.slice(first))) {
        return hasExpandableBrace(inner)
          ? { fn: () => true, nextIdx: i + 1 }
          : { failClosed: true, nextIdx: i + 1 };
      }
      if (exotic) return { fn: () => true, nextIdx: i + 1 };
      return {
        fn: (ch) => neg
          ? !exactPreds.some((p) => p(ch))
          : (exactPreds.some((p) => p(ch)) || foldPreds.some((p) => p(ch))),
        nextIdx: i + 1,
      };
    }
    const d = pat[i + 1];
    if (pat[i] === '[' && (d === ':' || d === '=' || d === '.')) {
      const close = pat.indexOf(`${d}]`, i + 2);
      if (close > i + 2) {
        exotic = true;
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

function stepGlobPattern(target, pat, initMask, depth, memo, budget) {
  const fullMask = (1 << (target.length + 1)) - 1;
  if (budget.exhausted) return fullMask;
  if (initMask === 0) return 0;
  if (depth > 8) {
    budget.exhausted = true;
    return fullMask;
  }
  const memoKey = `${pat}\0${initMask}`;
  const cached = memo.get(memoKey);
  if (cached !== undefined) return cached;
  if (++budget.steps > budget.limit) {
    budget.exhausted = true;
    return fullMask;
  }
  let mask = initMask;
  for (let i = 0; i < pat.length && mask !== 0 && !budget.exhausted; ) {
    if (++budget.steps > budget.limit) {
      budget.exhausted = true;
      return fullMask;
    }
    const ch = pat[i];
    if ((ch === '@' || ch === '?' || ch === '+' || ch === '*' || ch === '!') && pat[i + 1] === '(') {
      const close = findMatchingGroup(pat, i + 1, '(', ')', true);
      if (close > i + 1) {
        const body = pat.slice(i + 2, close);
        if (
          (body.includes('{') && hasExpandableBrace(pat.slice(i + 2))) ||
          (ch === '!' && (body.includes('!(') || /\[[:.=]/.test(body) || /[A-Z]/.test(body)))
        ) {
          budget.exhausted = true;
          return fullMask;
        }
        const alts = [...new Set(splitTopLevelGroup(body, '|', true))];
        const stepUnion = (m) => {
          let acc = 0;
          for (const a of alts) {
            if (++budget.steps > budget.limit) { budget.exhausted = true; return fullMask; }
            acc |= stepGlobPattern(target, a, m, depth + 1, memo, budget);
            if (budget.exhausted) return fullMask;
          }
          return acc;
        };
        if (ch === '@') {
          mask = stepUnion(mask);
          if (budget.exhausted) return fullMask;
        } else if (ch === '?') {
          mask |= stepUnion(mask);
          if (budget.exhausted) return fullMask;
        } else if (ch === '+' || ch === '*') {
          let total = ch === '*' ? mask : 0;
          let frontier = stepUnion(mask);
          if (budget.exhausted) return fullMask;
          total |= frontier;
          while (frontier !== 0 && !budget.exhausted) {
            const nxt = stepUnion(frontier) & ~total;
            if (budget.exhausted) return fullMask;
            total |= nxt;
            frontier = nxt;
          }
          mask = total;
        } else {
          let next = 0;
          for (let pos = 0; pos <= target.length && !budget.exhausted; pos += 1) {
            if ((mask & (1 << pos)) === 0) continue;
            const matched = stepUnion(1 << pos);
            if (budget.exhausted) return fullMask;
            for (let end = pos; end <= target.length; end += 1) {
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
        if (/[[\]()]/.test(inner) && (inner.includes(',') || inner.includes('..'))) {
          budget.exhausted = true;
          return fullMask;
        }
        const alts = splitTopLevelGroup(inner, ',', false);
        if (alts.length > 1) {
          let next = 0;
          for (const a of new Set(alts)) {
            if (++budget.steps > budget.limit) { budget.exhausted = true; return fullMask; }
            next |= stepGlobPattern(target, a, mask, depth + 1, memo, budget);
            if (budget.exhausted) return fullMask;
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
          for (let pos = 0; pos < target.length; pos += 1) {
            if ((mask & (1 << pos)) !== 0 && chars.has(target[pos])) next |= (1 << (pos + 1));
          }
          mask = next;
          i = close + 1;
          continue;
        }
      }
    }
    if (ch === '*') {
      const lsb = mask & -mask;
      mask = (fullMask + 1 - lsb) & fullMask;
      i += 1;
      continue;
    }
    if (ch === '?') {
      mask = (mask << 1) & fullMask;
      i += 1;
      continue;
    }
    if (ch === '[') {
      const parsed = parseGlobBracket(pat, i);
      if (parsed) {
        if (parsed.failClosed) {
          budget.exhausted = true;
          return fullMask;
        }
        let next = 0;
        for (let pos = 0; pos < target.length; pos += 1) {
          if ((mask & (1 << pos)) !== 0 && parsed.fn(target[pos])) next |= (1 << (pos + 1));
        }
        mask = next;
        i = parsed.nextIdx;
        continue;
      }
    }
    const chL = ch.toLowerCase();
    let next = 0;
    for (let pos = 0; pos < target.length; pos += 1) {
      if ((mask & (1 << pos)) !== 0 && target[pos] === chL) next |= (1 << (pos + 1));
    }
    mask = next;
    i += 1;
  }
  if (budget.exhausted) return fullMask;
  memo.set(memoKey, mask);
  return mask;
}

function hasExplicitDotAnchor(normBase) {
  return (
    normBase.startsWith('.') ||
    /[{,(|]\./.test(normBase) ||
    /^\[\.\]|\[:punct:\]|^\[\[[=.]/.test(normBase) ||
    (normBase.startsWith('{') && /[{,],|,[}]/.test(normBase) && normBase.includes('.')) ||
    ((/^[?*!]\(/.test(normBase) || (/^[@+]\(/.test(normBase) && /(\(\||\|\||\|\))/.test(normBase))) && normBase.includes('.'))
  );
}

function matchesGlobTargets(targets, rawBase, { allowBareWildcard = false } = {}) {
  if (!rawBase) return false;
  const normBase = rawBase.replace(/\*+/g, '*');
  if (!/[*?[\]{}@+!]/.test(normBase)) return targets.includes(normBase.toLowerCase());
  if (!hasExplicitDotAnchor(normBase)) return false;
  if (allowBareWildcard && BARE_DOT_WILDCARDS.has(normBase)) return false;
  if (normBase.length > 256) return true;
  for (const target of targets) {
    const acceptBit = 1 << target.length;
    const budget = { steps: 0, limit: GITATTR_STEP_LIMIT, exhausted: false };
    const mask = stepGlobPattern(target, normBase, 1, 0, new Map(), budget);
    if (budget.exhausted || (mask & acceptBit) !== 0) return true;
  }
  return false;
}

function collectShellWords(srcs) {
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
  for (const s of srcs) {
    for (const tok of shellTokens(s)) addWord(tok);
    for (const rawWord of splitRawShellWords(s)) addWord(rawWord);
  }
  return cands;
}

/**
 * Quote-, backslash-, ANSI-C-, and glob/brace/extglob-aware `.gitattributes`
 * detection for shell commands.
 */
export function hasGitattributesShellAccess(cmd) {
  if (typeof cmd !== 'string' || !cmd) return false;
  const dec = decodeBashAnsiCQuotes(cmd);
  const srcs = dec !== cmd ? [cmd, dec] : [cmd];
  for (const s of srcs) {
    if (GITATTRIBUTES_SHELL_RE.test(s)) return true;
    const norm = s.replace(/\\/g, '/');
    if (GITATTRIBUTES_SHELL_RE.test(norm)) return true;
    const unescaped = s.replace(/\\(.)/g, '$1').replace(/["'`]/g, '');
    if (GITATTRIBUTES_SHELL_RE.test(unescaped)) return true;
    const deobf = norm.replace(/\[\[([=.])([^\]=.\s]+)\1\]\]/g, '$2').replace(/[[\]{}()\\*?`"'$]/g, '');
    if (GITATTRIBUTES_SHELL_RE.test(deobf)) return true;
  }

  const allowBareCmd = isSimpleBareDotListOrEcho(cmd) || (!hasUnquotedBareDotWord(cmd) && (dec === cmd || !hasUnquotedBareDotWord(dec)));
  const seenBases = new Set();
  for (const cand of collectShellWords(srcs)) {
    if (/(^|[/\\])\.gitattributes$/i.test(cand)) return true;
    const { paths, overflow } = expandSlashBraces(cand);
    if (overflow && (cand.includes('.') || /\[[:=.]/.test(cand))) return true;
    for (const p of paths) {
      const sl = lastTopLevelSlash(p);
      const base = sl >= 0 ? p.slice(sl + 1) : p;
      const allowBareWildcard = allowBareCmd && sl < 0;
      const key = `${allowBareWildcard ? '1' : '0'}\0${base}`;
      if (seenBases.has(key)) continue;
      seenBases.add(key);
      if (matchesGlobTargets([GITATTR_TARGET], base, { allowBareWildcard })) return true;
    }
  }
  return false;
}

/**
 * Glob/brace/extglob/POSIX/ANSI-C-aware detection for dot-anchored trust-root
 * directory and secret file segments (`.adlc`, `.booster`, `.master-key`, etc.).
 */
export function hasTrustRootGlobAccess(cmd) {
  if (typeof cmd !== 'string' || !cmd) return false;
  const dec = decodeBashAnsiCQuotes(cmd);
  const srcs = dec !== cmd ? [cmd, dec] : [cmd];
  const allowBareCmd = isSimpleBareDotListOrEcho(cmd) || (!hasUnquotedBareDotWord(cmd) && (dec === cmd || !hasUnquotedBareDotWord(dec)));
  const seenSegs = new Set();
  for (const cand of collectShellWords(srcs)) {
    const { paths, overflow } = expandSlashBraces(cand);
    if (overflow && (cand.includes('.') || /\[[:=.]/.test(cand))) return true;
    for (const p of paths) {
      const hasSlash = p.includes('/') || p.includes('\\');
      const segs = p.split(/[/\\]+/).filter(Boolean);
      const allowBareWildcard = allowBareCmd && !hasSlash && segs.length === 1;
      for (const seg of segs) {
        if (!/[*?[\]{}@+!]/.test(seg)) continue;
        const key = `${allowBareWildcard ? '1' : '0'}\0${seg}`;
        if (seenSegs.has(key)) continue;
        seenSegs.add(key);
        if (matchesGlobTargets(TRUST_ROOT_GLOB_TARGETS, seg, { allowBareWildcard })) return true;
      }
    }
  }
  return false;
}

