// Pure shell path predicates, patch path extraction, and bounded O(N) deep
// sub-token path extraction for non-read-only shell commands.
// Leaf module importing only `tokenizeShellWords` from `./shell-words.mjs`.

import { tokenizeShellWords } from './shell-words.mjs';

export function collectPatchPaths(text, out) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    for (const prefix of ['*** Add File: ', '*** Update File: ', '*** Delete File: ', '*** Move to: ']) {
      if (line.startsWith(prefix)) {
        const path = line.slice(prefix.length).trim();
        if (path) out.add(path);
      }
    }
  }
}

export function looksPathLike(value) {
  return (
    !value.startsWith('-') &&
    !value.includes('=') &&
    /^[A-Za-z0-9_./@+-]+$/.test(value) &&
    (/[/\\]/.test(value) || /\.[A-Za-z0-9]+$/.test(value))
  );
}

export function looksBarePathLike(value) {
  return !value.startsWith('-') && !value.includes('=') && /^[A-Za-z0-9_./@+-]+$/.test(value);
}

export function keyValuePath(value) {
  const match = value.match(/^(?:--?[A-Za-z0-9_-]+|[A-Za-z_][A-Za-z0-9_-]*)=(.+)$/);
  if (!match) return null;
  const path = match[1].replace(/^["']|["']$/g, '');
  return looksPathLike(path) ? path : null;
}

const SPACED_PATH_PREFIX_RE = /^(?:\/|\.\.?\/|[A-Za-z0-9_.][A-Za-z0-9_. -]*\/)/;
const SPACED_PATH_FORBIDDEN_RE = /[\r\n\0;|&()<>='"`]/;
const SPACED_BARE_DIR_RE = /^[A-Za-z0-9_.][A-Za-z0-9_. -]*$/;
const SIMPLE_VAR_ASSIGN_RE = /^([A-Za-z_][A-Za-z0-9_]*)=(.+)$/;
const PERL_Q_DELIMS = '@+-_%.#!^~';
const MAX_TRACKED_VARS = 32;
const MAX_TRACKED_VAR_LEN = 2048;

const DIR_KV_KEYS = new Set([
  '--chdir', '--work-tree', '--git-dir', '--directory', '--chroot',
  'GIT_WORK_TREE', 'GIT_DIR', '-C', '-D', '-R',
]);
const DEEP_DIR_EXPECT_WORDS = new Set([
  'cd', 'pushd', '-C', '-D', '-R',
  '--chdir', '--work-tree', '--git-dir', '--directory', '--chroot',
]);
const CD_SKIP_FLAGS = new Set(['-L', '-P', '-e', '-@', '--']);

const isAsciiLetter = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isDirFlagChar = (ch) => ch === 'C' || ch === 'D' || ch === 'R';
const isFileFlagChar = (ch) => ch === 'o' || ch === 'O' || ch === 'f' || ch === 'd';
const isStmtSeparator = (c) => c === 10 || c === 13 || c === 38 || c === 40 || c === 41 || c === 59 || c === 124;
const isDirKvKey = (key) =>
  DIR_KV_KEYS.has(key) || (key.length >= 3 && '--chdir'.startsWith(key)) || (key.length >= 5 && '--chroot'.startsWith(key));

function isSubTokenDelimiter(code) {
  return (
    code <= 32 ||
    code === 33 || code === 34 || code === 35 || code === 36 || code === 38 || code === 39 ||
    code === 40 || code === 41 || code === 42 || code === 44 || code === 59 ||
    code === 60 || code === 62 || code === 63 || code === 91 || code === 92 || code === 93 ||
    code === 94 || code === 96 || code === 123 || code === 124 || code === 125 || code === 126
  );
}

function stripFileUrl(raw) {
  if (!raw.startsWith('file://')) return null;
  let rest = raw.startsWith('file://localhost/') ? raw.slice('file://localhost'.length) : raw.slice('file://'.length);
  if (rest.includes('%')) {
    try { rest = decodeURIComponent(rest); } catch { /* leave malformed percent sequence unchanged */ }
  }
  return rest;
}

function unwrapPerlQuote(sub) {
  if (sub.length < 4 || sub.charCodeAt(0) !== 113) return null;
  const c1 = sub[1];
  const dIdx = (c1 === 'q' || c1 === 'r' || c1 === 'x' || c1 === 'w') ? 2 : 1;
  if (sub.length < dIdx + 3) return null;
  const delim = sub[dIdx];
  return PERL_Q_DELIMS.includes(delim) && sub[sub.length - 1] === delim ? sub.slice(dIdx + 1, -1) : null;
}

function trimSpacedCandidate(raw) {
  let start = 0;
  let end = raw.length;
  while (start < end && raw.charCodeAt(start) === 32) start += 1;
  while (end > start && (raw.charCodeAt(end - 1) === 32 || raw.charCodeAt(end - 1) === 44)) end -= 1;
  return start === 0 && end === raw.length ? raw : raw.slice(start, end);
}

function emitSpacedPath(raw, out, seen, allowBareDir = false) {
  const clean = trimSpacedCandidate(stripFileUrl(raw) ?? raw);
  if (clean.length < 2 || clean.charCodeAt(0) === 45 || seen.has(clean) || SPACED_PATH_FORBIDDEN_RE.test(clean)) return false;
  const matches = clean.includes('/') ? SPACED_PATH_PREFIX_RE.test(clean) : (allowBareDir && SPACED_BARE_DIR_RE.test(clean));
  if (!matches) return false;
  seen.add(clean);
  out.add(clean);
  return true;
}

function emitPathOrSpaced(raw, out, seen, allowBareDir = false) {
  if (!raw) return false;
  const normalized = stripFileUrl(raw) ?? raw;
  if (looksPathLike(normalized) || (allowBareDir && looksBarePathLike(normalized))) {
    out.add(normalized);
    if (seen) seen.add(normalized);
    return true;
  }
  return Boolean(seen && normalized.includes(' ') && emitSpacedPath(normalized, out, seen, allowBareDir));
}

export function emitAttachedShortFlagPaths(token, out, seen = null) {
  if (token.length <= 2 || token.charCodeAt(0) !== 45 || token.charCodeAt(1) === 45) return;
  if (!isAsciiLetter(token.charCodeAt(1))) return;
  const c1 = token[1];
  const singleTail = token.slice(2);
  if (singleTail.startsWith('file://')) { emitPathOrSpaced(singleTail, out, seen, isDirFlagChar(c1)); return; }
  let runEnd = 2;
  while (runEnd < token.length && isAsciiLetter(token.charCodeAt(runEnd))) runEnd += 1;
  if (runEnd === 2 || isDirFlagChar(c1)) { emitPathOrSpaced(singleTail, out, seen, isDirFlagChar(c1)); return; }
  const nextCh = runEnd < token.length ? token[runEnd] : '';
  if ((c1 === 'o' || c1 === 'f') && !(nextCh === '.' && (token[runEnd - 1] === 'f' || token[runEnd - 1] === 'o'))) {
    emitPathOrSpaced(singleTail, out, seen, false);
    return;
  }
  for (let k = 2; k < runEnd; k += 1) {
    if (isDirFlagChar(token[k]) && k + 1 < token.length) { emitPathOrSpaced(token.slice(k + 1), out, seen, true); return; }
  }
  if (nextCh === '.' || nextCh === '\\') { emitPathOrSpaced(token.slice(runEnd), out, seen, false); return; }
  if (nextCh === '/' && isFileFlagChar(token[runEnd - 1])) { emitPathOrSpaced(token.slice(runEnd), out, seen, false); return; }
  for (let k = 2; k < runEnd; k += 1) {
    if (isFileFlagChar(token[k]) && k + 1 < token.length) {
      const tail = token.slice(k + 1);
      if (tail.includes('/')) { emitPathOrSpaced(tail, out, seen, false); return; }
    }
  }
  if (nextCh === '/') { emitPathOrSpaced(token.slice(runEnd), out, seen, false); return; }
  emitPathOrSpaced(singleTail, out, seen, false);
}

function emitKvRhs(raw, out, seen) {
  const eq = raw.indexOf('=');
  if (eq < 0 || eq + 1 >= raw.length) return false;
  const rhs = raw.slice(eq + 1).replace(/^["']|["']$/g, '');
  return rhs ? emitPathOrSpaced(rhs, out, seen, isDirKvKey(raw.slice(0, eq))) : false;
}

function emitDeepSpacedCandidate(raw, out, seen) {
  if (raw.length < 2) return;
  if (raw.startsWith('file://')) { emitPathOrSpaced(raw, out, seen, false); return; }
  if (emitSpacedPath(raw, out, seen)) return;
  if (raw.includes('=') && emitKvRhs(raw, out, seen)) return;
  const colon = raw.indexOf(':');
  if (colon > 0 && !raw.includes('://') && !raw.slice(0, colon).includes('/')) {
    if (emitPathOrSpaced(raw.slice(colon + 1), out, seen, false)) return;
  }
  emitAttachedShortFlagPaths(raw, out, seen);
}

function emitCandidateSubToken(sub, out, seen) {
  if (sub.length < 2 || seen.has(sub)) return;
  seen.add(sub);
  if (sub.startsWith('file://')) { emitPathOrSpaced(sub, out, seen, false); return; }
  const perlInner = unwrapPerlQuote(sub);
  if (perlInner !== null) { emitPathOrSpaced(perlInner, out, seen, false); return; }
  if (sub.includes(':') && !sub.includes('://')) {
    for (const part of sub.split(':')) {
      if (part.length < 2 || seen.has(part)) continue;
      seen.add(part);
      if (part.includes('=') && emitKvRhs(part, out, seen)) continue;
      const p0 = part[0];
      if ((p0 === '-' || p0 === '=' || p0 === '+' || p0 === '?') && part.length >= 3) {
        if (emitPathOrSpaced(part.slice(1), out, seen, false)) continue;
      }
      if (looksPathLike(part)) out.add(part);
    }
    return;
  }
  if (sub.includes('=')) { emitKvRhs(sub, out, seen); return; }
  if (looksPathLike(sub)) { out.add(sub); return; }
  emitAttachedShortFlagPaths(sub, out, seen);
}

function recordSimpleVarAssign(token, assignedVars) {
  if (!assignedVars || assignedVars.size >= MAX_TRACKED_VARS || token.length > MAX_TRACKED_VAR_LEN || !token.includes('=')) return;
  const m = SIMPLE_VAR_ASSIGN_RE.exec(token);
  if (m) assignedVars.set(m[1], m[2].replace(/^["']|["']$/g, ''));
}

function emitParamOperand(operand, out, seen) {
  if (!operand || operand.length < 2) return;
  const clean = operand.replace(/^["']|["']$/g, '');
  if (!clean) return;
  if (clean.includes(' ') || clean.startsWith('file://') || clean.includes(':')) emitDeepSpacedCandidate(clean, out, seen);
  else emitCandidateSubToken(clean, out, seen);
}

function emitParamExpansionBody(body, out, seen, assignedVars) {
  if (body.length < 2) return;
  const c0 = body.charCodeAt(0);
  if (!isAsciiLetter(c0) && c0 !== 95) return;
  let nameEnd = 1;
  while (nameEnd < body.length) {
    const c = body.charCodeAt(nameEnd);
    if (isAsciiLetter(c) || (c >= 48 && c <= 57) || c === 95) nameEnd += 1;
    else break;
  }
  if (nameEnd >= body.length) return;
  const varName = body.slice(0, nameEnd);
  const rest = body.slice(nameEnd);
  const r0 = rest[0];
  if (r0 === ':' && (rest[1] === '-' || rest[1] === '=' || rest[1] === '+' || rest[1] === '?')) {
    emitParamOperand(rest.slice(2), out, seen); return;
  }
  if (r0 === '-' || r0 === '=' || r0 === '+' || r0 === '?') {
    emitParamOperand(rest.slice(1), out, seen); return;
  }
  if (r0 === '/') {
    const isAll = rest[1] === '/';
    const sep = rest.indexOf('/', isAll ? 2 : 1);
    if (sep === -1) return;
    const pat = rest.slice(isAll ? 2 : 1, sep);
    const rep = rest.slice(sep + 1);
    emitParamOperand(rep, out, seen);
    if (assignedVars?.has(varName) && pat && rep.length <= MAX_TRACKED_VAR_LEN) {
      const val = assignedVars.get(varName);
      if (val.length + rep.length <= MAX_TRACKED_VAR_LEN * 2) {
        emitParamOperand(isAll ? val.split(pat).join(rep) : val.replace(pat, () => rep), out, seen);
      }
    }
    return;
  }
  if (r0 === '#' || r0 === '%') {
    const pat = rest.slice(rest[1] === r0 ? 2 : 1);
    emitParamOperand(pat, out, seen);
    if (assignedVars?.has(varName) && pat) {
      const val = assignedVars.get(varName);
      if (r0 === '#' && val.startsWith(pat)) emitParamOperand(val.slice(pat.length), out, seen);
      else if (r0 === '%' && val.endsWith(pat)) emitParamOperand(val.slice(0, val.length - pat.length), out, seen);
    }
  }
}

function scanParamExpansions(s, out, seen, assignedVars) {
  let nextClose = -1;
  let nextNl = -1;
  for (let pos = 0; pos < s.length; ) {
    const open = s.indexOf('${', pos);
    if (open === -1) break;
    if (nextClose < open + 2) {
      nextClose = s.indexOf('}', open + 2);
      if (nextClose === -1) break;
    }
    if (nextNl !== -2 && nextNl < open + 2) {
      const foundNl = s.indexOf('\n', open + 2);
      nextNl = foundNl === -1 ? -2 : foundNl;
    }
    if (nextNl >= 0 && nextNl < nextClose) { pos = nextNl + 1; continue; }
    emitParamExpansionBody(s.slice(open + 2, nextClose), out, seen, assignedVars);
    pos = nextClose + 1;
  }
}

function scanQuotedLiteralSpans(s, out, seen) {
  let quote = 0;
  let start = 0;
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code === 10 || code === 13) { quote = 0; continue; }
    if (quote === 0) {
      if (code === 34 || code === 39 || code === 96) { quote = code; start = i + 1; }
      continue;
    }
    if (code === 92) {
      if (i + 1 < s.length && s.charCodeAt(i + 1) !== 10 && s.charCodeAt(i + 1) !== 13) i += 1;
      continue;
    }
    if (code === quote) {
      if (i - start >= 2) {
        const span = s.slice(start, i);
        if (span.includes(' ') || span.startsWith('file://') || span.includes(':')) emitDeepSpacedCandidate(span, out, seen);
        else emitCandidateSubToken(span, out, seen);
      }
      quote = 0;
    }
  }
}

export function collectDeepTextPaths(text, out, seen = new Set(), assignedVars = null) {
  const s = String(text ?? '');
  const vars = assignedVars ?? new Map();
  let start = -1, hasQuote = false, hasQuoteOrEscape = false, hasParamExp = false, expectBareDir = false;
  for (let i = 0; i <= s.length; i += 1) {
    const code = i < s.length ? s.charCodeAt(i) : 32;
    if (code === 34 || code === 39 || code === 96) { hasQuote = true; hasQuoteOrEscape = true; }
    else if (code === 92) hasQuoteOrEscape = true;
    else if (code === 36 && i + 1 < s.length && s.charCodeAt(i + 1) === 123) hasParamExp = true;
    if (isSubTokenDelimiter(code)) {
      if (start !== -1) {
        const sub = s.slice(start, i);
        if (sub.includes('=')) recordSimpleVarAssign(sub, vars);
        if (expectBareDir && !CD_SKIP_FLAGS.has(sub)) {
          if (sub !== '-' && looksBarePathLike(sub)) out.add(sub);
          expectBareDir = false;
        }
        if (DEEP_DIR_EXPECT_WORDS.has(sub)) expectBareDir = true;
        emitCandidateSubToken(sub, out, seen);
        start = -1;
      }
      if (isStmtSeparator(code)) expectBareDir = false;
    } else if (start === -1) {
      start = i;
    }
  }
  if (hasParamExp) scanParamExpansions(s, out, seen, vars);
  if (hasQuote) scanQuotedLiteralSpans(s, out, seen);
  if (!hasQuoteOrEscape) return;
  let passBExpectDir = false;
  for (const w of tokenizeShellWords(s, { keepEmpty: false })) {
    if (passBExpectDir && !CD_SKIP_FLAGS.has(w)) {
      if (w !== '-') emitPathOrSpaced(w, out, seen, true);
      passBExpectDir = false;
    }
    if (DEEP_DIR_EXPECT_WORDS.has(w)) passBExpectDir = true;
    if (w.length < 2 || seen.has(w)) continue;
    if (w.includes(' ')) {
      emitDeepSpacedCandidate(w, out, seen);
      if (w.includes('"') || w.includes("'") || w.includes('`')) scanQuotedLiteralSpans(w, out, seen);
      seen.add(w);
      continue;
    }
    emitCandidateSubToken(w, out, seen);
  }
}

export function collectTokenAndQuotedPaths(stripped, out, { rawText = null, deep = false, hasHeredoc = false } = {}) {
  const deepSeen = deep ? new Set() : null;
  const assignedVars = deep ? new Map() : null;
  const quotedPathPattern = /["'`]([^"'`\n/\\]*[/\\][^"'`\n]*)["'`]/g;
  let quoted;
  while ((quoted = quotedPathPattern.exec(stripped)) !== null) {
    if (looksPathLike(quoted[1])) out.add(quoted[1]);
    else if (deep) emitDeepSpacedCandidate(quoted[1], out, deepSeen);
  }
  const seenTokens = new Set();
  for (const token of tokenizeShellWords(stripped, { keepEmpty: false })) {
    if (deep) recordSimpleVarAssign(token, assignedVars);
    if (seenTokens.has(token)) continue;
    seenTokens.add(token);
    const path = keyValuePath(token);
    if (path) out.add(path);
    else if (looksPathLike(token) || looksBarePathLike(token)) out.add(token);
    else if (deep) {
      if (token.includes(' ')) emitDeepSpacedCandidate(token, out, deepSeen);
      else emitAttachedShortFlagPaths(token, out, deepSeen);
      collectDeepTextPaths(token, out, deepSeen, assignedVars);
    }
  }
  if (deep && hasHeredoc && rawText !== null && rawText.length > stripped.length) {
    collectDeepTextPaths(rawText, out, deepSeen, assignedVars);
  }
}
