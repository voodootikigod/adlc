// gitattributes-glob.mjs — linear-time bitmask NFA glob/brace/extglob matcher
// against `.gitattributes` and dot-anchored trust-root segments for shell guards.

import { shellTokens } from '@adlc/core';
import {
  decodeBashAnsiCQuotes, expandSlashBraces, findMatchingGroup, hasAmbiguousAnsiC, hasExpandableBrace,
  hasMixedQuotedGlobDelims, splitRawShellWords, splitTopLevelGroup,
} from './bash-shell-decode.mjs';

export const GITATTRIBUTES_PATH_RE = /(^|[/\\])(\.(adlc|booster)([/\\]|$)|\.gitattributes$)/i;
export const GITATTRIBUTES_SHELL_RE = /(^|[\s=;,"'/\\$.()[\]{}])\.gitattributes(?=$|[\s=;,"'/\\$.()[\]{}])/i;

const GITATTR_TARGET = '.gitattributes';
const TRUST_ROOT_GLOB_TARGETS = [
  '.adlc', '.booster', '.master-key', '.auth-key', '.adlc-secrets',
  '.adlc-runtime-secrets', '.session-secret', '.store.json', '.env.local',
];
const GITATTR_STEP_LIMIT = 4096; const TOTAL_GLOB_STEP_LIMIT = 32768;
const BARE_DOT_WILDCARDS = new Set(['.*', '.?', '.?*', '.??*']);
const SAFE_QUOTED_BARE_DOT_BINS = new Set(['echo', 'printf', 'grep', 'rg', 'node']);
const SAFE_NODE_TEST_FLAG_RE = /^--test-(?:(?:skip|name)-pattern=|(?:concurrency|timeout)=\d+$|(?:only|force-exit)$)/;
const NESTED_SH_RE = /(?:^|[\s;&|()/`$\\])(?:(?:r?ba|z|da|k|a)?sh|eval|source)\b|\bprintf[ \t]+-[^-=\s]*v|\$\{?(?:BASH|SHELL|0)\b|(?:^|[\s;&|()`])\.(?=\s)|(?:^|[\s;&|()`])\.\.?\/[^\s;&|()`/]*[*?[\]{}@+!]|(?:^|[\s;&|()`/])(?:(?:usr\/(?:local\/)?)?b[i*?[\]{}]|[*?[\]{}])[^\s;&|()`/]*\/[^\s;&|()`/]*[*?[\]{}@+!]|\/proc\/[^\s;&|()`/]+\/exe\b/;
const DOTGLOB_RE = /\b(?:dotglob|GLOBIGNORE)\b/; const JOIN_BINS = new Set(['eval', 'echo', 'printf']); const JOIN_EXEC_RE = /(?:^|[\s;&|()/`$\\])(?:printf|echo)\b/;
const isId0 = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95; const isId = (c) => isId0(c) || (c >= 48 && c <= 57); const isSpV = (c) => (c >= 48 && c <= 57) || c === 64 || c === 42 || c === 63 || c === 33 || c === 35 || c === 45 || c === 36; const isSep0 = (c) => c === 32 || c === 9 || c === 10 || c === 13 || c === 59 || c === 38 || c === 60 || c === 62; const isExtC = (c) => c === 64 || c === 63 || c === 42 || c === 43 || c === 33; const isKwE = (c) => !c || isSep0(c) || c === 124 || c === 40 || c === 41 || c === 123 || c === 125;
function scanExp(x, mode = 0, resetNl = 0) {
  const n = x.length; const out = []; const parts = mode >= 2 ? [] : null; const sM = []; const sL = []; let topQ = 0; let inCmt = false; let seg = 0; let extD = 0; let hit = false; const hasRb = x.includes('}'); const hasRp = x.includes(')'); const hasBt = x.indexOf('`') !== x.lastIndexOf('`'); const flush = (end) => { if (!parts && end > seg) out.push(seg, end); };
  for (let i = 0; i < n; i += 1) {
    const cc = x.charCodeAt(i); const sp = sM.length - 1; const nl = cc === 10 || cc === 13; if (resetNl === 2 && nl && parts) { sM.length = 0; sL.length = 0; topQ = 0; extD = 0; inCmt = false; if (i > seg) parts.push(x.slice(seg, i)); seg = i + 1; continue; } if (inCmt) { if (nl) inCmt = false; continue; }
    if (sp >= 0 && (sM[sp] & 3) === 2) { if (resetNl && nl) { sM.pop(); sL.pop(); if (parts) { if (i > seg) parts.push(x.slice(seg, i)); seg = i + 1; } } else if (cc === 92 && i + 1 < n) i += 1; else if (cc === 96) { if (!parts) { out.length = sL[sp]; seg = i + 1; hit = true; } sM.pop(); sL.pop(); } continue; }
    if (sp < 0) { if (parts && (mode === 2 ? (topQ === 0 && (isSep0(cc) || (extD === 0 && (cc === 124 || cc === 41 || (cc === 40 && !(i > 0 && isExtC(x.charCodeAt(i - 1)))))))) : (cc === 47 || (mode === 4 && cc === 92)))) { if (i > seg) parts.push(x.slice(seg, i)); seg = i + 1; if (resetNl && nl) { topQ = 0; extD = 0; } continue; } if (mode === 2 && topQ === 0) { if (cc === 40 && (extD > 0 || (i > 0 && isExtC(x.charCodeAt(i - 1))))) extD += 1; else if (cc === 41 && extD > 0) extD -= 1; } if (resetNl && nl) { topQ = 0; extD = 0; continue; } }
    const q = sp >= 0 ? (sM[sp] >> 2) & 3 : topQ; if (q === 1) { if (cc === 39) { if (sp >= 0) sM[sp] &= ~12; else topQ = 0; } continue; }
    if (cc === 92 && i + 1 < n && (sp >= 0 || !(resetNl && (x.charCodeAt(i + 1) === 10 || x.charCodeAt(i + 1) === 13)))) { if (sp >= 0 && (sM[sp] & 3) === 0 && sM[sp] < 64) sM[sp] &= 15; i += 1; continue; }
    if (sp >= 0 && (sM[sp] & 3) === 0 && sM[sp] >= 16) { const st = sM[sp] >> 4; if (st === 1 && cc !== 125) { sM[sp] = (sM[sp] & 15) | ((isId(cc) ? 3 : (isSpV(cc) ? 2 : 0)) << 4); continue; } if (st === 3 && isId(cc)) continue; if (st === 3 && cc === 91) { sM[sp] = (sM[sp] & 15) | 80; continue; } if (st >= 5) { if (q === 0) { if (cc === 91 && st < 1024) { sM[sp] += 16; continue; } if (cc === 93) { sM[sp] = (sM[sp] & 15) | ((st > 5 ? st - 1 : 2) << 4); continue; } } } else if (st === 4) { if (q === 0 && cc === 47) { sM[sp] &= 15; out.length = sL[sp]; sL[sp] = -1; seg = i + 1; hit = true; continue; } } else { sM[sp] &= 15; const ex = mode < 0; if (ex && cc === 47) { sM[sp] |= 64; if (x.charCodeAt(i + 1) === 47) i += 1; continue; } const nc = x.charCodeAt(i + 1); if ((cc === 58 && (nc === 45 || nc === 61 || (ex && nc === 43))) || cc === 45 || cc === 61 || (ex && cc === 43)) { out.length = sL[sp]; sL[sp] = -1; if (cc === 58) i += 1; seg = i + 1; hit = true; continue; } } }
    if (sp >= 0 && q === 0 && cc === 35 && (sM[sp] & 3) === 1 && (i === 0 || isSep0(x.charCodeAt(i - 1)) || x.charCodeAt(i - 1) === 124 || x.charCodeAt(i - 1) === 40 || x.charCodeAt(i - 1) === 41)) { inCmt = true; continue; }
    if ((cc === 39 && q === 0) || cc === 34) { const nq = cc === 39 ? 1 : (q === 2 ? 0 : 2); if (sp >= 0) sM[sp] = (sM[sp] & ~12) | (nq << 2); else topQ = nq; continue; } if (cc === 96 && hasBt) { flush(i); sM.push(2); sL.push(out.length); if (!parts) seg = i; continue; }
    if (cc === 36) { const nc = x.charCodeAt(i + 1); if ((nc === 123 && hasRb) || (nc === 40 && hasRp)) { flush(i); sM.push(nc === 123 ? (mode === 1 || mode < 0 ? 16 : 0) : 17); sL.push(out.length); if (!parts) seg = i; i += 1; continue; } if (sp < 0 && !parts && (isId0(nc) || isSpV(nc))) { flush(i); i += 1; if (isId0(nc)) while (i + 1 < n && isId(x.charCodeAt(i + 1))) i += 1; seg = i + 1; hit = true; continue; } }
    if (sp >= 0 && q === 0) { const cl = sM[sp] & 3; if (cl === 1 && cc === 40) { sM.push(17); sL.push(-1); } else if (cl === 1 && cc === 41 && sM[sp] >= 64) sM[sp] |= 16; else if ((cl === 0 && cc === 125) || (cl === 1 && cc === 41)) { if (!parts) { if (sL[sp] >= 0) out.length = sL[sp]; else flush(i); seg = i + 1; hit = true; } sM.pop(); sL.pop(); } else if (cl === 1) { if (cc === 59 || cc === 38 || cc === 124 || nl || cc === 123) sM[sp] |= 16; else if (cc !== 32 && cc !== 9 && isKwE(x.charCodeAt(i - 1))) { if ((sM[sp] & 16) && x.startsWith('case', i) && isKwE(x.charCodeAt(i + 4))) sM[sp] = ((sM[sp] + 64) & ~16) | 32; else if ((sM[sp] & 32) && x.startsWith('in', i) && isKwE(x.charCodeAt(i + 2))) sM[sp] = (sM[sp] & ~32) | 16; else if ((sM[sp] & 16) && sM[sp] >= 64 && x.startsWith('esac', i) && isKwE(x.charCodeAt(i + 4))) sM[sp] -= 64; else if (!((sM[sp] & 16) && ((x.startsWith('then', i) && isKwE(x.charCodeAt(i + 4))) || (x.startsWith('else', i) && isKwE(x.charCodeAt(i + 4))) || (x.startsWith('elif', i) && isKwE(x.charCodeAt(i + 4))) || (x.startsWith('do', i) && isKwE(x.charCodeAt(i + 2))) || (cc === 33 && isKwE(x.charCodeAt(i + 1))))) && !isKwE(cc)) sM[sp] &= ~16; } } }
  } if (parts) { if (seg < n) parts.push(x.slice(seg)); return parts; } if (!hit) return x; let r = ''; for (let k = 0; k < out.length; k += 2) r += x.slice(out[k], out[k + 1]); return seg < n ? r + x.slice(seg) : r;
} const stripVarSegs = (x, def = 0) => ((!x.includes('$') && !x.includes('`')) ? x : scanExp(x, def));

const isBareDotWord = (s) => {
  if (BARE_DOT_WILDCARDS.has(s.replace(/\*+/g, '*'))) return true;
  const eq = s.indexOf('=');
  return eq > 0 && BARE_DOT_WILDCARDS.has(s.slice(eq + 1).replace(/\*+/g, '*'));
};

function isSafeBareDotCommand(cmd) {
  if (typeof cmd !== 'string' || !cmd || /[\x00-\x08\x0a-\x1f\x7f]/.test(cmd)) return false;
  const words = []; let inS = false; let inD = false; let inWord = false; let text = ''; let hadQuote = false; let unqGlob = false;
  const flush = () => { if (inWord) { words.push({ text, hadQuote, unqGlob }); inWord = false; text = ''; hadQuote = false; unqGlob = false; } };
  for (let i = 0; i < cmd.length; i += 1) {
    const c = cmd[i];
    if (inS) { if (c === "'") inS = false; else text += c; continue; }
    if (c === '\\' || c === '`' || c === '$' || c === '!') return false;
    if (inD) { if (c === '"') inD = false; else text += c; continue; }
    if (c === ' ' || c === '\t') { flush(); continue; }
    if ('#(){};&|<>~'.includes(c)) return false;
    inWord = true;
    if (c === "'" || c === '"') { if (c === "'") inS = true; else inD = true; hadQuote = true; continue; }
    if (c === '*' || c === '?') unqGlob = true;
    text += c;
  }
  if (inS || inD) return false;
  flush();
  if (words.length < 2 || words[0].hadQuote) return false;
  const [w0, ...args] = words;
  if (w0.text === 'ls') return args.every((w) => !w.text.includes('/') && (!w.text.includes('=') || (w.text.startsWith('--') && !/[*?]/.test(w.text.slice(w.text.indexOf('=') + 1)))));
  if (!SAFE_QUOTED_BARE_DOT_BINS.has(w0.text) || args.some((w) => w.unqGlob && isBareDotWord(w.text))) return false;
  if (w0.text === 'printf') return !args.some((w) => /^-[^-=]*v/.test(w.text));
  if (w0.text === 'grep') return !args.some((w) => /^--(?:file(?:=|$)|dev|der|di|rec|exclude-f)|^-[^-=]*[fDRrd]/.test(w.text));
  if (w0.text === 'rg') return !args.some((w) => /^--(?:pre(?:$|[=-])|ho|se|fo|iglob|ignore-file|hi|un|no-ignore|glob|type-add|file(?:s-from)?(?:=|$))|^-[^-=]*[fzL.ug]/.test(w.text));
  if (w0.text === 'node') {
    if (args[0].hadQuote || args[0].text !== '--test') return false;
    let exp = 0;
    for (let i = 1; i < args.length; i += 1) {
      const t = args[i].text;
      if (exp) { if (exp === 2 && !/^\d+$/.test(t)) return false; exp = 0; continue; }
      if (!t.startsWith('-')) { if (isBareDotWord(t)) return false; continue; }
      exp = (t === '--test-skip-pattern' || t === '--test-name-pattern') ? 1 : (t === '--test-concurrency' || t === '--test-timeout') ? 2 : 0;
      if (!exp && !SAFE_NODE_TEST_FLAG_RE.test(t)) return false;
    }
    return exp === 0;
  }
  return true;
}

function parseGlobBracket(pat, start) {
  let i = start + 1; let neg = false;
  if (i < pat.length && (pat[i] === '!' || pat[i] === '^')) { neg = true; i += 1; }
  const exact = new Set(); const fold = new Set(); const ranges = []; const first = i; let exotic = false;
  while (i < pat.length) {
    if (pat[i] === ']' && i > first) {
      if (pat.slice(first, i).includes('{') && hasExpandableBrace(pat.slice(first))) return { failClosed: true, nextIdx: i + 1 };
      if (exotic) return { fn: () => true, nextIdx: i + 1 };
      return {
        fn: (ch) => neg
          ? !(exact.has(ch) || ranges.some(([lo, hi]) => ch >= lo && ch <= hi && !(lo >= 'A' && lo <= 'Z' && hi >= 'a' && hi <= 'z')))
          : (exact.has(ch) || fold.has(ch) || ranges.some(([lo, hi, loL, hiL]) => (ch >= lo && ch <= hi) || (ch >= loL && ch <= hiL))),
        nextIdx: i + 1,
      };
    }
    if (pat[i] === '\\') return { failClosed: true, nextIdx: pat.length };
    const d = pat[i + 1];
    if (pat[i] === '[' && (d === ':' || d === '=' || d === '.')) {
      const close = pat.indexOf(`${d}]`, i + 2);
      if (close <= i + 2 || pat.slice(i + 2, close).includes(']')) return { failClosed: true, nextIdx: pat.length };
      exotic = true; i = close + 2; continue;
    }
    if (i + 2 < pat.length && d === '-' && pat[i + 2] !== ']') {
      const lo = pat[i]; const hi = pat[i + 2];
      if (hi === '\\' || (hi === '[' && (pat[i + 3] === ':' || pat[i + 3] === '=' || pat[i + 3] === '.'))) return { failClosed: true, nextIdx: pat.length };
      ranges.push([lo, hi, lo.toLowerCase(), hi.toLowerCase()]); i += 3; continue;
    }
    exact.add(pat[i]); fold.add(pat[i].toLowerCase()); i += 1;
  }
  return (exotic || hasExpandableBrace(pat.slice(start))) ? { failClosed: true, nextIdx: pat.length } : null;
}

function stepGlobPattern(target, pat, initMask, depth, memo, budget) {
  const fullMask = (1 << (target.length + 1)) - 1;
  if (budget.exhausted) return fullMask;
  if (initMask === 0) return 0;
  if (depth > 8) { budget.exhausted = true; return fullMask; }
  const memoKey = `${pat}\0${initMask}`; const cached = memo.get(memoKey);
  if (cached !== undefined) return cached;
  if (++budget.steps > budget.limit) { budget.exhausted = true; return fullMask; }
  let mask = initMask;
  for (let i = 0; i < pat.length && mask !== 0 && !budget.exhausted; ) {
    if (++budget.steps > budget.limit) { budget.exhausted = true; return fullMask; }
    const ch = pat[i];
    if ((ch === '@' || ch === '?' || ch === '+' || ch === '*' || ch === '!') && pat[i + 1] === '(') {
      const close = findMatchingGroup(pat, i + 1, '(', ')', true);
      if (close < 0 && pat.indexOf(')', i + 2) >= 0) { budget.exhausted = true; return fullMask; }
      if (close > i + 1) {
        const body = pat.slice(i + 2, close);
        if ((body.includes('{') && hasExpandableBrace(pat.slice(i + 2))) || /\[[:.=]/.test(body) || body.includes('\\') || (ch === '!' && (body.includes('!(') || /[A-Z]/.test(body)))) { budget.exhausted = true; return fullMask; }
        const alts = [...new Set(splitTopLevelGroup(body, '|', true))];
        const stepUnion = (m) => { let acc = 0; for (const a of alts) { if (++budget.steps > budget.limit) { budget.exhausted = true; return fullMask; } acc |= stepGlobPattern(target, a, m, depth + 1, memo, budget); if (budget.exhausted) return fullMask; } return acc; };
        if (ch === '@') { mask = stepUnion(mask); if (budget.exhausted) return fullMask; }
        else if (ch === '?') { mask |= stepUnion(mask); if (budget.exhausted) return fullMask; }
        else if (ch === '+' || ch === '*') {
          let total = ch === '*' ? mask : 0; let frontier = stepUnion(mask); if (budget.exhausted) return fullMask;
          total |= frontier;
          while (frontier !== 0 && !budget.exhausted) { const nxt = stepUnion(frontier) & ~total; if (budget.exhausted) return fullMask; total |= nxt; frontier = nxt; }
          mask = total;
        } else {
          let next = 0;
          for (let pos = 0; pos <= target.length && !budget.exhausted; pos += 1) {
            if ((mask & (1 << pos)) === 0) continue;
            const matched = stepUnion(1 << pos); if (budget.exhausted) return fullMask;
            for (let end = pos; end <= target.length; end += 1) if ((matched & (1 << end)) === 0) next |= (1 << end);
          }
          mask = next;
        }
        i = close + 1; continue;
      }
    }
    if (ch === '{') {
      const close = findMatchingGroup(pat, i, '{', '}', false);
      if (close > i) {
        const inner = pat.slice(i + 1, close);
        if ((/[[\]()]/.test(inner) && (inner.includes(',') || inner.includes('..'))) || (inner.includes('{') && pat.indexOf('}', close + 1) >= 0)) { budget.exhausted = true; return fullMask; }
        const alts = splitTopLevelGroup(inner, ',', false);
        if (alts.length > 1) {
          let next = 0;
          for (const a of new Set(alts)) { if (++budget.steps > budget.limit) { budget.exhausted = true; return fullMask; } next |= stepGlobPattern(target, a, mask, depth + 1, memo, budget); if (budget.exhausted) return fullMask; }
          mask = next; i = close + 1; continue;
        }
        const rm = /^([A-Za-z])\.\.([A-Za-z])(?:\.\.([+-]?\d+))?$/.exec(inner);
        if (rm) {
          const a = rm[1].charCodeAt(0); const b = rm[2].charCodeAt(0); const rawStep = rm[3] !== undefined ? Math.abs(parseInt(rm[3], 10)) : 1;
          const mag = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : 1; const step = a <= b ? mag : -mag; const chars = new Set();
          for (let c = a; step > 0 ? c <= b : c >= b; c += step) chars.add(String.fromCharCode(c).toLowerCase());
          let next = 0; for (let pos = 0; pos < target.length; pos += 1) if ((mask & (1 << pos)) !== 0 && chars.has(target[pos])) next |= (1 << (pos + 1));
          mask = next; i = close + 1; continue;
        }
      }
      if (hasExpandableBrace(pat.slice(i))) { budget.exhausted = true; return fullMask; }
    }
    if (ch === '*') { mask = (fullMask + 1 - (mask & -mask)) & fullMask; i += 1; continue; }
    if (ch === '?') { mask = (mask << 1) & fullMask; i += 1; continue; }
    if (ch === '[') {
      const parsed = parseGlobBracket(pat, i);
      if (parsed) {
        if (parsed.failClosed) { budget.exhausted = true; return fullMask; }
        let next = 0; for (let pos = 0; pos < target.length; pos += 1) if ((mask & (1 << pos)) !== 0 && parsed.fn(target[pos])) next |= (1 << (pos + 1));
        if ((budget.steps += parsed.nextIdx - i - 1) > budget.limit) { budget.exhausted = true; return fullMask; }
        mask = next; i = parsed.nextIdx; continue;
      }
    }
    const chL = ch.toLowerCase(); let next = 0;
    for (let pos = 0; pos < target.length; pos += 1) if ((mask & (1 << pos)) !== 0 && target[pos] === chL) next |= (1 << (pos + 1));
    mask = next; i += 1;
  }
  if (budget.exhausted) return fullMask;
  memo.set(memoKey, mask); return mask;
}

const hasExplicitDotAnchor = (normBase, dotglob = false) =>
  normBase.startsWith('.') || /[{,(|]\./.test(normBase) || /^\[\.\]|\[:punct:\]|^\[\[[=.]/.test(normBase) ||
  (normBase.startsWith('{') && /[{,],|,[}]/.test(normBase) && normBase.includes('.')) ||
  (/^[?*!@+]\(/.test(normBase) && normBase.includes('.')) ||
  (dotglob && (/^[?*[]|^[?*!@+]\(/.test(normBase) || (normBase.startsWith('{') && /[{,][.?*[{@+!]|,[}]|[{,],/.test(normBase))));

function matchesGlobTargets(targets, rawBase, { allowBareWildcard = false, dotglob = false, totalBudget = null } = {}) {
  if (!rawBase) return false;
  const normBase = rawBase.replace(/\*+/g, '*');
  if (!/[*?[\]{}@+!]/.test(normBase)) return targets.includes(normBase.toLowerCase());
  if (!hasExplicitDotAnchor(normBase, dotglob) || (allowBareWildcard && BARE_DOT_WILDCARDS.has(normBase))) return false;
  if (normBase.length > 256) return true;
  for (const target of targets) {
    const rem = totalBudget ? Math.max(0, totalBudget.limit - totalBudget.steps) : GITATTR_STEP_LIMIT;
    const budget = { steps: 0, limit: Math.min(GITATTR_STEP_LIMIT, rem), exhausted: false };
    const mask = stepGlobPattern(target, normBase, 1, 0, new Map(), budget);
    if (totalBudget && budget.steps > 16) totalBudget.steps += budget.steps;
    if (budget.exhausted || (mask & (1 << target.length)) !== 0) return true;
  }
  return false;
}

const isCmdEnd = (c) => c === '\n' || c === '\r' || c === ';' || c === '&' || c === '|' || c === '(' || c === ')' || c === '`'; const isMonoSep = (c) => c === ' ' || c === '\t' || c === '<' || c === '>' || isCmdEnd(c); const matchGlobBin = (bn) => { if (bn.length < 2 || bn.length >= 64 || !/[*?[\]{}@+!]/.test(bn) || /^[*?]+$/.test(bn)) return ''; for (const t of ['printf', 'echo']) { const b = { steps: 0, limit: 256, exhausted: false }; if ((stepGlobPattern(t, bn, 1, 0, new Map(), b) & (1 << t.length)) !== 0 || b.exhausted) return t; } return ''; };
const decodePrintEsc = (t, cutC = false) => (cutC && t.includes('\\c') ? t.replace(/(\\\\)|\\c[\s\S]*$/g, (_, b) => b || '') : t).replace(/\\(\\|[nrt]|x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|(0[0-7]{0,3}|[1-7][0-7]{0,2}))/g, (_, a, x, u, U, o) => (a === '\\' ? '\\' : a === 'n' ? '\n' : a === 'r' ? '\r' : a === 't' ? '\t' : ((cp) => (cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''))(parseInt(x || u || U || o, o ? 8 : 16))));
const BAD_FMT_ESC = /\\(?![nrt]|x1[bB])/; const OUT_ESC_RE = /\\(?:[0-7c]|x(?!1[bB])(?:[0-9a-fA-F]|$)|[uU](?:[0-9a-fA-F]|$)|$)/; const PURE_PR_CMD = /^(?:(?:command|builtin)[ \t]+)?(?:\/(?:[\w.+-]+\/){1,8})?printf(?=[ \t])/; const PURE_PR_ARGS = /^(?:[ \t]+(?:'[^'$\r\n`]*(?:\$(?![({['"])[^'$\r\n`]*)*'|"[^"`$\\\r\n]*(?:(?:\\(?:[nrtEe]|x1[bB]|\\(?:[nrtEe]|x1[bB]))|\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\}))[^"`$\\\r\n]*)*"|\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})|[\w./:%+=,@-]+))+/; const PURE_ECHO_TAIL = /^(?:;|&&)[ \t]*echo[ \t]+(?:-n[ \t]+)?(?:"[^"`$\\\r\n]*(?:\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})[^"`$\\\r\n]*)*")$/; const PURE_PIPE_TAIL = /^(?:[ \t]*\|[ \t]*(?:(?:tr|ls|head|tail|wc|sort|uniq|cut)(?:[ \t]+[\w./:%+=,@-]+)*|cat))+$/; const isPureBenignPrintf = (s, hasXpg = false) => { const t = s.trim(); if (!t || /[\r\n`]/.test(t)) return false; const am = /^(?:(?:local|export|readonly)[ \t]+)?[A-Za-z_]\w*=(?:(")[^"`$\\\r\n]*(?:\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})[^"`$\\\r\n]*)*)?\$\([ \t]*/.exec(t); if (am) { const pm = PURE_PR_CMD.exec(t.slice(am[0].length)); if (!pm) return false; const p1 = am[0].length + pm[0].length; const ar = PURE_PR_ARGS.exec(t.slice(p1)); if (!ar) return false; const cl = (am[1] ? /^[ \t]*\)[^"`$\\\r\n]*(?:\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})[^"`$\\\r\n]*)*"/ : /^[ \t]*\)/).exec(t.slice(p1 + ar[0].length)); if (!cl) return false; const tail = t.slice(p1 + ar[0].length + cl[0].length).trim(); return !tail || (!hasXpg && PURE_ECHO_TAIL.test(tail)); } const em = !hasXpg && /^echo[ \t]+(?:-n[ \t]+)?(?:"[^"`$\\\r\n]*(?:\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})[^"`$\\\r\n]*)*\$\([ \t]*)/.exec(t); if (em) { const pm = PURE_PR_CMD.exec(t.slice(em[0].length)); if (!pm) return false; const p1 = em[0].length + pm[0].length; const ar = PURE_PR_ARGS.exec(t.slice(p1)); return Boolean(ar && /^[ \t]*\)[^"`$\\\r\n]*(?:\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})[^"`$\\\r\n]*)*"$/.test(t.slice(p1 + ar[0].length))); } const vm = PURE_PR_CMD.exec(t); if (!vm) return false; const r = t.slice(vm[0].length); const vn = /^[ \t]+-v[ \t]*[A-Za-z_]\w*(?=[ \t])/.exec(r); if (vn) { const ar = PURE_PR_ARGS.exec(r.slice(vn[0].length)); if (!ar) return false; const tail = r.slice(vn[0].length + ar[0].length).trim(); return !tail || (!hasXpg && PURE_ECHO_TAIL.test(tail)); } if (hasXpg || /^[ \t]+-[^-=\s]*v/.test(r)) return false; const ar = PURE_PR_ARGS.exec(r); if (!ar || /\\(?![nrtEe]|x1[bB])/.test(ar[0].replace(/\\\\/g, ''))) return false; const pt = r.slice(ar[0].length); return PURE_PIPE_TAIL.test(pt) && !(/[ \t]--(?:f(?!ield)|co)/.test(pt) && pt.split('|').some((seg) => /^[ \t]*(?:wc|sort)[ \t]/.test(seg) && /[ \t]--(?:f(?!ield)|co)/.test(seg))); };
// Strictly single-pass O(N) 3-slot (u, sq, dq) monotone word unquoter (provably <= 3N steps).
function monotoneShellWords(s, joins = null, keepContLf = false, synthJoins = null, pBud = null, hasXpg = false, purePr = false) {
  const words = []; const fc = Boolean(pBud && !purePr); const sOvf = joins ? (hasXpg || hasDotOrPosix(s) || DOTGLOB_RE.test(s) || /\\[^nrt\r\n]|[*?[\]{}!]|%(?![%s])|(?:^|[\s;&|()/`$\\])echo[ \t]+(?:-n[ \t]+)?-[^-=\se]*e/.test(s)) : false; const mk = () => ({ w: '', changed: false, unqGlob: false, cont: false, esc: false, skipLf: false, ev: null, evCh: false, evK: '', evSkip: false });
  const emitEv = (st) => {
    if (!joins || !st?.ev) return;
    if (st.evCh && st.ev.length && (st.evK !== 'printf' || st.ev.length < 256)) { const j = st.ev.join(' '); joins.push(j); if (st.evK === 'echo' && j.includes('\\') && (hasXpg || st.ev.some((a) => /^-[^-]*e/.test(a)))) (synthJoins ?? joins).push(decodePrintEsc(j, true)); }
    if (st.evK === 'printf' && st.ev.length) { const f = st.ev[0]; const ps = f.split(/(%%|%s)/); if ((f.includes('\\') && BAD_FMT_ESC.test(f.replace(/\\\\/g, ''))) || ps.some((x, k) => !(k & 1) && x.includes('%'))) { if (fc) pBud.ovf = true; } else { for (let k = 0; k < ps.length; k += 2) if (ps[k].includes('\\')) ps[k] = decodePrintEsc(ps[k]); let ai = 1; let o = ''; for (let p = 0; ; p += 1) { const q = ai; if (p && pBud && (pBud.rem -= f.length + 1) < 0) { if (fc && sOvf) pBud.ovf = true; else o += st.ev.slice(ai).join(''); break; } o += ps[0]; for (let k = 1; k < ps.length; k += 2) o += (ps[k] === '%%' ? '%' : (st.ev[ai++] ?? '')) + ps[k + 1]; if (ai === q || ai >= st.ev.length) break; } if (!pBud?.ovf) { if (fc && OUT_ESC_RE.test(o)) pBud.ovf = true; else (synthJoins ?? joins).push(o); } } }
    st.ev = null; st.evCh = false; st.evK = ''; st.evSkip = false;
  };
  const finWord = (st, sep = '') => {
    if (!st) return;
    if (st.w || st.changed) {
      if (st.w) words.push({ w: st.w, changed: st.changed, unqGlob: st.unqGlob });
      const isFd = joins && (sep === '<' || sep === '>') && /^(?:\d+|\{[A-Za-z_]\w*\})$/.test(st.w);
      if (joins && st.evSkip) st.evSkip = false;
      else if (joins && st.ev) { if (!isFd) { if (st.ev.length === 0 && st.evK === 'printf' && st.w.startsWith('-v')) { if (st.w === '-v') st.evSkip = true; } else if (!(st.ev.length === 0 && st.w === '--' && (st.evK === 'eval' || st.evK === 'printf')) && (st.w || st.evK === 'printf')) { st.ev.push(st.w); if (st.changed) st.evCh = true; } } }
      else if (joins && !isFd && st.w) { const bw = st.w.includes('$') ? stripVarSegs(st.w) : st.w; const bn = bw.slice(Math.max(bw.lastIndexOf('/'), bw.lastIndexOf('\\')) + 1); const jb = JOIN_BINS.has(bn) ? bn : (st.cont ? /(?:eval|echo|printf)$/.exec(bn)?.[0] : '') || matchGlobBin(bn); if (jb) { st.ev = []; st.evK = jb; } }
      st.w = ''; st.changed = false; st.unqGlob = false; st.cont = false;
    }
    if (sep === '<' || sep === '>') { if (st.ev) st.evSkip = true; } else if (!sep || isCmdEnd(sep)) emitEv(st);
  };
  const mono = /[#`]|<<|\\[\r\n]|\$[({"']/.test(s); let u = mk(); let sq = null; let dq = null;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i]; let exS = null; let exD = null; let enS = null; let enD = null;
    if (sq) { if (c === "'") { exS = sq; sq = null; } else sq.w += c; }
    if (dq) {
      if (dq.esc) { dq.esc = false; if (c === '"' || c === '\\' || c === '$' || c === '`') dq.w += c; else if (c === '\r' && s[i + 1] === '\n') dq.skipLf = true; else if (c !== '\n') dq.w += `\\${c}`; }
      else if (dq.skipLf && c === '\n') dq.skipLf = false; else if (c === '\\') dq.esc = true; else if (c === '"') { exD = dq; dq = null; } else dq.w += c;
    }
    if (u) {
      if (u.esc) { u.esc = false; u.changed = true; if (keepContLf && (c === '\n' || c === '\r')) { finWord(u, c); if (!u.ev) u = mk(); } else if (c === '\r' && s[i + 1] === '\n') { u.skipLf = true; u.cont = true; } else if (c === '\n') u.cont = true; else u.w += c; }
      else if (u.skipLf && c === '\n') u.skipLf = false; else if (c === '\\') u.esc = true;
      else if (c === "'") { enS = u; enS.changed = true; u = null; } else if (c === '"') { enD = u; enD.changed = true; u = null; }
      else if (isMonoSep(c)) { finWord(u, (c === '&' && (s[i - 1] === '>' || s[i - 1] === '<' || s[i + 1] === '>')) || (c === '|' && s[i - 1] === '>') ? '>' : c); if (!u.ev) u = mk(); }
      else { if (c === '#' && !u.w) emitEv(u); if (c === '*' || c === '?' || c === '[' || c === '{') u.unqGlob = true; u.w += c; }
    }
    if (enS) sq = enS; if (enD) dq = enD;
    const ex = exS || exD; if (ex) { if (!u) u = ex; else if (ex.ev && (!u.ev || (ex.evK !== 'echo' && u.evK === 'echo') || (ex.evK === 'eval' && u.evK !== 'eval'))) { finWord(u); u = ex; } else finWord(ex); }
    if (mono && !u && isMonoSep(c)) u = mk();
  }
  finWord(u); finWord(sq); finWord(dq); return words;
}

function unescapeNestedAnsiC(s) {
  let out = ''; let i = 0; let hit = false;
  while (i < s.length) {
    const idx = s.indexOf("\\$'", i); if (idx < 0) { out += s.slice(i); break; }
    out += `${s.slice(i, idx)}$'`; hit = true; i = idx + 3;
    while (i < s.length) {
      if (s[i] === '\\' && i + 1 < s.length) { out += s[i + 1] === '\\' ? '\\' : s.slice(i, i + 2); i += 2; continue; }
      out += s[i]; i += 1; if (s[i - 1] === "'") break;
    }
  }
  return hit ? out : s;
}

const stripShellEsc = (s) => s.replace(/\\\r?\n|\\([\s\S])/g, '$1').replace(/["']/g, ''); const testEscView = (re, e) => re.test(e) || (e.includes('$') && re.test(stripVarSegs(e)));
const matchShellRe = (re, s, contRe = null) => { if (re.test(s)) return true; const e = stripShellEsc(s); if (testEscView(re, e)) return true; return (s.includes('\\\n') || s.includes('\\\r\n')) && ((contRe && contRe.test(e)) || testEscView(re, s.replace(/\\([\s\S])/g, '$1').replace(/["']/g, ''))); };
const hasDotOrPosix = (s) => s.includes('.') || /\[[:.=]/.test(s);
const isOverflowDotThreat = (cand, dotglob) => hasDotOrPosix(cand) || (dotglob && /[*?[@+!]/.test(cand));

function prepareShellSources(cmd) {
  if (hasAmbiguousAnsiC(cmd)) return { srcs: [], nestOverflow: true, dotglob: false };
  const dec0 = decodeBashAnsiCQuotes(cmd); const srcs = []; const seenSrc = new Set(); const queue = [];
  let charBudget = Math.min(2_097_152, Math.max(16_384, cmd.length * 8)); let nestOverflow = false; const pBud = { rem: Math.min(131_072, Math.max(8192, cmd.length)), ovf: false }; let xpg = matchShellRe(/\bxpg_echo\b/, cmd, /xpg_echo\b/); const purePr = isPureBenignPrintf(cmd, xpg);
  const enqueue = (s, depth, fromAnsiC) => {
    if (!s || seenSrc.has(s)) return false;
    if (depth > 0 && s.length > charBudget) { if (hasDotOrPosix(s) || s.includes("$'") || s.includes("\\$'") || DOTGLOB_RE.test(s)) nestOverflow = true; return false; }
    seenSrc.add(s); if (depth > 0) charBudget -= s.length;
    const entry = { s, depth, fromAnsiC, toks: null, mwords: null }; srcs.push(entry); queue.push(entry); return true;
  };
  const tryDecode = (t, depth) => {
    if (hasAmbiguousAnsiC(t)) { nestOverflow = true; return; }
    const td = decodeBashAnsiCQuotes(t); if (td !== t) enqueue(td, depth, true);
    if (t.includes("\\$'")) { const u = unescapeNestedAnsiC(t); if (hasAmbiguousAnsiC(u)) { nestOverflow = true; return; } const ud = decodeBashAnsiCQuotes(u); if (ud !== u) enqueue(ud, depth, true); }
  };
  enqueue(cmd, 0, false); if (dec0 !== cmd) enqueue(dec0, 0, true);
  for (let qi = 0; qi < queue.length; qi += 1) {
    const entry = queue[qi]; const { s, depth, fromAnsiC } = entry;
    if (depth >= 3 || (!((s.includes('$(') || s.includes('`')) && (matchShellRe(JOIN_EXEC_RE, s, /(?:printf|echo)\b/) || (/[*?[\]{}]/.test(s) && /\bcd\b/.test(s)))) && !(matchShellRe(/\bprintf\b/, s, /printf\b/) && /(?:^|[\s;&|()<>`])-[^-=\s]*v/.test(stripShellEsc(s))) && !matchShellRe(NESTED_SH_RE, s, /(?:(?:r?ba|z|da|k|a)?sh|eval|source|printf[ \t]+-[^-=\s]*v)\b|\.\.?\/[^\s;&|()`/]*[*?[\]{}@+!]/))) continue;
    xpg ||= matchShellRe(/\bxpg_echo\b/, s, /xpg_echo\b/); const joins = []; const synthJoins = []; entry.mwords = monotoneShellWords(s, joins, false, synthJoins, pBud, xpg, purePr); if (pBud.ovf) { nestOverflow = true; break; } const nextToks = new Set(); if (s.includes('\\\n') || s.includes('\\\r\n')) { for (const { w, changed } of monotoneShellWords(s, joins, true, synthJoins, pBud, xpg, purePr)) if (changed && w.length < s.length) nextToks.add(w); if (pBud.ovf) { nestOverflow = true; break; } }
    if (s.includes('$(') || s.includes('${')) { entry.toks = shellTokens(s); for (const t of entry.toks) if (t && t.length < s.length) nextToks.add(t); }
    for (const { w, changed } of entry.mwords) if (changed && w.length < s.length) nextToks.add(w);
    for (const j of joins) if (j && j !== s) nextToks.add(j);
    if (s.includes("\\$'") && /[#`]|<<|\$[({]/.test(s)) tryDecode(s, depth + 1);
    const effA = fromAnsiC || [...nextToks].some((t) => t.includes('\\\n') || t.includes('\\\r\n')); if (effA) entry.fromAnsiC = true; for (const t of nextToks) { if (/[\s;&|<>'"\\$[\]{}()*?]/.test(t) && enqueue(t, depth + 1, effA)) { tryDecode(t, depth + 1); if (nestOverflow) break; } }
    if (nestOverflow) break; for (const j of synthJoins) if (j && j !== s && enqueue(j, depth + 1, true)) { tryDecode(j, depth + 1); if (nestOverflow) break; } if (nestOverflow) break;
  }
  return { srcs, nestOverflow, dotglob: srcs.some(({ s }) => matchShellRe(DOTGLOB_RE, s, /(?:dotglob|GLOBIGNORE)\b/)) };
}

function collectShellWords(srcs, dotglob = false) {
  const rawCands = new Set(); const decCands = new Set(); const varCands = new Set(); const seenW = new Set(); const unq = (z) => z.replace(/["']/g, '');
  const addWord = (set, w, allowBareGlob = true) => {
    const raw = typeof w === 'string' ? w.replace(/^[0-9]*[<>]+/, '') : ''; const wk = `${set === decCands ? 1 : 0}${allowBareGlob ? 1 : 0}\0${raw}`; if (!raw || seenW.has(wk)) return; seenW.add(wk);
    const ok = (z) => z && (allowBareGlob || !/^[*?]+$/.test(z)); const addDec = (z) => { const q = unq(z); if (ok(q)) { decCands.add(q); varCands.add(q); } if (q.includes('\\')) { const u = q.replace(/\\(.)/g, '$1'); if (ok(u)) { decCands.add(u); varCands.add(u); } } };
    const addVar = (x, def) => { const nv = unq(stripVarSegs(x, def)); const nu = nv.includes('\\') ? nv.replace(/\\(.)/g, '$1') : nv; if (!nv || nv === unq(x)) return; if (!nu.includes('/') && !nu.includes('\\')) { addDec(nv); return; } if (ok(nv)) set.add(nv); if (ok(nu)) set.add(nu); if (dotglob || nv.includes('.')) { const segs = scanExp(x, 3); if (x.includes('\\')) segs.push(...scanExp(x, 4)); for (const seg of segs) if (seg.includes('$') || seg.includes('`')) { const ns = unq(stripVarSegs(seg, def)); if (ns !== unq(seg)) addDec(ns); } } };
    const addOne = (x) => { const q = unq(x); if (!ok(q)) return; set.add(q); if (x.includes('$') || x.includes('`')) { addVar(x, 0); if (x.includes('${')) { if (x.includes('-') || x.includes('=')) addVar(x, 1); if (x.includes('+') || x.includes('/')) addVar(x, -1); } } };
    const push = (v) => { addOne(v); if (v.includes('\\')) { addOne(v.replace(/\\(.)/g, '$1')); addOne(v.replace(/\\+/g, '')); } }; push(raw); const eq = raw.indexOf('='); if (eq > 0 && eq < raw.length - 1) push(raw.slice(eq + 1));
  };
  for (const entry of srcs) {
    if (!dotglob && !hasDotOrPosix(entry.s)) continue; const dst = entry.fromAnsiC ? decCands : rawCands;
    if (entry.toks || entry.s.includes('$(') || entry.s.includes('${')) for (const tok of (entry.toks ?? shellTokens(entry.s))) addWord(dst, tok, !dotglob);
    for (const { w, unqGlob } of (entry.mwords ?? monotoneShellWords(entry.s))) addWord(dst, w, !dotglob || unqGlob); for (const rawWord of splitRawShellWords(entry.s)) addWord(dst, rawWord, !dotglob);
    if ((entry.s.includes('${') && entry.s.includes('}')) || (entry.s.includes('$(') && entry.s.includes(')')) || entry.s.indexOf('`') !== entry.s.lastIndexOf('`')) { for (const ew of scanExp(entry.s, 2)) addWord(dst, ew, !dotglob); if (entry.s.includes('\n') || entry.s.includes('\r')) { for (const ew of scanExp(entry.s, 2, 1)) addWord(dst, ew, !dotglob); for (const ew of scanExp(entry.s, 2, 2)) addWord(dst, ew, !dotglob); } }
  } for (const c of varCands) rawCands.delete(c); return { rawCands, decCands };
}

// Quote-, backslash-, ANSI-C-, nested-shell-, dotglob-, and glob/brace/extglob-aware `.gitattributes` detection.
export function hasGitattributesShellAccess(cmd) {
  if (typeof cmd !== 'string' || !cmd) return false;
  const { srcs, dotglob, nestOverflow } = prepareShellSources(cmd);
  if (nestOverflow) return true;
  for (const { s } of srcs) {
    if (!dotglob && !hasDotOrPosix(s)) continue;
    const norm = s.replace(/\\/g, '/');
    if (GITATTRIBUTES_SHELL_RE.test(s) || GITATTRIBUTES_SHELL_RE.test(norm) || GITATTRIBUTES_SHELL_RE.test(s.replace(/[\\"'`]/g, ''))) return true;
    const deobf = norm.replace(/\[\[([=.])([^\]=.\s]+)\1\]\]/g, '$2').replace(/[[\]{}()\\*?`"'$]/g, '');
    if (GITATTRIBUTES_SHELL_RE.test(deobf) || hasMixedQuotedGlobDelims(s, dotglob)) return true;
  }
  const allowBareCmd = isSafeBareDotCommand(cmd); const seenBases = new Set();
  const totalBudget = { steps: 0, limit: TOTAL_GLOB_STEP_LIMIT }; const expandBudget = { chars: 0 };
  const { rawCands, decCands } = collectShellWords(srcs, dotglob);
  for (const cand of [...rawCands, ...decCands]) {
    if (/(^|[/\\])\.gitattributes$/i.test(cand)) return true;
    const { paths, overflow } = expandSlashBraces(cand, expandBudget);
    if (overflow && isOverflowDotThreat(cand, dotglob)) return true;
    for (const p of paths) {
      const sl = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')); const pSl = p.lastIndexOf('/');
      const bases = pSl !== sl ? [[sl, p.slice(sl + 1)], [pSl, pSl >= 0 ? p.slice(pSl + 1) : p]] : [[sl, sl >= 0 ? p.slice(sl + 1) : p]];
      for (const [sep, base] of bases) {
        const allowBareWildcard = allowBareCmd && sep < 0; const key = `${allowBareWildcard ? '1' : '0'}\0${base}`;
        if (seenBases.has(key)) continue;
        seenBases.add(key);
        if (matchesGlobTargets([GITATTR_TARGET], base, { allowBareWildcard, dotglob, totalBudget })) return true;
      }
    }
  }
  return false;
}

// Glob/brace/extglob/POSIX/ANSI-C/nested-shell/dotglob-aware trust-root segment detection.
export function hasTrustRootGlobAccess(cmd) {
  if (typeof cmd !== 'string' || !cmd) return false;
  const { srcs, dotglob, nestOverflow } = prepareShellSources(cmd);
  if (nestOverflow || srcs.some(({ s }) => (dotglob || hasDotOrPosix(s)) && hasMixedQuotedGlobDelims(s, dotglob))) return true;
  const allowBareCmd = isSafeBareDotCommand(cmd); const seenSegs = new Set();
  const totalBudget = { steps: 0, limit: TOTAL_GLOB_STEP_LIMIT }; const expandBudget = { chars: 0 };
  const { rawCands, decCands } = collectShellWords(srcs, dotglob);
  const check = (cand, isAnsiC) => {
    const { paths, overflow } = expandSlashBraces(cand, expandBudget);
    if (overflow && isOverflowDotThreat(cand, dotglob)) return true;
    for (const p of paths) {
      const hasSlash = p.includes('/') || p.includes('\\'); const winSegs = p.split(/[/\\]+/).filter(Boolean);
      const segs = p.includes('\\') ? [...new Set([...winSegs, ...p.split(/\/+/).filter(Boolean)])] : winSegs;
      const allowBareWildcard = allowBareCmd && !hasSlash && winSegs.length === 1;
      for (const seg of segs) {
        if (!/[*?[\]{}@+!]/.test(seg)) { if ((isAnsiC || paths.length > 1 || p !== cand) && TRUST_ROOT_GLOB_TARGETS.includes(seg.toLowerCase())) return true; continue; }
        const key = `${allowBareWildcard ? '1' : '0'}\0${seg}`;
        if (seenSegs.has(key)) continue;
        seenSegs.add(key);
        if (matchesGlobTargets(TRUST_ROOT_GLOB_TARGETS, seg, { allowBareWildcard, dotglob, totalBudget })) return true;
      }
    }
    return false;
  };
  for (const cand of rawCands) if (check(cand, false)) return true;
  for (const cand of decCands) if (!rawCands.has(cand) && check(cand, true)) return true;
  return false;
}
