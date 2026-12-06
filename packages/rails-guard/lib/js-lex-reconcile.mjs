// js-lex-reconcile.mjs — Layer-1 O(N) post-lex reconciler inside rails-guard
// closing ECMAScript `\r`/`\u2028`/`\u2029` line-comment breaks and
// expression-position `}`-preceded division `/` without editing @adlc/core.

import {
  blankPreservingNewlines,
  hasReconcilableSpan,
  isDigitCode,
  isIdentPart,
  isIdentStart,
  isLineTermCode,
  isWsAt,
  scanIdentEnd,
  scanNumberEnd,
  scanRegexEnd,
  scanStringLiteral,
  scanUnicodeEscapeEnd,
} from './js-lex-helpers.mjs';

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'case', 'throw', 'typeof', 'void', 'delete',
  'in', 'instanceof', 'yield', 'await', 'new', 'else', 'do', 'default',
]);
const CTRL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with']);
const BLOCK_KEYWORDS = new Set(['else', 'try', 'catch', 'finally', 'do', 'static']);
const ASI_STMT_END_SIGS = new Set(['num', ')', ']', '}', '\'', '"', '`', '/', '++', '--']);
const NON_ASI_END_KEYWORDS = new Set([
  'case', 'throw', 'typeof', 'void', 'delete', 'in', 'instanceof',
  'await', 'new', 'else', 'do', 'default', 'export', 'import',
  'const', 'let', 'var', 'extends', 'of',
]);
const RET_TYPE_CONT_WORDS = new Set([
  'extends', 'is', 'asserts', 'readonly', 'keyof', 'typeof', 'new', 'abstract', 'infer', 'unique',
]);

function rescanReconciledJs(src, isTs) {
  const len = src.length;
  const spans = [];
  const codeParts = [];
  let line = 1;
  let codeStart = -1;

  let canStartRegex = true;
  let lastSig = '';
  let afterDot = false;
  let sawNewline = false;
  let lastWord = '';
  let stmtStart = true;
  let exportDecl = false;
  let exportDefault = false;
  let asyncWasStmt = false;
  let pendingFn = '';
  let fnAngleDepth = 0;
  let afterFnParen = '';
  let inFnRetType = false;
  let retExpectingType = false;

  const delimStack = [];
  const ternaryStack = [0];
  const parenStack = [];
  const classStack = [];
  const regexCache = { lineEnd: -1, failedOut: null, failedIn: null };

  const inStmtCtx = () => delimStack.length === 0 || delimStack[delimStack.length - 1] === 'stmt';
  const isStmtPosNow = () => inStmtCtx() && (
    stmtStart || exportDecl || exportDefault
    || (sawNewline && (ASI_STMT_END_SIGS.has(lastSig)
      || (lastSig === 'id' && !NON_ASI_END_KEYWORDS.has(lastWord))))
  );

  const setState = (regex, sig, opts = null) => {
    canStartRegex = regex;
    lastSig = sig;
    afterDot = opts?.dot ?? false;
    sawNewline = false;
    lastWord = opts?.word ?? '';
    stmtStart = opts?.stmtStart ?? false;
    if (!opts?.keepExport) { exportDecl = false; exportDefault = false; }
    if (!opts?.keepPendingFn) { pendingFn = ''; fnAngleDepth = 0; }
    if (!opts?.keepAfterFn) { afterFnParen = ''; inFnRetType = false; retExpectingType = false; }
  };

  const pushSpan = (kind, start, end, codeText) => {
    if (end <= start) return;
    const startLine = line;
    for (let k = start; k < end; k += 1) {
      if (src.charCodeAt(k) === 10) line += 1;
    }
    spans.push({ kind, start, end, startLine, endLine: line, text: src.slice(start, end) });
    codeParts.push(codeText);
  };

  const flushCode = (end) => {
    if (codeStart !== -1 && end > codeStart) {
      const slice = src.slice(codeStart, end);
      pushSpan('code', codeStart, end, slice);
    }
    codeStart = -1;
  };
  const markCode = (idx) => { if (codeStart === -1) codeStart = idx; };

  const scanTemplateChunk = (startIdx, openedWithBacktick) => {
    const innerStart = openedWithBacktick ? startIdx + 1 : startIdx;
    const lead = openedWithBacktick ? '`' : '';
    let j = innerStart;
    while (j < len) {
      const ch = src[j];
      if (ch === '\\') { j = j + 1 >= len ? len : j + 2; continue; }
      if (ch === '`') {
        const end = j + 1;
        pushSpan('template', startIdx, end, lead + blankPreservingNewlines(src.slice(innerStart, j)) + '`');
        setState(false, '`');
        return end;
      }
      if (ch === '$' && src[j + 1] === '{') {
        if (j > startIdx) {
          pushSpan('template', startIdx, j, lead + blankPreservingNewlines(src.slice(innerStart, j)));
        }
        pushSpan('code', j, j + 2, '${');
        delimStack.push('tmpl');
        ternaryStack.push(0);
        setState(true, '{');
        return j + 2;
      }
      j += 1;
    }
    pushSpan('template', startIdx, len, lead + blankPreservingNewlines(src.slice(innerStart, len)));
    return len;
  };

  let i = 0;
  if (len >= 2 && src[0] === '#' && src[1] === '!') {
    let end = 2;
    while (end < len && !isLineTermCode(src.charCodeAt(end))) end += 1;
    pushSpan('line-comment', 0, end, blankPreservingNewlines(src.slice(0, end)));
    i = end;
  }

  while (i < len) {
    const ch = src[i];
    const code = src.charCodeAt(i);
    const next = src[i + 1] ?? '';

    if (isWsAt(src, i)) {
      markCode(i);
      if (isLineTermCode(code)) sawNewline = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      flushCode(i);
      let end = i + 2;
      while (end < len && !isLineTermCode(src.charCodeAt(end))) end += 1;
      pushSpan('line-comment', i, end, blankPreservingNewlines(src.slice(i, end)));
      i = end;
      continue;
    }
    if (ch === '/' && next === '*') {
      flushCode(i);
      const close = src.indexOf('*/', i + 2);
      const end = close === -1 ? len : close + 2;
      for (let k = i + 2; k < end; k += 1) {
        if (isLineTermCode(src.charCodeAt(k))) { sawNewline = true; break; }
      }
      pushSpan('block-comment', i, end, blankPreservingNewlines(src.slice(i, end)));
      i = end;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      flushCode(i);
      const str = scanStringLiteral(src, i, len);
      pushSpan('string', i, str.end, str.codeText);
      const keepRet = inFnRetType;
      if (keepRet) retExpectingType = false;
      setState(false, ch, { keepAfterFn: keepRet, keepPendingFn: fnAngleDepth > 0 });
      i = str.end;
      continue;
    }
    if (ch === '`') { flushCode(i); i = scanTemplateChunk(i, true); continue; }
    if (ch === '/') {
      const isJsxClose = lastSig === '<' && (next === '>' || /^[A-Za-z_$][\w$.:-]*\s*>/.test(src.slice(i + 1, i + 64)));
      if (canStartRegex && !isJsxClose && !(next === '>' && lastSig === '}')) {
        const re = scanRegexEnd(src, i, regexCache);
        if (re !== null) {
          flushCode(i);
          pushSpan('regex', i, re.end, '/' + ' '.repeat(re.bodyEnd - (i + 1)) + src.slice(re.bodyEnd, re.end));
          setState(false, '/');
          i = re.end;
          continue;
        }
      }
      markCode(i);
      setState(true, '/');
      i += 1;
      continue;
    }
    if (ch === '#' && i + 1 < len && isIdentStart(src, i + 1)) {
      markCode(i);
      let j = i + 2;
      while (j < len && isIdentPart(src, j)) j += 1;
      setState(false, 'id');
      i = j;
      continue;
    }
    if (isIdentStart(src, i) || (code === 92 && scanUnicodeEscapeEnd(src, i, len) > 0)) {
      markCode(i);
      const j = scanIdentEnd(src, i, len);
      const word = src.slice(i, j);
      const prevDot = afterDot;
      const prevWord = lastWord;
      const prevNewline = sawNewline;
      const inForHeader = parenStack.length > 0 && parenStack[parenStack.length - 1] === 'for';
      const isRegexKw = !prevDot && (REGEX_PRECEDING_KEYWORDS.has(word) || (word === 'of' && inForHeader));
      const nextWord = prevDot ? '' : (word === 'await' && prevWord === 'for' ? 'for' : word);

      if (!prevDot && word === 'export' && isStmtPosNow()) {
        setState(false, 'id', { word: nextWord, keepExport: true });
        exportDecl = true;
      } else if (!prevDot && word === 'default' && exportDecl) {
        setState(true, 'id', { word: nextWord, keepExport: true });
        exportDecl = false;
        exportDefault = true;
      } else if (!prevDot && word === 'async') {
        asyncWasStmt = isStmtPosNow();
        setState(false, 'id', { word: nextWord });
      } else if (!prevDot && word === 'function') {
        const fnKind = ((!prevNewline && prevWord === 'async') ? asyncWasStmt : isStmtPosNow()) ? 'stmt' : 'expr';
        setState(false, 'id', { word: nextWord, keepPendingFn: true });
        pendingFn = fnKind;
      } else if (!prevDot && word === 'class') {
        classStack.push({ kind: isStmtPosNow() ? 'stmt' : 'expr', depth: delimStack.length });
        setState(false, 'id', { word: nextWord });
      } else {
        const keepRet = inFnRetType;
        if (keepRet) retExpectingType = RET_TYPE_CONT_WORDS.has(word);
        setState(isRegexKw, 'id', { word: nextWord, keepPendingFn: pendingFn !== '', keepAfterFn: keepRet });
      }
      i = j;
      continue;
    }
    if (isDigitCode(code) || (ch === '.' && i + 1 < len && isDigitCode(src.charCodeAt(i + 1)))) {
      markCode(i);
      const j = scanNumberEnd(src, i, len);
      setState(false, 'num', { keepAfterFn: inFnRetType, keepPendingFn: fnAngleDepth > 0 });
      i = j;
      continue;
    }

    markCode(i);
    if (ch === '{') {
      let kind;
      if (inFnRetType && retExpectingType) kind = 'ret-type';
      else if (classStack.length > 0 && classStack[classStack.length - 1].depth === delimStack.length) kind = classStack.pop().kind;
      else if (afterFnParen !== '') kind = afterFnParen;
      else if (lastSig === '=>' || lastSig === ')') kind = 'stmt';
      else if (!afterDot && BLOCK_KEYWORDS.has(lastWord)) kind = 'stmt';
      else if (!exportDefault && isStmtPosNow()) kind = 'stmt';
      else kind = 'expr';
      delimStack.push(kind);
      ternaryStack.push(0);
      setState(true, '{', { stmtStart: kind === 'stmt', keepAfterFn: kind === 'ret-type', keepPendingFn: fnAngleDepth > 0 });
      i += 1;
      continue;
    }
    if (ch === '}') {
      while (classStack.length > 0 && classStack[classStack.length - 1].depth >= delimStack.length) classStack.pop();
      const popped = delimStack.length > 0 ? delimStack.pop() : 'stmt';
      if (ternaryStack.length > 1) ternaryStack.pop();
      if (popped === 'tmpl') { flushCode(i + 1); i = scanTemplateChunk(i + 1, false); continue; }
      if (popped === 'ret-type') { retExpectingType = false; setState(false, '}', { keepAfterFn: true }); i += 1; continue; }
      const isStmt = popped === 'stmt';
      setState(isStmt, '}', { stmtStart: isStmt, keepPendingFn: fnAngleDepth > 0 });
      i += 1;
      continue;
    }
    if (ch === '(' || ch === '[') {
      if (ch === '(') {
        let pk = '';
        if (pendingFn !== '' && fnAngleDepth === 0) pk = pendingFn === 'stmt' ? 'fn-stmt' : 'fn-expr';
        else if (lastWord === 'for') pk = 'for';
        else if (CTRL_PAREN_KEYWORDS.has(lastWord)) pk = 'ctrl';
        parenStack.push(pk);
      }
      delimStack.push(ch);
      ternaryStack.push(0);
      setState(true, ch, { keepAfterFn: inFnRetType, keepPendingFn: fnAngleDepth > 0 });
      i += 1;
      continue;
    }
    if (ch === ')' || ch === ']') {
      while (classStack.length > 0 && classStack[classStack.length - 1].depth >= delimStack.length) classStack.pop();
      if (delimStack.length > 0) delimStack.pop();
      if (ternaryStack.length > 1) ternaryStack.pop();
      const closedKind = ch === ')' ? (parenStack.pop() ?? '') : '';
      const keepRet = inFnRetType;
      if (keepRet) retExpectingType = false;
      setState(closedKind === 'for' || closedKind === 'ctrl', ch, {
        keepAfterFn: keepRet || closedKind === 'fn-stmt' || closedKind === 'fn-expr',
        keepPendingFn: fnAngleDepth > 0,
      });
      if (closedKind === 'fn-stmt') afterFnParen = 'stmt';
      else if (closedKind === 'fn-expr') afterFnParen = 'expr';
      i += 1;
      continue;
    }
    if (ch === '=' && next === '>') {
      if (inFnRetType) retExpectingType = true;
      setState(true, '=>', { keepAfterFn: inFnRetType, keepPendingFn: fnAngleDepth > 0 });
      i += 2;
      continue;
    }
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      afterDot = false; sawNewline = false; lastWord = ''; lastSig = ch + next;
      i += 2;
      continue;
    }
    if (ch === '!' && next === '=') { setState(true, '='); i += 2; continue; }
    if (ch === '!') { setState(canStartRegex || sawNewline, '!'); i += 1; continue; }
    if (ch === '.' && next === '.' && src[i + 2] === '.') { setState(true, '...'); i += 3; continue; }
    if (ch === '?' && next === '.' && !isDigitCode(src.charCodeAt(i + 2) || 0)) { setState(false, '.', { dot: true }); i += 2; continue; }
    if (ch === '?' && next === '?') { setState(true, '??'); i += 2; continue; }
    if (ch === '?') {
      ternaryStack[ternaryStack.length - 1] += 1;
      if (inFnRetType) retExpectingType = true;
      setState(true, '?', { keepAfterFn: inFnRetType, keepPendingFn: fnAngleDepth > 0 });
      i += 1;
      continue;
    }
    if (ch === ':') {
      if (isTs && afterFnParen !== '' && !inFnRetType && lastSig === ')') {
        inFnRetType = true;
        retExpectingType = true;
        setState(true, ':', { keepAfterFn: true });
      } else {
        const top = ternaryStack.length - 1;
        const isTern = ternaryStack[top] > 0;
        if (isTern) ternaryStack[top] -= 1;
        if (inFnRetType) retExpectingType = true;
        setState(true, ':', { stmtStart: !isTern && inStmtCtx(), keepAfterFn: inFnRetType, keepPendingFn: fnAngleDepth > 0 });
      }
      i += 1;
      continue;
    }
    if (ch === ';') {
      while (classStack.length > 0 && classStack[classStack.length - 1].depth === delimStack.length) classStack.pop();
      ternaryStack[ternaryStack.length - 1] = 0;
      setState(true, ';', { stmtStart: inStmtCtx() });
      i += 1;
      continue;
    }
    if (ch === '.') { setState(false, '.', { dot: true, keepAfterFn: inFnRetType, keepPendingFn: fnAngleDepth > 0 }); i += 1; continue; }
    if (ch === '#') { setState(false, '#', { dot: true }); i += 1; continue; }
    if (ch === '*' && pendingFn !== '' && fnAngleDepth === 0) { setState(true, '*', { keepPendingFn: true }); i += 1; continue; }
    if (isTs && ch === '<' && pendingFn !== '') { fnAngleDepth += 1; setState(true, '<', { keepPendingFn: true }); i += 1; continue; }
    if (isTs && ch === '>' && fnAngleDepth > 0) { fnAngleDepth -= 1; setState(true, '>', { keepPendingFn: true }); i += 1; continue; }
    if (inFnRetType && (ch === '|' || ch === '&' || ch === '<' || ch === ',')) retExpectingType = true;
    setState(true, ch, { keepAfterFn: inFnRetType, keepPendingFn: fnAngleDepth > 0 });
    i += 1;
  }

  flushCode(len);
  const codeMask = codeParts.join('');
  return { spans, codeMask, codeLines: codeMask.split('\n') };
}

/**
 * Reconcile `@adlc/core`'s `scanJsLexemes(src)` output strictly inside
 * `@adlc/rails-guard`. Zero-cost fast path returns `lexed` unmodified whenever
 * no `\r`/`\u2028`/`\u2029`-broken line comment or `}`-preceded regex exists.
 */
export function reconcileLexedJs(src, lexed, isTs = true) {
  if (typeof src !== 'string' || !hasReconcilableSpan(src, lexed)) return lexed;
  return rescanReconciledJs(src, isTs);
}
