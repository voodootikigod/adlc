// Pure O(N) POSIX/Bash glob-bracket, brace-expansion, and heredoc-body expansion predicates.
// Internal helper module importing only pure leaf quote scanners from shell-quotes.mjs.

import { scanBacktickSpan, scanDoubleQuotedSubst } from './shell-quotes.mjs';

export const EXPANSION_DOLLAR_NEXT = /^[A-Za-z_@*#?$!0-9-]$/;

export function hasClosingBracket(s, openIdx, memo = null) {
  if (memo && openIdx < memo.noCloseBracketUntil) return false;
  let inner = 0;
  let quote = null;
  for (let j = openIdx + 1; j < s.length; j += 1) {
    const ch = s[j];
    if (quote !== null) {
      if ((quote === '"' || quote === "$'") && ch === '\\') { j += 1; inner += 1; continue; }
      if (quote === '"' && (ch === '$' || ch === '`')) {
        const sub = scanDoubleQuotedSubst(s, j, false);
        if (sub) { j = sub.end - 1; inner += 1; continue; }
      }
      if (ch === (quote === "$'" ? "'" : quote)) { quote = null; continue; }
      inner += 1;
      continue;
    }
    if (ch === '\n') {
      if (memo && j > memo.noCloseBracketUntil) memo.noCloseBracketUntil = j;
      return false;
    }
    if (ch === '\\') { j += 1; inner += 1; continue; }
    if (ch === '$' && s[j + 1] === "'") { quote = "$'"; j += 1; inner += 1; continue; }
    if (ch === '`') { j = scanBacktickSpan(s, j, false).end - 1; inner += 1; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === ']' && inner > 0) return true;
    inner += 1;
  }
  if (memo && s.length > memo.noCloseBracketUntil) memo.noCloseBracketUntil = s.length;
  return false;
}

export function hasBraceExpansion(s, openIdx) {
  let depth = 1;
  let sawTopLevelSplit = false;
  let quote = null;
  for (let j = openIdx + 1; j < s.length; j += 1) {
    const ch = s[j];
    if (quote !== null) {
      if ((quote === '"' || quote === "$'") && ch === '\\') { j += 1; continue; }
      if (quote === '"' && (ch === '$' || ch === '`')) {
        const sub = scanDoubleQuotedSubst(s, j, false);
        if (sub) { j = sub.end - 1; continue; }
      }
      if (ch === (quote === "$'" ? "'" : quote)) quote = null;
      continue;
    }
    if (ch === '\n') return false;
    if (ch === '\\') { j += 1; continue; }
    if (ch === '$' && s[j + 1] === "'") { quote = "$'"; j += 1; continue; }
    if (ch === '`') { j = scanBacktickSpan(s, j, false).end - 1; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '{') { depth += 1; continue; }
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) return sawTopLevelSplit;
      continue;
    }
    if (depth === 1 && (ch === ',' || (ch === '.' && s[j + 1] === '.'))) sawTopLevelSplit = true;
  }
  return false;
}

export function hasAnyBraceExpansion(s, startIdx = 0) {
  const stack = [];
  let quote = null;
  for (let j = startIdx; j < s.length; j += 1) {
    const ch = s[j];
    if (quote !== null) {
      if ((quote === '"' || quote === "$'") && ch === '\\') { j += 1; continue; }
      if (quote === '"' && (ch === '$' || ch === '`')) {
        const sub = scanDoubleQuotedSubst(s, j, false);
        if (sub) { j = sub.end - 1; continue; }
      }
      if (ch === (quote === "$'" ? "'" : quote)) quote = null;
      continue;
    }
    if (ch === '\n') { stack.length = 0; continue; }
    if (ch === '\\') { j += 1; continue; }
    if (ch === '$' && s[j + 1] === "'") { quote = "$'"; j += 1; continue; }
    if (ch === '`') { j = scanBacktickSpan(s, j, false).end - 1; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '{') { stack.push(false); continue; }
    if (ch === '}') { if (stack.length > 0 && stack.pop()) return true; continue; }
    if (stack.length > 0 && (ch === ',' || (ch === '.' && s[j + 1] === '.'))) stack[stack.length - 1] = true;
  }
  return false;
}

export function hasUnquotedHeredocExpansion(body) {
  for (let k = 0; k < body.length; k += 1) {
    const ch = body[k];
    if (ch === '\\') { k += 1; continue; }
    if (ch === '`') return true;
    if (ch === '$') {
      const next = body[k + 1];
      if (next === '(' || next === '{' || next === '[' || (next !== undefined && EXPANSION_DOLLAR_NEXT.test(next))) {
        return true;
      }
    }
  }
  return false;
}

export function endsWithOddBackslashes(line) {
  let count = 0;
  for (let p = line.length - 1; p >= 0 && line[p] === '\\'; p -= 1) count += 1;
  return (count & 1) === 1;
}

/** Single-pass O(N) detector for Bash `{var}<` / `{var[...]}<` varfd redirects with nested/quoted brackets. */
export function hasAnyVarFdRedirect(line, startIdx = 0) {
  const stack = [];
  let quote = null;
  for (let j = startIdx; j < line.length; j += 1) {
    const ch = line[j];
    if (quote !== null) {
      if ((quote === '"' || quote === "$'") && ch === '\\') { j += 1; continue; }
      if (quote === '"' && (ch === '$' || ch === '`')) {
        const sub = scanDoubleQuotedSubst(line, j, false);
        if (sub) { j = sub.end - 1; continue; }
      }
      if (ch === (quote === "$'" ? "'" : quote)) quote = null;
      continue;
    }
    if (ch === '\\') { j += 1; continue; }
    if (ch === '$' && line[j + 1] === "'") { quote = "$'"; j += 1; continue; }
    if (ch === '`') { j = scanBacktickSpan(line, j, false).end - 1; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === '{') {
      let k = j + 1;
      const c0 = line.charCodeAt(k);
      if ((c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122) || c0 === 95) {
        k += 1;
        while (k < line.length) {
          const code = line.charCodeAt(k);
          if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95) k += 1;
          else break;
        }
        if (line[k] === '}' && (line[k + 1] === '<' || line[k + 1] === '>')) return true;
        if (line[k] === '[') { stack.push(true); j = k; continue; }
        j = k - 1;
      }
      continue;
    }
    if (ch === '[') { stack.push(false); continue; }
    if (ch === ']' && stack.length > 0 && stack.pop()) {
      if (line[j + 1] === '}' && (line[j + 2] === '<' || line[j + 2] === '>')) return true;
    }
  }
  return false;
}

/**
 * Return true when a top-level heredoc delimiter is missing, truncated at a
 * word-level paren/process-substitution boundary, or contains quoting/expansion
 * forms whose delimiter quote-removal differs from readShellWordAt.
 */
export function isUnsafeHeredocDelim(rawDelim, line, nextIndex) {
  if (rawDelim.length === 0) return true;
  const nextCh = line[nextIndex];
  if (nextCh === '(' || ((nextCh === '<' || nextCh === '>') && line[nextIndex + 1] === '(')) return true;
  return (
    rawDelim.includes("$'") ||
    rawDelim.includes('$"') ||
    rawDelim.includes('$(') ||
    rawDelim.includes('${') ||
    rawDelim.includes('$[') ||
    rawDelim.includes('`')
  );
}
