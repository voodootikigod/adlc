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

/** Strip backslash-newline line continuations inside an unquoted text body (preserving `\\`). */
export function stripUnquotedLineContinuations(text) {
  const s = String(text ?? '');
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\\') {
      if (s[i + 1] === '\n') { i += 1; continue; }
      out += s[i] + (s[i + 1] ?? '');
      i += 1;
      continue;
    }
    out += s[i];
  }
  return out;
}

/** Consume one heredoc body starting at `idx`, failing closed on split-delimiter continuations. */
export function consumeHeredocBody(s, startIdx, { delim, stripTabs, quoted }) {
  const bodyLines = [];
  const contParts = [];
  let idx = startIdx, inCont = false, matched = false, hasOpaqueSyntax = false, hasExpansion = false;
  while (idx < s.length) {
    const nlIdx = s.indexOf('\n', idx);
    const rawLine = s.slice(idx, nlIdx === -1 ? s.length : nlIdx);
    idx = nlIdx === -1 ? s.length : nlIdx + 1;
    const part = stripTabs && contParts.length === 0 ? rawLine.replace(/^\t+/, '') : rawLine;
    if (!quoted && nlIdx !== -1 && endsWithOddBackslashes(rawLine)) {
      hasOpaqueSyntax = true;
      inCont = true;
      if (part.length > 1) contParts.push(part.slice(0, -1));
      bodyLines.push(rawLine);
      continue;
    }
    const hadCont = inCont;
    const checkLine = hadCont ? `${contParts.join('')}${part}` : part;
    contParts.length = 0;
    inCont = false;
    if (checkLine === delim) {
      if (hadCont) return { idx, matched: false, failedClosed: true, hasOpaqueSyntax: true, hasExpansion: true };
      matched = true; break;
    }
    if (hadCont && (stripTabs ? rawLine.replace(/^\t+/, '') : rawLine) === delim) {
      return { idx, matched: false, failedClosed: true, hasOpaqueSyntax: true, hasExpansion: true };
    }
    if (!quoted) bodyLines.push(rawLine);
  }
  if (!quoted && bodyLines.length > 0) {
    if (hasUnquotedHeredocExpansion(stripUnquotedLineContinuations(bodyLines.join('\n')))) hasExpansion = true;
  }
  return { idx, matched, failedClosed: false, hasOpaqueSyntax, hasExpansion };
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

function isPrecededByFor(line, pos) {
  let p = pos - 1;
  while (p >= 0 && (line[p] === ' ' || line[p] === '\t')) p -= 1;
  if (p < 2 || line[p] !== 'r' || line[p - 1] !== 'o' || line[p - 2] !== 'f') return false;
  const b = p - 3 >= 0 ? line[p - 3] : '';
  return b === '' || b === ' ' || b === '\t' || b === '\n' || b === ';' || b === '&' || b === '|' || b === '(' || b === '{';
}

/**
 * Single-pass O(N) matcher identifying unquoted `((` indices on `line` whose
 * outer and inner `(` close at an adjacent `))` pair on the same line, with
 * no nested substitutions/quotes/process-substitutions/pipes (and no `;` unless
 * preceded by `for`). Only invoked when `line.includes('((')`.
 */
export function findMatchedArithOpens(line) {
  const opens = new Set();
  const stack = [];
  let quote = null;
  const F_DIRTY = 1, F_SEMI = 2;
  const mark = (bit) => { if (stack.length > 0) stack[stack.length - 1].flags |= bit; };
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote === "'") { if (c === "'") quote = null; continue; }
    if (quote === "$'") { if (c === '\\') { i += 1; continue; } if (c === "'") quote = null; continue; }
    if (quote === '"') {
      if (c === '\\') { i += 1; continue; }
      if (c === '$' || c === '`') {
        const sub = scanDoubleQuotedSubst(line, i, false);
        if (sub) { i = sub.end - 1; continue; }
      }
      if (c === '"') quote = null;
      continue;
    }
    if (c === '\\') { i += 1; continue; }
    if (c === '$' && line[i + 1] === "'") { mark(F_DIRTY); quote = "$'"; i += 1; continue; }
    if (c === '`') { mark(F_DIRTY); i = scanBacktickSpan(line, i, false).end - 1; continue; }
    if (c === "'" || c === '"') { mark(F_DIRTY); quote = c; continue; }
    if ((c === '<' || c === '>') && line[i + 1] === '(') {
      mark(F_DIRTY);
      stack.push({ pos: i + 1, flags: F_DIRTY, innerClose: -1 });
      i += 1;
      continue;
    }
    if (c === '$' && (line[i + 1] === '(' || line[i + 1] === '{' || line[i + 1] === '[')) {
      if (line[i + 1] === '(' && line[i + 2] === '(') continue;
      mark(F_DIRTY);
      if (line[i + 1] === '(') { stack.push({ pos: i + 1, flags: F_DIRTY, innerClose: -1 }); i += 1; }
      continue;
    }
    if (c === '|') { mark(F_DIRTY); continue; }
    if (c === ';') { mark(F_SEMI); continue; }
    if (c === '(') { stack.push({ pos: i, flags: 0, innerClose: -1 }); continue; }
    if (c === ')' && stack.length > 0) {
      const top = stack.pop();
      if (stack.length > 0) {
        const parent = stack[stack.length - 1];
        parent.flags |= top.flags;
        if (top.pos === parent.pos + 1) parent.innerClose = i;
      }
      if (top.innerClose === i - 1 && (top.flags & F_DIRTY) === 0) {
        if ((top.flags & F_SEMI) === 0 || isPrecededByFor(line, top.pos)) opens.add(top.pos);
      }
    }
  }
  return opens;
}
