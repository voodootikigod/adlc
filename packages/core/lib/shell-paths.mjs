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

const ATTACHED_BUNDLED_FLAG_PATH_RE = /^-[A-Za-z]{2,8}([./\\].+)$/;
const SPACED_PATH_PREFIX_RE = /^(?:\/|\.\.?\/|[A-Za-z0-9_.-]+\/)/;
const SPACED_PATH_FORBIDDEN_RE = /[\r\n\0;|&()<>]/;

function isSubTokenDelimiter(code) {
  return (
    code <= 32 ||
    code === 33 || code === 34 || code === 36 || code === 38 || code === 39 ||
    code === 40 || code === 41 || code === 42 || code === 44 || code === 59 ||
    code === 60 || code === 62 || code === 63 || code === 91 || code === 93 ||
    code === 96 || code === 123 || code === 124 || code === 125
  );
}

function emitSpacedPath(raw, out, seen) {
  let end = raw.length;
  while (end > 0 && raw.charCodeAt(end - 1) === 44) end -= 1;
  const clean = end === raw.length ? raw : raw.slice(0, end);
  if (clean.length >= 2 && !seen.has(clean) && !SPACED_PATH_FORBIDDEN_RE.test(clean) && SPACED_PATH_PREFIX_RE.test(clean)) {
    seen.add(clean);
    out.add(clean);
  }
}

export function emitAttachedShortFlagPaths(token, out, seen = null) {
  if (token.length <= 2 || token.charCodeAt(0) !== 45 || token.charCodeAt(1) === 45) return;
  const c1 = token.charCodeAt(1);
  if (!((c1 >= 65 && c1 <= 90) || (c1 >= 97 && c1 <= 122))) return;
  const singleTail = token.slice(2);
  if (looksPathLike(singleTail)) out.add(singleTail);
  else if (seen && singleTail.includes(' ')) emitSpacedPath(singleTail, out, seen);
  const bundled = ATTACHED_BUNDLED_FLAG_PATH_RE.exec(token);
  if (bundled) {
    if (looksPathLike(bundled[1])) out.add(bundled[1]);
    else if (seen && bundled[1].includes(' ')) emitSpacedPath(bundled[1], out, seen);
  }
}

function emitCandidateSubToken(sub, out, seen) {
  if (sub.length < 2 || seen.has(sub)) return;
  seen.add(sub);
  if (sub.startsWith('file://')) {
    const rest = sub.startsWith('file://localhost/') ? sub.slice('file://localhost'.length) : sub.slice('file://'.length);
    if (looksPathLike(rest)) out.add(rest);
    return;
  }
  if (sub.includes(':') && !sub.includes('://')) {
    for (const part of sub.split(':')) {
      if (part.length < 2 || seen.has(part)) continue;
      seen.add(part);
      const kvPart = keyValuePath(part);
      if (kvPart) { out.add(kvPart); continue; }
      if (looksPathLike(part)) out.add(part);
    }
    return;
  }
  const kv = keyValuePath(sub);
  if (kv) { out.add(kv); return; }
  if (looksPathLike(sub)) { out.add(sub); return; }
  emitAttachedShortFlagPaths(sub, out);
}

export function collectDeepTextPaths(text, out, seen = new Set()) {
  const s = String(text ?? '');
  let start = -1;
  let hasQuoteOrEscape = false;
  for (let i = 0; i <= s.length; i += 1) {
    const code = i < s.length ? s.charCodeAt(i) : 32;
    if (code === 34 || code === 39 || code === 92) hasQuoteOrEscape = true;
    if (isSubTokenDelimiter(code)) {
      if (start !== -1) {
        emitCandidateSubToken(s.slice(start, i), out, seen);
        start = -1;
      }
    } else if (start === -1) {
      start = i;
    }
  }
  if (!hasQuoteOrEscape) return;
  for (const w of tokenizeShellWords(s, { keepEmpty: false })) {
    if (w.length < 2 || seen.has(w)) continue;
    if (w.includes(' ')) {
      emitSpacedPath(w, out, seen);
      const eq = w.indexOf('=');
      if (eq > 0 && eq + 1 < w.length) emitSpacedPath(w.slice(eq + 1).replace(/^["']|["']$/g, ''), out, seen);
      seen.add(w);
      continue;
    }
    emitCandidateSubToken(w, out, seen);
  }
}

export function collectTokenAndQuotedPaths(stripped, out, { rawText = null, deep = false, hasHeredoc = false } = {}) {
  const quotedPathPattern = /["'`]([^"'`\n/\\]*[/\\][^"'`\n]*)["'`]/g;
  let quoted;
  while ((quoted = quotedPathPattern.exec(stripped)) !== null) {
    if (looksPathLike(quoted[1])) out.add(quoted[1]);
  }
  const seenTokens = new Set();
  const deepSeen = deep ? new Set() : null;
  for (const token of tokenizeShellWords(stripped, { keepEmpty: false })) {
    if (seenTokens.has(token)) continue;
    seenTokens.add(token);
    const path = keyValuePath(token);
    if (path) out.add(path);
    else if (looksPathLike(token) || looksBarePathLike(token)) out.add(token);
    else if (deep) {
      if (token.includes(' ')) {
        emitSpacedPath(token, out, deepSeen);
        const eq = token.indexOf('=');
        if (eq > 0 && eq + 1 < token.length) emitSpacedPath(token.slice(eq + 1).replace(/^["']|["']$/g, ''), out, deepSeen);
      }
      emitAttachedShortFlagPaths(token, out, deepSeen);
      collectDeepTextPaths(token, out, deepSeen);
    }
  }
  if (deep && hasHeredoc && rawText !== null && rawText.length > stripped.length) {
    collectDeepTextPaths(rawText, out, deepSeen);
  }
}
