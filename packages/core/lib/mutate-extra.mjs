// Extra fallback mutation operators and multiline export tracking for @adlc/core.
// Used when primary operators and value-substitute emit zero mutants on a line.

import { scanJsLexemes } from './js-lexer.mjs';

function masksFor(line, ctx) {
  if (typeof ctx?.codeMask === 'string' && typeof ctx?.commentFreeMask === 'string') {
    return { masked: ctx.codeMask, commentFree: ctx.commentFreeMask };
  }
  const scan = scanJsLexemes(line);
  return {
    masked: typeof ctx?.codeMask === 'string' ? ctx.codeMask : scan.codeMask,
    commentFree: typeof ctx?.commentFreeMask === 'string' ? ctx.commentFreeMask : scan.commentFreeMask,
  };
}

/**
 * Identify 0-based line indices strictly inside a multi-line `export { ... }`
 * or `export { ... } from '...'` block (excluding opening `{` and closing `}`).
 */
export function computeMultilineExportLines(codeLines) {
  const inside = new Set();
  let inBlock = false;
  for (let i = 0; i < codeLines.length; i += 1) {
    const line = codeLines[i] ?? '';
    if (inBlock) {
      if (line.includes('}')) {
        inBlock = false;
      } else {
        inside.add(i);
      }
      continue;
    }
    if (/^\s*export\s*\{[^}]*$/.test(line)) {
      inBlock = true;
    }
  }
  return inside;
}

const IDENT = '[A-Za-z_$][\\w$]*';
const MULTILINE_EXPORT_MEMBER_RE = new RegExp(
  `^(\\s*)(?:type\\s+)?${IDENT}(?:\\s+as\\s+${IDENT})?(?:\\s*,\\s*(?:type\\s+)?${IDENT}(?:\\s+as\\s+${IDENT})?)*\\s*,?$`,
);
const PROP_STRING_RE = /(?:([A-Za-z_$][\w$]*)|(['"])( *)\2)\s*:\s*(['"])( +)\4/g;
const STRING_ELEM_RE = /^(\s*)(['"])( +)\2\s*,?$/;
const SKIP_STRING_LINE_PREFIX_RE = /^\s*(?:const|let|var|return|throw|import|export|console)\b/;
const THROW_STMT_RE = /^(\s*)throw\s+\S[^;\r\n]*;$/;
const CONDITIONAL_SPREAD_RE = /(\.\.\.\(\s*)([^?;{}\r\n]+?)(\s*\?)/;

export function dropReexport(line, ctx) {
  const { masked } = masksFor(line, ctx);
  const trimmedEnd = masked.trimEnd();
  if (!trimmedEnd) return null;

  const wild = trimmedEnd.match(/^(\s*)export\s+\*(?:\s+as\s+[A-Za-z_$][\w$]*)?\s+from\s+(['"])[^'"\r\n]*\2\s*;?$/);
  if (wild) {
    return `${line.slice(0, wild[1].length)}/* reexport-drop */${line.slice(trimmedEnd.length)}`;
  }

  const named = trimmedEnd.match(/^(\s*)export\s*\{([^}]*)\}(?:\s*from\s*(['"])[^'"\r\n]*\3)?\s*;?$/);
  if (named && /[A-Za-z_$][\w$]*/.test(named[2])) {
    return `${line.slice(0, named[1].length)}/* reexport-drop */${line.slice(trimmedEnd.length)}`;
  }

  if (ctx?.inMultilineExport === true) {
    const member = trimmedEnd.match(MULTILINE_EXPORT_MEMBER_RE);
    if (member) {
      return `${line.slice(0, member[1].length)}/* reexport-drop */${line.slice(trimmedEnd.length)}`;
    }
  }

  return null;
}

export function clearStringEntry(line, ctx) {
  const { masked, commentFree } = masksFor(line, ctx);
  if (!masked.includes("'") && !masked.includes('"')) return null;
  const trimmedEnd = masked.trimEnd();
  if (!trimmedEnd || SKIP_STRING_LINE_PREFIX_RE.test(trimmedEnd)) return null;

  const elem = trimmedEnd.match(STRING_ELEM_RE);
  if (elem) {
    const qStart = elem[1].length;
    const qChar = elem[2];
    const qEnd = qStart + 1 + elem[3].length;
    if (line[qStart] === qChar && line[qEnd] === qChar) {
      return line.slice(0, qStart + 1) + line.slice(qEnd);
    }
  }

  PROP_STRING_RE.lastIndex = 0;
  for (const m of masked.matchAll(PROP_STRING_RE)) {
    let prev = m.index - 1;
    while (prev >= 0 && /\s/.test(masked[prev])) prev -= 1;
    if (prev !== -1 && masked[prev] !== '{' && masked[prev] !== ',') continue;

    let propKey = m[1];
    if (!propKey) {
      const keyOpen = m.index;
      const keyClose = keyOpen + 1 + m[3].length;
      propKey = commentFree.slice(keyOpen + 1, keyClose);
    }
    if (propKey === 'encoding' || propKey === 'stdio') continue;

    const valClose = m.index + m[0].length - 1;
    const valOpen = valClose - 1 - m[5].length;
    const qChar = m[4];
    if (line[valOpen] === qChar && line[valClose] === qChar) {
      return line.slice(0, valOpen + 1) + line.slice(valClose);
    }
  }

  return null;
}

export function dropThrowStmt(line, ctx) {
  const { masked } = masksFor(line, ctx);
  const trimmedEnd = masked.trimEnd();
  const m = trimmedEnd.match(THROW_STMT_RE);
  if (!m) return null;
  return `${line.slice(0, m[1].length)}/* throw-drop */;${line.slice(trimmedEnd.length)}`;
}

export function invertConditionalSpread(line, ctx) {
  const { masked } = masksFor(line, ctx);
  const m = masked.match(CONDITIONAL_SPREAD_RE);
  if (!m) return null;
  let depth = 0;
  for (const ch of m[2]) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    if (depth < 0) return null;
  }
  if (depth !== 0) return null;
  const condStart = m.index + m[1].length;
  const condEnd = condStart + m[2].length;
  const cond = line.slice(condStart, condEnd);
  if (!cond.trim()) return null;
  return `${line.slice(0, condStart)}!(${cond})${line.slice(condEnd)}`;
}

export const EXTRA_FALLBACK_OPERATORS = Object.freeze([
  Object.freeze({ name: 'reexport-drop', apply: dropReexport }),
  Object.freeze({ name: 'string-entry-clear', apply: clearStringEntry }),
  Object.freeze({ name: 'throw-drop', apply: dropThrowStmt }),
  Object.freeze({ name: 'conditional-spread-invert', apply: invertConditionalSpread }),
]);
