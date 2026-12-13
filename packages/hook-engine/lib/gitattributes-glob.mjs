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
const NESTED_SH_RE = /(?:^|[\s;&|()/`$\\])(?:(?:r?ba|z|da|k|a)?sh|eval|source)\b|(?:^|[\s;&|()`])\.(?=\s)|\/(?:(?:usr\/(?:local\/)?)?b[i*?[\]{}]|[*?[\]{}])[^\s;&|()/]*\/[^\s;&|()/]*[*?[\]{}@+!]/;
const DOTGLOB_RE = /\b(?:dotglob|GLOBIGNORE)\b/; const JOIN_BINS = new Set(['eval', 'echo', 'printf']);
const STRIP_VAR_SEG_RE = /\$(?:\{[^}\s/\\$]+\}|[A-Za-z_]\w*|[0-9@*?!#-])/g; const stripVarSegs = (x) => { const r = x.replace(STRIP_VAR_SEG_RE, ''); return r.includes('$') ? r.replace(STRIP_VAR_SEG_RE, '') : r; };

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
        if (/[[\]()]/.test(inner) && (inner.includes(',') || inner.includes('..'))) { budget.exhausted = true; return fullMask; }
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

const isCmdEnd = (c) => c === '\n' || c === '\r' || c === ';' || c === '&' || c === '|' || c === '(' || c === ')' || c === '`'; const isMonoSep = (c) => c === ' ' || c === '\t' || c === '<' || c === '>' || isCmdEnd(c);

// Strictly single-pass O(N) 3-slot (u, sq, dq) monotone word unquoter (provably <= 3N steps).
function monotoneShellWords(s, joins = null) {
  const words = []; const mk = () => ({ w: '', changed: false, unqGlob: false, esc: false, skipLf: false, ev: null, evCh: false, evK: '', evSkip: false });
  const emitEv = (st) => {
    if (!joins || !st?.ev) return;
    if (st.evCh && st.ev.length) { joins.push(st.ev.join(' ')); if (st.evK === 'printf' && st.ev.length > 1) { let ai = 1; const f = st.ev[0].replace(/%(?:%|[^a-zA-Z%]*[a-zA-Z])/g, (m) => (m === '%%' ? '%' : (st.ev[ai++] ?? ''))); joins.push(ai < st.ev.length ? f + st.ev.slice(ai).join('') : f); } }
    st.ev = null; st.evCh = false; st.evK = ''; st.evSkip = false;
  };
  const finWord = (st, sep = '') => {
    if (!st) return;
    if (st.w) {
      words.push({ w: st.w, changed: st.changed, unqGlob: st.unqGlob });
      const isFd = joins && (sep === '<' || sep === '>') && /^\d+$/.test(st.w);
      if (joins && st.evSkip) st.evSkip = false;
      else if (joins && st.ev) { if (!isFd && !(st.ev.length === 0 && st.w === '--' && (st.evK === 'eval' || st.evK === 'printf'))) { st.ev.push(st.w); if (st.changed) st.evCh = true; } }
      else if (joins && !isFd) { const bw = st.w.includes('$') ? stripVarSegs(st.w) : st.w; if (JOIN_BINS.has(bw)) { st.ev = []; st.evK = bw; } }
      st.w = ''; st.changed = false; st.unqGlob = false;
    }
    if (sep === '<' || sep === '>') { if (st.ev) st.evSkip = true; } else if (!sep || isCmdEnd(sep)) emitEv(st);
  };
  const mono = /[#`]|<<|\$[({']/.test(s); let u = mk(); let sq = null; let dq = null;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i]; let exS = null; let exD = null; let enS = null; let enD = null;
    if (sq) { if (c === "'") { exS = sq; sq = null; } else sq.w += c; }
    if (dq) {
      if (dq.esc) { dq.esc = false; if (c === '"' || c === '\\' || c === '$' || c === '`') dq.w += c; else if (c === '\r' && s[i + 1] === '\n') dq.skipLf = true; else if (c !== '\n') dq.w += `\\${c}`; }
      else if (dq.skipLf && c === '\n') dq.skipLf = false; else if (c === '\\') dq.esc = true; else if (c === '"') { exD = dq; dq = null; } else dq.w += c;
    }
    if (u) {
      if (u.esc) { u.esc = false; u.changed = true; if (c === '\r' && s[i + 1] === '\n') u.skipLf = true; else if (c !== '\n') u.w += c; }
      else if (u.skipLf && c === '\n') u.skipLf = false; else if (c === '\\') u.esc = true;
      else if (c === "'") { enS = u; enS.changed = true; u = null; } else if (c === '"') { enD = u; enD.changed = true; u = null; }
      else if (isMonoSep(c)) { finWord(u, c === '&' && (s[i - 1] === '>' || s[i + 1] === '>') ? '>' : c); if (!u.ev) u = mk(); }
      else { if (c === '#' && !u.w) emitEv(u); if (c === '*' || c === '?' || c === '[' || c === '{') u.unqGlob = true; u.w += c; }
    }
    if (enS) sq = enS; if (enD) dq = enD;
    const ex = exS || exD; if (ex) { if (!u) u = ex; else if (ex.ev && (!u.ev || (ex.evK === 'eval' && u.evK !== 'eval'))) { finWord(u); u = ex; } else finWord(ex); }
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

const stripShellEsc = (s) => s.replace(/\\\r?\n|\\([\s\S])/g, '$1').replace(/["']/g, '');
const matchShellRe = (re, s) => { if (re.test(s)) return true; const e = stripShellEsc(s); return re.test(e) || (e.includes('$') && re.test(stripVarSegs(e))); };
const hasDotOrPosix = (s) => s.includes('.') || /\[[:.=]/.test(s);
const isOverflowDotThreat = (cand, dotglob) => hasDotOrPosix(cand) || (dotglob && /[*?[@+!]/.test(cand));

function prepareShellSources(cmd) {
  if (hasAmbiguousAnsiC(cmd)) return { srcs: [], nestOverflow: true, dotglob: false };
  const dec0 = decodeBashAnsiCQuotes(cmd); const srcs = []; const seenSrc = new Set(); const queue = [];
  let charBudget = Math.min(2_097_152, Math.max(16_384, cmd.length * 8)); let nestOverflow = false;
  const enqueue = (s, depth, fromAnsiC) => {
    if (!s || seenSrc.has(s)) return;
    if (depth > 0 && s.length > charBudget) { if (hasDotOrPosix(s) || s.includes("$'") || s.includes("\\$'") || DOTGLOB_RE.test(s)) nestOverflow = true; return; }
    seenSrc.add(s); if (depth > 0) charBudget -= s.length;
    const entry = { s, depth, fromAnsiC, toks: null, mwords: null }; srcs.push(entry); queue.push(entry);
  };
  const tryDecode = (t, depth) => {
    if (hasAmbiguousAnsiC(t)) { nestOverflow = true; return; }
    const td = decodeBashAnsiCQuotes(t); if (td !== t) enqueue(td, depth, true);
    if (t.includes("\\$'")) { const u = unescapeNestedAnsiC(t); if (hasAmbiguousAnsiC(u)) { nestOverflow = true; return; } const ud = decodeBashAnsiCQuotes(u); if (ud !== u) enqueue(ud, depth, true); }
  };
  enqueue(cmd, 0, false); if (dec0 !== cmd) enqueue(dec0, 0, true);
  for (let qi = 0; qi < queue.length; qi += 1) {
    const entry = queue[qi]; const { s, depth, fromAnsiC } = entry;
    if (depth >= 3 || !matchShellRe(NESTED_SH_RE, s)) continue;
    const joins = []; entry.mwords = monotoneShellWords(s, joins); const nextToks = new Set();
    if (s.includes('$(') || s.includes('${')) { entry.toks = shellTokens(s); for (const t of entry.toks) if (t && t.length < s.length) nextToks.add(t); }
    for (const { w, changed } of entry.mwords) if (changed && w.length < s.length) nextToks.add(w);
    for (const j of joins) if (j && j !== s) nextToks.add(j);
    if (s.includes("\\$'") && /[#`]|<<|\$[({]/.test(s)) tryDecode(s, depth + 1);
    for (const t of nextToks) { if (/[\s;&|<>'"\\$[\]{}()*?]/.test(t)) { enqueue(t, depth + 1, fromAnsiC); tryDecode(t, depth + 1); } }
  }
  return { srcs, nestOverflow, dotglob: srcs.some(({ s }) => matchShellRe(DOTGLOB_RE, s)) };
}

function collectShellWords(srcs, dotglob = false) {
  const rawCands = new Set(); const decCands = new Set();
  const addWord = (set, w, allowBareGlob = true) => {
    if (typeof w !== 'string' || !w) return;
    const stripped = w.replace(/^[0-9]*[<>]+/, '').replace(/["']/g, ''); if (!stripped) return;
    const ok = (z) => z && (allowBareGlob || !/^[*?]+$/.test(z));
    const addOne = (x) => {
      if (!ok(x)) return; set.add(x);
      const nv = x.includes('$') ? stripVarSegs(x) : ''; if (!nv || nv === x) return;
      if (!x.includes('/') && !x.includes('\\')) { if (ok(nv)) decCands.add(nv); return; }
      if (ok(nv)) set.add(nv);
      if (nv.includes('.')) for (const seg of x.split(/[/\\]+/)) if (seg.includes('$')) { const ns = stripVarSegs(seg); if (ns !== seg && ok(ns)) decCands.add(ns); }
    };
    const push = (v) => { addOne(v); if (v.includes('\\')) { addOne(v.replace(/\\(.)/g, '$1')); addOne(v.replace(/\\+/g, '')); } };
    push(stripped); const eq = stripped.indexOf('='); if (eq > 0 && eq < stripped.length - 1) push(stripped.slice(eq + 1));
  };
  for (const entry of srcs) {
    if (!dotglob && !hasDotOrPosix(entry.s)) continue;
    const dst = entry.fromAnsiC ? decCands : rawCands;
    if (entry.toks || entry.s.includes('$(') || entry.s.includes('${')) for (const tok of (entry.toks ?? shellTokens(entry.s))) addWord(dst, tok, !dotglob);
    for (const { w, unqGlob } of (entry.mwords ?? monotoneShellWords(entry.s))) addWord(dst, w, !dotglob || unqGlob);
    for (const rawWord of splitRawShellWords(entry.s)) addWord(dst, rawWord, !dotglob);
  }
  return { rawCands, decCands };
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
